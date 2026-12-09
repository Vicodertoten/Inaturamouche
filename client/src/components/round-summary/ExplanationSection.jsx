import React from 'react';
import { SOURCE_PROVIDER_LABELS } from './roundSummaryUtils';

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
  const showFeedbackBar =
    Boolean(briefData) && !briefLoading && briefConfidence !== 'fallback' && typeof onFeedbackVote === 'function';
  const nextCueTitle =
    mediaType === 'sound'
      ? t('summary.brief_next_listen_for_title', {}, 'À écouter')
      : t('summary.brief_next_look_for_title', {}, 'À regarder');
  const sourceToggleLabel = sourcesExpanded
    ? t('summary.sources_toggle_hide', {}, 'Masquer les sources')
    : t('summary.sources_toggle_show', {}, 'Voir les sources');

  const renderSourceKind = (kind) =>
    t(`summary.source_kind_${kind}`, {}, kind || t('summary.source_kind_description', {}, 'Description'));

  return (
    <div className="summary-card explanation-section">
      <div className="explanation-section__header">
        <div>
          <p className="explanation-section__eyebrow">
            {t('summary.explanation_title', {}, 'Repère IA')}
          </p>
          <h3 className="explanation-section__headline">
            {t('summary.explanation_title', {}, 'Repère IA')}
          </h3>
        </div>
        <span className={`summary-confidence-badge summary-confidence-badge--${briefConfidence}`}>
          {confidenceLabel}
        </span>
      </div>

      <div className="explanation-content">
        {briefLoading && !briefData ? (
          <div className="explanation-brief-loading" aria-live="polite">
            <div className="explanation-skeleton-line explanation-skeleton-line--wide"></div>
            <div className="explanation-skeleton-line"></div>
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
                <p className="explanation-section__text">{briefData.displayText}</p>
                <div className="explanation-brief-grid">
                  <article className="explanation-brief-card">
                    <h4 className="explanation-brief-card__title">
                      {t('summary.brief_key_difference_title', {}, 'Ce qui distingue')}
                    </h4>
                    <p className="explanation-brief-card__text">{briefData.keyDifference}</p>
                  </article>
                  <article className="explanation-brief-card">
                    <h4 className="explanation-brief-card__title">
                      {t('summary.brief_why_tempting_title', {}, 'Pourquoi la confusion')}
                    </h4>
                    <p className="explanation-brief-card__text">{briefData.whyTempting}</p>
                  </article>
                  <article className="explanation-brief-card">
                    <h4 className="explanation-brief-card__title">{nextCueTitle}</h4>
                    <p className="explanation-brief-card__text">{briefData.nextLookFor}</p>
                  </article>
                </div>
                {showFeedbackBar && (
                  <div className="explanation-feedback-actions" role="group" aria-label={t('summary.feedback_prompt', {}, 'Ce conseil t’a aidé ?')}>
                    <span className="explanation-sources-panel__meta">
                      {feedbackVote
                        ? t('summary.feedback_thanks', {}, 'Merci pour ton retour !')
                        : t('summary.feedback_prompt', {}, 'Ce conseil t’a aidé ?')}
                    </span>
                    <button
                      type="button"
                      className={`explanation-feedback-btn ${feedbackVote === 'up' ? 'is-active' : ''}`}
                      onClick={() => onFeedbackVote('up')}
                      disabled={Boolean(feedbackVote)}
                      aria-pressed={feedbackVote === 'up'}
                      aria-label={t('summary.feedback_up', {}, 'Conseil utile')}
                    >
                      👍
                    </button>
                    <button
                      type="button"
                      className={`explanation-feedback-btn ${feedbackVote === 'down' ? 'is-active' : ''}`}
                      onClick={() => onFeedbackVote('down')}
                      disabled={Boolean(feedbackVote)}
                      aria-pressed={feedbackVote === 'down'}
                      aria-label={t('summary.feedback_down', {}, 'Conseil peu clair')}
                    >
                      👎
                    </button>
                  </div>
                )}
              </section>
            )}

            <section className="explanation-sources-panel">
              <div className="explanation-sources-panel__summary">
                <div className="explanation-sources-panel__copy">
                  <h4 className="explanation-sources-panel__title">
                    {t('summary.explanation_sources', {}, 'Sources utilisées')}
                  </h4>
                  <p className="explanation-sources-panel__meta">
                    {visibleSources.length > 0
                      ? [visibleSourceKindSummary, sourceProviders.join(' · ')].filter(Boolean).join(' · ')
                      : t('summary.sources_empty', {}, 'Aucune source détaillée disponible pour ce conseil.')}
                  </p>
                </div>
                <button
                  type="button"
                  className="explanation-sources-toggle"
                  onClick={onToggleSources}
                  disabled={visibleSources.length === 0}
                  aria-expanded={sourcesExpanded}
                >
                  {sourceToggleLabel}
                </button>
              </div>

              {sourcesExpanded && visibleSources.length > 0 && (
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
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
};

export default ExplanationSection;
