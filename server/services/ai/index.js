// server/services/ai/index.js
// Coach IA v2 barrel exports

export {
  generateCustomExplanation,
  resolveTaxaForCoach,
  resetCoachServiceStateForTests,
} from './coachService.js';
export {
  recordExplanationFeedback,
  getCachedExplanation,
  upsertCachedExplanation,
  getDailyFreshGenerationCount,
  resetExplanationCacheForTests,
} from './explanationCache.js';
export {
  calculateSeverity,
  findCommonAncestor,
  resolveThinkingConfig,
  buildCoachPrompt,
  validateCoachOutput,
  buildLocalFallbackExplanation,
  COACH_PROMPT_VERSION,
} from './coachPrompt.js';
export {
  collectPairWikiEvidence,
  extractTargetedEvidence,
  parseWikiSections,
  clearWikiEvidenceCache,
} from './wikiEvidence.js';
