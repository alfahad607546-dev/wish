import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleRequest } from "./serve.mjs";
import { initLoveEntry } from "./main.js";
import {
  clearEntryGateAccess,
  consumeEntryGateAccess,
  grantEntryGateAccess,
  resolveEntryContext,
} from "./entryGate.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = __dirname;

function makeElement(id, tagName = "div") {
  const classes = new Set();
  const listeners = new Map();
  const attrs = new Map();

  return {
    id,
    tagName,
    hidden: false,
    textContent: "",
    offsetWidth: 160,
    style: {
      setProperty(k, v) {
        this[k] = v;
      },
    },
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      contains: (name) => classes.has(name),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) {
        fn(event);
      }
    },
    getListenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
    getBoundingClientRect: () => ({ left: 100, top: 100, width: 180, height: 180 }),
    getContext: () => ({
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      translate() {},
      beginPath() {},
      moveTo() {},
      quadraticCurveTo() {},
      arc() {},
      closePath() {},
      fill() {},
    }),
  };
}

test("entry.html and world.html contain required copy and local PNG heart asset", async () => {
  const entryHtml = await fs.readFile(path.join(ROOT_DIR, "entry.html"), "utf8");
  const worldHtml = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");

  assert.match(entryHtml, /A Little Love Is Waiting For You/);
  assert.match(entryHtml, /Keep tapping the heart to unlock something special ❤️/);
  assert.match(entryHtml, /100% Excitement Unlocked! ❤️/);
  assert.match(entryHtml, /ENTER MY WORLD →/);
  assert.match(entryHtml, /src="\.\/emerald-heart\.png"/);
  assert.match(entryHtml, /href="\.\/world\.html"/);
  assert.doesNotMatch(entryHtml, /<img[^>]+src="https?:/i);

  assert.match(worldHtml, /Stage 02/);
});

test("static server handler serves all entry page assets with valid PNG signature", async () => {
  const paths = [
    "/",
    "/index.html",
    "/entry.html",
    "/world.html",
    "/styles.css",
    "/main.js",
    "/loveEngine.js",
    "/particles.js",
    "/emerald-heart.png",
  ];

  for (const p of paths) {
    let statusCode = 0;
    let headers = {};
    let body = null;
    await handleRequest(
      { url: p, headers: { host: "localhost" } },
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

    assert.equal(statusCode, 200, `Expected HTTP 200 for ${p}`);
    if (p.endsWith(".png")) {
      assert.equal(headers["Content-Type"], "image/png");
      const bytes = new Uint8Array(body);
      assert.deepEqual(Array.from(bytes.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);
    }
  }
});

test("initLoveEntry handles tap, keyboard, decay, 100% unlock, and cleanup", () => {
  const glassStage = makeElement("glass-stage");
  const heartButton = makeElement("heart-button", "button");
  const progressRingFill = makeElement("progress-ring-fill", "circle");
  const progressBarMiniFill = makeElement("progress-bar-mini-fill");
  const percentageEl = makeElement("love-percentage");
  const percentageValueEl = makeElement("percentage-value");
  percentageValueEl.textContent = "0";
  const instructionTextEl = makeElement("instruction-text");
  const unlockPanelEl = makeElement("unlock-panel");
  unlockPanelEl.hidden = true;
  const particleCanvas = makeElement("particle-canvas", "canvas");

  const byId = new Map([
    ["heart-button", heartButton],
    ["progress-ring-fill", progressRingFill],
    ["progress-bar-mini-fill", progressBarMiniFill],
    ["love-percentage", percentageEl],
    ["percentage-value", percentageValueEl],
    ["instruction-text", instructionTextEl],
    ["unlock-panel", unlockPanelEl],
    ["particle-canvas", particleCanvas],
  ]);

  let now = 1000;
  let rafCallback = null;
  let nextTimerId = 1;
  const timers = new Map();
  const windowListeners = new Map();
  const rootProps = new Map();

  const origPerf = globalThis.performance;
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  globalThis.performance = { now: () => now };
  globalThis.document = {
    getElementById: (id) => byId.get(id) ?? null,
    querySelector: (sel) => (sel === ".glass-stage" ? glassStage : null),
    documentElement: {
      style: {
        setProperty: (k, v) => rootProps.set(k, v),
      },
    },
  };
  globalThis.window = {
    innerWidth: 390,
    innerHeight: 844,
    devicePixelRatio: 2,
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (cb) => {
      rafCallback = cb;
      return 1;
    },
    cancelAnimationFrame: () => {
      rafCallback = null;
    },
    setTimeout: (fn) => {
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    addEventListener: (t, fn) => {
      if (!windowListeners.has(t)) windowListeners.set(t, new Set());
      windowListeners.get(t).add(fn);
    },
    removeEventListener: (t, fn) => {
      windowListeners.get(t)?.delete(fn);
    },
  };

  try {
    const cleanup = initLoveEntry();
    assert.equal(percentageValueEl.textContent, "0");

    // Pointer tap increases value; mouse click (detail=1) does not double-count
    heartButton.dispatch("pointerdown", { button: 0, clientX: 190, clientY: 200 });
    heartButton.dispatch("click", { detail: 1 });
    for (let i = 0; i < 6; i += 1) {
      now += 16;
      rafCallback(now);
    }
    const afterPointer = Number(percentageValueEl.textContent);
    assert.ok(afterPointer > 0 && afterPointer <= 12, `got ${afterPointer}`);

    // Keyboard activation (detail=0) also increments
    heartButton.dispatch("click", { detail: 0 });
    for (let i = 0; i < 6; i += 1) {
      now += 16;
      rafCallback(now);
    }
    const afterKeyboard = Number(percentageValueEl.textContent);
    assert.ok(afterKeyboard > afterPointer);

    // Stop tapping beyond decayDelayMs -> value decreases
    for (let i = 0; i < 60; i += 1) {
      now += 25;
      rafCallback(now);
    }
    const afterDecay = Number(percentageValueEl.textContent);
    assert.ok(afterDecay < afterKeyboard, `expected decay below ${afterKeyboard}, got ${afterDecay}`);

    // Tap repeatedly to reach 100%
    for (let tap = 0; tap < 18; tap += 1) {
      heartButton.dispatch("pointerdown", { button: 0, clientX: 190, clientY: 200 });
      for (let f = 0; f < 5; f += 1) {
        now += 16;
        rafCallback(now);
      }
    }
    for (let f = 0; f < 30; f += 1) {
      now += 16;
      rafCallback(now);
    }

    assert.equal(percentageValueEl.textContent, "100");
    assert.equal(unlockPanelEl.hidden, false);
    assert.equal(glassStage.classList.contains("is-unlocked"), true);
    assert.equal(heartButton.classList.contains("is-unlocked"), true);
    assert.equal(instructionTextEl.classList.contains("is-hidden"), true);

    cleanup();
    assert.equal(heartButton.getListenerCount("pointerdown"), 0);
    assert.equal(heartButton.getListenerCount("click"), 0);
    assert.equal(rafCallback, null);
  } finally {
    globalThis.performance = origPerf;
    globalThis.document = origDoc;
    globalThis.window = origWin;
  }
});

test("entry-page heart PNG renders a rich red 3D heart and keeps glossy red styling without altering layout", async () => {
  const zlib = await import("node:zlib");
  const entryHtml = await fs.readFile(path.join(ROOT_DIR, "entry.html"), "utf8");
  const stylesCss = await fs.readFile(path.join(ROOT_DIR, "styles.css"), "utf8");
  const pngBuf = await fs.readFile(path.join(ROOT_DIR, "emerald-heart.png"));

  assert.match(entryHtml, /alt="3D glossy red heart"/);
  assert.match(stylesCss, /rgba\(225,\s*29,\s*72/);

  // Decode PNG IDAT scanlines and confirm opaque center pixels are glossy rich red (R dominant over G & B)
  let offset = 8;
  let width = 0;
  let height = 0;
  const idats = [];
  while (offset < pngBuf.length) {
    const len = pngBuf.readUInt32BE(offset);
    const type = pngBuf.slice(offset + 4, offset + 8).toString("ascii");
    const data = pngBuf.slice(offset + 8, offset + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === "IDAT") {
      idats.push(data);
    }
    offset += 12 + len;
  }
  assert.equal(width, 256);
  assert.equal(height, 256);

  const raw = zlib.inflateSync(Buffer.concat(idats));
  const stride = width * 4;
  const recon = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const val = raw[rowIn + x];
      const a = x >= 4 ? recon[rowOut + x - 4] : 0;
      const b = y > 0 ? recon[rowOut - stride + x] : 0;
      const c = x >= 4 && y > 0 ? recon[rowOut - stride + x - 4] : 0;
      if (filter === 1) recon[rowOut + x] = (val + a) & 0xff;
      else if (filter === 2) recon[rowOut + x] = (val + b) & 0xff;
      else if (filter === 3) recon[rowOut + x] = (val + ((a + b) >> 1)) & 0xff;
      else recon[rowOut + x] = (val + a + b - c) & 0xff;
    }
  }

  let redPixels = 0;
  let opaqueSamples = 0;
  for (let y = 72; y <= 184; y += 4) {
    for (let x = 72; x <= 184; x += 4) {
      const idx = (y * width + x) * 4;
      const r = recon[idx];
      const g = recon[idx + 1];
      const b = recon[idx + 2];
      const a = recon[idx + 3];
      if (a > 200) {
        opaqueSamples += 1;
        if (r > 130 && r > g * 1.4 && r > b * 1.35) redPixels += 1;
      }
    }
  }
  assert.ok(opaqueSamples > 300, `Expected sampled heart pixels, got ${opaqueSamples}`);
  assert.ok(redPixels / opaqueSamples > 0.9, `Expected rich red heart pixels, got ${redPixels}/${opaqueSamples}`);
});

test("always-start-from-entry gate blocks direct access/refreshes on world.html and allows one-time 100% unlock entry", async () => {
  const store = new Map();
  const mockStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  assert.deepEqual(resolveEntryContext({ pathname: "/world.html", search: "" }), {
    slug: null,
    expectedKey: "__demo__",
    entryUrl: "./entry.html",
  });
  assert.deepEqual(resolveEntryContext({ pathname: "/site/maya-123/world.html", search: "" }), {
    slug: "maya-123",
    expectedKey: "maya-123",
    entryUrl: "/site/maya-123",
  });

  // 1. Direct visit without completing 100% heart tap is blocked
  const directCheck = consumeEntryGateAccess({ pathname: "/site/maya-123/world.html", search: "" }, mockStorage, 1000);
  assert.equal(directCheck.allowed, false);
  assert.equal(directCheck.entryUrl, "/site/maya-123");

  // 2. Completing 100% heart unlock grants one-time access for matching slug only
  assert.equal(grantEntryGateAccess("maya-123", mockStorage, 2000), true);
  const wrongSlug = consumeEntryGateAccess({ pathname: "/site/other-999/world.html", search: "" }, mockStorage, 2100);
  assert.equal(wrongSlug.allowed, false);

  assert.equal(grantEntryGateAccess("maya-123", mockStorage, 3000), true);
  const firstEntry = consumeEntryGateAccess({ pathname: "/site/maya-123/world.html", search: "" }, mockStorage, 3500);
  assert.equal(firstEntry.allowed, true);

  // 3. Refreshing world.html immediately afterwards is blocked and redirects back to Entry Page
  const afterRefresh = consumeEntryGateAccess({ pathname: "/site/maya-123/world.html", search: "" }, mockStorage, 4000);
  assert.equal(afterRefresh.allowed, false);

  // 4. Demo gate works and clearing entry gate resets lock cleanly
  grantEntryGateAccess(null, mockStorage, 5000);
  clearEntryGateAccess(mockStorage);
  assert.equal(consumeEntryGateAccess({ pathname: "/world.html", search: "" }, mockStorage, 5100).allowed, false);

  // 5. Synchronous pre-render gate is present in world.html head & main.js/worldMain.js
  const worldHtml = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");
  const worldMainJs = await fs.readFile(path.join(ROOT_DIR, "worldMain.js"), "utf8");
  assert.match(worldHtml, /love_entry_unlocked_gate/);
  assert.match(worldHtml, /window\.location\.replace\(entryUrl\)/);
  assert.match(worldHtml, /pageshow/);
  assert.match(worldMainJs, /window\.__ENTRY_GATE_PASSED__ === false/);
});
