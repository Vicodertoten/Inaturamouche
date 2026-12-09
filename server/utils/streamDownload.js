// server/utils/streamDownload.js
// Constant-memory (<4 MB) streaming HTTP download -> gunzip -> SHA-256 verification -> disk file.
// Essential for keeping Fly.io 256 MB VMs well below memory ceiling during SQLite DB syncs.

import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export function appendVersionQuery(url, versionToken) {
  const token = String(versionToken || '').trim().slice(0, 12);
  if (!url || !token) return url;
  if (/[?&]v=/.test(url)) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}v=${encodeURIComponent(token)}`;
}

export async function downloadGunzipVerifyToFile(
  url,
  tmpPath,
  { expectedSha = '', userAgent = 'iNaturaQuizz-API/2.0', timeoutMs = 60000 } = {}
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchUrl = expectedSha ? appendVersionQuery(url, expectedSha) : url;

  try {
    const response = await fetch(fetchUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': userAgent },
    });
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status} fetching ${fetchUrl}`);
    }

    await fsp.mkdir(path.dirname(tmpPath), { recursive: true });

    const hash = crypto.createHash('sha256');
    let rawBytes = 0;
    const hashTap = new Transform({
      transform(chunk, _enc, cb) {
        hash.update(chunk);
        rawBytes += chunk.length;
        cb(null, chunk);
      },
    });

    await pipeline(
      Readable.fromWeb(response.body),
      zlib.createGunzip(),
      hashTap,
      fs.createWriteStream(tmpPath)
    );

    const actualSha = hash.digest('hex');
    if (expectedSha && actualSha !== expectedSha) {
      throw new Error(
        `SHA-256 mismatch for ${url} (expected ${expectedSha.slice(0, 12)}, got ${actualSha.slice(0, 12)})`
      );
    }

    return { sha256: actualSha, rawBytes };
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export default downloadGunzipVerifyToFile;
