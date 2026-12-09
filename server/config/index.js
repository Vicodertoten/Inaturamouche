// server/config/index.js
// Configuration centralisée de l'application
import dotenv from 'dotenv';

dotenv.config();

const DEFAULT_CORS_ORIGINS = [
  'http://localhost:5173',
  'https://inaturaquizz.com',
  'https://www.inaturaquizz.com',
];

export const MEDIA_LICENSE_PRESETS = Object.freeze({
  cc_non_commercial: 'cc0,cc-by,cc-by-sa,cc-by-nc,cc-by-nc-sa',
  cc_commercial: 'cc0,cc-by,cc-by-sa',
});

function resolveMediaLicenseMode(rawValue) {
  const normalized = String(rawValue || '').trim().toLowerCase();
  if (normalized === 'cc_commercial' || normalized === 'commercial') {
    return 'cc_commercial';
  }
  return 'cc_non_commercial';
}

const mediaLicenseMode = resolveMediaLicenseMode(process.env.MEDIA_LICENSE_MODE);
const resolvedMediaLicenses = MEDIA_LICENSE_PRESETS[mediaLicenseMode];

function normalizeOrigin(value) {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/\/+$/, '');
}

function parseCsvList(value, fallback = []) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return fallback.map(normalizeOrigin).filter(Boolean);
  }

  const items = value
    .split(',')
    .map((item) => normalizeOrigin(item))
    .filter(Boolean);

  return items.length > 0
    ? Array.from(new Set(items))
    : fallback.map(normalizeOrigin).filter(Boolean);
}

const rawCorsOrigins = process.env.CORS_ORIGINS ?? process.env.CORS_ORIGIN ?? '';

