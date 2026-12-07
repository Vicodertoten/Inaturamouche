// server/services/taxonomyIndex.js
// Ultra-fast read-only SQLite taxonomy search engine (node:sqlite) synced from Cloudflare R2.

import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config/index.js';
import {
  decodeIdCsv,
  normalizeSearchText,
  tokenizeSearchText,
  nextLexPrefix,
  boundedLevenshtein,
} from '../../shared/corpusSchema.js';

const gunzip = promisify(zlib.gunzip);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');

const VALID_LOCALES = new Set(['fr', 'en', 'nl']);
const MAX_CANDIDATES_PER_TOKEN = 120;
const FUZZY_SHORT_PREFIX_LIMIT = 180;

let dbInstance = null;
let dbPathLoaded = null;
let dbMeta = null;
let syncInFlight = null;

function resolveDbPath(target = config.taxonomyDbPath) {
  if (path.isAbsolute(target)) return target;
  return path.resolve(projectRoot, target);
}

function closeDbQuietly() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors
    }
    dbInstance = null;
    dbPathLoaded = null;
    dbMeta = null;
  }
}

export function closeTaxonomyIndex() {
  closeDbQuietly();
}

export function openTaxonomyIndex(dbPath = resolveDbPath(), { logger } = {}) {
  if (!fs.existsSync(dbPath)) {
    return false;
  }

  closeDbQuietly();
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA cache_size = -4000;'); // Cap SQLite page cache to ~4 MB
    db.exec('PRAGMA temp_store = MEMORY;');

    const metaRows = db.prepare('SELECT key, value FROM meta').all();
    const meta = {};
    for (const row of metaRows) {
      meta[row.key] = row.value;
    }

    dbInstance = db;
    dbPathLoaded = dbPath;
    dbMeta = meta;
    logger?.info?.({ dbPath, taxaCount: Number(meta.taxaCount || 0) }, 'Taxonomy SQLite index opened');
    return true;
  } catch (err) {
    logger?.warn?.({ error: err?.message, dbPath }, 'Failed to open taxonomy SQLite index');
    closeDbQuietly();
    return false;
  }
}

export function isTaxonomyIndexReady() {
  return Boolean(dbInstance);
}

export function getTaxonomyIndexStatus() {
  return {
    ready: Boolean(dbInstance),
    dbPath: dbPathLoaded,
    taxaCount: Number(dbMeta?.taxaCount || 0),
    builtAt: dbMeta?.builtAt || null,
  };
}

/**
 * Download & atomically swap taxonomy-v1.sqlite.gz from Cloudflare R2 when manifest sha256 changes.
 */
