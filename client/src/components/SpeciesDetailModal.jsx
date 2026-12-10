import React, { useState, useEffect, useRef } from 'react';
import CollectionService, { MASTERY_NAMES } from '../services/CollectionService';
import './SpeciesDetailModal.css';
import { useLanguage } from '../context/LanguageContext.jsx';
import { getTaxonDetails } from '../services/api';
import { toSafeHttpUrl } from '../utils/mediaUtils';
import { buildResponsiveSrcSet, getTaxonResponsiveImageUrls, isR2MediaUrl } from '../utils/imageUtils';
import { getRarityInfoForTaxon, RARITY_TIERS } from '../utils/rarityUtils';
import { debugError, debugWarn } from '../utils/logger';

const MasteryBadge = ({ level }) => {
  if (level === 0) return null;
  return (
    <div className={`mastery-badge mastery-${level}`}>
      {MASTERY_NAMES[level]}
    </div>
  );
};

const fetchWikipediaSummary = async (scientificName, language = 'en') => {
  try {
    const lang = language || 'en';
    const url = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(scientificName)}`;
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Wikipedia API request failed');
    const data = await response.json();
    return data.extract;
  } catch (error) {
    debugWarn('Failed to fetch from Wikipedia:', error);
    return null;
  }
};

export default function SpeciesDetailModal({ taxonId, onClose }) {
  const { t, formatDate, language } = useLanguage();
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [activeTab, setActiveTab] = useState('stats');
  const [description, setDescription] = useState(t('common.loading'));
  const [similarSpecies, setSimilarSpecies] = useState([]);
  const [loadingSimilar, setLoadingSimilar] = useState(false);

  const closeButtonRef = useRef(null);
  const previousFocusRef = useRef(null);

  // Body scroll lock + Escape key + focus restore
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    previousFocusRef.current = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    requestAnimationFrame(() => {
      closeButtonRef.current?.focus();
    });

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocusRef.current?.focus?.();
    };
  }, [onClose]);

  // Local-first load: render Dexie data immediately, enrich silently in background
  useEffect(() => {
    let isMounted = true;
    const load = async () => {
      if (!taxonId) {
        setError('No taxon ID provided');
        setLoading(false);
        return;
      }
      try {
        const result = await CollectionService.getSpeciesDetail(taxonId);
        if (!isMounted) return;

        if (!result || !result.taxon) {
          setError('Species not found');
          setLoading(false);
          return;
        }

        // 1. Show local Dexie record immediately (0ms network wait)
        setDetail({
          ...result,
          taxon: result.taxon,
          ancestors: result.ancestors || [],
        });
        setLoading(false);

        // 2. Load similar species & description in parallel with silent localization refresh
        setLoadingSimilar(true);
        const similarPromise = CollectionService.getSimilarSpecies(taxonId, result.ancestors)
          .then((similar) => {
            if (isMounted) setSimilarSpecies(similar);
          })
          .catch((err) => debugWarn('Failed to load similar species:', err))
          .finally(() => {
            if (isMounted) setLoadingSimilar(false);
          });

        const localizedPromise = getTaxonDetails(taxonId, language, { silent: true })
          .then((localizedTaxon) => {
            if (!isMounted || !localizedTaxon) return result.taxon;
            const mergedTaxon = {
              ...result.taxon,
              ...localizedTaxon,
              default_photo: localizedTaxon.default_photo || result.taxon.default_photo,
              description: localizedTaxon.description || result.taxon.description,
            };
            const mergedAncestors = localizedTaxon.ancestors?.length
              ? localizedTaxon.ancestors
              : result.ancestors || [];
            setDetail((prev) =>
              prev ? { ...prev, taxon: mergedTaxon, ancestors: mergedAncestors } : prev
            );
            return mergedTaxon;
          })
          .catch((err) => {
            debugWarn('Failed to fetch localized taxon details:', err);
            return result.taxon;
          });

        const resolvedTaxon = await localizedPromise;
        if (!isMounted) return;

        if (resolvedTaxon?.description) {
          setDescription(resolvedTaxon.description);
        } else {
          setDescription(t('common.loading'));
          const summary = await fetchWikipediaSummary(resolvedTaxon?.name || result.taxon.name, language);
          if (isMounted) {
            if (summary) {
              setDescription(summary);
              CollectionService.updateTaxonDescription(taxonId, summary);
            } else {
              setDescription(t('species.no_description'));
            }
          }
        }

        await similarPromise;
      } catch (err) {
        debugError('Failed to load species detail:', err);
        if (isMounted) {
          setError(err.message);
          setLoading(false);
        }
      }
    };
    void load();
    return () => {
      isMounted = false;
    };
  }, [taxonId, t, language]);

  const closeLabel = t('common.close', {}, 'Fermer');

  if (loading) {
    return (
      <div className="species-modal-overlay" onClick={onClose}>
        <div
          className="species-modal-content"
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-label={t('common.loading')}
        >
          <button
            ref={closeButtonRef}
            type="button"
            className="species-modal-close-button"
            onClick={onClose}
            aria-label={closeLabel}
          >
            &times;
          </button>
          <div className="species-modal-body species-modal-body--state">
            <p>{t('common.loading')}</p>
          </div>
        </div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="species-modal-overlay" onClick={onClose}>
        <div
          className="species-modal-content"
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-label={t('errors.title')}
        >
          <button
            ref={closeButtonRef}
            type="button"
            className="species-modal-close-button"
            onClick={onClose}
            aria-label={closeLabel}
          >
            &times;
          </button>
          <div className="species-modal-body species-modal-body--state">
            <p className="error-message">{t('errors.title')}: {error || t('errors.generic')}</p>
          </div>
        </div>
      </div>
    );
  }

  const { taxon, stats } = detail;
  const masteryLevel = stats?.masteryLevel || 0;
  const seenCount = stats?.seenCount || 0;
  const correctCount = stats?.correctCount || 0;
  const accuracy = seenCount > 0 ? Math.round((correctCount / seenCount) * 100) : 0;
  const streak = stats?.streak || 0;
  const firstSeenAt = stats?.firstSeenAt ? formatDate(stats.firstSeenAt) : '—';
  const lastSeenAt = stats?.lastSeenAt ? formatDate(stats.lastSeenAt) : '—';
  const safeTaxonInaturalistUrl = toSafeHttpUrl(`https://www.inaturalist.org/taxa/${taxon.id}`);
  const safeTaxonWikipediaUrl = toSafeHttpUrl(
    taxon.wikipedia_url || `https://${language || 'en'}.wikipedia.org/wiki/${encodeURIComponent(taxon.name)}`
  );

  const headerImageUrls = getTaxonResponsiveImageUrls(taxon);
  const headerImage = headerImageUrls.large || headerImageUrls.medium || headerImageUrls.small || '';
  const headerSrcSet = buildResponsiveSrcSet(headerImageUrls, true);
  const rarityInfo = getRarityInfoForTaxon(taxon);
  const showRarityPill = rarityInfo && rarityInfo.tier !== RARITY_TIERS.UNKNOWN;
  const conservationInfo = rarityInfo?.conservation;
  const showIucnPill = conservationInfo && ['CR', 'EN', 'VU', 'NT'].includes(conservationInfo.code);

  return (
    <div className="species-modal-overlay" onClick={onClose}>
      <div
        className="species-modal-content"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="species-modal-heading"
      >
        <button
          ref={closeButtonRef}
          type="button"
          className="species-modal-close-button"
          onClick={onClose}
          aria-label={closeLabel}
        >
          &times;
        </button>

        <header className="species-modal-header">
          {headerImage && (
            <img
              src={headerImage}
              srcSet={headerSrcSet || undefined}
              sizes="(max-width: 768px) 100vw, 720px"
              alt={taxon.name}
              className="species-modal-header-image"
              crossOrigin={isR2MediaUrl(headerImage) ? 'anonymous' : undefined}
              decoding="async"
            />
          )}
          <div className="species-modal-header-overlay">
            <div className="species-modal-title">
              <h2 id="species-modal-heading" className="common-name">
                {taxon.preferred_common_name || taxon.name}
              </h2>
              <p className="scientific-name">{taxon.name}</p>
              {(showRarityPill || showIucnPill) && (
                <div className="species-status-pills species-status-pills--on-media">
                  {showRarityPill && (
                    <span
                      className={`rarity-pill rarity-pill--${rarityInfo.tier}`}
                      title={
                        rarityInfo.observationsCount
                          ? t(
                              'rarity.observations_count',
                              { count: rarityInfo.observationsCount.toLocaleString() },
                              `${rarityInfo.observationsCount.toLocaleString()} obs. iNaturalist`
                            )
                          : t(`rarity.${rarityInfo.tier}`, {}, rarityInfo.label)
                      }
                    >
                      {t(`rarity.${rarityInfo.tier}`, {}, rarityInfo.label)}
                      {rarityInfo.observationsCount
                        ? ` · ${rarityInfo.observationsCount.toLocaleString()}`
                        : ''}
                    </span>
                  )}
                  {showIucnPill && (
                    <span
                      className={`iucn-pill iucn-pill--${conservationInfo.code.toLowerCase()}`}
                      title={`${t('rarity.iucn.label', {}, 'Statut IUCN')} : ${t(conservationInfo.i18nKey, {}, conservationInfo.code)}`}
                    >
                      {conservationInfo.code} · {t(conservationInfo.i18nKey, {}, conservationInfo.code)}
                    </span>
                  )}
                </div>
              )}
            </div>
            <MasteryBadge level={masteryLevel} />
          </div>
        </header>

        <div className="species-modal-body">
          <div className="species-tabs" role="tablist" aria-label={taxon.preferred_common_name || taxon.name}>
            <button
              type="button"
              role="tab"
              id="species-tab-stats"
              aria-selected={activeTab === 'stats'}
              aria-controls="species-panel-stats"
              className={`species-tab-button ${activeTab === 'stats' ? 'active' : ''}`}
              onClick={() => setActiveTab('stats')}
            >
              {t('species.tabs.stats')}
            </button>
            <button
              type="button"
              role="tab"
              id="species-tab-encyclopedia"
              aria-selected={activeTab === 'encyclopedia'}
              aria-controls="species-panel-encyclopedia"
              className={`species-tab-button ${activeTab === 'encyclopedia' ? 'active' : ''}`}
              onClick={() => setActiveTab('encyclopedia')}
            >
              {t('species.tabs.encyclopedia')}
            </button>
            <button
              type="button"
              role="tab"
              id="species-tab-taxonomy"
              aria-selected={activeTab === 'taxonomy'}
              aria-controls="species-panel-taxonomy"
              className={`species-tab-button ${activeTab === 'taxonomy' ? 'active' : ''}`}
              onClick={() => setActiveTab('taxonomy')}
            >
              {t('species.tabs.taxonomy')}
            </button>
          </div>

          {activeTab === 'stats' && stats && (
            <div
              id="species-panel-stats"
              role="tabpanel"
              aria-labelledby="species-tab-stats"
              className="species-tab-content"
            >
              <div className="stat-grid">
                <div className="stat-item">
                  <div className="label">{t('species.stats.first_encounter')}</div>
                  <div className="value">{firstSeenAt}</div>
                </div>
                <div className="stat-item">
                  <div className="label">{t('species.stats.last_seen')}</div>
                  <div className="value">{lastSeenAt}</div>
                </div>
                <div className="stat-item">
                  <div className="label">{t('species.stats.times_seen')}</div>
                  <div className="value">{seenCount}</div>
                </div>
                <div className="stat-item">
                  <div className="label">{t('species.stats.correct_ids')}</div>
                  <div className="value">{correctCount}</div>
                </div>
                <div className="stat-item">
                  <div className="label">{t('species.stats.accuracy')}</div>
                  <div className="value">{accuracy}%</div>
                </div>
                <div className="stat-item">
                  <div className="label">{t('species.stats.current_streak')}</div>
                  <div className="value">{streak}</div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'encyclopedia' && (
            <div
              id="species-panel-encyclopedia"
              role="tabpanel"
              aria-labelledby="species-tab-encyclopedia"
              className="species-tab-content"
            >
              <div className="encyclopedia-content">
                <p>{description}</p>
              </div>
              <div className="encyclopedia-links">
                {safeTaxonInaturalistUrl && (
                  <a
                    href={safeTaxonInaturalistUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('summary.links.inaturalist')}
                  </a>
                )}
                {safeTaxonWikipediaUrl && (
                  <a
                    href={safeTaxonWikipediaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('summary.links.wikipedia')}
                  </a>
                )}
              </div>
            </div>
          )}

          {activeTab === 'taxonomy' && (
            <div
              id="species-panel-taxonomy"
              role="tabpanel"
              aria-labelledby="species-tab-taxonomy"
              className="species-tab-content"
            >
              <div className="similar-species-content">
                {loadingSimilar ? (
                  <p className="loading-text">{t('species.similar.finding')}</p>
                ) : similarSpecies && similarSpecies.length > 0 ? (
                  <div className="similar-species-grid">
                    {similarSpecies.map((species) => {
                      const safeSimilarInatUrl = toSafeHttpUrl(`https://www.inaturalist.org/taxa/${species.id}`);
                      const speciesImageUrls = getTaxonResponsiveImageUrls(species);
                      const speciesImage = speciesImageUrls.medium || speciesImageUrls.small || '';
                      const speciesSrcSet = buildResponsiveSrcSet(speciesImageUrls, false);
                      return (
                        <div key={species.id} className="similar-species-card">
                          {speciesImage && (
                            <img
                              src={speciesImage}
                              srcSet={speciesSrcSet || undefined}
                              sizes="(max-width: 768px) 45vw, 180px"
                              alt={species.name}
                              className="similar-species-image"
                              crossOrigin={isR2MediaUrl(speciesImage) ? 'anonymous' : undefined}
                              loading="lazy"
                              decoding="async"
                            />
                          )}
                          <div className="similar-species-info">
                            <p className="similar-common-name">
                              {species.preferred_common_name || species.name}
                            </p>
                            <p className="similar-scientific-name">{species.name}</p>
                          </div>
                          {safeSimilarInatUrl && (
                            <a
                              href={safeSimilarInatUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="similar-species-link"
                            >
                              {t('common.view')}
                            </a>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="no-similar-text">{t('species.similar.none')}</p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
