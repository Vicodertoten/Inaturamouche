// scripts/r2/harvestSimilarity.mjs
// Dedicated nocturnal cumulative similarity graph builder:
// Reads corpus-v1.sqlite (read-only), harvests up to --max-taxa=350 new iNat similar_species
// at <=20 req/min, computes global eco_score (2°×2° geo + smoothed 12m season) + composite
// multi-signal scores, and uploads standalone `similarity-v1.sqlite.gz` + `similarity-manifest.json`.
// Zero shared writable files with r2-corpus.yml or r2-taxonomy.yml.

import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import dotenv from 'dotenv';
import {
  SIMILARITY_SCHEMA_SQL,
  SIMILARITY_SCHEMA_VERSION,
  decodeIdCsv,
  toGeoCell2Deg,
  buildSmoothedMonthlyHistogram,
  computeEcoScore,
  computeInatConfusionScore,
  computePlayerConfusionScore,
  computeCompositeSimilarityScore,
} from '../../shared/corpusSchema.js';
import pg from 'pg';
import { lcaDepth } from '../../lib/quiz-utils.js';
import { R2Client, createR2ConfigFromEnv } from './r2Client.mjs';

dotenv.config();

const INAT_SIMILAR_URL = 'https://api.inaturalist.org/v1/identifications/similar_species';
const POLITE_MIN_INTERVAL_MS = 3050; // <= 19.6 req/min ceiling
const MAX_EDGES_PER_TARGET = 25;
const MAX_COUSINS_PER_GROUP = 140;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchSimilarSpeciesPolite(taxonId, state) {
  const waitMs = state.lastRequestAt + POLITE_MIN_INTERVAL_MS - Date.now();
  if (waitMs > 0) await sleep(waitMs);

  const url = `${INAT_SIMILAR_URL}?taxon_id=${encodeURIComponent(String(taxonId))}&per_page=20`;
  for (let attempt = 0; attempt < 3; attempt++) {
    state.lastRequestAt = Date.now();
    state.requestCount += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'iNaturaQuizz-SimilarityHarvester/2.0 (+https://inaturaquizz.com)',
        },
      });
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number.parseInt(res.headers.get('retry-after') || '0', 10);
        await sleep(retryAfter > 0 ? retryAfter * 1000 : 5000 * (attempt + 1));
        continue;
      }
      if (!res.ok) return [];
      const data = await res.json();
      const raw = Array.isArray(data?.results)
        ? data.results
        : Array.isArray(data?.similar_species)
          ? data.similar_species
          : [];
      return raw
        .map((item) => ({
          id: Number(item?.taxon?.id),
          count: Math.max(1, Number(item?.count) || 1),
        }))
        .filter((item) => Number.isFinite(item.id) && item.id > 0 && item.id !== Number(taxonId));
    } catch {
      if (attempt === 2) return [];
      await sleep(3000 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  return [];
}

/**
 * Compute eco profiles (2°×2° cells + circularly smoothed 12-month histograms)
 * for all taxa present in `corpusDb`. Pure local SQLite read (<1s).
 */
export function buildEcoProfilesFromCorpus(corpusDb) {
  const rows = corpusDb
    .prepare('SELECT taxon_id, lat, lng, month FROM observations')
    .all();

  const accum = new Map();
  for (const row of rows) {
    const tid = Number(row.taxon_id);
    if (!Number.isFinite(tid) || tid <= 0) continue;
    let entry = accum.get(tid);
    if (!entry) {
      entry = { cells: new Set(), geoObsCount: 0, monthCounts: new Array(12).fill(0), monthObsCount: 0 };
      accum.set(tid, entry);
    }
    const cell = toGeoCell2Deg(row.lat, row.lng);
    if (cell) {
      entry.cells.add(cell);
      entry.geoObsCount += 1;
    }
    const m = Number(row.month);
    if (Number.isInteger(m) && m >= 1 && m <= 12) {
      entry.monthCounts[m - 1] += 1;
      entry.monthObsCount += 1;
    }
  }

  const profiles = new Map();
  for (const [tid, entry] of accum.entries()) {
    profiles.set(tid, {
      cells: Array.from(entry.cells),
      months: buildSmoothedMonthlyHistogram(entry.monthCounts),
      geoObsCount: entry.geoObsCount,
      monthObsCount: entry.monthObsCount,
    });
  }
  return profiles;
}

async function loadPlayerConfusionsFromPostgres({ logger = console } = {}) {
  const dbUrl = String(process.env.DATABASE_URL || '').trim();
  const neighbors = new Map();
  if (!dbUrl) return neighbors;

  const client = new pg.Client({
    connectionString: dbUrl,
    connectionTimeoutMillis: 8000,
    ssl: dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1') ? false : { rejectUnauthorized: false },
  });
  try {
    await client.connect();
    const { rows } = await client.query(
      `SELECT correct_taxon_id, wrong_taxon_id, confusion_count
       FROM public.player_confusions
       WHERE confusion_count >= 3`
    );
    const recordSym = (a, b, cnt) => {
      if (!neighbors.has(a)) neighbors.set(a, new Map());
      const map = neighbors.get(a);
      const prev = map.get(b) || 0;
      if (cnt > prev) map.set(b, cnt);
    };
    for (const row of rows) {
      const a = Number(row.correct_taxon_id);
      const b = Number(row.wrong_taxon_id);
      const cnt = Number(row.confusion_count) || 0;
      if (a > 0 && b > 0 && a !== b && cnt >= 3) {
        recordSym(a, b, cnt);
        recordSym(b, a, cnt);
      }
    }
    logger.info?.(`[similarity] Loaded ${rows.length} player confusion pairs (>=3) from Postgres`);
  } catch (err) {
    logger.warn?.(`[similarity] Skipping Postgres player_confusions (${err?.message || 'unavailable'})`);
  } finally {
    await client.end().catch(() => {});
  }
  return neighbors;
}

/**
 * Rebuild global `similarity_edges` across all corpus taxa using:
 *  - symmetric `inat_similar_raw` counts (log1p-normalized),
 *  - anonymized `player_confusions` counts from Postgres (when available),
 *  - taxonomic LCA closeness (`ancestor_ids`),
 *  - `eco_score` (2°×2° geo + smoothed 12-month season).
 */
export function rebuildSimilarityGraph({ corpusDb, simDb, playerNeighbors = null, logger = console }) {
  const taxaRows = corpusDb
    .prepare('SELECT id, iconic_taxon_id, ancestor_ids FROM taxa')
    .all();

  const taxaById = new Map();
  const byFamilyOrParent = new Map(); // group key -> Set<tid>
  const byIconic = new Map(); // iconic_taxon_id -> tid[]

  for (const row of taxaRows) {
    const id = Number(row.id);
    const anc = decodeIdCsv(row.ancestor_ids);
    const iconic = row.iconic_taxon_id ? Number(row.iconic_taxon_id) : null;
    taxaById.set(id, { id, iconic, anc });

    // Index by last 3 ancestor IDs (genus, family, order) for fast O(N) candidate retrieval
    const groupAncestors = anc.slice(Math.max(0, anc.length - 4), Math.max(0, anc.length - 1));
    for (const ancId of groupAncestors) {
      if (!byFamilyOrParent.has(ancId)) byFamilyOrParent.set(ancId, new Set());
      byFamilyOrParent.get(ancId).add(id);
    }
    if (iconic != null) {
      if (!byIconic.has(iconic)) byIconic.set(iconic, []);
      byIconic.get(iconic).push(id);
    }
  }

  // Load pack co-membership so every pack has dense intra-pack edges even for sparse taxa
  const byPack = new Map();
  const packLinkRows = corpusDb
    .prepare('SELECT DISTINCT pack_id, taxon_id FROM pack_observations')
    .all();
  const packsOfTaxon = new Map();
  for (const row of packLinkRows) {
    const tid = Number(row.taxon_id);
    if (!byPack.has(row.pack_id)) byPack.set(row.pack_id, []);
    byPack.get(row.pack_id).push(tid);
    if (!packsOfTaxon.has(tid)) packsOfTaxon.set(tid, []);
    packsOfTaxon.get(tid).push(row.pack_id);
  }

  // Build & persist eco profiles
  const ecoProfiles = buildEcoProfilesFromCorpus(corpusDb);
  const upsertEco = simDb.prepare(
    `INSERT OR REPLACE INTO taxon_eco_profile (taxon_id, cells_json, months_json, geo_obs_count, month_obs_count)
     VALUES (?, ?, ?, ?, ?)`
  );
  simDb.exec('BEGIN TRANSACTION;');
  for (const [tid, prof] of ecoProfiles.entries()) {
    upsertEco.run(
      tid,
      JSON.stringify(prof.cells),
      JSON.stringify(prof.months),
      prof.geoObsCount,
      prof.monthObsCount
    );
  }
  simDb.exec('COMMIT;');

  // Load symmetric iNat raw confusion counts
  const rawRows = simDb
    .prepare('SELECT taxon_id, similar_taxon_id, confusion_count FROM inat_similar_raw')
    .all();
  const inatNeighbors = new Map(); // tid -> Map<otherTid, maxCount>
  const recordSym = (a, b, cnt) => {
    if (!inatNeighbors.has(a)) inatNeighbors.set(a, new Map());
    const map = inatNeighbors.get(a);
    const prev = map.get(b) || 0;
    if (cnt > prev) map.set(b, cnt);
  };
  for (const row of rawRows) {
    const a = Number(row.taxon_id);
    const b = Number(row.similar_taxon_id);
    const cnt = Number(row.confusion_count) || 1;
    recordSym(a, b, cnt);
    recordSym(b, a, cnt);
  }

  // Rebuild similarity_edges atomically
  simDb.exec('DELETE FROM similarity_edges;');
  const insertEdge = simDb.prepare(
    `INSERT INTO similarity_edges
      (target_taxon_id, candidate_taxon_id, score, closeness, eco_score, inat_score, player_score, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let edgesWritten = 0;
  simDb.exec('BEGIN TRANSACTION;');

  for (const target of taxaById.values()) {
    const candidateIds = new Set();

    // 1. All symmetric iNat similar_species present in our corpus
    const simMap = inatNeighbors.get(target.id);
    if (simMap) {
      for (const otherId of simMap.keys()) {
        if (otherId !== target.id && taxaById.has(otherId)) {
          candidateIds.add(otherId);
        }
      }
    }

    // 1b. All symmetric real player confusions present in our corpus
    const playerMap = playerNeighbors?.get(target.id);
    if (playerMap) {
      for (const otherId of playerMap.keys()) {
        if (otherId !== target.id && taxaById.has(otherId)) {
          candidateIds.add(otherId);
        }
      }
    }

    // 2. Taxonomic cousins (genus / family / order)
    const groupAncestors = target.anc.slice(
      Math.max(0, target.anc.length - 4),
      Math.max(0, target.anc.length - 1)
    );
    for (let i = groupAncestors.length - 1; i >= 0 && candidateIds.size < MAX_COUSINS_PER_GROUP; i--) {
      const members = byFamilyOrParent.get(groupAncestors[i]);
      if (!members) continue;
      for (const otherId of members) {
        if (otherId !== target.id) candidateIds.add(otherId);
        if (candidateIds.size >= MAX_COUSINS_PER_GROUP) break;
      }
    }

    // 3. Co-members of the same packs (ensures rich intra-pack candidates for small/diverse packs)
    const myPacks = packsOfTaxon.get(target.id) || [];
    for (const packId of myPacks) {
      const members = byPack.get(packId) || [];
      for (const otherId of members) {
        if (otherId !== target.id) candidateIds.add(otherId);
      }
    }

    // 4. Fallback same iconic taxon if still sparse
    if (candidateIds.size < 12 && target.iconic != null) {
      const sameIconicList = byIconic.get(target.iconic) || [];
      for (const otherId of sameIconicList) {
        if (otherId !== target.id) candidateIds.add(otherId);
        if (candidateIds.size >= 40) break;
      }
    }

    const targetDepth = Math.max(target.anc.length, 1);
    const targetEco = ecoProfiles.get(target.id) || null;
    const scored = [];

    for (const candId of candidateIds) {
      const cand = taxaById.get(candId);
      if (!cand) continue;

      const depth = lcaDepth(target.anc, cand.anc);
      const taxScore = depth / targetDepth;
      const ecoScore = computeEcoScore(targetEco, ecoProfiles.get(candId) || null);
      const rawCount = simMap?.get(candId) || 0;
      const inatScore = computeInatConfusionScore(rawCount);
      const rawPlayerCount = playerMap?.get(candId) || 0;
      const playerScore = computePlayerConfusionScore(rawPlayerCount);
      const sameIconic = target.iconic == null || cand.iconic == null || target.iconic === cand.iconic;

      const score = computeCompositeSimilarityScore({
        taxScore,
        ecoScore,
        inatScore,
        playerScore,
        sameIconic,
      });

      const parts = [];
      if (inatScore > 0) parts.push('similar');
      if (playerScore > 0) parts.push('player');
      parts.push('lca', 'eco');
      if (!sameIconic) parts.push('cross-iconic');
      const source = parts.join('+');

      scored.push({
        candId,
        score: Number(score.toFixed(4)),
        closeness: Number(taxScore.toFixed(4)),
        ecoScore: Number(ecoScore.toFixed(4)),
        inatScore: Number(inatScore.toFixed(4)),
        playerScore: Number(playerScore.toFixed(4)),
        source,
      });
    }

    scored.sort((a, b) => b.score - a.score || b.inatScore - a.inatScore || b.playerScore - a.playerScore || a.candId - b.candId);
    for (const edge of scored.slice(0, MAX_EDGES_PER_TARGET)) {
      insertEdge.run(
        target.id,
        edge.candId,
        edge.score,
        edge.closeness,
        edge.ecoScore,
        edge.inatScore,
        edge.playerScore,
        edge.source
      );
      edgesWritten += 1;
    }
  }

  simDb.exec('COMMIT;');
  logger.info?.(`[similarity] Rebuilt ${edgesWritten} global similarity edges across ${taxaById.size} taxa`);
  return { edgesCount: edgesWritten, taxaCount: taxaById.size };
}

function parseCliArgs(argv) {
  const args = {
    maxTaxa: 350,
    refreshDays: 180,
    corpusPath: path.resolve('server/data/corpus-v1.sqlite'),
    outputPath: path.resolve('server/data/similarity-v1.sqlite'),
    upload: false,
    dryRun: false,
    skipApi: false,
  };
  for (const raw of argv) {
    if (raw === '--upload') args.upload = true;
    else if (raw === '--dry-run') args.dryRun = true;
    else if (raw === '--skip-api') args.skipApi = true;
    else if (raw.startsWith('--max-taxa=')) {
      args.maxTaxa = Math.max(0, Number.parseInt(raw.slice('--max-taxa='.length), 10) || 0);
    } else if (raw.startsWith('--refresh-days=')) {
      args.refreshDays = Math.max(1, Number.parseInt(raw.slice('--refresh-days='.length), 10) || 180);
    } else if (raw.startsWith('--corpus=')) {
      args.corpusPath = path.resolve(raw.slice('--corpus='.length));
    } else if (raw.startsWith('--output=')) {
      args.outputPath = path.resolve(raw.slice('--output='.length));
    }
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const r2Config = createR2ConfigFromEnv();
  const r2 = args.upload && !args.dryRun ? new R2Client(r2Config) : null;

  await fsp.mkdir(path.dirname(args.outputPath), { recursive: true });

  if (r2) {
    // Always fetch latest read-only corpus from R2 so we see all newly harvested taxa
    const corpusManifest = await r2.getJson('snapshots/v1/manifest.json');
    if (corpusManifest?.corpus?.key) {
      const corpusRaw = await r2.getGunzippedBuffer(corpusManifest.corpus.key);
      if (corpusRaw) {
        await fsp.mkdir(path.dirname(args.corpusPath), { recursive: true });
        await fsp.writeFile(args.corpusPath, corpusRaw);
        console.info(`[similarity] Loaded read-only corpus from R2 (${(corpusRaw.length / 1024 / 1024).toFixed(2)} MB)`);
      }
    }

    // Restore existing cumulative similarity-v1.sqlite from R2
    const simManifest = await r2.getJson('snapshots/v1/similarity-manifest.json');
    if (simManifest?.similarity?.key) {
      const simRaw = await r2.getGunzippedBuffer(simManifest.similarity.key);
      if (simRaw) {
        await fsp.writeFile(args.outputPath, simRaw);
        console.info(`[similarity] Restored cumulative similarity DB from R2 (${(simRaw.length / 1024 / 1024).toFixed(2)} MB)`);
      }
    }
  }

  if (!fs.existsSync(args.corpusPath)) {
    throw new Error(`Corpus SQLite file not found at ${args.corpusPath}`);
  }

  const corpusDb = new DatabaseSync(args.corpusPath, { readOnly: true });
  const simDb = new DatabaseSync(args.outputPath);
  simDb.exec('PRAGMA journal_mode = WAL;');
  simDb.exec('PRAGMA synchronous = NORMAL;');
  simDb.exec('PRAGMA page_size = 4096;');
  simDb.exec(SIMILARITY_SCHEMA_SQL);

  try {
    // Prioritize most-observed taxa lacking fresh similar_species data
    const rankedTaxa = corpusDb
      .prepare(
        `SELECT taxon_id, COUNT(*) AS obs_cnt
         FROM observations
         GROUP BY taxon_id
         ORDER BY obs_cnt DESC, taxon_id ASC`
      )
      .all();

    const refreshCutoffMs = Date.now() - args.refreshDays * 24 * 60 * 60 * 1000;
    const fetchedCheck = simDb.prepare('SELECT fetched_at FROM similar_fetched_taxa WHERE taxon_id = ?');
    const queue = [];
    for (const row of rankedTaxa) {
      if (queue.length >= args.maxTaxa) break;
      const tid = Number(row.taxon_id);
      const existing = fetchedCheck.get(tid);
      if (!existing || Number(existing.fetched_at || 0) < refreshCutoffMs) {
        queue.push(tid);
      }
    }

    const fetchState = { lastRequestAt: 0, requestCount: 0 };
    const markFetched = simDb.prepare(
      'INSERT OR REPLACE INTO similar_fetched_taxa (taxon_id, fetched_at) VALUES (?, ?)'
    );
    const upsertRaw = simDb.prepare(
      `INSERT OR REPLACE INTO inat_similar_raw (taxon_id, similar_taxon_id, confusion_count, fetched_at)
       VALUES (?, ?, ?, ?)`
    );

    let harvestedTaxa = 0;
    let rawEdgesAdded = 0;
    if (!args.skipApi && queue.length > 0) {
      console.info(`[similarity] Harvesting similar_species for ${queue.length} taxa (<=20 req/min)...`);
      for (const tid of queue) {
        const neighbors = await fetchSimilarSpeciesPolite(tid, fetchState);
        const now = Date.now();
        simDb.exec('BEGIN TRANSACTION;');
        markFetched.run(tid, now);
        for (const n of neighbors) {
          upsertRaw.run(tid, n.id, n.count, now);
          rawEdgesAdded += 1;
        }
        simDb.exec('COMMIT;');
        harvestedTaxa += 1;
        if (harvestedTaxa % 50 === 0) {
          console.info(`[similarity] Progress: ${harvestedTaxa}/${queue.length} taxa fetched (${rawEdgesAdded} raw pairs)`);
        }
      }
    }

    const playerNeighbors = await loadPlayerConfusionsFromPostgres({ logger: console });
    const { edgesCount, taxaCount } = rebuildSimilarityGraph({
      corpusDb,
      simDb,
      playerNeighbors,
      logger: console,
    });

    const fetchedTaxaCount = simDb.prepare('SELECT COUNT(*) AS c FROM similar_fetched_taxa').get().c;
    const rawPairsCount = simDb.prepare('SELECT COUNT(*) AS c FROM inat_similar_raw').get().c;
    const builtAt = new Date().toISOString();

    const insertMeta = simDb.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
    insertMeta.run('schemaVersion', String(SIMILARITY_SCHEMA_VERSION));
    insertMeta.run('builtAt', builtAt);
    insertMeta.run('edgesCount', String(edgesCount));
    insertMeta.run('taxaCount', String(taxaCount));
    insertMeta.run('fetchedTaxaCount', String(fetchedTaxaCount));
    insertMeta.run('rawPairsCount', String(rawPairsCount));

    simDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    simDb.exec('PRAGMA journal_mode = DELETE;');
    simDb.exec('VACUUM;');
    simDb.exec('ANALYZE;');
    simDb.close();

    console.info(
      `[similarity] Done: fetchedThisRun=${harvestedTaxa}, totalFetchedTaxa=${fetchedTaxaCount}/${taxaCount}, rawPairs=${rawPairsCount}, edges=${edgesCount}, iNatReqs=${fetchState.requestCount}`
    );

    if (r2 && !args.dryRun) {
      const rawBuffer = await fsp.readFile(args.outputPath);
      const uploaded = await r2.putGzipBuffer('snapshots/v1/similarity-v1.sqlite.gz', rawBuffer, {
        cacheControl: 'public, max-age=3600, stale-while-revalidate=86400',
      });
      await r2.putJson('snapshots/v1/similarity-manifest.json', {
        schemaVersion: SIMILARITY_SCHEMA_VERSION,
        updatedAt: builtAt,
        similarity: {
          key: 'snapshots/v1/similarity-v1.sqlite.gz',
          url: `${r2Config.publicBaseUrl}/snapshots/v1/similarity-v1.sqlite.gz`,
          sha256: uploaded.rawSha256,
          gzipBytes: uploaded.bytes,
          rawBytes: uploaded.rawBytes,
          edgesCount,
          taxaCount,
          fetchedTaxaCount,
          rawPairsCount,
          builtAt,
        },
      });
      console.info(
        `[similarity] Uploaded similarity-v1.sqlite.gz (${(uploaded.bytes / 1024 / 1024).toFixed(2)} MB gz, sha256=${uploaded.rawSha256.slice(0, 12)})`
      );
    }
  } finally {
    try {
      corpusDb.close();
    } catch {
      // ignore
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[similarity] Fatal error:', err);
    process.exit(1);
  });
}
