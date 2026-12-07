import * as THREE from "three";
import { QUALITY_PRESETS } from "../config/qualityProfile.js";

const FIREWORK_PALETTE = [
  new THREE.Color(0xffffff),
  new THREE.Color(0xf48fb1),
  new THREE.Color(0x6ee7b7),
  new THREE.Color(0xa78bfa),
  new THREE.Color(0xffe49e),
  new THREE.Color(0xffccb3),
];

const CONFETTI_COLORS = [0x10b981, 0xf48fb1, 0xa78bfa, 0xffffff, 0xfde047, 0xd4af37];
const PETAL_COLORS = [0xffffff, 0xf48fb1, 0xddd6fe, 0xffccb3, 0xfef08a];

function createSoftSparkTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.35, "rgba(255,255,255,0.85)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class HallCelebration3D {
  constructor(scene, quality = QUALITY_PRESETS.high) {
    this.scene = scene;
    this.quality = quality;
    const scale = quality.particleScale ?? 1.0;
    this.group = new THREE.Group();
    this.group.visible = false;
    this.active = false;
    this.lastBurstTime = 0;

    // 1. 3D Fireworks Pool (THREE.Points)
    this.maxSparks = Math.max(96, Math.round(280 * scale));
    this.sparkData = [];
    const positions = new Float32Array(this.maxSparks * 3);
    const colors = new Float32Array(this.maxSparks * 3);
    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.sparkGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

    this.sparkMat = new THREE.PointsMaterial({
      size: 0.28,
      map: createSoftSparkTexture(),
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.sparkPoints = new THREE.Points(this.sparkGeo, this.sparkMat);
    this.sparkPoints.frustumCulled = false;
    this.group.add(this.sparkPoints);

    for (let i = 0; i < this.maxSparks; i += 1) {
      this.sparkData.push({
        active: false,
        x: 0,
        y: -50,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 1,
        color: FIREWORK_PALETTE[0],
      });
    }

    // 2. 3D Hall-Wide Confetti (InstancedMesh)
    this.confettiCount = Math.max(55, Math.round(150 * scale));
    const confettiGeo = new THREE.PlaneGeometry(0.11, 0.06);
    const confettiMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
    });
    this.confettiMesh = new THREE.InstancedMesh(confettiGeo, confettiMat, this.confettiCount);
    this.confettiMesh.frustumCulled = false;
    this.confettiItems = [];

    const tmpColor = new THREE.Color();
    for (let i = 0; i < this.confettiCount; i += 1) {
      tmpColor.setHex(CONFETTI_COLORS[i % CONFETTI_COLORS.length]);
      this.confettiMesh.setColorAt(i, tmpColor);
      this.confettiItems.push({
        x: (Math.random() - 0.5) * 14,
        y: 1 + Math.random() * 6.5,
        z: -41 + Math.random() * 24,
        vx: (Math.random() - 0.5) * 0.6,
        vy: -(0.9 + Math.random() * 1.1),
        vz: (Math.random() - 0.5) * 0.6,
        rx: Math.random() * Math.PI,
        ry: Math.random() * Math.PI,
        vrx: (Math.random() - 0.5) * 4,
        vry: (Math.random() - 0.5) * 4,
      });
    }
    this.confettiMesh.instanceColor.needsUpdate = true;
    this.group.add(this.confettiMesh);

    // 3. 3D Falling Flower Petals (InstancedMesh)
    this.petalCount = Math.max(40, Math.round(110 * scale));
    const petalShape = new THREE.Shape();
    petalShape.moveTo(0, 0);
    petalShape.quadraticCurveTo(0.06, 0.08, 0, 0.14);
    petalShape.quadraticCurveTo(-0.06, 0.08, 0, 0);
    const petalGeo = new THREE.ShapeGeometry(petalShape);
    const petalMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
    });
    this.petalMesh = new THREE.InstancedMesh(petalGeo, petalMat, this.petalCount);
    this.petalMesh.frustumCulled = false;
    this.petalItems = [];

    for (let i = 0; i < this.petalCount; i += 1) {
      tmpColor.setHex(PETAL_COLORS[i % PETAL_COLORS.length]);
      this.petalMesh.setColorAt(i, tmpColor);
      this.petalItems.push({
        x: (Math.random() - 0.5) * 12,
        y: 1.5 + Math.random() * 6.2,
        z: -41 + Math.random() * 18,
        vy: -(0.55 + Math.random() * 0.55),
        phase: Math.random() * Math.PI * 2,
        sway: 0.4 + Math.random() * 0.6,
        rot: Math.random() * Math.PI * 2,
      });
    }
    this.petalMesh.instanceColor.needsUpdate = true;
    this.group.add(this.petalMesh);

    this.dummy = new THREE.Object3D();
    this.scene.add(this.group);
  }

  spawnFireworkBurst(cx, cy, cz, count = 42, speedScale = 1) {
    const color = FIREWORK_PALETTE[Math.floor(Math.random() * FIREWORK_PALETTE.length)];
    let spawned = 0;
    for (const s of this.sparkData) {
      if (s.active) continue;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const speed = (2.2 + Math.random() * 3.4) * speedScale;

      s.active = true;
      s.x = cx;
      s.y = cy;
      s.z = cz;
      s.vx = Math.sin(phi) * Math.cos(theta) * speed;
      s.vy = Math.cos(phi) * speed + 0.8;
      s.vz = Math.sin(phi) * Math.sin(theta) * speed;
      s.life = 0;
      s.maxLife = 1.05 + Math.random() * 0.7;
      s.color = color;

      spawned += 1;
      if (spawned >= count) break;
    }
  }

  start(originPos) {
    this.active = true;
    this.group.visible = true;
    this.lastBurstTime = 0;

    if (originPos) {
      this.spawnFireworkBurst(originPos.x, originPos.y + 0.4, originPos.z, 36, 0.75);
    }
    this.spawnFireworkBurst(-2.4, 4.9, -38.5, 44, 1.0);
    this.spawnFireworkBurst(2.6, 5.2, -39.5, 44, 1.0);
  }

  stop() {
    this.active = false;
    this.group.visible = false;
  }

  update(dt, timeSec) {
    if (!this.active) return;
    const safeDt = Math.min(dt, 0.05);

    if (timeSec - this.lastBurstTime > 0.95) {
      this.lastBurstTime = timeSec;
      this.spawnFireworkBurst(
        (Math.random() - 0.5) * 10,
        4.2 + Math.random() * 2.4,
        -33 - Math.random() * 8,
        38,
        1.0
      );
    }

    const posAttr = this.sparkGeo.getAttribute("position");
    const colAttr = this.sparkGeo.getAttribute("color");

    for (let i = 0; i < this.maxSparks; i += 1) {
      const s = this.sparkData[i];
      if (!s.active) {
        posAttr.setXYZ(i, 0, -50, 0);
        continue;
      }

      s.life += safeDt;
      if (s.life >= s.maxLife) {
        s.active = false;
        posAttr.setXYZ(i, 0, -50, 0);
        continue;
      }

      s.vy -= 2.4 * safeDt;
      s.vx *= 0.98;
      s.vz *= 0.98;
      s.x += s.vx * safeDt;
      s.y += s.vy * safeDt;
      s.z += s.vz * safeDt;

      const fade = 1 - s.life / s.maxLife;
      posAttr.setXYZ(i, s.x, s.y, s.z);
      colAttr.setXYZ(i, s.color.r * fade, s.color.g * fade, s.color.b * fade);
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;

    for (let i = 0; i < this.confettiCount; i += 1) {
      const c = this.confettiItems[i];
      c.x += (c.vx + Math.sin(timeSec * 1.8 + i) * 0.25) * safeDt;
      c.y += c.vy * safeDt;
      c.z += c.vz * safeDt;
      c.rx += c.vrx * safeDt;
      c.ry += c.vry * safeDt;
      if (c.y < 0.15) {
        c.y = 7.4;
        c.x = (Math.random() - 0.5) * 14;
      }

      this.dummy.position.set(c.x, c.y, c.z);
      this.dummy.rotation.set(c.rx, c.ry, 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.confettiMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.confettiMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < this.petalCount; i += 1) {
      const p = this.petalItems[i];
      p.y += p.vy * safeDt;
      p.x += Math.sin(timeSec * 1.3 + p.phase) * p.sway * safeDt;
      p.z += Math.cos(timeSec * 1.1 + p.phase) * p.sway * 0.6 * safeDt;
      if (p.y < 0.12) {
        p.y = 7.2;
        p.x = (Math.random() - 0.5) * 12;
      }

      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(Math.sin(timeSec + p.phase) * 0.5, p.rot + timeSec * 0.7, 0.35);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.petalMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.petalMesh.instanceMatrix.needsUpdate = true;
  }
}

