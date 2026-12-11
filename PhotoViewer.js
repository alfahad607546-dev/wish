/**
 * Fullscreen luxury photo & video gallery viewer modal for memory frames.
 */

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export class PhotoViewer {
  constructor(modalEl, { onClose, audio } = {}) {
    this.modalEl = modalEl;
    this.onClose = onClose;
    this.audio = audio;
    this.photos = [];
    this.allCatalog = [];
    this.currentIndex = 0;

    this.shellEl = modalEl?.querySelector(".viewer-shell");
    this.mediaFrameEl = modalEl?.querySelector(".viewer-media-frame");
    this.imgEl = modalEl?.querySelector("#viewer-image");
    this.zoomBtn = modalEl?.querySelector("#viewer-zoom-btn");
    this.videoWrapEl = modalEl?.querySelector("#viewer-video-wrap");
    this.videoEl = modalEl?.querySelector("#viewer-video");
    this.videoPlayBtn = modalEl?.querySelector("#viewer-video-play-btn");
    this.videoMuteBtn = modalEl?.querySelector("#viewer-video-mute-btn");
    this.videoTimeEl = modalEl?.querySelector("#viewer-video-time");

    this.zoneEl = modalEl?.querySelector("#viewer-zone");
    this.titleEl = modalEl?.querySelector("#viewer-title");
    this.captionEl = modalEl?.querySelector("#viewer-caption");
    this.counterEl = modalEl?.querySelector("#viewer-counter");
    this.errorEl = modalEl?.querySelector("#viewer-error");
    this.emptySlotEl = modalEl?.querySelector("#viewer-empty-slot");

    this.closeBtn = modalEl?.querySelector("#viewer-close-btn");
    this.prevBtn = modalEl?.querySelector("#viewer-prev-btn");
    this.nextBtn = modalEl?.querySelector("#viewer-next-btn");

    this.onKeyDown = (e) => {
      if (!this.isOpen()) return;
      if (e.key === "Escape") this.close();
      else if (e.key === "ArrowLeft") this.step(-1);
      else if (e.key === "ArrowRight") this.step(1);
    };

    this.closeBtn?.addEventListener("click", () => this.close());
    this.prevBtn?.addEventListener("click", () => this.step(-1));
    this.nextBtn?.addEventListener("click", () => this.step(1));
    this.imgEl?.addEventListener("click", () => this.toggleZoom());
    this.zoomBtn?.addEventListener("click", () => this.toggleZoom());
    this.videoPlayBtn?.addEventListener("click", () => this.toggleVideoPlayback());
    this.videoMuteBtn?.addEventListener("click", () => this.toggleVideoMute());
    this.videoEl?.addEventListener("timeupdate", () => this.syncVideoControls());
    this.videoEl?.addEventListener("play", () => this.syncVideoControls());
    this.videoEl?.addEventListener("pause", () => this.syncVideoControls());
    this.videoEl?.addEventListener("loadedmetadata", () => this.syncVideoControls());

    this.modalEl?.addEventListener("click", (e) => {
      if (e.target === this.modalEl) this.close();
    });
    window.addEventListener("keydown", this.onKeyDown);
  }

  setCatalog(photos) {
    this.allCatalog = photos || [];
    const populated = this.allCatalog.filter((p) => Boolean(p.src));
    this.photos = populated.length > 0 ? populated : this.allCatalog;
  }

  isOpen() {
    return Boolean(this.modalEl && !this.modalEl.hidden);
  }

  toggleZoom(force) {
    if (!this.imgEl || this.imgEl.hidden) return;
    const zoomed =
      typeof force === "boolean"
        ? force
        : !this.imgEl.classList.contains("is-zoomed");
    this.imgEl.classList.toggle("is-zoomed", zoomed);
    if (this.zoomBtn) {
      this.zoomBtn.textContent = zoomed ? "−" : "🔍";
      this.zoomBtn.setAttribute("aria-label", zoomed ? "Zoom out photograph" : "Zoom photograph");
    }
  }

  stopVideo() {
    if (!this.videoEl) return;
    if (!this.videoEl.paused) {
      this.videoEl.pause();
    }
    this.videoEl.muted = true;
    this.videoEl.removeAttribute("src");
    if (typeof this.videoEl.load === "function") {
      this.videoEl.load();
    }
  }

  toggleVideoPlayback() {
    if (!this.videoEl) return;
    if (this.videoEl.paused) {
      this.videoEl.play().catch(() => {});
    } else {
      this.videoEl.pause();
    }
    this.syncVideoControls();
  }

  toggleVideoMute() {
    if (!this.videoEl) return;
    this.videoEl.muted = !this.videoEl.muted;
    this.syncVideoControls();
  }

  syncVideoControls() {
    if (!this.videoEl) return;
    if (this.videoPlayBtn) {
      const playing = !this.videoEl.paused;
      this.videoPlayBtn.textContent = playing ? "⏸ Pause" : "▶ Play";
      this.videoPlayBtn.setAttribute("aria-label", playing ? "Pause video" : "Play video");
    }
    if (this.videoMuteBtn) {
      const muted = Boolean(this.videoEl.muted);
      this.videoMuteBtn.textContent = muted ? "🔇 Unmute" : "🔊 Mute";
      this.videoMuteBtn.setAttribute("aria-label", muted ? "Unmute video" : "Mute video");
    }
    if (this.videoTimeEl) {
      const cur = formatTime(this.videoEl.currentTime);
      const dur = Number.isFinite(this.videoEl.duration)
        ? ` / ${formatTime(this.videoEl.duration)}`
        : "";
      this.videoTimeEl.textContent = `${cur}${dur}`;
    }
  }

  openById(photoId) {
    let idx = this.photos.findIndex((p) => p.id === photoId);
    if (idx === -1) {
      // Fall back to full catalog if opening an unpopulated slot directly
      const fullIdx = this.allCatalog.findIndex((p) => p.id === photoId);
      if (fullIdx === -1) return;
      this.photos = this.allCatalog;
      idx = fullIdx;
    }
    this.currentIndex = idx;
    this.renderCurrent();
    if (this.modalEl) {
      this.modalEl.hidden = false;
      requestAnimationFrame(() => this.modalEl.classList.add("is-visible"));
    }
    this.audio?.playPhotoOpen();
  }

  step(delta) {
    if (this.photos.length === 0) return;
    this.stopVideo();
    this.currentIndex = (this.currentIndex + delta + this.photos.length) % this.photos.length;
    this.renderCurrent();
  }

  renderCurrent() {
    const item = this.photos[this.currentIndex];
    if (!item) return;

    this.toggleZoom(false);
    const isVideoMode = item.mediaType === "video" && Boolean(item.src);
    this.shellEl?.classList.toggle("is-video-mode", isVideoMode);
    this.mediaFrameEl?.classList.toggle("is-video-mode", isVideoMode);
    if (this.zoneEl) this.zoneEl.textContent = item.zoneTitle;
    if (this.titleEl) this.titleEl.textContent = item.src ? item.title : "";
    if (this.captionEl) this.captionEl.textContent = item.caption || "";
    if (this.counterEl) {
      this.counterEl.textContent = `${this.currentIndex + 1} / ${this.photos.length}`;
    }

    if (this.errorEl) this.errorEl.hidden = true;
    if (this.emptySlotEl) this.emptySlotEl.hidden = true;
    if (this.zoomBtn) this.zoomBtn.hidden = true;
    if (this.videoWrapEl) this.videoWrapEl.hidden = true;
    this.stopVideo();

    if (!item.src) {
      if (this.imgEl) {
        this.imgEl.hidden = true;
        this.imgEl.removeAttribute("src");
      }
      if (this.emptySlotEl) this.emptySlotEl.hidden = false;
      return;
    }

    if (item.mediaType === "video") {
      if (this.imgEl) {
        this.imgEl.hidden = true;
        this.imgEl.removeAttribute("src");
      }
      if (this.videoWrapEl && this.videoEl) {
        this.videoWrapEl.hidden = false;
        this.videoEl.muted = true;
        this.videoEl.src = item.src;
        this.videoEl.onerror = () => {
          this.videoWrapEl.hidden = true;
          if (this.errorEl) this.errorEl.hidden = false;
        };
        this.syncVideoControls();
        // Start muted playback (never autoplay with sound)
        this.videoEl.play().catch(() => {});
      }
      return;
    }

    if (this.imgEl) {
      this.imgEl.hidden = false;
      this.imgEl.alt = item.title || "Memory photograph";
      this.imgEl.onerror = () => {
        this.imgEl.hidden = true;
        if (this.zoomBtn) this.zoomBtn.hidden = true;
        if (this.errorEl) this.errorEl.hidden = false;
      };
      this.imgEl.src = item.src;
      if (this.zoomBtn) this.zoomBtn.hidden = false;
    }
  }

  close() {
    if (!this.isOpen()) return;
    this.stopVideo();
    this.toggleZoom(false);
    this.modalEl.classList.remove("is-visible");
    window.setTimeout(() => {
      if (this.modalEl) this.modalEl.hidden = true;
      this.onClose?.();
    }, 260);
  }

  destroy() {
    this.stopVideo();
    window.removeEventListener("keydown", this.onKeyDown);
  }
}
