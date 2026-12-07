// server/utils/auth.js
// Shared authentication helpers — extracted from quiz.js and reports.js

import { createHash, timingSafeEqual } from 'node:crypto';

function sha256Buffer(value) {
  return createHash('sha256').update(String(value)).digest();
}

/**
 * Extract bearer token from the Authorization header.
 * @param {import('express').Request} req
 * @returns {string} The token string (empty if absent)
 */
export const getAuthToken = (req) => {
  const header = req.headers.authorization || '';
  if (!header) return '';
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return header.trim();
};

/**
 * Check whether the request carries a token that matches the expected value.
 * Uses timing-safe comparison to prevent side-channel attacks.
 * @param {import('express').Request} req
 * @param {string} expectedToken
 * @returns {boolean}
 */
export const isAuthorized = (req, expectedToken) => {
  if (!expectedToken) return false;
  const token = getAuthToken(req);
  if (!token) return false;
  try {
    return timingSafeEqual(sha256Buffer(token), sha256Buffer(expectedToken));
  } catch {
    return false;
  }
};

/**
 * Check if a value is a non-empty string suitable as a token.
 * @param {*} value
 * @returns {boolean}
 */
export const isConfiguredToken = (value) => typeof value === 'string' && value.trim().length > 0;
