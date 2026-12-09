// server/routes/health.js
// Route de health check

import { Router } from 'express';
import { getCorpusStoreStatus } from '../services/corpusStore.js';
import { getTaxonomyIndexStatus } from '../services/taxonomyIndex.js';
import { getSimilarityStoreStatus } from '../services/similarityStore.js';
import { inatBudget } from '../services/inatBudget.js';
import { isPgReady } from '../db/pgPool.js';

const router = Router();

router.get('/healthz', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  const corpus = getCorpusStoreStatus();
  const taxonomy = getTaxonomyIndexStatus();
  const similarity = getSimilarityStoreStatus();
  const budget = inatBudget.getSnapshot();
  res.set('X-Corpus-Ready', corpus.ready ? '1' : '0');
  res.set('X-Corpus-Obs', String(corpus.observationsCount || 0));
  res.set('X-Taxonomy-Ready', taxonomy.ready ? '1' : '0');
  res.set('X-Similarity-Ready', similarity.ready ? '1' : '0');
  res.set('X-Postgres-Ready', isPgReady() ? '1' : '0');
  res.set('X-Inat-Drip', budget.dripAllowed ? '1' : '0');
  res.set('X-Inat-Daily-Used', String(budget.dailyUsed || 0));
  return res.json({ ok: true });
});

export default router;
