// server/middleware/originVerify.js
// Enforces that production traffic arrives through Cloudflare via a shared secret header.

import { createHash, timingSafeEqual } from 'node:crypto';
import { config } from '../config/index.js';
import { sendError } from '../utils/http.js';

function sha256(value) {
  return createHash('sha256').update(String(value)).digest();
}

function isTimingSafeMatch(provided, expected) {
  if (!provided || !expected) return false;
  return timingSafeEqual(sha256(provided), sha256(expected));
}

function isInternalHealthRequest(req) {
  if (req.path !== '/healthz') return false;
  // Requests arriving via Cloudflare carry cf-ray; Fly internal checks do not.
  if (req.headers['cf-ray']) return false;
  const remote = String(req.socket?.remoteAddress || req.ip || '');
  return (
    remote === '127.0.0.1' ||
    remote === '::1' ||
    remote === '::ffff:127.0.0.1' ||
    remote.startsWith('10.') ||
    remote.startsWith('172.') ||
    remote.startsWith('192.168.') ||
    remote.startsWith('fdaa:') ||
    remote.startsWith('::ffff:10.') ||
    remote.startsWith('::ffff:172.') ||
    remote.startsWith('::ffff:192.168.')
  );
}

/**
 * Create middleware verifying the Cloudflare Transform Rule secret (`X-Origin-Verify`).
 * When `secret` is empty (local dev / tests), the middleware is a transparent no-op.
 *
 * @param {string} [secretOverride]
 */
export function createOriginVerifyMiddleware(secretOverride) {
  return function originVerifyMiddleware(req, res, next) {
    const expectedSecret =
      typeof secretOverride === 'string' ? secretOverride : config.originVerifySecret;

    if (!expectedSecret) {
      return next();
    }

    const provided = String(req.headers['x-origin-verify'] || '').trim();
    if (isTimingSafeMatch(provided, expectedSecret)) {
      req.isVerifiedCloudflare = true;
      return next();
    }

    if (isInternalHealthRequest(req)) {
      return next();
    }

    return sendError(req, res, {
      status: 403,
      code: 'ORIGIN_ACCESS_DENIED',
      message: 'Direct origin access is forbidden.',
    });
  };
}

export const originVerifyMiddleware = createOriginVerifyMiddleware();
export default originVerifyMiddleware;
