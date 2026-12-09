import React, { useState, useMemo, useLayoutEffect, useRef, useCallback, useEffect } from 'react';
import ImageViewer from './ImageViewer';
import RoundSummaryModal from './RoundSummaryModal';
import GameHeader from './GameHeader';
import LevelUpNotification from './LevelUpNotification';
import { computeScore, computeInGameStreakBonus } from '../utils/scoring';
import { getAudioMimeType, normalizeMediaUrl } from '../utils/mediaUtils';
import { useGameData } from '../context/GameContext';
import { useGameMetaStore } from '../state/gameMetaStore';
import { useLanguage } from '../context/LanguageContext.jsx';
import { vibrateSuccess, vibrateError } from '../utils/haptics';
import { notify } from '../services/notifications';
import { trackMetric } from '../services/metrics';
import { prefetchExplanation, submitQuizAnswer } from '../services/api';

const runtimeEnv = typeof import.meta !== 'undefined' ? import.meta.env || {} : {};
const AI_EXPLAIN_ENABLED = runtimeEnv.PROD
  ? runtimeEnv.VITE_AI_EXPLAIN_ENABLED === 'true'
  : runtimeEnv.MODE === 'test' || runtimeEnv.VITE_AI_EXPLAIN_ENABLED === 'true';

/**
 * Easy mode:
 * - displays labels from question.choix_mode_facile
 * - keeps id/label alignment using question.choix_mode_facile_ids
 * - validates the selected answer server-side via /api/quiz/submit
 * - hint removal works on IDs (not labels)
 */
