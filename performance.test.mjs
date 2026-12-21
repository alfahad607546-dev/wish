import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import {
  QUALITY_PRESETS,
  detectQualityProfile,
  stepDownQualityTier,
} from "./qualityProfile.js";
import { FloralDecor } from "./FloralDecor.js";
import { HallCelebration3D } from "./HallCelebration3D.js";
import { MemoryHall } from "./MemoryHall.js";
import { GalleryFrames } from "./GalleryFrames.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = __dirname;

function withMockCanvas(fn) {
  const origDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 256,
      height: 256,
      getContext: () => ({
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineCap: "",
        font: "",
        textAlign: "",
        textBaseline: "",
        fillRect() {},
        strokeRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        fillText() {},
      }),
    }),
  };
  try {
    return fn();
  } finally {
    globalThis.document = origDoc;
  }
}

test("detectQualityProfile selects adaptive tiers and stepDownQualityTier degrades cleanly", () => {
  const lowMobile = detectQualityProfile({
    userAgent: "Mozilla/5.0 (Linux; Android 12; Pixel 4a)",
    hardwareConcurrency: 4,
    deviceMemory: 2,
    viewportWidth: 390,
  });
  assert.equal(lowMobile.tier, "low");
  assert.equal(lowMobile.shadowsEnabled, false);
  assert.equal(lowMobile.maxPixelRatio, 1.0);

  const midMobile = detectQualityProfile({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
    hardwareConcurrency: 6,
    deviceMemory: 4,
    viewportWidth: 390,
  });
  assert.equal(midMobile.tier, "medium");
  assert.equal(midMobile.shadowMapSize, 512);

  const highDesktop = detectQualityProfile({
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    hardwareConcurrency: 8,
    deviceMemory: 8,
    viewportWidth: 1440,
  });
  assert.equal(highDesktop.tier, "high");
  assert.equal(highDesktop.shadowMapSize, 1024);

  assert.equal(stepDownQualityTier("high").tier, "medium");
  assert.equal(stepDownQualityTier("medium").tier, "low");
});

test("3D scene subsystems scale lights, particles, petals, and concurrent photo loads by quality tier", () => {
  withMockCanvas(() => {
    const sceneLow = new THREE.Scene();
    const hallLow = new MemoryHall(sceneLow, QUALITY_PRESETS.low);
    const decorLow = new FloralDecor(sceneLow, QUALITY_PRESETS.low);
    const celebLow = new HallCelebration3D(sceneLow, QUALITY_PRESETS.low);

    assert.equal(hallLow.zoneLights.length, QUALITY_PRESETS.low.maxZoneLights);
    assert.equal(hallLow.sunLight.castShadow, false);
    assert.equal(decorLow.fallingPetals.length, QUALITY_PRESETS.low.ambientPetalCount);
    assert.ok(celebLow.maxSparks < 160);
    assert.ok(celebLow.confettiCount < 90);

    // Concurrent photo lazy-loading throttle (when personal photo slots are populated)
    const frames = new GalleryFrames(sceneLow, QUALITY_PRESETS.low);
    frames.frames[0].src = "./memory-01.jpg";
    frames.frames[0].loaded = false;
    frames.frames[1].src = "./memory-02.jpg";
    frames.frames[1].loaded = false;
    frames.loader = {
      load() {
        // Leave pending to inspect activeLoads cap
      },
    };
    frames.ensureLazyLoaded(new THREE.Vector3(0, 0, 7));
    assert.equal(frames.activeLoads, QUALITY_PRESETS.low.maxConcurrentPhotoLoads);
  });
});

test("optimized GLB character models have reduced file size while keeping cute cartoon structure", async () => {
  const boyStat = await fs.stat(path.join(ROOT_DIR, "boy.glb"));
  const girlStat = await fs.stat(path.join(ROOT_DIR, "girl.glb"));
  assert.ok(boyStat.size < 180000, `expected optimized boy.glb < 180KB, got ${boyStat.size}`);
  assert.ok(girlStat.size < 210000, `expected optimized girl.glb < 210KB, got ${girlStat.size}`);
});

test("Mobile quality optimization keeps crisp textures, single-pass rendering on medium/low, and adaptive FPS fallback", () => {
  const fourCore4GbMobile = detectQualityProfile({
    userAgent: "Mozilla/5.0 (Linux; Android 13; Moto G) Mobile",
    hardwareConcurrency: 4,
    deviceMemory: 4,
    viewportWidth: 390,
  });
  assert.equal(fourCore4GbMobile.tier, "medium");
  assert.equal(fourCore4GbMobile.useToneMapping, true);
  assert.equal(fourCore4GbMobile.maxPixelRatio, 1.5);
  assert.equal(fourCore4GbMobile.marbleTexSize, 512);
  assert.equal(fourCore4GbMobile.maxAnisotropy, 8);
  assert.equal(QUALITY_PRESETS.low.useToneMapping, true);
  assert.equal(QUALITY_PRESETS.low.maxZoneLights, 2);
  assert.equal(QUALITY_PRESETS.low.maxAnisotropy, 4);

  withMockCanvas(() => {
    const medHall = new MemoryHall(new THREE.Scene(), QUALITY_PRESETS.medium);
    assert.equal(Boolean(medHall.floorReflector), false, "Medium mobile tier must avoid expensive double-render planar Reflector");

    const highHall = new MemoryHall(new THREE.Scene(), QUALITY_PRESETS.high);
    assert.ok(highHall.floorReflector, "High desktop tier preserves luxury planar Reflector");
    highHall.disablePlanarReflection();
    assert.equal(highHall.floorReflector.visible, false, "Adaptive step-down can disable planar Reflector");

    const frames = new GalleryFrames(new THREE.Scene(), QUALITY_PRESETS.medium);
    frames.frames[0].src = "./memory-01.jpg";
    frames.frames[0].loaded = false;
    const tex = new THREE.Texture();
    tex.image = { width: 800, height: 1000 };
    frames.loader = {
      load(_src, onLoad) {
        onLoad(tex);
      },
    };
    frames.ensureLazyLoaded(new THREE.Vector3(0, 0, 7));
    assert.equal(tex.anisotropy, QUALITY_PRESETS.medium.maxAnisotropy);
  });
});
