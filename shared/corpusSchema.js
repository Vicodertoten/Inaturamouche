// shared/corpusSchema.js
// Unified SQLite schema & normalization helpers for the Living Biodiversity Lake (corpus + taxonomy).

export const CORPUS_SCHEMA_VERSION = 1;
export const TAXONOMY_SCHEMA_VERSION = 1;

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
  default_photo_json TEXT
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

export default {
  CORPUS_SCHEMA_VERSION,
  TAXONOMY_SCHEMA_VERSION,
  CORPUS_SCHEMA_SQL,
  TAXONOMY_SCHEMA_SQL,
  encodeIdCsv,
  decodeIdCsv,
  normalizeSearchText,
  tokenizeSearchText,
  nextLexPrefix,
  boundedLevenshtein,
};
