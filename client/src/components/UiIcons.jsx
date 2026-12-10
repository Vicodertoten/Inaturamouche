import React from 'react';

const baseProps = (className = '', size = '1em') => ({
  viewBox: '0 0 24 24',
  width: size,
  height: size,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: '1.85',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  className: `ui-icon ${className}`.trim(),
  'aria-hidden': 'true',
  focusable: 'false',
});

export const FlameIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M12 22c4.2 0 7-2.9 7-7 0-3.4-2.1-6.2-4-8.5-.4 1.8-1.5 2.9-2.8 3.2.5-2.8-.4-5.7-2.7-7.7-.1 2.9-2 4.9-3.3 7.2A7.5 7.5 0 0 0 5 15c0 4.1 2.8 7 7 7Z" />
  </svg>
);

export const HeartIcon = ({ className = '', size = '1em', filled = true }) => (
  <svg {...baseProps(className, size)}>
    <path
      d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"
      fill={filled ? 'currentColor' : 'none'}
    />
  </svg>
);

export const ShieldIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
  </svg>
);

export const FlagIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
    <line x1="4" y1="22" x2="4" y2="15" />
  </svg>
);

export const SparklesIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M12 3 13.8 8.2 19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z" />
    <path d="M5 3v4" />
    <path d="M19 17v4" />
    <path d="M3 5h4" />
    <path d="M17 19h4" />
  </svg>
);

export const TrophyIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
    <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
    <path d="M4 22h16" />
    <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
    <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
    <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
  </svg>
);

export const SwordsIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5" />
    <line x1="13" y1="19" x2="19" y2="13" />
    <line x1="16" y1="16" x2="20" y2="20" />
    <line x1="19" y1="21" x2="21" y2="19" />
    <polyline points="14.5 6.5 18 3 21 3 21 6 17.5 9.5" />
    <line x1="5" y1="14" x2="9" y2="18" />
    <line x1="7" y1="17" x2="4" y2="20" />
    <line x1="3" y1="19" x2="5" y2="21" />
  </svg>
);

export const TargetIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="5" />
    <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
  </svg>
);

export const HelpCircleIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <circle cx="12" cy="12" r="10" />
    <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </svg>
);

export const BarChartIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <line x1="18" y1="20" x2="18" y2="10" />
    <line x1="12" y1="20" x2="12" y2="4" />
    <line x1="6" y1="20" x2="6" y2="14" />
    <line x1="3" y1="20" x2="21" y2="20" />
  </svg>
);

export const BookOpenIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
    <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
  </svg>
);

export const EditPencilIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
    <path d="m15 5 4 4" />
  </svg>
);

export const LockIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </svg>
);

export const UserIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
    <circle cx="12" cy="7" r="4" />
  </svg>
);

export const FrameIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <rect x="3" y="3" width="18" height="18" rx="3" />
    <rect x="7" y="7" width="10" height="10" rx="1.5" />
  </svg>
);

export const TagIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" />
    <circle cx="7.5" cy="7.5" r="1" fill="currentColor" stroke="none" />
  </svg>
);

export const CameraIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
    <circle cx="12" cy="13" r="3" />
  </svg>
);

export const LinkIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
  </svg>
);

export const DownloadIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

export const PackageIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="m7.5 4.27 9 5.15" />
    <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
    <path d="m3.3 7 8.7 5 8.7-5" />
    <path d="M12 22V12" />
  </svg>
);

export const MapPinIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
    <circle cx="12" cy="10" r="3" />
  </svg>
);

export const CalendarIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </svg>
);

export const MicroscopeIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M6 18h8" />
    <path d="M3 22h18" />
    <path d="M14 22a7 7 0 1 0 0-14h-1" />
    <path d="M9 14h2" />
    <path d="M9 12a2 2 0 0 1-2-2V6h6v4a2 2 0 0 1-2 2Z" />
    <path d="M12 6V3a1 1 0 0 0-1-1H9a1 1 0 0 0-1 1v3" />
  </svg>
);

export const BanIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <circle cx="12" cy="12" r="9" />
    <path d="m4.9 4.9 14.2 14.2" />
  </svg>
);

export const LightbulbIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
    <path d="M9 18h6" />
    <path d="M10 22h4" />
  </svg>
);

export const BrainIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 4.44-1.54" />
    <path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-4.44-1.54" />
  </svg>
);

export const RocketIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" />
    <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" />
    <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0" />
    <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
  </svg>
);

export const PaletteIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
    <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
    <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
    <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
    <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.5-.75 1.5-1.5 0-.39-.15-.74-.39-1.01-.23-.26-.38-.61-.38-.99 0-.83.67-1.5 1.5-1.5H16c3.31 0 6-2.69 6-6 0-4.96-4.49-9-10-9z" />
  </svg>
);

