// client/src/services/syncService.js
// Offline-first Dexie + localStorage <-> Supabase Postgres synchronization engine.

import db, {
  active_session as activeSessionTable,
  profiles as profilesTable,
  stats as statsTable,
  taxa as taxaTable,
} from './db.js';
import { loadProfileFromStore, saveProfile } from './PlayerProfile.js';
import CollectionService from './CollectionService.js';
import { getTaxaByIds } from './api.js';
import {
  clearDeletedPackTombstones,
  clearSavedPacks,
  getDeletedPackTombstones,
  getSavedPacks,
  replaceSavedPacks,
} from '../utils/savedPacks.js';
import {
  isCloudAccountEmpty,
  isLocalProgressNonEmpty,
  mapCloudProfileToLocal,
  mapCloudStatToLocal,
  mapLocalProfileToCloud,
  mapLocalStatToCloud,
  mergeProfilesMonotonic,
  mergeSavedPacks,
  mergeSpeciesStatsMonotonic,
} from './syncMerge.js';
import { debugWarn } from '../utils/logger.js';

const DIRTY_QUEUE_KEY = 'inaturaquizz_sync_dirty_v1';
const SYNCED_USER_ID_KEY = 'inaturaquizz_synced_user_id_v1';
const LANGUAGE_STORAGE_KEY = 'inaturamouche_lang';
const NAME_FORMAT_STORAGE_KEY = 'user_pref_name_format';
const COLLECTION_BROADCAST_CHANNEL = 'COLLECTION_UPDATED';
const UPSERT_CHUNK_SIZE = 200;
const REHYDRATE_CHUNK_SIZE = 50;

function broadcastCollectionUpdated() {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(COLLECTION_BROADCAST_CHANNEL);
    channel.postMessage({ type: 'COLLECTION_UPDATED', timestamp: Date.now() });
    channel.close();
  } catch {
    // BroadcastChannel unavailable
  }
}

export function getSyncedUserId() {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(SYNCED_USER_ID_KEY) || null;
  } catch {
    return null;
  }
}

export function setSyncedUserId(userId) {
  if (typeof window === 'undefined') return;
  try {
    if (!userId) {
      window.localStorage.removeItem(SYNCED_USER_ID_KEY);
    } else {
      window.localStorage.setItem(SYNCED_USER_ID_KEY, String(userId));
    }
  } catch {
    // Blocked storage
  }
}

const dirtyListeners = new Set();

function readDirtyState() {
  try {
    const raw = window.localStorage.getItem(DIRTY_QUEUE_KEY);
    if (!raw) return { profile: false, packs: false, speciesIds: [] };
    const parsed = JSON.parse(raw);
    return {
      profile: Boolean(parsed?.profile),
      packs: Boolean(parsed?.packs),
      speciesIds: Array.isArray(parsed?.speciesIds)
        ? Array.from(new Set(parsed.speciesIds.map((id) => Number(id)).filter((id) => id > 0)))
        : [],
    };
  } catch {
    return { profile: false, packs: false, speciesIds: [] };
  }
}

