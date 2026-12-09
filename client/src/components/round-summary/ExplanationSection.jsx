import React from 'react';
import { SOURCE_PROVIDER_LABELS } from './roundSummaryUtils';

const CoachIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" />
    <path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" />
  </svg>
);

const KeyDiffIcon = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
    <path d="M11 8v6" />
    <path d="M8 11h6" />
  </svg>
);

const ConfusionIcon = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m16 3 4 4-4 4" />
    <path d="M20 7H4" />
    <path d="m8 21-4-4 4-4" />
    <path d="M4 17h16" />
  </svg>
);

const EyeCueIcon = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

const SoundCueIcon = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M11 5 6 9H2v6h4l5 4V5Z" />
    <path d="M15.5 8.5a5 5 0 0 1 0 7" />
    <path d="M18.5 5.5a9 9 0 0 1 0 13" />
  </svg>
);

const ThumbUpIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7 10v12" />
    <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
  </svg>
);

const ThumbDownIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M17 14V2" />
    <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z" />
  </svg>
);

const ChevronIcon = ({ expanded }) => (
  <svg
    viewBox="0 0 24 24"
    width="14"
    height="14"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={`explanation-chevron ${expanded ? 'is-expanded' : ''}`}
    aria-hidden="true"
  >
    <path d="m6 9 6 6 6-6" />
  </svg>
);

