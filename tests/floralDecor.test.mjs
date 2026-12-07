import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { FloralDecor } from "../src/js/environment/FloralDecor.js";
import { MemoryHall } from "../src/js/environment/MemoryHall.js";

test("FloralDecor builds all 10 3D flower types with instancing and animates smoothly", () => {
  const scene = new THREE.Scene();
  const decor = new FloralDecor(scene);

  assert.ok(decor.buckets.roses.length > 100, "should place many 3D roses");
  assert.ok(decor.buckets.tulips.length > 10, "should place 3D tulips");
  assert.ok(decor.buckets.lilies.length > 10, "should place 3D white lilies");
  assert.ok(decor.buckets.lavenders.length > 10, "should place 3D lavender spikes");
  assert.ok(decor.buckets.daisies.length > 10, "should place 3D yellow daisies");
  assert.ok(decor.buckets.hydrangeas.length > 10, "should place 3D hydrangeas");
  assert.ok(decor.buckets.babysBreath.length > 10, "should place 3D baby-breath clusters");
  assert.ok(decor.buckets.leaves.length > 100, "should place 3D foliage leaves");
  assert.ok(decor.buckets.scatteredPetals.length > 150, "should scatter floor petals");
  assert.ok(decor.fallingPetals.length >= 60, "should animate falling petals");
  assert.ok(decor.chandeliers.length >= 5, "should build floral chandeliers");
  assert.ok(decor.swayNodes.length >= 20, "should build swaying ceiling floral garlands");

  decor.update(0.016, 2.5, new THREE.Vector3(0, 2, 10));
});

test("MemoryHall keeps the entire central walking path unobstructed", () => {
  const origDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 512,
      height: 512,
      getContext: () => ({
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineCap: "",
        font: "",
        textAlign: "",
        textBaseline: "",
        fillRect() {},
        strokeRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        fillText() {},
      }),
    }),
  };

  try {
    const scene = new THREE.Scene();
    const hall = new MemoryHall(scene);
    hall.unlockSanctuary();

    // Walking straight down the wide center promenade (x = -4..+4, z = 13..-39)
    for (const x of [-3.5, 0, 3.5]) {
      for (let z = 13; z >= -39; z -= 2) {
        const res = hall.resolveMovement(x, z, 0.42);
        assert.ok(
          Math.abs(res.x - x) < 0.01 && Math.abs(res.z - z) < 0.01,
          `Walking path blocked at (${x}, ${z})`
        );
      }
    }
  } finally {
    globalThis.document = origDoc;
  }
});
