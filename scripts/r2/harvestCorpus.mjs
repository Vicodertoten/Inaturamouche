// scripts/r2/harvestCorpus.mjs
// Cumulative Living Biodiversity Lake harvester:
// Builds/grows corpus-v1.sqlite.gz + mirrored WebP/audio CC media on Cloudflare R2.
// Respects iNaturalist rate limits (<=20 req/min), strict CC licensing, and R2 soft storage cap.

import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import dotenv from 'dotenv';
import { getPackDefinitions } from '../../server/packs/index.js';
import { getMediaLicenseParams } from '../../server/config/index.js';
import {
  filterObservationMediaByLicense,
  pickObservationLicenseCode,
  resolveLicenseMode,
} from '../../server/services/licenseGuard.js';
import {
  CORPUS_SCHEMA_SQL,
  CORPUS_SCHEMA_VERSION,
  encodeIdCsv,
  decodeIdCsv,
} from '../../shared/corpusSchema.js';
import { lcaDepth } from '../../lib/quiz-utils.js';
import { R2Client, createR2ConfigFromEnv } from './r2Client.mjs';
import { MediaMirror } from './mediaMirror.mjs';

dotenv.config();

const INAT_BASE = 'https://api.inaturalist.org/v1';
const POLITE_MIN_INTERVAL_MS = 3050; // ~19.6 req/min ceiling
const MAX_PHOTOS_PER_OBS = 2;
const SIMILAR_SPECIES_BONUS = 0.15;
const MAX_CONFUSION_EDGES_PER_TARGET = 15;
const LIST_TARGET_OBS_PER_SPECIES = 9;
const LIST_MAX_OBS_CAP = 500;
const DYNAMIC_BOOTSTRAP_TARGET_OBS = 450;
const DYNAMIC_MAX_OBS_PER_SPECIES_BOOTSTRAP = 4;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Execute an async worker across `items` with bounded concurrency while preserving order.
 */
export async function runWithConcurrency(items, concurrency, worker) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const limit = Math.max(1, Math.min(Number(concurrency) || 1, items.length));
  const results = new Array(items.length);
  let nextIdx = 0;

  const runner = async () => {
    while (true) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: limit }, runner));
  return results;
}

class PoliteInatFetcher {
  constructor({ minIntervalMs = POLITE_MIN_INTERVAL_MS, logger = console } = {}) {
    this.minIntervalMs = minIntervalMs;
    this.logger = logger;
    this.lastRequestAt = 0;
    this.requestCount = 0;
  }

  async getJson(endpoint, params = {}) {
    const waitMs = this.lastRequestAt + this.minIntervalMs - Date.now();
    if (waitMs > 0) await sleep(waitMs);

    const url = new URL(`${INAT_BASE}${endpoint}`);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      url.searchParams.set(k, String(v));
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      this.lastRequestAt = Date.now();
      this.requestCount += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const res = await fetch(url.toString(), {
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'iNaturaQuizz-CorpusHarvester/2.0 (+https://inaturaquizz.com)',
          },
        });
        if (res.status === 429 || res.status >= 500) {
          const retryAfterSec = Number.parseInt(res.headers.get('retry-after') || '0', 10);
          const backoffMs = retryAfterSec > 0 ? retryAfterSec * 1000 : 5000 * (attempt + 1);
          this.logger.warn?.(`[harvester] iNat HTTP ${res.status} on ${endpoint}, waiting ${backoffMs}ms`);
          await sleep(backoffMs);
          continue;
        }
        if (!res.ok) {
          throw new Error(`iNat HTTP ${res.status} for ${endpoint}`);
        }
        return await res.json();
      } catch (err) {
        if (attempt === 2) throw err;
        await sleep(3000 * (attempt + 1));
      } finally {
        clearTimeout(timer);
      }
    }
    return { results: [] };
  }
}

function extractCoordinates(obs) {
  if (obs?.geojson?.coordinates && Array.isArray(obs.geojson.coordinates) && obs.geojson.coordinates.length >= 2) {
    const lng = Number(obs.geojson.coordinates[0]);
    const lat = Number(obs.geojson.coordinates[1]);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  }
  if (typeof obs?.location === 'string' && obs.location.includes(',')) {
    const [latStr, lngStr] = obs.location.split(',');
    const lat = Number(latStr);
    const lng = Number(lngStr);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  }
  return { lat: null, lng: null };
}

