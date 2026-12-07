import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SmartCache } from '../lib/smart-cache.js';
import { getFullTaxaDetails } from '../server/services/iNaturalistClient.js';
import { createApp } from '../server/app.js';

test('getFullTaxaDetails skips redundant EN fallback when localized taxa already have vernacular names', async () => {
  const originalFetch = globalThis.fetch;
  const calledUrls = [];
  globalThis.fetch = async (url) => {
    calledUrls.push(String(url));
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        results: [
          {
            id: 50001,
            name: 'Erithacus rubecula',
            preferred_common_name: 'Rougegorge familier',
          },
        ],
      }),
    };
  };

  try {
    const cache = new SmartCache({ max: 100, ttl: 60000 });
    const taxa = await getFullTaxaDetails([50001], 'fr', {}, cache);
    assert.equal(taxa.length, 1);
    assert.equal(taxa[0].preferred_common_name, 'Rougegorge familier');
    assert.equal(calledUrls.length, 1);
    assert.match(calledUrls[0], /locale=fr/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('getFullTaxaDetails fetches EN fallback only for taxa missing a localized common name', async () => {
  const originalFetch = globalThis.fetch;
  const calledUrls = [];
  globalThis.fetch = async (url) => {
    const raw = String(url);
    calledUrls.push(raw);
    if (raw.includes('locale=fr')) {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({
          results: [
            { id: 50002, name: 'Turdus merula', preferred_common_name: 'Merle noir' },
            { id: 50003, name: 'Rare species', preferred_common_name: null },
          ],
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        results: [
          { id: 50003, name: 'Rare species', preferred_common_name: 'Rare English Name' },
        ],
      }),
    };
  };

  try {
    const cache = new SmartCache({ max: 100, ttl: 60000 });
    const taxa = await getFullTaxaDetails([50002, 50003], 'fr', {}, cache);
    assert.equal(taxa.length, 2);
    assert.equal(calledUrls.length, 2);
    // Second call must request ONLY taxon 50003 (not 50002!)
    assert.match(calledUrls[1], /\/v1\/taxa\/50003$/);
    assert.equal(taxa[1].preferred_common_name, 'Rare English Name');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('POST /api/metrics/events accepts web_vital RUM events', async (t) => {
  const { app } = createApp();
  const server = http.createServer(app);
  const started = await new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err?.code === 'EPERM' || err?.code === 'EACCES') return resolve(false);
      reject(err);
    });
    server.listen(0, '127.0.0.1', () => resolve(true));
  });
  if (!started) {
    t.skip('Socket binding not permitted');
    return;
  }

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${baseUrl}/api/metrics/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            name: 'web_vital',
            session_id: 'rum-session-1',
            anon_user_id: 'u-rum-1',
            properties: { metric: 'LCP', value: 1420, rating: 'good', route: '/' },
          },
        ],
      }),
    });
    assert.equal(res.status, 202);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
