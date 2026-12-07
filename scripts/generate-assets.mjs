/**
 * Generates optimized stylized GLB 3D character models (boy.glb, girl.glb, gift-box.glb)
 * with embedded Idle, Walk, and Kneel animation clips, plus replaceable placeholder PNG photos.
 */
import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// Minimal Node polyfill for Three.js GLTFExporter binary output
if (typeof globalThis.FileReader === "undefined") {
  globalThis.FileReader = class NodeFileReader {
    readAsArrayBuffer(blob) {
      blob.arrayBuffer().then((buf) => {
        this.result = buf;
        this.onloadend?.();
        this.onload?.({ target: this });
      });
    }
    readAsDataURL(blob) {
      blob.arrayBuffer().then((buf) => {
        const b64 = Buffer.from(buf).toString("base64");
        this.result = `data:${blob.type || "application/octet-stream"};base64,${b64}`;
        this.onloadend?.();
        this.onload?.({ target: this });
      });
    }
  };
}

function makeMat(color, roughness = 0.52, metalness = 0.04) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function createCuteFaceAndHead(options) {
  const { skinColor, hairColor, isGirl } = options;
  const headGroup = new THREE.Group();
  headGroup.name = "Head";

  const skinMat = makeMat(skinColor, 0.58, 0.02);
  const hairMat = makeMat(hairColor, 0.55, 0.06);
  const eyeMat = makeMat(0x18181b, 0.2, 0.1);
  const eyeHighlightMat = makeMat(0xffffff, 0.1, 0.0);
  const blushMat = makeMat(0xf4a89f, 0.7, 0.0);
  const emeraldMat = makeMat(0x10b981, 0.35, 0.12);
  const creamMat = makeMat(0xfaf8f3, 0.45, 0.05);

  // Rounded Chibi Head
  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.24, 18, 14), skinMat);
  cranium.scale.set(1.03, 0.98, 1.0);
  cranium.position.y = 0.21;
  cranium.castShadow = true;
  headGroup.add(cranium);

  // Cute Ears
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), skinMat);
    ear.position.set(side * 0.23, 0.2, 0.0);
    headGroup.add(ear);
  }

  // Expressive Eyes + White Sparkle
  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 8), eyeMat);
    eye.scale.set(0.95, 1.18, 0.7);
    eye.position.set(side * 0.088, 0.21, 0.208);
    headGroup.add(eye);

    const glint = new THREE.Mesh(new THREE.SphereGeometry(0.011, 6, 6), eyeHighlightMat);
    glint.position.set(side * 0.088 + 0.01, 0.224, 0.23);
    headGroup.add(glint);

    // Soft Rosy Cheeks
    const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 6), blushMat);
    cheek.scale.set(1.2, 0.7, 0.45);
    cheek.position.set(side * 0.135, 0.155, 0.19);
    headGroup.add(cheek);
  }

  // Gentle Smile
  const smileGeo = new THREE.TorusGeometry(0.032, 0.007, 6, 12, Math.PI * 0.8);
  const smile = new THREE.Mesh(smileGeo, makeMat(0x8c4a47, 0.5, 0.0));
  smile.rotation.x = Math.PI * 0.1;
  smile.rotation.z = Math.PI * 1.1;
  smile.position.set(0, 0.155, 0.225);
  headGroup.add(smile);

  // Hair Cap
  const hairCap = new THREE.Mesh(
    new THREE.SphereGeometry(0.252, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.62),
    hairMat
  );
  hairCap.position.y = 0.225;
  hairCap.rotation.x = -0.22;
  hairCap.castShadow = true;
  headGroup.add(hairCap);

  if (isGirl) {
    // Flowing back hair + soft side locks + emerald-cream headband & bow
    const backHair = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.25, 0.34, 14), hairMat);
    backHair.position.set(0, 0.09, -0.055);
    backHair.castShadow = true;
    headGroup.add(backHair);

    for (const side of [-1, 1]) {
      const sideLock = new THREE.Mesh(new THREE.CapsuleGeometry(0.062, 0.18, 6, 8), hairMat);
      sideLock.position.set(side * 0.185, 0.1, 0.075);
      sideLock.rotation.z = side * 0.12;
      sideLock.castShadow = true;
      headGroup.add(sideLock);
    }

    // Sweet parted bangs
    for (const side of [-1, 1]) {
      const bang = new THREE.Mesh(new THREE.SphereGeometry(0.095, 10, 8), hairMat);
      bang.scale.set(1.15, 0.65, 0.65);
      bang.position.set(side * 0.09, 0.35, 0.175);
      bang.rotation.z = -side * 0.26;
      headGroup.add(bang);
    }

    // Emerald Ribbon Headband & Cute Bow
    const headband = new THREE.Mesh(
      new THREE.TorusGeometry(0.245, 0.018, 8, 20, Math.PI * 1.1),
      emeraldMat
    );
    headband.rotation.y = Math.PI * 0.5;
    headband.rotation.x = -0.25;
    headband.position.set(0, 0.245, 0.01);
    headGroup.add(headband);

    const bowGroup = new THREE.Group();
    bowGroup.position.set(0.14, 0.43, 0.04);
    bowGroup.rotation.z = -0.35;
    for (const side of [-1, 1]) {
      const wing = new THREE.Mesh(new THREE.ConeGeometry(0.042, 0.08, 8), emeraldMat);
      wing.rotation.z = side * Math.PI * 0.48;
      wing.position.x = side * 0.04;
      bowGroup.add(wing);
    }
    const knot = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 8), creamMat);
    bowGroup.add(knot);
    headGroup.add(bowGroup);
  } else {
    // Neat tousled boy hair tufts + back fullness
    const backHair = new THREE.Mesh(new THREE.SphereGeometry(0.242, 14, 12), hairMat);
    backHair.position.set(0, 0.22, -0.045);
    backHair.scale.set(0.98, 0.96, 0.95);
    backHair.castShadow = true;
    headGroup.add(backHair);

    const tuftOffsets = [
      [-0.08, 0.38, 0.15, 0.2],
      [0.02, 0.4, 0.16, -0.1],
      [0.11, 0.36, 0.14, -0.3],
    ];
    for (const [x, y, z, rz] of tuftOffsets) {
      const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.12, 8), hairMat);
      tuft.position.set(x, y, z);
      tuft.rotation.x = 0.7;
      tuft.rotation.z = rz;
      headGroup.add(tuft);
    }
  }

  return headGroup;
}

