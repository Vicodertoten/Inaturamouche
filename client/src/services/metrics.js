// src/services/metrics.js
// First-party client metrics transport with batching + Core Web Vitals RUM.

const CLIENT_SESSION_ID_KEY = 'inaturamouche_client_session_id';
const METRICS_SESSION_ID_KEY = 'inaturamouche_metrics_session_id';
const ANON_USER_ID_KEY = 'inaturamouche_anon_user_id';

const BATCH_MAX_SIZE = 10;
const BATCH_FLUSH_INTERVAL_MS = 10000;
const MAX_QUEUED_EVENTS = 50;
const MAX_PROPERTY_KEYS = 20;

const runtimeEnv = typeof import.meta !== 'undefined' ? import.meta.env || {} : {};
const API_BASE_URL =
  runtimeEnv.VITE_API_URL ||
  (runtimeEnv.DEV ? '' : 'https://api.inaturaquizz.com');

let pendingEvents = [];
let flushTimerId = null;

function getStorage(kind = 'local') {
  if (typeof window === 'undefined') return null;
  try {
    return kind === 'session' ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

function buildApiUrl(path) {
  const base = API_BASE_URL || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173');
  return new URL(path, base).toString();
}

function generateId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function getClientSessionId() {
  const storage = getStorage('local');
  if (!storage) return `anon-${Math.random().toString(36).slice(2, 8)}`;
  let id = storage.getItem(CLIENT_SESSION_ID_KEY);
  if (!id) {
    id = generateId();
    storage.setItem(CLIENT_SESSION_ID_KEY, id);
  }
  return id;
}

export function getAnonUserId() {
  const storage = getStorage('local');
  if (!storage) return `anon-${Math.random().toString(36).slice(2, 10)}`;
  let id = storage.getItem(ANON_USER_ID_KEY);
  if (!id) {
    id = `u-${generateId()}`;
    storage.setItem(ANON_USER_ID_KEY, id);
  }
  return id;
}

function getMetricsSessionId() {
  const storage = getStorage('session');
  if (!storage) return generateId();
  let id = storage.getItem(METRICS_SESSION_ID_KEY);
  if (!id) {
    id = generateId();
    storage.setItem(METRICS_SESSION_ID_KEY, id);
  }
  return id;
}

function sanitizeValue(value) {
  if (value == null) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return String(value).slice(0, 200);
}

function sanitizeProperties(properties = {}) {
  const sanitized = {};
  let count = 0;
  for (const [key, value] of Object.entries(properties)) {
    if (count >= MAX_PROPERTY_KEYS) break;
    if (!key || key.length > 60) continue;
    sanitized[key] = sanitizeValue(value);
    count += 1;
  }
  return sanitized;
}

function clearFlushTimer() {
  if (flushTimerId !== null) {
    clearTimeout(flushTimerId);
    flushTimerId = null;
  }
}

async function sendEventsBatch(events) {
  if (typeof window === 'undefined' || !Array.isArray(events) || events.length === 0) {
    return false;
  }
  const endpoint = buildApiUrl('/api/metrics/events');
  const headers = {
    'Content-Type': 'application/json',
    'X-Client-Session-Id': getClientSessionId(),
    'X-Anon-User-Id': getAnonUserId(),
    'X-Current-Route': window.location?.pathname || '',
  };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ events }),
      keepalive: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function flushMetrics() {
  clearFlushTimer();
  if (pendingEvents.length === 0) return true;
  const batch = pendingEvents.splice(0, MAX_QUEUED_EVENTS);
  return sendEventsBatch(batch);
}

function scheduleFlush() {
  if (flushTimerId !== null) return;
  flushTimerId = setTimeout(() => {
    flushTimerId = null;
    void flushMetrics();
  }, BATCH_FLUSH_INTERVAL_MS);
}

export async function trackMetric(name, properties = {}, { immediate = false, useBeacon = false } = {}) {
  if (typeof window === 'undefined' || !name) return false;

  const event = {
    name: String(name),
    session_id: getMetricsSessionId(),
    anon_user_id: getAnonUserId(),
    ts: Date.now(),
    properties: sanitizeProperties(properties),
  };

  pendingEvents.push(event);
  if (pendingEvents.length > MAX_QUEUED_EVENTS) {
    pendingEvents = pendingEvents.slice(-MAX_QUEUED_EVENTS);
  }

  if (immediate || useBeacon || pendingEvents.length >= BATCH_MAX_SIZE) {
    return flushMetrics();
  }

  scheduleFlush();
  return true;
}

export function __resetMetricsQueueForTests() {
  clearFlushTimer();
  pendingEvents = [];
}

function initWebVitalsRum() {
  if (typeof window === 'undefined') return;
  void import('web-vitals')
    .then(({ onCLS, onFCP, onINP, onLCP, onTTFB }) => {
      const reportVital = (metric) => {
        if (!metric?.name) return;
        const value = metric.name === 'CLS'
          ? Number(metric.value.toFixed(4))
          : Math.round(metric.value);
        void trackMetric('web_vital', {
          metric: metric.name,
          value,
          rating: metric.rating || null,
          navigation_type: metric.navigationType || null,
          route: window.location?.pathname || '/',
        });
      };
      onLCP(reportVital);
      onINP(reportVital);
      onCLS(reportVital);
      onFCP(reportVital);
      onTTFB(reportVital);
    })
    .catch(() => {
      // Ignore if web-vitals chunk cannot load
    });
}

export function initClientObservability() {
  if (typeof window === 'undefined') return;
  if (window.inaturaMetricsInitialized) return;
  window.inaturaMetricsInitialized = true;

  const locale = (() => {
    const storage = getStorage('local');
    return storage?.getItem('inaturamouche_lang') || 'fr';
  })();

  const extractGrowthContext = () => {
    let utmSource = null;
    let utmMedium = null;
    let utmCampaign = null;
    let utmContent = null;
    let utmTerm = null;
    let referrerHost = null;
    let landingPath = window.location?.pathname || '/';

    try {
      const currentUrl = new URL(window.location.href);
      landingPath = `${currentUrl.pathname || '/'}${currentUrl.search || ''}`;
      utmSource = currentUrl.searchParams.get('utm_source');
      utmMedium = currentUrl.searchParams.get('utm_medium');
      utmCampaign = currentUrl.searchParams.get('utm_campaign');
      utmContent = currentUrl.searchParams.get('utm_content');
      utmTerm = currentUrl.searchParams.get('utm_term');
    } catch {
      // ignore parse errors
    }

    try {
      if (document.referrer) {
        referrerHost = new URL(document.referrer).hostname || null;
      }
    } catch {
      referrerHost = null;
    }

    return {
      utm_source: utmSource,
      utm_medium: utmMedium,
      utm_campaign: utmCampaign,
      utm_content: utmContent,
      utm_term: utmTerm,
      referrer_host: referrerHost,
      landing_path: landingPath,
    };
  };

  void trackMetric('app_open', {
    locale,
    route: window.location?.pathname || '/',
    user_agent: navigator?.userAgent || '',
    ...extractGrowthContext(),
  });

  initWebVitalsRum();

  const flushOnHide = () => {
    void flushMetrics();
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushOnHide();
    }
  });
  window.addEventListener('pagehide', flushOnHide);

  window.addEventListener('error', (event) => {
    void trackMetric(
      'client_error',
      {
        source: 'error',
        route: window.location?.pathname || '/',
        message: event?.message || 'Unhandled client error',
      },
      { immediate: true }
    );
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason =
      typeof event?.reason === 'string'
        ? event.reason
        : event?.reason?.message || 'Unhandled promise rejection';
    void trackMetric(
      'client_error',
      {
        source: 'unhandledrejection',
        route: window.location?.pathname || '/',
        message: reason,
      },
      { immediate: true }
    );
  });
}
