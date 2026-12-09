import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTargetedEvidence,
  collectPairWikiEvidence,
  clearWikiEvidenceCache,
} from '../server/services/ai/wikiEvidence.js';
import {
  COACH_PROMPT_VERSION,
  calculateSeverity,
  findCommonAncestor,
  resolveThinkingConfig,
  buildCoachPrompt,
  validateCoachOutput,
} from '../server/services/ai/coachPrompt.js';
import {
  recordExplanationFeedback,
  resetExplanationCacheForTests,
} from '../server/services/ai/explanationCache.js';
import {
  generateCustomExplanation,
  resolveTaxaForCoach,
  resetCoachServiceStateForTests,
} from '../server/services/ai/coachService.js';

const MARSH_TIT = {
  id: 144815,
  name: 'Poecile palustris',
  preferred_common_name: 'Mésange nonnette',
  rank: 'species',
  iconic_taxon_id: 3,
  ancestors: [
    { id: 3, rank: 'class', name: 'Aves' },
    { id: 13514, rank: 'family', name: 'Paridae' },
    { id: 144351, rank: 'genus', name: 'Poecile' },
  ],
};

const WILLOW_TIT = {
  id: 144816,
  name: 'Poecile montanus',
  preferred_common_name: 'Mésange boréale',
  rank: 'species',
  iconic_taxon_id: 3,
  ancestors: [
    { id: 3, rank: 'class', name: 'Aves' },
    { id: 13514, rank: 'family', name: 'Paridae' },
    { id: 144351, rank: 'genus', name: 'Poecile' },
  ],
};

const BLACKBIRD = {
  id: 12716,
  name: 'Turdus merula',
  preferred_common_name: 'Merle noir',
  rank: 'species',
  iconic_taxon_id: 3,
  ancestors: [
    { id: 3, rank: 'class', name: 'Aves' },
    { id: 12700, rank: 'family', name: 'Turdidae' },
    { id: 12705, rank: 'genus', name: 'Turdus' },
  ],
};

test('extractTargetedEvidence prioritizes cross-mention sniper and media-specific sections', () => {
  const article = `
The marsh tit is a small passerine bird in the tit family Paridae.

== Etymology ==
Named in Latin from palustris meaning marshy. Lots of historical trivia that should be skipped.

== Description ==
The marsh tit has a glossy black cap, a small neat black bib, and uniform brown wings without a pale panel.

=== Similar species ===
It is very similar to the willow tit (Poecile montanus), which has a duller matte cap and a pale secondary wing panel.

== Songs and calls ==
Its characteristic explosive "pitchou" call immediately distinguishes it from the nasal "tchee-tchee" of the willow tit.
`;

  const photoRes = extractTargetedEvidence(article, {
    mediaType: 'photo',
    otherNames: ['Poecile montanus', 'willow tit'],
  });
  assert.equal(photoRes.hasCrossMention, true);
  assert.match(photoRes.excerpt, /Poecile montanus/);
  assert.match(photoRes.excerpt, /glossy black cap/);
  assert.doesNotMatch(photoRes.excerpt, /historical trivia/);
  assert.ok(photoRes.excerpt.length <= 1550);

  const soundRes = extractTargetedEvidence(article, {
    mediaType: 'sound',
    otherNames: ['Poecile montanus', 'willow tit'],
  });
  assert.match(soundRes.excerpt, /pitchou/i);
});

