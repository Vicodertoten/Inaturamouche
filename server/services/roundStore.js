// server/services/roundStore.js
// In-memory signed round store (HMAC + TTL + anti double-submit)

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { SmartCache } from '../../lib/smart-cache.js';
import { config } from '../config/index.js';
import { getFullTaxaDetails } from './iNaturalistClient.js';
import taxonDetailsCache from '../cache/taxonDetailsCache.js';

const {
  roundStateTtl: ROUND_STATE_TTL_MS,
  roundHmacSecret,
  maxSelectionStates,
  balanceDashboardEventLimit,
} = config;

const roundCache = new SmartCache({
  max: Math.max(200, (maxSelectionStates || 200) * 5),
  ttl: ROUND_STATE_TTL_MS,
});

const submissionDedupCache = new SmartCache({
  max: Math.max(500, (maxSelectionStates || 200) * 10),
  ttl: ROUND_STATE_TTL_MS,
});

const balanceEvents = [];

const DEFAULT_DEV_SECRET = 'dev-round-secret-change-me';
const DEFAULT_HARD_MAX_GUESSES = 3;
const GAME_MODES = ['easy', 'hard'];

function clamp01(value) {
  return Math.max(0, Math.min(1, Number(value) || 0));
}

function pushBalanceEvent(event) {
  balanceEvents.push(event);
  while (balanceEvents.length > balanceDashboardEventLimit) {
    balanceEvents.shift();
  }
}

function extractHintCountFromResult(result) {
  if (Number.isFinite(result?.hard_state?.hint_count)) return Number(result.hard_state.hint_count);
  return 0;
}

function trackRoundOutcome(round, result) {
  if (!result?.round_consumed) return;
  const mode = GAME_MODES.includes(round?.gameMode) ? round.gameMode : 'easy';
  const isWin = result?.status === 'win';

  pushBalanceEvent({
    ts: Date.now(),
    mode,
    status: result.status,
    isCorrect: isWin,
    hintsUsed: extractHintCountFromResult(result),
    iconicTaxonId: round?.correctAnswer?.iconic_taxon_id ?? null,
  });
}

/**
 * Return a snapshot of the round outcome balance (accuracy, mode stats, iconic distribution).
 * @returns {{ generated_at: string, events_window: number, total_rounds: number, global_accuracy: number, by_mode: Object, status_distribution: Object, iconic_distribution: Object }}
 */
export function getBalanceDashboardSnapshot() {
  const events = balanceEvents.slice();
  const summary = {
    generated_at: new Date().toISOString(),
    events_window: events.length,
    total_rounds: events.length,
    global_accuracy: 0,
    by_mode: {},
    status_distribution: {},
    iconic_distribution: {},
  };

  if (events.length === 0) {
    for (const mode of GAME_MODES) {
      summary.by_mode[mode] = { rounds: 0, win_rate: 0, avg_hints: 0 };
    }
    return summary;
  }

  let globalWins = 0;
  const byModeCounts = new Map();
  const byModeWins = new Map();
  const byModeHints = new Map();
  const statusCounts = new Map();
  const iconicCounts = new Map();

  for (const event of events) {
    const mode = GAME_MODES.includes(event.mode) ? event.mode : 'easy';
    const isCorrect = event.isCorrect === true;
    const hints = Math.max(0, Number(event.hintsUsed) || 0);
    if (isCorrect) globalWins += 1;

    byModeCounts.set(mode, (byModeCounts.get(mode) || 0) + 1);
    byModeWins.set(mode, (byModeWins.get(mode) || 0) + (isCorrect ? 1 : 0));
    byModeHints.set(mode, (byModeHints.get(mode) || 0) + hints);

    const statusKey = String(event.status || 'unknown');
    statusCounts.set(statusKey, (statusCounts.get(statusKey) || 0) + 1);

    if (event.iconicTaxonId != null) {
      const iconicKey = String(event.iconicTaxonId);
      iconicCounts.set(iconicKey, (iconicCounts.get(iconicKey) || 0) + 1);
    }
  }

  summary.global_accuracy = clamp01(globalWins / events.length);
  for (const mode of GAME_MODES) {
    const rounds = byModeCounts.get(mode) || 0;
    const wins = byModeWins.get(mode) || 0;
    const hintsTotal = byModeHints.get(mode) || 0;
    summary.by_mode[mode] = {
      rounds,
      win_rate: rounds > 0 ? clamp01(wins / rounds) : 0,
      avg_hints: rounds > 0 ? Number((hintsTotal / rounds).toFixed(3)) : 0,
    };
  }
  summary.status_distribution = Object.fromEntries(statusCounts.entries());
  summary.iconic_distribution = Object.fromEntries(iconicCounts.entries());
  return summary;
}

