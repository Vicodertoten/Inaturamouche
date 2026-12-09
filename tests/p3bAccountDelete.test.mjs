import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractBearerToken,
  verifySupabaseAccessToken,
  createDeleteAccountHandler,
} from '../server/routes/account.js';

function createMockRes() {
  const headers = {};
  return {
    statusCode: 200,
    body: null,
    headers,
    set(key, val) {
      headers[String(key).toLowerCase()] = val;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test('extractBearerToken parses valid Bearer tokens and rejects malformed headers', () => {
  assert.equal(extractBearerToken(undefined), null);
  assert.equal(extractBearerToken('Basic abcdefghijklmnopqrstuvwxyz'), null);
  assert.equal(extractBearerToken('Bearer short'), null);
  assert.equal(
    extractBearerToken('Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig'),
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig'
  );
});

test('DELETE /api/account rejects missing Authorization with 401', async () => {
  const handler = createDeleteAccountHandler({
    supabaseUrl: 'https://example.supabase.co',
    publishableKey: 'sb_publishable_test',
    isPgReadyFn: () => true,
  });
  const req = { headers: {}, id: 'req-1' };
  const res = createMockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body?.error?.code, 'AUTH_REQUIRED');
  assert.match(res.headers['cache-control'], /no-store/);
});

test('DELETE /api/account returns 503 when Postgres or Supabase config is unavailable', async () => {
  const handler = createDeleteAccountHandler({
    supabaseUrl: 'https://example.supabase.co',
    publishableKey: 'sb_publishable_test',
    isPgReadyFn: () => false,
  });
  const req = {
    headers: { authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig' },
    id: 'req-2',
  };
  const res = createMockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body?.error?.code, 'ACCOUNT_SERVICE_UNAVAILABLE');
});

test('DELETE /api/account rejects invalid/expired JWT from Supabase Auth with 401', async () => {
  let dbCalled = false;
  const handler = createDeleteAccountHandler({
    supabaseUrl: 'https://example.supabase.co',
    publishableKey: 'sb_publishable_test',
    isPgReadyFn: () => true,
    queryPgFn: async () => {
      dbCalled = true;
      return { rowCount: 1 };
    },
    fetchImpl: async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: 'invalid_jwt' }),
    }),
  });
  const req = {
    headers: { authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.expired.sig' },
    id: 'req-3',
  };
  const res = createMockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body?.error?.code, 'AUTH_INVALID_TOKEN');
  assert.equal(dbCalled, false);
});

test('DELETE /api/account verifies JWT and deletes exact auth.users row via pgPool', async () => {
  const targetUserId = '11111111-2222-4333-8444-555555555555';
  let capturedSql = '';
  let capturedParams = null;
  let fetchedUrl = '';
  let fetchedHeaders = null;

  const handler = createDeleteAccountHandler({
    supabaseUrl: 'https://example.supabase.co',
    publishableKey: 'sb_publishable_test_key',
    isPgReadyFn: () => true,
    fetchImpl: async (url, init) => {
      fetchedUrl = url;
      fetchedHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: targetUserId, email: 'user@example.com' }),
      };
    },
    queryPgFn: async (sql, params) => {
      capturedSql = sql;
      capturedParams = params;
      return { rowCount: 1, rows: [{ id: targetUserId }] };
    },
  });

  const req = {
    headers: { authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid.sig' },
    id: 'req-4',
    log: { info: () => {}, error: () => {} },
  };
  const res = createMockRes();
  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, deleted: true });
  assert.equal(fetchedUrl, 'https://example.supabase.co/auth/v1/user');
  assert.equal(fetchedHeaders.apikey, 'sb_publishable_test_key');
  assert.match(capturedSql, /DELETE FROM auth\.users WHERE id = \$1/i);
  assert.deepEqual(capturedParams, [targetUserId]);
});

test('verifySupabaseAccessToken rejects non-UUID user IDs', async () => {
  const result = await verifySupabaseAccessToken('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid.sig', {
    supabaseUrl: 'https://example.supabase.co',
    publishableKey: 'sb_publishable_test',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 'not-a-uuid' }),
    }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
});
