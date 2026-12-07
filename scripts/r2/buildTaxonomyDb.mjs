// scripts/r2/buildTaxonomyDb.mjs
// Offline monthly builder: downloads iNaturalist official DwC-A taxonomy dump (0 API calls)
// and compiles a compact read-only SQLite database (node:sqlite) for <2ms local autocomplete.

import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import dotenv from 'dotenv';
import {
  TAXONOMY_SCHEMA_SQL,
  TAXONOMY_SCHEMA_VERSION,
  encodeIdCsv,
  tokenizeSearchText,
} from '../../shared/corpusSchema.js';
import { getPackDefinitions } from '../../server/packs/index.js';
import { R2Client, createR2ConfigFromEnv } from './r2Client.mjs';

dotenv.config();

const DEFAULT_DWCA_URL = 'https://www.inaturalist.org/taxa/inaturalist-taxonomy.dwca.zip';
const ALLOWED_RANKS = new Set([
  'species',
  'subspecies',
  'variety',
  'form',
  'hybrid',
  'genus',
  'subgenus',
  'tribe',
  'subfamily',
  'family',
  'superfamily',
  'order',
  'class',
  'phylum',
  'kingdom',
]);

const RANK_WEIGHTS = new Map([
  ['species', 1000],
  ['subspecies', 650],
  ['variety', 500],
  ['genus', 450],
  ['family', 350],
  ['order', 280],
  ['class', 240],
  ['phylum', 180],
  ['kingdom', 150],
]);

