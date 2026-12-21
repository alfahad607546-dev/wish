import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { MemoryHall } from "./MemoryHall.js";
import { QUALITY_PRESETS } from "./qualityProfile.js";
import { handleRequest } from "./serve.mjs";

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

test("MemoryHall removes all wall text banners and plaques while preserving architecture and lights", async () => {
  const hallSrc = await fs.readFile(
    path.join(ROOT_DIR, "MemoryHall.js"),
    "utf8"
  );
  assert.doesNotMatch(hallSrc, /fillText/);
  assert.doesNotMatch(hallSrc, /buildZonePlaques/);
  assert.doesNotMatch(hallSrc, /createPlaqueTexture/);

  const gallerySrc = await fs.readFile(
    path.join(ROOT_DIR, "GalleryFrames.js"),
    "utf8"
  );
  assert.doesNotMatch(gallerySrc, /fillText/);
});

test("Uploaded personal portrait artwork is stored verbatim and served cleanly", async () => {
  const imgPath = path.join(ROOT_DIR, "portrait-artwork.jpg");
  const bytes = await fs.readFile(imgPath);
  assert.ok(bytes.length > 10000);
  assert.deepEqual(Array.from(bytes.subarray(0, 3)), [0xff, 0xd8, 0xff]);

  const res = await fetchFromHandler("/portrait-artwork.jpg");
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "image/jpeg");
});

test("MemoryHall removes hardcoded standing portrait photo/stand by default and builds easel only when custom portraitUrl is supplied", async () => {
  const hallSrc = await fs.readFile(path.join(ROOT_DIR, "MemoryHall.js"), "utf8");
  assert.doesNotMatch(hallSrc, /portrait-artwork\.jpg/, "MemoryHall must never reference hardcoded ./portrait-artwork.jpg");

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
    const cleanScene = new THREE.Scene();
    const defaultHall = new MemoryHall(cleanScene, QUALITY_PRESETS.low);
    assert.equal(defaultHall.portraitUrl, null);
    assert.equal(defaultHall.portraitArtwork, null, "No standing portrait frame or old photo should render by default");

    const customScene = new THREE.Scene();
    const customHall = new MemoryHall(customScene, QUALITY_PRESETS.low, {
      portraitUrl: "/api/media/customer-a/portrait-artwork",
    });
    assert.ok(customHall.portraitArtwork, "Hall should render portraitArtwork easel when customer portraitUrl is explicitly supplied");
    const { easelGroup, artMesh, ivoryMatte, spotlight, naturalAspect } = customHall.portraitArtwork;
    assert.ok(easelGroup.position.z < -33, "Easel should stand near the final stage dais");
    assert.ok(ivoryMatte, "Portrait frame should include an ivory inner border matte");
    assert.ok(spotlight && spotlight.isSpotLight, "Portrait should include warm gallery spotlight");
    const geo = artMesh.geometry;
    const ratio = geo.parameters.width / geo.parameters.height;
    assert.ok(
      Math.abs(ratio - naturalAspect) < 0.005,
      `Art geometry should match portrait aspect (${naturalAspect}), got ${ratio}`
    );

    // Sparse or empty customer snapshots never leak old hardcoded stock wall photos
    const { buildCustomizedZones } = await import("./publicSiteLoader.js");
    const sparseZones = buildCustomizedZones({
      photos: [{ slotIndex: 0, url: "/api/media/customer-a/photo-01" }],
    }).flatMap((z) => z.photos);
    assert.equal(sparseZones[0].src, "/api/media/customer-a/photo-01");
    for (let i = 1; i < sparseZones.length; i += 1) {
      assert.equal(sparseZones[i].src, null, `Slot ${i} must be blank instead of hardcoded stock photo`);
      assert.equal(sparseZones[i].futurePath, null);
    }

    const emptyZones = buildCustomizedZones(null).flatMap((z) => z.photos);
    assert.ok(emptyZones.every((f) => f.src === null && f.futurePath === null));
  } finally {
    globalThis.document = origDoc;
  }
});
