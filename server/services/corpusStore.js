// server/services/corpusStore.js
// Read-only SQLite Living Biodiversity Lake reader (node:sqlite) synced from Cloudflare R2.
// Serves all 44 official packs + corpus-first custom packs in <10ms with <10 MB RAM on Fly 256 MB.

import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config/index.js';
import { decodeIdCsv } from '../../shared/corpusSchema.js';
import { createSeededRandom, shuffleFisherYates } from '../../lib/quiz-utils.js';
import {
  syncTaxonomyIndexFromManifest,
  isTaxonomyIndexReady,
  getTaxonomyIndexStatus,
  getTaxaDetailsLocal,
} from './taxonomyIndex.js';
import {
  syncSimilarityFromR2,
  isSimilarityStoreReady,
  getConfusionMapForTaxonIds,
} from './similarityStore.js';
import { appendVersionQuery, downloadGunzipVerifyToFile } from '../utils/streamDownload.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');

const VALID_LOCALES = new Set(['fr', 'en', 'nl']);
const PACK_SAMPLE_CACHE_MAX = 12;
const PACK_SAMPLE_CACHE_TTL_MS = 10 * 60 * 1000; // Rotate sample window from full corpus every 10 min

let dbInstance = null;
let dbPathLoaded = null;
let dbMeta = null;
let dbHasRarityColumns = false;
let lastManifestEtag = null;
let previewsCache = new Map();
let syncInFlight = null;
const packSampleCache = new Map(); // `${packId}:${locale}` -> { pool, expiresAt }

function resolveDbPath(target = config.corpusDbPath) {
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
    dbHasRarityColumns = false;
  }
  packSampleCache.clear();
}

export function closeCorpusStore() {
  closeDbQuietly();
  previewsCache.clear();
  lastManifestEtag = null;
}

export function openCorpusStore(dbPath = resolveDbPath(), { logger } = {}) {
  if (!fs.existsSync(dbPath)) {
    return false;
  }

  closeDbQuietly();
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA cache_size = -4000;'); // ~4 MB SQLite page cache ceiling
    db.exec('PRAGMA temp_store = MEMORY;');

    const metaRows = db.prepare('SELECT key, value FROM meta').all();
    const meta = {};
    for (const row of metaRows) {
      meta[row.key] = row.value;
    }

    // Hydrate previews map directly from SQLite table
    const nextPreviews = new Map();
    const previewRows = db.prepare('SELECT pack_id, photos_json FROM pack_previews').all();
    for (const row of previewRows) {
      try {
        const parsed = JSON.parse(row.photos_json);
        if (Array.isArray(parsed) && parsed.length > 0) {
          nextPreviews.set(row.pack_id, parsed);
        }
      } catch {
        // skip malformed preview row
      }
    }

    const taxaCols = new Set(
      db
        .prepare('PRAGMA table_info(taxa)')
        .all()
        .map((c) => c.name)
    );
    const hasRarityColumns =
      taxaCols.has('observations_count') && taxaCols.has('conservation_status_json');

    dbInstance = db;
    dbPathLoaded = dbPath;
    dbMeta = meta;
    dbHasRarityColumns = hasRarityColumns;
    if (nextPreviews.size > 0) {
      previewsCache = nextPreviews;
    }

    logger?.info?.(
      {
        dbPath,
        observationsCount: Number(meta.observationsCount || 0),
        taxaCount: Number(meta.taxaCount || 0),
        previewsCount: previewsCache.size,
        hasRarityColumns,
      },
      'Corpus SQLite store opened'
    );
    return true;
  } catch (err) {
    logger?.warn?.({ error: err?.message, dbPath }, 'Failed to open corpus SQLite store');
    closeDbQuietly();
    return false;
  }
}

export function isCorpusStoreReady() {
  return Boolean(dbInstance);
}

export function getCorpusStoreStatus() {
  return {
    ready: Boolean(dbInstance),
    dbPath: dbPathLoaded,
    observationsCount: Number(dbMeta?.observationsCount || 0),
    taxaCount: Number(dbMeta?.taxaCount || 0),
    builtAt: dbMeta?.builtAt || null,
    previewsCount: previewsCache.size,
  };
}

