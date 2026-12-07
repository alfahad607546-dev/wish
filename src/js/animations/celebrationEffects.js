/**
 * Canvas fireworks + confetti + floating butterflies celebration effects for Section 07.
 */
import { createButterflySvg } from "./cardEffects.js";

const FIREWORK_COLORS = ["#ffffff", "#a7f3d0", "#34d399", "#10b981", "#fef3c7"];

export class CelebrationEffects {
  constructor(canvasEl, butterfliesHostEl) {
    this.canvasEl = canvasEl;
    this.ctx = canvasEl?.getContext("2d") || null;
    this.butterfliesHostEl = butterfliesHostEl;
    this.rockets = [];
    this.sparks = [];
    this.confetti = [];
    this.butterflies = [];
    this.rafId = 0;
    this.running = false;
    this.lastBurstMs = 0;

    this.onResize = this.resize.bind(this);
  }

  resize() {
    if (!this.canvasEl || !this.ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvasEl.width = Math.floor(this.width * dpr);
    this.canvasEl.height = Math.floor(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  spawnFirework() {
    const x = this.width * (0.15 + Math.random() * 0.7);
    const y = this.height * (0.14 + Math.random() * 0.36);
    const color = FIREWORK_COLORS[Math.floor(Math.random() * FIREWORK_COLORS.length)];
    const count = 34;
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.14;
      const speed = 70 + Math.random() * 140;
      this.sparks.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 0,
        maxLife: 1.0 + Math.random() * 0.6,
        radius: 1.8 + Math.random() * 2.2,
        color,
      });
    }
  }

  spawnConfetti(count = 28) {
    for (let i = 0; i < count; i += 1) {
      this.confetti.push({
        x: Math.random() * this.width,
        y: -20 - Math.random() * 120,
        vx: (Math.random() - 0.5) * 38,
        vy: 45 + Math.random() * 65,
        size: 5 + Math.random() * 5,
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 4,
        color: FIREWORK_COLORS[i % FIREWORK_COLORS.length],
      });
    }
  }

  spawnButterflies(count = 7) {
    if (!this.butterfliesHostEl) return;
    const palettes = [
      { primary: "#10b981", secondary: "#ffffff", edge: "#04261a" },
      { primary: "#ffffff", secondary: "#a7f3d0", edge: "#064e3b" },
      { primary: "#34d399", secondary: "#faf8f3", edge: "#065f46" },
    ];
    for (let i = 0; i < count; i += 1) {
      const el = document.createElement("div");
      el.className = "floating-butterfly";
      el.appendChild(createButterflySvg(palettes[i % palettes.length]));
      this.butterfliesHostEl.appendChild(el);
      this.butterflies.push({
        el,
        x: Math.random() * window.innerWidth,
        y: window.innerHeight * (0.2 + Math.random() * 0.6),
        vx: (Math.random() - 0.5) * 80,
        vy: (Math.random() - 0.5) * 45,
        scale: 0.65 + Math.random() * 0.4,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.resize();
    window.addEventListener("resize", this.onResize);
    this.spawnFirework();
    this.spawnFirework();
    this.spawnConfetti(32);
    this.spawnButterflies(7);

    let lastMs = performance.now();
    const loop = (nowMs) => {
      if (!this.running) return;
      const dt = Math.min((nowMs - lastMs) / 1000, 0.05);
      lastMs = nowMs;

      if (nowMs - this.lastBurstMs > 950) {
        this.lastBurstMs = nowMs;
        this.spawnFirework();
      }

      if (this.ctx) {
        this.ctx.clearRect(0, 0, this.width, this.height);

        for (let i = this.sparks.length - 1; i >= 0; i -= 1) {
          const s = this.sparks[i];
          s.life += dt;
          if (s.life >= s.maxLife) {
            this.sparks.splice(i, 1);
            continue;
          }
          s.vy += 65 * dt;
          s.vx *= 0.985;
          s.x += s.vx * dt;
          s.y += s.vy * dt;
          const alpha = 1 - s.life / s.maxLife;
          this.ctx.globalAlpha = alpha;
          this.ctx.fillStyle = s.color;
          this.ctx.beginPath();
          this.ctx.arc(s.x, s.y, s.radius, 0, Math.PI * 2);
          this.ctx.fill();
        }

        for (let i = 0; i < this.confetti.length; i += 1) {
          const c = this.confetti[i];
          c.x += c.vx * dt;
          c.y += c.vy * dt;
          c.rot += c.vRot * dt;
          if (c.y > this.height + 20) {
            c.y = -15;
            c.x = Math.random() * this.width;
          }
          this.ctx.save();
          this.ctx.globalAlpha = 0.78;
          this.ctx.translate(c.x, c.y);
          this.ctx.rotate(c.rot);
          this.ctx.fillStyle = c.color;
          this.ctx.fillRect(-c.size / 2, -c.size * 0.3, c.size, c.size * 0.6);
          this.ctx.restore();
        }
        this.ctx.globalAlpha = 1;
      }

      const t = nowMs * 0.001;
      for (const b of this.butterflies) {
        b.vx += Math.sin(t * 1.4 + b.phase) * 70 * dt;
        b.vy += Math.cos(t * 1.1 + b.phase) * 50 * dt;
        if (b.x < 30) b.vx += 90 * dt;
        if (b.x > this.width - 30) b.vx -= 90 * dt;
        if (b.y < 30) b.vy += 90 * dt;
        if (b.y > this.height - 40) b.vy -= 90 * dt;
        const speed = Math.hypot(b.vx, b.vy);
        if (speed > 110) {
          b.vx = (b.vx / speed) * 110;
          b.vy = (b.vy / speed) * 110;
        }
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        const headingDeg = (Math.atan2(b.vy, b.vx) * 180) / Math.PI + 90;
        const flap = 0.5 + 0.5 * Math.abs(Math.sin(t * 13 + b.phase));
        b.el.style.transform = `translate3d(${b.x.toFixed(1)}px, ${b.y.toFixed(1)}px, 0) rotate(${headingDeg.toFixed(1)}deg) scale(${(b.scale * flap).toFixed(2)}, ${b.scale.toFixed(2)})`;
      }

      this.rafId = window.requestAnimationFrame(loop);
    };
    this.rafId = window.requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    window.cancelAnimationFrame(this.rafId);
    window.removeEventListener("resize", this.onResize);
    this.sparks.length = 0;
    this.confetti.length = 0;
    this.butterflies.forEach((b) => b.el.remove());
    this.butterflies.length = 0;
  }
}

