// server/services/ai/coachService.js
// Coach IA v2 orchestrator: Postgres cache -> Single-Flight -> Miss-only quotas -> Local SQLite + Wikipedia -> Gemini 3.5 Flash-Lite.

import { randomUUID } from 'node:crypto';
import { config } from '../../config/index.js';
import { getTaxonByIdLocal } from '../corpusStore.js';
import { getTaxaDetailsLocal } from '../taxonomyIndex.js';
import { getTaxonEcoProfileLocal, getPairSimilarityLocal } from '../similarityStore.js';
import { getFullTaxaDetails } from '../iNaturalistClient.js';
import { taxonDetailsCache } from '../../cache/taxonDetailsCache.js';
import { collectPairWikiEvidence } from './wikiEvidence.js';
import {
  COACH_PROMPT_VERSION,
  COACH_RESPONSE_SCHEMA,
  buildCoachPrompt,
  buildLocalFallbackExplanation,
  calculateSeverity,
  findCommonAncestor,
  resolveThinkingConfig,
  validateCoachOutput,
} from './coachPrompt.js';
import {
  buildExplanationCacheKey,
  getCachedExplanation,
  getDailyFreshGenerationCount,
  incrementDailyFreshGenerationCount,
  upsertCachedExplanation,
} from './explanationCache.js';

const GEMINI_ENDPOINT = (model) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

// Single-flight map so simultaneous errors on Daily Challenge share 1 Gemini call
const inFlightGenerations = new Map();

// Lightweight miss-only per-IP rate tracker (cache hits never touch this!)
const ipMissTracker = new Map();
const MAX_IP_TRACKER_ENTRIES = 2000;

function checkAndConsumeIpMissQuota(ip) {
  if (!ip) return true;
  const now = Date.now();
  const utcDay = new Date(now).toISOString().slice(0, 10);

  if (ipMissTracker.size > MAX_IP_TRACKER_ENTRIES) {
    ipMissTracker.clear();
  }

  let entry = ipMissTracker.get(ip);
  if (!entry || entry.utcDay !== utcDay) {
    entry = { utcDay, dayCount: 0, minuteStart: now, minuteCount: 0 };
  }
  if (now - entry.minuteStart >= 60_000) {
    entry.minuteStart = now;
    entry.minuteCount = 0;
  }

  if (entry.minuteCount >= config.aiMissPerMinutePerIp || entry.dayCount >= config.aiMissDailyQuotaPerIp) {
    ipMissTracker.set(ip, entry);
    return false;
  }

  entry.minuteCount += 1;
  entry.dayCount += 1;
  ipMissTracker.set(ip, entry);
  return true;
}

/**
 * Resolve taxon details locally from SQLite (0 iNat calls), falling back to iNat only for unknown custom taxa.
 */
export async function resolveTaxaForCoach(
  correctId,
  wrongId,
  locale = 'fr',
  {
    logger,
    requestId,
    getTaxonByIdLocalFn = getTaxonByIdLocal,
    getTaxaDetailsLocalFn = getTaxaDetailsLocal,
    getFullTaxaDetailsFn = getFullTaxaDetails,
  } = {}
) {
  const resolveLocal = (id) => {
    const fromCorpus = getTaxonByIdLocalFn(id, locale);
    if (fromCorpus) return fromCorpus;
    const fromTax = getTaxaDetailsLocalFn([id], locale);
    if (fromTax instanceof Map) {
      return fromTax.get(String(id)) || null;
    }
    return fromTax?.[0] || null;
  };

  let correctTaxon = resolveLocal(correctId);
  let wrongTaxon = resolveLocal(wrongId);

  const missingIds = [];
  if (!correctTaxon) missingIds.push(correctId);
  if (!wrongTaxon) missingIds.push(wrongId);

  if (missingIds.length > 0) {
    try {
      let fetched = await getFullTaxaDetailsFn(missingIds, locale, { logger, requestId }, taxonDetailsCache);
      if (fetched.length < missingIds.length && locale !== 'en') {
        const stillMissing = missingIds.filter((id) => !fetched.some((t) => t.id === id));
        const enFetched = await getFullTaxaDetailsFn(stillMissing, 'en', { logger, requestId }, taxonDetailsCache);
        fetched = [...fetched, ...enFetched];
      }
      if (!correctTaxon) correctTaxon = fetched.find((t) => t.id === correctId) || null;
      if (!wrongTaxon) wrongTaxon = fetched.find((t) => t.id === wrongId) || null;
    } catch (err) {
      logger?.warn?.({ error: err?.message, missingIds }, 'Fallback taxon lookup failed for coach');
    }
  }

  return { correctTaxon, wrongTaxon };
}

/**
 * Call Google Gemini REST API with API key in `x-goog-api-key` header (never in URL).
 */
