/**
 * Personalized Birthday Botanical Butterfly & Interactive Heading Flowers.
 * Renders a 3D-perspective butterfly that enters from off-screen, explores the
 * KAYALVIZHI letters while tiny decorative flowers bloom near selected letters,
 * approaches along smooth C1 Bezier arcs, lands with leg contact & stem-bend physics,
 * sips nectar with soft wing fluttering, and flies smoothly from flower to flower.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

const FLOWER_THEMES = {
  white: {
    petalOuter: "#ffffff",
    petalInner: "#f3efe2",
    petalStroke: "rgba(198, 166, 107, 0.48)",
    coreOuter: "#facc15",
    coreInner: "#b45309",
    leafColor: "#1b5e43",
    stemColor: "#2d6a4f",
    glowColor: "rgba(250, 204, 21, 0.52)",
    size: 26,
    petalCount: 5,
    stemCurve: "M16 32 Q14 23 16 14",
    leaves: [
      "M15 26 C8 24, 6 19, 13 21 Z",
      "M16 24 C22 21, 24 16, 17 19 Z",
    ],
  },
  pink: {
    petalOuter: "#fff2f6",
    petalInner: "#f4adc2",
    petalStroke: "rgba(190, 104, 134, 0.42)",
    coreOuter: "#f59e0b",
    coreInner: "#92400e",
    leafColor: "#246348",
    stemColor: "#2d6a4f",
    glowColor: "rgba(251, 191, 36, 0.48)",
    size: 25,
    petalCount: 5,
    stemCurve: "M16 32 Q19 23 16 14",
    leaves: [
      "M17 25 C24 23, 25 17, 18 20 Z",
      "M16 27 C10 25, 8 20, 14 22 Z",
    ],
  },
  yellow: {
    petalOuter: "#fef9c3",
    petalInner: "#facc15",
    petalStroke: "rgba(180, 128, 22, 0.45)",
    coreOuter: "#d97706",
    coreInner: "#78350f",
    leafColor: "#1e5b41",
    stemColor: "#2d6a4f",
    glowColor: "rgba(253, 224, 71, 0.56)",
    size: 23,
    petalCount: 5,
    stemCurve: "M16 32 Q13 22 16 14",
    leaves: ["M14 26 C7 24, 7 18, 13 21 Z"],
  },
  "pink-cream": {
    petalOuter: "#fffaf8",
    petalInner: "#f6bdd0",
    petalStroke: "rgba(186, 114, 138, 0.4)",
    coreOuter: "#fbbf24",
    coreInner: "#9a3412",
    leafColor: "#215c43",
    stemColor: "#2d6a4f",
    glowColor: "rgba(251, 191, 36, 0.5)",
    size: 24,
    petalCount: 6,
    stemCurve: "M16 32 Q18 22 16 14",
    leaves: [
      "M16 26 C23 24, 24 18, 17 21 Z",
      "M15 24 C9 22, 8 17, 14 20 Z",
    ],
  },
  "white-gold": {
    petalOuter: "#ffffff",
    petalInner: "#f7ecd2",
    petalStroke: "rgba(198, 166, 107, 0.52)",
    coreOuter: "#fbbf24",
    coreInner: "#b45309",
    leafColor: "#19573e",
    stemColor: "#2d6a4f",
    glowColor: "rgba(250, 204, 21, 0.55)",
    size: 25,
    petalCount: 5,
    stemCurve: "M16 32 Q14 22 16 14",
    leaves: ["M15 25 C22 23, 23 18, 17 20 Z"],
  },
};

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(t) {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

export function shortestAngleDeltaDeg(fromDeg, toDeg) {
  let diff = ((toDeg - fromDeg + 180) % 360 + 360) % 360 - 180;
  if (diff < -180) diff += 360;
  return diff;
}

export function evalCubicBezier(p0, p1, p2, p3, u) {
  const t = clamp(u, 0, 1);
  const inv = 1 - t;
  const inv2 = inv * inv;
  const t2 = t * t;
  return {
    x:
      inv2 * inv * p0.x +
      3 * inv2 * t * p1.x +
      3 * inv * t2 * p2.x +
      t2 * t * p3.x,
    y:
      inv2 * inv * p0.y +
      3 * inv2 * t * p1.y +
      3 * inv * t2 * p2.y +
      t2 * t * p3.y,
  };
}

export function evalCubicBezierTangent(p0, p1, p2, p3, u) {
  const t = clamp(u, 0, 1);
  const inv = 1 - t;
  return {
    x:
      3 * inv * inv * (p1.x - p0.x) +
      6 * inv * t * (p2.x - p1.x) +
      3 * t * t * (p3.x - p2.x),
    y:
      3 * inv * inv * (p1.y - p0.y) +
      6 * inv * t * (p2.y - p1.y) +
      3 * t * t * (p3.y - p2.y),
  };
}

function createFlowerDom(anchorEl, themeKey, idx) {
  const theme = FLOWER_THEMES[themeKey] || FLOWER_THEMES.white;
  const uid = `kf-${idx}-${Math.random().toString(36).slice(2, 7)}`;

  const root = document.createElement("span");
  root.className = "kayal-flower";
  root.dataset.flowerTheme = themeKey;

  const nectarGlow = document.createElement("span");
  nectarGlow.className = "kayal-flower__nectar-glow";
  nectarGlow.style.background = `radial-gradient(circle, ${theme.glowColor} 0%, rgba(255, 245, 200, 0.25) 45%, transparent 72%)`;

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 32 34");
  svg.setAttribute("class", "kayal-flower__svg");
  svg.style.width = `${theme.size}px`;
  svg.style.height = `${Math.round(theme.size * 1.06)}px`;

  const petalAngleStep = 360 / theme.petalCount;
  let petalsMarkup = "";
  for (let p = 0; p < theme.petalCount; p += 1) {
    const rot = (p * petalAngleStep).toFixed(1);
    petalsMarkup += `
      <g class="kayal-flower__petal-wrap" transform="rotate(${rot} 16 14)">
        <path class="kayal-flower__petal"
          d="M16 14 C12.4 10.6, 12.2 5.4, 16 4.4 C19.8 5.4, 19.6 10.6, 16 14 Z"
          fill="url(#${uid}-petal)"
          stroke="${theme.petalStroke}"
          stroke-width="0.55" />
      </g>`;
  }

  const leavesMarkup = theme.leaves
    .map(
      (d) =>
        `<path d="${d}" fill="${theme.leafColor}" opacity="0.9" stroke="#0b3826" stroke-width="0.35" />`
    )
    .join("");

  svg.innerHTML = `
    <defs>
      <radialGradient id="${uid}-petal" cx="50%" cy="68%" r="72%">
        <stop offset="0%" stop-color="${theme.petalInner}" />
        <stop offset="72%" stop-color="${theme.petalOuter}" />
        <stop offset="100%" stop-color="${theme.petalOuter}" />
      </radialGradient>
      <radialGradient id="${uid}-core" cx="42%" cy="38%" r="65%">
        <stop offset="0%" stop-color="${theme.coreOuter}" />
        <stop offset="100%" stop-color="${theme.coreInner}" />
      </radialGradient>
    </defs>
    <g class="kayal-flower__stem-group">
      <path d="${theme.stemCurve}" fill="none" stroke="${theme.stemColor}" stroke-width="1.55" stroke-linecap="round" />
      ${leavesMarkup}
      <g class="kayal-flower__head">
        ${petalsMarkup}
        <circle class="kayal-flower__core" cx="16" cy="14" r="2.9" fill="url(#${uid}-core)" />
        <circle cx="15.2" cy="13.2" r="0.9" fill="#fffbeb" opacity="0.78" />
      </g>
    </g>
  `;

  root.appendChild(nectarGlow);
  root.appendChild(svg);
  anchorEl.appendChild(root);

  const stemGroup = svg.querySelector(".kayal-flower__stem-group");
  const headGroup = svg.querySelector(".kayal-flower__head");
  const coreEl = svg.querySelector(".kayal-flower__core");
  const petalEls = Array.from(svg.querySelectorAll(".kayal-flower__petal"));

  return {
    id: idx,
    themeKey,
    anchorEl,
    root,
    svg,
    stemGroup,
    headGroup,
    coreEl,
    petalEls,
    nectarGlow,
    // Metrics in stage coordinates
    x: 0,
    y: 0,
    // Bloom & physical spring state
    bloomed: false,
    bloomProgress: 0,
    bloomDelaySec: idx * 0.14,
    bendDeg: 0,
    bendVel: 0,
    petalRipple: 0,
    petalRippleVel: 0,
    nectarIntensity: 0,
  };
}

function createButterflyActorDom(hostEl) {
  const shadowEl = document.createElement("div");
  shadowEl.className = "kb-shadow";

  const actorEl = document.createElement("div");
  actorEl.className = "kb-actor";

  const wingSvg = (side) => {
    const isLeft = side === "left";
    const mirror = isLeft ? `transform="translate(48, 0) scale(-1, 1)"` : "";
    const gradId = `kb-wing-grad-${side}`;
    const accentId = `kb-wing-irid-${side}`;
    // Drawn in right-wing coordinate space (hinge at x=0, span 0..48, height 56)
    return `
      <svg class="kb-wing-svg" viewBox="0 0 48 58" aria-hidden="true">
        <defs>
          <linearGradient id="${gradId}" x1="5%" y1="15%" x2="95%" y2="85%">
            <stop offset="0%" stop-color="#fff8e6" />
            <stop offset="32%" stop-color="#ebd093" />
            <stop offset="70%" stop-color="#c99b4a" />
            <stop offset="100%" stop-color="#0d3d2c" />
          </linearGradient>
          <radialGradient id="${accentId}" cx="45%" cy="40%" r="55%">
            <stop offset="0%" stop-color="#6ee7b7" stop-opacity="0.34" />
            <stop offset="100%" stop-color="#c6a66b" stop-opacity="0" />
          </radialGradient>
        </defs>
        <g ${mirror}>
          <!-- Forewing -->
          <path d="M1 25 C8 8, 28 3, 44 10 C47 16, 42 29, 28 32 C17 34, 6 31, 1 25 Z"
            fill="url(#${gradId})" stroke="#0a3324" stroke-width="1.25" />
          <path d="M4 24 C12 11, 27 7, 40 12 C42 17, 36 27, 24 29 C14 30, 7 28, 4 24 Z"
            fill="url(#${accentId})" />
          <!-- Wing veins -->
          <path d="M3 25 Q18 17 39 14 M3 25 Q20 22 36 22 M3 26 Q17 27 29 29"
            stroke="rgba(10, 51, 36, 0.34)" stroke-width="0.7" fill="none" />
          <!-- Pearl marginal spots -->
          <circle cx="40.5" cy="13.5" r="1.45" fill="#fffdf7" opacity="0.92" />
          <circle cx="38.2" cy="19.5" r="1.25" fill="#fffdf7" opacity="0.88" />
          <circle cx="33.5" cy="25.2" r="1.1" fill="#fffdf7" opacity="0.84" />
          <circle cx="33.5" cy="11.2" r="1.0" fill="#fef3c7" opacity="0.8" />
          <!-- Hindwing -->
          <path d="M1 29 C11 30, 26 32, 30 41 C31 48, 22 55, 13 51 C6 47, 2 38, 1 29 Z"
            fill="url(#${gradId})" stroke="#0a3324" stroke-width="1.15" />
          <path d="M3 31 Q15 36 24 44 M3 32 Q12 41 16 49"
            stroke="rgba(10, 51, 36, 0.3)" stroke-width="0.65" fill="none" />
          <circle cx="23.5" cy="46.5" r="1.2" fill="#fffdf7" opacity="0.86" />
          <circle cx="17.5" cy="48.8" r="1.05" fill="#fffdf7" opacity="0.82" />
        </g>
      </svg>`;
  };

  const leftWingHinge = document.createElement("div");
  leftWingHinge.className = "kb-wing-hinge kb-wing-hinge--left";
  leftWingHinge.innerHTML = wingSvg("left");

  const rightWingHinge = document.createElement("div");
  rightWingHinge.className = "kb-wing-hinge kb-wing-hinge--right";
  rightWingHinge.innerHTML = wingSvg("right");

  const bodyEl = document.createElement("div");
  bodyEl.className = "kb-body";
  bodyEl.innerHTML = `
    <svg class="kb-body-svg" viewBox="0 0 28 54" aria-hidden="true">
      <defs>
        <linearGradient id="kb-thorax-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#1b543f" />
          <stop offset="55%" stop-color="#0b3324" />
          <stop offset="100%" stop-color="#041c13" />
        </linearGradient>
      </defs>
      <!-- 6 slender jointed legs -->
      <g class="kb-legs" stroke="#182a22" stroke-width="1.05" fill="none" stroke-linecap="round">
        <path class="kb-leg" d="M12.2 19 L7.5 16.5 L5.5 13" />
        <path class="kb-leg" d="M15.8 19 L20.5 16.5 L22.5 13" />
        <path class="kb-leg" d="M11.8 23.5 L6.2 23.8 L4.4 21.5" />
        <path class="kb-leg" d="M16.2 23.5 L21.8 23.8 L23.6 21.5" />
        <path class="kb-leg" d="M12.2 27.5 L7.5 31.5 L6.3 34" />
        <path class="kb-leg" d="M15.8 27.5 L20.5 31.5 L21.7 34" />
      </g>
      <!-- Extendable nectar proboscis -->
      <path class="kb-proboscis" d="M14 13.5 C14 10.5, 16.2 9.5, 15.2 11.8"
        stroke="#4b3a24" stroke-width="0.95" fill="none" stroke-linecap="round" />
      <!-- Abdomen & Thorax -->
      <ellipse cx="14" cy="34.5" rx="2.35" ry="9.8" fill="url(#kb-thorax-grad)" />
      <ellipse cx="14" cy="22.8" rx="3.05" ry="5.6" fill="url(#kb-thorax-grad)" />
      <!-- Subtle champagne body highlights -->
      <path d="M12.2 31.5 Q14 32.3 15.8 31.5 M12.4 35.5 Q14 36.2 15.6 35.5 M12.7 39.2 Q14 39.8 15.3 39.2"
        stroke="rgba(227, 198, 134, 0.55)" stroke-width="0.75" fill="none" />
      <!-- Head & compound eyes -->
      <circle cx="14" cy="15.8" r="2.35" fill="#07281c" />
      <circle cx="12.1" cy="15.4" r="1.0" fill="#020d09" />
      <circle cx="15.9" cy="15.4" r="1.0" fill="#020d09" />
      <!-- Delicate clubbed antennae -->
      <path d="M13.1 13.8 C11 9.2, 8.6 6.2, 6.8 4.4" stroke="#0c3425" stroke-width="0.9" fill="none" stroke-linecap="round" />
      <path d="M14.9 13.8 C17 9.2, 19.4 6.2, 21.2 4.4" stroke="#0c3425" stroke-width="0.9" fill="none" stroke-linecap="round" />
      <circle cx="6.6" cy="4.2" r="1.1" fill="#c6a66b" />
      <circle cx="21.4" cy="4.2" r="1.1" fill="#c6a66b" />
    </svg>
  `;

  actorEl.appendChild(leftWingHinge);
  actorEl.appendChild(rightWingHinge);
  actorEl.appendChild(bodyEl);

  hostEl.appendChild(shadowEl);
  hostEl.appendChild(actorEl);

  // Pooled golden nectar sparkle motes (zero allocation/GC during animation)
  const motes = [];
  for (let i = 0; i < 8; i += 1) {
    const el = document.createElement("span");
    el.className = "kb-nectar-mote";
    el.style.opacity = "0";
    hostEl.appendChild(el);
    motes.push({
      el,
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      life: 0,
      maxLife: 1,
      scale: 1,
    });
  }

  return {
    shadowEl,
    actorEl,
    leftWingHinge,
    rightWingHinge,
    legsEl: bodyEl.querySelector(".kb-legs"),
    proboscisEl: bodyEl.querySelector(".kb-proboscis"),
    motes,
  };
}

const FLOWER_THEME_CYCLE = Object.freeze([
  "white",
  "pink",
  "yellow",
  "pink-cream",
  "white-gold",
]);

function circlesOverlapLetterBox(x, y, radius, box, pad = 2) {
  const nearestX = clamp(x, box.left, box.right);
  const nearestY = clamp(y, box.top, box.bottom);
  return Math.hypot(x - nearestX, y - nearestY) < radius + pad;
}

function pushOutsideLetterBox(x, y, radius, box, bounds, pad = 2) {
  if (!circlesOverlapLetterBox(x, y, radius, box, pad)) {
    return {
      x: clamp(x, bounds.minX + radius, bounds.maxX - radius),
      y: clamp(y, bounds.minY + radius, bounds.maxY - radius),
    };
  }

  const req = radius + pad;
  const candidates = [];

  // Push left or right outside horizontal letter bounds if room exists inside showcase bounds
  const leftCandX = box.left - req;
  if (leftCandX >= bounds.minX + radius) {
    candidates.push({ x: leftCandX, y: clamp(y, bounds.minY + radius, bounds.maxY - radius) });
  }
  const rightCandX = box.right + req;
  if (rightCandX <= bounds.maxX - radius) {
    candidates.push({ x: rightCandX, y: clamp(y, bounds.minY + radius, bounds.maxY - radius) });
  }

  // Push above or below letter glyph box only if vertical clearance exists without touching kicker/divider
  const topCandY = box.top - req;
  if (topCandY >= bounds.minY + radius) {
    candidates.push({ x: clamp(x, bounds.minX + radius, bounds.maxX - radius), y: topCandY });
  }
  const botCandY = box.bottom + req;
  if (botCandY <= bounds.maxY - radius) {
    candidates.push({ x: clamp(x, bounds.minX + radius, bounds.maxX - radius), y: botCandY });
  }

  // Corner diagonal fallbacks just outside glyph corners
  candidates.push(
    {
      x: clamp(box.left - req, bounds.minX + radius, bounds.maxX - radius),
      y: clamp(y <= (box.top + box.bottom) * 0.5 ? box.top - req * 0.25 : box.bottom + req * 0.25, bounds.minY + radius, bounds.maxY - radius),
    },
    {
      x: clamp(box.right + req, bounds.minX + radius, bounds.maxX - radius),
      y: clamp(y <= (box.top + box.bottom) * 0.5 ? box.top - req * 0.25 : box.bottom + req * 0.25, bounds.minY + radius, bounds.maxY - radius),
    }
  );

  let best = candidates[0];
  let bestDist = Infinity;
  for (const c of candidates) {
    if (circlesOverlapLetterBox(c.x, c.y, radius, box, pad * 0.5)) continue;
    const d = Math.hypot(c.x - x, c.y - y);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

/**
 * Computes a balanced, non-overlapping perimeter floral arrangement around ANY rendered customer name.
 * Measures actual width, height, character length, space gaps, and available showcase bounds across
 * desktop, tablet, mobile portrait, and mobile landscape without hardcoding any specific name.
 */
