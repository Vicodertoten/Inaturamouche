// client/src/services/supabaseClient.js
// Strictly lazy-loaded Supabase browser client (0 KB downloaded for anonymous players).

const runtimeEnv = typeof import.meta !== 'undefined' ? import.meta.env || {} : {};

const SUPABASE_URL = String(runtimeEnv.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_PUBLISHABLE_KEY = String(runtimeEnv.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
const GOOGLE_ENABLED_RAW = String(runtimeEnv.VITE_SUPABASE_GOOGLE_ENABLED || '').trim().toLowerCase();

let clientPromise = null;

export function isAuthConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
}

export function isGoogleAuthEnabled() {
  if (!isAuthConfigured()) return false;
  return ['1', 'true', 'yes', 'on'].includes(GOOGLE_ENABLED_RAW);
}

export function getSupabaseConfig() {
  return {
    url: SUPABASE_URL,
    publishableKey: SUPABASE_PUBLISHABLE_KEY,
  };
}

/**
 * Synchronous check to decide whether we should eagerly hydrate the lazy Supabase SDK on boot.
 * Returns true ONLY if:
 *  - a persisted Supabase auth token already exists in localStorage, OR
 *  - the current URL carries an OAuth/Magic-Link PKCE callback parameter (?code=, ?token_hash=, #access_token=).
 */
export function hasExistingAuthSessionOrCallback() {
  if (!isAuthConfigured() || typeof window === 'undefined') return false;

  try {
    const search = window.location.search || '';
    const hash = window.location.hash || '';
    if (
      /[?&](?:code|token_hash|error_description)=/i.test(search) ||
      /[#&](?:access_token|refresh_token|type=magiclink|type=recovery)=/i.test(hash)
    ) {
      return true;
    }

    const storage = window.localStorage;
    if (!storage) return false;
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && /^sb-[a-z0-9-]+-auth-token$/i.test(key)) {
        const value = storage.getItem(key);
        if (value && value.length > 20) return true;
      }
    }
  } catch {
    // Blocked storage or restricted browser context
  }
  return false;
}

/**
 * Dynamically import `@supabase/supabase-js` (isolated in the `zz_supabase` Vite chunk)
 * and return a singleton Supabase client configured for PKCE auth.
 */
export async function getSupabaseClient() {
  if (!isAuthConfigured()) return null;
  if (!clientPromise) {
    clientPromise = import('@supabase/supabase-js')
      .then(({ createClient }) =>
        createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
          auth: {
            flowType: 'pkce',
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
          },
        })
      )
      .catch((err) => {
        clientPromise = null;
        throw err;
      });
  }
  return clientPromise;
}
