// server/services/observationPoolStore.js
// Persistent disk snapshot for observation pools (fast restarts + reduced iNaturalist calls).

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config/index.js';
import { questionCache } from '../cache/questionCache.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');

const STORE_VERSION = 1;
const FLUSH_DEBOUNCE_MS = 3000;

function resolveStorePath(target) {
  if (path.isAbsolute(target)) return target;
  return path.resolve(projectRoot, target);
}

/**
 * Rebuild a runtime observation pool object from a flat list of sanitized observations.
 *
 * @param {object[]} observations
 * @param {{ timestamp?: number, version?: number, source?: string }} [meta]
 * @returns {object|null}
 */
export function rehydratePoolFromObservations(
  observations,
  { timestamp = Date.now(), version = timestamp, source = 'inat' } = {}
) {
  if (!Array.isArray(observations) || observations.length === 0) return null;

  const byTaxon = new Map();
  let observationCount = 0;

  for (const obs of observations) {
    const tid = obs?.taxon?.id;
    if (!tid) continue;
    if (!Array.isArray(obs.photos) || obs.photos.length === 0) continue;
    const key = String(tid);
    if (!byTaxon.has(key)) byTaxon.set(key, []);
    byTaxon.get(key).push(obs);
    observationCount++;
  }

  const taxonList = Array.from(byTaxon.keys());
  if (taxonList.length === 0) return null;

  return {
    timestamp,
    version,
    byTaxon,
    taxonList,
    taxonSet: new Set(taxonList.map(String)),
    observationCount,
    confusionMap: null,
    source,
  };
}

/**
 * Determine whether a cache key / pool pair should be persisted to disk.
 *
 * @param {string} cacheKey
 * @param {object} pool
 * @returns {boolean}
 */
export function isPersistableObservationPool(cacheKey, pool) {
  if (typeof cacheKey !== 'string' || cacheKey.trim().length === 0) return false;
  if (cacheKey.includes('seed=')) return false;
  if (!pool || pool.source === 'degrade-local') return false;
  if (!(pool.byTaxon instanceof Map) || pool.byTaxon.size === 0) return false;
  return true;
}

function flattenPoolObservations(pool) {
  const results = [];
  for (const obsList of pool.byTaxon.values()) {
    if (!Array.isArray(obsList)) continue;
    for (const obs of obsList) {
      if (obs?.taxon?.id && Array.isArray(obs.photos) && obs.photos.length > 0) {
        results.push(obs);
      }
    }
  }
  return results;
}

const persistedEntries = new Map();
let writeLock = Promise.resolve();
let flushTimer = null;

function runExclusive(task) {
  const next = writeLock.then(task, task);
  writeLock = next.catch(() => {});
  return next;
}

function pruneEntriesMap(entriesMap, { maxEntries, maxAgeMs, now = Date.now() }) {
  for (const [key, entry] of entriesMap.entries()) {
    const savedAt = Number(entry?.savedAt || 0);
    if (!savedAt || now - savedAt >= maxAgeMs) {
      entriesMap.delete(key);
    }
  }

  if (entriesMap.size <= maxEntries) return;

  const sorted = Array.from(entriesMap.entries()).sort(
    (a, b) => Number(b[1]?.savedAt || 0) - Number(a[1]?.savedAt || 0)
  );
  entriesMap.clear();
  for (const [key, entry] of sorted.slice(0, maxEntries)) {
    entriesMap.set(key, entry);
  }
}

async function writeSnapshotToDisk(targetPath, entriesMap, { logger } = {}) {
  const dir = path.dirname(targetPath);
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  const payload = {
    version: STORE_VERSION,
    updatedAt: Date.now(),
    entries: Array.from(entriesMap.values()),
  };

  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(tmpPath, JSON.stringify(payload), 'utf8');
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    try {
      await fs.unlink(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    logger?.warn?.({ error: err?.message, targetPath }, 'Failed to persist observation pools to disk');
  }
}

/**
 * Flush pending observation pool updates to disk immediately.
 *
 * @param {object} [opts]
 * @param {string} [opts.storeFile]
 * @param {number} [opts.maxEntries]
 * @param {number} [opts.maxAgeMs]
 * @param {object} [opts.logger]
 */
export async function flushObservationPoolStore({
  storeFile = resolveStorePath(config.observationPoolStoreFile),
  maxEntries = config.observationPoolDiskMaxEntries,
  maxAgeMs = config.observationPoolDiskMaxAgeMs,
  logger,
} = {}) {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }

  return runExclusive(async () => {
    pruneEntriesMap(persistedEntries, { maxEntries, maxAgeMs });
    await writeSnapshotToDisk(storeFile, persistedEntries, { logger });
  });
}

/**
 * Record a freshly fetched observation pool and schedule a debounced disk write.
 *
 * @param {string} cacheKey
 * @param {object} pool
 * @param {object} [opts]
 * @param {boolean} [opts.enabled]
 * @param {string} [opts.storeFile]
 * @param {number} [opts.maxEntries]
 * @param {number} [opts.maxAgeMs]
 * @param {number} [opts.debounceMs]
 * @param {object} [opts.logger]
 * @returns {boolean} True when accepted for persistence.
 */