function buildCharacter(isGirl) {
  const root = new THREE.Group();
  root.name = isGirl ? "GirlCharacter" : "BoyCharacter";

  const hips = new THREE.Group();
  hips.name = "Hips";
  hips.position.y = 0.56;
  root.add(hips);

  const skinColor = 0xfce0ce;
  const hairColor = isGirl ? 0x2b1e1a : 0x221b18;
  const whiteMat = makeMat(0xfaf8f3, 0.48, 0.04);
  const pureWhiteMat = makeMat(0xffffff, 0.42, 0.05);
  const emeraldMat = makeMat(0x0b7a53, 0.42, 0.08);
  const brightEmeraldMat = makeMat(0x10b981, 0.38, 0.1);
  const darkEmeraldMat = makeMat(0x06452e, 0.5, 0.06);
  const skinMat = makeMat(skinColor, 0.58, 0.02);

  // Torso pivot
  const torso = new THREE.Group();
  torso.name = "Torso";
  torso.position.y = 0.04;
  hips.add(torso);

  if (isGirl) {
    // Elegant white blouse top + emerald belted pleated skirt
    const bodice = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.145, 0.28, 14), pureWhiteMat);
    bodice.position.y = 0.16;
    bodice.castShadow = true;
    torso.add(bodice);

    // Emerald cardigan collar/trim
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.02, 8, 16), brightEmeraldMat);
    collar.rotation.x = Math.PI * 0.5;
    collar.position.y = 0.29;
    torso.add(collar);

    // Emerald waist sash
    const sash = new THREE.Mesh(new THREE.CylinderGeometry(0.148, 0.152, 0.045, 14), emeraldMat);
    sash.position.y = 0.03;
    torso.add(sash);

    // Flowing pleated emerald-and-cream skirt
    const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.148, 0.27, 0.28, 16), emeraldMat);
    skirt.position.y = -0.11;
    skirt.castShadow = true;
    torso.add(skirt);

    const skirtHem = new THREE.Mesh(new THREE.TorusGeometry(0.268, 0.012, 6, 18), whiteMat);
    skirtHem.rotation.x = Math.PI * 0.5;
    skirtHem.position.y = -0.245;
    torso.add(skirtHem);
  } else {
    // Crisp white shirt + tailored emerald vest/jacket accent
    const jacket = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.155, 0.34, 14), pureWhiteMat);
    jacket.position.y = 0.17;
    jacket.castShadow = true;
    torso.add(jacket);

    // Emerald vest panel & tie/pocket square
    const vest = new THREE.Mesh(new THREE.CylinderGeometry(0.149, 0.158, 0.22, 14, 1, false, -0.75, 1.5), emeraldMat);
    vest.position.y = 0.14;
    vest.rotation.y = Math.PI * 0.5 - 0.75;
    torso.add(vest);

    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.02, 8, 16), darkEmeraldMat);
    collar.rotation.x = Math.PI * 0.5;
    collar.position.y = 0.33;
    torso.add(collar);

    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.158, 0.158, 0.04, 14), darkEmeraldMat);
    belt.position.y = 0.01;
    torso.add(belt);
  }

  // Head
  const head = createCuteFaceAndHead({ skinColor, hairColor, isGirl });
  head.position.y = 0.35;
  torso.add(head);

  // Arms
  for (const [name, side] of [
    ["LeftArm", -1],
    ["RightArm", 1],
  ]) {
    const armPivot = new THREE.Group();
    armPivot.name = name;
    armPivot.position.set(side * 0.175, 0.28, 0);
    torso.add(armPivot);

    const sleeve = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.045, 0.16, 6, 8),
      pureWhiteMat
    );
    sleeve.position.y = -0.11;
    sleeve.castShadow = true;
    armPivot.add(sleeve);

    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.03, 10), brightEmeraldMat);
    cuff.position.y = -0.19;
    armPivot.add(cuff);

    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.043, 8, 8), skinMat);
    hand.position.y = -0.235;
    armPivot.add(hand);
  }

  // Legs
  for (const [name, side] of [
    ["LeftLeg", -1],
    ["RightLeg", 1],
  ]) {
    const legPivot = new THREE.Group();
    legPivot.name = name;
    legPivot.position.set(side * 0.082, 0.0, 0);
    hips.add(legPivot);

    const legMat = isGirl ? skinMat : darkEmeraldMat;
    const legMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.052, 0.32, 6, 8), legMat);
    legMesh.position.y = -0.22;
    legMesh.castShadow = true;
    legPivot.add(legMesh);

    const shoe = new THREE.Mesh(
      new THREE.BoxGeometry(0.11, 0.08, 0.18),
      isGirl ? emeraldMat : pureWhiteMat
    );
    shoe.position.set(0, -0.46, 0.03);
    shoe.castShadow = true;
    legPivot.add(shoe);

    const shoeTrim = new THREE.Mesh(
      new THREE.BoxGeometry(0.114, 0.022, 0.184),
      isGirl ? pureWhiteMat : brightEmeraldMat
    );
    shoeTrim.position.set(0, -0.49, 0.03);
    legPivot.add(shoeTrim);
  }

  // Build AnimationClips (Idle, Walk, and Kneel for Boy)
  const animations = [];

  // Idle clip (2.4s loop)
  animations.push(
    new THREE.AnimationClip("Idle", 2.4, [
      new THREE.VectorKeyframeTrack("Hips.position", [0, 1.2, 2.4], [0, 0.56, 0, 0, 0.585, 0, 0, 0.56, 0]),
      new THREE.QuaternionKeyframeTrack(
        "Head.quaternion",
        [0, 1.2, 2.4],
        [
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(0.02, 0, 0)).toArray(),
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.03, 0.05, 0)).toArray(),
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(0.02, 0, 0)).toArray(),
        ]
      ),
      new THREE.QuaternionKeyframeTrack(
        "LeftArm.quaternion",
        [0, 1.2, 2.4],
        [
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -0.14)).toArray(),
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(0.04, 0, -0.18)).toArray(),
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -0.14)).toArray(),
        ]
      ),
      new THREE.QuaternionKeyframeTrack(
        "RightArm.quaternion",
        [0, 1.2, 2.4],
        [
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0.14)).toArray(),
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(0.04, 0, 0.18)).toArray(),
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0.14)).toArray(),
        ]
      ),
    ])
  );

  // Walk clip (0.8s loop)
  const qSwingFwd = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.48, 0, 0)).toArray();
  const qSwingBack = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.48, 0, 0)).toArray();
  const qArmFwd = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, 0, -0.12)).toArray();
  const qArmBack = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.4, 0, -0.12)).toArray();
  const qArmRFwd = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, 0, 0.12)).toArray();
  const qArmRBack = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.4, 0, 0.12)).toArray();

  animations.push(
    new THREE.AnimationClip("Walk", 0.8, [
      new THREE.VectorKeyframeTrack(
        "Hips.position",
        [0, 0.2, 0.4, 0.6, 0.8],
        [0, 0.55, 0, 0, 0.6, 0, 0, 0.55, 0, 0, 0.6, 0, 0, 0.55, 0]
      ),
      new THREE.QuaternionKeyframeTrack("LeftLeg.quaternion", [0, 0.4, 0.8], [...qSwingFwd, ...qSwingBack, ...qSwingFwd]),
      new THREE.QuaternionKeyframeTrack("RightLeg.quaternion", [0, 0.4, 0.8], [...qSwingBack, ...qSwingFwd, ...qSwingBack]),
      new THREE.QuaternionKeyframeTrack("LeftArm.quaternion", [0, 0.4, 0.8], [...qArmBack, ...qArmFwd, ...qArmBack]),
      new THREE.QuaternionKeyframeTrack("RightArm.quaternion", [0, 0.4, 0.8], [...qArmRFwd, ...qArmRBack, ...qArmRFwd]),
    ])
  );

  // Kneel proposal pose clip (1.1s smooth transition held on end)
  if (!isGirl) {
    const qStanding = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0)).toArray();
    const qTorsoLean = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.14, 0, 0)).toArray();
    const qLeftLegKneel = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.95, 0, 0)).toArray();
    const qRightLegKneel = new THREE.Quaternion().setFromEuler(new THREE.Euler(1.15, 0, 0)).toArray();
    const qLeftArmPresent = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.95, 0.18, -0.15)).toArray();
    const qRightArmPresent = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.95, -0.18, 0.15)).toArray();
    const qHeadUp = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.18, 0, 0)).toArray();

    animations.push(
      new THREE.AnimationClip("Kneel", 1.1, [
        new THREE.VectorKeyframeTrack("Hips.position", [0, 1.1], [0, 0.56, 0, 0, 0.31, 0]),
        new THREE.QuaternionKeyframeTrack("Torso.quaternion", [0, 1.1], [...qStanding, ...qTorsoLean]),
        new THREE.QuaternionKeyframeTrack("Head.quaternion", [0, 1.1], [...qStanding, ...qHeadUp]),
        new THREE.QuaternionKeyframeTrack("LeftLeg.quaternion", [0, 1.1], [...qStanding, ...qLeftLegKneel]),
        new THREE.QuaternionKeyframeTrack("RightLeg.quaternion", [0, 1.1], [...qStanding, ...qRightLegKneel]),
        new THREE.QuaternionKeyframeTrack("LeftArm.quaternion", [0, 1.1], [...qStanding, ...qLeftArmPresent]),
        new THREE.QuaternionKeyframeTrack("RightArm.quaternion", [0, 1.1], [...qStanding, ...qRightArmPresent]),
      ])
    );
  }

  return { scene: root, animations };
}

