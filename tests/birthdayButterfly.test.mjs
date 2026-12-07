import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  evalCubicBezier,
  evalCubicBezierTangent,
  shortestAngleDeltaDeg,
  BirthdayButterflyExperience,
} from "../src/js/animations/BirthdayButterfly.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

test("world.html renders personalized Kayalvizhi birthday heading, flowers, and butterfly stage while preserving letters", async () => {
  const html = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");
  assert.match(html, /HAPPY BIRTHDAY/);
  assert.match(html, /id="birthday-name"/);
  assert.match(html, /aria-label="KAYALVIZHI"/);
  assert.match(html, /Happy Birthday Kayalu!/);
  assert.match(html, /id="birthday-butterfly-stage"/);

  const flowerSlots = html.match(/data-flower-slot=/g) || [];
  assert.equal(flowerSlots.length, 5, "Should place 5 delicate non-overcrowded flowers near selected letters");

  // Preserve Three Letters & cards
  assert.match(html, /Three Letters For You/);
  assert.match(html, /data-letter-card="wish"/);
  assert.match(html, /data-letter-card="you"/);
  assert.match(html, /data-letter-card="our-world"/);
});

test("Cubic Bezier flight path helper maintains exact endpoints and C1 tangents", () => {
  const p0 = { x: -80, y: 50 };
  const p1 = { x: 40, y: 90 };
  const p2 = { x: 220, y: 110 };
  const p3 = { x: 340, y: 130 };

  assert.deepEqual(evalCubicBezier(p0, p1, p2, p3, 0), p0);
  assert.deepEqual(evalCubicBezier(p0, p1, p2, p3, 1), p3);

  const t0 = evalCubicBezierTangent(p0, p1, p2, p3, 0);
  assert.deepEqual(t0, { x: 3 * (p1.x - p0.x), y: 3 * (p1.y - p0.y) });

  assert.equal(shortestAngleDeltaDeg(350, 10), 20);
  assert.equal(shortestAngleDeltaDeg(10, 350), -20);
});

test("BirthdayButterflyExperience steps cleanly from entering -> exploring -> approaching -> feeding -> cruising", () => {
  const exp = new BirthdayButterflyExperience();
  exp.stageRect = { left: 0, top: 0, width: 1200, height: 800 };
  exp.headingBox = { x: 600, y: 150, width: 480, height: 70 };
  exp.flowers = [
    { id: 0, x: 420, y: 120, bloomed: false, bloomProgress: 0, bloomDelaySec: 0, bendDeg: 0, bendVel: 0, petalRipple: 0, petalRippleVel: 0, nectarIntensity: 0 },
    { id: 1, x: 760, y: 135, bloomed: false, bloomProgress: 0, bloomDelaySec: 0, bendDeg: 0, bendVel: 0, petalRipple: 0, petalRippleVel: 0, nectarIntensity: 0 },
  ];
  exp.metricsDirty = false;
  exp.curve = {
    p0: { x: -80, y: 50 },
    p1: { x: 140, y: 95 },
    p2: { x: 380, y: 105 },
    p3: { x: 520, y: 120 },
    startAlt: 42,
    endAlt: 24,
    arcAmp: 10,
  };
  exp.pos = { x: -80, y: 50, alt: 42 };
  exp.vel = { x: 185, y: 16 };
  exp.state = "entering";
  exp.stateElapsed = 0;
  exp.stateDuration = 1.2;

  const seenStates = new Set([exp.state]);
  let maxBendOnFeed = 0;
  let maxLegExtend = 0;
  let maxProboscis = 0;
  let maxFlightFreq = 0;
  let minFeedFreq = Infinity;

  let timeSec = 0;
  const dt = 1 / 60;
  for (let i = 0; i < 60 * 9; i += 1) {
    timeSec += dt;
    exp.updateFlowers(dt, timeSec);
    exp.updateButterfly(dt, timeSec);
    seenStates.add(exp.state);

    if (exp.state === "entering" || exp.state === "cruising") {
      maxFlightFreq = Math.max(maxFlightFreq, exp.wingFreq);
    }
    if (exp.state === "feeding") {
      maxBendOnFeed = Math.max(maxBendOnFeed, Math.abs(exp.activeFlower.bendDeg));
      maxLegExtend = Math.max(maxLegExtend, exp.legExtend);
      maxProboscis = Math.max(maxProboscis, exp.proboscisExtend);
      minFeedFreq = Math.min(minFeedFreq, exp.wingFreq);
    }
  }

  assert.ok(seenStates.has("entering"), "Should enter from outside screen");
  assert.ok(seenStates.has("exploring"), "Should explore around letters");
  assert.ok(seenStates.has("approaching"), "Should approach a selected flower");
  assert.ok(seenStates.has("feeding"), "Should land and collect nectar");
  assert.ok(seenStates.has("cruising"), "Should take off and fly toward another flower");
  assert.ok(exp.flowers.every((f) => f.bloomProgress === 1), "All flowers should bloom");
  assert.ok(maxBendOnFeed > 2.5, `Flower stem should bend subtly on landing (got ${maxBendOnFeed})`);
  assert.ok(maxLegExtend > 0.9, "Butterfly legs should extend to touch flower on landing");
  assert.ok(maxProboscis > 0.7, "Proboscis should extend softly during nectar collection");
  assert.ok(minFeedFreq < maxFlightFreq * 0.5, "Wings should slow down softly when perched");
});
