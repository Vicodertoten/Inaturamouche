// server/routes/account.js
// GDPR 1-click self-service account deletion (verifies live Supabase JWT, deletes auth.users via pgPool CASCADE)

import { Router } from 'express';
import { config } from '../config/index.js';
import { isPgReady, queryPg } from '../db/pgPool.js';
import { accountDeleteLimiter } from '../middleware/rateLimiter.js';
import { sendError } from '../utils/http.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AUTH_VERIFY_TIMEOUT_MS = 5000;

/**
 * Extract Bearer JWT from Authorization header.
 * @param {string | undefined} headerValue
 * @returns {string | null}
 */
export function extractBearerToken(headerValue) {
  if (typeof headerValue !== 'string') return null;
  const match = headerValue.match(/^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/i);
  if (!match) return null;
  const token = match[1].trim();
  return token.length >= 20 ? token : null;
}

/**
 * Verify a Supabase access token against Supabase GoTrue `/auth/v1/user`.
 * Uses only the public publishable key + the caller's own Bearer JWT (never service_role).
 *
 * @param {string} accessToken
 * @param {{ supabaseUrl?: string, publishableKey?: string, fetchImpl?: typeof fetch }} [deps]
 * @returns {Promise<{ ok: true, userId: string } | { ok: false, status: number, code: string, message: string }>}
 */
export async function verifySupabaseAccessToken(
  accessToken,
  {
    supabaseUrl = config.supabaseUrl,
    publishableKey = config.supabasePublishableKey,
    fetchImpl = globalThis.fetch,
  } = {}
) {
  if (!supabaseUrl || !publishableKey) {
    return {
      ok: false,
      status: 503,
      code: 'ACCOUNT_SERVICE_UNAVAILABLE',
      message: 'Account service is not configured.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AUTH_VERIFY_TIMEOUT_MS);

  try {
    const response = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        apikey: publishableKey,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        status: 401,
        code: 'AUTH_INVALID_TOKEN',
        message: 'Session is invalid or expired. Please sign in again.',
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        status: 502,
        code: 'AUTH_VERIFICATION_FAILED',
        message: 'Could not verify session with authentication provider.',
      };
    }

    const payload = await response.json();
    const userId = typeof payload?.id === 'string' ? payload.id.trim() : '';
    if (!UUID_RE.test(userId)) {
      return {
        ok: false,
        status: 401,
        code: 'AUTH_INVALID_TOKEN',
        message: 'Invalid user identifier in session.',
      };
    }

    return { ok: true, userId };
  } catch (err) {
    const isAbort = err?.name === 'AbortError';
    return {
      ok: false,
      status: 502,
      code: isAbort ? 'AUTH_VERIFICATION_TIMEOUT' : 'AUTH_VERIFICATION_FAILED',
      message: 'Could not reach authentication provider.',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Factory for DELETE /api/account handler (injectable deps for clean unit tests).
 */
export function createDeleteAccountHandler({
  supabaseUrl = config.supabaseUrl,
  publishableKey = config.supabasePublishableKey,
  isPgReadyFn = isPgReady,
  queryPgFn = queryPg,
  fetchImpl = globalThis.fetch,
} = {}) {
  return async function deleteAccountHandler(req, res) {
    res.set('Cache-Control', 'no-store');

    const token = extractBearerToken(req.get?.('Authorization') ?? req.headers?.authorization);
    if (!token) {
      return sendError(req, res, {
        status: 401,
        code: 'AUTH_REQUIRED',
        message: 'Missing or invalid Authorization header.',
      });
    }

    if (!supabaseUrl || !publishableKey || !isPgReadyFn()) {
      return sendError(req, res, {
        status: 503,
        code: 'ACCOUNT_SERVICE_UNAVAILABLE',
        message: 'Account deletion is temporarily unavailable.',
      });
    }

    const verified = await verifySupabaseAccessToken(token, {
      supabaseUrl,
      publishableKey,
      fetchImpl,
    });

    if (!verified.ok) {
      return sendError(req, res, {
        status: verified.status,
        code: verified.code,
        message: verified.message,
      });
    }

    try {
      const result = await queryPgFn('DELETE FROM auth.users WHERE id = $1 RETURNING id', [
        verified.userId,
      ]);
      const deletedCount = result?.rowCount ?? (Array.isArray(result?.rows) ? result.rows.length : 0);
      req.log?.info?.(
        { userId: verified.userId, deletedCount, requestId: req.id },
        'GDPR account deletion completed'
      );
      return res.status(200).json({ ok: true, deleted: true });
    } catch (err) {
      req.log?.error?.({ err, requestId: req.id }, 'Failed to delete auth.users row');
      return sendError(req, res, {
        status: 500,
        code: 'ACCOUNT_DELETE_FAILED',
        message: 'Failed to delete account. Please try again.',
      });
    }
  };
}

const router = Router();
router.delete('/api/account', accountDeleteLimiter, createDeleteAccountHandler());

export default router;
