// tests/p3aStatelessPostgres.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';

import {
  CORPUS_SCHEMA_SQL,
  TAXONOMY_SCHEMA_SQL,
  SIMILARITY_SCHEMA_SQL,
  encodeIdCsv,
  computePlayerConfusionScore,
  computeCompositeSimilarityScore,
} from '../shared/corpusSchema.js';
import {
  createRoundSession,
  submitRoundAnswer,
  __resetRoundStoreForTests,
  __clearRoundCacheOnlyForTests,
} from '../server/services/roundStore.js';
import { openCorpusStore, closeCorpusStore } from '../server/services/corpusStore.js';
import { openTaxonomyIndex, closeTaxonomyIndex } from '../server/services/taxonomyIndex.js';
import {
  recordPlayerConfusion,
  getPendingConfusionsCount,
  flushPlayerConfusions,
  __resetConfusionTelemetryForTests,
} from '../server/services/confusionTelemetry.js';
import { rebuildSimilarityGraph } from '../scripts/r2/harvestSimilarity.mjs';

test('P3A.1 Stateless AES-256-GCM rounds survive Fly VM restart/failover with 0 iNat calls (Easy & Hard)', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'p3a-rounds-'));
  const origFetch = globalThis.fetch;

  try {
    const corpusPath = path.join(tmpDir, 'corpus.sqlite');
    const taxPath = path.join(tmpDir, 'taxonomy.sqlite');

    const cdb = new DatabaseSync(corpusPath);
    cdb.exec(CORPUS_SCHEMA_SQL);
    cdb
      .prepare(
        'INSERT INTO taxa (id, name, rank, iconic_taxon_id, ancestor_ids, ancestors_json, name_fr, name_en, name_nl) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(13094, 'Parus major', 'species', 3, encodeIdCsv([48460, 1, 3, 7251, 13092, 13094]), '[]', 'Mésange charbonnière', 'Great Tit', 'Koolmees');
    cdb
      .prepare(
        'INSERT INTO taxa (id, name, rank, iconic_taxon_id, ancestor_ids, ancestors_json, name_fr, name_en, name_nl) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(144351, 'Cyanistes caeruleus', 'species', 3, encodeIdCsv([48460, 1, 3, 7251, 144350, 144351]), '[]', 'Mésange bleue', 'Blue Tit', 'Pimpelmees');
    cdb.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('observationsCount', '2');
    cdb.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('taxaCount', '2');
    cdb.close();

    const tdb = new DatabaseSync(taxPath);
    tdb.exec(TAXONOMY_SCHEMA_SQL);
    const insTax = tdb.prepare('INSERT INTO taxa (id, sci, rank, ancestor_ids, fr, en, nl, weight) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    insTax.run(3, 'Aves', 'class', ',48460,1,3,', 'Oiseaux', 'Birds', 'Vogels', 100);
    insTax.run(7251, 'Passeriformes', 'order', ',48460,1,3,7251,', 'Passereaux', 'Perching Birds', 'Zangvogels', 90);
    insTax.run(13092, 'Parus', 'genus', ',48460,1,3,7251,13092,', 'Mésanges', 'True Tits', 'Mezen', 80);
    insTax.run(12896, 'Erithacus rubecula', 'species', ',48460,1,3,7251,12896,', 'Rougegorge familier', 'European Robin', 'Roodborst', 70);
    tdb.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('taxaCount', '4');
    tdb.close();

    assert.equal(openCorpusStore(corpusPath), true);
    assert.equal(openTaxonomyIndex(taxPath), true);
    __resetRoundStoreForTests();
    __resetConfusionTelemetryForTests();

    let networkCalls = 0;
    globalThis.fetch = async () => {
      networkCalls += 1;
      throw new Error('Must not call iNaturalist during stateless round validation');
    };

    // --- Easy Mode across VM failover ---
    const easyRound = createRoundSession({
      clientId: 'client-eu-1',
      gameMode: 'easy',
      correctTaxonId: '13094',
      correctAnswer: { id: 13094, name: 'Parus major', preferred_common_name: 'Mésange charbonnière' },
      obsId: 987654,
      locale: 'fr',
    });
    assert.ok(easyRound.round_signature.startsWith('v2.'));

    // Wipe in-memory roundCache to simulate Fly VM restart / second instance
    __clearRoundCacheOnlyForTests();

    // Tampered token or mismatched clientId must be rejected with 403
    await assert.rejects(
      () =>
        submitRoundAnswer({
          roundId: easyRound.round_id,
          roundSignature: `${easyRound.round_signature.slice(0, -2)}AA`,
          clientId: 'client-eu-1',
          selectedTaxonId: '13094',
        }),
      (err) => err.status === 403 && err.code === 'INVALID_ROUND_SIGNATURE'
    );
    await assert.rejects(
      () =>
        submitRoundAnswer({
          roundId: easyRound.round_id,
          roundSignature: easyRound.round_signature,
          clientId: 'wrong-client',
          selectedTaxonId: '13094',
        }),
      (err) => err.status === 403 && err.code === 'INVALID_ROUND_SIGNATURE'
    );

    // Wrong answer succeeds statelessly, reconstructs localized correct_answer from SQLite & records confusion
    const easyRes = await submitRoundAnswer({
      roundId: easyRound.round_id,
      roundSignature: easyRound.round_signature,
      clientId: 'client-eu-1',
      selectedTaxonId: '144351',
    });
    assert.equal(easyRes.status, 'lose');
    assert.equal(easyRes.round_consumed, true);
    assert.equal(easyRes.correct_taxon_id, '13094');
    assert.equal(easyRes.correct_answer?.preferred_common_name, 'Mésange charbonnière');
    assert.equal(easyRes.correct_answer?.ancestors?.some((a) => a.rank === 'genus' && a.name === 'Parus'), true);
    assert.equal(easyRes.inaturalist_url, 'https://www.inaturalist.org/observations/987654');
    assert.equal(getPendingConfusionsCount(), 1);
    assert.equal(networkCalls, 0);

    // --- Hard Mode multi-guess across VM failovers (0 iNat calls for guessed taxa!) ---
    const hardRound = createRoundSession({
      clientId: 'client-eu-2',
      gameMode: 'hard',
      correctTaxonId: '13094',
      obsId: 123456,
      locale: 'fr',
      hardMode: { max_guesses: 3, base_points: 30 },
    });

    // Guess 1 (wrong, taxon resolved from taxonomy-v1.sqlite only) on a different VM
    __clearRoundCacheOnlyForTests();
    const g1 = await submitRoundAnswer({
      roundId: hardRound.round_id,
      roundSignature: hardRound.round_signature,
      clientId: 'client-eu-2',
      roundAction: 'hard_guess',
      selectedTaxonId: '12896',
    });
    assert.equal(g1.status, 'playing');
    assert.equal(g1.hard_state.guesses_used, 1);
    assert.equal(g1.hard_state.guesses_remaining, 2);
    assert.equal(g1.selected_taxon?.preferred_common_name, 'Rougegorge familier');
    assert.ok(g1.round_signature?.startsWith('v2.'), 'Hard mode must rotate stateless round_signature');

    // Guess 2 (correct) after another VM failover using rotated signature
    __clearRoundCacheOnlyForTests();
    const g2 = await submitRoundAnswer({
      roundId: hardRound.round_id,
      roundSignature: g1.round_signature,
      clientId: 'client-eu-2',
      roundAction: 'hard_guess',
      selectedTaxonId: '13094',
    });
    assert.equal(g2.status, 'win');
    assert.equal(g2.round_consumed, true);
    assert.equal(g2.hard_state.guesses_used, 2);
    assert.equal(g2.hard_state.guesses_remaining, 1);
    assert.equal(networkCalls, 0);
  } finally {
    globalThis.fetch = origFetch;
    __resetRoundStoreForTests();
    __resetConfusionTelemetryForTests();
    closeCorpusStore();
    closeTaxonomyIndex();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test('P3A.2 Confusion telemetry batches UNNEST SQL, retries on error, and feeds player_score into similarity graph', async () => {
  __resetConfusionTelemetryForTests();

  assert.equal(recordPlayerConfusion(13094, 13094), false, 'Self-confusion must be ignored');
  assert.equal(recordPlayerConfusion(13094, 144351), true);
  assert.equal(recordPlayerConfusion(13094, 144351), true);
  assert.equal(recordPlayerConfusion(12896, 12716), true);
  assert.equal(getPendingConfusionsCount(), 2);

  // Transient DB failure re-queues entries cleanly
  const failed = await flushPlayerConfusions({
    queryFn: async () => {
      throw new Error('connection reset');
    },
  });
  assert.equal(failed.flushed, 0);
  assert.equal(getPendingConfusionsCount(), 2);

  // Next flush succeeds with exact aggregated counts
  let capturedParams = null;
  const ok = await flushPlayerConfusions({
    queryFn: async (_sql, params) => {
      capturedParams = params;
      return { rowCount: 2 };
    },
  });
  assert.equal(ok.flushed, 2);
  assert.equal(getPendingConfusionsCount(), 0);
  assert.deepEqual(capturedParams, [
    [13094, 12896],
    [144351, 12716],
    [2, 1],
  ]);

  // Verify playerScore math and similarity graph integration
  assert.equal(computePlayerConfusionScore(0), 0);
  assert.ok(computePlayerConfusionScore(10) > 0.65 && computePlayerConfusionScore(10) < 0.75);
  assert.equal(computePlayerConfusionScore(30), 1);

  const boosted = computeCompositeSimilarityScore({
    taxScore: 0.4,
    ecoScore: 0.8,
    inatScore: 0,
    playerScore: 0.8,
    sameIconic: false,
  });
  assert.ok(boosted >= 0.78, `Expected player-confusion lookalike score >= 0.78, got ${boosted}`);

  // Verify rebuildSimilarityGraph writes player_score and 'player' source tag
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'p3a-sim-'));
  try {
    const cdb = new DatabaseSync(path.join(tmpDir, 'c.sqlite'));
    cdb.exec(CORPUS_SCHEMA_SQL);
    const insTax = cdb.prepare(
      'INSERT INTO taxa (id, name, rank, iconic_taxon_id, ancestor_ids, ancestors_json, name_fr, name_en, name_nl) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    insTax.run(13094, 'Parus major', 'species', 3, ',48460,1,3,7251,13094,', '[]', 'Mésange', 'Great Tit', 'Koolmees');
    insTax.run(144351, 'Cyanistes caeruleus', 'species', 3, ',48460,1,3,7251,144351,', '[]', 'Mésange bleue', 'Blue Tit', 'Pimpelmees');
    const sdb = new DatabaseSync(path.join(tmpDir, 's.sqlite'));
    sdb.exec(SIMILARITY_SCHEMA_SQL);

    const playerNeighbors = new Map([
      [13094, new Map([[144351, 15]])],
      [144351, new Map([[13094, 15]])],
    ]);
    rebuildSimilarityGraph({ corpusDb: cdb, simDb: sdb, playerNeighbors, logger: { info() {} } });
    const edge = sdb
      .prepare('SELECT player_score, source FROM similarity_edges WHERE target_taxon_id = 13094 AND candidate_taxon_id = 144351')
      .get();
    assert.ok(edge.player_score > 0.75);
    assert.ok(edge.source.includes('player'));
    sdb.close();
    cdb.close();
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});
