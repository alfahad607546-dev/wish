import { CELEBRATION_CONTENT } from "../config/worldConfig.js";
import { CelebrationEffects } from "../animations/celebrationEffects.js";

/**
 * Computes a bounded playful offset (dx, dy) for the NO button so it never
 * leaves the visible screen or overlaps the fixed YES button.
 */
export function computeSafeEvasiveOffset({
  noRect,
  yesRect,
  viewportWidth,
  viewportHeight,
  currentOffset = { x: 0, y: 0 },
  attemptSeed = Math.random(),
}) {
  const pad = 16;
  const baseLeft = noRect.left - currentOffset.x;
  const baseTop = noRect.top - currentOffset.y;

  const minDx = pad - baseLeft;
  const maxDx = viewportWidth - pad - (baseLeft + noRect.width);
  const minDy = Math.max(-95, pad - baseTop);
  const maxDy = Math.min(95, viewportHeight - pad - (baseTop + noRect.height));

  const candidates = [
    { x: 78, y: -42 },
    { x: -72, y: -46 },
    { x: 64, y: 42 },
    { x: -64, y: 44 },
    { x: 96, y: 8 },
  ];

  const startIdx = Math.floor(attemptSeed * candidates.length) % candidates.length;
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[(startIdx + i) % candidates.length];
    const dx = Math.max(minDx, Math.min(maxDx, c.x));
    const dy = Math.max(minDy, Math.min(maxDy, c.y));

    if (Math.hypot(dx - currentOffset.x, dy - currentOffset.y) < 28) continue;

    // Avoid overlapping YES button
    if (yesRect) {
      const nextBox = {
        left: baseLeft + dx,
        right: baseLeft + dx + noRect.width,
        top: baseTop + dy,
        bottom: baseTop + dy + noRect.height,
      };
      const overlapsYes =
        nextBox.left < yesRect.right + 10 &&
        nextBox.right > yesRect.left - 10 &&
        nextBox.top < yesRect.bottom + 10 &&
        nextBox.bottom > yesRect.top - 10;
      if (overlapsYes) continue;
    }

    return { x: Math.round(dx), y: Math.round(dy) };
  }

  return {
    x: Math.round(Math.max(minDx, Math.min(maxDx, 52))),
    y: Math.round(Math.max(minDy, Math.min(maxDy, -32))),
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
    this.returnProposalBtn = gentleDeclineEl?.querySelector("#return-proposal-btn");
    this.exploreMoreBtn = gentleDeclineEl?.querySelector("#explore-more-btn");

    this.grandHeadlineEl = celebrationOverlayEl?.querySelector("#celebration-grand-headline");
    this.birthdayCardEl = celebrationOverlayEl?.querySelector("#celebration-card");
    this.finalInputEl = celebrationOverlayEl?.querySelector("#final-birthday-input");
    this.revisitBtn = celebrationOverlayEl?.querySelector("#revisit-hall-btn");

    const canvas = celebrationOverlayEl?.querySelector("#celebration-canvas");
    const butterfliesHost = celebrationOverlayEl?.querySelector("#celebration-butterflies");
    this.effects = new CelebrationEffects(canvas, butterfliesHost);

    this.noOffset = { x: 0, y: 0 };
    this.noDodgeCount = 0;
    this.maxDodges = 3;
    this.revealTimer = 0;

    this.bindEvents();
  }

  bindEvents() {
    if (this.finalInputEl) {
      try {
        this.finalInputEl.value =
          window.localStorage?.getItem(CELEBRATION_CONTENT.storageKey) ||
          CELEBRATION_CONTENT.defaultFinalMessage;
      } catch {
        this.finalInputEl.value = CELEBRATION_CONTENT.defaultFinalMessage;
      }
      this.finalInputEl.addEventListener("input", () => {
        try {
          window.localStorage?.setItem(CELEBRATION_CONTENT.storageKey, this.finalInputEl.value);
        } catch {}
      });
    }

    // Playful evasive NO button on desktop hover & initial mobile taps while keeping it selectable
    this.noBtn?.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "mouse" && this.noDodgeCount < this.maxDodges) {
        this.dodgeNoButton();
      }
    });

    this.noBtn?.addEventListener("click", (e) => {
      // Allow keyboard activation directly; on pointer tap, dodge up to 2 times playfully first
      if (e.detail > 0 && this.noDodgeCount < 2) {
        e.preventDefault();
        this.dodgeNoButton();
        return;
      }
      this.showGentleDecline();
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

  dodgeNoButton() {
    if (!this.noBtn) return;
    this.noDodgeCount += 1;
    const next = computeSafeEvasiveOffset({
      noRect: this.noBtn.getBoundingClientRect(),
      yesRect: this.yesBtn?.getBoundingClientRect(),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      currentOffset: this.noOffset,
    });
    this.noOffset = next;
    this.noBtn.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`;
  }

  resetNoButton() {
    this.noOffset = { x: 0, y: 0 };
    this.noDodgeCount = 0;
    if (this.noBtn) {
      this.noBtn.style.transform = "translate3d(0px, 0px, 0)";
    }
  }

  updateGiftAnchor(screenX, screenY) {
    if (!this.proposalPanelEl || this.proposalPanelEl.hidden) return;
    const clampedX = Math.max(175, Math.min(window.innerWidth - 175, screenX));
    const clampedY = Math.max(210, Math.min(window.innerHeight * 0.56, screenY));
    this.proposalPanelEl.style.left = `${clampedX.toFixed(1)}px`;
    this.proposalPanelEl.style.top = `${clampedY.toFixed(1)}px`;
  }

  showProposalPanel() {
    this.resetNoButton();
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
    this.effects.stop();
  }
}
