import React, { useEffect, useMemo, useState } from 'react';
import { MASTERY_LEVELS } from '../services/CollectionService';
import { getRarityInfoForTaxon } from '../utils/rarityUtils';
import { useLanguage } from '../context/LanguageContext';
import { buildResponsiveSrcSet, getTaxonResponsiveImageUrls, isR2MediaUrl } from '../utils/imageUtils';
import './CollectionCard.css';

const CardLeafFallback = () => (
  <div className="card-image card-image--fallback" aria-hidden="true">
    <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" />
      <path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" />
    </svg>
  </div>
);

// Memoize the component to prevent re-renders in react-window
const CollectionCard = React.memo(({ taxon, collection, style }) => {
  const { t } = useLanguage();
  const masteryLevel = collection?.masteryLevel || MASTERY_LEVELS.NONE;
  const isUnseen = masteryLevel === MASTERY_LEVELS.NONE && (!collection || collection.seenCount === 0);

  // "Ghost" species: seen but never identified correctly
  const isGhost = collection?.seenCount > 0 && collection?.correctCount === 0;

  const cardClasses = [
    'collection-card',
    `mastery-${masteryLevel}`,
    isGhost ? 'ghost' : '',
    isUnseen ? 'unseen' : '',
  ].filter(Boolean).join(' ');

  const rarityInfo = getRarityInfoForTaxon(taxon);
  const conservationInfo = rarityInfo?.conservation;
  const showIucnCorner = Boolean(conservationInfo?.threatened);

  const imageUrls = useMemo(() => getTaxonResponsiveImageUrls(taxon), [taxon]);
  const initialSrc = imageUrls.medium || imageUrls.small || imageUrls.square || '';
  const [imgSrc, setImgSrc] = useState(initialSrc);
  const [imgFailed, setImgFailed] = useState(false);
  const srcSet = useMemo(() => buildResponsiveSrcSet(imageUrls, true), [imageUrls]);
  const sizes = '(max-width: 480px) 50vw, (max-width: 768px) 33vw, (max-width: 1200px) 20vw, 220px';

  useEffect(() => {
    setImgSrc(initialSrc);
    setImgFailed(false);
  }, [initialSrc]);

  const handleImageError = () => {
    if (imgSrc !== imageUrls.large && imageUrls.large) {
      setImgSrc(imageUrls.large);
      return;
    }
    if (imgSrc !== imageUrls.original && imageUrls.original) {
      setImgSrc(imageUrls.original);
      return;
    }
    setImgFailed(true);
  };

  // Use localized common name if available, otherwise fall back to English or scientific name
  const displayCommonName = taxon.local_preferred_common_name || taxon.preferred_common_name || taxon.name;

  return (
    <div className={cardClasses} style={style}>
      <div className="card-image-wrapper">
        {imgSrc && !imgFailed ? (
          <img
            src={imgSrc}
            srcSet={srcSet || undefined}
            sizes={srcSet ? sizes : undefined}
            alt={taxon.name}
            className="card-image"
            crossOrigin={isR2MediaUrl(imgSrc) ? 'anonymous' : undefined}
            loading="lazy"
            decoding="async"
            onError={handleImageError}
          />
        ) : (
          <CardLeafFallback />
        )}
        {rarityInfo?.tier && rarityInfo.tier !== 'unknown' && (
          <span
            className={`rarity-badge rarity-${rarityInfo.tier}`}
            title={`${t('rarity.' + rarityInfo.tier, {}, rarityInfo.label)}${rarityInfo.observationsCount ? ` • ${rarityInfo.observationsCount.toLocaleString()} obs.` : ''}`}
          >
            {t('rarity.' + rarityInfo.tier, {}, rarityInfo.label)}
          </span>
        )}
        {showIucnCorner && (
          <span
            className={`iucn-corner-badge iucn-corner-${conservationInfo.code.toLowerCase()}`}
            title={`${t('rarity.iucn.label', {}, 'Statut IUCN')} : ${t(conservationInfo.i18nKey, {}, conservationInfo.code)}`}
          >
            {conservationInfo.code}
          </span>
        )}
      </div>
      <div className="card-info">
        <p className="card-common-name">{displayCommonName}</p>
        {masteryLevel > MASTERY_LEVELS.BRONZE && (
          <p className="card-scientific-name">{taxon.name}</p>
        )}
      </div>
    </div>
  );
});

CollectionCard.displayName = 'CollectionCard';

export default CollectionCard;
