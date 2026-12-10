import React from 'react';
import PropTypes from 'prop-types';
import { useLanguage } from '../context/LanguageContext.jsx';
import { TrophyIcon } from './UiIcons';
import './LevelUpNotification.css';

/**
 * Notification de level up qui apparaît en haut de l'écran
 * @param {number} oldLevel - Ancien niveau
 * @param {number} newLevel - Nouveau niveau
 * @param {Function} onClose - Callback de fermeture
 */
const LevelUpNotification = ({ oldLevel, newLevel, onClose }) => {
  const { t } = useLanguage();
  const titleText = t('level_up.title', {}, 'Niveau supérieur !');
  const levelsText = t(
    'level_up.levels',
    { oldLevel, newLevel },
    `Niveau ${oldLevel} → ${newLevel}`
  );

  const handleKeyDown = (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onClose?.();
    }
  };

  return (
    <div
      className="level-up-notification"
      onClick={onClose}
      onKeyDown={handleKeyDown}
      role="button"
      tabIndex={0}
      aria-label={`${titleText} ${levelsText}`}
    >
      <div className="level-up-content">
        <div className="level-up-icon" aria-hidden="true">
          <TrophyIcon size="1em" />
        </div>
        <div className="level-up-text">
          <div className="level-up-title">{titleText}</div>
          <div className="level-up-levels">{levelsText}</div>
        </div>
      </div>
      <div className="level-up-sparkles">
        {Array.from({ length: 8 }).map((_, i) => (
          <span key={i} className="sparkle" style={{ '--delay': `${i * 0.1}s` }} />
        ))}
      </div>
    </div>
  );
};

LevelUpNotification.propTypes = {
  oldLevel: PropTypes.number.isRequired,
  newLevel: PropTypes.number.isRequired,
  onClose: PropTypes.func,
};

export default LevelUpNotification;
