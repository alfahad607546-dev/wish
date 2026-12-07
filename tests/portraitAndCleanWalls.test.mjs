import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { MemoryHall } from "../src/js/environment/MemoryHall.js";
import { QUALITY_PRESETS } from "../src/js/config/qualityProfile.js";
import { handleRequest } from "../scripts/serve.mjs";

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

test("MemoryHall removes all wall text banners and plaques while preserving architecture and lights", async () => {
  const hallSrc = await fs.readFile(
    path.join(ROOT_DIR, "src", "js", "environment", "MemoryHall.js"),
    "utf8"
  );
  assert.doesNotMatch(hallSrc, /fillText/);
  assert.doesNotMatch(hallSrc, /buildZonePlaques/);
  assert.doesNotMatch(hallSrc, /createPlaqueTexture/);

  const gallerySrc = await fs.readFile(
    path.join(ROOT_DIR, "src", "js", "photos", "GalleryFrames.js"),
    "utf8"
  );
  assert.doesNotMatch(gallerySrc, /fillText/);
});

test("Uploaded personal portrait artwork is stored verbatim and served cleanly", async () => {
  const imgPath = path.join(ROOT_DIR, "public", "assets", "personal-photos", "portrait-artwork.jpg");
  const bytes = await fs.readFile(imgPath);
  assert.ok(bytes.length > 10000);
  assert.deepEqual(Array.from(bytes.subarray(0, 3)), [0xff, 0xd8, 0xff]);

  const res = await fetchFromHandler("/public/assets/personal-photos/portrait-artwork.jpg");
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "image/jpeg");
});

test("MemoryHall builds luxury golden-ivory framed portrait stand near proposal dais with natural aspect ratio", () => {
  const origDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 256,
      height: 256,
      getContext: () => ({
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineCap: "",
        fillRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
      }),
    }),
  };

  try {
    const scene = new THREE.Scene();
    const hall = new MemoryHall(scene, QUALITY_PRESETS.low);
    assert.ok(hall.portraitArtwork, "Hall should include portraitArtwork easel near stage");
    const { easelGroup, artMesh, ivoryMatte, spotlight, naturalAspect } = hall.portraitArtwork;
    assert.ok(easelGroup.position.z < -33, "Easel should stand near the final stage dais");
    assert.ok(ivoryMatte, "Portrait frame should include an ivory inner border matte");
    assert.ok(spotlight && spotlight.isSpotLight, "Portrait should include warm gallery spotlight");
    const geo = artMesh.geometry;
    const ratio = geo.parameters.width / geo.parameters.height;
    assert.ok(
      Math.abs(ratio - naturalAspect) < 0.005,
      `Art geometry should match portrait aspect (${naturalAspect}), got ${ratio}`
    );
  } finally {
    globalThis.document = origDoc;
  }
});
