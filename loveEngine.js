/**
 * Pure state machine and smooth interpolation engine for the 100% Love Meter.
 */

export const DEFAULT_CONFIG = Object.freeze({
  tapIncrement: 9,
  decayDelayMs: 420,
  decayRatePerSec: 11.5,
  smoothSpeed: 14,
  unlockThreshold: 99.6,
});

export function clampPercentage(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

export function createLoveEngine(overrides = {}) {
  const config = { ...DEFAULT_CONFIG, ...overrides };

  let value = 0;
  let target = 0;
  let unlocked = false;
  let lastTapTime = -Infinity;

  function registerTap(nowMs = performance.now()) {
    if (unlocked) {
      return getSnapshot();
    }

    lastTapTime = nowMs;
    const base = Math.max(value, target);
    target = clampPercentage(base + config.tapIncrement);
    return getSnapshot();
  }

  function step(nowMs, dtSeconds) {
    if (unlocked) {
      return getSnapshot();
    }

    const safeDt = Math.max(0, Math.min(dtSeconds, 0.1));
    const idleMs = nowMs - lastTapTime;

    if (lastTapTime !== -Infinity && idleMs > config.decayDelayMs && target > 0) {
      target = clampPercentage(target - config.decayRatePerSec * safeDt);
    }

    const alpha = 1 - Math.exp(-config.smoothSpeed * safeDt);
    value = clampPercentage(value + (target - value) * alpha);

    if (target >= 100 && value >= config.unlockThreshold) {
      value = 100;
      target = 100;
      unlocked = true;
    } else if (value < 0.05 && target === 0) {
      value = 0;
    }

    return getSnapshot();
  }

  function getSnapshot() {
    return {
      value,
      target,
      displayPercent: unlocked ? 100 : Math.min(100, Math.round(value)),
      unlocked,
    };
  }

  function reset() {
    value = 0;
    target = 0;
    unlocked = false;
    lastTapTime = -Infinity;
  }

  return {
    registerTap,
    step,
    getSnapshot,
    reset,
  };
}

