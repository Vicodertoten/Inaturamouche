import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import EndScreen from '../components/EndScreen.jsx';
import SpeciesDetailModal from '../components/SpeciesDetailModal.jsx';
import CollectionCard from '../components/CollectionCard.jsx';
import ProfileConfigurator from '../components/ProfileConfigurator.jsx';
import ImageViewer from '../components/ImageViewer.jsx';

const getSpeciesDetailMock = vi.fn();
const getSimilarSpeciesMock = vi.fn(async () => []);
const getTaxonDetailsMock = vi.fn();

vi.mock('../context/LanguageContext.jsx', () => ({
  useLanguage: () => ({
    language: 'fr',
    t: (_key, _params, fallback) => fallback || _key,
    formatDate: (v) => String(v),
    getTaxonDisplayNames: (taxon) => ({
      primary: taxon?.preferred_common_name || taxon?.name || '',
      secondary: taxon?.name || '',
    }),
  }),
}));

vi.mock('../context/LanguageContext', () => ({
  useLanguage: () => ({
    language: 'fr',
    t: (_key, _params, fallback) => fallback || _key,
    formatDate: (v) => String(v),
    getTaxonDisplayNames: (taxon) => ({
      primary: taxon?.preferred_common_name || taxon?.name || '',
      secondary: taxon?.name || '',
    }),
  }),
}));

vi.mock('../context/GameContext', () => ({
  useGameData: () => ({
    initialSessionXP: 100,
  }),
}));

vi.mock('../context/PacksContext.jsx', () => ({
  usePacks: () => ({
    packs: [{ id: 'belgium_birds', titleKey: 'packs.belgium_birds.title' }],
  }),
}));

vi.mock('../context/AuthContext.jsx', () => ({
  useAuth: () => ({
    isConfigured: false,
    isAuthenticated: false,
    openAuthModal: vi.fn(),
  }),
}));

vi.mock('../services/CollectionService', () => ({
  default: {
    getSpeciesDetail: (...args) => getSpeciesDetailMock(...args),
    getSimilarSpecies: (...args) => getSimilarSpeciesMock(...args),
    updateTaxonDescription: vi.fn(),
  },
  MASTERY_LEVELS: { NONE: 0, BRONZE: 1, SILVER: 2, GOLD: 3, DIAMOND: 4 },
  MASTERY_NAMES: { 0: 'None', 1: 'Bronze', 2: 'Silver', 3: 'Gold', 4: 'Diamond' },
}));

vi.mock('../services/api', () => ({
  getTaxonDetails: (...args) => getTaxonDetailsMock(...args),
}));

vi.mock('../services/notifications', () => ({
  notify: vi.fn(),
}));

describe('Lot 4B fixes', () => {
  beforeEach(() => {
    getSpeciesDetailMock.mockReset();
    getTaxonDetailsMock.mockReset();
  });

  it('EndScreen renders Hero Score header and deterministic confetti pieces on level-up', async () => {
    vi.useFakeTimers();
    const { container, unmount } = render(
      <EndScreen
        score={320}
        sessionCorrectSpecies={[1, 2, 3, 4]}
        sessionSpeciesData={[
          { id: 1, name: 'Turdus merula', preferred_common_name: 'Merle noir' },
          { id: 2, name: 'Erithacus rubecula', preferred_common_name: 'Rougegorge' },
          { id: 3, name: 'Parus major', preferred_common_name: 'Mésange charbonnière' },
          { id: 4, name: 'Pica pica', preferred_common_name: 'Pie bavarde' },
          { id: 5, name: 'Corvus corone', preferred_common_name: 'Corneille noire' },
        ]}
        onRestart={vi.fn()}
        onReturnHome={vi.fn()}
        profile={{ xp: 420, stats: { gamesPlayed: 2, speciesMastery: {} } }}
        activePackId="belgium_birds"
        gameMode="easy"
        maxQuestions={5}
        mediaType="images"
      />
    );

    expect(container.querySelector('.end-hero-score-num')?.textContent).toBe('4');
    expect(container.querySelector('.end-hero-score-total')?.textContent).toBe('5');
    expect(screen.getByText(/Précision 80%/)).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(300);
    const pieces = container.querySelectorAll('.confetti-piece');
    expect(pieces.length).toBeGreaterThan(10);
    expect(pieces[0].style.left).toMatch(/%$/);
    expect(pieces[0].style.animationDuration).toMatch(/s$/);

    unmount();
    vi.useRealTimers();
  });

  it('SpeciesDetailModal renders Dexie data immediately (local-first), exposes ARIA tabs, and closes on Escape', async () => {
    const onClose = vi.fn();
    getSpeciesDetailMock.mockResolvedValueOnce({
      taxon: {
        id: 12716,
        name: 'Turdus merula',
        preferred_common_name: 'Merle noir',
        description: 'Un passereau commun des jardins.',
      },
      stats: { seenCount: 4, correctCount: 3, masteryLevel: 1, streak: 2 },
      ancestors: [],
    });
    // Never-resolving remote fetch must NOT block rendering the modal
    getTaxonDetailsMock.mockReturnValueOnce(new Promise(() => {}));

    render(<SpeciesDetailModal taxonId={12716} onClose={onClose} />);

    expect(await screen.findByRole('heading', { level: 2, name: 'Merle noir' })).toBeInTheDocument();
    expect(screen.getByRole('tablist')).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(screen.getByRole('tabpanel')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('CollectionCard renders leaf fallback instead of empty <img src=""> when taxon has no photo', () => {
    const { container } = render(
      <CollectionCard
        taxon={{ id: 99, name: 'Fagus sylvatica', preferred_common_name: 'Hêtre commun' }}
        collection={{ seenCount: 1, correctCount: 1, masteryLevel: 1 }}
      />
    );

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.card-image--fallback')).not.toBeNull();
  });

  it('ProfileConfigurator resets stale preview edits when reopened after cancel', async () => {
    const onClose = vi.fn();
    const onSave = vi.fn();
    const baseProps = {
      isOpen: true,
      onClose,
      onSave,
      displayName: 'Victor',
      profile: { avatar: null, rewards: { equippedTitle: 'default', equippedBorder: 'default' } },
    };

    const { rerender } = render(<ProfileConfigurator {...baseProps} />);
    const input = screen.getByDisplayValue('Victor');
    fireEvent.change(input, { target: { value: 'UnsavedDraft' } });
    expect(input).toHaveValue('UnsavedDraft');

    // Simulate closing without saving and reopening
    rerender(<ProfileConfigurator {...baseProps} isOpen={false} />);
    rerender(<ProfileConfigurator {...baseProps} isOpen={true} />);

    await waitFor(() => {
      expect(screen.getByDisplayValue('Victor')).toBeInTheDocument();
    });
  });

  it('ImageViewer strips duplicate (c) prefix from photo attribution', () => {
    render(
      <ImageViewer
        imageUrls={['https://media.inaturaquizz.com/media/photos/1/medium.webp']}
        photoMeta={[{ attribution: '(c) Alice Naturalist, some rights reserved (CC BY)' }]}
        alt="Oiseau"
      />
    );

    const meta = screen.getByText(/Alice Naturalist/);
    expect(meta.textContent).not.toMatch(/©\s*\(c\)/i);
    expect(meta.textContent).toMatch(/^©\s*Alice Naturalist/);
  });
});
