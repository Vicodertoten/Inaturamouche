import { Suspense, lazy, useCallback, useMemo, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import PreferencesMenu from './PreferencesMenu';
import ToastContainer from './ToastContainer';
import BottomNavigationBar from './BottomNavigationBar';
import { CollectionIcon, ProfileIcon as SharedProfileIcon } from './NavigationIcons';
import BrandLogo from './BrandLogo';
import Footer from './Footer';
import { useGameData } from '../context/GameContext';
import { useUser } from '../context/UserContext';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext.jsx';
import { usePageMeta } from '../hooks/usePageMeta';

const ReportModal = lazy(() => import('./ReportModal'));
const AchievementModal = lazy(() => import('./AchievementModal'));
const AuthModal = lazy(() => import('./AuthModal'));
const Modal = lazy(() => import('./Modal'));

const AppLayout = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { isGameActive, isGameOver, resetToLobby } = useGameData();
  const { achievementQueue, popAchievement } = useUser();
  const { isAuthenticated, isAuthModalOpen, closeAuthModal } = useAuth();
  const { t, language } = useLanguage();
  const [isReportVisible, setIsReportVisible] = useState(false);
  const [isPreferencesOpen, setIsPreferencesOpen] = useState(false);
  const [isQuitConfirmOpen, setIsQuitConfirmOpen] = useState(false);

  const handleTitleClick = useCallback(() => {
    if (isGameActive && !isGameOver && location.pathname === '/play') {
      setIsQuitConfirmOpen(true);
      return;
    }
    if (isGameActive || isGameOver) {
      resetToLobby(true);
    }
    navigate('/');
  }, [isGameActive, isGameOver, location.pathname, navigate, resetToLobby]);

  const handleConfirmQuit = useCallback(() => {
    setIsQuitConfirmOpen(false);
    resetToLobby(true);
    navigate('/');
  }, [navigate, resetToLobby]);

  const showReport = useCallback(() => setIsReportVisible(true), []);
  const closeReport = useCallback(() => setIsReportVisible(false), []);

  const showProfile = useCallback(() => {
    if (location.pathname !== '/profile') navigate('/profile');
  }, [location.pathname, navigate]);

  const isPlayRoute = location.pathname === '/play';
  const isCompactFooter = isPlayRoute;

  const togglePreferences = useCallback(() => {
    setIsPreferencesOpen((prev) => !prev);
  }, []);

  const outletContext = useMemo(() => ({ showReport }), [showReport]);

  const pageMeta = useMemo(() => {
    const path = location.pathname || '/';
    if (path === '/') {
      return {
        title: t('seo.home.title', {}, 'iNaturaQuizz - Quiz nature interactif'),
        description: t(
          'seo.home.description',
          {},
          "Quiz nature interactif pour apprendre à reconnaître animaux, plantes et champignons à partir d'observations réelles iNaturalist."
        ),
        robots: 'index,follow,max-image-preview:large',
        canonicalPath: '/',
      };
    }
    if (path === '/legal') {
      return {
        title: t('seo.legal.title', {}, 'Mentions légales - iNaturaQuizz'),
        description: t(
          'seo.legal.description',
          {},
          "Mentions légales, conditions d'utilisation et politique de confidentialité d'iNaturaQuizz."
        ),
        robots: 'index,follow,max-image-preview:large',
        canonicalPath: '/legal',
      };
    }
    if (path === '/collection') {
      return {
        title: t('seo.collection.title', {}, 'Collection - iNaturaQuizz'),
        description: t('seo.collection.description', {}, 'Consulte ta collection naturaliste et ta progression.'),
        robots: 'noindex,nofollow',
        canonicalPath: '/collection',
      };
    }
    if (path === '/profile') {
      return {
        title: t('seo.profile.title', {}, 'Profil - iNaturaQuizz'),
        description: t('seo.profile.description', {}, 'Gère ton profil, tes statistiques et tes récompenses.'),
        robots: 'noindex,nofollow',
        canonicalPath: '/profile',
      };
    }
    if (path.startsWith('/challenge/')) {
      return {
        title: t('seo.challenge.title', {}, 'Défi - iNaturaQuizz'),
        description: t('seo.challenge.description', {}, 'Relève un défi iNaturaQuizz.'),
        robots: 'noindex,nofollow',
        canonicalPath: '/challenge',
      };
    }
    if (path.startsWith('/collection/share/')) {
      return {
        title: t('seo.collection_share.title', {}, 'Collection partagée - iNaturaQuizz'),
        description: t('seo.collection_share.description', {}, "Découvre la collection partagée d'un joueur iNaturaQuizz."),
        robots: 'noindex,nofollow',
        canonicalPath: '/collection/share',
      };
    }
    if (path.startsWith('/results/share/')) {
      return {
        title: t('seo.results_share.title', {}, 'Récap partagé - iNaturaQuizz'),
        description: t(
          'seo.results_share.description',
          {},
          "Découvre le récap partagé d'une partie iNaturaQuizz et essaie à ton tour."
        ),
        robots: 'noindex,nofollow',
        canonicalPath: '/results/share',
      };
    }
    if (path === '/play') {
      return {
        title: t('seo.play.title', {}, 'Partie en cours - iNaturaQuizz'),
        description: t('seo.play.description', {}, 'Session de quiz nature en cours.'),
        robots: 'noindex,nofollow',
        canonicalPath: '/play',
      };
    }
    if (path === '/end') {
      return {
        title: t('seo.end.title', {}, 'Résultats - iNaturaQuizz'),
        description: t('seo.end.description', {}, 'Résumé de ta partie iNaturaQuizz.'),
        robots: 'noindex,nofollow',
        canonicalPath: '/end',
      };
    }
    return {
      title: 'iNaturaQuizz',
      description: t(
        'seo.default.description',
        {},
        'Quiz nature interactif basé sur les données iNaturalist.'
      ),
      robots: 'index,follow,max-image-preview:large',
      canonicalPath: path,
    };
  }, [location.pathname, t]);

  usePageMeta({
    title: pageMeta.title,
    description: pageMeta.description,
    robots: pageMeta.robots,
    canonicalPath: pageMeta.canonicalPath,
    language,
  });

  return (
    <div className={`App${isPlayRoute ? ' App--playing' : ''}`}>
      <a href="#main-content" className="skip-to-main">
        {t('nav.skip_to_main', {}, 'Skip to main content')}
      </a>
      {isReportVisible && (
        <Suspense fallback={null}>
          <ReportModal onClose={closeReport} />
        </Suspense>
      )}
      {isQuitConfirmOpen && (
        <Suspense fallback={null}>
          <Modal onClose={() => setIsQuitConfirmOpen(false)}>
            <h3 className="modal-title">
              {t('nav.quit_game_title', {}, 'Quitter la partie en cours ?')}
            </h3>
            <p>
              {t('nav.quit_game_desc', {}, 'Ta progression sur cette manche sera perdue.')}
            </p>
            <div className="modal-actions">
              <button type="button" className="btn btn--secondary" onClick={() => setIsQuitConfirmOpen(false)}>
                {t('common.cancel', {}, 'Annuler')}
              </button>
              <button type="button" className="btn btn--danger" onClick={handleConfirmQuit}>
                {t('nav.quit_game_confirm', {}, 'Quitter')}
              </button>
            </div>
          </Modal>
        </Suspense>
      )}
      {achievementQueue[0] && (
        <Suspense fallback={null}>
          <AchievementModal achievementId={achievementQueue[0]} onClose={popAchievement} />
        </Suspense>
      )}
      {isAuthModalOpen && (
        <Suspense fallback={null}>
          <AuthModal onClose={closeAuthModal} />
        </Suspense>
      )}
      <ToastContainer />

      {/* Unified Sticky Translucent Topbar (zero content overlap on scroll) */}
      <header className="app-topbar">
        <div className="app-topbar__inner">
          <button
            type="button"
            className="app-topbar__brand"
            onClick={handleTitleClick}
            title={t('nav.title_tooltip')}
            aria-label={t('nav.title_alt', {}, 'iNaturaQuizz — Accueil')}
          >
            <BrandLogo />
          </button>

          <nav className="main-nav desktop-nav tutorial-main-nav" aria-label={t('nav.main_label', {}, 'Navigation principale')}>
            <div className="main-nav-items">
              <button
                className={`nav-pill nav-elevated tutorial-nav-collection${location.pathname === '/collection' ? ' nav-pill--active' : ''}`}
                onClick={() => navigate('/collection')}
                aria-label={t('nav.collection_label')}
                aria-current={location.pathname === '/collection' ? 'page' : undefined}
                title={t('nav.collection_label')}
                type="button"
              >
                <CollectionIcon />
                <span className="nav-pill-label">{t('nav.collection', {}, 'Collection')}</span>
              </button>
              <button
                className={`profile-button nav-pill nav-elevated tutorial-nav-profile${location.pathname === '/profile' ? ' nav-pill--active' : ''}`}
                onClick={showProfile}
                aria-label={
                  isAuthenticated
                    ? `${t('nav.profile_label')} (${t('account.status_synced', {}, 'Synchronisé')})`
                    : t('nav.profile_label')
                }
                aria-current={location.pathname === '/profile' ? 'page' : undefined}
                title={t('nav.profile_label')}
                type="button"
              >
                <SharedProfileIcon />
                <span className="nav-pill-label">{t('nav.profile', {}, 'Profil')}</span>
                {isAuthenticated && <span className="nav-sync-dot" aria-hidden="true" />}
              </button>
              <PreferencesMenu />
            </div>
          </nav>
        </div>
      </header>

      {/* Preferences Menu - Mobile bottom-nav controlled popover */}
      <PreferencesMenu isOpen={isPreferencesOpen} onToggle={togglePreferences} isMobileControlled />

      {/* Mobile Bottom Navigation - Hidden on Desktop and during active gameplay */}
      {!isPlayRoute && (
        <BottomNavigationBar
          onSettingsClick={togglePreferences}
          isSettingsOpen={isPreferencesOpen}
        />
      )}

      <main id="main-content" className="screen-container">
        <Outlet context={outletContext} />
      </main>

      <Footer onReportClick={showReport} compact={isCompactFooter} />
    </div>
  );
};

export default AppLayout;
