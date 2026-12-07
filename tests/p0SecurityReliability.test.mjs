import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { CircuitBreaker } from '../lib/smart-cache.js';
import { placesByIdSchema, taxaBatchSchema } from '../server/utils/validation.js';
import { getMediaLicenseParams, MEDIA_LICENSE_PRESETS } from '../server/config/index.js';
import { createOriginVerifyMiddleware } from '../server/middleware/originVerify.js';
import { getClientIp } from '../server/utils/helpers.js';
import { createApp } from '../server/app.js';

test('CircuitBreaker does not deadlock in half_open after neutral outcome', async () => {
  const breaker = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 10, halfOpenMax: 1 });
  assert.equal(breaker.canRequest(), true);
  breaker.recordFailure();
  assert.equal(breaker.isOpen(), true);
  assert.equal(breaker.canRequest(), false);

  await new Promise((r) => setTimeout(r, 20));
  // Probe enters half_open
  assert.equal(breaker.canRequest(), true);
  assert.equal(breaker.state, 'half_open');
  // Second concurrent call is blocked while probe is in flight
  assert.equal(breaker.canRequest(), false);
  // Neutral outcome releases half_open slot cleanly
  breaker.recordNeutral();
  assert.equal(breaker.canRequest(), true);
  // Success closes circuit
  breaker.recordSuccess();
  assert.equal(breaker.state, 'closed');
  assert.equal(breaker.canRequest(), true);
});

test('csvIds rejects non-numeric path traversal payloads', () => {
  assert.equal(placesByIdSchema.safeParse({ ids: '6744,7034' }).success, true);
  assert.equal(placesByIdSchema.safeParse({ ids: '../taxa/123' }).success, false);
  assert.equal(placesByIdSchema.safeParse({ ids: '123?foo=bar' }).success, false);
  assert.equal(taxaBatchSchema.safeParse({ ids: '1,2,3', locale: 'fr' }).success, true);
  assert.equal(taxaBatchSchema.safeParse({ ids: '1,../etc', locale: 'fr' }).success, false);
});

test('getMediaLicenseParams returns CC non-commercial by default and supports commercial switch', () => {
  const defaultPhoto = getMediaLicenseParams();
  assert.equal(defaultPhoto.photo_license, MEDIA_LICENSE_PRESETS.cc_non_commercial);
  assert.equal(defaultPhoto.sound_license, undefined);

  const defaultWithSounds = getMediaLicenseParams({ includeSounds: true });
  assert.equal(defaultWithSounds.photo_license, MEDIA_LICENSE_PRESETS.cc_non_commercial);
  assert.equal(defaultWithSounds.sound_license, MEDIA_LICENSE_PRESETS.cc_non_commercial);

  const commercial = getMediaLicenseParams({ includeSounds: true, mode: 'cc_commercial' });
  assert.equal(commercial.photo_license, MEDIA_LICENSE_PRESETS.cc_commercial);
  assert.equal(commercial.sound_license, MEDIA_LICENSE_PRESETS.cc_commercial);
  assert.equal(commercial.photo_license.includes('nc'), false);
});

test('originVerifyMiddleware enforces X-Origin-Verify and marks verified Cloudflare IP', () => {
  const mw = createOriginVerifyMiddleware('super-secret-value');
  let nextCalled = false;
  let statusCode = 200;
  let sentBody = null;
  const headers = {};
  const makeRes = () => ({
    set(k, v) { headers[k.toLowerCase()] = v; return this; },
    status(c) { statusCode = c; return this; },
    json(b) { sentBody = b; return this; },
  });

  // Unauthenticated external request -> 403 + no-store
  const badReq = { path: '/api/packs', headers: {}, socket: { remoteAddress: '203.0.113.5' } };
  mw(badReq, makeRes(), () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(statusCode, 403);
  assert.equal(sentBody?.error?.code, 'ORIGIN_ACCESS_DENIED');
  assert.match(headers['cache-control'], /no-store/);

  // Verified Cloudflare request -> next() + real CF-Connecting-IP
  nextCalled = false;
  const goodReq = {
    path: '/api/packs',
    headers: { 'x-origin-verify': 'super-secret-value', 'cf-connecting-ip': '198.51.100.42' },
    socket: { remoteAddress: '10.0.0.1' },
  };
  mw(goodReq, makeRes(), () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(goodReq.isVerifiedCloudflare, true);
  assert.equal(getClientIp(goodReq), '198.51.100.42');

  // Internal Fly healthcheck on /healthz -> allowed without secret
  nextCalled = false;
  const healthReq = { path: '/healthz', headers: {}, socket: { remoteAddress: 'fdaa:0:1::2' } };
  mw(healthReq, makeRes(), () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

test('HTTP security invariants: no-store on errors/healthz, metrics properties limit, daily removed', async (t) => {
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
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. /healthz must never be cached
    const healthRes = await fetch(`${baseUrl}/healthz`);
    assert.equal(healthRes.status, 200);
    assert.match(healthRes.headers.get('cache-control') || '', /no-store/);

    // 2. 400 error on cached public endpoint must return Cache-Control: no-store
    const badPlacesRes = await fetch(`${baseUrl}/api/places?q=a`);
    assert.equal(badPlacesRes.status, 400);
    assert.match(badPlacesRes.headers.get('cache-control') || '', /no-store/);

    // 3. Path traversal on /api/places/by-id must be rejected with 400 + no-store
    const traversalRes = await fetch(`${baseUrl}/api/places/by-id?ids=../taxa/1`);
    assert.equal(traversalRes.status, 400);
    assert.match(traversalRes.headers.get('cache-control') || '', /no-store/);

    // 4. Oversized properties object on /api/metrics/events must be rejected (anti-OOM DoS)
    const tooManyProps = {};
    for (let i = 0; i < 25; i++) tooManyProps[`k${i}`] = 'v';
    const dosRes = await fetch(`${baseUrl}/api/metrics/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'app_open', properties: tooManyProps }),
    });
    assert.equal(dosRes.status, 400);

    // 5. Removed archived daily endpoints now return 404
    const dailyRes = await fetch(`${baseUrl}/api/daily/leaderboard`);
    assert.equal(dailyRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
