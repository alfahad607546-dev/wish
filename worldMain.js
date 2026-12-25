import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { AUDIO_CONFIG, MEMORY_ZONES } from "./worldConfig.js";
import { detectQualityProfile, stepDownQualityTier } from "./qualityProfile.js";
import { getSharedAmbientAudio } from "./AmbientAudio.js";
import { LettersStage } from "./LettersStage.js";
import { LoadingOverlay } from "./LoadingOverlay.js";
import { VirtualJoystick } from "./VirtualJoystick.js";
import { PhotoViewer } from "./PhotoViewer.js";
import { CelebrationModal } from "./CelebrationModal.js";
import { MemoryHall } from "./MemoryHall.js";
import { GrandEntranceDoor } from "./GrandEntranceDoor.js";
import { FloralDecor } from "./FloralDecor.js";
import { HallButterflies } from "./Butterflies.js";
import { GalleryFrames } from "./GalleryFrames.js";
import { CharacterController } from "./CharacterController.js";
import { HallCelebration3D } from "./HallCelebration3D.js";
import { FireflySystem } from "./FireflySystem.js";
import {
  canLockOrientation,
  computeResponsiveCameraSettings,
  exitLandscapeFullscreen,
  getViewportMetrics,
  isMobileDevice,
  isPortraitOrientation,
  tryEnterLandscapeFullscreen,
} from "./mobileLandscape.js";
export { computeResponsiveCameraSettings };
import {
  applyCustomerToWorldDocument,
  buildCustomizedZones,
  cleanupReviewObjectUrls,
  extractPublicSiteSlug,
  fetchPublicCustomerSite,
  fetchTemporaryReviewSite,
  isReviewMode,
  subscribeTemporaryReviewUpdates,
} from "./publicSiteLoader.js";

export const NEXT_STAGE_TARGET = Object.freeze({ x: 0, z: -36.5 });

export function computeNextStageArrowAngleDeg(playerPos, destPos, cameraYaw = 0) {
  const dx = destPos.x - playerPos.x;
  const dz = destPos.z - playerPos.z;
  if (Math.hypot(dx, dz) < 1e-4) return 0;

  const camFwdX = -Math.sin(cameraYaw);
  const camFwdZ = -Math.cos(cameraYaw);
  const camRightX = Math.cos(cameraYaw);
  const camRightZ = -Math.sin(cameraYaw);

  const localRight = dx * camRightX + dz * camRightZ;
  const localFwd = dx * camFwdX + dz * camFwdZ;
  return (Math.atan2(localRight, localFwd) * 180) / Math.PI;
}

