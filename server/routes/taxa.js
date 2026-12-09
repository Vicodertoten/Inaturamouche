// server/routes/taxa.js
// Routes pour les taxons (autocomplete, detail, batch, species_counts)

import { Router } from 'express';
import { buildCacheKey } from '../../lib/quiz-utils.js';
import { fetchInatJSON, getFullTaxaDetails } from '../services/iNaturalistClient.js';
import { getTaxonByIdLocal } from '../services/corpusStore.js';
import { isTaxonomyIndexReady, searchTaxaLocal } from '../services/taxonomyIndex.js';
import { inatBudget } from '../services/inatBudget.js';
import { autocompleteCache } from '../cache/autocompleteCache.js';
import taxonDetailsCache from '../cache/taxonDetailsCache.js';
import { proxyLimiter } from '../middleware/rateLimiter.js';
import { validate, autocompleteSchema, taxaBatchSchema, speciesCountsSchema, taxonDetailParamsSchema } from '../utils/validation.js';
import { geoParams } from '../utils/helpers.js';
import { sendError } from '../utils/http.js';

const router = Router();

// Autocomplete taxons
router.get('/api/taxa/autocomplete', proxyLimiter, validate(autocompleteSchema), async (req, res) => {
  try {
    const { q, rank, locale = 'fr', name_format = 'vernacular' } = req.valid;
    autocompleteCache.prune();
    const trimmedQuery = String(q).trim();

    // Fast path: local DwC-A SQLite index (<2 ms, 0 iNat API calls)
    let localResults = null;
    if (isTaxonomyIndexReady()) {
      localResults = searchTaxaLocal({
        q: trimmedQuery,
        rank: rank || null,
        locale,
        nameFormat: name_format,
        limit: 10,
      });
      const isSpecificQuery = trimmedQuery.includes(' ') || trimmedQuery.length >= 6;
      if (
        Array.isArray(localResults) &&
        (localResults.length >= 3 ||
          (isSpecificQuery && localResults.length >= 1) ||
          !inatBudget.isCircuitHealthy())
      ) {
        res.set('X-Taxonomy-Source', 'local-sqlite');
        return res.json(localResults);
      }
    }

    const cacheKey = buildCacheKey({
      q: trimmedQuery.toLowerCase(),
      rank,
      locale,
      name_format,
    });
    const out = await autocompleteCache.getOrFetch(
      cacheKey,
      async () => {
        const params = { q: trimmedQuery, is_active: true, per_page: 10, locale };
        if (rank) params.rank = rank;

        const startedAt = Date.now();
        const response = await fetchInatJSON('https://api.inaturalist.org/v1/taxa/autocomplete', params, {
          logger: req.log,
          requestId: req.id,
          label: 'taxa-autocomplete',
        });
        inatBudget.recordLatency(Date.now() - startedAt);
        const initial = Array.isArray(response.results) ? response.results : [];
        if (initial.length === 0) {
          return Array.isArray(localResults) ? localResults : [];
        }

        return initial.map((t) => {
          const displayName = name_format === 'scientific'
            ? t.name
            : (t.preferred_common_name ? `${t.preferred_common_name} (${t.name})` : t.name);
          const ancestorIds = Array.isArray(t.ancestor_ids)
            ? t.ancestor_ids
            : (Array.isArray(t.ancestors) ? t.ancestors.map((a) => a.id).filter(Boolean) : []);
          return {
            id: t.id,
            name: displayName,
            rank: t.rank,
            ancestor_ids: ancestorIds,
          };
        });
      },
      {
        allowStale: true,
        background: true,
        onError: (err) => req.log?.warn({ requestId: req.id, error: err.message }, 'taxa autocomplete refresh failed'),
      }
    );
    res.set('X-Taxonomy-Source', 'inat-live');
    res.json(out);
  } catch (err) {
    req.log?.error({ err, requestId: req.id }, 'Unhandled autocomplete error');
    return sendError(req, res, {
      status: 500,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Internal server error',
    });
  }
});

