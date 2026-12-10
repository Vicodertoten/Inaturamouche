/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export const THEME_STORAGE_KEY = 'inaturaquizz_theme_v1';
export const THEME_OPTIONS = Object.freeze(['dark', 'light', 'auto']);

const THEME_META_COLORS = Object.freeze({
  dark: '#171d13',
  light: '#f6f2e8',
});

function readStoredThemePreference() {
  if (typeof window === 'undefined') return 'dark';
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'dark' || raw === 'light' || raw === 'auto') return raw;
  } catch {
    // Ignore storage errors in private browsing
  }
  return 'dark';
}

function getSystemResolvedTheme() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'dark';
  }
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function applyThemeToDocument(resolvedTheme) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = resolvedTheme;
  root.style.colorScheme = resolvedTheme;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', THEME_META_COLORS[resolvedTheme] || THEME_META_COLORS.dark);
  }
}

const ThemeContext = createContext({
  themePreference: 'dark',
  resolvedTheme: 'dark',
  setThemePreference: () => {},
});

export function ThemeProvider({ children }) {
  const [themePreference, setThemePreferenceState] = useState(readStoredThemePreference);
  const [systemTheme, setSystemTheme] = useState(getSystemResolvedTheme);

  const resolvedTheme = themePreference === 'auto' ? systemTheme : themePreference;

  useEffect(() => {
    applyThemeToDocument(resolvedTheme);
  }, [resolvedTheme]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const handleChange = (event) => {
      setSystemTheme(event.matches ? 'light' : 'dark');
    };
    setSystemTheme(mq.matches ? 'light' : 'dark');
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handleChange);
      return () => mq.removeEventListener('change', handleChange);
    }
    mq.addListener(handleChange);
    return () => mq.removeListener(handleChange);
  }, []);

  const setThemePreference = useCallback((nextPref) => {
    const valid = nextPref === 'light' || nextPref === 'auto' ? nextPref : 'dark';
    setThemePreferenceState(valid);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, valid);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const value = useMemo(
    () => ({
      themePreference,
      resolvedTheme,
      setThemePreference,
    }),
    [themePreference, resolvedTheme, setThemePreference]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}
