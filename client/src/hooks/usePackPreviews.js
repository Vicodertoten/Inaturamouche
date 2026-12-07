// client/src/hooks/usePackPreviews.js
// Progressive preview loader with micro-batched /api/packs/previews requests and bounded retries.

import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../services/api.js';

const PRIORITY_LOW = 1;
const PRIORITY_HIGH = 2;
const MAX_BATCH_SIZE = 20;
const BATCH_WINDOW_MS = 40;
const MAX_CONCURRENT_BATCHES = 2;
const MAX_LOW_PRIORITY_PENDING = 24;
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 1500;
const RETRY_MAX_DELAY_MS = 30000;
const EMPTY_RETRY_BASE_DELAY_MS = 5000;
const EMPTY_RETRY_MAX_DELAY_MS = 60000;

function computeRetryDelay(baseDelayMs, maxDelayMs, attempt) {
  const expDelay = Math.min(maxDelayMs, baseDelayMs * (2 ** Math.max(0, attempt - 1)));
  const jitter = Math.floor(Math.random() * Math.max(30, Math.floor(expDelay * 0.2)));
  return Math.min(maxDelayMs, expDelay + jitter);
}

function normalizePhotos(data) {
  const list = Array.isArray(data) ? data : data?.photos;
  if (!Array.isArray(list)) return [];
  return list.filter((photo) => typeof photo?.url === 'string' && photo.url.length > 0);
}

