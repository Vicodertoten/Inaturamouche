// server/routes/health.js
// Route de health check

import { Router } from 'express';

const router = Router();

router.get('/healthz', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  return res.json({ ok: true });
});

export default router;
