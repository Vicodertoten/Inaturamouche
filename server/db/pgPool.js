// server/db/pgPool.js
// Lightweight PostgreSQL connection pool (Supavisor transaction pooler friendly, <2 MB RAM).
// Gracefully degrades to no-op when DATABASE_URL is not configured (local dev / CI tests).

import pg from 'pg';
import { config } from '../config/index.js';

const { Pool } = pg;

let pool = null;
let poolReady = false;
let initPromise = null;

function shouldEnableSsl(connectionString) {
  const raw = String(connectionString || '').toLowerCase();
  if (!raw) return false;
  if (raw.includes('sslmode=disable')) return false;
  if (raw.includes('localhost') || raw.includes('127.0.0.1')) return false;
  return true;
}

export async function initPgPool({ logger, connectionString = config.databaseUrl } = {}) {
  const url = String(connectionString || '').trim();
  if (!url) {
    poolReady = false;
    return false;
  }
  if (poolReady && pool) return true;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const nextPool = new Pool({
      connectionString: url,
      max: Math.max(1, Number(config.pgPoolMax) || 3),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      allowExitOnIdle: true,
      ssl: shouldEnableSsl(url) ? { rejectUnauthorized: false } : false,
    });

    nextPool.on('error', (err) => {
      logger?.warn?.({ error: err?.message }, 'Unexpected idle Postgres client error');
    });

    try {
      await nextPool.query('SELECT 1');
      pool = nextPool;
      poolReady = true;
      logger?.info?.({ max: nextPool.options.max }, 'PostgreSQL pool connected');
      return true;
    } catch (err) {
      logger?.warn?.({ error: err?.message }, 'PostgreSQL connection failed; running with local fallback');
      await nextPool.end().catch(() => {});
      pool = null;
      poolReady = false;
      return false;
    }
  })().finally(() => {
    initPromise = null;
  });

  return initPromise;
}

export function isPgReady() {
  return Boolean(pool && poolReady);
}

export function getPgPool() {
  return poolReady ? pool : null;
}

export async function queryPg(text, params = []) {
  if (!pool || !poolReady) {
    throw new Error('PostgreSQL pool is not initialized');
  }
  return pool.query(text, params);
}

export async function closePgPool() {
  const current = pool;
  pool = null;
  poolReady = false;
  initPromise = null;
  if (current) {
    await current.end().catch(() => {});
  }
}

export default {
  initPgPool,
  isPgReady,
  getPgPool,
  queryPg,
  closePgPool,
};
