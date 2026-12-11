import * as THREE from "three";
import { Reflector } from "three/addons/objects/Reflector.js";
import { QUALITY_PRESETS } from "./qualityProfile.js";

function createBlackGraniteTexture(size = 512) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const scale = size / 512;

  // Deep luxury obsidian-black granite base
  ctx.fillStyle = "#090c11";
  ctx.fillRect(0, 0, size, size);

  // Subtle grey quartz & warm golden mica speckles
  const speckCount = Math.round(950 * scale);
  for (let i = 0; i < speckCount; i += 1) {
    const sx = Math.random() * size;
    const sy = Math.random() * size;
    const sr = Math.max(1, (0.8 + Math.random() * 2.1) * scale);
    const pick = i % 11;
    if (pick === 0 || pick === 1) {
      ctx.fillStyle = `rgba(218, 178, 74, ${(0.09 + Math.random() * 0.16).toFixed(2)})`;
    } else if (pick < 6) {
      ctx.fillStyle = `rgba(175, 186, 198, ${(0.07 + Math.random() * 0.12).toFixed(2)})`;
    } else {
      ctx.fillStyle = `rgba(45, 52, 62, ${(0.22 + Math.random() * 0.25).toFixed(2)})`;
    }
    ctx.fillRect(sx, sy, sr, sr);
  }

  // Natural grey & subtle golden mineral veins
  ctx.lineCap = "round";
  for (let i = 0; i < 22; i += 1) {
    ctx.beginPath();
    let x = Math.random() * size;
    let y = Math.random() * size;
    ctx.moveTo(x, y);
    for (let s = 0; s < 5; s += 1) {
      x += (Math.random() - 0.35) * 120 * scale;
      y += (Math.random() - 0.35) * 120 * scale;
      ctx.lineTo(x, y);
    }
    ctx.strokeStyle =
      i % 3 === 0 ? "rgba(216, 178, 72, 0.16)" : "rgba(170, 182, 196, 0.11)";
    ctx.lineWidth = (0.65 + Math.random() * 1.65) * scale;
    ctx.stroke();
  }

  // Polished architectural granite slab seams
  ctx.strokeStyle = "rgba(44, 52, 62, 0.58)";
  ctx.lineWidth = Math.max(1, 1.8 * scale);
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

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 18);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class MemoryHall {
  constructor(scene, quality = QUALITY_PRESETS.high, options = {}) {
    this.scene = scene;
    this.quality = quality;
    this.portraitUrl = options.portraitUrl || "./portrait-artwork.jpg";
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
    this._dayBgColor = new THREE.Color(0xeef6f1);
    this._nightBgColor = new THREE.Color(0x101521);
    this._dayHemiSky = new THREE.Color(0xfffdf9);
    this._nightHemiSky = new THREE.Color(0x2e3750);
    this._dayHemiGround = new THREE.Color(0xf3e8ee);
    this._nightHemiGround = new THREE.Color(0x141824);
    this._dayWindowColor = new THREE.Color(0xf9fbfa);
    this._nightWindowColor = new THREE.Color(0x182336);
    this._daySkylightColor = new THREE.Color(0xfdf8f5);
    this._nightSkylightColor = new THREE.Color(0x121928);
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
    // Natural white sunlight + soft botanical ambient bounce
    this.hemiLight = new THREE.HemisphereLight(0xfffdf9, 0xf3e8ee, 1.05);
    this.group.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff6e3, 1.38);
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

    this.fillLight = new THREE.DirectionalLight(0xe5d4ff, 0.42);
    this.fillLight.position.set(-14, 10, -18);
    this.group.add(this.fillLight);

    // Distinct colourful lighting zones scaled to device capability
    const zoneLightSpecs = [
      { z: 7.5, color: 0xffdf9e, base: 1.25 },
      { z: -8.5, color: 0xdcc8ff, base: 1.18 },
      { z: -24.5, color: 0xffd1c4, base: 1.2 },
      { z: -0.5, color: 0xffc7da, base: 1.18 },
      { z: -16.5, color: 0xffe8a3, base: 1.15 },
    ];

    const maxLights = Math.min(zoneLightSpecs.length, this.quality.maxZoneLights ?? 5);
    for (let i = 0; i < maxLights; i += 1) {
      const spec = zoneLightSpecs[i];
      const light = new THREE.PointLight(spec.color, spec.base, 19, 1.5);
      light.position.set(0, 5.2, spec.z);
      this.group.add(light);
      this.zoneLights.push({ light, base: spec.base, phase: spec.z * 0.4 });
    }
  }

  buildFloorAndWalls() {
    const usePlanarReflection = this.quality.tier !== "low";
    const graniteTex = createBlackGraniteTexture(this.quality.marbleTexSize);

    if (usePlanarReflection) {
      const refSize = this.quality.tier === "high" ? 512 : 320;
      this.floorReflector = new Reflector(new THREE.PlaneGeometry(20, 69), {
        clipBias: 0.003,
        textureWidth: refSize,
        textureHeight: refSize,
        color: 0x484f58,
      });
      this.floorReflector.rotation.x = -Math.PI * 0.5;
      this.floorReflector.position.set(0, -0.002, -9.8);
      this.group.add(this.floorReflector);
    }

    const graniteMat = new THREE.MeshStandardMaterial({
      map: graniteTex,
      roughness: usePlanarReflection ? 0.07 : 0.11,
      metalness: usePlanarReflection ? 0.22 : 0.28,
      transparent: usePlanarReflection,
      opacity: usePlanarReflection ? 0.72 : 1.0,
      envMapIntensity: 1.45,
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(20, 60), graniteMat);
    floor.rotation.x = -Math.PI * 0.5;
    floor.position.set(0, 0.001, -14);
    floor.receiveShadow = true;
    this.group.add(floor);

    // Cream velvet aisle runner with emerald & golden double border (revealing wide polished black granite lanes)
    const runner = new THREE.Mesh(
      new THREE.PlaneGeometry(2.55, 44),
      new THREE.MeshStandardMaterial({ color: 0xf7f2e8, roughness: 0.85 })
    );
    runner.rotation.x = -Math.PI * 0.5;
    runner.position.set(0, 0.006, -9);
    runner.receiveShadow = true;
    this.group.add(runner);

    for (const side of [-1, 1]) {
      const emeraldTrim = new THREE.Mesh(
        new THREE.PlaneGeometry(0.13, 44),
        new THREE.MeshStandardMaterial({ color: 0x0b7a53, roughness: 0.5 })
      );
      emeraldTrim.rotation.x = -Math.PI * 0.5;
      emeraldTrim.position.set(side * 1.24, 0.008, -9);
      this.group.add(emeraldTrim);

      const goldTrim = new THREE.Mesh(
        new THREE.PlaneGeometry(0.055, 44),
        new THREE.MeshStandardMaterial({ color: 0xd9b54a, metalness: 0.78, roughness: 0.22 })
      );
      goldTrim.rotation.x = -Math.PI * 0.5;
      goldTrim.position.set(side * 1.13, 0.009, -9);
      this.group.add(goldTrim);
    }

    const wallMat = new THREE.MeshStandardMaterial({ color: 0xfbf7f2, roughness: 0.76 });
    const wainscotMat = new THREE.MeshStandardMaterial({ color: 0x094732, roughness: 0.5 });
    const wainscotGoldMat = new THREE.MeshStandardMaterial({
      color: 0xd4af37,
      metalness: 0.72,
      roughness: 0.25,
    });

    for (const side of [-1, 1]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(0.4, 8.2, 60), wallMat);
      wall.position.set(side * 9.7, 4.1, -14);
      wall.receiveShadow = true;
      this.group.add(wall);

      const wainscot = new THREE.Mesh(new THREE.BoxGeometry(0.44, 1.05, 60), wainscotMat);
      wainscot.position.set(side * 9.68, 0.525, -14);
      wainscot.receiveShadow = true;
      this.group.add(wainscot);

      const chairRail = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.08, 60), wainscotGoldMat);
      chairRail.position.set(side * 9.67, 1.08, -14);
      this.group.add(chairRail);
    }

    // Grand Entrance Doorway Wall at z = 15.8 (4.4m center opening for GrandEntranceDoor)
    for (const side of [-1, 1]) {
      const wing = new THREE.Mesh(new THREE.BoxGeometry(7.8, 8.2, 0.4), wallMat);
      wing.position.set(side * 6.1, 4.1, 15.8);
      wing.receiveShadow = true;
      this.group.add(wing);

      const wingWainscot = new THREE.Mesh(new THREE.BoxGeometry(7.8, 1.05, 0.44), wainscotMat);
      wingWainscot.position.set(side * 6.1, 0.525, 15.8);
      this.group.add(wingWainscot);

      const wingRail = new THREE.Mesh(new THREE.BoxGeometry(7.8, 0.08, 0.46), wainscotGoldMat);
      wingRail.position.set(side * 6.1, 1.08, 15.8);
      this.group.add(wingRail);
    }

    const lintelWall = new THREE.Mesh(new THREE.BoxGeometry(4.4, 3.7, 0.4), wallMat);
    lintelWall.position.set(0, 6.35, 15.8);
    this.group.add(lintelWall);

    // Exterior Polished Black Granite Entrance Foyer Landing (z = 15.8 .. 24.5)
    const foyerFloor = new THREE.Mesh(new THREE.PlaneGeometry(18, 9.5), graniteMat);
    foyerFloor.rotation.x = -Math.PI * 0.5;
    foyerFloor.position.set(0, 0.001, 20.55);
    foyerFloor.receiveShadow = true;
    this.group.add(foyerFloor);

    const foyerRunner = new THREE.Mesh(
      new THREE.PlaneGeometry(2.55, 8.5),
      new THREE.MeshStandardMaterial({ color: 0xf7f2e8, roughness: 0.85 })
    );
    foyerRunner.rotation.x = -Math.PI * 0.5;
    foyerRunner.position.set(0, 0.006, 20.05);
    foyerRunner.receiveShadow = true;
    this.group.add(foyerRunner);

    for (const side of [-1, 1]) {
      const foyerEmerald = new THREE.Mesh(
        new THREE.PlaneGeometry(0.13, 8.5),
        new THREE.MeshStandardMaterial({ color: 0x0b7a53, roughness: 0.5 })
      );
      foyerEmerald.rotation.x = -Math.PI * 0.5;
      foyerEmerald.position.set(side * 1.24, 0.008, 20.05);
      this.group.add(foyerEmerald);

      const foyerGold = new THREE.Mesh(
        new THREE.PlaneGeometry(0.055, 8.5),
        new THREE.MeshStandardMaterial({ color: 0xd9b54a, metalness: 0.78, roughness: 0.22 })
      );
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

    // Coffered ceiling beams with golden & emerald trim + sunlit skylights
    const beamMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55 });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0xd4af37,
      metalness: 0.72,
      roughness: 0.25,
    });
    this.skylightMat = new THREE.MeshBasicMaterial({
      color: 0xfdf8f5,
      transparent: true,
      opacity: 0.58,
    });

    for (let z = 12; z >= -40; z -= 8) {
      const beam = new THREE.Mesh(new THREE.BoxGeometry(19.4, 0.45, 0.62), beamMat);
      beam.position.set(0, 8.0, z);
      this.group.add(beam);

      const beamTrim = new THREE.Mesh(new THREE.BoxGeometry(19.2, 0.08, 0.68), trimMat);
      beamTrim.position.set(0, 7.76, z);
      this.group.add(beamTrim);

      if (z > -38) {
        const skylight = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 5.2), this.skylightMat);
        skylight.rotation.x = Math.PI * 0.5;
        skylight.position.set(0, 8.15, z - 4);
        this.group.add(skylight);
      }
    }
  }

  buildWindowsAndSunbeams() {
    this.windowMat = new THREE.MeshBasicMaterial({
      color: 0xf9fbfa,
      transparent: true,
      opacity: 0.9,
    });
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0xd4af37,
      metalness: 0.68,
      roughness: 0.28,
    });
    this.sunbeamMat = new THREE.MeshBasicMaterial({
      color: 0xfff5e6,
      transparent: true,
      opacity: 0.095,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const bulbMatGold = new THREE.MeshBasicMaterial({ color: 0xffe49e });
    const bulbMatPink = new THREE.MeshBasicMaterial({ color: 0xffd1e3 });

    const windowZs = [11, 3, -5, -13, -21, -29];
    for (const z of windowZs) {
      for (const side of [-1, 1]) {
        const pane = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.3), this.windowMat);
        pane.position.set(side * 9.48, 5.75, z);
        pane.rotation.y = side === -1 ? Math.PI * 0.5 : -Math.PI * 0.5;
        this.group.add(pane);

        const border = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.45, 3.55), frameMat);
        border.position.set(side * 9.49, 5.75, z);
        this.group.add(border);

        for (let f = -2; f <= 2; f += 1) {
          const fz = z + f * 0.65;
          const sag = Math.cos((f / 2) * (Math.PI * 0.45)) * 0.18;
          const bulb = new THREE.Mesh(
            new THREE.SphereGeometry(0.042, 6, 6),
            f % 2 === 0 ? bulbMatGold : bulbMatPink
          );
          bulb.position.set(side * 9.35, 6.85 - sag, fz);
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
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0xfdfbf7, roughness: 0.34, metalness: 0.04 });
    const emeraldMat = new THREE.MeshStandardMaterial({ color: 0x0b7a53, roughness: 0.36, metalness: 0.1 });
    const velvetMat = new THREE.MeshStandardMaterial({ color: 0x08573b, roughness: 0.78, metalness: 0.04 });
    const darkGraniteAccentMat = new THREE.MeshStandardMaterial({
      color: 0x11151b,
      roughness: 0.14,
      metalness: 0.32,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xd9b54a,
      metalness: 0.82,
      roughness: 0.18,
    });
    const sconceMat = new THREE.MeshStandardMaterial({
      color: 0xfff8ef,
      emissive: 0xffdfba,
      emissiveIntensity: 0.68,
      roughness: 0.2,
    });
    this.sconceMaterials.push(sconceMat);

    const pillarZs = [11.5, 3, -5, -13, -21, -29];
    for (const z of pillarZs) {
      for (const side of [-1, 1]) {
        const px = side * 6.85;

        const col = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 7.9, 16), pillarMat);
        col.position.set(px, 3.95, z);
        col.castShadow = true;
        col.receiveShadow = true;
        this.group.add(col);

        // Four subtle golden architectural flutes up the column shaft
        for (let f = 0; f < 4; f += 1) {
          const fa = (f / 4) * Math.PI * 2 + Math.PI * 0.25;
          const flute = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.018, 5.95, 6), goldMat);
          flute.position.set(px + Math.cos(fa) * 0.256, 4.35, z + Math.sin(fa) * 0.256);
          this.group.add(flute);
        }

        const granitePlinth = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.12, 0.84), darkGraniteAccentMat);
        granitePlinth.position.set(px, 0.06, z);
        this.group.add(granitePlinth);

        const base = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.3, 0.75), emeraldMat);
        base.position.set(px, 0.27, z);
        this.group.add(base);

        const baseGold = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.075, 0.8), goldMat);
        baseGold.position.set(px, 0.45, z);
        this.group.add(baseGold);

        const waistRing = new THREE.Mesh(new THREE.TorusGeometry(0.275, 0.032, 8, 20), goldMat);
        waistRing.rotation.x = Math.PI * 0.5;
        waistRing.position.set(px, 1.35, z);
        this.group.add(waistRing);

        const capital = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.25, 0.3, 16), pillarMat);
        capital.position.set(px, 7.62, z);
        this.group.add(capital);

        const capGoldRing = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.028, 8, 18), goldMat);
        capGoldRing.rotation.x = Math.PI * 0.5;
        capGoldRing.position.set(px, 7.45, z);
        this.group.add(capGoldRing);

        this.colliders.push({ type: "circle", x: px, z, r: 0.56 });

        // Upgraded golden wall lanterns with glass shade
        const sconceBody = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.05, 0.44, 12), sconceMat);
        sconceBody.position.set(side * 9.35, 2.58, z);
        this.group.add(sconceBody);

        const sconceCap = new THREE.Mesh(new THREE.ConeGeometry(0.095, 0.08, 10), goldMat);
        sconceCap.position.set(side * 9.35, 2.84, z);
        this.group.add(sconceCap);

        const sconceBracket = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.09, 0.14), goldMat);
        sconceBracket.position.set(side * 9.43, 2.34, z);
        this.group.add(sconceBracket);
      }
    }

    // Luxury emerald-velvet & gold museum gallery benches placed cleanly beside pillar bays (walking path stays wide open)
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

    const blackGraniteDaisMat = new THREE.MeshStandardMaterial({
      color: 0x0e1218,
      roughness: 0.1,
      metalness: 0.3,
    });
    const daisBaseStep = new THREE.Mesh(
      new THREE.CylinderGeometry(4.95, 5.15, 0.08, 40),
      blackGraniteDaisMat
    );
    daisBaseStep.position.set(0, 0.04, sanctuaryZ);
    daisBaseStep.receiveShadow = true;
    this.group.add(daisBaseStep);

    const daisMat = new THREE.MeshStandardMaterial({ color: 0xfefcf8, roughness: 0.18, metalness: 0.06 });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xd9b54a,
      metalness: 0.82,
      roughness: 0.18,
    });

    const dais = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 4.65, 0.16, 40), daisMat);
    dais.position.set(0, 0.1, sanctuaryZ);
    dais.receiveShadow = true;
    this.group.add(dais);

    const daisGoldRing = new THREE.Mesh(new THREE.TorusGeometry(4.42, 0.065, 10, 48), goldMat);
    daisGoldRing.rotation.x = Math.PI * 0.5;
    daisGoldRing.position.set(0, 0.185, sanctuaryZ);
    this.group.add(daisGoldRing);

    // Golden-trimmed grand floral arch structure
    const archMat = new THREE.MeshStandardMaterial({ color: 0xfaf8f3, roughness: 0.36 });
    const arch = new THREE.Mesh(new THREE.TorusGeometry(3.2, 0.14, 14, 38, Math.PI), archMat);
    arch.position.set(0, 2.25, sanctuaryZ - 3.6);
    arch.castShadow = true;
    this.group.add(arch);

    const innerGoldArch = new THREE.Mesh(new THREE.TorusGeometry(2.96, 0.04, 10, 36, Math.PI), goldMat);
    innerGoldArch.position.set(0, 2.25, sanctuaryZ - 3.52);
    this.group.add(innerGoldArch);

    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.17, 2.35, 14), archMat);
      post.position.set(side * 3.2, 1.175, sanctuaryZ - 3.6);
      post.castShadow = true;
      this.group.add(post);

      const postCap = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.16, 0.12, 14), goldMat);
      postCap.position.set(side * 3.2, 2.28, sanctuaryZ - 3.6);
      this.group.add(postCap);

      // Colliders for flanking sanctuary urns (placed by FloralDecor)
      this.colliders.push({ type: "circle", x: side * 4.65, z: sanctuaryZ + 2.8, r: 0.52 });
    }

    // Warm golden, blush pink & warm white fairy lights along Proposal Sanctuary
    const bulbMats = [
      new THREE.MeshBasicMaterial({ color: 0xffe49e }),
      new THREE.MeshBasicMaterial({ color: 0xffc2da }),
      new THREE.MeshBasicMaterial({ color: 0xfff6e0 }),
    ];

    for (let i = 0; i <= 24; i += 1) {
      const angle = (i / 24) * Math.PI;
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.072, 8, 8), bulbMats[i % 3]);
      bulb.position.set(Math.cos(angle) * 3.22, 2.25 + Math.sin(angle) * 3.22, sanctuaryZ - 3.34);
      this.group.add(bulb);
      this.fairyLights.push({ mesh: bulb, phase: i * 0.45 });
      this.proposalStageBulbs.push({ mesh: bulb, phase: i * 0.45, baseScale: 0.72 });
    }

    // Circular stage dais rim fairy light ring (casts golden & pink glow right onto polished black granite floor)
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

    // Romantic multi-tone Proposal Sanctuary lighting (warm gold + soft rose pink + soft spotlight)
    this.sanctuaryLight = new THREE.PointLight(0xffdc9e, 2.6, 13.5, 1.55);
    this.sanctuaryLight.position.set(0, 4.9, sanctuaryZ);
    this.group.add(this.sanctuaryLight);

    this.sanctuaryPinkLight = new THREE.PointLight(0xffa4cb, 1.4, 12.5, 1.6);
    this.sanctuaryPinkLight.position.set(0, 3.4, sanctuaryZ - 2.6);
    this.group.add(this.sanctuaryPinkLight);

    // Subtle warm golden light skimming the black granite floor around the dais
    this.sanctuaryFloorGlow = new THREE.PointLight(0xffcb78, 0.2, 11.5, 1.6);
    this.sanctuaryFloorGlow.position.set(0, 1.2, sanctuaryZ + 4.1);
    this.group.add(this.sanctuaryFloorGlow);

    // Soft golden & rose stage spotlights focused tightly on the couple and dais (no shadow cost for smooth mobile FPS)
    const spotMain = new THREE.SpotLight(0xffde9c, 0, 22, Math.PI * 0.21, 0.82, 1.35);
    spotMain.position.set(0, 6.8, sanctuaryZ + 2.2);
    spotMain.target.position.set(0, 0.4, sanctuaryZ - 0.3);
    this.group.add(spotMain, spotMain.target);

    const spotRim = new THREE.SpotLight(0xffadd0, 0, 19, Math.PI * 0.28, 0.85, 1.4);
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

    this.buildPortraitArtworkStand(sanctuaryZ);
  }

  buildPortraitArtworkStand(sanctuaryZ) {
    // Luxury art display easel beside the proposal dais, clear of central promenade (-3.5..+3.5) and facing visitor & proposal camera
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

    // Front A-frame easel legs angled softly back + brass ferrules casting shadows onto dais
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

    // Center mast + rear hinged support leg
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

    // Tilted painting frame assembly resting cleanly on carved picture ledge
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

    // Framed portrait centered above picture ledge (exact 280:472 ratio -> 0.736m x 1.24m)
    const artW = 0.736;
    const artH = 1.24;
    const frameGroup = new THREE.Group();
    frameGroup.position.set(0, 0.84, 0.06);
    tiltPivot.add(frameGroup);

    // Backing board + outer sculpted deep golden frame (0.095m thickness for realistic depth & shadow)
    const backingBoard = new THREE.Mesh(
      new THREE.BoxGeometry(1.04, 1.54, 0.045),
      standWoodMat
    );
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

    // Archival ivory inner border matte + inner stepped gold fillet lip
    const ivoryMatte = new THREE.Mesh(new THREE.BoxGeometry(0.955, 1.455, 0.04), ivoryMatteMat);
    ivoryMatte.position.z = 0.028;
    ivoryMatte.receiveShadow = true;
    frameGroup.add(ivoryMatte);

    const innerLip = new THREE.Mesh(new THREE.BoxGeometry(artW + 0.04, artH + 0.04, 0.046), brassMat);
    innerLip.position.z = 0.032;
    frameGroup.add(innerLip);

    // Personal uploaded portrait painting plane (unmodified aspect ratio, zero overlaid text)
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

    // Subtle brass clip-on gallery picture lamp + warm spotlight illuminating the portrait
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
    // Two-phase cinematic transition: smoothly dim hall lights first, then turn on stage lights
    const fadeRate = this.proposalNightTarget > this.proposalDimFactor ? 0.9 : 1.5;
    this.proposalDimFactor +=
      (this.proposalNightTarget - this.proposalDimFactor) * Math.min(1, fadeRate * dt);
    const p = this.proposalDimFactor;
    const hRaw = Math.max(0, Math.min(1, p / 0.58));
    const dim = hRaw * hRaw * (3 - 2 * hRaw);
    const sRaw = Math.max(0, Math.min(1, (p - 0.34) / 0.66));
    const stageOn = sRaw * sRaw * (3 - 2 * sRaw);
    const boost = this.celebrationActive ? 1 : 0;

    // Fade scene sky & fog smoothly into soft twilight (not total pure black)
    if (this.scene?.background?.isColor) {
      this.scene.background.copy(this._dayBgColor).lerp(this._nightBgColor, dim);
    }
    if (this.scene?.fog?.color?.isColor) {
      this.scene.fog.color.copy(this._dayBgColor).lerp(this._nightBgColor, dim);
    }

    if (this.hemiLight) {
      this.hemiLight.color.copy(this._dayHemiSky).lerp(this._nightHemiSky, dim);
      this.hemiLight.groundColor.copy(this._dayHemiGround).lerp(this._nightHemiGround, dim);
      this.hemiLight.intensity = 1.05 * (1 - dim * 0.89) + boost * 0.28;
    }
    if (this.sunLight) {
      this.sunLight.intensity = 1.38 * (1 - dim * 0.96) + boost * 0.28;
    }
    if (this.fillLight) {
      this.fillLight.intensity = 0.42 * (1 - dim * 0.88) + boost * 0.25;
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
      this.skylightMat.opacity = 0.58 - dim * 0.5;
    }
    if (this.sunbeamMat) {
      this.sunbeamMat.opacity = 0.095 * (1 - dim);
    }
    for (const mat of this.sconceMaterials) {
      mat.emissiveIntensity = 0.68 * (1 - dim * 0.82) + boost * 0.55;
    }

    for (const zl of this.zoneLights) {
      const shimmer = Math.sin(timeSec * 1.3 + zl.phase) * 0.14;
      zl.light.intensity = (zl.base + shimmer) * (1 - dim * 0.97) + boost * 0.22;
    }

    // Proposal stage special warm golden & pink spotlighting turns ON after hall dims
    if (this.sanctuaryLight) {
      this.sanctuaryLight.intensity = 2.6 * (1 - dim * 0.45) + stageOn * 3.05 + boost * 2.1;
    }
    if (this.sanctuaryPinkLight) {
      this.sanctuaryPinkLight.intensity = 1.4 * (1 - dim * 0.4) + stageOn * 1.7 + boost * 1.25;
    }
    if (this.sanctuaryFloorGlow) {
      this.sanctuaryFloorGlow.intensity = 0.2 * (1 - dim * 0.5) + stageOn * 2.25 + boost * 0.85;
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
