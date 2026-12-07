import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { CharacterController } from "../src/js/characters/CharacterController.js";
import { computeSafeEvasiveOffset } from "../src/js/ui/CelebrationModal.js";
import { HallCelebration3D } from "../src/js/animations/HallCelebration3D.js";
import { MemoryHall } from "../src/js/environment/MemoryHall.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

test("world.html contains Stage 03 proposal question, YES/NO buttons, gentle decline, and grand celebration copy", async () => {
  const html = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");
  assert.match(html, /WILL YOU MARRY ME\?/);
  assert.match(html, /YES ❤️/);
  assert.match(html, />NO</);
  assert.match(html, /That's okay\. You can explore our little world\./);
  assert.match(html, /YOU MADE OUR WORLD MORE BEAUTIFUL!/);
  assert.match(html, /HAPPY BIRTHDAY KAYALU/);
  assert.match(html, /A Little Promise From Me\.\.\./);
  assert.match(html, /naan kadaisi varaikkum un kooda iruppen, Kayalu\./);
  assert.match(html, /I'll keep choosing you\. ❤️/);
  assert.match(html, /zoom-in-btn/);
  assert.match(html, /zoom-out-btn/);
});

test("MemoryHall.resolveCameraPosition prevents camera from passing through walls or pillars", () => {
  const origDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 512,
      height: 512,
      getContext: () => ({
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
    const scene = new THREE.Scene();
    const hall = new MemoryHall(scene);

    // Camera trying to go past the right wall (x = +12 > +9.1)
    const target = new THREE.Vector3(7.5, 1.15, 0);
    const desiredPastWall = new THREE.Vector3(12.5, 2.5, 0);
    const safeWall = hall.resolveCameraPosition(target, desiredPastWall);
    assert.ok(safeWall.x <= 8.8, `Expected camera pulled inside wall, got x=${safeWall.x}`);

    // Camera ray passing directly through pillar at (6.85, 3)
    const pillarTarget = new THREE.Vector3(5.0, 1.15, 3.0);
    const desiredBehindPillar = new THREE.Vector3(8.5, 1.5, 3.0);
    const safePillar = hall.resolveCameraPosition(pillarTarget, desiredBehindPillar);
    assert.ok(safePillar.x < 6.85, `Expected camera stopped before pillar, got x=${safePillar.x}`);
  } finally {
    globalThis.document = origDoc;
  }
});

test("CharacterController opens hinged gift box lid and emits inner glow during proposal", () => {
  const scene = new THREE.Scene();
  const mockHall = { resolveMovement: (x, z) => ({ x, z }) };
  const ctrl = new CharacterController(scene, mockHall);

  ctrl.girl = { root: new THREE.Group(), animator: { mixer: new THREE.AnimationMixer(new THREE.Group()), play() {} } };
  ctrl.boy = { root: new THREE.Group(), animator: { mixer: new THREE.AnimationMixer(new THREE.Group()), play() {} } };

  const gift = new THREE.Group();
  const lidPivot = new THREE.Group();
  lidPivot.name = "LidPivot";
  const glowCore = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1));
  glowCore.name = "BoxGlowCore";
  gift.add(lidPivot, glowCore);

  ctrl.giftBox = gift;
  ctrl.giftLidPivot = lidPivot;
  ctrl.giftGlowCore = glowCore;
  ctrl.boxLight = new THREE.PointLight(0xa7f3d0, 0, 7.5);
  ctrl.boxHalo = new THREE.Mesh(new THREE.SphereGeometry(0.1), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0 }));

  ctrl.girlPos.set(0, 0, -36.5);
  ctrl.boyPos.set(-0.6, 0, -35.2);

  let ready = false;
  ctrl.startProposalSequence(() => {
    ready = true;
  });

  for (let i = 0; i < 90; i += 1) {
    ctrl.update(0.04, { x: 0, y: 0 }, 0);
  }

  assert.equal(ready, true);
  assert.equal(ctrl.surprisePhase, "completed");
  assert.ok(ctrl.giftLidPivot.rotation.x < -1.5, `Expected lid open, got ${ctrl.giftLidPivot.rotation.x}`);
  assert.ok(ctrl.boxLight.intensity > 2.5, `Expected inner box light glow, got ${ctrl.boxLight.intensity}`);

  const preCelebrationIntensity = ctrl.boxLight.intensity;
  ctrl.setGiftCelebrationGlow(true);
  for (let i = 0; i < 20; i += 1) {
    ctrl.update(0.04, { x: 0, y: 0 }, 0);
  }
  assert.ok(ctrl.boxLight.intensity > preCelebrationIntensity);
});

test("computeSafeEvasiveOffset keeps NO button inside proposal card & viewport across continuous escape attempts", () => {
  const boundsRect = { left: 16, right: 374, top: 210, bottom: 430 };
  const yesRect = { left: 82, right: 186, top: 325, bottom: 373, width: 104, height: 48 };
  const baseNoRect = { left: 204, right: 282, top: 325, bottom: 373, width: 78, height: 48 };

  let currentOffset = { x: 0, y: 0 };
  for (let i = 0; i < 12; i += 1) {
    const curNoRect = {
      left: baseNoRect.left + currentOffset.x,
      right: baseNoRect.right + currentOffset.x,
      top: baseNoRect.top + currentOffset.y,
      bottom: baseNoRect.bottom + currentOffset.y,
      width: baseNoRect.width,
      height: baseNoRect.height,
    };
    const pointerX = curNoRect.left + curNoRect.width * 0.5;
    const pointerY = curNoRect.top + curNoRect.height * 0.5;

    const offset = computeSafeEvasiveOffset({
      noRect: curNoRect,
      yesRect,
      boundsRect,
      viewportWidth: 390,
      viewportHeight: 844,
      currentOffset,
      pointerX,
      pointerY,
      attemptSeed: ((i * 37) % 100) / 100,
    });

    const nextLeft = baseNoRect.left + offset.x;
    const nextRight = nextLeft + baseNoRect.width;
    const nextTop = baseNoRect.top + offset.y;
    const nextBottom = nextTop + baseNoRect.height;

    assert.ok(nextLeft >= boundsRect.left + 12, `left out of card: ${nextLeft}`);
    assert.ok(nextRight <= boundsRect.right - 12, `right out of card: ${nextRight}`);
    assert.ok(nextTop >= boundsRect.top + 12, `top out of card: ${nextTop}`);
    assert.ok(nextBottom <= boundsRect.bottom - 12, `bottom out of card: ${nextBottom}`);

    const moved = Math.hypot(offset.x - currentOffset.x, offset.y - currentOffset.y);
    assert.ok(moved >= 20, `NO button should continuously escape on attempt ${i + 1}, moved=${moved}`);

    currentOffset = offset;
  }
});

test("HallCelebration3D activates fireworks, confetti, and flower petals without error", () => {
  const origDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 64,
      height: 64,
      getContext: () => ({
        createRadialGradient: () => ({ addColorStop() {} }),
        fillStyle: "",
        fillRect() {},
      }),
    }),
  };

  try {
    const scene = new THREE.Scene();
    const celeb = new HallCelebration3D(scene);
    assert.equal(celeb.group.visible, false);
    celeb.start(new THREE.Vector3(0, 0.6, -36));
    assert.equal(celeb.group.visible, true);
    celeb.update(0.016, 1.0);
    celeb.stop();
    assert.equal(celeb.group.visible, false);
  } finally {
    globalThis.document = origDoc;
  }
});