const EasyMode = () => {
  const {
    question,
    questionCount,
    maxQuestions,
    mediaType,
    completeRound,
    endGame,
    dailySeedSession,
    activePackId,
    isReviewMode,
  } = useGameData();
  const currentStreak = useGameMetaStore((s) => s.currentStreak);
  const levelUpNotification = useGameMetaStore((s) => s.levelUpNotification);
  const setLevelUpNotification = useGameMetaStore((s) => s.setLevelUpNotification);
  // Paires (id, label) alignées.
  const { t, language, getTaxonDisplayNames, nameFormat } = useLanguage();
  const soundUrl = normalizeMediaUrl(question?.sounds?.[0]?.file_url);
  const soundType = getAudioMimeType(soundUrl);
  const showAudio = (mediaType === 'sounds' || mediaType === 'both') && !!soundUrl;
  const showImage = mediaType === 'images' || mediaType === 'both' || (mediaType === 'sounds' && !soundUrl);

  const imageAlt = t('easy.image_alt');

  // Réf pour détecter un changement de question avant le rendu
  const questionRef = useRef(question);
  const summaryTimeoutRef = useRef(null);

  const choiceDetailMap = useMemo(() => {
    const details = Array.isArray(question?.choice_taxa_details) ? question.choice_taxa_details : [];
    return new Map(details.map((detail) => [String(detail.taxon_id), detail]));
  }, [question?.choice_taxa_details]);

  const easyPairs = useMemo(() => {
    const labels = Array.isArray(question?.choix_mode_facile) ? question.choix_mode_facile : [];
    const ids = Array.isArray(question?.choix_mode_facile_ids) ? question.choix_mode_facile_ids : labels;
    return labels.map((label, i) => {
      const id = ids[i] ?? label;
      return {
        id,
        label,
        detail: choiceDetailMap.get(String(id)),
      };
    });
  }, [choiceDetailMap, question]);

  const [answered, setAnswered] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(null);
  const [showSummary, setShowSummary] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [validationResult, setValidationResult] = useState(null);

  // Indice supprimé (Phase 3)
  const [roundMeta] = useState({
    mode: 'easy',
  });

  useLayoutEffect(() => {
    if (summaryTimeoutRef.current) {
      clearTimeout(summaryTimeoutRef.current);
      summaryTimeoutRef.current = null;
    }
    questionRef.current = question;
    setAnswered(false);
    setSelectedIndex(null);
    setShowSummary(false);
    setValidationResult(null);
    setIsSubmitting(false);
  }, [question]);

  useEffect(() => () => {
    if (summaryTimeoutRef.current) {
      clearTimeout(summaryTimeoutRef.current);
      summaryTimeoutRef.current = null;
    }
  }, []);

  const isCurrentQuestion = questionRef.current === question;
  const answeredThisQuestion = answered && isCurrentQuestion;

  const remainingPairs = easyPairs;
  const correctTaxonId = validationResult?.correct_taxon_id ? String(validationResult.correct_taxon_id) : null;

  const isCorrectAnswer = answeredThisQuestion && selectedIndex !== null
    ? Boolean(validationResult?.is_correct)
    : false;

  const streakBonus = isCorrectAnswer ? computeInGameStreakBonus(currentStreak + 1) : 0;
  const baseScoreInfo = computeScore({ mode: 'easy', isCorrect: isCorrectAnswer });
  const scoreInfo = { ...baseScoreInfo, streakBonus };

  const resolvedQuestion = useMemo(() => {
    if (!question || !validationResult?.correct_answer) return question;
    return {
      ...question,
      bonne_reponse: validationResult.correct_answer,
      inaturalist_url: validationResult.inaturalist_url || question.inaturalist_url || null,
    };
  }, [question, validationResult]);

  const handleSelectAnswer = useCallback(async (idx) => {
    if (answeredThisQuestion || isSubmitting) return;
    const selected = remainingPairs[idx];
    if (!selected?.id || !question?.round_id || !question?.round_signature) return;

    void trackMetric('answer_submit', {
      mode: 'easy',
      pack_id: activePackId || null,
      round_id: question.round_id,
      question_index: Number.isInteger(questionCount) ? questionCount : null,
      selected_taxon_id: String(selected.id),
      attempt: 1,
      review: Boolean(isReviewMode),
      is_daily_challenge: Boolean(dailySeedSession),
    });

    setIsSubmitting(true);
    setSelectedIndex(idx);

    try {
      const validation = await submitQuizAnswer({
        roundId: question.round_id,
        roundSignature: question.round_signature,
        selectedTaxonId: selected.id,
        seedSession: dailySeedSession,
      });

      if (questionRef.current !== question) return;
      setValidationResult(validation);
      setAnswered(true);

      if (validation?.is_correct) {
        vibrateSuccess();
      } else {
        vibrateError();
        if (AI_EXPLAIN_ENABLED && validation?.correct_taxon_id && selected?.id) {
          const hasSounds = Array.isArray(question?.sounds) && question.sounds.length > 0;
          const hasImages = Array.isArray(question?.image_urls) && question.image_urls.length > 0;
          const explainMediaType = mediaType === 'sounds' || (hasSounds && !hasImages) ? 'sound' : 'photo';
          void prefetchExplanation({
            correctId: validation.correct_taxon_id,
            wrongId: selected.id,
            locale: language,
            mode: 'brief',
            mediaType: explainMediaType,
            packId: activePackId || null,
            gameMode: 'easy',
          });
        }
      }

      if (summaryTimeoutRef.current) {
        clearTimeout(summaryTimeoutRef.current);
      }
      summaryTimeoutRef.current = setTimeout(() => {
        if (questionRef.current === question) {
          setShowSummary(true);
        }
      }, 600);
    } catch (error) {
      if (error?.code === 'ROUND_EXPIRED') {
        notify(t('errors.round_expired', {}, 'Question expirée, passage à la suivante…'), { type: 'warning' });
        completeRound({ points: 0, bonus: 0, streakBonus: 0, isCorrect: false, roundMeta: { ...roundMeta, wasCorrect: false, serverValidated: false, skippedExpired: true } });
        return;
      }
      notify(error?.message || t('errors.generic'), { type: 'error' });
    } finally {
      setIsSubmitting(false);
    }
  }, [
    answeredThisQuestion,
    isSubmitting,
    question,
    remainingPairs,
    t,
    completeRound,
    roundMeta,
    dailySeedSession,
    activePackId,
    isReviewMode,
    questionCount,
    language,
    mediaType,
  ]);

  const handleSkipToSummary = useCallback(() => {
    if (!answeredThisQuestion || showSummary) return;
    if (summaryTimeoutRef.current) {
      clearTimeout(summaryTimeoutRef.current);
      summaryTimeoutRef.current = null;
    }
    setShowSummary(true);
  }, [answeredThisQuestion, showSummary]);

  // Keyboard shortcuts 1–4 for quick desktop answers matching the visible choice badges
  useEffect(() => {
    if (answeredThisQuestion || isSubmitting || showSummary) return undefined;
    const onKeyDown = (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      const num = Number.parseInt(event.key, 10);
      if (num >= 1 && num <= remainingPairs.length) {
        event.preventDefault();
        void handleSelectAnswer(num - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [answeredThisQuestion, isSubmitting, showSummary, remainingPairs.length, handleSelectAnswer]);

  const handleNext = () => {
    completeRound({
      ...scoreInfo,
      isCorrect: isCorrectAnswer,
      roundMeta: { ...roundMeta, wasCorrect: isCorrectAnswer, serverValidated: true },
      resolvedQuestion,
      validationResult,
    });
  };

  // Pour déterminer les classes d'état, on compare via IDs
  const isIndexCorrect = (idx) => {
    const pair = remainingPairs[idx];
    return pair && correctTaxonId && String(pair.id) === String(correctTaxonId);
  };

  return (
    <>
      {levelUpNotification && (
        <LevelUpNotification 
          oldLevel={levelUpNotification.oldLevel}
          newLevel={levelUpNotification.newLevel}
          onClose={() => setLevelUpNotification(null)}
        />
      )}
      
      {showSummary && isCurrentQuestion && (
        <RoundSummaryModal
          status={isCorrectAnswer ? 'win' : 'lose'}
          question={resolvedQuestion}
          scoreInfo={scoreInfo}
          onNext={handleNext}
          userAnswer={remainingPairs[selectedIndex]}
        />
      )}

      <div className="screen game-screen easy-mode">
        <GameHeader
          mode="easy"
          currentStreak={currentStreak}
          questionCount={questionCount}
          maxQuestions={maxQuestions}
          onQuit={endGame}
          isGameOver={answeredThisQuestion}
        />
        <div className="card" onClick={handleSkipToSummary}>
          <section className="game-main" aria-label={t('game.main_section', {}, 'Zone de jeu')}>
            <div className="image-section">
              {showAudio && (
                <div className="audio-panel">
                  <audio
                    key={soundUrl}
                    controls
                    className="audio-player"
                    preload="metadata"
                    playsInline
                    controlsList="nodownload noplaybackrate"
                  >
                    {soundType ? (
                      <source src={soundUrl} type={soundType} />
                    ) : (
                      <source src={soundUrl} />
                    )}
                  </audio>
                </div>
              )}
              {showImage && (
                <ImageViewer
                  imageUrls={question.image_urls || [question.image_url]}
                  photoMeta={question.image_meta}
                  alt={imageAlt}
                />
              )}
            </div>

            <div className="choices">
              {remainingPairs.map((p, idx) => {
                let buttonClass = '';
                if (answeredThisQuestion) {
                  if (isIndexCorrect(idx)) buttonClass = 'correct';
                  else if (idx === selectedIndex) buttonClass = 'incorrect';
                  else buttonClass = 'disabled';
                }
                return (
                  <button
                    key={p.id ?? p.label}
                    className={buttonClass}
                    onClick={() => handleSelectAnswer(idx)}
                    disabled={answeredThisQuestion || isSubmitting}
                    aria-keyshortcuts={String(idx + 1)}
                  >
                    <span className="choice-number">{idx + 1}</span>
                    {(() => {
                      const { primary, secondary } = getTaxonDisplayNames(p.detail, p.label);
                      return (
                        <span className="choice-label">
                          <span className="choice-primary">{primary}</span>
                          {nameFormat !== 'scientific' && secondary && (
                            <span className="choice-secondary">{secondary}</span>
                          )}
                        </span>
                      );
                    })()}
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </>
  );
};

export default EasyMode;