function buildGiftBox() {
  const group = new THREE.Group();
  group.name = "GiftBox";

  const boxMat = makeMat(0x0b7a53, 0.35, 0.1);
  const innerMat = makeMat(0x04261a, 0.55, 0.05);
  const lidMat = makeMat(0x10b981, 0.3, 0.12);
  const ribbonMat = makeMat(0xfaf8f3, 0.36, 0.08);
  const glowCoreMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0x6ee7b7,
    emissiveIntensity: 1.8,
    roughness: 0.15,
  });

  // Hollow box walls so the glowing interior is visible when the lid opens
  const bottom = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.025, 0.24), boxMat);
  bottom.position.y = -0.068;
  bottom.castShadow = true;
  group.add(bottom);

  const wallFront = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.145, 0.02), boxMat);
  wallFront.position.set(0, 0.005, 0.11);
  const wallBack = wallFront.clone();
  wallBack.position.z = -0.11;
  const wallLeft = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.145, 0.2), boxMat);
  wallLeft.position.set(-0.11, 0.005, 0);
  const wallRight = wallLeft.clone();
  wallRight.position.x = 0.11;
  group.add(wallFront, wallBack, wallLeft, wallRight);

  const innerCushion = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.03, 0.19), innerMat);
  innerCushion.position.y = -0.04;
  group.add(innerCushion);

  // Inner glowing gem/light core revealed when lid opens
  const glowCore = new THREE.Mesh(new THREE.OctahedronGeometry(0.05, 1), glowCoreMat);
  glowCore.name = "BoxGlowCore";
  glowCore.position.y = 0.01;
  group.add(glowCore);

  // Base vertical ribbon wraps
  const ribbonF = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.16, 0.246), ribbonMat);
  ribbonF.position.y = 0.0;
  const ribbonS = new THREE.Mesh(new THREE.BoxGeometry(0.246, 0.16, 0.046), ribbonMat);
  ribbonS.position.y = 0.0;
  group.add(ribbonF, ribbonS);

  // Hinged lid pivot at the back edge (z = -0.13, y = 0.075)
  const lidPivot = new THREE.Group();
  lidPivot.name = "LidPivot";
  lidPivot.position.set(0, 0.075, -0.13);
  group.add(lidPivot);

  const lid = new THREE.Mesh(new THREE.BoxGeometry(0.265, 0.055, 0.265), lidMat);
  lid.position.set(0, 0.022, 0.13);
  lid.castShadow = true;
  lidPivot.add(lid);

  const lidRibbon1 = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.06, 0.046), ribbonMat);
  lidRibbon1.position.set(0, 0.024, 0.13);
  const lidRibbon2 = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.06, 0.27), ribbonMat);
  lidRibbon2.position.set(0, 0.024, 0.13);
  lidPivot.add(lidRibbon1, lidRibbon2);

  for (const side of [-1, 1]) {
    const loop = new THREE.Mesh(new THREE.TorusGeometry(0.04, 0.014, 10, 18), ribbonMat);
    loop.position.set(side * 0.036, 0.072, 0.13);
    loop.rotation.y = Math.PI * 0.3;
    loop.rotation.z = side * 0.4;
    lidPivot.add(loop);
  }

  return { scene: group, animations: [] };
}