/** @internal Reset all round caches and balance events (test-only). */
export function __resetRoundStoreForTests() {
  roundCache.clear();
  submissionDedupCache.clear();
  balanceEvents.length = 0;
}

const resolveSigningSecret = () =>
  roundHmacSecret && String(roundHmacSecret).trim().length > 0
    ? String(roundHmacSecret)
    : DEFAULT_DEV_SECRET;

const createSignaturePayload = ({ roundId, clientId, expiresAt, nonce }) =>
  `${String(roundId)}|${String(clientId || 'anon')}|${String(expiresAt)}|${String(nonce)}`;

const signRound = ({ roundId, clientId, expiresAt, nonce }) => {
  const payload = createSignaturePayload({ roundId, clientId, expiresAt, nonce });
  return createHmac('sha256', resolveSigningSecret()).update(payload).digest('hex');
};

const HEX_RE = /^[0-9a-f]+$/i;

const safeEqualHex = (a, b) => {
  try {
    const leftHex = String(a || '');
    const rightHex = String(b || '');
    if (!HEX_RE.test(leftHex) || !HEX_RE.test(rightHex)) return false;
    if (leftHex.length % 2 !== 0 || rightHex.length % 2 !== 0) return false;

    const left = Buffer.from(leftHex, 'hex');
    const right = Buffer.from(rightHex, 'hex');
    if (left.length === 0 || right.length === 0) return false;
    if (left.length !== right.length) return false;
    return timingSafeEqual(left, right);
  } catch {
    return false;
  }
};

const snapshotTaxon = (taxon) => {
  if (!taxon?.id) return null;
  return {
    id: String(taxon.id),
    name: taxon.name || null,
    preferred_common_name: taxon.preferred_common_name || taxon.common_name || null,
    rank: taxon.rank || null,
    wikipedia_url: taxon.wikipedia_url || null,
    url: taxon.url || null,
    default_photo: taxon.default_photo || null,
    ancestors: Array.isArray(taxon.ancestors)
      ? taxon.ancestors
          .filter((ancestor) => ancestor?.id && ancestor?.rank)
          .map((ancestor) => ({
            id: String(ancestor.id),
            name: ancestor.name || null,
            preferred_common_name: ancestor.preferred_common_name || ancestor.common_name || null,
            rank: ancestor.rank,
          }))
      : [],
  };
};

const toRoundPublicResult = (result) => {
  const revealSolution = Boolean(result.round_consumed || result.is_correct);
  const payload = {
    status: result.status,
    is_correct: Boolean(result.is_correct),
    correct_taxon_id: revealSolution ? result.correct_taxon_id : null,
    correct_answer: revealSolution ? result.correct_answer : null,
    inaturalist_url: revealSolution ? (result.inaturalist_url || null) : null,
    attempts_used: result.attempts_used ?? 0,
    attempts_remaining: result.attempts_remaining ?? 0,
    round_consumed: Boolean(result.round_consumed),
  };

  if (result.hard_state) payload.hard_state = result.hard_state;
  if (result.selected_taxon) payload.selected_taxon = result.selected_taxon;
  if (result.guess_outcome) payload.guess_outcome = result.guess_outcome;

  return payload;
};

const makeBaseRoundResult = (round, status, { attemptsUsed = 0, attemptsRemaining = 0, roundConsumed = false } = {}) => ({
  status,
  is_correct: status === 'win',
  correct_taxon_id: String(round.correctTaxonId),
  correct_answer: round.correctAnswer,
  inaturalist_url: round.inaturalistUrl,
  attempts_used: attemptsUsed,
  attempts_remaining: attemptsRemaining,
  round_consumed: roundConsumed,
});

