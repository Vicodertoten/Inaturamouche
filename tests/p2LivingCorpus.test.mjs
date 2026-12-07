// tests/p2LivingCorpus.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';

import {
  isAllowedMediaLicense,
  filterObservationMediaByLicense,
} from '../server/services/licenseGuard.js';
import {
  CORPUS_SCHEMA_SQL,
  encodeIdCsv,
  boundedLevenshtein,
} from '../shared/corpusSchema.js';
import { buildTaxonomyDatabaseFromDir } from '../scripts/r2/buildTaxonomyDb.mjs';
import {
  openTaxonomyIndex,
  closeTaxonomyIndex,
  searchTaxaLocal,
  getTaxaDetailsLocal,
} from '../server/services/taxonomyIndex.js';
import {
  openCorpusStore,
  closeCorpusStore,
  samplePackPoolFromCorpus,
  queryCustomPoolFromCorpus,
  getCorpusPreviewForPack,
} from '../server/services/corpusStore.js';
import { InatBudgetGovernor } from '../server/services/inatBudget.js';
import {
  storeDripObservations,
  pickLiveDripObservation,
  clearLiveDripBuffers,
} from '../server/services/liveDripService.js';
import { buildQuizQuestion } from '../server/services/questionGenerator.js';
import { config } from '../server/config/index.js';
import { runWithConcurrency } from '../scripts/r2/harvestCorpus.mjs';

test('P2.1 licenseGuard strictly rejects ARR, null, ND and respects commercial mode', () => {
  assert.equal(isAllowedMediaLicense('cc0', 'cc_non_commercial'), true);
  assert.equal(isAllowedMediaLicense('cc-by-nc-sa', 'cc_non_commercial'), true);
  assert.equal(isAllowedMediaLicense('cc-by-nc', 'cc_commercial'), false);
  assert.equal(isAllowedMediaLicense('cc-by-sa', 'cc_commercial'), true);
  assert.equal(isAllowedMediaLicense('cc-by-nd', 'cc_non_commercial'), false);
  assert.equal(isAllowedMediaLicense('cc-by-nc-nd', 'cc_non_commercial'), false);
  assert.equal(isAllowedMediaLicense('all-rights-reserved', 'cc_non_commercial'), false);
  assert.equal(isAllowedMediaLicense(null, 'cc_non_commercial'), false);
  assert.equal(isAllowedMediaLicense('', 'cc_non_commercial'), false);

  const mixedObs = {
    id: 1,
    photos: [
      { id: 10, url: 'https://x/a.jpg', license_code: null },
      { id: 11, url: 'https://x/b.jpg', license_code: 'cc-by-nd' },
      { id: 12, url: 'https://x/c.jpg', license_code: 'cc-by-nc' },
    ],
    sounds: [{ id: 20, file_url: 'https://x/s.mp3', license_code: 'cc-by-nc-nd' }],
  };
  const filteredNonComm = filterObservationMediaByLicense(mixedObs, { mode: 'cc_non_commercial' });
  assert.equal(filteredNonComm.photos.length, 1);
  assert.equal(filteredNonComm.photos[0].id, 12);
  assert.equal(filteredNonComm.sounds.length, 0);

  const rejectedSound = filterObservationMediaByLicense(mixedObs, {
    mode: 'cc_non_commercial',
    requireSound: true,
  });
  assert.equal(rejectedSound, null);

  const rejectedComm = filterObservationMediaByLicense(mixedObs, { mode: 'cc_commercial' });
  assert.equal(rejectedComm, null);
});

