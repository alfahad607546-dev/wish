import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MODEL_ASSETS } from "../config/worldConfig.js";

function shortestAngleDiff(from, to) {
  let diff = ((to - from + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function setupAnimator(modelRoot, animations) {
  const mixer = new THREE.AnimationMixer(modelRoot);
  const actions = {};
  for (const clip of animations || []) {
    actions[clip.name.toLowerCase()] = mixer.clipAction(clip);
  }

  let currentName = null;
  function play(name, { loop = true, fade = 0.25 } = {}) {
    const key = name.toLowerCase();
    const next = actions[key];
    if (!next || currentName === key) return;

    next.reset();
    next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    next.clampWhenFinished = !loop;
    next.play();

    if (currentName && actions[currentName]) {
      actions[currentName].crossFadeTo(next, fade, true);
    }
    currentName = key;
  }

  if (actions.idle) {
    play("idle", { loop: true, fade: 0 });
  }

  return { mixer, actions, play };
}

export class CharacterController {
  constructor(scene, hall) {
    this.scene = scene;
    this.hall = hall;
    this.loader = new GLTFLoader();

    this.girl = null;
    this.boy = null;
    this.giftBox = null;
    this.giftLidPivot = null;
    this.giftGlowCore = null;
    this.boxLight = null;
    this.boxHalo = null;
    this.celebrationGlow = false;

    this.girlPos = new THREE.Vector3(0, 0, 12.2);
    this.girlYaw = Math.PI;
    this.girlVel = new THREE.Vector3();

    this.boyPos = new THREE.Vector3(-1.35, 0, 13.3);
    this.boyYaw = Math.PI;
    this.boyVel = new THREE.Vector3();

    this.surprisePhase = "exploring"; // outside_waiting | entering_hall | exploring | approaching | lighting_transition | kneeling | completed
    this.kneelElapsed = 0;
    this.cueElapsed = 0;
    this.onProposalReady = null;
    this.onFaceToFaceLighting = null;
    this.onEnteredHall = null;
  }

  placeOutsideEntrance() {
    this.surprisePhase = "outside_waiting";
    this.girlPos.set(0.28, 0, 17.6);
    this.girlYaw = Math.PI;
    this.girlVel.set(0, 0, 0);

    this.boyPos.set(-0.92, 0, 18.35);
    this.boyYaw = Math.PI;
    this.boyVel.set(0, 0, 0);

    if (this.girl?.root) {
      this.girl.root.position.copy(this.girlPos);
      this.girl.root.rotation.y = this.girlYaw;
      this.girl.animator.play("idle", { loop: true, fade: 0 });
    }
    if (this.boy?.root) {
      this.boy.root.position.copy(this.boyPos);
      this.boy.root.rotation.y = this.boyYaw;
      this.boy.animator.play("idle", { loop: true, fade: 0 });
    }
  }

  startEnteringHall(onEntered) {
    if (this.surprisePhase !== "outside_waiting") return;
    this.surprisePhase = "entering_hall";
    this.onEnteredHall = onEntered;
  }

  async load(onProgress) {
    const loadGltf = (url, weightStart, weightSpan, fallbackFactory) =>
      new Promise((resolve) => {
        this.loader.load(
          url,
          resolve,
          (evt) => {
            if (evt.total > 0) {
              onProgress?.(weightStart + (evt.loaded / evt.total) * weightSpan);
            }
          },
          (err) => {
            console.warn(`Failed to load GLB "${url}", using fallback geometry:`, err);
            resolve(fallbackFactory());
          }
        );
      });

    const makeFallbackChar = (accentColor) => {
      const group = new THREE.Group();
      const body = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.18, 0.45, 8, 12),
        new THREE.MeshStandardMaterial({ color: accentColor, roughness: 0.45 })
      );
      body.position.y = 0.52;
      const head = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 16, 16),
        new THREE.MeshStandardMaterial({ color: 0xfce0ce, roughness: 0.55 })
      );
      head.position.y = 1.05;
      group.add(body, head);
      return { scene: group, animations: [] };
    };

    const makeFallbackGift = () => {
      const g = new THREE.Group();
      const base = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.16, 0.24),
        new THREE.MeshStandardMaterial({ color: 0x0b7a53, roughness: 0.35 })
      );
      const lidPivot = new THREE.Group();
      lidPivot.name = "LidPivot";
      lidPivot.position.set(0, 0.08, -0.12);
      const lid = new THREE.Mesh(
        new THREE.BoxGeometry(0.26, 0.05, 0.26),
        new THREE.MeshStandardMaterial({ color: 0x10b981, roughness: 0.35 })
      );
      lid.position.set(0, 0.02, 0.12);
      lidPivot.add(lid);
      g.add(base, lidPivot);
      return { scene: g, animations: [] };
    };

    // Progressive sequential GLB loading avoids memory spikes on mobile browsers
    const girlGltf = await loadGltf(MODEL_ASSETS.girl, 0.2, 0.32, () => makeFallbackChar(0x10b981));
    onProgress?.(0.52);
    const boyGltf = await loadGltf(MODEL_ASSETS.boy, 0.52, 0.32, () => makeFallbackChar(0xffffff));
    onProgress?.(0.84);
    const giftGltf = await loadGltf(MODEL_ASSETS.giftBox, 0.84, 0.14, makeFallbackGift);
    onProgress?.(0.98);

    girlGltf.scene.traverse((obj) => {
      if (obj.isMesh) obj.castShadow = true;
    });
    boyGltf.scene.traverse((obj) => {
      if (obj.isMesh) obj.castShadow = true;
    });
    giftGltf.scene.traverse((obj) => {
      if (obj.isMesh) obj.castShadow = true;
    });

    this.girl = {
      root: girlGltf.scene,
      animator: setupAnimator(girlGltf.scene, girlGltf.animations),
    };
    this.boy = {
      root: boyGltf.scene,
      animator: setupAnimator(boyGltf.scene, boyGltf.animations),
    };
    this.giftBox = giftGltf.scene;
    this.giftLidPivot = this.giftBox.getObjectByName("LidPivot") || null;
    this.giftGlowCore = this.giftBox.getObjectByName("BoxGlowCore") || null;

    // Soft light emerging from inside the opened gift box
    this.boxLight = new THREE.PointLight(0xa7f3d0, 0, 7.5, 1.4);
    this.boxLight.position.set(0, 0.14, 0.02);
    this.giftBox.add(this.boxLight);

    this.boxHalo = new THREE.Mesh(
      new THREE.SphereGeometry(0.16, 16, 16),
      new THREE.MeshBasicMaterial({
        color: 0xd1fae5,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.boxHalo.position.set(0, 0.14, 0.02);
    this.giftBox.add(this.boxHalo);

    this.giftBox.visible = false;
    this.giftBox.scale.setScalar(0.01);

    this.girl.root.position.copy(this.girlPos);
    this.girl.root.rotation.y = this.girlYaw;
    this.boy.root.position.copy(this.boyPos);
    this.boy.root.rotation.y = this.boyYaw;

    this.scene.add(this.girl.root);
    this.scene.add(this.boy.root);
    this.scene.add(this.giftBox);
  }

  startProposalSequence(onProposalReady, onFaceToFaceLighting = null) {
    if (this.surprisePhase !== "exploring") return;
    this.surprisePhase = "approaching";
    this.cueElapsed = 0;
    this.kneelElapsed = 0;
    this.celebrationGlow = false;
    this.onProposalReady = onProposalReady;
    this.onFaceToFaceLighting = onFaceToFaceLighting;
  }

  setGiftCelebrationGlow(active) {
    this.celebrationGlow = Boolean(active);
  }

  getGiftWorldPosition() {
    if (!this.giftBox) return this.boyPos.clone();
    return this.giftBox.position.clone();
  }

  resetExploration() {
    this.surprisePhase = "exploring";
    this.cueElapsed = 0;
    this.kneelElapsed = 0;
    this.celebrationGlow = false;
    if (this.giftBox) {
      this.giftBox.visible = false;
      this.giftBox.scale.setScalar(0.01);
    }
    if (this.giftLidPivot) {
      this.giftLidPivot.rotation.x = 0;
    }
    if (this.boxLight) this.boxLight.intensity = 0;
    if (this.boxHalo) this.boxHalo.material.opacity = 0;

    this.girlPos.set(0, 0, -28.2);
    this.girlYaw = Math.PI;
    this.boyPos.set(-1.35, 0, -27.2);
    this.boyYaw = Math.PI;
    this.boy?.animator.play("idle", { loop: true, fade: 0.25 });
  }

  update(dt, inputVec, cameraYaw) {
    if (!this.girl || !this.boy) return;
    const safeDt = Math.min(dt, 0.05);

    if (this.surprisePhase === "outside_waiting") {
      this.girl.animator.play("idle", { loop: true, fade: 0.2 });
      this.boy.animator.play("idle", { loop: true, fade: 0.2 });
    } else if (this.surprisePhase === "entering_hall") {
      this.updateEnteringHall(safeDt);
    } else if (this.surprisePhase === "exploring") {
      this.updateGirlPlayer(safeDt, inputVec, cameraYaw);
      this.updateBoyFollower(safeDt);
    } else if (this.surprisePhase === "approaching") {
      this.updateSurpriseApproach(safeDt);
    } else if (this.surprisePhase === "lighting_transition") {
      this.updateLightingTransition(safeDt);
    } else if (this.surprisePhase === "kneeling" || this.surprisePhase === "completed") {
      this.updateSurpriseKneel(safeDt);
    }

    this.girl.root.position.copy(this.girlPos);
    this.girl.root.rotation.y = this.girlYaw;
    this.boy.root.position.copy(this.boyPos);
    this.boy.root.rotation.y = this.boyYaw;

    this.girl.animator.mixer.update(safeDt);
    this.boy.animator.mixer.update(safeDt);
  }

  updateEnteringHall(dt) {
    const girlTargetX = 0;
    const girlTargetZ = 12.2;
    const gdx = girlTargetX - this.girlPos.x;
    const gdz = girlTargetZ - this.girlPos.z;
    const gDist = Math.hypot(gdx, gdz);

    if (gDist > 0.14) {
      const speed = 2.65;
      this.girlPos.x += (gdx / gDist) * speed * dt;
      this.girlPos.z += (gdz / gDist) * speed * dt;
      const yaw = Math.atan2(gdx, gdz);
      this.girlYaw += shortestAngleDiff(this.girlYaw, yaw) * Math.min(1, 10 * dt);
      this.girl.animator.play("walk", { loop: true, fade: 0.18 });
    } else {
      this.girl.animator.play("idle", { loop: true, fade: 0.22 });
    }

    const boyTargetX = Math.max(-1.35, this.girlPos.x - 1.15);
    const boyTargetZ = this.girlPos.z + 1.15;
    const bdx = boyTargetX - this.boyPos.x;
    const bdz = boyTargetZ - this.boyPos.z;
    const bDist = Math.hypot(bdx, bdz);

    if (bDist > 0.12) {
      const bSpeed = Math.min(2.75, Math.max(1.25, bDist * 2.0));
      this.boyPos.x += (bdx / bDist) * bSpeed * dt;
      this.boyPos.z += (bdz / bDist) * bSpeed * dt;
      const bYaw = Math.atan2(bdx, bdz);
      this.boyYaw += shortestAngleDiff(this.boyYaw, bYaw) * Math.min(1, 9 * dt);
      this.boy.animator.play("walk", { loop: true, fade: 0.18 });
    } else {
      this.boy.animator.play("idle", { loop: true, fade: 0.22 });
    }

    if (gDist <= 0.18 && this.boyPos.z <= 13.65) {
      this.surprisePhase = "exploring";
      this.girlYaw = Math.PI;
      this.onEnteredHall?.();
    }
  }

  updateGirlPlayer(dt, inputVec, cameraYaw) {
    const moveSpeed = 4.2;
    const forwardX = -Math.sin(cameraYaw);
    const forwardZ = -Math.cos(cameraYaw);
    const rightX = Math.cos(cameraYaw);
    const rightZ = -Math.sin(cameraYaw);

    const wishX = rightX * inputVec.x + forwardX * inputVec.y;
    const wishZ = rightZ * inputVec.x + forwardZ * inputVec.y;
    const wishMag = Math.hypot(wishX, wishZ);

    const targetVx = wishMag > 0.05 ? (wishX / wishMag) * moveSpeed : 0;
    const targetVz = wishMag > 0.05 ? (wishZ / wishMag) * moveSpeed : 0;

    const accel = 1 - Math.exp(-11 * dt);
    this.girlVel.x += (targetVx - this.girlVel.x) * accel;
    this.girlVel.z += (targetVz - this.girlVel.z) * accel;

    const nextX = this.girlPos.x + this.girlVel.x * dt;
    const nextZ = this.girlPos.z + this.girlVel.z * dt;
    const resolved = this.hall.resolveMovement(nextX, nextZ, 0.42);
    this.girlPos.x = resolved.x;
    this.girlPos.z = resolved.z;

    const speed = Math.hypot(this.girlVel.x, this.girlVel.z);
    if (speed > 0.28) {
      const targetYaw = Math.atan2(this.girlVel.x, this.girlVel.z);
      this.girlYaw += shortestAngleDiff(this.girlYaw, targetYaw) * Math.min(1, 12 * dt);
      this.girl.animator.play("walk", { loop: true, fade: 0.18 });
    } else {
      this.girl.animator.play("idle", { loop: true, fade: 0.22 });
    }
  }

  updateBoyFollower(dt) {
    const offsetX = -Math.sin(this.girlYaw) * 1.42 + Math.cos(this.girlYaw) * 0.68;
    const offsetZ = -Math.cos(this.girlYaw) * 1.42 - Math.sin(this.girlYaw) * 0.68;
    const targetX = this.girlPos.x + offsetX;
    const targetZ = this.girlPos.z + offsetZ;

    const toTargetX = targetX - this.boyPos.x;
    const toTargetZ = targetZ - this.boyPos.z;
    const distToTarget = Math.hypot(toTargetX, toTargetZ);

    const maxSpeed = 3.9;
    let desiredVx = 0;
    let desiredVz = 0;

    if (distToTarget > 0.35) {
      const speedFactor = Math.min(1, (distToTarget - 0.25) / 1.1);
      desiredVx = (toTargetX / distToTarget) * maxSpeed * speedFactor;
      desiredVz = (toTargetZ / distToTarget) * maxSpeed * speedFactor;
    }

    const accel = 1 - Math.exp(-8 * dt);
    this.boyVel.x += (desiredVx - this.boyVel.x) * accel;
    this.boyVel.z += (desiredVz - this.boyVel.z) * accel;

    let nextX = this.boyPos.x + this.boyVel.x * dt;
    let nextZ = this.boyPos.z + this.boyVel.z * dt;

    const dxGirl = nextX - this.girlPos.x;
    const dzGirl = nextZ - this.girlPos.z;
    const girlDist = Math.hypot(dxGirl, dzGirl);
    const minSep = 1.05;
    if (girlDist < minSep && girlDist > 1e-4) {
      const push = (minSep - girlDist) / girlDist;
      nextX += dxGirl * push;
      nextZ += dzGirl * push;
    }

    const resolved = this.hall.resolveMovement(nextX, nextZ, 0.42);
    this.boyPos.x = resolved.x;
    this.boyPos.z = resolved.z;

    const speed = Math.hypot(this.boyVel.x, this.boyVel.z);
    if (speed > 0.26) {
      const moveYaw = Math.atan2(this.boyVel.x, this.boyVel.z);
      this.boyYaw += shortestAngleDiff(this.boyYaw, moveYaw) * Math.min(1, 10 * dt);
      this.boy.animator.play("walk", { loop: true, fade: 0.2 });
    } else {
      const lookYaw = Math.atan2(this.girlPos.x - this.boyPos.x, this.girlPos.z - this.boyPos.z);
      this.boyYaw += shortestAngleDiff(this.boyYaw, lookYaw) * Math.min(1, 5 * dt);
      this.boy.animator.play("idle", { loop: true, fade: 0.24 });
    }
  }

  updateSurpriseApproach(dt) {
    this.girl.animator.play("idle", { loop: true, fade: 0.2 });

    const girlToBoyYaw = Math.atan2(this.boyPos.x - this.girlPos.x, this.boyPos.z - this.girlPos.z);
    this.girlYaw += shortestAngleDiff(this.girlYaw, girlToBoyYaw) * Math.min(1, 6 * dt);

    const standX = this.girlPos.x;
    const standZ = Math.max(-39.2, this.girlPos.z - 1.45);
    const dx = standX - this.boyPos.x;
    const dz = standZ - this.boyPos.z;
    const dist = Math.hypot(dx, dz);

    if (dist > 0.14) {
      const speed = Math.min(3.5, Math.max(1.65, dist * 2.5));
      this.boyPos.x += (dx / dist) * speed * dt;
      this.boyPos.z += (dz / dist) * speed * dt;
      const moveYaw = Math.atan2(dx, dz);
      this.boyYaw += shortestAngleDiff(this.boyYaw, moveYaw) * Math.min(1, 9 * dt);
      this.boy.animator.play("walk", { loop: true, fade: 0.18 });
    } else {
      // Stop face-to-face and hold eye contact, automatically triggering the lighting sequence
      this.surprisePhase = "lighting_transition";
      this.cueElapsed = 0;
      this.boy.animator.play("idle", { loop: true, fade: 0.22 });
      const boyToGirlYaw = Math.atan2(this.girlPos.x - this.boyPos.x, this.girlPos.z - this.boyPos.z);
      this.boyYaw += shortestAngleDiff(this.boyYaw, boyToGirlYaw) * 0.5;
      this.onFaceToFaceLighting?.();
    }
  }

  updateLightingTransition(dt) {
    this.cueElapsed += dt;
    this.girl.animator.play("idle", { loop: true, fade: 0.2 });
    this.boy.animator.play("idle", { loop: true, fade: 0.2 });

    const boyToGirlYaw = Math.atan2(this.girlPos.x - this.boyPos.x, this.girlPos.z - this.boyPos.z);
    this.boyYaw += shortestAngleDiff(this.boyYaw, boyToGirlYaw) * Math.min(1, 10 * dt);

    const girlToBoyYaw = Math.atan2(this.boyPos.x - this.girlPos.x, this.boyPos.z - this.girlPos.z);
    this.girlYaw += shortestAngleDiff(this.girlYaw, girlToBoyYaw) * Math.min(1, 10 * dt);

    if (this.cueElapsed >= 0.85) {
      this.surprisePhase = "kneeling";
      this.kneelElapsed = 0;
      this.boy.animator.play("kneel", { loop: false, fade: 0.35 });
      if (this.giftBox) {
        this.giftBox.visible = true;
      }
      if (this.giftLidPivot) {
        this.giftLidPivot.rotation.x = 0;
      }
    }
  }

  updateSurpriseKneel(dt) {
    this.kneelElapsed += dt;

    const boyToGirlYaw = Math.atan2(this.girlPos.x - this.boyPos.x, this.girlPos.z - this.boyPos.z);
    this.boyYaw += shortestAngleDiff(this.boyYaw, boyToGirlYaw) * Math.min(1, 8 * dt);

    const girlToBoyYaw = Math.atan2(this.boyPos.x - this.girlPos.x, this.boyPos.z - this.girlPos.z);
    this.girlYaw += shortestAngleDiff(this.girlYaw, girlToBoyYaw) * Math.min(1, 8 * dt);

    if (this.giftBox) {
      const grow = Math.min(1, this.kneelElapsed / 0.6);
      this.giftBox.scale.setScalar(0.01 + 0.99 * grow);
      const forwardX = Math.sin(this.boyYaw);
      const forwardZ = Math.cos(this.boyYaw);
      this.giftBox.position.set(
        this.boyPos.x + forwardX * 0.44,
        0.58 + Math.sin(this.kneelElapsed * 2.2) * 0.016,
        this.boyPos.z + forwardZ * 0.44
      );
      this.giftBox.rotation.y = this.boyYaw;

      // Slowly open the hinged lid after kneel settles (0.35s -> 1.45s)
      const openProgress = Math.max(0, Math.min(1, (this.kneelElapsed - 0.35) / 1.1));
      const easedOpen = 1 - Math.pow(1 - openProgress, 3);
      if (this.giftLidPivot) {
        this.giftLidPivot.rotation.x = -easedOpen * 1.9;
      }
      if (this.giftGlowCore) {
        this.giftGlowCore.position.y = 0.01 + easedOpen * 0.08;
        this.giftGlowCore.rotation.y += dt * 1.8;
      }
      if (this.boxLight) {
        const targetIntensity = this.celebrationGlow ? 8.0 : easedOpen * 3.4;
        this.boxLight.intensity += (targetIntensity - this.boxLight.intensity) * Math.min(1, 6 * dt);
      }
      if (this.boxHalo) {
        const targetOpacity = this.celebrationGlow ? 0.62 : easedOpen * 0.38;
        this.boxHalo.material.opacity += (targetOpacity - this.boxHalo.material.opacity) * Math.min(1, 6 * dt);
        const haloScale = this.celebrationGlow ? 2.6 + Math.sin(this.kneelElapsed * 5) * 0.35 : 0.8 + easedOpen * 0.7;
        this.boxHalo.scale.setScalar(haloScale);
      }
    }

    if (this.surprisePhase === "kneeling" && this.kneelElapsed >= 1.5) {
      this.surprisePhase = "completed";
      this.onProposalReady?.();
    }
  }
}
