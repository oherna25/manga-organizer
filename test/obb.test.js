import test from 'node:test';
import assert from 'node:assert/strict';
import { IDENTITY_Q, canonicalizeQ, poseFromEuler } from '../src/pose.js';
import {
  aabbIntersects,
  aabbOverlapsXZ,
  convexHull2D,
  makeFigureOBB,
  makeOBB,
  obbAxisSlab,
  obbCorners,
  obbFootprintXZ,
  obbFrontLimitZ,
  obbIntersects,
  pointOutsideHull,
  supportHullXZ,
} from '../src/obb.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomQuat(rand) {
  const u1 = rand();
  const u2 = rand() * Math.PI * 2;
  const u3 = rand() * Math.PI * 2;
  const s1 = Math.sqrt(1 - u1);
  const s2 = Math.sqrt(u1);
  return canonicalizeQ(
    s1 * Math.sin(u2),
    s1 * Math.cos(u2),
    s2 * Math.sin(u3),
    s2 * Math.cos(u3),
  );
}

function pointInsideOBB(px, py, pz, obb, margin = 0) {
  const dx = px - obb.x;
  const dy = py - obb.y;
  const dz = pz - obb.z;
  const lx = Math.abs(dx * obb.u0[0] + dy * obb.u0[1] + dz * obb.u0[2]);
  const ly = Math.abs(dx * obb.u1[0] + dy * obb.u1[1] + dz * obb.u1[2]);
  const lz = Math.abs(dx * obb.u2[0] + dy * obb.u2[1] + dz * obb.u2[2]);
  return lx < obb.hx - margin && ly < obb.hy - margin && lz < obb.hz - margin;
}

function monteCarloOverlap(a, b, rand, samples = 3000) {
  for (let i = 0; i < samples; i++) {
    const sx = (rand() * 2 - 1) * (a.hx - 1e-3);
    const sy = (rand() * 2 - 1) * (a.hy - 1e-3);
    const sz = (rand() * 2 - 1) * (a.hz - 1e-3);
    const px = a.x + sx * a.u0[0] + sy * a.u1[0] + sz * a.u2[0];
    const py = a.y + sx * a.u0[1] + sy * a.u1[1] + sz * a.u2[1];
    const pz = a.z + sx * a.u0[2] + sy * a.u1[2] + sz * a.u2[2];
    if (pointInsideOBB(px, py, pz, b, 1e-3)) return true;
  }
  return false;
}

