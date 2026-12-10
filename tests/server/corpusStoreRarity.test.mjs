import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CORPUS_SCHEMA_SQL } from '../../shared/corpusSchema.js';
import {
  openCorpusStore,
  closeCorpusStore,
  getTaxonByIdLocal,
  samplePackPoolFromCorpus,
} from '../../server/services/corpusStore.js';

function makeTmpDbPath(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `corpus-rarity-${label}-`));
  return { dir, dbPath: path.join(dir, 'corpus.sqlite') };
}

test('corpusStore hydrates observations_count and conservation_status on updated schema', (t) => {
  const { dir, dbPath } = makeTmpDbPath('new');
  t.after(() => {
    closeCorpusStore();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const db = new DatabaseSync(dbPath);
  db.exec(CORPUS_SCHEMA_SQL);
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('observationsCount', '1');
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('taxaCount', '1');

  db.prepare(
    `INSERT INTO taxa (
      id, name, rank, iconic_taxon_id, ancestor_ids, ancestors_json,
      name_fr, name_en, name_nl, wikipedia_url, default_photo_json,
      observations_count, conservation_status_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    41970,
    'Lynx pardinus',
    'species',
    40151,
    ',40151,41970,',
    '[]',
    'Lynx ibérique',
    'Iberian Lynx',
    'Iberische lynx',
    'https://fr.wikipedia.org/wiki/Lynx_pardinus',
    JSON.stringify({ medium_url: 'https://media.inaturaquizz.com/photos/1-m.webp' }),
    1240,
    JSON.stringify({ status: 'EN', status_name: 'endangered', authority: 'IUCN Red List' })
  );

  db.prepare(
    `INSERT INTO observations (
      id, source, taxon_id, uri, lat, lng, place_ids, month, day,
      has_sound, license_code, photos_json, sounds_json, added_at
    ) VALUES (?, 'inat', ?, ?, ?, ?, ',', ?, ?, 0, 'cc-by', ?, '[]', ?)`
  ).run(
    1001,
    41970,
    'https://www.inaturalist.org/observations/1001',
    37.1,
    -6.4,
    5,
    12,
    JSON.stringify([{ url: 'https://media.inaturaquizz.com/photos/1-m.webp', license_code: 'cc-by' }]),
    Date.now()
  );

  db.prepare('INSERT INTO pack_observations (pack_id, obs_id, taxon_id) VALUES (?, ?, ?)').run(
    'world_threatened_mammals',
    1001,
    41970
  );
  db.close();

  assert.equal(openCorpusStore(dbPath), true);

  const localTaxon = getTaxonByIdLocal(41970, 'fr');
  assert.ok(localTaxon);
  assert.equal(localTaxon.observations_count, 1240);
  assert.deepEqual(localTaxon.conservation_status, {
    status: 'EN',
    status_name: 'endangered',
    authority: 'IUCN Red List',
  });

  const pool = samplePackPoolFromCorpus('world_threatened_mammals', { locale: 'fr', bypassCache: true });
  assert.ok(pool);
  const pooledTaxon = pool.taxaById.get('41970');
  assert.ok(pooledTaxon);
  assert.equal(pooledTaxon.observations_count, 1240);
  assert.equal(pooledTaxon.conservation_status?.status, 'EN');
});

test('corpusStore remains backward-compatible on legacy SQLite without rarity/IUCN columns', (t) => {
  const { dir, dbPath } = makeTmpDbPath('legacy');
  t.after(() => {
    closeCorpusStore();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE taxa (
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
    CREATE TABLE observations (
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
    CREATE TABLE pack_observations (
      pack_id TEXT NOT NULL,
      obs_id INTEGER NOT NULL,
      taxon_id INTEGER NOT NULL,
      PRIMARY KEY (pack_id, obs_id)
    ) WITHOUT ROWID;
    CREATE TABLE pack_previews (
      pack_id TEXT PRIMARY KEY,
      photos_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE confusion_edges (
      target_taxon_id INTEGER NOT NULL,
      candidate_taxon_id INTEGER NOT NULL,
      score REAL NOT NULL,
      closeness REAL NOT NULL,
      source TEXT NOT NULL,
      PRIMARY KEY (target_taxon_id, candidate_taxon_id)
    ) WITHOUT ROWID;
  `);

  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('observationsCount', '1');
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('taxaCount', '1');
  db.prepare(
    `INSERT INTO taxa (id, name, rank, iconic_taxon_id, ancestor_ids, ancestors_json, name_fr, name_en, name_nl, wikipedia_url, default_photo_json)
     VALUES (?, ?, 'species', 3, ',3,123,', '[]', 'Rougegorge familier', 'European Robin', 'Roodborst', NULL, NULL)`
  ).run(123, 'Erithacus rubecula');
  db.prepare(
    `INSERT INTO observations (id, source, taxon_id, uri, lat, lng, place_ids, month, day, has_sound, license_code, photos_json, sounds_json, added_at)
     VALUES (2001, 'inat', 123, 'https://www.inaturalist.org/observations/2001', 50.8, 4.3, ',', 4, 15, 0, 'cc-by', ?, '[]', ?)`
  ).run(JSON.stringify([{ url: 'https://media.inaturaquizz.com/photos/2-m.webp' }]), Date.now());
  db.prepare('INSERT INTO pack_observations (pack_id, obs_id, taxon_id) VALUES (?, ?, ?)').run(
    'belgium_birds',
    2001,
    123
  );
  db.close();

  assert.equal(openCorpusStore(dbPath), true);

  const localTaxon = getTaxonByIdLocal(123, 'fr');
  assert.ok(localTaxon);
  assert.equal(localTaxon.name, 'Erithacus rubecula');
  assert.equal(localTaxon.observations_count, null);
  assert.equal(localTaxon.conservation_status, null);

  const pool = samplePackPoolFromCorpus('belgium_birds', { locale: 'fr', bypassCache: true });
  assert.ok(pool);
  assert.equal(pool.taxaById.get('123')?.observations_count, null);
  assert.equal(pool.taxaById.get('123')?.conservation_status, null);
});
