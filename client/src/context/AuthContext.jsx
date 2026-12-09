/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  getSupabaseClient,
  hasExistingAuthSessionOrCallback,
  isAuthConfigured,
  isGoogleAuthEnabled,
} from '../services/supabaseClient.js';
import {
  clearDirtySyncQueue,
  exportUserDataJson,
  flushDirtyChanges,
  getSyncedUserId,
  hydrateOnSignIn,
  markPacksDirty,
  markProfileDirty,
  onSyncDirty,
  setSyncedUserId,
  wipeLocalUserData,
} from '../services/syncService.js';
import { onSavedPacksUpdated } from '../utils/savedPacks.js';
import { API_BASE_URL } from '../services/api.js';
import { notify } from '../services/notifications.js';
import { useLanguage } from './LanguageContext.jsx';
import { useUser } from './UserContext.jsx';
import { debugError, debugWarn } from '../utils/logger.js';

const AuthContext = createContext(null);

const SYNC_DEBOUNCE_MS = 2500;
const SIGNOUT_FLUSH_TIMEOUT_MS = 4000;

function cleanAuthCallbackUrl() {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  const url = new URL(window.location.href);
  let changed = false;
  for (const param of ['code', 'token_hash', 'type', 'error', 'error_code', 'error_description']) {
    if (url.searchParams.has(param)) {
      url.searchParams.delete(param);
      changed = true;
    }
  }
  if (url.hash && /(?:access_token|refresh_token|type=magiclink)=/i.test(url.hash)) {
    url.hash = '';
    changed = true;
  }
  if (changed) {
    window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
  }
}

