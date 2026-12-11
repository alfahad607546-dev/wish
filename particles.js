/**
 * Canvas-based ambient sparkles, tap bursts, and 100% emerald-and-white celebration.
 */

const PALETTE = [
  "rgba(255, 255, 255, 0.95)",
  "rgba(167, 243, 208, 0.92)",
  "rgba(110, 231, 183, 0.9)",
  "rgba(52, 211, 153, 0.88)",
  "rgba(16, 185, 129, 0.85)",
];

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

export function createParticleSystem(canvas, options = {}) {
  if (!canvas) {
    return {
      emitTapBurst() {},
      emitCelebration() {},
      setAmbientCenter() {},
      step() {},
      destroy() {},
    };
  }

  const ctx = canvas.getContext("2d");
  const reducedMotion = Boolean(options.reducedMotion);
  const ambientCount = reducedMotion ? 14 : 36;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let centerX = 0;
  let centerY = 0;
  let celebratoryMode = false;

  const ambientParticles = [];
  const burstParticles = [];

  function spawnAmbient(randomizeY = true) {
    return {
      x: randomBetween(0, width || window.innerWidth),
      y: randomizeY ? randomBetween(0, height || window.innerHeight) : (height || window.innerHeight) + 12,
      radius: randomBetween(1.1, 2.8),
      vx: randomBetween(-8, 8),
      vy: randomBetween(-22, -8),
      alpha: randomBetween(0.2, 0.72),
      twinkleSpeed: randomBetween(1.4, 3.4),
      phase: randomBetween(0, Math.PI * 2),
      color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
      isStar: Math.random() > 0.65,
    };
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (centerX === 0 && centerY === 0) {
      centerX = width / 2;
      centerY = height / 2;
    }

    if (ambientParticles.length === 0) {
      for (let i = 0; i < ambientCount; i += 1) {
        ambientParticles.push(spawnAmbient(true));
      }
    }
  }

  function setAmbientCenter(x, y) {
    centerX = x;
    centerY = y;
  }

  function emitTapBurst(x = centerX, y = centerY, count = 16) {
    const actualCount = reducedMotion ? Math.min(6, count) : count;
    for (let i = 0; i < actualCount; i += 1) {
      const angle = randomBetween(0, Math.PI * 2);
      const speed = randomBetween(55, 190);
      burstParticles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - randomBetween(10, 35),
        radius: randomBetween(1.8, 4.2),
        life: 0,
        maxLife: randomBetween(0.45, 0.85),
        color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
        isStar: Math.random() > 0.45,
        gravity: 95,
      });
    }
  }

  function emitCelebration(x = centerX, y = centerY) {
    celebratoryMode = true;
    const total = reducedMotion ? 24 : 90;
    for (let i = 0; i < total; i += 1) {
      const angle = randomBetween(0, Math.PI * 2);
      const speed = randomBetween(85, 340);
      burstParticles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - randomBetween(30, 110),
        radius: randomBetween(2.2, 5.4),
        life: 0,
        maxLife: randomBetween(0.95, 1.85),
        color: i % 3 === 0 ? "rgba(255, 255, 255, 0.98)" : PALETTE[Math.floor(Math.random() * PALETTE.length)],
        isStar: Math.random() > 0.3,
        gravity: 115,
      });
    }
  }

  function drawSparkle(x, y, size, color, alpha) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.fillStyle = color;
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.moveTo(0, -size * 1.9);
    ctx.quadraticCurveTo(size * 0.28, -size * 0.28, size * 1.9, 0);
    ctx.quadraticCurveTo(size * 0.28, size * 0.28, 0, size * 1.9);
    ctx.quadraticCurveTo(-size * 0.28, size * 0.28, -size * 1.9, 0);
    ctx.quadraticCurveTo(-size * 0.28, -size * 0.28, 0, -size * 1.9);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawDot(x, y, radius, color, alpha) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function step(nowMs, dtSeconds) {
    if (!ctx) return;
    const safeDt = Math.max(0, Math.min(dtSeconds, 0.05));
    const timeSec = nowMs * 0.001;

    ctx.clearRect(0, 0, width, height);

    for (let i = 0; i < ambientParticles.length; i += 1) {
      const p = ambientParticles[i];
      if (!reducedMotion) {
        const speedBoost = celebratoryMode ? 1.55 : 1;
        p.x += p.vx * safeDt * speedBoost;
        p.y += p.vy * safeDt * speedBoost;
      }

      if (p.y < -16 || p.x < -16 || p.x > width + 16) {
        ambientParticles[i] = spawnAmbient(false);
        continue;
      }

      const twinkle = 0.55 + 0.45 * Math.sin(timeSec * p.twinkleSpeed + p.phase);
      const alpha = p.alpha * twinkle * (celebratoryMode ? 1.25 : 1);

      if (p.isStar) {
        drawSparkle(p.x, p.y, p.radius, p.color, alpha);
      } else {
        drawDot(p.x, p.y, p.radius, p.color, alpha);
      }
    }

    for (let i = burstParticles.length - 1; i >= 0; i -= 1) {
      const p = burstParticles[i];
      p.life += safeDt;
      if (p.life >= p.maxLife) {
        burstParticles.splice(i, 1);
        continue;
      }

      p.vy += p.gravity * safeDt;
      p.vx *= 0.985;
      p.x += p.vx * safeDt;
      p.y += p.vy * safeDt;

      const progress = p.life / p.maxLife;
      const alpha = 1 - progress * progress;

      if (p.isStar) {
        drawSparkle(p.x, p.y, p.radius * (1 - progress * 0.35), p.color, alpha);
      } else {
        drawDot(p.x, p.y, p.radius * (1 - progress * 0.3), p.color, alpha);
      }
    }
  }

  resize();
  window.addEventListener("resize", resize);

  return {
    emitTapBurst,
    emitCelebration,
    setAmbientCenter,
    step,
    destroy() {
      window.removeEventListener("resize", resize);
      ambientParticles.length = 0;
      burstParticles.length = 0;
    },
  };
}

