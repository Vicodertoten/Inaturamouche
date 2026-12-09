/**
 * CRUD for user-saved custom packs in localStorage.
 * Each saved pack has: { id, name, filters, createdAt, updatedAt }
 */

const STORAGE_KEY = 'inaturamouche_saved_packs_v1';
const TOMBSTONES_KEY = 'inaturamouche_saved_packs_tombstones_v1';
const MAX_SAVED_PACKS = 20;
const BROADCAST_CHANNEL_NAME = 'SAVED_PACKS_UPDATED';

const listeners = new Set();

function emitUpdated({ userInitiated = false } = {}) {
  for (const listener of listeners) {
    try {
      listener({ userInitiated });
    } catch {
      // Ignore listener errors
    }
  }
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      channel.postMessage({ type: 'SAVED_PACKS_UPDATED', userInitiated, timestamp: Date.now() });
      channel.close();
    } catch {
      // BroadcastChannel unavailable
    }
  }
}

function readAll() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(packs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(packs));
  } catch {
    // storage full or blocked
  }
}

function readTombstones() {
  try {
    const raw = localStorage.getItem(TOMBSTONES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeTombstones(tombstones) {
  try {
    if (!tombstones || Object.keys(tombstones).length === 0) {
      localStorage.removeItem(TOMBSTONES_KEY);
    } else {
      localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(tombstones));
    }
  } catch {
    // storage full or blocked
  }
}

/**
 * Return all saved packs (newest first).
 */
export function getSavedPacks() {
  return readAll().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

/**
 * Save a new custom pack. Returns the new pack object.
 * @param {string} name
 * @param {object} filters – customFilters state
 */
export function savePack(name, filters) {
  const packs = readAll();
  const now = Date.now();
  const pack = {
    id: `saved_${now}_${Math.random().toString(36).slice(2, 6)}`,
    name: (name || '').slice(0, 80) || 'Pack sans nom',
    filters: { ...filters },
    createdAt: now,
    updatedAt: now,
  };
  packs.unshift(pack);
  writeAll(packs.slice(0, MAX_SAVED_PACKS));
  emitUpdated({ userInitiated: true });
  return pack;
}

/**
 * Delete a saved pack by id.
 */
export function deleteSavedPack(id) {
  const current = readAll();
  const next = current.filter((p) => p.id !== id);
  writeAll(next);
  if (id && next.length !== current.length) {
    const tombstones = readTombstones();
    tombstones[id] = Date.now();
    writeTombstones(tombstones);
    emitUpdated({ userInitiated: true });
  }
}

/**
 * Replace all saved packs (used by cloud restore / merge). Does not emit userInitiated.
 */
export function replaceSavedPacks(packs = []) {
  const safe = Array.isArray(packs) ? packs.slice(0, MAX_SAVED_PACKS) : [];
  writeAll(safe);
  emitUpdated({ userInitiated: false });
}

/**
 * Clear all saved packs and tombstones (used on sign-out wipe).
 */
export function clearSavedPacks() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(TOMBSTONES_KEY);
  } catch {
    // storage blocked
  }
  emitUpdated({ userInitiated: false });
}

export function getDeletedPackTombstones() {
  return readTombstones();
}

export function clearDeletedPackTombstones() {
  writeTombstones({});
}

/**
 * Subscribe to saved pack changes (same-tab and cross-tab).
 */
export function onSavedPacksUpdated(callback) {
  if (typeof callback !== 'function') return () => {};
  listeners.add(callback);

  let channel = null;
  let channelHandler = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      channelHandler = (event) => {
        if (event?.data?.type === 'SAVED_PACKS_UPDATED') {
          callback({ userInitiated: false });
        }
      };
      channel.addEventListener('message', channelHandler);
    } catch {
      channel = null;
    }
  }

  return () => {
    listeners.delete(callback);
    if (channel && channelHandler) {
      channel.removeEventListener('message', channelHandler);
      channel.close();
    }
  };
}

/**
 * Get a single saved pack by id.
 */
export function getSavedPackById(id) {
  return readAll().find((p) => p.id === id) || null;
}

/**
 * Check if a pack with this name already exists.
 */
export function packNameExists(name) {
  const lower = (name || '').trim().toLowerCase();
  return readAll().some((p) => (p.name || '').trim().toLowerCase() === lower);
}
