import React from 'react';
import { getSizedImageUrl } from '../../utils/imageUtils';

const supportsLazyLoading =
  typeof HTMLImageElement !== 'undefined' && 'loading' in HTMLImageElement.prototype;

const INaturalistLink = ({ href, label }) => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    className="external-link"
    aria-label={label}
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
  >
    <span className="external-link__icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" role="img" focusable="false" aria-hidden="true">
        <path d="M4 6h3l2.2 7.2L11.8 6h2.4l2.6 7.2L19 6h3l-4.1 12h-2.4L13 10.2 10.5 18H8.1L4 6z" />
      </svg>
    </span>
    <span className="external-link__text">{label}</span>
  </a>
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
}) => (
  <div className={cardClassName}>
    <h3 className="answer-card-title">{title}</h3>
    <div className="answer-card-body">
      {imageUrl && (
        <div className="answer-image-wrapper">
          <img
            src={getSizedImageUrl(imageUrl, 'medium')}
            srcSet={`${getSizedImageUrl(imageUrl, 'small')} 300w, ${getSizedImageUrl(imageUrl, 'medium')} 600w`}
            sizes="(max-width: 768px) 120px, 200px"
            alt={primaryName || secondaryName}
            className="answer-image"
            {...(supportsLazyLoading ? { loading: 'lazy' } : {})}
          />
        </div>
      )}
      <div className="answer-details">
        {primaryName && <p className="answer-name">{primaryName}</p>}
        {secondaryName && (
          <p className="answer-scientific-name">
            <em>{secondaryName}</em>
          </p>
        )}
        <div className="external-links-container modal-links">
          {inaturalistUrl && <INaturalistLink href={inaturalistUrl} label={inatLabel} />}
          {wikipediaUrl && <WikipediaLink href={wikipediaUrl} label={wikiLabel} />}
        </div>
      </div>
    </div>
  </div>
);

export default SpeciesAnswerCard;
