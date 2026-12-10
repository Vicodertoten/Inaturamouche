import React, { useEffect, useState } from 'react';
import { getSizedImageUrl, isR2MediaUrl } from '../../utils/imageUtils';

const INaturalistLink = ({ href, label }) => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    className="external-link"
    aria-label={label}
    title={label}
  >
    <span className="external-link__icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" role="img" focusable="false" aria-hidden="true">
        <path d="M4 12c3.4-4.3 8.3-6.2 12.7-6.2 2.5 0 3.9 1.1 3.9 2.9 0 2.7-3.1 5.6-8.2 5.6H8.5L5.5 18v-4.2H4z" />
      </svg>
    </span>
    <span className="external-link__text">{label}</span>
  </a>
);

const WikipediaLink = ({ href, label }) => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    className="external-link"
    aria-label={label}
    title={label}
  >
    <span className="external-link__icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" role="img" focusable="false" aria-hidden="true">
        <path d="M4 6h3l2.2 7.2L11.8 6h2.4l2.6 7.2L19 6h3l-4.1 12h-2.4L13 10.2 10.5 18H8.1L4 6z" />
      </svg>
    </span>
    <span className="external-link__text">{label}</span>
  </a>
);

const FallbackLeafIcon = () => (
  <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" />
    <path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" />
  </svg>
);

export const SpeciesAnswerCard = ({
  cardClassName,
  title,
  imageUrl,
  primaryName,
  secondaryName,
  inaturalistUrl,
  wikipediaUrl,
  inatLabel,
  wikiLabel,
  statusPills = null,
}) => {
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgLoaded(false);
    setImgError(false);
  }, [imageUrl]);

  const mediumUrl = imageUrl ? getSizedImageUrl(imageUrl, 'medium') : null;
  const smallUrl = imageUrl ? getSizedImageUrl(imageUrl, 'small') : null;
  const r2Source = mediumUrl ? isR2MediaUrl(mediumUrl) : false;

  return (
    <div className={cardClassName}>
      <h3 className="answer-card-title">{title}</h3>
      <div className="answer-card-body">
        <div className="answer-image-wrapper">
          {mediumUrl && !imgError ? (
            <>
              {!imgLoaded && <div className="answer-image-skeleton" aria-hidden="true" />}
              <img
                src={mediumUrl}
                srcSet={
                  smallUrl && smallUrl !== mediumUrl
                    ? `${smallUrl} 300w, ${mediumUrl} 600w`
                    : undefined
                }
                sizes="(max-width: 768px) 120px, 200px"
                alt={primaryName || secondaryName || ''}
                className={`answer-image ${imgLoaded ? 'is-loaded' : 'is-loading'}`}
                decoding="async"
                {...(r2Source ? { crossOrigin: 'anonymous' } : {})}
                onLoad={() => setImgLoaded(true)}
                onError={() => setImgError(true)}
              />
            </>
          ) : (
            <div className="answer-image answer-image--fallback" aria-hidden="true">
              <FallbackLeafIcon />
            </div>
          )}
        </div>
        <div className="answer-details">
          {primaryName && <p className="answer-name">{primaryName}</p>}
          {secondaryName && (
            <p className="answer-scientific-name">
              <em>{secondaryName}</em>
            </p>
          )}
          {statusPills}
          <div className="external-links-container modal-links">
            {inaturalistUrl && <INaturalistLink href={inaturalistUrl} label={inatLabel} />}
            {wikipediaUrl && <WikipediaLink href={wikipediaUrl} label={wikiLabel} />}
          </div>
        </div>
      </div>
    </div>
  );
};

export default SpeciesAnswerCard;
