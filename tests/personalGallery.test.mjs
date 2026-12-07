import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { handleRequest } from "../scripts/serve.mjs";
import { MEMORY_ZONES } from "../src/js/config/worldConfig.js";
import { GalleryFrames } from "../src/js/photos/GalleryFrames.js";
import { QUALITY_PRESETS } from "../src/js/config/qualityProfile.js";
import { PhotoViewer } from "../src/js/ui/PhotoViewer.js";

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

test("uploaded photos and video are stored locally with unique frame assignments and valid files", async () => {
  const allFrames = MEMORY_ZONES.flatMap((z) => z.photos);
  const activeFrames = allFrames.filter((f) => Boolean(f.src));

  const uniqueSrcs = new Set(activeFrames.map((f) => f.src));
  assert.equal(uniqueSrcs.size, activeFrames.length, "Uploaded files must not be duplicated across frames");

  const videoFrames = activeFrames.filter((f) => f.mediaType === "video");
  assert.equal(videoFrames.length, 1, "Exactly one uploaded memory should be a video frame");
  assert.equal(videoFrames[0].src, "./public/assets/personal-photos/memory-08.mp4");

  for (const frame of activeFrames) {
    const filePath = path.join(ROOT_DIR, frame.src.replace(/^\.\//, ""));
    const bytes = await fs.readFile(filePath);
    if (frame.mediaType === "video") {
      assert.equal(bytes.subarray(4, 8).toString("ascii"), "ftyp");
    } else {
      assert.deepEqual(Array.from(bytes.subarray(0, 3)), [0xff, 0xd8, 0xff]);
    }
  }
});

test("static server serves MP4 video with video/mp4 MIME type and 206 byte-range support", async () => {
  const full = await fetchFromHandler("/public/assets/personal-photos/memory-08.mp4");
  assert.equal(full.statusCode, 200);
  assert.equal(full.headers["Content-Type"], "video/mp4");
  assert.equal(full.headers["Accept-Ranges"], "bytes");

  const ranged = await fetchFromHandler("/public/assets/personal-photos/memory-08.mp4", {
    range: "bytes=0-15",
  });
  assert.equal(ranged.statusCode, 206);
  assert.equal(ranged.body.length, 16);
  assert.match(ranged.headers["Content-Range"], /^bytes 0-15\//);
});

test("GalleryFrames builds play badge overlay on video frame and preserves media aspect ratio", () => {
  const origDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 128,
      height: 128,
      getContext: () => ({
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        fillRect() {},
        beginPath() {},
        arc() {},
        fill() {},
        stroke() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
      }),
    }),
  };

  try {
    const scene = new THREE.Scene();
    const gallery = new GalleryFrames(scene, QUALITY_PRESETS.medium);
    const videoFrame = gallery.frames.find((f) => f.mediaType === "video");
    assert.ok(videoFrame, "Should locate video frame");
    assert.ok(videoFrame.playBadgeMesh, "Video frame should render a minimal play emblem overlay");
    assert.ok(
      Math.abs(videoFrame.baseW / videoFrame.baseH - 16 / 9) < 1e-4,
      `Video frame aperture should be 16:9 horizontal landscape, got ${videoFrame.baseW}:${videoFrame.baseH}`
    );
    assert.ok(videoFrame.baseW > videoFrame.baseH, "Video frame should be wider than its height");
    assert.ok(
      gallery.getInteractiveMeshes().includes(videoFrame.playBadgeMesh),
      "Play emblem overlay should be clickable"
    );

    // Video frame keeps outer 16:9 landscape fillet dimensions fixed while containing video cleanly inside
    const origFilletX = videoFrame.fillet.scale.x;
    gallery.applyAspectFit(videoFrame, 1920, 1080);
    assert.equal(videoFrame.fillet.scale.x, origFilletX);

    // Tall vertical media (9:16) should preserve exact proportions inside 1.88x1.36 frame without stretching
    const targetFrame = gallery.frames[0];
    gallery.applyAspectFit(targetFrame, 720, 1280);
    const worldW = targetFrame.artMesh.scale.x * targetFrame.baseW;
    const worldH = targetFrame.artMesh.scale.y * targetFrame.baseH;
    assert.ok(Math.abs(worldW / worldH - 720 / 1280) < 1e-4);
  } finally {
    globalThis.document = origDoc;
  }
});

test("world.html includes fullscreen video player controls and zoom viewer without sound autoplay", async () => {
  const html = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");
  assert.match(html, /id="viewer-video-wrap"/);
  assert.match(html, /id="viewer-video"[^>]*muted/);
  assert.match(html, /id="viewer-video-play-btn"/);
  assert.match(html, /id="viewer-video-mute-btn"/);
  assert.match(html, /id="viewer-zoom-btn"/);
  assert.match(html, /id="viewer-close-btn"/);

  const origWin = globalThis.window;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  try {
    const viewer = new PhotoViewer(null);
    viewer.setCatalog(MEMORY_ZONES.flatMap((z) => z.photos));
    assert.ok(viewer.photos.every((p) => Boolean(p.src)), "Gallery navigation should only step through populated memories");
    assert.ok(viewer.photos.some((p) => p.mediaType === "video"), "Gallery catalog should include the uploaded video");
  } finally {
    globalThis.window = origWin;
  }
});
