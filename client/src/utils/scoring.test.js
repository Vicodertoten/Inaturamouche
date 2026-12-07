import { describe, it, expect } from 'vitest';
import { computeScore } from './scoring.js';

describe('computeScore', () => {
  it('scores easy mode correct answer', () => {
    const result = computeScore({ mode: 'easy', isCorrect: true });
    expect(result.points).toBe(10);
    expect(result.bonus).toBe(0);
  });

  it('scores easy mode incorrect answer', () => {
    const result = computeScore({ mode: 'easy', isCorrect: false });
    expect(result.points).toBe(0);
    expect(result.bonus).toBe(0);
  });

  it('scores hard mode species guessed with remaining guesses', () => {
    const result = computeScore({ mode: 'hard', basePoints: 25, guessesRemaining: 3, isCorrect: true });
    expect(result.points).toBe(25);
    expect(result.bonus).toBe(30);
  });

  it('scores hard mode lost round', () => {
    const result = computeScore({ mode: 'hard', basePoints: 10, guessesRemaining: 0, isCorrect: false });
    expect(result.points).toBe(0);
    expect(result.bonus).toBe(0);
  });
});
