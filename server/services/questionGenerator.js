// server/services/questionGenerator.js
// Orchestration de la génération de questions de quiz

import { performance } from 'node:perf_hooks';
import { createSeededRandom, shuffleFisherYates } from '../../lib/quiz-utils.js';
import { getObservationPool } from './observationPool.js';
import {
  isCorpusStoreReady,
  samplePackPoolFromCorpus,
  sampleSeededPoolFromCorpus,
  queryCustomPoolFromCorpus,
} from './corpusStore.js';
import { maybeTriggerLiveDrip, pickLiveDripObservation } from './liveDripService.js';
import {
  createSelectionState,
  getSelectionStateForClient,
  rememberObservation,
  pickObservationForTaxon,
  pushTargetCooldown,
  buildLureCooldownExclusionSet,
  pushLureCooldown,
} from './selectionState.js';
import { buildLures } from './lureBuilder.js';
import { getFullTaxaDetails, getTaxonName } from './iNaturalistClient.js';
import { selectionStateCache, getOrCreateMutex, questionQueueCache } from '../cache/selectionCache.js';
import taxonDetailsCache from '../cache/taxonDetailsCache.js';
import { nextEligibleTaxonId, pickRelaxedTaxon, makeChoiceLabels, buildTimingData } from '../utils/helpers.js';
import { config } from '../config/index.js';
import { HARD_BASE_POINTS } from '../../shared/scoring.js';

const { questionQueueSize: QUESTION_QUEUE_SIZE } = config;
const { quizChoices: QUIZ_CHOICES } = config;
const HARD_DEFAULT_MAX_GUESSES = 3;

/**
 * Build deduplicated choice labels for easy mode.
 *
 * When two taxa share the same common name, appends the scientific name
 * or a numeric suffix to guarantee visual uniqueness.
 *
 * @param {Map<string, object>} detailsMap Taxon details keyed by taxon ID string.
 * @param {string[]} ids                   Taxon IDs in display order.
 * @returns {Array<{ taxon_id: string, label: string }>} Choice objects with unique labels.
 */
export function buildUniqueEasyChoicePairs(detailsMap, ids) {
  const seen = new Set();

  return ids.map((id) => {
    const idStr = String(id);
    const detail = detailsMap.get(idStr) || {};
    const common = getTaxonName(detail);
    const scientific = String(detail?.name || '').trim();
    const baseLabel = String(common || scientific || `Taxon ${idStr}`).trim();

    let label = baseLabel;
    const normalizedBase = label.toLowerCase();
    if (seen.has(normalizedBase)) {
      label = scientific && scientific.toLowerCase() !== normalizedBase
        ? `${baseLabel} (${scientific})`
        : `${baseLabel} [#${idStr}]`;
    }

    let normalized = label.toLowerCase();
    let suffix = 2;
    while (seen.has(normalized)) {
      label = `${baseLabel} [#${idStr}-${suffix}]`;
      normalized = label.toLowerCase();
      suffix += 1;
    }

    seen.add(normalized);
    return { taxon_id: idStr, label };
  });
}

