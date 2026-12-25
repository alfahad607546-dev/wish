import * as THREE from "three";
import { MEMORY_ZONES } from "./worldConfig.js";
import { QUALITY_PRESETS } from "./qualityProfile.js";

function createWarmCanvasPlaceholder() {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 48;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#faf6ee";
  ctx.fillRect(0, 0, 64, 48);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createPlayBadgeTexture(size = 128) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const c = size * 0.5;
  const r = size * 0.38;

  if (typeof ctx.arc === "function" && typeof ctx.fill === "function") {
    // Soft translucent emerald circular glass badge with champagne-gold ring
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(6, 78, 59, 0.72)";
    ctx.fill();

    ctx.lineWidth = Math.max(2, size * 0.032);
    ctx.strokeStyle = "#e3c686";
    ctx.stroke();

    // Minimal pearl-white play triangle slightly offset rightward for optical balance
    ctx.beginPath();
    ctx.moveTo(c - r * 0.24, c - r * 0.34);
    ctx.lineTo(c + r * 0.42, c);
    ctx.lineTo(c - r * 0.24, c + r * 0.34);
    if (typeof ctx.closePath === "function") ctx.closePath();
    ctx.fillStyle = "#faf9f4";
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class GalleryFrames {
  constructor(scene, quality = QUALITY_PRESETS.high, options = {}) {
    this.scene = scene;
    this.quality = quality;
    this.maxAnisotropy = Math.max(1, Number(options.maxAnisotropy || quality.maxAnisotropy || 4));
    this.maxTextureSize = Math.max(2048, Number(options.maxTextureSize || 4096));
    this.zones = Array.isArray(options.zones) && options.zones.length > 0 ? options.zones : MEMORY_ZONES;
    this.group = new THREE.Group();
    this.frames = [];
    this.loader = new THREE.TextureLoader();
    this.loader.setCrossOrigin?.("anonymous");
    this.activeLoads = 0;

    this.buildFrames();
    this.scene.add(this.group);
  }

  buildFrames() {
    const outerMat = new THREE.MeshStandardMaterial({
      color: 0x073d2b,
      roughness: 0.28,
      metalness: 0.22,
    });
    const filletMat = new THREE.MeshStandardMaterial({
      color: 0xd9b54a,
      roughness: 0.2,
      metalness: 0.78,
    });
    const matBoardMat = new THREE.MeshStandardMaterial({ color: 0xfaf6ee, roughness: 0.88 });
    const lampMat = new THREE.MeshStandardMaterial({
      color: 0xfdf9ef,
      emissive: 0xfff0c8,
      emissiveIntensity: 0.85,
      roughness: 0.22,
    });
    const sharedCanvasTex = createWarmCanvasPlaceholder();
    const sharedPlayBadgeTex = createPlayBadgeTexture(128);
    const glowMatBase = new THREE.MeshBasicMaterial({
      color: 0xd9b54a,
      transparent: true,
      opacity: 0.0,
    });

    for (const zone of this.zones) {
      for (const photo of zone.photos) {
        const frameGroup = new THREE.Group();
        const isLeft = photo.side === "left";
        const x = isLeft ? -9.42 : 9.42;
        const rotY = isLeft ? Math.PI * 0.5 : -Math.PI * 0.5;
        const isEmptySlot = !photo.src;
        const isVideo = photo.mediaType === "video";

        // Dedicated 16:9 horizontal landscape gallery frame for the video; 4:3 gallery frame for photos
        const dims = isVideo
          ? {
              y: 2.28,
              backW: 3.16,
              backH: 2.02,
              matW: 2.84,
              matH: 1.72,
              filletW: 2.64,
              filletH: 1.52,
              artW: 2.56,
              artH: 1.44,
              lampY: 1.15,
              lampW: 1.24,
            }
          : {
              y: 2.25,
              backW: 2.46,
              backH: 1.88,
              matW: 2.14,
              matH: 1.58,
              filletW: 1.94,
              filletH: 1.42,
              artW: 1.88,
              artH: 1.36,
              lampY: 1.08,
              lampW: 0.94,
            };

        frameGroup.position.set(x, dims.y, photo.z);
        frameGroup.rotation.y = rotY;

        // Outer luxury emerald frame body + outer golden bead trim
        const backing = new THREE.Mesh(new THREE.BoxGeometry(dims.backW, dims.backH, 0.1), outerMat);
        backing.castShadow = Boolean(this.quality.shadowsEnabled);
        frameGroup.add(backing);

        const trimTop = new THREE.Mesh(new THREE.BoxGeometry(dims.backW + 0.04, 0.04, 0.12), filletMat);
        trimTop.position.set(0, dims.backH * 0.5, 0.01);
        const trimBot = trimTop.clone();
        trimBot.position.y = -dims.backH * 0.5;
        const trimLeft = new THREE.Mesh(new THREE.BoxGeometry(0.04, dims.backH + 0.04, 0.12), filletMat);
        trimLeft.position.set(-dims.backW * 0.5, 0, 0.01);
        const trimRight = trimLeft.clone();
        trimRight.position.x = dims.backW * 0.5;
        frameGroup.add(trimTop, trimBot, trimLeft, trimRight);

        const matBoard = new THREE.Mesh(new THREE.BoxGeometry(dims.matW, dims.matH, 0.118), matBoardMat);
        frameGroup.add(matBoard);

        const fillet = new THREE.Mesh(new THREE.BoxGeometry(dims.filletW, dims.filletH, 0.122), filletMat);
        frameGroup.add(fillet);

        if (isVideo) {
          // Deep emerald velvet screen backdrop inside the 16:9 horizontal aperture behind object-fit:contain video
          const apertureBackdrop = new THREE.Mesh(
            new THREE.PlaneGeometry(dims.artW, dims.artH),
            new THREE.MeshStandardMaterial({ color: 0x052419, roughness: 0.85, metalness: 0.05 })
          );
          apertureBackdrop.position.z = 0.062;
          frameGroup.add(apertureBackdrop);
        }

        // Interior media plane or clean empty cream interior
        const photoMat = isEmptySlot
          ? new THREE.MeshStandardMaterial({
              color: 0xf7f2e7,
              roughness: 0.92,
              metalness: 0.0,
            })
          : new THREE.MeshStandardMaterial({
              color: 0xffffff,
              map: sharedCanvasTex,
              roughness: isVideo ? 0.32 : 0.92,
              metalness: 0.0,
              envMapIntensity: isVideo ? 0.12 : 0.06,
            });
        const artMesh = new THREE.Mesh(new THREE.PlaneGeometry(dims.artW, dims.artH), photoMat);
        artMesh.position.z = 0.064;
        artMesh.userData.photoId = photo.id;
        frameGroup.add(artMesh);

        // Minimal frosted emerald-gold play emblem overlay on the video frame
        let playBadgeMesh = null;
        if (!isEmptySlot && isVideo) {
          const playBadgeMat = new THREE.MeshBasicMaterial({
            map: sharedPlayBadgeTex,
            transparent: true,
            opacity: 0.92,
            depthWrite: false,
          });
          playBadgeMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.38, 0.38), playBadgeMat);
          playBadgeMesh.position.set(0, 0, 0.074);
          playBadgeMesh.userData.photoId = photo.id;
          frameGroup.add(playBadgeMesh);
        }

        const glowMat = glowMatBase.clone();
        const glowBorder = new THREE.Mesh(
          new THREE.PlaneGeometry(dims.backW + 0.16, dims.backH + 0.16),
          glowMat
        );
        glowBorder.position.z = -0.02;
        frameGroup.add(glowBorder);

        // Twin brass gallery picture-light brackets + hood + diffuser
        const bracketSpan = dims.lampW * 0.38;
        for (const lx of [-bracketSpan, bracketSpan]) {
          const bracket = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.24, 8), filletMat);
          bracket.rotation.x = Math.PI * 0.5;
          bracket.position.set(lx, dims.lampY + 0.02, 0.08);
          frameGroup.add(bracket);
        }
        const lampShade = new THREE.Mesh(
          new THREE.CylinderGeometry(0.055, 0.075, dims.lampW + 0.08, 12, 1, false, 0, Math.PI),
          filletMat
        );
        lampShade.rotation.z = Math.PI * 0.5;
        lampShade.rotation.x = -Math.PI * 0.3;
        lampShade.position.set(0, dims.lampY + 0.02, 0.2);
        frameGroup.add(lampShade);

        const lamp = new THREE.Mesh(new THREE.BoxGeometry(dims.lampW, 0.04, 0.11), lampMat);
        lamp.position.set(0, dims.lampY, 0.19);
        frameGroup.add(lamp);

        this.group.add(frameGroup);
        this.frames.push({
          ...photo,
          mediaType: photo.mediaType || "image",
          zoneId: zone.id,
          zoneTitle: zone.title,
          worldPos: new THREE.Vector3(x, dims.y, photo.z),
          baseW: dims.artW,
          baseH: dims.artH,
          filletBaseW: dims.filletW,
          filletBaseH: dims.filletH,
          artMesh,
          playBadgeMesh,
          fillet,
          backing,
          photoMat,
          glowMat,
          videoEl: null,
          loaded: isEmptySlot,
          loading: false,
        });
      }
    }
  }

  applyAspectFit(frame, mediaWidth, mediaHeight) {
    if (!mediaWidth || !mediaHeight) return;
    const maxW = frame.baseW || 1.88;
    const maxH = frame.baseH || 1.36;
    const aspect = mediaWidth / mediaHeight;
    let fitW = maxW;
    let fitH = maxH;
    if (aspect > maxW / maxH) {
      fitH = maxW / aspect;
    } else {
      fitW = maxH * aspect;
    }
    frame.artMesh.scale.set(fitW / maxW, fitH / maxH, 1);
    // Keep the outer 16:9 horizontal landscape frame & fillet fixed for video; hug photos closely
    if (frame.fillet && frame.mediaType !== "video") {
      frame.fillet.scale.set(
        (fitW + 0.06) / (frame.filletBaseW || 1.94),
        (fitH + 0.06) / (frame.filletBaseH || 1.42),
        1
      );
    }
  }

  loadVideoFrame(frame) {
    if (typeof document === "undefined") {
      frame.loaded = true;
      return;
    }
    frame.loading = true;
    this.activeLoads += 1;

    const video = document.createElement("video");
    video.src = frame.src;
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.loop = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    frame.videoEl = video;

    let finalized = false;
    const finalize = () => {
      if (finalized) return;
      finalized = true;
      frame.loaded = true;
      frame.loading = false;
      this.activeLoads = Math.max(0, this.activeLoads - 1);
    };

    video.addEventListener("loadedmetadata", () => {
      this.applyAspectFit(frame, video.videoWidth, video.videoHeight);
    });

    video.addEventListener("loadeddata", () => {
      const videoTex = new THREE.VideoTexture(video);
      videoTex.colorSpace = THREE.SRGBColorSpace;
      videoTex.minFilter = THREE.LinearFilter;
      videoTex.magFilter = THREE.LinearFilter;
      videoTex.anisotropy = this.maxAnisotropy;
      videoTex.generateMipmaps = false;

      frame.photoMat.map = videoTex;
      frame.photoMat.needsUpdate = true;
      finalize();
      // Muted preview loop only (never autoplay with sound)
      video.play().catch(() => {});
    });

    video.addEventListener("error", finalize);
    if (typeof video.load === "function") video.load();
  }

  getCatalog() {
    return this.frames.map((f) => ({
      id: f.id,
      title: f.title,
      caption: f.caption,
      mediaType: f.mediaType || "image",
      src: f.src,
      futurePath: f.futurePath || null,
      isPersonalSlot: Boolean(f.isPersonalSlot),
      zoneId: f.zoneId,
      zoneTitle: f.zoneTitle,
    }));
  }

  getInteractiveMeshes() {
    const meshes = [];
    for (const f of this.frames) {
      if (!f.src) continue;
      meshes.push(f.artMesh);
      f.backing.userData.photoId = f.id;
      meshes.push(f.backing);
      if (f.playBadgeMesh) {
        meshes.push(f.playBadgeMesh);
      }
    }
    return meshes;
  }

  preparePhotoTexture(tex) {
    if (!tex) return tex;
    const img = tex.image;
    const naturalW = img?.naturalWidth || img?.width || 0;
    const naturalH = img?.naturalHeight || img?.height || 0;

    // Preserve 100% original resolution unless image exceeds GPU MAX_TEXTURE_SIZE
    if (
      img &&
      naturalW > 0 &&
      naturalH > 0 &&
      Math.max(naturalW, naturalH) > this.maxTextureSize &&
      typeof document !== "undefined"
    ) {
      const scale = this.maxTextureSize / Math.max(naturalW, naturalH);
      const dstW = Math.max(1, Math.round(naturalW * scale));
      const dstH = Math.max(1, Math.round(naturalH * scale));
      const canvas = document.createElement("canvas");
      canvas.width = dstW;
      canvas.height = dstH;
      const ctx = canvas.getContext?.("2d");
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, dstW, dstH);
        tex.image = canvas;
      }
    }

    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = this.maxAnisotropy;
    tex.needsUpdate = true;
    return { tex, naturalW, naturalH };
  }

  ensureLazyLoaded(playerPos) {
    const maxLoads = this.quality.maxConcurrentPhotoLoads ?? 2;
    for (const f of this.frames) {
      if (this.activeLoads >= maxLoads) break;
      if (f.loaded || f.loading || !f.src) continue;
      if (Math.abs(playerPos.z - f.worldPos.z) < 20) {
        if (f.mediaType === "video") {
          this.loadVideoFrame(f);
          continue;
        }
        f.loading = true;
        this.activeLoads += 1;
        this.loader.load(
          f.src,
          (tex) => {
            const prepared = this.preparePhotoTexture(tex);
            const naturalW = prepared?.naturalW || 0;
            const naturalH = prepared?.naturalH || 0;
            if (naturalW > 0 && naturalH > 0) {
              this.applyAspectFit(f, naturalW, naturalH);
            }

            const img = tex.image;
            if (typeof img?.decode === "function") {
              img.decode().then(() => {
                tex.needsUpdate = true;
                f.photoMat.needsUpdate = true;
              }).catch(() => {});
            }

            f.photoMat.map = tex;
            if (f.photoMat.emissive && typeof f.photoMat.emissive.setHex === "function") {
              f.photoMat.emissive.setHex(0xffffff);
              f.photoMat.emissiveMap = tex;
              f.photoMat.emissiveIntensity = 0.16;
            }
            f.photoMat.needsUpdate = true;
            f.loaded = true;
            f.loading = false;
            this.activeLoads = Math.max(0, this.activeLoads - 1);
          },
          undefined,
          () => {
            f.loaded = true;
            f.loading = false;
            this.activeLoads = Math.max(0, this.activeLoads - 1);
          }
        );
      }
    }
  }

  findNearestInRange(playerPos, maxDistance = 3.5) {
    let nearest = null;
    let bestDist = maxDistance;
    for (const f of this.frames) {
      if (!f.src) continue;
      const dx = playerPos.x - f.worldPos.x;
      const dz = playerPos.z - f.worldPos.z;
      const dist = Math.hypot(dx, dz);

      // Pause off-distance muted video frames to preserve mobile 60 FPS performance
      if (f.videoEl && f.loaded) {
        if (Math.abs(dz) > 22 && !f.videoEl.paused) {
          f.videoEl.pause();
        } else if (Math.abs(dz) <= 18 && f.videoEl.paused) {
          f.videoEl.play().catch(() => {});
        }
      }

      if (dist < bestDist) {
        bestDist = dist;
        nearest = f;
      }
    }

    for (const f of this.frames) {
      const targetOpacity = nearest && nearest.id === f.id ? 0.35 : 0.0;
      if (Math.abs(targetOpacity - f.glowMat.opacity) > 0.005) {
        f.glowMat.opacity += (targetOpacity - f.glowMat.opacity) * 0.16;
      }
      if (f.playBadgeMesh) {
        const targetBadge = nearest && nearest.id === f.id ? 1.0 : 0.85;
        f.playBadgeMesh.material.opacity +=
          (targetBadge - f.playBadgeMesh.material.opacity) * 0.14;
      }
    }

    return nearest;
  }
}
