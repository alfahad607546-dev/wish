import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MEMORY_ZONES } from "../src/js/config/worldConfig.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

test("All 10 wall photo frames keep their positions cleanly with uploaded memories & reserved empty slots", async () => {
  const allFrames = MEMORY_ZONES.flatMap((z) => z.photos);
  assert.equal(allFrames.length, 10);

  for (const frame of allFrames) {
    assert.equal(frame.caption, "", `Frame ${frame.id} should have no quote or caption`);
    assert.equal(frame.isPersonalSlot, true);
    assert.match(frame.futurePath, /^\.\/public\/assets\/personal-photos\/memory-\d{2}\.(jpg|mp4)$/);
  }

  await fs.stat(path.join(ROOT_DIR, "public", "assets", "personal-photos", "README.txt"));
});

test("MemoryHall uses polished black granite floor, Reflector reflections, and luxury bench colliders", async () => {
  const hallSrc = await fs.readFile(
    path.join(ROOT_DIR, "src", "js", "environment", "MemoryHall.js"),
    "utf8"
  );
  assert.match(hallSrc, /createBlackGraniteTexture/);
  assert.match(hallSrc, /Reflector/);
  assert.match(hallSrc, /benchZs/);
});
