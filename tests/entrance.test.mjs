import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { GrandEntranceDoor } from "../src/js/environment/GrandEntranceDoor.js";
import { CharacterController } from "../src/js/characters/CharacterController.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

test("world.html includes grand entrance prompt text and OPEN THE DOOR button", async () => {
  const html = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");
  assert.match(html, /A beautiful little world is waiting for you\.\.\./);
  assert.match(html, /OPEN THE DOOR/);
  assert.match(html, /entrance-prompt-panel/);
});

test("GrandEntranceDoor handles react, hinges rotate monotonically with quintic easing, and light/rays emerge smoothly", () => {
  const scene = new THREE.Scene();
  const door = new GrandEntranceDoor(scene);

  assert.equal(door.leftHinge.rotation.y, 0);
  assert.equal(door.rightHinge.rotation.y, 0);
  assert.equal(door.isOpened, false);

  door.startOpening();

  // Phase 1: check handle depresses smoothly in the first 0.45s
  for (let i = 0; i < 15; i += 1) {
    door.update(0.03, i * 0.03);
  }
  assert.ok(door.leftHandlePivot.rotation.z < -0.15, "left handle should depress smoothly");
  assert.ok(door.rightHandlePivot.rotation.z > 0.15, "right handle should depress smoothly");

  // Phase 2: check monotonic, jitter-free symmetric hinge rotation through 3.7s total
  let prevLeft = door.leftHinge.rotation.y;
  let prevRight = door.rightHinge.rotation.y;

  for (let i = 15; i < 145; i += 1) {
    door.update(0.028, i * 0.028);
    const l = door.leftHinge.rotation.y;
    const r = door.rightHinge.rotation.y;
    assert.ok(l >= prevLeft - 1e-9, `left hinge jittered backward: ${l} < ${prevLeft}`);
    assert.ok(r <= prevRight + 1e-9, `right hinge jittered backward: ${r} > ${prevRight}`);
    assert.ok(Math.abs(l + r) < 1e-6, "doors must rotate symmetrically in opposite directions");
    prevLeft = l;
    prevRight = r;
  }

  assert.equal(door.isOpened, true);
  assert.ok(Math.abs(door.leftHinge.rotation.y - 1.68) < 1e-4, "left door should settle at 1.68 rad");
  assert.ok(Math.abs(door.rightHinge.rotation.y + 1.68) < 1e-4, "right door should settle at -1.68 rad");
  assert.ok(Math.abs(door.leftHandlePivot.rotation.z) < 1e-4, "handle should return cleanly");
  assert.ok(door.innerLight.intensity > 3.5, "warm doorway light should emerge from inside");
  assert.ok(door.volumetricRayMat.opacity > 0.05, "volumetric light rays should emerge");
  assert.equal(door.sparkPoints.visible, true);

  door.resetClosed();
  assert.equal(door.leftHinge.rotation.y, 0);
  assert.equal(door.rightHinge.rotation.y, 0);
  assert.equal(door.volumetricRayMat.opacity, 0);
  assert.equal(door.isOpened, false);
});

test("CharacterController stands outside entrance, walks through open doorway, and transitions to exploring", () => {
  const scene = new THREE.Scene();
  const mockHall = { resolveMovement: (x, z) => ({ x, z }) };
  const ctrl = new CharacterController(scene, mockHall);

  ctrl.girl = { root: new THREE.Group(), animator: { mixer: new THREE.AnimationMixer(new THREE.Group()), play() {} } };
  ctrl.boy = { root: new THREE.Group(), animator: { mixer: new THREE.AnimationMixer(new THREE.Group()), play() {} } };

  ctrl.placeOutsideEntrance();
  assert.equal(ctrl.surprisePhase, "outside_waiting");
  assert.ok(ctrl.girlPos.z > 15.8, "Girl should stand outside closed door");
  assert.ok(ctrl.boyPos.z > ctrl.girlPos.z, "Boy should stand slightly behind Girl");

  let entered = false;
  ctrl.startEnteringHall(() => {
    entered = true;
  });
  assert.equal(ctrl.surprisePhase, "entering_hall");

  for (let i = 0; i < 120; i += 1) {
    ctrl.update(0.04, { x: 0, y: 0 }, 0);
  }

  assert.equal(entered, true);
  assert.equal(ctrl.surprisePhase, "exploring");
  assert.ok(ctrl.girlPos.z <= 12.4, "Girl should have entered the hall");
  assert.ok(ctrl.boyPos.z <= 13.7, "Boy should have followed into the hall");
});
