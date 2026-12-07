#!/usr/bin/env node
// scripts/build-encyclopedia-seed.mjs
// Builds a compact static JSON seed for the client encyclopedia (/collection),
// replacing the ~5.2 MB live /api/taxa fetch on every new visitor's homepage load.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const packsDir = path.join(projectRoot, 'client', 'public', 'packs');
const outputFile = path.join(packsDir, 'encyclopedia-seed.json');
const apiBase = process.env.SEED_API_BASE || 'https://inaturamouche-api.fly.dev';

function compactTaxon(taxon) {
  if (!taxon?.id) return null;
  const ancestorIds = Array.isArray(taxon.ancestor_ids)
    ? taxon.ancestor_ids
    : (Array.isArray(taxon.ancestors) ? taxon.ancestors.map((a) => a.id).filter(Boolean) : []);

  const photo = taxon.default_photo
    ? {
        square_url: taxon.default_photo.square_url || taxon.default_photo.url || '',
        medium_url: taxon.default_photo.medium_url || '',
        url: taxon.default_photo.url || '',
      }
    : null;

  const entry = {
    id: taxon.id,
    name: taxon.name || '',
    preferred_common_name: taxon.preferred_common_name || taxon.name || '',
    rank: taxon.rank || 'species',
    iconic_taxon_id: taxon.iconic_taxon_id ?? null,
    ancestor_ids: ancestorIds,
    default_photo: photo,
    wikipedia_url: taxon.wikipedia_url || '',
    observations_count: Number(taxon.observations_count) || 0,
  };

  if (taxon.conservation_status?.status) {
    entry.conservation_status = {
      status: taxon.conservation_status.status,
      status_name: taxon.conservation_status.status_name || '',
    };
  }

  return entry;
}

async function main() {
  const mushrooms = JSON.parse(await fs.readFile(path.join(packsDir, 'common_european_mushrooms.json'), 'utf8'));
  const trees = JSON.parse(await fs.readFile(path.join(packsDir, 'common_european_trees.json'), 'utf8'));
  const ids = [...new Set([...mushrooms, ...trees].map((item) => item?.inaturalist_id).filter(Boolean))];

  const compact = [];
  const batchSize = 50;
  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize);
    const url = `${apiBase}/api/taxa?ids=${encodeURIComponent(batch.join(','))}&locale=en`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed fetching batch ${i / batchSize + 1}: HTTP ${res.status}`);
    }
    const list = await res.json();
    for (const taxon of Array.isArray(list) ? list : []) {
      const cleaned = compactTaxon(taxon);
      if (cleaned) compact.push(cleaned);
    }
  }

  await fs.writeFile(outputFile, JSON.stringify(compact), 'utf8');
  const stat = await fs.stat(outputFile);
  console.log(`Wrote ${compact.length} compact taxa to ${outputFile} (${(stat.size / 1024).toFixed(1)} KB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
