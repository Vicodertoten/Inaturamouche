import { describe, it, expect } from 'vitest';
import {
  isCloudAccountEmpty,
  isLocalProgressNonEmpty,
  mapLocalProfileToCloud,
  mapCloudProfileToLocal,
  mapLocalStatToCloud,
  mapCloudStatToLocal,
  mergeProfilesMonotonic,
  mergeSpeciesStatsMonotonic,
  mergeSavedPacks,
} from '../services/syncMerge.js';

describe('syncMerge', () => {
  it('detects empty vs non-empty cloud accounts accurately', () => {
    expect(isCloudAccountEmpty(null, [], [])).toBe(true);
    expect(isCloudAccountEmpty({ xp: 0, stats_json: { gamesPlayed: 0 }, achievements: [] }, [], [])).toBe(true);
    expect(
      isCloudAccountEmpty({ xp: 0, stats_json: {}, achievements: [] }, [], [{ pack_id: 'p1', deleted_at: '2026-12-09T00:00:00Z' }])
    ).toBe(true);
    expect(isCloudAccountEmpty({ xp: 120, stats_json: {}, achievements: [] }, [], [])).toBe(false);
    expect(isCloudAccountEmpty(null, [{ taxon_id: 42 }], [])).toBe(false);
    expect(isCloudAccountEmpty(null, [], [{ pack_id: 'p1', deleted_at: null }])).toBe(false);
  });

  it('detects non-empty local progress accurately', () => {
    expect(isLocalProgressNonEmpty({ xp: 0, stats: { gamesPlayed: 0 }, achievements: [] }, [], [])).toBe(false);
    expect(isLocalProgressNonEmpty({ xp: 50, stats: { gamesPlayed: 1 }, achievements: [] }, [], [])).toBe(true);
    expect(isLocalProgressNonEmpty(null, [{ id: 100 }], [])).toBe(true);
    expect(isLocalProgressNonEmpty(null, [], [{ id: 'saved_1' }])).toBe(true);
  });

  it('round-trips profile mapping between Dexie and Postgres', () => {
    const localProfile = {
      name: 'Alice Naturaliste',
      avatar: { type: 'emoji', value: '🦉' },
      xp: 450,
      stats: { gamesPlayed: 4, correctEasy: 18, easyQuestionsAnswered: 20 },
      achievements: ['FIRST_GAME', 'FIRST_GAME', 'STREAK_5'],
      dailyStreak: { current: 3, longest: 5, lastPlayedDate: '2026-12-09' },
      rewards: { equippedTitle: 'explorer', equippedBorder: 'gold' },
    };

    const cloudRow = mapLocalProfileToCloud('user-1', localProfile, {
      locale: 'nl',
      nameFormat: 'scientific',
    });
    expect(cloudRow.user_id).toBe('user-1');
    expect(cloudRow.display_name).toBe('Alice Naturaliste');
    expect(cloudRow.locale).toBe('nl');
    expect(cloudRow.xp).toBe(450);
    expect(cloudRow.achievements).toEqual(['FIRST_GAME', 'STREAK_5']);
    expect(cloudRow.preferences_json).toEqual({
      nameFormat: 'scientific',
      avatar: { type: 'emoji', value: '🦉' },
    });

    const restored = mapCloudProfileToLocal(cloudRow);
    expect(restored.locale).toBe('nl');
    expect(restored.nameFormat).toBe('scientific');
    expect(restored.profile.name).toBe('Alice Naturaliste');
    expect(restored.profile.avatar).toEqual({ type: 'emoji', value: '🦉' });
    expect(restored.profile.xp).toBe(450);
    expect(restored.profile.achievements).toEqual(['FIRST_GAME', 'STREAK_5']);
  });

  it('round-trips species stats including xp, streak, masteryLevel and SRS', () => {
    const localStat = {
      id: 14886,
      iconic_taxon_id: 3,
      seenCount: 8,
      correctCount: 7,
      streak: 4,
      xp: 70,
      firstSeenAt: '2026-12-01T10:00:00.000Z',
      lastSeenAt: '2026-12-09T12:00:00.000Z',
      masteryLevel: 2,
      nextReviewDate: '2026-12-17T12:00:00.000Z',
      reviewInterval: 8,
      easeFactor: 2.6,
    };

    const cloud = mapLocalStatToCloud('user-1', localStat);
    expect(cloud.taxon_id).toBe(14886);
    expect(cloud.xp).toBe(70);
    expect(cloud.streak).toBe(4);
    expect(cloud.mastery_level).toBe(2);
    expect(cloud.ease_factor).toBe(2.6);

    const back = mapCloudStatToLocal(cloud);
    expect(back.id).toBe(14886);
    expect(back.xp).toBe(70);
    expect(back.streak).toBe(4);
    expect(back.masteryLevel).toBe(2);
    expect(back.accuracy).toBeCloseTo(7 / 8, 5);
    expect(back.firstSeenAt).toBe('2026-12-01T10:00:00.000Z');
  });

  it('merges species stats monotonically without losing SRS or mastery progress', () => {
    const local = {
      id: 42,
      iconic_taxon_id: 3,
      seenCount: 6,
      correctCount: 5,
      streak: 3,
      xp: 55,
      masteryLevel: 2,
      firstSeenAt: '2026-12-05T10:00:00.000Z',
      lastSeenAt: '2026-12-09T15:00:00.000Z',
      nextReviewDate: '2026-12-20T15:00:00.000Z',
      reviewInterval: 11,
      easeFactor: 2.7,
    };
    const remote = {
      id: 42,
      iconic_taxon_id: 3,
      seenCount: 9,
      correctCount: 7,
      streak: 1,
      xp: 130,
      masteryLevel: 3,
      firstSeenAt: '2026-12-01T08:00:00.000Z',
      lastSeenAt: '2026-12-08T10:00:00.000Z',
      nextReviewDate: '2026-12-12T10:00:00.000Z',
      reviewInterval: 4,
      easeFactor: 2.4,
    };

    const merged = mergeSpeciesStatsMonotonic(local, remote);
    expect(merged.seenCount).toBe(9);
    expect(merged.correctCount).toBe(7);
    expect(merged.xp).toBe(130);
    expect(merged.masteryLevel).toBe(3);
    expect(merged.firstSeenAt).toBe('2026-12-01T08:00:00.000Z');
    expect(merged.lastSeenAt).toBe('2026-12-09T15:00:00.000Z');
    // SRS & streak come from the more recent encounter (local)
    expect(merged.reviewInterval).toBe(11);
    expect(merged.streak).toBe(3);
  });

  it('merges profiles monotonically (union achievements, max xp/games/streak)', () => {
    const local = {
      xp: 300,
      achievements: ['A', 'B'],
      stats: {
        gamesPlayed: 5,
        easyQuestionsAnswered: 20,
        correctEasy: 16,
        longestStreak: 4,
        packsPlayed: { belgium_birds: { answered: 10, correct: 8 } },
      },
      dailyStreak: { current: 2, longest: 4, lastPlayedDate: '2026-12-09', shields: 1 },
    };
    const remote = {
      xp: 500,
      achievements: ['B', 'C'],
      stats: {
        gamesPlayed: 8,
        easyQuestionsAnswered: 30,
        correctEasy: 24,
        longestStreak: 7,
        packsPlayed: {
          belgium_birds: { answered: 15, correct: 12 },
          europe_trees: { answered: 5, correct: 4 },
        },
      },
      dailyStreak: { current: 5, longest: 6, lastPlayedDate: '2026-12-08', shields: 2 },
    };

    const merged = mergeProfilesMonotonic(local, remote);
    expect(merged.xp).toBe(500);
    expect(merged.achievements.sort()).toEqual(['A', 'B', 'C']);
    expect(merged.stats.gamesPlayed).toBe(8);
    expect(merged.stats.longestStreak).toBe(7);
    expect(merged.stats.packsPlayed.belgium_birds).toEqual({ answered: 15, correct: 12 });
    expect(merged.stats.packsPlayed.europe_trees).toEqual({ answered: 5, correct: 4 });
    expect(merged.dailyStreak.longest).toBe(6);
    expect(merged.dailyStreak.shields).toBe(2);
    expect(merged.dailyStreak.lastPlayedDate).toBe('2026-12-09');
  });

  it('respects preferRemoteScalars when pulling clean reload vs local edit', () => {
    const local = {
      name: 'Old Name',
      avatar: { type: 'emoji', value: '🦊' },
      xp: 100,
      rewards: { equippedTitle: 'old_title', equippedBorder: 'bronze', unlockedTitles: ['old_title'] },
      stats: { gamesPlayed: 2 },
    };
    const remote = {
      name: 'New Mobile Name',
      avatar: { type: 'emoji', value: '🦉' },
      xp: 150,
      rewards: { equippedTitle: 'new_title', equippedBorder: 'gold', unlockedTitles: ['new_title'] },
      stats: { gamesPlayed: 3 },
    };

    const pulled = mergeProfilesMonotonic(local, remote, { preferRemoteScalars: true });
    expect(pulled.name).toBe('New Mobile Name');
    expect(pulled.avatar).toEqual({ type: 'emoji', value: '🦉' });
    expect(pulled.rewards.equippedTitle).toBe('new_title');
    expect(pulled.rewards.equippedBorder).toBe('gold');
    expect(pulled.rewards.unlockedTitles.sort()).toEqual(['new_title', 'old_title']);

    const pushed = mergeProfilesMonotonic(local, remote, { preferRemoteScalars: false });
    expect(pushed.name).toBe('Old Name');
    expect(pushed.avatar).toEqual({ type: 'emoji', value: '🦊' });
    expect(pushed.rewards.equippedTitle).toBe('old_title');
  });

  it('merges saved packs with deletion tombstones', () => {
    const localPacks = [
      { id: 'p_local', name: 'Mes Oiseaux', filters: { taxa: [3] }, createdAt: 1000, updatedAt: 2000 },
    ];
    const remoteRows = [
      {
        pack_id: 'p_remote',
        name: 'Fleurs',
        config_json: { filters: { taxa: [47126] }, createdAt: 900 },
        updated_at: new Date(1500).toISOString(),
        deleted_at: null,
      },
      {
        pack_id: 'p_deleted',
        name: 'Old Pack',
        config_json: { filters: {}, createdAt: 500 },
        updated_at: new Date(1000).toISOString(),
        deleted_at: null,
      },
    ];
    const tombstones = { p_deleted: 3000 };

    const { localPacks: merged, cloudUpserts } = mergeSavedPacks('u1', localPacks, remoteRows, tombstones);
    expect(merged.map((p) => p.id).sort()).toEqual(['p_local', 'p_remote']);
    expect(cloudUpserts.find((r) => r.pack_id === 'p_deleted')?.deleted_at).toBeTruthy();
    expect(cloudUpserts.find((r) => r.pack_id === 'p_local')?.deleted_at).toBeNull();
  });
});