function assertStrictChoiceContract({
  shuffledChoices,
  choiceIdsInOrder,
  labelsInOrder,
  targetTaxonId,
  easyChoiceIds,
  easyLabels,
}) {
  if (!Array.isArray(shuffledChoices) || shuffledChoices.length !== QUIZ_CHOICES) {
    const err = new Error('Contrat invalide: nombre de choix incorrect.');
    err.status = 503;
    err.code = 'INVALID_QUESTION_CONTRACT';
    throw err;
  }

  const shuffledTaxonIds = shuffledChoices.map((choice) => String(choice?.taxon_id || ''));
  const uniqueShuffledTaxa = new Set(shuffledTaxonIds);
  if (uniqueShuffledTaxa.size !== shuffledChoices.length || shuffledTaxonIds.some((id) => id.length === 0)) {
    const err = new Error('Contrat invalide: doublons taxonomiques dans les choix.');
    err.status = 503;
    err.code = 'INVALID_QUESTION_CONTRACT';
    throw err;
  }

  const normalizedLabels = shuffledChoices.map((choice) => String(choice?.label || '').trim().toLowerCase());
  const uniqueLabels = new Set(normalizedLabels);
  if (uniqueLabels.size !== shuffledChoices.length || normalizedLabels.some((label) => label.length === 0)) {
    const err = new Error('Contrat invalide: labels de choix non uniques.');
    err.status = 503;
    err.code = 'INVALID_QUESTION_CONTRACT';
    throw err;
  }

  const correctCount = shuffledTaxonIds.filter((id) => id === String(targetTaxonId)).length;
  if (correctCount !== 1) {
    const err = new Error('Contrat invalide: réponse correcte absente ou dupliquée.');
    err.status = 503;
    err.code = 'INVALID_QUESTION_CONTRACT';
    throw err;
  }

  if (Array.isArray(choiceIdsInOrder) && choiceIdsInOrder.length !== QUIZ_CHOICES) {
    const err = new Error('Contrat invalide: ordre initial des choix incomplet.');
    err.status = 503;
    err.code = 'INVALID_QUESTION_CONTRACT';
    throw err;
  }
  if (Array.isArray(choiceIdsInOrder)) {
    const normalizedChoiceIds = choiceIdsInOrder.map((id) => String(id || ''));
    const uniqueChoiceIds = new Set(normalizedChoiceIds);
    if (uniqueChoiceIds.size !== choiceIdsInOrder.length || normalizedChoiceIds.some((id) => id.length === 0)) {
      const err = new Error('Contrat invalide: IDs de choix initiaux non uniques.');
      err.status = 503;
      err.code = 'INVALID_QUESTION_CONTRACT';
      throw err;
    }
  }

  if (Array.isArray(labelsInOrder) && labelsInOrder.length !== QUIZ_CHOICES) {
    const err = new Error('Contrat invalide: labels initiaux incomplets.');
    err.status = 503;
    err.code = 'INVALID_QUESTION_CONTRACT';
    throw err;
  }
  if (Array.isArray(labelsInOrder)) {
    const normalizedInitialLabels = labelsInOrder.map((label) => String(label || '').trim().toLowerCase());
    const uniqueInitialLabels = new Set(normalizedInitialLabels);
    if (
      uniqueInitialLabels.size !== labelsInOrder.length ||
      normalizedInitialLabels.some((label) => label.length === 0)
    ) {
      const err = new Error('Contrat invalide: labels initiaux non uniques.');
      err.status = 503;
      err.code = 'INVALID_QUESTION_CONTRACT';
      throw err;
    }
  }

  if (Array.isArray(easyChoiceIds) && easyChoiceIds.length !== QUIZ_CHOICES) {
    const err = new Error('Contrat invalide: mode facile incomplet.');
    err.status = 503;
    err.code = 'INVALID_QUESTION_CONTRACT';
    throw err;
  }
  if (Array.isArray(easyChoiceIds)) {
    const normalizedEasyIds = easyChoiceIds.map((id) => String(id || ''));
    const uniqueEasyIds = new Set(normalizedEasyIds);
    if (uniqueEasyIds.size !== easyChoiceIds.length || normalizedEasyIds.some((id) => id.length === 0)) {
      const err = new Error('Contrat invalide: IDs mode facile non uniques.');
      err.status = 503;
      err.code = 'INVALID_QUESTION_CONTRACT';
      throw err;
    }
    if (Array.isArray(choiceIdsInOrder)) {
      const initialIds = new Set(choiceIdsInOrder.map((id) => String(id || '')));
      const mismatch = normalizedEasyIds.some((id) => !initialIds.has(id));
      if (mismatch || initialIds.size !== uniqueEasyIds.size) {
        const err = new Error('Contrat invalide: incohérence entre les IDs de choix.');
        err.status = 503;
        err.code = 'INVALID_QUESTION_CONTRACT';
        throw err;
      }
    }
  }
  if (Array.isArray(easyLabels) && easyLabels.length !== QUIZ_CHOICES) {
    const err = new Error('Contrat invalide: labels mode facile incomplets.');
    err.status = 503;
    err.code = 'INVALID_QUESTION_CONTRACT';
    throw err;
  }
  if (Array.isArray(easyLabels)) {
    const normalizedEasyLabels = easyLabels.map((label) => String(label || '').trim().toLowerCase());
    const uniqueEasyLabels = new Set(normalizedEasyLabels);
    if (uniqueEasyLabels.size !== easyLabels.length || normalizedEasyLabels.some((label) => label.length === 0)) {
      const err = new Error('Contrat invalide: labels mode facile non uniques.');
      err.status = 503;
      err.code = 'INVALID_QUESTION_CONTRACT';
      throw err;
    }
  }
}

