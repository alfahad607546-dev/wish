import * as THREE from "three";
import { QUALITY_PRESETS } from "../config/qualityProfile.js";

/**
 * Ambient magical fireflies drifting around the proposal stage, flowers, and couple.
 * Rendered as a single lightweight ShaderMaterial Points draw call for desktop and mobile smoothness.
 */
export class FireflySystem {
  constructor(scene, quality = QUALITY_PRESETS.high) {
    this.scene = scene;
    this.quality = quality;
    this.center = new THREE.Vector3(0, 0, -36.5);
    this.coupleCenter = new THREE.Vector3(0, 0.9, -36.5);
    this.active = false;
    this.opacity = 0;

    const scale = this.quality.particleScale ?? 1.0;
    this.count = Math.max(48, Math.round(145 * scale));
    this.particlesMeta = [];

    this.build();
  }

  build() {
    const positions = new Float32Array(this.count * 3);
    const colors = new Float32Array(this.count * 3);
    const sizes = new Float32Array(this.count);
    const alphas = new Float32Array(this.count);

    const palette = [
      new THREE.Color(0xc8ff3e), // warm yellow-green firefly
      new THREE.Color(0xdcff5e), // chartreuse firefly
      new THREE.Color(0xffe066), // warm golden firefly
      new THREE.Color(0xaef74a), // luminous meadow yellow-green
    ];

    for (let i = 0; i < this.count; i += 1) {
      const roleRoll = i / this.count;
      // Distribute organically: ~40% circling couple outer halo, ~35% near arch/flowers, ~25% stage rim
      let role = "flowers";
      let baseAngle = Math.random() * Math.PI * 2;
      let baseRadius = 2.0 + Math.random() * 3.1;
      let baseY = 0.45 + Math.random() * 3.1;

      if (roleRoll < 0.4) {
        role = "orbit";
        baseRadius = 1.55 + Math.random() * 2.15; // wide enough never to cover faces directly
        baseY = 0.35 + Math.random() * 2.15;
      } else if (roleRoll < 0.75) {
        role = "flowers";
        baseRadius = 3.1 + Math.random() * 2.45;
        baseY = 0.55 + Math.random() * 3.2;
      } else {
        role = "stage";
        baseRadius = 1.9 + Math.random() * 2.9;
        baseY = 0.22 + Math.random() * 1.1;
      }

      const c = palette[i % palette.length];
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;

      sizes[i] = 6.5 + Math.random() * 8.5;
      alphas[i] = 0;

      const px = this.center.x + Math.cos(baseAngle) * baseRadius;
      const pz = this.center.z + Math.sin(baseAngle) * baseRadius;
      positions[i * 3] = px;
      positions[i * 3 + 1] = baseY;
      positions[i * 3 + 2] = pz;

      this.particlesMeta.push({
        role,
        baseAngle,
        baseRadius,
        baseY,
        orbitSpeed: (Math.random() > 0.5 ? 1 : -1) * (0.14 + Math.random() * 0.28),
        wanderFreqX: 0.35 + Math.random() * 0.65,
        wanderFreqY: 0.55 + Math.random() * 0.9,
        wanderFreqZ: 0.4 + Math.random() * 0.6,
        wanderAmp: 0.22 + Math.random() * 0.42,
        bobAmp: 0.14 + Math.random() * 0.28,
        pulseFreq: 1.1 + Math.random() * 2.1,
        phase: Math.random() * Math.PI * 2,
      });
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    this.geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    this.geometry.setAttribute("aAlpha", new THREE.BufferAttribute(alphas, 1));

    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uMasterOpacity: { value: 0 },
        uPixelRatio: { value: Math.min(2, this.quality.maxPixelRatio ?? 1.5) },
      },
      vertexShader: `
        attribute float aSize;
        attribute float aAlpha;
        attribute vec3 color;
        varying vec3 vColor;
        varying float vAlpha;
        uniform float uPixelRatio;

        void main() {
          vColor = color;
          vAlpha = aAlpha;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uPixelRatio * (6.0 / max(1.2, -mvPosition.z));
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        uniform float uMasterOpacity;

        void main() {
          vec2 uv = gl_PointCoord - vec2(0.5);
          float d = length(uv);
          if (d > 0.5) discard;
          // Small, crisp warm yellow-green core with delicate soft outer bloom
          float core = smoothstep(0.18, 0.0, d);
          float halo = pow(max(0.0, 1.0 - d * 2.0), 2.8);
          float glow = core * 1.0 + halo * 0.52;
          vec3 finalCol = mix(vColor, vec3(1.0, 0.99, 0.86), core * 0.55);
          gl_FragColor = vec4(finalCol, glow * vAlpha * uMasterOpacity);
        }
      `,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.visible = false;
    this.points.frustumCulled = false;
    this.scene.add(this.points);
  }

  setCenter(stageCenter, coupleCenter = null) {
    if (stageCenter) this.center.copy(stageCenter);
    if (coupleCenter) this.coupleCenter.copy(coupleCenter);
  }

  setActive(active) {
    this.active = Boolean(active);
    if (this.active && this.points) {
      this.points.visible = true;
    }
  }

  update(dt, timeSec) {
    if (!this.points) return;

    const targetOpacity = this.active ? 1 : 0;
    const rate = this.active ? 0.85 : 1.6;
    this.opacity += (targetOpacity - this.opacity) * Math.min(1, rate * dt);
    this.material.uniforms.uMasterOpacity.value = this.opacity;

    if (this.opacity <= 0.005 && !this.active) {
      this.points.visible = false;
      return;
    }

    const posAttr = this.geometry.attributes.position;
    const alphaAttr = this.geometry.attributes.aAlpha;
    const posArr = posAttr.array;
    const alphaArr = alphaAttr.array;

    for (let i = 0; i < this.count; i += 1) {
      const m = this.particlesMeta[i];
      const anchor = m.role === "orbit" ? this.coupleCenter : this.center;

      const angle = m.baseAngle + timeSec * m.orbitSpeed + Math.sin(timeSec * 0.25 + m.phase) * 0.35;
      const radialDrift = Math.sin(timeSec * m.wanderFreqX + m.phase) * m.wanderAmp;
      const r = m.baseRadius + radialDrift;

      let px = anchor.x + Math.cos(angle) * r + Math.cos(timeSec * m.wanderFreqZ + m.phase * 1.7) * 0.16;
      let pz = anchor.z + Math.sin(angle) * r + Math.sin(timeSec * m.wanderFreqX + m.phase * 1.3) * 0.16;
      let py = Math.max(0.22, m.baseY + Math.sin(timeSec * m.wanderFreqY + m.phase) * m.bobAmp);

      // Keep clear of couple face volume (never obscure faces)
      const dxC = px - this.coupleCenter.x;
      const dzC = pz - this.coupleCenter.z;
      const horizDistSq = dxC * dxC + dzC * dzC;
      if (horizDistSq < 1.15 * 1.15 && py > 0.72 && py < 1.68) {
        const horizDist = Math.max(0.05, Math.sqrt(horizDistSq));
        const pushScale = 1.18 / horizDist;
        px = this.coupleCenter.x + dxC * pushScale;
        pz = this.coupleCenter.z + dzC * pushScale;
      }

      posArr[i * 3] = px;
      posArr[i * 3 + 1] = py;
      posArr[i * 3 + 2] = pz;

      // Asynchronous natural twinkle pulse
      const pulse = 0.22 + 0.78 * (0.5 + 0.5 * Math.sin(timeSec * m.pulseFreq + m.phase * 2.1));
      alphaArr[i] = pulse;
    }

    posAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
  }
}
