/**
 * Fullscreen luxury photo viewer modal for gallery memory frames.
 */

export class PhotoViewer {
  constructor(modalEl, { onClose, audio } = {}) {
    this.modalEl = modalEl;
    this.onClose = onClose;
    this.audio = audio;
    this.photos = [];
    this.currentIndex = 0;

    this.imgEl = modalEl?.querySelector("#viewer-image");
    this.zoneEl = modalEl?.querySelector("#viewer-zone");
    this.titleEl = modalEl?.querySelector("#viewer-title");
    this.captionEl = modalEl?.querySelector("#viewer-caption");
    this.counterEl = modalEl?.querySelector("#viewer-counter");
    this.errorEl = modalEl?.querySelector("#viewer-error");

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
    this.modalEl?.addEventListener("click", (e) => {
      if (e.target === this.modalEl) this.close();
    });
    window.addEventListener("keydown", this.onKeyDown);
  }

  setCatalog(photos) {
    this.photos = photos;
  }

  isOpen() {
    return Boolean(this.modalEl && !this.modalEl.hidden);
  }

  openById(photoId) {
    const idx = this.photos.findIndex((p) => p.id === photoId);
    if (idx === -1) return;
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
    this.currentIndex = (this.currentIndex + delta + this.photos.length) % this.photos.length;
    this.renderCurrent();
  }

  renderCurrent() {
    const photo = this.photos[this.currentIndex];
    if (!photo) return;

    if (this.zoneEl) this.zoneEl.textContent = photo.zoneTitle;
    if (this.titleEl) this.titleEl.textContent = photo.title;
    if (this.captionEl) this.captionEl.textContent = photo.caption;
    if (this.counterEl) {
      this.counterEl.textContent = `${this.currentIndex + 1} / ${this.photos.length}`;
    }

    if (this.imgEl) {
      this.errorEl && (this.errorEl.hidden = true);
      this.imgEl.hidden = false;
      this.imgEl.alt = photo.title;
      this.imgEl.onerror = () => {
        this.imgEl.hidden = true;
        if (this.errorEl) this.errorEl.hidden = false;
      };
      this.imgEl.src = photo.src;
    }
  }

  close() {
    if (!this.isOpen()) return;
    this.modalEl.classList.remove("is-visible");
    window.setTimeout(() => {
      if (this.modalEl) this.modalEl.hidden = true;
      this.onClose?.();
    }, 240);
  }

  destroy() {
    window.removeEventListener("keydown", this.onKeyDown);
  }
}