test('obbIntersects handles parallel, touching, edge-edge skewed, and random pairs against Monte Carlo oracle', () => {
  const a = makeOBB('a', 0, 0, 0, 0, IDENTITY_Q, [0.5, 1.0, 0.5]);
  const bTouch = makeOBB('b', 0, 1.0, 0, 0, IDENTITY_Q, [0.5, 1.0, 0.5]);
  const bPen = makeOBB('c', 0, 0.99, 0, 0, IDENTITY_Q, [0.5, 1.0, 0.5]);
  assert.equal(obbIntersects(a, bTouch), false);
  assert.equal(obbIntersects(a, bPen), true);
  assert.equal(aabbIntersects(a, bTouch), false);
  assert.equal(aabbOverlapsXZ(a, 0.99, 0, 1.0, 1.0), true);

  const nScale = 0.5 / Math.sqrt(3);
  const barA = makeOBB('barA', 0, 0, 0, 0, poseFromEuler(0, 0, 45), [1.5, 0.15, 0.15]);
  const barB = makeOBB('barB', 0, nScale, -nScale, nScale, poseFromEuler(0, 45, 0), [0.15, 1.5, 0.15]);
  assert.equal(aabbIntersects(barA, barB), true);
  assert.equal(obbIntersects(barA, barB), false);

  const barBHit = makeOBB('barBHit', 0, 0.1, -0.1, 0.1, poseFromEuler(0, 45, 0), [0.15, 1.5, 0.15]);
  assert.equal(obbIntersects(barA, barBHit), true);

  const skewA = makeOBB('sA', 0, 0, 0, 0, poseFromEuler(0, 0, 45), [2.0, 0.1, 0.1]);
  const skewB = makeOBB('sB', 0, 0.35, -0.35, 0.0, poseFromEuler(0, 0, -45), [2.0, 0.1, 0.1]);
  assert.equal(aabbIntersects(skewA, skewB), true);
  assert.equal(obbIntersects(skewA, skewB), true);
  const skewBDisjoint = makeOBB('sBD', 0, 0.4, -0.4, 0.0, poseFromEuler(0, 0, 45), [2.0, 0.1, 0.1]);
  assert.equal(aabbIntersects(skewA, skewBDisjoint), true);
  assert.equal(obbIntersects(skewA, skewBDisjoint), false);

  const rand = mulberry32(2026);
  let hits = 0;
  let misses = 0;
  for (let i = 0; i < 80; i++) {
    const qA = randomQuat(rand);
    const qB = randomQuat(rand);
    const boxA = makeOBB('rA', 0, 0, 0, 0, qA, [0.1 + rand() * 0.4, 0.4 + rand() * 0.6, 0.3 + rand() * 0.4]);
    const boxB = makeOBB(
      'rB',
      0,
      (rand() * 2 - 1) * 1.1,
      (rand() * 2 - 1) * 1.1,
      (rand() * 2 - 1) * 1.1,
      qB,
      [0.1 + rand() * 0.4, 0.4 + rand() * 0.6, 0.3 + rand() * 0.4],
    );
    const sat = obbIntersects(boxA, boxB, 1e-4);
    const mc = monteCarloOverlap(boxA, boxB, rand, 1200) || monteCarloOverlap(boxB, boxA, rand, 1200);
    if (mc) {
      assert.equal(sat, true);
      hits++;
    } else if (!sat) {
      misses++;
    }
  }
  assert.ok(hits > 10 && misses > 10);
});

test('obbAxisSlab yields exact contact boundaries along X, Y, and Z', () => {
  const tilt25 = poseFromEuler(0, 0, -25);
  const t = 0.16;
  const h = 1.72;
  const d = 1.15;
  const stat = makeOBB('s', 0, 1.0, 0.9, 0.2, tilt25, [t / 2, h / 2, d / 2]);
  const moving = makeOBB('m', 0, 1.0, 0.9, 0.2, tilt25, [t / 2, h / 2, d / 2]);

  const slabX = obbAxisSlab(moving, stat, 0);
  assert.ok(slabX !== null);
  const expectedDx = t / Math.cos((25 * Math.PI) / 180);
  assert.ok(Math.abs(slabX[0] - (1.0 - expectedDx)) < 1e-5);
  assert.ok(Math.abs(slabX[1] - (1.0 + expectedDx)) < 1e-5);

  const rand = mulberry32(99);
  for (let i = 0; i < 60; i++) {
    const qA = randomQuat(rand);
    const qB = randomQuat(rand);
    const boxS = makeOBB('s', 0, 0.3, 0.8, -0.1, qA, [0.12, 0.85, 0.55]);
    const boxM = makeOBB(
      'm',
      0,
      0.3 + (rand() * 2 - 1) * 0.4,
      0.8 + (rand() * 2 - 1) * 0.4,
      -0.1 + (rand() * 2 - 1) * 0.4,
      qB,
      [0.12, 0.85, 0.55],
    );
    for (const axis of [0, 1, 2]) {
      const slab = obbAxisSlab(boxM, boxS, axis);
      if (!slab) continue;
      const [lo, hi] = slab;
      const moveTo = (p) => ({
        ...boxM,
        x: axis === 0 ? p : boxM.x,
        y: axis === 1 ? p : boxM.y,
        z: axis === 2 ? p : boxM.z,
      });
      assert.equal(obbIntersects(moveTo(lo - 1e-3), boxS), false);
      assert.equal(obbIntersects(moveTo(hi + 1e-3), boxS), false);
      assert.equal(obbIntersects(moveTo(lo), boxS), false);
      assert.equal(obbIntersects(moveTo(hi), boxS), false);
      const mid = (lo + hi) / 2;
      assert.equal(obbIntersects(moveTo(mid), boxS), true);
      if (hi - lo > 0.01) {
        assert.equal(obbIntersects(moveTo(lo + 2e-3), boxS), true);
        assert.equal(obbIntersects(moveTo(hi - 2e-3), boxS), true);
      }
    }
  }
});

