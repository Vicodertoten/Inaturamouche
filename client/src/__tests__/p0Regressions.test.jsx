import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Onboarding from '../features/onboarding/Onboarding.jsx';
import { getPackCatalog } from '../services/api.js';

const setActivePackIdMock = vi.fn();

vi.mock('../context/LanguageContext.jsx', () => ({
  useLanguage: () => ({
    t: (_key, _params, fallback) => fallback || _key,
  }),
}));

vi.mock('../context/PacksContext.jsx', () => ({
  usePacks: () => ({
    packs: [
      { id: 'europe_birds', titleKey: 'packs.europe_birds', label: 'Europe Birds' },
      { id: 'world_mammals', titleKey: 'packs.world_mammals', label: 'World Mammals' },
    ],
    loading: false,
  }),
}));

vi.mock('../context/GameContext', () => ({
  useGameData: () => ({
    setActivePackId: setActivePackIdMock,
  }),
}));

vi.mock('../hooks/useGeoDefaultPack', () => ({
  useGeoDefaultPack: () => 'europe_birds',
}));

vi.mock('../hooks/usePackPreviews', () => ({
  usePackPreviews: () => ({
    getPhotos: () => [],
    loadPreview: vi.fn(),
  }),
}));

vi.mock('../services/metrics', () => ({
  getAnonUserId: () => 'anon-test',
  trackMetric: vi.fn(),
}));

describe('Phase 0 client regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Onboarding skip passes skipped=true so HomePage does not start a game', () => {
    const onComplete = vi.fn();
    render(<Onboarding onComplete={onComplete} />);

    fireEvent.click(screen.getByRole('button', { name: /Passer/i }));
    expect(onComplete).toHaveBeenCalledWith({ skipped: true, packId: null });
  });

  it('Onboarding completion passes skipped=false and selected packId explicitly', () => {
    const onComplete = vi.fn();
    render(<Onboarding onComplete={onComplete} />);

    // Step 0 -> Step 1
    fireEvent.click(screen.getByRole('button', { name: /Suivant/i }));
    // Pick second pack
    fireEvent.click(screen.getByRole('button', { name: /packs\.world_mammals/i }));
    // Step 1 -> Step 2
    fireEvent.click(screen.getByRole('button', { name: /Suivant/i }));
    // Finish
    fireEvent.click(screen.getByRole('button', { name: /C'est parti/i }));

    expect(setActivePackIdMock).toHaveBeenCalledWith('world_mammals');
    expect(onComplete).toHaveBeenCalledWith({ skipped: false, packId: 'world_mammals' });
  });

  it('apiGet does not retry caller-aborted requests (no AbortError retry storm)', async () => {
    const originalFetch = globalThis.fetch;
    const fetchMock = vi.fn(async () => {
      throw new DOMException('Aborted', 'AbortError');
    });
    globalThis.fetch = fetchMock;

    try {
      await expect(getPackCatalog()).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
