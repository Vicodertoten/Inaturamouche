// server/services/ai/explanationCache.js
// Shared Postgres cache + UTC daily generation counter + bounded 👍/👎 quality feedback loop.
// Gracefully falls back to bounded in-memory LRU when Postgres is unavailable (local dev / CI tests).

import { isPgReady, queryPg } from '../../db/pgPool.js';
import { SmartCache } from '../../../lib/smart-cache.js';
import { COACH_PROMPT_VERSION } from './coachPrompt.js';

const memoryExplanationCache = new SmartCache({
  max: 300,
  ttl: 24 * 60 * 60 * 1000,
  staleTtl: 72 * 60 * 60 * 1000,
});

const DAILY_COUNT_MEMO_MS = 30_000;

let dailyCountMemo = {
  utcDay: '',
  count: 0,
  fetchedAt: 0,
};

function currentUtcDay() {
  return new Date().toISOString().slice(0, 10);
}

export function buildExplanationCacheKey({
  correctId,
  wrongId,
  mediaType = 'photo',
  locale = 'fr',
  promptVersion = COACH_PROMPT_VERSION,
}) {
  return `${promptVersion}:${mediaType}:${locale}:${correctId}:${wrongId}`;
}

/**
 * Look up a cached explanation in Postgres (or memory fallback).
 */
export async function getCachedExplanation(
  { correctId, wrongId, mediaType = 'photo', locale = 'fr', promptVersion = COACH_PROMPT_VERSION },
  { isPgReadyFn = isPgReady, queryPgFn = queryPg, logger } = {}
) {
  const key = buildExplanationCacheKey({ correctId, wrongId, mediaType, locale, promptVersion });

  if (isPgReadyFn()) {
    try {
      const { rows } = await queryPgFn(
        `SELECT model, severity, payload_json, sources_json,
                helpful_count, unhelpful_count, regen_count, needs_regen, needs_review
         FROM public.ai_explanations_cache
         WHERE correct_taxon_id = $1
           AND wrong_taxon_id = $2
           AND media_type = $3
           AND locale = $4
           AND prompt_version = $5
         LIMIT 1`,
        [correctId, wrongId, mediaType, locale, promptVersion]
      );
      if (rows?.[0]) {
        const row = rows[0];
        return {
          source: 'pg-cache',
          model: row.model,
          severity: row.severity,
          payload: row.payload_json,
          sources: Array.isArray(row.sources_json) ? row.sources_json : [],
          helpfulCount: Number(row.helpful_count || 0),
          unhelpfulCount: Number(row.unhelpful_count || 0),
          regenCount: Number(row.regen_count || 0),
          needsRegen: Boolean(row.needs_regen),
          needsReview: Boolean(row.needs_review),
        };
      }
      return null;
    } catch (err) {
      logger?.warn?.({ error: err?.message }, 'Postgres AI cache lookup failed; falling back to memory');
    }
  }

  const mem = memoryExplanationCache.get(key);
  return mem ? { ...mem, source: 'memory-cache' } : null;
}

/**
 * Persist a validated AI explanation in Postgres (and mirror in memory cache).
 */
export async function upsertCachedExplanation(
  {
    correctId,
    wrongId,
    mediaType = 'photo',
    locale = 'fr',
    promptVersion = COACH_PROMPT_VERSION,
    model,
    severity,
    payload,
    sources = [],
    regenCount = 0,
  },
  { isPgReadyFn = isPgReady, queryPgFn = queryPg, logger } = {}
) {
  const key = buildExplanationCacheKey({ correctId, wrongId, mediaType, locale, promptVersion });
  const record = {
    model,
    severity,
    payload,
    sources,
    helpfulCount: 0,
    unhelpfulCount: 0,
    regenCount,
    needsRegen: false,
    needsReview: false,
  };
  memoryExplanationCache.set(key, record);

  if (isPgReadyFn()) {
    try {
      await queryPgFn(
        `INSERT INTO public.ai_explanations_cache (
           correct_taxon_id, wrong_taxon_id, media_type, locale, prompt_version,
           model, severity, payload_json, sources_json,
           helpful_count, unhelpful_count, regen_count, needs_regen, needs_review,
           created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, 0, 0, $10, false, false, now(), now())
         ON CONFLICT (correct_taxon_id, wrong_taxon_id, media_type, locale, prompt_version)
         DO UPDATE SET
           model = EXCLUDED.model,
           severity = EXCLUDED.severity,
           payload_json = EXCLUDED.payload_json,
           sources_json = EXCLUDED.sources_json,
           helpful_count = 0,
           unhelpful_count = 0,
           regen_count = EXCLUDED.regen_count,
           needs_regen = false,
           needs_review = false,
           updated_at = now()`,
        [
          correctId,
          wrongId,
          mediaType,
          locale,
          promptVersion,
          model,
          severity,
          JSON.stringify(payload),
          JSON.stringify(sources),
          regenCount,
        ]
      );
    } catch (err) {
      logger?.warn?.({ error: err?.message }, 'Postgres AI cache upsert failed');
    }
  }
}

