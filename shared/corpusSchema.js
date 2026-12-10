// shared/corpusSchema.js
// Unified SQLite schema & normalization helpers for the Living Biodiversity Lake (corpus + taxonomy).

export const CORPUS_SCHEMA_VERSION = 1;
export const TAXONOMY_SCHEMA_VERSION = 1;
export const SIMILARITY_SCHEMA_VERSION = 1;

export const SIMILARITY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS similar_fetched_taxa (
  taxon_id INTEGER PRIMARY KEY,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS inat_similar_raw (
  taxon_id INTEGER NOT NULL,
  similar_taxon_id INTEGER NOT NULL,
  confusion_count INTEGER NOT NULL DEFAULT 1,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (taxon_id, similar_taxon_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS taxon_eco_profile (
  taxon_id INTEGER PRIMARY KEY,
  cells_json TEXT NOT NULL DEFAULT '[]',
  months_json TEXT NOT NULL DEFAULT '[]',
  geo_obs_count INTEGER NOT NULL DEFAULT 0,
  month_obs_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS similarity_edges (
  target_taxon_id INTEGER NOT NULL,
  candidate_taxon_id INTEGER NOT NULL,
  score REAL NOT NULL,
  closeness REAL NOT NULL,
  eco_score REAL NOT NULL DEFAULT 0.5,
  inat_score REAL NOT NULL DEFAULT 0,
  player_score REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  PRIMARY KEY (target_taxon_id, candidate_taxon_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_sim_edges_target ON similarity_edges(target_taxon_id, score DESC);
`;

export const CORPUS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS taxa (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  rank TEXT NOT NULL,
  iconic_taxon_id INTEGER,
  ancestor_ids TEXT NOT NULL DEFAULT ',',
  ancestors_json TEXT NOT NULL DEFAULT '[]',
  name_fr TEXT,
  name_en TEXT,
  name_nl TEXT,
  wikipedia_url TEXT,
  default_photo_json TEXT,
  observations_count INTEGER,
  conservation_status_json TEXT
);

CREATE TABLE IF NOT EXISTS observations (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'inat',
  taxon_id INTEGER NOT NULL,
  uri TEXT,
  lat REAL,
  lng REAL,
  place_ids TEXT NOT NULL DEFAULT ',',
  month INTEGER,
  day INTEGER,
  has_sound INTEGER NOT NULL DEFAULT 0,
  license_code TEXT NOT NULL,
  photos_json TEXT NOT NULL,
  sounds_json TEXT NOT NULL DEFAULT '[]',
  added_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pack_observations (
  pack_id TEXT NOT NULL,
  obs_id INTEGER NOT NULL,
  taxon_id INTEGER NOT NULL,
  PRIMARY KEY (pack_id, obs_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS pack_previews (
  pack_id TEXT PRIMARY KEY,
  photos_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS confusion_edges (
  target_taxon_id INTEGER NOT NULL,
  candidate_taxon_id INTEGER NOT NULL,
  score REAL NOT NULL,
  closeness REAL NOT NULL,
  source TEXT NOT NULL,
  PRIMARY KEY (target_taxon_id, candidate_taxon_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_pack_obs_taxon ON pack_observations(pack_id, taxon_id);
CREATE INDEX IF NOT EXISTS idx_obs_taxon_month ON observations(taxon_id, month);
CREATE INDEX IF NOT EXISTS idx_obs_geo ON observations(lat, lng) WHERE lat IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_obs_sound ON observations(has_sound) WHERE has_sound = 1;
CREATE INDEX IF NOT EXISTS idx_confusion_target ON confusion_edges(target_taxon_id, score DESC);
`;

export const TAXONOMY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS taxa (
  id INTEGER PRIMARY KEY,
  sci TEXT NOT NULL,
  rank TEXT NOT NULL,
  ancestor_ids TEXT NOT NULL DEFAULT ',',
  fr TEXT,
  en TEXT,
  nl TEXT,
  weight INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS taxa_tokens (
  locale TEXT NOT NULL,
  token TEXT NOT NULL,
  neg_weight INTEGER NOT NULL,
  taxon_id INTEGER NOT NULL,
  PRIMARY KEY (locale, token, neg_weight, taxon_id)
) WITHOUT ROWID;
`;

/**
 * Format an array of integer IDs as a comma-delimited string ",1,2,3," for fast SQL LIKE matching.
 *
 * @param {Array<number|string>} ids
 * @returns {string}
 */
export function encodeIdCsv(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return ',';
  const cleaned = [];
  const seen = new Set();
  for (const raw of ids) {
    const num = Number.parseInt(String(raw), 10);
    if (!Number.isFinite(num) || num <= 0 || seen.has(num)) continue;
    seen.add(num);
    cleaned.push(num);
  }
  return cleaned.length > 0 ? `,${cleaned.join(',')},` : ',';
}

/**
 * Decode a ",1,2,3," CSV string back to an array of positive integers.
 *
 * @param {string|null|undefined} csv
 * @returns {number[]}
 */
export function decodeIdCsv(csv) {
  if (typeof csv !== 'string' || csv.length < 2) return [];
  const out = [];
  for (const part of csv.split(',')) {
    if (!part) continue;
    const num = Number.parseInt(part, 10);
    if (Number.isFinite(num) && num > 0) out.push(num);
  }
  return out;
}

/**
 * Normalize text for accent-insensitive, punctuation-free tokenization.
 *
 * @param {string} value
 * @returns {string}
 */
export function normalizeSearchText(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Tokenize a text string into unique search tokens (length >= 2).
 *
 * @param {string} value
 * @returns {string[]}
 */
export function tokenizeSearchText(value) {
  const normalized = normalizeSearchText(value);
  if (!normalized) return [];
  const tokens = normalized.split(' ').filter((token) => token.length >= 2);
  return Array.from(new Set(tokens));
}

/**
 * Compute the exclusive upper bound for a lexicographical prefix range query:
 * `WHERE token >= prefix AND token < nextLexPrefix(prefix)`.
 *
 * @param {string} prefix
 * @returns {string}
 */
export function nextLexPrefix(prefix) {
  if (!prefix) return '\uffff';
  const lastCode = prefix.charCodeAt(prefix.length - 1);
  return prefix.slice(0, -1) + String.fromCharCode(lastCode + 1);
}

/**
 * Compute bounded Levenshtein distance between two short strings.
 * Returns `maxDistance + 1` early if strings exceed the threshold.
 *
 * @param {string} a
 * @param {string} b
 * @param {number} [maxDistance=2]
 * @returns {number}
 */
export function boundedLevenshtein(a, b, maxDistance = 2) {
  if (a === b) return 0;
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDistance) return maxDistance + 1;
  if (lenA === 0) return lenB <= maxDistance ? lenB : maxDistance + 1;
  if (lenB === 0) return lenA <= maxDistance ? lenA : maxDistance + 1;

  let prev = new Array(lenB + 1);
  let curr = new Array(lenB + 1);
  for (let j = 0; j <= lenB; j++) prev[j] = j;

  for (let i = 1; i <= lenA; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[lenB];
}

// ── Multi-Signal Similarity & Ecological Co-occurrence Pure Helpers ──

const MIN_ECO_SAMPLES = 3;
const INAT_CONFUSION_SATURATION_COUNT = 50;
const PLAYER_CONFUSION_SATURATION_COUNT = 30;
const CROSS_ICONIC_NO_CONFUSION_PENALTY = 0.25;

/**
 * Project (lat, lng) into a coarse 2°×2° (~200 km) geographic cell key.
 * Returns null for invalid coordinates.
 */
export function toGeoCell2Deg(lat, lng) {
  if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') {
    return null;
  }
  const la = Number(lat);
  const lo = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
  if (la < -90 || la > 90 || lo < -180 || lo > 180) return null;
  return `${Math.floor(la / 2)}:${Math.floor(lo / 2)}`;
}

/**
 * Sørensen–Dice geographic overlap on 2°×2° cell sets.
 * Returns neutral 0.5 when either species has fewer than MIN_ECO_SAMPLES geo observations.
 */
export function computeGeoOverlap(cellsA, cellsB, geoObsA = cellsA?.length || 0, geoObsB = cellsB?.length || 0) {
  if (!Array.isArray(cellsA) || !Array.isArray(cellsB)) return 0.5;
  if (geoObsA < MIN_ECO_SAMPLES || geoObsB < MIN_ECO_SAMPLES) return 0.5;
  if (cellsA.length === 0 || cellsB.length === 0) return 0.5;

  const setB = cellsB instanceof Set ? cellsB : new Set(cellsB);
  let shared = 0;
  for (const cell of cellsA) {
    if (setB.has(cell)) shared += 1;
  }
  const denom = cellsA.length + setB.size;
  return denom > 0 ? Math.min(1, (2 * shared) / denom) : 0.5;
}

/**
 * Build a circularly smoothed (0.20 / 0.60 / 0.20) 12-month probability distribution.
 * Input: 12-element array of raw monthly counts (index 0 = January .. 11 = December).
 * Returns [] if total observations < MIN_ECO_SAMPLES.
 */
export function buildSmoothedMonthlyHistogram(monthCounts) {
  if (!Array.isArray(monthCounts) || monthCounts.length !== 12) return [];
  let total = 0;
  for (let i = 0; i < 12; i++) {
    total += Math.max(0, Number(monthCounts[i]) || 0);
  }
  if (total < MIN_ECO_SAMPLES) return [];

  const rawProbs = monthCounts.map((c) => Math.max(0, Number(c) || 0) / total);
  const smoothed = new Array(12);
  for (let m = 0; m < 12; m++) {
    const prev = rawProbs[(m + 11) % 12];
    const curr = rawProbs[m];
    const next = rawProbs[(m + 1) % 12];
    smoothed[m] = Number((0.2 * prev + 0.6 * curr + 0.2 * next).toFixed(5));
  }
  return smoothed;
}

/**
 * Phenological seasonal overlap coefficient: sum(min(pA[m], pB[m])).
 * Returns neutral 0.5 if either histogram is empty (<3 dated observations).
 */
export function computeSeasonOverlap(histA, histB) {
  if (!Array.isArray(histA) || !Array.isArray(histB)) return 0.5;
  if (histA.length !== 12 || histB.length !== 12) return 0.5;
  let sum = 0;
  for (let m = 0; m < 12; m++) {
    sum += Math.min(Number(histA[m]) || 0, Number(histB[m]) || 0);
  }
  return Math.max(0, Math.min(1, sum));
}

/**
 * Combined spatio-temporal ecological co-occurrence score: 0.65 * geo + 0.35 * season.
 */
export function computeEcoScore(profileA, profileB) {
  if (!profileA || !profileB) return 0.5;
  const geo = computeGeoOverlap(
    profileA.cells,
    profileB.cells,
    profileA.geoObsCount,
    profileB.geoObsCount
  );
  const season = computeSeasonOverlap(profileA.months, profileB.months);
  return Math.max(0, Math.min(1, 0.65 * geo + 0.35 * season));
}

/**
 * Logarithmic normalization of iNaturalist misidentification counts into [0, 1].
 */
export function computeInatConfusionScore(count) {
  const n = Math.max(0, Number(count) || 0);
  if (n <= 0) return 0;
  return Math.min(1, Math.log1p(n) / Math.log1p(INAT_CONFUSION_SATURATION_COUNT));
}

/**
 * Logarithmic normalization of anonymized real player confusion counts into [0, 1].
 */
export function computePlayerConfusionScore(count) {
  const n = Math.max(0, Number(count) || 0);
  if (n <= 0) return 0;
  return Math.min(1, Math.log1p(n) / Math.log1p(PLAYER_CONFUSION_SATURATION_COUNT));
}

/**
 * State-of-the-art multi-signal composite lure similarity score in [0, 1].
 * Protects true visual/mimetic lookalikes across families when real confusion > 0,
 * while penalizing cross-iconic noise when no real confusion exists.
 */
export function computeCompositeSimilarityScore({
  taxScore = 0,
  ecoScore = 0.5,
  inatScore = 0,
  playerScore = 0,
  sameIconic = true,
} = {}) {
  const tax = Math.max(0, Math.min(1, Number(taxScore) || 0));
  const eco = Math.max(0, Math.min(1, Number(ecoScore) || 0.5));
  const inat = Math.max(0, Math.min(1, Number(inatScore) || 0));
  const player = Math.max(0, Math.min(1, Number(playerScore) || 0));

  const realConf =
    inat > 0 && player > 0 ? 0.5 * inat + 0.5 * player : Math.max(inat, player);

  if (realConf > 0) {
    const blended = 0.45 * tax + 0.4 * realConf + 0.15 * eco;
    const lookalikeFloor = 0.7 * realConf + 0.3 * eco;
    return Math.max(0, Math.min(1, Math.max(blended, lookalikeFloor)));
  }

  let base = 0.75 * tax + 0.25 * eco;
  if (!sameIconic) {
    base = Math.max(0, base - CROSS_ICONIC_NO_CONFUSION_PENALTY);
  }
  return Math.max(0, Math.min(1, base));
}

export default {
  CORPUS_SCHEMA_VERSION,
  TAXONOMY_SCHEMA_VERSION,
  SIMILARITY_SCHEMA_VERSION,
  CORPUS_SCHEMA_SQL,
  TAXONOMY_SCHEMA_SQL,
  SIMILARITY_SCHEMA_SQL,
  encodeIdCsv,
  decodeIdCsv,
  normalizeSearchText,
  tokenizeSearchText,
  nextLexPrefix,
  boundedLevenshtein,
  toGeoCell2Deg,
  computeGeoOverlap,
  buildSmoothedMonthlyHistogram,
  computeSeasonOverlap,
  computeEcoScore,
  computeInatConfusionScore,
  computePlayerConfusionScore,
  computeCompositeSimilarityScore,
};