test('obbFrontLimitZ enforces figure clearance in XZ regardless of Y and tightens for yawed books', () => {
  const fig = makeFigureOBB({ key: 'fig:1', shelf: 0, x: 2.0, y: 0.5, z: 0.8, w: 1.0, h: 1.0, d: 1.0 });

  const aligned = makeOBB('b1', 0, 2.0, 3.0, 0.0, IDENTITY_Q, [0.08, 0.86, 0.575]);
  const limitAligned = obbFrontLimitZ(aligned, fig);
  assert.ok(Math.abs(limitAligned - (0.8 - 0.5 - 0.575)) < 1e-5);

  const farX = makeOBB('b2', 0, 3.5, 0.86, 0.0, IDENTITY_Q, [0.08, 0.86, 0.575]);
  assert.equal(obbFrontLimitZ(farX, fig), Infinity);

  const yaw45 = makeOBB('b3', 0, 2.65, 0.86, 0.0, poseFromEuler(45, 0, 0), [0.08, 0.86, 0.575]);
  const limitYaw = obbFrontLimitZ(yaw45, fig);
  assert.ok(Number.isFinite(limitYaw));
  const naiveAabbLimit = fig.z - fig.d / 2 - yaw45.d / 2;
  assert.ok(limitYaw > naiveAabbLimit + 0.05);

  const behind = { ...yaw45, z: limitYaw - 1e-3 };
  const colliding = { ...yaw45, z: limitYaw + 2e-3 };
  const figTall = makeFigureOBB({ key: 'fig:tall', shelf: 0, x: 2.0, y: 1.0, z: 0.8, w: 1.0, h: 4.0, d: 1.0 });
  assert.equal(obbIntersects(behind, figTall), false);
  assert.equal(obbIntersects(colliding, figTall), true);
});

test('convexHull2D, supportHullXZ, and pointOutsideHull handle rotated footprints and bridged gaps', () => {
  const square = convexHull2D([
    [1, 1],
    [0, 0],
    [1, 0],
    [0.5, 0.5],
    [0, 1],
    [0, 0],
  ]);
  assert.equal(square.length, 4);
  assert.equal(pointOutsideHull(0.5, 0.5, square), null);
  assert.equal(pointOutsideHull(1.00005, 0.5, square), null);

  const outRight = pointOutsideHull(1.3, 0.5, square);
  assert.ok(outRight !== null);
  assert.ok(Math.abs(outRight.dx - 0.3) < 1e-6);
  assert.ok(Math.abs(outRight.dz) < 1e-6);
  assert.ok(Math.abs(outRight.nx - 1) < 1e-6);
  assert.ok(Math.abs(outRight.closestX - 1) < 1e-6);

  const outCorner = pointOutsideHull(1.3, 1.4, square);
  assert.ok(outCorner !== null);
  assert.ok(Math.abs(outCorner.dist - 0.5) < 1e-6);
  assert.ok(Math.abs(outCorner.nx - 0.6) < 1e-6);
  assert.ok(Math.abs(outCorner.nz - 0.8) < 1e-6);

  const leftBook = makeOBB('l', 0, 1.0, 0.86, 0, IDENTITY_Q, [0.1, 0.86, 0.575]);
  const rightBook = makeOBB('r', 0, 1.25, 0.86, 0, IDENTITY_Q, [0.1, 0.86, 0.575]);
  const bridgeHull = supportHullXZ([leftBook, rightBook]);
  assert.equal(pointOutsideHull(1.125, 0, bridgeHull), null);

  const rotFlat = makeOBB('rf', 0, 2.0, 0.08, 0, poseFromEuler(45, 0, 0), [0.86, 0.08, 0.575]);
  const rotHull = obbFootprintXZ(rotFlat);
  assert.equal(rotHull.length, 4);
  assert.equal(pointOutsideHull(2.0, 0, rotHull), null);
  assert.ok(pointOutsideHull(2.0 + 0.85, 0.55, rotHull) !== null);
  assert.equal(obbCorners(rotFlat).length, 8);
});
