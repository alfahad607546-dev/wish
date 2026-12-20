/**
 * Unified desktop (WASD / Arrow keys) + mobile virtual joystick movement input.
 */

export class VirtualJoystick {
  constructor(zoneEl, knobEl) {
    this.zoneEl = zoneEl;
    this.knobEl = knobEl;
    this.keys = new Set();
    this.joyVector = { x: 0, y: 0 };
    this.activePointerId = null;
    this.maxRadius = 42;
    this.enabled = true;

    this.onKeyDown = this.onKeyDown.bind(this);
    this.onKeyUp = this.onKeyUp.bind(this);
    this.onBlur = this.onBlur.bind(this);
    this.onPointerDown = this.onPointerDown.bind(this);
    this.onPointerMove = this.onPointerMove.bind(this);
    this.onPointerUp = this.onPointerUp.bind(this);

    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);

    if (this.zoneEl) {
      this.zoneEl.addEventListener("pointerdown", this.onPointerDown);
      window.addEventListener("pointermove", this.onPointerMove);
      window.addEventListener("pointerup", this.onPointerUp);
      window.addEventListener("pointercancel", this.onPointerUp);
    }
  }

  isTypingTarget(target) {
    return Boolean(target?.closest?.("textarea, input, [contenteditable='true']"));
  }

  onKeyDown(e) {
    if (!this.enabled || this.isTypingTarget(e.target)) return;
    const key = e.key.toLowerCase();
    if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(key)) {
      this.keys.add(key);
    }
  }

  onKeyUp(e) {
    this.keys.delete(e.key.toLowerCase());
  }

  onBlur() {
    this.keys.clear();
    this.resetJoystick();
  }

  onPointerDown(e) {
    if (!this.enabled || this.activePointerId !== null) return;
    e.preventDefault?.();
    e.stopPropagation();
    this.activePointerId = e.pointerId;
    this.zoneEl.setPointerCapture?.(e.pointerId);
    this.updateKnobFromPointer(e.clientX, e.clientY);
  }

  onPointerMove(e) {
    if (e.pointerId !== this.activePointerId) return;
    this.updateKnobFromPointer(e.clientX, e.clientY);
  }

  onPointerUp(e) {
    if (e.pointerId !== this.activePointerId) return;
    this.resetJoystick();
  }

  updateKnobFromPointer(clientX, clientY) {
    if (!this.zoneEl) return;
    const rect = this.zoneEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const effectiveRadius =
      this.zoneEl.clientWidth > 0
        ? Math.max(28, Math.min(44, this.zoneEl.clientWidth * 0.38))
        : this.maxRadius;
    let dx = clientX - cx;
    let dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > effectiveRadius) {
      dx = (dx / dist) * effectiveRadius;
      dy = (dy / dist) * effectiveRadius;
    }

    this.joyVector.x = dx / effectiveRadius;
    this.joyVector.y = -dy / effectiveRadius; // +1 is forward

    if (this.knobEl) {
      this.knobEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
    }
    this.zoneEl.classList.add("is-active");
  }

  resetJoystick() {
    this.activePointerId = null;
    this.joyVector.x = 0;
    this.joyVector.y = 0;
    if (this.knobEl) {
      this.knobEl.style.transform = "translate3d(0px, 0px, 0)";
    }
    this.zoneEl?.classList.remove("is-active");
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      this.keys.clear();
      this.resetJoystick();
    }
  }

  /**
   * Returns { x: right(-1..1), y: forward(-1..1) }
   */
  getInputVector() {
    if (!this.enabled) return { x: 0, y: 0 };

    let x = this.joyVector.x;
    let y = this.joyVector.y;

    if (this.keys.has("w") || this.keys.has("arrowup")) y += 1;
    if (this.keys.has("s") || this.keys.has("arrowdown")) y -= 1;
    if (this.keys.has("d") || this.keys.has("arrowright")) x += 1;
    if (this.keys.has("a") || this.keys.has("arrowleft")) x -= 1;

    const mag = Math.hypot(x, y);
    if (mag > 1) {
      x /= mag;
      y /= mag;
    }
    return { x, y };
  }

  destroy() {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    if (this.zoneEl) {
      this.zoneEl.removeEventListener("pointerdown", this.onPointerDown);
      window.removeEventListener("pointermove", this.onPointerMove);
      window.removeEventListener("pointerup", this.onPointerUp);
      window.removeEventListener("pointercancel", this.onPointerUp);
    }
  }
}

