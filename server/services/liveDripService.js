// server/services/liveDripService.js
// Non-blocking background "Fresh Live Drip" mixing ~15% fresh iNaturalist CC discoveries
// into large dynamic packs whenever the InatBudgetGovernor has healthy spare margin.

import { config, getMediaLicenseParams } from '../config/index.js';
import { inatBudget } from './inatBudget.js';
import { fetchInatJSON } from './iNaturalistClient.js';
import { sanitizeObservation } from './observationPool.js';
import { filterObservationMediaByLicense } from './licenseGuard.js';

const MAX_DRIP_PACKS = 8;
const MAX_OBS_PER_DRIP_PACK = 60;

// packId -> { observations: object[], fetchedAt: number, expiresAt: number }
const dripBuffers = new Map();
const lastTriggerByPack = new Map();
const inFlightByPack = new Set();

export function clearLiveDripBuffers() {
  dripBuffers.clear();
  lastTriggerByPack.clear();
  inFlightByPack.clear();
}

export function getLiveDripStats() {
  let totalBufferedObs = 0;
  for (const entry of dripBuffers.values()) {
    totalBufferedObs += entry.observations.length;
  }
  return {
    activePacks: dripBuffers.size,
    totalBufferedObs,
    inFlight: inFlightByPack.size,
  };
}

/**
 * Inject pre-sanitized CC observations into a pack's warm drip buffer (also used by tests).
 */
export function storeDripObservations(packId, observations, { ttlMs = config.liveDripTtlMs, now = Date.now() } = {}) {
  if (!packId || !Array.isArray(observations) || observations.length === 0) return;

  const existing = dripBuffers.get(packId);
  const merged = [];
  const seen = new Set();

  for (const obs of observations) {
    if (!obs?.id || !obs?.taxon?.id || seen.has(obs.id)) continue;
    seen.add(obs.id);
    merged.push(obs);
    if (merged.length >= MAX_OBS_PER_DRIP_PACK) break;
  }
  if (existing && now < existing.expiresAt && merged.length < MAX_OBS_PER_DRIP_PACK) {
    for (const obs of existing.observations) {
      if (!obs?.id || seen.has(obs.id)) continue;
      seen.add(obs.id);
      merged.push(obs);
      if (merged.length >= MAX_OBS_PER_DRIP_PACK) break;
    }
  }

  dripBuffers.delete(packId);
  dripBuffers.set(packId, {
    observations: merged,
    fetchedAt: now,
    expiresAt: now + ttlMs,
  });

  while (dripBuffers.size > MAX_DRIP_PACKS) {
    const oldest = dripBuffers.keys().next().value;
    dripBuffers.delete(oldest);
  }
}

/**
 * Opportunistically trigger a background 1-page fresh CC fetch for a dynamic pack when
 * the Budget Governor has spare capacity (Priority P2). Never blocks the player request.
 */
export function maybeTriggerLiveDrip(pack, { locale = 'fr', logger, requestId, now = Date.now() } = {}) {
  if (!config.liveDripEnabled) return false;
  if (!pack || pack.type !== 'dynamic' || !pack.id) return false;
  if (inFlightByPack.has(pack.id)) return false;

  const lastAt = lastTriggerByPack.get(pack.id) || 0;
  if (now - lastAt < config.liveDripCooldownMs) return false;

  if (!inatBudget.tryAcquire('P2')) {
    return false;
  }

  lastTriggerByPack.set(pack.id, now);
  inFlightByPack.add(pack.id);

  const requireSound = pack.api_params?.sounds === 'true' || pack.api_params?.sounds === true;
  const randomPage = 1 + Math.floor(Math.random() * 25);
  const params = {
    quality_grade: 'research',
    photos: 'true',
    rank: 'species',
    per_page: 40,
    page: randomPage,
    order_by: 'created_at',
    locale,
    ...(pack.api_params || {}),
    ...getMediaLicenseParams({ includeSounds: requireSound }),
  };

  const startedAt = Date.now();
  fetchInatJSON('https://api.inaturalist.org/v1/observations', params, {
    logger,
    requestId: requestId ? `${requestId}-drip` : 'live-drip',
    label: `live-drip-${pack.id}`,
  })
    .then((resp) => {
      inatBudget.recordLatency(Date.now() - startedAt);
      const rawResults = Array.isArray(resp?.results) ? resp.results : [];
      const accepted = [];
      for (const raw of rawResults) {
        const sanitized = sanitizeObservation(raw);
        if (!sanitized) continue;
        const filtered = filterObservationMediaByLicense(sanitized, { requireSound });
        if (filtered) accepted.push(filtered);
      }
      if (accepted.length > 0) {
        storeDripObservations(pack.id, accepted);
        logger?.debug?.(
          { packId: pack.id, count: accepted.length, page: randomPage },
          'Live drip buffer refreshed'
        );
      }
    })
    .catch((err) => {
      logger?.debug?.({ packId: pack.id, error: err?.message }, 'Live drip background fetch skipped');
    })
    .finally(() => {
      inFlightByPack.delete(pack.id);
    });

  return true;
}

/**
 * Pick a fresh CC observation from the warm drip buffer for `targetTaxonId` (or any unseen taxon)
 * according to `config.liveDripMixRatio`. Returns null if no eligible fresh observation is buffered.
 */
export function pickLiveDripObservation(
  packId,
  {
    targetTaxonId = null,
    seenObsIds = null,
    rng = Math.random,
    mixRatio = config.liveDripMixRatio,
    now = Date.now(),
  } = {}
) {
  if (!config.liveDripEnabled || !packId || mixRatio <= 0) return null;
  const entry = dripBuffers.get(packId);
  if (!entry || now >= entry.expiresAt || entry.observations.length === 0) {
    if (entry && now >= entry.expiresAt) dripBuffers.delete(packId);
    return null;
  }

  if (rng() >= mixRatio) return null;

  const candidates = entry.observations.filter((obs) => {
    if (seenObsIds && seenObsIds.has(String(obs.id))) return false;
    if (targetTaxonId && String(obs?.taxon?.id) !== String(targetTaxonId)) return false;
    return true;
  });

  if (candidates.length === 0) return null;
  const idx = Math.floor(rng() * candidates.length);
  return candidates[idx] || null;
}

export default {
  clearLiveDripBuffers,
  getLiveDripStats,
  storeDripObservations,
  maybeTriggerLiveDrip,
  pickLiveDripObservation,
};
