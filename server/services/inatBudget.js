// server/services/inatBudget.js
// Adaptive Token-Bucket Budget Governor for polite, latency-aware iNaturalist API usage.
// Priority P1: user-facing custom packs & rare autocomplete misses.
// Priority P2: opportunistic background Fresh Live Drip on official dynamic packs.

import { config } from '../config/index.js';
import { inatCircuitBreaker } from './iNaturalistClient.js';

const LATENCY_WINDOW_SIZE = 20;
const DRIP_MAX_P95_LATENCY_MS = 1500;
const DRIP_MIN_TOKEN_RATIO = 0.5;

export class InatBudgetGovernor {
  constructor({
    rpm = config.inatBudgetRpm,
    burst = config.inatBudgetBurst,
    liveDripEnabled = config.liveDripEnabled,
    nowFn = () => Date.now(),
  } = {}) {
    this.rpm = Math.max(1, Number(rpm) || 18);
    this.capacity = Math.max(1, Number(burst) || 6);
    this.refillRatePerMs = this.rpm / 60000;
    this.tokens = this.capacity;
    this.lastRefillAt = nowFn();
    this.liveDripEnabled = Boolean(liveDripEnabled);
    this.nowFn = nowFn;
    this.recentLatencies = [];
    this.stats = {
      p1Granted: 0,
      p1Denied: 0,
      p2Granted: 0,
      p2Denied: 0,
    };
  }

  refill() {
    const now = this.nowFn();
    const elapsed = Math.max(0, now - this.lastRefillAt);
    if (elapsed > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillRatePerMs);
      this.lastRefillAt = now;
    }
  }

  recordLatency(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value < 0) return;
    this.recentLatencies.push(value);
    if (this.recentLatencies.length > LATENCY_WINDOW_SIZE) {
      this.recentLatencies.shift();
    }
  }

  getP95LatencyMs() {
    if (this.recentLatencies.length === 0) return 0;
    const sorted = this.recentLatencies.slice().sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    return sorted[idx];
  }

  isCircuitHealthy() {
    const state = inatCircuitBreaker?.state;
    return !state || state === 'closed';
  }

  canRunLiveDrip() {
    if (!this.liveDripEnabled) return false;
    this.refill();
    if (!this.isCircuitHealthy()) return false;
    if (this.getP95LatencyMs() > DRIP_MAX_P95_LATENCY_MS) return false;
    return this.tokens >= this.capacity * DRIP_MIN_TOKEN_RATIO && this.tokens >= 1;
  }

  /**
   * Attempt to consume 1 iNat API budget token.
   *
   * @param {'P1'|'P2'} [priority='P1']
   * @returns {boolean}
   */
  tryAcquire(priority = 'P1') {
    this.refill();
    if (!this.isCircuitHealthy()) {
      if (priority === 'P2') this.stats.p2Denied += 1;
      else this.stats.p1Denied += 1;
      return false;
    }

    if (priority === 'P2') {
      if (!this.canRunLiveDrip()) {
        this.stats.p2Denied += 1;
        return false;
      }
      this.tokens -= 1;
      this.stats.p2Granted += 1;
      return true;
    }

    if (this.tokens >= 1) {
      this.tokens -= 1;
      this.stats.p1Granted += 1;
      return true;
    }

    this.stats.p1Denied += 1;
    return false;
  }

  getSnapshot() {
    this.refill();
    return {
      rpmLimit: this.rpm,
      capacity: this.capacity,
      tokensAvailable: Number(this.tokens.toFixed(2)),
      p95LatencyMs: Math.round(this.getP95LatencyMs()),
      circuitHealthy: this.isCircuitHealthy(),
      dripAllowed: this.canRunLiveDrip(),
      stats: { ...this.stats },
    };
  }
}

export const inatBudget = new InatBudgetGovernor();

export default inatBudget;