export function computeDynamicNameFloralLayout({
  nameWidth = 300,
  nameHeight = 60,
  charCount = 0,
  spacePositions = [],
  availableBounds = null,
} = {}) {
  const safeW = Math.max(40, Number(nameWidth) || 40);
  const safeH = Math.max(20, Number(nameHeight) || 20);
  const widthRatio = safeW / safeH;
  const effectiveChars =
    Number(charCount) > 0
      ? Number(charCount)
      : Math.max(1, Math.round(safeW / Math.max(16, safeH * 0.62)));

  let count;
  if (widthRatio < 2.5 || effectiveChars <= 3) {
    count = 2;
  } else if (widthRatio < 3.65 || effectiveChars <= 4) {
    count = 3;
  } else if (widthRatio < 5.45 || effectiveChars <= 7) {
    count = 4;
  } else {
    count = 5;
  }

  // Tight glyph box inside heading line box so serifs/ascenders remain completely untouched
  const textBox = {
    left: 0,
    top: safeH * 0.08,
    right: safeW,
    bottom: safeH * 0.88,
  };

  const defaultTopPad = clamp(safeH * 0.42, 14, 34);
  const defaultBottomPad = clamp(safeH * 0.36, 12, 28);
  const defaultSidePad = clamp(safeH * 0.62, 22, 52);

  const bounds = {
    minX: Number.isFinite(availableBounds?.minX) ? availableBounds.minX : -defaultSidePad,
    maxX: Number.isFinite(availableBounds?.maxX) ? availableBounds.maxX : safeW + defaultSidePad,
    minY: Number.isFinite(availableBounds?.minY) ? availableBounds.minY : -defaultTopPad,
    maxY: Number.isFinite(availableBounds?.maxY) ? availableBounds.maxY : safeH + defaultBottomPad,
  };

  const availLeft = Math.max(0, -bounds.minX);
  const availRight = Math.max(0, bounds.maxX - safeW);
  const minSideSpace = Math.min(availLeft, availRight);

  let scale = clamp(safeH / 58, 0.58, 1.04);
  if (minSideSpace > 0 && minSideSpace < 24) {
    scale = clamp(Math.min(scale, minSideSpace / 24), 0.5, 1.04);
  }

  const baseRadius = 12 * scale;
  const sideClear = baseRadius + clamp(safeH * 0.14, 4, 12);
  const leftFlankX = clamp(-sideClear, bounds.minX + baseRadius, -baseRadius - 2);
  const rightFlankX = clamp(safeW + sideClear, safeW + baseRadius + 2, bounds.maxX - baseRadius);

  const upperY = clamp(textBox.top + safeH * 0.06, bounds.minY + baseRadius, textBox.bottom - baseRadius);
  const lowerY = clamp(textBox.bottom - safeH * 0.06, textBox.top + baseRadius, bounds.maxY - baseRadius);
  const canPlaceCrownAbove = textBox.top - bounds.minY >= baseRadius * 2 + 2;
  const crownY = canPlaceCrownAbove
    ? clamp(textBox.top - baseRadius - 2, bounds.minY + baseRadius, textBox.top - baseRadius)
    : clamp(textBox.top - baseRadius * 0.35, bounds.minY + baseRadius, upperY);

  const spaceFrac =
    Array.isArray(spacePositions) && spacePositions.length > 0
      ? clamp(Number(spacePositions[Math.floor(spacePositions.length / 2)]) || 0.5, 0.25, 0.75)
      : 0.5;
  const crownX =
    count >= 5 && !canPlaceCrownAbove && (!Array.isArray(spacePositions) || spacePositions.length === 0)
      ? clamp(-sideClear * 1.35, bounds.minX + baseRadius, leftFlankX - baseRadius * 0.4)
      : clamp(safeW * spaceFrac, bounds.minX + baseRadius, bounds.maxX - baseRadius);

  let rawSlots;
  if (count === 2) {
    rawSlots = [
      { x: leftFlankX, y: upperY, themeKey: FLOWER_THEME_CYCLE[0] },
      { x: rightFlankX, y: lowerY, themeKey: FLOWER_THEME_CYCLE[1] },
    ];
  } else if (count === 3) {
    rawSlots = [
      { x: leftFlankX, y: upperY, themeKey: FLOWER_THEME_CYCLE[0] },
      { x: rightFlankX, y: canPlaceCrownAbove ? upperY : clamp(safeH * 0.22, bounds.minY + baseRadius, safeH * 0.45), themeKey: FLOWER_THEME_CYCLE[1] },
      { x: canPlaceCrownAbove ? clamp(safeW * 0.62, safeW * 0.35, rightFlankX) : rightFlankX, y: canPlaceCrownAbove ? lowerY : clamp(safeH * 0.82, safeH * 0.55, bounds.maxY - baseRadius), themeKey: FLOWER_THEME_CYCLE[2] },
    ];
    if (bounds.maxY - textBox.bottom >= baseRadius * 2 + 2) {
      rawSlots[1] = { x: rightFlankX, y: upperY, themeKey: FLOWER_THEME_CYCLE[1] };
      rawSlots[2] = { x: rightFlankX * 0.98, y: textBox.bottom + baseRadius + 1, themeKey: FLOWER_THEME_CYCLE[2] };
    } else {
      rawSlots[1] = { x: rightFlankX, y: clamp(textBox.top + safeH * 0.04, bounds.minY + baseRadius, safeH * 0.42), themeKey: FLOWER_THEME_CYCLE[1] };
      rawSlots[2] = { x: rightFlankX, y: clamp(textBox.bottom - safeH * 0.02, safeH * 0.58, bounds.maxY - baseRadius), themeKey: FLOWER_THEME_CYCLE[2] };
    }
  } else if (count === 4) {
    rawSlots = [
      { x: leftFlankX, y: upperY, themeKey: FLOWER_THEME_CYCLE[0] },
      { x: rightFlankX, y: upperY, themeKey: FLOWER_THEME_CYCLE[1] },
      { x: leftFlankX, y: lowerY, themeKey: FLOWER_THEME_CYCLE[2] },
      { x: rightFlankX, y: lowerY, themeKey: FLOWER_THEME_CYCLE[3] },
    ];
  } else {
    rawSlots = [
      { x: leftFlankX, y: upperY, themeKey: FLOWER_THEME_CYCLE[0] },
      { x: rightFlankX, y: upperY, themeKey: FLOWER_THEME_CYCLE[1] },
      { x: leftFlankX, y: lowerY, themeKey: FLOWER_THEME_CYCLE[2] },
      { x: crownX, y: crownY, themeKey: FLOWER_THEME_CYCLE[3] },
      { x: rightFlankX, y: lowerY, themeKey: FLOWER_THEME_CYCLE[4] },
    ];
  }

  // Enforce strict non-overlap against letter bounding box, showcase bounds, and sibling flowers
  const resolved = [];
  for (let i = 0; i < rawSlots.length; i += 1) {
    const raw = rawSlots[i];
    const theme = FLOWER_THEMES[raw.themeKey] || FLOWER_THEMES.white;
    const itemRadius = (theme.size * scale) * 0.44;
    let pos = pushOutsideLetterBox(raw.x, raw.y, itemRadius, textBox, bounds, 2);

    // Resolve flower-to-flower overlap gracefully inside outer perimeter bounds
    for (let j = 0; j < resolved.length; j += 1) {
      const other = resolved[j];
      const minSep = (itemRadius + other.radius) * 0.96;
      const dx = pos.x - other.x;
      const dy = pos.y - other.y;
      const dist = Math.hypot(dx, dy);
      if (dist < minSep) {
        const pushAngle = dist > 0.5 ? Math.atan2(dy, dx) : i % 2 === 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
        const nudged = pushOutsideLetterBox(
          other.x + Math.cos(pushAngle) * (minSep + 2),
          other.y + Math.sin(pushAngle) * (minSep + 2),
          itemRadius,
          textBox,
          bounds,
          2
        );
        if (Math.hypot(nudged.x - other.x, nudged.y - other.y) >= dist) {
          pos = nudged;
        }
      }
    }

    resolved.push({
      id: i,
      themeKey: raw.themeKey,
      x: Math.round(pos.x * 10) / 10,
      y: Math.round(pos.y * 10) / 10,
      scale: Math.round(scale * 1000) / 1000,
      radius: Math.round(itemRadius * 10) / 10,
    });
  }

  return {
    count: resolved.length,
    scale: Math.round(scale * 1000) / 1000,
    nameWidth: safeW,
    nameHeight: safeH,
    textBox,
    bounds,
    slots: resolved,
  };
}

