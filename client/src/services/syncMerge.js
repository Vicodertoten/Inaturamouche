// client/src/services/syncMerge.js
// Pure, deterministic mappers and monotonic merge helpers for Dexie <-> Supabase Postgres sync.

import { calculateMasteryLevel } from './collection/MasteryEngine.js';

const VALID_LOCALES = new Set(['fr', 'en', 'nl']);

function toNonNegInt(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.round(n));
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function toIsoOrNull(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toTimestampMs(value) {
  if (!value) return 0;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Decide whether a cloud account is empty (brand-new account on first sign-in).
 */
export function isCloudAccountEmpty(cloudProfile, cloudSpecies = [], cloudPacks = []) {
  const activePacks = (cloudPacks || []).filter((pack) => !pack?.deleted_at);
  if (activePacks.length > 0) return false;
  if (Array.isArray(cloudSpecies) && cloudSpecies.length > 0) return false;
  if (!cloudProfile) return true;

  const xp = toNonNegInt(cloudProfile.xp, 0);
  const gamesPlayed = toNonNegInt(cloudProfile.stats_json?.gamesPlayed, 0);
  const totalAnswered = toNonNegInt(cloudProfile.stats_json?.totalQuestionsAnswered, 0);
  const achievementsCount = Array.isArray(cloudProfile.achievements)
    ? cloudProfile.achievements.length
    : 0;

  return xp === 0 && gamesPlayed === 0 && totalAnswered === 0 && achievementsCount === 0;
}

/**
 * Decide whether the local device already holds meaningful anonymous progress.
 */
export function isLocalProgressNonEmpty(localProfile, localSpecies = [], localPacks = []) {
  if (Array.isArray(localSpecies) && localSpecies.length > 0) return true;
  if (Array.isArray(localPacks) && localPacks.length > 0) return true;
  if (!localProfile) return false;

  const xp = toNonNegInt(localProfile.xp, 0);
  const gamesPlayed = toNonNegInt(localProfile.stats?.gamesPlayed, 0);
  const totalAnswered = toNonNegInt(localProfile.stats?.totalQuestionsAnswered, 0);
  const achievementsCount = Array.isArray(localProfile.achievements)
    ? localProfile.achievements.length
    : 0;

  return xp > 0 || gamesPlayed > 0 || totalAnswered > 0 || achievementsCount > 0;
}

/**
 * Map a local Dexie profile + language preferences into a `public.user_profiles` row.
 */
export function mapLocalProfileToCloud(userId, profile = {}, { locale = 'fr', nameFormat = 'vernacular' } = {}) {
  const safeLocale = VALID_LOCALES.has(locale) ? locale : 'fr';
  const safeNameFormat = nameFormat === 'scientific' ? 'scientific' : 'vernacular';
  const rawName = typeof profile?.name === 'string' ? profile.name.trim().slice(0, 60) : '';
  const displayName = rawName.length > 0 ? rawName : null;

  const { pokedex: _ignoredPokedex, ...statsRest } = profile?.stats || {};
  const achievements = Array.isArray(profile?.achievements)
    ? Array.from(new Set(profile.achievements.map((id) => String(id).trim()).filter(Boolean)))
    : [];

  return {
    user_id: userId,
    display_name: displayName,
    locale: safeLocale,
    xp: toNonNegInt(profile?.xp, 0),
    stats_json: statsRest,
    achievements,
    daily_streak_json: profile?.dailyStreak || {},
    rewards_json: profile?.rewards || {},
    preferences_json: {
      nameFormat: safeNameFormat,
      avatar: profile?.avatar || null,
    },
    updated_at: new Date().toISOString(),
  };
}

/**
 * Map a `public.user_profiles` row back into a local profile object + preferences.
 */
export function mapCloudProfileToLocal(row = {}) {
  const prefs = row?.preferences_json && typeof row.preferences_json === 'object'
    ? row.preferences_json
    : {};
  const locale = VALID_LOCALES.has(row?.locale) ? row.locale : 'fr';
  const nameFormat = prefs.nameFormat === 'scientific' ? 'scientific' : 'vernacular';

  const profile = {
    xp: toNonNegInt(row?.xp, 0),
    stats: row?.stats_json && typeof row.stats_json === 'object' ? row.stats_json : {},
    achievements: Array.isArray(row?.achievements) ? Array.from(new Set(row.achievements)) : [],
    dailyStreak:
      row?.daily_streak_json && typeof row.daily_streak_json === 'object'
        ? row.daily_streak_json
        : {},
    rewards:
      row?.rewards_json && typeof row.rewards_json === 'object'
        ? row.rewards_json
        : {},
  };

  if (typeof row?.display_name === 'string' && row.display_name.trim()) {
    profile.name = row.display_name.trim();
  }
  if (prefs.avatar && typeof prefs.avatar === 'object') {
    profile.avatar = prefs.avatar;
  }

  return { profile, locale, nameFormat };
}

/**
 * Map a local Dexie `stats` row into a `public.user_species_stats` row.
 */
export function mapLocalStatToCloud(userId, stat) {
  const taxonId = toNonNegInt(stat?.id ?? stat?.taxon_id, 0);
  if (taxonId <= 0) return null;

  const seenCount = toNonNegInt(stat?.seenCount, 0);
  const correctCount = Math.min(seenCount, toNonNegInt(stat?.correctCount, 0));
  const xp = toNonNegInt(stat?.xp, 0);
  const masteryLevel = clamp(
    Math.max(toNonNegInt(stat?.masteryLevel, 0), calculateMasteryLevel(xp)),
    0,
    5,
    0
  );
  const easeFactor = Number(clamp(stat?.easeFactor, 1.3, 3.0, 2.5).toFixed(2));
  const reviewInterval = Math.max(1, toNonNegInt(stat?.reviewInterval, 1));
  const lastSeenAt = toIsoOrNull(stat?.lastSeenAt) || new Date().toISOString();
  const firstSeenAt = toIsoOrNull(stat?.firstSeenAt) || lastSeenAt;

  return {
    user_id: userId,
    taxon_id: taxonId,
    iconic_taxon_id: stat?.iconic_taxon_id ? toNonNegInt(stat.iconic_taxon_id, null) : null,
    mastery_level: masteryLevel,
    xp,
    streak: toNonNegInt(stat?.streak, 0),
    seen_count: seenCount,
    correct_count: correctCount,
    next_review_date: toIsoOrNull(stat?.nextReviewDate),
    review_interval: reviewInterval,
    ease_factor: easeFactor,
    first_seen_at: firstSeenAt,
    last_seen_at: lastSeenAt,
    updated_at: new Date().toISOString(),
  };
}

/**
 * Map a `public.user_species_stats` row back into a local Dexie `stats` row.
 */
export function mapCloudStatToLocal(row) {
  const taxonId = toNonNegInt(row?.taxon_id, 0);
  if (taxonId <= 0) return null;

  const seenCount = toNonNegInt(row?.seen_count, 0);
  const correctCount = Math.min(seenCount, toNonNegInt(row?.correct_count, 0));
  const xp = toNonNegInt(row?.xp, 0);
  const masteryLevel = clamp(
    Math.max(toNonNegInt(row?.mastery_level, 0), calculateMasteryLevel(xp)),
    0,
    5,
    0
  );
  const lastSeenAt = toIsoOrNull(row?.last_seen_at) || new Date().toISOString();

  return {
    id: taxonId,
    iconic_taxon_id: row?.iconic_taxon_id ?? null,
    seenCount,
    correctCount,
    streak: toNonNegInt(row?.streak, 0),
    xp,
    firstSeenAt: toIsoOrNull(row?.first_seen_at) || lastSeenAt,
    lastSeenAt,
    accuracy: seenCount > 0 ? correctCount / seenCount : 0,
    masteryLevel,
    nextReviewDate: toIsoOrNull(row?.next_review_date),
    reviewInterval: Math.max(1, toNonNegInt(row?.review_interval, 1)),
    easeFactor: Number(clamp(row?.ease_factor, 1.3, 3.0, 2.5).toFixed(2)),
  };
}

/**
 * Monotonic merge of two local-shape profiles (used for offline reconnect on an already signed-in account).
 * When `preferRemoteScalars` is true (e.g. clean reload with no local unsynced edits),
 * non-monotonic user choices (name, avatar, equipped title/border) prefer remote values.
 */
export function mergeProfilesMonotonic(local = {}, remote = {}, { preferRemoteScalars = false } = {}) {
  const lStats = local?.stats || {};
  const rStats = remote?.stats || {};

  const easyQuestionsAnswered = Math.max(
    toNonNegInt(lStats.easyQuestionsAnswered),
    toNonNegInt(rStats.easyQuestionsAnswered)
  );
  const correctEasy = Math.min(
    easyQuestionsAnswered,
    Math.max(toNonNegInt(lStats.correctEasy), toNonNegInt(rStats.correctEasy))
  );
  const hardQuestionsAnswered = Math.max(
    toNonNegInt(lStats.hardQuestionsAnswered),
    toNonNegInt(rStats.hardQuestionsAnswered)
  );
  const correctHard = Math.min(
    hardQuestionsAnswered,
    Math.max(toNonNegInt(lStats.correctHard), toNonNegInt(rStats.correctHard))
  );
  const riddleQuestionsAnswered = Math.max(
    toNonNegInt(lStats.riddleQuestionsAnswered),
    toNonNegInt(rStats.riddleQuestionsAnswered)
  );
  const correctRiddle = Math.min(
    riddleQuestionsAnswered,
    Math.max(toNonNegInt(lStats.correctRiddle), toNonNegInt(rStats.correctRiddle))
  );

  // Merge packsPlayed monotonically per pack_id
  const packsPlayed = {};
  const allPackIds = new Set([
    ...Object.keys(rStats.packsPlayed || {}),
    ...Object.keys(lStats.packsPlayed || {}),
  ]);
  for (const packId of allPackIds) {
    const lp = lStats.packsPlayed?.[packId] || {};
    const rp = rStats.packsPlayed?.[packId] || {};
    const answered = Math.max(toNonNegInt(lp.answered), toNonNegInt(rp.answered));
    const correct = Math.min(answered, Math.max(toNonNegInt(lp.correct), toNonNegInt(rp.correct)));
    packsPlayed[packId] = { correct, answered };
  }

  // Merge speciesMastery monotonically
  const speciesMastery = {};
  const allSpeciesKeys = new Set([
    ...Object.keys(rStats.speciesMastery || {}),
    ...Object.keys(lStats.speciesMastery || {}),
  ]);
  for (const key of allSpeciesKeys) {
    const lv = typeof lStats.speciesMastery?.[key] === 'number'
      ? lStats.speciesMastery[key]
      : toNonNegInt(lStats.speciesMastery?.[key]?.correct);
    const rv = typeof rStats.speciesMastery?.[key] === 'number'
      ? rStats.speciesMastery[key]
      : toNonNegInt(rStats.speciesMastery?.[key]?.correct);
    speciesMastery[key] = { correct: Math.max(lv, rv) };
  }

  const missedSpecies = Array.from(
    new Set([
      ...(Array.isArray(rStats.missedSpecies) ? rStats.missedSpecies : []),
      ...(Array.isArray(lStats.missedSpecies) ? lStats.missedSpecies : []),
    ])
  );

  const lastPlayedDays = Array.from(
    new Set([
      ...(Array.isArray(rStats.lastPlayedDays) ? rStats.lastPlayedDays : []),
      ...(Array.isArray(lStats.lastPlayedDays) ? lStats.lastPlayedDays : []),
    ])
  )
    .sort()
    .slice(-14);

  // Daily streak merge: keep longest max, and pick current/lastPlayedDate from the most recent date
  const lDaily = local?.dailyStreak || {};
  const rDaily = remote?.dailyStreak || {};
  const lDate = String(lDaily.lastPlayedDate || '');
  const rDate = String(rDaily.lastPlayedDate || '');
  const latestDaily = lDate >= rDate ? lDaily : rDaily;
  const sameDay = Boolean(lDate && lDate === rDate);

  const dailyStreak = {
    ...rDaily,
    ...lDaily,
    current: sameDay
      ? Math.max(toNonNegInt(lDaily.current), toNonNegInt(rDaily.current))
      : toNonNegInt(latestDaily.current),
    longest: Math.max(toNonNegInt(lDaily.longest), toNonNegInt(rDaily.longest)),
    lastPlayedDate: lDate >= rDate ? (lDaily.lastPlayedDate || null) : (rDaily.lastPlayedDate || null),
    shields: Math.max(toNonNegInt(lDaily.shields), toNonNegInt(rDaily.shields)),
    shieldUsedToday: Boolean(sameDay ? (lDaily.shieldUsedToday || rDaily.shieldUsedToday) : latestDaily.shieldUsedToday),
    streakBonusXP: Math.max(toNonNegInt(lDaily.streakBonusXP), toNonNegInt(rDaily.streakBonusXP)),
    streakMilestones: {
      7: Boolean(lDaily.streakMilestones?.[7] || rDaily.streakMilestones?.[7]),
      14: Boolean(lDaily.streakMilestones?.[14] || rDaily.streakMilestones?.[14]),
      30: Boolean(lDaily.streakMilestones?.[30] || rDaily.streakMilestones?.[30]),
    },
  };

  // Rewards merge: union unlocked arrays; scalar equipped choices follow preferRemoteScalars
  const lRewards = local?.rewards || {};
  const rRewards = remote?.rewards || {};
  const rewards = {
    ...rRewards,
    ...lRewards,
    unlockedTitles: Array.from(
      new Set([...(rRewards.unlockedTitles || []), ...(lRewards.unlockedTitles || [])])
    ),
    unlockedBorders: Array.from(
      new Set([...(rRewards.unlockedBorders || []), ...(lRewards.unlockedBorders || [])])
    ),
    equippedTitle: preferRemoteScalars
      ? rRewards.equippedTitle || lRewards.equippedTitle || 'default'
      : lRewards.equippedTitle || rRewards.equippedTitle || 'default',
    equippedBorder: preferRemoteScalars
      ? rRewards.equippedBorder || lRewards.equippedBorder || 'default'
      : lRewards.equippedBorder || rRewards.equippedBorder || 'default',
  };

  const merged = {
    ...remote,
    ...local,
    xp: Math.max(toNonNegInt(local?.xp), toNonNegInt(remote?.xp)),
    achievements: Array.from(
      new Set([...(remote?.achievements || []), ...(local?.achievements || [])])
    ),
    stats: {
      ...rStats,
      ...lStats,
      gamesPlayed: Math.max(toNonNegInt(lStats.gamesPlayed), toNonNegInt(rStats.gamesPlayed)),
      easyQuestionsAnswered,
      hardQuestionsAnswered,
      riddleQuestionsAnswered,
      correctEasy,
      correctHard,
      correctRiddle,
      accuracyEasy: easyQuestionsAnswered > 0 ? correctEasy / easyQuestionsAnswered : 0,
      accuracyHard: hardQuestionsAnswered > 0 ? correctHard / hardQuestionsAnswered : 0,
      accuracyRiddle: riddleQuestionsAnswered > 0 ? correctRiddle / riddleQuestionsAnswered : 0,
      packsPlayed,
      speciesMastery,
      missedSpecies,
      longestStreak: Math.max(toNonNegInt(lStats.longestStreak), toNonNegInt(rStats.longestStreak)),
      dailyStreak: Math.max(
        toNonNegInt(lStats.dailyStreak),
        toNonNegInt(rStats.dailyStreak),
        dailyStreak.current
      ),
      weekendWarriorCompleted: Boolean(
        lStats.weekendWarriorCompleted || rStats.weekendWarriorCompleted
      ),
      lastPlayedDays,
      consecutiveFastAnswers: Math.max(
        toNonNegInt(lStats.consecutiveFastAnswers),
        toNonNegInt(rStats.consecutiveFastAnswers)
      ),
      totalHintsUsed: Math.max(toNonNegInt(lStats.totalHintsUsed), toNonNegInt(rStats.totalHintsUsed)),
      totalQuestionsAnswered: Math.max(
        toNonNegInt(lStats.totalQuestionsAnswered),
        toNonNegInt(rStats.totalQuestionsAnswered),
        easyQuestionsAnswered + hardQuestionsAnswered + riddleQuestionsAnswered
      ),
      hardGamesCompleted: Math.max(
        toNonNegInt(lStats.hardGamesCompleted),
        toNonNegInt(rStats.hardGamesCompleted)
      ),
      reviewSessionsCompleted: Math.max(
        toNonNegInt(lStats.reviewSessionsCompleted),
        toNonNegInt(rStats.reviewSessionsCompleted)
      ),
      consecutiveReviewDays: Math.max(
        toNonNegInt(lStats.consecutiveReviewDays),
        toNonNegInt(rStats.consecutiveReviewDays)
      ),
      lastReviewDate:
        String(lStats.lastReviewDate || '') >= String(rStats.lastReviewDate || '')
          ? lStats.lastReviewDate || null
          : rStats.lastReviewDate || null,
    },
    dailyStreak,
    rewards,
  };

  const resolvedName = preferRemoteScalars
    ? remote?.name || local?.name
    : local?.name || remote?.name;
  if (resolvedName) {
    merged.name = resolvedName;
  } else {
    delete merged.name;
  }

  const resolvedAvatar = preferRemoteScalars
    ? remote?.avatar || local?.avatar
    : local?.avatar || remote?.avatar;
  if (resolvedAvatar) {
    merged.avatar = resolvedAvatar;
  } else {
    delete merged.avatar;
  }

  return merged;
}

/**
 * Monotonic merge of two local-shape species stat records.
 */
export function mergeSpeciesStatsMonotonic(local, remote) {
  if (!remote) return local;
  if (!local) return remote;

  const localLastMs = toTimestampMs(local.lastSeenAt);
  const remoteLastMs = toTimestampMs(remote.lastSeenAt);
  const latest = localLastMs >= remoteLastMs ? local : remote;

  const localFirstMs = toTimestampMs(local.firstSeenAt);
  const remoteFirstMs = toTimestampMs(remote.firstSeenAt);
  let firstSeenAt = local.firstSeenAt || remote.firstSeenAt || latest.lastSeenAt || null;
  if (localFirstMs > 0 && remoteFirstMs > 0) {
    firstSeenAt = localFirstMs <= remoteFirstMs ? local.firstSeenAt : remote.firstSeenAt;
  }

  const seenCount = Math.max(toNonNegInt(local.seenCount), toNonNegInt(remote.seenCount));
  const correctCount = Math.min(
    seenCount,
    Math.max(toNonNegInt(local.correctCount), toNonNegInt(remote.correctCount))
  );
  const xp = Math.max(toNonNegInt(local.xp), toNonNegInt(remote.xp));
  const masteryLevel = clamp(
    Math.max(
      toNonNegInt(local.masteryLevel),
      toNonNegInt(remote.masteryLevel),
      calculateMasteryLevel(xp)
    ),
    0,
    5,
    0
  );

  return {
    id: local.id ?? remote.id,
    iconic_taxon_id: local.iconic_taxon_id ?? remote.iconic_taxon_id ?? null,
    seenCount,
    correctCount,
    streak: toNonNegInt(latest.streak, 0),
    xp,
    firstSeenAt,
    lastSeenAt: latest.lastSeenAt || new Date().toISOString(),
    accuracy: seenCount > 0 ? correctCount / seenCount : 0,
    masteryLevel,
    nextReviewDate: latest.nextReviewDate || null,
    reviewInterval: Math.max(1, toNonNegInt(latest.reviewInterval, 1)),
    easeFactor: Number(clamp(latest.easeFactor, 1.3, 3.0, 2.5).toFixed(2)),
  };
}

/**
 * Merge local saved packs + local deletion tombstones against remote `user_saved_packs` rows.
 * Returns `{ localPacks, cloudUpserts }`.
 */
export function mergeSavedPacks(userId, localPacks = [], remoteRows = [], localTombstones = {}) {
  const byId = new Map();

  for (const row of remoteRows || []) {
    if (!row?.pack_id) continue;
    const updatedMs = toTimestampMs(row.updated_at);
    byId.set(row.pack_id, {
      id: row.pack_id,
      name: String(row.name || 'Pack sans nom').slice(0, 120),
      filters: row.config_json?.filters || row.config_json || {},
      createdAt: toTimestampMs(row.config_json?.createdAt) || updatedMs || Date.now(),
      updatedAt: updatedMs || Date.now(),
      deletedAt: row.deleted_at ? toTimestampMs(row.deleted_at) : null,
      source: 'remote',
    });
  }

  for (const pack of localPacks || []) {
    if (!pack?.id) continue;
    const localUpdatedMs = toTimestampMs(pack.updatedAt || pack.createdAt) || Date.now();
    const existing = byId.get(pack.id);
    if (!existing || localUpdatedMs >= existing.updatedAt) {
      byId.set(pack.id, {
        id: pack.id,
        name: String(pack.name || 'Pack sans nom').slice(0, 120),
        filters: pack.filters || {},
        createdAt: toTimestampMs(pack.createdAt) || localUpdatedMs,
        updatedAt: localUpdatedMs,
        deletedAt: null,
        source: 'local',
      });
    }
  }

  for (const [packId, deletedAtRaw] of Object.entries(localTombstones || {})) {
    const deletedMs = toTimestampMs(deletedAtRaw) || Date.now();
    const existing = byId.get(packId);
    if (!existing || deletedMs >= existing.updatedAt) {
      byId.set(packId, {
        id: packId,
        name: existing?.name || 'Deleted pack',
        filters: existing?.filters || {},
        createdAt: existing?.createdAt || deletedMs,
        updatedAt: deletedMs,
        deletedAt: deletedMs,
        source: 'local',
      });
    }
  }

  const activeLocalPacks = [];
  const cloudUpserts = [];

  for (const entry of byId.values()) {
    if (!entry.deletedAt) {
      activeLocalPacks.push({
        id: entry.id,
        name: entry.name,
        filters: entry.filters,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      });
    }
    if (entry.source === 'local') {
      cloudUpserts.push({
        user_id: userId,
        pack_id: entry.id,
        name: entry.name,
        config_json: {
          filters: entry.filters,
          createdAt: entry.createdAt,
        },
        updated_at: new Date(entry.updatedAt).toISOString(),
        deleted_at: entry.deletedAt ? new Date(entry.deletedAt).toISOString() : null,
      });
    }
  }

  activeLocalPacks.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return {
    localPacks: activeLocalPacks.slice(0, 20),
    cloudUpserts,
  };
}
