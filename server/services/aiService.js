// server/services/aiService.js
// Bridge export toward Coach IA v2 (`server/services/ai/`).

export {
  generateCustomExplanation,
  resolveTaxaForCoach,
  recordExplanationFeedback,
  calculateSeverity,
} from './ai/index.js';