/**
 * Get or create a question queue entry for the given cache key.
 *
 * @param {string} queueKey  Cache key identifying the pack+params combination.
 * @returns {{ queue: Array<object>, inFlight: Promise|null, lastFailureAt: number }}
 */
export function getQueueEntry(queueKey) {
  let entry = questionQueueCache.get(queueKey);
  if (!entry || !Array.isArray(entry.queue)) {
    entry = { queue: [], inFlight: null, lastFailureAt: 0 };
  }
  questionQueueCache.set(queueKey, entry);
  return entry;
}

/**
 * Fill a question queue up to `QUESTION_QUEUE_SIZE` by calling `buildQuizQuestion` in a loop.
 *
 * Returns a deduped in-flight promise so concurrent callers don't trigger parallel builds.
 *
 * @param {{ queue: Array, inFlight: Promise|null, lastFailureAt: number }} entry Queue entry.
 * @param {object} context  Same parameter bag as `buildQuizQuestion`.
 * @returns {Promise<void>}
 */
export async function fillQuestionQueue(entry, context) {
  if (entry.inFlight) return entry.inFlight;
  entry.inFlight = (async () => {
    while (entry.queue.length < QUESTION_QUEUE_SIZE) {
      try {
        const item = await buildQuizQuestion(context);
        if (item?.payload) {
          entry.queue.push(item);
        } else {
          break;
        }
      } catch (err) {
        entry.lastFailureAt = Date.now();
        break;
      }
    }
  })().finally(() => {
    entry.inFlight = null;
  });
  return entry.inFlight;
}

/**
 * Build a complete quiz question with target observation, lure choices, and metadata.
 *
 * Orchestrates: getObservationPool → selectionState → target pick → buildLuresV2 →
 * taxonDetailsCache → assertStrictChoiceContract → createRoundSession.
 *
 * @param {object} opts
 * @param {object} opts.params              iNaturalist API query params.
 * @param {string} opts.cacheKey            Pool cache key.
 * @param {object} [opts.monthDayFilter]    Season filter ({ predicate }).
 * @param {string} [opts.locale='fr']       Client locale.
 * @param {string} opts.gameMode            Game mode (easy | riddle).
 * @param {string} [opts.geoMode]           Geographic mode.
 * @param {string} [opts.clientId]          Client identifier.
 * @param {object} [opts.logger]            Pino logger.
 * @param {string} [opts.requestId]         Request trace ID.
 * @param {Function} [opts.rng]             Seeded RNG.
 * @param {Function} [opts.poolRng]         Pool-specific RNG.
 * @param {string} [opts.seed]              Deterministic seed (daily challenge).
 * @param {number} [opts.clientQuestionIndex] Question index for seeded games.
 * @returns {Promise<{ payload: object, round: object, timing: object }|null>}
 */
