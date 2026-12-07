import test from "node:test";
import assert from "node:assert/strict";
import { clampPercentage, createLoveEngine } from "../src/js/loveEngine.js";

test("clampPercentage bounds values between 0 and 100", () => {
  assert.equal(clampPercentage(-15), 0);
  assert.equal(clampPercentage(0), 0);
  assert.equal(clampPercentage(42.5), 42.5);
  assert.equal(clampPercentage(125), 100);
  assert.equal(clampPercentage(Number.NaN), 0);
});

test("starts at 0% and increases smoothly on tap", () => {
  const engine = createLoveEngine();
  assert.equal(engine.getSnapshot().displayPercent, 0);
  assert.equal(engine.getSnapshot().unlocked, false);

  engine.registerTap(1000);
  const afterStep = engine.step(1050, 0.05);
  assert.ok(afterStep.value > 0);
  assert.ok(afterStep.value <= 100);
  assert.equal(afterStep.unlocked, false);
});

test("gradually decreases when user stops tapping and increases again on new tap", () => {
  const engine = createLoveEngine({
    tapIncrement: 20,
    decayDelayMs: 300,
    decayRatePerSec: 15,
    smoothSpeed: 20,
  });

  engine.registerTap(1000);
  for (let t = 1016; t <= 1250; t += 16) {
    engine.step(t, 0.016);
  }
  const peak = engine.getSnapshot().value;
  assert.ok(peak > 15, `expected peak > 15, got ${peak}`);

  // Wait past decayDelayMs without tapping
  for (let t = 1266; t <= 2200; t += 16) {
    engine.step(t, 0.016);
  }
  const decayed = engine.getSnapshot().value;
  assert.ok(decayed < peak - 3, `expected decay from ${peak}, got ${decayed}`);
  assert.ok(decayed >= 0);

  // Tap again and verify it rises
  engine.registerTap(2216);
  for (let t = 2232; t <= 2400; t += 16) {
    engine.step(t, 0.016);
  }
  const recovered = engine.getSnapshot().value;
  assert.ok(recovered > decayed + 5, `expected recovery > ${decayed}, got ${recovered}`);
});

test("never drops below 0% even after extended idle decay", () => {
  const engine = createLoveEngine();
  engine.registerTap(0);
  for (let t = 16; t <= 10000; t += 50) {
    const snap = engine.step(t, 0.05);
    assert.ok(snap.value >= 0);
    assert.ok(snap.displayPercent >= 0);
  }
  assert.equal(engine.getSnapshot().displayPercent, 0);
});

test("freezes permanently at 100% once unlocked", () => {
  const engine = createLoveEngine();
  let t = 0;
  for (let i = 0; i < 16; i += 1) {
    t += 80;
    engine.registerTap(t);
    for (let j = 0; j < 5; j += 1) {
      t += 16;
      engine.step(t, 0.016);
    }
  }

  for (let j = 0; j < 30; j += 1) {
    t += 16;
    engine.step(t, 0.016);
  }

  const unlockedSnap = engine.getSnapshot();
  assert.equal(unlockedSnap.unlocked, true);
  assert.equal(unlockedSnap.displayPercent, 100);
  assert.equal(unlockedSnap.value, 100);

  // Even after long idle, counter stays frozen at 100%
  for (let j = 0; j < 100; j += 1) {
    t += 50;
    engine.step(t, 0.05);
  }
  const frozenSnap = engine.getSnapshot();
  assert.equal(frozenSnap.unlocked, true);
  assert.equal(frozenSnap.displayPercent, 100);
  assert.equal(frozenSnap.value, 100);
});

