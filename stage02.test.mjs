import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { handleRequest } from "./serve.mjs";
import { MEMORY_ZONES } from "./worldConfig.js";
import { VirtualJoystick } from "./VirtualJoystick.js";
import { CharacterController } from "./CharacterController.js";
import {
  canLockOrientation,
  computeResponsiveCameraSettings,
  exitLandscapeFullscreen,
  getViewportMetrics,
  isMobileDevice,
  isPortraitOrientation,
  tryEnterPortraitMode,
} from "./mobileLandscape.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = __dirname;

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
  assert.match(html, /Happy Birthday, Someone Special!/);
  assert.match(html, /Someone Special, inniku unakku romba special day\./);
  assert.match(html, /There's Something Special About You/);
  assert.match(html, /Never change the beautiful person you are, Someone Special\. ❤️/);
  assert.doesNotMatch(html, /<textarea/i, "Letter cards must be strictly read-only without textareas");
  assert.doesNotMatch(html, /contenteditable/i, "Letter cards must not be editable");
  assert.match(html, /YOU/);
  assert.match(html, /OUR WORLD/);
  assert.match(html, /Ready to enter our little world\?/);
  assert.match(html, /ENTER OUR WORLD →/);
  assert.match(html, /HAPPY BIRTHDAY SOMEONE SPECIAL/);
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
    "/world.css",
    "/worldMain.js",
    "/three.module.js",
    "/three-gltf-loader.js",
    "/boy.glb",
    "/girl.glb",
    "/gift-box.glb",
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

test("Mobile landscape detection, Screen Orientation / Fullscreen API, and fallback overlay work across Android Chrome, iPhone Safari, and Desktop", async () => {
  // 1. Desktop (even narrow browser window with no touch) must NOT trigger mobile landscape overlay/lock
  assert.equal(
    isMobileDevice({
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
      maxTouchPoints: 0,
      innerWidth: 500,
      innerHeight: 800,
      matchMedia: () => ({ matches: false }),
    }),
    false
  );

  // 2. Android Chrome, iPhone Safari, and iPadOS Safari all detected accurately
  assert.equal(
    isMobileDevice({
      userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36",
      maxTouchPoints: 5,
      innerWidth: 412,
      innerHeight: 915,
    }),
    true
  );
  assert.equal(
    isMobileDevice({
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
      maxTouchPoints: 5,
      innerWidth: 390,
      innerHeight: 844,
    }),
    true
  );
  assert.equal(
    isMobileDevice({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15",
      maxTouchPoints: 5,
      innerWidth: 820,
      innerHeight: 1180,
      matchMedia: () => ({ matches: true }),
    }),
    true
  );

  // 3. Orientation & viewport metrics respond dynamically across rotation (even if canvas still holds old clientWidth)
  const portraitWin = { innerWidth: 390, innerHeight: 844 };
  const landscapeWin = { innerWidth: 844, innerHeight: 390 };
  assert.equal(isPortraitOrientation(portraitWin), true);
  assert.equal(isPortraitOrientation(landscapeWin), false);
  assert.deepEqual(getViewportMetrics(landscapeWin, { clientWidth: 390, clientHeight: 844 }), {
    width: 844,
    height: 390,
    aspect: 844 / 390,
  });

  // 4. Desktop skips portrait orientation lock completely
  let lockCalls = 0;
  const desktopAttempt = await tryEnterPortraitMode({
    win: {
      innerWidth: 1280,
      innerHeight: 720,
      screen: {
        orientation: {
          lock: async () => {
            lockCalls += 1;
          },
        },
      },
    },
    nav: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 0 },
  });
  assert.equal(desktopAttempt.skipped, true);
  assert.equal(lockCalls, 0);

  // 5. Android Chrome prefers portrait-primary orientation cleanly without forcing landscape lock
  let lockedModes = [];
  let unlocked = false;
  let exitedFs = false;
  const androidAttempt = await tryEnterPortraitMode({
    win: {
      innerWidth: 412,
      innerHeight: 915,
      screen: {
        orientation: {
          lock: async (mode) => {
            lockedModes.push(mode);
          },
          unlock: () => {
            unlocked = true;
          },
        },
      },
    },
    nav: { userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537.36", maxTouchPoints: 5 },
  });
  assert.equal(androidAttempt.skipped, false);
  assert.equal(androidAttempt.orientationLocked, true);
  assert.deepEqual(lockedModes, ["portrait-primary"]);

  await exitLandscapeFullscreen({
    doc: { fullscreenElement: {}, exitFullscreen: async () => { exitedFs = true; } },
    win: { screen: { orientation: { unlock: () => { unlocked = true; } } } },
  });
  assert.equal(unlocked, true);
  assert.equal(exitedFs, true);

  // 6. iPhone Safari (orientation lock unsupported/throws) degrades gracefully and keeps portrait gameplay unlocked
  const iosWin = {
    innerWidth: 390,
    innerHeight: 844,
    screen: {
      orientation: {
        lock: async () => {
          throw new DOMException("Not supported on iOS", "NotSupportedError");
        },
      },
    },
  };
  assert.equal(canLockOrientation(iosWin), true);
  const iosAttempt = await tryEnterPortraitMode({
    win: iosWin,
    nav: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1", maxTouchPoints: 5 },
  });
  assert.equal(iosAttempt.skipped, false);
  assert.equal(iosAttempt.orientationLocked, false);

  // 7. Compact mobile portrait VirtualJoystick adapts radius proportionally to CSS container size
  const origWin = globalThis.window;
  globalThis.window = { addEventListener: () => {}, removeEventListener: () => {} };
  try {
    const fakeKnob = { style: { transform: "" } };
    const fakeZone = {
      clientWidth: 96,
      classList: { add: () => {}, remove: () => {} },
      getBoundingClientRect: () => ({ left: 16, top: 680, width: 96, height: 96 }),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const compactJoy = new VirtualJoystick(fakeZone, fakeKnob);
    compactJoy.updateKnobFromPointer(16 + 48 + 90, 680 + 48);
    const clampedVec = compactJoy.getInputVector();
    assert.ok(Math.abs(clampedVec.x - 1) < 1e-6);
    compactJoy.destroy();
  } finally {
    globalThis.window = origWin;
  }

  // 8. HTML, CSS, worldMain.js, and static routes enforce portrait-first gameplay without blocking portrait screens
  const html = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");
  const css = await fs.readFile(path.join(ROOT_DIR, "world.css"), "utf8");
  const worldMainSrc = await fs.readFile(path.join(ROOT_DIR, "worldMain.js"), "utf8");
  assert.match(html, /id="mobile-rotate-overlay"/);
  assert.match(html, /id="virtual-joystick"/);
  assert.match(html, /class="zoom-controls"/);
  assert.match(worldMainSrc, /tryEnterPortraitMode/);
  assert.match(worldMainSrc, /this\.isBlockedByPortrait\s*=\s*false/);
  assert.doesNotMatch(worldMainSrc, /tryEnterLandscapeFullscreen/);
  assert.match(css, /\.hall-stage[\s\S]*width:\s*100vw;[\s\S]*height:\s*100dvh;/);
  assert.match(css, /\.is-hall-gameplay[\s\S]*touch-action:\s*none;/);
  assert.match(css, /@media \(max-width:\s*900px\) and \(orientation:\s*portrait\)/);
  assert.match(css, /aspect-ratio:\s*auto/);
  assert.match(css, /max-height:\s*66dvh/);
  assert.match(css, /object-fit:\s*contain/);

  const modRes = await fetchFromHandler("/mobileLandscape.js");
  assert.equal(modRes.statusCode, 200);
  const pubModRes = await fetchFromHandler("/website/demo-slug/mobileLandscape.js");
  assert.equal(pubModRes.statusCode, 200);
});

test("Recipient gender role assignment: male controls Boy with Girl following smoothly; female/default controls Girl; badges & camera track player", async () => {
  const scene = new THREE.Scene();
  const mockHall = {
    resolveMovement(x, z) {
      return {
        x: Math.max(-8, Math.min(8, x)),
        z: Math.max(-40, Math.min(18.5, z)),
      };
    },
  };

  const makeActor = () => {
    const played = [];
    return {
      played,
      root: new THREE.Group(),
      animator: {
        mixer: new THREE.AnimationMixer(new THREE.Group()),
        play(name) {
          played.push(name);
        },
      },
    };
  };

  // 1. Male recipient -> Boy is player, Girl is companion following smoothly without overlap/stuck
  const maleCtrl = new CharacterController(scene, mockHall, { recipientGender: "male" });
  maleCtrl.girl = makeActor();
  maleCtrl.boy = makeActor();
  maleCtrl.giftBox = new THREE.Group();

  assert.equal(maleCtrl.getPlayerPosition(), maleCtrl.boyPos);
  assert.equal(maleCtrl.getCompanionPosition(), maleCtrl.girlPos);

  maleCtrl.placeOutsideEntrance();
  assert.ok(maleCtrl.boyPos.z < maleCtrl.girlPos.z, "Boy should stand ahead as player outside entrance");
  let entered = false;
  maleCtrl.startEnteringHall(() => {
    entered = true;
  });
  for (let i = 0; i < 200; i += 1) {
    maleCtrl.update(0.03, { x: 0, y: 0 }, 0);
  }
  assert.equal(entered, true, "Male player entrance walk should transition cleanly to exploring");
  assert.equal(maleCtrl.surprisePhase, "exploring");

  const startBoyZ = maleCtrl.boyPos.z;
  const startGirlZ = maleCtrl.girlPos.z;
  for (let i = 0; i < 60; i += 1) {
    maleCtrl.update(0.03, { x: 0, y: 1 }, 0);
  }
  assert.ok(maleCtrl.boyPos.z < startBoyZ - 4, "Boy should walk forward under player controls");
  assert.ok(maleCtrl.girlPos.z < startGirlZ - 3, "Girl companion should follow Boy smoothly");

  // Push straight against left hall wall and continue moving forward -> Girl must not get stuck or overlap
  for (let i = 0; i < 45; i += 1) {
    maleCtrl.update(0.03, { x: -1, y: 1 }, 0);
  }
  const sepMale = Math.hypot(maleCtrl.girlPos.x - maleCtrl.boyPos.x, maleCtrl.girlPos.z - maleCtrl.boyPos.z);
  assert.ok(sepMale >= 1.0, `Girl companion must maintain safe separation near wall, got ${sepMale}`);
  assert.ok(maleCtrl.girl.played.includes("walk"), "Girl companion should animate walk while following");

  // Settle to idle when input stops
  for (let i = 0; i < 30; i += 1) {
    maleCtrl.update(0.03, { x: 0, y: 0 }, 0);
  }
  assert.equal(maleCtrl.boy.played.at(-1), "idle");

  // Proposal still completes cleanly when male player reaches Sanctuary (Girl approaches, kneels & holds giftBox)
  let maleProposalFired = false;
  maleCtrl.boyPos.set(0, 0, -36.5);
  maleCtrl.girlPos.set(0.6, 0, -35.1);
  maleCtrl.startProposalSequence(() => {
    maleProposalFired = true;
  });
  for (let i = 0; i < 120; i += 1) {
    maleCtrl.update(0.04, { x: 0, y: 0 }, 0);
  }
  assert.equal(maleCtrl.surprisePhase, "completed");
  assert.equal(maleProposalFired, true);
  assert.equal(maleCtrl.giftBox.visible, true);
  assert.ok(maleCtrl.girl.played.includes("kneel"), "Girl companion should initiate kneel proposal in male mode");
  assert.equal(maleCtrl.boy.played.includes("kneel"), false, "Boy player should not kneel in male mode");
  assert.ok(
    Math.hypot(maleCtrl.giftBox.position.x - maleCtrl.girlPos.x, maleCtrl.giftBox.position.z - maleCtrl.girlPos.z) < 0.65,
    "Gift box should anchor to proposing Girl in male mode"
  );

  // 2. Female / omitted recipient fallback -> Girl is player, Boy is companion
  const fallbackCtrl = new CharacterController(scene, mockHall);
  assert.equal(fallbackCtrl.recipientGender, "female");
  assert.equal(fallbackCtrl.getPlayerPosition(), fallbackCtrl.girlPos);
  assert.equal(fallbackCtrl.getCompanionPosition(), fallbackCtrl.boyPos);

  // 3. Verify worldMain.js binds camera, YOU/ME badges, zone progress, compass & frame proximity to player/companion roles
  const worldMainSrc = await fs.readFile(path.join(ROOT_DIR, "worldMain.js"), "utf8");
  assert.match(worldMainSrc, /new CharacterController\(this\.scene,\s*this\.hall,\s*\{\s*recipientGender:\s*this\.recipientGender,?\s*\}\)/);
  assert.match(worldMainSrc, /this\.projectBadge\(this\.characters\.getPlayerPosition\(\),\s*this\.badgeYouEl\)/);
  assert.match(worldMainSrc, /this\.projectBadge\(this\.characters\.getCompanionPosition\(\),\s*this\.badgeMeEl\)/);
  assert.match(worldMainSrc, /this\.frames\.ensureLazyLoaded\(activePlayerPos\)/);
  assert.match(worldMainSrc, /this\.frames\.findNearestInRange\(activePlayerPos\)/);
});

test("computeResponsiveCameraSettings optimizes portrait mobile viewports for wall frames while keeping desktop framing unchanged", () => {
  const portraitViewports = [
    { name: "360x800 Android", width: 360, height: 800 },
    { name: "375x667 iPhone SE", width: 375, height: 667 },
    { name: "390x844 iPhone 14/15", width: 390, height: 844 },
    { name: "412x915 Pixel/Galaxy", width: 412, height: 915 },
    { name: "430x932 Pro Max", width: 430, height: 932 },
    { name: "768x1024 Tablet Portrait", width: 768, height: 1024 },
  ];
  for (const vp of portraitViewports) {
    const aspect = vp.width / vp.height;
    const cfg = computeResponsiveCameraSettings({ width: vp.width, height: vp.height, aspect }, true);
    const horizFovDeg = (2 * Math.atan(Math.tan((cfg.fov * Math.PI) / 360) * aspect) * 180) / Math.PI;
    assert.ok(cfg.fov >= 64 && cfg.fov <= 80, `${vp.name}: unexpected vertical FOV ${cfg.fov}`);
    assert.ok(horizFovDeg >= 40, `${vp.name}: horizontal FOV ${horizFovDeg.toFixed(1)}° too narrow for wall frames`);
    assert.ok(cfg.distance <= 5.15, `${vp.name}: distance ${cfg.distance} should stay close enough for sharp wall frames`);
    assert.equal(cfg.targetY, 1.42, `${vp.name}: targetY should elevate view toward gallery wall frames`);
    assert.equal(cfg.pitch, 0.2);
  }

  const landscapePhone = computeResponsiveCameraSettings({ width: 844, height: 390, aspect: 844 / 390 }, true);
  assert.equal(landscapePhone.fov, 58);
  assert.equal(landscapePhone.distance, 5.35);

  const desktop = computeResponsiveCameraSettings({ width: 1280, height: 800, aspect: 1.6 }, false);
  assert.equal(desktop.fov, 54);
  assert.equal(desktop.distance, 4.9);
  assert.equal(desktop.pitch, 0.28);
  assert.equal(desktop.targetY, 1.15);
  assert.equal(desktop.outsideZ, 22.1);

  const desktop1080 = computeResponsiveCameraSettings({ width: 1920, height: 1080, aspect: 16 / 9 }, false);
  assert.deepEqual(desktop1080, desktop);
});
