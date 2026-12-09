/// <reference path="../../../types/inaturalist.d.ts" />
// src/services/api.js
import { notify } from "./notifications.js";
import { getApiErrorMessage, isApiLanguageSupported, CODE_TO_KEY } from './apiErrors.js';
import { debugWarn } from '../utils/logger.js';
import { getAnonUserId, trackMetric } from './metrics.js';
const LANGUAGE_STORAGE_KEY = 'inaturamouche_lang';
const CLIENT_SESSION_ID_KEY = 'inaturamouche_client_session_id';

const getLocalStorage = () => {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch (error) {
    debugWarn('Access to localStorage is blocked', error);
    return null;
  }
};

/**
 * Génère ou récupère un ID de session client unique et persistant.
 * Utilisé pour identifier le client de manière unique au serveur,
 * permettant la reprise de parties.
 */
function getClientSessionId() {
  const storage = getLocalStorage();
  if (!storage) {
    return 'anon-' + Math.random().toString(36).slice(2, 8);
  }
  
  let sessionId = storage.getItem(CLIENT_SESSION_ID_KEY);
  if (!sessionId) {
    // Générer un nouvel ID: timestamp + 8 caractères aléatoires
    sessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    storage.setItem(CLIENT_SESSION_ID_KEY, sessionId);
  }
  return sessionId;
}

function getCurrentLanguage() {
  if (typeof window === 'undefined') return 'fr';
  const storage = getLocalStorage();
  const stored = storage?.getItem(LANGUAGE_STORAGE_KEY);
  return stored && isApiLanguageSupported(stored) ? stored : 'fr';
}

// Base URL : garde ta logique actuelle (VITE_API_URL en priorité, sinon dev/prod par défaut)
const runtimeEnv = typeof import.meta !== "undefined" ? import.meta.env || {} : {};

export const API_BASE_URL =
  runtimeEnv.VITE_API_URL ||
  (runtimeEnv.DEV
    ? ""
    : "https://api.inaturaquizz.com");

/**
 * Build a full URL from a path + optional base.
 * When API_BASE_URL is empty (dev proxy), use window.location.origin.
 */
function buildApiUrl(path) {
  const base = API_BASE_URL || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173');
  return new URL(path, base);
}

// Timeout augmenté à 15s pour absorber les cold starts d'iNaturalist
const DEFAULT_TIMEOUT = 15000;
const DEFAULT_ERROR_MESSAGE = "Une erreur est survenue.";

// Retry configuration (AbortError is intentionally NOT retryable — user cancellation must stop immediately)
const MAX_RETRIES = 3;
const RETRY_DELAYS = [1000, 2000, 4000]; // Exponential backoff in ms
const RETRYABLE_ERRORS = ['Failed to fetch', 'NetworkError', 'Timeout'];
const NON_RETRYABLE_ERROR_CODES = new Set([
  'POOL_UNAVAILABLE',
  'INAT_UNAVAILABLE',
  'INAT_TIMEOUT',
  'AI_DISABLED',
]);

export const notifyApiError = (error, fallbackMessage = DEFAULT_ERROR_MESSAGE) => {
  if (!error || typeof window === "undefined") return;
  if (error.name === "AbortError") return;

  // If API provided a structured error with code, try to translate it client-side
  const lang = getCurrentLanguage();
  let message = fallbackMessage;
  if (error && error.code) {
    const key = CODE_TO_KEY[error.code];
    const translated = key ? getApiErrorMessage(lang, key) : null;
    if (translated) {
      message = translated;
    } else if (error.message) {
      message = error.message;
    }
  } else {
    const rawMessage = error.message || "";
    message = rawMessage && !rawMessage.includes("Failed to fetch") ? rawMessage : fallbackMessage;
  }

  notify(message, { type: "error" });
  error.notified = true;
};

/** Construit des URLSearchParams à partir d'un objet.
 *  - Ignore undefined/null/""
 *  - Les arrays sont joints par des virgules (ex: ["1","2"] -> "1,2")
 */
export function buildSearchParams(params = {}) {
  if (params instanceof URLSearchParams) return params;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) {
      const joined = v.map(x => String(x).trim()).filter(Boolean).join(",");
      if (joined) sp.set(k, joined);
    } else {
      sp.set(k, String(v));
    }
  }
  return sp;
}