/**
 * Create a new HMAC-signed round session.
 *
 * Stores the correct answer server-side and returns a signed token the
 * client must present when submitting. Throws 410 for archived game modes.
 *
 * @param {object} opts
 * @param {string} opts.clientId        Client UUID.
 * @param {string} opts.gameMode        Game mode (easy | hard). Archived modes throw 410.
 * @param {string} opts.correctTaxonId  Correct taxon ID.
 * @param {object} opts.correctAnswer   Full taxon details for the correct answer.
 * @param {string} [opts.inaturalistUrl] Link to the source observation.
 * @param {number} [opts.maxAttempts=1]  Max submissions before the round is consumed.
 * @param {string} [opts.locale='fr']   Locale for taxon name resolution.
 * @param {object} [opts.hardMode]      Hard mode config ({ max_guesses, base_points }).
 * @param {object} [opts.taxonomicMode] Taxonomic mode config ({ steps, max_mistakes, max_hints, score_per_rank }).
 * @returns {{ round_id: string, round_signature: string, round_expires_at: number }}
 */
export function createRoundSession({
  clientId,
  gameMode,
  correctTaxonId,
  correctAnswer,
  inaturalistUrl,
  maxAttempts = 1,
  locale = 'fr',
  hardMode,
}) {
  const roundId = randomUUID();
  const nonce = randomUUID();
  const expiresAt = Date.now() + ROUND_STATE_TTL_MS;

  const normalizedGameMode = String(gameMode || 'easy');
  if (!GAME_MODES.includes(normalizedGameMode)) {
    const err = new Error(`Unsupported game mode: ${normalizedGameMode}`);
    err.status = 400;
    err.code = 'INVALID_GAME_MODE';
    throw err;
  }
  const round = {
    roundId,
    clientId: String(clientId || 'anon'),
    locale: String(locale || 'fr'),
    gameMode: normalizedGameMode,
    correctTaxonId: String(correctTaxonId),
    correctAnswer: correctAnswer || null,
    inaturalistUrl: inaturalistUrl || null,
    expiresAt,
    nonce,
    finalized: false,
    attemptsUsed: 0,
    maxAttempts: Math.max(1, Number(maxAttempts) || 1),
    hardState: null,
    lastResult: null,
    createdAt: Date.now(),
  };

  if (normalizedGameMode === 'hard') {
    round.hardState = {
      maxGuesses: Math.max(1, Number(hardMode?.max_guesses) || DEFAULT_HARD_MAX_GUESSES),
      guessesUsed: 0,
      basePoints: Math.max(0, Number(hardMode?.base_points) || 30),
    };
  }

  roundCache.set(roundId, round);
  const signature = signRound({
    roundId,
    clientId: round.clientId,
    expiresAt,
    nonce,
  });

  return {
    round_id: roundId,
    round_signature: signature,
    round_expires_at: expiresAt,
  };
}

function verifyRoundSignature(round, roundSignature, clientId) {
  const expected = signRound({
    roundId: round.roundId,
    clientId: round.clientId,
    expiresAt: round.expiresAt,
    nonce: round.nonce,
  });

  if (!safeEqualHex(expected, roundSignature)) return false;
  if (String(clientId || 'anon') !== String(round.clientId || 'anon')) return false;
  return true;
}

function getRound(roundId) {
  const round = roundCache.get(String(roundId));
  if (!round) {
    const err = new Error('Round not found or expired.');
    err.status = 410;
    err.code = 'ROUND_EXPIRED';
    throw err;
  }
  if (Date.now() > round.expiresAt) {
    roundCache.delete(String(roundId));
    const err = new Error('Round expired.');
    err.status = 410;
    err.code = 'ROUND_EXPIRED';
    throw err;
  }
  return round;
}

function resolveRoundAction(gameMode, requestedAction) {
  if (requestedAction) return String(requestedAction);
  if (gameMode === 'hard') return 'hard_guess';
  return 'answer';
}

function assertSelectedTaxon(selectedTaxonId) {
  const selected = String(selectedTaxonId || '');
  if (!selected) {
    const err = new Error('Selected taxon is required.');
    err.status = 400;
    err.code = 'BAD_REQUEST';
    throw err;
  }
  return selected;
}

async function fetchSelectedTaxonDetail(selectedTaxonId, locale, logger, requestId) {
  const details = await getFullTaxaDetails(
    [selectedTaxonId],
    locale,
    { logger, requestId, fallbackDetails: new Map() },
    taxonDetailsCache
  );
  const detail = Array.isArray(details) ? details[0] : null;
  if (!detail?.id) {
    const err = new Error('Selected taxon not found.');
    err.status = 404;
    err.code = 'TAXON_NOT_FOUND';
    throw err;
  }
  return detail;
}

