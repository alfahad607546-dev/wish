import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { CharacterController } from "./CharacterController.js";
import { MemoryHall } from "./MemoryHall.js";
import { FireflySystem } from "./FireflySystem.js";
import { QUALITY_PRESETS } from "./qualityProfile.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = __dirname;

function withMockCanvas(fn) {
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
    return fn();
  } finally {
    globalThis.document = origDoc;
  }
}

test("world.html and source files contain zero LOVE LIGHTS ON text or dialogue while keeping proposal panel", async () => {
  const html = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");
  const worldMain = await fs.readFile(path.join(ROOT_DIR, "worldMain.js"), "utf8");
  const ctrlSrc = await fs.readFile(path.join(ROOT_DIR, "CharacterController.js"), "utf8");

  assert.doesNotMatch(html, /LOVE LIGHTS ON/i);
  assert.doesNotMatch(html, /boy-speech-bubble/);
  assert.doesNotMatch(worldMain, /LOVE LIGHTS ON/i);
  assert.doesNotMatch(ctrlSrc, /LOVE LIGHTS ON/i);
  assert.match(html, /WILL YOU MARRY ME\?/);
});

test("CharacterController automatically triggers lighting transition when face-to-face before kneeling", () => {
  const scene = new THREE.Scene();
  const ctrl = new CharacterController(scene, { resolveMovement: (x, z) => ({ x, z }) });
  const played = [];
  ctrl.girl = {
    root: new THREE.Group(),
    animator: { mixer: new THREE.AnimationMixer(new THREE.Group()), play: (n) => played.push(`girl:${n}`) },
  };
  ctrl.boy = {
    root: new THREE.Group(),
    animator: { mixer: new THREE.AnimationMixer(new THREE.Group()), play: (n) => played.push(`boy:${n}`) },
  };

  ctrl.girlPos.set(0, 0, -36.5);
  ctrl.boyPos.set(-0.5, 0, -35.3);

  let lightingTriggered = 0;
  let readyCount = 0;
  ctrl.startProposalSequence(
    () => {
      readyCount += 1;
    },
    () => {
      lightingTriggered += 1;
    }
  );

  // Transition should not trigger before boy reaches face-to-face position
  ctrl.update(0.04, { x: 0, y: 0 }, 0);
  assert.equal(lightingTriggered, 0);
  assert.equal(ctrl.surprisePhase, "approaching");

  for (let i = 0; i < 40 && lightingTriggered === 0; i += 1) {
    ctrl.update(0.04, { x: 0, y: 0 }, 0);
  }
  assert.equal(lightingTriggered, 1);
  assert.equal(ctrl.surprisePhase, "lighting_transition");
  assert.equal(readyCount, 0);

  for (let i = 0; i < 70; i += 1) {
    ctrl.update(0.04, { x: 0, y: 0 }, 0);
  }
  assert.equal(ctrl.surprisePhase, "completed");
  assert.equal(readyCount, 1);
  assert.ok(played.includes("boy:kneel"));
});

test("MemoryHall dims normal hall lights first and then turns ON decorative proposal stage lights", () => {
  withMockCanvas(() => {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xeef6f1);
    scene.fog = new THREE.Fog(0xeef6f1, 24, 65);
    const hall = new MemoryHall(scene, QUALITY_PRESETS.high);

    const dayHemi = hall.hemiLight.intensity;
    const dayZone = hall.zoneLights[0].light.intensity;

    hall.setProposalNightMode(true);

    // Early phase: hall lights start dimming before spotlights peak
    for (let i = 0; i < 12; i += 1) {
      hall.update(i * 0.05, -36.5, 0.05);
    }
    const midHemi = hall.hemiLight.intensity;
    const midSpot = hall.proposalStageSpots[0].light.intensity;
    assert.ok(midHemi < dayHemi * 0.65, "Hall lights should dim early in transition");

    // Full transition: hall stays softly twilight, stage spotlights and bulbs glow brightly
    for (let i = 12; i < 110; i += 1) {
      hall.update(i * 0.05, -36.5, 0.05);
    }
    assert.ok(hall.proposalDimFactor > 0.9, "Hall dim factor should converge near 1");
    assert.ok(hall.hemiLight.intensity < dayHemi * 0.35, "Ambient hall light should be dimmed");
    assert.ok(hall.hemiLight.intensity > 0.1, "Hall should stay softly visible, not pitch black");
    assert.ok(hall.zoneLights[0].light.intensity < dayZone * 0.2, "Hall gallery zone lights should dim");
    assert.ok(hall.proposalStageSpots[0].light.intensity > midSpot + 3.0, "Spotlights turn ON after hall dims");
  });
});

