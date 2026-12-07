import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

function parseGlbJson(buffer) {
  const magic = buffer.subarray(0, 4).toString("ascii");
  assert.equal(magic, "glTF");
  const jsonChunkLen = buffer.readUInt32LE(12);
  const jsonText = buffer.subarray(20, 20 + jsonChunkLen).toString("utf8");
  return JSON.parse(jsonText);
}

test("boy.glb and girl.glb match restored original cute cartoon models and animations", async () => {
  const boyBuf = await fs.readFile(path.join(ROOT_DIR, "public", "assets", "models", "boy.glb"));
  const girlBuf = await fs.readFile(path.join(ROOT_DIR, "public", "assets", "models", "girl.glb"));

  const boyJson = parseGlbJson(boyBuf);
  const girlJson = parseGlbJson(girlBuf);

  const boyNodeNames = new Set(boyJson.nodes.map((n) => n.name));
  const girlNodeNames = new Set(girlJson.nodes.map((n) => n.name));

  for (const required of ["Hips", "Torso", "Head", "LeftArm", "RightArm", "LeftLeg", "RightLeg"]) {
    assert.ok(boyNodeNames.has(required), `boy.glb missing ${required}`);
    assert.ok(girlNodeNames.has(required), `girl.glb missing ${required}`);
  }

  // Ensure modified detailing nodes are completely removed
  for (const removed of ["LeftEyelid", "RightEyelid", "LeftForearm", "LeftShin", "SkirtPivot", "HairBackPivot", "HairStrandsPivot"]) {
    assert.equal(boyNodeNames.has(removed), false, `boy.glb should not have ${removed}`);
    assert.equal(girlNodeNames.has(removed), false, `girl.glb should not have ${removed}`);
  }

  assert.equal(boyJson.images?.length || 0, 0, "original boy.glb should not have embedded fabric textures");
  assert.equal(girlJson.images?.length || 0, 0, "original girl.glb should not have embedded fabric textures");

  const boyClips = new Set((boyJson.animations || []).map((a) => a.name));
  const girlClips = new Set((girlJson.animations || []).map((a) => a.name));
  assert.deepEqual([...boyClips].sort(), ["Idle", "Kneel", "Walk"]);
  assert.deepEqual([...girlClips].sort(), ["Idle", "Walk"]);
});