async function callGeminiModel({
  model,
  apiKey,
  systemInstruction,
  userPrompt,
  severity,
  isRegen,
  timeoutMs = config.aiTimeoutMs,
  fetchImpl = globalThis.fetch,
}) {
  const thinkingConfig = resolveThinkingConfig(model, { severity, isRegen });
  const isGemini25 = String(model || '').toLowerCase().includes('gemini-2.5');
  const body = {
    systemInstruction: {
      parts: [{ text: systemInstruction }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: userPrompt }],
      },
    ],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 260,
      responseMimeType: 'application/json',
      ...(isGemini25
        ? { responseSchema: COACH_RESPONSE_SCHEMA }
        : { responseJsonSchema: COACH_RESPONSE_SCHEMA }),
      thinkingConfig,
    },
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchImpl(GEMINI_ENDPOINT(model), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const error = new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 180)}`);
      error.status = res.status;
      throw error;
    }

    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const textPart = parts.find((p) => typeof p?.text === 'string' && !p.thought);
    return textPart?.text || '';
  } finally {
    clearTimeout(timer);
  }
}

function formatSuccessResponse({
  validated,
  sources,
  severity,
  mediaType,
  cacheSource,
  model,
  pairKey,
  traceId,
  hasWikiEvidence,
}) {
  const sourceIds = sources.map((s) => s.id);
  const confidence = hasWikiEvidence ? 'grounded' : 'model_guided';
  return {
    mode: 'brief',
    mediaType,
    cacheSource,
    model,
    brief: {
      keyDifference: validated.keyDifference,
      whyTempting: validated.whyTempting,
      nextLookFor: validated.nextLookFor,
      displayText: validated.displayText,
      supportByField: {
        keyDifference: sourceIds,
        whyTempting: [],
        nextLookFor: sourceIds,
      },
      sourceIdsByField: {
        keyDifference: sourceIds,
        whyTempting: [],
        nextLookFor: sourceIds,
      },
      support: {
        level: confidence,
        sourceIds,
      },
    },
    explanation: validated.displayText,
    discriminant: validated.keyDifference,
    pedagogy: {
      counterExample: validated.whyTempting,
      visualClue: validated.nextLookFor,
    },
    sources,
    confidence,
    fallback: false,
    reasonCodes: [],
    traceId,
    pairKey,
    severity,
  };
}

/**
 * Main Coach IA v2 entrypoint.
 */
export async function generateCustomExplanation(
  correctTaxon,
  wrongTaxon,
  locale = 'fr',
  logger = null,
  options = {}
) {
  const safeLocale = ['fr', 'en', 'nl'].includes(locale) ? locale : 'fr';
  const mediaType = options.mediaType === 'sound' ? 'sound' : 'photo';
  const traceId = randomUUID();
  const pairKey = buildExplanationCacheKey({
    correctId: correctTaxon.id,
    wrongId: wrongTaxon.id,
    mediaType,
    locale: safeLocale,
  });

  const deps = options._deps || {};
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const apiKey = deps.apiKey !== undefined ? deps.apiKey : config.aiApiKey;
  const primaryModel = deps.aiModel || config.aiModel;
  const fallbackModel = deps.aiFallbackModel || config.aiFallbackModel;
  const dailyGlobalCap = deps.aiDailyGlobalCap ?? config.aiDailyGlobalCap;
  const cacheDeps = {
    isPgReadyFn: deps.isPgReadyFn,
    queryPgFn: deps.queryPgFn,
    logger,
  };

  // 1. Cache lookup FIRST (Postgres hits are unlimited, <15 ms, 0 quota!)
  const cached = await getCachedExplanation(
    { correctId: correctTaxon.id, wrongId: wrongTaxon.id, mediaType, locale: safeLocale },
    cacheDeps
  );

  if (cached && !cached.needsRegen && cached.payload?.keyDifference) {
    return formatSuccessResponse({
      validated: cached.payload,
      sources: cached.sources,
      severity: cached.severity || 'MEDIUM',
      mediaType,
      cacheSource: cached.source,
      model: cached.model,
      pairKey,
      traceId,
      hasWikiEvidence: cached.sources.some((s) => s.provider === 'wikimedia'),
    });
  }

  // 2. Single-flight deduplication for concurrent misses (e.g. Daily Challenge bursts)
  if (inFlightGenerations.has(pairKey)) {
    return inFlightGenerations.get(pairKey);
  }

  const isRegen = Boolean(cached?.needsRegen);
  const nextRegenCount = isRegen ? Number(cached?.regenCount || 0) + 1 : 0;

  const task = (async () => {
    const severity = calculateSeverity(correctTaxon, wrongTaxon);
    const commonAncestor = findCommonAncestor(correctTaxon, wrongTaxon);

    const buildFallback = (reasonCode, sources = []) => {
      const fb = buildLocalFallbackExplanation({
        correctTaxon,
        wrongTaxon,
        locale: safeLocale,
        mediaType,
        severity,
        commonAncestor,
        sources,
      });
      return {
        mode: 'brief',
        mediaType,
        cacheSource: 'fallback',
        model: null,
        ...fb,
        discriminant: fb.brief.keyDifference,
        pedagogy: {
          counterExample: fb.brief.whyTempting,
          visualClue: fb.brief.nextLookFor,
        },
        reasonCodes: [reasonCode],
        traceId,
        pairKey,
      };
    };

    // 3. Miss-only budget & quota guardrails (never block cache hits!)
    if (!apiKey) {
      return buildFallback('AI_KEY_MISSING');
    }

    if (!options.bypassIpQuota && !checkAndConsumeIpMissQuota(options.clientIp)) {
      return buildFallback('IP_MISS_QUOTA_EXCEEDED');
    }

    const dailyUsed = await getDailyFreshGenerationCount(cacheDeps);
    if (dailyUsed >= dailyGlobalCap) {
      logger?.warn?.({ dailyUsed, dailyGlobalCap }, 'AI daily global cap reached; serving local fallback');
      return buildFallback('GLOBAL_DAILY_CAP_REACHED');
    }

    // 4. Local SQLite eco/similarity signals + EN-first Wikipedia extracts (0 iNat calls!)
    const [wikiEvidence] = await Promise.all([
      collectPairWikiEvidence(correctTaxon, wrongTaxon, {
        locale: safeLocale,
        mediaType,
        fetchImpl,
        logger,
      }),
    ]);

    const correctEco = (deps.getTaxonEcoProfileLocal || getTaxonEcoProfileLocal)(correctTaxon.id);
    const wrongEco = (deps.getTaxonEcoProfileLocal || getTaxonEcoProfileLocal)(wrongTaxon.id);
    const pairSimilarity = (deps.getPairSimilarityLocal || getPairSimilarityLocal)(
      correctTaxon.id,
      wrongTaxon.id
    );

    const { systemInstruction, userPrompt } = buildCoachPrompt({
      correctTaxon,
      wrongTaxon,
      locale: safeLocale,
      mediaType,
      severity,
      commonAncestor,
      wikiEvidence,
      correctEco,
      wrongEco,
      pairSimilarity,
      isRegen,
    });

    // 5. Call primary model (gemini-3.5-flash-lite), fallback transparently to gemini-2.5-flash-lite on 429/503/timeout
    let rawOutput = '';
    let usedModel = primaryModel;
    try {
      rawOutput = await callGeminiModel({
        model: primaryModel,
        apiKey,
        systemInstruction,
        userPrompt,
        severity,
        isRegen,
        fetchImpl,
      });
    } catch (primaryErr) {
      logger?.warn?.(
        { model: primaryModel, status: primaryErr?.status, error: primaryErr?.message },
        'Primary Gemini model failed; attempting fallback model'
      );
      if (fallbackModel && fallbackModel !== primaryModel) {
        try {
          usedModel = fallbackModel;
          rawOutput = await callGeminiModel({
            model: fallbackModel,
            apiKey,
            systemInstruction,
            userPrompt,
            severity,
            isRegen,
            fetchImpl,
          });
        } catch (fallbackErr) {
          logger?.warn?.(
            { model: fallbackModel, error: fallbackErr?.message },
            'Fallback Gemini model failed; returning local taxonomy fallback'
          );
          return buildFallback('AI_PROVIDER_ERROR', wikiEvidence.sources);
        }
      } else {
        return buildFallback('AI_PROVIDER_ERROR', wikiEvidence.sources);
      }
    }

    const validated = validateCoachOutput(rawOutput);
    if (!validated) {
      logger?.warn?.({ pairKey, usedModel }, 'Coach AI output failed validation; returning local fallback');
      return buildFallback('AI_INVALID_OUTPUT', wikiEvidence.sources);
    }

    // 6. Persist shared explanation in Postgres & increment daily counter
    incrementDailyFreshGenerationCount();
    await upsertCachedExplanation(
      {
        correctId: correctTaxon.id,
        wrongId: wrongTaxon.id,
        mediaType,
        locale: safeLocale,
        promptVersion: COACH_PROMPT_VERSION,
        model: usedModel,
        severity,
        payload: validated,
        sources: wikiEvidence.sources,
        regenCount: nextRegenCount,
      },
      cacheDeps
    );

    return formatSuccessResponse({
      validated,
      sources: wikiEvidence.sources,
      severity,
      mediaType,
      cacheSource: 'gemini',
      model: usedModel,
      pairKey,
      traceId,
      hasWikiEvidence: Boolean(wikiEvidence.correct.excerpt || wikiEvidence.wrong.excerpt),
    });
  })().finally(() => {
    inFlightGenerations.delete(pairKey);
  });

  inFlightGenerations.set(pairKey, task);
  return task;
}

export function resetCoachServiceStateForTests() {
  inFlightGenerations.clear();
  ipMissTracker.clear();
}