async function processHardGuess(round, selectedTaxonId, { logger, requestId } = {}) {
  const hardState = round.hardState;
  if (!hardState) {
    const err = new Error('Hard mode state unavailable.');
    err.status = 500;
    err.code = 'ROUND_STATE_INVALID';
    throw err;
  }

  const selectedDetail = await fetchSelectedTaxonDetail(selectedTaxonId, round.locale, logger, requestId);
  const selectedTaxon = snapshotTaxon(selectedDetail);

  const isCorrect = String(selectedTaxonId) === String(round.correctTaxonId);
  hardState.guessesUsed += 1;
  const guessesRemaining = Math.max(0, hardState.maxGuesses - hardState.guessesUsed);

  const roundConsumed = isCorrect || guessesRemaining <= 0;
  const status = roundConsumed ? (isCorrect ? 'win' : 'lose') : 'playing';
  if (roundConsumed) round.finalized = true;

  return {
    ...makeBaseRoundResult(round, status, {
      attemptsUsed: hardState.guessesUsed,
      attemptsRemaining: guessesRemaining,
      roundConsumed,
    }),
    selected_taxon: selectedTaxon,
    guess_outcome: isCorrect ? 'correct' : 'wrong',
    hard_state: {
      guesses_used: hardState.guessesUsed,
      guesses_remaining: guessesRemaining,
      max_guesses: hardState.maxGuesses,
      base_points: hardState.basePoints,
    },
  };
}

function processEasyAnswer(round, selectedTaxonId) {
  const selected = assertSelectedTaxon(selectedTaxonId);
  const isCorrect = selected === String(round.correctTaxonId);

  round.finalized = true;
  return {
    ...makeBaseRoundResult(round, isCorrect ? 'win' : 'lose', {
      attemptsUsed: isCorrect ? 0 : 1,
      attemptsRemaining: 0,
      roundConsumed: true,
    }),
  };
}

/**
 * Submit an answer to an active round.
 *
 * Verifies the HMAC signature, checks TTL/dedup, delegates to the
 * appropriate mode handler (easy | hard), and records the outcome.
 *
 * @param {object} opts
 * @param {string} opts.roundId          Round UUID.
 * @param {string} opts.roundSignature   HMAC-SHA256 hex signature.
 * @param {string} opts.clientId         Client UUID.
 * @param {string} [opts.roundAction]    Explicit action (answer | hard_guess).
 * @param {string} [opts.selectedTaxonId] Taxon chosen by the player.
 * @param {string} [opts.submissionId]   Client-generated dedup key.
 * @param {object} [opts.logger]         Pino logger.
 * @param {string} [opts.requestId]      Correlation ID.
 * @returns {Promise<object>} Public round result (status, is_correct, correct_answer if consumed, etc.).
 */
export async function submitRoundAnswer({
  roundId,
  roundSignature,
  clientId,
  roundAction,
  selectedTaxonId,
  submissionId,
  logger,
  requestId,
}) {
  const round = getRound(roundId);

  if (!verifyRoundSignature(round, roundSignature, clientId)) {
    const err = new Error('Invalid round signature.');
    err.status = 403;
    err.code = 'INVALID_ROUND_SIGNATURE';
    throw err;
  }

  const action = resolveRoundAction(round.gameMode, roundAction);
  const dedupeBase = `${action}:${String(selectedTaxonId || '')}`;
  const dedupeKey = `${round.roundId}|${String(submissionId || dedupeBase)}`;
  const deduped = submissionDedupCache.get(dedupeKey);
  if (deduped) {
    return toRoundPublicResult(deduped);
  }

  if (round.finalized && round.lastResult) {
    return toRoundPublicResult(round.lastResult);
  }

  let result;
  if (action === 'answer') {
    result = processEasyAnswer(round, selectedTaxonId);
  } else if (action === 'hard_guess') {
    result = await processHardGuess(round, selectedTaxonId, { logger, requestId });
  } else {
    const err = new Error('Unknown round action.');
    err.status = 400;
    err.code = 'BAD_REQUEST';
    throw err;
  }

  round.lastResult = result;
  roundCache.set(String(round.roundId), round);
  submissionDedupCache.set(dedupeKey, result);
  trackRoundOutcome(round, result);

  return toRoundPublicResult(result);
}
