import { useLocation, useNavigate } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import '../styles/BottomNavigationBar.css';
import { HomeIcon, CollectionIcon, ProfileIcon, LanguageIcon } from './NavigationIcons';

const BottomNavigationBar = ({
  onNavigationChange,
  onSettingsClick,
  isSettingsOpen = false,
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useLanguage();
  const { isAuthenticated } = useAuth();

  const navItems = [
    { path: '/', icon: HomeIcon, label: t('nav.home', {}, 'Accueil'), type: 'route', tutorialClass: 'tutorial-nav-home' },
    { path: '/profile', icon: ProfileIcon, label: t('nav.profile', {}, 'Profil'), type: 'route', tutorialClass: 'tutorial-nav-profile' },
    { path: '/collection', icon: CollectionIcon, label: t('nav.collection', {}, 'Collection'), type: 'route', tutorialClass: 'tutorial-nav-collection' },
    { path: 'settings', icon: LanguageIcon, label: t('nav.settings', {}, 'Préférences'), type: 'action', tutorialClass: 'tutorial-nav-settings' },
  ];

  const handleNavClick = (item) => {
    if (item.type === 'action' && item.path === 'settings') {
      if (onSettingsClick) onSettingsClick();
    } else {
      navigate(item.path);
      if (onNavigationChange) onNavigationChange(item.path);
    }
  };

  return (
    <nav className="bottom-nav tutorial-bottom-nav" aria-label={t('nav.main_label', {}, 'Navigation')}>
      <div className="bottom-nav-container">
        {navItems.map((item) => {
          const { path, icon: Icon, label, type, tutorialClass } = item;
          const isActive = type === 'route' 
            ? location.pathname === path 
            : (type === 'action' && path === 'settings' && isSettingsOpen);
          return (
            <button
              key={path}
              className={`bottom-nav-item ${isActive ? 'active' : ''} ${tutorialClass || ''}`}
              onClick={() => handleNavClick(item)}
              aria-label={label}
              title={label}
              aria-current={isActive ? 'page' : undefined}
            >
              <span className="bottom-nav-icon-wrap">
                <Icon />
                {path === '/profile' && isAuthenticated && (
                  <span className="bottom-nav-sync-dot" aria-hidden="true" />
                )}
              </span>
              <span className="bottom-nav-label">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};

export default BottomNavigationBar;
