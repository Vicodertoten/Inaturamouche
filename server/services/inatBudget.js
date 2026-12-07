// server/services/inatBudget.js
// Adaptive Token-Bucket Budget Governor + Hard Global Guard (RPM + UTC Daily Cap)
// for guaranteed 0% iNaturalist API rate-limit exceedance.
// Priority P1: user-facing custom packs & rare autocomplete misses.
// Priority P2: opportunistic background Fresh Live Drip on official dynamic packs.

import { config } from '../config/index.js';
import { inatCircuitBreaker, registerInatHardQuotaGate } from './iNaturalistClient.js';

const LATENCY_WINDOW_SIZE = 20;
const DRIP_MAX_P95_LATENCY_MS = 1500;
const DRIP_MIN_TOKEN_RATIO = 0.5;
const ONE_MINUTE_MS = 60 * 1000;

function utcDayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function secondsUntilNextUtcDay(ms) {
  const dt = new Date(ms);
  const nextDay = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() + 1);
  return Math.max(60, Math.ceil((nextDay - ms) / 1000));
}

export class InatBudgetGovernor {
  constructor({
    rpm = config.inatBudgetRpm,
    burst = config.inatBudgetBurst,
    hardRpmCap = config.inatHardRpmCap,
    hardDailyCap = config.inatHardDailyCap,
    liveDripEnabled = config.liveDripEnabled,
    nowFn = () => Date.now(),
  } = {}) {
    this.rpm = Math.max(1, Number(rpm) || 18);
    this.capacity = Math.max(1, Number(burst) || 6);
    this.hardRpmCap = Math.max(1, Number(hardRpmCap) || 35);
    this.hardDailyCap = Math.max(1, Number(hardDailyCap) || 8000);
    this.refillRatePerMs = this.rpm / ONE_MINUTE_MS;
    this.tokens = this.capacity;
    this.lastRefillAt = nowFn();
    this.liveDripEnabled = Boolean(liveDripEnabled);
    this.nowFn = nowFn;
    this.recentLatencies = [];
    this.hardMinuteTimestamps = [];
    this.dailyUtcKey = utcDayKey(this.lastRefillAt);
    this.dailyCount = 0;
    this.stats = {
      p1Granted: 0,
      p1Denied: 0,
      p2Granted: 0,
      p2Denied: 0,
      hardRpmDenied: 0,
      hardDailyDenied: 0,
    };
  }

  _rollDailyWindow(now) {
    const today = utcDayKey(now);
    if (today !== this.dailyUtcKey) {
      this.dailyUtcKey = today;
      this.dailyCount = 0;
    }
  }

  _pruneMinuteWindow(now) {
    const cutoff = now - ONE_MINUTE_MS;
    while (this.hardMinuteTimestamps.length > 0 && this.hardMinuteTimestamps[0] <= cutoff) {
      this.hardMinuteTimestamps.shift();
    }
  }

  resetHardGlobalCounters() {
    this.hardMinuteTimestamps = [];
    this.dailyUtcKey = utcDayKey(this.nowFn());
    this.dailyCount = 0;
  }

  /**
   * Enforce strict global ceiling (HARD_RPM_CAP & HARD_DAILY_CAP) on EVERY outgoing iNat API call.
   * Immediately rejects without queuing when exhausted so Fly 256 MB never accumulates blocked sockets.
   *
   * @returns {{ allowed: true } | { allowed: false, reason: 'rpm_cap'|'daily_cap', retryAfterSec: number }}
   */
  consumeHardGlobalQuota() {
    const now = this.nowFn();
    this._rollDailyWindow(now);
    this._pruneMinuteWindow(now);

    if (this.dailyCount >= this.hardDailyCap) {
      this.stats.hardDailyDenied += 1;
      return {
        allowed: false,
        reason: 'daily_cap',
        retryAfterSec: secondsUntilNextUtcDay(now),
      };
    }

    if (this.hardMinuteTimestamps.length >= this.hardRpmCap) {
      this.stats.hardRpmDenied += 1;
      const oldest = this.hardMinuteTimestamps[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + ONE_MINUTE_MS - now) / 1000));
      return {
        allowed: false,
        reason: 'rpm_cap',
        retryAfterSec,
      };
    }

    this.hardMinuteTimestamps.push(now);
    this.dailyCount += 1;
    return { allowed: true };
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
    const now = this.nowFn();
    this.refill();
    this._rollDailyWindow(now);
    this._pruneMinuteWindow(now);
    if (!this.isCircuitHealthy()) return false;
    if (this.getP95LatencyMs() > DRIP_MAX_P95_LATENCY_MS) return false;
    // Also cut P2 drip whenever daily quota > 70% or hard RPM > 50%
    if (this.dailyCount >= this.hardDailyCap * 0.7) return false;
    if (this.hardMinuteTimestamps.length >= this.hardRpmCap * 0.5) return false;
    return this.tokens >= this.capacity * DRIP_MIN_TOKEN_RATIO && this.tokens >= 1;
  }

  /**
   * Attempt to consume 1 adaptive iNat API budget token (P1/P2).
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
    const now = this.nowFn();
    this.refill();
    this._rollDailyWindow(now);
    this._pruneMinuteWindow(now);
    return {
      rpmLimit: this.rpm,
      capacity: this.capacity,
      tokensAvailable: Number(this.tokens.toFixed(2)),
      hardRpmCap: this.hardRpmCap,
      hardRpmUsed: this.hardMinuteTimestamps.length,
      hardDailyCap: this.hardDailyCap,
      dailyUsed: this.dailyCount,
      dailyUtcKey: this.dailyUtcKey,
      p95LatencyMs: Math.round(this.getP95LatencyMs()),
      circuitHealthy: this.isCircuitHealthy(),
      dripAllowed: this.canRunLiveDrip(),
      stats: { ...this.stats },
    };
  }
}

export const inatBudget = new InatBudgetGovernor();
registerInatHardQuotaGate(() => inatBudget.consumeHardGlobalQuota());

export default inatBudget;
