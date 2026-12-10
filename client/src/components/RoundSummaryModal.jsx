import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import './RoundSummaryModal.css';
import { BottomSheet } from '../shared/ui';
import { toSafeHttpUrl } from '../utils/mediaUtils';
import { useLanguage } from '../context/LanguageContext.jsx';
import { useUser } from '../context/UserContext.jsx';
import { useGameData } from '../context/GameContext.jsx';
import { fetchExplanation, getTaxonDetails, submitExplanationFeedback } from '../services/api';
import { trackMetric } from '../services/metrics';
import {
  SOURCE_PROVIDER_LABELS,
  getObservationImageUrl,
  buildFallbackBrief,
  normalizeExplanationPayload,
} from './round-summary/roundSummaryUtils';
import SpeciesAnswerCard from './round-summary/SpeciesComparisonCard';
import ExplanationSection from './round-summary/ExplanationSection';
import { getRarityInfoForTaxon, RARITY_TIERS } from '../utils/rarityUtils';

const runtimeEnv = typeof import.meta !== 'undefined' ? import.meta.env || {} : {};
const AI_EXPLAIN_ENABLED = runtimeEnv.PROD
  ? runtimeEnv.VITE_AI_EXPLAIN_ENABLED === 'true'
  : runtimeEnv.MODE === 'test' || runtimeEnv.VITE_AI_EXPLAIN_ENABLED === 'true';

