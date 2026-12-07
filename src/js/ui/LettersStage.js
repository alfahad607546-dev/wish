import { LETTERS_CONTENT } from "../config/worldConfig.js";
import { launchLetterButterflies, spawnCardSparkles } from "../animations/cardEffects.js";

function loadSavedText(key, fallback) {
  try {
    return window.localStorage?.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function saveText(key, value) {
  try {
    window.localStorage?.setItem(key, value);
  } catch {
    // Ignore storage errors in private browsing
  }
}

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
    this.bindCards();
  }

  bindCards() {
    const wishText = document.getElementById("wish-message-input");
    const youText = document.getElementById("you-message-input");

    if (wishText) {
      wishText.value = loadSavedText(
        LETTERS_CONTENT.wish.storageKey,
        LETTERS_CONTENT.wish.defaultMessage
      );
      const onInput = () => saveText(LETTERS_CONTENT.wish.storageKey, wishText.value);
      const stop = (e) => e.stopPropagation();
      wishText.addEventListener("input", onInput);
      wishText.addEventListener("pointerdown", stop);
      wishText.addEventListener("click", stop);
      this.cleanups.push(() => {
        wishText.removeEventListener("input", onInput);
        wishText.removeEventListener("pointerdown", stop);
        wishText.removeEventListener("click", stop);
      });
    }

    if (youText) {
      youText.value = loadSavedText(
        LETTERS_CONTENT.you.storageKey,
        LETTERS_CONTENT.you.defaultMessage
      );
      const onInput = () => saveText(LETTERS_CONTENT.you.storageKey, youText.value);
      const stop = (e) => e.stopPropagation();
      youText.addEventListener("input", onInput);
      youText.addEventListener("pointerdown", stop);
      youText.addEventListener("click", stop);
      this.cleanups.push(() => {
        youText.removeEventListener("input", onInput);
        youText.removeEventListener("pointerdown", stop);
        youText.removeEventListener("click", stop);
      });
    }

    const cards = this.rootEl?.querySelectorAll("[data-letter-card]") || [];
    cards.forEach((card) => {
      const id = card.getAttribute("data-letter-card");
      const onActivate = (e) => {
        if (e.target.closest("textarea, button, a")) return;
        this.flipCard(card, id);
      };
      const onKey = (e) => {
        if (e.target.closest("textarea")) return;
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
    window.setTimeout(() => this.flipLocks.set(id, false), 720);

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
    }
  }

  destroy() {
    this.butterflyCleanup?.();
    this.cleanups.forEach((fn) => fn());
    this.cleanups = [];
  }
}

