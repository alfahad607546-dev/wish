import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { handleRequest } from "../scripts/serve.mjs";
import { MEMORY_ZONES } from "../src/js/config/worldConfig.js";
import { VirtualJoystick } from "../src/js/ui/VirtualJoystick.js";
import { CharacterController } from "../src/js/characters/CharacterController.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

async function fetchFromHandler(urlPath) {
  let statusCode = 0;
  let headers = {};
  let body = null;
  await handleRequest(
    { url: urlPath, headers: { host: "localhost" } },
    {
      writeHead(code, hdrs = {}) {
        statusCode = code;
        headers = hdrs;
      },
      end(data) {
        body = data;
      },
    }
  );
  return { statusCode, headers, body };
}

test("world.html includes all required Stage 02 sections and exact copy", async () => {
  const html = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");
  assert.match(html, /WISH/);
  assert.match(html, /Happy Birthday, Kayalu!/);
  assert.match(html, /Kayalu, inniku unakku romba special day\./);
  assert.match(html, /There's Something Special About You/);
  assert.match(html, /Never change the beautiful person you are, Kayalu\. ❤️/);
  assert.doesNotMatch(html, /<textarea/i, "Letter cards must be strictly read-only without textareas");
  assert.doesNotMatch(html, /contenteditable/i, "Letter cards must not be editable");
  assert.match(html, /YOU/);
  assert.match(html, /OUR WORLD/);
  assert.match(html, /Ready to enter our little world\?/);
  assert.match(html, /ENTER OUR WORLD →/);
  assert.match(html, /HAPPY BIRTHDAY KAYALU/);
  assert.match(html, /You make our little world beautiful\./);
  assert.match(html, /final-birthday-message/);
  assert.match(html, /A Little Promise From Me\.\.\./);
  assert.match(html, /virtual-joystick/);
  assert.match(html, /photo-viewer-modal/);
});

test("MEMORY_ZONES defines all 5 memory areas and 10 replaceable photos", () => {
  assert.deepEqual(
    MEMORY_ZONES.map((z) => z.title),
    [
      "OUR FIRST MEMORIES",
      "LITTLE MOMENTS",
      "FAVOURITE PHOTOS",
      "SPECIAL DAYS",
      "FOREVER MEMORIES",
    ]
  );
  const totalPhotos = MEMORY_ZONES.reduce((sum, z) => sum + z.photos.length, 0);
  assert.equal(totalPhotos, 10);
});

test("static server serves Stage 02 GLB models, Three.js modules, and all memory photos", async () => {
  const routes = [
    "/world.html",
    "/src/css/world.css",
    "/src/js/worldMain.js",
    "/node_modules/three/build/three.module.js",
    "/node_modules/three/examples/jsm/loaders/GLTFLoader.js",
    "/public/assets/models/boy.glb",
    "/public/assets/models/girl.glb",
    "/public/assets/models/gift-box.glb",
    ...MEMORY_ZONES.flatMap((z) =>
      z.photos.filter((p) => Boolean(p.src)).map((p) => p.src.replace(/^\./, ""))
    ),
  ];

  for (const r of routes) {
    const res = await fetchFromHandler(r);
    assert.equal(res.statusCode, 200, `Expected HTTP 200 for ${r}`);
    if (r.endsWith(".glb")) {
      assert.equal(res.headers["Content-Type"], "model/gltf-binary");
      // Binary glTF magic header: "glTF"
      assert.equal(Buffer.from(res.body).subarray(0, 4).toString("ascii"), "glTF");
    }
    if (r.endsWith(".png")) {
      assert.equal(res.headers["Content-Type"], "image/png");
      assert.deepEqual(Array.from(new Uint8Array(res.body).slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);
    }
    if (r.endsWith(".jpg") || r.endsWith(".jpeg")) {
      assert.equal(res.headers["Content-Type"], "image/jpeg");
      assert.deepEqual(Array.from(new Uint8Array(res.body).slice(0, 3)), [0xff, 0xd8, 0xff]);
    }
  }
});

test("VirtualJoystick processes WASD/Arrow keys and normalizes diagonal movement", () => {
  const listeners = new Map();
  const origWin = globalThis.window;
  globalThis.window = {
    addEventListener: (t, fn) => listeners.set(t, fn),
    removeEventListener: (t) => listeners.delete(t),
  };

  try {
    const joystick = new VirtualJoystick(null, null);
    listeners.get("keydown")({ key: "w", target: null });
    listeners.get("keydown")({ key: "d", target: null });
    const diag = joystick.getInputVector();
    assert.ok(Math.abs(Math.hypot(diag.x, diag.y) - 1) < 1e-6);
    assert.ok(diag.x > 0 && diag.y > 0);

    listeners.get("keyup")({ key: "w" });
    listeners.get("keyup")({ key: "d" });
    assert.deepEqual(joystick.getInputVector(), { x: 0, y: 0 });

    joystick.setEnabled(false);
    listeners.get("keydown")({ key: "ArrowUp", target: null });
    assert.deepEqual(joystick.getInputVector(), { x: 0, y: 0 });
    joystick.destroy();
  } finally {
    globalThis.window = origWin;
  }
});

test("CharacterController moves Girl, follows with Boy without overlap, and completes kneeling proposal", () => {
  const scene = new THREE.Scene();
  const mockHall = {
    resolveMovement(x, z) {
      return {
        x: Math.max(-8, Math.min(8, x)),
        z: Math.max(-40, Math.min(14, z)),
      };
    },
  };

  const ctrl = new CharacterController(scene, mockHall);
  ctrl.girl = { root: new THREE.Group(), animator: { mixer: new THREE.AnimationMixer(new THREE.Group()), play() {} } };
  ctrl.boy = { root: new THREE.Group(), animator: { mixer: new THREE.AnimationMixer(new THREE.Group()), play() {} } };
  ctrl.giftBox = new THREE.Group();

  const startZ = ctrl.girlPos.z;
  for (let i = 0; i < 45; i += 1) {
    ctrl.update(0.03, { x: 0, y: 1 }, 0); // Move forward (-Z)
  }
  assert.ok(ctrl.girlPos.z < startZ - 3, "Girl should walk forward");
  assert.ok(ctrl.boyPos.z < 13.3 - 2, "Boy should follow Girl forward");

  const separation = Math.hypot(ctrl.boyPos.x - ctrl.girlPos.x, ctrl.boyPos.z - ctrl.girlPos.z);
  assert.ok(separation >= 1.0, `Characters should not overlap, got separation=${separation}`);

  // Trigger final kneeling proposal sequence when both enter the Sanctuary dais
  let proposalFired = false;
  ctrl.girlPos.set(0, 0, -36.5);
  ctrl.boyPos.set(-0.9, 0, -35.0);
  ctrl.startProposalSequence(() => {
    proposalFired = true;
  });

  for (let i = 0; i < 120; i += 1) {
    ctrl.update(0.04, { x: 0, y: 0 }, 0);
  }

  assert.equal(ctrl.surprisePhase, "completed");
  assert.equal(proposalFired, true);
  assert.equal(ctrl.giftBox.visible, true);
});
