/**
 * Shared Continuous Background Music & Gentle Interactive Chimes Controller.
 * Maintains a single <audio> instance per page, preserves seamless loop playback
 * across internal stages and page navigations via sessionStorage timing/pause sync,
 * and respects browser autoplay policies plus explicit user Play/Pause choices.
 */

export const DEFAULT_BGM_URL = "./background-music.mp3";
export const BGM_STORAGE_KEY = "our-little-world-bgm-state";

function readBgmState() {
  try {
    const raw = window.sessionStorage?.getItem(BGM_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    // Ignore storage errors
  }
  return null;
}

function writeBgmState(state) {
  try {
    window.sessionStorage?.setItem(BGM_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors
  }
}

export function computeResumedTimeSec(savedState, durationSec, nowMs = Date.now()) {
  if (!savedState || !Number.isFinite(savedState.currentTime) || savedState.currentTime < 0) {
    return 0;
  }
  if (!savedState.wasPlaying || savedState.userPaused) {
    return durationSec > 0 ? savedState.currentTime % durationSec : savedState.currentTime;
  }
  const elapsedSec = Math.max(0, (nowMs - (savedState.savedAtMs || nowMs)) / 1000);
  // Clamp stale gaps (> 30 min) cleanly while keeping live page switches seamless
  const safeElapsed = elapsedSec > 1800 ? 0 : elapsedSec;
  const target = savedState.currentTime + safeElapsed;
  return durationSec > 0 ? target % durationSec : target;
}

export class AmbientAudio {
  constructor(customTrackUrl = DEFAULT_BGM_URL) {
    this.customTrackUrl = customTrackUrl || DEFAULT_BGM_URL;
    this.ctx = null;
    this.muted = false;
    this.isPlaying = false;
    this.userPaused = false;
    this.loopTimer = 0;
    this.audioEl = null;
    this.stepIndex = 0;
    this.buttons = new Set();
    this.cleanups = [];
    this.restoredPosition = false;
    this.lastPersistMs = 0;

    const saved = typeof window !== "undefined" ? readBgmState() : null;
    if (saved) {
      this.userPaused = Boolean(saved.userPaused);
      this.muted = this.userPaused;
    }
  }

  ensureContext() {
    if (this.muted || this.userPaused) return null;
    if (!this.ctx && typeof window !== "undefined") {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  playTone(freq, duration = 0.65, volume = 0.045, type = "sine") {
    if (this.muted || this.userPaused) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.05);
  }

  playCardFlip() {
    this.playTone(523.25, 0.35, 0.036, "triangle");
    window.setTimeout(() => this.playTone(659.25, 0.45, 0.03, "sine"), 90);
  }

  playPhotoOpen() {
    this.playTone(587.33, 0.35, 0.034, "sine");
    window.setTimeout(() => this.playTone(880, 0.5, 0.026, "sine"), 75);
  }

  playCelebrationChime() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((note, idx) => {
      window.setTimeout(() => this.playTone(note, 0.9, 0.038, "sine"), idx * 130);
    });
  }

  persistState(force = false) {
    if (typeof window === "undefined") return;
    const nowMs = Date.now();
    if (!force && nowMs - this.lastPersistMs < 240) return;
    this.lastPersistMs = nowMs;

    writeBgmState({
      userPaused: this.userPaused,
      wasPlaying: this.isBackgroundPlaying(),
      currentTime: this.audioEl ? this.audioEl.currentTime || 0 : 0,
      savedAtMs: nowMs,
    });
  }

  ensureAudioElement() {
    if (this.audioEl || typeof Audio === "undefined" || !this.customTrackUrl) {
      return this.audioEl;
    }

    const audio = new Audio(this.customTrackUrl);
    audio.loop = true;
    audio.preload = "auto";
    audio.volume = 0.34;
    audio.muted = false;
    this.audioEl = audio;

    const saved = readBgmState();
    const applySavedPosition = () => {
      if (this.restoredPosition || !saved) return;
      this.restoredPosition = true;
      const t = computeResumedTimeSec(saved, audio.duration || 0, Date.now());
      if (Number.isFinite(t) && t > 0.05) {
        try {
          audio.currentTime = t;
        } catch {
          // Ignore seek failures before buffering completes
        }
      }
    };

    audio.addEventListener("loadedmetadata", applySavedPosition);
    if (audio.readyState >= 1) applySavedPosition();

    // Redundant seamless loop safeguard for mobile browsers
    audio.addEventListener("ended", () => {
      if (this.userPaused) return;
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore
      }
      audio.play().catch(() => {});
    });

    audio.addEventListener("play", () => {
      this.isPlaying = true;
      this.syncButtons();
      this.persistState(true);
    });

    audio.addEventListener("pause", () => {
      this.isPlaying = false;
      this.syncButtons();
      this.persistState(true);
    });

    audio.addEventListener("timeupdate", () => {
      this.persistState(false);
    });

    if (typeof window !== "undefined") {
      const saveOnExit = () => this.persistState(true);
      window.addEventListener("pagehide", saveOnExit);
      window.addEventListener("beforeunload", saveOnExit);
      this.cleanups.push(() => {
        window.removeEventListener("pagehide", saveOnExit);
        window.removeEventListener("beforeunload", saveOnExit);
      });
    }

    return this.audioEl;
  }

  isBackgroundPlaying() {
    if (this.audioEl) {
      return !this.audioEl.paused && !this.userPaused && !this.muted;
    }
    return this.isPlaying && !this.userPaused && !this.muted;
  }

  startAmbient(fromUserGesture = false) {
    if (this.userPaused && !fromUserGesture) return;

    const audio = this.ensureAudioElement();
    if (audio) {
      if (!audio.paused) {
        this.isPlaying = true;
        this.syncButtons();
        return;
      }
      this.isPlaying = true;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === "function") {
        playPromise
          .then(() => {
            this.isPlaying = !audio.paused;
            this.syncButtons();
            this.persistState(true);
          })
          .catch(() => {
            // Autoplay blocked by browser policy; wait gracefully for first interaction
            this.isPlaying = false;
            this.syncButtons();
            this.armFirstInteractionResume();
          });
      } else {
        this.syncButtons();
      }
      return;
    }

    // Node / fallback test environment without Audio constructor
    if (this.isPlaying) return;
    this.isPlaying = true;
    this.syncButtons();
  }

  armFirstInteractionResume() {
    if (this._interactionArmed || this.userPaused || typeof window === "undefined") return;
    this._interactionArmed = true;

    const onFirstGesture = (e) => {
      if (e?.target?.closest?.("[data-music-toggle]")) return;
      this._interactionArmed = false;
      window.removeEventListener("pointerdown", onFirstGesture);
      window.removeEventListener("touchstart", onFirstGesture);
      window.removeEventListener("keydown", onFirstGesture);
      if (!this.userPaused) {
        this.startAmbient(true);
      }
    };

    window.addEventListener("pointerdown", onFirstGesture, { passive: true });
    window.addEventListener("touchstart", onFirstGesture, { passive: true });
    window.addEventListener("keydown", onFirstGesture, { passive: true });
    this.cleanups.push(() => {
      window.removeEventListener("pointerdown", onFirstGesture);
      window.removeEventListener("touchstart", onFirstGesture);
      window.removeEventListener("keydown", onFirstGesture);
    });
  }

  initAutoplay() {
    this.ensureAudioElement();
    this.syncButtons();
    if (!this.userPaused) {
      this.startAmbient(false);
    }
  }

  togglePlayback() {
    if (this.isBackgroundPlaying()) {
      this.userPaused = true;
      this.muted = true;
      this.isPlaying = false;
      this.audioEl?.pause();
      this.syncButtons();
      this.persistState(true);
      return false;
    }
    this.userPaused = false;
    this.muted = false;
    this.startAmbient(true);
    this.syncButtons();
    this.persistState(true);
    return true;
  }

  setMuted(nextMuted) {
    this.muted = Boolean(nextMuted);
    this.userPaused = this.muted;
    if (this.audioEl) {
      if (this.muted) {
        this.audioEl.pause();
      } else {
        this.audioEl.muted = false;
        this.audioEl.play().catch(() => {});
      }
    }
    this.syncButtons();
    this.persistState(true);
    return this.muted;
  }

  toggleMute() {
    this.togglePlayback();
    return this.muted;
  }

  bindToggleButtons(buttonEls) {
    const list = (buttonEls || []).filter(Boolean);
    for (const btn of list) {
      if (this.buttons.has(btn)) continue;
      this.buttons.add(btn);
      btn.setAttribute("data-music-toggle", "true");
      this.renderButtonContent(btn);
      const onClick = (e) => {
        e.stopPropagation();
        this.togglePlayback();
      };
      btn.addEventListener("click", onClick);
      this.cleanups.push(() => btn.removeEventListener("click", onClick));
    }
    this.syncButtons();
  }

  renderButtonContent(btn) {
    if (!btn || btn.querySelector(".sound-eq")) return;
    btn.innerHTML = `
      <span class="sound-eq" aria-hidden="true">
        <span class="sound-eq__bar"></span>
        <span class="sound-eq__bar"></span>
        <span class="sound-eq__bar"></span>
      </span>
      <span class="sound-btn-status">${this.isBackgroundPlaying() ? "On" : "Paused"}</span>
    `;
  }

  syncButtons() {
    const playing = this.isBackgroundPlaying();
    for (const btn of this.buttons) {
      btn.classList.toggle("is-playing", playing);
      btn.classList.toggle("is-paused", !playing);
      btn.setAttribute("aria-pressed", String(playing));
      btn.setAttribute("aria-label", playing ? "Pause background music" : "Play background music");
      const labelEl = btn.querySelector(".sound-btn-status");
      if (labelEl) {
        labelEl.textContent = playing ? "On" : "Paused";
      }
    }
  }

  setCustomTrackUrl(url) {
    const nextUrl = url || DEFAULT_BGM_URL;
    if (this.customTrackUrl === nextUrl) return;
    this.customTrackUrl = nextUrl;
    if (this.audioEl) {
      this.audioEl.src = nextUrl;
      if (!this.userPaused && this.isPlaying) {
        this.audioEl.play().catch(() => {});
      }
    }
  }

  destroy() {
    this.persistState(true);
    this.isPlaying = false;
    window.clearTimeout(this.loopTimer);
    this.cleanups.forEach((fn) => fn());
    this.cleanups = [];
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

export function getSharedAmbientAudio(customTrackUrl = null) {
  const resolvedUrl = customTrackUrl || DEFAULT_BGM_URL;
  if (typeof window !== "undefined") {
    if (!window.__ourLittleWorldBgm) {
      window.__ourLittleWorldBgm = new AmbientAudio(resolvedUrl);
    } else if (customTrackUrl) {
      window.__ourLittleWorldBgm.setCustomTrackUrl(customTrackUrl);
    }
    return window.__ourLittleWorldBgm;
  }
  return new AmbientAudio(resolvedUrl);
}
