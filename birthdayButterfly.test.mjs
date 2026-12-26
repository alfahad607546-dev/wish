import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  evalCubicBezier,
  evalCubicBezierTangent,
  shortestAngleDeltaDeg,
  computeDynamicNameFloralLayout,
  BirthdayButterflyExperience,
} from "./BirthdayButterfly.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = __dirname;

test("world.html renders personalized Someone Special birthday heading, flowers, and butterfly stage while preserving letters", async () => {
  const html = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");
  assert.match(html, /HAPPY BIRTHDAY/);
  assert.match(html, /id="birthday-name"/);
  assert.match(html, /aria-label="SOMEONE SPECIAL"/);
  assert.match(html, /Happy Birthday Someone Special!/);
  assert.match(html, /id="birthday-butterfly-stage"/);

  const flowerSlots = html.match(/data-flower-slot=/g) || [];
  assert.equal(flowerSlots.length, 5, "Should place 5 delicate non-overcrowded flowers near selected letters");

  // Preserve Three Letters & cards
  assert.match(html, /Three Letters For You/);
  assert.match(html, /data-letter-card="wish"/);
  assert.match(html, /data-letter-card="you"/);
  assert.match(html, /data-letter-card="our-world"/);
});

test("Cubic Bezier flight path helper maintains exact endpoints and C1 tangents", () => {
  const p0 = { x: -80, y: 50 };
  const p1 = { x: 40, y: 90 };
  const p2 = { x: 220, y: 110 };
  const p3 = { x: 340, y: 130 };

  assert.deepEqual(evalCubicBezier(p0, p1, p2, p3, 0), p0);
  assert.deepEqual(evalCubicBezier(p0, p1, p2, p3, 1), p3);

  const t0 = evalCubicBezierTangent(p0, p1, p2, p3, 0);
  assert.deepEqual(t0, { x: 3 * (p1.x - p0.x), y: 3 * (p1.y - p0.y) });

  assert.equal(shortestAngleDeltaDeg(350, 10), 20);
  assert.equal(shortestAngleDeltaDeg(10, 350), -20);
});

test("BirthdayButterflyExperience steps cleanly from entering -> exploring -> approaching -> feeding -> cruising", () => {
  const exp = new BirthdayButterflyExperience();
  exp.stageRect = { left: 0, top: 0, width: 1200, height: 800 };
  exp.headingBox = { x: 600, y: 150, width: 480, height: 70 };
  exp.flowers = [
    { id: 0, x: 420, y: 120, bloomed: false, bloomProgress: 0, bloomDelaySec: 0, bendDeg: 0, bendVel: 0, petalRipple: 0, petalRippleVel: 0, nectarIntensity: 0 },
    { id: 1, x: 760, y: 135, bloomed: false, bloomProgress: 0, bloomDelaySec: 0, bendDeg: 0, bendVel: 0, petalRipple: 0, petalRippleVel: 0, nectarIntensity: 0 },
  ];
  exp.metricsDirty = false;
  exp.curve = {
    p0: { x: -80, y: 50 },
    p1: { x: 140, y: 95 },
    p2: { x: 380, y: 105 },
    p3: { x: 520, y: 120 },
    startAlt: 42,
    endAlt: 24,
    arcAmp: 10,
  };
  exp.pos = { x: -80, y: 50, alt: 42 };
  exp.vel = { x: 185, y: 16 };
  exp.state = "entering";
  exp.stateElapsed = 0;
  exp.stateDuration = 1.2;

  const seenStates = new Set([exp.state]);
  let maxBendOnFeed = 0;
  let maxLegExtend = 0;
  let maxProboscis = 0;
  let maxFlightFreq = 0;
  let minFeedFreq = Infinity;

  let timeSec = 0;
  const dt = 1 / 60;
  for (let i = 0; i < 60 * 9; i += 1) {
    timeSec += dt;
    exp.updateFlowers(dt, timeSec);
    exp.updateButterfly(dt, timeSec);
    seenStates.add(exp.state);

    if (exp.state === "entering" || exp.state === "cruising") {
      maxFlightFreq = Math.max(maxFlightFreq, exp.wingFreq);
    }
    if (exp.state === "feeding") {
      maxBendOnFeed = Math.max(maxBendOnFeed, Math.abs(exp.activeFlower.bendDeg));
      maxLegExtend = Math.max(maxLegExtend, exp.legExtend);
      maxProboscis = Math.max(maxProboscis, exp.proboscisExtend);
      minFeedFreq = Math.min(minFeedFreq, exp.wingFreq);
    }
  }

  assert.ok(seenStates.has("entering"), "Should enter from outside screen");
  assert.ok(seenStates.has("exploring"), "Should explore around letters");
  assert.ok(seenStates.has("approaching"), "Should approach a selected flower");
  assert.ok(seenStates.has("feeding"), "Should land and collect nectar");
  assert.ok(seenStates.has("cruising"), "Should take off and fly toward another flower");
  assert.ok(exp.flowers.every((f) => f.bloomProgress === 1), "All flowers should bloom");
  assert.ok(maxBendOnFeed > 2.5, `Flower stem should bend subtly on landing (got ${maxBendOnFeed})`);
  assert.ok(maxLegExtend > 0.9, "Butterfly legs should extend to touch flower on landing");
  assert.ok(maxProboscis > 0.7, "Proboscis should extend softly during nectar collection");
  assert.ok(minFeedFreq < maxFlightFreq * 0.5, "Wings should slow down softly when perched");
});

