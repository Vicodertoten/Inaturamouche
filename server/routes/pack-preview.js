// server/routes/pack-preview.js
// Returns preview thumbnails (4 species photos) for packs, with batch endpoint and disk persistence.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { config, getMediaLicenseParams } from '../config/index.js';
import { findPackById } from '../packs/index.js';
import { fetchInatJSON } from '../services/iNaturalistClient.js';
import { getCorpusPreviewForPack } from '../services/corpusStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');

const router = Router();

// In-memory cache: { [packId]: { photos: [...], fetchedAt: timestamp, expiresAt: timestamp } }
const previewCache = new Map();
const inFlightPreviewRequests = new Map();
const EMPTY_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes for empty previews
const MAX_PHOTOS = 4;
const MAX_BATCH_IDS = 40;
const BATCH_FETCH_CONCURRENCY = 4;
const HTTP_MAX_AGE_WITH_PHOTOS_S = 60 * 60;
const HTTP_MAX_AGE_EMPTY_S = 5 * 60;
const LIST_SAMPLE_SIZE = 10;
const LIST_CHUNK_SIZE = 6;
const DYNAMIC_PER_PAGE = 6;
const DISK_FLUSH_DEBOUNCE_MS = 3000;
const INAT_SIZE_TOKEN_RE = /(square|small|medium|large|original)(?=(?:\.[^/?#]+)?(?:[?#]|$))/i;

let persistFlushTimer = null;
let persistWriteLock = Promise.resolve();

function resolveStorePath(target) {
  if (path.isAbsolute(target)) return target;
  return path.resolve(projectRoot, target);
}

function runPersistExclusive(task) {
  const next = persistWriteLock.then(task, task);
  persistWriteLock = next.catch(() => {});
  return next;
}

async function writePreviewStoreToDisk({
  storeFile = resolveStorePath(config.packPreviewStoreFile),
  maxAgeMs = config.packPreviewDiskMaxAgeMs,
  logger,
} = {}) {
  const now = Date.now();
  const entries = {};
  for (const [packId, entry] of previewCache.entries()) {
    if (!Array.isArray(entry?.photos) || entry.photos.length === 0) continue;
    const fetchedAt = Number(entry.fetchedAt || 0);
    if (!fetchedAt || now - fetchedAt >= maxAgeMs) continue;
    entries[packId] = {
      photos: entry.photos,
      fetchedAt,
    };
  }

  const tmpPath = `${storeFile}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.mkdir(path.dirname(storeFile), { recursive: true });
    await fs.writeFile(
      tmpPath,
      JSON.stringify({ version: 1, updatedAt: now, entries }),
      'utf8'
    );
    await fs.rename(tmpPath, storeFile);
  } catch (err) {
    try {
      await fs.unlink(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    logger?.warn?.({ error: err?.message, storeFile }, 'Failed to persist pack previews to disk');
  }
}

export async function flushPackPreviewStore(opts = {}) {
  if (persistFlushTimer) {
    clearTimeout(persistFlushTimer);
    persistFlushTimer = null;
  }
  return runPersistExclusive(() => writePreviewStoreToDisk(opts));
}

function schedulePreviewPersist({ logger } = {}) {
  if (!config.packPreviewPersistEnabled) return;
  if (persistFlushTimer) return;
  persistFlushTimer = setTimeout(() => {
    persistFlushTimer = null;
    void flushPackPreviewStore({ logger });
  }, DISK_FLUSH_DEBOUNCE_MS);
  if (typeof persistFlushTimer.unref === 'function') persistFlushTimer.unref();
}

export async function hydratePackPreviewsFromDisk({
  enabled = config.packPreviewPersistEnabled,
  storeFile = resolveStorePath(config.packPreviewStoreFile),
  freshTtlMs = config.packPreviewCacheTtlMs,
  maxAgeMs = config.packPreviewDiskMaxAgeMs,
  logger,
} = {}) {
  const stats = { loaded: 0, fresh: 0, stale: 0, skipped: 0 };
  if (!enabled) return stats;

  let raw;
  try {
    raw = await fs.readFile(storeFile, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      logger?.warn?.({ error: err?.message, storeFile }, 'Failed to read persisted pack previews');
    }
    return stats;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    logger?.warn?.({ error: err?.message, storeFile }, 'Invalid JSON in persisted pack previews');
    return stats;
  }

  const entries = parsed?.entries && typeof parsed.entries === 'object' ? parsed.entries : {};
  const now = Date.now();

  for (const [packId, item] of Object.entries(entries)) {
    const photos = Array.isArray(item?.photos)
      ? item.photos.filter((p) => typeof p?.url === 'string' && p.url.length > 0).slice(0, MAX_PHOTOS)
      : [];
    const fetchedAt = Number(item?.fetchedAt || 0);
    if (!photos.length || !fetchedAt || now - fetchedAt >= maxAgeMs) {
      stats.skipped++;
      continue;
    }

    const expiresAt = fetchedAt + freshTtlMs;
    previewCache.set(packId, { photos, fetchedAt, expiresAt });
    stats.loaded++;
    if (now < expiresAt) stats.fresh++;
    else stats.stale++;
  }

  if (stats.loaded > 0) {
    logger?.info?.(
      { ...stats, storeFile },
      `Hydrated ${stats.loaded} pack previews from disk (${stats.fresh} fresh, ${stats.stale} stale)`
    );
  }
  return stats;
}

export function resetPackPreviewCacheForTests() {
  if (persistFlushTimer) {
    clearTimeout(persistFlushTimer);
    persistFlushTimer = null;
  }
  previewCache.clear();
  inFlightPreviewRequests.clear();
}

function setPreviewHeaders(res, photos, state) {
  const hasPhotos = Array.isArray(photos) && photos.length > 0;
  const maxAge = hasPhotos ? HTTP_MAX_AGE_WITH_PHOTOS_S : HTTP_MAX_AGE_EMPTY_S;
  res.set('Cache-Control', `public, max-age=${maxAge}, stale-while-revalidate=${maxAge * 2}`);
  res.set('X-Preview-Cache', state);
}

function shuffle(items) {
  return [...items].sort(() => Math.random() - 0.5);
}

function toPreviewSizedUrl(url, size = 'small') {
  if (!url) return '';
  if (!INAT_SIZE_TOKEN_RE.test(url)) return url;
  return url.replace(INAT_SIZE_TOKEN_RE, size);
}

function mapTaxonToPhoto(taxon) {
  const baseUrl =
    taxon?.default_photo?.small_url ||
    taxon?.default_photo?.square_url ||
    taxon?.default_photo?.medium_url ||
    taxon?.default_photo?.url ||
    '';
  if (!baseUrl) return null;
  return {
    url: toPreviewSizedUrl(baseUrl, 'small'),
    attribution: taxon?.default_photo?.attribution || '',
    name: taxon.preferred_common_name || taxon.name || '',
  };
}

function uniqueByUrl(photos) {
  const seen = new Set();
  const out = [];
  for (const photo of photos) {
    if (!photo?.url || seen.has(photo.url)) continue;
    seen.add(photo.url);
    out.push(photo);
    if (out.length >= MAX_PHOTOS) break;
  }
  return out;
}

/**
 * Fetch 4 representative photos for a pack from iNaturalist.
 */
async function fetchPackPhotos(pack, { logger, requestId } = {}) {
  if (pack.type === 'list' && Array.isArray(pack.taxa_ids) && pack.taxa_ids.length > 0) {
    const sampledIds = shuffle(pack.taxa_ids).slice(0, LIST_SAMPLE_SIZE);
    const foundPhotos = [];

    for (let i = 0; i < sampledIds.length; i += LIST_CHUNK_SIZE) {
      const chunk = sampledIds.slice(i, i + LIST_CHUNK_SIZE);
      if (!chunk.length) continue;
      const data = await fetchInatJSON(
        `https://api.inaturalist.org/v1/taxa/${chunk.join(',')}`,
        {},
        { logger, requestId, label: 'pack-preview-list' }
      );
      const batchPhotos = (data?.results || [])
        .map(mapTaxonToPhoto)
        .filter(Boolean);
      foundPhotos.push(...batchPhotos);
      if (uniqueByUrl(foundPhotos).length >= MAX_PHOTOS) break;
    }

    return uniqueByUrl(foundPhotos);
  }

  if (pack.type === 'dynamic' && pack.api_params) {
    const includeSounds = pack.api_params.sounds === 'true' || pack.api_params.sounds === true;
    const data = await fetchInatJSON(
      'https://api.inaturalist.org/v1/observations/species_counts',
      {
        ...pack.api_params,
        ...getMediaLicenseParams({ includeSounds }),
        per_page: DYNAMIC_PER_PAGE,
        photos: true,
        order: 'desc',
        order_by: 'observations_count',
      },
      { logger, requestId, label: 'pack-preview-dynamic' }
    );
    const photos = (data?.results || [])
      .map((item) => mapTaxonToPhoto(item?.taxon))
      .filter(Boolean);
    return uniqueByUrl(photos);
  }

  return [];
}

