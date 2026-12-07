// scripts/r2/mediaMirror.mjs
// Strict-CC media mirror to Cloudflare R2 (WebP 520w/960w photos + audio) with deduplication and soft storage cap.

import sharp from 'sharp';
import { isAllowedMediaLicense } from '../../server/services/licenseGuard.js';

const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const PHOTO_MEDIUM_MAX_WIDTH = 520;
const PHOTO_LARGE_MAX_WIDTH = 960;
const PHOTO_MEDIUM_QUALITY = 80;
const PHOTO_LARGE_QUALITY = 82;
const MAX_DOWNLOAD_PHOTO_BYTES = 15 * 1024 * 1024; // 15 MB source cap
const MAX_DOWNLOAD_SOUND_BYTES = 5 * 1024 * 1024; // 5 MB audio cap
const FETCH_TIMEOUT_MS = 15000;
const INAT_SIZE_TOKEN_RE = /(square|small|medium|large|original)(?=(?:\.[^/?#]+)?(?:[?#]|$))/i;

const ALLOWED_AUDIO_EXTENSIONS = new Map([
  ['audio/mpeg', 'mp3'],
  ['audio/mp3', 'mp3'],
  ['audio/mp4', 'm4a'],
  ['audio/x-m4a', 'm4a'],
  ['audio/ogg', 'ogg'],
  ['audio/wav', 'wav'],
  ['audio/x-wav', 'wav'],
  ['audio/webm', 'webm'],
]);

function upgradeToLargeUrl(url) {
  if (!url || typeof url !== 'string') return url;
  if (!INAT_SIZE_TOKEN_RE.test(url)) return url;
  return url.replace(INAT_SIZE_TOKEN_RE, 'large');
}

function inferAudioExtension(url, contentType = '') {
  const mime = String(contentType).split(';')[0].trim().toLowerCase();
  if (ALLOWED_AUDIO_EXTENSIONS.has(mime)) {
    return { ext: ALLOWED_AUDIO_EXTENSIONS.get(mime), mime };
  }
  const match = String(url || '').match(/\.(mp3|m4a|ogg|wav|webm)(?:[?#]|$)/i);
  if (match) {
    const ext = match[1].toLowerCase();
    const fallbackMime =
      ext === 'mp3'
        ? 'audio/mpeg'
        : ext === 'm4a'
          ? 'audio/mp4'
          : ext === 'ogg'
            ? 'audio/ogg'
            : ext === 'webm'
              ? 'audio/webm'
              : 'audio/wav';
    return { ext, mime: fallbackMime };
  }
  return { ext: 'mp3', mime: 'audio/mpeg' };
}

async function fetchBinaryWithCap(url, maxBytes, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'iNaturaQuizz-Harvester/2.0 (+https://inaturaquizz.com)' },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} fetching ${url}`);
    }
    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      throw new Error(`Media exceeds byte cap (${contentLength} > ${maxBytes})`);
    }
    const arrBuf = await response.arrayBuffer();
    const buffer = Buffer.from(arrBuf);
    if (buffer.length === 0 || buffer.length > maxBytes) {
      throw new Error(`Downloaded media invalid size (${buffer.length})`);
    }
    return {
      buffer,
      contentType: response.headers.get('content-type') || '',
    };
  } finally {
    clearTimeout(timer);
  }
}

export class MediaMirror {
  constructor({
    r2Client = null,
    mediaBaseUrl = 'https://media.inaturaquizz.com',
    licenseMode = 'cc_non_commercial',
    softCapBytes = 45 * 1024 * 1024 * 1024,
    initialTrackedBytes = 0,
    dryRun = false,
    skipUpload = false,
    logger = console,
  } = {}) {
    this.r2 = r2Client;
    this.mediaBaseUrl = String(mediaBaseUrl).replace(/\/+$/, '');
    this.licenseMode = licenseMode;
    this.softCapBytes = softCapBytes;
    this.totalTrackedBytes = initialTrackedBytes;
    this.dryRun = dryRun;
    this.skipUpload = skipUpload;
    this.logger = logger;
    this.stats = {
      photosMirrored: 0,
      photosDeduplicated: 0,
      photosSkippedCap: 0,
      photosFailed: 0,
      soundsMirrored: 0,
      soundsDeduplicated: 0,
      soundsFailed: 0,
      bytesUploaded: 0,
    };
  }

  get softCapReached() {
    return this.totalTrackedBytes >= this.softCapBytes;
  }

  buildPhotoPublicUrl(photoId, variant = 'medium') {
    return `${this.mediaBaseUrl}/media/photos/${photoId}/${variant}.webp`;
  }

  buildSoundPublicUrl(soundId, ext = 'mp3') {
    return `${this.mediaBaseUrl}/media/sounds/${soundId}.${ext}`;
  }

  /**
   * Mirror a single CC-licensed photo to R2 as medium.webp (520w) + large.webp (960w).
   * Returns rewritten photo metadata or null if rejected/failed.
   */
  async mirrorPhoto(photo) {
    if (!photo?.id || !photo?.url) return null;
    if (!isAllowedMediaLicense(photo.license_code, this.licenseMode)) {
      return null;
    }

    const photoId = String(photo.id);
    const mediumKey = `media/photos/${photoId}/medium.webp`;
    const largeKey = `media/photos/${photoId}/large.webp`;
    const publicMediumUrl = this.buildPhotoPublicUrl(photoId, 'medium');

    if (this.dryRun || this.skipUpload) {
      return {
        ...photo,
        url: publicMediumUrl,
      };
    }

    if (this.r2 && (await this.r2.headExists(mediumKey))) {
      this.stats.photosDeduplicated += 1;
      return {
        ...photo,
        url: publicMediumUrl,
      };
    }

    if (this.softCapReached) {
      this.stats.photosSkippedCap += 1;
      return photo; // Keep CC source URL cleanly when soft cap reached
    }

    try {
      const sourceUrl = upgradeToLargeUrl(photo.url);
      const { buffer } = await fetchBinaryWithCap(sourceUrl, MAX_DOWNLOAD_PHOTO_BYTES);

      const base = sharp(buffer).rotate();
      const [mediumBuf, largeBuf] = await Promise.all([
        base
          .clone()
          .resize({ width: PHOTO_MEDIUM_MAX_WIDTH, withoutEnlargement: true })
          .webp({ quality: PHOTO_MEDIUM_QUALITY })
          .toBuffer(),
        base
          .clone()
          .resize({ width: PHOTO_LARGE_MAX_WIDTH, withoutEnlargement: true })
          .webp({ quality: PHOTO_LARGE_QUALITY })
          .toBuffer(),
      ]);

      const meta = await sharp(largeBuf).metadata();
      if (this.r2) {
        await Promise.all([
          this.r2.putBuffer(mediumKey, mediumBuf, {
            contentType: 'image/webp',
            cacheControl: IMMUTABLE_CACHE_CONTROL,
          }),
          this.r2.putBuffer(largeKey, largeBuf, {
            contentType: 'image/webp',
            cacheControl: IMMUTABLE_CACHE_CONTROL,
          }),
        ]);
      }

      const uploadedBytes = mediumBuf.length + largeBuf.length;
      this.stats.photosMirrored += 1;
      this.stats.bytesUploaded += uploadedBytes;
      this.totalTrackedBytes += uploadedBytes;

      return {
        id: photo.id,
        url: publicMediumUrl,
        attribution: photo.attribution || null,
        license_code: photo.license_code,
        original_dimensions:
          meta.width && meta.height
            ? { width: meta.width, height: meta.height }
            : photo.original_dimensions || null,
      };
    } catch (err) {
      this.stats.photosFailed += 1;
      this.logger.warn?.(`[mediaMirror] photo ${photoId} failed: ${err?.message}`);
      return null;
    }
  }

  /**
   * Mirror a single CC-licensed audio file to R2.
   */
  async mirrorSound(sound) {
    if (!sound?.id || !sound?.file_url) return null;
    if (!isAllowedMediaLicense(sound.license_code, this.licenseMode)) {
      return null;
    }

    const soundId = String(sound.id);
    const initialGuess = inferAudioExtension(sound.file_url);
    const guessedKey = `media/sounds/${soundId}.${initialGuess.ext}`;

    if (this.dryRun || this.skipUpload) {
      return {
        ...sound,
        file_url: this.buildSoundPublicUrl(soundId, initialGuess.ext),
      };
    }

    if (this.r2 && (await this.r2.headExists(guessedKey))) {
      this.stats.soundsDeduplicated += 1;
      return {
        ...sound,
        file_url: this.buildSoundPublicUrl(soundId, initialGuess.ext),
      };
    }

    if (this.softCapReached) {
      return sound;
    }

    try {
      const { buffer, contentType } = await fetchBinaryWithCap(
        sound.file_url,
        MAX_DOWNLOAD_SOUND_BYTES
      );
      const { ext, mime } = inferAudioExtension(sound.file_url, contentType);
      const key = `media/sounds/${soundId}.${ext}`;
      if (this.r2) {
        await this.r2.putBuffer(key, buffer, {
          contentType: mime,
          cacheControl: IMMUTABLE_CACHE_CONTROL,
        });
      }
      this.stats.soundsMirrored += 1;
      this.stats.bytesUploaded += buffer.length;
      this.totalTrackedBytes += buffer.length;

      return {
        id: sound.id,
        file_url: this.buildSoundPublicUrl(soundId, ext),
        attribution: sound.attribution || null,
        license_code: sound.license_code,
      };
    } catch (err) {
      this.stats.soundsFailed += 1;
      this.logger.warn?.(`[mediaMirror] sound ${soundId} failed: ${err?.message}`);
      return null;
    }
  }
}

export default MediaMirror;
