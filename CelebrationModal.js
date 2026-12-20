import { CelebrationEffects } from "./celebrationEffects.js";

/**
 * Computes a bounded playful offset (dx, dy) for the NO button so it never
 * leaves the visible proposal card or viewport, never overlaps YES, and
 * stays clear of the visitor's cursor or finger across repeated escape attempts.
 */
export function computeSafeEvasiveOffset({
  noRect,
  yesRect,
  boundsRect = null,
  viewportWidth,
  viewportHeight,
  currentOffset = { x: 0, y: 0 },
  pointerX = null,
  pointerY = null,
  attemptSeed = Math.random(),
}) {
  const viewPad = 16;
  const cardPad = boundsRect ? 12 : viewPad;
  const boundLeft = Math.max(viewPad, (boundsRect?.left ?? 0) + cardPad);
  const boundTop = Math.max(viewPad, (boundsRect?.top ?? 0) + cardPad);
  const boundRight = Math.min(
    viewportWidth - viewPad,
    (boundsRect?.right ?? viewportWidth) - cardPad
  );
  const boundBottom = Math.min(
    viewportHeight - viewPad,
    (boundsRect?.bottom ?? viewportHeight) - cardPad
  );

  const baseLeft = noRect.left - currentOffset.x;
  const baseTop = noRect.top - currentOffset.y;

  const minDx = boundLeft - baseLeft;
  const maxDx = Math.max(minDx, boundRight - (baseLeft + noRect.width));
  const minDy = boundTop - baseTop;
  const maxDy = Math.max(minDy, boundBottom - (baseTop + noRect.height));

  // Rich multi-directional offsets + clamped grid candidates so NO always finds a clean escape spot
  const candidates = [
    { x: 48, y: -38 },
    { x: -120, y: -38 },
    { x: 42, y: 38 },
    { x: -130, y: 36 },
    { x: -55, y: -44 },
    { x: -55, y: 42 },
    { x: 64, y: 0 },
    { x: -165, y: -6 },
    { x: 18, y: -46 },
    { x: -95, y: 0 },
    { x: minDx, y: minDy },
    { x: maxDx, y: maxDy },
    { x: minDx, y: maxDy },
    { x: maxDx, y: minDy },
  ];

  const isOverlapYes = (dx, dy) => {
    if (!yesRect) return false;
    const nextBox = {
      left: baseLeft + dx,
      right: baseLeft + dx + noRect.width,
      top: baseTop + dy,
      bottom: baseTop + dy + noRect.height,
    };
    return (
      nextBox.left < yesRect.right + 12 &&
      nextBox.right > yesRect.left - 12 &&
      nextBox.top < yesRect.bottom + 10 &&
      nextBox.bottom > yesRect.top - 10
    );
  };

  const startIdx = Math.floor(attemptSeed * candidates.length) % candidates.length;
  const validCandidates = [];

  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[(startIdx + i) % candidates.length];
    const dx = Math.max(minDx, Math.min(maxDx, c.x));
    const dy = Math.max(minDy, Math.min(maxDy, c.y));

    if (isOverlapYes(dx, dy)) continue;
    const moveDist = Math.hypot(dx - currentOffset.x, dy - currentOffset.y);
    if (moveDist < 26) continue;

    let pointerDist = 120;
    if (Number.isFinite(pointerX) && Number.isFinite(pointerY)) {
      const cx = baseLeft + dx + noRect.width * 0.5;
      const cy = baseTop + dy + noRect.height * 0.5;
      pointerDist = Math.hypot(cx - pointerX, cy - pointerY);
      if (pointerDist < 48) continue;
    }

    const score = pointerDist + Math.min(moveDist, 95) * 0.45;
    validCandidates.push({ x: Math.round(dx), y: Math.round(dy), score });
  }

  if (validCandidates.length > 0) {
    validCandidates.sort((a, b) => b.score - a.score);
    const poolSize = Math.min(3, validCandidates.length);
    const pickIdx = Math.floor(attemptSeed * poolSize) % poolSize;
    const chosen = validCandidates[pickIdx];
    return { x: chosen.x, y: chosen.y };
  }

  // Fallback sweep across safe bounds avoiding YES and pointer
  for (let gx = 0; gx <= 4; gx += 1) {
    for (let gy = 0; gy <= 3; gy += 1) {
      const dx = minDx + ((maxDx - minDx) * gx) / 4;
      const dy = minDy + ((maxDy - minDy) * gy) / 3;
      if (isOverlapYes(dx, dy)) continue;
      if (Math.hypot(dx - currentOffset.x, dy - currentOffset.y) < 16) continue;
      return { x: Math.round(dx), y: Math.round(dy) };
    }
  }

  return {
    x: Math.round(maxDx),
    y: Math.round(minDy),
  };
}