const RoundSummaryModal = ({ status, question, onNext, userAnswer, explanationContext }) => {
  const { t, language, getTaxonDisplayNames } = useLanguage();
  const { profile } = useUser();
  const { activePackId, gameMode, mediaType } = useGameData();
  const lang = language;

  const [briefData, setBriefData] = useState(null);
  const [aiSources, setAiSources] = useState([]);
  const [briefConfidence, setBriefConfidence] = useState('grounded');
  const [briefTraceId, setBriefTraceId] = useState(null);
  const [briefPairKey, setBriefPairKey] = useState(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [sourcesExpanded, setSourcesExpanded] = useState(false);
  const [feedbackVote, setFeedbackVote] = useState(null); // null | 'up' | 'down'
  const [userDetailOverride, setUserDetailOverride] = useState(null);

  const buttonRef = useRef(null);
  const trackedSourcesExpandRef = useRef(false);
  const trackedRenderedRef = useRef(null);
  const trackedBadgeRef = useRef(null);
  const pairKeyRef = useRef(null);
  const briefRequestRef = useRef(0);
  const fetchedUserTaxonKeyRef = useRef(null);
  const isWin = status === 'win';

  const getTaxonDetailsForDisplay = useCallback(
    (taxonData) => {
      const actualTaxon = taxonData?.detail || taxonData;
      if (!actualTaxon) return {};

      const { primary, secondary } = getTaxonDisplayNames(actualTaxon);
      const defaultPhoto = actualTaxon.default_photo || {};
      const imageUrl =
        defaultPhoto.url ||
        defaultPhoto.medium_url ||
        defaultPhoto.large_url ||
        defaultPhoto.square_url ||
        actualTaxon.image_url;
      return {
        id: actualTaxon.id || actualTaxon.taxon_id,
        image_url: imageUrl,
        wikipedia_url: toSafeHttpUrl(actualTaxon.wikipedia_url),
        inaturalist_url: toSafeHttpUrl(
          actualTaxon.url ||
            (actualTaxon.id ? `https://www.inaturalist.org/taxa/${actualTaxon.id}` : null)
        ),
        primaryName: primary,
        secondaryName: secondary,
        scientificName: actualTaxon.name || '',
      };
    },
    [getTaxonDisplayNames]
  );

  const correctDisplayTaxon = getTaxonDetailsForDisplay(question?.bonne_reponse);
  const baseUserTaxon = userAnswer?.detail || userAnswer;
  const baseUserId = baseUserTaxon?.id || baseUserTaxon?.taxon_id;
  const mergedUserTaxon = useMemo(() => {
    if (!baseUserTaxon) return null;
    if (!userDetailOverride || String(userDetailOverride.id) !== String(baseUserId)) {
      return baseUserTaxon;
    }
    return {
      ...baseUserTaxon,
      ...userDetailOverride,
      default_photo: userDetailOverride.default_photo || baseUserTaxon.default_photo,
      wikipedia_url: userDetailOverride.wikipedia_url || baseUserTaxon.wikipedia_url,
    };
  }, [baseUserId, baseUserTaxon, userDetailOverride]);

  const userDisplayTaxon = getTaxonDetailsForDisplay(mergedUserTaxon);
  const explanationCorrectId = explanationContext?.correctId || correctDisplayTaxon.id;
  const explanationWrongId = explanationContext?.wrongId || userDisplayTaxon.id;
  const explanationMediaType = useMemo(() => {
    const hasSounds = Array.isArray(question?.sounds) && question.sounds.length > 0;
    const hasImages = Array.isArray(question?.image_urls) && question.image_urls.length > 0;
    if (mediaType === 'sounds' || (hasSounds && !hasImages)) return 'sound';
    return 'photo';
  }, [mediaType, question?.image_urls, question?.sounds]);
  const pairBaseKey = useMemo(
    () => `${question?.round_id || 'round'}:${explanationCorrectId || ''}:${explanationWrongId || ''}`,
    [explanationCorrectId, explanationWrongId, question?.round_id]
  );

  const userWikiUrl = useMemo(() => {
    if (userDisplayTaxon.wikipedia_url) return userDisplayTaxon.wikipedia_url;
    if (!userDisplayTaxon.scientificName) return null;
    return toSafeHttpUrl(
      `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(userDisplayTaxon.scientificName)}`
    );
  }, [userDisplayTaxon.wikipedia_url, userDisplayTaxon.scientificName, lang]);

  const pedagogyFallbackNames = useMemo(
    () => ({
      correctName: correctDisplayTaxon.primaryName || correctDisplayTaxon.secondaryName || null,
      wrongName: userDisplayTaxon.primaryName || userDisplayTaxon.secondaryName || null,
    }),
    [
      correctDisplayTaxon.primaryName,
      correctDisplayTaxon.secondaryName,
      userDisplayTaxon.primaryName,
      userDisplayTaxon.secondaryName,
    ]
  );

  const sourceCoverageById = useMemo(() => {
    const coverage = new Map();
    const sourceIdsByField = briefData?.supportByField || briefData?.sourceIdsByField;
    if (!sourceIdsByField || typeof sourceIdsByField !== 'object') return coverage;
    const labels = {
      keyDifference: t('summary.brief_key_difference_title', {}, 'Ce qui distingue'),
      whyTempting: t('summary.brief_why_tempting_title', {}, 'Pourquoi la confusion'),
      nextLookFor: t('summary.brief_next_look_for_title', {}, 'À regarder'),
    };
    Object.entries(sourceIdsByField).forEach(([field, ids]) => {
      const label = labels[field];
      if (!label || !Array.isArray(ids)) return;
      ids.forEach((id) => {
        if (!id) return;
        if (!coverage.has(id)) coverage.set(id, []);
        const current = coverage.get(id);
        if (!current.includes(label)) current.push(label);
      });
    });
    return coverage;
  }, [briefData?.supportByField, briefData?.sourceIdsByField, t]);

  const masteryBucket = useMemo(() => {
    const correctCount = Number(profile?.stats?.speciesMastery?.[explanationCorrectId]?.correct || 0);
    if (correctCount >= 3) return 'familiar';
    if (correctCount >= 1) return 'fragile';
    return 'new';
  }, [explanationCorrectId, profile?.stats?.speciesMastery]);

  const confusionBucket = useMemo(() => {
    const missedSpecies = new Set(profile?.stats?.missedSpecies || []);
    return missedSpecies.has(Number(explanationCorrectId)) ||
      missedSpecies.has(Number(explanationWrongId))
      ? 'repeat'
      : 'first';
  }, [explanationCorrectId, explanationWrongId, profile?.stats?.missedSpecies]);

  const confidenceLabel = useMemo(() => {
    if (briefConfidence === 'fallback') return t('summary.confidence_fallback', {}, 'Conseil générique');
    if (briefConfidence === 'model_guided') return t('summary.confidence_model_guided', {}, 'Sources cohérentes');
    if (briefConfidence === 'limited') return t('summary.confidence_limited', {}, 'Sources limitées');
    return t('summary.confidence_grounded', {}, 'Sources reliées');
  }, [briefConfidence, t]);

  const visibleSourceIds = useMemo(() => {
    const ids = new Set();
    const sourceIdsByField = briefData?.supportByField || briefData?.sourceIdsByField;
    if (sourceIdsByField && typeof sourceIdsByField === 'object') {
      Object.values(sourceIdsByField).forEach((values) => {
        (values || []).forEach((id) => {
          if (id) ids.add(id);
        });
      });
    }
    return Array.from(ids);
  }, [briefData?.supportByField, briefData?.sourceIdsByField]);

  const visibleSources = useMemo(
    () => aiSources.filter((source) => visibleSourceIds.includes(source.id)),
    [aiSources, visibleSourceIds]
  );

  const sourceProviders = useMemo(
    () =>
      Array.from(
        new Set(
          visibleSources.map(
            (source) =>
              SOURCE_PROVIDER_LABELS[source.provider] ||
              source.provider ||
              SOURCE_PROVIDER_LABELS.unknown
          )
        )
      ),
    [visibleSources]
  );

  const visibleSourceKindSummary = useMemo(() => {
    const image = visibleSources.filter((source) => source.kind === 'image').length;
    const descriptive = visibleSources.filter((source) => source.kind === 'description').length;
    const taxonomic = visibleSources.filter((source) => ['taxonomy', 'synonymy'].includes(source.kind)).length;
    const other = visibleSources.filter(
      (source) => !['image', 'description', 'taxonomy', 'synonymy'].includes(source.kind)
    ).length;
    const parts = [];
    if (image > 0) parts.push(t('summary.sources_image_count', { count: image }, `${image} photo du round`));
    if (descriptive > 0) parts.push(t('summary.sources_descriptive_count', { count: descriptive }, `${descriptive} sources descriptives`));
    if (taxonomic > 0) parts.push(t('summary.sources_taxonomic_count', { count: taxonomic }, `${taxonomic} sources taxonomiques`));
    if (other > 0) parts.push(t('summary.sources_other_count', { count: other }, `${other} autres sources`));
    return parts.join(' · ');
  }, [t, visibleSources]);

  useEffect(() => {
    setUserDetailOverride(null);
    fetchedUserTaxonKeyRef.current = null;
  }, [baseUserId]);

  useEffect(() => {
    pairKeyRef.current = pairBaseKey;
  }, [pairBaseKey]);

  useEffect(() => {
    let isActive = true;
    if (isWin || !baseUserId) return () => {};
    const needsPhoto = !userDisplayTaxon.image_url;
    const needsWiki = !userDisplayTaxon.wikipedia_url;
    if (!needsPhoto && !needsWiki) return () => {};

    const fetchKey = `${baseUserId}:${lang}`;
    if (fetchedUserTaxonKeyRef.current === fetchKey) return () => {};
    fetchedUserTaxonKeyRef.current = fetchKey;

    getTaxonDetails(baseUserId, lang, { silent: true })
      .then((detail) => {
        if (isActive && detail) {
          setUserDetailOverride(detail);
        }
      })
      .catch(() => {});

    return () => {
      isActive = false;
    };
  }, [isWin, baseUserId, userDisplayTaxon.image_url, userDisplayTaxon.wikipedia_url, lang]);

  useEffect(() => {
    let isActive = true;
    if (!AI_EXPLAIN_ENABLED || isWin || !explanationCorrectId || !explanationWrongId) return () => {};
    const requestPairKey = `${pairBaseKey}:brief`;
    const requestId = ++briefRequestRef.current;

    const run = async () => {
      setBriefLoading(true);
      setBriefData(null);
      setBriefConfidence('grounded');
      setAiSources([]);
      setBriefTraceId(null);
      setBriefPairKey(requestPairKey);
      void trackMetric('explanation_brief_requested', {
        round_id: question?.round_id || null,
        correct_taxon_id: String(explanationCorrectId),
        wrong_taxon_id: String(explanationWrongId),
        pack_id: activePackId || null,
        game_mode: gameMode || null,
        mastery_bucket: masteryBucket,
        confusion_bucket: confusionBucket,
      });
      try {
        const data = await fetchExplanation({
          correctId: explanationCorrectId,
          wrongId: explanationWrongId,
          locale: lang,
          mode: 'brief',
          mediaType: explanationMediaType,
          packId: activePackId || null,
          gameMode: gameMode || null,
          masteryBucket,
          confusionBucket,
        });
        if (!isActive) return;
        if (pairKeyRef.current !== pairBaseKey || briefRequestRef.current !== requestId) {
          void trackMetric('explanation_render_ignored_stale', {
            trace_id: data?.trace_id || data?.traceId || null,
            pair_key: requestPairKey,
            mode: 'brief',
          });
          return;
        }
        const normalized = normalizeExplanationPayload({
          data,
          language: lang,
          correctName: pedagogyFallbackNames.correctName,
        });
        setBriefData(
          normalized.brief ||
            buildFallbackBrief({ language: lang, correctName: pedagogyFallbackNames.correctName })
        );
        setAiSources(normalized.sources);
        setBriefConfidence(normalized.brief?.support?.level || normalized.confidence);
        setBriefTraceId(normalized.traceId);
        setBriefPairKey(normalized.pairKey || requestPairKey);
        void trackMetric('explanation_brief_loaded', {
          round_id: question?.round_id || null,
          correct_taxon_id: String(explanationCorrectId),
          wrong_taxon_id: String(explanationWrongId),
          fallback: normalized.fallback,
          confidence: normalized.brief?.support?.level || normalized.confidence,
          trace_id: normalized.traceId,
          pair_key: normalized.pairKey || requestPairKey,
        });
        if (normalized.fallback) {
          void trackMetric('explanation_brief_fallback', {
            round_id: question?.round_id || null,
            correct_taxon_id: String(explanationCorrectId),
            wrong_taxon_id: String(explanationWrongId),
            trace_id: normalized.traceId,
            pair_key: normalized.pairKey || requestPairKey,
          });
        }
        void trackMetric('explanation_confidence', {
          round_id: question?.round_id || null,
          correct_taxon_id: String(explanationCorrectId),
          wrong_taxon_id: String(explanationWrongId),
          confidence: normalized.brief?.support?.level || normalized.confidence,
          mode: 'brief',
          trace_id: normalized.traceId,
          pair_key: normalized.pairKey || requestPairKey,
        });
      } catch (error) {
        if (!isActive) return;
        setBriefData(buildFallbackBrief({ language: lang, correctName: pedagogyFallbackNames.correctName }));
        setBriefConfidence('fallback');
        setBriefPairKey(requestPairKey);
        setAiSources([]);
        void trackMetric('explanation_brief_fallback', {
          round_id: question?.round_id || null,
          correct_taxon_id: String(explanationCorrectId),
          wrong_taxon_id: String(explanationWrongId),
          code: error?.code || null,
          pair_key: requestPairKey,
        });
      } finally {
        if (isActive) setBriefLoading(false);
      }
    };

    run();
    return () => {
      isActive = false;
    };
  }, [
    activePackId,
    confusionBucket,
    explanationCorrectId,
    explanationMediaType,
    explanationWrongId,
    gameMode,
    isWin,
    lang,
    masteryBucket,
    pairBaseKey,
    pedagogyFallbackNames.correctName,
    question?.round_id,
  ]);

  useEffect(() => {
    trackedSourcesExpandRef.current = false;
    trackedRenderedRef.current = null;
    trackedBadgeRef.current = null;
    setSourcesExpanded(false);
    setFeedbackVote(null);
  }, [explanationCorrectId, explanationWrongId, isWin, pairBaseKey]);

  const handleFeedbackVote = useCallback(
    (vote) => {
      if (feedbackVote || !explanationCorrectId || !explanationWrongId) return;
      setFeedbackVote(vote);
      void submitExplanationFeedback({
        correctId: explanationCorrectId,
        wrongId: explanationWrongId,
        mediaType: explanationMediaType,
        locale: lang,
        vote,
      }).catch(() => {});
    },
    [explanationCorrectId, explanationMediaType, explanationWrongId, feedbackVote, lang]
  );

  const toggleSourcesExpanded = useCallback(() => {
    setSourcesExpanded((prev) => {
      const next = !prev;
      if (next && !trackedSourcesExpandRef.current) {
        trackedSourcesExpandRef.current = true;
        void trackMetric('explanation_source_expand', {
          round_id: question?.round_id || null,
          correct_taxon_id: explanationCorrectId ? String(explanationCorrectId) : null,
          wrong_taxon_id: explanationWrongId ? String(explanationWrongId) : null,
          sources_count: visibleSources.length,
          trace_id: briefTraceId || null,
          pair_key: briefPairKey || `${pairBaseKey}:brief`,
        });
      }
      return next;
    });
  }, [
    briefPairKey,
    briefTraceId,
    explanationCorrectId,
    explanationWrongId,
    pairBaseKey,
    question?.round_id,
    visibleSources.length,
  ]);

  useEffect(() => {
    if (isWin || briefLoading || !briefData) return;
    const renderedKey = `${pairBaseKey}:brief:${briefConfidence}:${briefTraceId || 'no-trace'}`;
    if (trackedRenderedRef.current === renderedKey) return;
    trackedRenderedRef.current = renderedKey;
    void trackMetric('explanation_rendered', {
      trace_id: briefTraceId,
      pair_key: briefPairKey || `${pairBaseKey}:brief`,
      mode: 'brief',
      displayed_confidence: briefConfidence,
      displayed_fallback: briefConfidence === 'fallback',
      has_full_visible: false,
    });
  }, [briefConfidence, briefData, briefLoading, briefPairKey, briefTraceId, isWin, pairBaseKey]);

  useEffect(() => {
    if (isWin || briefLoading || !briefData) return;
    const badgeKey = `${pairBaseKey}:${briefConfidence}:brief`;
    if (trackedBadgeRef.current === badgeKey) return;
    trackedBadgeRef.current = badgeKey;
    void trackMetric('explanation_badge_displayed', {
      trace_id: briefTraceId,
      pair_key: briefPairKey || `${pairBaseKey}:brief`,
      displayed_confidence: briefConfidence,
      displayed_fallback: briefConfidence === 'fallback',
      has_full_visible: false,
    });
  }, [briefData, briefLoading, briefPairKey, briefTraceId, briefConfidence, isWin, pairBaseKey]);

  useEffect(() => {
    const handleEnter = (event) => {
      if (event.key !== 'Enter' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const target = event.target;
      if (
        target &&
        target !== buttonRef.current &&
        typeof target.closest === 'function' &&
        target.closest('button, a, input, textarea, select, [role="button"]')
      ) {
        return;
      }
      event.preventDefault();
      onNext();
    };
    window.addEventListener('keydown', handleEnter);
    return () => window.removeEventListener('keydown', handleEnter);
  }, [onNext]);

  if (!question || !question.bonne_reponse) {
    return null;
  }

  const title = isWin ? t('summary.win_title') : t('summary.lose_title');
  const correctRarity = getRarityInfoForTaxon(question?.bonne_reponse);
  const showCorrectRarityPill =
    correctRarity &&
    correctRarity.tier !== RARITY_TIERS.UNKNOWN &&
    correctRarity.tier !== RARITY_TIERS.COMMON;
  const correctConservation = correctRarity?.conservation;
  const showCorrectIucnPill =
    correctConservation && ['CR', 'EN', 'VU', 'NT'].includes(correctConservation.code);
  const correctStatusPills =
    showCorrectRarityPill || showCorrectIucnPill ? (
      <div className="species-status-pills">
        {showCorrectRarityPill && (
          <span
            className={`rarity-pill rarity-pill--${correctRarity.tier}`}
            title={
              correctRarity.observationsCount
                ? t(
                    'rarity.observations_count',
                    { count: correctRarity.observationsCount.toLocaleString() },
                    `${correctRarity.observationsCount.toLocaleString()} obs. iNaturalist`
                  )
                : t(`rarity.${correctRarity.tier}`, {}, correctRarity.label)
            }
          >
            {t(`rarity.${correctRarity.tier}`, {}, correctRarity.label)}
          </span>
        )}
        {showCorrectIucnPill && (
          <span
            className={`iucn-pill iucn-pill--${correctConservation.code.toLowerCase()}`}
            title={`${t('rarity.iucn.label', {}, 'Statut IUCN')} : ${t(correctConservation.i18nKey, {}, correctConservation.code)}`}
          >
            IUCN {correctConservation.code}
          </span>
        )}
      </div>
    ) : null;
  const roundQuestionImageUrl = question?.image_urls?.[0] || question?.image_url || null;
  const taxonFallbackImageUrl =
    getObservationImageUrl(question?.bonne_reponse) || correctDisplayTaxon.image_url || null;
  const correctImageUrl = roundQuestionImageUrl || taxonFallbackImageUrl;
  const correctFallbackImageUrl =
    taxonFallbackImageUrl && taxonFallbackImageUrl !== correctImageUrl
      ? taxonFallbackImageUrl
      : null;
  const sheetSnapPoints = isWin ? [0.56, 0.68, 0.82] : [0.45, 0.85, 1];

  return (
    <BottomSheet
      open={true}
      onClose={onNext}
      initialSnap={1}
      snapPoints={sheetSnapPoints}
      className={`summary-sheet ${isWin ? 'summary-sheet--win' : 'summary-sheet--lose'}`}
      ariaLabel={title}
      overlayClose={false}
    >
      <div
        className={`summary-modal ${isWin ? 'summary-modal--win' : 'summary-modal--lose summary-modal--wide'}`}
        aria-labelledby="summary-title"
      >
        <header className="summary-header">
          <h2 id="summary-title" className={`summary-title ${isWin ? 'win' : 'lose'}`}>
            {title}
          </h2>
        </header>

        <div className="summary-body">
          <div className="answers-container">
            <SpeciesAnswerCard
              cardClassName={`answer-card correct-answer-card ${isWin ? 'full-width' : ''}`}
              title={t('summary.correct_answer')}
              imageUrl={correctImageUrl}
              fallbackImageUrl={correctFallbackImageUrl}
              primaryName={correctDisplayTaxon.primaryName}
              secondaryName={correctDisplayTaxon.secondaryName}
              inaturalistUrl={correctDisplayTaxon.inaturalist_url}
              wikipediaUrl={correctDisplayTaxon.wikipedia_url}
              inatLabel={t('summary.links.inaturalist')}
              wikiLabel={t('summary.links.wikipedia')}
              statusPills={correctStatusPills}
            />

            {!isWin && userAnswer && (
              <SpeciesAnswerCard
                cardClassName="answer-card user-answer-card"
                title={t('summary.your_answer')}
                imageUrl={userDisplayTaxon.image_url}
                primaryName={userDisplayTaxon.primaryName}
                secondaryName={userDisplayTaxon.secondaryName}
                inaturalistUrl={userDisplayTaxon.inaturalist_url}
                wikipediaUrl={userWikiUrl}
                inatLabel={t('summary.links.inaturalist')}
                wikiLabel={t('summary.links.wikipedia')}
              />
            )}
          </div>

          {!isWin && AI_EXPLAIN_ENABLED && (
            <ExplanationSection
              t={t}
              briefLoading={briefLoading}
              briefData={briefData}
              briefConfidence={briefConfidence}
              confidenceLabel={confidenceLabel}
              mediaType={explanationMediaType}
              feedbackVote={feedbackVote}
              onFeedbackVote={handleFeedbackVote}
              visibleSources={visibleSources}
              visibleSourceKindSummary={visibleSourceKindSummary}
              sourceProviders={sourceProviders}
              sourcesExpanded={sourcesExpanded}
              onToggleSources={toggleSourcesExpanded}
              sourceCoverageById={sourceCoverageById}
            />
          )}
        </div>

        <footer className="summary-footer">
          <button
            ref={buttonRef}
            data-autofocus="true"
            onClick={onNext}
            className="btn btn--primary next-button"
          >
            {t('common.next_question')}
          </button>
        </footer>
      </div>
    </BottomSheet>
  );
};

export default RoundSummaryModal;
