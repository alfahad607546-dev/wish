import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeNextStageArrowAngleDeg, NEXT_STAGE_TARGET } from "../src/js/worldMain.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

test("secret stage navigation UI displays exact completion messages and arrow markup without spoilers", async () => {
  const html = await fs.readFile(path.join(ROOT_DIR, "world.html"), "utf8");
  const mainSrc = await fs.readFile(path.join(ROOT_DIR, "src", "js", "worldMain.js"), "utf8");

  assert.match(html, /id="next-stage-compass"/);
  assert.match(html, /id="next-stage-arrow-icon"/);
  assert.match(html, /NEXT STAGE/);
  assert.match(html, /id="surprise-main-line"/);
  assert.match(html, /id="surprise-sub-line"/);
  assert.doesNotMatch(html, /zone-progress-pill/);
  assert.doesNotMatch(html, /current-zone-label/);
  assert.doesNotMatch(html, /zone-progress-count/);
  assert.doesNotMatch(html, /0 \/ 5 explored/);

  assert.match(mainSrc, /✨ All memories explored! A little surprise awaits you ahead\.\.\./);
  assert.match(mainSrc, /Follow the arrow to continue your journey →/);
  assert.match(mainSrc, /You made it! ✨/);

  // Ensure navigation UI never leaks destination spoilers
  const navSlice = mainSrc.slice(
    mainSrc.indexOf("showGuidanceBanner("),
    mainSrc.indexOf("if (\n      this.sanctuaryUnlocked")
  );
  for (const forbidden of [/Proposal/i, /Marriage/i, /Marry\s*Me/i, /Boyfriend/i, /Surprise\s*proposal/i]) {
    assert.doesNotMatch(navSlice, forbidden, `Navigation UI must not leak "${forbidden}"`);
  }
  assert.doesNotMatch(mainSrc, /FINAL PROPOSAL AREA/i);
});

test("computeNextStageArrowAngleDeg tracks destination accurately across movement and 360 camera yaw", () => {
  const girlAhead = { x: 0, z: 5 };
  assert.ok(Math.abs(computeNextStageArrowAngleDeg(girlAhead, NEXT_STAGE_TARGET, 0) - 0) < 1e-6);

  // Camera turned +90deg (looking left toward -X): destination at -Z is to the right of screen (+90deg)
  assert.ok(
    Math.abs(computeNextStageArrowAngleDeg(girlAhead, NEXT_STAGE_TARGET, Math.PI * 0.5) - 90) < 1e-6
  );

  // Camera turned -90deg (looking right toward +X): destination at -Z is to the left of screen (-90deg)
  assert.ok(
    Math.abs(computeNextStageArrowAngleDeg(girlAhead, NEXT_STAGE_TARGET, -Math.PI * 0.5) - -90) < 1e-6
  );

  // Camera turned 180deg (facing entrance +Z): destination is behind viewer (~+-180deg)
  assert.ok(
    Math.abs(Math.abs(computeNextStageArrowAngleDeg(girlAhead, NEXT_STAGE_TARGET, Math.PI)) - 180) < 1e-5
  );
});