export function parseCsvLine(line) {
  const fields = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

async function parseVernacularFile(filePath, targetMap) {
  if (!fs.existsSync(filePath)) return 0;
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  let headerIdx = null;
  let count = 0;

  for await (const line of rl) {
    if (!line) continue;
    const cols = parseCsvLine(line);
    if (!headerIdx) {
      const lower = cols.map((c) => c.trim().toLowerCase());
      headerIdx = {
        id: lower.indexOf('id'),
        name: lower.indexOf('vernacularname'),
      };
      if (headerIdx.id < 0 || headerIdx.name < 0) {
        throw new Error(`Unexpected columns in ${path.basename(filePath)}: ${cols.join(',')}`);
      }
      continue;
    }
    const id = Number.parseInt(cols[headerIdx.id], 10);
    const name = String(cols[headerIdx.name] || '').trim();
    if (!Number.isFinite(id) || id <= 0 || !name) continue;
    // Keep the first listed vernacular name (iNat orders preferred name first)
    if (!targetMap.has(id)) {
      targetMap.set(id, name);
      count += 1;
    }
  }

  return count;
}

function collectCatalogTaxonIds() {
  const ids = new Set();
  for (const pack of getPackDefinitions()) {
    if (Array.isArray(pack.taxa_ids)) {
      for (const id of pack.taxa_ids) {
        const num = Number(id);
        if (Number.isFinite(num) && num > 0) ids.add(num);
      }
    }
    if (pack.api_params?.taxon_id) {
      for (const raw of String(pack.api_params.taxon_id).split(',')) {
        const num = Number.parseInt(raw.trim(), 10);
        if (Number.isFinite(num) && num > 0) ids.add(num);
      }
    }
  }
  return ids;
}

function parseParentId(raw) {
  if (!raw) return null;
  const match = String(raw).match(/(\d+)\s*$/);
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * Compile a standalone read-only taxonomy SQLite database from an extracted DwC-A directory.
 */
export async function buildTaxonomyDatabaseFromDir({
  extractDir,
  outputPath,
  catalogTaxonIds = collectCatalogTaxonIds(),
  logger = console,
}) {
  const taxaCsv = path.join(extractDir, 'taxa.csv');
  if (!fs.existsSync(taxaCsv)) {
    throw new Error(`Missing taxa.csv in ${extractDir}`);
  }

  const frNames = new Map();
  const enNames = new Map();
  const nlNames = new Map();

  const [frCount, enCount, nlCount] = await Promise.all([
    parseVernacularFile(path.join(extractDir, 'VernacularNames-french.csv'), frNames),
    parseVernacularFile(path.join(extractDir, 'VernacularNames-english.csv'), enNames),
    parseVernacularFile(path.join(extractDir, 'VernacularNames-dutch.csv'), nlNames),
  ]);
  logger.info?.(`[taxonomy] Vernacular names loaded: fr=${frCount}, en=${enCount}, nl=${nlCount}`);

  // Pass 1: Read parent pointers & identify taxa we want to keep
  const parentById = new Map();
  const candidates = new Map(); // id -> { id, sci, rank, parentId }

  {
    const rl = readline.createInterface({
      input: fs.createReadStream(taxaCsv, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });
    let idx = null;
    for await (const line of rl) {
      if (!line) continue;
      const cols = parseCsvLine(line);
      if (!idx) {
        const lower = cols.map((c) => c.trim().toLowerCase());
        idx = {
          id: lower.indexOf('id'),
          parent: lower.indexOf('parentnameusageid'),
          sci: lower.indexOf('scientificname'),
          rank: lower.indexOf('taxonrank'),
        };
        if (idx.id < 0 || idx.sci < 0 || idx.rank < 0) {
          throw new Error(`Unexpected taxa.csv header: ${cols.join(',')}`);
        }
        continue;
      }

      const id = Number.parseInt(cols[idx.id], 10);
      if (!Number.isFinite(id) || id <= 0) continue;
      const parentId = idx.parent >= 0 ? parseParentId(cols[idx.parent]) : null;
      if (parentId) parentById.set(id, parentId);

      const rank = String(cols[idx.rank] || '').trim().toLowerCase();
      if (!ALLOWED_RANKS.has(rank)) continue;

      const hasCommon = frNames.has(id) || enNames.has(id) || nlNames.has(id);
      const isCatalog = catalogTaxonIds.has(id);
      const isHighRank = rank === 'kingdom' || rank === 'phylum' || rank === 'class' || rank === 'order' || rank === 'family';

      if (hasCommon || isCatalog || isHighRank) {
        const sci = String(cols[idx.sci] || '').trim();
        if (!sci) continue;
        candidates.set(id, { id, sci, rank, parentId });
      }
    }
  }

  logger.info?.(`[taxonomy] Selected ${candidates.size} taxa (parent graph size: ${parentById.size})`);

  // Resolve full ancestor_ids array for each selected taxon
  function resolveAncestors(id) {
    const chain = [];
    const seen = new Set();
    let cur = id;
    let guard = 0;
    while (cur && !seen.has(cur) && guard < 40) {
      seen.add(cur);
      chain.push(cur);
      cur = parentById.get(cur) || null;
      guard += 1;
    }
    chain.reverse();
    return chain;
  }

  await fsp.mkdir(path.dirname(outputPath), { recursive: true });
  if (fs.existsSync(outputPath)) {
    await fsp.unlink(outputPath);
  }

  const db = new DatabaseSync(outputPath);
  try {
    db.exec('PRAGMA journal_mode = OFF;');
    db.exec('PRAGMA synchronous = OFF;');
    db.exec('PRAGMA temp_store = MEMORY;');
    db.exec('PRAGMA page_size = 4096;');
    db.exec(TAXONOMY_SCHEMA_SQL);

    const insertTaxon = db.prepare(
      'INSERT OR REPLACE INTO taxa (id, sci, rank, ancestor_ids, fr, en, nl, weight) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const insertToken = db.prepare(
      'INSERT OR IGNORE INTO taxa_tokens (locale, token, neg_weight, taxon_id) VALUES (?, ?, ?, ?)'
    );

    let tokenRows = 0;
    db.exec('BEGIN TRANSACTION;');

    for (const item of candidates.values()) {
      const fr = frNames.get(item.id) || null;
      const en = enNames.get(item.id) || null;
      const nl = nlNames.get(item.id) || null;

      let weight = RANK_WEIGHTS.get(item.rank) || 200;
      if (catalogTaxonIds.has(item.id)) weight += 500;
      if (fr) weight += 120;
      if (en) weight += 80;
      if (nl) weight += 60;

      const negWeight = -weight;
      const ancestorsCsv = encodeIdCsv(resolveAncestors(item.id));
      insertTaxon.run(item.id, item.sci, item.rank, ancestorsCsv, fr, en, nl, weight);

      for (const token of tokenizeSearchText(item.sci)) {
        insertToken.run('sci', token, negWeight, item.id);
        tokenRows += 1;
      }
      if (fr) {
        for (const token of tokenizeSearchText(fr)) {
          insertToken.run('fr', token, negWeight, item.id);
          tokenRows += 1;
        }
      }
      if (en) {
        for (const token of tokenizeSearchText(en)) {
          insertToken.run('en', token, negWeight, item.id);
          tokenRows += 1;
        }
      }
      if (nl) {
        for (const token of tokenizeSearchText(nl)) {
          insertToken.run('nl', token, negWeight, item.id);
          tokenRows += 1;
        }
      }
    }

    const insertMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
    const builtAt = new Date().toISOString();
    insertMeta.run('schemaVersion', String(TAXONOMY_SCHEMA_VERSION));
    insertMeta.run('builtAt', builtAt);
    insertMeta.run('taxaCount', String(candidates.size));
    insertMeta.run('tokenRows', String(tokenRows));

    db.exec('COMMIT;');
    db.exec('VACUUM;');
    db.exec('ANALYZE;');

    logger.info?.(`[taxonomy] Built ${outputPath} (${candidates.size} taxa, ${tokenRows} token rows)`);
    return {
      outputPath,
      taxaCount: candidates.size,
      tokenRows,
      builtAt,
    };
  } finally {
    db.close();
  }
}

async function downloadFile(url, destPath) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'iNaturaQuizz-TaxonomyBuilder/2.0 (+https://inaturaquizz.com)' },
  });
  if (!response.ok) {
    throw new Error(`Failed downloading DwC-A (${response.status}): ${url}`);
  }
  const fileStream = fs.createWriteStream(destPath);
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    fileStream.write(Buffer.from(value));
  }
  await new Promise((resolve, reject) => {
    fileStream.end(() => resolve());
    fileStream.on('error', reject);
  });
}

