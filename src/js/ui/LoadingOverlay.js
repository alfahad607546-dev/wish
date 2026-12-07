/**
 * Loading screen controller for Stage 02 3D assets with error recovery.
 */

export class LoadingOverlay {
  constructor(rootEl) {
    this.rootEl = rootEl;
    this.barEl = rootEl?.querySelector("#loading-progress-bar");
    this.statusEl = rootEl?.querySelector("#loading-status-text");
    this.errorBoxEl = rootEl?.querySelector("#loading-error-box");
  }

  show(statusText = "Preparing our little world…") {
    if (!this.rootEl) return;
    this.rootEl.hidden = false;
    this.rootEl.classList.remove("is-hidden");
    this.setProgress(0.08, statusText);
    if (this.errorBoxEl) this.errorBoxEl.hidden = true;
  }

  setProgress(ratio, statusText) {
    const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
    if (this.barEl) {
      this.barEl.style.transform = `scaleX(${(pct / 100).toFixed(3)})`;
    }
    if (this.statusEl && statusText) {
      this.statusEl.textContent = `${statusText} (${pct}%)`;
    }
  }

  showError(message) {
    if (this.errorBoxEl) {
      this.errorBoxEl.textContent = message;
      this.errorBoxEl.hidden = false;
    }
  }

  hide() {
    if (!this.rootEl) return;
    this.rootEl.classList.add("is-hidden");
    window.setTimeout(() => {
      if (this.rootEl) this.rootEl.hidden = true;
    }, 450);
  }
}