async function exportGlb(input, outPath) {
  const exporter = new GLTFExporter();
  const arrayBuffer = await exporter.parseAsync(input.scene, {
    binary: true,
    animations: input.animations,
  });
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, Buffer.from(arrayBuffer));
}

// Pure Node PNG encoder for crisp replaceable placeholder photographs
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0; // filter none
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function generatePlaceholderPhoto(outPath, palette) {
  const w = 512;
  const h = 384;
  const rgba = Buffer.alloc(w * h * 4);

  const [r1, g1, b1] = palette.top;
  const [r2, g2, b2] = palette.bottom;
  const [ar, ag, ab] = palette.accent;

  for (let y = 0; y < h; y += 1) {
    const ty = y / (h - 1);
    for (let x = 0; x < w; x += 1) {
      const tx = x / (w - 1);
      const dx = tx - 0.5;
      const dy = ty - 0.45;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const glow = Math.max(0, 1 - dist * 1.9);
      const ring = Math.exp(-Math.pow((dist - 0.26) * 28, 2)) * 0.45;

      // Soft botanical emerald-cream gradient with luminous center + crisp border frame
      const border = x < 14 || x > w - 15 || y < 14 || y > h - 15;
      let r = r1 + (r2 - r1) * ty + glow * 34 + ring * (ar - r1);
      let g = g1 + (g2 - g1) * ty + glow * 42 + ring * (ag - g1);
      let b = b1 + (b2 - b1) * ty + glow * 36 + ring * (ab - b1);

      if (border) {
        r = 250;
        g = 248;
        b = 243;
      }

      const idx = (y * w + x) * 4;
      rgba[idx] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[idx + 3] = 255;
    }
  }

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, encodeRgbaPng(w, h, rgba));
}