function parseCliArgs(argv) {
  const args = {
    url: DEFAULT_DWCA_URL,
    extractDir: null,
    output: path.resolve('server/data/taxonomy-v1.sqlite'),
    upload: false,
    dryRun: false,
  };
  for (const raw of argv) {
    if (raw === '--upload') args.upload = true;
    else if (raw === '--dry-run') args.dryRun = true;
    else if (raw.startsWith('--url=')) args.url = raw.slice('--url='.length);
    else if (raw.startsWith('--dir=')) args.extractDir = raw.slice('--dir='.length);
    else if (raw.startsWith('--output=')) args.output = path.resolve(raw.slice('--output='.length));
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  let tempDir = null;
  let extractDir = args.extractDir;

  try {
    if (!extractDir) {
      tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'inat-dwca-'));
      const zipPath = path.join(tempDir, 'inaturalist-taxonomy.dwca.zip');
      extractDir = path.join(tempDir, 'extracted');
      await fsp.mkdir(extractDir, { recursive: true });

      console.info(`[taxonomy] Downloading ${args.url} ...`);
      await downloadFile(args.url, zipPath);
      console.info('[taxonomy] Extracting taxa.csv & VernacularNames-{french,english,dutch}.csv ...');
      execFileSync(
        'unzip',
        [
          '-o',
          '-q',
          zipPath,
          'taxa.csv',
          'VernacularNames-french.csv',
          'VernacularNames-english.csv',
          'VernacularNames-dutch.csv',
          '-d',
          extractDir,
        ],
        { stdio: 'inherit' }
      );
    }

    const result = await buildTaxonomyDatabaseFromDir({
      extractDir,
      outputPath: args.output,
      logger: console,
    });

    if (args.upload && !args.dryRun) {
      const r2Config = createR2ConfigFromEnv();
      const r2 = new R2Client(r2Config);
      const rawBuffer = await fsp.readFile(args.output);
      const uploaded = await r2.putGzipBuffer('snapshots/v1/taxonomy-v1.sqlite.gz', rawBuffer, {
        cacheControl: 'public, max-age=3600, stale-while-revalidate=86400',
      });

      const existingManifest = (await r2.getJson('snapshots/v1/manifest.json')) || {
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
      };
      existingManifest.updatedAt = new Date().toISOString();
      existingManifest.taxonomy = {
        key: 'snapshots/v1/taxonomy-v1.sqlite.gz',
        url: `${r2Config.publicBaseUrl}/snapshots/v1/taxonomy-v1.sqlite.gz`,
        sha256: uploaded.rawSha256,
        gzipBytes: uploaded.bytes,
        rawBytes: uploaded.rawBytes,
        taxaCount: result.taxaCount,
        builtAt: result.builtAt,
      };
      await r2.putJson('snapshots/v1/manifest.json', existingManifest);
      console.info(
        `[taxonomy] Uploaded to R2 (${(uploaded.bytes / 1024 / 1024).toFixed(2)} MB gz, sha256=${uploaded.rawSha256.slice(0, 12)})`
      );
    }
  } finally {
    if (tempDir) {
      await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[taxonomy] Build failed:', err);
    process.exit(1);
  });
}