test('collectPairWikiEvidence uses EN-first + langlinks and fails open on 429 plain text', async () => {
  clearWikiEvidenceCache();

  const mockFetch = async (url) => {
    if (String(url).includes('en.wikipedia.org') && String(url).includes('Poecile%20palustris')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          query: {
            pages: {
              123: {
                title: 'Marsh tit',
                extract:
                  'Marsh tit overview.\n\n== Description ==\nGlossy black cap and neat bib, unlike Poecile montanus which shows a pale wing panel.',
                langlinks: [{ lang: 'fr', '*': 'Mésange nonnette' }],
              },
            },
          },
        }),
      };
    }
    // Simulate Wikimedia 429 plain text on the second species
    return {
      ok: false,
      status: 429,
      headers: new Headers({ 'content-type': 'text/plain' }),
      text: async () => 'You are making too many requests to the API.',
    };
  };

  const res = await collectPairWikiEvidence(MARSH_TIT, WILLOW_TIT, {
    locale: 'fr',
    mediaType: 'photo',
    fetchImpl: mockFetch,
  });

  assert.equal(res.correct.hasCrossMention, true);
  assert.equal(res.correct.wikiUrl, 'https://fr.wikipedia.org/wiki/M%C3%A9sange_nonnette');
  assert.equal(res.wrong.excerpt, '');
  assert.ok(res.sources.some((s) => s.provider === 'wikimedia' && s.url.includes('fr.wikipedia.org')));
  assert.ok(res.sources.some((s) => s.provider === 'inaturalist'));
});

test('resolveThinkingConfig adapts to severity, regen flag, and Gemini model family', () => {
  assert.equal(calculateSeverity(MARSH_TIT, WILLOW_TIT), 'CLOSE');
  assert.equal(findCommonAncestor(MARSH_TIT, WILLOW_TIT)?.name, 'Poecile');
  assert.equal(calculateSeverity(MARSH_TIT, BLACKBIRD), 'MEDIUM');

  assert.deepEqual(
    resolveThinkingConfig('gemini-3.5-flash-lite', { severity: 'CLOSE', isRegen: false }),
    { thinkingLevel: 'low' }
  );
  assert.deepEqual(
    resolveThinkingConfig('gemini-3.5-flash-lite', { severity: 'MEDIUM', isRegen: false }),
    { thinkingLevel: 'minimal' }
  );
  assert.deepEqual(
    resolveThinkingConfig('gemini-3.5-flash-lite', { severity: 'HUGE', isRegen: true }),
    { thinkingLevel: 'low' }
  );
  assert.deepEqual(
    resolveThinkingConfig('gemini-2.5-flash-lite', { severity: 'CLOSE', isRegen: true }),
    { thinkingBudget: 0 }
  );
});

test('buildCoachPrompt switches cleanly between photo and sound directives and validates output', () => {
  const soundPrompt = buildCoachPrompt({
    correctTaxon: MARSH_TIT,
    wrongTaxon: WILLOW_TIT,
    locale: 'fr',
    mediaType: 'sound',
    severity: 'CLOSE',
    isRegen: true,
  });
  assert.match(soundPrompt.systemInstruction, /AUDIO identification/i);
  assert.match(soundPrompt.systemInstruction, /rated unhelpful/i);

  // Rejects ambiguous pronouns
  assert.equal(
    validateCoachOutput(
      JSON.stringify({
        key_difference: "Le premier a une calotte noire brillante alors que l'autre a un miroir pâle.",
        why_tempting: 'Deux espèces proches du même genre.',
        next_look_for: 'Regarde bien la calotte.',
      })
    ),
    null
  );

  const ok = validateCoachOutput(
    JSON.stringify({
      key_difference: 'La Mésange nonnette a une calotte noire brillante, la Mésange boréale une calotte mate.',
      why_tempting: 'La Mésange nonnette et la Mésange boréale partagent presque le même plumage gris-brun.',
      next_look_for: 'Vérifie la petite bavette nette et le cri explosif « pitchou » de la Mésange nonnette.',
    })
  );
  assert.ok(ok);
  assert.match(ok.keyDifference, /Mésange nonnette/);
});