function writeDirtyState(state) {
  try {
    const clean = {
      profile: Boolean(state?.profile),
      packs: Boolean(state?.packs),
      speciesIds: Array.isArray(state?.speciesIds)
        ? Array.from(new Set(state.speciesIds.map((id) => Number(id)).filter((id) => id > 0)))
        : [],
    };
    if (!clean.profile && !clean.packs && clean.speciesIds.length === 0) {
      window.localStorage.removeItem(DIRTY_QUEUE_KEY);
    } else {
      window.localStorage.setItem(DIRTY_QUEUE_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore blocked storage
  }
}

function notifyDirtyListeners() {
  for (const fn of dirtyListeners) {
    try {
      fn();
    } catch {
      // Ignore listener failure
    }
  }
}

export function onSyncDirty(callback) {
  if (typeof callback !== 'function') return () => {};
  dirtyListeners.add(callback);
  return () => dirtyListeners.delete(callback);
}

export function hasPendingDirtySync() {
  const state = readDirtyState();
  return state.profile || state.packs || state.speciesIds.length > 0;
}

export function clearDirtySyncQueue() {
  writeDirtyState({ profile: false, packs: false, speciesIds: [] });
}

export function markProfileDirty() {
  if (typeof window === 'undefined') return;
  const state = readDirtyState();
  state.profile = true;
  writeDirtyState(state);
  notifyDirtyListeners();
}

export function markSpeciesDirty(taxonId) {
  if (typeof window === 'undefined') return;
  const id = Number(taxonId);
  if (!Number.isFinite(id) || id <= 0) return;
  const state = readDirtyState();
  if (!state.speciesIds.includes(id)) {
    state.speciesIds.push(id);
  }
  state.profile = true;
  writeDirtyState(state);
  notifyDirtyListeners();
}

export function markPacksDirty() {
  if (typeof window === 'undefined') return;
  const state = readDirtyState();
  state.packs = true;
  writeDirtyState(state);
  notifyDirtyListeners();
}

function readLocalPreferences() {
  try {
    const locale = window.localStorage.getItem(LANGUAGE_STORAGE_KEY) || 'fr';
    const nameFormat = window.localStorage.getItem(NAME_FORMAT_STORAGE_KEY) || 'vernacular';
    return {
      locale: ['fr', 'en', 'nl'].includes(locale) ? locale : 'fr',
      nameFormat: nameFormat === 'scientific' ? 'scientific' : 'vernacular',
    };
  } catch {
    return { locale: 'fr', nameFormat: 'vernacular' };
  }
}

async function fetchCloudSnapshot(supabase, userId) {
  const [profileRes, speciesRes, packsRes] = await Promise.all([
    supabase.from('user_profiles').select('*').eq('user_id', userId).maybeSingle(),
    supabase.from('user_species_stats').select('*').eq('user_id', userId),
    supabase.from('user_saved_packs').select('*').eq('user_id', userId),
  ]);

  if (profileRes.error) throw profileRes.error;
  if (speciesRes.error) throw speciesRes.error;
  if (packsRes.error) throw packsRes.error;

  return {
    cloudProfile: profileRes.data || null,
    cloudSpecies: Array.isArray(speciesRes.data) ? speciesRes.data : [],
    cloudPacks: Array.isArray(packsRes.data) ? packsRes.data : [],
  };
}

async function upsertSpeciesInChunks(supabase, rows) {
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK_SIZE) {
    const chunk = rows.slice(i, i + UPSERT_CHUNK_SIZE);
    const { error } = await supabase
      .from('user_species_stats')
      .upsert(chunk, { onConflict: 'user_id,taxon_id' });
    if (error) throw error;
  }
}

/**
 * Rehydrate missing encyclopedia `taxa` rows in Dexie for species restored from cloud on a new device.
 * Served locally from `taxonomy-v1.sqlite` on Fly.io (0 iNat calls). Runs silently in background.
 */
export async function rehydrateMissingTaxa(taxonIds = [], locale = 'fr') {
  const uniqueIds = Array.from(
    new Set(taxonIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0))
  );
  if (uniqueIds.length === 0) return 0;

  try {
    const existing = await taxaTable.bulkGet(uniqueIds);
    const missingIds = uniqueIds.filter((_, idx) => !existing[idx]);
    if (missingIds.length === 0) return 0;

    let seededCount = 0;
    for (let i = 0; i < missingIds.length; i += REHYDRATE_CHUNK_SIZE) {
      const batch = missingIds.slice(i, i + REHYDRATE_CHUNK_SIZE);
      const taxaList = await getTaxaByIds(batch, locale);
      if (Array.isArray(taxaList) && taxaList.length > 0) {
        await CollectionService.seedTaxa(taxaList);
        seededCount += taxaList.length;
      }
    }
    return seededCount;
  } catch (err) {
    debugWarn('[Sync] Background taxa rehydration skipped:', err);
    return 0;
  }
}

/**
 * Initial hydration when a user signs in (locked product rule):
 *  - Cloud empty (brand-new account): upload local anonymous progress to cloud.
 *  - Cloud non-empty (existing account): replace local progress with cloud data.
 */
