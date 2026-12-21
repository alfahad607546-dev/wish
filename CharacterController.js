import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MODEL_ASSETS } from "./worldConfig.js";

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
    const requestedKey = name.toLowerCase();
    const resolvedKey = actions[requestedKey] ? requestedKey : requestedKey === "kneel" && actions.idle ? "idle" : null;
    const next = resolvedKey ? actions[resolvedKey] : null;
    if (!next || currentName === resolvedKey) return;

    next.reset();
    next.setLoop(loop && resolvedKey === requestedKey ? THREE.LoopRepeat : THREE.LoopOnce, loop && resolvedKey === requestedKey ? Infinity : 1);
    next.clampWhenFinished = !(loop && resolvedKey === requestedKey);
    next.play();

    if (currentName && actions[currentName]) {
      actions[currentName].crossFadeTo(next, fade, true);
    }
    currentName = resolvedKey;
  }

  if (actions.idle) {
    play("idle", { loop: true, fade: 0 });
  }

  return { mixer, actions, play };
}

export class CharacterController {
  constructor(scene, hall, options = {}) {
    this.scene = scene;
    this.hall = hall;
    this.loader = new GLTFLoader();
    this.recipientGender =
      String(options?.recipientGender || "").trim().toLowerCase() === "male" ? "male" : "female";

    this.girl = null;
    this.boy = null;
    this.giftBox = null;
    this.giftLidPivot = null;
    this.giftGlowCore = null;
    this.boxLight = null;
    this.boxHalo = null;
    this.celebrationGlow = false;

    const maleRecipient = this.recipientGender === "male";
    this.girlPos = new THREE.Vector3(maleRecipient ? -1.35 : 0, 0, maleRecipient ? 13.3 : 12.2);
    this.girlYaw = Math.PI;
    this.girlVel = new THREE.Vector3();

    this.boyPos = new THREE.Vector3(maleRecipient ? 0 : -1.35, 0, maleRecipient ? 12.2 : 13.3);
    this.boyYaw = Math.PI;
    this.boyVel = new THREE.Vector3();

    this.surprisePhase = "exploring"; // outside_waiting | entering_hall | exploring | approaching | lighting_transition | kneeling | completed
    this.kneelElapsed = 0;
    this.cueElapsed = 0;
    this.onProposalReady = null;
    this.onFaceToFaceLighting = null;
    this.onEnteredHall = null;

    this._maleRoles = null;
    this._femaleRoles = null;
  }

  setRecipientGender(gender) {
    const next = String(gender || "").trim().toLowerCase() === "male" ? "male" : "female";
    if (next !== this.recipientGender) {
      this.recipientGender = next;
      if (this.surprisePhase === "outside_waiting") {
        this.placeOutsideEntrance();
      }
    }
  }

  isMaleRecipient() {
    return this.recipientGender === "male";
  }

  getPlayerPosition() {
    return this.isMaleRecipient() ? this.boyPos : this.girlPos;
  }

  getCompanionPosition() {
    return this.isMaleRecipient() ? this.girlPos : this.boyPos;
  }

  _getRoles() {
    if (this.isMaleRecipient()) {
      if (!this._maleRoles) {
        this._maleRoles = {
          player: this.boy,
          companion: this.girl,
          playerPos: this.boyPos,
          companionPos: this.girlPos,
          playerVel: this.boyVel,
          companionVel: this.girlVel,
          getPlayerYaw: () => this.boyYaw,
          setPlayerYaw: (v) => {
            this.boyYaw = v;
          },
          getCompanionYaw: () => this.girlYaw,
          setCompanionYaw: (v) => {
            this.girlYaw = v;
          },
        };
      }
      this._maleRoles.player = this.boy;
      this._maleRoles.companion = this.girl;
      return this._maleRoles;
    }
    if (!this._femaleRoles) {
      this._femaleRoles = {
        player: this.girl,
        companion: this.boy,
        playerPos: this.girlPos,
        companionPos: this.boyPos,
        playerVel: this.girlVel,
        companionVel: this.boyVel,
        getPlayerYaw: () => this.girlYaw,
        setPlayerYaw: (v) => {
          this.girlYaw = v;
        },
        getCompanionYaw: () => this.boyYaw,
        setCompanionYaw: (v) => {
          this.boyYaw = v;
        },
      };
    }
    this._femaleRoles.player = this.girl;
    this._femaleRoles.companion = this.boy;
    return this._femaleRoles;
  }

