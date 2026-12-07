// server/services/warmup.js
// Warmup helpers for reducing cold-start latency

import { buildCacheKey } from '../../lib/quiz-utils.js';
import { config, getMediaLicenseParams } from '../config/index.js';
import { questionCache } from '../cache/questionCache.js';
import { getObservationPool } from './observationPool.js';
import { findPackById } from '../packs/index.js';
import { getWarmupPackIds } from './catalogService.js';
import { syncFromR2Manifest, isCorpusStoreReady, samplePackPoolFromCorpus } from './corpusStore.js';

const DEFAULT_LOCALE = 'fr';
const WARMUP_MAX_PAGES = 1;
const WARMUP_PACK_LIMIT = 2;
const WARMUP_PACK_STAGGER_MS = 450;
export const WARMUP_PRIORITY_PACK_IDS = ['europe_birds', 'world_birds', 'world_mammals'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Build iNaturalist observation query params matching `GET /api/quiz-question`
 * so warmup entries share the exact same `questionCache` key as live quiz requests.
 *
 * @param {object|null} [pack]
 * @param {{ locale?: string }} [opts]
 * @returns {object}
 */
export function buildWarmupPoolParams(pack = null, { locale = DEFAULT_LOCALE } = {}) {
  const params = {
    quality_grade: 'research',
    photos: true,
    rank: 'species',
    per_page: config.obsPerPage,
    locale,
  };

  if (pack) {
    if (pack.type === 'list' && Array.isArray(pack.taxa_ids)) {
      params.taxon_id = pack.taxa_ids.join(',');
    } else if (pack.api_params) {
      Object.assign(params, pack.api_params);
    }
  }

  const includeSounds = params.sounds === 'true' || params.sounds === true;
  Object.assign(params, getMediaLicenseParams({ includeSounds }));

  return params;
}

function isFreshInCache(cacheKey) {
  const entry = questionCache.getEntry(cacheKey);
  return Boolean(entry && !entry.isStale);
}

/**
 * Pre-warm the default observation pool to reduce first-question latency.
 * This is a best-effort background task and must not throw.
 */
export async function warmDefaultObservationPool({ logger } = {}) {
  if (config.corpusR2Enabled || config.taxonomyDbEnabled) {
    await syncFromR2Manifest({ logger });
    if (config.corpusR2Enabled && isCorpusStoreReady()) {
      logger?.info?.('Warmup default pool served by R2 SQLite corpus (0 iNat calls)');
      return;
    }
  }

  const params = buildWarmupPoolParams(null, { locale: DEFAULT_LOCALE });
  const cacheKey = buildCacheKey(params);

  if (isFreshInCache(cacheKey)) {
    logger?.debug?.({ cacheKey }, 'Warmup default pool skipped (already fresh in cache)');
    return;
  }

  try {
    await getObservationPool({
      cacheKey,
      params,
      monthDayFilter: null,
      logger,
      requestId: 'warmup',
      skipTotalProbe: true,
      maxPagesOverride: WARMUP_MAX_PAGES,
    });
    logger?.info?.({ cacheKey }, 'Warmup observation pool completed');
  } catch (err) {
    logger?.warn?.({ error: err?.message, cacheKey }, 'Warmup observation pool failed');
  }
}

/**
 * Pre-warm pack-specific observation pools.
 */
export async function warmPackPools({ logger } = {}) {
  const catalogWarmupPackIds = getWarmupPackIds({ region: 'europe', limit: WARMUP_PACK_LIMIT });
  const packIds = [];
  const seen = new Set();

  for (const packId of [...WARMUP_PRIORITY_PACK_IDS, ...catalogWarmupPackIds]) {
    if (!packId || seen.has(packId)) continue;
    if (!findPackById(packId)) continue;
    seen.add(packId);
    packIds.push(packId);
  }

  for (const [index, packId] of packIds.entries()) {
    const pack = findPackById(packId);
    if (!pack) continue;

    if (config.corpusR2Enabled && isCorpusStoreReady()) {
      samplePackPoolFromCorpus(packId, { locale: DEFAULT_LOCALE });
      continue;
    }

    const params = buildWarmupPoolParams(pack, { locale: DEFAULT_LOCALE });
    const cacheKey = buildCacheKey(params);

    if (isFreshInCache(cacheKey)) {
      logger?.debug?.({ packId, cacheKey }, `Warmup pack pool (${packId}) skipped (already fresh in cache)`);
      continue;
    }

    try {
      await getObservationPool({
        cacheKey,
        params,
        monthDayFilter: null,
        logger,
        requestId: `warmup-${packId}`,
        skipTotalProbe: true,
        maxPagesOverride: WARMUP_MAX_PAGES,
      });
      logger?.info?.({ packId, cacheKey }, `Warmup pack pool (${packId}) completed`);
    } catch (err) {
      logger?.warn?.({ packId, error: err?.message, cacheKey }, `Warmup pack pool (${packId}) failed`);
    }
    if (index < packIds.length - 1) {
      await sleep(WARMUP_PACK_STAGGER_MS);
    }
  }
}

export default warmDefaultObservationPool;