// Détail d'un taxon
router.get('/api/taxon/:id', proxyLimiter, async (req, res) => {
  try {
    const parsed = taxonDetailParamsSchema.safeParse({ id: req.params.id, locale: req.query.locale });
    if (!parsed.success) {
      return sendError(req, res, {
        status: 400,
        code: 'BAD_REQUEST',
        message: 'Bad request',
        issues: parsed.error.issues,
      });
    }
    const { id, locale } = parsed.data;
    // Fast path: serve from local R2 SQLite corpus (<0.5ms, 0 iNat calls, WebP R2 photo)
    const localTaxon = getTaxonByIdLocal(id, locale);
    if (localTaxon?.default_photo) {
      res.set('X-Taxonomy-Source', 'local-sqlite');
      return res.json(localTaxon);
    }

    taxonDetailsCache.prune();
    const cacheKey = `${id}:${locale}`;
    const cachedEntry = taxonDetailsCache.getEntry(cacheKey);
    if (cachedEntry?.value) {
      if (cachedEntry.isStale) {
        fetchInatJSON(
          `https://api.inaturalist.org/v1/taxa/${id}`,
          { locale },
          { logger: req.log, requestId: req.id, label: 'taxon-detail' }
        )
          .then((freshResp) => {
            const fresh = Array.isArray(freshResp?.results) ? freshResp.results[0] : undefined;
            if (fresh) taxonDetailsCache.set(cacheKey, fresh);
          })
          .catch((refreshErr) => {
            req.log?.warn({ requestId: req.id, error: refreshErr?.message }, 'taxon detail background refresh failed');
          });
      }
      return res.json(cachedEntry.value);
    }

    const response = await fetchInatJSON(
      `https://api.inaturalist.org/v1/taxa/${id}`,
      { locale },
      { logger: req.log, requestId: req.id, label: 'taxon-detail' }
    );
    const result = Array.isArray(response.results) ? response.results[0] : undefined;
    if (!result) {
      return sendError(req, res, {
        status: 404,
        code: 'TAXON_NOT_FOUND',
        message: 'Taxon not found.',
      });
    }
    taxonDetailsCache.set(cacheKey, result);
    res.json(result);
  } catch (err) {
    req.log?.error({ err, requestId: req.id }, 'Unhandled taxon error');
    return sendError(req, res, {
      status: 500,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Internal server error',
    });
  }
});

// Batch de taxons
router.get('/api/taxa', proxyLimiter, validate(taxaBatchSchema), async (req, res) => {
  try {
    const { ids, locale } = req.valid;
    const taxaDetails = await getFullTaxaDetails(ids, locale, { logger: req.log, requestId: req.id }, taxonDetailsCache);
    res.json(taxaDetails);
  } catch (err) {
    req.log?.error({ err, requestId: req.id }, 'Unhandled taxa error');
    return sendError(req, res, {
      status: 500,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Internal server error',
    });
  }
});

// Species counts
router.get('/api/observations/species_counts', proxyLimiter, validate(speciesCountsSchema), async (req, res) => {
  try {
    const {
      taxon_ids,
      include_taxa,
      exclude_taxa,
      place_id,
      nelat,
      nelng,
      swlat,
      swlng,
      d1,
      d2,
      locale,
      per_page,
      page,
    } = req.valid;

    const geo = geoParams({ place_id, nelat, nelng, swlat, swlng });
    const params = {
      locale,
      per_page,
      page,
      verifiable: true,
      quality_grade: 'research',
      ...geo.p,
    };

    if (taxon_ids) params.taxon_id = Array.isArray(taxon_ids) ? taxon_ids.join(',') : taxon_ids;
    if (include_taxa) params.taxon_id = Array.isArray(include_taxa) ? include_taxa.join(',') : include_taxa;
    if (exclude_taxa) params.without_taxon_id = Array.isArray(exclude_taxa) ? exclude_taxa.join(',') : exclude_taxa;
    if (d1) params.d1 = d1;
    if (d2) params.d2 = d2;

    autocompleteCache.prune();
    const cacheKey = buildCacheKey({ species_counts: params });
    const data = await autocompleteCache.getOrFetch(
      cacheKey,
      () =>
        fetchInatJSON('https://api.inaturalist.org/v1/observations/species_counts', params, {
          logger: req.log,
          requestId: req.id,
          label: 'species-counts',
        }),
      {
        ttl: 5 * 60 * 1000,
        staleTtl: 15 * 60 * 1000,
        allowStale: true,
        background: true,
        onError: (err) =>
          req.log?.warn({ requestId: req.id, error: err.message }, 'species_counts cache refresh failed'),
      }
    );
    res.json(data);
  } catch (err) {
    req.log?.error({ err, requestId: req.id }, 'Unhandled species_counts error');
    return sendError(req, res, {
      status: 500,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Internal server error',
    });
  }
});

export default router;
