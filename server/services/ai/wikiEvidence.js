// server/services/ai/wikiEvidence.js
// EN-first MediaWiki extracts + langlinks (2 parallel requests, surgical section slicing, 0 iNat calls).

import { SmartCache } from '../../../lib/smart-cache.js';

const WIKI_USER_AGENT = 'iNaturaQuizz/2.0 (https://inaturaquizz.com; contact@inaturaquizz.com)';
const WIKI_TIMEOUT_MS = 1500;
const MAX_SPECIES_CHARS = 1500;
const MIN_USEFUL_CHARS = 300;

const wikiArticleCache = new SmartCache({
  max: 300,
  ttl: 24 * 60 * 60 * 1000,
  staleTtl: 72 * 60 * 60 * 1000,
});

const SIMILAR_HEADING_RE = /similar\s+species|confusion|similaire|semblable|vergelijkbare|gelijkende|verwarring|distinguish/i;
const SOUND_HEADING_RE = /\b(?:songs?|calls?|voice|vocal\w*|sounds?|acoustic\w*|voix|chants?|cris?|communication|geluid\w*|zang|roep)\b/i;
const PHOTO_HEADING_RE = /description|identification|morpholog|appearance|plumage|apparence|appareil\s+v[ée]g[ée]tatif|kenmerken|determinatie|uiterlijk|field\s+marks/i;
const HABITAT_HEADING_RE = /habitat|distribution|ecology|range|biotoop|leefgebied|milieu|[ée]cologie|r[ée]partition/i;
const SKIP_HEADING_RE = /etymology|taxonomy|systematics|history|culinary|culture|mythology|references|external\s+links|see\s+also|gallery|notes|bibliography|syst[ée]matique|[ée]tymologie|galerie|r[ée]f[ée]rences|voir\s+aussi|zie\s+ook/i;

