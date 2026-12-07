import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  trackMetric,
  flushMetrics,
  __resetMetricsQueueForTests,
} from '../services/metrics.js';
import EasyMode from '../components/Easymode.jsx';

const submitQuizAnswerMock = vi.fn(async () => ({
  is_correct: true,
  status: 'win',
  correct_taxon_id: '101',
  correct_answer: { id: 101, name: 'Erithacus rubecula', preferred_common_name: 'Rougegorge' },
  inaturalist_url: 'https://www.inaturalist.org/observations/1',
}));

vi.mock('../services/api', () => ({
  submitQuizAnswer: (...args) => submitQuizAnswerMock(...args),
}));

vi.mock('../services/notifications', () => ({
  notify: vi.fn(),
}));

vi.mock('../utils/haptics', () => ({
  vibrateSuccess: vi.fn(),
  vibrateError: vi.fn(),
}));

vi.mock('../context/LanguageContext.jsx', () => ({
  useLanguage: () => ({
    t: (_key, _params, fallback) => fallback || _key,
    nameFormat: 'vernacular',
    getTaxonDisplayNames: (detail, fallback) => ({
      primary: detail?.preferred_common_name || fallback || '',
      secondary: detail?.name || '',
    }),
  }),
}));

vi.mock('../context/GameContext', () => ({
  useGameData: () => ({
    question: {
      round_id: 'round-kb-1',
      round_signature: 'a'.repeat(64),
      image_urls: ['https://static.inaturalist.org/photos/1/medium.jpg'],
      image_meta: [],
      choices: [
        { taxon_id: '101', label: 'Rougegorge' },
        { taxon_id: '102', label: 'Merle noir' },
        { taxon_id: '103', label: 'Mésange bleue' },
        { taxon_id: '104', label: 'Pinson des arbres' },
      ],
      choix_mode_facile: ['Rougegorge', 'Merle noir', 'Mésange bleue', 'Pinson des arbres'],
      choix_mode_facile_ids: ['101', '102', '103', '104'],
      choice_taxa_details: [
        { taxon_id: '101', name: 'Erithacus rubecula', preferred_common_name: 'Rougegorge' },
        { taxon_id: '102', name: 'Turdus merula', preferred_common_name: 'Merle noir' },
        { taxon_id: '103', name: 'Cyanistes caeruleus', preferred_common_name: 'Mésange bleue' },
        { taxon_id: '104', name: 'Fringilla coelebs', preferred_common_name: 'Pinson des arbres' },
      ],
    },
    questionCount: 1,
    maxQuestions: 10,
    mediaType: 'images',
    completeRound: vi.fn(),
    endGame: vi.fn(),
    dailySeedSession: null,
    activePackId: 'europe_birds',
    isReviewMode: false,
  }),
}));

vi.mock('../components/GameHeader', () => ({
  default: () => <div data-testid="game-header" />,
}));

vi.mock('../components/ImageViewer', () => ({
  default: () => <div data-testid="image-viewer" />,
}));

vi.mock('../components/RoundSummaryModal', () => ({
  default: () => <div data-testid="summary-modal" />,
}));

describe('Phase 1 performance & UX', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    __resetMetricsQueueForTests();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    __resetMetricsQueueForTests();
  });

  it('batches client metrics into a single POST request on flush', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 202 }));
    globalThis.fetch = fetchMock;

    await trackMetric('app_open', { route: '/' });
    await trackMetric('play_click', { pack_id: 'europe_birds' });
    await trackMetric('web_vital', { metric: 'LCP', value: 1200, rating: 'good' });

    // Queued, not yet flushed (batch size < 10)
    expect(fetchMock).toHaveBeenCalledTimes(0);

    await flushMetrics();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, reqInit] = fetchMock.mock.calls[0];
    const body = JSON.parse(reqInit.body);
    expect(body.events).toHaveLength(3);
    expect(body.events.map((e) => e.name)).toEqual(['app_open', 'play_click', 'web_vital']);
  });

  it('supports keyboard shortcuts 1-4 in EasyMode', () => {
    render(<EasyMode />);
    const firstBtn = screen.getByRole('button', { name: /Rougegorge/i });
    expect(firstBtn.getAttribute('aria-keyshortcuts')).toBe('1');

    fireEvent.keyDown(window, { key: '2' });
    expect(submitQuizAnswerMock).toHaveBeenCalledTimes(1);
    expect(submitQuizAnswerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        roundId: 'round-kb-1',
        selectedTaxonId: '102',
      })
    );
  });
});