class MemoryWorldExperience {
  constructor(customization = null) {
    const overrides = customization ? applyCustomerToWorldDocument(document, customization) : {};
    this.customZones = overrides.customZones || buildCustomizedZones(null);
    this.customPortraitUrl = overrides.portraitUrl || null;
    this.recipientGender = overrides.recipientGender === "male" ? "male" : "female";
    this.audio = getSharedAmbientAudio(overrides.customTrackUrl || AUDIO_CONFIG.customTrackUrl);
    this.lettersEl = document.getElementById("letters-stage");
    this.hallStageEl = document.getElementById("hall-stage");
    this.canvasEl = document.getElementById("hall-canvas");

    this.loadingOverlay = new LoadingOverlay(document.getElementById("loading-overlay"));
    this.badgeYouEl = document.getElementById("badge-you");
    this.badgeMeEl = document.getElementById("badge-me");
    this.surpriseBannerEl = document.getElementById("surprise-status-banner");
    this.surpriseMainEl = document.getElementById("surprise-main-line");
    this.surpriseSubEl = document.getElementById("surprise-sub-line");
    this.nextStageCompassEl = document.getElementById("next-stage-compass");
    this.nextStageArrowEl = document.getElementById("next-stage-arrow-icon");
    this.compassAngleDeg = 0;
    this.compassHideTimer = 0;
    this.arrivalHideTimer = 0;
    this.framePromptBtn = document.getElementById("frame-prompt-btn");
    this.framePromptTitleEl = document.getElementById("frame-prompt-title");
    this.entrancePromptEl = document.getElementById("entrance-prompt-panel");
    this.openDoorBtn = document.getElementById("open-door-btn");
    this.hallHudTop = document.querySelector(".hall-hud-top");
    this.hallHudBottom = document.querySelector(".hall-hud-bottom");
    this.rotateOverlayEl = document.getElementById("mobile-rotate-overlay");
    this.rotateLockBtn = document.getElementById("rotate-lock-btn");
    this.rotateBackBtn = document.getElementById("rotate-back-btn");

    this.isInMemoryHall = false;
    this.isBlockedByPortrait = false;
    this.isMobileClient = isMobileDevice();
    this._orientationTimers = [];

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
        if (this.characters?.surprisePhase === "exploring" && !this.isBlockedByPortrait) {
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
        window.clearTimeout(this.fireflyDelayTimer);
        window.clearTimeout(this.compassHideTimer);
        window.clearTimeout(this.arrivalHideTimer);
        this.stopGrandCelebration();
        this.hall?.setProposalNightMode(false);
        this.fireflies?.setActive(false);
        this.characters?.resetExploration();
        this.joystick.setEnabled(true);
        if (this.sanctuaryUnlocked) {
          this.showGuidanceBanner(
            "✨ All memories explored! A little surprise awaits you ahead...",
            "Follow the arrow to continue your journey →"
          );
          if (this.nextStageCompassEl) {
            this.nextStageCompassEl.hidden = false;
            this.nextStageCompassEl.classList.remove("is-fading-out");
          }
        }
      },
    });

    this.exploredZones = new Set();
    this.sanctuaryUnlocked = false;
    this.nearestFrame = null;

    // Smooth 360-degree camera + zoom state
    this.targetCameraYaw = 0;
    this.cameraYaw = 0;
    const initialMetrics = getViewportMetrics(window);
    const initialCamCfg = computeResponsiveCameraSettings(initialMetrics, this.isMobileClient);
    this.targetCameraPitch = initialCamCfg.pitch;
    this.cameraPitch = initialCamCfg.pitch;
    this.targetCameraDistance = initialCamCfg.distance;
    this.cameraDistance = initialCamCfg.distance;

    this.activePointers = new Map();
    this.lastPinchDist = null;
    this.pointerDownPos = { x: 0, y: 0 };
    this.dragMoved = false;

    this.quality = detectQualityProfile({ viewportWidth: initialMetrics.width });
    this._projVec = new THREE.Vector3();
    this._desiredTarget = new THREE.Vector3();
    this._rawDesiredPos = new THREE.Vector3();
    this._coupleMidVec = new THREE.Vector3();
    this._fpsWindow = { frames: 0, elapsed: 0, downgraded: false };
    this._globalCleanups = [];

    this.hallInitialized = false;
    this.running = false;
    this.pausedByVisibility = false;
    this.rafId = 0;

    this.bindGlobalControls();
  }

  bindGlobalControls() {
    const lettersSoundBtn = document.getElementById("letters-sound-btn");
    const hallSoundBtn = document.getElementById("hall-sound-btn");
    const celebrationSoundBtn = document.getElementById("celebration-sound-btn");
    this.audio.bindToggleButtons([lettersSoundBtn, hallSoundBtn, celebrationSoundBtn]);
    this.audio.initAutoplay();

    document.getElementById("back-to-letters-btn")?.addEventListener("click", () => {
      this.exitMemoryHallToLetters();
    });

    this.rotateBackBtn?.addEventListener("click", () => {
      this.exitMemoryHallToLetters();
    });

    this.rotateLockBtn?.addEventListener("click", () => {
      tryEnterLandscapeFullscreen({ rootEl: document.documentElement }).finally(() => {
        this.scheduleOrientationRefresh();
      });
    });

    const handleViewportUpdate = () => {
      this.onResize();
    };
    window.addEventListener("resize", handleViewportUpdate);
    window.addEventListener("orientationchange", () => this.scheduleOrientationRefresh());
    window.screen?.orientation?.addEventListener?.("change", () => this.scheduleOrientationRefresh());
    window.visualViewport?.addEventListener?.("resize", handleViewportUpdate);
    document.addEventListener("fullscreenchange", () => this.scheduleOrientationRefresh());
    document.addEventListener("webkitfullscreenchange", () => this.scheduleOrientationRefresh());

    const preventMobileScrollOrZoom = (e) => {
      if (!this.isInMemoryHall) return;
      const t = e.target;
      if (t?.closest?.(".celebration-overlay, .photo-viewer-modal, .gentle-decline-modal")) {
        return;
      }
      if (e.cancelable) {
        e.preventDefault();
      }
    };
    document.addEventListener("gesturestart", preventMobileScrollOrZoom, { passive: false });
    document.addEventListener("gesturechange", preventMobileScrollOrZoom, { passive: false });
    document.addEventListener("touchmove", preventMobileScrollOrZoom, { passive: false });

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

  scheduleOrientationRefresh() {
    for (const id of this._orientationTimers) {
      window.clearTimeout(id);
    }
    this._orientationTimers = [];
    this.onResize();
    // iOS Safari & Android Chrome often settle visual viewport dimensions a frame after orientationchange.
    for (const delay of [80, 220, 400]) {
      this._orientationTimers.push(window.setTimeout(() => this.onResize(), delay));
    }
  }

  updateMobileOrientationGate() {
    const mobileNow = isMobileDevice();
    this.isMobileClient = mobileNow;
    document.body?.classList?.toggle("is-mobile-hall", Boolean(this.isInMemoryHall && mobileNow));

    const shouldBlock = Boolean(this.isInMemoryHall && mobileNow && isPortraitOrientation(window));
    const wasBlocked = this.isBlockedByPortrait;
    this.isBlockedByPortrait = shouldBlock;

    if (this.rotateOverlayEl) {
      this.rotateOverlayEl.hidden = !shouldBlock;
    }
    if (this.rotateLockBtn) {
      this.rotateLockBtn.hidden = !(shouldBlock && canLockOrientation(window));
    }

    if (shouldBlock) {
      this.activePointers.clear();
      this.lastPinchDist = null;
      this.joystick.setEnabled(false);
    } else if (wasBlocked && this.characters?.surprisePhase === "exploring" && !this.photoViewer.isOpen()) {
      this.joystick.setEnabled(true);
    }
  }

  exitMemoryHallToLetters() {
    this.isInMemoryHall = false;
    this.isBlockedByPortrait = false;
    this.running = false;
    window.cancelAnimationFrame(this.rafId);
    for (const id of this._orientationTimers) {
      window.clearTimeout(id);
    }
    this._orientationTimers = [];
    this.activePointers.clear();
    this.lastPinchDist = null;
    this.joystick.setEnabled(false);
    if (this.rotateOverlayEl) {
      this.rotateOverlayEl.hidden = true;
    }
    document.documentElement?.classList?.remove("is-hall-gameplay");
    document.body?.classList?.remove("is-hall-gameplay", "is-mobile-hall");
    this.hallStageEl.hidden = true;
    exitLandscapeFullscreen();
    this.lettersStage.show();
  }

  async enterMemoryHall() {
    this.isInMemoryHall = true;
    this.isMobileClient = isMobileDevice();
    document.documentElement?.classList?.add("is-hall-gameplay");
    document.body?.classList?.add("is-hall-gameplay");
    if (this.isMobileClient) {
      document.body?.classList?.add("is-mobile-hall");
    }

    // Request fullscreen + landscape lock inside active user click gesture before async asset loading.
    const lockPromise = tryEnterLandscapeFullscreen({ rootEl: document.documentElement });
    this.updateMobileOrientationGate();

    this.lettersStage.hide();
    this.loadingOverlay.show("Preparing our little world…");

    try {
      await Promise.all([
        lockPromise.catch(() => {}),
        (async () => {
          if (!this.hallInitialized) {
            await this.init3DWorld();
            this.hallInitialized = true;
          }
        })(),
      ]);
      if (!this.isInMemoryHall) return;
      this.loadingOverlay.setProgress(1, "Welcome home");
      this.hallStageEl.hidden = false;
      this.loadingOverlay.hide();
      this.onResize();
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
    this.scene.background = new THREE.Color(0xf5ede0);
    this.scene.fog = new THREE.Fog(0xf5ede0, 24, 65);

    const viewMetrics = getViewportMetrics(window);
    const initCamCfg = computeResponsiveCameraSettings(viewMetrics, this.isMobileClient);
    this.camera = new THREE.PerspectiveCamera(
      initCamCfg.fov,
      viewMetrics.aspect,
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
    this.renderer.setSize(viewMetrics.width, viewMetrics.height, false);
    this.renderer.shadowMap.enabled = Boolean(this.quality.shadowsEnabled);
    this.renderer.shadowMap.type =
      this.quality.tier === "high" ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    if (this.quality.useToneMapping) {
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.06;
    }

    if (this.quality.tier !== "low") {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      pmrem.compileEquirectangularShader();
      this.envRenderTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
      this.scene.environment = this.envRenderTarget.texture;
      if ("environmentIntensity" in this.scene) {
        this.scene.environmentIntensity = 0.58;
      }
      pmrem.dispose();
    }

    this.loadingOverlay.setProgress(0.12, "Building sunlit royal floral palace…");
    this.hall = new MemoryHall(this.scene, this.quality, {
      portraitUrl: this.customPortraitUrl,
    });
    this.entranceDoor = new GrandEntranceDoor(this.scene);
    this.floralDecor = new FloralDecor(this.scene, this.quality);
    this.butterflies = new HallButterflies(this.scene);
    const hwMaxAniso = this.renderer.capabilities?.getMaxAnisotropy?.() || 4;
    const desiredAniso = this.quality.tier === "low" ? 8 : 16;
    this.frames = new GalleryFrames(this.scene, this.quality, {
      zones: this.customZones,
      maxAnisotropy: Math.max(this.quality.maxAnisotropy || 4, Math.min(desiredAniso, hwMaxAniso)),
      maxTextureSize: this.renderer.capabilities?.maxTextureSize || 4096,
    });
    this.celebration3D = new HallCelebration3D(this.scene, this.quality);
    this.fireflies = new FireflySystem(this.scene, this.quality);
    this.photoViewer.setCatalog(this.frames.getCatalog());

    this.characters = new CharacterController(this.scene, this.hall, {
      recipientGender: this.recipientGender,
    });
    await this.characters.load((p) => {
      this.loadingOverlay.setProgress(p, "Bringing YOU & ME to life…");
    });

    this.setupEntranceExperience();

    this.raycaster = new THREE.Raycaster();
    const camMetrics = getViewportMetrics(window);
    const isPortrait = camMetrics.aspect < 0.85;
    this.cameraTarget = new THREE.Vector3(0, 1.85, 16.0);
    this.cameraPos = new THREE.Vector3(0.45, 2.3, isPortrait ? 23.4 : 22.1);
    this.camera.position.copy(this.cameraPos);

    this.bindCanvasInteractions();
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
        if (this.isMobileClient && !document.fullscreenElement && !document.webkitFullscreenElement) {
          tryEnterLandscapeFullscreen({ rootEl: document.documentElement }).finally(() => {
            this.scheduleOrientationRefresh();
          });
        }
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

  showGuidanceBanner(mainText, subText = "") {
    if (!this.surpriseBannerEl) return;
    window.clearTimeout(this.arrivalHideTimer);
    this.surpriseBannerEl.hidden = false;
    this.surpriseBannerEl.style.opacity = "1";
    if (this.surpriseMainEl) {
      this.surpriseMainEl.textContent = mainText;
    } else {
      this.surpriseBannerEl.textContent = subText ? `${mainText} ${subText}` : mainText;
    }
    if (this.surpriseSubEl) {
      this.surpriseSubEl.textContent = subText;
      this.surpriseSubEl.hidden = !subText;
    }
  }

  markZoneExplored(zoneId) {
    if (this.exploredZones.has(zoneId)) return;
    this.exploredZones.add(zoneId);

    if (this.exploredZones.size === MEMORY_ZONES.length && !this.sanctuaryUnlocked) {
      this.sanctuaryUnlocked = true;
      this.hall.unlockSanctuary();
      this.showGuidanceBanner(
        "✨ All memories explored! A little surprise awaits you ahead...",
        "Follow the arrow to continue your journey →"
      );
      if (this.nextStageCompassEl) {
        window.clearTimeout(this.compassHideTimer);
        this.nextStageCompassEl.hidden = false;
        this.nextStageCompassEl.classList.remove("is-fading-out");
        if (this.characters) {
          this.compassAngleDeg = computeNextStageArrowAngleDeg(
            this.characters.getPlayerPosition(),
            NEXT_STAGE_TARGET,
            this.cameraYaw
          );
          if (this.nextStageArrowEl) {
            this.nextStageArrowEl.style.transform = `rotate(${this.compassAngleDeg.toFixed(1)}deg)`;
          }
        }
      }
    }
  }

  setRecipientGender(gender) {
    this.recipientGender = String(gender || "").trim().toLowerCase() === "male" ? "male" : "female";
    this.characters?.setRecipientGender(this.recipientGender);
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
    const pz = this.characters.getPlayerPosition().z;
    for (const z of MEMORY_ZONES) {
      const d = Math.abs(pz - z.zCenter);
      if (d < 3.6) {
        this.markZoneExplored(z.id);
      }
    }

    if (!this.sanctuaryUnlocked && pz < -27.5 && this.surpriseBannerEl) {
      this.showGuidanceBanner(
        `Explore all 5 memory areas to unlock what awaits ahead (${this.exploredZones.size}/5)`
      );
    } else if (!this.sanctuaryUnlocked && this.surpriseBannerEl && pz > -26) {
      this.surpriseBannerEl.hidden = true;
    }

    if (
      this.sanctuaryUnlocked &&
      this.characters.surprisePhase === "exploring" &&
      pz < -34.6
    ) {
      this.joystick.setEnabled(false);
      if (this.framePromptBtn) this.framePromptBtn.hidden = true;

      // Smoothly fade out the direction arrow on arrival and display "You made it! ✨"
      if (this.nextStageCompassEl && !this.nextStageCompassEl.hidden) {
        this.nextStageCompassEl.classList.add("is-fading-out");
        window.clearTimeout(this.compassHideTimer);
        this.compassHideTimer = window.setTimeout(() => {
          if (this.nextStageCompassEl) this.nextStageCompassEl.hidden = true;
        }, 560);
      }
      this.showGuidanceBanner("You made it! ✨");
      this.arrivalHideTimer = window.setTimeout(() => {
        if (this.surpriseBannerEl) {
          this.surpriseBannerEl.style.opacity = "0";
          window.setTimeout(() => {
            if (this.surpriseBannerEl && this.characters?.surprisePhase !== "exploring") {
              this.surpriseBannerEl.hidden = true;
            }
          }, 460);
        }
      }, 2400);

      // Gently align 360 camera toward romantic 3/4 view when proposal starts
      this.targetCameraYaw = 0.65;
      this.targetCameraPitch = 0.24;
      this.targetCameraDistance = window.innerWidth / Math.max(1, window.innerHeight) < 0.85 ? 4.8 : 3.7;

      this.characters.startProposalSequence(
        () => {
          this.celebrationModal.showProposalPanel();
        },
        () => {
          // Step 1: Smoothly turn OFF normal hall lights first
          this.hall?.setProposalNightMode(true);
          // Step 2: Activate fireflies as proposal stage lights bloom ON
          window.clearTimeout(this.fireflyDelayTimer);
          this.fireflyDelayTimer = window.setTimeout(() => {
            if (this.fireflies && this.characters && this.characters.surprisePhase !== "exploring") {
              const mid = this.characters.girlPos
                .clone()
                .add(this.characters.boyPos)
                .multiplyScalar(0.5);
              mid.y = 0.85;
              this.fireflies.setCenter(new THREE.Vector3(0, 0, -36.5), mid);
              this.fireflies.setActive(true);
            }
          }, 420);
          this.audio.playCelebrationChime();
        }
      );
    }
  }

  updateNextStageCompass(dt) {
    if (
      !this.nextStageCompassEl ||
      !this.nextStageArrowEl ||
      this.nextStageCompassEl.hidden ||
      this.nextStageCompassEl.classList.contains("is-fading-out") ||
      !this.characters ||
      this.characters.surprisePhase !== "exploring"
    ) {
      return;
    }

    const targetDeg = computeNextStageArrowAngleDeg(
      this.characters.getPlayerPosition(),
      NEXT_STAGE_TARGET,
      this.cameraYaw
    );
    let diff = ((targetDeg - this.compassAngleDeg + 180) % 360 + 360) % 360 - 180;
    if (diff < -180) diff += 360;
    const smooth = 1 - Math.exp(-12 * dt);
    this.compassAngleDeg += diff * smooth;
    this.nextStageArrowEl.style.transform = `rotate(${this.compassAngleDeg.toFixed(1)}deg)`;
  }

  updateCamera(dt) {
    const smooth = 1 - Math.exp(-10 * dt);
    this.cameraYaw += (this.targetCameraYaw - this.cameraYaw) * smooth;
    this.cameraPitch += (this.targetCameraPitch - this.cameraPitch) * smooth;
    this.cameraDistance += (this.targetCameraDistance - this.cameraDistance) * smooth;

    const playerPos = this.characters.getPlayerPosition();
    const companionPos = this.characters.getCompanionPosition();
    const camMetrics = getViewportMetrics(window);
    const camCfg = computeResponsiveCameraSettings(camMetrics, this.isMobileClient);
    let safeDesiredPos;

    if (this.characters.surprisePhase === "outside_waiting") {
      this._desiredTarget.set(0, 1.85, 16.0);
      safeDesiredPos = this._rawDesiredPos.set(0.45, 2.3, camCfg.outsideZ);
    } else if (this.characters.surprisePhase === "entering_hall") {
      this._desiredTarget.set(playerPos.x, 1.35, playerPos.z - 0.9);
      safeDesiredPos = this._rawDesiredPos.set(
        playerPos.x * 0.55,
        2.55,
        playerPos.z + camCfg.enteringOffsetZ
      );
    } else {
      if (this.characters.surprisePhase !== "exploring") {
        const midX = (playerPos.x + companionPos.x) * 0.5;
        const midZ = (playerPos.z + companionPos.z) * 0.5;
        this._desiredTarget.set(midX, 0.92, midZ);
      } else {
        this._desiredTarget.set(playerPos.x, camCfg.targetY, playerPos.z);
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

    const { width, height } = getViewportMetrics(window);
    const x = (this._projVec.x * 0.5 + 0.5) * width;
    const y = (-this._projVec.y * 0.5 + 0.5) * height;
    badgeEl.style.opacity = "1";
    badgeEl.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%)`;
  }

  projectProposalAnchor() {
    if (!this.celebrationModal || !this.camera || !this.characters) return;
    if (this.characters.surprisePhase !== "completed") return;
    this._projVec.copy(this.characters.getGiftWorldPosition());
    this._projVec.y += 0.55;
    this._projVec.project(this.camera);
    const { width, height } = getViewportMetrics(window);
    const x = (this._projVec.x * 0.5 + 0.5) * width;
    const y = (-this._projVec.y * 0.5 + 0.5) * height;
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
      if (avgFps < 30) {
        this._fpsWindow.downgraded = true;
        this.quality = stepDownQualityTier(this.quality.tier);
        const { width, height } = getViewportMetrics(window);
        this.renderer.setPixelRatio(
          Math.min(window.devicePixelRatio || 1, this.quality.maxPixelRatio)
        );
        this.renderer.shadowMap.enabled = Boolean(this.quality.shadowsEnabled);
        this.hall?.disablePlanarReflection?.();
        this.renderer.setSize(width, height, false);
      }
    }
  }

  onResize() {
    this.updateMobileOrientationGate();
    if (!this.renderer || !this.camera) return;
    const metrics = getViewportMetrics(window);
    const { width, height, aspect } = metrics;
    const camCfg = computeResponsiveCameraSettings(metrics, this.isMobileClient);
    this.camera.fov = camCfg.fov;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    if (this.characters?.surprisePhase === "exploring") {
      this.targetCameraDistance = camCfg.distance;
      this.targetCameraPitch = camCfg.pitch;
    }
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, this.quality.maxPixelRatio)
    );
    this.renderer.setSize(width, height, false);
    if (this.characters && this.scene) {
      this.projectBadge(this.characters.getPlayerPosition(), this.badgeYouEl);
      this.projectBadge(this.characters.getCompanionPosition(), this.badgeMeEl);
      this.projectProposalAnchor();
    }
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
          this.joystick.setEnabled(!this.isBlockedByPortrait);
          this.audio.playCelebrationChime();
        });
      }

      const inputVec = this.joystick.getInputVector();
      this.characters.update(dt, inputVec, this.cameraYaw);
      const activePlayerPos = this.characters.getPlayerPosition();
      if (this.entranceDoor.sparkPoints) {
        this.entranceDoor.sparkPoints.visible =
          this.entranceDoor.isOpening || activePlayerPos.z > 5;
      }
      this.entranceDoor.update(dt, timeSec);
      this.hall.update(timeSec, this.camera.position.z, dt);
      if ("environmentIntensity" in this.scene && this.hall) {
        const d = this.hall.proposalDimFactor || 0;
        const dimEase = d * d * (3 - 2 * d);
        this.scene.environmentIntensity = 0.58 * (1 - dimEase * 0.88);
      }
      if (this.fireflies && this.characters) {
        const coupleMid = this._coupleMidVec
          .copy(this.characters.girlPos)
          .add(this.characters.boyPos)
          .multiplyScalar(0.5);
        coupleMid.y = 0.85;
        this.fireflies.setCenter(null, coupleMid);
        this.fireflies.update(dt, timeSec);
      }
      this.floralDecor.update(dt, timeSec, this.camera.position);
      this.butterflies.update(timeSec, this.camera.position.z);
      this.celebration3D.update(dt, timeSec);
      this.monitorPerformance(dt);

      this.frames.ensureLazyLoaded(activePlayerPos);
      if (this.characters.surprisePhase === "exploring" && !this.photoViewer.isOpen()) {
        this.nearestFrame = this.frames.findNearestInRange(activePlayerPos);
        if (this.nearestFrame && this.framePromptBtn) {
          this.framePromptBtn.hidden = false;
          const promptLabel = this.framePromptBtn.querySelector("span");
          if (promptLabel) {
            promptLabel.textContent =
              this.nearestFrame.mediaType === "video" ? "▶ Watch Memory Video" : "✨ View Memory";
          }
          if (this.framePromptTitleEl) {
            this.framePromptTitleEl.textContent = this.nearestFrame.src ? this.nearestFrame.title : "";
          }
        } else if (this.framePromptBtn) {
          this.framePromptBtn.hidden = true;
        }
      }

      this.updateZoneProgress();
      this.updateNextStageCompass(dt);
      this.updateCamera(dt);

      this.renderer.render(this.scene, this.camera);
      this.projectBadge(this.characters.getPlayerPosition(), this.badgeYouEl);
      this.projectBadge(this.characters.getCompanionPosition(), this.badgeMeEl);
      this.projectProposalAnchor();

      this.rafId = window.requestAnimationFrame(loop);
    };

    this.rafId = window.requestAnimationFrame(loop);
  }
}

if (typeof document !== "undefined") {
  const bootstrapWorld = async () => {
    if (window.__olwWorldBootstrapped) return;
    window.__olwWorldBootstrapped = true;
    if (window.__ENTRY_GATE_PASSED__ === false) return;
    try {
      if (isReviewMode()) {
        const reviewCustomization = await fetchTemporaryReviewSite();
        const experience = new MemoryWorldExperience(reviewCustomization);
        subscribeTemporaryReviewUpdates((nextDraft) => {
          const nextOverrides = applyCustomerToWorldDocument(document, nextDraft);
          experience.setRecipientGender(nextOverrides?.recipientGender);
          if (nextDraft?.music?.url && experience.audio) {
            experience.audio.customTrackUrl = nextDraft.music.url;
            if (experience.audio.audioEl) {
              experience.audio.audioEl.src = nextDraft.music.url;
            }
          }
        });
        window.addEventListener("pagehide", cleanupReviewObjectUrls);
        return;
      }
      const slug = extractPublicSiteSlug();
      const customization = slug ? await fetchPublicCustomerSite(slug) : null;
      new MemoryWorldExperience(customization);
    } catch (err) {
      console.error("Failed to initialize customized birthday world:", err);
      new MemoryWorldExperience(null);
    }
  };

  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", bootstrapWorld, { once: true });
  } else {
    bootstrapWorld();
  }
}
