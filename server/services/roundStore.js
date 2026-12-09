// server/services/roundStore.js
// Stateless AES-256-GCM + in-memory hot-cache round store (multi-machine Fly.io ready).

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { SmartCache } from '../../lib/smart-cache.js';
import { config } from '../config/index.js';
import { getFullTaxaDetails } from './iNaturalistClient.js';
import taxonDetailsCache from '../cache/taxonDetailsCache.js';
import { getTaxonByIdLocal } from './corpusStore.js';
import { isTaxonomyIndexReady, getTaxaDetailsLocal } from './taxonomyIndex.js';
import { recordPlayerConfusion } from './confusionTelemetry.js';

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
const LOCALES = ['fr', 'en', 'nl'];
const STATELESS_TOKEN_PREFIX = 'v2.';

let cachedAesSecret = null;
let cachedAesKey = null;

function resolveAesKey() {
  const secret = resolveSigningSecret();
  if (cachedAesKey && cachedAesSecret === secret) {
    return cachedAesKey;
  }
  cachedAesKey = Buffer.from(
    hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.from('inaturaquizz-round-v2'), Buffer.from('aes-256-gcm'), 32)
  );
  cachedAesSecret = secret;
  return cachedAesKey;
}

function hashClientId(clientId) {
  return createHash('sha256')
    .update(String(clientId || 'anon'))
    .digest('base64url')
    .slice(0, 12);
}