function extractMonthDay(obs) {
  const details = obs?.observed_on_details;
  if (details?.month && details?.day) {
    return { month: Number(details.month), day: Number(details.day) };
  }
  const raw = obs?.observed_on || obs?.time_observed_at;
  if (typeof raw === 'string') {
    const dt = new Date(raw);
    if (!Number.isNaN(dt.getTime())) {
      return { month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
    }
  }
  return { month: null, day: null };
}

function sanitizeRawObservation(obs) {
  if (!obs?.id || !obs?.taxon?.id) return null;
  const photos = Array.isArray(obs.photos)
    ? obs.photos
        .filter((p) => p?.id && p?.url)
        .slice(0, MAX_PHOTOS_PER_OBS)
        .map((p) => ({
          id: p.id,
          url: p.url,
          attribution: p.attribution || null,
          license_code: p.license_code || null,
          original_dimensions: p.original_dimensions || null,
        }))
    : [];
  const sounds = Array.isArray(obs.sounds)
    ? obs.sounds
        .filter((s) => s?.id && s?.file_url)
        .slice(0, 1)
        .map((s) => ({
          id: s.id,
          file_url: s.file_url,
          attribution: s.attribution || null,
          license_code: s.license_code || null,
        }))
    : [];
  const { lat, lng } = extractCoordinates(obs);
  const { month, day } = extractMonthDay(obs);
  const placeIds = Array.isArray(obs.place_ids) ? obs.place_ids.slice(0, 24) : [];

  return {
    id: Number(obs.id),
    uri: obs.uri || `https://www.inaturalist.org/observations/${obs.id}`,
    taxon_id: Number(obs.taxon.id),
    lat,
    lng,
    place_ids: placeIds,
    month,
    day,
    photos,
    sounds,
    taxon: obs.taxon,
  };
}

function compactConservationStatus(taxon) {
  if (!taxon || typeof taxon !== 'object') return null;
  let cs = taxon.conservation_status || null;
  if (!cs && Array.isArray(taxon.conservation_statuses)) {
    cs =
      taxon.conservation_statuses.find((entry) => entry && !entry.place && (entry.status || entry.status_name)) ||
      taxon.conservation_statuses.find((entry) => entry && /iucn/i.test(String(entry.authority || ''))) ||
      null;
  }
  if (!cs || typeof cs !== 'object') return null;
  const status = cs.status ? String(cs.status).trim() : null;
  const statusName = cs.status_name ? String(cs.status_name).trim() : null;
  const authority = cs.authority ? String(cs.authority).trim() : null;
  if (!status && !statusName) return null;
  return JSON.stringify({
    status: status || statusName,
    status_name: statusName || status,
    authority: authority || null,
  });
}

function normalizeObsCount(raw) {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function openOrCreateCorpusDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA page_size = 4096;');
  db.exec(CORPUS_SCHEMA_SQL);

  // Idempotent schema migration for pre-existing corpus-v1.sqlite snapshots
  const cols = new Set(
    db
      .prepare('PRAGMA table_info(taxa)')
      .all()
      .map((c) => c.name)
  );
  if (!cols.has('observations_count')) {
    db.exec('ALTER TABLE taxa ADD COLUMN observations_count INTEGER;');
  }
  if (!cols.has('conservation_status_json')) {
    db.exec('ALTER TABLE taxa ADD COLUMN conservation_status_json TEXT;');
  }
  return db;
}

function buildPackQueryBase(pack, licenseMode) {
  const requireSound = pack.api_params?.sounds === 'true' || pack.api_params?.sounds === true;
  const params = {
    quality_grade: 'research',
    photos: 'true',
    rank: 'species',
    per_page: 100,
    locale: 'fr',
    ...getMediaLicenseParams({ includeSounds: requireSound, mode: licenseMode }),
  };

  if (pack.type === 'list' && Array.isArray(pack.taxa_ids)) {
    params.taxon_id = pack.taxa_ids.join(',');
  } else if (pack.api_params) {
    Object.assign(params, pack.api_params);
  }
  return { params, requireSound };
}

async function fetchPackObservations({
  pack,
  mode,
  growPerPack,
  licenseMode,
  fetcher,
  existingObsIdsForPack,
  logger,
}) {
  const { params, requireSound } = buildPackQueryBase(pack, licenseMode);
  const collected = [];
  const seenLocal = new Set(existingObsIdsForPack);
  const perTaxonCount = new Map();

  if (pack.type === 'list' && Array.isArray(pack.taxa_ids) && pack.taxa_ids.length > 0) {
    const taxaIds = pack.taxa_ids;
    const targetTotal =
      mode === 'grow'
        ? Math.min(growPerPack, taxaIds.length * 2)
        : Math.min(LIST_MAX_OBS_CAP, taxaIds.length * LIST_TARGET_OBS_PER_SPECIES);
    const maxPerSpecies =
      mode === 'grow' ? 2 : Math.max(4, Math.ceil(targetTotal / Math.max(1, taxaIds.length)));

    // Query in chunks of 15 taxa to ensure even the rarest species in the list gets observations
    const chunkSize = 15;
    for (let i = 0; i < taxaIds.length && collected.length < targetTotal; i += chunkSize) {
      const chunk = taxaIds.slice(i, i + chunkSize);
      const maxPages = mode === 'grow' ? 1 : 3;
      for (let page = 1; page <= maxPages && collected.length < targetTotal; page++) {
        const pageNum = mode === 'grow' ? 1 + Math.floor(Math.random() * 4) : page;
        const resp = await fetcher.getJson('/observations', {
          ...params,
          taxon_id: chunk.join(','),
          page: pageNum,
          order_by: mode === 'grow' ? 'observed_on' : 'votes',
        });
        const results = Array.isArray(resp?.results) ? resp.results : [];
        if (results.length === 0) break;

        for (const raw of results) {
          const sanitized = sanitizeRawObservation(raw);
          if (!sanitized || seenLocal.has(sanitized.id)) continue;
          const filtered = filterObservationMediaByLicense(sanitized, { mode: licenseMode, requireSound });
          if (!filtered) continue;

          const tid = filtered.taxon_id;
          const curCount = perTaxonCount.get(tid) || 0;
          if (curCount >= maxPerSpecies) continue;

          seenLocal.add(filtered.id);
          perTaxonCount.set(tid, curCount + 1);
          collected.push(filtered);
          if (collected.length >= targetTotal) break;
        }
        if (results.length < 100) break;
      }
    }
  } else {
    // Dynamic pack: sample diversified pages with per-species cap so common species don't dominate
    const targetTotal = mode === 'grow' ? growPerPack : DYNAMIC_BOOTSTRAP_TARGET_OBS;
    const maxPerSpecies = mode === 'grow' ? 2 : DYNAMIC_MAX_OBS_PER_SPECIES_BOOTSTRAP;
    const maxPages = mode === 'grow' ? 2 : 7;

    // Probe total_results on page 1, then pick spread pages for variety
    const page1 = await fetcher.getJson('/observations', {
      ...params,
      page: 1,
      order_by: mode === 'grow' ? 'created_at' : 'votes',
    });
    const totalResults = Number(page1?.total_results || 0);
    const maxAvailablePage = Math.max(1, Math.min(80, Math.ceil(totalResults / 100)));

    const pageQueue = [1];
    if (maxAvailablePage > 1) {
      const usedPages = new Set([1]);
      for (let p = 1; p < maxPages; p++) {
        const candidate =
          mode === 'grow'
            ? 1 + Math.floor(Math.random() * maxAvailablePage)
            : Math.min(maxAvailablePage, 1 + Math.floor((p * maxAvailablePage) / maxPages));
        if (!usedPages.has(candidate)) {
          usedPages.add(candidate);
          pageQueue.push(candidate);
        }
      }
    }

    const ingestResults = (results) => {
      for (const raw of results) {
        const sanitized = sanitizeRawObservation(raw);
        if (!sanitized || seenLocal.has(sanitized.id)) continue;
        const filtered = filterObservationMediaByLicense(sanitized, { mode: licenseMode, requireSound });
        if (!filtered) continue;

        const tid = filtered.taxon_id;
        const curCount = perTaxonCount.get(tid) || 0;
        if (curCount >= maxPerSpecies) continue;

        seenLocal.add(filtered.id);
        perTaxonCount.set(tid, curCount + 1);
        collected.push(filtered);
        if (collected.length >= targetTotal) break;
      }
    };

    ingestResults(Array.isArray(page1?.results) ? page1.results : []);

    for (const pageNum of pageQueue.slice(1)) {
      if (collected.length >= targetTotal) break;
      const resp = await fetcher.getJson('/observations', {
        ...params,
        page: pageNum,
        order_by: mode === 'grow' ? 'created_at' : 'votes',
      });
      const results = Array.isArray(resp?.results) ? resp.results : [];
      if (results.length === 0) continue;
      ingestResults(results);
    }
  }

  logger.info?.(
    `[harvester] pack=${pack.id} fetched=${collected.length} new CC obs (${perTaxonCount.size} taxa)`
  );
  return collected;
}

async function enrichTaxaTrilingual(db, taxonIds, { fetcher, taxonomyDb, logger }) {
  const missingIds = [];
  const checkStmt = db.prepare('SELECT id, name_fr, name_en, name_nl FROM taxa WHERE id = ?');
  for (const tid of taxonIds) {
    const row = checkStmt.get(tid);
    if (!row || (!row.name_fr && !row.name_en && !row.name_nl)) {
      missingIds.push(tid);
    }
  }
  if (missingIds.length === 0) return;

  // First try local DwC-A taxonomy DB if available (0 iNat API calls for names!)
  const stillMissing = [];
  const upsertTaxon = db.prepare(`
    INSERT INTO taxa (id, name, rank, iconic_taxon_id, ancestor_ids, ancestors_json, name_fr, name_en, name_nl, wikipedia_url, default_photo_json, observations_count, conservation_status_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      rank = excluded.rank,
      iconic_taxon_id = COALESCE(excluded.iconic_taxon_id, taxa.iconic_taxon_id),
      ancestor_ids = CASE WHEN length(excluded.ancestor_ids) > 2 THEN excluded.ancestor_ids ELSE taxa.ancestor_ids END,
      ancestors_json = CASE WHEN excluded.ancestors_json != '[]' THEN excluded.ancestors_json ELSE taxa.ancestors_json END,
      name_fr = COALESCE(excluded.name_fr, taxa.name_fr),
      name_en = COALESCE(excluded.name_en, taxa.name_en),
      name_nl = COALESCE(excluded.name_nl, taxa.name_nl),
      wikipedia_url = COALESCE(excluded.wikipedia_url, taxa.wikipedia_url),
      default_photo_json = COALESCE(excluded.default_photo_json, taxa.default_photo_json),
      observations_count = COALESCE(excluded.observations_count, taxa.observations_count),
      conservation_status_json = COALESCE(excluded.conservation_status_json, taxa.conservation_status_json)
  `);

  if (taxonomyDb) {
    const lookup = taxonomyDb.prepare('SELECT id, sci, rank, ancestor_ids, fr, en, nl FROM taxa WHERE id = ?');
    for (const tid of missingIds) {
      const row = lookup.get(tid);
      if (row && (row.fr || row.en || row.nl)) {
        upsertTaxon.run(
          row.id,
          row.sci,
          row.rank,
          null,
          row.ancestor_ids,
          '[]',
          row.fr || null,
          row.en || null,
          row.nl || null,
          null,
          null,
          null,
          null
        );
      } else {
        stillMissing.push(tid);
      }
    }
  } else {
    stillMissing.push(...missingIds);
  }

  if (stillMissing.length === 0) return;

  // Batch fetch remaining taxa from iNat in fr, en, nl (30 IDs per request)
  const locales = ['fr', 'en', 'nl'];
  const merged = new Map();
  for (let i = 0; i < stillMissing.length; i += 30) {
    const chunk = stillMissing.slice(i, i + 30);
    for (const locale of locales) {
      const resp = await fetcher.getJson(`/taxa/${chunk.join(',')}`, { locale });
      for (const t of resp?.results || []) {
        if (!t?.id) continue;
        const entry = merged.get(t.id) || {
          id: t.id,
          name: t.name,
          rank: t.rank || 'species',
          iconic_taxon_id: t.iconic_taxon_id || null,
          ancestor_ids: Array.isArray(t.ancestor_ids) ? t.ancestor_ids : [],
          ancestors: Array.isArray(t.ancestors)
            ? t.ancestors
                .filter((a) => a?.id && a?.rank)
                .map((a) => ({
                  id: a.id,
                  name: a.name,
                  rank: a.rank,
                  names: {},
                }))
            : [],
          name_fr: null,
          name_en: null,
          name_nl: null,
          wikipedia_url: t.wikipedia_url || null,
          default_photo: t.default_photo || null,
          observations_count: normalizeObsCount(t.observations_count),
          conservation_status_json: compactConservationStatus(t),
        };
        if (entry.observations_count === null) {
          entry.observations_count = normalizeObsCount(t.observations_count);
        }
        if (!entry.conservation_status_json) {
          entry.conservation_status_json = compactConservationStatus(t);
        }
        if (locale === 'fr' && t.preferred_common_name) entry.name_fr = t.preferred_common_name;
        if (locale === 'en' && (t.preferred_common_name || t.english_common_name)) {
          entry.name_en = t.preferred_common_name || t.english_common_name;
        }
        if (locale === 'nl' && t.preferred_common_name) entry.name_nl = t.preferred_common_name;
        if (Array.isArray(t.ancestors)) {
          for (const anc of t.ancestors) {
            const targetAnc = entry.ancestors.find((a) => a.id === anc.id);
            if (targetAnc && anc.preferred_common_name) {
              targetAnc.names[locale] = anc.preferred_common_name;
            }
          }
        }
        merged.set(t.id, entry);
      }
    }
  }

  db.exec('BEGIN TRANSACTION;');
  for (const entry of merged.values()) {
    upsertTaxon.run(
      entry.id,
      entry.name,
      entry.rank,
      entry.iconic_taxon_id,
      encodeIdCsv(entry.ancestor_ids),
      JSON.stringify(entry.ancestors),
      entry.name_fr,
      entry.name_en,
      entry.name_nl,
      entry.wikipedia_url,
      entry.default_photo ? JSON.stringify(entry.default_photo) : null,
      entry.observations_count,
      entry.conservation_status_json
    );
  }
  db.exec('COMMIT;');
  logger.info?.(`[harvester] Enriched ${merged.size} taxa trilingually from iNat`);
}

async function computeConfusionEdgesForPack(db, packId, { fetcher, skipSimilarApi = false, maxSimilarPerPack = 35 }) {
  const taxonRows = db
    .prepare(
      `SELECT t.id, t.ancestor_ids, t.iconic_taxon_id, COUNT(po.obs_id) AS obs_cnt
       FROM pack_observations po
       JOIN taxa t ON t.id = po.taxon_id
       WHERE po.pack_id = ?
       GROUP BY t.id
       ORDER BY obs_cnt DESC`
    )
    .all(packId);

  if (taxonRows.length < 4) return 0;

  const ancestorMap = new Map();
  const iconicMap = new Map();
  const taxonIds = [];
  for (const row of taxonRows) {
    const id = Number(row.id);
    taxonIds.push(id);
    ancestorMap.set(id, decodeIdCsv(row.ancestor_ids));
    iconicMap.set(id, row.iconic_taxon_id || null);
  }

  // Only fetch similar_species for top taxa lacking any 'similar+lca' edge (cumulative across weekly runs)
  const existingSimilarCheck = db.prepare(
    "SELECT 1 FROM confusion_edges WHERE target_taxon_id = ? AND source LIKE 'similar%' LIMIT 1"
  );
  const similarMap = new Map();
  let similarFetched = 0;
  if (!skipSimilarApi && maxSimilarPerPack > 0) {
    for (const tid of taxonIds) {
      if (similarFetched >= maxSimilarPerPack) break;
      if (existingSimilarCheck.get(tid)) continue;
      similarFetched += 1;
      try {
        const resp = await fetcher.getJson('/identifications/similar_species', {
          taxon_id: tid,
          per_page: 20,
        });
        const ids = new Set(
          (resp?.results || [])
            .map((r) => Number(r?.taxon?.id))
            .filter((n) => Number.isFinite(n) && n > 0)
        );
        similarMap.set(tid, ids);
      } catch {
        similarMap.set(tid, new Set());
      }
    }
  }

  const upsertEdge = db.prepare(
    `INSERT OR REPLACE INTO confusion_edges (target_taxon_id, candidate_taxon_id, score, closeness, source)
     VALUES (?, ?, ?, ?, ?)`
  );

  let edgesWritten = 0;
  db.exec('BEGIN TRANSACTION;');
  for (const targetId of taxonIds) {
    const targetAnc = ancestorMap.get(targetId) || [];
    const targetDepth = Math.max(targetAnc.length, 1);
    const targetIconic = iconicMap.get(targetId);
    const simSet = similarMap.get(targetId) || new Set();

    const scored = [];
    for (const candId of taxonIds) {
      if (candId === targetId) continue;
      const candAnc = ancestorMap.get(candId) || [];
      const depth = lcaDepth(targetAnc, candAnc);
      const closeness = depth / targetDepth;
      const isSimilar = simSet.has(candId);
      const score = Math.min(1, closeness + (isSimilar ? SIMILAR_SPECIES_BONUS : 0));
      const sameIconic =
        targetIconic == null || iconicMap.get(candId) == null || targetIconic === iconicMap.get(candId);
      const source = sameIconic
        ? isSimilar
          ? 'similar+lca'
          : 'lca'
        : isSimilar
          ? 'similar+lca+cross-iconic'
          : 'lca+cross-iconic';
      scored.push({ candId, score, closeness, source });
    }
    scored.sort((a, b) => b.score - a.score);
    for (const edge of scored.slice(0, MAX_CONFUSION_EDGES_PER_TARGET)) {
      upsertEdge.run(targetId, edge.candId, Number(edge.score.toFixed(4)), Number(edge.closeness.toFixed(4)), edge.source);
      edgesWritten += 1;
    }
  }
  db.exec('COMMIT;');
  return edgesWritten;
}

function refreshPackPreview(db, packId) {
  const rows = db
    .prepare(
      `SELECT o.taxon_id, o.photos_json, t.name
       FROM pack_observations po
       JOIN observations o ON o.id = po.obs_id
       LEFT JOIN taxa t ON t.id = o.taxon_id
       WHERE po.pack_id = ?
       GROUP BY o.taxon_id
       ORDER BY o.added_at DESC
       LIMIT 4`
    )
    .all(packId);

  const photos = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.photos_json);
      const first = Array.isArray(parsed) ? parsed[0] : null;
      if (first?.url) {
        photos.push({
          url: first.url,
          taxonId: row.taxon_id,
          name: row.name || '',
          attribution: first.attribution || null,
          license_code: first.license_code || null,
        });
      }
    } catch {
      // ignore invalid row
    }
  }

  if (photos.length > 0) {
    db.prepare('INSERT OR REPLACE INTO pack_previews (pack_id, photos_json, updated_at) VALUES (?, ?, ?)').run(
      packId,
      JSON.stringify(photos),
      Date.now()
    );
  }
  return photos;
}

