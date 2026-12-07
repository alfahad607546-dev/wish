import * as THREE from "three";

const WING_COLORS = [0xf48fb1, 0xa78bfa, 0x10b981, 0xffffff, 0xfde047, 0xffccb3];

function createSingleButterfly(colorHex) {
  const root = new THREE.Group();

  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x04261a, roughness: 0.5 });
  const wingMat = new THREE.MeshStandardMaterial({
    color: colorHex,
    emissive: colorHex,
    emissiveIntensity: 0.22,
    roughness: 0.35,
    side: THREE.DoubleSide,
  });

  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.015, 0.08, 4, 8), bodyMat);
  body.rotation.x = Math.PI * 0.5;
  root.add(body);

  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0);
  wingShape.quadraticCurveTo(0.11, 0.12, 0.14, 0.02);
  wingShape.quadraticCurveTo(0.12, -0.09, 0, -0.05);
  const wingGeo = new THREE.ShapeGeometry(wingShape);

  const leftPivot = new THREE.Group();
  const leftWing = new THREE.Mesh(wingGeo, wingMat);
  leftWing.rotation.x = -Math.PI * 0.5;
  leftWing.scale.x = -1;
  leftPivot.add(leftWing);
  root.add(leftPivot);

  const rightPivot = new THREE.Group();
  const rightWing = new THREE.Mesh(wingGeo, wingMat);
  rightWing.rotation.x = -Math.PI * 0.5;
  rightPivot.add(rightWing);
  root.add(rightPivot);

  return { root, leftPivot, rightPivot };
}

export class HallButterflies {
  constructor(scene) {
    this.group = new THREE.Group();
    this.items = [];
    this.celebrationCenter = null;

    const anchors = [
      new THREE.Vector3(-2.5, 2.1, 7),
      new THREE.Vector3(2.8, 2.3, -1),
      new THREE.Vector3(-2.2, 2.0, -10),
      new THREE.Vector3(2.4, 2.2, -19),
      new THREE.Vector3(-1.8, 2.1, -35.5),
      new THREE.Vector3(1.6, 2.4, -37.2),
      new THREE.Vector3(0.4, 2.8, -36.0),
      new THREE.Vector3(-0.9, 1.9, -38.4),
      new THREE.Vector3(2.2, 2.2, -34.8),
      new THREE.Vector3(0.0, 2.5, -35.2),
    ];

    anchors.forEach((anchor, i) => {
      const b = createSingleButterfly(WING_COLORS[i % WING_COLORS.length]);
      b.root.position.copy(anchor);
      this.group.add(b.root);
      this.items.push({
        ...b,
        anchor,
        phase: i * 1.15,
        radiusX: 1.2 + (i % 3) * 0.5,
        radiusZ: 1.4 + ((i + 1) % 3) * 0.45,
        speed: 0.65 + (i % 4) * 0.16,
      });
    });

    scene.add(this.group);
  }

  setCelebrationTarget(centerPos) {
    this.celebrationCenter = centerPos ? centerPos.clone() : null;
  }

  update(timeSec, cameraZ = 0) {
    this.items.forEach((item, idx) => {
      if (!this.celebrationCenter && Math.abs(item.anchor.z - cameraZ) > 28) {
        return;
      }
      let targetX;
      let targetY;
      let targetZ;

      if (this.celebrationCenter) {
        const orbitAngle = timeSec * (1.1 + (idx % 3) * 0.25) + item.phase;
        const r = 1.15 + (idx % 4) * 0.36;
        targetX = this.celebrationCenter.x + Math.cos(orbitAngle) * r;
        targetZ = this.celebrationCenter.z + Math.sin(orbitAngle) * r;
        targetY = 1.25 + (idx % 3) * 0.32 + Math.sin(timeSec * 2.8 + item.phase) * 0.28;
      } else {
        const t = timeSec * item.speed + item.phase;
        targetX = item.anchor.x + Math.sin(t) * item.radiusX;
        targetZ = item.anchor.z + Math.cos(t * 0.85) * item.radiusZ;
        targetY = item.anchor.y + Math.sin(t * 2.1) * 0.35;
      }

      // Smoothly fly toward target coordinates
      const lerpAmt = this.celebrationCenter ? 0.045 : 0.2;
      const nx = item.root.position.x + (targetX - item.root.position.x) * lerpAmt;
      const ny = item.root.position.y + (targetY - item.root.position.y) * lerpAmt;
      const nz = item.root.position.z + (targetZ - item.root.position.z) * lerpAmt;

      const dx = nx - item.root.position.x;
      const dz = nz - item.root.position.z;
      if (Math.hypot(dx, dz) > 1e-4) {
        item.root.rotation.y = Math.atan2(dx, dz);
      }
      item.root.position.set(nx, ny, nz);

      const flap = Math.sin(timeSec * 14 + item.phase) * 0.88;
      item.leftPivot.rotation.z = flap;
      item.rightPivot.rotation.z = -flap;
    });
  }
}
