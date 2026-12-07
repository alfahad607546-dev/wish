import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleRequest } from "../scripts/serve.mjs";
import { initLoveEntry } from "../src/js/main.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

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

test("index.html and world.html contain required copy and local PNG heart asset", async () => {
  const indexHtml = await fs.readFile(path.join(ROOT_DIR, "index.html"), "utf8");
  const worldHtml = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");

  assert.match(indexHtml, /A Little Love Is Waiting For You/);
  assert.match(indexHtml, /Keep tapping the heart to unlock something special ❤️/);
  assert.match(indexHtml, /100% Excitement Unlocked! ❤️/);
  assert.match(indexHtml, /ENTER MY WORLD →/);
  assert.match(indexHtml, /src="\.\/public\/assets\/images\/emerald-heart\.png"/);
  assert.match(indexHtml, /href="\.\/world\.html"/);
  assert.doesNotMatch(indexHtml, /<img[^>]+src="https?:/i);

  assert.match(worldHtml, /Stage 02/);
});

test("static server handler serves all entry page assets with valid PNG signature", async () => {
  const paths = [
    "/",
    "/index.html",
    "/world.html",
    "/src/css/styles.css",
    "/src/js/main.js",
    "/src/js/loveEngine.js",
    "/src/js/particles.js",
    "/public/assets/images/emerald-heart.png",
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