test('coachService deduplicates concurrent misses (single-flight), uses x-goog-api-key header, and serves cache hits unlimited', async () => {
  resetExplanationCacheForTests();
  resetCoachServiceStateForTests();
  clearWikiEvidenceCache();

  let geminiCalls = 0;
  let capturedHeaders = null;
  let capturedBody = null;

  const mockFetch = async (url, init) => {
    if (String(url).includes('wikipedia.org')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ query: { pages: {} } }),
      };
    }
    if (String(url).includes('generativelanguage.googleapis.com')) {
      geminiCalls += 1;
      capturedHeaders = init.headers;
      capturedBody = JSON.parse(init.body);
      await new Promise((r) => setTimeout(r, 25));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      key_difference:
                        'La Mésange nonnette a une calotte brillante et une petite bavette, la Mésange boréale un panneau alaire pâle.',
                      why_tempting:
                        'La Mésange nonnette et la Mésange boréale sont des espèces jumelles presque identiques de loin.',
                      next_look_for:
                        'Observe le contraste de l’aile uniforme et la calotte luisante de la Mésange nonnette.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const opts = {
    mediaType: 'photo',
    clientIp: '203.0.113.10',
    _deps: {
      fetchImpl: mockFetch,
      apiKey: 'test-key-secret',
      aiModel: 'gemini-3.5-flash-lite',
      aiDailyGlobalCap: 1,
      isPgReadyFn: () => false,
    },
  };

  // Fire 4 simultaneous misses (Daily Challenge burst) -> must trigger ONLY 1 Gemini call!
  const results = await Promise.all([
    generateCustomExplanation(MARSH_TIT, WILLOW_TIT, 'fr', null, opts),
    generateCustomExplanation(MARSH_TIT, WILLOW_TIT, 'fr', null, opts),
    generateCustomExplanation(MARSH_TIT, WILLOW_TIT, 'fr', null, opts),
    generateCustomExplanation(MARSH_TIT, WILLOW_TIT, 'fr', null, opts),
  ]);

  assert.equal(geminiCalls, 1);
  assert.equal(capturedHeaders['x-goog-api-key'], 'test-key-secret');
  assert.deepEqual(capturedBody.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
  assert.equal(results[0].fallback, false);

  // Subsequent call hits cache EVEN THOUGH dailyGlobalCap (1) is now reached!
  const hit = await generateCustomExplanation(MARSH_TIT, WILLOW_TIT, 'fr', null, opts);
  assert.equal(hit.fallback, false);
  assert.equal(hit.cacheSource, 'memory-cache');
  assert.equal(geminiCalls, 1);

  // A DIFFERENT uncached pair hits dailyGlobalCap=1 and returns a clean deterministic fallback (no error)
  const capped = await generateCustomExplanation(MARSH_TIT, BLACKBIRD, 'fr', null, opts);
  assert.equal(capped.fallback, true);
  assert.deepEqual(capped.reasonCodes, ['GLOBAL_DAILY_CAP_REACHED']);
  assert.equal(geminiCalls, 1);
});