export class BirthdayButterflyExperience {
  constructor({ stageEl, overlayEl, headingEl } = {}) {
    this.stageEl = stageEl;
    this.overlayEl = overlayEl;
    this.headingEl = headingEl;

    this.flowers = [];
    this.floralLayerEl = null;
    this.lastHeadingSignature = "";
    this.lastLayoutSignature = "";
    this.actor = null;
    this.rafId = 0;
    this.running = false;
    this.destroyed = false;
    this.metricsDirty = true;
    this.layoutDirty = true;
    this.reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

    this.stageRect = { left: 0, top: 0, width: 1024, height: 768 };
    this.headingBox = { x: 512, y: 140, width: 420, height: 70 };
    this.floralBounds = null;

    // Butterfly kinematic state
    this.state = "entering";
    this.stateElapsed = 0;
    this.stateDuration = 1.35;
    this.bloomTriggerStarted = false;
    this.activeFlower = null;
    this.lastFlowerId = -1;
    this.perchOffsetDeg = 12;
    this.moteEmitTimer = 0;

    this.pos = { x: -85, y: 55, alt: 40 };
    this.vel = { x: 145, y: 12 };
    this.yawDeg = 96;
    this.pitchDeg = 8;
    this.rollDeg = 0;
    this.wingPhase = 0;
    this.wingFreq = 8.4;
    this.wingAmp = 62;
    this.wingRestCenter = 28;
    this.legExtend = 0;
    this.proboscisExtend = 0;

    // Curve control points for C1-continuous Bezier motion
    this.curve = {
      p0: { x: -85, y: 55 },
      p1: { x: 90, y: 35 },
      p2: { x: 260, y: 110 },
      p3: { x: 460, y: 120 },
      startAlt: 40,
      endAlt: 26,
      arcAmp: 12,
    };

    this.cleanups = [];
    this.init();
  }

