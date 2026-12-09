// server/services/ai/coachPrompt.js
// Naturalist Coach v2 prompts (photo + sound, adaptive thinking, strict JSON schema, clean validation & fallback).

const LOCALE_NAMES = {
  fr: 'français',
  en: 'English',
  nl: 'Nederlands',
};

const MONTH_LABELS = {
  fr: ['jan', 'fév', 'mar', 'avr', 'mai', 'juin', 'juil', 'août', 'sep', 'oct', 'nov', 'déc'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  nl: ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'],
};

const AMBIGUOUS_PRONOUN_RE = /\b(le premier|la première|l['’]autre|the first one|the other one|de eerste|de andere soort)\b/i;

export const COACH_PROMPT_VERSION = 'v2.1';

export const COACH_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    key_difference: {
      type: 'string',
      description: 'The single strongest visual or acoustic distinction naming both species explicitly (10-26 words).',
    },
    why_tempting: {
      type: 'string',
      description: 'Why the confusion is understandable at first glance or listen (8-26 words).',
    },
    next_look_for: {
      type: 'string',
      description: 'One concrete field cue to verify next time on the correct species (8-24 words).',
    },
  },
  required: ['key_difference', 'why_tempting', 'next_look_for'],
};

function getAncestorByRank(taxon, rank) {
  if (!taxon) return null;
  if (taxon.rank === rank) return { id: taxon.id, name: taxon.name, preferred_common_name: taxon.preferred_common_name };
  if (!Array.isArray(taxon.ancestors)) return null;
  return taxon.ancestors.find((a) => a?.rank === rank) || null;
}

export function getSpeciesLabel(taxon) {
  const common = taxon?.preferred_common_name || taxon?.common_name || '';
  const sci = taxon?.name || '';
  if (common && sci && common.toLowerCase() !== sci.toLowerCase()) {
    return `${common} (${sci})`;
  }
  return common || sci || 'Espèce inconnue';
}

/**
 * Compute taxonomic proximity severity between two species (`CLOSE` | `MEDIUM` | `HUGE`).
 */
export function calculateSeverity(correctTaxon, wrongTaxon) {
  const genusA = getAncestorByRank(correctTaxon, 'genus');
  const genusB = getAncestorByRank(wrongTaxon, 'genus');
  if (genusA?.id && genusA.id === genusB?.id) return 'CLOSE';

  const famA = getAncestorByRank(correctTaxon, 'family');
  const famB = getAncestorByRank(wrongTaxon, 'family');
  if (famA?.id && famA.id === famB?.id) return 'MEDIUM';

  const classA = getAncestorByRank(correctTaxon, 'class');
  const classB = getAncestorByRank(wrongTaxon, 'class');
  if (classA?.id && classB?.id && classA.id !== classB.id) return 'HUGE';

  if (
    correctTaxon?.iconic_taxon_id &&
    wrongTaxon?.iconic_taxon_id &&
    correctTaxon.iconic_taxon_id !== wrongTaxon.iconic_taxon_id
  ) {
    return 'HUGE';
  }

  return 'MEDIUM';
}

export function findCommonAncestor(correctTaxon, wrongTaxon) {
  const ranks = ['genus', 'family', 'order', 'class', 'phylum', 'kingdom'];
  for (const rank of ranks) {
    const a = getAncestorByRank(correctTaxon, rank);
    const b = getAncestorByRank(wrongTaxon, rank);
    if (a?.id && a.id === b?.id) {
      return { rank, id: a.id, name: a.preferred_common_name || a.name };
    }
  }
  return null;
}

/**
 * Adaptive thinking config by model family and taxonomic difficulty.
 * - Gemini 3.x (e.g. `gemini-3.5-flash-lite`): uses `thinkingLevel` (`low` for CLOSE/regen, `minimal` for MEDIUM/HUGE).
 * - Gemini 2.5 (e.g. fallback `gemini-2.5-flash-lite`): uses `thinkingBudget: 0`.
 */
export function resolveThinkingConfig(model, { severity = 'MEDIUM', isRegen = false } = {}) {
  const lower = String(model || '').toLowerCase();
  if (lower.includes('gemini-2.5')) {
    return { thinkingBudget: 0 };
  }
  const level = severity === 'CLOSE' || isRegen ? 'low' : 'minimal';
  return { thinkingLevel: level };
}

/**
 * Format compact seasonality hint from `taxon_eco_profile.months` (12-element array of counts).
 */
export function formatPhenologyHint(ecoProfile, locale = 'fr') {
  const months = ecoProfile?.months;
  if (!Array.isArray(months) || months.length !== 12) return '';
  const total = months.reduce((acc, v) => acc + (Number(v) || 0), 0);
  if (total < 15) return '';

  const labels = MONTH_LABELS[locale] || MONTH_LABELS.en;
  const maxVal = Math.max(...months);
  if (maxVal <= 0) return '';
  const peakIndices = months
    .map((v, i) => ({ v, i }))
    .filter((x) => x.v >= maxVal * 0.45)
    .map((x) => labels[x.i]);

  if (peakIndices.length >= 9) return 'Observed year-round';
  if (peakIndices.length === 0) return '';
  return `Peak observations: ${peakIndices.join(', ')}`;
}

/**
 * Build system instruction and user prompt for Coach IA v2.
 */
export function buildCoachPrompt({
  correctTaxon,
  wrongTaxon,
  locale = 'fr',
  mediaType = 'photo',
  severity = 'MEDIUM',
  commonAncestor = null,
  wikiEvidence = null,
  correctEco = null,
  wrongEco = null,
  pairSimilarity = null,
  isRegen = false,
}) {
  const langName = LOCALE_NAMES[locale] || LOCALE_NAMES.fr;
  const isSound = mediaType === 'sound';

  const severityDirective =
    severity === 'CLOSE'
      ? 'These are closely related lookalike species (same genus). Focus on the sharpest diagnostic field mark without ever swapping traits between the two species.'
      : severity === 'HUGE'
        ? 'These species belong to distant taxonomic groups. Focus on clear macro differences (overall silhouette, body plan, habitat, group traits) rather than tiny details.'
        : 'These species share a family or general silhouette. Give the clearest structural or pattern difference useful in the field.';

  const mediaDirective = isSound
    ? 'MEDIA CONTEXT: This was an AUDIO identification question (birdsong / animal call). Prioritize ACOUSTIC cues (rhythm, pitch, timbre, repetition, call phrasing). Do NOT rely only on plumage/color unless strictly secondary.'
    : 'MEDIA CONTEXT: This was a PHOTO identification question. Prioritize concrete VISUAL field marks visible on a photo (silhouette, color pattern, markings, leaf/cap/wing shape).';

  const regenDirective = isRegen
    ? '\nQUALITY NOTE: A previous explanation for this pair was rated unhelpful by players. Be extra clear, concrete, and focus on an unmistakable, easy-to-spot field mark.'
    : '';

  const toneDirective =
    locale === 'fr'
      ? 'TONE (FR): Address the player warmly using informal "tu" (tutoiement: "Regarde…", "Écoute…", "Vérifie…"), never "vous".'
      : '';

  const systemInstruction = `You are a concise, expert field naturalist coach for a biodiversity quiz.
Write strictly in ${langName}.
${toneDirective ? `${toneDirective}\n` : ''}${mediaDirective}
${severityDirective}${regenDirective}

STRICT RULES:
1. Always name BOTH species explicitly using their localized common names (when provided). Never use vague pronouns like "the first", "the other", "le premier", "l'autre", "de andere".
2. Anchor your answer primarily in the Wikipedia extracts and taxonomy provided below. You may complement with well-established, consensus field identification traits, but NEVER invent uncertain numerical measurements or dubious micro-details.
3. If two cryptic species are notoriously hard to tell apart without a close view or call, state that honestly in next_look_for.
4. Keep every field crisp, natural, idiomatic ${langName}, readable in 3 seconds, with zero filler, zero markdown, and zero URLs.`;

  const lines = [
    `TARGET (correct species): ${getSpeciesLabel(correctTaxon)}`,
    `PLAYER ANSWER (confused species): ${getSpeciesLabel(wrongTaxon)}`,
    `TAXONOMIC PROXIMITY: ${severity}${commonAncestor ? ` (shared ${commonAncestor.rank}: ${commonAncestor.name})` : ''}`,
  ];

  if (pairSimilarity && (pairSimilarity.inatScore >= 0.25 || pairSimilarity.playerScore >= 0.25)) {
    lines.push('CONFUSION SIGNAL: Known classic lookalike frequently confused by naturalists.');
  }

  const ecoA = formatPhenologyHint(correctEco, 'en');
  const ecoB = formatPhenologyHint(wrongEco, 'en');
  if (ecoA || ecoB) {
    lines.push(`SEASONALITY: target=${ecoA || 'unknown'} | player_choice=${ecoB || 'unknown'}`);
  }

  if (wikiEvidence?.correct?.excerpt) {
    lines.push(`\n--- EVIDENCE FOR TARGET (${correctTaxon.name}) ---\n${wikiEvidence.correct.excerpt}`);
  }
  if (wikiEvidence?.wrong?.excerpt) {
    lines.push(`\n--- EVIDENCE FOR PLAYER CHOICE (${wrongTaxon.name}) ---\n${wikiEvidence.wrong.excerpt}`);
  }

  return {
    systemInstruction,
    userPrompt: lines.join('\n'),
  };
}

function cleanField(value, maxLen = 240) {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(/```[\s\S]*?```/g, '')
    .replace(/[*_`#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  const cut = cleaned.lastIndexOf(' ', maxLen);
  return `${cleaned.slice(0, cut > maxLen * 0.65 ? cut : maxLen).trim()}…`;
}

/**
 * Validate and normalize Gemini JSON output. Returns `null` if output is malformed or low quality.
 */
export function validateCoachOutput(rawTextOrObj) {
  let parsed = rawTextOrObj;
  if (typeof rawTextOrObj === 'string') {
    const trimmed = rawTextOrObj.trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const keyDifference = cleanField(parsed.key_difference, 240);
  const whyTempting = cleanField(parsed.why_tempting, 240);
  const nextLookFor = cleanField(parsed.next_look_for, 220);

  if (keyDifference.length < 15 || whyTempting.length < 12 || nextLookFor.length < 12) {
    return null;
  }

  const combined = `${keyDifference} ${whyTempting} ${nextLookFor}`;
  if (AMBIGUOUS_PRONOUN_RE.test(combined)) {
    return null;
  }

  return {
    keyDifference,
    whyTempting,
    nextLookFor,
    displayText: keyDifference,
  };
}

/**
 * Clean, zero-error deterministic taxonomy fallback when AI is capped or temporarily unreachable.
 */
export function buildLocalFallbackExplanation({
  correctTaxon,
  wrongTaxon,
  locale = 'fr',
  mediaType = 'photo',
  severity = 'MEDIUM',
  commonAncestor = null,
  sources = [],
}) {
  const correctName = correctTaxon?.preferred_common_name || correctTaxon?.name || 'la bonne espèce';
  const wrongName = wrongTaxon?.preferred_common_name || wrongTaxon?.name || 'ton choix';
  const isSound = mediaType === 'sound';

  let keyDifference;
  let whyTempting;
  let nextLookFor;

  if (locale === 'en') {
    keyDifference = commonAncestor
      ? `${correctName} and ${wrongName} share the same ${commonAncestor.rank} (${commonAncestor.name}), so compare their specific ${isSound ? 'song pattern' : 'structural details'}.`
      : `${correctName} and ${wrongName} belong to distinct groups; focus on their overall ${isSound ? 'vocal timbre and rhythm' : 'silhouette and key field marks'}.`;
    whyTempting =
      severity === 'CLOSE'
        ? `${correctName} and ${wrongName} are closely related lookalikes that are frequently confused.`
        : `At a quick ${isSound ? 'listen' : 'glance'}, ${wrongName} can resemble ${correctName}.`;
    nextLookFor = isSound
      ? `Check the rhythm, pitch, and phrase structure of ${correctName} on the species card.`
      : `Compare the silhouette, coloration, and key anatomical cues of ${correctName} on the linked field cards.`;
  } else if (locale === 'nl') {
    keyDifference = commonAncestor
      ? `${correctName} en ${wrongName} delen dezelfde ${commonAncestor.rank} (${commonAncestor.name}); let op hun specifieke ${isSound ? 'zangpatroon' : 'kenmerken'}.`
      : `${correctName} en ${wrongName} behoren tot verschillende groepen; vergelijk vooral het algemene ${isSound ? 'geluid en ritme' : 'silhouet en opvallende kenmerken'}.`;
    whyTempting =
      severity === 'CLOSE'
        ? `${correctName} en ${wrongName} zijn nauw verwante soorten die vaak worden verward.`
        : `Op het eerste ${isSound ? 'gehoor' : 'gezicht'} kan ${wrongName} lijken op ${correctName}.`;
    nextLookFor = isSound
      ? `Vergelijk het ritme, de toonhoogte en herhaling van ${correctName} via de soortfiche.`
      : `Bekijk het silhouet, kleurpatroon en de belangrijkste veldkenmerken van ${correctName} via de gekoppelde bronnen.`;
  } else {
    keyDifference = commonAncestor
      ? `${correctName} et ${wrongName} partagent le même rang (${commonAncestor.name}) : distingue-les sur leurs ${isSound ? 'repères sonores propres' : 'critères morphologiques précis'}.`
      : `${correctName} et ${wrongName} appartiennent à des groupes distincts : appuie-toi d'abord sur ${isSound ? 'le timbre et le rythme du chant' : 'la silhouette générale et les repères majeurs'}.`;
    whyTempting =
      severity === 'CLOSE'
        ? `${correctName} et ${wrongName} sont deux espèces très proches, classiques à confondre sur le terrain.`
        : `Au premier ${isSound ? 'coup d’oreille' : 'coup d’œil'}, ${wrongName} peut évoquer ${correctName}.`;
    nextLookFor = isSound
      ? `Compare le rythme, la hauteur et le motif des phrases de ${correctName} via les fiches ci-dessous.`
      : `Vérifie la silhouette, les contrastes et un critère structurel stable de ${correctName} sur les fiches liées.`;
  }

  const sourceIds = sources.map((s) => s.id);
  return {
    brief: {
      keyDifference,
      whyTempting,
      nextLookFor,
      displayText: keyDifference,
      supportByField: {
        keyDifference: sourceIds,
        whyTempting: [],
        nextLookFor: sourceIds,
      },
      sourceIdsByField: {
        keyDifference: sourceIds,
        whyTempting: [],
        nextLookFor: sourceIds,
      },
      support: {
        level: 'fallback',
        sourceIds,
      },
    },
    explanation: keyDifference,
    confidence: 'fallback',
    fallback: true,
    sources,
    severity,
  };
}