const INAT_SIZE_TOKEN_RE = /(square|small|medium|large|original)(?=(?:\.[^/?#]+)?(?:[?#]|$))/i;

function toPreviewSizedUrl(url, size = 'small') {
  if (!url) return '';
  if (!INAT_SIZE_TOKEN_RE.test(url)) return url;
  return url.replace(INAT_SIZE_TOKEN_RE, size);
}

function mapTaxonToPhoto(taxon) {
  const baseUrl =
    taxon?.default_photo?.small_url ||
    taxon?.default_photo?.square_url ||
    taxon?.default_photo?.medium_url ||
    taxon?.default_photo?.url ||
    '';
  if (!baseUrl) return null;
  return {
    url: toPreviewSizedUrl(baseUrl, 'small'),
    attribution: taxon?.default_photo?.attribution || '',
    name: taxon.preferred_common_name || taxon.name || '',
  };
}

/**
 * Loads pack previews via micro-batched requests to GET /api/packs/previews?ids=...
 * with bounded retries (max 3 attempts) to avoid endless background polling.
 */
export function usePackPreviews() {
  const [previews, setPreviews] = useState({});
  const metaRef = useRef(new Map()); // packId => { state, attempts, nextRetryAt }
  const pendingRef = useRef(new Map()); // packId => priority
  const activeBatchCountRef = useRef(0);
  const timerRef = useRef(null);
  const mountedRef = useRef(false);
  const processQueueRef = useRef(() => {});

  const clearScheduled = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleProcess = useCallback((delayMs = BATCH_WINDOW_MS) => {
    if (timerRef.current && delayMs > 0) return;
    clearScheduled();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      processQueueRef.current();
    }, Math.max(0, delayMs));
  }, [clearScheduled]);

  const enqueue = useCallback((packId, priority = PRIORITY_LOW, force = false) => {
    if (!packId || packId === 'custom') return;

    const previous = metaRef.current.get(packId);
    if (!force) {
      if (
        previous?.state === 'loaded' ||
        previous?.state === 'loading' ||
        previous?.state === 'exhausted'
      ) {
        return;
      }
      if (priority === PRIORITY_HIGH && previous?.nextRetryAt) {
        metaRef.current.set(packId, { ...previous, nextRetryAt: 0 });
      }
    } else {
      metaRef.current.set(packId, {
        state: 'idle',
        attempts: 0,
        nextRetryAt: 0,
      });
    }

    const currentPriority = pendingRef.current.get(packId) ?? PRIORITY_LOW;
    if (
      priority === PRIORITY_LOW &&
      !pendingRef.current.has(packId) &&
      pendingRef.current.size >= MAX_LOW_PRIORITY_PENDING
    ) {
      return;
    }
    if (priority > currentPriority || !pendingRef.current.has(packId)) {
      pendingRef.current.set(packId, Math.max(priority, currentPriority));
    }
    scheduleProcess(BATCH_WINDOW_MS);
  }, [scheduleProcess]);

  const markPackFailure = useCallback((packId, isEmpty = false) => {
    const previousMeta = metaRef.current.get(packId);
    const attempts = (previousMeta?.attempts ?? 0) + 1;
    if (attempts >= MAX_RETRY_ATTEMPTS) {
      metaRef.current.set(packId, {
        state: 'exhausted',
        attempts,
        nextRetryAt: 0,
      });
      return;
    }
    const retryDelay = isEmpty
      ? computeRetryDelay(EMPTY_RETRY_BASE_DELAY_MS, EMPTY_RETRY_MAX_DELAY_MS, attempts)
      : computeRetryDelay(RETRY_BASE_DELAY_MS, RETRY_MAX_DELAY_MS, attempts);
    metaRef.current.set(packId, {
      state: isEmpty ? 'empty' : 'failed',
      attempts,
      nextRetryAt: Date.now() + retryDelay,
    });
    const queuedPriority = pendingRef.current.get(packId) ?? PRIORITY_LOW;
    pendingRef.current.set(packId, Math.max(queuedPriority, PRIORITY_LOW));
  }, []);

  processQueueRef.current = () => {
    if (!mountedRef.current) return;

    while (activeBatchCountRef.current < MAX_CONCURRENT_BATCHES) {
      const now = Date.now();
      const ready = [];
      let nextDueAt = Number.POSITIVE_INFINITY;

      for (const [packId, priority] of pendingRef.current.entries()) {
        const meta = metaRef.current.get(packId);
        if (meta?.state === 'loaded' || meta?.state === 'loading' || meta?.state === 'exhausted') {
          pendingRef.current.delete(packId);
          continue;
        }
        const dueAt = meta?.nextRetryAt ?? 0;
        if (dueAt > now) {
          if (dueAt < nextDueAt) nextDueAt = dueAt;
          continue;
        }
        ready.push({ packId, priority });
      }

      if (ready.length === 0) {
        if (Number.isFinite(nextDueAt)) {
          scheduleProcess(Math.max(50, nextDueAt - Date.now()));
        }
        return;
      }

      // Prioritize high-priority (visible/hovered) packs first
      ready.sort((a, b) => b.priority - a.priority);
      const batchIds = ready.slice(0, MAX_BATCH_SIZE).map((item) => item.packId);

      for (const id of batchIds) {
        pendingRef.current.delete(id);
        const currentMeta = metaRef.current.get(id);
        metaRef.current.set(id, {
          state: 'loading',
          attempts: currentMeta?.attempts ?? 0,
          nextRetryAt: 0,
        });
      }

      activeBatchCountRef.current += 1;
      const query = encodeURIComponent(batchIds.join(','));

      fetch(`${API_BASE_URL}/api/packs/previews?ids=${query}`)
        .then(async (res) => {
          if (res.status === 404) {
            // Backward compatibility fallback if server doesn't have batch route yet
            const entries = await Promise.all(
              batchIds.map(async (id) => {
                try {
                  const singleRes = await fetch(`${API_BASE_URL}/api/packs/${id}/preview`);
                  if (!singleRes.ok) return [id, null];
                  const payload = await singleRes.json();
                  return [id, normalizePhotos(payload)];
                } catch {
                  return [id, null];
                }
              })
            );
            return Object.fromEntries(entries);
          }
          if (!res.ok) {
            throw new Error(`Batch preview request failed: ${res.status}`);
          }
          const payload = await res.json();
          return payload?.previews && typeof payload.previews === 'object' ? payload.previews : {};
        })
        .then((previewsMap) => {
          const loadedUpdates = {};
          for (const id of batchIds) {
            const rawPhotos = previewsMap[id];
            if (rawPhotos === null || rawPhotos === undefined) {
              markPackFailure(id, false);
              continue;
            }
            const photos = normalizePhotos(rawPhotos);
            if (photos.length === 0) {
              markPackFailure(id, true);
              continue;
            }
            metaRef.current.set(id, {
              state: 'loaded',
              attempts: metaRef.current.get(id)?.attempts ?? 0,
              nextRetryAt: 0,
            });
            loadedUpdates[id] = photos;
          }
          if (mountedRef.current && Object.keys(loadedUpdates).length > 0) {
            setPreviews((prev) => ({ ...prev, ...loadedUpdates }));
          }
        })
        .catch(() => {
          for (const id of batchIds) {
            markPackFailure(id, false);
          }
        })
        .finally(() => {
          activeBatchCountRef.current = Math.max(0, activeBatchCountRef.current - 1);
          if (mountedRef.current && pendingRef.current.size > 0) {
            scheduleProcess(BATCH_WINDOW_MS);
          }
        });
    }
  };

  const loadPreview = useCallback((packId) => {
    enqueue(packId, PRIORITY_HIGH);
  }, [enqueue]);

  const preloadPackPreviews = useCallback((packIds) => {
    if (!Array.isArray(packIds)) return;
    for (const packId of packIds) {
      enqueue(packId, PRIORITY_LOW);
    }
  }, [enqueue]);

  const getPhotos = useCallback((packId) => previews[packId] ?? null, [previews]);

  /**
   * Fetch preview photos for a saved custom pack via the cached backend /api/taxa proxy
   * (zero direct browser calls to api.inaturalist.org).
   */
  const loadSavedPackPreview = useCallback((savedPackId, taxaIds) => {
    if (!savedPackId || !Array.isArray(taxaIds) || taxaIds.length === 0) return;

    const meta = metaRef.current.get(savedPackId);
    if (meta && (meta.state === 'loaded' || meta.state === 'loading' || meta.state === 'error')) {
      return;
    }

    metaRef.current.set(savedPackId, { state: 'loading', attempts: 0, nextRetryAt: 0 });
    const ids = taxaIds.slice(0, 4).join(',');

    fetch(`${API_BASE_URL}/api/taxa?ids=${encodeURIComponent(ids)}`)
      .then((res) => {
        if (!res.ok) throw new Error(`Backend taxa API ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (!mountedRef.current) return;
        const taxaList = Array.isArray(data) ? data : (data?.results || []);
        const photos = taxaList
          .map(mapTaxonToPhoto)
          .filter(Boolean)
          .slice(0, 4);

        metaRef.current.set(savedPackId, { state: 'loaded', attempts: 1, nextRetryAt: 0 });
        if (photos.length > 0) {
          setPreviews((prev) => ({ ...prev, [savedPackId]: photos }));
        }
      })
      .catch((err) => {
        if (!mountedRef.current) return;
        console.warn(`[usePackPreviews] saved pack preview failed for ${savedPackId}:`, err);
        metaRef.current.set(savedPackId, { state: 'error', attempts: 1, nextRetryAt: 0 });
      });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearScheduled();
    };
  }, [clearScheduled]);

  return { getPhotos, loadPreview, preloadPackPreviews, loadSavedPackPreview };
}
