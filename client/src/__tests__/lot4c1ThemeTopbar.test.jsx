import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ThemeProvider, useTheme, THEME_STORAGE_KEY } from '../context/ThemeContext.jsx';
import { LanguageProvider } from '../context/LanguageContext.jsx';
import PreferencesMenu from '../components/PreferencesMenu.jsx';
import BrandLogo from '../components/BrandLogo.jsx';

function ThemeProbe() {
  const { themePreference, resolvedTheme, setThemePreference } = useTheme();
  return (
    <div>
      <span data-testid="pref">{themePreference}</span>
      <span data-testid="resolved">{resolvedTheme}</span>
      <button type="button" onClick={() => setThemePreference('light')}>set-light</button>
      <button type="button" onClick={() => setThemePreference('dark')}>set-dark</button>
      <button type="button" onClick={() => setThemePreference('auto')}>set-auto</button>
    </div>
  );
}

describe('Lot 4C-1 — ThemeContext, PreferencesMenu & BrandLogo', () => {
  let listeners = [];
  let matchesLight = false;
  let metaTheme;

  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.colorScheme = '';
    listeners = [];
    matchesLight = false;

    metaTheme = document.createElement('meta');
    metaTheme.setAttribute('name', 'theme-color');
    metaTheme.setAttribute('content', '#171d13');
    document.head.appendChild(metaTheme);

    vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query) => ({
      matches: query === '(prefers-color-scheme: light)' ? matchesLight : false,
      media: query,
      addEventListener: (_evt, cb) => listeners.push(cb),
      removeEventListener: (_evt, cb) => {
        listeners = listeners.filter((l) => l !== cb);
      },
      addListener: (cb) => listeners.push(cb),
      removeListener: (cb) => {
        listeners = listeners.filter((l) => l !== cb);
      },
    })));
  });

  afterEach(() => {
    metaTheme?.remove();
    vi.unstubAllGlobals();
  });

  it('defaults to dark theme, persists preference and updates document dataset + theme-color meta', () => {
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>
    );

    expect(screen.getByTestId('pref').textContent).toBe('dark');
    expect(screen.getByTestId('resolved').textContent).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(metaTheme.getAttribute('content')).toBe('#171d13');

    fireEvent.click(screen.getByText('set-light'));

    expect(screen.getByTestId('pref').textContent).toBe('light');
    expect(screen.getByTestId('resolved').textContent).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(metaTheme.getAttribute('content')).toBe('#f6f2e8');
  });

  it('tracks OS color-scheme changes dynamically when set to auto', () => {
    matchesLight = false;
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByText('set-auto'));
    expect(screen.getByTestId('resolved').textContent).toBe('dark');

    act(() => {
      matchesLight = true;
      listeners.forEach((cb) => cb({ matches: true }));
    });

    expect(screen.getByTestId('resolved').textContent).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(metaTheme.getAttribute('content')).toBe('#f6f2e8');
  });

  it('renders PreferencesMenu with Dark/Light/Auto selector and updates active state', () => {
    render(
      <ThemeProvider>
        <LanguageProvider>
          <PreferencesMenu />
        </LanguageProvider>
      </ThemeProvider>
    );

    const trigger = screen.getByRole('button', { expanded: false });
    fireEvent.click(trigger);

    const lightBtn = screen.getByRole('button', { name: /clair|light/i });
    const darkBtn = screen.getByRole('button', { name: /sombre|dark/i });
    const autoBtn = screen.getByRole('button', { name: /auto/i });

    expect(darkBtn.getAttribute('aria-pressed')).toBe('true');
    expect(lightBtn.getAttribute('aria-pressed')).toBe('false');
    expect(autoBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(lightBtn);
    expect(lightBtn.getAttribute('aria-pressed')).toBe('true');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('renders BrandLogo as pure bi-theme vector SVG + wordmark without external image assets', () => {
    const { container, rerender } = render(<BrandLogo />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg.brand-logo__emblem')).not.toBeNull();
    expect(screen.getByLabelText('iNaturaQuizz')).toBeTruthy();

    rerender(<BrandLogo compact />);
    expect(container.querySelector('.brand-logo--compact')).not.toBeNull();
  });
});
