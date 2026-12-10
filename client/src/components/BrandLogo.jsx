import React from 'react';

/**
 * Faithful vector emblem + crisp bi-theme wordmark for iNaturaQuizz.
 * Works natively on both Dark Forest and Light Field Notebook backgrounds with 0 image requests.
 */
function BrandLogo({ compact = false, className = '' }) {
  return (
    <span className={`brand-logo ${compact ? 'brand-logo--compact' : ''} ${className}`.trim()}>
      <svg
        className="brand-logo__emblem"
        viewBox="0 0 64 64"
        width="36"
        height="36"
        aria-hidden="true"
        focusable="false"
      >
        {/* Magnifying glass handle */}
        <path
          d="M45.5 45.5L57 57"
          stroke="var(--brand-rim)"
          strokeWidth="5.2"
          strokeLinecap="round"
        />
        {/* Deep forest inner lens */}
        <circle
          cx="29"
          cy="29"
          r="21.5"
          fill="#26391d"
          stroke="var(--brand-rim)"
          strokeWidth="4.2"
        />
        {/* Botanical leaf (left) */}
        <path
          d="M19.5 41.5c-4.5-6.2-4.8-15.4 0.5-22.2 4.8 4.4 6.5 13 2.7 20.8l-1.5 2.4-1.7-1z"
          fill="#6d8642"
        />
        <path
          d="M20 22.8c1.1 5.8 1.2 12.2 0.2 18.2"
          stroke="#26391d"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        {/* Golden songbird (top-right) */}
        <path
          d="M27.2 19.6c1.5-2.6 4.7-3.8 7.5-2.7 2.2 0.9 3.6 3.1 4.2 5.4l4.5 5.2c0.6 0.7 0.2 1.7-0.7 1.5l-4.5-1.1c-1.8 1.4-4.4 2.1-6.9 1.6-2.8-0.6-5-3-4.9-5.9l-2.8-0.9 2.9-1.9 0.7-1.2z"
          fill="#d9a14a"
        />
        <circle cx="31.3" cy="20.1" r="1.25" fill="#1e2a17" />
        {/* Woodland mushroom (bottom-right) */}
        <path
          d="M32.5 36.2c0.5-4.3 4.2-7.1 8.4-6.7 3.7 0.4 6.7 3.2 6.8 6.8l-15.2-0.1z"
          fill="#5b7236"
        />
        <path
          d="M38.2 36l-1.2 6.8c-0.1 0.8 0.5 1.5 1.3 1.5h3.5c0.8 0 1.4-0.7 1.3-1.5L42 36h-3.8z"
          fill="#4a5f2c"
        />
      </svg>

      {!compact && (
        <span className="brand-logo__wordmark" aria-label="iNaturaQuizz">
          <span aria-hidden="true">
            inaturaqu
            <span className="brand-logo__dot-i">ı</span>
            zz
          </span>
        </span>
      )}
    </span>
  );
}

export default BrandLogo;