export class CelebrationModal {
  constructor({
    proposalPanelEl,
    gentleDeclineEl,
    celebrationOverlayEl,
    onYesCelebration,
    onReturnToProposal,
    onReplayHall,
    audio,
  } = {}) {
    this.proposalPanelEl = proposalPanelEl;
    this.gentleDeclineEl = gentleDeclineEl;
    this.celebrationOverlayEl = celebrationOverlayEl;
    this.onYesCelebration = onYesCelebration;
    this.onReturnToProposal = onReturnToProposal;
    this.onReplayHall = onReplayHall;
    this.audio = audio;

    this.yesBtn = proposalPanelEl?.querySelector("#proposal-yes-btn");
    this.noBtn = proposalPanelEl?.querySelector("#proposal-no-btn");
    this.actionsEl = proposalPanelEl?.querySelector(".proposal-actions");
    this.returnProposalBtn = gentleDeclineEl?.querySelector("#return-proposal-btn");
    this.exploreMoreBtn = gentleDeclineEl?.querySelector("#explore-more-btn");

    this.grandHeadlineEl = celebrationOverlayEl?.querySelector("#celebration-grand-headline");
    this.birthdayCardEl = celebrationOverlayEl?.querySelector("#celebration-card");
    this.revisitBtn = celebrationOverlayEl?.querySelector("#revisit-hall-btn");

    const canvas = celebrationOverlayEl?.querySelector("#celebration-canvas");
    const butterfliesHost = celebrationOverlayEl?.querySelector("#celebration-butterflies");
    this.effects = new CelebrationEffects(canvas, butterfliesHost);

    this.noOffset = { x: 0, y: 0 };
    this.noTiltDeg = 0;
    this.lastDodgeMs = 0;
    this.revealTimer = 0;
    this.cleanups = [];

    this.bindEvents();
  }

  isPointerNearNoButton(clientX, clientY, margin = 36) {
    if (!this.noBtn || !this.proposalPanelEl || this.proposalPanelEl.hidden) return false;
    const r = this.noBtn.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    return (
      clientX >= r.left - margin &&
      clientX <= r.right + margin &&
      clientY >= r.top - margin &&
      clientY <= r.bottom + margin
    );
  }

