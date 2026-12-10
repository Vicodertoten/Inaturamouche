import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '../context/LanguageContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import './PreferencesMenu.css';
import { SettingsIcon } from './NavigationIcons';

const LANGUAGE_OPTIONS = [
  { code: 'fr', label: 'FR' },
  { code: 'nl', label: 'NL' },
  { code: 'en', label: 'EN' },
];

const MoonIcon = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
  </svg>
);

const SunIcon = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2" />
    <path d="M12 20v2" />
    <path d="m4.93 4.93 1.41 1.41" />
    <path d="m17.66 17.66 1.41 1.41" />
    <path d="M2 12h2" />
    <path d="M20 12h2" />
    <path d="m6.34 17.66-1.41 1.41" />
    <path d="m19.07 4.93-1.41 1.41" />
  </svg>
);

const AutoIcon = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 3v18" />
    <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" stroke="none" opacity="0.35" />
  </svg>
);

function PreferencesMenu({ isOpen: externalIsOpen, onToggle: externalOnToggle, isMobileControlled = false }) {
  const { language, setLanguage, t } = useLanguage();
  const { themePreference, setThemePreference } = useTheme();
  const [internalIsOpen, setInternalIsOpen] = useState(false);
  const menuRef = useRef(null);

  const isOpen = externalIsOpen !== undefined ? externalIsOpen : internalIsOpen;

  const languageTitle = useMemo(
    () => t('common.preferences_language', {}, t('common.language_switcher_label')),
    [t]
  );
  const themeTitle = useMemo(
    () => t('common.preferences_theme', {}, 'Apparence'),
    [t]
  );
  const menuLabel = useMemo(
    () => t('common.preferences_menu_label', {}, 'Ouvrir les paramètres'),
    [t]
  );

  const themeOptions = useMemo(
    () => [
      { id: 'dark', label: t('common.theme_dark', {}, 'Sombre'), icon: <MoonIcon /> },
      { id: 'light', label: t('common.theme_light', {}, 'Clair'), icon: <SunIcon /> },
      { id: 'auto', label: t('common.theme_auto', {}, 'Auto'), icon: <AutoIcon /> },
    ],
    [t]
  );

  const closeMenu = useCallback(() => {
    if (externalOnToggle !== undefined) {
      if (externalIsOpen) externalOnToggle();
    } else {
      setInternalIsOpen(false);
    }
  }, [externalIsOpen, externalOnToggle]);

  const toggleMenu = useCallback(() => {
    if (externalOnToggle !== undefined) {
      externalOnToggle();
    } else {
      setInternalIsOpen((open) => !open);
    }
  }, [externalOnToggle]);

  useEffect(() => {
    if (!isOpen) return undefined;
    if (isMobileControlled) return undefined;

    const handleClickOutside = (event) => {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        closeMenu();
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') closeMenu();
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [closeMenu, isOpen, isMobileControlled]);

  useEffect(() => {
    if (!isOpen || !isMobileControlled) return undefined;

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') closeMenu();
    };

    const handleBackdropClick = (event) => {
      const settingsButton = event.target.closest('.bottom-nav-item');
      if (settingsButton) return;

      const popover = menuRef.current?.querySelector('.preferences-popover');
      if (popover && !popover.contains(event.target)) {
        closeMenu();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleBackdropClick);
    document.addEventListener('touchstart', handleBackdropClick);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleBackdropClick);
      document.removeEventListener('touchstart', handleBackdropClick);
    };
  }, [closeMenu, isOpen, isMobileControlled]);

  const handleLanguageChange = useCallback(
    (code) => {
      if (code === language) return;
      setLanguage(code);
    },
    [language, setLanguage]
  );

  return (
    <div className="preferences-menu" ref={menuRef}>
      {!isMobileControlled && (
        <button
          type="button"
          className="preferences-trigger nav-pill nav-icon nav-elevated tutorial-nav-settings"
          aria-haspopup="menu"
          aria-expanded={isOpen}
          aria-label={menuLabel}
          title={menuLabel}
          onClick={toggleMenu}
        >
          <SettingsIcon className="preferences-language-icon" />
        </button>
      )}

      {isOpen && (
        <div className="preferences-popover" role="menu" aria-label={menuLabel}>
          <div className="preferences-section" role="group" aria-label={themeTitle}>
            <span className="preferences-title">{themeTitle}</span>
            <div className="preferences-theme-options">
              {themeOptions.map(({ id, label, icon }) => {
                const isActive = themePreference === id;
                return (
                  <button
                    key={id}
                    type="button"
                    className={`theme-chip ${isActive ? 'active' : ''}`}
                    onClick={() => setThemePreference(id)}
                    aria-pressed={isActive}
                  >
                    {icon}
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="preferences-divider" aria-hidden="true" />

          <div className="preferences-section" role="group" aria-label={languageTitle}>
            <span className="preferences-title">{languageTitle}</span>
            <div className="preferences-language-options">
              {LANGUAGE_OPTIONS.map(({ code, label }) => {
                const isActive = language === code;
                return (
                  <button
                    key={code}
                    type="button"
                    className={`language-chip ${isActive ? 'active' : ''}`}
                    onClick={() => handleLanguageChange(code)}
                    aria-pressed={isActive}
                    title={t('common.language_switcher_label')}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default PreferencesMenu;
