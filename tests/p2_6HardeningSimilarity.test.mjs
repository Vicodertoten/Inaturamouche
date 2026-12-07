// tests/p2_6HardeningSimilarity.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';

import {
  CORPUS_SCHEMA_SQL,
  SIMILARITY_SCHEMA_SQL,
  encodeIdCsv,
  toGeoCell2Deg,
  computeGeoOverlap,
  buildSmoothedMonthlyHistogram,
  computeSeasonOverlap,
  computeEcoScore,
  computeInatConfusionScore,
  computeCompositeSimilarityScore,
} from '../shared/corpusSchema.js';
import { InatBudgetGovernor } from '../server/services/inatBudget.js';
import {
  fetchInatJSON,
  registerInatHardQuotaGate,
  inatCircuitBreaker,
} from '../server/services/iNaturalistClient.js';
import { getDifficultyPolicy } from '../server/services/lures-v2/DifficultyPolicy.js';
import { selectLureCandidates } from '../server/services/lures-v2/Selector.js';
import {
  openSimilarityStore,
  closeSimilarityStore,
  getConfusionMapForTaxonIds,
} from '../server/services/similarityStore.js';
import { rebuildSimilarityGraph } from '../scripts/r2/harvestSimilarity.mjs';
import {
  openCorpusStore,
  closeCorpusStore,
  sampleSeededPoolFromCorpus,
} from '../server/services/corpusStore.js';
import { buildQuizQuestion } from '../server/services/questionGenerator.js';
import { config } from '../server/config/index.js';

test('P2.6.2 Hard global quota guard enforces RPM & UTC daily caps without tripping CircuitBreaker', async () => {
  let fakeNow = Date.UTC(2026, 11, 7, 12, 0, 0);
  const gov = new InatBudgetGovernor({
    rpm: 18,
    burst: 6,
    hardRpmCap: 2,
    hardDailyCap: 3,
    nowFn: () => fakeNow,
  });

  // 2 requests within 1 minute succeed, 3rd hits rpm_cap immediately
  assert.deepEqual(gov.consumeHardGlobalQuota(), { allowed: true });
  assert.deepEqual(gov.consumeHardGlobalQuota(), { allowed: true });
  const rpmBlocked = gov.consumeHardGlobalQuota();
  assert.equal(rpmBlocked.allowed, false);
  assert.equal(rpmBlocked.reason, 'rpm_cap');
  assert.ok(rpmBlocked.retryAfterSec >= 1);

  // Advance 61s -> 3rd request allowed, 4th hits daily_cap
  fakeNow += 61_000;
  assert.deepEqual(gov.consumeHardGlobalQuota(), { allowed: true });
  const dailyBlocked = gov.consumeHardGlobalQuota();
  assert.equal(dailyBlocked.allowed, false);
  assert.equal(dailyBlocked.reason, 'daily_cap');
  assert.ok(dailyBlocked.retryAfterSec >= 60);

  // Next UTC day resets daily counter automatically
  fakeNow = Date.UTC(2026, 11, 8, 0, 0, 5);
  assert.deepEqual(gov.consumeHardGlobalQuota(), { allowed: true });

  // Verify fetchInatJSON enforces hard gate and leaves circuit breaker closed
  const prevState = inatCircuitBreaker.state;
  inatCircuitBreaker.recordSuccess();
  registerInatHardQuotaGate(() => ({ allowed: false, reason: 'rpm_cap', retryAfterSec: 42 }));
  try {
    await assert.rejects(
      () => fetchInatJSON('https://api.inaturalist.org/v1/taxa/1', {}, { enforceHardQuota: true }),
      (err) => err.status === 503 && err.code === 'INAT_BUDGET_EXHAUSTED' && err.retryAfterSec === 42
    );
    assert.equal(inatCircuitBreaker.state, 'closed');
  } finally {
    inatCircuitBreaker.state = prevState;
    registerInatHardQuotaGate(null);
  }
});

