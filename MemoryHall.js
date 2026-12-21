import * as THREE from "three";
import { Reflector } from "three/addons/objects/Reflector.js";
import { QUALITY_PRESETS } from "./qualityProfile.js";

function createBlackGraniteTexture(size = 512) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const scale = size / 512;

  ctx.fillStyle = "#0b1116";
  ctx.fillRect(0, 0, size, size);

  const speckCount = Math.round(600 * scale);
  for (let i = 0; i < speckCount; i += 1) {
    const sx = Math.random() * size;
    const sy = Math.random() * size;
    const sr = Math.max(1, (0.8 + Math.random() * 1.8) * scale);
    ctx.fillStyle =
      i % 5 === 0
        ? `rgba(218, 178, 74, ${(0.1 + Math.random() * 0.14).toFixed(2)})`
        : `rgba(140, 155, 168, ${(0.08 + Math.random() * 0.12).toFixed(2)})`;
    ctx.fillRect(sx, sy, sr, sr);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createIvoryMarbleTexture(size = 512, { repeatX = 6, repeatY = 18, showSlabSeams = true } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const scale = size / 512;

  // Warm Calacatta ivory marble base
  ctx.fillStyle = "#f7f2e7";
  ctx.fillRect(0, 0, size, size);

  // Soft cloudy alabaster & warm pearl stone blotches
  const cloudCount = Math.round(140 * scale);
  for (let i = 0; i < cloudCount; i += 1) {
    const cx = Math.random() * size;
    const cy = Math.random() * size;
    const cw = (34 + Math.random() * 90) * scale;
    const ch = (18 + Math.random() * 54) * scale;
    ctx.fillStyle =
      i % 3 === 0
        ? "rgba(255, 252, 245, 0.24)"
        : i % 3 === 1
          ? "rgba(232, 221, 202, 0.2)"
          : "rgba(220, 204, 178, 0.13)";
    ctx.fillRect(cx, cy, cw, ch);
  }

  // Organic champagne-gold & warm taupe marble veining
  ctx.lineCap = "round";
  for (let i = 0; i < 28; i += 1) {
    ctx.beginPath();
    let x = Math.random() * size;
    let y = Math.random() * size;
    ctx.moveTo(x, y);
    for (let s = 0; s < 6; s += 1) {
      x += (Math.random() - 0.35) * 115 * scale;
      y += (Math.random() - 0.35) * 115 * scale;
      ctx.lineTo(x, y);
    }
    if (i % 4 === 0) {
      ctx.strokeStyle = "rgba(196, 158, 72, 0.22)";
      ctx.lineWidth = (0.7 + Math.random() * 1.4) * scale;
    } else if (i % 4 === 1) {
      ctx.strokeStyle = "rgba(168, 152, 130, 0.2)";
      ctx.lineWidth = (0.9 + Math.random() * 2.1) * scale;
    } else {
      ctx.strokeStyle = "rgba(184, 172, 156, 0.14)";
      ctx.lineWidth = (0.5 + Math.random() * 1.2) * scale;
    }
    ctx.stroke();
  }

  // Subtle crystalline warm quartz sparkle flecks
  const fleckCount = Math.round(520 * scale);
  for (let i = 0; i < fleckCount; i += 1) {
    const sx = Math.random() * size;
    const sy = Math.random() * size;
    const sr = Math.max(1, (0.7 + Math.random() * 1.4) * scale);
    ctx.fillStyle =
      i % 7 === 0
        ? "rgba(218, 178, 78, 0.16)"
        : "rgba(255, 255, 255, 0.36)";
    ctx.fillRect(sx, sy, sr, sr);
  }

  // Precision architectural slab seams with subtle champagne hairline
  if (showSlabSeams) {
    ctx.strokeStyle = "rgba(176, 158, 126, 0.38)";
    ctx.lineWidth = Math.max(1, 1.5 * scale);
    const step = Math.max(32, Math.round(128 * scale));
    for (let pos = 0; pos <= size; pos += step) {
      ctx.beginPath();
      ctx.moveTo(pos, 0);
      ctx.lineTo(pos, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, pos);
      ctx.lineTo(size, pos);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class MemoryHall {
  constructor(scene, quality = QUALITY_PRESETS.high, options = {}) {
    this.scene = scene;
    this.quality = quality;
    const rawPortrait = options?.portraitUrl ? String(options.portraitUrl).trim() : "";
    this.portraitUrl = rawPortrait || null;
    this.portraitArtwork = null;
    this.group = new THREE.Group();
    this.colliders = [];
    this.fairyLights = [];
    this.proposalStageBulbs = [];
    this.proposalStageSpots = [];
    this.zoneLights = [];
    this.sconceMaterials = [];
    this.proposalNightTarget = 0;
    this.proposalDimFactor = 0;
    this.celebrationActive = false;
    this._dayBgColor = new THREE.Color(0xf5ede0);
    this._nightBgColor = new THREE.Color(0x111521);
    this._dayHemiSky = new THREE.Color(0xfffaf0);
    this._nightHemiSky = new THREE.Color(0x303952);
    this._dayHemiGround = new THREE.Color(0xf2e4cf);
    this._nightHemiGround = new THREE.Color(0x161a26);
    this._dayWindowColor = new THREE.Color(0xfffbf2);
    this._nightWindowColor = new THREE.Color(0x1a2438);
    this._daySkylightColor = new THREE.Color(0xfff7ea);
    this._nightSkylightColor = new THREE.Color(0x141b2a);
    this.sanctuaryBarrier = null;
    this.barrierCollider = {
      type: "aabb",
      minX: -9.5,
      maxX: 9.5,
      minZ: -31.2,
      maxZ: -30.4,
      active: true,
    };

    this._camDir = new THREE.Vector3();
    this._camOut = new THREE.Vector3();

    this.bounds = { minX: -8.6, maxX: 8.6, minZ: -40.8, maxZ: 14.0 };
    this.build();
    this.scene.add(this.group);
  }

  build() {
    this.buildLighting();
    this.buildFloorAndWalls();
    this.buildWindowsAndSunbeams();
    this.buildArchitectureAndDecor();
    this.buildFinalProposalArea();
  }

  buildLighting() {
    // Warm-white royal palace sunlight + golden marble ambient bounce
    this.hemiLight = new THREE.HemisphereLight(0xfffaf0, 0xf2e4cf, 1.12);
    this.group.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff3db, 1.42);
    this.sunLight.position.set(16, 22, 8);
    this.sunLight.castShadow = Boolean(this.quality.shadowsEnabled);
    this.sunLight.shadow.mapSize.set(this.quality.shadowMapSize, this.quality.shadowMapSize);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 65;
    this.sunLight.shadow.camera.left = -28;
    this.sunLight.shadow.camera.right = 28;
    this.sunLight.shadow.camera.top = 28;
    this.sunLight.shadow.camera.bottom = -28;
    this.sunLight.shadow.bias = -0.0008;
    this.group.add(this.sunLight);

    this.fillLight = new THREE.DirectionalLight(0xfbe8d4, 0.48);
    this.fillLight.position.set(-14, 11, -18);
    this.group.add(this.fillLight);

    // Warm chandelier pools along the palace bays, scaled to device tier
    const zoneLightSpecs = [
      { z: 7.5, color: 0xffe7bd, base: 1.28 },
      { z: -8.5, color: 0xfff0d4, base: 1.22 },
      { z: -24.5, color: 0xffe2c6, base: 1.24 },
      { z: -0.5, color: 0xffe9ca, base: 1.2 },
      { z: -16.5, color: 0xffdfad, base: 1.2 },
    ];

    const maxLights = Math.min(zoneLightSpecs.length, this.quality.maxZoneLights ?? 5);
    for (let i = 0; i < maxLights; i += 1) {
      const spec = zoneLightSpecs[i];
      const light = new THREE.PointLight(spec.color, spec.base, 20, 1.45);
      light.position.set(0, 5.4, spec.z);
      this.group.add(light);
      this.zoneLights.push({ light, base: spec.base, phase: spec.z * 0.4 });
    }
  }

  buildFloorAndWalls() {
    // Run heavy second-scene planar Reflector only on high tier; mobile uses glossy specular clear-marble shading
    const usePlanarReflection = this.quality.tier === "high";
    const aniso = Math.min(8, Number(this.quality.maxAnisotropy || 4));
    const ivoryFloorTex = createIvoryMarbleTexture(this.quality.marbleTexSize, {
      repeatX: 6,
      repeatY: 18,
      showSlabSeams: true,
    });
    ivoryFloorTex.anisotropy = aniso;
    const wallMarbleTex = createIvoryMarbleTexture(this.quality.marbleTexSize, {
      repeatX: 12,
      repeatY: 2,
      showSlabSeams: false,
    });
    wallMarbleTex.anisotropy = aniso;
    const darkGraniteAccentTex = createBlackGraniteTexture(Math.min(256, this.quality.marbleTexSize));

    if (usePlanarReflection) {
      const refSize = this.quality.tier === "high" ? 512 : 320;
      this.floorReflector = new Reflector(new THREE.PlaneGeometry(20, 69), {
        clipBias: 0.003,
        textureWidth: refSize,
        textureHeight: refSize,
        color: 0xd9cfc0,
      });
      this.floorReflector.rotation.x = -Math.PI * 0.5;
      this.floorReflector.position.set(0, -0.002, -9.8);
      this.group.add(this.floorReflector);
    }

    const ivoryMarbleFloorMat = new THREE.MeshStandardMaterial({
      map: ivoryFloorTex,
      color: 0xffffff,
      roughness: usePlanarReflection ? 0.08 : 0.12,
      metalness: usePlanarReflection ? 0.1 : 0.14,
      transparent: usePlanarReflection,
      opacity: usePlanarReflection ? 0.8 : 1.0,
      envMapIntensity: usePlanarReflection ? 1.45 : 1.55,
    });
    this._floorMat = ivoryMarbleFloorMat;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(20, 60), ivoryMarbleFloorMat);
    floor.rotation.x = -Math.PI * 0.5;
    floor.position.set(0, 0.001, -14);
    floor.receiveShadow = true;
    this.group.add(floor);

    const emeraldInlayMat = new THREE.MeshStandardMaterial({
      color: 0x095c41,
      roughness: 0.28,
      metalness: 0.14,
    });
    const goldInlayMat = new THREE.MeshStandardMaterial({
      color: 0xd7b34c,
      metalness: 0.82,
      roughness: 0.2,
    });
    const runnerMat = new THREE.MeshStandardMaterial({ color: 0xfbf7ee, roughness: 0.82 });

    // Ivory palace velvet aisle runner with emerald & champagne-gold double border
    const runner = new THREE.Mesh(new THREE.PlaneGeometry(2.55, 44), runnerMat);
    runner.rotation.x = -Math.PI * 0.5;
    runner.position.set(0, 0.006, -9);
    runner.receiveShadow = true;
    this.group.add(runner);

    for (const side of [-1, 1]) {
      const emeraldTrim = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 44), emeraldInlayMat);
      emeraldTrim.rotation.x = -Math.PI * 0.5;
      emeraldTrim.position.set(side * 1.24, 0.008, -9);
      this.group.add(emeraldTrim);

      const goldTrim = new THREE.Mesh(new THREE.PlaneGeometry(0.06, 44), goldInlayMat);
      goldTrim.rotation.x = -Math.PI * 0.5;
      goldTrim.position.set(side * 1.13, 0.009, -9);
      this.group.add(goldTrim);

      // Outer geometric promenade border strips & outer emerald marble perimeter inlay
      const outerGoldBorder = new THREE.Mesh(new THREE.PlaneGeometry(0.075, 44.5), goldInlayMat);
      outerGoldBorder.rotation.x = -Math.PI * 0.5;
      outerGoldBorder.position.set(side * 4.35, 0.004, -9.2);
      this.group.add(outerGoldBorder);

      const outerEmeraldBorder = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 44.5), emeraldInlayMat);
      outerEmeraldBorder.rotation.x = -Math.PI * 0.5;
      outerEmeraldBorder.position.set(side * 4.52, 0.004, -9.2);
      this.group.add(outerEmeraldBorder);

      const outerGoldRim = new THREE.Mesh(new THREE.PlaneGeometry(0.045, 44.5), goldInlayMat);
      outerGoldRim.rotation.x = -Math.PI * 0.5;
      outerGoldRim.position.set(side * 4.66, 0.004, -9.2);
      this.group.add(outerGoldRim);
    }

    // Flush emerald & gold geometric bay dividers & palace diamond floor medallions
    const bayMedallionZs = [7.5, -0.5, -8.5, -16.5, -24.5];
    for (const mz of bayMedallionZs) {
      const crossBand = new THREE.Mesh(new THREE.PlaneGeometry(8.6, 0.09), goldInlayMat);
      crossBand.rotation.x = -Math.PI * 0.5;
      crossBand.position.set(0, 0.004, mz + 4);
      this.group.add(crossBand);

      const crossEmerald = new THREE.Mesh(new THREE.PlaneGeometry(8.6, 0.04), emeraldInlayMat);
      crossEmerald.rotation.x = -Math.PI * 0.5;
      crossEmerald.position.set(0, 0.005, mz + 4);
      this.group.add(crossEmerald);

      for (const side of [-1, 1]) {
        const outerDiamond = new THREE.Mesh(new THREE.PlaneGeometry(0.86, 0.86), goldInlayMat);
        outerDiamond.rotation.set(-Math.PI * 0.5, 0, Math.PI * 0.25);
        outerDiamond.position.set(side * 2.95, 0.004, mz);
        this.group.add(outerDiamond);

        const innerDiamond = new THREE.Mesh(new THREE.PlaneGeometry(0.64, 0.64), emeraldInlayMat);
        innerDiamond.rotation.set(-Math.PI * 0.5, 0, Math.PI * 0.25);
        innerDiamond.position.set(side * 2.95, 0.005, mz);
        this.group.add(innerDiamond);

        const centerGold = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.24), goldInlayMat);
        centerGold.rotation.set(-Math.PI * 0.5, 0, Math.PI * 0.25);
        centerGold.position.set(side * 2.95, 0.006, mz);
        this.group.add(centerGold);
      }
    }

    // Polished Ivory Marble Walls, Deep Emerald Wainscot & Champagne-Gold Mouldings
    const wallMat = new THREE.MeshStandardMaterial({
      map: wallMarbleTex,
      color: 0xfefcf7,
      roughness: 0.48,
      metalness: 0.04,
      envMapIntensity: 0.9,
    });
    const wainscotMat = new THREE.MeshStandardMaterial({
      color: 0x084833,
      roughness: 0.38,
      metalness: 0.1,
    });
    const wainscotInsetMat = new THREE.MeshStandardMaterial({
      color: 0x0c6346,
      roughness: 0.44,
      metalness: 0.08,
    });
    const wainscotGoldMat = new THREE.MeshStandardMaterial({
      color: 0xd9b54a,
      metalness: 0.82,
      roughness: 0.2,
    });
    const mouldingIvoryMat = new THREE.MeshStandardMaterial({
      color: 0xfbf7ee,
      roughness: 0.36,
      metalness: 0.05,
    });
    this._darkGraniteAccentMat = new THREE.MeshStandardMaterial({
      map: darkGraniteAccentTex,
      color: 0x182128,
      roughness: 0.18,
      metalness: 0.28,
    });

    for (const side of [-1, 1]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(0.4, 8.2, 60), wallMat);
      wall.position.set(side * 9.7, 4.1, -14);
      wall.receiveShadow = true;
      this.group.add(wall);

      const baseboard = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.14, 60), this._darkGraniteAccentMat);
      baseboard.position.set(side * 9.67, 0.07, -14);
      this.group.add(baseboard);

      const wainscot = new THREE.Mesh(new THREE.BoxGeometry(0.44, 1.05, 60), wainscotMat);
      wainscot.position.set(side * 9.68, 0.56, -14);
      wainscot.receiveShadow = true;
      this.group.add(wainscot);

      const chairRail = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.085, 60), wainscotGoldMat);
      chairRail.position.set(side * 9.66, 1.11, -14);
      this.group.add(chairRail);

      // Upper classical entablature & stepped champagne-gold ceiling cornice
      const upperFrieze = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.48, 60), mouldingIvoryMat);
      upperFrieze.position.set(side * 9.65, 7.66, -14);
      this.group.add(upperFrieze);

      const corniceGoldLower = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.065, 60), wainscotGoldMat);
      corniceGoldLower.position.set(side * 9.63, 7.42, -14);
      this.group.add(corniceGoldLower);

      const corniceEmeraldBand = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.16, 60), wainscotMat);
      corniceEmeraldBand.position.set(side * 9.64, 7.56, -14);
      this.group.add(corniceEmeraldBand);

      const corniceCrown = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.14, 60), mouldingIvoryMat);
      corniceCrown.position.set(side * 9.6, 8.05, -14);
      this.group.add(corniceCrown);

      const corniceGoldTop = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.045, 60), wainscotGoldMat);
      corniceGoldTop.position.set(side * 9.59, 7.92, -14);
      this.group.add(corniceGoldTop);
    }

    // Architectural emerald-and-gold wall panels & framed mouldings positioned cleanly in bays (clear of all 10 photo frames)
    const wallPilasterZs = [11.5, 3, -5, -13, -21, -29];
    for (const pz of wallPilasterZs) {
      for (const side of [-1, 1]) {
        // Engaged wall pilaster backing behind sconce
        const pilaster = new THREE.Mesh(new THREE.BoxGeometry(0.12, 6.25, 0.72), mouldingIvoryMat);
        pilaster.position.set(side * 9.47, 4.25, pz);
        this.group.add(pilaster);

        const pilasterEmerald = new THREE.Mesh(new THREE.BoxGeometry(0.14, 5.75, 0.42), wainscotInsetMat);
        pilasterEmerald.position.set(side * 9.47, 4.25, pz);
        this.group.add(pilasterEmerald);

        const pilasterGoldFrame = new THREE.Mesh(new THREE.BoxGeometry(0.15, 5.82, 0.48), wainscotGoldMat);
        pilasterGoldFrame.position.set(side * 9.475, 4.25, pz);
        this.group.add(pilasterGoldFrame);

        const pilasterCap = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.18, 0.84), wainscotGoldMat);
        pilasterCap.position.set(side * 9.46, 7.32, pz);
        this.group.add(pilasterCap);

        // Framed recessed gold & emerald dado medallion on lower wainscot beneath each window bay
        const dadoZ = pz - 4;
        if (dadoZ >= -31) {
          const dadoOuter = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.66, 2.2), wainscotGoldMat);
          dadoOuter.position.set(side * 9.46, 0.56, dadoZ);
          this.group.add(dadoOuter);

          const dadoInner = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.54, 2.06), wainscotInsetMat);
          dadoInner.position.set(side * 9.46, 0.56, dadoZ);
          this.group.add(dadoInner);
        }
      }
    }

    // Grand Entrance Doorway Wall at z = 15.8 (4.4m center opening for GrandEntranceDoor)
    for (const side of [-1, 1]) {
      const wing = new THREE.Mesh(new THREE.BoxGeometry(7.8, 8.2, 0.4), wallMat);
      wing.position.set(side * 6.1, 4.1, 15.8);
      wing.receiveShadow = true;
      this.group.add(wing);

      const wingWainscot = new THREE.Mesh(new THREE.BoxGeometry(7.8, 1.05, 0.44), wainscotMat);
      wingWainscot.position.set(side * 6.1, 0.56, 15.8);
      this.group.add(wingWainscot);

      const wingRail = new THREE.Mesh(new THREE.BoxGeometry(7.8, 0.085, 0.48), wainscotGoldMat);
      wingRail.position.set(side * 6.1, 1.11, 15.8);
      this.group.add(wingRail);

      // Emerald & champagne-gold decorative wall panels flanking the grand palace doorway
      const doorPanelOuter = new THREE.Mesh(new THREE.BoxGeometry(3.4, 4.6, 0.08), wainscotGoldMat);
      doorPanelOuter.position.set(side * 5.8, 4.1, 15.58);
      this.group.add(doorPanelOuter);

      const doorPanelInner = new THREE.Mesh(new THREE.BoxGeometry(3.16, 4.36, 0.095), wainscotInsetMat);
      doorPanelInner.position.set(side * 5.8, 4.1, 15.58);
      this.group.add(doorPanelInner);
    }

    const lintelWall = new THREE.Mesh(new THREE.BoxGeometry(4.4, 3.7, 0.4), wallMat);
    lintelWall.position.set(0, 6.35, 15.8);
    this.group.add(lintelWall);

    const lintelGoldTrim = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.12, 0.48), wainscotGoldMat);
    lintelGoldTrim.position.set(0, 4.54, 15.8);
    this.group.add(lintelGoldTrim);

    // Exterior Polished Ivory Marble Entrance Foyer Landing (z = 15.8 .. 24.5)
    const foyerFloor = new THREE.Mesh(new THREE.PlaneGeometry(18, 9.5), ivoryMarbleFloorMat);
    foyerFloor.rotation.x = -Math.PI * 0.5;
    foyerFloor.position.set(0, 0.001, 20.55);
    foyerFloor.receiveShadow = true;
    this.group.add(foyerFloor);

    const foyerRunner = new THREE.Mesh(new THREE.PlaneGeometry(2.55, 8.5), runnerMat);
    foyerRunner.rotation.x = -Math.PI * 0.5;
    foyerRunner.position.set(0, 0.006, 20.05);
    foyerRunner.receiveShadow = true;
    this.group.add(foyerRunner);

    for (const side of [-1, 1]) {
      const foyerEmerald = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 8.5), emeraldInlayMat);
      foyerEmerald.rotation.x = -Math.PI * 0.5;
      foyerEmerald.position.set(side * 1.24, 0.008, 20.05);
      this.group.add(foyerEmerald);

      const foyerGold = new THREE.Mesh(new THREE.PlaneGeometry(0.06, 8.5), goldInlayMat);
      foyerGold.rotation.x = -Math.PI * 0.5;
      foyerGold.position.set(side * 1.13, 0.009, 20.05);
      this.group.add(foyerGold);
    }

    this.entranceLight = new THREE.PointLight(0xfff1d6, 1.55, 18, 1.4);
    this.entranceLight.position.set(0, 4.4, 19.6);
    this.group.add(this.entranceLight);

    const farWall = new THREE.Mesh(new THREE.BoxGeometry(20, 8.2, 0.4), wallMat);
    farWall.position.set(0, 4.1, -43.5);
    this.group.add(farWall);

    // Ornate Coffered Royal Ceiling Beams, Longitudinal Colonnade Cornices, Gold Medallions & Skylights
    const beamMat = new THREE.MeshStandardMaterial({ color: 0xfbf7ee, roughness: 0.46, metalness: 0.04 });
    const coveWarmMat = new THREE.MeshStandardMaterial({
      color: 0xfff8ea,
      emissive: 0xffdea6,
      emissiveIntensity: 0.52,
      roughness: 0.3,
    });
    this.sconceMaterials.push(coveWarmMat);

    this.skylightMat = new THREE.MeshBasicMaterial({
      color: 0xfff7ea,
      transparent: true,
      opacity: 0.62,
    });

    // Longitudinal palace ceiling beams aligning visually over both colonnade rows (x = ±6.85)
    for (const side of [-1, 1]) {
      const longBeam = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.44, 59), beamMat);
      longBeam.position.set(side * 6.85, 7.98, -14);
      this.group.add(longBeam);

      const longGold = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.06, 59), wainscotGoldMat);
      longGold.position.set(side * 6.85, 7.74, -14);
      this.group.add(longGold);
    }

    for (let z = 12; z >= -40; z -= 8) {
      const beam = new THREE.Mesh(new THREE.BoxGeometry(19.4, 0.46, 0.68), beamMat);
      beam.position.set(0, 8.0, z);
      this.group.add(beam);

      const beamEmerald = new THREE.Mesh(new THREE.BoxGeometry(19.1, 0.1, 0.5), wainscotMat);
      beamEmerald.position.set(0, 7.8, z);
      this.group.add(beamEmerald);

      const beamTrim = new THREE.Mesh(new THREE.BoxGeometry(19.2, 0.075, 0.74), wainscotGoldMat);
      beamTrim.position.set(0, 7.74, z);
      this.group.add(beamTrim);

      if (z > -38) {
        const skylight = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 5.4), this.skylightMat);
        skylight.rotation.x = Math.PI * 0.5;
        skylight.position.set(0, 8.18, z - 4);
        this.group.add(skylight);

        // Coffer ceiling octagonal gold medallion & warm indirect cove halo around each bay
        const cofferBorder = new THREE.Mesh(new THREE.RingGeometry(2.05, 2.26, 8), wainscotGoldMat);
        cofferBorder.rotation.x = Math.PI * 0.5;
        cofferBorder.rotation.z = Math.PI / 8;
        cofferBorder.position.set(0, 8.14, z - 4);
        this.group.add(cofferBorder);

        const cofferRosette = new THREE.Mesh(new THREE.RingGeometry(0.65, 0.86, 8), wainscotGoldMat);
        cofferRosette.rotation.x = Math.PI * 0.5;
        cofferRosette.position.set(0, 8.13, z - 4);
        this.group.add(cofferRosette);

        const indirectHalo = new THREE.Mesh(new THREE.RingGeometry(1.45, 1.56, 24), coveWarmMat);
        indirectHalo.rotation.x = Math.PI * 0.5;
        indirectHalo.position.set(0, 8.12, z - 4);
        this.group.add(indirectHalo);
      }
    }
  }

  buildWindowsAndSunbeams() {
    this.windowMat = new THREE.MeshBasicMaterial({
      color: 0xfffbf2,
      transparent: true,
      opacity: 0.9,
    });
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0xd9b54a,
      metalness: 0.78,
      roughness: 0.22,
    });
    const emeraldFrameMat = new THREE.MeshStandardMaterial({
      color: 0x09523a,
      roughness: 0.38,
      metalness: 0.1,
    });
    this.sunbeamMat = new THREE.MeshBasicMaterial({
      color: 0xfff2db,
      transparent: true,
      opacity: 0.09,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const bulbMatGold = new THREE.MeshBasicMaterial({ color: 0xffe49e });
    const bulbMatIvory = new THREE.MeshBasicMaterial({ color: 0xfff5e4 });

    const windowZs = [11, 3, -5, -13, -21, -29];
    for (const z of windowZs) {
      for (const side of [-1, 1]) {
        // Palace arched clerestory window with emerald sash & champagne-gold mullions
        const pane = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.3), this.windowMat);
        pane.position.set(side * 9.47, 5.75, z);
        pane.rotation.y = side === -1 ? Math.PI * 0.5 : -Math.PI * 0.5;
        this.group.add(pane);

        const border = new THREE.Mesh(new THREE.BoxGeometry(0.1, 2.48, 3.62), frameMat);
        border.position.set(side * 9.49, 5.75, z);
        this.group.add(border);

        const sill = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 3.8), frameMat);
        sill.position.set(side * 9.46, 4.5, z);
        this.group.add(sill);

        for (const mz of [-0.85, 0, 0.85]) {
          const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.35, 0.05), emeraldFrameMat);
          mullion.position.set(side * 9.46, 5.75, z + mz);
          this.group.add(mullion);
        }

        for (let f = -2; f <= 2; f += 1) {
          const fz = z + f * 0.65;
          const sag = Math.cos((f / 2) * (Math.PI * 0.45)) * 0.18;
          const bulb = new THREE.Mesh(
            new THREE.SphereGeometry(0.042, 6, 6),
            f % 2 === 0 ? bulbMatGold : bulbMatIvory
          );
          bulb.position.set(side * 9.34, 6.84 - sag, fz);
          this.group.add(bulb);
          this.fairyLights.push({ mesh: bulb, phase: z + f });
        }

        if (side === 1) {
          const sunbeam = new THREE.Mesh(new THREE.PlaneGeometry(3.1, 8.5), this.sunbeamMat);
          sunbeam.position.set(5.4, 3.0, z);
          sunbeam.rotation.z = 0.62;
          sunbeam.rotation.y = Math.PI * 0.5;
          this.group.add(sunbeam);
        }
      }
    }
  }

  buildArchitectureAndDecor() {
    const colMarbleTex = createIvoryMarbleTexture(Math.min(256, this.quality.marbleTexSize), {
      repeatX: 2,
      repeatY: 4,
      showSlabSeams: false,
    });
    const pillarMat = new THREE.MeshStandardMaterial({
      map: colMarbleTex,
      color: 0xfefbf4,
      roughness: 0.28,
      metalness: 0.06,
      envMapIntensity: 1.0,
    });
    const emeraldMat = new THREE.MeshStandardMaterial({ color: 0x095c41, roughness: 0.34, metalness: 0.12 });
    const velvetMat = new THREE.MeshStandardMaterial({ color: 0x074d35, roughness: 0.76, metalness: 0.04 });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xd9b54a,
      metalness: 0.84,
      roughness: 0.18,
    });
    const sconceMat = new THREE.MeshStandardMaterial({
      color: 0xfff8eb,
      emissive: 0xffdfad,
      emissiveIntensity: 0.72,
      roughness: 0.2,
    });
    this.sconceMaterials.push(sconceMat);

    const pillarZs = [11.5, 3, -5, -13, -21, -29];
    for (const z of pillarZs) {
      for (const side of [-1, 1]) {
        const px = side * 6.85;

        const col = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 7.8, 18), pillarMat);
        col.position.set(px, 3.9, z);
        col.castShadow = true;
        col.receiveShadow = true;
        this.group.add(col);

        // Six sculpted golden architectural flutes up the marble column shaft
        for (let f = 0; f < 6; f += 1) {
          const fa = (f / 6) * Math.PI * 2;
          const flute = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.017, 5.75, 6), goldMat);
          flute.position.set(px + Math.cos(fa) * 0.258, 4.35, z + Math.sin(fa) * 0.258);
          this.group.add(flute);
        }

        // Stepped marble + emerald + gold classical plinth (stays within r=0.56 collider)
        const plinthBottom = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.12, 0.84), pillarMat);
        plinthBottom.position.set(px, 0.06, z);
        this.group.add(plinthBottom);

        const base = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.32, 0.76), emeraldMat);
        base.position.set(px, 0.28, z);
        this.group.add(base);

        const baseGoldTrim = new THREE.Mesh(new THREE.BoxGeometry(0.81, 0.06, 0.81), goldMat);
        baseGoldTrim.position.set(px, 0.47, z);
        this.group.add(baseGoldTrim);

        const collarRing = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.03, 8, 22), goldMat);
        collarRing.rotation.x = Math.PI * 0.5;
        collarRing.position.set(px, 0.54, z);
        this.group.add(collarRing);

        const waistRing = new THREE.Mesh(new THREE.TorusGeometry(0.275, 0.032, 8, 20), goldMat);
        waistRing.rotation.x = Math.PI * 0.5;
        waistRing.position.set(px, 1.38, z);
        this.group.add(waistRing);

        const neckGoldRing = new THREE.Mesh(new THREE.TorusGeometry(0.265, 0.025, 8, 20), goldMat);
        neckGoldRing.rotation.x = Math.PI * 0.5;
        neckGoldRing.position.set(px, 7.22, z);
        this.group.add(neckGoldRing);

        const capital = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.25, 0.34, 18), pillarMat);
        capital.position.set(px, 7.52, z);
        this.group.add(capital);

        const abacus = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.1, 0.84), goldMat);
        abacus.position.set(px, 7.72, z);
        this.group.add(abacus);

        const capGoldRing = new THREE.Mesh(new THREE.TorusGeometry(0.29, 0.03, 8, 20), goldMat);
        capGoldRing.rotation.x = Math.PI * 0.5;
        capGoldRing.position.set(px, 7.36, z);
        this.group.add(capGoldRing);

        this.colliders.push({ type: "circle", x: px, z, r: 0.56 });

        // Twin gilded palace wall sconces on engaged pilasters
        for (const sz of [-0.14, 0.14]) {
          const sconceBody = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.04, 0.42, 10), sconceMat);
          sconceBody.position.set(side * 9.3, 2.66, z + sz);
          this.group.add(sconceBody);

          const sconceCap = new THREE.Mesh(new THREE.ConeGeometry(0.078, 0.075, 10), goldMat);
          sconceCap.position.set(side * 9.3, 2.91, z + sz);
          this.group.add(sconceCap);
        }

        const sconceBracket = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.38), goldMat);
        sconceBracket.position.set(side * 9.38, 2.41, z);
        this.group.add(sconceBracket);
      }
    }

    // Luxury emerald-velvet & gold museum gallery benches placed cleanly beside pillar bays
    const benchZs = [7.0, -9.0, -25.0];
    for (const bz of benchZs) {
      for (const side of [-1, 1]) {
        const bx = side * 5.72;
        const bench = new THREE.Group();
        bench.position.set(bx, 0, bz);

        const seatFrame = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.07, 2.18), goldMat);
        seatFrame.position.y = 0.42;
        seatFrame.castShadow = true;
        bench.add(seatFrame);

        const cushion = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.12, 2.1), velvetMat);
        cushion.position.y = 0.5;
        cushion.castShadow = true;
        cushion.receiveShadow = true;
        bench.add(cushion);

        for (const lz of [-0.88, 0.88]) {
          for (const lx of [-0.24, 0.24]) {
            const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.02, 0.4, 8), goldMat);
            leg.position.set(lx, 0.2, lz);
            bench.add(leg);
          }
          const bolster = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.56, 10), velvetMat);
          bolster.rotation.z = Math.PI * 0.5;
          bolster.position.set(0, 0.59, lz);
          bench.add(bolster);
        }

        this.group.add(bench);
        this.colliders.push({
          type: "aabb",
          minX: bx - 0.36,
          maxX: bx + 0.36,
          minZ: bz - 1.12,
          maxZ: bz + 1.12,
        });
      }
    }

    // Outer floral urn colliders (keeping walking path completely clear)
    const urnZs = [13.2, 7.0, -1.0, -9.0, -17.0, -25.0];
    for (const z of urnZs) {
      this.colliders.push({ type: "circle", x: -8.3, z, r: 0.45 });
      this.colliders.push({ type: "circle", x: 8.3, z, r: 0.45 });
    }
  }

  buildFinalProposalArea() {
    const sanctuaryZ = -36.5;

    const emeraldStepMat = new THREE.MeshStandardMaterial({
      color: 0x094e38,
      roughness: 0.24,
      metalness: 0.16,
    });
    const daisBaseStep = new THREE.Mesh(
      new THREE.CylinderGeometry(4.95, 5.15, 0.08, 40),
      emeraldStepMat
    );
    daisBaseStep.position.set(0, 0.04, sanctuaryZ);
    daisBaseStep.receiveShadow = true;
    this.group.add(daisBaseStep);

    const daisTex = createIvoryMarbleTexture(Math.min(256, this.quality.marbleTexSize), {
      repeatX: 3,
      repeatY: 3,
      showSlabSeams: false,
    });
    const daisMat = new THREE.MeshStandardMaterial({
      map: daisTex,
      color: 0xfffcf5,
      roughness: 0.12,
      metalness: 0.08,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xd9b54a,
      metalness: 0.85,
      roughness: 0.18,
    });
    const velvetBackMat = new THREE.MeshStandardMaterial({
      color: 0x06402d,
      roughness: 0.72,
      metalness: 0.05,
    });

    const dais = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 4.65, 0.16, 40), daisMat);
    dais.position.set(0, 0.1, sanctuaryZ);
    dais.receiveShadow = true;
    this.group.add(dais);

    const daisGoldRing = new THREE.Mesh(new THREE.TorusGeometry(4.42, 0.065, 10, 48), goldMat);
    daisGoldRing.rotation.x = Math.PI * 0.5;
    daisGoldRing.position.set(0, 0.185, sanctuaryZ);
    this.group.add(daisGoldRing);

    // Flush champagne-gold & emerald inlay rings on the dais surface
    const innerGoldInlay = new THREE.Mesh(new THREE.RingGeometry(2.8, 2.94, 48), goldMat);
    innerGoldInlay.rotation.x = -Math.PI * 0.5;
    innerGoldInlay.position.set(0, 0.182, sanctuaryZ);
    this.group.add(innerGoldInlay);

    const innerEmeraldInlay = new THREE.Mesh(new THREE.RingGeometry(2.64, 2.78, 48), emeraldStepMat);
    innerEmeraldInlay.rotation.x = -Math.PI * 0.5;
    innerEmeraldInlay.position.set(0, 0.182, sanctuaryZ);
    this.group.add(innerEmeraldInlay);

    // Layered Royal Palace Floral Sanctuary Arches & Architectural Pavilion Backdrop
    const archMat = new THREE.MeshStandardMaterial({ color: 0xfbf7ee, roughness: 0.3 });

    // Primary Floral Arch (preserve r = 3.2, z = sanctuaryZ - 3.6)
    const arch = new THREE.Mesh(new THREE.TorusGeometry(3.2, 0.15, 14, 40, Math.PI), archMat);
    arch.position.set(0, 2.25, sanctuaryZ - 3.6);
    arch.castShadow = true;
    this.group.add(arch);

    // Secondary Outer Grand Arch Layer (r = 3.88, staggered deeper for rich architectural depth)
    const outerPalaceArch = new THREE.Mesh(new THREE.TorusGeometry(3.88, 0.14, 14, 44, Math.PI), archMat);
    outerPalaceArch.position.set(0, 2.25, sanctuaryZ - 4.35);
    outerPalaceArch.castShadow = true;
    this.group.add(outerPalaceArch);

    const outerGoldArch = new THREE.Mesh(new THREE.TorusGeometry(3.64, 0.048, 10, 40, Math.PI), goldMat);
    outerGoldArch.position.set(0, 2.25, sanctuaryZ - 4.28);
    this.group.add(outerGoldArch);

    const innerGoldArch = new THREE.Mesh(new THREE.TorusGeometry(2.96, 0.045, 10, 36, Math.PI), goldMat);
    innerGoldArch.position.set(0, 2.25, sanctuaryZ - 3.52);
    this.group.add(innerGoldArch);

    // Royal Crown Finial Crest centered above the grand stage arch
    const crestDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.1, 20), goldMat);
    crestDisc.rotation.x = Math.PI * 0.5;
    crestDisc.position.set(0, 5.55, sanctuaryZ - 3.55);
    this.group.add(crestDisc);

    const crestEmerald = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.12, 20), emeraldStepMat);
    crestEmerald.rotation.x = Math.PI * 0.5;
    crestEmerald.position.set(0, 5.55, sanctuaryZ - 3.55);
    this.group.add(crestEmerald);

    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.18, 2.35, 16), archMat);
      post.position.set(side * 3.2, 1.175, sanctuaryZ - 3.6);
      post.castShadow = true;
      this.group.add(post);

      const postCap = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.17, 0.14, 16), goldMat);
      postCap.position.set(side * 3.2, 2.28, sanctuaryZ - 3.6);
      this.group.add(postCap);

      const outerPost = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 2.35, 16), archMat);
      outerPost.position.set(side * 3.88, 1.175, sanctuaryZ - 4.35);
      outerPost.castShadow = true;
      this.group.add(outerPost);

      const outerPostBase = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.24, 0.56), emeraldStepMat);
      outerPostBase.position.set(side * 3.88, 0.12, sanctuaryZ - 4.35);
      this.group.add(outerPostBase);

      const outerPostCap = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.46), goldMat);
      outerPostCap.position.set(side * 3.88, 2.28, sanctuaryZ - 4.35);
      this.group.add(outerPostCap);

      // Winged Royal Palace Colonnette Arcade Flanking the Backdrop Wall
      const wingPilaster = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.23, 6.2, 16), archMat);
      wingPilaster.position.set(side * 5.65, 3.1, sanctuaryZ - 5.95);
      this.group.add(wingPilaster);

      const wingCap = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.18, 0.62), goldMat);
      wingCap.position.set(side * 5.65, 6.25, sanctuaryZ - 5.95);
      this.group.add(wingCap);

      // Colliders for flanking sanctuary urns (placed by FloralDecor)
      this.colliders.push({ type: "circle", x: side * 4.65, z: sanctuaryZ + 2.8, r: 0.52 });
    }

    // Royal Emerald-Velvet & Champagne-Gold Apse Pavilion Backdrop Wall (z = -42.85)
    const backdropPanel = new THREE.Mesh(new THREE.BoxGeometry(11.2, 6.2, 0.18), velvetBackMat);
    backdropPanel.position.set(0, 3.15, sanctuaryZ - 6.35);
    this.group.add(backdropPanel);

    const backdropGoldFrame = new THREE.Mesh(new THREE.BoxGeometry(11.5, 6.45, 0.14), goldMat);
    backdropGoldFrame.position.set(0, 3.15, sanctuaryZ - 6.4);
    this.group.add(backdropGoldFrame);

    const backdropCrown = new THREE.Mesh(new THREE.BoxGeometry(12.2, 0.34, 0.44), archMat);
    backdropCrown.position.set(0, 6.45, sanctuaryZ - 6.25);
    this.group.add(backdropCrown);

    // Subtle warm backlit gold lattice panels behind the central arch
    const backdropGlowPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(5.6, 5.4),
      new THREE.MeshStandardMaterial({
        color: 0xfbf4e3,
        emissive: 0xffdf9e,
        emissiveIntensity: 0.28,
        roughness: 0.4,
      })
    );
    backdropGlowPanel.position.set(0, 3.0, sanctuaryZ - 6.22);
    this.group.add(backdropGlowPanel);
    this.sconceMaterials.push(backdropGlowPanel.material);

    // Warm golden, blush pink & warm ivory fairy lights along Proposal Sanctuary
    const bulbMats = [
      new THREE.MeshBasicMaterial({ color: 0xffe49e }),
      new THREE.MeshBasicMaterial({ color: 0xffd2de }),
      new THREE.MeshBasicMaterial({ color: 0xfff8e6 }),
    ];

    for (let i = 0; i <= 24; i += 1) {
      const angle = (i / 24) * Math.PI;
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.072, 8, 8), bulbMats[i % 3]);
      bulb.position.set(Math.cos(angle) * 3.22, 2.25 + Math.sin(angle) * 3.22, sanctuaryZ - 3.34);
      this.group.add(bulb);
      this.fairyLights.push({ mesh: bulb, phase: i * 0.45 });
      this.proposalStageBulbs.push({ mesh: bulb, phase: i * 0.45, baseScale: 0.72 });
    }

    // Outer royal arch halo bulbs
    for (let i = 0; i <= 26; i += 1) {
      const angle = (i / 26) * Math.PI;
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.06, 7, 7), bulbMats[(i + 1) % 3]);
      bulb.position.set(Math.cos(angle) * 3.88, 2.25 + Math.sin(angle) * 3.88, sanctuaryZ - 4.1);
      this.group.add(bulb);
      this.fairyLights.push({ mesh: bulb, phase: i * 0.55 });
      this.proposalStageBulbs.push({ mesh: bulb, phase: i * 0.55, baseScale: 0.66 });
    }

    // Circular stage dais rim fairy light ring
    const borderBulbGeo = new THREE.SphereGeometry(0.052, 8, 8);
    for (let i = 0; i < 32; i += 1) {
      const angle = (i / 32) * Math.PI * 2;
      const bulb = new THREE.Mesh(borderBulbGeo, bulbMats[i % 3]);
      bulb.position.set(Math.cos(angle) * 4.52, 0.21, sanctuaryZ + Math.sin(angle) * 4.52);
      this.group.add(bulb);
      this.proposalStageBulbs.push({ mesh: bulb, phase: i * 0.35, baseScale: 0.62 });
    }

    // Arch post string bulbs spiraling softly up both columns
    for (const side of [-1, 1]) {
      for (let k = 0; k < 6; k += 1) {
        const angle = k * 0.9;
        const bulb = new THREE.Mesh(borderBulbGeo, bulbMats[(k + (side > 0 ? 1 : 0)) % 3]);
        bulb.position.set(
          side * 3.2 + Math.cos(angle) * 0.22,
          0.35 + k * 0.36,
          sanctuaryZ - 3.6 + Math.sin(angle) * 0.22
        );
        this.group.add(bulb);
        this.proposalStageBulbs.push({ mesh: bulb, phase: k * 0.8 + side, baseScale: 0.6 });
      }
    }

    // Overhead hanging string-light drapes above the proposal stage
    for (let g = 0; g < 5; g += 1) {
      const gz = sanctuaryZ - 2.6 + g * 1.45;
      for (let i = 0; i <= 14; i += 1) {
        const u = i / 14;
        const x = -5.6 + u * 11.2;
        const sag = Math.sin(u * Math.PI) * (0.85 + (g % 2) * 0.22);
        const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.058, 8, 8), bulbMats[(i + g) % 3]);
        bulb.position.set(x, 5.55 - sag, gz);
        this.group.add(bulb);
        this.fairyLights.push({ mesh: bulb, phase: i * 0.6 + g });
        this.proposalStageBulbs.push({ mesh: bulb, phase: i * 0.5 + g, baseScale: 0.72 });
      }
    }

    // Romantic multi-tone Proposal Sanctuary lighting (warm gold + soft blush + stage spotlights)
    this.sanctuaryLight = new THREE.PointLight(0xffe1a6, 2.75, 14.5, 1.5);
    this.sanctuaryLight.position.set(0, 5.0, sanctuaryZ);
    this.group.add(this.sanctuaryLight);

    this.sanctuaryPinkLight = new THREE.PointLight(0xffbfd4, 1.45, 13.0, 1.55);
    this.sanctuaryPinkLight.position.set(0, 3.5, sanctuaryZ - 3.2);
    this.group.add(this.sanctuaryPinkLight);

    this.sanctuaryFloorGlow = new THREE.PointLight(0xffcf82, 0.25, 11.5, 1.6);
    this.sanctuaryFloorGlow.position.set(0, 1.2, sanctuaryZ + 4.1);
    this.group.add(this.sanctuaryFloorGlow);

    const spotMain = new THREE.SpotLight(0xffe2a8, 0, 22, Math.PI * 0.21, 0.82, 1.35);
    spotMain.position.set(0, 6.8, sanctuaryZ + 2.2);
    spotMain.target.position.set(0, 0.4, sanctuaryZ - 0.3);
    this.group.add(spotMain, spotMain.target);

    const spotRim = new THREE.SpotLight(0xffc2d8, 0, 19, Math.PI * 0.28, 0.85, 1.4);
    spotRim.position.set(0, 6.0, sanctuaryZ - 4.2);
    spotRim.target.position.set(0, 0.8, sanctuaryZ + 0.3);
    this.group.add(spotRim, spotRim.target);

    this.proposalStageSpots.push(
      { light: spotMain, targetIntensity: 8.6 },
      { light: spotRim, targetIntensity: 4.8 }
    );

    this.sanctuaryBarrier = new THREE.Mesh(
      new THREE.PlaneGeometry(18.4, 3.2),
      new THREE.MeshBasicMaterial({
        color: 0xf48fb1,
        transparent: true,
        opacity: 0.13,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.sanctuaryBarrier.position.set(0, 1.6, -30.8);
    this.group.add(this.sanctuaryBarrier);
    this.colliders.push(this.barrierCollider);

    // Standing portrait easel is only built when a customer explicitly uploads their own portrait artwork
    if (this.portraitUrl) {
      this.buildPortraitArtworkStand(sanctuaryZ);
    }
  }

  buildPortraitArtworkStand(sanctuaryZ) {
    const standPos = { x: -4.2, y: 0.18, z: sanctuaryZ + 0.4 };
    const easelGroup = new THREE.Group();
    easelGroup.position.set(standPos.x, standPos.y, standPos.z);
    easelGroup.rotation.y = Math.PI * 0.22;

    const standWoodMat = new THREE.MeshStandardMaterial({
      color: 0x0a3c2b,
      roughness: 0.34,
      metalness: 0.16,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xd9b54a,
      metalness: 0.85,
      roughness: 0.19,
    });
    const ivoryMatteMat = new THREE.MeshStandardMaterial({
      color: 0xfaf6ec,
      roughness: 0.84,
      metalness: 0.02,
    });

    const legGeo = new THREE.BoxGeometry(0.065, 2.24, 0.065);
    for (const side of [-1, 1]) {
      const leg = new THREE.Mesh(legGeo, standWoodMat);
      leg.position.set(side * 0.32, 1.08, 0.04);
      leg.rotation.z = side * 0.135;
      leg.rotation.x = -0.11;
      leg.castShadow = true;
      leg.receiveShadow = true;
      easelGroup.add(leg);

      const footCap = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.052, 0.08, 12), brassMat);
      footCap.position.set(side * 0.46, 0.04, 0.14);
      footCap.castShadow = true;
      easelGroup.add(footCap);
    }

    const centerMast = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.38, 0.06), standWoodMat);
    centerMast.position.set(0, 1.24, -0.02);
    centerMast.rotation.x = -0.11;
    centerMast.castShadow = true;
    easelGroup.add(centerMast);

    const mastFinial = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 12), brassMat);
    mastFinial.position.set(0, 2.45, -0.15);
    easelGroup.add(mastFinial);

    const rearLeg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.98, 0.06), standWoodMat);
    rearLeg.position.set(0, 0.88, -0.44);
    rearLeg.rotation.x = 0.36;
    rearLeg.castShadow = true;
    easelGroup.add(rearLeg);

    const rearFoot = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.05, 0.08, 12), brassMat);
    rearFoot.position.set(0, 0.04, -0.78);
    easelGroup.add(rearFoot);

    const tiltPivot = new THREE.Group();
    tiltPivot.position.set(0, 0.68, 0.06);
    tiltPivot.rotation.x = -0.11;
    easelGroup.add(tiltPivot);

    const ledge = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.07, 0.16), standWoodMat);
    ledge.position.set(0, 0, 0.06);
    ledge.castShadow = true;
    ledge.receiveShadow = true;
    tiltPivot.add(ledge);

    const ledgeGoldTrim = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.028, 0.028), brassMat);
    ledgeGoldTrim.position.set(0, 0.02, 0.142);
    tiltPivot.add(ledgeGoldTrim);

    const artW = 0.736;
    const artH = 1.24;
    const frameGroup = new THREE.Group();
    frameGroup.position.set(0, 0.84, 0.06);
    tiltPivot.add(frameGroup);

    const backingBoard = new THREE.Mesh(new THREE.BoxGeometry(1.04, 1.54, 0.045), standWoodMat);
    backingBoard.castShadow = true;
    frameGroup.add(backingBoard);

    const railDepth = 0.095;
    const outerTop = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.085, railDepth), brassMat);
    outerTop.position.set(0, 0.77, 0.025);
    outerTop.castShadow = true;
    const outerBot = outerTop.clone();
    outerBot.position.y = -0.77;
    const outerLeft = new THREE.Mesh(new THREE.BoxGeometry(0.085, 1.62, railDepth), brassMat);
    outerLeft.position.set(-0.52, 0, 0.025);
    outerLeft.castShadow = true;
    const outerRight = outerLeft.clone();
    outerRight.position.x = 0.52;
    frameGroup.add(outerTop, outerBot, outerLeft, outerRight);

    const ivoryMatte = new THREE.Mesh(new THREE.BoxGeometry(0.955, 1.455, 0.04), ivoryMatteMat);
    ivoryMatte.position.z = 0.028;
    ivoryMatte.receiveShadow = true;
    frameGroup.add(ivoryMatte);

    const innerLip = new THREE.Mesh(new THREE.BoxGeometry(artW + 0.04, artH + 0.04, 0.046), brassMat);
    innerLip.position.z = 0.032;
    frameGroup.add(innerLip);

    const artMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.02,
    });
    const artMesh = new THREE.Mesh(new THREE.PlaneGeometry(artW, artH), artMat);
    artMesh.position.z = 0.058;
    frameGroup.add(artMesh);

    if (typeof Image !== "undefined") {
      const loader = new THREE.TextureLoader();
      loader.load(this.portraitUrl, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.anisotropy = Math.min(8, Number(this.quality.maxAnisotropy || 4));
        if (tex.image?.width && tex.image?.height) {
          const naturalAspect = tex.image.width / tex.image.height;
          const baseAspect = artW / artH;
          if (Math.abs(naturalAspect - baseAspect) > 0.01) {
            if (naturalAspect > baseAspect) {
              artMesh.scale.set(1, baseAspect / naturalAspect, 1);
            } else {
              artMesh.scale.set(naturalAspect / baseAspect, 1, 1);
            }
          }
        }
        artMat.map = tex;
        artMat.needsUpdate = true;
      });
    }

    const lampArm = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.28, 8), brassMat);
    lampArm.rotation.x = Math.PI * 0.36;
    lampArm.position.set(0, 0.87, 0.14);
    frameGroup.add(lampArm);

    const lampHood = new THREE.Mesh(
      new THREE.CylinderGeometry(0.04, 0.052, 0.48, 12, 1, false, 0, Math.PI),
      brassMat
    );
    lampHood.rotation.z = Math.PI * 0.5;
    lampHood.rotation.x = -Math.PI * 0.3;
    lampHood.position.set(0, 0.92, 0.26);
    frameGroup.add(lampHood);

    const lampDiffuser = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.025, 0.06),
      new THREE.MeshStandardMaterial({
        color: 0xfff8eb,
        emissive: 0xffe4ad,
        emissiveIntensity: 0.9,
        roughness: 0.25,
      })
    );
    lampDiffuser.position.set(0, 0.9, 0.25);
    frameGroup.add(lampDiffuser);

    const portraitSpot = new THREE.SpotLight(0xffe7bd, 2.4, 6.5, Math.PI * 0.26, 0.82, 1.3);
    portraitSpot.position.set(0, 1.48, 0.65);
    portraitSpot.target.position.set(0, 0.82, 0.06);
    tiltPivot.add(portraitSpot, portraitSpot.target);

    this.group.add(easelGroup);
    this.colliders.push({ type: "circle", x: standPos.x, z: standPos.z, r: 0.54 });

    this.portraitArtwork = {
      easelGroup,
      artMesh,
      frameGroup,
      ivoryMatte,
      spotlight: portraitSpot,
      standPos,
      naturalAspect: 280 / 472,
    };
  }

  disablePlanarReflection() {
    if (this.floorReflector) {
      this.floorReflector.visible = false;
    }
    if (this._floorMat) {
      this._floorMat.transparent = false;
      this._floorMat.opacity = 1.0;
      this._floorMat.roughness = 0.12;
      this._floorMat.needsUpdate = true;
    }
  }

  setProposalNightMode(active) {
    this.proposalNightTarget = active ? 1 : 0;
  }

  setCelebrationLighting(active) {
    this.celebrationActive = Boolean(active);
  }

  unlockSanctuary() {
    this.barrierCollider.active = false;
    if (this.sanctuaryBarrier) {
      this.sanctuaryBarrier.visible = false;
    }
  }

  resolveMovement(x, z, radius = 0.42) {
    let rx = Math.max(this.bounds.minX + radius, Math.min(this.bounds.maxX - radius, x));
    let rz = Math.max(this.bounds.minZ + radius, Math.min(this.bounds.maxZ - radius, z));

    for (const c of this.colliders) {
      if (c.active === false) continue;
      if (c.type === "circle") {
        const dx = rx - c.x;
        const dz = rz - c.z;
        const minD = c.r + radius;
        const distSq = dx * dx + dz * dz;
        if (distSq < minD * minD && distSq > 1e-6) {
          const dist = Math.sqrt(distSq);
          const push = (minD - dist) / dist;
          rx += dx * push;
          rz += dz * push;
        }
      } else if (c.type === "aabb") {
        const closestX = Math.max(c.minX, Math.min(c.maxX, rx));
        const closestZ = Math.max(c.minZ, Math.min(c.maxZ, rz));
        const dx = rx - closestX;
        const dz = rz - closestZ;
        const distSq = dx * dx + dz * dz;
        if (distSq < radius * radius) {
          if (distSq > 1e-6) {
            const dist = Math.sqrt(distSq);
            const push = (radius - dist) / dist;
            rx += dx * push;
            rz += dz * push;
          } else {
            rz = c.maxZ + radius;
          }
        }
      }
    }

    return { x: rx, z: rz };
  }

  resolveCameraPosition(targetVec, desiredVec, margin = 0.35) {
    this._camDir.subVectors(desiredVec, targetVec);
    const totalLen = this._camDir.length();
    if (totalLen < 0.05) return this._camOut.copy(desiredVec);

    const steps = 10;
    let safeT = 1;

    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const px = targetVec.x + this._camDir.x * t;
      const py = targetVec.y + this._camDir.y * t;
      const pz = targetVec.z + this._camDir.z * t;

      if (
        px < -9.1 + margin ||
        px > 9.1 - margin ||
        pz < -42.8 + margin ||
        pz > 15.1 - margin ||
        py > 7.4 ||
        py < 0.75
      ) {
        safeT = Math.max(0.25, (i - 1) / steps);
        break;
      }

      let hitPillar = false;
      for (const c of this.colliders) {
        if (c.type === "circle" && c.r >= 0.5) {
          const dx = px - c.x;
          const dz = pz - c.z;
          if (dx * dx + dz * dz < (c.r + margin) * (c.r + margin)) {
            hitPillar = true;
            break;
          }
        }
      }
      if (hitPillar) {
        safeT = Math.max(0.28, (i - 1) / steps);
        break;
      }
    }

    return this._camOut.copy(targetVec).addScaledVector(this._camDir, safeT);
  }

  update(timeSec, cameraZ = 0, dt = 0.016) {
    const fadeRate = this.proposalNightTarget > this.proposalDimFactor ? 0.9 : 1.5;
    this.proposalDimFactor +=
      (this.proposalNightTarget - this.proposalDimFactor) * Math.min(1, fadeRate * dt);
    const p = this.proposalDimFactor;
    const hRaw = Math.max(0, Math.min(1, p / 0.58));
    const dim = hRaw * hRaw * (3 - 2 * hRaw);
    const sRaw = Math.max(0, Math.min(1, (p - 0.34) / 0.66));
    const stageOn = sRaw * sRaw * (3 - 2 * sRaw);
    const boost = this.celebrationActive ? 1 : 0;

    if (this.scene?.background?.isColor) {
      this.scene.background.copy(this._dayBgColor).lerp(this._nightBgColor, dim);
    }
    if (this.scene?.fog?.color?.isColor) {
      this.scene.fog.color.copy(this._dayBgColor).lerp(this._nightBgColor, dim);
    }

    if (this.hemiLight) {
      this.hemiLight.color.copy(this._dayHemiSky).lerp(this._nightHemiSky, dim);
      this.hemiLight.groundColor.copy(this._dayHemiGround).lerp(this._nightHemiGround, dim);
      this.hemiLight.intensity = 1.12 * (1 - dim * 0.89) + boost * 0.28;
    }
    if (this.sunLight) {
      this.sunLight.intensity = 1.42 * (1 - dim * 0.96) + boost * 0.28;
    }
    if (this.fillLight) {
      this.fillLight.intensity = 0.48 * (1 - dim * 0.88) + boost * 0.25;
    }
    if (this.entranceLight) {
      this.entranceLight.intensity = 1.55 * (1 - dim * 0.95);
    }
    if (this.windowMat) {
      this.windowMat.color.copy(this._dayWindowColor).lerp(this._nightWindowColor, dim);
      this.windowMat.opacity = 0.9 - dim * 0.72;
    }
    if (this.skylightMat) {
      this.skylightMat.color.copy(this._daySkylightColor).lerp(this._nightSkylightColor, dim);
      this.skylightMat.opacity = 0.62 - dim * 0.52;
    }
    if (this.sunbeamMat) {
      this.sunbeamMat.opacity = 0.09 * (1 - dim);
    }
    for (const mat of this.sconceMaterials) {
      mat.emissiveIntensity = 0.72 * (1 - dim * 0.82) + boost * 0.55;
    }

    for (const zl of this.zoneLights) {
      const shimmer = Math.sin(timeSec * 1.3 + zl.phase) * 0.14;
      zl.light.intensity = (zl.base + shimmer) * (1 - dim * 0.97) + boost * 0.22;
    }

    if (this.sanctuaryLight) {
      this.sanctuaryLight.intensity = 2.75 * (1 - dim * 0.45) + stageOn * 3.05 + boost * 2.1;
    }
    if (this.sanctuaryPinkLight) {
      this.sanctuaryPinkLight.intensity = 1.45 * (1 - dim * 0.4) + stageOn * 1.7 + boost * 1.25;
    }
    if (this.sanctuaryFloorGlow) {
      this.sanctuaryFloorGlow.intensity = 0.25 * (1 - dim * 0.5) + stageOn * 2.25 + boost * 0.85;
    }
    for (const s of this.proposalStageSpots) {
      s.light.intensity = s.targetIntensity * (stageOn + boost * 0.22);
    }
    if (this.portraitArtwork?.spotlight) {
      this.portraitArtwork.spotlight.intensity = 2.4 * (1 - dim * 0.28) + stageOn * 0.65;
    }

    for (const f of this.fairyLights) {
      if (Math.abs(f.mesh.position.z - cameraZ) > 28) continue;
      const s = 0.85 + 0.25 * Math.sin(timeSec * 3.2 + f.phase);
      f.mesh.scale.setScalar(s);
    }

    for (const pb of this.proposalStageBulbs) {
      const twinkle = 0.85 + 0.35 * Math.sin(timeSec * 3.8 + pb.phase);
      const activeBoost = pb.baseScale + stageOn * 0.54 + boost * 0.25;
      pb.mesh.scale.setScalar(twinkle * activeBoost);
    }
  }
}
