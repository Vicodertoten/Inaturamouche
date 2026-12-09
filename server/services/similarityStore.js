// server/services/similarityStore.js
// Read-only SQLite global species similarity graph (node:sqlite) synced independently
// from Cloudflare R2 (`similarity-manifest.json` + `similarity-v1.sqlite.gz`).
// Serves lures for ALL 44 official packs AND custom pools in <2ms with 0 iNat API calls.

import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config/index.js';
import { downloadGunzipVerifyToFile } from '../utils/streamDownload.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');

const MAX_EDGES_PER_TARGET = 18;

let dbInstance = null;
let dbPathLoaded = null;
let dbMeta = null;
let lastManifestEtag = null;
let syncInFlight = null;

function resolveDbPath(target = config.similarityDbPath) {
  if (path.isAbsolute(target)) return target;
  return path.resolve(projectRoot, target);
}

function closeDbQuietly() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors
    }
    dbInstance = null;
    dbPathLoaded = null;
    dbMeta = null;
  }
}

export function closeSimilarityStore() {
  closeDbQuietly();
  lastManifestEtag = null;
}

export function openSimilarityStore(dbPath = resolveDbPath(), { logger } = {}) {
  if (!fs.existsSync(dbPath)) {
    return false;
  }

  closeDbQuietly();
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA cache_size = -3000;'); // Cap SQLite page cache to ~3 MB
    db.exec('PRAGMA temp_store = MEMORY;');

    const metaRows = db.prepare('SELECT key, value FROM meta').all();
    const meta = {};
    for (const row of metaRows) {
      meta[row.key] = row.value;
    }

    dbInstance = db;
    dbPathLoaded = dbPath;
    dbMeta = meta;
    logger?.info?.(
      {
        dbPath,
        edgesCount: Number(meta.edgesCount || 0),
        fetchedTaxaCount: Number(meta.fetchedTaxaCount || 0),
      },
      'Similarity SQLite store opened'
    );
    return true;
  } catch (err) {
    logger?.warn?.({ error: err?.message, dbPath }, 'Failed to open similarity SQLite store');
    closeDbQuietly();
    return false;
  }
}

export function isSimilarityStoreReady() {
  return Boolean(dbInstance);
}

export function getSimilarityStoreStatus() {
  return {
    ready: Boolean(dbInstance),
    dbPath: dbPathLoaded,
    edgesCount: Number(dbMeta?.edgesCount || 0),
    fetchedTaxaCount: Number(dbMeta?.fetchedTaxaCount || 0),
    builtAt: dbMeta?.builtAt || null,
  };
}

/**
 * Sync `similarity-manifest.json` + `similarity-v1.sqlite.gz` independently from R2.
 * Uses constant-memory streaming decompression and atomic rename.
 */