function cachePhotos(packId, photos, { logger } = {}) {
  const now = Date.now();
  const ttl = photos.length > 0 ? config.packPreviewCacheTtlMs : EMPTY_CACHE_TTL_MS;
  previewCache.set(packId, {
    photos,
    fetchedAt: now,
    expiresAt: now + ttl,
  });
  if (photos.length > 0) {
    schedulePreviewPersist({ logger });
  }
}

function refreshPackPreview(packId, pack, { logger, requestId } = {}) {
  const inFlight = inFlightPreviewRequests.get(packId);
  if (inFlight) return inFlight;

  const refreshPromise = fetchPackPhotos(pack, { logger, requestId })
    .then((photos) => {
      cachePhotos(packId, photos, { logger });
      return photos;
    })
    .finally(() => {
      if (inFlightPreviewRequests.get(packId) === refreshPromise) {
        inFlightPreviewRequests.delete(packId);
      }
    });

  inFlightPreviewRequests.set(packId, refreshPromise);
  return refreshPromise;
}

async function resolvePackPreview(id, { logger, requestId } = {}) {
  const pack = findPackById(id);
  if (!pack || pack.type === 'custom') {
    return { photos: [], state: 'EMPTY' };
  }

  // Fast path: R2 corpus previews (<1 ms, 0 iNat API calls)
  if (config.corpusR2Enabled) {
    const corpusPhotos = getCorpusPreviewForPack(id);
    if (corpusPhotos && corpusPhotos.length > 0) {
      return { photos: corpusPhotos.slice(0, MAX_PHOTOS), state: 'HIT' };
    }
  }

  const cached = previewCache.get(id);
  if (cached && Date.now() < cached.expiresAt) {
    return { photos: cached.photos, state: 'HIT' };
  }

  if (cached?.photos?.length > 0) {
    refreshPackPreview(id, pack, { logger, requestId }).catch((err) => {
      logger?.warn?.({ err, packId: id, requestId }, 'Pack preview background refresh failed');
    });
    return { photos: cached.photos, state: 'STALE' };
  }

  try {
    const joiningInFlight = inFlightPreviewRequests.has(id);
    const photos = await refreshPackPreview(id, pack, { logger, requestId });
    return { photos, state: joiningInFlight ? 'JOIN' : 'MISS' };
  } catch (err) {
    if (cached?.photos?.length) {
      logger?.warn?.({ err, packId: id, requestId }, 'Pack preview refresh failed, serving stale cache');
      return { photos: cached.photos, state: 'STALE' };
    }
    logger?.warn?.({ err, packId: id, requestId }, 'Pack preview unavailable, returning empty preview');
    cachePhotos(id, [], { logger });
    return { photos: [], state: 'ERROR' };
  }
}