  placeOutsideEntrance() {
    this.surprisePhase = "outside_waiting";
    const roles = this._getRoles();
    roles.playerPos.set(0.28, 0, 17.6);
    roles.setPlayerYaw(Math.PI);
    roles.playerVel.set(0, 0, 0);

    roles.companionPos.set(-0.92, 0, 18.35);
    roles.setCompanionYaw(Math.PI);
    roles.companionVel.set(0, 0, 0);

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

    const sharedKneelClip = (boyGltf.animations || []).find(
      (clip) => String(clip?.name || "").toLowerCase() === "kneel"
    );
    const girlAnimations = [...(girlGltf.animations || [])];
    if (
      sharedKneelClip &&
      !girlAnimations.some((clip) => String(clip?.name || "").toLowerCase() === "kneel")
    ) {
      girlAnimations.push(sharedKneelClip.clone());
    }

    this.girl = {
      root: girlGltf.scene,
      animator: setupAnimator(girlGltf.scene, girlAnimations),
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
    if (!this.giftBox) return this.getCompanionPosition().clone();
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

    const roles = this._getRoles();
    roles.playerPos.set(0, 0, -28.2);
    roles.setPlayerYaw(Math.PI);
    roles.playerVel.set(0, 0, 0);
    roles.companionPos.set(-1.35, 0, -27.2);
    roles.setCompanionYaw(Math.PI);
    roles.companionVel.set(0, 0, 0);
    this.girl?.animator.play("idle", { loop: true, fade: 0.25 });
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
      this.updatePlayerMovement(safeDt, inputVec, cameraYaw);
      this.updateCompanionFollower(safeDt);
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
    const roles = this._getRoles();
    const { player, companion, playerPos, companionPos } = roles;
    const playerTargetX = 0;
    const playerTargetZ = 12.2;
    const pdx = playerTargetX - playerPos.x;
    const pdz = playerTargetZ - playerPos.z;
    const pDist = Math.hypot(pdx, pdz);

    if (pDist > 0.14) {
      const speed = 2.65;
      playerPos.x += (pdx / pDist) * speed * dt;
      playerPos.z += (pdz / pDist) * speed * dt;
      const yaw = Math.atan2(pdx, pdz);
      roles.setPlayerYaw(
        roles.getPlayerYaw() + shortestAngleDiff(roles.getPlayerYaw(), yaw) * Math.min(1, 10 * dt)
      );
      player.animator.play("walk", { loop: true, fade: 0.18 });
    } else {
      player.animator.play("idle", { loop: true, fade: 0.22 });
    }

    const compTargetX = Math.max(-1.35, playerPos.x - 1.15);
    const compTargetZ = playerPos.z + 1.15;
    const cdx = compTargetX - companionPos.x;
    const cdz = compTargetZ - companionPos.z;
    const cDist = Math.hypot(cdx, cdz);

    if (cDist > 0.12) {
      const cSpeed = Math.min(2.75, Math.max(1.25, cDist * 2.0));
      companionPos.x += (cdx / cDist) * cSpeed * dt;
      companionPos.z += (cdz / cDist) * cSpeed * dt;
      const cYaw = Math.atan2(cdx, cdz);
      roles.setCompanionYaw(
        roles.getCompanionYaw() + shortestAngleDiff(roles.getCompanionYaw(), cYaw) * Math.min(1, 9 * dt)
      );
      companion.animator.play("walk", { loop: true, fade: 0.18 });
    } else {
      companion.animator.play("idle", { loop: true, fade: 0.22 });
    }

    if (pDist <= 0.18 && companionPos.z <= 13.65) {
      this.surprisePhase = "exploring";
      roles.setPlayerYaw(Math.PI);
      this.onEnteredHall?.();
    }
  }

  updatePlayerMovement(dt, inputVec, cameraYaw) {
    const roles = this._getRoles();
    const { player, playerPos, playerVel } = roles;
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
    playerVel.x += (targetVx - playerVel.x) * accel;
    playerVel.z += (targetVz - playerVel.z) * accel;

    const nextX = playerPos.x + playerVel.x * dt;
    const nextZ = playerPos.z + playerVel.z * dt;
    const resolved = this.hall.resolveMovement(nextX, nextZ, 0.42);
    playerPos.x = resolved.x;
    playerPos.z = resolved.z;

    const speed = Math.hypot(playerVel.x, playerVel.z);
    if (speed > 0.28) {
      const targetYaw = Math.atan2(playerVel.x, playerVel.z);
      roles.setPlayerYaw(
        roles.getPlayerYaw() + shortestAngleDiff(roles.getPlayerYaw(), targetYaw) * Math.min(1, 12 * dt)
      );
      player.animator.play("walk", { loop: true, fade: 0.18 });
    } else {
      player.animator.play("idle", { loop: true, fade: 0.22 });
    }
  }

  updateCompanionFollower(dt) {
    const roles = this._getRoles();
    const { companion, playerPos, companionPos, companionVel } = roles;
    const pYaw = roles.getPlayerYaw();
    const minSep = 1.05;

    const backX = -Math.sin(pYaw) * 1.42;
    const backZ = -Math.cos(pYaw) * 1.42;
    const sideX = Math.cos(pYaw) * 0.68;
    const sideZ = -Math.sin(pYaw) * 0.68;

    let targetCandidate = this.hall.resolveMovement(playerPos.x + backX + sideX, playerPos.z + backZ + sideZ, 0.42);
    if (Math.hypot(targetCandidate.x - playerPos.x, targetCandidate.z - playerPos.z) < minSep) {
      const altCandidate = this.hall.resolveMovement(playerPos.x + backX - sideX, playerPos.z + backZ - sideZ, 0.42);
      if (
        Math.hypot(altCandidate.x - playerPos.x, altCandidate.z - playerPos.z) >
        Math.hypot(targetCandidate.x - playerPos.x, targetCandidate.z - playerPos.z)
      ) {
        targetCandidate = altCandidate;
      }
    }

    const toTargetX = targetCandidate.x - companionPos.x;
    const toTargetZ = targetCandidate.z - companionPos.z;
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
    companionVel.x += (desiredVx - companionVel.x) * accel;
    companionVel.z += (desiredVz - companionVel.z) * accel;

    let nextX = companionPos.x + companionVel.x * dt;
    let nextZ = companionPos.z + companionVel.z * dt;

    const dxPlayer = nextX - playerPos.x;
    const dzPlayer = nextZ - playerPos.z;
    const playerDist = Math.hypot(dxPlayer, dzPlayer);
    if (playerDist < minSep && playerDist > 1e-4) {
      const push = (minSep - playerDist) / playerDist;
      nextX += dxPlayer * push;
      nextZ += dzPlayer * push;
    }

    const resolved = this.hall.resolveMovement(nextX, nextZ, 0.42);
    companionPos.x = resolved.x;
    companionPos.z = resolved.z;

    const speed = Math.hypot(companionVel.x, companionVel.z);
    if (speed > 0.26) {
      const moveYaw = Math.atan2(companionVel.x, companionVel.z);
      roles.setCompanionYaw(
        roles.getCompanionYaw() + shortestAngleDiff(roles.getCompanionYaw(), moveYaw) * Math.min(1, 10 * dt)
      );
      companion.animator.play("walk", { loop: true, fade: 0.2 });
    } else {
      const lookYaw = Math.atan2(playerPos.x - companionPos.x, playerPos.z - companionPos.z);
      roles.setCompanionYaw(
        roles.getCompanionYaw() + shortestAngleDiff(roles.getCompanionYaw(), lookYaw) * Math.min(1, 5 * dt)
      );
      companion.animator.play("idle", { loop: true, fade: 0.24 });
    }
  }

  updateSurpriseApproach(dt) {
    const roles = this._getRoles();
    const { player, companion, playerPos, companionPos } = roles;
    player.animator.play("idle", { loop: true, fade: 0.2 });

    const playerToCompYaw = Math.atan2(
      companionPos.x - playerPos.x,
      companionPos.z - playerPos.z
    );
    roles.setPlayerYaw(
      roles.getPlayerYaw() +
        shortestAngleDiff(roles.getPlayerYaw(), playerToCompYaw) * Math.min(1, 6 * dt)
    );

    const standX = playerPos.x;
    let standZ = Math.max(-39.2, playerPos.z - 1.45);
    if (Math.abs(standZ - playerPos.z) < 0.85) {
      standZ = playerPos.z + 1.45;
    }
    const dx = standX - companionPos.x;
    const dz = standZ - companionPos.z;
    const dist = Math.hypot(dx, dz);

    if (dist > 0.14) {
      const speed = Math.min(3.5, Math.max(1.65, dist * 2.5));
      companionPos.x += (dx / dist) * speed * dt;
      companionPos.z += (dz / dist) * speed * dt;
      const moveYaw = Math.atan2(dx, dz);
      roles.setCompanionYaw(
        roles.getCompanionYaw() +
          shortestAngleDiff(roles.getCompanionYaw(), moveYaw) * Math.min(1, 9 * dt)
      );
      companion.animator.play("walk", { loop: true, fade: 0.18 });
    } else {
      // Stop face-to-face and hold eye contact, automatically triggering the lighting sequence
      this.surprisePhase = "lighting_transition";
      this.cueElapsed = 0;
      companion.animator.play("idle", { loop: true, fade: 0.22 });
      const compToPlayerYaw = Math.atan2(
        playerPos.x - companionPos.x,
        playerPos.z - companionPos.z
      );
      roles.setCompanionYaw(
        roles.getCompanionYaw() +
          shortestAngleDiff(roles.getCompanionYaw(), compToPlayerYaw) * 0.5
      );
      this.onFaceToFaceLighting?.();
    }
  }

  updateLightingTransition(dt) {
    this.cueElapsed += dt;
    const roles = this._getRoles();
    const { player, companion, playerPos, companionPos } = roles;
    player.animator.play("idle", { loop: true, fade: 0.2 });
    companion.animator.play("idle", { loop: true, fade: 0.2 });

    const compToPlayerYaw = Math.atan2(
      playerPos.x - companionPos.x,
      playerPos.z - companionPos.z
    );
    roles.setCompanionYaw(
      roles.getCompanionYaw() +
        shortestAngleDiff(roles.getCompanionYaw(), compToPlayerYaw) * Math.min(1, 10 * dt)
    );

    const playerToCompYaw = Math.atan2(
      companionPos.x - playerPos.x,
      companionPos.z - playerPos.z
    );
    roles.setPlayerYaw(
      roles.getPlayerYaw() +
        shortestAngleDiff(roles.getPlayerYaw(), playerToCompYaw) * Math.min(1, 10 * dt)
    );

    if (this.cueElapsed >= 0.85) {
      this.surprisePhase = "kneeling";
      this.kneelElapsed = 0;
      companion.animator.play("kneel", { loop: false, fade: 0.35 });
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
    const roles = this._getRoles();
    const { playerPos, companionPos } = roles;

    const compToPlayerYaw = Math.atan2(
      playerPos.x - companionPos.x,
      playerPos.z - companionPos.z
    );
    roles.setCompanionYaw(
      roles.getCompanionYaw() +
        shortestAngleDiff(roles.getCompanionYaw(), compToPlayerYaw) * Math.min(1, 8 * dt)
    );

    const playerToCompYaw = Math.atan2(
      companionPos.x - playerPos.x,
      companionPos.z - playerPos.z
    );
    roles.setPlayerYaw(
      roles.getPlayerYaw() +
        shortestAngleDiff(roles.getPlayerYaw(), playerToCompYaw) * Math.min(1, 8 * dt)
    );

    if (this.giftBox) {
      const compYaw = roles.getCompanionYaw();
      const grow = Math.min(1, this.kneelElapsed / 0.6);
      this.giftBox.scale.setScalar(0.01 + 0.99 * grow);
      const forwardX = Math.sin(compYaw);
      const forwardZ = Math.cos(compYaw);
      this.giftBox.position.set(
        companionPos.x + forwardX * 0.44,
        0.58 + Math.sin(this.kneelElapsed * 2.2) * 0.016,
        companionPos.z + forwardZ * 0.44
      );
      this.giftBox.rotation.y = compYaw;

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
