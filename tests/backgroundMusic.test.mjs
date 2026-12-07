import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleRequest } from "../scripts/serve.mjs";
import { AUDIO_CONFIG } from "../src/js/config/worldConfig.js";
import {
  AmbientAudio,
  computeResumedTimeSec,
  DEFAULT_BGM_URL,
  getSharedAmbientAudio,
} from "../src/js/audio/AmbientAudio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

async function fetchFromHandler(urlPath, headers = {}) {
  let statusCode = 0;
  let resHeaders = {};
  let body = null;
  await handleRequest(
    { url: urlPath, headers: { host: "localhost", ...headers } },
    {
      writeHead(code, hdrs = {}) {
        statusCode = code;
        resHeaders = hdrs;
      },
      end(data) {
        body = data;
      },
    }
  );
  return { statusCode, headers: resHeaders, body };
}

test("uploaded custom background music is configured, stored verbatim, and served with 206 byte-range support", async () => {
  assert.equal(AUDIO_CONFIG.customTrackUrl, DEFAULT_BGM_URL);
  assert.equal(DEFAULT_BGM_URL, "./public/assets/audio/background-music.mp3");

  const mp3Path = path.join(ROOT_DIR, "public", "assets", "audio", "background-music.mp3");
  const bytes = await fs.readFile(mp3Path);
  assert.ok(bytes.length > 1000000, "Custom uploaded track should be intact");
  assert.equal(bytes.subarray(0, 3).toString("ascii"), "ID3");

  const res = await fetchFromHandler("/public/assets/audio/background-music.mp3", {
    range: "bytes=0-31",
  });
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers["Content-Type"], "audio/mpeg");
  assert.equal(res.headers["Accept-Ranges"], "bytes");
  assert.equal(res.body.length, 32);
});

test("computeResumedTimeSec seamlessly wraps loop time across page navigation and freezes when paused", () => {
  // Elapsed 12s while track duration is 60s -> resumes cleanly at 25 + 12 = 37s
  const resumed = computeResumedTimeSec(
    { userPaused: false, wasPlaying: true, currentTime: 25, savedAtMs: 1000 },
    60,
    13000
  );
  assert.ok(Math.abs(resumed - 37) < 1e-6);

  // Elapsed past end of 60s track wraps seamlessly around 0 (55 + 10 = 65 -> 5s)
  const wrapped = computeResumedTimeSec(
    { userPaused: false, wasPlaying: true, currentTime: 55, savedAtMs: 1000 },
    60,
    11000
  );
  assert.ok(Math.abs(wrapped - 5) < 1e-6);

  // Respects paused choice cleanly without advancing timestamp
  const paused = computeResumedTimeSec(
    { userPaused: true, wasPlaying: false, currentTime: 22, savedAtMs: 1000 },
    60,
    15000
  );
  assert.equal(paused, 22);
});

test("AmbientAudio singleton configures seamless loop, respects user pause, and does not create duplicates", () => {
  const origWin = globalThis.window;
  const origAudio = globalThis.Audio;
  const store = new Map();
  let createdCount = 0;

  globalThis.window = {
    sessionStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    },
    addEventListener() {},
    removeEventListener() {},
  };

  globalThis.Audio = class MockAudio {
    constructor(src) {
      createdCount += 1;
      this.src = src;
      this.loop = false;
      this.paused = true;
      this.currentTime = 0;
      this.duration = 60;
      this.readyState = 1;
      this.listeners = new Map();
    }
    addEventListener(ev, fn) {
      this.listeners.set(ev, fn);
    }
    play() {
      this.paused = false;
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  };

  try {
    const a1 = getSharedAmbientAudio();
    const a2 = getSharedAmbientAudio();
    assert.equal(a1, a2, "Should share one controller instance");

    a1.initAutoplay();
    a1.initAutoplay();
    assert.equal(createdCount, 1, "Should create only one <audio> element");
    assert.equal(a1.audioEl.loop, true, "Audio element loop must be enabled");

    // Pause choice is respected across stage transitions / autoplay calls
    const playingAfterPause = a1.togglePlayback();
    assert.equal(playingAfterPause, false);
    assert.equal(a1.userPaused, true);
    assert.equal(a1.audioEl.paused, true);

    a1.startAmbient(false);
    assert.equal(a1.audioEl.paused, true, "Must not force playback when user paused");

    // New page instance restores userPaused state from sessionStorage
    const nextPage = new AmbientAudio();
    assert.equal(nextPage.userPaused, true);
  } finally {
    globalThis.window = origWin;
    globalThis.Audio = origAudio;
  }
});

test("index.html and world.html include shared audio control buttons across all stages", async () => {
  const indexHtml = await fs.readFile(path.join(ROOT_DIR, "index.html"), "utf8");
  const worldHtml = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");

  assert.match(indexHtml, /id="entry-sound-btn"/);
  assert.match(worldHtml, /id="letters-sound-btn"/);
  assert.match(worldHtml, /id="hall-sound-btn"/);
  assert.match(worldHtml, /id="celebration-sound-btn"/);
});
