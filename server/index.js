// server/index.js
// Point d'entrée de l'application

import { createApp } from './app.js';
import { config } from './config/index.js';
import { warmDefaultObservationPool, warmPackPools } from './services/warmup.js';
import { hydrateQuestionCacheFromDisk } from './services/observationPoolStore.js';
import { hydratePackPreviewsFromDisk } from './routes/pack-preview.js';
import { syncFromR2Manifest } from './services/corpusStore.js';
import { initPgPool, closePgPool } from './db/pgPool.js';
import {
  startConfusionTelemetryScheduler,
  stopConfusionTelemetryScheduler,
  flushPlayerConfusions,
} from './services/confusionTelemetry.js';

const { app, logger } = createApp();

// Warn if HMAC secret is not configured
if (!config.roundHmacSecret || config.roundHmacSecret.trim().length === 0) {
  const msg = '⚠️  ROUND_HMAC_SECRET is not set — round signatures use a weak dev default. Set it in .env for production!';
  if (config.nodeEnv === 'production') {
    throw new Error(msg);
  }
  console.warn(msg);
}

// Démarrer le serveur seulement si pas en mode test
if (config.nodeEnv !== 'test') {
  const hydrationPromise = Promise.all([
    hydrateQuestionCacheFromDisk({ logger }).catch((err) => {
      logger.warn({ error: err?.message }, 'Observation pool disk hydration failed');
    }),
    hydratePackPreviewsFromDisk({ logger }).catch((err) => {
      logger.warn({ error: err?.message }, 'Pack preview disk hydration failed');
    }),
    syncFromR2Manifest({ logger }).catch((err) => {
      logger.warn({ error: err?.message }, 'Initial R2 manifest sync failed');
    }),
    initPgPool({ logger })
      .then((connected) => {
        if (connected) startConfusionTelemetryScheduler({ logger });
      })
      .catch((err) => {
        logger.warn({ error: err?.message }, 'Initial Postgres init failed');
      }),
  ]);

  if (config.corpusR2Enabled || config.taxonomyDbEnabled) {
    const manifestTimer = setInterval(() => {
      void syncFromR2Manifest({ logger });
    }, config.manifestRefreshMs);
    if (typeof manifestTimer.unref === 'function') manifestTimer.unref();
  }

  if (config.enableStartupWarmup) {
    let warmupInFlight = false;

    const runWarmupCycle = async () => {
      if (warmupInFlight) return;
      warmupInFlight = true;
      try {
        await hydrationPromise;
        await warmDefaultObservationPool({ logger });
        await warmPackPools({ logger });
      } catch (_) {
        // best effort
      } finally {
        warmupInFlight = false;
      }
    };

    const startupTimer = setTimeout(() => {
      void runWarmupCycle();
    }, config.startupWarmupDelayMs);
    if (typeof startupTimer.unref === 'function') startupTimer.unref();

    if (config.warmupIntervalMs > 0) {
      const periodicTimer = setInterval(() => {
        void runWarmupCycle();
      }, config.warmupIntervalMs);
      if (typeof periodicTimer.unref === 'function') periodicTimer.unref();
    }
  } else {
    logger.info('Startup warmup disabled (ENABLE_STARTUP_WARMUP=false)');
  }
  const server = app.listen(config.port, () => {
    logger.info(`Serveur iNaturaQuizz démarré sur le port ${config.port}`);
  });

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      logger.error(`Port ${config.port} est déjà utilisé. Terminez le processus qui l'utilise ou définissez la variable d'environnement PORT pour en choisir un autre.`);
      process.exit(1);
    }
    logger.error('Erreur du serveur non gérée:', err);
    throw err;
  });

  const handleShutdown = async (signal) => {
    logger.info({ signal }, 'Shutting down gracefully...');
    stopConfusionTelemetryScheduler();
    await flushPlayerConfusions({ logger }).catch(() => {});
    await closePgPool().catch(() => {});
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGTERM', () => void handleShutdown('SIGTERM'));
  process.once('SIGINT', () => void handleShutdown('SIGINT'));
}

// Export pour les tests
export default app;
