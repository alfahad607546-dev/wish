import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { MEMORY_ZONES } from "./worldConfig.js";
import { QUALITY_PRESETS } from "./qualityProfile.js";

function prepGeo(geo) {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
  if (!nonIndexed.getAttribute("normal")) {
    nonIndexed.computeVertexNormals();
  }
  if (nonIndexed.getAttribute("uv")) {
    nonIndexed.deleteAttribute("uv");
  }
  return nonIndexed;
}

/**
 * Multi-layered 3D Rose bud geometry (inner core + 2 staggered cupped petal rings).
 */
function createRoseGeometry() {
  const parts = [];
  const core = new THREE.SphereGeometry(0.052, 8, 6);
  core.scale(1, 1.15, 1);
  parts.push(prepGeo(core));

  for (let ring = 0; ring < 2; ring += 1) {
    const count = ring === 0 ? 5 : 6;
    const radius = ring === 0 ? 0.048 : 0.082;
    const tilt = ring === 0 ? 0.42 : 0.72;
    const scale = ring === 0 ? 0.055 : 0.072;

    for (let i = 0; i < count; i += 1) {
      const a = (i / count) * Math.PI * 2 + ring * 0.4;
      const petal = new THREE.SphereGeometry(scale, 7, 6);
      petal.scale(1.1, 1.25, 0.35);
      petal.rotateX(tilt);
      petal.rotateY(a);
      petal.translate(Math.sin(a) * radius, ring * -0.008, Math.cos(a) * radius);
      parts.push(prepGeo(petal));
    }
  }
  return mergeGeometries(parts, false);
}

/**
 * Cupped 3D Tulip chalice geometry (6 overlapping upright petals).
 */
function createTulipGeometry() {
  const parts = [];
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    const r = i % 2 === 0 ? 0.036 : 0.044;
    const petal = new THREE.SphereGeometry(0.052, 7, 6);
    petal.scale(0.8, 1.65, 0.32);
    petal.rotateX(0.18);
    petal.rotateY(a);
    petal.translate(Math.sin(a) * r, 0.04, Math.cos(a) * r);
    parts.push(prepGeo(petal));
  }
  return mergeGeometries(parts, false);
}

/**
 * Flared 6-petal 3D White Lily geometry.
 */
function createLilyGeometry() {
  const parts = [];
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    const petal = new THREE.SphereGeometry(0.05, 7, 5);
    petal.scale(0.58, 1.9, 0.22);
    petal.rotateX(0.92);
    petal.rotateY(a);
    petal.translate(Math.sin(a) * 0.075, 0.02, Math.cos(a) * 0.075);
    parts.push(prepGeo(petal));
  }
  return mergeGeometries(parts, false);
}

/**
 * Vertical spiral spike of tiny 3D Lavender florets.
 */
function createLavenderGeometry() {
  const parts = [];
  for (let i = 0; i < 10; i += 1) {
    const t = i / 9;
    const a = i * 1.45;
    const r = 0.024 * (1 - t * 0.45);
    const floret = new THREE.SphereGeometry(0.025, 6, 5);
    floret.scale(0.95, 1.25, 0.95);
    floret.translate(Math.cos(a) * r, t * 0.22, Math.sin(a) * r);
    parts.push(prepGeo(floret));
  }
  return mergeGeometries(parts, false);
}

/**
 * 10-petal 3D Daisy ring geometry.
 */
function createDaisyPetalGeometry() {
  const parts = [];
  for (let i = 0; i < 10; i += 1) {
    const a = (i / 10) * Math.PI * 2;
    const petal = new THREE.SphereGeometry(0.026, 6, 4);
    petal.scale(0.55, 1.8, 0.22);
    petal.rotateX(Math.PI * 0.45);
    petal.rotateY(a);
    petal.translate(Math.sin(a) * 0.065, 0, Math.cos(a) * 0.065);
    parts.push(prepGeo(petal));
  }
  return mergeGeometries(parts, false);
}

/**
 * Lush spherical 3D Hydrangea blossom cluster.
 */
function createHydrangeaGeometry() {
  const parts = [];
  const offsets = [
    [0, 0.09, 0],
    [0.065, 0.05, 0],
    [-0.065, 0.05, 0],
    [0, 0.05, 0.065],
    [0, 0.05, -0.065],
    [0.05, 0.02, 0.05],
    [-0.05, 0.02, 0.05],
    [0.05, 0.02, -0.05],
    [-0.05, 0.02, -0.05],
    [0.08, -0.01, 0],
    [-0.08, -0.01, 0],
    [0, -0.01, 0.08],
  ];
  for (const [x, y, z] of offsets) {
    const floret = new THREE.DodecahedronGeometry(0.044, 0);
    floret.translate(x, y, z);
    parts.push(prepGeo(floret));
  }
  return mergeGeometries(parts, false);
}