export const BugIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="m8 2 1.88 1.88" />
    <path d="M14.12 3.88 16 2" />
    <path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1" />
    <path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6" />
    <path d="M12 20v-9" />
    <path d="M6.53 9C4.6 8.8 3 7.1 3 5" />
    <path d="M6 13H2" />
    <path d="M3 21c0-2.1 1.7-3.9 3.8-4" />
    <path d="M20.97 5c0 2.1-1.6 3.8-3.5 4" />
    <path d="M22 13h-4" />
    <path d="M17.2 17c2.1.1 3.8 1.9 3.8 4" />
  </svg>
);

export const AlertTriangleIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </svg>
);

export const CheckCircleIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <circle cx="12" cy="12" r="9.5" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);

export const XCircleIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <circle cx="12" cy="12" r="9.5" />
    <path d="m15 9-6 6" />
    <path d="m9 9 6 6" />
  </svg>
);

export const TrendingUpIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <polyline points="22 7 13.5 15.5 8.5 10.5 2 17" />
    <polyline points="16 7 22 7 22 13" />
  </svg>
);

export const ZapIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  </svg>
);

export const GamepadIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <rect x="2" y="6" width="20" height="12" rx="4" />
    <path d="M6 12h4" />
    <path d="M8 10v4" />
    <circle cx="15.5" cy="11" r="1" fill="currentColor" stroke="none" />
    <circle cx="17.5" cy="13" r="1" fill="currentColor" stroke="none" />
  </svg>
);

export const AwardIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <circle cx="12" cy="8" r="6" />
    <path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11" />
  </svg>
);

export const LeafMarkIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" />
    <path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" />
  </svg>
);

export const ButterflyIcon = ({ className = '', size = '1em' }) => (
  <svg {...baseProps(className, size)}>
    <path d="M12 10c-2-4-6-6-8-4s-1 6 2 8c-2 2-1 5 1 5s4-2 5-5c1 3 3 5 5 5s3-3 1-5c3-2 4-6 2-8s-6 0-8 4Z" />
    <line x1="12" y1="7" x2="12" y2="19" />
  </svg>
);

/**
 * Vector medal / stage badge for species mastery levels (1=bronze, 2=silver, 3=gold, 4=diamond).
 */
export const MasteryBadgeIcon = ({ level = 1, size = '1em', className = '' }) => {
  if (level >= 4) {
    return (
      <svg {...baseProps(`mastery-icon mastery-icon--diamond ${className}`, size)}>
        <path d="M6 3h12l4 6-10 12L2 9Z" fill="var(--mastery-4-start, #93e4fb)" fillOpacity="0.32" stroke="var(--mastery-4-start, #93e4fb)" />
        <path d="M2 9h20" stroke="var(--mastery-4-start, #93e4fb)" />
        <path d="m12 21-4-12 4-6 4 6-4 12Z" stroke="var(--mastery-4-start, #93e4fb)" />
      </svg>
    );
  }
  const strokeVar =
    level === 3
      ? 'var(--mastery-3-start, #ffd700)'
      : level === 2
        ? 'var(--mastery-2-start, #c0c0c0)'
        : 'var(--mastery-1-start, #cd7f32)';
  return (
    <svg {...baseProps(`mastery-icon mastery-icon--${level} ${className}`, size)}>
      <circle cx="12" cy="9" r="6" fill={strokeVar} fillOpacity="0.28" stroke={strokeVar} />
      <path d="M9 14.5 7.5 22l4.5-2.5L16.5 22 15 14.5" stroke={strokeVar} />
      <circle cx="12" cy="9" r="2.2" fill={strokeVar} stroke="none" />
    </svg>
  );
};

/**
 * Crisp vector SVG badge for any achievement by ID / category (replaces raw emoji icons).
 */
export const AchievementBadgeIcon = ({ id = '', category = '', size = '1.6em', className = '' }) => {
  const key = String(id).toUpperCase();
  if (key.includes('STREAK') || key.includes('FLAME')) return <FlameIcon size={size} className={className} />;
  if (key.includes('RARITY') || key.includes('LEGEND')) return <SparklesIcon size={size} className={className} />;
  if (key.includes('DAILY') || key.includes('HABIT') || key.includes('REVIEW') || category === 'HABIT') {
    return <CalendarIcon size={size} className={className} />;
  }
  if (key.includes('TAX') || key.includes('BIRD') || key.includes('PLANT') || key.includes('FUNGI') || key.includes('INSECT') || category === 'TAXONOMY') {
    return <MicroscopeIcon size={size} className={className} />;
  }
  if (key.includes('COLL') || key.includes('PACK') || key.includes('GLOBE') || category === 'COLLECTION') {
    return <BookOpenIcon size={size} className={className} />;
  }
  if (key.includes('MASTER') || key.includes('PROFESSOR')) {
    return <AwardIcon size={size} className={className} />;
  }
  if (key.includes('ACCURACY') || key.includes('HARD')) {
    return <TargetIcon size={size} className={className} />;
  }
  return <TrophyIcon size={size} className={className} />;
};
