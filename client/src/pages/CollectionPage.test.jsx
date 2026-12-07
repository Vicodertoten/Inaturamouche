import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import CollectionPage from './CollectionPage';
import CollectionService from '../services/CollectionService';

const ensureEncyclopediaSeededMock = vi.fn(async () => {});

vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: () => ({
    3: { seenCount: 5, masteredCount: 2, totalCount: 10, progressPercent: 50 },
    40151: { seenCount: 3, masteredCount: 1, totalCount: 10, progressPercent: 30 },
  }),
}));

vi.mock('../context/UserContext', () => ({
  useUser: () => ({
    collectionVersion: 0,
    ensureEncyclopediaSeeded: ensureEncyclopediaSeededMock,
  }),
}));

vi.mock('../context/LanguageContext.jsx', () => ({
  useLanguage: () => ({
    language: 'fr',
    t: (key, _params, fallback) => fallback || key,
    getTaxonDisplayNames: (taxon) => ({
      primary: taxon?.preferred_common_name || taxon?.name || '',
      secondary: taxon?.name || '',
    }),
  }),
}));

vi.mock('../services/CollectionService', () => ({
  default: {
    getIconicSummary: vi.fn(),
    getSpeciesPage: vi.fn(),
    onCollectionUpdated: vi.fn(() => () => {}),
  },
  MASTERY_LEVELS: { NONE: 0, BRONZE: 1, SILVER: 2, GOLD: 3 },
}));

describe('CollectionPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('triggers lazy encyclopedia seeding and renders iconic taxa grid on load', () => {
    const { container } = render(<CollectionPage />);

    expect(ensureEncyclopediaSeededMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(container.querySelector('.collection-page')).toBeTruthy();
  });

  it('displays iconic taxon cards', () => {
    const { container } = render(<CollectionPage />);

    const cards = container.querySelectorAll('.iconic-card, .iconic-taxon-card, button');
    expect(cards.length).toBeGreaterThan(0);
    expect(CollectionService.onCollectionUpdated).not.toThrow();
  });
});
