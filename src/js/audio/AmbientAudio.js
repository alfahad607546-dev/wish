/**
 * Gentle romantic Web Audio soundscape & interactive chimes (zero external files required,
 * with optional support for a custom audio track URL).
 */

export class AmbientAudio {
  constructor(customTrackUrl = null) {
    this.customTrackUrl = customTrackUrl;
    this.ctx = null;
    this.muted = false;
    this.isPlaying = false;
    this.loopTimer = 0;
    this.audioEl = null;
    this.stepIndex = 0;
  }

  ensureContext() {
    if (this.muted) return null;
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
    if (this.muted) return;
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
    this.playTone(523.25, 0.35, 0.04, "triangle");
    window.setTimeout(() => this.playTone(659.25, 0.45, 0.035, "sine"), 90);
  }

  playPhotoOpen() {
    this.playTone(587.33, 0.35, 0.038, "sine");
    window.setTimeout(() => this.playTone(880, 0.5, 0.03, "sine"), 75);
  }

  playCelebrationChime() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((note, idx) => {
      window.setTimeout(() => this.playTone(note, 0.9, 0.045, "sine"), idx * 130);
    });
  }

  startAmbient() {
    if (this.isPlaying) return;
    this.isPlaying = true;

    if (this.customTrackUrl && typeof Audio !== "undefined") {
      try {
        this.audioEl = new Audio(this.customTrackUrl);
        this.audioEl.loop = true;
        this.audioEl.volume = 0.25;
        this.audioEl.muted = this.muted;
        this.audioEl.play().catch(() => {});
        return;
      } catch {
        this.audioEl = null;
      }
    }

    // Soft music-box arpeggio in Cmaj7 / Em7
    const melody = [523.25, 659.25, 783.99, 987.77, 783.99, 659.25, 587.33, 739.99];
    const scheduleNext = () => {
      if (!this.isPlaying) return;
      if (!this.muted) {
        const freq = melody[this.stepIndex % melody.length];
        this.playTone(freq, 1.35, 0.02, "sine");
        this.stepIndex += 1;
      }
      this.loopTimer = window.setTimeout(scheduleNext, 1150);
    };
    scheduleNext();
  }

  setMuted(nextMuted) {
    this.muted = Boolean(nextMuted);
    if (this.audioEl) {
      this.audioEl.muted = this.muted;
    }
    return this.muted;
  }

  toggleMute() {
    return this.setMuted(!this.muted);
  }

  destroy() {
    this.isPlaying = false;
    window.clearTimeout(this.loopTimer);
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

