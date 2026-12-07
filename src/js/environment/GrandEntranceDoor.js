import * as THREE from "three";

function quinticEaseInOut(t) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function createIvoryMarbleTexture() {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#fcf8ef";
  ctx.fillRect(0, 0, 512, 512);

  ctx.lineCap = "round";
  for (let i = 0; i < 18; i += 1) {
    ctx.beginPath();
    let x = Math.random() * 512;
    let y = Math.random() * 512;
    ctx.moveTo(x, y);
    for (let s = 0; s < 4; s += 1) {
      x += (Math.random() - 0.35) * 130;
      y += (Math.random() - 0.35) * 130;
      ctx.lineTo(x, y);
    }
    ctx.strokeStyle =
      i % 2 === 0 ? "rgba(212, 175, 55, 0.085)" : "rgba(182, 172, 155, 0.12)";
    ctx.lineWidth = 0.8 + Math.random() * 1.6;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createEntranceRoseMesh(colorHex) {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.4 });
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.056, 8, 6), mat);
  g.add(core);
  for (let i = 0; i < 5; i += 1) {
    const a = (i / 5) * Math.PI * 2;
    const petal = new THREE.Mesh(new THREE.SphereGeometry(0.066, 7, 6), mat);
    petal.scale.set(1.1, 1.2, 0.38);
    petal.rotation.set(0.65, a, 0);
    petal.position.set(Math.sin(a) * 0.058, -0.01, Math.cos(a) * 0.058);
    g.add(petal);
  }
  return g;
}

/**
 * Creates a real 3D carved golden floral medallion (petals + scroll ring + emerald cabochon).
 */
function createCarvedFloralMedallion(goldMat, emeraldMat, scale = 1) {
  const g = new THREE.Group();
  g.scale.setScalar(scale);

  const outerRing = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.018, 8, 24), goldMat);
  g.add(outerRing);

  const innerRing = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.014, 8, 18), goldMat);
  g.add(innerRing);

  // 8 sculpted 3D golden petals radiating cleanly
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2;
    const petal = new THREE.Mesh(new THREE.SphereGeometry(0.048, 7, 6), goldMat);
    petal.scale.set(0.55, 1.45, 0.32);
    petal.rotation.z = a;
    petal.position.set(Math.cos(a) * 0.165, Math.sin(a) * 0.165, 0.012);
    g.add(petal);
  }

  // 4 corner scroll flourishes
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
    const scroll = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.011, 6, 14, Math.PI * 1.3), goldMat);
    scroll.position.set(Math.cos(a) * 0.29, Math.sin(a) * 0.29, 0.008);
    scroll.rotation.z = a;
    g.add(scroll);
  }

  const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.055, 1), emeraldMat);
  gem.scale.set(1, 1, 0.55);
  gem.position.z = 0.022;
  g.add(gem);

  return g;
}

/**
 * Builds one luxury door leaf with real 3D recessed moldings, emerald inlays,
 * carved golden floral medallions, filigree glass lattice, and animated gold handles.
 */