export async function hydrateOnSignIn(supabase, userId, { onPreferencesRestored } = {}) {
  const [{ cloudProfile, cloudSpecies, cloudPacks }, localProfile, localSpecies] = await Promise.all([
    fetchCloudSnapshot(supabase, userId),
    loadProfileFromStore(),
    statsTable.toArray(),
  ]);
  const localPacks = getSavedPacks();
  const localPrefs = readLocalPreferences();

  const cloudIsEmpty = isCloudAccountEmpty(cloudProfile, cloudSpecies, cloudPacks);
  const localWasNonEmpty = isLocalProgressNonEmpty(localProfile, localSpecies, localPacks);

  if (cloudIsEmpty) {
    const profilePayload = mapLocalProfileToCloud(userId, localProfile, localPrefs);
    const { error: profileErr } = await supabase
      .from('user_profiles')
      .upsert(profilePayload, { onConflict: 'user_id' });
    if (profileErr) throw profileErr;

    const speciesRows = localSpecies
      .map((stat) => mapLocalStatToCloud(userId, stat))
      .filter(Boolean);
    if (speciesRows.length > 0) {
      await upsertSpeciesInChunks(supabase, speciesRows);
    }

    if (localPacks.length > 0) {
      const packRows = localPacks.map((pack) => ({
        user_id: userId,
        pack_id: pack.id,
        name: String(pack.name || 'Pack sans nom').slice(0, 120),
        config_json: {
          filters: pack.filters || {},
          createdAt: pack.createdAt || Date.now(),
        },
        updated_at: new Date(pack.updatedAt || pack.createdAt || Date.now()).toISOString(),
        deleted_at: null,
      }));
      const { error: packsErr } = await supabase
        .from('user_saved_packs')
        .upsert(packRows, { onConflict: 'user_id,pack_id' });
      if (packsErr) throw packsErr;
    }

    clearDirtySyncQueue();
    clearDeletedPackTombstones();
    setSyncedUserId(userId);
    return {
      action: 'uploaded_local',
      replacedLocalData: false,
      speciesCount: speciesRows.length,
    };
  }

  // Cloud already has data: replace local progression cleanly with cloud data
  const restored = mapCloudProfileToLocal(cloudProfile || {});
  const restoredStats = cloudSpecies
    .map((row) => mapCloudStatToLocal(row))
    .filter(Boolean);
  const restoredPacks = cloudPacks
    .filter((row) => !row.deleted_at)
    .map((row) => ({
      id: row.pack_id,
      name: row.name,
      filters: row.config_json?.filters || row.config_json || {},
      createdAt:
        typeof row.config_json?.createdAt === 'number'
          ? row.config_json.createdAt
          : Date.parse(row.updated_at) || Date.now(),
      updatedAt: Date.parse(row.updated_at) || Date.now(),
    }))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  await db.transaction('rw', profilesTable, statsTable, activeSessionTable, async () => {
    await profilesTable.put({ key: 'playerProfile', data: restored.profile });
    await statsTable.clear();
    if (restoredStats.length > 0) {
      await statsTable.bulkPut(restoredStats);
    }
    await activeSessionTable.clear();
  });

  replaceSavedPacks(restoredPacks);
  clearDirtySyncQueue();
  clearDeletedPackTombstones();
  setSyncedUserId(userId);
  broadcastCollectionUpdated();

  if (typeof onPreferencesRestored === 'function') {
    onPreferencesRestored({ locale: restored.locale, nameFormat: restored.nameFormat });
  }

  // Fire-and-forget rehydration of missing encyclopedia taxa on new devices
  if (restoredStats.length > 0) {
    void rehydrateMissingTaxa(
      restoredStats.map((s) => s.id),
      restored.locale
    );
  }

  return {
    action: 'restored_cloud',
    replacedLocalData: localWasNonEmpty,
    speciesCount: restoredStats.length,
  };
}

/**
 * Flush pending dirty local mutations to Supabase using monotonic merge
 * so offline play on an already signed-in session never loses data or clobbers another device.
 */