/**
 * Airy cloud of small white 3D Baby-Breath micro-blossoms.
 */
function createBabysBreathGeometry() {
  const parts = [];
  for (let i = 0; i < 9; i += 1) {
    const a = i * 2.399;
    const r = 0.04 + (i % 3) * 0.032;
    const y = ((i % 4) - 1.5) * 0.032;
    const bud = new THREE.SphereGeometry(0.017, 5, 4);
    bud.translate(Math.cos(a) * r, y, Math.sin(a) * r);
    parts.push(prepGeo(bud));
  }
  return mergeGeometries(parts, false);
}

/**
 * Sculpted 3D foliage cluster for vases, pillars, and vines.
 */
function createLeafClusterGeometry() {
  const parts = [];
  for (let i = 0; i < 5; i += 1) {
    const a = (i / 5) * Math.PI * 2;
    const leaf = new THREE.SphereGeometry(0.055, 6, 5);
    leaf.scale(0.55, 1.75, 0.18);
    leaf.rotateX(0.65);
    leaf.rotateY(a);
    leaf.translate(Math.sin(a) * 0.06, 0.02, Math.cos(a) * 0.06);
    parts.push(prepGeo(leaf));
  }
  return mergeGeometries(parts, false);
}

const PALETTE = Object.freeze({
  pinkRose: 0xf6b8c8,
  rosePink: 0xee9bb2,
  redRose: 0xdf7b96,
  whiteRose: 0xfcf9f2,
  purpleRose: 0xf3d4cc,
  purpleTulip: 0xf2b5c4,
  pinkTulip: 0xf8cad6,
  whiteLily: 0xfffdf9,
  lavender: 0xf7d6c4,
  yellowDaisy: 0xfdf1d6,
  goldenCenter: 0xd9b54a,
  hydrangeaPink: 0xfadce4,
  hydrangeaLavender: 0xf9e2d2,
  hydrangeaCream: 0xfcf8ef,
  peachPastel: 0xffcfb8,
  emeraldLeaf: 0x157f57,
  deepLeaf: 0x0b573b,
});

export class FloralDecor {
  constructor(scene, quality = QUALITY_PRESETS.high) {
    this.scene = scene;
    this.quality = quality;
    this.group = new THREE.Group();
    this.swayNodes = [];
    this.chandeliers = [];
    this.lodClusters = [];
    this.fallingPetals = [];
    this._lodCam = { matrixWorld: new THREE.Matrix4(), zoom: 1 };

    // Collect instanced placements before allocating exact InstancedMeshes
    this.buckets = {
      roses: [],
      tulips: [],
      lilies: [],
      lavenders: [],
      daisies: [],
      hydrangeas: [],
      babysBreath: [],
      leaves: [],
      scatteredPetals: [],
    };

    this.buildAllPlacements();
    this.commitInstancedMeshes();
    this.buildAmbientFallingPetals();
    this.scene.add(this.group);
  }

  pushFlower(type, pos, rot, scale, colorHex) {
    this.buckets[type].push({
      pos: pos.clone(),
      rot: rot.clone(),
      scale,
      color: new THREE.Color(colorHex),
    });
  }

  /**
   * Adds a lush multi-species 3D floral bouquet at (cx, cy, cz).
   */
  addBouquet(cx, cy, cz, { radius = 0.36, density = 12, includeBabysBreath = true } = {}) {
    const roseColors = [PALETTE.whiteRose, PALETTE.pinkRose, PALETTE.peachPastel, PALETTE.rosePink];
    const hydrangeaColors = [
      PALETTE.hydrangeaCream,
      PALETTE.hydrangeaPink,
      PALETTE.hydrangeaLavender,
    ];

    for (let i = 0; i < density; i += 1) {
      const a = i * 2.399;
      const r = radius * (0.25 + 0.72 * Math.sqrt((i + 0.5) / density));
      const x = cx + Math.cos(a) * r;
      const z = cz + Math.sin(a) * r;
      const y = cy + (1 - r / (radius + 0.1)) * 0.24;
      const rot = new THREE.Euler((Math.random() - 0.5) * 0.45, a, (Math.random() - 0.5) * 0.45);
      const s = 0.85 + Math.random() * 0.4;

      const mod = i % 7;
      if (mod === 0 || mod === 3) {
        this.pushFlower("roses", new THREE.Vector3(x, y, z), rot, s * 1.15, roseColors[i % roseColors.length]);
      } else if (mod === 1) {
        this.pushFlower(
          "tulips",
          new THREE.Vector3(x, y + 0.04, z),
          rot,
          s * 1.08,
          i % 2 === 0 ? PALETTE.peachPastel : PALETTE.pinkTulip
        );
      } else if (mod === 2) {
        this.pushFlower("lilies", new THREE.Vector3(x, y + 0.02, z), rot, s * 1.06, PALETTE.whiteLily);
      } else if (mod === 4) {
        this.pushFlower("lavenders", new THREE.Vector3(x, y, z), rot, s * 1.05, PALETTE.lavender);
      } else if (mod === 5) {
        this.pushFlower("daisies", new THREE.Vector3(x, y + 0.02, z), rot, s * 1.08, PALETTE.yellowDaisy);
      } else {
        this.pushFlower(
          "hydrangeas",
          new THREE.Vector3(x, y, z),
          rot,
          s * 1.15,
          hydrangeaColors[i % hydrangeaColors.length]
        );
      }

      if (i % 2 === 0) {
        this.pushFlower(
          "leaves",
          new THREE.Vector3(x, y - 0.05, z),
          new THREE.Euler(0, a, 0),
          s * 1.35,
          i % 4 === 0 ? PALETTE.emeraldLeaf : PALETTE.deepLeaf
        );
      }
      if (includeBabysBreath && i % 3 === 0) {
        this.pushFlower(
          "babysBreath",
          new THREE.Vector3(x + (Math.random() - 0.5) * 0.08, y + 0.08, z + (Math.random() - 0.5) * 0.08),
          rot,
          s * 1.1,
          PALETTE.whiteRose
        );
      }
    }
  }