function extractObsIdFromUrl(url) {
  if (typeof url !== 'string') return null;
  const match = url.match(/\/observations\/(\d+)/);
  if (!match) return null;
  const n = Number.parseInt(match[1], 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function encryptRoundToken({
  roundId,
  clientId,
  gameMode,
  locale,
  correctTaxonId,
  obsId,
  expiresAt,
  maxGuesses = 1,
  guessesUsed = 0,
  basePoints = 30,
}) {
  const modeIdx = Math.max(0, GAME_MODES.indexOf(gameMode));
  const localeIdx = Math.max(0, LOCALES.indexOf(locale));
  const payload = JSON.stringify([
    String(roundId),
    hashClientId(clientId),
    modeIdx,
    localeIdx,
    String(correctTaxonId),
    obsId ? Number(obsId) : null,
    Math.trunc(Number(expiresAt)),
    Math.max(1, Number(maxGuesses) || 1),
    Math.max(0, Number(guessesUsed) || 0),
    Math.max(0, Number(basePoints) || 0),
  ]);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', resolveAesKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${STATELESS_TOKEN_PREFIX}${Buffer.concat([iv, authTag, ciphertext]).toString('base64url')}`;
}

function decryptRoundToken(token) {
  if (typeof token !== 'string' || !token.startsWith(STATELESS_TOKEN_PREFIX)) return null;
  try {
    const raw = Buffer.from(token.slice(STATELESS_TOKEN_PREFIX.length), 'base64url');
    if (raw.length < 12 + 16 + 2) return null;
    const iv = raw.subarray(0, 12);
    const authTag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const decipher = createDecipheriv('aes-256-gcm', resolveAesKey(), iv);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const arr = JSON.parse(plaintext);
    if (!Array.isArray(arr) || arr.length < 10) return null;
    return {
      roundId: String(arr[0]),
      clientHash: String(arr[1]),
      gameMode: GAME_MODES[arr[2]] || 'easy',
      locale: LOCALES[arr[3]] || 'fr',
      correctTaxonId: String(arr[4]),
      obsId: arr[5] ? Number(arr[5]) : null,
      expiresAt: Number(arr[6]),
      maxGuesses: Math.max(1, Number(arr[7]) || 1),
      guessesUsed: Math.max(0, Number(arr[8]) || 0),
      basePoints: Math.max(0, Number(arr[9]) || 0),
    };
  } catch {
    return null;
  }
}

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

/** @internal Clear only in-memory caches to simulate Fly.io restart / multi-machine failover. */
export function __clearRoundCacheOnlyForTests() {
  roundCache.clear();
  submissionDedupCache.clear();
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
  if (result.round_signature) payload.round_signature = result.round_signature;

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
  obsId = null,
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
  const normalizedLocale = LOCALES.includes(String(locale || 'fr')) ? String(locale) : 'fr';
  const resolvedObsId = Number.isFinite(Number(obsId)) && Number(obsId) > 0
    ? Number(obsId)
    : extractObsIdFromUrl(inaturalistUrl);

  const round = {
    roundId,
    clientId: String(clientId || 'anon'),
    locale: normalizedLocale,
    gameMode: normalizedGameMode,
    correctTaxonId: String(correctTaxonId),
    correctAnswer: correctAnswer || null,
    inaturalistUrl: inaturalistUrl || (resolvedObsId ? `https://www.inaturalist.org/observations/${resolvedObsId}` : null),
    obsId: resolvedObsId,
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
  const signature = encryptRoundToken({
    roundId,
    clientId: round.clientId,
    gameMode: normalizedGameMode,
    locale: normalizedLocale,
    correctTaxonId: round.correctTaxonId,
    obsId: resolvedObsId,
    expiresAt,
    maxGuesses: round.hardState?.maxGuesses ?? round.maxAttempts,
    guessesUsed: 0,
    basePoints: round.hardState?.basePoints ?? 0,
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

function resolveTaxonFromLocalStores(taxonId, locale) {
  const fromCorpus = getTaxonByIdLocal(taxonId, locale);
  if (fromCorpus) return fromCorpus;

  if (!isTaxonomyIndexReady()) return null;
  const map = getTaxaDetailsLocal([taxonId], locale);
  const entry = map.get(String(taxonId));
  if (!entry) return null;

  const ancIds = Array.isArray(entry.ancestor_ids)
    ? entry.ancestor_ids.filter((aid) => aid !== entry.id)
    : [];
  const ancMap = ancIds.length > 0 ? getTaxaDetailsLocal(ancIds, locale) : new Map();
  const ancestors = ancIds
    .map((aid) => ancMap.get(String(aid)))
    .filter(Boolean)
    .map((a) => ({
      id: a.id,
      name: a.name,
      rank: a.rank,
      preferred_common_name: a.preferred_common_name || null,
    }));

  return {
    id: entry.id,
    name: entry.name,
    preferred_common_name: entry.preferred_common_name || null,
    common_name: entry.preferred_common_name || null,
    rank: entry.rank || 'species',
    iconic_taxon_id: null,
    ancestor_ids: entry.ancestor_ids || [],
    ancestors,
    wikipedia_url: null,
    url: `https://www.inaturalist.org/taxa/${entry.id}`,
    default_photo: null,
  };
}

async function fetchSelectedTaxonDetail(selectedTaxonId, locale, logger, requestId) {
  const local = resolveTaxonFromLocalStores(selectedTaxonId, locale);
  if (local?.id) return local;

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

async function hydrateCorrectAnswerIfMissing(round, { logger, requestId } = {}) {
  if (round.correctAnswer) return round.correctAnswer;
  const local = resolveTaxonFromLocalStores(round.correctTaxonId, round.locale);
  if (local) {
    round.correctAnswer = local;
    return local;
  }
  try {
    const details = await getFullTaxaDetails(
      [round.correctTaxonId],
      round.locale,
      { logger, requestId, fallbackDetails: new Map() },
      taxonDetailsCache
    );
    if (Array.isArray(details) && details[0]) {
      round.correctAnswer = details[0];
      return details[0];
    }
  } catch {
    // fallback minimal object below
  }
  round.correctAnswer = {
    id: Number(round.correctTaxonId) || round.correctTaxonId,
    name: null,
    preferred_common_name: null,
    ancestors: [],
    url: `https://www.inaturalist.org/taxa/${round.correctTaxonId}`,
  };
  return round.correctAnswer;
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
  if (!isCorrect) {
    recordPlayerConfusion(round.correctTaxonId, selectedTaxonId);
  }

  hardState.guessesUsed += 1;
  const guessesRemaining = Math.max(0, hardState.maxGuesses - hardState.guessesUsed);

  const roundConsumed = isCorrect || guessesRemaining <= 0;
  const status = roundConsumed ? (isCorrect ? 'win' : 'lose') : 'playing';
  if (roundConsumed) {
    round.finalized = true;
    await hydrateCorrectAnswerIfMissing(round, { logger, requestId });
  }

  const nextSignature = !roundConsumed
    ? encryptRoundToken({
        roundId: round.roundId,
        clientId: round.clientId,
        gameMode: round.gameMode,
        locale: round.locale,
        correctTaxonId: round.correctTaxonId,
        obsId: round.obsId,
        expiresAt: round.expiresAt,
        maxGuesses: hardState.maxGuesses,
        guessesUsed: hardState.guessesUsed,
        basePoints: hardState.basePoints,
      })
    : undefined;

  return {
    ...makeBaseRoundResult(round, status, {
      attemptsUsed: hardState.guessesUsed,
      attemptsRemaining: guessesRemaining,
      roundConsumed,
    }),
    selected_taxon: selectedTaxon,
    guess_outcome: isCorrect ? 'correct' : 'wrong',
    ...(nextSignature ? { round_signature: nextSignature } : {}),
    hard_state: {
      guesses_used: hardState.guessesUsed,
      guesses_remaining: guessesRemaining,
      max_guesses: hardState.maxGuesses,
      base_points: hardState.basePoints,
    },
  };
}

async function processEasyAnswer(round, selectedTaxonId, { logger, requestId } = {}) {
  const selected = assertSelectedTaxon(selectedTaxonId);
  const isCorrect = selected === String(round.correctTaxonId);
  if (!isCorrect) {
    recordPlayerConfusion(round.correctTaxonId, selected);
  }

  round.finalized = true;
  await hydrateCorrectAnswerIfMissing(round, { logger, requestId });
  return {
    ...makeBaseRoundResult(round, isCorrect ? 'win' : 'lose', {
      attemptsUsed: isCorrect ? 0 : 1,
      attemptsRemaining: 0,
      roundConsumed: true,
    }),
  };
}

function resolveOrReconstructRound(roundId, roundSignature, clientId) {
  const sigStr = String(roundSignature || '');
  if (sigStr.startsWith(STATELESS_TOKEN_PREFIX)) {
    const token = decryptRoundToken(sigStr);
    if (
      !token ||
      token.roundId !== String(roundId) ||
      token.clientHash !== hashClientId(clientId)
    ) {
      const err = new Error('Invalid round signature.');
      err.status = 403;
      err.code = 'INVALID_ROUND_SIGNATURE';
      throw err;
    }
    if (Date.now() > token.expiresAt) {
      roundCache.delete(String(roundId));
      const err = new Error('Round expired.');
      err.status = 410;
      err.code = 'ROUND_EXPIRED';
      throw err;
    }

    const cached = roundCache.get(String(roundId));
    if (cached) {
      if (cached.hardState && token.guessesUsed > cached.hardState.guessesUsed) {
        cached.hardState.guessesUsed = token.guessesUsed;
      }
      return cached;
    }

    // Stateless reconstruction after Fly VM restart or cross-machine load balancing
    const reconstructed = {
      roundId: token.roundId,
      clientId: String(clientId || 'anon'),
      locale: token.locale,
      gameMode: token.gameMode,
      correctTaxonId: token.correctTaxonId,
      correctAnswer: null,
      inaturalistUrl: token.obsId ? `https://www.inaturalist.org/observations/${token.obsId}` : null,
      obsId: token.obsId,
      expiresAt: token.expiresAt,
      nonce: '',
      finalized: false,
      attemptsUsed: token.guessesUsed,
      maxAttempts: token.maxGuesses,
      hardState:
        token.gameMode === 'hard'
          ? {
              maxGuesses: token.maxGuesses,
              guessesUsed: token.guessesUsed,
              basePoints: token.basePoints,
            }
          : null,
      lastResult: null,
      createdAt: Date.now(),
    };
    roundCache.set(reconstructed.roundId, reconstructed);
    return reconstructed;
  }

  // Legacy v1 HMAC hex fallback
  const round = getRound(roundId);
  if (!verifyRoundSignature(round, roundSignature, clientId)) {
    const err = new Error('Invalid round signature.');
    err.status = 403;
    err.code = 'INVALID_ROUND_SIGNATURE';
    throw err;
  }
  return round;
}

/**
 * Submit an answer to an active round.
 *
 * Verifies the stateless AES-256-GCM token (or legacy HMAC signature), checks TTL/dedup,
 * delegates to the appropriate mode handler (easy | hard), and records telemetry.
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
  const round = resolveOrReconstructRound(roundId, roundSignature, clientId);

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
    result = await processEasyAnswer(round, selectedTaxonId, { logger, requestId });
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