export function AuthProvider({ children }) {
  const { t, language, nameFormat, setLanguage, toggleNameFormat } = useLanguage();
  const { reloadFromLocalStore } = useUser();

  const isConfigured = isAuthConfigured();
  const isGoogleEnabled = isGoogleAuthEnabled();

  const [user, setUser] = useState(null);
  const [authStatus, setAuthStatus] = useState(() =>
    hasExistingAuthSessionOrCallback() ? 'loading' : 'anonymous'
  );
  const [syncStatus, setSyncStatus] = useState('idle'); // idle | syncing | synced | offline | error
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);

  const supabaseRef = useRef(null);
  const userRef = useRef(null);
  const hydratedUserIdRef = useRef(null);
  const hydratingPromiseRef = useRef(null);
  const authSubscriptionRef = useRef(null);
  const debounceTimerRef = useRef(null);
  const flushInFlightRef = useRef(null);
  const isSigningOutRef = useRef(false);
  const tRef = useRef(t);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const prevPrefsRef = useRef({ language, nameFormat });

  const applyRestoredPreferences = useCallback(
    ({ locale, nameFormat: restoredNameFormat } = {}) => {
      const nextLang = locale || prevPrefsRef.current.language;
      const nextFormat = restoredNameFormat || prevPrefsRef.current.nameFormat;
      prevPrefsRef.current = { language: nextLang, nameFormat: nextFormat };
      if (locale && locale !== language) {
        setLanguage(locale);
      }
      if (restoredNameFormat && restoredNameFormat !== nameFormat) {
        toggleNameFormat(restoredNameFormat);
      }
    },
    [language, nameFormat, setLanguage, toggleNameFormat]
  );

  const runFlush = useCallback(
    async ({ forceFull = false, silent = true } = {}) => {
      const currentUser = userRef.current;
      const supabase = supabaseRef.current;
      if (!currentUser || !supabase || isSigningOutRef.current) return false;

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setSyncStatus('offline');
        return false;
      }

      if (flushInFlightRef.current) {
        return flushInFlightRef.current;
      }

      setSyncStatus('syncing');
      const task = (async () => {
        try {
          const result = await flushDirtyChanges(supabase, currentUser.id, {
            forceFull,
            onPreferencesRestored: applyRestoredPreferences,
          });
          if (result.synced) {
            await reloadFromLocalStore();
          }
          setSyncStatus('synced');
          setLastSyncedAt(new Date().toISOString());
          return true;
        } catch (err) {
          debugWarn('[Auth] Sync flush failed:', err);
          const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
          setSyncStatus(offline ? 'offline' : 'error');
          if (!silent) {
            notify(
              tRef.current('account.sync_error', {}, 'Synchronisation impossible pour le moment.'),
              { type: 'error' }
            );
          }
          return false;
        } finally {
          flushInFlightRef.current = null;
        }
      })();

      flushInFlightRef.current = task;
      return task;
    },
    [applyRestoredPreferences, reloadFromLocalStore]
  );

  const scheduleDebouncedFlush = useCallback(() => {
    if (!userRef.current || isSigningOutRef.current) return;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void runFlush({ forceFull: false, silent: true });
    }, SYNC_DEBOUNCE_MS);
  }, [runFlush]);

  const handleAuthenticatedSession = useCallback(
    async (session) => {
      const nextUser = session?.user || null;
      if (!nextUser) {
        setUser(null);
        userRef.current = null;
        hydratedUserIdRef.current = null;
        setAuthStatus('anonymous');
        setSyncStatus('idle');
        return;
      }

      setUser(nextUser);
      userRef.current = nextUser;
      setAuthStatus('authenticated');
      setIsAuthModalOpen(false);
      cleanAuthCallbackUrl();

      if (hydratedUserIdRef.current === nextUser.id) {
        return;
      }
      if (hydratingPromiseRef.current) {
        await hydratingPromiseRef.current;
        return;
      }

      hydratedUserIdRef.current = nextUser.id;

      const task = (async () => {
        const supabase = supabaseRef.current || (await getSupabaseClient());
        if (!supabase) {
          hydratedUserIdRef.current = null;
          return;
        }
        supabaseRef.current = supabase;

        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setSyncStatus('offline');
          return;
        }

        // Persisted user ID distinguishes a fresh login on this browser from a returning session reload.
        const isFreshSignIn = getSyncedUserId() !== nextUser.id;
        setSyncStatus('syncing');

        try {
          if (isFreshSignIn) {
            const outcome = await hydrateOnSignIn(supabase, nextUser.id, {
              onPreferencesRestored: applyRestoredPreferences,
            });
            await reloadFromLocalStore();
            setSyncStatus('synced');
            setLastSyncedAt(new Date().toISOString());

            if (outcome.action === 'uploaded_local') {
              notify(
                tRef.current(
                  'account.sync_uploaded_local',
                  {},
                  'Compte créé : votre progression locale a été sauvegardée dans le cloud.'
                ),
                { type: 'success' }
              );
            } else if (outcome.replacedLocalData) {
              notify(
                tRef.current(
                  'account.sync_restored_replaced',
                  {},
                  'Compte connecté : votre progression cloud a remplacé les données locales de cet appareil.'
                ),
                { type: 'info', duration: 5000 }
              );
            } else {
              notify(
                tRef.current('account.sync_restored', {}, 'Progression cloud synchronisée !'),
                { type: 'success' }
              );
            }
          } else {
            // Returning session on page load: monotonic sync without overwriting offline play
            await flushDirtyChanges(supabase, nextUser.id, {
              forceFull: true,
              onPreferencesRestored: applyRestoredPreferences,
            });
            setSyncedUserId(nextUser.id);
            await reloadFromLocalStore();
            setSyncStatus('synced');
            setLastSyncedAt(new Date().toISOString());
          }
        } catch (err) {
          debugError('[Auth] Hydration failed:', err);
          // Allow retry on next online/manual sync or reload
          hydratedUserIdRef.current = null;
          setSyncStatus('error');
        }
      })().finally(() => {
        hydratingPromiseRef.current = null;
      });

      hydratingPromiseRef.current = task;
      await task;
    },
    [applyRestoredPreferences, reloadFromLocalStore]
  );

  const ensureSupabaseInitialized = useCallback(async () => {
    if (!isConfigured) return null;
    if (supabaseRef.current) return supabaseRef.current;

    const supabase = await getSupabaseClient();
    if (!supabase) return null;
    supabaseRef.current = supabase;

    if (!authSubscriptionRef.current) {
      const { data } = supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_IN') {
          void handleAuthenticatedSession(session);
        } else if (event === 'TOKEN_REFRESHED' && session?.user) {
          setUser(session.user);
          userRef.current = session.user;
        } else if (event === 'SIGNED_OUT') {
          setUser(null);
          userRef.current = null;
          hydratedUserIdRef.current = null;
          setAuthStatus('anonymous');
          setSyncStatus('idle');
          setLastSyncedAt(null);
        }
      });
      authSubscriptionRef.current = data?.subscription || null;
    }

    return supabase;
  }, [handleAuthenticatedSession, isConfigured]);

  // Lazy boot: ONLY load @supabase/supabase-js if a session or OAuth/Magic-Link callback exists!
  useEffect(() => {
    if (!hasExistingAuthSessionOrCallback()) return undefined;

    let cancelled = false;
    const urlErrorDesc =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search || '').get('error_description')
        : null;

    (async () => {
      try {
        const supabase = await ensureSupabaseInitialized();
        if (!supabase || cancelled) return;
        const { data, error } = await supabase.auth.getSession();
        if (cancelled) return;
        if (error) {
          debugWarn('[Auth] getSession failed:', error);
          setAuthStatus('anonymous');
          cleanAuthCallbackUrl();
          return;
        }
        if (data?.session) {
          await handleAuthenticatedSession(data.session);
        } else {
          setAuthStatus('anonymous');
          if (urlErrorDesc) {
            notify(
              tRef.current('auth.error_generic', {}, 'Connexion impossible. Veuillez réessayer.'),
              { type: 'error' }
            );
          }
          cleanAuthCallbackUrl();
        }
      } catch (err) {
        if (!cancelled) {
          debugWarn('[Auth] Failed to bootstrap session:', err);
          setAuthStatus('anonymous');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [ensureSupabaseInitialized, handleAuthenticatedSession]);

  // Cleanup subscription & timers on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (authSubscriptionRef.current) {
        authSubscriptionRef.current.unsubscribe();
        authSubscriptionRef.current = null;
      }
    };
  }, []);

  // Watch dirty mutations (profile, species, savedPacks) when signed in
  useEffect(() => {
    if (!user) return undefined;
    const unsubDirty = onSyncDirty(() => {
      scheduleDebouncedFlush();
    });
    const unsubPacks = onSavedPacksUpdated(({ userInitiated } = {}) => {
      if (userInitiated) {
        markPacksDirty();
      }
    });
    return () => {
      unsubDirty();
      unsubPacks();
    };
  }, [user, scheduleDebouncedFlush]);

  // Mark preferences dirty when locale or nameFormat changes while signed in
  useEffect(() => {
    const prev = prevPrefsRef.current;
    if (prev.language !== language || prev.nameFormat !== nameFormat) {
      prevPrefsRef.current = { language, nameFormat };
      if (userRef.current) {
        markProfileDirty();
      }
    }
  }, [language, nameFormat]);

  // Flush on online reconnect and tab hide
  useEffect(() => {
    if (!user || typeof window === 'undefined') return undefined;

    const handleOnline = () => {
      void runFlush({ forceFull: true, silent: true });
    };
    const handleOffline = () => {
      setSyncStatus('offline');
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        void runFlush({ forceFull: false, silent: true });
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [user, runFlush]);

  const openAuthModal = useCallback(() => {
    if (!isConfigured) return;
    setIsAuthModalOpen(true);
  }, [isConfigured]);

  const closeAuthModal = useCallback(() => {
    setIsAuthModalOpen(false);
  }, []);

  const signInWithGoogle = useCallback(async () => {
    const supabase = await ensureSupabaseInitialized();
    if (!supabase) throw new Error('Auth not configured');
    const redirectTo = `${window.location.origin}/profile`;
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo },
    });
    if (error) throw error;
  }, [ensureSupabaseInitialized]);

  const sendMagicLink = useCallback(
    async (email) => {
      const supabase = await ensureSupabaseInitialized();
      if (!supabase) throw new Error('Auth not configured');
      const cleanEmail = String(email || '').trim().toLowerCase();
      const emailRedirectTo = `${window.location.origin}/profile`;
      const { error } = await supabase.auth.signInWithOtp({
        email: cleanEmail,
        options: {
          emailRedirectTo,
          shouldCreateUser: true,
        },
      });
      if (error) throw error;
    },
    [ensureSupabaseInitialized]
  );

  const verifyEmailOtp = useCallback(
    async (email, token) => {
      const supabase = await ensureSupabaseInitialized();
      if (!supabase) throw new Error('Auth not configured');
      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanToken = String(token || '').replace(/\s+/g, '');
      const { data, error } = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: cleanToken,
        type: 'email',
      });
      if (error) throw error;
      if (data?.session) {
        await handleAuthenticatedSession(data.session);
      }
    },
    [ensureSupabaseInitialized, handleAuthenticatedSession]
  );

  const syncNow = useCallback(async () => {
    const ok = await runFlush({ forceFull: true, silent: false });
    if (ok) {
      notify(tRef.current('account.sync_success', {}, 'Synchronisation terminée.'), {
        type: 'success',
      });
    }
    return ok;
  }, [runFlush]);

  const exportAccountData = useCallback(async () => {
    const currentUser = userRef.current;
    const supabase = supabaseRef.current || (await ensureSupabaseInitialized());
    if (!currentUser || !supabase) return;
    try {
      await exportUserDataJson(supabase, currentUser.id, currentUser.email || '');
      notify(tRef.current('account.export_success', {}, 'Export JSON téléchargé.'), {
        type: 'success',
      });
    } catch (err) {
      debugError('[Auth] Export failed:', err);
      notify(tRef.current('account.export_error', {}, "Impossible d'exporter vos données."), {
        type: 'error',
      });
    }
  }, [ensureSupabaseInitialized]);

  /**
   * Sign out: best-effort flush pending sync, sign out from Supabase,
   * and automatically wipe personal local progression (shared-device privacy).
   */
  const signOut = useCallback(async () => {
    isSigningOutRef.current = true;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    const currentUser = userRef.current;
    const supabase = supabaseRef.current;

    try {
      if (currentUser && supabase && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        await Promise.race([
          flushDirtyChanges(supabase, currentUser.id, { forceFull: false }).catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, SIGNOUT_FLUSH_TIMEOUT_MS)),
        ]);
      }
      if (supabase) {
        await supabase.auth.signOut().catch((err) => debugWarn('[Auth] signOut error:', err));
      }
      await wipeLocalUserData();
      setUser(null);
      userRef.current = null;
      hydratedUserIdRef.current = null;
      setAuthStatus('anonymous');
      setSyncStatus('idle');
      setLastSyncedAt(null);
      await reloadFromLocalStore();
      notify(
        tRef.current(
          'account.signout_success',
          {},
          'Déconnecté. Les données locales de cet appareil ont été effacées.'
        ),
        { type: 'info' }
      );
    } finally {
      isSigningOutRef.current = false;
    }
  }, [reloadFromLocalStore]);

  /**
   * GDPR 1-click self-service account deletion via Fly `DELETE /api/account`.
   */
  const deleteAccount = useCallback(async () => {
    const supabase = supabaseRef.current || (await ensureSupabaseInitialized());
    if (!supabase) throw new Error('Auth not configured');

    let { data, error } = await supabase.auth.getSession();
    const expiresAt = data?.session?.expires_at || 0;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!error && data?.session && expiresAt > 0 && expiresAt - nowSec < 60) {
      const refreshed = await supabase.auth.refreshSession();
      if (!refreshed.error && refreshed.data?.session) {
        data = refreshed.data;
      }
    }
    if (error || !data?.session?.access_token) {
      throw new Error('AUTH_REQUIRED');
    }

    const endpoint = API_BASE_URL ? `${API_BASE_URL}/api/account` : '/api/account';
    const response = await fetch(endpoint, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${data.session.access_token}`,
        Accept: 'application/json',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const message = body?.error?.message || `HTTP ${response.status}`;
      throw new Error(message);
    }

    isSigningOutRef.current = true;
    try {
      clearDirtySyncQueue();
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      await wipeLocalUserData();
      setUser(null);
      userRef.current = null;
      hydratedUserIdRef.current = null;
      setAuthStatus('anonymous');
      setSyncStatus('idle');
      setLastSyncedAt(null);
      await reloadFromLocalStore();
      notify(
        tRef.current('account.delete_success', {}, 'Votre compte et toutes vos données ont été supprimés.'),
        { type: 'success', duration: 5000 }
      );
    } finally {
      isSigningOutRef.current = false;
    }
  }, [ensureSupabaseInitialized, reloadFromLocalStore]);

  const value = useMemo(
    () => ({
      isConfigured,
      isGoogleEnabled,
      user,
      isAuthenticated: Boolean(user),
      authStatus,
      syncStatus,
      lastSyncedAt,
      isAuthModalOpen,
      openAuthModal,
      closeAuthModal,
      signInWithGoogle,
      sendMagicLink,
      verifyEmailOtp,
      syncNow,
      exportAccountData,
      signOut,
      deleteAccount,
    }),
    [
      isConfigured,
      isGoogleEnabled,
      user,
      authStatus,
      syncStatus,
      lastSyncedAt,
      isAuthModalOpen,
      openAuthModal,
      closeAuthModal,
      signInWithGoogle,
      sendMagicLink,
      verifyEmailOtp,
      syncNow,
      exportAccountData,
      signOut,
      deleteAccount,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

const FALLBACK_AUTH = Object.freeze({
  isConfigured: false,
  isGoogleEnabled: false,
  user: null,
  isAuthenticated: false,
  authStatus: 'anonymous',
  syncStatus: 'idle',
  lastSyncedAt: null,
  isAuthModalOpen: false,
  openAuthModal: () => {},
  closeAuthModal: () => {},
  signInWithGoogle: async () => {},
  sendMagicLink: async () => {},
  verifyEmailOtp: async () => {},
  syncNow: async () => false,
  exportAccountData: async () => {},
  signOut: async () => {},
  deleteAccount: async () => {},
});

export function useAuth() {
  const ctx = useContext(AuthContext);
  return ctx || FALLBACK_AUTH;
}