/**
 * Check if an error is retryable (network issues, timeouts)
 */
function isRetryableError(error, signal = null) {
  if (!error) return false;
  // Never retry caller-aborted requests
  if (signal?.aborted || error.name === 'AbortError') return false;
  const message = error.message || '';
  const name = error.name || '';

  if (error.code && NON_RETRYABLE_ERROR_CODES.has(String(error.code))) {
    return false;
  }

  // Don't retry 4xx errors (client errors)
  if (error.status >= 400 && error.status < 500) return false;

  // Retry network errors, timeouts, and 5xx errors
  return RETRYABLE_ERRORS.some(retryable =>
    message.includes(retryable) || name.includes(retryable)
  ) || (error.status >= 500);
}

/**
 * Sleep utility for retry delays
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function apiGet(path, params = {}, options = {}) {
  const { signal, timeout = DEFAULT_TIMEOUT, maxRetries = MAX_RETRIES } = options;
  
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const url = buildApiUrl(path);
    url.search = buildSearchParams(params).toString();

    const controller = new AbortController();
    const abortHandler = () => controller.abort(signal?.reason);
    const timeoutId = setTimeout(() => controller.abort(new DOMException("Timeout", "AbortError")), timeout);
    if (signal) {
      if (signal.aborted) {
        controller.abort(signal.reason);
      } else {
        signal.addEventListener("abort", abortHandler, { once: true });
      }
    }

    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      let data = {};
      try {
        data = await res.json();
      } catch (_) {
        // Pas de JSON → laisser data = {}
      }
      if (!res.ok) {
        const apiError = data && data.error ? data.error : null;
        const message = (apiError && apiError.message) || (typeof apiError === 'string' ? apiError : 'Network error');
        const error = new Error(message);
        error.status = res.status;
        if (apiError && apiError.code) error.code = apiError.code;
        error.raw = apiError;

        error._metricTracked = true;
        void trackMetric('api_error', {
          endpoint: path,
          method: 'GET',
          status: res.status,
          code: error.code || null,
        });

        // Check if we should retry
        if (attempt < maxRetries && isRetryableError(error, signal)) {
          // Use exponential backoff: attempt is always 0-2 for maxRetries=3
          const delayIndex = Math.min(attempt, RETRY_DELAYS.length - 1);
          await sleep(RETRY_DELAYS[delayIndex]);
          continue; // Retry
        }

        if (!options?.silent) {
          notifyApiError(error);
        }
        throw error;
      }
      return data;
    } catch (error) {
      if (!error?._metricTracked && error?.name !== 'AbortError') {
        void trackMetric('api_error', {
          endpoint: path,
          method: 'GET',
          status: error?.status || 0,
          code: error?.code || null,
        });
      }
      // Check if we should retry
      if (attempt < maxRetries && isRetryableError(error, signal)) {
        // Use exponential backoff: attempt is always 0-2 for maxRetries=3
        const delayIndex = Math.min(attempt, RETRY_DELAYS.length - 1);
        await sleep(RETRY_DELAYS[delayIndex]);
        continue; // Retry
      }

      if (!options?.silent && !error?.notified) notifyApiError(error);
      throw error;
    } finally {
      clearTimeout(timeoutId);
      if (signal && !signal.aborted) {
        signal.removeEventListener("abort", abortHandler);
      }
    }
  }
}

async function apiPost(path, body = {}, options = {}) {
  const {
    signal,
    timeout = DEFAULT_TIMEOUT,
    maxRetries = 0,
    headers: customHeaders = {},
  } = options;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const url = buildApiUrl(path);

    const controller = new AbortController();
    const abortHandler = () => controller.abort(signal?.reason);
    const timeoutId = setTimeout(() => controller.abort(new DOMException("Timeout", "AbortError")), timeout);
    if (signal) {
      if (signal.aborted) {
        controller.abort(signal.reason);
      } else {
        signal.addEventListener("abort", abortHandler, { once: true });
      }
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...customHeaders,
        },
        body: JSON.stringify(body),
      });
      let data = {};
      try {
        data = await res.json();
      } catch (_) {
        // Pas de JSON → laisser data = {}
      }
      if (!res.ok) {
        const apiError = data?.error ? data.error : null;
        const message = (apiError?.message) || (typeof apiError === 'string' ? apiError : 'Network error');
        const error = new Error(message);
        error.status = res.status;
        if (apiError?.code) error.code = apiError.code;
        error.raw = apiError;
        error._metricTracked = true;

        void trackMetric('api_error', {
          endpoint: path,
          method: 'POST',
          status: res.status,
          code: error.code || null,
        });

        if (attempt < maxRetries && isRetryableError(error, signal)) {
          const delayIndex = Math.min(attempt, RETRY_DELAYS.length - 1);
          await sleep(RETRY_DELAYS[delayIndex]);
          continue;
        }

        if (!options?.silent) notifyApiError(error);
        throw error;
      }
      return data;
    } catch (error) {
      if (!error?._metricTracked && error?.name !== 'AbortError') {
        void trackMetric('api_error', {
          endpoint: path,
          method: 'POST',
          status: error?.status || 0,
          code: error?.code || null,
        });
      }
      if (attempt < maxRetries && isRetryableError(error, signal)) {
        const delayIndex = Math.min(attempt, RETRY_DELAYS.length - 1);
        await sleep(RETRY_DELAYS[delayIndex]);
        continue;
      }

      if (!options?.silent && !error?.notified) notifyApiError(error);
      throw error;
    } finally {
      clearTimeout(timeoutId);
      if (signal && !signal.aborted) {
        signal.removeEventListener("abort", abortHandler);
      }
    }
  }
}

/**
 * Récupère une question de quiz en fonction des filtres.
 * Accepte objets ou URLSearchParams. Les arrays deviennent "a,b,c".
 * Ajoute automatiquement le clientSessionId pour la persistance de session.
 */
