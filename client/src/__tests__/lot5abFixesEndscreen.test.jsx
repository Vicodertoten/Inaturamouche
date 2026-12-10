import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SpeciesAnswerCard from '../components/round-summary/SpeciesComparisonCard.jsx';
import EndScreen from '../components/EndScreen.jsx';
import ProfilePage from '../pages/ProfilePage.jsx';
import { useGameProfileSync } from '../hooks/game/useGameProfileSync';

let mockInitialSessionXP = 50;
const mockProfile = {
  name: 'Naturaliste',
  xp: 120,
  achievements: [],
  stats: {
    gamesPlayed: 3,
    easyQuestionsAnswered: 10,
    correctEasy: 8,
    accuracyEasy: 0.8,
    hardQuestionsAnswered: 0,
    correctHard: 0,
    accuracyHard: 0,
    packsPlayed: {},
    speciesMastery: {},
  },
  rewards: {
    equippedTitle: 'default',
    equippedBorder: 'default',
  },
};

vi.mock('../context/LanguageContext.jsx', () => ({
  useLanguage: () => ({
    language: 'fr',
    t: (_key, _params, fallback) => fallback || _key,
    formatDate: (v) => String(v),
    formatNumber: (v) => String(v),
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
    formatNumber: (v) => String(v),
    getTaxonDisplayNames: (taxon) => ({
      primary: taxon?.preferred_common_name || taxon?.name || '',
      secondary: taxon?.name || '',
    }),
  }),
}));

vi.mock('../context/GameContext', () => ({
  useGameData: () => ({
    initialSessionXP: mockInitialSessionXP,
  }),
}));

vi.mock('../context/PacksContext.jsx', () => ({
  usePacks: () => ({
    packs: [{ id: 'belgium_birds', titleKey: 'packs.belgium_birds.title' }],
  }),
}));

vi.mock('../context/AuthContext.jsx', () => ({
  useAuth: () => ({
    isAuthenticated: false,
    openAuthModal: vi.fn(),
  }),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    isAuthenticated: false,
    openAuthModal: vi.fn(),
    isConfigured: false,
  }),
}));

vi.mock('../context/UserContext', () => ({
  useUser: () => ({
    profile: mockProfile,
    refreshProfile: vi.fn(),
    updateProfile: vi.fn(),
  }),
}));

vi.mock('../components/SpeciesDetailModal', () => ({
  default: ({ taxonId, onClose }) => (
    <div data-testid="species-detail-modal">
      <span>Taxon #{taxonId}</span>
      <button type="button" onClick={onClose}>Close</button>
    </div>
  ),
}));