async function main() {
  const modelsDir = path.join(ROOT, "public", "assets", "models");
  await exportGlb(buildCharacter(false), path.join(modelsDir, "boy.glb"));
  await exportGlb(buildCharacter(true), path.join(modelsDir, "girl.glb"));
  await exportGlb(buildGiftBox(), path.join(modelsDir, "gift-box.glb"));

  const photoSpecs = [
    ["first-memories/photo-01.png", { top: [228, 245, 236], bottom: [14, 92, 63], accent: [255, 255, 255] }],
    ["first-memories/photo-02.png", { top: [248, 244, 234], bottom: [18, 114, 78], accent: [255, 255, 255] }],
    ["little-moments/photo-01.png", { top: [236, 249, 242], bottom: [10, 77, 54], accent: [250, 248, 243] }],
    ["little-moments/photo-02.png", { top: [245, 242, 232], bottom: [22, 132, 92], accent: [255, 255, 255] }],
    ["favourite-photos/photo-01.png", { top: [225, 247, 237], bottom: [8, 66, 46], accent: [255, 255, 255] }],
    ["favourite-photos/photo-02.png", { top: [250, 246, 237], bottom: [16, 118, 82], accent: [255, 255, 255] }],
    ["special-days/photo-01.png", { top: [232, 248, 240], bottom: [12, 86, 59], accent: [250, 248, 243] }],
    ["special-days/photo-02.png", { top: [247, 243, 233], bottom: [19, 126, 88], accent: [255, 255, 255] }],
    ["forever-memories/photo-01.png", { top: [234, 250, 242], bottom: [7, 60, 42], accent: [255, 255, 255] }],
    ["forever-memories/photo-02.png", { top: [250, 248, 243], bottom: [16, 136, 94], accent: [255, 255, 255] }],
  ];

  for (const [rel, palette] of photoSpecs) {
    await generatePlaceholderPhoto(path.join(ROOT, "public", "assets", "photos", rel), palette);
  }

  console.log("Generated GLB models and placeholder photos successfully.");
}

main();