export const fetchQuizQuestion = (params, options) => {
  // Créer une copie des params et ajouter le clientSessionId
  const paramsWithSession = new URLSearchParams(
    typeof params === 'string' ? params : new URLSearchParams(params)
  );
  paramsWithSession.set('client_session_id', getClientSessionId());
  return apiGet("/api/quiz-question", paramsWithSession, options);
};

/**
 * Soumet une réponse pour validation serveur.
 * La bonne réponse n'est jamais exposée avant cet appel.
 */
export const submitQuizAnswer = (
  {
    roundId,
    roundSignature,
    selectedTaxonId,
    submissionId,
    roundAction,
    stepIndex,
    seedSession,
  },
  options
) => {
  const payload = {
    round_id: roundId,
    round_signature: roundSignature,
    submission_id: submissionId || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    client_session_id: getClientSessionId(),
  };
  if (seedSession) {
    payload.seed_session = seedSession;
  }
  if (selectedTaxonId !== undefined && selectedTaxonId !== null) {
    payload.selected_taxon_id = selectedTaxonId;
  }
  if (roundAction) {
    payload.round_action = roundAction;
  }
  if (Number.isInteger(stepIndex)) {
    payload.step_index = stepIndex;
  }

  return apiPost(
    '/api/quiz/submit',
    payload,
    options
  );
};

const EXPLANATION_PREFETCH_TTL_MS = 30_000;
const explanationPrefetchCache = new Map();

function buildExplanationPrefetchKey(payload) {
  if (!payload || !payload.correctId || !payload.wrongId) return null;
  const media = payload.mediaType === 'sound' ? 'sound' : 'photo';
  const loc = payload.locale || 'fr';
  return `${payload.correctId}:${payload.wrongId}:${media}:${loc}`;
}

function normalizeExplanationRequestPayload(correctIdOrPayload, wrongId, locale = 'fr') {
  return correctIdOrPayload && typeof correctIdOrPayload === 'object'
    ? { ...correctIdOrPayload, mode: 'brief' }
    : { correctId: correctIdOrPayload, wrongId, locale, mode: 'brief' };
}

/**
 * Précharge une explication IA dès la détection d'une mauvaise réponse (ex. pendant
 * le délai de transition 600ms avant ouverture du récap) pour supprimer la latence perçue.
 */