export function getCorpusPreviewForPack(packId) {
  if (!packId) return null;
  const photos = previewsCache.get(packId);
  return Array.isArray(photos) && photos.length > 0 ? photos : null;
}

function buildDefaultPhotoFromObsPhoto(photo) {
  if (!photo || typeof photo !== 'object') return null;
  const medium = photo.medium_url || photo.url || photo.small_url || photo.square_url || null;
  if (!medium) return null;
  const small = photo.small_url || medium;
  const square = photo.square_url || small;
  return {
    url: photo.url || medium,
    medium_url: medium,
    small_url: small,
    square_url: square,
    attribution: photo.attribution || null,
    license_code: photo.license_code || null,
  };
}

function getTaxaSelectColumns() {
  const base =
    'id, name, rank, iconic_taxon_id, ancestor_ids, ancestors_json, name_fr, name_en, name_nl, wikipedia_url, default_photo_json';
  return dbHasRarityColumns ? `${base}, observations_count, conservation_status_json` : base;
}

/**
 * Resolve a single taxon by ID directly from local corpus-v1.sqlite (<0.2ms, 0 iNat calls),
 * hydrating localized ancestors from taxonomy-v1.sqlite and deriving `default_photo` from R2 observations when absent.
 */
export function getTaxonByIdLocal(taxonId, locale = 'fr') {
  if (!dbInstance) return null;
  const numericId = Number.parseInt(String(taxonId ?? ''), 10);
  if (!Number.isFinite(numericId) || numericId <= 0) return null;

  const row = dbInstance
    .prepare(
      `SELECT ${getTaxaSelectColumns()}
       FROM taxa WHERE id = ?`
    )
    .get(numericId);
  if (!row) return null;

  let ancestorDetailsMap = null;
  if ((!row.ancestors_json || row.ancestors_json === '[]') && isTaxonomyIndexReady()) {
    const ancestorIds = decodeIdCsv(row.ancestor_ids).filter((aid) => aid !== row.id);
    if (ancestorIds.length > 0) {
      ancestorDetailsMap = getTaxaDetailsLocal(ancestorIds, locale);
    }
  }
  const hydrated = hydrateTaxonRow(row, locale, ancestorDetailsMap);

  if (!hydrated.default_photo) {
    try {
      const obsRow = dbInstance
        .prepare('SELECT photos_json FROM observations WHERE taxon_id = ? LIMIT 1')
        .get(numericId);
      if (obsRow?.photos_json) {
        const photos = JSON.parse(obsRow.photos_json);
        if (Array.isArray(photos) && photos[0]) {
          hydrated.default_photo = buildDefaultPhotoFromObsPhoto(photos[0]);
        }
      }
    } catch {
      // ignore fallback photo parse errors
    }
  }

  return hydrated;
}

/**
 * Fetch manifest.json from R2 (ETag-cached) and atomically sync corpus-v1.sqlite.gz,
 * previews.json, and taxonomy-v1.sqlite.gz to /data.
 */
