import * as THREE from "three";
import { AUDIO_CONFIG, MEMORY_ZONES } from "./config/worldConfig.js";
import { detectQualityProfile, stepDownQualityTier } from "./config/qualityProfile.js";
import { AmbientAudio } from "./audio/AmbientAudio.js";
import { LettersStage } from "./ui/LettersStage.js";
import { LoadingOverlay } from "./ui/LoadingOverlay.js";
import { VirtualJoystick } from "./ui/VirtualJoystick.js";
import { PhotoViewer } from "./ui/PhotoViewer.js";
import { CelebrationModal } from "./ui/CelebrationModal.js";
import { MemoryHall } from "./environment/MemoryHall.js";
import { GrandEntranceDoor } from "./environment/GrandEntranceDoor.js";
import { FloralDecor } from "./environment/FloralDecor.js";
import { HallButterflies } from "./environment/Butterflies.js";
import { GalleryFrames } from "./photos/GalleryFrames.js";
import { CharacterController } from "./characters/CharacterController.js";
import { HallCelebration3D } from "./animations/HallCelebration3D.js";

class MemoryWorldExperience {
  constructor() {
    this.audio = new AmbientAudio(AUDIO_CONFIG.customTrackUrl);
    this.lettersEl = document.getElementById("letters-stage");
    this.hallStageEl = document.getElementById("hall-stage");
    this.canvasEl = document.getElementById("hall-canvas");

    this.loadingOverlay = new LoadingOverlay(document.getElementById("loading-overlay"));
    this.badgeYouEl = document.getElementById("badge-you");
    this.badgeMeEl = document.getElementById("badge-me");
    this.zoneLabelEl = document.getElementById("current-zone-label");
    this.zoneCountEl = document.getElementById("zone-progress-count");
    this.surpriseBannerEl = document.getElementById("surprise-status-banner");
    this.framePromptBtn = document.getElementById("frame-prompt-btn");
    this.framePromptTitleEl = document.getElementById("frame-prompt-title");
    this.entrancePromptEl = document.getElementById("entrance-prompt-panel");
    this.openDoorBtn = document.getElementById("open-door-btn");
    this.hallHudTop = document.querySelector(".hall-hud-top");
    this.hallHudBottom = document.querySelector(".hall-hud-bottom");

    this.lettersStage = new LettersStage(this.lettersEl, {
      audio: this.audio,
      onEnterWorld: () => this.enterMemoryHall(),
    });

    this.joystick = new VirtualJoystick(
      document.getElementById("virtual-joystick"),
      document.getElementById("joystick-knob")
    );

    this.photoViewer = new PhotoViewer(document.getElementById("photo-viewer-modal"), {
      audio: this.audio,
      onClose: () => {
        if (this.characters?.surprisePhase === "exploring") {
          this.joystick.setEnabled(true);
        }
      },
    });

    this.celebrationModal = new CelebrationModal({
      proposalPanelEl: document.getElementById("proposal-panel"),
      gentleDeclineEl: document.getElementById("gentle-decline-modal"),
      celebrationOverlayEl: document.getElementById("celebration-overlay"),
      audio: this.audio,
      onYesCelebration: () => this.triggerGrandCelebration(),
      onReturnToProposal: () => {
        this.celebrationModal.showProposalPanel();
      },
      onReplayHall: () => {
        this.stopGrandCelebration();
        this.characters?.resetExploration();
        this.joystick.setEnabled(true);
      },
    });

    this.exploredZones = new Set();
    this.sanctuaryUnlocked = false;
    this.nearestFrame = null;

    // Smooth 360-degree camera + zoom state
    this.targetCameraYaw = 0;
    this.cameraYaw = 0;
    this.targetCameraPitch = 0.28;
    this.cameraPitch = 0.28;
    const isPortrait = window.innerWidth / Math.max(1, window.innerHeight) < 0.85;
    this.targetCameraDistance = isPortrait ? 6.2 : 4.9;
    this.cameraDistance = this.targetCameraDistance;

    this.activePointers = new Map();
    this.lastPinchDist = null;
    this.pointerDownPos = { x: 0, y: 0 };
    this.dragMoved = false;

    this.quality = detectQualityProfile({ viewportWidth: window.innerWidth });
    this._projVec = new THREE.Vector3();
    this._desiredTarget = new THREE.Vector3();
    this._rawDesiredPos = new THREE.Vector3();
    this._fpsWindow = { frames: 0, elapsed: 0, downgraded: false };

    this.hallInitialized = false;
    this.running = false;
    this.pausedByVisibility = false;
    this.rafId = 0;

    this.bindGlobalControls();
  }