export async function flushDirtyChanges(
  supabase,
  userId,
  { forceFull = false, onPreferencesRestored } = {}
) {
  const dirty = readDirtyState();
  const tombstones = getDeletedPackTombstones();
  const hasPackTombstones = Object.keys(tombstones).length > 0;

  if (!forceFull && !dirty.profile && !dirty.packs && !hasPackTombstones && dirty.speciesIds.length === 0) {
    return { synced: false };
  }

  const localPrefs = readLocalPreferences();
  const preferRemoteScalars = forceFull && !dirty.profile;

  // 1. Profile sync (monotonic merge with latest cloud row)
  if (forceFull || dirty.profile) {
    const [localProfile, remoteRes] = await Promise.all([
      loadProfileFromStore(),
      supabase.from('user_profiles').select('*').eq('user_id', userId).maybeSingle(),
    ]);
    if (remoteRes.error) throw remoteRes.error;

    let mergedLocal = localProfile;
    let effectivePrefs = localPrefs;
    if (remoteRes.data) {
      const remoteMapped = mapCloudProfileToLocal(remoteRes.data);
      mergedLocal = mergeProfilesMonotonic(localProfile, remoteMapped.profile, {
        preferRemoteScalars,
      });
      await saveProfile(mergedLocal);
      if (preferRemoteScalars) {
        effectivePrefs = {
          locale: remoteMapped.locale,
          nameFormat: remoteMapped.nameFormat,
        };
        if (typeof onPreferencesRestored === 'function') {
          onPreferencesRestored(effectivePrefs);
        }
      }
    }

    const payload = mapLocalProfileToCloud(userId, mergedLocal, effectivePrefs);
    const { error: upsertErr } = await supabase
      .from('user_profiles')
      .upsert(payload, { onConflict: 'user_id' });
    if (upsertErr) throw upsertErr;
  }

  // 2. Species stats sync (monotonic merge for dirty taxon IDs or full table)
  if (forceFull || dirty.speciesIds.length > 0) {
    const localStats = forceFull
      ? await statsTable.toArray()
      : (await statsTable.bulkGet(dirty.speciesIds)).filter(Boolean);

    if (localStats.length > 0 || forceFull) {
      let remoteQuery = supabase.from('user_species_stats').select('*').eq('user_id', userId);
      if (!forceFull && dirty.speciesIds.length > 0) {
        remoteQuery = remoteQuery.in('taxon_id', dirty.speciesIds);
      }
      const { data: remoteRows, error: remoteErr } = await remoteQuery;
      if (remoteErr) throw remoteErr;

      const remoteById = new Map();
      for (const row of remoteRows || []) {
        const mapped = mapCloudStatToLocal(row);
        if (mapped) remoteById.set(mapped.id, mapped);
      }

      const localById = new Map(localStats.map((s) => [s.id, s]));
      const allIds = new Set([...localById.keys(), ...remoteById.keys()]);

      const mergedLocalUpdates = [];
      const cloudUpserts = [];

      for (const taxonId of allIds) {
        const merged = mergeSpeciesStatsMonotonic(localById.get(taxonId), remoteById.get(taxonId));
        if (!merged) continue;
        mergedLocalUpdates.push(merged);
        if (localById.has(taxonId)) {
          const cloudRow = mapLocalStatToCloud(userId, merged);
          if (cloudRow) cloudUpserts.push(cloudRow);
        }
      }

      if (mergedLocalUpdates.length > 0) {
        await statsTable.bulkPut(mergedLocalUpdates);
      }
      if (cloudUpserts.length > 0) {
        await upsertSpeciesInChunks(supabase, cloudUpserts);
      }
      if (forceFull && remoteRows?.length) {
        void rehydrateMissingTaxa(
          remoteRows.map((r) => r.taxon_id),
          localPrefs.locale
        );
      }
    }
  }

  // 3. Saved packs sync (timestamp + tombstone merge)
  if (forceFull || dirty.packs || hasPackTombstones) {
    const localPacks = getSavedPacks();
    const { data: remotePacks, error: packsErr } = await supabase
      .from('user_saved_packs')
      .select('*')
      .eq('user_id', userId);
    if (packsErr) throw packsErr;

    const { localPacks: mergedLocalPacks, cloudUpserts } = mergeSavedPacks(
      userId,
      localPacks,
      remotePacks || [],
      tombstones
    );

    if (cloudUpserts.length > 0) {
      const { error: upsertPacksErr } = await supabase
        .from('user_saved_packs')
        .upsert(cloudUpserts, { onConflict: 'user_id,pack_id' });
      if (upsertPacksErr) throw upsertPacksErr;
    }

    replaceSavedPacks(mergedLocalPacks);
    clearDeletedPackTombstones();
  }

  clearDirtySyncQueue();
  return { synced: true };
}

/**
 * Wipe all personal local progression data on sign-out or account deletion (shared-device privacy).
 * Preserves public Dexie `taxa` encyclopedia cache.
 */
export async function wipeLocalUserData() {
  await db.transaction('rw', profilesTable, statsTable, activeSessionTable, async () => {
    await profilesTable.clear();
    await statsTable.clear();
    await activeSessionTable.clear();
  });
  clearSavedPacks();
  clearDirtySyncQueue();
  setSyncedUserId(null);
  broadcastCollectionUpdated();
}

/**
 * Build a complete GDPR JSON export of the user's cloud data and trigger download.
 */
export async function exportUserDataJson(supabase, userId, email = '') {
  const snapshot = await fetchCloudSnapshot(supabase, userId);
  const payload = {
    app: 'iNaturaQuizz',
    exportedAt: new Date().toISOString(),
    account: {
      userId,
      email,
    },
    profile: snapshot.cloudProfile,
    speciesStats: snapshot.cloudSpecies,
    savedPacks: snapshot.cloudPacks.filter((p) => !p.deleted_at),
  };

  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const dateTag = new Date().toISOString().slice(0, 10);

  const link = document.createElement('a');
  link.href = url;
  link.download = `inaturaquizz-data-${dateTag}.json`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return payload;
}