test("FireflySystem animates unsynchronized particles clear of couple face volume", () => {
  const scene = new THREE.Scene();
  const fireflies = new FireflySystem(scene, QUALITY_PRESETS.high);
  assert.equal(fireflies.points.visible, false);

  const stageCenter = new THREE.Vector3(0, 0, -36.5);
  const coupleCenter = new THREE.Vector3(0, 0.85, -36.5);
  fireflies.setCenter(stageCenter, coupleCenter);
  fireflies.setActive(true);
  assert.equal(fireflies.points.visible, true);

  for (let i = 0; i < 40; i += 1) {
    fireflies.update(0.05, i * 0.05);
  }
  assert.ok(fireflies.opacity > 0.75, "Fireflies should fade in smoothly");

  const posArr = fireflies.geometry.attributes.position.array;
  for (let i = 0; i < fireflies.count; i += 1) {
    const x = posArr[i * 3];
    const y = posArr[i * 3 + 1];
    const z = posArr[i * 3 + 2];
    const distHoriz = Math.hypot(x - coupleCenter.x, z - coupleCenter.z);
    if (y > 0.72 && y < 1.68) {
      assert.ok(distHoriz >= 1.14, `Firefly ${i} entered face keep-out radius (${distHoriz})`);
    }
  }
});

test("Male recipient mode makes Girl approach Boy, kneel with gift box, and share boy.glb Kneel bones cleanly", async () => {
  const scene = new THREE.Scene();
  const ctrl = new CharacterController(scene, { resolveMovement: (x, z) => ({ x, z }) }, { recipientGender: "male" });
  const played = [];
  ctrl.girl = {
    root: new THREE.Group(),
    animator: { mixer: new THREE.AnimationMixer(new THREE.Group()), play: (n) => played.push(`girl:${n}`) },
  };
  ctrl.boy = {
    root: new THREE.Group(),
    animator: { mixer: new THREE.AnimationMixer(new THREE.Group()), play: (n) => played.push(`boy:${n}`) },
  };
  ctrl.giftBox = new THREE.Group();

  // Boy is player-controlled; Girl companion stands behind before proposal begins
  ctrl.boyPos.set(0.2, 0, -35.8);
  ctrl.girlPos.set(-0.6, 0, -34.2);

  let lightingTriggered = 0;
  let proposalReady = 0;
  ctrl.startProposalSequence(
    () => {
      proposalReady += 1;
    },
    () => {
      lightingTriggered += 1;
    }
  );

  // During approach, Girl walks while Boy holds idle facing Girl
  ctrl.update(0.04, { x: 0, y: 0 }, 0);
  assert.equal(ctrl.surprisePhase, "approaching");
  assert.ok(played.includes("girl:walk"));
  assert.ok(!played.includes("boy:walk"));

  for (let i = 0; i < 60 && lightingTriggered === 0; i += 1) {
    ctrl.update(0.04, { x: 0, y: 0 }, 0);
  }
  assert.equal(lightingTriggered, 1);
  assert.equal(ctrl.surprisePhase, "lighting_transition");

  for (let i = 0; i < 75; i += 1) {
    ctrl.update(0.04, { x: 0, y: 0 }, 0);
  }
  assert.equal(ctrl.surprisePhase, "completed");
  assert.equal(proposalReady, 1);
  assert.ok(played.includes("girl:kneel"), "Female initiator must play kneel/proposal gesture when recipient is male");
  assert.equal(played.includes("boy:kneel"), false, "Male player must NOT kneel when recipient is male");

  // Gift box is positioned in front of Girl (initiator), and faces Boy
  const distGiftToGirl = Math.hypot(ctrl.giftBox.position.x - ctrl.girlPos.x, ctrl.giftBox.position.z - ctrl.girlPos.z);
  const distGiftToBoy = Math.hypot(ctrl.giftBox.position.x - ctrl.boyPos.x, ctrl.giftBox.position.z - ctrl.boyPos.z);
  assert.ok(distGiftToGirl < 0.65 && distGiftToBoy > 0.75, "Gift box must be held in front of proposing Girl");

  // Verify boy.glb Kneel clip channels target shared skeleton bone names present in girl.glb
  const boyBuf = await fs.readFile(path.join(ROOT_DIR, "boy.glb"));
  const girlBuf = await fs.readFile(path.join(ROOT_DIR, "girl.glb"));
  const parse = (buf) => JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString("utf8"));
  const boyJson = parse(boyBuf);
  const girlJson = parse(girlBuf);
  const kneel = boyJson.animations.find((a) => a.name.toLowerCase() === "kneel");
  assert.ok(kneel, "boy.glb must contain Kneel animation");
  const girlBones = new Set(girlJson.nodes.map((n) => n.name).filter(Boolean));
  for (const ch of kneel.channels) {
    const targetName = boyJson.nodes[ch.target.node]?.name;
    assert.ok(girlBones.has(targetName), `girl.glb must share bone '${targetName}' for Kneel animation retargeting`);
  }
});
