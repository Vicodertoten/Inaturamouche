import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { sanitizeObservation, getObservationPool } from '../server/services/observationPool.js';
import {
  persistObservationPool,
  flushObservationPoolStore,
  hydrateQuestionCacheFromDisk,
  resetObservationPoolStoreForTests,
} from '../server/services/observationPoolStore.js';
import { buildWarmupPoolParams, WARMUP_PRIORITY_PACK_IDS } from '../server/services/warmup.js';
import { findPackById } from '../server/packs/index.js';
import { config, getMediaLicenseParams } from '../server/config/index.js';
import { buildCacheKey } from '../lib/quiz-utils.js';
import { SmartCache } from '../lib/smart-cache.js';
import { questionCache } from '../server/cache/questionCache.js';

test('sanitizeObservation extracts photos, sounds and taxon info', () => {
  const raw = {
    id: 123,
    uri: 'u',
    photos: [{ id: 1, url: 'http://a', attribution: 'A' }],
    sounds: [{ id: 5, file_url: 'http://s', attribution: 'S' }],
    observed_on_details: { month: 6, day: 7 },
    taxon: { id: 42, name: 'Taxon42', ancestor_ids: [1, 2], iconic_taxon_id: 10 },
  };

  const s = sanitizeObservation(raw);
  assert.equal(s.id, 123);
  assert.equal(Array.isArray(s.photos), true);
  assert.equal(s.photos[0].url, 'http://a');
  assert.equal(s.taxon.id, 42);
  assert.deepEqual(s.observedMonthDay, { month: 6, day: 7 });
});

test('getObservationPool returns cached pool when cache hit', async () => {
  const fakePool = {
    taxonList: ['1'],
    byTaxon: new Map([['1', [{ id: 1, taxon: { id: 1 }, photos: [{ id: 1, url: 'u' }] }]]]),
  };
  const cacheEntry = { value: fakePool, isStale: false };
  const originalGetEntry = questionCache.getEntry.bind(questionCache);
  questionCache.getEntry = () => cacheEntry;

  try {
    const res = await getObservationPool({ cacheKey: 'k', params: {} });
    assert.equal(res.cacheStatus, 'hit');
    assert.equal(res.pool.taxonList.length, 1);
  } finally {
    questionCache.getEntry = originalGetEntry;
  }
});