  bindGlobalControls() {
    const lettersSoundBtn = document.getElementById("letters-sound-btn");
    const hallSoundBtn = document.getElementById("hall-sound-btn");
    const syncMuteIcons = () => {
      const icon = this.audio.muted ? "🔇" : "🔊";
      if (lettersSoundBtn) lettersSoundBtn.textContent = icon;
      if (hallSoundBtn) hallSoundBtn.textContent = icon;
    };

    const toggleAudio = () => {
      this.audio.startAmbient();
      this.audio.toggleMute();
      syncMuteIcons();
    };
    lettersSoundBtn?.addEventListener("click", toggleAudio);
    hallSoundBtn?.addEventListener("click", toggleAudio);

    const startOnce = () => {
      this.audio.startAmbient();
      syncMuteIcons();
      window.removeEventListener("pointerdown", startOnce);
    };
    window.addEventListener("pointerdown", startOnce);

    document.getElementById("back-to-letters-btn")?.addEventListener("click", () => {
      this.running = false;
      window.cancelAnimationFrame(this.rafId);
      this.hallStageEl.hidden = true;
      this.lettersStage.show();
    });

    document.getElementById("zoom-in-btn")?.addEventListener("click", () => {
      this.adjustZoom(-0.8);
    });
    document.getElementById("zoom-out-btn")?.addEventListener("click", () => {
      this.adjustZoom(0.8);
    });

    this.framePromptBtn?.addEventListener("click", () => {
      if (this.nearestFrame) {
        this.openFrame(this.nearestFrame.id);
      }
    });

    window.addEventListener("keydown", (e) => {
      if (e.key.toLowerCase() === "e" && this.nearestFrame && !this.photoViewer.isOpen()) {
        this.openFrame(this.nearestFrame.id);
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (!this.hallInitialized) return;
      if (document.hidden) {
        if (this.running) {
          this.pausedByVisibility = true;
          this.running = false;
          window.cancelAnimationFrame(this.rafId);
        }
      } else if (this.pausedByVisibility) {
        this.pausedByVisibility = false;
        this.startLoop();
      }
    });
  }

  adjustZoom(delta) {
    this.targetCameraDistance = Math.max(2.7, Math.min(8.8, this.targetCameraDistance + delta));
  }

  async enterMemoryHall() {
    this.lettersStage.hide();
    this.loadingOverlay.show("Preparing our little world…");

    try {
      if (!this.hallInitialized) {
        await this.init3DWorld();
        this.hallInitialized = true;
      }
      this.loadingOverlay.setProgress(1, "Welcome home");
      this.hallStageEl.hidden = false;
      this.loadingOverlay.hide();
      this.startLoop();
    } catch (err) {
      console.error("Failed to initialize 3D Memory Hall:", err);
      this.loadingOverlay.showError(
        "Unable to load 3D assets. Please ensure WebGL is enabled and model files are available."
      );
    }
  }

  async init3DWorld() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xeef6f1);
    this.scene.fog = new THREE.Fog(0xeef6f1, 24, 65);