describe('Lot 5A — Quick Wins & Critical Bug Fixes', () => {
  beforeEach(() => {
    mockInitialSessionXP = 50;
  });

  it('SpeciesAnswerCard falls back cleanly to fallbackImageUrl on primary image error without freezing skeleton', () => {
    const { container } = render(
      <SpeciesAnswerCard
        cardClassName="answer-card correct-answer-card"
        title="Bonne réponse"
        imageUrl="https://media.inaturaquizz.com/media/photos/1/medium.webp"
        fallbackImageUrl="https://media.inaturaquizz.com/media/photos/2/medium.webp"
        primaryName="Rougegorge familier"
        secondaryName="Erithacus rubecula"
        inatLabel="iNaturalist"
        wikiLabel="Wikipedia"
      />
    );

    const img = container.querySelector('img.answer-image');
    expect(img).toBeTruthy();
    expect(img.getAttribute('src')).toContain('/1/medium.webp');

    // Primary fails -> swaps to fallbackImageUrl
    fireEvent.error(img);
    const updatedImg = container.querySelector('img.answer-image');
    expect(updatedImg.getAttribute('src')).toContain('/2/medium.webp');

    // Fallback loads -> skeleton disappears and image becomes visible
    fireEvent.load(updatedImg);
    expect(container.querySelector('.answer-image-skeleton')).toBeNull();
    expect(updatedImg.className).toContain('is-loaded');
  });

  it('useGameProfileSync does NOT overwrite initialSessionXP while a game is active or over', () => {
    const setInitialSessionXP = vi.fn();
    const setHasPermanentShield = vi.fn();

    const Harness = ({ xp, isGameActive, isGameOver }) => {
      useGameProfileSync({
        profile: { xp },
        isGameActive,
        isGameOver,
        setHasPermanentShield,
        setInitialSessionXP,
      });
      return null;
    };

    const { rerender } = render(<Harness xp={50} isGameActive={false} isGameOver={false} />);
    expect(setInitialSessionXP).toHaveBeenCalledTimes(1);
    expect(setInitialSessionXP).toHaveBeenLastCalledWith(50);

    // Mid-game XP increases -> must NOT overwrite initialSessionXP
    rerender(<Harness xp={90} isGameActive={true} isGameOver={false} />);
    expect(setInitialSessionXP).toHaveBeenCalledTimes(1);

    // End screen -> must NOT overwrite initialSessionXP
    rerender(<Harness xp={130} isGameActive={false} isGameOver={true} />);
    expect(setInitialSessionXP).toHaveBeenCalledTimes(1);
  });

  it('EndScreen does NOT double-count XP and shows ZERO confetti when player does not level up (even at 100% accuracy)', async () => {
    vi.useFakeTimers();
    // Level 2 is 100..399 XP: start 150, end 220 (+70 XP) -> stays Level 2 (no level-up!)
    mockInitialSessionXP = 150;
    const { container, unmount } = render(
      <EndScreen
        score={70}
        sessionCorrectSpecies={[1, 2]}
        sessionSpeciesData={[
          { id: 1, name: 'Turdus merula', preferred_common_name: 'Merle noir', economy: { baseXp: 35, streakBonus: 0, rarityBonus: 0, finalXp: 35 } },
          { id: 2, name: 'Erithacus rubecula', preferred_common_name: 'Rougegorge', economy: { baseXp: 35, streakBonus: 0, rarityBonus: 0, finalXp: 35 } },
        ]}
        onRestart={vi.fn()}
        onReturnHome={vi.fn()}
        profile={{ xp: 220, stats: { gamesPlayed: 4, speciesMastery: {} } }}
        activePackId="belgium_birds"
        gameMode="easy"
        maxQuestions={2}
        mediaType="images"
      />
    );

    // Must display Level 2 and exact progression in Level 2 (220 - 100 = 120 / 300 XP), NEVER 290 XP!
    expect(container.querySelector('.xp-bar-side--level .xp-bar-side-value')?.textContent).toBe('2');
    expect(container.querySelector('.xp-bar-side--progress .xp-bar-side-value')?.textContent).toContain('120');
    expect(container.querySelector('.xp-bar-side--progress .xp-bar-side-value')?.textContent).toContain('300');

    // Even with 100% accuracy, NO confetti without level-up
    await vi.advanceTimersByTimeAsync(500);
    expect(container.querySelectorAll('.confetti-piece').length).toBe(0);
    unmount();
    vi.useRealTimers();
  });

  it('ProfilePage no longer renders a redundant back button', () => {
    const { container } = render(
      <MemoryRouter>
        <ProfilePage />
      </MemoryRouter>
    );
    expect(container.querySelector('.back-button')).toBeNull();
  });
});

describe('Lot 5B.1 — Revamped EndScreen (Species cards + 2-tier actions)', () => {
  beforeEach(() => {
    mockInitialSessionXP = 50;
  });

  it('renders visual species cards with filters, rarity/IUCN pills, SpeciesDetailModal on click, and 2-tier action footer', async () => {
    const { container } = render(
      <EndScreen
        score={60}
        sessionCorrectSpecies={[10]}
        sessionSpeciesData={[
          {
            id: 10,
            name: 'Erithacus rubecula',
            preferred_common_name: 'Rougegorge familier',
            observations_count: 500000,
            default_photo: { small_url: 'https://media.inaturaquizz.com/media/photos/10/medium.webp' },
          },
          {
            id: 20,
            name: 'Lynx pardinus',
            preferred_common_name: 'Lynx ibérique',
            observations_count: 1200,
            conservation_status: { status: 'EN', status_name: 'endangered' },
            default_photo: { small_url: 'https://media.inaturaquizz.com/media/photos/20/medium.webp' },
          },
        ]}
        onRestart={vi.fn()}
        onReturnHome={vi.fn()}
        profile={{ xp: 110, stats: { gamesPlayed: 2, speciesMastery: {} } }}
        activePackId="world_threatened_mammals"
        gameMode="easy"
        maxQuestions={2}
        mediaType="images"
      />
    );

    // Expanded by default with thumbnails & missed species first
    const items = container.querySelectorAll('.species-item');
    expect(items.length).toBe(2);
    expect(items[0].classList.contains('missed')).toBe(true);
    expect(items[0].querySelector('img.species-thumb')).toBeTruthy();
    expect(items[0].querySelector('.iucn-pill--en')).toBeTruthy();

    // Filter to "À revoir" -> only 1 item
    fireEvent.click(screen.getByRole('tab', { name: /À revoir/i }));
    expect(container.querySelectorAll('.species-item').length).toBe(1);

    // Click species row -> opens SpeciesDetailModal directly
    fireEvent.click(container.querySelector('.species-item-button'));
    expect(await screen.findByTestId('species-detail-modal')).toHaveTextContent('Taxon #20');

    // 2-tier bottom actions: primary row above compact social row
    expect(container.querySelector('.end-footer-actions .end-primary-actions')).toBeTruthy();
    expect(container.querySelector('.end-footer-actions .end-social-actions .share-buttons--compact')).toBeTruthy();
  });
});
