// Pure helpers for RoundSummaryModal (taxon display, source normalization, brief fallback).

export const SOURCE_PROVIDER_LABELS = {
  round_photo: 'Photo du round',
  inaturalist: 'iNaturalist',
  wikimedia: 'Wikimedia / Wikipedia',
  col: 'Catalogue of Life',
  gbif: 'GBIF',
  legacy: 'Legacy',
  unknown: 'Source',
};

export const trimText = (value) => (typeof value === 'string' ? value.trim() : '');

export const getObservationImageUrl = (taxon) => {
  if (!taxon) return null;
  return (
    taxon.default_photo?.medium_url ||
    taxon.default_photo?.square_url ||
    taxon.default_photo?.url ||
    null
  );
};

export const normalizeAiSources = (sources = []) => {
  if (!Array.isArray(sources)) return [];
  return sources
    .map((source, index) => {
      if (typeof source === 'string') {
        return {
          id: `legacy-${index + 1}`,
          provider: 'legacy',
          kind: 'description',
          label: source,
          url: null,
          lang: 'unknown',
          license: null,
          snippet: '',
        };
      }
      if (!source || typeof source !== 'object') return null;
      return {
        id: source.id || `source-${index + 1}`,
        provider: source.provider || 'unknown',
        kind: source.kind || 'description',
        label: source.label || source.provider || `Source ${index + 1}`,
        url: source.url || null,
        lang: source.lang || 'unknown',
        license: source.license || null,
        snippet: source.snippet || '',
      };
    })
    .filter(Boolean);
};

export const buildFallbackBrief = ({ language, correctName }) => ({
  keyDifference:
    language === 'en'
      ? 'Focus on one stable field mark.'
      : language === 'nl'
        ? 'Let op een stabiel veldkenmerk.'
        : 'Regarde un repère stable en premier.',
  whyTempting:
    language === 'en'
      ? 'the overall look can be misleading at first glance'
      : language === 'nl'
        ? 'het algemene uiterlijk kan op het eerste gezicht misleiden'
        : "l'aspect général peut tromper au premier regard",
  nextLookFor:
    language === 'en'
      ? `one clear structural trait on ${correctName || 'the correct species'}`
      : language === 'nl'
        ? `een duidelijk structureel kenmerk van ${correctName || 'de juiste soort'}`
        : `un caractère structurel net chez ${correctName || 'la bonne espèce'}`,
  displayText:
    language === 'en'
      ? 'The quick hint is not available right now. Focus on the overall shape and one stable structural clue.'
      : language === 'nl'
        ? 'De korte hint is nu niet beschikbaar. Let vooral op het algemene silhouet en een stabiel structureel kenmerk.'
        : "Le repère rapide n'est pas disponible pour le moment. Regarde surtout la silhouette générale et un détail structurel stable.",
  sourceIdsByField: {
    keyDifference: [],
    whyTempting: [],
    nextLookFor: [],
  },
  support: {
    level: 'fallback',
    sourceIds: [],
  },
  supportByField: {
    keyDifference: [],
    whyTempting: [],
    nextLookFor: [],
  },
});

export const normalizeExplanationPayload = ({ data, language, correctName }) => {
  const normalizedSources = normalizeAiSources(data?.sources);
  const confidence = data?.confidence || (data?.fallback ? 'fallback' : 'grounded');
  const legacyExplanation = trimText(data?.explanation);
  const legacyPedagogy = data?.pedagogy;

  const brief =
    data?.brief ||
    (legacyExplanation
      ? {
          keyDifference: trimText(data?.discriminant) || buildFallbackBrief({ language, correctName }).keyDifference,
          whyTempting:
            trimText(legacyPedagogy?.counterExample) ||
            buildFallbackBrief({ language, correctName }).whyTempting,
          nextLookFor:
            trimText(legacyPedagogy?.visualClue) ||
            buildFallbackBrief({ language, correctName }).nextLookFor,
          displayText: legacyExplanation,
          sourceIdsByField: { keyDifference: [], whyTempting: [], nextLookFor: [] },
          support: { level: confidence, sourceIds: [] },
          supportByField: { keyDifference: [], whyTempting: [], nextLookFor: [] },
        }
      : null);

  const supportByField = brief?.supportByField || brief?.sourceIdsByField || {
    keyDifference: [],
    whyTempting: [],
    nextLookFor: [],
  };

  const normalizedBrief = brief
    ? {
        ...brief,
        supportByField,
        sourceIdsByField: supportByField,
        support: brief.support || {
          level: confidence,
          sourceIds: Array.from(new Set(Object.values(supportByField).flat().filter(Boolean))),
        },
      }
    : null;

  return {
    mode: 'brief',
    brief: normalizedBrief,
    sources: normalizedSources,
    confidence,
    fallback: Boolean(data?.fallback),
    traceId: data?.trace_id || data?.traceId || null,
    pairKey: data?.pair_key || data?.pairKey || null,
    severity: data?.severity || null,
  };
};
