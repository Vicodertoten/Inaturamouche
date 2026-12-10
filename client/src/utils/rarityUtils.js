export const RARITY_TIERS = Object.freeze({
  LEGENDARY: 'legendary',
  EPIC: 'epic',
  RARE: 'rare',
  UNCOMMON: 'uncommon',
  COMMON: 'common',
  UNKNOWN: 'unknown',
});

export const CONSERVATION_LEVELS = Object.freeze({
  CR: 'CR',
  EN: 'EN',
  VU: 'VU',
  NT: 'NT',
  LC: 'LC',
});

const TIER_RANK = Object.freeze({
  [RARITY_TIERS.UNKNOWN]: -1,
  [RARITY_TIERS.COMMON]: 0,
  [RARITY_TIERS.UNCOMMON]: 1,
  [RARITY_TIERS.RARE]: 2,
  [RARITY_TIERS.EPIC]: 3,
  [RARITY_TIERS.LEGENDARY]: 4,
});

// Recalibrated 2026 iNaturalist observation thresholds
const RARITY_RULES = [
  { tier: RARITY_TIERS.LEGENDARY, max: 1500, label: 'Légendaire', colorVar: '--rarity-legendary', bonusXp: 50 },
  { tier: RARITY_TIERS.EPIC, max: 10000, label: 'Épique', colorVar: '--rarity-epic', bonusXp: 25 },
  { tier: RARITY_TIERS.RARE, max: 50000, label: 'Rare', colorVar: '--rarity-rare', bonusXp: 10 },
  { tier: RARITY_TIERS.UNCOMMON, max: 200000, label: 'Peu commun', colorVar: '--rarity-uncommon', bonusXp: 5 },
  { tier: RARITY_TIERS.COMMON, max: Infinity, label: 'Commun', colorVar: '--rarity-common', bonusXp: 0 },
];

const CONSERVATION_META = Object.freeze({
  CR: { code: 'CR', i18nKey: 'rarity.iucn.cr', threatened: true, colorVar: '--iucn-cr', minRarityTier: RARITY_TIERS.EPIC },
  EN: { code: 'EN', i18nKey: 'rarity.iucn.en', threatened: true, colorVar: '--iucn-en', minRarityTier: RARITY_TIERS.EPIC },
  VU: { code: 'VU', i18nKey: 'rarity.iucn.vu', threatened: true, colorVar: '--iucn-vu', minRarityTier: RARITY_TIERS.RARE },
  NT: { code: 'NT', i18nKey: 'rarity.iucn.nt', threatened: false, colorVar: '--iucn-nt', minRarityTier: null },
  LC: { code: 'LC', i18nKey: 'rarity.iucn.lc', threatened: false, colorVar: '--iucn-lc', minRarityTier: null },
});

const IUCN_NUMERIC_MAP = Object.freeze({
  50: 'CR',
  40: 'EN',
  30: 'VU',
  20: 'NT',
  10: 'LC',
});

export function normalizeObservationsCount(rawCount) {
  if (rawCount === null || rawCount === undefined) return null;
  const normalized = Number(rawCount);
  if (!Number.isFinite(normalized) || normalized < 1) return null;
  return normalized;
}

function normalizeConservationCode(raw) {
  if (!raw) return null;
  if (typeof raw === 'number') return IUCN_NUMERIC_MAP[raw] || null;
  const token = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!token) return null;
  if (token === 'cr' || token === 'critically_endangered' || token === 'en_danger_critique') return 'CR';
  if (token === 'en' || token === 'endangered' || token === 'en_danger') return 'EN';
  if (token === 'vu' || token === 'vulnerable' || token === 'vulnérable') return 'VU';
  if (token === 'nt' || token === 'near_threatened' || token === 'quasi_menacé') return 'NT';
  if (token === 'lc' || token === 'least_concern') return 'LC';
  return null;
}

export function getConservationInfo(conservationStatus) {
  if (!conservationStatus) return null;
  let code = null;
  let authority = null;
  if (typeof conservationStatus === 'string' || typeof conservationStatus === 'number') {
    code = normalizeConservationCode(conservationStatus);
  } else if (typeof conservationStatus === 'object') {
    code =
      normalizeConservationCode(conservationStatus.status) ||
      normalizeConservationCode(conservationStatus.status_name) ||
      normalizeConservationCode(conservationStatus.iucn);
    authority = conservationStatus.authority || null;
  }
  if (!code || !CONSERVATION_META[code]) return null;
  return {
    ...CONSERVATION_META[code],
    authority,
  };
}

function getRuleByTier(tier) {
  return RARITY_RULES.find((entry) => entry.tier === tier) || null;
}

export function getRarityTier(observationsCount, conservationStatus = null) {
  const info = getRarityInfo(observationsCount, conservationStatus);
  return info.tier === RARITY_TIERS.UNKNOWN ? null : info.tier;
}

export function getRarityInfo(observationsCount, conservationStatus = null) {
  const normalized = normalizeObservationsCount(observationsCount);
  const conservation = getConservationInfo(conservationStatus);
  const minTier = conservation?.minRarityTier || null;

  let baseRule = null;
  if (normalized !== null) {
    baseRule =
      RARITY_RULES.find((entry) => normalized < entry.max) ||
      RARITY_RULES[RARITY_RULES.length - 1];
  }

  let effectiveRule = baseRule;
  let boostedByIucn = false;

  if (minTier) {
    const minRule = getRuleByTier(minTier);
    const currentRank = effectiveRule ? TIER_RANK[effectiveRule.tier] : -1;
    const minRank = TIER_RANK[minTier];
    if (minRule && minRank > currentRank) {
      effectiveRule = minRule;
      boostedByIucn = true;
    }
  }

  if (!effectiveRule) {
    return {
      tier: RARITY_TIERS.UNKNOWN,
      label: 'Inconnue',
      colorVar: '--rarity-unknown',
      bonusXp: 0,
      observationsCount: null,
      conservation,
      boostedByIucn: false,
    };
  }

  return {
    tier: effectiveRule.tier,
    label: effectiveRule.label,
    colorVar: effectiveRule.colorVar,
    bonusXp: effectiveRule.bonusXp,
    observationsCount: normalized,
    conservation,
    boostedByIucn,
  };
}

export function getRarityInfoByTier(tier) {
  const rule = getRuleByTier(tier);
  if (!rule) {
    return {
      tier: RARITY_TIERS.UNKNOWN,
      label: 'Inconnue',
      colorVar: '--rarity-unknown',
      bonusXp: 0,
      observationsCount: null,
      conservation: null,
      boostedByIucn: false,
    };
  }
  return {
    tier: rule.tier,
    label: rule.label,
    colorVar: rule.colorVar,
    bonusXp: rule.bonusXp,
    observationsCount: null,
    conservation: null,
    boostedByIucn: false,
  };
}

export function getRarityInfoForTaxon(taxon = {}) {
  const source = taxon?.detail || taxon || {};
  return getRarityInfo(source?.observations_count, source?.conservation_status);
}
