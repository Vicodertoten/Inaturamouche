// server/services/licenseGuard.js
// Strict Creative Commons license enforcement shared across runtime and offline R2 harvesters.

import { config } from '../config/index.js';

export const ALLOWED_LICENSES_BY_MODE = Object.freeze({
  cc_non_commercial: Object.freeze(new Set(['cc0', 'cc-by', 'cc-by-sa', 'cc-by-nc', 'cc-by-nc-sa'])),
  cc_commercial: Object.freeze(new Set(['cc0', 'cc-by', 'cc-by-sa'])),
});

export function normalizeLicenseCode(rawCode) {
  if (typeof rawCode !== 'string') return '';
  return rawCode.trim().toLowerCase();
}

export function resolveLicenseMode(mode) {
  const normalized = String(mode || config.mediaLicenseMode || 'cc_non_commercial')
    .trim()
    .toLowerCase();
  if (normalized === 'cc_commercial' || normalized === 'commercial') {
    return 'cc_commercial';
  }
  return 'cc_non_commercial';
}

/**
 * Returns true strictly for derivative-friendly Creative Commons licenses allowed by `mode`.
 * Rejects null, empty, All Rights Reserved, ND (NoDerivatives), and unknown license codes.
 *
 * @param {string|null|undefined} licenseCode
 * @param {'cc_non_commercial'|'cc_commercial'} [mode]
 * @returns {boolean}
 */
export function isAllowedMediaLicense(licenseCode, mode) {
  const normalized = normalizeLicenseCode(licenseCode);
  if (!normalized) return false;
  const effectiveMode = resolveLicenseMode(mode);
  return ALLOWED_LICENSES_BY_MODE[effectiveMode].has(normalized);
}

/**
 * Filter an observation's photos and sounds through the strict CC license guard.
 * Returns a shallow clone with only allowed media, or null if required media are missing.
 *
 * @param {object} obs
 * @param {{ mode?: 'cc_non_commercial'|'cc_commercial', requireSound?: boolean }} [opts]
 * @returns {object|null}
 */
export function filterObservationMediaByLicense(obs, { mode, requireSound = false } = {}) {
  if (!obs || typeof obs !== 'object') return null;

  const photos = Array.isArray(obs.photos)
    ? obs.photos.filter((photo) => photo?.url && isAllowedMediaLicense(photo.license_code, mode))
    : [];

  if (photos.length === 0) return null;

  const sounds = Array.isArray(obs.sounds)
    ? obs.sounds.filter((sound) => sound?.file_url && isAllowedMediaLicense(sound.license_code, mode))
    : [];

  if (requireSound && sounds.length === 0) return null;

  return {
    ...obs,
    photos,
    sounds,
  };
}

/**
 * Pick a canonical observation-level license code from its validated media.
 *
 * @param {object} obs
 * @returns {string}
 */
export function pickObservationLicenseCode(obs) {
  const firstPhotoLicense = normalizeLicenseCode(obs?.photos?.[0]?.license_code);
  if (firstPhotoLicense) return firstPhotoLicense;
  const firstSoundLicense = normalizeLicenseCode(obs?.sounds?.[0]?.license_code);
  return firstSoundLicense || '';
}

export default {
  ALLOWED_LICENSES_BY_MODE,
  normalizeLicenseCode,
  resolveLicenseMode,
  isAllowedMediaLicense,
  filterObservationMediaByLicense,
  pickObservationLicenseCode,
};