function normalizeWhitespace(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function truncateClean(text, maxLen) {
  const clean = normalizeWhitespace(text);
  if (clean.length <= maxLen) return clean;
  const cut = clean.lastIndexOf(' ', maxLen);
  return `${clean.slice(0, cut > maxLen * 0.65 ? cut : maxLen).trim()}…`;
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parse a MediaWiki plain-text extract into `{ lead, sections: [{ heading, body }] }`.
 * @param {string} rawText
 */
export function parseWikiSections(rawText) {
  const text = normalizeWhitespace(rawText);
  if (!text) return { lead: '', sections: [] };

  const headingRegex = /^(={2,4})\s*([^=\n]+?)\s*\1$/gm;
  const matches = [...text.matchAll(headingRegex)];
  if (matches.length === 0) {
    return { lead: text, sections: [] };
  }

  const lead = text.slice(0, matches[0].index).trim();
  const sections = [];
  for (let i = 0; i < matches.length; i += 1) {
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const heading = matches[i][2].trim();
    const body = text.slice(start, end).trim();
    if (body.length >= 25) {
      sections.push({ heading, body });
    }
  }
  return { lead, sections };
}

/**
 * Surgically extract the highest-signal field clues from a Wikipedia plain-text article.
 * Priority:
 *  1. Cross-mention sniper paragraph mentioning the OTHER species in the pair (up to 600 chars)
 *  2. Similar species / confusion section (up to 450 chars)
 *  3. Audio section (sound mode, 650 chars) or Description/Identification section (photo mode, 750 chars)
 *  4. Lead + Habitat/Ecology complement up to 1500 chars total.
 */
export function extractTargetedEvidence(
  rawText,
  { mediaType = 'photo', otherNames = [], maxChars = MAX_SPECIES_CHARS } = {}
) {
  const { lead, sections } = parseWikiSections(rawText);
  if (!lead && sections.length === 0) {
    return { excerpt: '', hasCrossMention: false, matchedSections: [] };
  }

  const chunks = [];
  const usedParagraphs = new Set();
  const matchedSections = [];
  let usedChars = 0;
  let hasCrossMention = false;

  const pushChunk = (label, text, limit) => {
    const remaining = maxChars - usedChars;
    if (remaining < 80) return;
    const clean = truncateClean(text, Math.min(limit, remaining));
    if (!clean || clean.length < 25) return;
    const dedupeKey = clean.slice(0, 90).toLowerCase();
    if (usedParagraphs.has(dedupeKey)) return;
    usedParagraphs.add(dedupeKey);
    const formatted = label ? `[${label}] ${clean}` : clean;
    chunks.push(formatted);
    usedChars += formatted.length + 1;
  };

  // 1. Cross-mention sniper: find paragraphs explicitly mentioning the confused species
  const cleanOtherNames = otherNames
    .map((n) => String(n || '').trim())
    .filter((n) => n.length >= 4);
  if (cleanOtherNames.length > 0) {
    const sniperRe = new RegExp(`\\b(?:${cleanOtherNames.map(escapeRegex).join('|')})\\b`, 'i');
    const allParagraphs = [lead, ...sections.map((s) => s.body)]
      .join('\n\n')
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 30);

    for (const para of allParagraphs) {
      if (sniperRe.test(para)) {
        hasCrossMention = true;
        pushChunk('Comparison', para, 600);
        if (!matchedSections.includes('comparison')) matchedSections.push('comparison');
        break;
      }
    }
  }

  // 2. Similar species / Confusion sections
  for (const sec of sections) {
    if (SIMILAR_HEADING_RE.test(sec.heading)) {
      pushChunk(sec.heading, sec.body, 450);
      if (!matchedSections.includes('similar')) matchedSections.push('similar');
      break;
    }
  }

  // 3. Media-specific primary section (Audio vs Visual)
  const primaryRe = mediaType === 'sound' ? SOUND_HEADING_RE : PHOTO_HEADING_RE;
  const primaryBudget = mediaType === 'sound' ? 650 : 750;
  for (const sec of sections) {
    if (SKIP_HEADING_RE.test(sec.heading)) continue;
    if (primaryRe.test(sec.heading)) {
      pushChunk(sec.heading, sec.body, primaryBudget);
      if (!matchedSections.includes(mediaType === 'sound' ? 'sound' : 'description')) {
        matchedSections.push(mediaType === 'sound' ? 'sound' : 'description');
      }
      break;
    }
  }

  // In sound mode, also add a brief visual/identification fallback if no sound section was found
  if (mediaType === 'sound' && !matchedSections.includes('sound')) {
    for (const sec of sections) {
      if (SKIP_HEADING_RE.test(sec.heading)) continue;
      if (PHOTO_HEADING_RE.test(sec.heading)) {
        pushChunk(sec.heading, sec.body, 450);
        matchedSections.push('description');
        break;
      }
    }
  }

  // 4. Lead + Habitat complement
  if (lead) {
    const firstPara = lead.split(/\n{2,}/)[0] || lead;
    pushChunk('Overview', firstPara, 360);
  }
  for (const sec of sections) {
    if (SKIP_HEADING_RE.test(sec.heading)) continue;
    if (HABITAT_HEADING_RE.test(sec.heading)) {
      pushChunk(sec.heading, sec.body, 320);
      if (!matchedSections.includes('habitat')) matchedSections.push('habitat');
      break;
    }
  }

  return {
    excerpt: chunks.join('\n'),
    hasCrossMention,
    matchedSections,
  };
}

/**
 * Fetch a single Wikipedia plain-text article + langlinks via MediaWiki Action API.
 * Strictly fail-open (never throws on 429, non-JSON, timeout, or missing page).
 */
async function fetchWikiArticle(scientificName, lang, { fetchImpl = globalThis.fetch, logger } = {}) {
  const cleanTitle = String(scientificName || '').trim();
  if (!cleanTitle) return null;

  const cacheKey = `wiki:${lang}:${cleanTitle.toLowerCase()}`;
  const cached = wikiArticleCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const extraLangLinks = lang === 'en' ? '|langlinks&lllimit=50' : '';
  const url =
    `https://${lang}.wikipedia.org/w/api.php?action=query` +
    `&prop=extracts${extraLangLinks}&explaintext=1&redirects=1` +
    `&titles=${encodeURIComponent(cleanTitle)}&format=json`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WIKI_TIMEOUT_MS);

  try {
    const res = await fetchImpl(url, {
      headers: {
        'User-Agent': WIKI_USER_AGENT,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
    if (contentType && !contentType.includes('json')) {
      logger?.debug?.({ lang, cleanTitle, contentType }, 'Non-JSON Wikipedia response ignored');
      return null;
    }

    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {});
    const page = pages[0];
    if (!page || page.missing !== undefined || !page.title) {
      wikiArticleCache.set(cacheKey, null);
      return null;
    }

    const langlinks = {};
    if (Array.isArray(page.langlinks)) {
      for (const ll of page.langlinks) {
        if (ll?.lang && ll['*'] && (ll.lang === 'fr' || ll.lang === 'nl' || ll.lang === 'en')) {
          langlinks[ll.lang] = String(ll['*']);
        }
      }
    }

    const record = {
      lang,
      title: String(page.title),
      extract: typeof page.extract === 'string' ? page.extract : '',
      langlinks,
    };
    wikiArticleCache.set(cacheKey, record);
    return record;
  } catch (err) {
    logger?.debug?.({ lang, cleanTitle, error: err?.message }, 'Wikipedia fetch skipped (fail-open)');
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildWikiUrl(lang, title) {
  if (!title) return null;
  return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
}

/**
 * Collect EN-first Wikipedia evidence + localized clickable sources for a species pair.
 * Runs 2 parallel requests (1 per species), falls back to `{locale}.wikipedia.org` only if EN is missing/stub.
 */
export async function collectPairWikiEvidence(
  correctTaxon,
  wrongTaxon,
  { locale = 'fr', mediaType = 'photo', fetchImpl = globalThis.fetch, logger } = {}
) {
  const safeLocale = ['fr', 'en', 'nl'].includes(locale) ? locale : 'fr';

  const fetchOne = async (taxon, otherTaxon) => {
    const sci = taxon?.name || '';
    if (!sci) {
      return {
        excerpt: '',
        hasCrossMention: false,
        wikiUrl: taxon?.wikipedia_url || null,
        wikiLang: safeLocale,
        wikiTitle: null,
      };
    }

    let article = await fetchWikiArticle(sci, 'en', { fetchImpl, logger });
    let localizedTitle =
      safeLocale === 'en' ? article?.title || null : article?.langlinks?.[safeLocale] || null;

    // Fallback to player's locale Wikipedia ONLY if EN article is missing or a short stub
    if ((!article || article.extract.length < MIN_USEFUL_CHARS) && safeLocale !== 'en') {
      const localArticle = await fetchWikiArticle(sci, safeLocale, { fetchImpl, logger });
      if (localArticle && localArticle.extract.length > (article?.extract?.length || 0)) {
        article = localArticle;
        localizedTitle = localArticle.title;
      }
    }

    const otherNames = [
      otherTaxon?.name,
      otherTaxon?.preferred_common_name,
      otherTaxon?.name_en,
      otherTaxon?.name_fr,
      otherTaxon?.name_nl,
    ].filter(Boolean);

    const extracted = article?.extract
      ? extractTargetedEvidence(article.extract, { mediaType, otherNames })
      : { excerpt: '', hasCrossMention: false, matchedSections: [] };

    const wikiUrl = localizedTitle
      ? buildWikiUrl(safeLocale, localizedTitle)
      : article?.title
        ? buildWikiUrl(article.lang, article.title)
        : taxon?.wikipedia_url || null;

    return {
      excerpt: extracted.excerpt,
      hasCrossMention: extracted.hasCrossMention,
      wikiUrl,
      wikiLang: localizedTitle ? safeLocale : article?.lang || safeLocale,
      wikiTitle: localizedTitle || article?.title || null,
    };
  };

  const [correctWiki, wrongWiki] = await Promise.all([
    fetchOne(correctTaxon, wrongTaxon),
    fetchOne(wrongTaxon, correctTaxon),
  ]);

  const sources = [];
  const addSpeciesSources = (taxon, wiki, prefix) => {
    const labelName = taxon?.preferred_common_name || taxon?.name || 'Species';
    if (wiki.wikiUrl) {
      sources.push({
        id: `${prefix}-wiki`,
        provider: 'wikimedia',
        kind: 'description',
        label: wiki.wikiTitle || labelName,
        url: wiki.wikiUrl,
        lang: wiki.wikiLang,
        snippet: wiki.excerpt ? truncateClean(wiki.excerpt.replace(/^\[[^\]]+\]\s*/, ''), 220) : '',
      });
    }
    if (taxon?.id) {
      sources.push({
        id: `${prefix}-inat`,
        provider: 'inaturalist',
        kind: 'taxonomy',
        label: `${labelName}${taxon.name && taxon.name !== labelName ? ` (${taxon.name})` : ''}`,
        url: `https://www.inaturalist.org/taxa/${taxon.id}`,
        lang: safeLocale,
        snippet: '',
      });
    }
  };

  addSpeciesSources(correctTaxon, correctWiki, 'correct');
  addSpeciesSources(wrongTaxon, wrongWiki, 'wrong');

  return {
    correct: correctWiki,
    wrong: wrongWiki,
    sources,
  };
}

export function clearWikiEvidenceCache() {
  wikiArticleCache.clear();
}