  init() {
    if (!this.stageEl || !this.overlayEl || !this.headingEl) return;

    this.actor = createButterflyActorDom(this.overlayEl);
    this.syncFloralComposition({ forceRebuild: true });
    this.refreshMetrics();

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => {
        this.layoutDirty = true;
        this.metricsDirty = true;
      });
      ro.observe(this.stageEl);
      ro.observe(this.headingEl);
      const showcaseEl = this.headingEl.closest?.(".birthday-showcase");
      if (showcaseEl) ro.observe(showcaseEl);
      this.cleanups.push(() => ro.disconnect());
    }

    if (typeof MutationObserver !== "undefined") {
      const mo = new MutationObserver(() => {
        this.layoutDirty = true;
        this.metricsDirty = true;
      });
      mo.observe(this.headingEl, {
        childList: true,
        characterData: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-label"],
      });
      this.cleanups.push(() => mo.disconnect());
    }

    const onResize = () => {
      this.layoutDirty = true;
      this.metricsDirty = true;
    };
    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("orientationchange", onResize, { passive: true });
    this.cleanups.push(() => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    });

    if (document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!this.destroyed) {
          this.layoutDirty = true;
          this.metricsDirty = true;
        }
      });
    }

    const onVisibility = () => {
      if (document.hidden) {
        this.pause();
      } else if (!this.stageEl.hidden && !this.destroyed) {
        this.layoutDirty = true;
        this.metricsDirty = true;
        this.start();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    this.cleanups.push(() => document.removeEventListener("visibilitychange", onVisibility));

    if (this.reducedMotion) {
      this.applyReducedMotionStaticScene();
      return;
    }

    this.setupInitialEntryCurve();
    this.start();
  }

  measureHeadingCompositionInputs() {
    const hRect = this.headingEl.getBoundingClientRect();
    const sRect = this.stageEl.getBoundingClientRect();
    const showcaseEl = this.headingEl.closest?.(".birthday-showcase");
    const showcaseRect = showcaseEl?.getBoundingClientRect?.() || sRect;
    const kickerEl = showcaseEl?.querySelector?.(".birthday-kicker");
    const dividerEl = showcaseEl?.querySelector?.(".birthday-divider");
    const kickerRect = kickerEl?.getBoundingClientRect?.() || null;
    const dividerRect = dividerEl?.getBoundingClientRect?.() || null;

    const rawText = String(
      this.headingEl.getAttribute?.("aria-label") || this.headingEl.textContent || ""
    )
      .replace(/\u00a0/g, " ")
      .trim();
    const charCount = rawText.replace(/\s+/g, "").length;

    const spacePositions = [];
    if (hRect.width > 0) {
      const wraps = Array.from(this.headingEl.querySelectorAll(".kayal-letter-wrap"));
      for (const w of wraps) {
        const ch = (w.textContent || "").replace(/\u00a0/g, " ");
        if (ch === " " && typeof w.getBoundingClientRect === "function") {
          const wr = w.getBoundingClientRect();
          if (wr.width >= 0) {
            spacePositions.push((wr.left - hRect.left + wr.width * 0.5) / hRect.width);
          }
        }
      }
    }

    const sideMargin = 10;
    const vertMargin = 4;
    const leftBound = Math.max(showcaseRect.left, sRect.left) + sideMargin;
    const rightBound = Math.min(showcaseRect.right, sRect.right) - sideMargin;
    const topBarrier = kickerRect ? kickerRect.bottom + vertMargin : Math.max(showcaseRect.top, sRect.top) + 6;
    const bottomBarrier = dividerRect ? dividerRect.top - vertMargin : Math.min(showcaseRect.bottom, sRect.bottom) - 6;

    const availableBounds =
      hRect.width > 0 && hRect.height > 0
        ? {
            minX: leftBound - hRect.left,
            maxX: rightBound - hRect.left,
            minY: Math.min(-10, topBarrier - hRect.top),
            maxY: Math.max(hRect.height + 10, bottomBarrier - hRect.top),
          }
        : null;

    return {
      rawText,
      hRect,
      sRect,
      showcaseRect,
      nameWidth: hRect.width > 0 ? hRect.width : Math.max(120, charCount * 24),
      nameHeight: hRect.height > 0 ? hRect.height : 48,
      charCount,
      spacePositions,
      availableBounds,
    };
  }

  ensureFloralLayer() {
    if (!this.headingEl || typeof document === "undefined") return null;
    // Remove legacy static anchors if present so only dynamic measured floral anchors exist
    for (const oldAnchor of Array.from(this.headingEl.querySelectorAll(".kayal-flower-anchor"))) {
      if (!oldAnchor.classList.contains("kayal-flower-anchor--dynamic")) {
        oldAnchor.remove();
      }
    }
    let layer = this.headingEl.querySelector(".birthday-floral-layer");
    if (!layer) {
      layer = document.createElement("span");
      layer.className = "birthday-floral-layer";
      layer.setAttribute("aria-hidden", "true");
      this.headingEl.appendChild(layer);
    }
    this.floralLayerEl = layer;
    return layer;
  }

  syncFloralComposition({ forceRebuild = false } = {}) {
    if (!this.stageEl || !this.headingEl) return;
    const inputs = this.measureHeadingCompositionInputs();
    const layout = computeDynamicNameFloralLayout(inputs);
    const headingChanged = inputs.rawText !== this.lastHeadingSignature;
    const countChanged = layout.count !== this.flowers.length;
    const needsRebuild = forceRebuild || headingChanged || countChanged || !this.floralLayerEl;

    this.lastHeadingSignature = inputs.rawText;
    this.lastLayoutSignature = `${Math.round(layout.nameWidth)}x${Math.round(layout.nameHeight)}:${layout.count}`;

    const layer = this.ensureFloralLayer();
    if (!layer) return;

    if (needsRebuild) {
      this.flowers.forEach((f) => f.anchorEl?.remove?.());
      this.flowers = [];
      this.activeFlower = null;
      this.queuedFlower = null;
      this.lastFlowerId = -1;

      this.flowers = layout.slots.map((slot, idx) => {
        const anchor = document.createElement("span");
        anchor.className = `kayal-flower-anchor kayal-flower-anchor--dynamic kayal-flower-anchor--${slot.themeKey}`;
        anchor.dataset.flowerSlot = slot.themeKey;
        anchor.setAttribute("aria-hidden", "true");
        anchor.style.left = `${slot.x.toFixed(1)}px`;
        anchor.style.top = `${slot.y.toFixed(1)}px`;
        anchor.style.transform = `translate(-50%, -50%) scale(${slot.scale})`;
        layer.appendChild(anchor);

        const flowerObj = createFlowerDom(anchor, slot.themeKey, idx);
        if (this.bloomTriggerStarted || this.reducedMotion) {
          flowerObj.bloomed = true;
          flowerObj.bloomProgress = 1;
          flowerObj.bloomDelaySec = 0;
          flowerObj.root.style.opacity = "1";
          flowerObj.root.style.transform = "scale(1)";
        }
        return flowerObj;
      });
    } else {
      layout.slots.forEach((slot, idx) => {
        const f = this.flowers[idx];
        if (!f?.anchorEl) return;
        f.anchorEl.style.left = `${slot.x.toFixed(1)}px`;
        f.anchorEl.style.top = `${slot.y.toFixed(1)}px`;
        f.anchorEl.style.transform = `translate(-50%, -50%) scale(${slot.scale})`;
      });
    }

    this.layoutDirty = false;
  }

  getResolvedFloralBounds() {
    if (this.floralBounds) return this.floralBounds;
    const w = this.stageRect?.width || 1024;
    const h = this.stageRect?.height || 768;
    const hx = this.headingBox?.x || w * 0.5;
    const hy = this.headingBox?.y || 140;
    const hw = this.headingBox?.width || 420;
    const hh = this.headingBox?.height || 70;
    return {
      left: Math.max(24, hx - hw * 0.5 - 56),
      right: Math.min(w - 24, hx + hw * 0.5 + 56),
      top: Math.max(24, hy - hh * 0.5 - 48),
      bottom: Math.min(h - 24, hy + hh * 0.5 + 36),
    };
  }

  clampToFloralBoundary(x, y, avoidLetters = true) {
    const b = this.getResolvedFloralBounds();
    let cx = clamp(x, b.left, b.right);
    let cy = clamp(y, b.top, b.bottom);

    if (avoidLetters && this.headingBox) {
      const hLeft = this.headingBox.x - this.headingBox.width * 0.5 - 6;
      const hRight = this.headingBox.x + this.headingBox.width * 0.5 + 6;
      const hTop = this.headingBox.y - this.headingBox.height * 0.5 + 2;
      const hBottom = this.headingBox.y + this.headingBox.height * 0.5 - 2;
      if (cx > hLeft && cx < hRight && cy > hTop && cy < hBottom) {
        const aboveY = this.headingBox.y - this.headingBox.height * 0.5 - 16;
        if (aboveY >= b.top) {
          cy = aboveY;
        } else {
          cx = cx <= this.headingBox.x ? Math.max(b.left, hLeft - 14) : Math.min(b.right, hRight + 14);
        }
      }
    }
    return { x: cx, y: cy };
  }

  refreshMetrics() {
    if (!this.stageEl || !this.headingEl) return;
    const sRect = this.stageEl.getBoundingClientRect();
    if (sRect.width === 0 || sRect.height === 0) return;

    if (this.layoutDirty) {
      this.syncFloralComposition();
    }

    const hRect = this.headingEl.getBoundingClientRect();
    const showcaseEl = this.headingEl.closest?.(".birthday-showcase");
    const showcaseRect = showcaseEl?.getBoundingClientRect?.() || sRect;
    const headerEl = this.stageEl.querySelector?.(".letters-header");
    const headerBottom = headerEl?.getBoundingClientRect?.()?.bottom ?? sRect.top + 16;
    const dividerEl = showcaseEl?.querySelector?.(".birthday-divider");
    const msgEl = showcaseEl?.querySelector?.(".birthday-message");
    const showcaseBottom = (msgEl || dividerEl)?.getBoundingClientRect?.()?.bottom ?? showcaseRect.bottom;

    this.stageRect = {
      left: sRect.left,
      top: sRect.top,
      width: sRect.width,
      height: sRect.height,
    };

    this.headingBox = {
      x: hRect.left - sRect.left + hRect.width * 0.5,
      y: hRect.top - sRect.top + hRect.height * 0.5,
      width: hRect.width,
      height: hRect.height,
    };

    let minFX = hRect.left - sRect.left;
    let maxFX = hRect.right - sRect.left;
    let minFY = hRect.top - sRect.top;
    let maxFY = hRect.bottom - sRect.top;

    for (const f of this.flowers) {
      const targetRect = (f.coreEl || f.root || f.anchorEl).getBoundingClientRect();
      f.x = targetRect.left - sRect.left + targetRect.width * 0.5;
      f.y = targetRect.top - sRect.top + targetRect.height * 0.5;
      minFX = Math.min(minFX, f.x);
      maxFX = Math.max(maxFX, f.x);
      minFY = Math.min(minFY, f.y);
      maxFY = Math.max(maxFY, f.y);
    }

    const actorHalfW = sRect.width < 640 ? 22 : 28;
    const actorHalfH = sRect.width < 640 ? 20 : 25;
    const safeMinX = Math.max(showcaseRect.left - sRect.left + actorHalfW, actorHalfW + 8);
    const safeMaxX = Math.min(showcaseRect.right - sRect.left - actorHalfW, sRect.width - actorHalfW - 8);
    const safeMinY = Math.max(headerBottom - sRect.top + actorHalfH + 4, showcaseRect.top - sRect.top + actorHalfH * 0.6);
    const safeMaxY = Math.min(showcaseBottom - sRect.top + 8, sRect.height - actorHalfH - 12);

    this.floralBounds = {
      left: clamp(minFX - actorHalfW * 0.85, safeMinX, this.headingBox.x - 18),
      right: clamp(maxFX + actorHalfW * 0.85, this.headingBox.x + 18, safeMaxX),
      top: clamp(minFY - actorHalfH * 1.15, safeMinY, this.headingBox.y - this.headingBox.height * 0.5 - 8),
      bottom: clamp(maxFY + actorHalfH * 0.75, this.headingBox.y + this.headingBox.height * 0.5 + 4, safeMaxY),
    };

    this.metricsDirty = false;
  }

  applyReducedMotionStaticScene() {
    this.layoutDirty = true;
    this.refreshMetrics();
    this.flowers.forEach((f) => {
      f.bloomed = true;
      f.bloomProgress = 1;
      f.root.style.opacity = "1";
      f.root.style.transform = "scale(1)";
    });
    const f = this.flowers[1] || this.flowers[0];
    if (f && this.actor) {
      this.pos = { x: f.x, y: f.y, alt: 0 };
      this.yawDeg = 22;
      this.legExtend = 1;
      this.proboscisExtend = 0.8;
      this.renderActor(0, 26);
    }
  }

  setupInitialEntryCurve() {
    this.layoutDirty = true;
    this.refreshMetrics();
    const b = this.getResolvedFloralBounds();
    const startX = Math.max(10, b.left - 18);
    const startY = clamp(this.headingBox.y - this.headingBox.height * 0.85, b.top, this.headingBox.y - 16);
    const rawDest = this.clampToFloralBoundary(
      this.headingBox.x - this.headingBox.width * 0.16,
      this.headingBox.y - this.headingBox.height * 0.65 - 12,
      true
    );

    this.pos = { x: startX, y: startY, alt: 38 };
    this.vel = { x: 165, y: 8 };
    this.yawDeg = (Math.atan2(this.vel.y, this.vel.x) * 180) / Math.PI + 90;

    this.curve = {
      p0: { x: startX, y: startY },
      p1: this.clampToFloralBoundary(lerp(startX, rawDest.x, 0.35), startY - 12, true),
      p2: this.clampToFloralBoundary(lerp(startX, rawDest.x, 0.72), rawDest.y - 14, true),
      p3: rawDest,
      startAlt: 38,
      endAlt: 22,
      arcAmp: 7,
    };
    this.state = "entering";
    this.stateElapsed = 0;
    this.stateDuration = 1.15;
  }

  pickNextFlower() {
    if (!this.flowers.length) return null;
    const candidates = this.flowers.filter((f) => f.id !== this.lastFlowerId);
    const pool = candidates.length ? candidates : this.flowers;
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    this.lastFlowerId = chosen.id;
    return chosen;
  }

  transitionToApproaching(flower) {
    if (!flower) return;
    if (this.metricsDirty) this.refreshMetrics();
    this.activeFlower = flower;

    const p0 = { x: this.pos.x, y: this.pos.y };
    const p3 = { x: flower.x, y: flower.y };
    const dist = Math.hypot(p3.x - p0.x, p3.y - p0.y);

    // Match outgoing tangent velocity for C1 continuity
    const speed = Math.max(70, Math.hypot(this.vel.x, this.vel.y));
    const dirX = this.vel.x / speed;
    const dirY = this.vel.y / speed;
    const leadDist = clamp(dist * 0.36, 36, 125);

    const p1 = this.clampToFloralBoundary(
      p0.x + dirX * leadDist,
      p0.y + dirY * leadDist,
      true
    );

    // Flare-in gently from slightly above and beside the blossom
    const sideSign = p0.x <= p3.x ? -1 : 1;
    const approachDist = clamp(dist * 0.28, 28, 72);
    const p2 = this.clampToFloralBoundary(
      p3.x + sideSign * approachDist * 0.65,
      p3.y - approachDist * 0.85,
      true
    );

    this.perchOffsetDeg = sideSign * (14 + Math.random() * 20);
    const perch = this.getFlowerPerchPos(flower);
    p3.x = perch.x;
    p3.y = perch.y;
    this.curve = {
      p0,
      p1,
      p2,
      p3,
      startAlt: this.pos.alt,
      endAlt: 0,
      arcAmp: 7,
    };

    this.state = "approaching";
    this.stateElapsed = 0;
    this.stateDuration = clamp(0.68 + dist / 280, 0.85, 1.55);
  }

  getFlowerPerchPos(flower) {
    const bendRad = ((flower.bendDeg || 0) * Math.PI) / 180;
    const tipLiftRadius = 17;
    const perchRad = (this.perchOffsetDeg * Math.PI) / 180;
    const seatBack = 5.5;
    return {
      x: flower.x + Math.sin(bendRad) * tipLiftRadius - Math.sin(perchRad) * seatBack,
      y: flower.y + (1 - Math.cos(bendRad)) * tipLiftRadius * 0.55 + Math.cos(perchRad) * seatBack,
    };
  }

  transitionToTakeoff() {
    const prevFlower = this.activeFlower;
    if (prevFlower) {
      // Gentle elastic spring rebound as butterfly pushes off petals
      prevFlower.bendVel -= 26;
      prevFlower.petalRippleVel += 14;
    }
    this.activeFlower = null;

    if (this.metricsDirty) this.refreshMetrics();
    const p0 = { x: this.pos.x, y: this.pos.y };
    const b = this.getResolvedFloralBounds();

    // Arc gracefully over the upper floral canopy between blossoms, never slicing across the letters
    const nextFlower = this.pickNextFlower();
    const targetCanopyY = clamp(
      this.headingBox.y - this.headingBox.height * 0.65 - 12,
      b.top,
      this.headingBox.y - 16
    );
    const rawDestX = nextFlower
      ? lerp(p0.x, nextFlower.x, 0.48) + (Math.random() - 0.5) * 28
      : this.headingBox.x;
    const p3 = this.clampToFloralBoundary(rawDestX, targetCanopyY, true);

    const yawRad = ((this.yawDeg - 90) * Math.PI) / 180;
    const p1 = this.clampToFloralBoundary(
      p0.x + Math.cos(yawRad) * 28,
      Math.min(p0.y, targetCanopyY) - 18,
      true
    );
    const p2 = this.clampToFloralBoundary(
      lerp(p0.x, p3.x, 0.68),
      Math.min(p0.y, p3.y) - 22,
      true
    );

    this.curve = {
      p0,
      p1,
      p2,
      p3,
      startAlt: 0,
      endAlt: 26,
      arcAmp: 7,
    };
    this.queuedFlower = nextFlower;
    this.state = "cruising";
    this.stateElapsed = 0;
    this.stateDuration = 0.85 + Math.random() * 0.45;
  }

  emitNectarMote(x, y) {
    if (!this.actor) return;
    const mote = this.actor.motes.find((m) => !m.active);
    if (!mote) return;
    mote.active = true;
    mote.x = x + (Math.random() - 0.5) * 8;
    mote.y = y + (Math.random() - 0.5) * 5;
    mote.vx = (Math.random() - 0.5) * 18;
    mote.vy = -(16 + Math.random() * 18);
    mote.life = 0;
    mote.maxLife = 0.9 + Math.random() * 0.55;
    mote.scale = 0.65 + Math.random() * 0.65;
  }

  triggerBloomSequence() {
    if (this.bloomTriggerStarted) return;
    this.bloomTriggerStarted = true;
    this.flowers.forEach((f) => {
      f.bloomed = true;
    });
  }

  updateFlowers(dt, timeSec) {
    for (const f of this.flowers) {
      if (f.bloomed && f.bloomProgress < 1) {
        if (f.bloomDelaySec > 0) {
          f.bloomDelaySec = Math.max(0, f.bloomDelaySec - dt);
        } else {
          f.bloomProgress = Math.min(1, f.bloomProgress + dt * 1.45);
          const e = smoothstep(f.bloomProgress);
          const overshoot = 1 + Math.sin(e * Math.PI) * 0.14;
          if (f.root) {
            f.root.style.opacity = e.toFixed(3);
            f.root.style.transform = `scale(${(0.18 + 0.82 * e * overshoot).toFixed(3)})`;
          }
        }
      }

      // Spring-damper for stem bending under landing weight
      const targetNectar = this.state === "feeding" && this.activeFlower === f ? 1 : 0;
      const targetBend = targetNectar ? 5.2 + Math.sin(timeSec * 2.1) * 0.85 : 0;
      const springForce = (targetBend - f.bendDeg) * 52;
      f.bendVel = (f.bendVel + springForce * dt) * Math.exp(-5.4 * dt);
      f.bendDeg += f.bendVel * dt;

      // Subtle petal tremor from wingbeat downdraft / touchdown
      const targetPetal = targetNectar ? 0.55 + 0.35 * Math.sin(timeSec * 3.8) : 0;
      const petalForce = (targetPetal - f.petalRipple) * 44;
      f.petalRippleVel = (f.petalRippleVel + petalForce * dt) * Math.exp(-6.2 * dt);
      f.petalRipple += f.petalRippleVel * dt;

      f.nectarIntensity += (targetNectar - f.nectarIntensity) * (1 - Math.exp(-6 * dt));

      if (f.stemGroup && f.bloomProgress > 0.05) {
        f.stemGroup.style.transform = `rotate(${f.bendDeg.toFixed(2)}deg)`;
      }
      if (f.headGroup && f.bloomProgress > 0.05) {
        const s = 1 + f.petalRipple * 0.042;
        const wRot = f.petalRipple * 2.1;
        f.headGroup.style.transform = `rotate(${wRot.toFixed(2)}deg) scale(${s.toFixed(3)})`;
      }
      if (f.nectarGlow) {
        const pulse = 0.78 + 0.22 * Math.sin(timeSec * 5.2);
        f.nectarGlow.style.opacity = (f.nectarIntensity * 0.88 * pulse).toFixed(3);
      }
    }
  }

  updateNectarMotes(dt) {
    if (!this.actor) return;
    for (const m of this.actor.motes) {
      if (!m.active) continue;
      m.life += dt;
      if (m.life >= m.maxLife) {
        m.active = false;
        m.el.style.opacity = "0";
        continue;
      }
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.vx *= 0.98;
      const p = m.life / m.maxLife;
      const alpha = p < 0.2 ? p / 0.2 : 1 - (p - 0.2) / 0.8;
      m.el.style.opacity = clamp(alpha * 0.9, 0, 1).toFixed(3);
      m.el.style.transform = `translate3d(${m.x.toFixed(1)}px, ${m.y.toFixed(1)}px, 0) scale(${(m.scale * (0.75 + 0.35 * alpha)).toFixed(2)})`;
    }
  }

  updateButterfly(dt, timeSec) {
    this.stateElapsed += dt;

    if (this.state === "entering") {
      const rawU = clamp(this.stateElapsed / this.stateDuration, 0, 1);
      if (rawU >= 0.35) {
        this.triggerBloomSequence();
      }
      // Smooth ease-in-out glide along Bezier arc
      const u = rawU * rawU * (3 - 2 * rawU);
      const pt = evalCubicBezier(this.curve.p0, this.curve.p1, this.curve.p2, this.curve.p3, u);
      const tan = evalCubicBezierTangent(
        this.curve.p0,
        this.curve.p1,
        this.curve.p2,
        this.curve.p3,
        u
      );
      const bob = Math.sin(timeSec * 4.2) * 5.5 * Math.sin(u * Math.PI);
      this.pos.x = pt.x;
      this.pos.y = pt.y + bob;
      this.pos.alt = lerp(this.curve.startAlt, this.curve.endAlt, u);

      this.vel.x = tan.x / this.stateDuration;
      this.vel.y = tan.y / this.stateDuration;
      this.updateOrientationFromVelocity(dt, 10);
      this.updateWings(dt, 8.6, 36, 22);
      this.legExtend += (0 - this.legExtend) * (1 - Math.exp(-8 * dt));
      this.proboscisExtend += (0 - this.proboscisExtend) * (1 - Math.exp(-10 * dt));

      if (rawU >= 1) {
        this.state = "exploring";
        this.stateElapsed = 0;
        this.stateDuration = 1.25;
        this.exploreOrigin = { x: this.pos.x, y: this.pos.y };
      }
    } else if (this.state === "exploring") {
      // Delicate curved canopy glide tracing the upper floral perimeter proportionally to headingBox width
      const p = clamp(this.stateElapsed / this.stateDuration, 0, 1);
      const b = this.getResolvedFloralBounds();
      const theta = p * Math.PI * 1.45;
      const spanX = clamp((b.right - b.left) * 0.36, 38, Math.max(60, this.headingBox.width * 0.46));
      const canopyCenterY = clamp(
        this.headingBox.y - this.headingBox.height * 0.65 - 12,
        b.top + 8,
        this.headingBox.y - 16
      );
      const spanY = clamp((this.headingBox.y - b.top) * 0.16, 6, 14);
      const clampedTarget = this.clampToFloralBoundary(
        this.headingBox.x + Math.sin(theta - 0.55) * spanX,
        canopyCenterY + Math.sin(theta * 2) * spanY,
        true
      );
      const targetX = clampedTarget.x;
      const targetY = clampedTarget.y;

      const k = 1 - Math.exp(-6.5 * dt);
      const nx = lerp(this.pos.x, targetX, k);
      const ny = lerp(this.pos.y, targetY, k);
      this.vel.x = (nx - this.pos.x) / Math.max(dt, 1e-4);
      this.vel.y = (ny - this.pos.y) / Math.max(dt, 1e-4);
      this.pos.x = nx;
      this.pos.y = ny;
      this.pos.alt = 24 + Math.sin(timeSec * 3.1) * 5;

      this.updateOrientationFromVelocity(dt, 9);
      this.updateWings(dt, 8.2, 34, 22);

      if (p >= 1) {
        this.refreshMetrics();
        this.transitionToApproaching(this.pickNextFlower());
      }
    } else if (this.state === "cruising") {
      const rawU = clamp(this.stateElapsed / this.stateDuration, 0, 1);
      const u = rawU * rawU * (3 - 2 * rawU);
      const pt = evalCubicBezier(this.curve.p0, this.curve.p1, this.curve.p2, this.curve.p3, u);
      const tan = evalCubicBezierTangent(
        this.curve.p0,
        this.curve.p1,
        this.curve.p2,
        this.curve.p3,
        u
      );
      const flutterY = Math.sin(timeSec * 4.8) * this.curve.arcAmp * Math.sin(u * Math.PI);

      this.pos.x = pt.x;
      this.pos.y = pt.y + flutterY;
      this.pos.alt = lerp(this.curve.startAlt, this.curve.endAlt, u);
      this.vel.x = tan.x / this.stateDuration;
      this.vel.y = tan.y / this.stateDuration;

      this.updateOrientationFromVelocity(dt, 10);
      this.updateWings(dt, 8.8, 36, 22);
      this.legExtend += (0 - this.legExtend) * (1 - Math.exp(-9 * dt));
      this.proboscisExtend += (0 - this.proboscisExtend) * (1 - Math.exp(-10 * dt));

      if (rawU >= 1) {
        this.transitionToApproaching(this.queuedFlower || this.pickNextFlower());
      }
    } else if (this.state === "approaching") {
      // Continuously sync curve p3 to live flower perch coordinates (so resize never breaks touchdown!)
      if (this.activeFlower) {
        const perch = this.getFlowerPerchPos(this.activeFlower);
        this.curve.p3.x = perch.x;
        this.curve.p3.y = perch.y;
      }

      const rawU = clamp(this.stateElapsed / this.stateDuration, 0, 1);
      // Natural deceleration curve: swift cruise -> gentle flare-out landing
      const u = 1 - Math.pow(1 - rawU, 2.35);
      const pt = evalCubicBezier(this.curve.p0, this.curve.p1, this.curve.p2, this.curve.p3, u);
      const tan = evalCubicBezierTangent(
        this.curve.p0,
        this.curve.p1,
        this.curve.p2,
        this.curve.p3,
        u
      );
      const envelope = Math.sin(u * Math.PI);
      const breezeY = Math.sin(timeSec * 5.2) * this.curve.arcAmp * envelope * (1 - u);

      this.pos.x = pt.x;
      this.pos.y = pt.y + breezeY;
      this.pos.alt = lerp(this.curve.startAlt, 0, Math.pow(u, 0.85));
      this.vel.x = tan.x / this.stateDuration;
      this.vel.y = tan.y / this.stateDuration;

      if (rawU < 0.72) {
        this.updateOrientationFromVelocity(dt, 9);
        this.updateWings(dt, 8.6, 36, 22);
      } else {
        // Flare-out before touchdown: gentle braking flutter + leg extension
        const flareT = (rawU - 0.72) / 0.28;
        const targetPerchYaw = this.perchOffsetDeg;
        const dYaw = shortestAngleDeltaDeg(this.yawDeg, targetPerchYaw);
        this.yawDeg += dYaw * (1 - Math.exp(-8 * dt));
        // Negative pitchDeg lifts head (-Y) slightly upward during landing flare
        this.pitchDeg += (lerp(-14, 4, flareT) - this.pitchDeg) * (1 - Math.exp(-8 * dt));
        this.rollDeg += (0 - this.rollDeg) * (1 - Math.exp(-8 * dt));
        this.updateWings(dt, lerp(10.2, 5.0, flareT), lerp(32, 18, flareT), 22);
        this.legExtend += (1 - this.legExtend) * (1 - Math.exp(-11 * dt));
      }

      if (rawU >= 1) {
        this.state = "feeding";
        this.stateElapsed = 0;
        this.stateDuration = 2.45 + Math.random() * 1.15;
        this.pos.alt = 0;
        this.legExtend = 1;
        this.moteEmitTimer = 0.08;
        if (this.activeFlower) {
          // Physical landing impulse onto petals & stem
          this.activeFlower.bendVel += 38;
          this.activeFlower.petalRippleVel += 22;
        }
      }
    } else if (this.state === "feeding") {
      // Anchor legs onto petal rim so head/proboscis align right over the golden nectar core
      if (this.activeFlower) {
        const perch = this.getFlowerPerchPos(this.activeFlower);
        this.pos.x = perch.x;
        this.pos.y = perch.y;
      }
      this.pos.alt = 0;

      const feedP = clamp(this.stateElapsed / this.stateDuration, 0, 1);
      // Gentle nectar-probing head dip (+X pitch) & micro swivel
      const targetYaw = this.perchOffsetDeg + Math.sin(timeSec * 2.1) * 4.5;
      this.yawDeg += shortestAngleDeltaDeg(this.yawDeg, targetYaw) * (1 - Math.exp(-6 * dt));
      const targetPitch = 11 + Math.sin(timeSec * 4.5) * 2.6;
      this.pitchDeg += (targetPitch - this.pitchDeg) * (1 - Math.exp(-7 * dt));
      this.rollDeg += (Math.sin(timeSec * 1.6) * 2.2 - this.rollDeg) * (1 - Math.exp(-6 * dt));

      // Wings slow down smoothly into delicate resting breathing flutter
      const flutterAmp = feedP > 0.85 ? lerp(12, 26, (feedP - 0.85) / 0.15) : 12 + 4 * Math.sin(timeSec * 1.4);
      const flutterFreq = feedP > 0.85 ? lerp(2.0, 6.0, (feedP - 0.85) / 0.15) : 2.0;
      this.updateWings(dt, flutterFreq, flutterAmp, 22);

      this.legExtend += (1 - this.legExtend) * (1 - Math.exp(-10 * dt));
      const targetProb = feedP < 0.82 ? 0.85 + 0.15 * Math.sin(timeSec * 6.5) : 0;
      this.proboscisExtend += (targetProb - this.proboscisExtend) * (1 - Math.exp(-9 * dt));

      this.moteEmitTimer -= dt;
      if (this.moteEmitTimer <= 0 && feedP < 0.85) {
        this.moteEmitTimer = 0.24 + Math.random() * 0.18;
        this.emitNectarMote(this.pos.x, this.pos.y - 3);
      }

      if (feedP >= 1) {
        this.transitionToTakeoff();
      }
    }

    // Smoothly compute left/right wing 3D angles (bounded so top-down view never looks edge-on)
    const rawWave = Math.sin(this.wingPhase) + 0.18 * Math.sin(this.wingPhase * 2);
    const wingAngleDeg = clamp(this.wingRestCenter + rawWave * this.wingAmp, -4, 54);
    this.renderActor(wingAngleDeg, rawWave);
  }

  updateOrientationFromVelocity(dt, yawRate = 9) {
    const speed = Math.hypot(this.vel.x, this.vel.y);
    if (speed > 4) {
      const targetYaw = (Math.atan2(this.vel.y, this.vel.x) * 180) / Math.PI + 90;
      const deltaYaw = shortestAngleDeltaDeg(this.yawDeg, targetYaw);
      this.yawDeg += deltaYaw * (1 - Math.exp(-yawRate * dt));

      // Bank into turns naturally + pitch subtly when climbing/diving
      const targetRoll = clamp(-deltaYaw * 0.48, -24, 24);
      const targetPitch = clamp(this.vel.y * 0.055, -18, 14);
      this.rollDeg += (targetRoll - this.rollDeg) * (1 - Math.exp(-7 * dt));
      this.pitchDeg += (targetPitch - this.pitchDeg) * (1 - Math.exp(-7 * dt));
    }
  }

  updateWings(dt, targetFreq, targetAmp, targetCenter) {
    const k = 1 - Math.exp(-6.5 * dt);
    this.wingFreq += (targetFreq - this.wingFreq) * k;
    this.wingAmp += (targetAmp - this.wingAmp) * k;
    this.wingRestCenter += (targetCenter - this.wingRestCenter) * k;
    this.wingPhase += dt * this.wingFreq * Math.PI * 2;
  }

  renderActor(wingAngleDeg, rawWave) {
    if (!this.actor) return;

    const altScale = 1 + (this.pos.alt / 42) * 0.12;
    const tx = this.pos.x.toFixed(2);
    const ty = this.pos.y.toFixed(2);
    const wingTwist = (-rawWave * 9).toFixed(2);

    this.actor.actorEl.style.transform = `perspective(620px) translate3d(${tx}px, ${ty}px, 0) translate(-50%, -56%) rotateZ(${this.yawDeg.toFixed(2)}deg) rotateX(${this.pitchDeg.toFixed(2)}deg) rotateY(${this.rollDeg.toFixed(2)}deg) scale(${altScale.toFixed(3)})`;

    this.actor.leftWingHinge.style.transform = `rotateY(${wingAngleDeg.toFixed(2)}deg) rotateX(${wingTwist}deg)`;
    this.actor.rightWingHinge.style.transform = `rotateY(${(-wingAngleDeg).toFixed(2)}deg) rotateX(${wingTwist}deg)`;

    if (this.actor.legsEl) {
      const legScaleY = 0.78 + this.legExtend * 0.36;
      const legShiftY = this.legExtend * 1.4;
      this.actor.legsEl.style.transform = `translateY(${legShiftY.toFixed(2)}px) scaleY(${legScaleY.toFixed(3)})`;
    }

    if (this.actor.proboscisEl) {
      const tipY = lerp(13.5, 4.2, clamp(this.proboscisExtend, 0, 1));
      const ctrlY = lerp(10.5, 7.8, clamp(this.proboscisExtend, 0, 1));
      const ctrlX = lerp(16.2, 14.3, clamp(this.proboscisExtend, 0, 1));
      this.actor.proboscisEl.setAttribute(
        "d",
        `M14 13.5 C14 ${ctrlY.toFixed(1)}, ${ctrlX.toFixed(1)} ${(tipY - 0.8).toFixed(1)}, 14 ${tipY.toFixed(1)}`
      );
    }

    // 3D ground shadow shrinks, sharpens, and moves underneath body as butterfly descends onto petals
    const shadowDx = 4 + this.pos.alt * 0.42;
    const shadowDy = 5 + this.pos.alt * 0.56;
    const wingSpreadFactor = 0.48 + 0.52 * (1 - clamp(wingAngleDeg / 76, 0, 1));
    const shadowScale = (1.0 - (this.pos.alt / 50) * 0.28) * altScale;
    const shadowOpacity = 0.25 - clamp(this.pos.alt / 50, 0, 0.14);

    this.actor.shadowEl.style.opacity = shadowOpacity.toFixed(3);
    this.actor.shadowEl.style.transform = `translate3d(${(this.pos.x + shadowDx).toFixed(2)}px, ${(this.pos.y + shadowDy).toFixed(2)}px, 0) translate(-50%, -50%) rotate(${this.yawDeg.toFixed(1)}deg) scale(${(shadowScale * wingSpreadFactor).toFixed(3)}, ${shadowScale.toFixed(3)})`;
  }

  start() {
    if (this.running || this.destroyed || this.reducedMotion) return;
    this.running = true;
    let lastMs = performance.now();

    const loop = (nowMs) => {
      if (!this.running || this.destroyed) return;
      const dt = Math.min((nowMs - lastMs) / 1000, 0.045);
      lastMs = nowMs;
      const timeSec = nowMs * 0.001;

      if (this.metricsDirty) {
        this.refreshMetrics();
      }

      this.updateFlowers(dt, timeSec);
      this.updateButterfly(dt, timeSec);
      this.updateNectarMotes(dt);

      this.rafId = window.requestAnimationFrame(loop);
    };

    this.rafId = window.requestAnimationFrame(loop);
  }

  pause() {
    this.running = false;
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  destroy() {
    this.destroyed = true;
    this.pause();
    this.cleanups.forEach((fn) => fn());
    this.cleanups = [];
    this.flowers.forEach((f) => {
      f.root?.remove?.();
      f.anchorEl?.remove?.();
    });
    this.flowers = [];
    this.floralLayerEl?.remove?.();
    this.floralLayerEl = null;
    if (this.actor) {
      this.actor.shadowEl.remove();
      this.actor.actorEl.remove();
      this.actor.motes.forEach((m) => m.el.remove());
      this.actor = null;
    }
  }
}
