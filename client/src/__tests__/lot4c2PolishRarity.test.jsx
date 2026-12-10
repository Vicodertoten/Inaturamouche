import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '../context/LanguageContext.jsx';
import {
  RARITY_TIERS,
  getRarityInfo,
  getRarityInfoForTaxon,
  getConservationInfo,
} from '../utils/rarityUtils';
import LevelUpNotification from '../components/LevelUpNotification.jsx';
import ProfileStatsModal from '../components/ProfileStatsModal.jsx';
import AuthModal from '../components/AuthModal.jsx';
import LegalPage from '../pages/LegalPage.jsx';
import CollectionCard from '../components/CollectionCard.jsx';

vi.mock('../context/AuthContext.jsx', () => ({
  useAuth: () => ({
    isGoogleEnabled: true,
    signInWithGoogle: vi.fn(),
    sendMagicLink: vi.fn(),
    verifyEmailOtp: vi.fn(),
  }),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    isGoogleEnabled: true,
    signInWithGoogle: vi.fn(),
    sendMagicLink: vi.fn(),
    verifyEmailOtp: vi.fn(),
  }),
}));

vi.mock('../context/PacksContext.jsx', () => ({
  usePacks: () => ({
    packs: [],
  }),
}));

const wrap = (ui) => (
  <MemoryRouter>
    <LanguageProvider>{ui}</LanguageProvider>
  </MemoryRouter>
);

describe('Lot 4C-2 — Rarity 2026 thresholds & IUCN boost', () => {
  beforeEach(() => {
    localStorage.setItem('inaturamouche_lang', 'fr');
  });

  it('computes recalibrated 2026 observation thresholds accurately', () => {
    expect(getRarityInfo(1499)).toMatchObject({ tier: RARITY_TIERS.LEGENDARY, bonusXp: 50 });
    expect(getRarityInfo(1500)).toMatchObject({ tier: RARITY_TIERS.EPIC, bonusXp: 25 });
    expect(getRarityInfo(9999)).toMatchObject({ tier: RARITY_TIERS.EPIC, bonusXp: 25 });
    expect(getRarityInfo(10000)).toMatchObject({ tier: RARITY_TIERS.RARE, bonusXp: 10 });
    expect(getRarityInfo(49999)).toMatchObject({ tier: RARITY_TIERS.RARE, bonusXp: 10 });
    expect(getRarityInfo(50000)).toMatchObject({ tier: RARITY_TIERS.UNCOMMON, bonusXp: 5 });
    expect(getRarityInfo(199999)).toMatchObject({ tier: RARITY_TIERS.UNCOMMON, bonusXp: 5 });
    expect(getRarityInfo(200000)).toMatchObject({ tier: RARITY_TIERS.COMMON, bonusXp: 0 });
  });

  it('applies automatic IUCN rarity floor boosts for CR, EN, and VU', () => {
    // Common by observations (500k) but CR -> boosted to Epic
    const boostedCr = getRarityInfoForTaxon({
      observations_count: 500000,
      conservation_status: { status: 'CR', status_name: 'critically_endangered', authority: 'IUCN Red List' },
    });
    expect(boostedCr.tier).toBe(RARITY_TIERS.EPIC);
    expect(boostedCr.bonusXp).toBe(25);
    expect(boostedCr.boostedByIucn).toBe(true);
    expect(boostedCr.conservation?.code).toBe('CR');

    // Already Legendary (<1500 obs) + EN -> stays Legendary (never downgraded)
    const staysLegendary = getRarityInfoForTaxon({
      observations_count: 800,
      conservation_status: { status: 'EN' },
    });
    expect(staysLegendary.tier).toBe(RARITY_TIERS.LEGENDARY);
    expect(staysLegendary.boostedByIucn).toBe(false);

    // Common by observations (300k) + VU -> boosted to Rare
    const boostedVu = getRarityInfoForTaxon({
      observations_count: 300000,
      conservation_status: { status_name: 'vulnerable' },
    });
    expect(boostedVu.tier).toBe(RARITY_TIERS.RARE);
    expect(boostedVu.bonusXp).toBe(10);
    expect(boostedVu.boostedByIucn).toBe(true);

    // Missing observations_count + EN -> still gets Epic floor
    const noObsEn = getRarityInfoForTaxon({
      observations_count: null,
      conservation_status: { status: 'EN' },
    });
    expect(noObsEn.tier).toBe(RARITY_TIERS.EPIC);
    expect(noObsEn.boostedByIucn).toBe(true);

    // NT does not boost Common tier
    const ntCommon = getRarityInfoForTaxon({
      observations_count: 300000,
      conservation_status: { status: 'NT' },
    });
    expect(ntCommon.tier).toBe(RARITY_TIERS.COMMON);
    expect(ntCommon.conservation?.code).toBe('NT');
    expect(ntCommon.conservation?.threatened).toBe(false);
  });

  it('normalizes IUCN conservation status from objects, strings, and numeric codes', () => {
    expect(getConservationInfo({ status: 'CR' })?.code).toBe('CR');
    expect(getConservationInfo('endangered')?.code).toBe('EN');
    expect(getConservationInfo(30)?.code).toBe('VU');
    expect(getConservationInfo({ iucn: 20 })?.code).toBe('NT');
    expect(getConservationInfo(null)).toBeNull();
  });
});