export async function syncFromR2Manifest({ logger, force = false } = {}) {
  if (!config.corpusR2Enabled && !config.taxonomyDbEnabled && !config.similarityDbEnabled && !force) {
    return { corpusReady: Boolean(dbInstance), taxonomyReady: false, similarityReady: false };
  }
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    const targetPath = resolveDbPath();
    const shaFile = `${targetPath}.sha256`;

    // Instant boot from existing local disk copy if present
    if (config.corpusR2Enabled && !dbInstance && fs.existsSync(targetPath)) {
      openCorpusStore(targetPath, { logger });
    }

    const manifestUrl = `${config.snapshotsBaseUrl}/manifest.json`;
    let manifest = null;
    let candidateEtag = null;
    try {
      const headers = { 'User-Agent': 'iNaturaQuizz-API/2.0' };
      if (lastManifestEtag && !force) {
        headers['If-None-Match'] = lastManifestEtag;
      }
      const res = await fetch(manifestUrl, { headers });
      if (res.status === 304) {
        // Always check standalone similarity-manifest.json even when main manifest.json is 304
        const similarityReady = await syncSimilarityFromR2({ logger, force });
        return { corpusReady: Boolean(dbInstance), notModified: true, similarityReady };
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${manifestUrl}`);
      }
      candidateEtag = res.headers.get('etag') || null;
      manifest = await res.json();
    } catch (err) {
      logger?.warn?.({ error: err?.message, manifestUrl }, 'Failed to fetch R2 manifest');
      const similarityReady = await syncSimilarityFromR2({ logger, force });
      return { corpusReady: Boolean(dbInstance), similarityReady, error: err?.message };
    }

    // Sync previews.json quickly if available (with cache-bust token)
    if (config.corpusR2Enabled && manifest?.previews?.url) {
      try {
        const previewsUrl = appendVersionQuery(
          manifest.previews.url,
          manifest.previews.sha256 || manifest.generatedAt || manifest.corpus?.sha256
        );
        const pRes = await fetch(previewsUrl, {
          headers: { 'User-Agent': 'iNaturaQuizz-API/2.0' },
        });
        if (pRes.ok) {
          const pData = await pRes.json();
          const packsObj = pData?.packs && typeof pData.packs === 'object' ? pData.packs : {};
          const nextMap = new Map();
          for (const [packId, photos] of Object.entries(packsObj)) {
            if (Array.isArray(photos) && photos.length > 0) {
              nextMap.set(packId, photos);
            }
          }
          if (nextMap.size > 0) previewsCache = nextMap;
        }
      } catch (err) {
        logger?.warn?.({ error: err?.message }, 'Failed to sync R2 previews.json');
      }
    }

    // Sync corpus-v1.sqlite.gz if sha256 changed
    let corpusSyncedOk = true;
    if (config.corpusR2Enabled && manifest?.corpus?.url) {
      const expectedSha = String(manifest.corpus.sha256 || '').trim();
      let currentSha = '';
      try {
        currentSha = (await fsp.readFile(shaFile, 'utf8')).trim();
      } catch {
        currentSha = '';
      }

      if (!dbInstance || !expectedSha || currentSha !== expectedSha) {
        const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
        try {
          await downloadGunzipVerifyToFile(manifest.corpus.url, tmpPath, { expectedSha });
          closeDbQuietly();
          await fsp.rename(tmpPath, targetPath);
          if (expectedSha) {
            await fsp.writeFile(shaFile, expectedSha, 'utf8');
          }
          corpusSyncedOk = openCorpusStore(targetPath, { logger });
        } catch (err) {
          corpusSyncedOk = false;
          await fsp.unlink(tmpPath).catch(() => {});
          logger?.warn?.({ error: err?.message, url: manifest.corpus.url }, 'Corpus DB sync from R2 failed');
          if (!dbInstance && fs.existsSync(targetPath)) {
            openCorpusStore(targetPath, { logger });
          }
        }
      }
    }

    // Also sync taxonomy SQLite (same manifest) and standalone similarity SQLite (own manifest)
    const [taxonomyReady, similarityReady] = await Promise.all([
      syncTaxonomyIndexFromManifest(manifest, { logger, force }),
      syncSimilarityFromR2({ logger, force }),
    ]);

    // Only commit manifest ETag after both corpus and taxonomy match expected SHAs,
    // so transient CDN/network errors automatically retry on the next poll.
    const expectedTaxSha = String(manifest?.taxonomy?.sha256 || '').trim();
    const taxonomySyncedOk =
      !config.taxonomyDbEnabled ||
      !manifest?.taxonomy?.url ||
      (taxonomyReady && (!expectedTaxSha || getTaxonomyIndexStatus().sha256 === expectedTaxSha));

    if (candidateEtag && corpusSyncedOk && taxonomySyncedOk) {
      lastManifestEtag = candidateEtag;
    }

    return { corpusReady: Boolean(dbInstance), taxonomyReady, similarityReady };
  })().finally(() => {
    syncInFlight = null;
  });

  return syncInFlight;
}

function hydrateTaxonRow(row, locale, ancestorDetailsMap = null) {
  const effectiveLocale = VALID_LOCALES.has(locale) ? locale : 'fr';
  const localizedName =
    effectiveLocale === 'fr'
      ? row.name_fr || row.name_en || null
      : effectiveLocale === 'nl'
        ? row.name_nl || row.name_en || null
        : row.name_en || row.name_fr || null;

  const ancestorIds = decodeIdCsv(row.ancestor_ids);
  let ancestors = [];
  try {
    const parsedAnc = JSON.parse(row.ancestors_json || '[]');
    if (Array.isArray(parsedAnc) && parsedAnc.length > 0) {
      ancestors = parsedAnc.map((a) => ({
        id: a.id,
        name: a.name,
        rank: a.rank,
        preferred_common_name: a.names?.[effectiveLocale] || a.names?.en || null,
      }));
    }
  } catch {
    ancestors = [];
  }

  // Fallback hydration from local taxonomy-v1.sqlite (<0.5ms batched) when ancestors_json is empty
  if (ancestors.length === 0 && ancestorDetailsMap && ancestorIds.length > 0) {
    ancestors = ancestorIds
      .filter((aid) => aid !== row.id)
      .map((aid) => ancestorDetailsMap.get(String(aid)))
      .filter(Boolean)
      .map((a) => ({
        id: a.id,
        name: a.name,
        rank: a.rank,
        preferred_common_name: a.preferred_common_name || null,
      }));
  }

  let defaultPhoto = null;
  if (row.default_photo_json) {
    try {
      defaultPhoto = JSON.parse(row.default_photo_json);
    } catch {
      defaultPhoto = null;
    }
  }

  let conservationStatus = null;
  if (row.conservation_status_json) {
    try {
      const parsed = JSON.parse(row.conservation_status_json);
      if (parsed && typeof parsed === 'object') {
        conservationStatus = parsed;
      }
    } catch {
      conservationStatus = null;
    }
  }

  const rawObsCount = row.observations_count;
  const observationsCount =
    rawObsCount !== null && rawObsCount !== undefined && Number.isFinite(Number(rawObsCount)) && Number(rawObsCount) > 0
      ? Number(rawObsCount)
      : null;

  return {
    id: row.id,
    name: row.name,
    preferred_common_name: localizedName,
    common_name: localizedName,
    english_common_name: row.name_en || null,
    rank: row.rank || 'species',
    iconic_taxon_id: row.iconic_taxon_id || null,
    ancestor_ids: ancestorIds,
    ancestors,
    wikipedia_url: row.wikipedia_url || null,
    url: `https://www.inaturalist.org/taxa/${row.id}`,
    default_photo: defaultPhoto,
    observations_count: observationsCount,
    conservation_status: conservationStatus,
  };
}

function hydrateObservationRow(row, taxonObj) {
  let photos = [];
  let sounds = [];
  try {
    photos = JSON.parse(row.photos_json || '[]');
  } catch {
    photos = [];
  }
  try {
    sounds = JSON.parse(row.sounds_json || '[]');
  } catch {
    sounds = [];
  }
  if (!Array.isArray(photos) || photos.length === 0) return null;

  return {
    id: row.id,
    uri: row.uri || `https://www.inaturalist.org/observations/${row.id}`,
    photos,
    sounds: Array.isArray(sounds) ? sounds : [],
    observedMonthDay: row.month && row.day ? { month: row.month, day: row.day } : null,
    taxon: taxonObj,
  };
}

function buildHydratedPoolFromRows(db, obsRows, { locale = 'fr', source = 'r2-corpus' }) {
  if (!Array.isArray(obsRows) || obsRows.length === 0) return null;

  const uniqueTaxonIds = Array.from(new Set(obsRows.map((r) => Number(r.taxon_id)).filter(Boolean)));
  if (uniqueTaxonIds.length === 0) return null;

  const placeholders = uniqueTaxonIds.map(() => '?').join(',');
  const taxonRows = db
    .prepare(
      `SELECT ${getTaxaSelectColumns()}
       FROM taxa WHERE id IN (${placeholders})`
    )
    .all(...uniqueTaxonIds);

  // One batched local SQLite lookup to hydrate named ancestors (fr/en/nl) for taxa enriched via DwC-A
  let ancestorDetailsMap = null;
  if (isTaxonomyIndexReady()) {
    const missingAncestorIds = new Set();
    for (const row of taxonRows) {
      if (!row.ancestors_json || row.ancestors_json === '[]') {
        for (const aid of decodeIdCsv(row.ancestor_ids)) {
          if (aid !== row.id) missingAncestorIds.add(aid);
        }
      }
    }
    if (missingAncestorIds.size > 0) {
      ancestorDetailsMap = getTaxaDetailsLocal(Array.from(missingAncestorIds), locale);
    }
  }

  const taxaById = new Map();
  for (const row of taxonRows) {
    taxaById.set(String(row.id), hydrateTaxonRow(row, locale, ancestorDetailsMap));
  }

  const byTaxon = new Map();
  let observationCount = 0;

  for (const row of obsRows) {
    const tidStr = String(row.taxon_id);
    const taxonObj = taxaById.get(tidStr);
    if (!taxonObj) continue;
    const obs = hydrateObservationRow(row, taxonObj);
    if (!obs) continue;
    if (!taxonObj.default_photo && obs.photos[0]) {
      taxonObj.default_photo = buildDefaultPhotoFromObsPhoto(obs.photos[0]);
    }
    if (!byTaxon.has(tidStr)) byTaxon.set(tidStr, []);
    byTaxon.get(tidStr).push(obs);
    observationCount += 1;
  }

  const taxonList = Array.from(byTaxon.keys());
  if (taxonList.length === 0) return null;
  const taxonSet = new Set(taxonList);

  // Hydrate confusion map: prefer dedicated global similarity-v1.sqlite (tax + eco + inat),
  // falling back cleanly to corpus.confusion_edges when similarity DB is not yet synced.
  let confusionMap = isSimilarityStoreReady()
    ? getConfusionMapForTaxonIds(uniqueTaxonIds)
    : null;

  if (!confusionMap || confusionMap.size === 0) {
    confusionMap = new Map();
    const edgeRows = db
      .prepare(
        `SELECT target_taxon_id, candidate_taxon_id, score, closeness, source
         FROM confusion_edges
         WHERE target_taxon_id IN (${placeholders})
         ORDER BY target_taxon_id, score DESC`
      )
      .all(...uniqueTaxonIds);

    for (const edge of edgeRows) {
      const targetStr = String(edge.target_taxon_id);
      const candStr = String(edge.candidate_taxon_id);
      if (!taxonSet.has(targetStr) || !taxonSet.has(candStr) || targetStr === candStr) continue;
      if (!confusionMap.has(targetStr)) confusionMap.set(targetStr, []);
      const list = confusionMap.get(targetStr);
      if (list.length < 15) {
        list.push({
          tid: candStr,
          score: edge.score,
          closeness: edge.closeness,
          source: edge.source,
        });
      }
    }
  }

  const now = Date.now();
  return {
    timestamp: now,
    version: now,
    byTaxon,
    taxonList,
    taxonSet,
    taxaById,
    observationCount,
    confusionMap: confusionMap.size > 0 ? confusionMap : null,
    source,
  };
}

/**
 * Sample a diverse, balanced pool for an official pack from corpus-v1.sqlite (<5 ms, 0 iNat calls).
 */
export function samplePackPoolFromCorpus(packId, { locale = 'fr', maxObs = 240, bypassCache = false } = {}) {
  if (!dbInstance || !packId) return null;

  const effectiveLocale = VALID_LOCALES.has(locale) ? locale : 'fr';
  const cacheKey = `${packId}:${effectiveLocale}`;
  const now = Date.now();

  if (!bypassCache) {
    const cached = packSampleCache.get(cacheKey);
    if (cached && now < cached.expiresAt) {
      // LRU refresh
      packSampleCache.delete(cacheKey);
      packSampleCache.set(cacheKey, cached);
      return cached.pool;
    }
  }

  // Stratified per-species sampling: ensures rare species (1-2 obs) have equal sampling odds
  // alongside abundant species (10+ obs) while still filling up to maxObs when a pack has fewer species.
  const rows = dbInstance
    .prepare(
      `WITH ranked AS (
         SELECT
           o.id, o.taxon_id, o.uri, o.month, o.day, o.photos_json, o.sounds_json,
           ROW_NUMBER() OVER (PARTITION BY po.taxon_id ORDER BY RANDOM()) AS rn
         FROM pack_observations po
         JOIN observations o ON o.id = po.obs_id
         WHERE po.pack_id = ?
       )
       SELECT id, taxon_id, uri, month, day, photos_json, sounds_json
       FROM ranked
       ORDER BY rn ASC, RANDOM()
       LIMIT ?`
    )
    .all(packId, maxObs);

  const pool = buildHydratedPoolFromRows(dbInstance, rows, {
    locale: effectiveLocale,
    source: 'r2-corpus',
  });
  if (!pool) return null;

  if (!bypassCache) {
    packSampleCache.set(cacheKey, { pool, expiresAt: now + PACK_SAMPLE_CACHE_TTL_MS });
    while (packSampleCache.size > PACK_SAMPLE_CACHE_MAX) {
      const oldestKey = packSampleCache.keys().next().value;
      packSampleCache.delete(oldestKey);
    }
  }

  return pool;
}

/**
 * Corpus-first query for custom packs (taxon ancestry + bbox/place + month/day + sound).
 * Returns a hydrated pool if corpus coverage meets configured thresholds, otherwise null (fallback to iNat live).
 */
export function queryCustomPoolFromCorpus({
  taxonIds = [],
  excludeTaxa = [],
  placeIds = [],
  bbox = null,
  monthDayFilter = null,
  requireSound = false,
  locale = 'fr',
  minObs = config.customCorpusMinObs,
  minTaxa = config.customCorpusMinTaxa,
  maxObs = 240,
} = {}) {
  if (!dbInstance) return null;

  const where = [];
  const bind = [];

  const cleanTaxa = taxonIds.map((id) => Number.parseInt(String(id), 10)).filter((n) => Number.isFinite(n) && n > 0);
  if (cleanTaxa.length > 0) {
    const clauses = cleanTaxa.map(() => '(o.taxon_id = ? OR t.ancestor_ids LIKE ?)');
    where.push(`(${clauses.join(' OR ')})`);
    for (const id of cleanTaxa) {
      bind.push(id, `%,${id},%`);
    }
  }

  const cleanExclude = excludeTaxa
    .map((id) => Number.parseInt(String(id), 10))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (cleanExclude.length > 0) {
    for (const id of cleanExclude) {
      where.push('(o.taxon_id != ? AND t.ancestor_ids NOT LIKE ?)');
      bind.push(id, `%,${id},%`);
    }
  }

  const cleanPlaces = placeIds
    .map((id) => Number.parseInt(String(id), 10))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (cleanPlaces.length > 0) {
    const clauses = cleanPlaces.map(() => 'o.place_ids LIKE ?');
    where.push(`(${clauses.join(' OR ')})`);
    for (const pid of cleanPlaces) {
      bind.push(`%,${pid},%`);
    }
  }

  if (
    bbox &&
    Number.isFinite(Number(bbox.swlat)) &&
    Number.isFinite(Number(bbox.nelat)) &&
    Number.isFinite(Number(bbox.swlng)) &&
    Number.isFinite(Number(bbox.nelng))
  ) {
    where.push('o.lat BETWEEN ? AND ? AND o.lng BETWEEN ? AND ?');
    bind.push(Number(bbox.swlat), Number(bbox.nelat), Number(bbox.swlng), Number(bbox.nelng));
  }

  if (requireSound) {
    where.push('o.has_sound = 1');
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const queryLimit = monthDayFilter ? maxObs * 3 : maxObs;

  const rows = dbInstance
    .prepare(
      `WITH ranked AS (
         SELECT
           o.id, o.taxon_id, o.uri, o.month, o.day, o.photos_json, o.sounds_json,
           ROW_NUMBER() OVER (PARTITION BY o.taxon_id ORDER BY RANDOM()) AS rn
         FROM observations o
         JOIN taxa t ON t.id = o.taxon_id
         ${whereSql}
       )
       SELECT id, taxon_id, uri, month, day, photos_json, sounds_json
       FROM ranked
       ORDER BY rn ASC, RANDOM()
       LIMIT ?`
    )
    .all(...bind, queryLimit);

  const filteredRows = monthDayFilter?.predicate
    ? rows
        .filter((r) => r.month && r.day && monthDayFilter.predicate({ month: r.month, day: r.day }))
        .slice(0, maxObs)
    : rows;

  if (filteredRows.length < minObs) return null;

  const distinctTaxaCount = new Set(filteredRows.map((r) => r.taxon_id)).size;
  if (distinctTaxaCount < minTaxa) return null;

  return buildHydratedPoolFromRows(dbInstance, filteredRows, {
    locale,
    source: 'r2-corpus-custom',
  });
}

function extractUtcSeedCutoffMs(seed) {
  if (typeof seed !== 'string') return null;
  const match = seed.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return Date.UTC(year, month - 1, day, 0, 0, 0, 0);
}

/**
 * Deterministic Daily Challenge (`seed`) pool sampled from `corpus-v1.sqlite` (0 iNat calls).
 * Uses `ORDER BY o.id ASC` + seeded Fisher-Yates shuffle + optional UTC day cutoff so a mid-day
 * R2 refresh never changes the questions served for a given YYYY-MM-DD daily seed.
 */
export function sampleSeededPoolFromCorpus({
  packId = null,
  seed,
  locale = 'fr',
  maxObs = 200,
  minCutoffRows = 60,
} = {}) {
  if (!dbInstance || typeof seed !== 'string' || seed.trim().length === 0) return null;

  const effectiveLocale = VALID_LOCALES.has(locale) ? locale : 'fr';
  const cutoffMs = extractUtcSeedCutoffMs(seed);

  const queryRows = (useCutoff) => {
    if (packId) {
      return useCutoff && cutoffMs
        ? dbInstance
            .prepare(
              `SELECT o.id, o.taxon_id, o.uri, o.month, o.day, o.photos_json, o.sounds_json
               FROM pack_observations po
               JOIN observations o ON o.id = po.obs_id
               WHERE po.pack_id = ? AND o.added_at <= ?
               ORDER BY o.id ASC`
            )
            .all(packId, cutoffMs)
        : dbInstance
            .prepare(
              `SELECT o.id, o.taxon_id, o.uri, o.month, o.day, o.photos_json, o.sounds_json
               FROM pack_observations po
               JOIN observations o ON o.id = po.obs_id
               WHERE po.pack_id = ?
               ORDER BY o.id ASC`
            )
            .all(packId);
    }

    return useCutoff && cutoffMs
      ? dbInstance
          .prepare(
            `SELECT o.id, o.taxon_id, o.uri, o.month, o.day, o.photos_json, o.sounds_json
             FROM observations o
             WHERE o.added_at <= ?
             ORDER BY o.id ASC`
          )
          .all(cutoffMs)
      : dbInstance
          .prepare(
            `SELECT o.id, o.taxon_id, o.uri, o.month, o.day, o.photos_json, o.sounds_json
             FROM observations o
             ORDER BY o.id ASC`
          )
          .all();
  };

  let allRows = cutoffMs ? queryRows(true) : [];
  if (allRows.length < minCutoffRows) {
    allRows = queryRows(false);
  }
  if (allRows.length < config.quizChoices) return null;

  const seededRng = createSeededRandom(`${seed}|corpus|${packId || 'global'}`);
  const shuffled = shuffleFisherYates(allRows.slice(), seededRng);

  // Cap to 2 obs per species so seeded pools maximize taxonomic diversity deterministically
  const selected = [];
  const perTaxon = new Map();
  for (const row of shuffled) {
    const tid = Number(row.taxon_id);
    const count = perTaxon.get(tid) || 0;
    if (count >= 2) continue;
    perTaxon.set(tid, count + 1);
    selected.push(row);
    if (selected.length >= maxObs) break;
  }

  return buildHydratedPoolFromRows(dbInstance, selected, {
    locale: effectiveLocale,
    source: 'r2-corpus-seed',
  });
}

export default {
  openCorpusStore,
  closeCorpusStore,
  isCorpusStoreReady,
  getCorpusStoreStatus,
  getCorpusPreviewForPack,
  getTaxonByIdLocal,
  syncFromR2Manifest,
  samplePackPoolFromCorpus,
  sampleSeededPoolFromCorpus,
  queryCustomPoolFromCorpus,
};
