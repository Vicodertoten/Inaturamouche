// server/services/lures-v2/DifficultyPolicy.js
// Politique de difficulté statique (sans adaptatif runtime)

import { config } from '../../config/index.js';

const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));

const MODE_PRESETS = {
  beginner: {
    minCloseness: 0.58,
    closeThreshold: 0.86,
    midThreshold: 0.68,
    composition: [
      { bucket: 'close', count: 1 },
      { bucket: 'mid', count: 1 },
      { bucket: 'far', count: 1 },
    ],
  },
  intermediate: {
    minCloseness: config.easyLureMinCloseness,
    closeThreshold: 0.9,
    midThreshold: 0.78,
    composition: [
      { bucket: 'close', count: 2 },
      { bucket: 'mid', count: 1 },
    ],
  },
  advanced: {
    minCloseness: 0.84,
    closeThreshold: 0.86,
    midThreshold: 0.74,
    composition: [
      { bucket: 'close', count: 3 },
    ],
  },
};

/**
 * Resolve the difficulty policy for lure selection.
 *
 * Adapts bucket composition and minimum closeness by `packLevel`
 * (`beginner` -> 1 close / 1 mid / 1 far, `intermediate` -> 2 close / 1 mid, `advanced` -> 3 close).
 * Defaults strictly to `intermediate` (including Daily Challenge `seed` and legacy callers).
 *
 * @param {string} gameMode          Game mode ('easy').
 * @param {object} [options]
 * @param {'beginner'|'intermediate'|'advanced'} [options.packLevel]
 * @param {number} [options.globalDifficultyBoost] Global difficulty shift (-0.5 … +0.8).
 * @param {number} [options.minClosenessOverride]  Hard override for minCloseness.
 * @returns {{ mode: string, packLevel: string, minCloseness: number, closeThreshold: number, midThreshold: number, composition: Array<{ bucket: string, count: number }> }}
 */
export function getDifficultyPolicy(gameMode, options = {}) {
  const mode = 'easy';
  const rawLevel = String(options.packLevel || 'intermediate').trim().toLowerCase();
  const packLevel = MODE_PRESETS[rawLevel] ? rawLevel : 'intermediate';
  const preset = MODE_PRESETS[packLevel];

  const globalBoost = clamp(options.globalDifficultyBoost ?? config.globalDifficultyBoost, -0.5, 0.8);
  const boostFactor = globalBoost >= 0
    ? globalBoost * (1 - preset.minCloseness)
    : globalBoost * preset.minCloseness;

  const minBase = clamp(preset.minCloseness + boostFactor, 0.45, 0.97);
  const minCloseness = options.minClosenessOverride == null
    ? minBase
    : clamp(options.minClosenessOverride, 0, 0.98);

  return {
    mode,
    packLevel,
    minCloseness,
    closeThreshold: clamp(preset.closeThreshold, 0.55, 0.99),
    midThreshold: clamp(preset.midThreshold, 0.4, 0.95),
    composition: preset.composition,
  };
}

export default getDifficultyPolicy;