// Batch endpoint: GET /api/packs/previews?ids=pack1,pack2,...
router.get('/api/packs/previews', async (req, res) => {
  const rawIds = String(req.query?.ids || '');
  const uniqueIds = [...new Set(
    rawIds
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== 'custom')
  )].slice(0, MAX_BATCH_IDS);

  if (uniqueIds.length === 0) {
    res.set('Cache-Control', 'public, max-age=300');
    return res.json({ previews: {} });
  }

  const previews = {};
  let missCount = 0;
  let hasAnyPhotos = false;

  // Bounded concurrency for any uncached packs
  let cursor = 0;
  const workerCount = Math.min(BATCH_FETCH_CONCURRENCY, uniqueIds.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < uniqueIds.length) {
      const idx = cursor++;
      const packId = uniqueIds[idx];
      const { photos, state } = await resolvePackPreview(packId, {
        logger: req.log,
        requestId: req.id,
      });
      previews[packId] = photos;
      if (photos.length > 0) hasAnyPhotos = true;
      if (state === 'MISS') missCount++;
    }
  });
  await Promise.all(workers);

  const maxAge = hasAnyPhotos ? HTTP_MAX_AGE_WITH_PHOTOS_S : HTTP_MAX_AGE_EMPTY_S;
  res.set('Cache-Control', `public, max-age=${maxAge}, stale-while-revalidate=${maxAge * 2}`);
  res.set('X-Preview-Cache', missCount === 0 ? 'HIT' : 'PARTIAL');
  return res.json({ previews });
});

router.get('/api/packs/:id/preview', async (req, res) => {
  const { id } = req.params;
  const { photos, state } = await resolvePackPreview(id, {
    logger: req.log,
    requestId: req.id,
  });
  if (state !== 'EMPTY') {
    setPreviewHeaders(res, photos, state);
  } else {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
  }
  return res.json({ photos });
});

export default router;
