import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { handleRequest } from "./serve.mjs";
import { MEMORY_ZONES } from "./worldConfig.js";
import { GalleryFrames } from "./GalleryFrames.js";
import { QUALITY_PRESETS } from "./qualityProfile.js";
import { PhotoViewer } from "./PhotoViewer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = __dirname;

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
  assert.equal(videoFrames[0].src, "./memory-08.mp4");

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
  const full = await fetchFromHandler("/memory-08.mp4");
  assert.equal(full.statusCode, 200);
  assert.equal(full.headers["Content-Type"], "video/mp4");
  assert.equal(full.headers["Accept-Ranges"], "bytes");

  const ranged = await fetchFromHandler("/memory-08.mp4", {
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

test("GalleryFrames preserves original photo resolution, crisp filtering, matte anti-glare material, and aspect ratio on desktop & mobile", () => {
  const origDoc = globalThis.document;
  const drawCalls = [];
  globalThis.document = {
    createElement: () => ({
      width: 128,
      height: 128,
      getContext: () => ({
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        imageSmoothingEnabled: false,
        imageSmoothingQuality: "low",
        fillRect() {},
        beginPath() {},
        arc() {},
        fill() {},
        stroke() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        drawImage(img, _x, _y, w, h) {
          drawCalls.push({ srcW: img.naturalWidth || img.width, srcH: img.naturalHeight || img.height, w, h, quality: this.imageSmoothingQuality });
        },
      }),
    }),
  };

  try {
    // 1. Desktop (high tier) & Mobile (medium tier) support up to hardware maxAnisotropy without quality degradation
    assert.equal(QUALITY_PRESETS.high.maxPixelRatio, 2.0);
    assert.equal(QUALITY_PRESETS.medium.maxPixelRatio, 1.5);

    const gallery = new GalleryFrames(new THREE.Scene(), QUALITY_PRESETS.medium, {
      maxAnisotropy: 16,
      maxTextureSize: 4096,
    });
    assert.equal(gallery.loader.crossOrigin, "anonymous", "Cross-origin Supabase signed URLs require anonymous CORS");

    // 2. Original image within GPU maxTextureSize (3024x4032) is preserved pixel-for-pixel without resampling
    const frame = gallery.frames[0];
    frame.src = "/api/media/cust-1/photo-01?v=123";
    frame.loaded = false;
    const origImg = { naturalWidth: 3024, naturalHeight: 4032, width: 3024, height: 4032 };
    const tex = new THREE.Texture(origImg);
    gallery.loader = {
      load(_src, onLoad) {
        onLoad(tex);
      },
    };
    gallery.ensureLazyLoaded(new THREE.Vector3(0, 0, frame.worldPos.z));

    assert.equal(tex.image, origImg, "Original photo within GPU maxTextureSize must not be downscaled");
    assert.equal(tex.colorSpace, THREE.SRGBColorSpace);
    assert.equal(tex.wrapS, THREE.ClampToEdgeWrapping);
    assert.equal(tex.wrapT, THREE.ClampToEdgeWrapping);
    assert.equal(tex.generateMipmaps, true);
    assert.equal(tex.minFilter, THREE.LinearMipmapLinearFilter);
    assert.equal(tex.magFilter, THREE.LinearFilter);
    assert.equal(tex.anisotropy, 16);
    assert.equal(frame.photoMat.roughness, 0.92, "Matte print roughness prevents specular glare washout");
    assert.equal(frame.photoMat.metalness, 0);
    assert.equal(frame.photoMat.envMapIntensity, 0.06);
    assert.equal(frame.photoMat.emissiveMap, tex);
    assert.equal(drawCalls.length, 0);

    const worldW = frame.artMesh.scale.x * frame.baseW;
    const worldH = frame.artMesh.scale.y * frame.baseH;
    assert.ok(Math.abs(worldW / worldH - 3024 / 4032) < 1e-4, "Original aspect ratio must remain uncropped");

    // 3. Oversized image > GPU maxTextureSize (6000x4000) resizes cleanly with high smoothing & exact aspect ratio
    const hugeFrame = gallery.frames[1];
    hugeFrame.src = "/api/media/cust-1/photo-02?v=123";
    hugeFrame.loaded = false;
    const hugeImg = { naturalWidth: 6000, naturalHeight: 4000, width: 6000, height: 4000 };
    const hugeTex = new THREE.Texture(hugeImg);
    gallery.loader = {
      load(_src, onLoad) {
        onLoad(hugeTex);
      },
    };
    gallery.ensureLazyLoaded(new THREE.Vector3(0, 0, hugeFrame.worldPos.z));
    assert.equal(drawCalls.length, 1);
    assert.equal(drawCalls[0].w, 4096);
    assert.equal(drawCalls[0].h, 2731);
    assert.equal(drawCalls[0].quality, "high");
  } finally {
    globalThis.document = origDoc;
  }
});

test("Media delivery routes preserve raw original bytes and never serve stale cache on unversioned photo URLs", async () => {
  const { sendBinaryWithRange } = await import("./repositoryFactory.js");
  const { SupabaseSaasRepository } = await import("./saasRepository.js");

  const captureHeaders = (url) => {
    let hdrs = {};
    sendBinaryWithRange(
      { url, headers: {} },
      {
        writeHead(_code, h) {
          hdrs = h;
        },
        end() {},
      },
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      "image/jpeg",
      false
    );
    return hdrs;
  };

  assert.match(captureHeaders("/api/media/site-1/photo-01?v=abc")["Cache-Control"], /immutable/);
  assert.match(captureHeaders("/api/media/site-1/photo-01")["Cache-Control"], /max-age=0, must-revalidate/);

  const signedRequests = [];
  const repo = new SupabaseSaasRepository({
    supabaseUrl: "https://example.supabase.co",
    apiKey: "anon-key",
    serviceRoleKey: "service-key",
    fetchImpl: async (url, init) => {
      const u = String(url);
      signedRequests.push({ u, body: init?.body });
      if (u.includes("saas_read_media_meta")) {
        return new Response(JSON.stringify([{ storage_bucket: "customer-media", storage_path: "lic/web/photo-01.jpg", mime_type: "image/jpeg" }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ signedURL: "/object/sign/customer-media/lic/web/photo-01.jpg?token=sig-raw" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  const signed = await repo.createPublishedMediaSignedUrl({
    publicSlug: "site-1",
    slotKey: "photo-01",
    redirectAllTypes: true,
  });
  assert.ok(signed?.signedUrl);
  const signCall = signedRequests.find((r) => r.u.includes("/storage/v1/object/sign/"));
  assert.ok(signCall);
  const bodyObj = JSON.parse(signCall.body);
  assert.equal(bodyObj.transform, undefined, "Signed URL generation must never attach Supabase image transform resizing");
  assert.equal(bodyObj.expiresIn, 3600);
});