test('getObservationPool falls back to degraded local pool when iNat is unavailable', async () => {
  questionCache.clear();
  const basePool = {
    timestamp: Date.now(),
    version: Date.now(),
    taxonList: ['11', '12', '13', '14'],
    taxonSet: new Set(['11', '12', '13', '14']),
    byTaxon: new Map([
      ['11', [{ id: 1100, taxon: { id: 11 }, photos: [{ id: 1, url: 'u1' }] }]],
      ['12', [{ id: 1200, taxon: { id: 12 }, photos: [{ id: 2, url: 'u2' }] }]],
      ['13', [{ id: 1300, taxon: { id: 13 }, photos: [{ id: 3, url: 'u3' }] }]],
      ['14', [{ id: 1400, taxon: { id: 14 }, photos: [{ id: 4, url: 'u4' }] }]],
    ]),
    observationCount: 4,
    source: 'inat',
  };
  questionCache.set('existing-pool', basePool);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('inat down');
  };

  try {
    const res = await getObservationPool({
      cacheKey: 'new-pool-key',
      params: { taxon_id: '11,12,13,14' },
    });
    assert.equal(res.cacheStatus, 'degrade');
    assert.equal(res.pool?.source, 'degrade-local');
    assert.ok(Array.isArray(res.pool?.taxonList));
    assert.ok(res.pool.taxonList.length >= 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('warmup prioritizes popular bird packs and matches quiz cache keys', () => {
  assert.ok(WARMUP_PRIORITY_PACK_IDS.includes('europe_birds'));
  assert.ok(WARMUP_PRIORITY_PACK_IDS.includes('world_birds'));

  const pack = findPackById('europe_birds');
  assert.ok(pack);

  const warmupKey = buildCacheKey(buildWarmupPoolParams(pack, { locale: 'fr' }));
  const quizKey = buildCacheKey({
    quality_grade: 'research',
    photos: true,
    rank: 'species',
    per_page: config.obsPerPage,
    locale: 'fr',
    ...(pack.api_params || {}),
    ...getMediaLicenseParams({ includeSounds: false }),
  });

  assert.equal(warmupKey, quizKey);
});

test('observationPoolStore persists and rehydrates pools as fresh or stale while filtering excluded keys', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inatura-pool-store-'));
  const storeFile = path.join(tmpDir, 'observation-pools.json');
  resetObservationPoolStoreForTests();

  const makePool = (taxonId, source = 'inat') => ({
    timestamp: Date.now(),
    version: 12345,
    taxonList: [String(taxonId)],
    taxonSet: new Set([String(taxonId)]),
    byTaxon: new Map([
      [
        String(taxonId),
        [{ id: taxonId * 10, taxon: { id: taxonId, name: `Species ${taxonId}` }, photos: [{ id: 1, url: 'https://img/1.jpg' }] }],
      ],
    ]),
    observationCount: 1,
    source,
  });

  try {
    assert.equal(
      persistObservationPool('locale=fr|per_page=80|seed=2026-12-07', makePool(1), {
        enabled: true,
        storeFile,
      }),
      false
    );
    assert.equal(
      persistObservationPool('locale=fr|per_page=80', makePool(2, 'degrade-local'), {
        enabled: true,
        storeFile,
      }),
      false
    );
    assert.equal(
      persistObservationPool('locale=fr|pack=europe_birds', makePool(101), {
        enabled: true,
        storeFile,
      }),
      true
    );
    await flushObservationPoolStore({ storeFile });

    // Inject one aged-but-servable entry (stale) and one expired entry directly in the file
    const snapshot = JSON.parse(await fs.readFile(storeFile, 'utf8'));
    const now = Date.now();
    snapshot.entries.push(
      {
        cacheKey: 'locale=fr|pack=world_birds',
        savedAt: now - 30 * 60 * 1000, // 30m old (> 10m fresh TTL, < 72h disk max age)
        timestamp: now - 30 * 60 * 1000,
        version: 222,
        source: 'inat',
        observations: [
          { id: 2020, taxon: { id: 202, name: 'Species 202' }, photos: [{ id: 2, url: 'https://img/2.jpg' }] },
        ],
      },
      {
        cacheKey: 'locale=fr|pack=expired_pack',
        savedAt: now - 100 * 60 * 60 * 1000, // > 72h expired
        timestamp: now - 100 * 60 * 60 * 1000,
        version: 333,
        source: 'inat',
        observations: [
          { id: 3030, taxon: { id: 303, name: 'Species 303' }, photos: [{ id: 3, url: 'https://img/3.jpg' }] },
        ],
      }
    );
    await fs.writeFile(storeFile, JSON.stringify(snapshot), 'utf8');

    resetObservationPoolStoreForTests();
    const targetCache = new SmartCache({ max: 50, ttl: 10 * 60 * 1000, staleTtl: 2 * 60 * 60 * 1000 });
    const stats = await hydrateQuestionCacheFromDisk({
      enabled: true,
      storeFile,
      cache: targetCache,
      freshTtlMs: 10 * 60 * 1000,
      staleTtlMs: 2 * 60 * 60 * 1000,
      maxAgeMs: 72 * 60 * 60 * 1000,
    });

    assert.equal(stats.loaded, 2);
    assert.equal(stats.fresh, 1);
    assert.equal(stats.stale, 1);
    assert.equal(stats.skipped, 1);

    const freshEntry = targetCache.getEntry('locale=fr|pack=europe_birds');
    assert.ok(freshEntry);
    assert.equal(freshEntry.isStale, false);
    assert.equal(freshEntry.value.byTaxon instanceof Map, true);
    assert.equal(freshEntry.value.taxonSet instanceof Set, true);
    assert.equal(freshEntry.value.observationCount, 1);

    const staleEntry = targetCache.getEntry('locale=fr|pack=world_birds');
    assert.ok(staleEntry);
    assert.equal(staleEntry.isStale, true);
    assert.equal(staleEntry.value.byTaxon.get('202')?.[0]?.id, 2020);

    assert.equal(targetCache.getEntry('locale=fr|pack=expired_pack'), null);
  } finally {
    resetObservationPoolStoreForTests();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