test('recordExplanationFeedback flags needs_regen once at >=3 majority downvotes, never loops after regen', async () => {
  resetExplanationCacheForTests();
  resetCoachServiceStateForTests();
  clearWikiEvidenceCache();

  const mockFetch = async (url) => {
    if (String(url).includes('wikipedia.org')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ query: { pages: {} } }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    key_difference:
                      'Le Merle noir a un plumage sombre uniforme et un bec jaune chez le mâle, contrairement à la Mésange nonnette.',
                    why_tempting: 'Un contre-jour peut masquer les couleurs du Merle noir et de la Mésange nonnette.',
                    next_look_for: 'Observe la grande taille et la longue queue du Merle noir.',
                  }),
                },
              ],
            },
          },
        ],
      }),
    };
  };

  const deps = {
    fetchImpl: mockFetch,
    apiKey: 'test-key',
    aiModel: 'gemini-3.5-flash-lite',
    aiDailyGlobalCap: 100,
    isPgReadyFn: () => false,
  };

  await generateCustomExplanation(BLACKBIRD, MARSH_TIT, 'fr', null, { _deps: deps });

  // 3 downvotes -> needsRegen = true (regenCount was 0)
  await recordExplanationFeedback({ correctId: BLACKBIRD.id, wrongId: MARSH_TIT.id, mediaType: 'photo', locale: 'fr', vote: 'down' }, { isPgReadyFn: () => false });
  await recordExplanationFeedback({ correctId: BLACKBIRD.id, wrongId: MARSH_TIT.id, mediaType: 'photo', locale: 'fr', vote: 'down' }, { isPgReadyFn: () => false });
  const third = await recordExplanationFeedback({ correctId: BLACKBIRD.id, wrongId: MARSH_TIT.id, mediaType: 'photo', locale: 'fr', vote: 'down' }, { isPgReadyFn: () => false });
  assert.equal(third.needsRegen, true);
  assert.equal(third.needsReview, false);

  // Next call regenerates ONCE (regenCount becomes 1)
  const regenerated = await generateCustomExplanation(BLACKBIRD, MARSH_TIT, 'fr', null, { _deps: deps });
  assert.equal(regenerated.cacheSource, 'gemini');

  // 3 more downvotes -> needsReview = true, needsRegen stays false (no infinite loop!)
  await recordExplanationFeedback({ correctId: BLACKBIRD.id, wrongId: MARSH_TIT.id, mediaType: 'photo', locale: 'fr', vote: 'down' }, { isPgReadyFn: () => false });
  await recordExplanationFeedback({ correctId: BLACKBIRD.id, wrongId: MARSH_TIT.id, mediaType: 'photo', locale: 'fr', vote: 'down' }, { isPgReadyFn: () => false });
  const afterRegen = await recordExplanationFeedback({ correctId: BLACKBIRD.id, wrongId: MARSH_TIT.id, mediaType: 'photo', locale: 'fr', vote: 'down' }, { isPgReadyFn: () => false });
  assert.equal(afterRegen.needsRegen, false);
  assert.equal(afterRegen.needsReview, true);
});

test('Lot 4A: coach prompt v2.1 enforces warm French tutoiement and resolveTaxaForCoach handles Map returns', async () => {
  assert.equal(COACH_PROMPT_VERSION, 'v2.1');
  const frPrompt = buildCoachPrompt({
    correctTaxon: MARSH_TIT,
    wrongTaxon: WILLOW_TIT,
    locale: 'fr',
    mediaType: 'photo',
    severity: 'CLOSE',
  });
  assert.match(frPrompt.systemInstruction, /informal "tu"/i);

  const enPrompt = buildCoachPrompt({
    correctTaxon: MARSH_TIT,
    wrongTaxon: WILLOW_TIT,
    locale: 'en',
    mediaType: 'photo',
    severity: 'CLOSE',
  });
  assert.doesNotMatch(enPrompt.systemInstruction, /informal "tu"/i);

  // resolveTaxaForCoach should properly read Map returned by getTaxaDetailsLocal without calling iNat
  const fakeMap = new Map([
    [String(MARSH_TIT.id), MARSH_TIT],
    [String(WILLOW_TIT.id), WILLOW_TIT],
  ]);
  let inatCalled = false;
  const resolved = await resolveTaxaForCoach(MARSH_TIT.id, WILLOW_TIT.id, 'fr', {
    getTaxonByIdLocalFn: () => null,
    getTaxaDetailsLocalFn: (ids) => {
      const m = new Map();
      for (const id of ids) {
        if (fakeMap.has(String(id))) m.set(String(id), fakeMap.get(String(id)));
      }
      return m;
    },
    getFullTaxaDetailsFn: async () => {
      inatCalled = true;
      return [];
    },
  });
  assert.equal(inatCalled, false);
  assert.equal(resolved.correctTaxon?.name, MARSH_TIT.name);
  assert.equal(resolved.wrongTaxon?.name, WILLOW_TIT.name);
});