export async function syncTaxonomyIndexFromManifest(manifest, { logger, force = false } = {}) {
  if (!config.taxonomyDbEnabled && !force) return false;
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    const targetPath = resolveDbPath();
    const shaFile = `${targetPath}.sha256`;

    // Always try opening an existing local disk copy first for instant boot
    if (!dbInstance && fs.existsSync(targetPath)) {
      openTaxonomyIndex(targetPath, { logger });
    }

    const taxonomyMeta = manifest?.taxonomy;
    if (!taxonomyMeta?.url) {
      return Boolean(dbInstance);
    }

    const expectedSha = String(taxonomyMeta.sha256 || '').trim();
    let currentSha = '';
    try {
      currentSha = (await fsp.readFile(shaFile, 'utf8')).trim();
    } catch {
      currentSha = '';
    }

    if (dbInstance && expectedSha && currentSha === expectedSha) {
      return true;
    }

    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      const response = await fetch(taxonomyMeta.url, {
        headers: { 'User-Agent': 'iNaturaQuizz-API/2.0' },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} fetching taxonomy DB`);
      }
      const gzBuffer = Buffer.from(await response.arrayBuffer());
      const rawBuffer = await gunzip(gzBuffer);

      if (expectedSha) {
        const actualSha = crypto.createHash('sha256').update(rawBuffer).digest('hex');
        if (actualSha !== expectedSha) {
          throw new Error(`Taxonomy DB sha256 mismatch (expected ${expectedSha.slice(0, 12)}, got ${actualSha.slice(0, 12)})`);
        }
      }

      await fsp.mkdir(path.dirname(targetPath), { recursive: true });
      await fsp.writeFile(tmpPath, rawBuffer);
      closeDbQuietly();
      await fsp.rename(tmpPath, targetPath);
      if (expectedSha) {
        await fsp.writeFile(shaFile, expectedSha, 'utf8');
      }
      return openTaxonomyIndex(targetPath, { logger });
    } catch (err) {
      await fsp.unlink(tmpPath).catch(() => {});
      logger?.warn?.({ error: err?.message, url: taxonomyMeta.url }, 'Taxonomy DB sync from R2 failed');
      // Re-open previous valid file if it exists
      if (!dbInstance && fs.existsSync(targetPath)) {
        openTaxonomyIndex(targetPath, { logger });
      }
      return Boolean(dbInstance);
    }
  })().finally(() => {
    syncInFlight = null;
  });

  return syncInFlight;
}

function scoreTaxonMatch(row, queryNorm, queryTokens, locale) {
  const common = row[locale] || row.en || '';
  const commonNorm = normalizeSearchText(common);
  const sciNorm = normalizeSearchText(row.sci);
  const combinedNorm = `${commonNorm} ${sciNorm}`.trim();

  let score = Number(row.weight || 0);

  if (commonNorm === queryNorm || sciNorm === queryNorm) {
    score += 5000;
  } else if (commonNorm.startsWith(queryNorm) || sciNorm.startsWith(queryNorm)) {
    score += 2500;
  }

  let matchedTokens = 0;
  let fuzzyPenalty = 0;
  const hayTokens = combinedNorm ? combinedNorm.split(' ') : [];

  for (const qt of queryTokens) {
    if (hayTokens.some((ht) => ht.startsWith(qt))) {
      matchedTokens += 1;
      continue;
    }
    if (qt.length >= 4) {
      let bestDist = 3;
      for (const ht of hayTokens) {
        if (Math.abs(ht.length - qt.length) > 2 && !ht.startsWith(qt.slice(0, 2))) continue;
        const candidateSlice = ht.length > qt.length + 1 ? ht.slice(0, qt.length + 1) : ht;
        const dist = boundedLevenshtein(qt, candidateSlice, 2);
        if (dist < bestDist) bestDist = dist;
        if (bestDist === 1) break;
      }
      if (bestDist <= 2) {
        matchedTokens += 1;
        fuzzyPenalty += bestDist * 350;
      }
    }
  }

  if (matchedTokens < queryTokens.length) return -1;
  return score - fuzzyPenalty;
}

function formatAutocompleteRow(row, { locale = 'fr', nameFormat = 'vernacular' }) {
  const common = row[locale] || row.en || null;
  const displayName =
    nameFormat === 'scientific'
      ? row.sci
      : common
        ? `${common} (${row.sci})`
        : row.sci;

  return {
    id: row.id,
    name: displayName,
    rank: row.rank,
    ancestor_ids: decodeIdCsv(row.ancestor_ids),
  };
}

/**
 * Local <2ms prefix + fuzzy Levenshtein taxonomy autocomplete.
 * Returns null if the local SQLite database is not initialized.
 */
export function searchTaxaLocal({
  q,
  rank = null,
  locale = 'fr',
  nameFormat = 'vernacular',
  limit = 10,
} = {}) {
  if (!dbInstance) return null;

  const effectiveLocale = VALID_LOCALES.has(locale) ? locale : 'fr';
  const queryNorm = normalizeSearchText(q);
  const queryTokens = tokenizeSearchText(q);
  if (queryTokens.length === 0) return [];

  const searchLocales =
    nameFormat === 'scientific'
      ? ['sci']
      : effectiveLocale === 'en'
        ? ['en', 'sci']
        : [effectiveLocale, 'sci', 'en'];

  // Pick longest token first as most selective B-tree anchor
  const anchorToken = queryTokens.slice().sort((a, b) => b.length - a.length)[0];
  const candidateIds = new Set();

  const prefixStmt = dbInstance.prepare(
    'SELECT taxon_id FROM taxa_tokens WHERE locale = ? AND token >= ? AND token < ? LIMIT ?'
  );

  // Pass 1: exact prefix B-tree scan (<1ms)
  const upper = nextLexPrefix(anchorToken);
  for (const loc of searchLocales) {
    const rows = prefixStmt.all(loc, anchorToken, upper, MAX_CANDIDATES_PER_TOKEN);
    for (const r of rows) candidateIds.add(r.taxon_id);
  }

  const scoreCandidates = (ids) => {
    if (ids.size === 0) return [];
    const idList = Array.from(ids);
    const placeholders = idList.map(() => '?').join(',');
    const sql = rank
      ? `SELECT id, sci, rank, ancestor_ids, fr, en, nl, weight FROM taxa WHERE id IN (${placeholders}) AND rank = ?`
      : `SELECT id, sci, rank, ancestor_ids, fr, en, nl, weight FROM taxa WHERE id IN (${placeholders})`;
    const rows = rank ? dbInstance.prepare(sql).all(...idList, rank) : dbInstance.prepare(sql).all(...idList);

    const scored = [];
    for (const row of rows) {
      const score = scoreTaxonMatch(row, queryNorm, queryTokens, effectiveLocale);
      if (score >= 0) {
        scored.push({ row, score });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.row.id - b.row.id);
    return scored;
  };

  let scored = scoreCandidates(candidateIds);

  // Pass 2: typo-tolerant fallback via 2-3 char short prefix + bounded Levenshtein (<2ms)
  if (scored.length < Math.min(limit, 5) && anchorToken.length >= 4) {
    const shortPrefix = anchorToken.slice(0, anchorToken.length >= 6 ? 3 : 2);
    const shortUpper = nextLexPrefix(shortPrefix);
    const fuzzyIds = new Set(candidateIds);
    for (const loc of searchLocales) {
      const rows = prefixStmt.all(loc, shortPrefix, shortUpper, FUZZY_SHORT_PREFIX_LIMIT);
      for (const r of rows) fuzzyIds.add(r.taxon_id);
    }
    if (fuzzyIds.size > candidateIds.size) {
      scored = scoreCandidates(fuzzyIds);
    }
  }

  return scored
    .slice(0, limit)
    .map(({ row }) => formatAutocompleteRow(row, { locale: effectiveLocale, nameFormat }));
}

/**
 * Resolve basic taxon details locally by IDs (used to enrich snapshots or avoid iNat calls).
 */
export function getTaxaDetailsLocal(ids, locale = 'fr') {
  if (!dbInstance || !Array.isArray(ids) || ids.length === 0) return new Map();
  const effectiveLocale = VALID_LOCALES.has(locale) ? locale : 'fr';
  const cleanIds = Array.from(
    new Set(ids.map((id) => Number.parseInt(String(id), 10)).filter((n) => Number.isFinite(n) && n > 0))
  );
  if (cleanIds.length === 0) return new Map();

  const placeholders = cleanIds.map(() => '?').join(',');
  const rows = dbInstance
    .prepare(`SELECT id, sci, rank, ancestor_ids, fr, en, nl FROM taxa WHERE id IN (${placeholders})`)
    .all(...cleanIds);

  const out = new Map();
  for (const row of rows) {
    out.set(String(row.id), {
      id: row.id,
      name: row.sci,
      rank: row.rank,
      preferred_common_name: row[effectiveLocale] || row.en || null,
      english_common_name: row.en || null,
      ancestor_ids: decodeIdCsv(row.ancestor_ids),
      names: {
        fr: row.fr || null,
        en: row.en || null,
        nl: row.nl || null,
      },
    });
  }
  return out;
}

export default {
  openTaxonomyIndex,
  closeTaxonomyIndex,
  isTaxonomyIndexReady,
  getTaxonomyIndexStatus,
  syncTaxonomyIndexFromManifest,
  searchTaxaLocal,
  getTaxaDetailsLocal,
};