test('P2.6.4 Pure eco_score and multi-signal composite similarity math', () => {
  assert.equal(toGeoCell2Deg(50.85, 4.35), '25:2');
  assert.equal(toGeoCell2Deg(null, 4.35), null);

  // Small sample safeguard -> neutral 0.5
  assert.equal(computeGeoOverlap(['25:2'], ['25:2'], 1, 1), 0.5);
  assert.equal(computeGeoOverlap(['25:2', '25:3', '24:2'], ['25:2', '25:3', '24:2'], 3, 3), 1);
  assert.equal(computeGeoOverlap(['25:2', '25:3', '24:2'], ['-17:75', '-18:75', '-16:75'], 3, 3), 0);

  // Circular smoothing wraps December <-> January cleanly
  const winterHist = buildSmoothedMonthlyHistogram([5, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5]);
  const summerHist = buildSmoothedMonthlyHistogram([0, 0, 0, 0, 4, 6, 4, 0, 0, 0, 0, 0]);
  assert.equal(winterHist.length, 12);
  assert.ok(winterHist[11] > 0.3 && winterHist[0] > 0.3);
  assert.ok(computeSeasonOverlap(winterHist, summerHist) < 0.05);
  assert.equal(computeSeasonOverlap(buildSmoothedMonthlyHistogram([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), summerHist), 0.5);

  const sameEco = computeEcoScore(
    { cells: ['25:2', '25:3', '24:2'], months: summerHist, geoObsCount: 10 },
    { cells: ['25:2', '25:3', '24:2'], months: summerHist, geoObsCount: 10 }
  );
  assert.ok(sameEco > 0.99);

  // Logarithmic confusion score
  assert.equal(computeInatConfusionScore(0), 0);
  assert.ok(computeInatConfusionScore(5) > 0.4 && computeInatConfusionScore(5) < 0.55);
  assert.equal(computeInatConfusionScore(50), 1);

  // True mimetic lookalike outside family (e.g. Hoverfly vs Wasp: low tax=0.45, high inat=0.85, high eco=0.85)
  const lookalikeScore = computeCompositeSimilarityScore({
    taxScore: 0.45,
    ecoScore: 0.85,
    inatScore: 0.85,
    sameIconic: false,
  });
  assert.ok(lookalikeScore >= 0.84, `Expected lookalike score >= 0.84, got ${lookalikeScore}`);

  // Cross-iconic with ZERO real confusion gets heavily penalized
  const noiseScore = computeCompositeSimilarityScore({
    taxScore: 0.45,
    ecoScore: 0.85,
    inatScore: 0,
    sameIconic: false,
  });
  assert.ok(noiseScore <= 0.35, `Expected cross-iconic noise <= 0.35, got ${noiseScore}`);
});

test('P2.6.4 DifficultyPolicy supports packLevel and Selector preserves lookalikes via effectiveCloseness', () => {
  const beg = getDifficultyPolicy('easy', { packLevel: 'beginner' });
  const mid = getDifficultyPolicy('easy', { packLevel: 'intermediate' });
  const adv = getDifficultyPolicy('easy', { packLevel: 'advanced' });

  assert.deepEqual(beg.composition, [
    { bucket: 'close', count: 1 },
    { bucket: 'mid', count: 1 },
    { bucket: 'far', count: 1 },
  ]);
  assert.deepEqual(mid.composition, [
    { bucket: 'close', count: 2 },
    { bucket: 'mid', count: 1 },
  ]);
  assert.deepEqual(adv.composition, [{ bucket: 'close', count: 3 }]);

  // Lookalike has low taxonomic closeness (0.45) but high composite score (0.89)
  const candidates = [
    { tid: '101', closeness: 0.45, score: 0.89, source: 'similar+lca+eco' },
    { tid: '102', closeness: 0.91, score: 0.90, source: 'lca+eco' },
    { tid: '103', closeness: 0.88, score: 0.87, source: 'lca+eco' },
  ];
  const { selected, relaxLevel } = selectLureCandidates({
    candidates,
    lureCount: 3,
    policy: adv,
    rng: () => 0.1,
  });
  assert.equal(relaxLevel, 0);
  assert.equal(selected.length, 3);
  assert.ok(selected.some((c) => c.tid === '101'), 'Cross-family lookalike must be selected at relaxLevel 0');
});

test('P2.6.3 + P2.6.4 Standalone similarity-v1.sqlite + deterministic Daily Challenge (seed) on corpusStore', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'p26-sim-'));
  const prevCorpusEnabled = config.corpusR2Enabled;
  const origFetch = globalThis.fetch;

  try {
    const corpusPath = path.join(tmpDir, 'corpus-v1.sqlite');
    const simPath = path.join(tmpDir, 'similarity-v1.sqlite');

    const cdb = new DatabaseSync(corpusPath);
    cdb.exec(CORPUS_SCHEMA_SQL);

    const species = [
      { id: 13094, name: 'Parus major', fr: 'Mésange charbonnière', en: 'Great Tit', anc: [48460, 1, 3, 7251, 13092, 13094] },
      { id: 144351, name: 'Cyanistes caeruleus', fr: 'Mésange bleue', en: 'Blue Tit', anc: [48460, 1, 3, 7251, 144350, 144351] },
      { id: 12896, name: 'Erithacus rubecula', fr: 'Rougegorge familier', en: 'European Robin', anc: [48460, 1, 3, 7251, 12895, 12896] },
      { id: 12716, name: 'Turdus merula', fr: 'Merle noir', en: 'Common Blackbird', anc: [48460, 1, 3, 7251, 12715, 12716] },
      { id: 14886, name: 'Fringilla coelebs', fr: 'Pinson des arbres', en: 'Common Chaffinch', anc: [48460, 1, 3, 7251, 14885, 14886] },
      { id: 13858, name: 'Passer domesticus', fr: 'Moineau domestique', en: 'House Sparrow', anc: [48460, 1, 3, 7251, 13857, 13858] },
    ];

    const insTax = cdb.prepare(
      'INSERT INTO taxa (id, name, rank, iconic_taxon_id, ancestor_ids, ancestors_json, name_fr, name_en, name_nl) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const insObs = cdb.prepare(
      'INSERT INTO observations (id, source, taxon_id, uri, lat, lng, place_ids, month, day, has_sound, license_code, photos_json, sounds_json, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const insPack = cdb.prepare('INSERT INTO pack_observations (pack_id, obs_id, taxon_id) VALUES (?, ?, ?)');

    const oldTimestamp = Date.UTC(2026, 11, 5, 10, 0, 0); // Before 2026-12-07
    let obsId = 1000;
    for (const sp of species) {
      insTax.run(sp.id, sp.name, 'species', 3, encodeIdCsv(sp.anc), '[]', sp.fr, sp.en, sp.en);
      for (let k = 0; k < 12; k++) {
        obsId += 1;
        insObs.run(
          obsId,
          'inat',
          sp.id,
          `https://www.inaturalist.org/observations/${obsId}`,
          50.85,
          4.35,
          encodeIdCsv([7008]),
          5,
          10,
          0,
          'cc-by-nc',
          JSON.stringify([{ id: obsId, url: `https://media.inaturaquizz.com/media/photos/${obsId}/medium.webp`, license_code: 'cc-by-nc' }]),
          '[]',
          oldTimestamp
        );
        insPack.run('belgium_birds', obsId, sp.id);
      }
    }
    cdb.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('observationsCount', String(species.length * 12));
    cdb.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('taxaCount', String(species.length));

    // Build standalone similarity-v1.sqlite from corpusDb + synthetic inat_similar_raw
    const sdb = new DatabaseSync(simPath);
    sdb.exec(SIMILARITY_SCHEMA_SQL);
    sdb.prepare('INSERT INTO inat_similar_raw (taxon_id, similar_taxon_id, confusion_count, fetched_at) VALUES (?, ?, ?, ?)').run(
      13094,
      144351,
      48,
      oldTimestamp
    );
    const rebuilt = rebuildSimilarityGraph({ corpusDb: cdb, simDb: sdb, logger: { info() {} } });
    assert.ok(rebuilt.edgesCount >= 20);
    sdb.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('edgesCount', String(rebuilt.edgesCount));
    sdb.close();

    assert.equal(openSimilarityStore(simPath), true);
    const simMap = getConfusionMapForTaxonIds(species.map((s) => s.id));
    assert.ok(simMap);
    // Symmetric edge: 144351 -> 13094 must also carry high inatScore!
    const topForBlueTit = simMap.get('144351')?.[0];
    assert.equal(topForBlueTit?.tid, '13094');
    assert.ok(topForBlueTit.inatScore > 0.9);

    cdb.close();
    assert.equal(openCorpusStore(corpusPath), true);

    // Deterministic seeded pool stability even if a new observation is inserted AFTER the seed date!
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('Daily challenge must not call iNaturalist when R2 corpus is ready');
    };
    config.corpusR2Enabled = true;

    const q1 = await buildQuizQuestion({
      params: { locale: 'fr' },
      cacheKey: 'daily-2026-12-07',
      locale: 'fr',
      gameMode: 'easy',
      geoMode: 'global',
      clientId: 'daily|2026-12-07',
      seed: '2026-12-07',
      clientQuestionIndex: 0,
    });
    assert.equal(fetchCalls, 0);
    assert.equal(q1.headers['X-Pool-Source'], 'r2-corpus-seed');

    // Insert a brand-new mid-day observation AFTER 2026-12-07T00:00:00Z and verify identical result!
    closeCorpusStore();
    const cdb2 = new DatabaseSync(corpusPath);
    cdb2
      .prepare(
        'INSERT INTO observations (id, source, taxon_id, uri, lat, lng, place_ids, month, day, has_sound, license_code, photos_json, sounds_json, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        999999,
        'inat',
        13094,
        'https://www.inaturalist.org/observations/999999',
        50.85,
        4.35,
        ',7008,',
        5,
        12,
        0,
        'cc-by-nc',
        JSON.stringify([{ id: 999999, url: 'https://media.inaturaquizz.com/media/photos/999999/medium.webp', license_code: 'cc-by-nc' }]),
        '[]',
        Date.UTC(2026, 11, 7, 14, 0, 0)
      );
    cdb2.close();
    assert.equal(openCorpusStore(corpusPath), true);

    const poolAfterMidDaySync = sampleSeededPoolFromCorpus({ seed: '2026-12-07', locale: 'fr' });
    assert.ok(poolAfterMidDaySync);
    const q2 = await buildQuizQuestion({
      params: { locale: 'fr' },
      cacheKey: 'daily-2026-12-07',
      locale: 'fr',
      gameMode: 'easy',
      geoMode: 'global',
      clientId: 'daily|2026-12-07',
      seed: '2026-12-07',
      clientQuestionIndex: 0,
    });
    assert.equal(q2.validation.correct_taxon_id, q1.validation.correct_taxon_id);
    assert.deepEqual(q2.payload.choix_mode_facile, q1.payload.choix_mode_facile);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = origFetch;
    config.corpusR2Enabled = prevCorpusEnabled;
    closeCorpusStore();
    closeSimilarityStore();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});
