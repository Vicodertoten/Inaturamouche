// server/services/confusionTelemetry.js
// Anonymized in-memory accumulator for real player species confusions.
// Flushes to Postgres `public.player_confusions` in a single batched UNNEST query every 60s.

import { isPgReady, queryPg } from '../db/pgPool.js';

const MAX_PENDING_PAIRS = 5000;
const FLUSH_INTERVAL_MS = 60_000;

let pending = new Map(); // `${correctId}:${wrongId}` -> count
let flushTimer = null;
let flushInFlight = null;

function toPositiveInt(value) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Record one anonymized player mistake (O(1), zero latency on quiz submit path).
 */
export function recordPlayerConfusion(correctTaxonId, wrongTaxonId) {
  const cId = toPositiveInt(correctTaxonId);
  const wId = toPositiveInt(wrongTaxonId);
  if (!cId || !wId || cId === wId) return false;

  const key = `${cId}:${wId}`;
  if (!pending.has(key) && pending.size >= MAX_PENDING_PAIRS) {
    return false;
  }
  pending.set(key, (pending.get(key) || 0) + 1);
  return true;
}

export function getPendingConfusionsCount() {
  return pending.size;
}

/**
 * Flush accumulated confusions to Postgres in one batched UPSERT.
 * On transient DB errors, entries are merged back so no telemetry is dropped.
 */
export async function flushPlayerConfusions({ logger, queryFn = null } = {}) {
  if (pending.size === 0) return { flushed: 0 };
  const execQuery = queryFn || (isPgReady() ? queryPg : null);
  if (!execQuery) return { flushed: 0, skipped: true };
  if (flushInFlight) return flushInFlight;

  const snapshot = pending;
  pending = new Map();

  const correctIds = [];
  const wrongIds = [];
  const counts = [];

  for (const [key, count] of snapshot.entries()) {
    const [cStr, wStr] = key.split(':');
    const cId = Number.parseInt(cStr, 10);
    const wId = Number.parseInt(wStr, 10);
    if (cId > 0 && wId > 0 && count > 0) {
      correctIds.push(cId);
      wrongIds.push(wId);
      counts.push(count);
    }
  }

  if (correctIds.length === 0) return { flushed: 0 };

  flushInFlight = (async () => {
    try {
      await execQuery(
        `INSERT INTO public.player_confusions (correct_taxon_id, wrong_taxon_id, confusion_count, last_seen_at)
         SELECT c, w, cnt, now()
         FROM UNNEST($1::int[], $2::int[], $3::bigint[]) AS t(c, w, cnt)
         ON CONFLICT (correct_taxon_id, wrong_taxon_id)
         DO UPDATE SET
           confusion_count = public.player_confusions.confusion_count + EXCLUDED.confusion_count,
           last_seen_at = now()`,
        [correctIds, wrongIds, counts]
      );
      return { flushed: correctIds.length };
    } catch (err) {
      // Re-queue failed snapshot back into pending buffer (capped at MAX_PENDING_PAIRS)
      for (const [key, count] of snapshot.entries()) {
        if (!pending.has(key) && pending.size >= MAX_PENDING_PAIRS) break;
        pending.set(key, (pending.get(key) || 0) + count);
      }
      logger?.warn?.({ error: err?.message, count: correctIds.length }, 'Failed to flush player confusions to Postgres');
      return { flushed: 0, error: err?.message };
    }
  })().finally(() => {
    flushInFlight = null;
  });

  return flushInFlight;
}

export function startConfusionTelemetryScheduler({ logger } = {}) {
  if (flushTimer) return;
  flushTimer = setInterval(() => {
    void flushPlayerConfusions({ logger });
  }, FLUSH_INTERVAL_MS);
  if (typeof flushTimer.unref === 'function') {
    flushTimer.unref();
  }
}

export function stopConfusionTelemetryScheduler() {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
}

export function __resetConfusionTelemetryForTests() {
  stopConfusionTelemetryScheduler();
  pending = new Map();
  flushInFlight = null;
}

export default {
  recordPlayerConfusion,
  getPendingConfusionsCount,
  flushPlayerConfusions,
  startConfusionTelemetryScheduler,
  stopConfusionTelemetryScheduler,
};