export async function syncSimilarityFromR2({ logger, force = false } = {}) {
  if (!config.similarityDbEnabled && !force) {
    return Boolean(dbInstance);
  }
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    const targetPath = resolveDbPath();
    const shaFile = `${targetPath}.sha256`;

    if (!dbInstance && fs.existsSync(targetPath)) {
      openSimilarityStore(targetPath, { logger });
    }

    const manifestUrl = `${config.snapshotsBaseUrl}/similarity-manifest.json`;
    let manifest = null;
    let candidateEtag = null;
    try {
      const headers = { 'User-Agent': 'iNaturaQuizz-API/2.0' };
      if (lastManifestEtag && !force) {
        headers['If-None-Match'] = lastManifestEtag;
      }
      const res = await fetch(manifestUrl, { headers });
      if (res.status === 304) {
        return Boolean(dbInstance);
      }
      if (res.status === 404) {
        // Not built yet — completely expected before first nocturnal similarity run
        return Boolean(dbInstance);
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${manifestUrl}`);
      }
      candidateEtag = res.headers.get('etag') || null;
      manifest = await res.json();
    } catch (err) {
      logger?.warn?.({ error: err?.message, manifestUrl }, 'Failed to fetch similarity-manifest.json');
      return Boolean(dbInstance);
    }

    const simMeta = manifest?.similarity;
    if (!simMeta?.url) return Boolean(dbInstance);

    const expectedSha = String(simMeta.sha256 || '').trim();
    let currentSha = '';
    try {
      currentSha = (await fsp.readFile(shaFile, 'utf8')).trim();
    } catch {
      currentSha = '';
    }

    if (dbInstance && expectedSha && currentSha === expectedSha) {
      if (candidateEtag) lastManifestEtag = candidateEtag;
      return true;
    }

    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await downloadGunzipVerifyToFile(simMeta.url, tmpPath, { expectedSha });
      closeDbQuietly();
      await fsp.rename(tmpPath, targetPath);
      if (expectedSha) {
        await fsp.writeFile(shaFile, expectedSha, 'utf8');
      }
      const opened = openSimilarityStore(targetPath, { logger });
      if (opened && candidateEtag) {
        lastManifestEtag = candidateEtag;
      }
      return opened;
    } catch (err) {
      await fsp.unlink(tmpPath).catch(() => {});
      logger?.warn?.({ error: err?.message, url: simMeta.url }, 'Similarity DB sync from R2 failed');
      if (!dbInstance && fs.existsSync(targetPath)) {
        openSimilarityStore(targetPath, { logger });
      }
      return Boolean(dbInstance);
    }
  })().finally(() => {
    syncInFlight = null;
  });

  return syncInFlight;
}

/**
 * Build a pool-scoped confusionMap (`Map<string, ScoredCandidate[]>`) directly from
 * the global `similarity_edges` table restricted to taxa present in `taxonIds`.
 * Executes in <2 ms with 0 network calls.
 *
 * @param {Array<string|number>} taxonIds
 * @returns {Map<string, Array<{ tid: string, score: number, closeness: number, ecoScore: number, inatScore: number, source: string }>>|null}
 */
export function getConfusionMapForTaxonIds(taxonIds) {
  if (!dbInstance || !Array.isArray(taxonIds) || taxonIds.length < 2) return null;

  const cleanIds = Array.from(
    new Set(
      taxonIds
        .map((id) => Number.parseInt(String(id), 10))
        .filter((n) => Number.isFinite(n) && n > 0)
    )
  );
  if (cleanIds.length < 2) return null;

  const taxonSet = new Set(cleanIds.map(String));
  const placeholders = cleanIds.map(() => '?').join(',');

  // Chunk queries if pool exceeds 400 taxa to stay well within SQLite bind param limits
  const confusionMap = new Map();
  const CHUNK_SIZE = 350;
  for (let i = 0; i < cleanIds.length; i += CHUNK_SIZE) {
    const chunk = cleanIds.slice(i, i + CHUNK_SIZE);
    const ph = chunk.length === cleanIds.length ? placeholders : chunk.map(() => '?').join(',');
    const rows = dbInstance
      .prepare(
        `SELECT target_taxon_id, candidate_taxon_id, score, closeness, eco_score, inat_score, source
         FROM similarity_edges
         WHERE target_taxon_id IN (${ph})
         ORDER BY target_taxon_id, score DESC`
      )
      .all(...chunk);

    for (const row of rows) {
      const targetStr = String(row.target_taxon_id);
      const candStr = String(row.candidate_taxon_id);
      if (!taxonSet.has(candStr) || targetStr === candStr) continue;
      if (!confusionMap.has(targetStr)) confusionMap.set(targetStr, []);
      const list = confusionMap.get(targetStr);
      if (list.length < MAX_EDGES_PER_TARGET) {
        list.push({
          tid: candStr,
          score: Number(row.score),
          closeness: Number(row.closeness),
          ecoScore: Number(row.eco_score),
          inatScore: Number(row.inat_score),
          source: row.source,
        });
      }
    }
  }

  return confusionMap.size > 0 ? confusionMap : null;
}

/**
 * Read local phenology / seasonal profile for a taxon from `taxon_eco_profile` (<0.2 ms, 0 network).
 * @param {number|string} taxonId
 * @returns {{ taxonId: number, months: number[], geoObsCount: number, monthObsCount: number }|null}
 */
export function getTaxonEcoProfileLocal(taxonId) {
  if (!dbInstance) return null;
  const id = Number.parseInt(String(taxonId), 10);
  if (!Number.isFinite(id) || id <= 0) return null;
  try {
    const row = dbInstance
      .prepare(
        'SELECT taxon_id, months_json, geo_obs_count, month_obs_count FROM taxon_eco_profile WHERE taxon_id = ?'
      )
      .get(id);
    if (!row) return null;
    let months = [];
    try {
      const parsed = JSON.parse(row.months_json || '[]');
      if (Array.isArray(parsed)) months = parsed.map(Number).filter((n) => Number.isFinite(n));
    } catch {
      months = [];
    }
    return {
      taxonId: id,
      months,
      geoObsCount: Number(row.geo_obs_count || 0),
      monthObsCount: Number(row.month_obs_count || 0),
    };
  } catch {
    return null;
  }
}

/**
 * Read pairwise similarity / confusion edge between two taxa from `similarity_edges` (<0.2 ms).
 * @param {number|string} correctTaxonId
 * @param {number|string} wrongTaxonId
 * @returns {{ score: number, closeness: number, ecoScore: number, inatScore: number, playerScore: number, source: string }|null}
 */
export function getPairSimilarityLocal(correctTaxonId, wrongTaxonId) {
  if (!dbInstance) return null;
  const a = Number.parseInt(String(correctTaxonId), 10);
  const b = Number.parseInt(String(wrongTaxonId), 10);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0 || a === b) return null;
  try {
    const row = dbInstance
      .prepare(
        `SELECT score, closeness, eco_score, inat_score, player_score, source
         FROM similarity_edges
         WHERE (target_taxon_id = ? AND candidate_taxon_id = ?)
            OR (target_taxon_id = ? AND candidate_taxon_id = ?)
         ORDER BY score DESC
         LIMIT 1`
      )
      .get(a, b, b, a);
    if (!row) return null;
    return {
      score: Number(row.score || 0),
      closeness: Number(row.closeness || 0),
      ecoScore: Number(row.eco_score ?? 0.5),
      inatScore: Number(row.inat_score || 0),
      playerScore: Number(row.player_score || 0),
      source: String(row.source || ''),
    };
  } catch {
    return null;
  }
}

export default {
  openSimilarityStore,
  closeSimilarityStore,
  isSimilarityStoreReady,
  getSimilarityStoreStatus,
  syncSimilarityFromR2,
  getConfusionMapForTaxonIds,
  getTaxonEcoProfileLocal,
  getPairSimilarityLocal,
};
