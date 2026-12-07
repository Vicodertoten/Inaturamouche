// scripts/r2/r2Client.mjs
// S3-compatible Cloudflare R2 client for offline harvesters (never imported by Fly runtime).

import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

export function createR2ConfigFromEnv(env = process.env) {
  const accountId = String(env.R2_ACCOUNT_ID || '').trim();
  const accessKeyId = String(env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = String(env.R2_SECRET_ACCESS_KEY || '').trim();
  const bucket = String(env.R2_BUCKET || 'naturaquiz').trim();
  const publicBaseUrl = String(env.MEDIA_BASE_URL || 'https://media.inaturaquizz.com').replace(/\/+$/, '');

  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    publicBaseUrl,
    endpoint: accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '',
    isConfigured: Boolean(accountId && accessKeyId && secretAccessKey && bucket),
  };
}

export function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export class R2Client {
  constructor(cfg = createR2ConfigFromEnv()) {
    this.config = cfg;
    if (!cfg.isConfigured) {
      throw new Error(
        'Missing Cloudflare R2 credentials. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY (and optional R2_BUCKET).'
      );
    }
    this.client = new S3Client({
      region: 'auto',
      endpoint: cfg.endpoint,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
    });
    this.knownExistingKeys = new Set();
  }

  markKeyExists(key) {
    this.knownExistingKeys.add(key);
  }

  async headExists(key) {
    if (this.knownExistingKeys.has(key)) return true;
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }));
      this.knownExistingKeys.add(key);
      return true;
    } catch (err) {
      const status = err?.$metadata?.httpStatusCode;
      if (status === 404 || err?.name === 'NotFound' || err?.name === 'NoSuchKey') {
        return false;
      }
      throw err;
    }
  }

  async putBuffer(key, buffer, { contentType, cacheControl, contentEncoding } = {}) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: buffer,
        ContentType: contentType || 'application/octet-stream',
        CacheControl: cacheControl,
        ...(contentEncoding ? { ContentEncoding: contentEncoding } : {}),
      })
    );
    this.knownExistingKeys.add(key);
    return { key, bytes: buffer.length, sha256: sha256Hex(buffer) };
  }

  async putJson(key, data, { cacheControl = 'public, max-age=300, stale-while-revalidate=86400' } = {}) {
    const body = Buffer.from(JSON.stringify(data), 'utf8');
    return this.putBuffer(key, body, {
      contentType: 'application/json; charset=utf-8',
      cacheControl,
    });
  }

  async putGzipBuffer(key, rawBuffer, { contentType = 'application/gzip', cacheControl } = {}) {
    const compressed = await gzip(rawBuffer, { level: 9 });
    const result = await this.putBuffer(key, compressed, {
      contentType,
      cacheControl: cacheControl || 'public, max-age=3600, stale-while-revalidate=86400',
    });
    return {
      ...result,
      rawBytes: rawBuffer.length,
      rawSha256: sha256Hex(rawBuffer),
    };
  }

  async getBuffer(key) {
    try {
      const resp = await this.client.send(
        new GetObjectCommand({ Bucket: this.config.bucket, Key: key })
      );
      if (!resp.Body) return null;
      const chunks = [];
      for await (const chunk of resp.Body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    } catch (err) {
      const status = err?.$metadata?.httpStatusCode;
      if (status === 404 || err?.name === 'NoSuchKey' || err?.name === 'NotFound') {
        return null;
      }
      throw err;
    }
  }

  async getJson(key) {
    const buf = await this.getBuffer(key);
    if (!buf) return null;
    return JSON.parse(buf.toString('utf8'));
  }

  async getGunzippedBuffer(key) {
    const buf = await this.getBuffer(key);
    if (!buf) return null;
    return gunzip(buf);
  }
}

export default R2Client;