describe('Lot 4C-2 — SVG Iconography, Branding, Legal RGPD & Dead-Mode Removal', () => {
  beforeEach(() => {
    localStorage.setItem('inaturamouche_lang', 'fr');
  });

  it('renders LevelUpNotification localized with vector SVG icon and no emoji', () => {
    const { container } = render(
      wrap(<LevelUpNotification oldLevel={5} newLevel={7} onClose={vi.fn()} />)
    );
    expect(screen.getByText('Niveau supérieur !')).toBeTruthy();
    expect(screen.getByText('Niveau 5 → 7')).toBeTruthy();
    expect(container.querySelector('svg')).toBeTruthy();
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it('renders ProfileStatsModal with Easy & Hard only (no dead Riddle tile)', () => {
    const profile = {
      stats: {
        packsPlayed: {},
      },
    };
    const accuracyStats = {
      easyAccuracy: 80,
      hardAccuracy: 70,
    };
    render(wrap(<ProfileStatsModal onClose={vi.fn()} profile={profile} accuracyStats={accuracyStats} />));
    expect(screen.getByText('Mode facile')).toBeTruthy();
    expect(screen.getByText('Mode difficile')).toBeTruthy();
    expect(screen.getByText('80%')).toBeTruthy();
    expect(screen.getByText('70%')).toBeTruthy();
    expect(screen.queryByText(/Enigme|Devinette|Riddle/i)).toBeNull();
    expect(document.querySelectorAll('.stat-item.card-elevated').length).toBe(2);
  });

  it('renders AuthModal with official 4-color Google SVG logo', () => {
    render(wrap(<AuthModal onClose={vi.fn()} />));
    const fills = Array.from(document.querySelectorAll('svg path')).map((p) =>
      p.getAttribute('fill')
    );
    expect(fills).toContain('#4285F4');
    expect(fills).toContain('#34A853');
    expect(fills).toContain('#FBBC05');
    expect(fills).toContain('#EA4335');
  });

  it('renders LegalPage with zero Inaturamouche and complete 2026 GDPR disclosures', () => {
    const { container } = render(wrap(<LegalPage />));
    const text = container.textContent || '';
    expect(text).not.toMatch(/inaturamouche/i);
    expect(text).toContain('iNaturaQuizz');
    expect(text).toContain('Supabase');
    expect(text).toContain('eu-west-3');
    expect(text).toContain('Resend');
    expect(text).toContain('Google Gemini');
  });

  it('renders CollectionCard with IUCN-boosted rarity badge and threatened IUCN corner pill', () => {
    const taxon = {
      id: 4242,
      name: 'Lynx pardinus',
      preferred_common_name: 'Lynx ibérique',
      observations_count: 500000,
      conservation_status: { status: 'EN', status_name: 'endangered' },
      default_photo: { medium_url: 'https://media.inaturaquizz.com/photos/4242-m.webp' },
    };
    const { container } = render(
      wrap(<CollectionCard taxon={taxon} collection={{ masteryLevel: 2, seenCount: 3, correctCount: 2 }} />)
    );
    expect(container.querySelector('.rarity-badge.rarity-epic')).toBeTruthy();
    expect(container.querySelector('.iucn-corner-badge.iucn-corner-en')).toBeTruthy();
    expect(screen.getByText('EN')).toBeTruthy();
  });
});