    this.camera = new THREE.PerspectiveCamera(
      54,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.1,
      95
    );

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvasEl,
      antialias: Boolean(this.quality.antialias),
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, this.quality.maxPixelRatio)
    );
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = Boolean(this.quality.shadowsEnabled);
    this.renderer.shadowMap.type =
      this.quality.tier === "high" ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    if (this.quality.useToneMapping) {
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.06;
    }

    this.loadingOverlay.setProgress(0.12, "Building sunlit floral palace…");
    this.hall = new MemoryHall(this.scene, this.quality);
    this.entranceDoor = new GrandEntranceDoor(this.scene);
    this.floralDecor = new FloralDecor(this.scene, this.quality);
    this.butterflies = new HallButterflies(this.scene);
    this.frames = new GalleryFrames(this.scene, this.quality);
    this.celebration3D = new HallCelebration3D(this.scene, this.quality);
    this.photoViewer.setCatalog(this.frames.getCatalog());

    this.characters = new CharacterController(this.scene, this.hall);
    await this.characters.load((p) => {
      this.loadingOverlay.setProgress(p, "Bringing YOU & ME to life…");
    });

    this.setupEntranceExperience();

    this.raycaster = new THREE.Raycaster();
    const isPortrait = window.innerWidth / Math.max(1, window.innerHeight) < 0.85;
    this.cameraTarget = new THREE.Vector3(0, 1.85, 16.0);
    this.cameraPos = new THREE.Vector3(0.45, 2.3, isPortrait ? 23.4 : 22.1);
    this.camera.position.copy(this.cameraPos);

    this.bindCanvasInteractions();
    window.addEventListener("resize", () => this.onResize());
  }

  setupEntranceExperience() {
    this.characters.placeOutsideEntrance();
    this.entranceDoor.resetClosed();
    this.joystick.setEnabled(false);
    this.hallHudTop?.classList.add("is-hidden-hud");
    this.hallHudBottom?.classList.add("is-hidden-hud");
    this.entranceStartedWalkIn = false;

    if (this.entrancePromptEl) {
      this.entrancePromptEl.hidden = false;
      this.entrancePromptEl.classList.remove("is-leaving");
    }

    if (!this.openDoorBound && this.openDoorBtn) {
      this.openDoorBound = true;
      this.openDoorBtn.addEventListener("click", () => {
        this.audio.playCardFlip();
        this.entrancePromptEl?.classList.add("is-leaving");
        window.setTimeout(() => {
          if (this.entrancePromptEl) this.entrancePromptEl.hidden = true;
        }, 420);
        this.entranceDoor.startOpening();
      });
    }
  }

  bindCanvasInteractions() {
    this.canvasEl.addEventListener("pointerdown", (e) => {
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.activePointers.size === 1) {
        this.pointerDownPos = { x: e.clientX, y: e.clientY };
        this.dragMoved = false;
        this.lastPinchDist = null;
      } else if (this.activePointers.size === 2) {
        const pts = Array.from(this.activePointers.values());
        this.lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      }
    });

    window.addEventListener("pointermove", (e) => {
      if (!this.activePointers.has(e.pointerId)) return;
      const prev = this.activePointers.get(e.pointerId);
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 1) {
        if (Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y) > 4) {
          this.dragMoved = true;
        }
        // Full 360 horizontal rotation + smooth bounded vertical tilt
        this.targetCameraYaw -= dx * 0.0062;
        this.targetCameraPitch = Math.max(0.08, Math.min(0.92, this.targetCameraPitch + dy * 0.0045));
      } else if (this.activePointers.size === 2) {
        const pts = Array.from(this.activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        if (this.lastPinchDist !== null) {
          this.adjustZoom((this.lastPinchDist - dist) * 0.015);
        }
        this.lastPinchDist = dist;
      }
    });

    const endPointer = (e) => {
      if (!this.activePointers.has(e.pointerId)) return;
      const wasSingleTap = this.activePointers.size === 1 && !this.dragMoved;
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) {
        this.lastPinchDist = null;
      }

      if (wasSingleTap && !this.photoViewer.isOpen() && this.characters?.surprisePhase === "exploring") {
        this.tryRaycastFrame(e.clientX, e.clientY);
      }
    };
    window.addEventListener("pointerup", endPointer);
    window.addEventListener("pointercancel", endPointer);

    this.canvasEl.addEventListener(
      "wheel",
      (e) => {
        if (this.photoViewer.isOpen()) return;
        e.preventDefault();
        this.adjustZoom(e.deltaY * 0.0032);
      },
      { passive: false }
    );
  }

  tryRaycastFrame(clientX, clientY) {
    const rect = this.canvasEl.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.frames.getInteractiveMeshes(), false);
    if (hits.length > 0 && hits[0].distance < 12) {
      const photoId = hits[0].object.userData.photoId;
      if (photoId) this.openFrame(photoId);
    }
  }

  openFrame(photoId) {
    this.joystick.setEnabled(false);
    this.photoViewer.openById(photoId);
    const hit = this.frames.frames.find((f) => f.id === photoId);
    if (hit) {
      this.markZoneExplored(hit.zoneId);
    }
  }

  markZoneExplored(zoneId) {
    if (this.exploredZones.has(zoneId)) return;
    this.exploredZones.add(zoneId);
    if (this.zoneCountEl) {
      this.zoneCountEl.textContent = `${this.exploredZones.size} / ${MEMORY_ZONES.length} explored`;
    }

    if (this.exploredZones.size === MEMORY_ZONES.length && !this.sanctuaryUnlocked) {
      this.sanctuaryUnlocked = true;
      this.hall.unlockSanctuary();
      if (this.surpriseBannerEl) {
        this.surpriseBannerEl.hidden = false;
        this.surpriseBannerEl.textContent =
          "✨ All memories explored — walk into the Final Proposal Area ahead!";
      }
    }
  }

  triggerGrandCelebration() {
    this.hall?.setCelebrationLighting(true);
    this.characters?.setGiftCelebrationGlow(true);
    this.celebration3D?.start(this.characters?.getGiftWorldPosition());
    if (this.characters) {
      const mid = this.characters.girlPos.clone().add(this.characters.boyPos).multiplyScalar(0.5);
      this.butterflies?.setCelebrationTarget(mid);
    }
  }

  stopGrandCelebration() {
    this.hall?.setCelebrationLighting(false);
    this.characters?.setGiftCelebrationGlow(false);
    this.celebration3D?.stop();
    this.butterflies?.setCelebrationTarget(null);
  }

  updateZoneProgress() {
    if (this.characters.surprisePhase !== "exploring") return;
    const pz = this.characters.girlPos.z;
    let activeZone = MEMORY_ZONES[0];
    let bestDist = Infinity;
    for (const z of MEMORY_ZONES) {
      const d = Math.abs(pz - z.zCenter);
      if (d < bestDist) {
        bestDist = d;
        activeZone = z;
      }
      if (d < 3.6) {
        this.markZoneExplored(z.id);
      }
    }

    if (this.zoneLabelEl && activeZone) {
      this.zoneLabelEl.textContent = pz < -30.5 ? "FINAL PROPOSAL AREA" : activeZone.title;
    }

    if (!this.sanctuaryUnlocked && pz < -27.5 && this.surpriseBannerEl) {
      this.surpriseBannerEl.hidden = false;
      this.surpriseBannerEl.textContent = `Explore all 5 memory areas to unlock the Proposal Area (${this.exploredZones.size}/5)`;
    } else if (!this.sanctuaryUnlocked && this.surpriseBannerEl && pz > -26) {
      this.surpriseBannerEl.hidden = true;
    }

    if (
      this.sanctuaryUnlocked &&
      this.characters.surprisePhase === "exploring" &&
      pz < -34.6
    ) {
      this.joystick.setEnabled(false);
      if (this.surpriseBannerEl) this.surpriseBannerEl.hidden = true;
      if (this.framePromptBtn) this.framePromptBtn.hidden = true;

      // Gently align 360 camera toward romantic 3/4 view when proposal starts
      this.targetCameraYaw = 0.65;
      this.targetCameraPitch = 0.24;
      this.targetCameraDistance = window.innerWidth / Math.max(1, window.innerHeight) < 0.85 ? 4.8 : 3.7;

      this.characters.startProposalSequence(() => {
        this.celebrationModal.showProposalPanel();
      });
    }
  }

  updateCamera(dt) {
    const smooth = 1 - Math.exp(-10 * dt);
    this.cameraYaw += (this.targetCameraYaw - this.cameraYaw) * smooth;
    this.cameraPitch += (this.targetCameraPitch - this.cameraPitch) * smooth;
    this.cameraDistance += (this.targetCameraDistance - this.cameraDistance) * smooth;

    const girlPos = this.characters.girlPos;
    const boyPos = this.characters.boyPos;
    const isPortrait = window.innerWidth / Math.max(1, window.innerHeight) < 0.85;
    let safeDesiredPos;

    if (this.characters.surprisePhase === "outside_waiting") {
      this._desiredTarget.set(0, 1.85, 16.0);
      safeDesiredPos = this._rawDesiredPos.set(0.45, 2.3, isPortrait ? 23.4 : 22.1);
    } else if (this.characters.surprisePhase === "entering_hall") {
      this._desiredTarget.set(girlPos.x, 1.35, girlPos.z - 0.9);
      safeDesiredPos = this._rawDesiredPos.set(
        girlPos.x * 0.55,
        2.55,
        girlPos.z + (isPortrait ? 5.6 : 4.7)
      );
    } else {
      if (this.characters.surprisePhase !== "exploring") {
        const midX = (girlPos.x + boyPos.x) * 0.5;
        const midZ = (girlPos.z + boyPos.z) * 0.5;
        this._desiredTarget.set(midX, 0.92, midZ);
      } else {
        this._desiredTarget.set(girlPos.x, 1.15, girlPos.z);
      }

      const horiz = Math.cos(this.cameraPitch) * this.cameraDistance;
      const vert = Math.sin(this.cameraPitch) * this.cameraDistance + 0.72;
      this._rawDesiredPos.set(
        this._desiredTarget.x + Math.sin(this.cameraYaw) * horiz,
        this._desiredTarget.y - 0.35 + vert,
        this._desiredTarget.z + Math.cos(this.cameraYaw) * horiz
      );

      safeDesiredPos = this.hall.resolveCameraPosition(this._desiredTarget, this._rawDesiredPos);
    }

    const camAlpha = 1 - Math.exp(-8.5 * dt);
    this.cameraTarget.lerp(this._desiredTarget, camAlpha);
    this.cameraPos.lerp(safeDesiredPos, camAlpha);
    this.camera.position.copy(this.cameraPos);
    this.camera.lookAt(this.cameraTarget);
  }

  projectBadge(worldPos, badgeEl) {
    if (!badgeEl || !this.camera) return;
    this._projVec.copy(worldPos);
    this._projVec.y += 1.56;
    this._projVec.project(this.camera);

    if (this._projVec.z > 1) {
      badgeEl.style.opacity = "0";
      return;
    }

    const x = (this._projVec.x * 0.5 + 0.5) * window.innerWidth;
    const y = (-this._projVec.y * 0.5 + 0.5) * window.innerHeight;
    badgeEl.style.opacity = "1";
    badgeEl.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%)`;
  }

  projectProposalAnchor() {
    if (!this.celebrationModal || !this.camera || !this.characters) return;
    if (this.characters.surprisePhase !== "completed") return;
    this._projVec.copy(this.characters.getGiftWorldPosition());
    this._projVec.y += 0.55;
    this._projVec.project(this.camera);
    const x = (this._projVec.x * 0.5 + 0.5) * window.innerWidth;
    const y = (-this._projVec.y * 0.5 + 0.5) * window.innerHeight;
    this.celebrationModal.updateGiftAnchor(x, y);
  }

  monitorPerformance(dt) {
    if (this._fpsWindow.downgraded || this.quality.tier === "low") return;
    this._fpsWindow.frames += 1;
    this._fpsWindow.elapsed += dt;
    if (this._fpsWindow.elapsed >= 2.5) {
      const avgFps = this._fpsWindow.frames / this._fpsWindow.elapsed;
      this._fpsWindow.frames = 0;
      this._fpsWindow.elapsed = 0;
      if (avgFps < 36) {
        this._fpsWindow.downgraded = true;
        this.quality = stepDownQualityTier(this.quality.tier);
        this.renderer.setPixelRatio(
          Math.min(window.devicePixelRatio || 1, this.quality.maxPixelRatio)
        );
        this.renderer.shadowMap.enabled = Boolean(this.quality.shadowsEnabled);
        this.renderer.setSize(window.innerWidth, window.innerHeight);
      }
    }
  }

  onResize() {
    if (!this.renderer || !this.camera) return;
    this.camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  startLoop() {
    if (this.running) return;
    this.running = true;
    let lastMs = performance.now();

    const loop = (nowMs) => {
      if (!this.running) return;
      const dt = Math.min((nowMs - lastMs) / 1000, 0.05);
      lastMs = nowMs;
      const timeSec = nowMs * 0.001;

      // Synchronize character walk-in once the double doors are ~55% open (~2.1s into 3.7s smooth swing)
      if (
        this.characters.surprisePhase === "outside_waiting" &&
        !this.entranceStartedWalkIn &&
        (this.entranceDoor.openProgress >= 0.55 || this.entranceDoor.isOpened)
      ) {
        this.entranceStartedWalkIn = true;
        this.characters.startEnteringHall(() => {
          this.targetCameraYaw = 0;
          this.cameraYaw = 0;
          this.hallHudTop?.classList.remove("is-hidden-hud");
          this.hallHudBottom?.classList.remove("is-hidden-hud");
          this.joystick.setEnabled(true);
          this.audio.playCelebrationChime();
        });
      }

      const inputVec = this.joystick.getInputVector();
      this.characters.update(dt, inputVec, this.cameraYaw);
      if (this.entranceDoor.sparkPoints) {
        this.entranceDoor.sparkPoints.visible =
          this.entranceDoor.isOpening || this.characters.girlPos.z > 5;
      }
      this.entranceDoor.update(dt, timeSec);
      this.hall.update(timeSec, this.camera.position.z);
      this.floralDecor.update(dt, timeSec, this.camera.position);
      this.butterflies.update(timeSec, this.camera.position.z);
      this.celebration3D.update(dt, timeSec);
      this.monitorPerformance(dt);

      this.frames.ensureLazyLoaded(this.characters.girlPos);
      if (this.characters.surprisePhase === "exploring" && !this.photoViewer.isOpen()) {
        this.nearestFrame = this.frames.findNearestInRange(this.characters.girlPos);
        if (this.nearestFrame && this.framePromptBtn) {
          this.framePromptBtn.hidden = false;
          if (this.framePromptTitleEl) {
            this.framePromptTitleEl.textContent = this.nearestFrame.title;
          }
        } else if (this.framePromptBtn) {
          this.framePromptBtn.hidden = true;
        }
      }

      this.updateZoneProgress();
      this.updateCamera(dt);

      this.renderer.render(this.scene, this.camera);
      this.projectBadge(this.characters.girlPos, this.badgeYouEl);
      this.projectBadge(this.characters.boyPos, this.badgeMeEl);
      this.projectProposalAnchor();

      this.rafId = window.requestAnimationFrame(loop);
    };

    this.rafId = window.requestAnimationFrame(loop);
  }
}

if (typeof document !== "undefined") {
  window.addEventListener("DOMContentLoaded", () => {
    new MemoryWorldExperience();
  });
}
