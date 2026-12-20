import { createLoveEngine } from "./loveEngine.js";
import { createParticleSystem } from "./particles.js";
import { getSharedAmbientAudio } from "./AmbientAudio.js";
import {
  applyCustomerToEntryDocument,
  extractPublicSiteSlug,
  fetchPublicCustomerSite,
  fetchTemporaryReviewSite,
  isReviewMode,
} from "./publicSiteLoader.js";
import { clearEntryGateAccess, grantEntryGateAccess } from "./entryGate.js";

const RING_RADIUS = 134;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function initLoveEntry() {
  const glassStage = document.querySelector(".glass-stage");
  const heartButton = document.getElementById("heart-button");
  const progressRingFill = document.getElementById("progress-ring-fill");
  const progressBarMiniFill = document.getElementById("progress-bar-mini-fill");
  const percentageEl = document.getElementById("love-percentage");
  const percentageValueEl = document.getElementById("percentage-value");
  const instructionTextEl = document.getElementById("instruction-text");
  const unlockPanelEl = document.getElementById("unlock-panel");
  const particleCanvas = document.getElementById("particle-canvas");

  if (!heartButton || !progressRingFill || !percentageValueEl) {
    return () => {};
  }

  clearEntryGateAccess();

  const prefersReducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const engine = createLoveEngine();
  const particles = createParticleSystem(particleCanvas, {
    reducedMotion: prefersReducedMotion,
  });
  const soundBtn = document.getElementById("entry-sound-btn");
  const bgAudio = soundBtn || typeof Audio !== "undefined" ? getSharedAmbientAudio() : null;
  if (bgAudio) {
    bgAudio.bindToggleButtons([soundBtn]);
    bgAudio.initAutoplay();
  }

  const enterBtn = document.getElementById("enter-world-btn");
  const reviewMode = typeof window !== "undefined" ? isReviewMode(window.location) : false;
  const publicSlug = !reviewMode && typeof window !== "undefined" ? extractPublicSiteSlug(window.location) : null;

  const applyEntryCustomization = (data) => {
    if (!data) return;
    applyCustomerToEntryDocument(document, data);
    if (data?.music?.url && bgAudio) {
      bgAudio.setCustomTrackUrl?.(data.music.url);
    }
  };

  if (reviewMode) {
    const reviewUrl = new URL("/review/world.html", window.location.origin);
    const scope = new URLSearchParams(window.location.search || "").get("scope");
    if (scope) reviewUrl.searchParams.set("scope", scope);
    enterBtn?.setAttribute?.("href", `${reviewUrl.pathname}${reviewUrl.search}`);
    fetchTemporaryReviewSite().then(applyEntryCustomization);
  } else if (publicSlug) {
    const useWebsitePath = String(window.location?.pathname || "").startsWith("/website/");
    const prefix = useWebsitePath ? "/website" : "/site";
    enterBtn?.setAttribute?.("href", `${prefix}/${encodeURIComponent(publicSlug)}/world.html`);
    fetchPublicCustomerSite(publicSlug).then(applyEntryCustomization);
  }

  function onEnterWorldClick(event) {
    if (!didTriggerUnlock) {
      event?.preventDefault?.();
      return;
    }
    grantEntryGateAccess(reviewMode ? "__review__" : publicSlug);
  }
  enterBtn?.addEventListener?.("click", onEnterWorldClick);

  progressRingFill.style.strokeDasharray = `${RING_CIRCUMFERENCE}`;
  progressRingFill.style.strokeDashoffset = `${RING_CIRCUMFERENCE}`;

  let rafId = 0;
  let tapFeedbackTimer = 0;
  let celebrationTimer = 0;
  let lastFrameMs = performance.now();
  let lastRenderedDisplay = -1;
  let didTriggerUnlock = false;

  function updateHeartCenter() {
    const rect = heartButton.getBoundingClientRect();
    particles.setAmbientCenter(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return rect;
  }

  function triggerTapFeedback(clientX, clientY) {
    const rect = updateHeartCenter();
    const x = Number.isFinite(clientX) ? clientX : rect.left + rect.width / 2;
    const y = Number.isFinite(clientY) ? clientY : rect.top + rect.height / 2;

    particles.emitTapBurst(x, y, 15);

    heartButton.classList.remove("is-tapped");
    // Force style flush so rapid consecutive taps restart the scale impulse.
    void heartButton.offsetWidth;
    heartButton.classList.add("is-tapped");

    if (percentageEl) {
      percentageEl.classList.add("is-pulsing");
    }

    window.clearTimeout(tapFeedbackTimer);
    tapFeedbackTimer = window.setTimeout(() => {
      heartButton.classList.remove("is-tapped");
      if (percentageEl) {
        percentageEl.classList.remove("is-pulsing");
      }
    }, 150);
  }

  function handleUnlock() {
    if (didTriggerUnlock) return;
    didTriggerUnlock = true;

    const rect = updateHeartCenter();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;

    glassStage?.classList.add("is-unlocked");
    heartButton.classList.add("is-unlocked");
    heartButton.setAttribute("aria-label", "100 percent love unlocked");

    instructionTextEl?.classList.add("is-hidden");
    if (unlockPanelEl) {
      unlockPanelEl.hidden = false;
    }

    particles.emitCelebration(cx, cy);
    celebrationTimer = window.setTimeout(() => {
      particles.emitCelebration(cx, cy);
    }, 450);
  }

  function renderState(snapshot) {
    const ratio = snapshot.value / 100;
    document.documentElement.style.setProperty("--progress", ratio.toFixed(4));

    const offset = RING_CIRCUMFERENCE * (1 - ratio);
    progressRingFill.style.strokeDashoffset = `${offset.toFixed(2)}`;

    if (progressBarMiniFill) {
      progressBarMiniFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
    }

    if (snapshot.displayPercent !== lastRenderedDisplay) {
      lastRenderedDisplay = snapshot.displayPercent;
      percentageValueEl.textContent = String(snapshot.displayPercent);
      if (!snapshot.unlocked) {
        heartButton.setAttribute(
          "aria-label",
          `Tap the red heart to fill the love meter, currently ${snapshot.displayPercent} percent`
        );
      }
    }

    if (snapshot.unlocked) {
      handleUnlock();
    }
  }

  function onPointerDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    if (engine.getSnapshot().unlocked) return;

    engine.registerTap(performance.now());
    triggerTapFeedback(event.clientX, event.clientY);
  }

  function onClick(event) {
    // Handle keyboard activation (Enter / Space produces detail === 0) without double-counting pointer taps.
    if (event.detail !== 0) return;
    if (engine.getSnapshot().unlocked) return;

    engine.registerTap(performance.now());
    triggerTapFeedback();
  }

  function tick(nowMs) {
    if (document.hidden) {
      rafId = window.requestAnimationFrame(tick);
      return;
    }
    const dtSeconds = (nowMs - lastFrameMs) / 1000;
    lastFrameMs = nowMs;

    const snapshot = engine.step(nowMs, dtSeconds);
    renderState(snapshot);
    particles.step(nowMs, dtSeconds);

    rafId = window.requestAnimationFrame(tick);
  }

  function onResize() {
    updateHeartCenter();
  }

  updateHeartCenter();
  heartButton.addEventListener("pointerdown", onPointerDown);
  heartButton.addEventListener("click", onClick);
  window.addEventListener("resize", onResize);
  rafId = window.requestAnimationFrame(tick);

  function cleanup() {
    window.cancelAnimationFrame(rafId);
    window.clearTimeout(tapFeedbackTimer);
    window.clearTimeout(celebrationTimer);
    heartButton.removeEventListener("pointerdown", onPointerDown);
    heartButton.removeEventListener("click", onClick);
    enterBtn?.removeEventListener?.("click", onEnterWorldClick);
    window.removeEventListener("resize", onResize);
    bgAudio?.persistState(true);
    particles.destroy();
  }

  window.addEventListener("pagehide", cleanup, { once: true });
  return cleanup;
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      initLoveEntry();
    });
  } else {
    initLoveEntry();
  }
}