export const prefetchExplanation = (correctIdOrPayload, wrongId, locale = 'fr') => {
  const payload = normalizeExplanationRequestPayload(correctIdOrPayload, wrongId, locale);
  const key = buildExplanationPrefetchKey(payload);
  if (!key) return null;

  const now = Date.now();
  const existing = explanationPrefetchCache.get(key);
  if (existing && existing.expiresAt > now) {
    return existing.promise;
  }

  const promise = apiPost('/api/quiz/explain', payload, {
    timeout: 8000,
    maxRetries: 0,
    silent: true,
  });

  // Evict on error so a subsequent explicit fetch can retry cleanly
  promise.catch(() => {
    const current = explanationPrefetchCache.get(key);
    if (current?.promise === promise) {
      explanationPrefetchCache.delete(key);
    }
  });

  // Keep map small
  if (explanationPrefetchCache.size > 16) {
    for (const [entryKey, entry] of explanationPrefetchCache.entries()) {
      if (entry.expiresAt <= now) explanationPrefetchCache.delete(entryKey);
    }
  }

  explanationPrefetchCache.set(key, {
    promise,
    expiresAt: now + EXPLANATION_PREFETCH_TTL_MS,
  });
  return promise;
};

/**
 * Récupère l'explication IA pour une réponse incorrecte (réutilise le prefetch si en cours).
 */
export const fetchExplanation = (correctIdOrPayload, wrongId, locale = 'fr') => {
  const payload = normalizeExplanationRequestPayload(correctIdOrPayload, wrongId, locale);
  const key = buildExplanationPrefetchKey(payload);
  if (key) {
    const cached = explanationPrefetchCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.promise;
    }
  }
  return apiPost('/api/quiz/explain', payload, {
    timeout: 8000,
    maxRetries: 0,
    silent: true,
  });
};

export const submitExplanationFeedback = ({
  correctId,
  wrongId,
  mediaType = 'photo',
  locale = 'fr',
  vote,
}) =>
  apiPost(
    '/api/quiz/explain/feedback',
    { correctId, wrongId, mediaType, locale, vote },
    {
      timeout: 5000,
      maxRetries: 0,
      silent: true,
    }
  );

export const submitBugReport = ({
  description,
  url = typeof window !== 'undefined' ? window.location.href : '',
  userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '',
  website = '',
}) => {
  const headers = {
    'X-Client-Session-Id': getClientSessionId(),
    'X-Anon-User-Id': getAnonUserId(),
    'X-Current-Route': typeof window !== 'undefined' ? window.location.pathname : '',
  };

  return apiPost(
    '/api/reports',
    { description, url, userAgent, website },
    {
      timeout: 10000,
      maxRetries: 0,
      headers,
    }
  )
    .then((result) => {
      void trackMetric('report_submit', {
        success: true,
        http_status: 200,
      }, { useBeacon: true });
      return result;
    })
    .catch((error) => {
      void trackMetric('report_submit', {
        success: false,
        http_status: error?.status || 0,
        code: error?.code || null,
      }, { useBeacon: true });
      throw error;
    });
};

/**
 * Détails complets pour un taxon.
 */
export const getTaxonDetails = (id, locale = "fr", options = {}) =>
  apiGet(`/api/taxon/${id}`, { locale }, options);

/**
 * Autocomplétion des taxons (même API que chez toi).
 */
export const autocompleteTaxa = (query, extraParams = {}, locale = "fr") => {
  const params = { q: query, locale, ...extraParams };
  return apiGet("/api/taxa/autocomplete", params);
};

/**
 * Autocomplétion des lieux (place_id).
 */
export const autocompletePlaces = (query, perPage = 15) =>
  apiGet("/api/places", { q: query, per_page: perPage });

/**
 * Hydrate plusieurs lieux par IDs : utile pour afficher les chips
 * après rechargement (ex: "6744,7034" -> noms & types).
 */
export const getPlacesByIds = (ids = []) => {
  const list = Array.isArray(ids)
    ? ids
    : String(ids).split(",").map(s => s.trim());
  const idsParam = list.filter(Boolean).join(",");
  if (!idsParam) return Promise.resolve([]);
  return apiGet("/api/places/by-id", { ids: idsParam });
};

/**
 * Détails pour plusieurs taxons, en un seul call.
 */
export const getTaxaByIds = (ids, locale = "fr") => {
  if (!ids || ids.length === 0) return Promise.resolve([]);
  const list = Array.isArray(ids) ? ids : String(ids).split(",");
  return apiGet("/api/taxa", { ids: list.join(","), locale });
};

export const getPackCatalog = () => apiGet("/api/packs");
export const getHomePackCatalog = (params = {}) => apiGet('/api/packs/home', params);