/**
 * Count today's (UTC) fresh AI generations across all instances via Postgres (memoized 30s).
 */
export async function getDailyFreshGenerationCount({ isPgReadyFn = isPgReady, queryPgFn = queryPg } = {}) {
  const today = currentUtcDay();
  const now = Date.now();
  if (dailyCountMemo.utcDay !== today) {
    dailyCountMemo = { utcDay: today, count: 0, fetchedAt: 0 };
  }

  if (isPgReadyFn() && now - dailyCountMemo.fetchedAt >= DAILY_COUNT_MEMO_MS) {
    try {
      const { rows } = await queryPgFn(
        `SELECT COUNT(*)::int AS cnt
         FROM public.ai_explanations_cache
         WHERE updated_at >= date_trunc('day', now() AT TIME ZONE 'UTC')`
      );
      const dbCount = Number(rows?.[0]?.cnt || 0);
      dailyCountMemo = {
        utcDay: today,
        count: Math.max(dailyCountMemo.count, dbCount),
        fetchedAt: now,
      };
    } catch {
      // Keep local counter on transient DB error
    }
  }

  return dailyCountMemo.count;
}

export function incrementDailyFreshGenerationCount() {
  const today = currentUtcDay();
  if (dailyCountMemo.utcDay !== today) {
    dailyCountMemo = { utcDay: today, count: 1, fetchedAt: 0 };
  } else {
    dailyCountMemo.count += 1;
  }
}

/**
 * Record 👍 / 👎 quality feedback on a cached explanation.
 * Auto-flags `needs_regen = true` ONCE when `unhelpful >= 3 && unhelpful > helpful && regen_count < 1`,
 * otherwise marks `needs_review = true` to avoid infinite regeneration loops.
 */
export async function recordExplanationFeedback(
  {
    correctId,
    wrongId,
    mediaType = 'photo',
    locale = 'fr',
    vote,
    promptVersion = COACH_PROMPT_VERSION,
  },
  { isPgReadyFn = isPgReady, queryPgFn = queryPg, logger } = {}
) {
  const isUp = vote === 'up';
  const key = buildExplanationCacheKey({ correctId, wrongId, mediaType, locale, promptVersion });

  if (isPgReadyFn()) {
    try {
      const { rows } = await queryPgFn(
        `UPDATE public.ai_explanations_cache
         SET
           helpful_count = helpful_count + $6,
           unhelpful_count = unhelpful_count + $7,
           needs_regen = CASE
             WHEN (unhelpful_count + $7) >= 3
              AND (unhelpful_count + $7) > (helpful_count + $6)
              AND regen_count < 1
             THEN true
             ELSE needs_regen
           END,
           needs_review = CASE
             WHEN (unhelpful_count + $7) >= 3
              AND (unhelpful_count + $7) > (helpful_count + $6)
              AND regen_count >= 1
             THEN true
             ELSE needs_review
           END,
           updated_at = now()
         WHERE correct_taxon_id = $1
           AND wrong_taxon_id = $2
           AND media_type = $3
           AND locale = $4
           AND prompt_version = $5
         RETURNING helpful_count, unhelpful_count, regen_count, needs_regen, needs_review`,
        [correctId, wrongId, mediaType, locale, promptVersion, isUp ? 1 : 0, isUp ? 0 : 1]
      );
      if (rows?.[0]) {
        const mem = memoryExplanationCache.get(key);
        if (mem) {
          mem.helpfulCount = Number(rows[0].helpful_count);
          mem.unhelpfulCount = Number(rows[0].unhelpful_count);
          mem.needsRegen = Boolean(rows[0].needs_regen);
          mem.needsReview = Boolean(rows[0].needs_review);
        }
        return {
          updated: true,
          helpfulCount: Number(rows[0].helpful_count),
          unhelpfulCount: Number(rows[0].unhelpful_count),
          needsRegen: Boolean(rows[0].needs_regen),
          needsReview: Boolean(rows[0].needs_review),
        };
      }
      return { updated: false };
    } catch (err) {
      logger?.warn?.({ error: err?.message }, 'Postgres feedback update failed');
      return { updated: false };
    }
  }

  // Memory fallback (unit tests / local dev without Postgres)
  const mem = memoryExplanationCache.get(key);
  if (!mem) return { updated: false };
  if (isUp) mem.helpfulCount = (mem.helpfulCount || 0) + 1;
  else mem.unhelpfulCount = (mem.unhelpfulCount || 0) + 1;

  if (mem.unhelpfulCount >= 3 && mem.unhelpfulCount > mem.helpfulCount) {
    if ((mem.regenCount || 0) < 1) {
      mem.needsRegen = true;
    } else {
      mem.needsReview = true;
    }
  }
  return {
    updated: true,
    helpfulCount: mem.helpfulCount,
    unhelpfulCount: mem.unhelpfulCount,
    needsRegen: Boolean(mem.needsRegen),
    needsReview: Boolean(mem.needsReview),
  };
}

export function resetExplanationCacheForTests() {
  memoryExplanationCache.clear();
  dailyCountMemo = { utcDay: '', count: 0, fetchedAt: 0 };
}