test('P2.2 DwC-A builder + taxonomyIndex supports accents, multi-token, typos (Levenshtein) and rank filter', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'p2-tax-'));
  try {
    const extractDir = path.join(tmpDir, 'dwca');
    await fsp.mkdir(extractDir, { recursive: true });

    await fsp.writeFile(
      path.join(extractDir, 'taxa.csv'),
      [
        'id,parentNameUsageID,scientificName,taxonRank',
        '3,,Aves,class',
        '13092,3,Parus,genus',
        '13094,13092,Parus major,species',
        '144351,3,Cyanistes caeruleus,species',
        '12896,3,Erithacus rubecula,species',
        '47126,,Plantae,kingdom',
      ].join('\n'),
      'utf8'
    );
    await fsp.writeFile(
      path.join(extractDir, 'VernacularNames-french.csv'),
      [
        'id,vernacularName',
        '3,Oiseaux',
        '13094,Mésange charbonnière',
        '144351,Mésange bleue',
        '12896,Rougegorge familier',
      ].join('\n'),
      'utf8'
    );
    await fsp.writeFile(
      path.join(extractDir, 'VernacularNames-english.csv'),
      [
        'id,vernacularName',
        '3,Birds',
        '13094,Great Tit',
        '144351,Eurasian Blue Tit',
        '12896,European Robin',
      ].join('\n'),
      'utf8'
    );
    await fsp.writeFile(
      path.join(extractDir, 'VernacularNames-dutch.csv'),
      ['id,vernacularName', '13094,Koolmees', '144351,Pimpelmees'].join('\n'),
      'utf8'
    );

    const dbPath = path.join(tmpDir, 'taxonomy-v1.sqlite');
    const built = await buildTaxonomyDatabaseFromDir({
      extractDir,
      outputPath: dbPath,
      catalogTaxonIds: new Set([13094]),
      logger: { info() {} },
    });
    assert.ok(built.taxaCount >= 5);
    assert.equal(fs.existsSync(dbPath), true);

    assert.equal(openTaxonomyIndex(dbPath), true);

    // Accent-insensitive multi-token prefix search
    const exact = searchTaxaLocal({ q: 'mesange char', locale: 'fr' });
    assert.equal(exact.length, 1);
    assert.equal(exact[0].id, 13094);
    assert.equal(exact[0].name, 'Mésange charbonnière (Parus major)');
    assert.deepEqual(exact[0].ancestor_ids, [3, 13092, 13094]);

    // Typo tolerance via bounded Levenshtein
    assert.equal(boundedLevenshtein('mesange', 'mezange', 2), 1);
    const fuzzy = searchTaxaLocal({ q: 'mezange charboniere', locale: 'fr' });
    assert.ok(fuzzy.length >= 1);
    assert.equal(fuzzy[0].id, 13094);

    // Dutch locale + scientific format + rank filter
    const nlRes = searchTaxaLocal({ q: 'koolm', locale: 'nl' });
    assert.equal(nlRes[0].id, 13094);
    assert.equal(nlRes[0].name, 'Koolmees (Parus major)');

    const sciRes = searchTaxaLocal({ q: 'parus', locale: 'fr', nameFormat: 'scientific', rank: 'species' });
    assert.equal(sciRes.length, 1);
    assert.equal(sciRes[0].name, 'Parus major');

    const details = getTaxaDetailsLocal([13094, 144351], 'en');
    assert.equal(details.get('13094').preferred_common_name, 'Great Tit');
    assert.equal(details.get('144351').names.nl, 'Pimpelmees');
  } finally {
    closeTaxonomyIndex();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test('P2.3 + P2.4 corpusStore serves official packs, custom corpus-first queries, and 0-iNat quiz questions', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'p2-corpus-'));
  const prevCorpusEnabled = config.corpusR2Enabled;
  const prevDripEnabled = config.liveDripEnabled;
  const origFetch = globalThis.fetch;

  try {
    const dbPath = path.join(tmpDir, 'corpus-v1.sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec(CORPUS_SCHEMA_SQL);

    const species = [
      { id: 13094, name: 'Parus major', fr: 'Mésange charbonnière', en: 'Great Tit', nl: 'Koolmees', anc: [48460, 1, 3, 13094] },
      { id: 144351, name: 'Cyanistes caeruleus', fr: 'Mésange bleue', en: 'Blue Tit', nl: 'Pimpelmees', anc: [48460, 1, 3, 144351] },
      { id: 12896, name: 'Erithacus rubecula', fr: 'Rougegorge familier', en: 'European Robin', nl: 'Roodborst', anc: [48460, 1, 3, 12896] },
      { id: 12716, name: 'Turdus merula', fr: 'Merle noir', en: 'Common Blackbird', nl: 'Merel', anc: [48460, 1, 3, 12716] },
      { id: 14886, name: 'Fringilla coelebs', fr: 'Pinson des arbres', en: 'Common Chaffinch', nl: 'Vink', anc: [48460, 1, 3, 14886] },
      { id: 13858, name: 'Passer domesticus', fr: 'Moineau domestique', en: 'House Sparrow', nl: 'Huismus', anc: [48460, 1, 3, 13858] },
    ];

    const insTaxon = db.prepare(
      'INSERT INTO taxa (id, name, rank, iconic_taxon_id, ancestor_ids, ancestors_json, name_fr, name_en, name_nl, wikipedia_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const insObs = db.prepare(
      'INSERT INTO observations (id, source, taxon_id, uri, lat, lng, place_ids, month, day, has_sound, license_code, photos_json, sounds_json, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const insLink = db.prepare(
      'INSERT INTO pack_observations (pack_id, obs_id, taxon_id) VALUES (?, ?, ?)'
    );
    const insEdge = db.prepare(
      'INSERT INTO confusion_edges (target_taxon_id, candidate_taxon_id, score, closeness, source) VALUES (?, ?, ?, ?, ?)'
    );

    let obsId = 900001;
    for (const sp of species) {
      insTaxon.run(sp.id, sp.name, 'species', 3, encodeIdCsv(sp.anc), '[]', sp.fr, sp.en, sp.nl, null);
      for (let k = 0; k < 3; k++) {
        const photoUrl = `https://media.inaturaquizz.com/media/photos/${obsId}/medium.webp`;
        insObs.run(
          obsId,
          'inat',
          sp.id,
          `https://www.inaturalist.org/observations/${obsId}`,
          50.85,
          4.35,
          encodeIdCsv([7008, 97391]),
          5,
          10 + k,
          0,
          'cc-by-nc',
          JSON.stringify([{ id: obsId, url: photoUrl, attribution: '(c) Test, CC BY-NC', license_code: 'cc-by-nc' }]),
          '[]',
          Date.now()
        );
        insLink.run('belgium_birds', obsId, sp.id);
        obsId += 1;
      }
      for (const other of species) {
        if (other.id !== sp.id) {
          insEdge.run(sp.id, other.id, 0.88, 0.75, 'similar+lca');
        }
      }
    }

    db.prepare('INSERT INTO pack_previews (pack_id, photos_json, updated_at) VALUES (?, ?, ?)').run(
      'belgium_birds',
      JSON.stringify([
        { url: 'https://media.inaturaquizz.com/media/photos/900001/medium.webp', taxonId: 13094, name: 'Parus major' },
      ]),
      Date.now()
    );
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('observationsCount', '18');
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('taxaCount', '6');
    db.close();

    assert.equal(openCorpusStore(dbPath), true);

    // Previews instant hit
    const previews = getCorpusPreviewForPack('belgium_birds');
    assert.equal(previews.length, 1);
    assert.ok(previews[0].url.startsWith('https://media.inaturaquizz.com/media/photos/'));

    // Official pack pool hydration
    const nlPool = samplePackPoolFromCorpus('belgium_birds', { locale: 'nl' });
    assert.equal(nlPool.taxonList.length, 6);
    assert.equal(nlPool.source, 'r2-corpus');
    assert.equal(nlPool.taxaById.get('13094').preferred_common_name, 'Koolmees');
    assert.ok(nlPool.confusionMap.get('13094').length >= 4);

    // Custom corpus-first query matches taxon ancestor + place + bbox + month
    const customHit = queryCustomPoolFromCorpus({
      taxonIds: [3],
      placeIds: [7008],
      bbox: { swlat: 49.5, nelat: 51.5, swlng: 2.5, nelng: 6.4 },
      monthDayFilter: { predicate: ({ month }) => month === 5 },
      locale: 'fr',
      minObs: 12,
      minTaxa: 5,
    });
    assert.ok(customHit);
    assert.equal(customHit.source, 'r2-corpus-custom');
    assert.equal(customHit.taxonList.length, 6);

    // Custom query below threshold gracefully returns null (fallback to iNat)
    const customMiss = queryCustomPoolFromCorpus({
      taxonIds: [3],
      placeIds: [999999],
      minObs: 12,
      minTaxa: 5,
    });
    assert.equal(customMiss, null);

    // End-to-end buildQuizQuestion: ZERO network fetch calls to iNaturalist!
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('Unexpected live iNaturalist network call during R2 corpus test');
    };
    config.corpusR2Enabled = true;
    config.liveDripEnabled = false;

    const easyQ = await buildQuizQuestion({
      params: { taxon_id: '3', place_id: '7008', locale: 'fr' },
      cacheKey: 'p2-test-belgium-birds-easy',
      locale: 'fr',
      gameMode: 'easy',
      geoMode: 'global',
      clientId: 'p2-tester',
      pack: { id: 'belgium_birds', type: 'dynamic' },
      isCustomPack: false,
    });
    assert.equal(fetchCalls, 0);
    assert.equal(easyQ.headers['X-Pool-Source'], 'r2-corpus');
    assert.equal(easyQ.payload.choices.length, 4);
    assert.ok(easyQ.payload.image_urls[0].startsWith('https://media.inaturaquizz.com/media/photos/'));

    const hardQ = await buildQuizQuestion({
      params: { taxon_id: '3', place_id: '7008', locale: 'en' },
      cacheKey: 'p2-test-belgium-birds-hard',
      locale: 'en',
      gameMode: 'hard',
      geoMode: 'global',
      clientId: 'p2-tester',
      pack: { id: 'belgium_birds', type: 'dynamic' },
      isCustomPack: false,
    });
    assert.equal(fetchCalls, 0);
    assert.equal(hardQ.headers['X-Pool-Source'], 'r2-corpus');
    assert.ok(hardQ.validation.correct_answer.preferred_common_name);
  } finally {
    globalThis.fetch = origFetch;
    config.corpusR2Enabled = prevCorpusEnabled;
    config.liveDripEnabled = prevDripEnabled;
    closeCorpusStore();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test('P2.4 InatBudgetGovernor + liveDripService enforces P1/P2 priority, latency cutoff and ~15% mixing', () => {
  let fakeNow = 100000;
  const gov = new InatBudgetGovernor({
    rpm: 12,
    burst: 4,
    liveDripEnabled: true,
    nowFn: () => fakeNow,
  });

  // With full tokens (4/4) and healthy latency, P2 drip is allowed
  assert.equal(gov.canRunLiveDrip(), true);
  assert.equal(gov.tryAcquire('P2'), true); // 3 tokens left
  assert.equal(gov.tryAcquire('P2'), true); // 2 tokens left (50% threshold)
  assert.equal(gov.tryAcquire('P2'), true); // 1 token left (<50%)
  assert.equal(gov.tryAcquire('P2'), false); // Denied to protect P1 reserve!
  assert.equal(gov.tryAcquire('P1'), true); // P1 still granted from reserved token!
  assert.equal(gov.tryAcquire('P1'), false); // Exhausted

  // Refill tokens, then spike latency > 1500ms -> P2 drip shuts off automatically
  fakeNow += 60000;
  gov.recordLatency(2200);
  assert.equal(gov.canRunLiveDrip(), false);
  assert.equal(gov.tryAcquire('P2'), false);
  assert.equal(gov.tryAcquire('P1'), true);

  // Live drip ring-buffer mixing
  clearLiveDripBuffers();
  storeDripObservations('world_birds', [
    {
      id: 777001,
      taxon: { id: 13094, name: 'Parus major' },
      photos: [{ id: 1, url: 'https://static.inaturalist.org/photos/1/medium.jpg', license_code: 'cc-by' }],
      sounds: [],
    },
  ]);

  // rng() < 0.15 -> picks fresh drip obs; rng() >= 0.15 -> returns null (corpus stays used)
  const hit = pickLiveDripObservation('world_birds', {
    targetTaxonId: '13094',
    rng: () => 0.05,
    mixRatio: 0.15,
  });
  assert.equal(hit?.id, 777001);

  const miss = pickLiveDripObservation('world_birds', {
    targetTaxonId: '13094',
    rng: () => 0.5,
    mixRatio: 0.15,
  });
  assert.equal(miss, null);
  clearLiveDripBuffers();
});

test('P2.3 runWithConcurrency bounds parallel workers and preserves result order', async () => {
  let active = 0;
  let peak = 0;
  const items = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const out = await runWithConcurrency(items, 6, async (n) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 10));
    active -= 1;
    return n * 2;
  });
  assert.deepEqual(out, items.map((n) => n * 2));
  assert.ok(peak <= 6 && peak >= 2);
});