export async function buildQuizQuestion({
  params,
  cacheKey,
  monthDayFilter,
  locale,
  gameMode,
  geoMode,
  clientId,
  logger,
  requestId,
  rng,
  poolRng,
  seed,
  clientQuestionIndex,
  pack = null,
  isCustomPack = false,
  customQuery = null,
}) {
  const marks = {};
  marks.start = performance.now();

  const hasSeed = typeof seed === 'string' && seed.length > 0;
  // Fast-path for foreground question generation:
  // - skip total probe (removes one iNat call on misses)
  // - cap max pages to reduce tail latency while preserving enough diversity
  const poolFetchConfig = hasSeed
    ? { skipTotalProbe: true, maxPagesOverride: 1 }
    : { skipTotalProbe: true, maxPagesOverride: 2 };

  let cacheEntry = null;
  let pagesFetched = 0;
  let poolObs = 0;
  let poolTaxa = 0;
  let poolSource = isCustomPack ? 'inat-live-custom' : 'inat-live';

  // Phase 2: Living Biodiversity Lake (R2 read-only SQLite corpus-first for packs, custom & seeded daily)
  if (config.corpusR2Enabled && isCorpusStoreReady()) {
    if (hasSeed) {
      const seededPool = sampleSeededPoolFromCorpus({
        packId: pack?.id && pack.type !== 'custom' ? pack.id : null,
        seed,
        locale,
      });
      if (seededPool && seededPool.taxonList.length >= config.quizChoices) {
        cacheEntry = seededPool;
        poolObs = seededPool.observationCount;
        poolTaxa = seededPool.taxonList.length;
        poolSource = 'r2-corpus-seed';
      }
    } else if (pack?.id && !isCustomPack) {
      const corpusPool = samplePackPoolFromCorpus(pack.id, { locale });
      if (corpusPool && corpusPool.taxonList.length >= config.quizChoices) {
        cacheEntry = corpusPool;
        poolObs = corpusPool.observationCount;
        poolTaxa = corpusPool.taxonList.length;
        poolSource = 'r2-corpus';
        if (pack.type === 'dynamic') {
          maybeTriggerLiveDrip(pack, { locale, logger, requestId });
        }
      }
    } else if (customQuery) {
      const customPool = queryCustomPoolFromCorpus({ ...customQuery, locale });
      if (customPool && customPool.taxonList.length >= config.quizChoices) {
        cacheEntry = customPool;
        poolObs = customPool.observationCount;
        poolTaxa = customPool.taxonList.length;
        poolSource = 'r2-corpus-custom';
      }
    }
  }

  if (!cacheEntry) {
    const liveResult = await getObservationPool({
      cacheKey,
      params,
      monthDayFilter,
      logger,
      requestId,
      rng: poolRng,
      seed: hasSeed ? seed : undefined,
      ...poolFetchConfig,
    });
    cacheEntry = liveResult.pool;
    pagesFetched = liveResult.pagesFetched;
    poolObs = liveResult.poolObs;
    poolTaxa = liveResult.poolTaxa;
  }

  marks.fetchedObs = performance.now();
  marks.builtIndex = marks.fetchedObs;

  // MUTEX-PROTECTED: Accès à selectionStateCache
  const stateKey = `${cacheKey}|${clientId || 'anon'}`;
  const mutex = getOrCreateMutex(stateKey);

  const {
    selectionState,
    questionIndex,
    questionRng,
    targetTaxonId,
    selectionMode: initialSelectionMode,
  } = await (hasSeed
    // ── Seeded games (daily challenge): fully deterministic, no shared state ──
    // Create a fresh ephemeral selectionState for each request so that
    // different users never interfere with each other's question generation.
    ? (async () => {
        const questionIndex = Number.isInteger(clientQuestionIndex) ? clientQuestionIndex : 0;
        const questionRng = createSeededRandom(`${seed}|q|${questionIndex}`);
        // Fresh ephemeral state — not cached, not shared
        const selectionState = createSelectionState(cacheEntry, rng);
        const targetTaxonId = nextEligibleTaxonId(cacheEntry, selectionState, Date.now(), new Set(), questionRng, {
          seed,
          questionIndex,
        });
        if (!targetTaxonId) {
          const err = new Error("Pool d'observations indisponible, réessayez.");
          err.status = 503;
          throw err;
        }
        return { selectionState, questionIndex, questionRng, targetTaxonId, selectionMode: 'seeded' };
      })()
    // ── Normal games: persistent per-client state ──
    : mutex.runExclusive(async () => {
        const { state: selectionState, key } = getSelectionStateForClient(
          cacheKey,
          clientId,
          cacheEntry,
          Date.now(),
          rng
        );

        const questionIndex =
          Number.isInteger(selectionState.questionIndex) && selectionState.questionIndex >= 0
            ? selectionState.questionIndex
            : 0;
        const questionRng = rng;
        const now = Date.now();
        const excludeTaxaForTarget = new Set();
        let targetTaxonId = nextEligibleTaxonId(cacheEntry, selectionState, now, excludeTaxaForTarget, questionRng, {
          seed: undefined,
          questionIndex,
        });

        let selectionMode = 'normal';
        if (!targetTaxonId) {
          targetTaxonId = pickRelaxedTaxon(cacheEntry, selectionState, excludeTaxaForTarget, questionRng);
          selectionMode = 'fallback_relax';
          logger?.info(
            {
              cacheKey,
              mode: selectionMode,
              pool: cacheEntry.taxonList.length,
              recentT: selectionState?.recentTargetTaxa?.length || 0,
            },
            'Target fallback relax engaged'
          );
        }
        if (!targetTaxonId) {
          const err = new Error("Pool d'observations indisponible, réessayez.");
          err.status = 503;
          throw err;
        }

        // Reserve target immediately to avoid duplicate target picks when
        // queue generation and foreground requests overlap.
        pushTargetCooldown(cacheEntry, selectionState, [String(targetTaxonId)], now);
        // Sauvegarder le state DANS le mutex avant de le retourner
        selectionStateCache.set(key, selectionState);

        return { selectionState, questionIndex, questionRng, targetTaxonId, selectionMode };
      })
  );

  const selectionMode = initialSelectionMode;
  let targetObservation = null;
  if (poolSource === 'r2-corpus' && pack?.type === 'dynamic' && pack?.id) {
    const seenObsIds = new Set(
      (selectionState?.recentObservations || []).map((id) => String(id))
    );
    const dripObs = pickLiveDripObservation(pack.id, {
      targetTaxonId,
      seenObsIds,
      rng: questionRng,
    });
    if (dripObs) {
      targetObservation = dripObs;
      poolSource = 'r2-corpus+drip';
    }
  }
  if (!targetObservation) {
    targetObservation = pickObservationForTaxon(cacheEntry, selectionState, targetTaxonId, { allowSeen: false }, questionRng);
  }
  if (!targetObservation) {
    targetObservation = pickObservationForTaxon(cacheEntry, selectionState, targetTaxonId, { allowSeen: true }, questionRng);
  }
  if (!targetObservation) {
    const err = new Error('Aucune observation exploitable trouvée pour le taxon cible.');
    err.status = 503;
    throw err;
  }
  marks.pickedTarget = performance.now();
  const isHardMode = gameMode === 'hard';
  let details = new Map();
  let choiceTaxaInfo = [];
  let choiceIdsInOrder = [];
  let labelsInOrder = [];
  let choiceObjects = [];
  let shuffledChoices = [];
  let choix_mode_facile = [];
  let choix_mode_facile_ids = [];
  let selectedLureIds = [];

  if (!isHardMode) {
    const hasExplicitTaxa = Boolean(params?.taxon_id);
    // Only exclude a small window of upcoming targets from lures to avoid
    // "spoiling" future questions.  For small pools (e.g. list packs like
    // mushrooms with ≤49 taxa) excluding the entire deck would starve the
    // lure builder of candidates.
    const excludeFutureTargets = (() => {
      if (!hasExplicitTaxa) return null;
      const deck = selectionState.taxonDeck || [];
      if (deck.length === 0) return null;
      const poolSize = cacheEntry.taxonList?.length || 0;
      // Keep at least quizChoices taxa available for lures + target.
      const maxExclude = Math.max(0, poolSize - config.quizChoices - 1);
      if (maxExclude === 0) return null;
      const windowSize = Math.min(deck.length, maxExclude, config.questionQueueSize);
      return new Set(deck.slice(-windowSize).map((id) => String(id)));
    })();
    const lureCooldownExclusions = buildLureCooldownExclusionSet(cacheEntry, selectionState);
    const strictLureExclusions = new Set();
    if (excludeFutureTargets?.size) {
      for (const id of excludeFutureTargets) strictLureExclusions.add(String(id));
    }
    if (lureCooldownExclusions?.size) {
      for (const id of lureCooldownExclusions) strictLureExclusions.add(String(id));
    }

    const { lures } = buildLures(
      cacheEntry,
      selectionState,
      targetTaxonId,
      targetObservation,
      config.lureCount,
      questionRng,
      {
        gameMode,
        packLevel: hasSeed ? 'intermediate' : (pack?.level || 'intermediate'),
        globalDifficultyBoost: config.globalDifficultyBoost,
        excludeTaxonIds: strictLureExclusions,
        lureUsageCount: selectionState.lureUsageCount || null,
      }
    );

    if (!lures || lures.length < config.lureCount) {
      const err = new Error("Pas assez d'espèces différentes pour composer les choix.");
      err.status = 404;
      throw err;
    }
    marks.builtLures = performance.now();
    selectedLureIds = lures.map((lure) => String(lure.taxonId));

    choiceIdsInOrder = [String(targetTaxonId), ...selectedLureIds];
    const fallbackDetails = new Map();
    fallbackDetails.set(String(targetTaxonId), targetObservation?.taxon || {});
    for (const lure of lures) {
      fallbackDetails.set(String(lure.taxonId), lure.obs?.taxon || {});
    }

    const corpusTaxaMap = cacheEntry.taxaById instanceof Map ? cacheEntry.taxaById : null;
    const allChoicesInCorpus = Boolean(
      corpusTaxaMap && choiceIdsInOrder.every((id) => corpusTaxaMap.has(String(id)))
    );

    if (allChoicesInCorpus) {
      details = new Map();
      for (const id of choiceIdsInOrder) {
        details.set(String(id), corpusTaxaMap.get(String(id)));
      }
    } else {
      const choiceTaxaDetails = await getFullTaxaDetails(
        choiceIdsInOrder,
        locale,
        {
          logger,
          requestId,
          fallbackDetails,
          // Always allow partial for quiz choices: observation taxa already provide enough
          // data to render labels, while full taxon enrichment can happen in background.
          allowPartial: true,
        },
        taxonDetailsCache
      );

      details = new Map();
      for (const taxon of choiceTaxaDetails) {
        details.set(String(taxon.id), taxon);
      }
      for (const id of choiceIdsInOrder) {
        const key = String(id);
        if (!details.has(key)) {
          details.set(key, fallbackDetails.get(key) || {});
        }
      }
    }

    choiceTaxaInfo = choiceIdsInOrder.map((id) => {
      const info = details.get(String(id)) || {};
      return {
        taxon_id: String(id),
        name: info.name || info.taxon?.name,
        preferred_common_name: info.preferred_common_name || info.common_name || null,
        rank: info.rank,
      };
    });

    labelsInOrder = makeChoiceLabels(details, choiceIdsInOrder);
    choiceObjects = choiceIdsInOrder.map((id, idx) => ({ taxon_id: id, label: labelsInOrder[idx] }));
    shuffledChoices = shuffleFisherYates(choiceObjects, questionRng);

    const facilePairs = buildUniqueEasyChoicePairs(details, choiceIdsInOrder);
    const facileShuffled = shuffleFisherYates(facilePairs, questionRng);
    choix_mode_facile = facileShuffled.map((p) => p.label);
    choix_mode_facile_ids = facileShuffled.map((p) => p.taxon_id);
  } else if (isHardMode) {
    const fallbackDetails = new Map([[String(targetTaxonId), targetObservation?.taxon || {}]]);
    const corpusTaxaMap = cacheEntry.taxaById instanceof Map ? cacheEntry.taxaById : null;
    if (corpusTaxaMap && corpusTaxaMap.has(String(targetTaxonId))) {
      details = new Map([[String(targetTaxonId), corpusTaxaMap.get(String(targetTaxonId))]]);
    } else {
      const targetDetails = await getFullTaxaDetails(
        [String(targetTaxonId)],
        locale,
        {
          logger,
          requestId,
          fallbackDetails,
          allowPartial: true,
        },
        taxonDetailsCache
      );
      details = new Map();
      for (const taxon of targetDetails) {
        details.set(String(taxon.id), taxon);
      }
      if (!details.has(String(targetTaxonId))) {
        details.set(String(targetTaxonId), fallbackDetails.get(String(targetTaxonId)) || {});
      }
    }
    marks.builtLures = performance.now();
  }
  const correct = details.get(String(targetTaxonId));
  if (!correct) {
    const err = new Error(`Impossible de récupérer les détails du taxon ${targetTaxonId}`);
    err.status = 502;
    throw err;
  }
  marks.taxaFetched = performance.now();
  marks.labelsMade = performance.now();

  const observationPhotos = Array.isArray(targetObservation.photos) ? targetObservation.photos : [];
  // Medium (~500px) pour chargement rapide mobile au lieu de large (~1024px)
  const image_urls = observationPhotos
    .map((p) => (p?.url ? p.url.replace('square', 'medium') : null))
    .filter(Boolean);
  const image_meta = observationPhotos.map((p, idx) => ({
    id: p.id ?? idx,
    attribution: p.attribution,
    license_code: p.license_code,
    url: p.url,
    original_dimensions: p.original_dimensions,
  }));

  marks.end = performance.now();

  // MUTEX-PROTECTED: Persist observation history, lure usage/cooldowns, and questionIndex.
  // For seeded games, the question index comes from the client, so we don't
  // increment the shared state — it would cause race conditions between users.
  if (!hasSeed) {
    await mutex.runExclusive(async () => {
      rememberObservation(selectionState, targetObservation.id);
      if (selectedLureIds.length > 0) {
        if (selectionState.lureUsageCount) {
          for (const tid of selectedLureIds) {
            selectionState.lureUsageCount.set(tid, (selectionState.lureUsageCount.get(tid) || 0) + 1);
          }
        }
        pushLureCooldown(cacheEntry, selectionState, selectedLureIds);
      }
      selectionState.questionIndex = questionIndex + 1;
      const stateKey = `${cacheKey}|${clientId || 'anon'}`;
      selectionStateCache.set(stateKey, selectionState);
    });
  }

  const { timing, serverTiming, xTiming } = buildTimingData(marks, { pagesFetched, poolObs, poolTaxa });

  logger?.info(
    {
      cacheKey,
      selectionMode,
      pagesFetched,
      poolObs,
      poolTaxa,
      timings: timing,
      targetTaxonId: String(targetTaxonId),
      targetObsId: String(targetObservation.id),
    },
    'Quiz timings'
  );

  const answerPayload = {
    id: correct.id,
    name: correct.name,
    preferred_common_name: correct.preferred_common_name || correct.common_name || null,
    common_name: getTaxonName(correct),
    rank: correct.rank || 'species',
    ancestors: Array.isArray(correct.ancestors) ? correct.ancestors : [],
    ancestor_ids: correct.ancestor_ids,
    iconic_taxon_id: correct.iconic_taxon_id,
    wikipedia_url: correct.wikipedia_url,
    url: correct.url,
    default_photo: correct.default_photo,
    observations_count: correct.observations_count ?? null,
    conservation_status: correct.conservation_status ?? null,
  };

  if (gameMode === 'easy') {
    assertStrictChoiceContract({
      shuffledChoices,
      choiceIdsInOrder,
      labelsInOrder,
      targetTaxonId,
      easyChoiceIds: choix_mode_facile_ids,
      easyLabels: choix_mode_facile,
    });
  }

  const payload = {
    image_urls,
    image_meta,
    sounds: targetObservation.sounds || [],
    game_mode: gameMode || 'easy',
    choices: shuffledChoices,
    choice_taxa_details: choiceTaxaInfo.map((info) => ({
      ...info,
      wikipedia_url: details.get(info.taxon_id)?.wikipedia_url,
      url: details.get(info.taxon_id)?.url,
      default_photo: details.get(info.taxon_id)?.default_photo,
      observations_count: details.get(info.taxon_id)?.observations_count ?? null,
      conservation_status: details.get(info.taxon_id)?.conservation_status ?? null,
    })),
    hard_mode:
      gameMode === 'hard'
        ? {
            max_guesses: HARD_DEFAULT_MAX_GUESSES,
            base_points: HARD_BASE_POINTS,
          }
        : null,
    choix_mode_facile,
    choix_mode_facile_ids,
  };

  return {
    payload,
    validation: {
      game_mode: gameMode || 'easy',
      locale: locale || 'fr',
      correct_taxon_id: String(targetTaxonId),
      correct_answer: answerPayload,
      inaturalist_url: targetObservation.uri,
      max_attempts: 1,
      hard_mode:
        gameMode === 'hard'
          ? {
              max_guesses: HARD_DEFAULT_MAX_GUESSES,
              base_points: HARD_BASE_POINTS,
            }
          : null,
    },
    headers: {
      'X-Cache-Key': cacheKey,
      'X-Pool-Source': poolSource,
      'X-Lures-Relaxed': selectionMode === 'fallback_relax' ? '1' : '0',
      'X-Pool-Pages': String(pagesFetched),
      'X-Pool-Obs': String(poolObs),
      'X-Pool-Taxa': String(poolTaxa),
      'X-Selection-Geo': geoMode,
      'X-Target-Selection-Mode': selectionMode,
      'Server-Timing': serverTiming,
      'X-Timing': xTiming,
    },
  };
}