export function persistObservationPool(
  cacheKey,
  pool,
  {
    enabled = config.observationPoolPersistEnabled,
    storeFile = resolveStorePath(config.observationPoolStoreFile),
    maxEntries = config.observationPoolDiskMaxEntries,
    maxAgeMs = config.observationPoolDiskMaxAgeMs,
    debounceMs = FLUSH_DEBOUNCE_MS,
    logger,
  } = {}
) {
  if (!enabled) return false;
  if (!isPersistableObservationPool(cacheKey, pool)) return false;

  const observations = flattenPoolObservations(pool);
  if (observations.length === 0) return false;

  const now = Date.now();
  persistedEntries.set(cacheKey, {
    cacheKey,
    savedAt: now,
    timestamp: Number(pool.timestamp) || now,
    version: Number(pool.version) || now,
    source: pool.source || 'inat',
    observations,
  });

  pruneEntriesMap(persistedEntries, { maxEntries, maxAgeMs, now });

  if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushObservationPoolStore({ storeFile, maxEntries, maxAgeMs, logger });
    }, debounceMs);
    if (typeof flushTimer.unref === 'function') flushTimer.unref();
  }

  return true;
}

/**
 * Hydrate SmartCache from persisted disk snapshot on startup.
 *
 * Entries younger than `freshTtlMs` are loaded as fresh; entries between
 * `freshTtlMs` and `maxAgeMs` are loaded as stale (servable immediately
 * while triggering a background refresh on first read).
 *
 * @param {object} [opts]
 * @param {boolean} [opts.enabled]
 * @param {string} [opts.storeFile]
 * @param {import('../../lib/smart-cache.js').SmartCache} [opts.cache]
 * @param {number} [opts.maxEntries]
 * @param {number} [opts.maxAgeMs]
 * @param {number} [opts.freshTtlMs]
 * @param {number} [opts.staleTtlMs]
 * @param {object} [opts.logger]
 * @returns {Promise<{ loaded: number, fresh: number, stale: number, skipped: number }>}
 */
export async function hydrateQuestionCacheFromDisk({
  enabled = config.observationPoolPersistEnabled,
  storeFile = resolveStorePath(config.observationPoolStoreFile),
  cache = questionCache,
  maxEntries = config.observationPoolDiskMaxEntries,
  maxAgeMs = config.observationPoolDiskMaxAgeMs,
  freshTtlMs = config.questionCacheTtl,
  staleTtlMs = config.questionCacheStaleTtl,
  logger,
} = {}) {
  const stats = { loaded: 0, fresh: 0, stale: 0, skipped: 0 };
  if (!enabled) return stats;

  let raw;
  try {
    raw = await fs.readFile(storeFile, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      logger?.warn?.({ error: err?.message, storeFile }, 'Failed to read persisted observation pools');
    }
    return stats;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    logger?.warn?.({ error: err?.message, storeFile }, 'Invalid JSON in persisted observation pools');
    return stats;
  }

  const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
  const now = Date.now();
  const validEntries = entries
    .filter((entry) => {
      if (!entry || typeof entry.cacheKey !== 'string' || entry.cacheKey.includes('seed=')) {
        stats.skipped++;
        return false;
      }
      const savedAt = Number(entry.savedAt || 0);
      if (!savedAt || now - savedAt >= maxAgeMs) {
        stats.skipped++;
        return false;
      }
      return true;
    })
    .sort((a, b) => Number(b.savedAt || 0) - Number(a.savedAt || 0))
    .slice(0, maxEntries);

  for (const entry of validEntries) {
    const pool = rehydratePoolFromObservations(entry.observations, {
      timestamp: Number(entry.timestamp) || Number(entry.savedAt) || now,
      version: Number(entry.version) || Number(entry.savedAt) || now,
      source: entry.source || 'inat',
    });
    if (!pool) {
      stats.skipped++;
      continue;
    }

    persistedEntries.set(entry.cacheKey, entry);

    const ageMs = Math.max(0, now - Number(entry.savedAt));
    if (ageMs < freshTtlMs) {
      const remainingFreshMs = Math.max(1000, freshTtlMs - ageMs);
      cache.set(entry.cacheKey, pool, { ttl: remainingFreshMs, staleTtl: staleTtlMs });
      stats.fresh++;
    } else {
      const remainingDiskMs = Math.max(1000, maxAgeMs - ageMs);
      cache.set(entry.cacheKey, pool, { stale: true, staleTtl: remainingDiskMs });
      stats.stale++;
    }
    stats.loaded++;
  }

  if (stats.loaded > 0) {
    logger?.info?.(
      { ...stats, storeFile },
      `Hydrated ${stats.loaded} observation pools from disk (${stats.fresh} fresh, ${stats.stale} stale)`
    );
  }

  return stats;
}

/** Reset in-memory persistence buffer (for unit tests). */
export function resetObservationPoolStoreForTests() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  persistedEntries.clear();
}
