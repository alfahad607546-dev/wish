/**
 * Visual effects for the 3 interactive greeting letters:
 * - Letter 1 (WISH): gentle floating sparkles
 * - Letter 3 (OUR WORLD): realistic wing-flapping butterflies emerging from the card + floating particles
 */

const BUTTERFLY_PALETTES = [
  { primary: "#10b981", secondary: "#a7f3d0", edge: "#04261a" },
  { primary: "#ffffff", secondary: "#d1fae5", edge: "#064e3b" },
  { primary: "#34d399", secondary: "#faf8f3", edge: "#065f46" },
  { primary: "#6ee7b7", secondary: "#ffffff", edge: "#04261a" },
];

export function createButterflySvg(palette) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 64 56");
  svg.setAttribute("class", "butterfly-svg");

  svg.innerHTML = `
    <g class="butterfly-wing butterfly-wing--left">
      <path d="M31 28 C20 6, 4 10, 6 24 C8 34, 21 34, 31 30 Z" fill="${palette.primary}" stroke="${palette.edge}" stroke-width="1.2" opacity="0.92"/>
      <path d="M31 31 C20 33, 10 40, 15 48 C21 54, 29 44, 31 33 Z" fill="${palette.secondary}" stroke="${palette.edge}" stroke-width="1.1" opacity="0.9"/>
      <circle cx="17" cy="21" r="2.2" fill="#ffffff" opacity="0.75"/>
    </g>
    <g class="butterfly-wing butterfly-wing--right">
      <path d="M33 28 C44 6, 60 10, 58 24 C56 34, 43 34, 33 30 Z" fill="${palette.primary}" stroke="${palette.edge}" stroke-width="1.2" opacity="0.92"/>
      <path d="M33 31 C44 33, 54 40, 49 48 C43 54, 35 44, 33 33 Z" fill="${palette.secondary}" stroke="${palette.edge}" stroke-width="1.1" opacity="0.9"/>
      <circle cx="47" cy="21" r="2.2" fill="#ffffff" opacity="0.75"/>
    </g>
    <rect x="30.8" y="18" width="2.4" height="20" rx="1.2" fill="${palette.edge}"/>
    <path d="M31.5 18 Q27 11 24 10 M32.5 18 Q37 11 40 10" stroke="${palette.edge}" stroke-width="1.1" fill="none" stroke-linecap="round"/>
  `;
  return svg;
}

export function spawnCardSparkles(container, count = 14) {
  if (!container) return;
  const created = [];
  for (let i = 0; i < count; i += 1) {
    const dot = document.createElement("span");
    dot.className = "card-sparkle";
    dot.style.left = `${10 + Math.random() * 80}%`;
    dot.style.top = `${12 + Math.random() * 76}%`;
    dot.style.animationDelay = `${(Math.random() * 1.4).toFixed(2)}s`;
    dot.style.animationDuration = `${(1.8 + Math.random() * 1.4).toFixed(2)}s`;
    container.appendChild(dot);
    created.push(dot);
  }
  return () => created.forEach((el) => el.remove());
}

export function launchLetterButterflies(originEl, overlayEl, count = 9) {
  if (!originEl || !overlayEl) return () => {};

  const rect = originEl.getBoundingClientRect();
  const originX = rect.left + rect.width / 2;
  const originY = rect.top + rect.height / 2;
  const width = window.innerWidth;
  const height = window.innerHeight;

  const butterflies = [];
  const particles = [];
  let rafId = 0;
  let active = true;
  let startMs = performance.now();

  for (let i = 0; i < count; i += 1) {
    const el = document.createElement("div");
    el.className = "floating-butterfly";
    const palette = BUTTERFLY_PALETTES[i % BUTTERFLY_PALETTES.length];
    const scale = 0.68 + Math.random() * 0.55;
    el.style.transform = `translate3d(${originX}px, ${originY}px, 0) scale(${scale})`;
    el.appendChild(createButterflySvg(palette));
    overlayEl.appendChild(el);

    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
    const speed = 70 + Math.random() * 95;
    butterflies.push({
      el,
      x: originX + (Math.random() - 0.5) * 40,
      y: originY + (Math.random() - 0.5) * 30,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 25,
      scale,
      phase: Math.random() * Math.PI * 2,
      flapSpeed: 12 + Math.random() * 6,
      wanderFreq: 1.2 + Math.random() * 1.1,
      delayMs: i * 95,
    });
  }

  for (let i = 0; i < 18; i += 1) {
    const p = document.createElement("span");
    p.className = "letter-particle";
    overlayEl.appendChild(p);
    const angle = Math.random() * Math.PI * 2;
    const speed = 40 + Math.random() * 110;
    particles.push({
      el: p,
      x: originX,
      y: originY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 30,
      life: 0,
      maxLife: 1.4 + Math.random() * 1.1,
    });
  }

  let lastMs = startMs;
  function tick(nowMs) {
    if (!active) return;
    const dt = Math.min((nowMs - lastMs) / 1000, 0.05);
    lastMs = nowMs;
    const elapsedMs = nowMs - startMs;

    for (const b of butterflies) {
      if (elapsedMs < b.delayMs) {
        b.el.style.opacity = "0";
        continue;
      }
      b.el.style.opacity = "1";

      const t = elapsedMs * 0.001;
      b.vx += Math.sin(t * b.wanderFreq + b.phase) * 95 * dt;
      b.vy += (Math.cos(t * 1.6 + b.phase) * 55 - 12) * dt;

      // Keep butterflies gracefully cruising across the viewport
      if (b.x < 40) b.vx += 130 * dt;
      if (b.x > width - 40) b.vx -= 130 * dt;
      if (b.y < 40) b.vy += 120 * dt;
      if (b.y > height - 60) b.vy -= 140 * dt;

      const speed = Math.hypot(b.vx, b.vy);
      if (speed > 145) {
        b.vx = (b.vx / speed) * 145;
        b.vy = (b.vy / speed) * 145;
      }

      b.x += b.vx * dt;
      b.y += b.vy * dt;

      const headingDeg = (Math.atan2(b.vy, b.vx) * 180) / Math.PI + 90;
      const flap = 0.48 + 0.52 * Math.abs(Math.sin(t * b.flapSpeed + b.phase));
      b.el.style.transform = `translate3d(${b.x.toFixed(1)}px, ${b.y.toFixed(1)}px, 0) rotate(${headingDeg.toFixed(1)}deg) scale(${(b.scale * flap).toFixed(2)}, ${b.scale.toFixed(2)})`;
    }

    for (let i = particles.length - 1; i >= 0; i -= 1) {
      const p = particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.el.remove();
        particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy -= 12 * dt;
      const alpha = 1 - p.life / p.maxLife;
      p.el.style.opacity = alpha.toFixed(2);
      p.el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0)`;
    }

    rafId = window.requestAnimationFrame(tick);
  }

  rafId = window.requestAnimationFrame(tick);

  return () => {
    active = false;
    window.cancelAnimationFrame(rafId);
    butterflies.forEach((b) => b.el.remove());
    particles.forEach((p) => p.el.remove());
  };
}