test("computeDynamicNameFloralLayout adapts flower count, spread, non-overlap, and bounds across Ana, Asma, Ananya, Mohammed, Alexander and all viewports", () => {
  const sampleNames = [
    { name: "Ana", chars: 3, widthFactor: 2.15, expectedCount: 2 },
    { name: "Asma", chars: 4, widthFactor: 2.95, expectedCount: 3 },
    { name: "Ananya", chars: 6, widthFactor: 4.35, expectedCount: 4 },
    { name: "Mohammed", chars: 8, widthFactor: 6.2, expectedCount: 5 },
    { name: "Alexander", chars: 9, widthFactor: 6.75, expectedCount: 5 },
  ];
  const viewports = [
    { label: "Mobile Portrait", width: 390, height: 844, nameHeight: 32, sideMargin: 60, topSpace: 14, botSpace: 12 },
    { label: "Mobile Landscape", width: 844, height: 390, nameHeight: 46, sideMargin: 180, topSpace: 22, botSpace: 18 },
    { label: "Tablet", width: 768, height: 1024, nameHeight: 49, sideMargin: 150, topSpace: 24, botSpace: 20 },
    { label: "Desktop", width: 1280, height: 800, nameHeight: 71, sideMargin: 320, topSpace: 34, botSpace: 28 },
  ];

  for (const vp of viewports) {
    const spans = [];
    for (const s of sampleNames) {
      const nameWidth = Math.round(vp.nameHeight * s.widthFactor);
      const layout = computeDynamicNameFloralLayout({
        nameWidth,
        nameHeight: vp.nameHeight,
        charCount: s.chars,
        availableBounds: {
          minX: -vp.sideMargin,
          maxX: nameWidth + vp.sideMargin,
          minY: -vp.topSpace,
          maxY: vp.nameHeight + vp.botSpace,
        },
      });

      assert.equal(
        layout.count,
        s.expectedCount,
        `${vp.label} / ${s.name}: expected ${s.expectedCount} flowers, got ${layout.count}`
      );
      assert.equal(layout.slots.length, s.expectedCount);

      const minSlotX = Math.min(...layout.slots.map((p) => p.x));
      const maxSlotX = Math.max(...layout.slots.map((p) => p.x));
      const floralSpan = maxSlotX - minSlotX;
      spans.push({ name: s.name, span: floralSpan });

      for (const slot of layout.slots) {
        // Must stay inside visual boundary
        assert.ok(slot.x - slot.radius >= layout.bounds.minX - 0.5, `${vp.label} / ${s.name}: clipped left`);
        assert.ok(slot.x + slot.radius <= layout.bounds.maxX + 0.5, `${vp.label} / ${s.name}: clipped right`);
        assert.ok(slot.y - slot.radius >= layout.bounds.minY - 0.5, `${vp.label} / ${s.name}: clipped top`);
        assert.ok(slot.y + slot.radius <= layout.bounds.maxY + 0.5, `${vp.label} / ${s.name}: clipped bottom`);

        // Must never overlap the letter glyph bounding box
        const nearX = Math.max(layout.textBox.left, Math.min(slot.x, layout.textBox.right));
        const nearY = Math.max(layout.textBox.top, Math.min(slot.y, layout.textBox.bottom));
        const distToLetters = Math.hypot(slot.x - nearX, slot.y - nearY);
        assert.ok(
          distToLetters >= slot.radius * 0.9,
          `${vp.label} / ${s.name}: flower ${slot.id} overlapped letters (dist=${distToLetters.toFixed(1)}, r=${slot.radius})`
        );
      }

      // Flowers must maintain mutual clearance without piling up
      for (let a = 0; a < layout.slots.length; a += 1) {
        for (let b = a + 1; b < layout.slots.length; b += 1) {
          const fa = layout.slots[a];
          const fb = layout.slots[b];
          const sep = Math.hypot(fa.x - fb.x, fa.y - fb.y);
          assert.ok(sep >= (fa.radius + fb.radius) * 0.78, `${vp.label} / ${s.name}: flowers ${a}&${b} too close (${sep})`);
        }
      }
    }

    // Longer names must produce proportionally wider floral span
    assert.ok(spans[0].span < spans[1].span, `${vp.label}: Asma must span wider than Ana`);
    assert.ok(spans[1].span < spans[2].span, `${vp.label}: Ananya must span wider than Asma`);
    assert.ok(spans[2].span < spans[3].span, `${vp.label}: Mohammed must span wider than Ananya`);
    assert.ok(spans[3].span < spans[4].span, `${vp.label}: Alexander must span wider than Mohammed`);
  }
});

