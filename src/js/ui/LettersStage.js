import { launchLetterButterflies, spawnCardSparkles } from "../animations/cardEffects.js";
import { BirthdayButterflyExperience } from "../animations/BirthdayButterfly.js";

export class LettersStage {
  constructor(rootEl, { onEnterWorld, audio } = {}) {
    this.rootEl = rootEl;
    this.onEnterWorld = onEnterWorld;
    this.audio = audio;
    this.flipLocks = new Map();
    this.opened = new Set();
    this.cleanups = [];
    this.butterflyCleanup = null;

    this.overlayEl = document.getElementById("butterfly-overlay");
    this.birthdayButterfly = new BirthdayButterflyExperience({
      stageEl: this.rootEl,
      overlayEl: document.getElementById("birthday-butterfly-stage"),
      headingEl: document.getElementById("birthday-name"),
    });
    this.bindCards();
  }

  bindCards() {
    const cards = this.rootEl?.querySelectorAll("[data-letter-card]") || [];
    cards.forEach((card) => {
      const id = card.getAttribute("data-letter-card");
      const onActivate = (e) => {
        if (e.target.closest("button, a")) return;
        this.flipCard(card, id);
      };
      const onKey = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          this.flipCard(card, id);
        }
      };
      card.addEventListener("click", onActivate);
      card.addEventListener("keydown", onKey);
      this.cleanups.push(() => {
        card.removeEventListener("click", onActivate);
        card.removeEventListener("keydown", onKey);
      });
    });

    const enterBtn = document.getElementById("enter-our-world-btn");
    if (enterBtn) {
      const onEnter = (e) => {
        e.stopPropagation();
        this.audio?.playCelebrationChime();
        this.onEnterWorld?.();
      };
      enterBtn.addEventListener("click", onEnter);
      this.cleanups.push(() => enterBtn.removeEventListener("click", onEnter));
    }
  }

  flipCard(cardEl, id) {
    if (!cardEl || this.flipLocks.get(id)) return;
    // Prevent accidental multiple flips while animation is running
    this.flipLocks.set(id, true);
    window.setTimeout(() => this.flipLocks.set(id, false), 860);

    const isFlipped = cardEl.classList.toggle("is-flipped");
    cardEl.setAttribute("aria-expanded", String(isFlipped));
    this.audio?.playCardFlip();

    if (isFlipped && !this.opened.has(id)) {
      this.opened.add(id);
      if (id === "wish") {
        const sparkleHost = cardEl.querySelector("[data-sparkles]");
        const removeSparkles = spawnCardSparkles(sparkleHost, 16);
        if (removeSparkles) this.cleanups.push(removeSparkles);
      } else if (id === "our-world") {
        this.butterflyCleanup?.();
        this.butterflyCleanup = launchLetterButterflies(cardEl, this.overlayEl, 9);
      }
    }
  }

  hide() {
    this.rootEl?.classList.add("is-leaving");
    this.birthdayButterfly?.pause();
    window.setTimeout(() => {
      if (this.rootEl) this.rootEl.hidden = true;
      this.butterflyCleanup?.();
      this.butterflyCleanup = null;
    }, 500);
  }

  show() {
    if (this.rootEl) {
      this.rootEl.hidden = false;
      this.rootEl.classList.remove("is-leaving");
      if (this.birthdayButterfly) {
        this.birthdayButterfly.metricsDirty = true;
        this.birthdayButterfly.start();
      }
    }
  }

  destroy() {
    this.birthdayButterfly?.destroy();
    this.butterflyCleanup?.();
    this.cleanups.forEach((fn) => fn());
    this.cleanups = [];
  }
}