function parseCliArgs(argv) {
  const args = {
    packs: null,
    mode: 'grow',
    growPerPack: 60,
    licenseMode: resolveLicenseMode(process.env.MEDIA_LICENSE_MODE),
    softCapGb: Number(process.env.R2_MEDIA_SOFT_CAP_GB || 45),
    dbPath: path.resolve('server/data/corpus-v1.sqlite'),
    taxonomyPath: path.resolve('server/data/taxonomy-v1.sqlite'),
    upload: false,
    dryRun: false,
    skipMedia: false,
    skipSimilar: false,
    backfillRarity: false,
    backfillLimit: 0,
    maxSimilarPerPack: 25,
    mediaConcurrency: 6,
    checkpointEvery: 6,
  };

  for (const raw of argv) {
    if (raw === '--upload') args.upload = true;
    else if (raw === '--dry-run') args.dryRun = true;
    else if (raw === '--skip-media') args.skipMedia = true;
    else if (raw === '--skip-similar') args.skipSimilar = true;
    else if (raw === '--backfill-rarity') args.backfillRarity = true;
    else if (raw.startsWith('--backfill-limit=')) {
      args.backfillLimit = Math.max(0, Number.parseInt(raw.slice('--backfill-limit='.length), 10) || 0);
    }
    else if (raw.startsWith('--max-similar-per-pack=')) {
      args.maxSimilarPerPack = Math.max(0, Number.parseInt(raw.slice('--max-similar-per-pack='.length), 10) || 0);
    } else if (raw.startsWith('--media-concurrency=')) {
      args.mediaConcurrency = Math.max(1, Math.min(16, Number.parseInt(raw.slice('--media-concurrency='.length), 10) || 6));
    } else if (raw.startsWith('--checkpoint-every=')) {
      args.checkpointEvery = Math.max(0, Number.parseInt(raw.slice('--checkpoint-every='.length), 10) || 0);
    }
    else if (raw.startsWith('--packs=')) {
      args.packs = raw
        .slice('--packs='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (raw.startsWith('--mode=')) args.mode = raw.slice('--mode='.length);
    else if (raw.startsWith('--grow-per-pack=')) {
      args.growPerPack = Math.max(10, Number.parseInt(raw.slice('--grow-per-pack='.length), 10) || 60);
    } else if (raw.startsWith('--license-mode=')) {
      args.licenseMode = resolveLicenseMode(raw.slice('--license-mode='.length));
    } else if (raw.startsWith('--soft-cap-gb=')) {
      args.softCapGb = Math.max(1, Number(raw.slice('--soft-cap-gb='.length)) || 45);
    } else if (raw.startsWith('--db=')) {
      args.dbPath = path.resolve(raw.slice('--db='.length));
    }
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const r2Config = createR2ConfigFromEnv();
  const r2 = args.upload && !args.dryRun ? new R2Client(r2Config) : null;

  await fsp.mkdir(path.dirname(args.dbPath), { recursive: true });

  // Pull existing cumulative corpus & taxonomy from R2 when uploading
  let existingManifest = null;
  if (r2) {
    existingManifest = await r2.getJson('snapshots/v1/manifest.json');
    if (existingManifest?.corpus?.key) {
      const existingRaw = await r2.getGunzippedBuffer(existingManifest.corpus.key);
      if (existingRaw) {
        await fsp.writeFile(args.dbPath, existingRaw);
        console.info(`[harvester] Restored cumulative corpus from R2 (${(existingRaw.length / 1024 / 1024).toFixed(2)} MB)`);
      }
    }
    if (!fs.existsSync(args.taxonomyPath) && existingManifest?.taxonomy?.key) {
      const taxRaw = await r2.getGunzippedBuffer(existingManifest.taxonomy.key);
      if (taxRaw) {
        await fsp.mkdir(path.dirname(args.taxonomyPath), { recursive: true });
        await fsp.writeFile(args.taxonomyPath, taxRaw);
        console.info(`[harvester] Restored taxonomy DB from R2 for local trilingual enrichment (${(taxRaw.length / 1024 / 1024).toFixed(2)} MB)`);
      }
    }
  }

  const db = openOrCreateCorpusDb(args.dbPath);
  const taxonomyDb = fs.existsSync(args.taxonomyPath)
    ? new DatabaseSync(args.taxonomyPath, { readOnly: true })
    : null;

  const mirror = new MediaMirror({
    r2Client: r2,
    mediaBaseUrl: r2Config.publicBaseUrl,
    licenseMode: args.licenseMode,
    softCapBytes: args.softCapGb * 1024 * 1024 * 1024,
    initialTrackedBytes: Number(existingManifest?.media?.trackedBytes || 0),
    dryRun: args.dryRun,
    skipUpload: args.skipMedia || !args.upload,
    logger: console,
  });

  const fetcher = new PoliteInatFetcher({ logger: console });

  const allPacks = getPackDefinitions().filter((p) => p.visibility !== 'legacy' && p.type !== 'custom');
  const selectedPacks = args.packs
    ? allPacks.filter((p) => args.packs.includes(p.id))
    : allPacks;

  if (selectedPacks.length === 0) {
    throw new Error(`No active packs matched selection: ${JSON.stringify(args.packs)}`);
  }

  const upsertTaxonBasic = db.prepare(`
    INSERT INTO taxa (id, name, rank, iconic_taxon_id, ancestor_ids, ancestors_json, name_fr, wikipedia_url, default_photo_json, observations_count, conservation_status_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      iconic_taxon_id = COALESCE(excluded.iconic_taxon_id, taxa.iconic_taxon_id),
      ancestor_ids = CASE WHEN length(excluded.ancestor_ids) > 2 THEN excluded.ancestor_ids ELSE taxa.ancestor_ids END,
      wikipedia_url = COALESCE(excluded.wikipedia_url, taxa.wikipedia_url),
      default_photo_json = COALESCE(taxa.default_photo_json, excluded.default_photo_json),
      observations_count = COALESCE(excluded.observations_count, taxa.observations_count),
      conservation_status_json = COALESCE(excluded.conservation_status_json, taxa.conservation_status_json)
  `);

  const upsertObs = db.prepare(`
    INSERT OR IGNORE INTO observations
      (id, source, taxon_id, uri, lat, lng, place_ids, month, day, has_sound, license_code, photos_json, sounds_json, added_at)
    VALUES (?, 'inat', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const linkPackObs = db.prepare(
    'INSERT OR IGNORE INTO pack_observations (pack_id, obs_id, taxon_id) VALUES (?, ?, ?)'
  );

  const checkExistingObs = db.prepare('SELECT id FROM observations WHERE id = ?');
  const existingPackObsStmt = db.prepare('SELECT obs_id FROM pack_observations WHERE pack_id = ?');

  const publishSnapshot = async ({ isCheckpoint = false } = {}) => {
    const totalObs = db.prepare('SELECT COUNT(*) AS c FROM observations').get().c;
    const totalTaxa = db.prepare('SELECT COUNT(*) AS c FROM taxa').get().c;
    const totalLinks = db.prepare('SELECT COUNT(*) AS c FROM pack_observations').get().c;
    const builtAt = new Date().toISOString();

    const insertMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
    insertMeta.run('schemaVersion', String(CORPUS_SCHEMA_VERSION));
    insertMeta.run('licenseMode', args.licenseMode);
    insertMeta.run('builtAt', builtAt);
    insertMeta.run('observationsCount', String(totalObs));
    insertMeta.run('taxaCount', String(totalTaxa));

    const previewsMap = {};
    for (const row of db.prepare('SELECT pack_id, photos_json FROM pack_previews').all()) {
      try {
        previewsMap[row.pack_id] = JSON.parse(row.photos_json);
      } catch {
        // ignore
      }
    }

    if (!r2 || args.dryRun) {
      if (!isCheckpoint) {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        db.exec('PRAGMA journal_mode = DELETE;');
        db.exec('VACUUM;');
        db.exec('ANALYZE;');
      }
      return { totalObs, totalTaxa, totalLinks };
    }

    const snapshotPath = isCheckpoint ? `${args.dbPath}.checkpoint.sqlite` : args.dbPath;
    if (isCheckpoint) {
      await fsp.unlink(snapshotPath).catch(() => {});
      db.exec(`VACUUM INTO '${snapshotPath.replace(/'/g, "''")}'`);
    } else {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      db.exec('PRAGMA journal_mode = DELETE;');
      db.exec('VACUUM;');
      db.exec('ANALYZE;');
      db.close();
    }

    try {
      const rawBuffer = await fsp.readFile(snapshotPath);
      const uploaded = await r2.putGzipBuffer('snapshots/v1/corpus-v1.sqlite.gz', rawBuffer, {
        cacheControl: 'public, max-age=3600, stale-while-revalidate=86400',
      });
      await r2.putJson('snapshots/v1/previews.json', {
        version: 1,
        updatedAt: builtAt,
        packs: previewsMap,
      });

      const manifest = existingManifest || { schemaVersion: 1 };
      manifest.updatedAt = builtAt;
      manifest.licenseMode = args.licenseMode;
      manifest.corpus = {
        key: 'snapshots/v1/corpus-v1.sqlite.gz',
        url: `${r2Config.publicBaseUrl}/snapshots/v1/corpus-v1.sqlite.gz`,
        sha256: uploaded.rawSha256,
        gzipBytes: uploaded.bytes,
        rawBytes: uploaded.rawBytes,
        observationsCount: totalObs,
        taxaCount: totalTaxa,
        packLinksCount: totalLinks,
        builtAt,
      };
      manifest.previews = {
        key: 'snapshots/v1/previews.json',
        url: `${r2Config.publicBaseUrl}/snapshots/v1/previews.json`,
        packCount: Object.keys(previewsMap).length,
      };
      manifest.media = {
        trackedBytes: mirror.totalTrackedBytes,
        softCapGb: args.softCapGb,
        softCapReached: mirror.softCapReached,
      };
      existingManifest = manifest;
      await r2.putJson('snapshots/v1/manifest.json', manifest);
      console.info(
        `[harvester] ${isCheckpoint ? 'Checkpoint' : 'Uploaded'} corpus-v1.sqlite.gz (${(uploaded.bytes / 1024 / 1024).toFixed(2)} MB gz, obs=${totalObs}, taxa=${totalTaxa}, sha256=${uploaded.rawSha256.slice(0, 12)})`
      );
    } finally {
      if (isCheckpoint) {
        await fsp.unlink(snapshotPath).catch(() => {});
      }
    }

    return { totalObs, totalTaxa, totalLinks };
  };

  let dbClosed = false;
  try {
    if (args.backfillRarity) {
      const limitClause = args.backfillLimit > 0 ? ` LIMIT ${args.backfillLimit}` : '';
      const missingRows = db
        .prepare(`SELECT id FROM taxa WHERE observations_count IS NULL ORDER BY id ASC${limitClause}`)
        .all();
      const missingIds = missingRows.map((r) => Number(r.id)).filter((n) => Number.isFinite(n) && n > 0);
      console.info(`[backfill-rarity] Found ${missingIds.length} taxa needing observations_count / IUCN backfill`);

      const updateRarity = db.prepare(`
        UPDATE taxa
        SET observations_count = COALESCE(?, observations_count),
            conservation_status_json = COALESCE(?, conservation_status_json)
        WHERE id = ?
      `);

      let updated = 0;
      let iucnPopulated = 0;
      const chunkSize = 30;
      for (let i = 0; i < missingIds.length; i += chunkSize) {
        const chunk = missingIds.slice(i, i + chunkSize);
        const resp = await fetcher.getJson(`/taxa/${chunk.join(',')}`, { per_page: chunkSize });
        const results = Array.isArray(resp?.results) ? resp.results : [];
        const returnedIds = new Set();

        db.exec('BEGIN TRANSACTION;');
        for (const t of results) {
          if (!t?.id) continue;
          const tid = Number(t.id);
          returnedIds.add(tid);
          const obsCount = normalizeObsCount(t.observations_count) ?? 0;
          const csJson = compactConservationStatus(t);
          if (csJson) iucnPopulated += 1;
          updateRarity.run(obsCount, csJson, tid);
          updated += 1;
        }
        // Mark taxa not returned by iNat as 0 so repeated runs do not re-query them endlessly
        for (const tid of chunk) {
          if (!returnedIds.has(tid)) {
            updateRarity.run(0, null, tid);
          }
        }
        db.exec('COMMIT;');

        const batchNum = Math.floor(i / chunkSize) + 1;
        const totalBatches = Math.ceil(missingIds.length / chunkSize);
        if (batchNum % 10 === 0 || batchNum === totalBatches) {
          console.info(
            `[backfill-rarity] batch ${batchNum}/${totalBatches} — updated=${updated}/${missingIds.length}, iucn=${iucnPopulated}, iNatReqs=${fetcher.requestCount}`
          );
        }
      }

      const summary = await publishSnapshot({ isCheckpoint: false });
      if (r2 && !args.dryRun) dbClosed = true;
      console.info(
        `[backfill-rarity] Done: updated=${updated}, iucn=${iucnPopulated}, totalTaxa=${summary.totalTaxa}, iNatReqs=${fetcher.requestCount}`
      );
      return;
    }

    let packsProcessed = 0;
    for (const pack of selectedPacks) {
      const existingIds = new Set(existingPackObsStmt.all(pack.id).map((r) => Number(r.obs_id)));
      const effectiveMode = existingIds.size < 40 ? 'bootstrap' : args.mode;

      const freshObs = await fetchPackObservations({
        pack,
        mode: effectiveMode,
        growPerPack: args.growPerPack,
        licenseMode: args.licenseMode,
        fetcher,
        existingObsIdsForPack: existingIds,
        logger: console,
      });

      const requireSound = pack.api_params?.sounds === 'true' || pack.api_params?.sounds === true;
      const toLinkExisting = [];
      const toMirror = [];
      for (const obs of freshObs) {
        if (checkExistingObs.get(obs.id)) {
          toLinkExisting.push(obs);
        } else {
          toMirror.push(obs);
        }
      }

      // Parallelize WebP/audio mirroring across 6 concurrent workers (static CDN, zero iNat API pressure)
      const mirroredEntries = await runWithConcurrency(toMirror, args.mediaConcurrency, async (obs) => {
        const mirroredPhotos = [];
        for (const photo of obs.photos) {
          const m = await mirror.mirrorPhoto(photo);
          if (m) mirroredPhotos.push(m);
        }
        if (mirroredPhotos.length === 0) return null;

        const mirroredSounds = [];
        for (const sound of obs.sounds) {
          const s = await mirror.mirrorSound(sound);
          if (s) mirroredSounds.push(s);
        }
        if (requireSound && mirroredSounds.length === 0) return null;

        const licenseCode = pickObservationLicenseCode({
          photos: mirroredPhotos,
          sounds: mirroredSounds,
        });
        if (!licenseCode) return null;

        return { obs, mirroredPhotos, mirroredSounds, licenseCode };
      });

      const touchedTaxonIds = new Set();
      const now = Date.now();

      db.exec('BEGIN TRANSACTION;');
      for (const obs of toLinkExisting) {
        linkPackObs.run(pack.id, obs.id, obs.taxon_id);
        touchedTaxonIds.add(obs.taxon_id);
      }
      for (const entry of mirroredEntries) {
        if (!entry) continue;
        const { obs, mirroredPhotos, mirroredSounds, licenseCode } = entry;
        const taxon = obs.taxon || {};
        const firstPhoto = Array.isArray(mirroredPhotos) && mirroredPhotos[0] ? mirroredPhotos[0] : null;
        const defaultPhotoJson = firstPhoto
          ? JSON.stringify({
              url: firstPhoto.url || firstPhoto.medium_url,
              medium_url: firstPhoto.medium_url || firstPhoto.url,
              small_url: firstPhoto.small_url || firstPhoto.medium_url || firstPhoto.url,
              square_url: firstPhoto.square_url || firstPhoto.small_url || firstPhoto.medium_url,
              attribution: firstPhoto.attribution || null,
              license_code: firstPhoto.license_code || null,
            })
          : null;
        upsertTaxonBasic.run(
          obs.taxon_id,
          taxon.name || `Taxon ${obs.taxon_id}`,
          taxon.rank || 'species',
          taxon.iconic_taxon_id || null,
          encodeIdCsv(taxon.ancestor_ids || []),
          '[]',
          taxon.preferred_common_name || null,
          taxon.wikipedia_url || null,
          defaultPhotoJson,
          normalizeObsCount(taxon.observations_count),
          compactConservationStatus(taxon)
        );

        upsertObs.run(
          obs.id,
          obs.taxon_id,
          obs.uri,
          obs.lat,
          obs.lng,
          encodeIdCsv(obs.place_ids),
          obs.month,
          obs.day,
          mirroredSounds.length > 0 ? 1 : 0,
          licenseCode,
          JSON.stringify(mirroredPhotos),
          JSON.stringify(mirroredSounds),
          now
        );

        linkPackObs.run(pack.id, obs.id, obs.taxon_id);
        touchedTaxonIds.add(obs.taxon_id);
      }
      db.exec('COMMIT;');

      if (touchedTaxonIds.size > 0) {
        await enrichTaxaTrilingual(db, Array.from(touchedTaxonIds), {
          fetcher,
          taxonomyDb,
          logger: console,
        });
      }

      await computeConfusionEdgesForPack(db, pack.id, {
        fetcher,
        skipSimilarApi: args.skipSimilar,
        maxSimilarPerPack: args.maxSimilarPerPack,
      });

      refreshPackPreview(db, pack.id);
      packsProcessed += 1;

      if (
        r2 &&
        !args.dryRun &&
        args.checkpointEvery > 0 &&
        packsProcessed < selectedPacks.length &&
        packsProcessed % args.checkpointEvery === 0
      ) {
        await publishSnapshot({ isCheckpoint: true });
      }
    }

    const summary = await publishSnapshot({ isCheckpoint: false });
    if (r2 && !args.dryRun) dbClosed = true;

    console.info(
      `[harvester] Done: totalObs=${summary.totalObs}, totalTaxa=${summary.totalTaxa}, packLinks=${summary.totalLinks}, iNatReqs=${fetcher.requestCount}, media=${JSON.stringify(mirror.stats)}`
    );
  } finally {
    if (!dbClosed) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
    try {
      taxonomyDb?.close();
    } catch {
      // ignore
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[harvester] Fatal error:', err);
    process.exit(1);
  });
}