test("BirthdayButterflyExperience rebuilds dynamically on name/resize/font updates and constrains butterfly within floral visual bounds", async () => {
  const { renderCustomizedHeadingLetters } = await import("./publicSiteLoader.js");

  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origRO = globalThis.ResizeObserver;
  const origMO = globalThis.MutationObserver;

  let currentName = "ANA";
  let roCallback = null;
  let moCallback = null;
  let fontReadyResolve = null;

  const widthByName = {
    ANA: 135,
    ASMA: 185,
    ANANYA: 280,
    MOHAMMED: 410,
    ALEXANDER: 455,
  };

  function makeEl(tag, isSvg = false) {
    const el = {
      tagName: tag.toUpperCase(),
      isSvg,
      className: "",
      dataset: {},
      attributes: {},
      style: {},
      children: [],
      hidden: false,
      textContent: "",
      _innerHTML: "",
      setAttribute(k, v) {
        this.attributes[k] = String(v);
        if (k === "aria-label" && this.id === "birthday-name") {
          currentName = String(v);
        }
      },
      getAttribute(k) {
        return this.attributes[k] ?? null;
      },
      appendChild(c) {
        c.parentNode = this;
        this.children.push(c);
        return c;
      },
      remove() {
        if (this.parentNode) {
          this.parentNode.children = this.parentNode.children.filter((x) => x !== this);
        }
      },
      contains(classPart) {
        return String(this.className || "").split(/\s+/).includes(classPart);
      },
      classList: {
        add(c) { el.className = `${el.className} ${c}`.trim(); },
        remove(c) { el.className = el.className.split(/\s+/).filter((x) => x !== c).join(" "); },
        contains(c) { return el.className.split(/\s+/).includes(c); },
      },
      closest(sel) {
        if (sel === ".birthday-showcase") return showcaseEl;
        return null;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const cls = sel.startsWith(".") ? sel.slice(1) : null;
        const attrMatch = /^\[([^\]]+)\]$/.exec(sel);
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (cls && String(c.className || "").split(/\s+/).includes(cls)) out.push(c);
            if (attrMatch && c.attributes && attrMatch[1] in c.attributes) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      getBoundingClientRect() {
        if (this.id === "letters-stage") return { left: 0, top: 0, width: 1280, height: 800, right: 1280, bottom: 800 };
        if (this.id === "birthday-showcase") return { left: 100, top: 70, width: 1080, height: 220, right: 1180, bottom: 290 };
        if (this.className.includes("birthday-kicker")) return { left: 500, top: 84, width: 280, height: 18, right: 780, bottom: 102 };
        if (this.className.includes("birthday-divider")) return { left: 560, top: 214, width: 160, height: 10, right: 720, bottom: 224 };
        if (this.id === "birthday-name") {
          const w = widthByName[currentName] || 240;
          const h = 68;
          const left = 640 - w * 0.5;
          const top = 128;
          return { left, top, width: w, height: h, right: left + w, bottom: top + h };
        }
        // Flower anchor / core inside birthday-name
        const owner = findAncestorAnchor(this) || this;
        const lx = parseFloat(owner.style.left || "0");
        const ly = parseFloat(owner.style.top || "0");
        const hRect = headingEl.getBoundingClientRect();
        const cx = hRect.left + lx;
        const cy = hRect.top + ly;
        return { left: cx - 3, top: cy - 3, width: 6, height: 6, right: cx + 3, bottom: cy + 3 };
      },
    };
    Object.defineProperty(el, "innerHTML", {
      get() { return el._innerHTML; },
      set(val) {
        el._innerHTML = String(val);
        if (!val) el.children = [];
        if (String(val).includes("kayal-flower__core")) {
          const stem = makeEl("g", true);
          stem.className = "kayal-flower__stem-group";
          const head = makeEl("g", true);
          head.className = "kayal-flower__head";
          const core = makeEl("circle", true);
          core.className = "kayal-flower__core";
          const petal = makeEl("path", true);
          petal.className = "kayal-flower__petal";
          head.appendChild(petal);
          head.appendChild(core);
          stem.appendChild(head);
          el.appendChild(stem);
        } else if (String(val).includes("kb-legs")) {
          const legs = makeEl("g", true);
          legs.className = "kb-legs";
          const prob = makeEl("path", true);
          prob.className = "kb-proboscis";
          el.appendChild(legs);
          el.appendChild(prob);
        }
      },
    });
    return el;
  }

  function findAncestorAnchor(node) {
    let cur = node;
    while (cur) {
      if (String(cur.className || "").includes("kayal-flower-anchor")) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  const stageEl = makeEl("section");
  stageEl.id = "letters-stage";
  const showcaseEl = makeEl("div");
  showcaseEl.id = "birthday-showcase";
  const kickerEl = makeEl("p");
  kickerEl.className = "birthday-kicker";
  const headingEl = makeEl("h1");
  headingEl.id = "birthday-name";
  const dividerEl = makeEl("div");
  dividerEl.className = "birthday-divider";
  const overlayEl = makeEl("div");
  overlayEl.id = "birthday-butterfly-stage";
  showcaseEl.appendChild(kickerEl);
  showcaseEl.appendChild(headingEl);
  showcaseEl.appendChild(dividerEl);
  stageEl.appendChild(showcaseEl);
  stageEl.appendChild(overlayEl);

  const fontReadyPromise = new Promise((r) => { fontReadyResolve = r; });

  globalThis.document = {
    hidden: false,
    fonts: { ready: fontReadyPromise },
    createElement: (t) => makeEl(t, false),
    createElementNS: (_ns, t) => makeEl(t, true),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.window = {
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  };
  globalThis.ResizeObserver = class {
    constructor(cb) { roCallback = cb; }
    observe() {}
    disconnect() {}
  };
  globalThis.MutationObserver = class {
    constructor(cb) { moCallback = cb; }
    observe() {}
    disconnect() {}
  };

  try {
    renderCustomizedHeadingLetters(headingEl, "Ana", globalThis.document);
    // Custom heading renders clean letter wraps without hardcoded static flower anchors
    assert.equal(headingEl.querySelectorAll(".kayal-flower-anchor").length, 0);

    const exp = new BirthdayButterflyExperience({ stageEl, overlayEl, headingEl });
    assert.equal(exp.flowers.length, 2, "Ana renders compact 2-flower arrangement");
    const anaSpan = Math.abs(exp.flowers[1].x - exp.flowers[0].x);

    // Waypoints clamped strictly within floral visual boundary & clear of letters
    const safePt = exp.clampToFloralBoundary(exp.headingBox.x, exp.headingBox.y, true);
    assert.ok(safePt.y <= exp.headingBox.y - exp.headingBox.height * 0.5, "Butterfly avoids overlapping middle of letters");
    assert.ok(safePt.x >= exp.floralBounds.left && safePt.x <= exp.floralBounds.right);

    // ResizeObserver & fonts.ready mark layout dirty cleanly
    exp.layoutDirty = false;
    roCallback?.();
    assert.equal(exp.layoutDirty, true, "ResizeObserver must schedule dynamic layout recalculation");

    exp.layoutDirty = false;
    fontReadyResolve?.();
    await fontReadyPromise;
    assert.equal(exp.layoutDirty, true, "document.fonts.ready must trigger layout recalculation");

    // Dynamic name change (Ana -> Alexander) via renderCustomizedHeadingLetters + MutationObserver updates floral layout
    renderCustomizedHeadingLetters(headingEl, "Alexander", globalThis.document);
    moCallback?.();
    exp.refreshMetrics();
    assert.equal(exp.flowers.length, 5, "Alexander expands to balanced 5-flower arrangement");
    const alexSpan = Math.max(...exp.flowers.map((f) => f.x)) - Math.min(...exp.flowers.map((f) => f.x));
    assert.ok(alexSpan > anaSpan * 2, "Alexander floral composition expands dynamically with actual rendered name width");

    exp.destroy();
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.ResizeObserver = origRO;
    globalThis.MutationObserver = origMO;
  }
});
