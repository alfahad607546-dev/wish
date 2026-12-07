import * as THREE from "three";
import { MEMORY_ZONES } from "../config/worldConfig.js";
import { QUALITY_PRESETS } from "../config/qualityProfile.js";

function createSharedFallbackTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 192;
  const ctx = canvas.getContext("2d");

  const grad = ctx.createLinearGradient(0, 0, 256, 192);
  grad.addColorStop(0, "#e6f6ee");
  grad.addColorStop(1, "#0b6e4a");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 192);

  ctx.strokeStyle = "#faf8f3";
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, 240, 176);

  ctx.fillStyle = "#ffffff";
  ctx.font = '600 16px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = "center";
  ctx.fillText("Memory Photo", 128, 96);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createNameplateTexture(title, width = 384) {
  const height = Math.round((width / 384) * 64);
  const s = width / 384;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#063b28";
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = "#d1fae5";
  ctx.lineWidth = Math.max(1.5, 3 * s);
  ctx.strokeRect(4 * s, 4 * s, 376 * s, 56 * s);

  ctx.fillStyle = "#faf8f3";
  ctx.font = `600 ${Math.round(20 * s)}px "Plus Jakarta Sans", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(title, width * 0.5, height * 0.5);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class GalleryFrames {
  constructor(scene, quality = QUALITY_PRESETS.high) {
    this.scene = scene;
    this.quality = quality;
    this.group = new THREE.Group();
    this.frames = [];
    this.loader = new THREE.TextureLoader();
    this.activeLoads = 0;

    this.buildFrames();
    this.scene.add(this.group);
  }

  buildFrames() {
    const outerMat = new THREE.MeshStandardMaterial({
      color: 0x094732,
      roughness: 0.32,
      metalness: 0.16,
    });
    const filletMat = new THREE.MeshStandardMaterial({
      color: 0xd4af37,
      roughness: 0.24,
      metalness: 0.72,
    });
    const matBoardMat = new THREE.MeshStandardMaterial({ color: 0xfaf8f3, roughness: 0.85 });
    const lampMat = new THREE.MeshStandardMaterial({
      color: 0xfaf8f3,
      emissive: 0xfff5d6,
      emissiveIntensity: 0.72,
    });
    const sharedFallbackTex = createSharedFallbackTexture();
    const glowMatBase = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.0,
    });

    const plaqueWidth = Math.min(384, this.quality.plaqueTexWidth ?? 384);

    for (const zone of MEMORY_ZONES) {
      for (const photo of zone.photos) {
        const frameGroup = new THREE.Group();
        const isLeft = photo.side === "left";
        const x = isLeft ? -9.42 : 9.42;
        const rotY = isLeft ? Math.PI * 0.5 : -Math.PI * 0.5;

        frameGroup.position.set(x, 2.25, photo.z);
        frameGroup.rotation.y = rotY;

        const backing = new THREE.Mesh(new THREE.BoxGeometry(2.42, 1.84, 0.1), outerMat);
        backing.castShadow = Boolean(this.quality.shadowsEnabled);
        frameGroup.add(backing);

        const matBoard = new THREE.Mesh(new THREE.BoxGeometry(2.14, 1.58, 0.118), matBoardMat);
        frameGroup.add(matBoard);

        const fillet = new THREE.Mesh(new THREE.BoxGeometry(1.94, 1.42, 0.122), filletMat);
        frameGroup.add(fillet);

        const photoMat = new THREE.MeshStandardMaterial({
          map: sharedFallbackTex,
          roughness: 0.42,
          metalness: 0.02,
        });
        const artMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.88, 1.36), photoMat);
        artMesh.position.z = 0.064;
        artMesh.userData.photoId = photo.id;
        frameGroup.add(artMesh);

        const plaque = new THREE.Mesh(
          new THREE.PlaneGeometry(1.36, 0.23),
          new THREE.MeshStandardMaterial({
            map: createNameplateTexture(photo.title, plaqueWidth),
            roughness: 0.4,
          })
        );
        plaque.position.set(0, -1.12, 0.02);
        frameGroup.add(plaque);

        const glowMat = glowMatBase.clone();
        const glowBorder = new THREE.Mesh(new THREE.PlaneGeometry(2.58, 2.0), glowMat);
        glowBorder.position.z = -0.02;
        frameGroup.add(glowBorder);

        const lampArm = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.05, 0.24), outerMat);
        lampArm.position.set(0, 1.07, 0.06);
        frameGroup.add(lampArm);

        const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.07, 0.18), lampMat);
        lamp.position.set(0, 1.07, 0.17);
        frameGroup.add(lamp);

        this.group.add(frameGroup);
        this.frames.push({
          ...photo,
          zoneId: zone.id,
          zoneTitle: zone.title,
          worldPos: new THREE.Vector3(x, 2.25, photo.z),
          artMesh,
          backing,
          photoMat,
          glowMat,
          loaded: false,
          loading: false,
        });
      }
    }
  }

  getCatalog() {
    return this.frames.map((f) => ({
      id: f.id,
      title: f.title,
      caption: f.caption,
      src: f.src,
      zoneId: f.zoneId,
      zoneTitle: f.zoneTitle,
    }));
  }

  getInteractiveMeshes() {
    const meshes = [];
    for (const f of this.frames) {
      meshes.push(f.artMesh);
      f.backing.userData.photoId = f.id;
      meshes.push(f.backing);
    }
    return meshes;
  }

  ensureLazyLoaded(playerPos) {
    const maxLoads = this.quality.maxConcurrentPhotoLoads ?? 2;
    for (const f of this.frames) {
      if (this.activeLoads >= maxLoads) break;
      if (f.loaded || f.loading) continue;
      if (Math.abs(playerPos.z - f.worldPos.z) < 20) {
        f.loading = true;
        this.activeLoads += 1;
        this.loader.load(
          f.src,
          (tex) => {
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.generateMipmaps = true;
            tex.minFilter = THREE.LinearMipmapLinearFilter;
            f.photoMat.map = tex;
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
      const dx = playerPos.x - f.worldPos.x;
      const dz = playerPos.z - f.worldPos.z;
      const dist = Math.hypot(dx, dz);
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
    }

    return nearest;
  }
}
