import test from 'node:test';
import assert from 'node:assert/strict';
import { getDifficultyPolicy } from '../server/services/lures-v2/DifficultyPolicy.js';

test('getDifficultyPolicy returns close-heavy defaults for easy mode', () => {
  const easy = getDifficultyPolicy('easy');

  assert.equal(easy.mode, 'easy');
  assert.equal(easy.minCloseness >= 0.45 && easy.minCloseness <= 0.97, true);
  assert.deepEqual(easy.composition, [
    { bucket: 'close', count: 2 },
    { bucket: 'mid', count: 1 },
  ]);
});

test('getDifficultyPolicy applies minCloseness override', () => {
  const policy = getDifficultyPolicy('easy', { minClosenessOverride: 0.91 });
  assert.equal(policy.minCloseness, 0.91);
});