function createDoorLeaf({ isRight, ivoryMat, emeraldMat, goldMat, glassMat }) {
  const leaf = new THREE.Group();
  const dir = isRight ? -1 : 1; // Hinge is at x = 0; meeting edge is at dir * 2.18
  const w = 2.18;
  const h = 4.38;
  const cx = dir * (w * 0.5);

  // Solid ivory marble core slab
  const slab = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.13), ivoryMat);
  slab.position.set(cx, h * 0.5, 0);
  slab.castShadow = true;
  slab.receiveShadow = true;
  leaf.add(slab);

  // Stepped 3D engraved outer gold frame border on both faces
  for (const face of [1, -1]) {
    const fz = face * 0.072;
    const topBar = new THREE.Mesh(new THREE.BoxGeometry(w - 0.14, 0.055, 0.024), goldMat);
    topBar.position.set(cx, h - 0.12, fz);
    const botBar = topBar.clone();
    botBar.position.y = 0.12;
    const outerSide = new THREE.Mesh(new THREE.BoxGeometry(0.055, h - 0.24, 0.024), goldMat);
    outerSide.position.set(dir * 0.1, h * 0.5, fz);
    const innerSide = outerSide.clone();
    innerSide.position.x = dir * (w - 0.1);
    leaf.add(topBar, botBar, outerSide, innerSide);
  }

  // Lower Bay: Recessed Emerald-Green Lacquer Inlay + Carved Golden Border + 3D Floral Medallion
  const lowerY = 1.05;
  const lowerInlay = new THREE.Mesh(new THREE.BoxGeometry(1.48, 1.28, 0.155), emeraldMat);
  lowerInlay.position.set(cx, lowerY, 0);
  leaf.add(lowerInlay);

  for (const face of [1, -1]) {
    const fz = face * 0.082;
    const frameH = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.055, 0.03), goldMat);
    const frameTop = frameH.clone();
    frameTop.position.set(cx, lowerY + 0.65, fz);
    const frameBot = frameH.clone();
    frameBot.position.set(cx, lowerY - 0.65, fz);

    const frameV = new THREE.Mesh(new THREE.BoxGeometry(0.055, 1.35, 0.03), goldMat);
    const frameL = frameV.clone();
    frameL.position.set(cx - 0.76, lowerY, fz);
    const frameR = frameV.clone();
    frameR.position.set(cx + 0.76, lowerY, fz);
    leaf.add(frameTop, frameBot, frameL, frameR);

    // 3D Carved Golden Floral Medallion centered on each emerald panel
    const medallion = createCarvedFloralMedallion(goldMat, emeraldMat, 1.05);
    medallion.position.set(cx, lowerY, face * 0.085);
    if (face === -1) medallion.rotation.y = Math.PI;
    leaf.add(medallion);

    // Corner golden rosettes on the lower frame
    for (const dx of [-0.62, 0.62]) {
      for (const dy of [-0.51, 0.51]) {
        const cornerRosette = new THREE.Mesh(new THREE.TorusGeometry(0.055, 0.012, 6, 12), goldMat);
        cornerRosette.position.set(cx + dx, lowerY + dy, fz + face * 0.008);
        leaf.add(cornerRosette);
      }
    }
  }

  // Middle Lock Rail: Carved Golden Vine Frieze
  const midY = 1.92;
  for (const face of [1, -1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.032, 0.025), goldMat);
    rail.position.set(cx, midY, face * 0.075);
    leaf.add(rail);
    for (let k = -2; k <= 2; k += 1) {
      const bud = new THREE.Mesh(new THREE.SphereGeometry(0.028, 7, 6), goldMat);
      bud.position.set(cx + k * 0.28, midY, face * 0.09);
      leaf.add(bud);
    }
  }

  // Upper Bay: Recessed Cathedral Glass Panel + 3D Golden Ornamental Filigree Lattice
  const upperY = 3.12;
  const glassPane = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.78, 0.14), glassMat);
  glassPane.position.set(cx, upperY, 0);
  leaf.add(glassPane);

  for (const face of [1, -1]) {
    const fz = face * 0.078;
    const gFrameTop = new THREE.Mesh(new THREE.BoxGeometry(1.54, 0.06, 0.042), goldMat);
    gFrameTop.position.set(cx, upperY + 0.91, fz);
    const gFrameBot = gFrameTop.clone();
    gFrameBot.position.y = upperY - 0.91;
    const gFrameSide = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.88, 0.042), goldMat);
    const gFrameL = gFrameSide.clone();
    gFrameL.position.set(cx - 0.74, upperY, fz);
    const gFrameR = gFrameSide.clone();
    gFrameR.position.set(cx + 0.74, upperY, fz);
    leaf.add(gFrameTop, gFrameBot, gFrameL, gFrameR);

    // 3D Golden Arch & Diamond Filigree proud on the glass face
    const filigreeZ = face * 0.079;
    const archLattice = new THREE.Mesh(
      new THREE.TorusGeometry(0.56, 0.016, 8, 24, Math.PI),
      goldMat
    );
    archLattice.position.set(cx, upperY + 0.22, filigreeZ);
    leaf.add(archLattice);

    const diamondRing = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.015, 8, 20), goldMat);
    diamondRing.position.set(cx, upperY - 0.16, filigreeZ);
    leaf.add(diamondRing);

    const verticalMullion = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 1.72, 8), goldMat);
    verticalMullion.position.set(cx, upperY, filigreeZ);
    leaf.add(verticalMullion);

    const glassMedallion = createCarvedFloralMedallion(goldMat, emeraldMat, 0.62);
    glassMedallion.position.set(cx, upperY - 0.16, face * 0.084);
    if (face === -1) glassMedallion.rotation.y = Math.PI;
    leaf.add(glassMedallion);
  }

  // Center Meeting Stile (Astragal) in sculpted gold
  const astragal = new THREE.Mesh(new THREE.BoxGeometry(0.065, h - 0.04, 0.175), goldMat);
  astragal.position.set(dir * (w - 0.03), h * 0.5, 0);
  leaf.add(astragal);

  // Realistic 3D Metallic Gold Lever Handles (with animated pivot)
  const handleX = dir * (w - 0.24);
  const handlePivot = new THREE.Group();
  handlePivot.position.set(handleX, 1.92, 0);

  for (const faceSign of [1, -1]) {
    // Escutcheon backplate attached directly to door leaf
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.48, 0.028), goldMat);
    plate.position.set(handleX, 1.88, faceSign * 0.082);
    leaf.add(plate);

    const topFinial = new THREE.Mesh(new THREE.SphereGeometry(0.038, 8, 8), goldMat);
    topFinial.position.set(handleX, 2.14, faceSign * 0.082);
    const botFinial = topFinial.clone();
    botFinial.position.y = 1.62;
    leaf.add(topFinial, botFinial);

    // Rotating spindle collar + sculpted lever inside handlePivot
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.038, 0.08, 12), goldMat);
    collar.rotation.x = Math.PI * 0.5;
    collar.position.set(0, 0, faceSign * 0.115);
    handlePivot.add(collar);

    const lever = new THREE.Mesh(new THREE.CapsuleGeometry(0.022, 0.19, 8, 12), goldMat);
    lever.rotation.z = Math.PI * 0.5;
    lever.position.set(-dir * 0.095, 0, faceSign * 0.16);
    handlePivot.add(lever);

    const leverTip = new THREE.Mesh(new THREE.SphereGeometry(0.026, 8, 8), goldMat);
    leverTip.position.set(-dir * 0.2, 0, faceSign * 0.16);
    handlePivot.add(leverTip);
  }

  leaf.add(handlePivot);
  return { leaf, handlePivot, dir };
}