  bindEvents() {
    // Continuous mouse/pointer escape on hover, entry, move proximity, or click
    const onNoEnter = (e) => {
      this.dodgeNoButton(e.clientX, e.clientY, true);
    };
    const onNoPointerDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.dodgeNoButton(e.clientX, e.clientY, true);
    };
    const onNoTouchStart = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const t = e.touches?.[0];
      this.dodgeNoButton(t?.clientX, t?.clientY, true);
    };
    const onNoClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.dodgeNoButton(e.clientX, e.clientY, true);
    };

    this.noBtn?.addEventListener("pointerenter", onNoEnter);
    this.noBtn?.addEventListener("pointerdown", onNoPointerDown);
    this.noBtn?.addEventListener("touchstart", onNoTouchStart, { passive: false });
    this.noBtn?.addEventListener("click", onNoClick);

    const onPanelPointerMove = (e) => {
      if (!this.proposalPanelEl || this.proposalPanelEl.hidden) return;
      // Never dodge if user is directly over the YES button
      if (e.target === this.yesBtn || this.yesBtn?.contains(e.target)) return;
      if (this.isPointerNearNoButton(e.clientX, e.clientY, 34)) {
        this.dodgeNoButton(e.clientX, e.clientY, false);
      }
    };

    const onPanelTouchMove = (e) => {
      if (!this.proposalPanelEl || this.proposalPanelEl.hidden) return;
      const t = e.touches?.[0];
      if (!t) return;
      if (this.isPointerNearNoButton(t.clientX, t.clientY, 44)) {
        e.preventDefault();
        this.dodgeNoButton(t.clientX, t.clientY, false);
      }
    };

    this.proposalPanelEl?.addEventListener("pointermove", onPanelPointerMove);
    this.proposalPanelEl?.addEventListener("touchmove", onPanelTouchMove, { passive: false });

    this.cleanups.push(() => {
      this.noBtn?.removeEventListener("pointerenter", onNoEnter);
      this.noBtn?.removeEventListener("pointerdown", onNoPointerDown);
      this.noBtn?.removeEventListener("touchstart", onNoTouchStart);
      this.noBtn?.removeEventListener("click", onNoClick);
      this.proposalPanelEl?.removeEventListener("pointermove", onPanelPointerMove);
      this.proposalPanelEl?.removeEventListener("touchmove", onPanelTouchMove);
    });

    this.yesBtn?.addEventListener("click", () => {
      this.yesBtn.classList.add("is-clicked");
      window.setTimeout(() => {
        this.yesBtn.classList.remove("is-clicked");
        this.showGrandCelebration();
      }, 280);
    });

    this.returnProposalBtn?.addEventListener("click", () => {
      if (this.gentleDeclineEl) {
        this.gentleDeclineEl.classList.remove("is-visible");
        this.gentleDeclineEl.hidden = true;
      }
      this.resetNoButton();
      this.onReturnToProposal?.();
    });

    this.exploreMoreBtn?.addEventListener("click", () => {
      this.hideAll();
      this.onReplayHall?.();
    });

    this.revisitBtn?.addEventListener("click", () => {
      this.hideAll();
      this.onReplayHall?.();
    });
  }

  getStaticButtonRect(btn, appliedOffset = { x: 0, y: 0 }) {
    if (!btn) return null;
    const parent = btn.offsetParent;
    if (parent && typeof parent.getBoundingClientRect === "function") {
      const pRect = parent.getBoundingClientRect();
      const left = pRect.left + btn.offsetLeft + appliedOffset.x;
      const top = pRect.top + btn.offsetTop + appliedOffset.y;
      const width = btn.offsetWidth || btn.getBoundingClientRect().width;
      const height = btn.offsetHeight || btn.getBoundingClientRect().height;
      return { left, top, right: left + width, bottom: top + height, width, height };
    }
    return btn.getBoundingClientRect();
  }

  dodgeNoButton(pointerX = null, pointerY = null, immediate = false) {
    if (!this.noBtn || !this.proposalPanelEl || this.proposalPanelEl.hidden) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (!immediate && now - this.lastDodgeMs < 85) return;
    this.lastDodgeMs = now;

    const next = computeSafeEvasiveOffset({
      noRect: this.getStaticButtonRect(this.noBtn, this.noOffset),
      yesRect: this.getStaticButtonRect(this.yesBtn),
      boundsRect: (this.actionsEl || this.proposalPanelEl).getBoundingClientRect(),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      currentOffset: this.noOffset,
      pointerX,
      pointerY,
    });
    this.noOffset = next;
    this.noTiltDeg = (Math.random() > 0.5 ? 1 : -1) * (4 + Math.round(Math.random() * 5));
    this.noBtn.style.transform = `translate3d(${next.x}px, ${next.y}px, 0) rotate(${this.noTiltDeg}deg)`;
  }

  resetNoButton() {
    this.noOffset = { x: 0, y: 0 };
    this.noTiltDeg = 0;
    this.lastDodgeMs = 0;
    if (this.noBtn) {
      this.noBtn.style.transform = "translate3d(0px, 0px, 0)";
    }
  }

  updateGiftAnchor(screenX, screenY) {
    if (!this.proposalPanelEl || this.proposalPanelEl.hidden) return;
    const vw = Math.max(1, window.innerWidth || 800);
    const vh = Math.max(1, window.innerHeight || 600);
    const halfW = Math.min(vw * 0.46, Math.max(140, (this.proposalPanelEl.offsetWidth || 370) * 0.5 + 10));
    const panelH = this.proposalPanelEl.offsetHeight || 220;
    const clampedX = Math.max(halfW, Math.min(vw - halfW, screenX));
    const minY = Math.min(245, Math.min(vh - 16, panelH + 14));
    const maxY = Math.max(minY, vh * 0.68);
    const clampedY = Math.max(minY, Math.min(maxY, screenY));
    this.proposalPanelEl.style.left = `${clampedX.toFixed(1)}px`;
    this.proposalPanelEl.style.top = `${clampedY.toFixed(1)}px`;
  }

  showProposalPanel() {
    this.resetNoButton();
    if (this.celebrationOverlayEl) {
      this.celebrationOverlayEl.classList.remove("is-visible");
      this.celebrationOverlayEl.hidden = true;
    }
    if (this.gentleDeclineEl) {
      this.gentleDeclineEl.hidden = true;
      this.gentleDeclineEl.classList.remove("is-visible");
    }
    if (this.proposalPanelEl) {
      this.proposalPanelEl.hidden = false;
      requestAnimationFrame(() => this.proposalPanelEl.classList.add("is-visible"));
    }
    this.audio?.playCelebrationChime();
  }

  showGentleDecline() {
    if (this.proposalPanelEl) {
      this.proposalPanelEl.classList.remove("is-visible");
      this.proposalPanelEl.hidden = true;
    }
    if (this.gentleDeclineEl) {
      this.gentleDeclineEl.hidden = false;
      requestAnimationFrame(() => this.gentleDeclineEl.classList.add("is-visible"));
    }
  }

  showGrandCelebration() {
    if (this.proposalPanelEl) {
      this.proposalPanelEl.classList.remove("is-visible");
      this.proposalPanelEl.hidden = true;
    }
    if (this.celebrationOverlayEl) {
      this.celebrationOverlayEl.hidden = false;
      requestAnimationFrame(() => this.celebrationOverlayEl.classList.add("is-visible"));
    }
    if (this.grandHeadlineEl) {
      this.grandHeadlineEl.hidden = false;
    }
    if (this.birthdayCardEl) {
      this.birthdayCardEl.classList.remove("is-revealed");
    }

    this.onYesCelebration?.();
    this.effects.start();
    this.audio?.playCelebrationChime();

    window.clearTimeout(this.revealTimer);
    this.revealTimer = window.setTimeout(() => {
      if (this.birthdayCardEl) {
        this.birthdayCardEl.classList.add("is-revealed");
      }
      this.audio?.playCelebrationChime();
    }, 2200);
  }

  hideAll() {
    window.clearTimeout(this.revealTimer);
    this.effects.stop();
    this.resetNoButton();
    if (this.proposalPanelEl) {
      this.proposalPanelEl.classList.remove("is-visible");
      this.proposalPanelEl.hidden = true;
    }
    if (this.gentleDeclineEl) {
      this.gentleDeclineEl.classList.remove("is-visible");
      this.gentleDeclineEl.hidden = true;
    }
    if (this.celebrationOverlayEl) {
      this.celebrationOverlayEl.classList.remove("is-visible");
      this.celebrationOverlayEl.hidden = true;
    }
  }

  destroy() {
    window.clearTimeout(this.revealTimer);
    this.cleanups.forEach((fn) => fn());
    this.cleanups = [];
    this.effects.stop();
  }
}