  /**
   * Builds a cream-and-gold luxury vase filled with 3D flowers (placed cleanly outside walking path).
   */
  addGoldenFloralUrn(x, z, scale = 1.0) {
    const urnGroup = new THREE.Group();
    urnGroup.position.set(x, 0, z);
    urnGroup.scale.setScalar(scale);

    const creamMat = new THREE.MeshStandardMaterial({ color: 0xfaf8f3, roughness: 0.3 });
    const emeraldMat = new THREE.MeshStandardMaterial({ color: 0x0b7a53, roughness: 0.36 });
    const blackGraniteMat = new THREE.MeshStandardMaterial({
      color: 0x11151b,
      roughness: 0.14,
      metalness: 0.32,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xd9b54a,
      metalness: 0.82,
      roughness: 0.18,
    });

    const graniteBase = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.1, 0.64), blackGraniteMat);
    graniteBase.position.y = 0.05;
    urnGroup.add(graniteBase);

    const pedestal = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.5, 0.56), creamMat);
    pedestal.position.y = 0.35;
    pedestal.castShadow = true;
    pedestal.receiveShadow = true;
    urnGroup.add(pedestal);

    const goldTrim = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.06, 0.6), goldMat);
    goldTrim.position.y = 0.61;
    urnGroup.add(goldTrim);

    const vase = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.16, 0.42, 16), creamMat);
    vase.position.y = 0.84;
    vase.castShadow = true;
    urnGroup.add(vase);

    const emeraldBand = new THREE.Mesh(new THREE.CylinderGeometry(0.245, 0.215, 0.1, 16), emeraldMat);
    emeraldBand.position.y = 0.86;
    urnGroup.add(emeraldBand);

    // Sculpted golden twin urn handles
    for (const hs of [-1, 1]) {
      const handle = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.018, 6, 14, Math.PI), goldMat);
      handle.position.set(hs * 0.25, 0.86, 0);
      handle.rotation.z = hs === -1 ? Math.PI * 0.5 : -Math.PI * 0.5;
      urnGroup.add(handle);
    }

    const vaseLip = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.025, 8, 20), goldMat);
    vaseLip.rotation.x = Math.PI * 0.5;
    vaseLip.position.y = 1.05;
    urnGroup.add(vaseLip);

    this.group.add(urnGroup);
    this.addBouquet(x, 1.1 * scale, z, { radius: 0.34 * scale, density: 15 });
  }

  /**
   * Builds a hanging floral chandelier with golden hoops, crystal prisms, swaying green vines, and blooms.
   */
  addFloralChandelier(x, y, z) {
    const root = new THREE.Group();
    root.position.set(x, y, z);

    if (!this._chandelierAssets) {
      this._chandelierAssets = {
        goldMat: new THREE.MeshStandardMaterial({
          color: 0xd6b058,
          metalness: 0.86,
          roughness: 0.16,
        }),
        crystalMat: new THREE.MeshStandardMaterial({
          color: 0xfbfdff,
          emissive: 0xffeacc,
          emissiveIntensity: 0.42,
          transparent: true,
          opacity: 0.86,
          roughness: 0.06,
          metalness: 0.24,
        }),
        globeMat: new THREE.MeshStandardMaterial({
          color: 0xfffef8,
          emissive: 0xffe2ae,
          emissiveIntensity: 0.96,
          roughness: 0.14,
        }),
        canopyGeo: new THREE.CylinderGeometry(0.28, 0.42, 0.12, 16),
        outerRingGeo: new THREE.TorusGeometry(1.08, 0.036, 10, 36),
        midRingGeo: new THREE.TorusGeometry(0.7, 0.028, 8, 28),
        lowerRingGeo: new THREE.TorusGeometry(0.36, 0.022, 8, 20),
        spokeGeo: new THREE.CylinderGeometry(0.014, 0.014, 1.08, 6),
        centerGlobeGeo: new THREE.SphereGeometry(0.21, 14, 14),
        centerCrystalGeo: new THREE.OctahedronGeometry(0.11, 0),
        candleGeo: new THREE.CylinderGeometry(0.022, 0.024, 0.14, 8),
        smallGlobeGeo: new THREE.SphereGeometry(0.068, 10, 10),
        dropCrystalGeo: new THREE.OctahedronGeometry(0.056, 0),
      };
    }
    const assets = this._chandelierAssets;

    const canopy = new THREE.Mesh(assets.canopyGeo, assets.goldMat);
    canopy.position.y = 8.0 - y - 0.06;
    root.add(canopy);

    const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.02, 8.0 - y, 8), assets.goldMat);
    chain.position.y = (8.0 - y) * 0.5;
    root.add(chain);

    const outerRing = new THREE.Mesh(assets.outerRingGeo, assets.goldMat);
    outerRing.rotation.x = Math.PI * 0.5;
    root.add(outerRing);

    const midRing = new THREE.Mesh(assets.midRingGeo, assets.goldMat);
    midRing.rotation.x = Math.PI * 0.5;
    midRing.position.y = -0.25;
    root.add(midRing);

    const lowerRing = new THREE.Mesh(assets.lowerRingGeo, assets.goldMat);
    lowerRing.rotation.x = Math.PI * 0.5;
    lowerRing.position.y = -0.48;
    root.add(lowerRing);

    const centerGlobe = new THREE.Mesh(assets.centerGlobeGeo, assets.globeMat);
    centerGlobe.position.y = -0.24;
    root.add(centerGlobe);

    // Central faceted crystal finial
    const centerCrystal = new THREE.Mesh(assets.centerCrystalGeo, assets.crystalMat);
    centerCrystal.scale.set(0.7, 1.75, 0.7);
    centerCrystal.position.y = -0.68;
    root.add(centerCrystal);

    const floralColors = [PALETTE.whiteRose, PALETTE.pinkRose, PALETTE.peachPastel, PALETTE.hydrangeaCream];
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2;
      const cosA = Math.cos(a);
      const sinA = Math.sin(a);
      const bx = cosA * 1.08;
      const bz = sinA * 1.08;

      if (i % 2 === 0) {
        const spoke = new THREE.Mesh(assets.spokeGeo, assets.goldMat);
        spoke.position.set(cosA * 0.54, 0.04, sinA * 0.54);
        spoke.rotation.set(0, -a, Math.PI * 0.5);
        root.add(spoke);
      }

      const candle = new THREE.Mesh(assets.candleGeo, assets.crystalMat);
      candle.position.set(bx, 0.08, bz);
      root.add(candle);

      const smallGlobe = new THREE.Mesh(assets.smallGlobeGeo, assets.globeMat);
      smallGlobe.position.set(bx, 0.17, bz);
      root.add(smallGlobe);

      const dropCrystal = new THREE.Mesh(assets.dropCrystalGeo, assets.crystalMat);
      dropCrystal.scale.set(0.58, 1.65, 0.58);
      dropCrystal.position.set(bx * 0.96, -0.14, bz * 0.96);
      root.add(dropCrystal);

      const midCrystal = new THREE.Mesh(assets.dropCrystalGeo, assets.crystalMat);
      midCrystal.scale.set(0.52, 1.45, 0.52);
      midCrystal.position.set(cosA * 0.7, -0.39, sinA * 0.7);
      root.add(midCrystal);

      // Royal white, blush-pink & soft-peach roses draping the chandelier crown
      this.pushFlower(
        "roses",
        new THREE.Vector3(x + bx * 0.95, y - 0.04, z + bz * 0.95),
        new THREE.Euler(Math.PI, a, 0),
        1.05,
        floralColors[i % floralColors.length]
      );
      if (i % 2 === 0) {
        this.pushFlower(
          "hydrangeas",
          new THREE.Vector3(x + cosA * 0.72, y - 0.28, z + sinA * 0.72),
          new THREE.Euler(Math.PI * 0.9, a, 0),
          0.95,
          i % 4 === 0 ? PALETTE.hydrangeaCream : PALETTE.hydrangeaPink
        );
      }
      this.pushFlower(
        "leaves",
        new THREE.Vector3(x + bx * 0.88, y - 0.12, z + bz * 0.88),
        new THREE.Euler(Math.PI * 0.85, a, 0),
        1.18,
        PALETTE.emeraldLeaf
      );
    }

    this.group.add(root);
    this.chandeliers.push({ node: root, phase: z * 0.3 });
  }

  /**
   * Adds delicate swaying hanging floral vines from ceiling beams.
   */
  addCeilingFloralGarland(z) {
    const vineMat = new THREE.MeshStandardMaterial({ color: 0x0b573b, roughness: 0.52 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x157f57, roughness: 0.45 });
    const blossomColors = [PALETTE.whiteRose, PALETTE.pinkRose, PALETTE.peachPastel, PALETTE.hydrangeaCream];

    for (let s = -1; s <= 1; s += 2) {
      for (let i = 0; i < 5; i += 1) {
        const vx = s * (2.1 + i * 1.45);
        const vy = 7.72;
        const dropLen = 0.55 + (i % 3) * 0.28;

        const strandGroup = new THREE.Group();
        strandGroup.position.set(vx, vy, z);

        const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.008, dropLen, 6), vineMat);
        stem.position.y = -dropLen * 0.5;
        strandGroup.add(stem);

        for (let k = 0; k < 3; k += 1) {
          const ly = -dropLen * (0.25 + k * 0.3);
          const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 5), leafMat);
          leaf.scale.set(0.55, 1.4, 0.2);
          leaf.position.set((k % 2 === 0 ? 1 : -1) * 0.045, ly, 0);
          leaf.rotation.z = k % 2 === 0 ? -0.5 : 0.5;
          strandGroup.add(leaf);

          const bloomColor = blossomColors[(i + k) % blossomColors.length];
          const bloom = new THREE.Mesh(
            new THREE.DodecahedronGeometry(0.048, 0),
            new THREE.MeshStandardMaterial({ color: bloomColor, roughness: 0.45 })
          );
          bloom.position.set(0, ly - 0.04, 0.02);
          strandGroup.add(bloom);
        }

        this.group.add(strandGroup);
        this.swayNodes.push({ node: strandGroup, phase: vx + z });
      }
    }
  }

  buildAllPlacements() {
    // 1. Decorate all 12 existing pillars (x = ±6.85) with plinth collar, climbing spiral, and capital wreath
    const pillarZs = [11.5, 3, -5, -13, -21, -29];
    const spiralColors = [
      PALETTE.whiteRose,
      PALETTE.pinkRose,
      PALETTE.peachPastel,
      PALETTE.hydrangeaCream,
      PALETTE.pinkTulip,
    ];
    for (const z of pillarZs) {
      for (const side of [-1, 1]) {
        const px = side * 6.85;
        // Base plinth & upper capital floral collar rings around every marble column
        for (let ringIdx = 0; ringIdx < 6; ringIdx += 1) {
          const ra = (ringIdx / 6) * Math.PI * 2;
          const rot = new THREE.Euler(0.35, -ra, 0);
          const bx = px + Math.cos(ra) * 0.36;
          const bz = z + Math.sin(ra) * 0.36;
          this.pushFlower(
            ringIdx % 2 === 0 ? "roses" : "hydrangeas",
            new THREE.Vector3(bx, 0.56, bz),
            rot,
            0.98,
            spiralColors[ringIdx % spiralColors.length]
          );
          this.pushFlower("leaves", new THREE.Vector3(bx, 0.48, bz), rot, 1.18, PALETTE.deepLeaf);

          const ux = px + Math.cos(ra + 0.3) * 0.36;
          const uz = z + Math.sin(ra + 0.3) * 0.36;
          this.pushFlower(
            ringIdx % 3 === 0 ? "hydrangeas" : "roses",
            new THREE.Vector3(ux, 7.12, uz),
            rot,
            0.96,
            spiralColors[(ringIdx + 1) % spiralColors.length]
          );
          this.pushFlower("leaves", new THREE.Vector3(ux, 7.04, uz), rot, 1.14, PALETTE.emeraldLeaf);
        }

        for (let step = 0; step < 12; step += 1) {
          const t = step / 11;
          const angle = t * Math.PI * 3.5;
          const py = 0.85 + t * 5.0;
          const fx = px + Math.cos(angle) * 0.31;
          const fz = z + Math.sin(angle) * 0.31;
          const rot = new THREE.Euler(0.45, -angle, 0);

          this.pushFlower(
            step % 4 === 0 ? "hydrangeas" : "roses",
            new THREE.Vector3(fx, py, fz),
            rot,
            0.95,
            spiralColors[step % spiralColors.length]
          );
          this.pushFlower(
            "leaves",
            new THREE.Vector3(px + Math.cos(angle + 0.25) * 0.29, py - 0.05, z + Math.sin(angle + 0.25) * 0.29),
            rot,
            1.15,
            PALETTE.emeraldLeaf
          );
          if (step % 3 === 0) {
            this.pushFlower(
              "babysBreath",
              new THREE.Vector3(fx, py + 0.06, fz),
              rot,
              0.9,
              PALETTE.whiteRose
            );
          }
        }
      }
    }

    // 2. Golden floral urns & flower borders neatly hugging the sides (|x| >= 7.85, zero walking obstruction)
    const urnZs = [13.2, 7.0, -1.0, -9.0, -17.0, -25.0];
    for (const z of urnZs) {
      this.addGoldenFloralUrn(-8.3, z, 0.92);
      this.addGoldenFloralUrn(8.3, z, 0.92);
    }

    // Low border flower clusters along the outer wainscoting edge
    for (let z = 11; z >= -28; z -= 4) {
      for (const side of [-1, 1]) {
        this.addBouquet(side * 8.95, 0.16, z, { radius: 0.34, density: 9, includeBabysBreath: false });
      }
    }

    // 3. Floral corners around all 10 Memory Photo Frames (framing the top corners cleanly)
    for (const zone of MEMORY_ZONES) {
      for (const photo of zone.photos) {
        const isLeft = photo.side === "left";
        const fx = isLeft ? -9.28 : 9.28;
        const rotY = isLeft ? Math.PI * 0.5 : -Math.PI * 0.5;
        for (const corner of [-1.08, 1.08]) {
          const fz = photo.z + corner;
          this.pushFlower(
            "roses",
            new THREE.Vector3(fx, 3.08, fz),
            new THREE.Euler(0.3, rotY, 0),
            1.0,
            corner < 0 ? PALETTE.pinkRose : PALETTE.whiteRose
          );
          this.pushFlower(
            "babysBreath",
            new THREE.Vector3(fx, 3.16, fz + (corner < 0 ? 0.14 : -0.14)),
            new THREE.Euler(0, rotY, 0),
            0.95,
            PALETTE.whiteRose
          );
          this.pushFlower(
            "leaves",
            new THREE.Vector3(fx, 3.0, fz),
            new THREE.Euler(0.4, rotY, 0),
            1.2,
            PALETTE.emeraldLeaf
          );
        }
      }
    }

    // 4. Floral Ceiling Chandeliers & Hanging Vines
    const chandelierZs = [7.5, -0.5, -8.5, -16.5, -24.5, -36.5];
    for (const z of chandelierZs) {
      this.addFloralChandelier(0, z === -36.5 ? 6.05 : 6.25, z);
    }
    for (let z = 12; z >= -36; z -= 8) {
      this.addCeilingFloralGarland(z);
    }

    // 5. GRAND PROPOSAL AREA ROYAL FLOWER PALACE (z = -36.5, concentric arches at z = -40.05 & -40.80, backdrop z = -42.45)
    const sanctuaryZ = -36.5;

    const archColors = [
      PALETTE.whiteRose,
      PALETTE.pinkRose,
      PALETTE.peachPastel,
      PALETTE.hydrangeaCream,
      PALETTE.rosePink,
      PALETTE.hydrangeaPink,
    ];
    // Inner & outer concentric royal floral arches matching MemoryHall dual arch architecture
    for (let i = 0; i <= 36; i += 1) {
      const angle = (i / 36) * Math.PI;
      const ax = Math.cos(angle) * 3.22;
      const ay = 2.25 + Math.sin(angle) * 3.22;
      const az = sanctuaryZ - 3.55;
      const rot = new THREE.Euler(0.35, 0, angle - Math.PI * 0.5);

      this.pushFlower("roses", new THREE.Vector3(ax, ay, az + 0.14), rot, 1.32, archColors[i % archColors.length]);
      this.pushFlower(
        "roses",
        new THREE.Vector3(ax * 0.96, ay - 0.08, az - 0.12),
        rot,
        1.14,
        archColors[(i + 2) % archColors.length]
      );
      if (i % 2 === 0) {
        this.pushFlower(
          "hydrangeas",
          new THREE.Vector3(ax * 1.03, ay + 0.08, az),
          rot,
          1.18,
          i % 4 === 0 ? PALETTE.hydrangeaCream : PALETTE.hydrangeaPink
        );
      }
      if (i % 3 === 0) {
        this.pushFlower("lilies", new THREE.Vector3(ax, ay, az + 0.22), rot, 1.12, PALETTE.whiteLily);
        this.pushFlower("babysBreath", new THREE.Vector3(ax * 0.94, ay + 0.1, az + 0.16), rot, 1.15, PALETTE.whiteRose);
      }
      this.pushFlower("leaves", new THREE.Vector3(ax, ay, az), rot, 1.42, PALETTE.emeraldLeaf);

      // Outer second royal floral arch layer (r = 3.88, z = -40.80)
      if (i % 2 === 0) {
        const ox = Math.cos(angle) * 3.88;
        const oy = 2.35 + Math.sin(angle) * 3.88;
        const oz = sanctuaryZ - 4.3;
        this.pushFlower(
          "roses",
          new THREE.Vector3(ox, oy, oz + 0.12),
          rot,
          1.26,
          archColors[(i + 1) % archColors.length]
        );
        this.pushFlower(
          "hydrangeas",
          new THREE.Vector3(ox * 1.02, oy + 0.06, oz),
          rot,
          1.16,
          PALETTE.peachPastel
        );
        this.pushFlower("leaves", new THREE.Vector3(ox, oy, oz), rot, 1.38, PALETTE.deepLeaf);
      }
    }

    // Framed velvet pavilion floral columns & arched crest swags (z = -42.45)
    for (const bx of [-4.75, -2.95, 2.95, 4.75]) {
      for (let by = 0.7; by <= 4.3; by += 0.65) {
        const rot = new THREE.Euler(Math.PI * 0.44, 0, bx * 0.15 + by * 0.35);
        this.pushFlower(
          "roses",
          new THREE.Vector3(bx + (Math.random() - 0.5) * 0.18, by, -42.48),
          rot,
          1.18,
          archColors[Math.abs(Math.round(bx + by)) % archColors.length]
        );
        if (Math.round(by * 2) % 2 === 0) {
          this.pushFlower(
            "hydrangeas",
            new THREE.Vector3(bx, by + 0.18, -42.54),
            rot,
            1.12,
            PALETTE.hydrangeaCream
          );
        }
        this.pushFlower("leaves", new THREE.Vector3(bx, by, -42.62), rot, 1.42, PALETTE.deepLeaf);
      }
    }
    for (let cx = -3.4; cx <= 3.4; cx += 0.48) {
      const cy = 5.15 - (cx * cx) * 0.055;
      const rot = new THREE.Euler(Math.PI * 0.45, 0, cx * 0.25);
      this.pushFlower("roses", new THREE.Vector3(cx, cy, -42.45), rot, 1.24, archColors[Math.abs(Math.round(cx * 2)) % archColors.length]);
      this.pushFlower("hydrangeas", new THREE.Vector3(cx, cy - 0.14, -42.52), rot, 1.12, PALETTE.hydrangeaPink);
      this.pushFlower("leaves", new THREE.Vector3(cx, cy, -42.6), rot, 1.4, PALETTE.emeraldLeaf);
    }

    // Lush floral arrangements ringing the outer edge of the circular Proposal Dais (r = 4.65m, center open!)
    for (let i = 0; i < 16; i += 1) {
      const a = Math.PI * 0.88 + (i / 15) * Math.PI * 1.24; // Arc behind and around sides, opening toward hall
      const rx = Math.cos(a) * 4.75;
      const rz = sanctuaryZ + Math.sin(a) * 4.75;
      this.addBouquet(rx, 0.18, rz, { radius: 0.45, density: 12 });
    }
    this.addGoldenFloralUrn(-4.65, sanctuaryZ + 2.8, 1.12);
    this.addGoldenFloralUrn(4.65, sanctuaryZ + 2.8, 1.12);

    // 6. Naturally scattered 3D flower petals along aisle edges and around Proposal Dais
    const petalColors = [
      PALETTE.pinkRose,
      PALETTE.whiteRose,
      PALETTE.lavender,
      PALETTE.peachPastel,
      PALETTE.yellowDaisy,
    ];
    for (let i = 0; i < 220; i += 1) {
      const inSanctuary = i > 150;
      let px;
      let pz;
      if (inSanctuary) {
        const a = Math.random() * Math.PI * 2;
        const r = 1.6 + Math.random() * 2.6;
        px = Math.cos(a) * r;
        pz = sanctuaryZ + Math.sin(a) * r;
      } else {
        const side = i % 2 === 0 ? -1 : 1;
        px = side * (1.75 + Math.random() * 3.8);
        pz = -30 + Math.random() * 43;
      }
      this.pushFlower(
        "scatteredPetals",
        new THREE.Vector3(px, inSanctuary ? 0.17 : 0.015, pz),
        new THREE.Euler(Math.PI * 0.5, Math.random() * Math.PI * 2, 0),
        0.75 + Math.random() * 0.55,
        petalColors[i % petalColors.length]
      );
    }
  }

  commitInstancedMeshes() {
    const createInstanced = (items, geometry, material, { castShadow = false } = {}) => {
      if (items.length === 0) return null;
      const mesh = new THREE.InstancedMesh(geometry, material, items.length);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      const dummy = new THREE.Object3D();

      items.forEach((item, idx) => {
        dummy.position.copy(item.pos);
        dummy.rotation.copy(item.rot);
        dummy.scale.setScalar(item.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(idx, dummy.matrix);
        mesh.setColorAt(idx, item.color);
      });

      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.group.add(mesh);
      return mesh;
    };

    const flowerMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.03,
    });
    const leafMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.52,
      side: THREE.DoubleSide,
    });
    const petalMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
    });

    createInstanced(this.buckets.roses, createRoseGeometry(), flowerMat);
    createInstanced(this.buckets.tulips, createTulipGeometry(), flowerMat);
    createInstanced(this.buckets.lilies, createLilyGeometry(), flowerMat);
    createInstanced(this.buckets.lavenders, createLavenderGeometry(), flowerMat);
    createInstanced(this.buckets.daisies, createDaisyPetalGeometry(), flowerMat);
    createInstanced(this.buckets.hydrangeas, createHydrangeaGeometry(), flowerMat);
    createInstanced(this.buckets.leaves, createLeafClusterGeometry(), leafMat);

    // Baby's breath micro-clusters wrapped in a Three.js LOD so distant views skip fine details
    const bbMesh = createInstanced(this.buckets.babysBreath, createBabysBreathGeometry(), flowerMat);
    if (bbMesh) {
      const lod = new THREE.LOD();
      lod.position.set(0, 0, 0);
      lod.addLevel(bbMesh, 0);
      lod.addLevel(new THREE.Group(), this.quality.lodDistance ?? 48);
      this.group.add(lod);
      this.lodClusters.push(lod);
    }

    // Daisy golden center domes
    if (this.buckets.daisies.length > 0) {
      const centerItems = this.buckets.daisies.map((d) => ({
        ...d,
        color: new THREE.Color(PALETTE.goldenCenter),
      }));
      createInstanced(centerItems, new THREE.SphereGeometry(0.028, 6, 5), flowerMat);
    }

    // Scattered petals on marble floor
    const petalGeo = new THREE.CircleGeometry(0.045, 6);
    petalGeo.scale(1.3, 0.8, 1);
    createInstanced(this.buckets.scatteredPetals, petalGeo, petalMat);
  }

  buildAmbientFallingPetals() {
    const count = this.quality.ambientPetalCount ?? 72;
    const petalShape = new THREE.Shape();
    petalShape.moveTo(0, 0);
    petalShape.quadraticCurveTo(0.055, 0.075, 0, 0.13);
    petalShape.quadraticCurveTo(-0.055, 0.075, 0, 0);
    const geo = new THREE.ShapeGeometry(petalShape);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });

    this.ambientPetalMesh = new THREE.InstancedMesh(geo, mat, count);
    this.ambientPetalMesh.frustumCulled = false;
    const colors = [PALETTE.pinkRose, PALETTE.whiteRose, PALETTE.lavender, PALETTE.peachPastel, PALETTE.yellowDaisy];
    const tmpColor = new THREE.Color();

    for (let i = 0; i < count; i += 1) {
      tmpColor.setHex(colors[i % colors.length]);
      this.ambientPetalMesh.setColorAt(i, tmpColor);
      this.fallingPetals.push({
        x: (Math.random() - 0.5) * 14,
        y: 0.4 + Math.random() * 6.8,
        z: -41 + Math.random() * 54,
        vy: -(0.28 + Math.random() * 0.28),
        phase: Math.random() * Math.PI * 2,
        sway: 0.3 + Math.random() * 0.4,
      });
    }
    this.ambientPetalMesh.instanceColor.needsUpdate = true;
    this.group.add(this.ambientPetalMesh);
    this.dummy = new THREE.Object3D();
  }

  update(dt, timeSec, cameraPos) {
    const safeDt = Math.min(dt, 0.05);
    const camZ = cameraPos ? cameraPos.z : 0;

    // Subtle breeze sway only on nearby ceiling vines and chandeliers
    for (const s of this.swayNodes) {
      if (Math.abs(s.node.position.z - camZ) > 24) continue;
      s.node.rotation.z = Math.sin(timeSec * 1.4 + s.phase) * 0.055;
      s.node.rotation.x = Math.cos(timeSec * 1.1 + s.phase) * 0.035;
    }
    for (const c of this.chandeliers) {
      if (Math.abs(c.node.position.z - camZ) > 26) continue;
      c.node.rotation.y = Math.sin(timeSec * 0.35 + c.phase) * 0.06;
    }

    // Slow, peaceful ambient falling flower petals
    if (this.ambientPetalMesh) {
      for (let i = 0; i < this.fallingPetals.length; i += 1) {
        const p = this.fallingPetals[i];
        p.y += p.vy * safeDt;
        p.x += Math.sin(timeSec * 1.1 + p.phase) * p.sway * safeDt;
        p.z += Math.cos(timeSec * 0.9 + p.phase) * p.sway * 0.5 * safeDt;
        if (p.y < 0.1) {
          p.y = 7.1;
          p.x = (Math.random() - 0.5) * 14;
        }
        this.dummy.position.set(p.x, p.y, p.z);
        this.dummy.rotation.set(Math.sin(timeSec + p.phase) * 0.6, timeSec * 0.6 + p.phase, 0.3);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        this.ambientPetalMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.ambientPetalMesh.instanceMatrix.needsUpdate = true;
    }

    // Update Three.js LOD levels without allocating Matrix4 per frame
    if (cameraPos) {
      this._lodCam.matrixWorld.makeTranslation(cameraPos.x, cameraPos.y, cameraPos.z);
      for (const lod of this.lodClusters) {
        lod.update(this._lodCam);
      }
    }
  }
}