const ExplanationSection = ({
  t,
  briefLoading,
  briefData,
  briefConfidence,
  confidenceLabel,
  mediaType = 'photo',
  feedbackVote = null,
  onFeedbackVote = null,
  visibleSources,
  visibleSourceKindSummary,
  sourceProviders,
  sourcesExpanded,
  onToggleSources,
  sourceCoverageById,
}) => {
  const isFallback = briefConfidence === 'fallback';
  const showFeedbackBar =
    Boolean(briefData) && !briefLoading && !isFallback && typeof onFeedbackVote === 'function';
  const hasSources = Array.isArray(visibleSources) && visibleSources.length > 0;
  const nextCueTitle =
    mediaType === 'sound'
      ? t('summary.brief_next_listen_for_title', {}, 'À écouter')
      : t('summary.brief_next_look_for_title', {}, 'À regarder');
  const sourceCountLabel = t(
    'summary.sources_count_button',
    { count: visibleSources.length },
    `Sources (${visibleSources.length})`
  );

  const renderSourceKind = (kind) =>
    t(`summary.source_kind_${kind}`, {}, kind || t('summary.source_kind_description', {}, 'Description'));

  const showFallbackNotice =
    isFallback &&
    briefData?.displayText &&
    briefData.displayText.trim() !== (briefData.keyDifference || '').trim();

  return (
    <div className="summary-card explanation-section">
      <div className="explanation-section__header">
        <div className="explanation-section__title-group">
          <span className="explanation-section__icon" aria-hidden="true">
            <CoachIcon />
          </span>
          <h3 className="explanation-section__headline">
            {t('summary.explanation_title', {}, 'Coach naturaliste')}
          </h3>
        </div>
        <div className="explanation-section__badges">
          {mediaType === 'sound' && (
            <span className="summary-context-badge summary-context-badge--sound">
              <SoundCueIcon />
              <span>{t('summary.media_sound_badge', {}, 'Audio')}</span>
            </span>
          )}
          {isFallback && !briefLoading && (
            <span className="summary-confidence-badge summary-confidence-badge--fallback">
              {confidenceLabel}
            </span>
          )}
        </div>
      </div>

      <div className="explanation-content">
        {briefLoading && !briefData ? (
          <div className="explanation-brief-loading" aria-live="polite">
            <div className="explanation-skeleton-grid">
              <div className="explanation-skeleton-card"></div>
              <div className="explanation-skeleton-card"></div>
              <div className="explanation-skeleton-card"></div>
            </div>
          </div>
        ) : (
          <>
            {briefData && (
              <section className="explanation-brief" aria-live="polite">
                {showFallbackNotice && (
                  <p className="explanation-section__fallback-note">{briefData.displayText}</p>
                )}
                <div className="explanation-brief-grid">
                  <article className="explanation-brief-card explanation-brief-card--primary">
                    <h4 className="explanation-brief-card__title">
                      <span className="explanation-brief-card__icon" aria-hidden="true">
                        <KeyDiffIcon />
                      </span>
                      <span>{t('summary.brief_key_difference_title', {}, 'Ce qui distingue')}</span>
                    </h4>
                    <p className="explanation-brief-card__text">{briefData.keyDifference}</p>
                  </article>
                  <article className="explanation-brief-card">
                    <h4 className="explanation-brief-card__title">
                      <span className="explanation-brief-card__icon" aria-hidden="true">
                        <ConfusionIcon />
                      </span>
                      <span>{t('summary.brief_why_tempting_title', {}, 'Pourquoi la confusion')}</span>
                    </h4>
                    <p className="explanation-brief-card__text">{briefData.whyTempting}</p>
                  </article>
                  <article className="explanation-brief-card">
                    <h4 className="explanation-brief-card__title">
                      <span className="explanation-brief-card__icon" aria-hidden="true">
                        {mediaType === 'sound' ? <SoundCueIcon /> : <EyeCueIcon />}
                      </span>
                      <span>{nextCueTitle}</span>
                    </h4>
                    <p className="explanation-brief-card__text">{briefData.nextLookFor}</p>
                  </article>
                </div>

                {(showFeedbackBar || hasSources) && (
                  <div className="explanation-footer-row">
                    {showFeedbackBar ? (
                      <div
                        className="explanation-feedback-actions"
                        role="group"
                        aria-label={t('summary.feedback_prompt', {}, 'Ce conseil t’a aidé ?')}
                      >
                        <span className="explanation-feedback-label">
                          {feedbackVote
                            ? t('summary.feedback_thanks', {}, 'Merci pour ton retour !')
                            : t('summary.feedback_prompt', {}, 'Ce conseil t’a aidé ?')}
                        </span>
                        <div className="explanation-feedback-buttons">
                          <button
                            type="button"
                            className={`explanation-feedback-btn ${feedbackVote === 'up' ? 'is-active' : ''}`}
                            onClick={() => onFeedbackVote('up')}
                            disabled={Boolean(feedbackVote)}
                            aria-pressed={feedbackVote === 'up'}
                            aria-label={t('summary.feedback_up', {}, 'Conseil utile')}
                            title={t('summary.feedback_up', {}, 'Conseil utile')}
                          >
                            <ThumbUpIcon />
                          </button>
                          <button
                            type="button"
                            className={`explanation-feedback-btn ${feedbackVote === 'down' ? 'is-active' : ''}`}
                            onClick={() => onFeedbackVote('down')}
                            disabled={Boolean(feedbackVote)}
                            aria-pressed={feedbackVote === 'down'}
                            aria-label={t('summary.feedback_down', {}, 'Conseil peu clair')}
                            title={t('summary.feedback_down', {}, 'Conseil peu clair')}
                          >
                            <ThumbDownIcon />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <span />
                    )}

                    {hasSources && (
                      <button
                        type="button"
                        className="explanation-sources-toggle"
                        onClick={onToggleSources}
                        aria-expanded={sourcesExpanded}
                      >
                        <span>{sourceCountLabel}</span>
                        <ChevronIcon expanded={sourcesExpanded} />
                      </button>
                    )}
                  </div>
                )}
              </section>
            )}

            {hasSources && sourcesExpanded && (
              <section className="explanation-sources-panel">
                <p className="explanation-sources-panel__meta">
                  {[visibleSourceKindSummary, sourceProviders.join(' · ')].filter(Boolean).join(' · ')}
                </p>
                <div className="explanation-sources-list">
                  {visibleSources.map((source) => (
                    <article key={source.id} className="explanation-source-card">
                      <div className="explanation-source-card__header">
                        <div>
                          <h5 className="explanation-source-card__title">{source.label}</h5>
                          <p className="explanation-source-card__provider">
                            {SOURCE_PROVIDER_LABELS[source.provider] || source.provider || SOURCE_PROVIDER_LABELS.unknown}
                          </p>
                        </div>
                        <span className="explanation-source-card__kind">
                          {renderSourceKind(source.kind)}
                        </span>
                      </div>
                      {source.snippet && (
                        <p className="explanation-source-card__snippet">{source.snippet}</p>
                      )}
                      <div className="explanation-source-card__footer">
                        {sourceCoverageById.get(source.id)?.length > 0 && (
                          <p className="explanation-source-card__coverage">
                            {sourceCoverageById.get(source.id).join(' · ')}
                          </p>
                        )}
                        {source.url && (
                          <a
                            href={source.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="explanation-source-card__link"
                          >
                            {t('common.view', {}, 'Voir →')}
                          </a>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default ExplanationSection;