function parseIntWithFallback(value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function parseFloatWithFallback(value, fallback, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  const parsed = Number.parseFloat(String(value ?? ''));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function parseBoolean(value, fallback = false) {
  if (typeof value !== 'string') return fallback;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

export const config = {
  // Serveur
  port: process.env.PORT || 3001,
  nodeEnv: process.env.NODE_ENV || 'development',
  enableStartupWarmup: parseBoolean(
    process.env.ENABLE_STARTUP_WARMUP,
    process.env.NODE_ENV === 'production'
  ),
  startupWarmupDelayMs: parseIntWithFallback(process.env.STARTUP_WARMUP_DELAY_MS, 1000, {
    min: 0,
    max: 5 * 60 * 1000,
  }),
  warmupIntervalMs: parseIntWithFallback(process.env.WARMUP_INTERVAL_MS, 15 * 60 * 1000, {
    min: 60 * 1000,
    max: 24 * 60 * 60 * 1000,
  }),
  
  // Proxy & Cloudflare origin lock
  trustProxyList: process.env.TRUST_PROXY_LIST || 'loopback,uniquelocal',
  originVerifySecret: String(process.env.ORIGIN_VERIFY_SECRET || '').trim(),

  // Media licensing (CC strict, switchable to commercial-safe via MEDIA_LICENSE_MODE=cc_commercial)
  mediaLicenseMode,
  inatPhotoLicenses: resolvedMediaLicenses,
  inatSoundLicenses: resolvedMediaLicenses,

  // CORS
  corsOrigins: parseCsvList(rawCorsOrigins, DEFAULT_CORS_ORIGINS),
  
  // Timeouts & Retries
  requestTimeoutMs: parseIntWithFallback(process.env.INAT_REQUEST_TIMEOUT_MS, 5000, { min: 500, max: 30000 }),
  maxRetries: parseIntWithFallback(process.env.INAT_MAX_RETRIES, 1, { min: 0, max: 6 }),
  inatMaxConcurrentRequests: parseIntWithFallback(process.env.INAT_MAX_CONCURRENT_REQUESTS, 14, {
    min: 2,
    max: 200,
  }),
  inatBackoffBaseMs: parseIntWithFallback(process.env.INAT_BACKOFF_BASE_MS, 350, { min: 50, max: 5000 }),
  inatBackoffMaxMs: parseIntWithFallback(process.env.INAT_BACKOFF_MAX_MS, 6000, { min: 300, max: 60000 }),

  // AI Coach v2 (single lean mode with Postgres shared cache + adaptive thinking)
  aiApiKey: process.env.AI_API_KEY,
  aiEnabled: parseBoolean(process.env.AI_ENABLED, process.env.NODE_ENV !== 'production'),
  aiModel: String(process.env.AI_MODEL || 'gemini-3.5-flash-lite').trim(),
  aiFallbackModel: String(process.env.AI_FALLBACK_MODEL || 'gemini-2.5-flash-lite').trim(),
  aiTimeoutMs: parseIntWithFallback(process.env.AI_TIMEOUT_MS, 5500, { min: 1000, max: 20000 }),
  aiDailyGlobalCap: parseIntWithFallback(process.env.AI_DAILY_GLOBAL_CAP, 400, { min: 10, max: 50000 }),
  aiMissPerMinutePerIp: parseIntWithFallback(process.env.AI_MISS_PER_MINUTE_PER_IP, 10, { min: 1, max: 120 }),
  aiMissDailyQuotaPerIp: parseIntWithFallback(process.env.AI_MISS_DAILY_QUOTA_PER_IP, 30, { min: 1, max: 1000 }),
  explainRateLimitPerMinute: parseIntWithFallback(process.env.EXPLAIN_RATE_LIMIT_PER_MINUTE, 20, { min: 1, max: 200 }),
  explainDailyQuotaPerIp: parseIntWithFallback(process.env.EXPLAIN_DAILY_QUOTA_PER_IP, 200, { min: 1, max: 5000 }),

  // Reports
  reportsRequireWriteToken: parseBoolean(process.env.REPORTS_REQUIRE_WRITE_TOKEN, false),
  reportsRateLimitPerWindow: parseIntWithFallback(process.env.REPORTS_RATE_LIMIT_PER_WINDOW, 8, { min: 1, max: 200 }),
  reportsRateLimitWindowMs: parseIntWithFallback(process.env.REPORTS_RATE_LIMIT_WINDOW_MS, 10 * 60 * 1000, {
    min: 10 * 1000,
    max: 24 * 60 * 60 * 1000,
  }),
  reportsStoreFile: process.env.REPORTS_STORE_FILE || 'server/data/reports-store.json',
  reportsMaxEntries: parseIntWithFallback(process.env.REPORTS_MAX_ENTRIES, 3000, { min: 100, max: 100000 }),
  reportsRetentionDays: parseIntWithFallback(process.env.REPORTS_RETENTION_DAYS, 45, { min: 1, max: 365 }),
  reportsIpHashSalt:
    process.env.REPORTS_IP_HASH_SALT ||
    process.env.ROUND_HMAC_SECRET ||
    'dev-reports-ip-hash-salt',

  // Product analytics / KPI dashboard (first-party only)
  metricsStoreFile: process.env.METRICS_STORE_FILE || 'server/data/metrics-store.json',
  metricsRetentionHours: parseIntWithFallback(process.env.METRICS_RETENTION_HOURS, 24 * 14, {
    min: 24,
    max: 24 * 90,
  }),
  metricsMaxApiEvents: parseIntWithFallback(process.env.METRICS_MAX_API_EVENTS, 25000, {
    min: 1000,
    max: 2000000,
  }),
  metricsMaxClientEvents: parseIntWithFallback(process.env.METRICS_MAX_CLIENT_EVENTS, 25000, {
    min: 1000,
    max: 1000000,
  }),
  metricsDashboardToken: process.env.METRICS_DASHBOARD_TOKEN || '',
  metricsDashboardRequireToken: parseBoolean(
    process.env.METRICS_DASHBOARD_REQUIRE_TOKEN,
    process.env.NODE_ENV === 'production'
  ),
  balanceDashboardToken: process.env.BALANCE_DASHBOARD_TOKEN || '',
  balanceDashboardRequireToken: parseBoolean(process.env.BALANCE_DASHBOARD_REQUIRE_TOKEN, true),
  balanceDashboardEventLimit: parseIntWithFallback(process.env.BALANCE_DASHBOARD_EVENT_LIMIT, 2000, {
    min: 100,
    max: 20000,
  }),

  // Global difficulty boost:
  // 0   => no boost
  // 0.2 => "20% harder" baseline (lures are closer to the target)
  globalDifficultyBoost: parseFloatWithFallback(process.env.GLOBAL_DIFFICULTY_BOOST, 0.2, {
    min: -0.5,
    max: 0.8,
  }),
  
  // Cache TTLs (en millisecondes)
  questionCacheTtl: parseIntWithFallback(process.env.QUESTION_CACHE_TTL_MS, 1000 * 60 * 10, {
    min: 1000 * 30,
    max: 1000 * 60 * 60 * 6,
  }),
  questionCacheStaleTtl: parseIntWithFallback(process.env.QUESTION_CACHE_STALE_TTL_MS, 1000 * 60 * 60 * 2, {
    min: 1000 * 30,
    max: 1000 * 60 * 60 * 24,
  }),
  autocompleteCacheTtl: parseIntWithFallback(process.env.AUTOCOMPLETE_CACHE_TTL_MS, 1000 * 60 * 15, {
    min: 1000 * 30,
    max: 1000 * 60 * 60 * 6,
  }),
  autocompleteCacheStaleTtl: parseIntWithFallback(process.env.AUTOCOMPLETE_CACHE_STALE_TTL_MS, 1000 * 60 * 60, {
    min: 1000 * 30,
    max: 1000 * 60 * 60 * 24,
  }),
  taxonDetailsCacheTtl: parseIntWithFallback(process.env.TAXON_DETAILS_CACHE_TTL_MS, 1000 * 60 * 60 * 24, {
    min: 1000 * 60,
    max: 1000 * 60 * 60 * 24 * 14,
  }),
  taxonDetailsCacheStaleTtl: parseIntWithFallback(
    process.env.TAXON_DETAILS_CACHE_STALE_TTL_MS,
    1000 * 60 * 60 * 24 * 7,
    { min: 1000 * 60, max: 1000 * 60 * 60 * 24 * 60 }
  ),
  similarSpeciesCacheTtl: parseIntWithFallback(process.env.SIMILAR_SPECIES_CACHE_TTL_MS, 1000 * 60 * 60 * 24 * 7, {
    min: 1000 * 60,
    max: 1000 * 60 * 60 * 24 * 30,
  }),
  similarSpeciesCacheStaleTtl: parseIntWithFallback(
    process.env.SIMILAR_SPECIES_CACHE_STALE_TTL_MS,
    1000 * 60 * 60 * 24 * 30,
    { min: 1000 * 60, max: 1000 * 60 * 60 * 24 * 90 }
  ),
  selectionStateTtl: parseIntWithFallback(process.env.SELECTION_STATE_TTL_MS, 1000 * 60 * 20, {
    min: 1000 * 30,
    max: 1000 * 60 * 60 * 4,
  }),
  
  // Cache limits (sized safely for 512MB VM without swap)
  maxCacheEntries: parseIntWithFallback(process.env.MAX_QUESTION_CACHE_ENTRIES, 150, { min: 50, max: 20000 }),
  maxTaxonDetailsCache: parseIntWithFallback(process.env.MAX_TAXON_DETAILS_CACHE_ENTRIES, 5000, {
    min: 1000,
    max: 200000,
  }),
  maxSelectionStates: parseIntWithFallback(process.env.MAX_SELECTION_STATES, 1200, { min: 100, max: 20000 }),
  maxSimilarSpeciesCache: parseIntWithFallback(process.env.MAX_SIMILAR_SPECIES_CACHE_ENTRIES, 2000, {
    min: 200,
    max: 100000,
  }),
  
  // Quiz settings
  quizChoices: 4,
  lureCount: 3, // QUIZ_CHOICES - 1
  questionQueueSize: 3,
  obsHistoryLimit: 50,

  // Round validation security
  roundStateTtl: parseIntWithFallback(process.env.ROUND_STATE_TTL_MS, 1000 * 60 * 15, {
    min: 1000 * 30,
    max: 1000 * 60 * 60,
  }),
  roundHmacSecret: process.env.ROUND_HMAC_SECRET || '',
  
  // Cooldown
  cooldownTargetN: 60,
  cooldownTargetMs: null, // null = désactivé
  cooldownLureN: parseIntWithFallback(process.env.COOLDOWN_LURE_N, 6, { min: 0, max: 60 }),
  
  // Pool extension & disk persistence
  obsPerPage: parseIntWithFallback(process.env.OBS_POOL_PER_PAGE, 80, { min: 20, max: 200 }),
  maxObsPages: parseIntWithFallback(process.env.OBS_POOL_MAX_PAGES, 3, { min: 1, max: 12 }),
  distinctTaxaTarget: parseIntWithFallback(process.env.OBS_POOL_DISTINCT_TAXA_TARGET, 30, { min: 4, max: 500 }),
  degradePoolMaxTaxa: parseIntWithFallback(process.env.DEGRADE_POOL_MAX_TAXA, 24, { min: 4, max: 200 }),
  degradePoolMaxObsPerTaxon: parseIntWithFallback(process.env.DEGRADE_POOL_MAX_OBS_PER_TAXON, 2, { min: 1, max: 6 }),
  observationPoolPersistEnabled: parseBoolean(
    process.env.OBSERVATION_POOL_PERSIST_ENABLED,
    process.env.NODE_ENV !== 'test'
  ),
  observationPoolStoreFile: process.env.OBSERVATION_POOL_STORE_FILE || 'server/data/observation-pools.json',
  observationPoolDiskMaxEntries: parseIntWithFallback(process.env.OBSERVATION_POOL_DISK_MAX_ENTRIES, 25, {
    min: 1,
    max: 200,
  }),
  observationPoolDiskMaxAgeMs: parseIntWithFallback(
    process.env.OBSERVATION_POOL_DISK_MAX_AGE_MS,
    72 * 60 * 60 * 1000,
    { min: 60 * 1000, max: 30 * 24 * 60 * 60 * 1000 }
  ),
  packPreviewPersistEnabled: parseBoolean(
    process.env.PACK_PREVIEW_PERSIST_ENABLED,
    process.env.NODE_ENV !== 'test'
  ),
  packPreviewStoreFile: process.env.PACK_PREVIEW_STORE_FILE || 'server/data/pack-previews.json',
  packPreviewCacheTtlMs: parseIntWithFallback(
    process.env.PACK_PREVIEW_CACHE_TTL_MS,
    24 * 60 * 60 * 1000,
    { min: 60 * 1000, max: 30 * 24 * 60 * 60 * 1000 }
  ),
  packPreviewDiskMaxAgeMs: parseIntWithFallback(
    process.env.PACK_PREVIEW_DISK_MAX_AGE_MS,
    7 * 24 * 60 * 60 * 1000,
    { min: 60 * 1000, max: 60 * 24 * 60 * 60 * 1000 }
  ),
  
  // Lure thresholds (profondeur LCA normalisée)
  easyLureMinCloseness: 0.82,
  
  // Circuit breaker
  inatCircuitFailureThreshold: 3,
  inatCircuitCooldownMs: 15000,
  inatCircuitHalfOpenMax: 1,

  // Phase 2: Living Biodiversity Lake (R2 SQLite corpus + DwC-A taxonomy + Similarity Graph + Budget Governor)
  corpusR2Enabled: parseBoolean(process.env.CORPUS_R2_ENABLED, false),
  taxonomyDbEnabled: parseBoolean(process.env.TAXONOMY_DB_ENABLED, false),
  similarityDbEnabled: parseBoolean(process.env.SIMILARITY_DB_ENABLED, true),
  snapshotsBaseUrl: String(
    process.env.SNAPSHOTS_BASE_URL || 'https://media.inaturaquizz.com/snapshots/v1'
  ).replace(/\/+$/, ''),
  mediaBaseUrl: String(
    process.env.MEDIA_BASE_URL || 'https://media.inaturaquizz.com'
  ).replace(/\/+$/, ''),
  corpusDbPath: process.env.CORPUS_DB_PATH || 'server/data/corpus-v1.sqlite',
  taxonomyDbPath: process.env.TAXONOMY_DB_PATH || 'server/data/taxonomy-v1.sqlite',
  similarityDbPath: process.env.SIMILARITY_DB_PATH || 'server/data/similarity-v1.sqlite',
  manifestRefreshMs: parseIntWithFallback(process.env.MANIFEST_REFRESH_MS, 30 * 60 * 1000, {
    min: 60 * 1000,
    max: 24 * 60 * 60 * 1000,
  }),
  inatBudgetRpm: parseIntWithFallback(process.env.INAT_BUDGET_RPM, 18, { min: 4, max: 120 }),
  inatBudgetBurst: parseIntWithFallback(process.env.INAT_BUDGET_BURST, 6, { min: 1, max: 30 }),
  inatHardRpmCap: parseIntWithFallback(process.env.INAT_HARD_RPM_CAP, 35, { min: 5, max: 120 }),
  inatHardDailyCap: parseIntWithFallback(process.env.INAT_HARD_DAILY_CAP, 8000, {
    min: 100,
    max: 50000,
  }),
  liveDripEnabled: parseBoolean(process.env.LIVE_DRIP_ENABLED, true),
  liveDripMixRatio: parseFloatWithFallback(process.env.LIVE_DRIP_MIX_RATIO, 0.15, {
    min: 0,
    max: 0.5,
  }),
  liveDripCooldownMs: parseIntWithFallback(process.env.LIVE_DRIP_COOLDOWN_MS, 5 * 60 * 1000, {
    min: 10 * 1000,
    max: 60 * 60 * 1000,
  }),
  liveDripTtlMs: parseIntWithFallback(process.env.LIVE_DRIP_TTL_MS, 20 * 60 * 1000, {
    min: 60 * 1000,
    max: 4 * 60 * 60 * 1000,
  }),
  customCorpusMinObs: parseIntWithFallback(process.env.CUSTOM_CORPUS_MIN_OBS, 40, {
    min: 4,
    max: 500,
  }),
  customCorpusMinTaxa: parseIntWithFallback(process.env.CUSTOM_CORPUS_MIN_TAXA, 10, {
    min: 4,
    max: 100,
  }),
  r2MediaSoftCapGb: parseFloatWithFallback(process.env.R2_MEDIA_SOFT_CAP_GB, 45, {
    min: 1,
    max: 500,
  }),

  // Phase 3: Postgres (Supabase eu-west-3 transaction pooler) & Auth verification
  databaseUrl: process.env.DATABASE_URL || '',
  pgPoolMax: parseIntWithFallback(process.env.PG_POOL_MAX, 3, { min: 1, max: 20 }),
  supabaseUrl: String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
  supabasePublishableKey: String(process.env.SUPABASE_PUBLISHABLE_KEY || '').trim(),
};

/**
 * Build iNaturalist CC license query parameters for observations / species_counts.
 * Respects `MEDIA_LICENSE_MODE` (`cc_non_commercial` | `cc_commercial`).
 *
 * @param {{ includeSounds?: boolean, mode?: 'cc_non_commercial' | 'cc_commercial' }} [opts]
 * @returns {{ photo_license: string, sound_license?: string }}
 */
export function getMediaLicenseParams({ includeSounds = false, mode } = {}) {
  const effectiveMode = mode ? resolveMediaLicenseMode(mode) : config.mediaLicenseMode;
  const licenses = MEDIA_LICENSE_PRESETS[effectiveMode];
  return includeSounds
    ? { photo_license: licenses, sound_license: licenses }
    : { photo_license: licenses };
}

export default config;