export class GrandEntranceDoor {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.position.set(0, 0, 15.8);

    this.totalOpenDuration = 3.7; // ~3.7s ultra-smooth cinematic opening
    this.elapsedOpenSec = 0;
    this.openProgress = 0; // 0..1 overall timeline progress
    this.isOpening = false;
    this.isOpened = false;

    this.leftHinge = new THREE.Group();
    this.leftHinge.position.set(-2.2, 0, 0);

    this.rightHinge = new THREE.Group();
    this.rightHinge.position.set(2.2, 0, 0);

    this.buildFrameAndFlowers();
    this.buildDoors();
    this.buildWarmLightAndVolumetricRays();

    this.group.add(this.leftHinge, this.rightHinge);
    this.scene.add(this.group);
  }

  buildFrameAndFlowers() {
    const marbleTex = createIvoryMarbleTexture();
    const creamMat = new THREE.MeshStandardMaterial({
      color: 0xfcf8ef,
      map: marbleTex,
      roughness: 0.26,
      metalness: 0.05,
    });
    const emeraldMat = new THREE.MeshStandardMaterial({
      color: 0x085c3d,
      roughness: 0.22,
      metalness: 0.14,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xd9b543,
      metalness: 0.86,
      roughness: 0.18,
    });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x10b981, roughness: 0.45 });

    this.ivoryMat = creamMat;
    this.emeraldMat = emeraldMat;
    this.goldMat = goldMat;

    // Classical Ivory Marble & Emerald Jambs + Gold Hinges
    for (const side of [-1, 1]) {
      const pilaster = new THREE.Mesh(new THREE.BoxGeometry(0.48, 4.72, 0.56), creamMat);
      pilaster.position.set(side * 2.44, 2.36, 0);
      pilaster.castShadow = true;
      pilaster.receiveShadow = true;
      this.group.add(pilaster);

      const inset = new THREE.Mesh(new THREE.BoxGeometry(0.18, 4.05, 0.59), emeraldMat);
      inset.position.set(side * 2.44, 2.35, 0);
      this.group.add(inset);

      const plinth = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.32, 0.66), goldMat);
      plinth.position.set(side * 2.44, 0.16, 0);
      this.group.add(plinth);

      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.22, 0.66), goldMat);
      cap.position.set(side * 2.44, 4.56, 0);
      this.group.add(cap);

      // 3 visible cylindrical brass barrel hinges at exact pivot axis (x = ±2.2)
      for (const hy of [0.75, 2.2, 3.65]) {
        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.24, 10), goldMat);
        barrel.position.set(side * 2.2, hy, 0.06);
        this.group.add(barrel);
      }
    }

    const lintel = new THREE.Mesh(new THREE.BoxGeometry(5.55, 0.56, 0.6), creamMat);
    lintel.position.set(0, 4.74, 0);
    lintel.castShadow = true;
    this.group.add(lintel);

    const goldCornice = new THREE.Mesh(new THREE.BoxGeometry(5.82, 0.15, 0.68), goldMat);
    goldCornice.position.set(0, 5.04, 0);
    this.group.add(goldCornice);

    // Polished black granite & gold entrance threshold sill + lintel floral crest
    const thresholdGranite = new THREE.Mesh(
      new THREE.BoxGeometry(4.56, 0.022, 0.68),
      new THREE.MeshStandardMaterial({ color: 0x0d1015, roughness: 0.1, metalness: 0.28 })
    );
    thresholdGranite.position.set(0, 0.011, 0);
    thresholdGranite.receiveShadow = true;
    this.group.add(thresholdGranite);

    const thresholdBrass = new THREE.Mesh(new THREE.BoxGeometry(4.42, 0.028, 0.08), goldMat);
    thresholdBrass.position.set(0, 0.014, 0);
    this.group.add(thresholdBrass);

    const keystoneCrest = createCarvedFloralMedallion(goldMat, emeraldMat, 0.85);
    keystoneCrest.position.set(0, 4.74, 0.315);
    this.group.add(keystoneCrest);

    // Floral Archway & Side Cascades around the Grand Door Frame
    const flowerColors = [0xf48fb1, 0xc82841, 0xfaf8f3, 0xa78bfa, 0xf7a8c4, 0xffe49e];
    for (let i = 0; i <= 18; i += 1) {
      const u = i / 18;
      const fx = -2.45 + u * 4.9;
      const fy = 4.68 + Math.sin(u * Math.PI) * 0.36;
      const fz = 0.35;

      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.11, 7, 5), leafMat);
      leaf.scale.set(0.6, 1.5, 0.25);
      leaf.position.set(fx, fy, fz - 0.04);
      leaf.rotation.z = (u - 0.5) * 1.4;
      this.group.add(leaf);

      const rose = createEntranceRoseMesh(flowerColors[i % flowerColors.length]);
      rose.position.set(fx, fy, fz + 0.03);
      rose.rotation.x = Math.PI * 0.45;
      rose.scale.setScalar(1.25);
      this.group.add(rose);
    }

    for (const side of [-1, 1]) {
      for (let j = 0; j < 7; j += 1) {
        const fy = 1.2 + j * 0.52;
        const fx = side * (2.43 - side * 0.12);
        const fz = 0.34;

        const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.095, 7, 5), leafMat);
        leaf.scale.set(0.55, 1.45, 0.24);
        leaf.position.set(fx, fy, fz - 0.03);
        leaf.rotation.z = side * 0.5;
        this.group.add(leaf);

        const rose = createEntranceRoseMesh(flowerColors[(j + (side > 0 ? 2 : 0)) % flowerColors.length]);
        rose.position.set(fx, fy, fz + 0.02);
        rose.rotation.x = Math.PI * 0.48;
        rose.scale.setScalar(1.05);
        this.group.add(rose);
      }
    }
  }

  buildDoors() {
    this.glassMat = new THREE.MeshStandardMaterial({
      color: 0xfff8eb,
      emissive: 0xffdfab,
      emissiveIntensity: 0.22,
      transparent: true,
      opacity: 0.52,
      roughness: 0.08,
      metalness: 0.14,
    });

    const leftBuilt = createDoorLeaf({
      isRight: false,
      ivoryMat: this.ivoryMat,
      emeraldMat: this.emeraldMat,
      goldMat: this.goldMat,
      glassMat: this.glassMat,
    });
    const rightBuilt = createDoorLeaf({
      isRight: true,
      ivoryMat: this.ivoryMat,
      emeraldMat: this.emeraldMat,
      goldMat: this.goldMat,
      glassMat: this.glassMat,
    });

    this.leftHandlePivot = leftBuilt.handlePivot;
    this.rightHandlePivot = rightBuilt.handlePivot;

    this.leftHinge.add(leftBuilt.leaf);
    this.rightHinge.add(rightBuilt.leaf);
  }

  buildWarmLightAndVolumetricRays() {
    // Gradual warm golden light emerging from inside the hall (shadow-free for mobile smoothness)
    this.innerLight = new THREE.PointLight(0xffe1a6, 0.15, 18, 1.4);
    this.innerLight.position.set(0, 2.6, -1.6);
    this.group.add(this.innerLight);

    // Floor threshold golden glow
    this.lightSpillMat = new THREE.MeshBasicMaterial({
      color: 0xfff0c4,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const spill = new THREE.Mesh(new THREE.PlaneGeometry(4.0, 6.2), this.lightSpillMat);
    spill.rotation.x = -Math.PI * 0.5;
    spill.position.set(0, 0.024, 2.2);
    this.group.add(spill);

    // Soft Volumetric Light Rays emerging outward through the widening gap
    let softRayTex = null;
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      const rayCanvas = document.createElement("canvas");
      rayCanvas.width = 64;
      rayCanvas.height = 64;
      const rctx = rayCanvas.getContext("2d");
      if (rctx && typeof rctx.createRadialGradient === "function") {
        const rg = rctx.createRadialGradient(32, 32, 2, 32, 32, 30);
        rg.addColorStop(0, "rgba(255, 240, 200, 1.0)");
        rg.addColorStop(0.55, "rgba(255, 232, 180, 0.35)");
        rg.addColorStop(1, "rgba(255, 232, 180, 0.0)");
        rctx.fillStyle = rg;
        rctx.fillRect(0, 0, 64, 64);
        softRayTex = new THREE.CanvasTexture(rayCanvas);
      }
    }
    this.volumetricRayMat = new THREE.MeshBasicMaterial({
      color: 0xffebc2,
      map: softRayTex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.volumetricRays = new THREE.Group();
    for (const angleY of [-0.18, 0.18]) {
      const ray = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 4.2), this.volumetricRayMat);
      ray.position.set(0, 2.2, 1.8);
      ray.rotation.y = Math.PI * 0.5 + angleY;
      this.volumetricRays.add(ray);
    }
    this.group.add(this.volumetricRays);

    // Subtle floating golden & pearl-white particles
    this.sparkCount = 56;
    const positions = new Float32Array(this.sparkCount * 3);
    const colors = new Float32Array(this.sparkCount * 3);
    const palette = [
      new THREE.Color(0xfff4cf),
      new THREE.Color(0xffd6e6),
      new THREE.Color(0xd1fae5),
      new THREE.Color(0xffffff),
    ];

    this.sparks = [];
    for (let i = 0; i < this.sparkCount; i += 1) {
      const c = palette[i % palette.length];
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
      this.sparks.push({
        x: (Math.random() - 0.5) * 3.2,
        y: 0.4 + Math.random() * 3.5,
        z: -0.5 + Math.random() * 1.4,
        vx: (Math.random() - 0.5) * 0.25,
        vy: 0.14 + Math.random() * 0.28,
        vz: 0.38 + Math.random() * 0.65,
        phase: Math.random() * Math.PI * 2,
      });
    }

    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.sparkGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

    this.sparkMat = new THREE.PointsMaterial({
      size: 0.1,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.sparkPoints = new THREE.Points(this.sparkGeo, this.sparkMat);
    this.sparkPoints.visible = false;
    this.group.add(this.sparkPoints);
  }

  startOpening() {
    if (this.isOpening || this.isOpened) return;
    this.isOpening = true;
    this.elapsedOpenSec = 0;
    this.openProgress = 0;
    this.sparkPoints.visible = true;
  }

  resetClosed() {
    this.isOpening = false;
    this.isOpened = false;
    this.elapsedOpenSec = 0;
    this.openProgress = 0;
    this.leftHinge.rotation.y = 0;
    this.rightHinge.rotation.y = 0;
    if (this.leftHandlePivot) this.leftHandlePivot.rotation.z = 0;
    if (this.rightHandlePivot) this.rightHandlePivot.rotation.z = 0;
    if (this.innerLight) this.innerLight.intensity = 0.15;
    if (this.lightSpillMat) this.lightSpillMat.opacity = 0;
    if (this.volumetricRayMat) this.volumetricRayMat.opacity = 0;
    if (this.sparkMat) this.sparkMat.opacity = 0;
    if (this.sparkPoints) this.sparkPoints.visible = false;
  }

  update(dt, timeSec) {
    // Clamp frame delta strictly so mobile hiccups never cause jumps or jitter
    const safeDt = Math.max(0, Math.min(dt, 0.033));

    if (this.isOpening && !this.isOpened) {
      this.elapsedOpenSec += safeDt;
      this.openProgress = Math.min(1, this.elapsedOpenSec / this.totalOpenDuration);

      // Phase 1 (0.0s -> 0.9s): Mechanical golden lever handles subtly turn down & release
      const handlePressT = Math.min(1, this.elapsedOpenSec / 0.45);
      const handleReleaseT = Math.max(0, Math.min(1, (this.elapsedOpenSec - 0.45) / 0.45));
      const handleAngle = (quinticEaseInOut(handlePressT) - quinticEaseInOut(handleReleaseT)) * 0.36;
      if (this.leftHandlePivot) this.leftHandlePivot.rotation.z = -handleAngle;
      if (this.rightHandlePivot) this.rightHandlePivot.rotation.z = handleAngle;

      // Phase 2 (0.28s -> 3.70s): Doors rotate around hinges with zero-jerk quintic easing
      const swingT = Math.max(0, Math.min(1, (this.elapsedOpenSec - 0.28) / (this.totalOpenDuration - 0.28)));
      const easedSwing = quinticEaseInOut(swingT);
      const maxAngle = 1.68; // ~96.3 deg inward

      this.leftHinge.rotation.y = easedSwing * maxAngle;
      this.rightHinge.rotation.y = -easedSwing * maxAngle;

      // Gradual warm golden light, volumetric light rays, and glass glow
      if (this.innerLight) this.innerLight.intensity = 0.15 + easedSwing * 3.85;
      if (this.lightSpillMat) this.lightSpillMat.opacity = easedSwing * 0.26;
      if (this.volumetricRayMat) {
        this.volumetricRayMat.opacity = Math.sin(Math.min(1, swingT * 1.1) * Math.PI * 0.5) * 0.14;
      }
      if (this.glassMat) this.glassMat.emissiveIntensity = 0.22 + easedSwing * 0.55;
      if (this.sparkMat) this.sparkMat.opacity = Math.min(0.78, easedSwing * 0.95);

      if (this.openProgress >= 1) {
        this.isOpening = false;
        this.isOpened = true;
      }
    }

    if (this.sparkPoints?.visible) {
      const posAttr = this.sparkGeo.getAttribute("position");
      for (let i = 0; i < this.sparkCount; i += 1) {
        const s = this.sparks[i];
        s.x += (s.vx + Math.sin(timeSec * 1.5 + s.phase) * 0.18) * safeDt;
        s.y += s.vy * safeDt;
        s.z += s.vz * safeDt;
        if (s.z > 4.2 || s.y > 4.4) {
          s.x = (Math.random() - 0.5) * 3.2;
          s.y = 0.4 + Math.random() * 2.8;
          s.z = -0.5;
        }
        posAttr.setXYZ(i, s.x, s.y, s.z);
      }
      posAttr.needsUpdate = true;

      if (this.isOpened) {
        if (this.sparkMat.opacity > 0.2) {
          this.sparkMat.opacity = Math.max(0.2, this.sparkMat.opacity - safeDt * 0.22);
        }
        if (this.volumetricRayMat && this.volumetricRayMat.opacity > 0.08) {
          this.volumetricRayMat.opacity = Math.max(0.08, this.volumetricRayMat.opacity - safeDt * 0.05);
        }
      }
    }
  }
}
