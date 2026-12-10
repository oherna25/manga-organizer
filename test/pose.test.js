import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  COVER_OUT_Q,
  FLAT,
  FLAT_Q,
  IDENTITY_Q,
  ORIENT,
  TURNS,
  angleBetween,
  basisFromQuat,
  canonicalizeQ,
  coercePose,
  extent,
  isCardinal,
  migratePose,
  orientIndex,
  poseFromEuler,
  poseToEuler,
  quarterTurn,
  quatEqual,
  quatFromTuple,
  rotateAroundVector,
  rotateWorldAxis,
  slerpTuple,
  snapPoseDetent,
  spineBadgeRoll,
  tupleFromQuat,
} from '../src/pose.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomQuatTuple(rand) {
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

test('ORIENT has 24 unique cardinal poses in legacy BFS order and round-trips cleanly', () => {
  assert.equal(ORIENT.length, 24);
  assert.equal(TURNS.length, 24);
  assert.equal(FLAT, 3);
  assert.deepEqual(ORIENT[0].q, IDENTITY_Q);
  assert.deepEqual(FLAT_Q, ORIENT[3].q);

  const coverRef = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);
  assert.ok(quatEqual(COVER_OUT_Q, tupleFromQuat(coverRef), 1e-5));

  for (let o = 0; o < 24; o++) {
    const entry = ORIENT[o];
    assert.equal(orientIndex(entry.q), o);
    assert.equal(isCardinal(entry.q), true);
    assert.deepEqual(tupleFromQuat(quatFromTuple(entry.q)), entry.q);
    assert.ok(quatEqual(entry.q, tupleFromQuat(entry.quat), 1e-5));
  }

  for (let axis = 0; axis < 3; axis++) {
    assert.equal(TURNS[0][axis], axis + 1);
  }
});

test('TURNS table matches quarterTurn and rotateWorldAxis for all 24 cardinal poses', () => {
  for (let o = 0; o < 24; o++) {
    for (let axis = 0; axis < 3; axis++) {
      const next = TURNS[o][axis];
      const byQuarter = quarterTurn(ORIENT[o].q, axis);
      const byWorld = rotateWorldAxis(ORIENT[o].q, axis, Math.PI / 2);
      assert.deepEqual(byQuarter, ORIENT[next].q);
      assert.ok(quatEqual(byWorld, ORIENT[next].q, 1e-5));
      assert.equal(orientIndex(byWorld), next);
    }
  }

  const angled = poseFromEuler(25, 10, -15);
  assert.equal(isCardinal(angled), false);
  const turned = quarterTurn(angled, 1);
  assert.ok(quatEqual(turned, rotateWorldAxis(angled, 1, Math.PI / 2), 1e-5));
});

test('canonicalizeQ resolves quaternion double-cover including 180-degree noise and avoids -0', () => {
  const cases = [
    [0, 0, 0, 1],
    [0.2, -0.4, 0.5, 0.7],
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 1, 0, 1e-16],
    [0, -1, 0, 1e-16],
    [0, -1, 0, -1e-16],
    [0, 0, -1, 5e-7],
    [0, 0, 1, -5e-7],
    [Math.SQRT1_2, -Math.SQRT1_2, 0, 0],
  ];
  for (const [x, y, z, w] of cases) {
    const pos = canonicalizeQ(x, y, z, w);
    const neg = canonicalizeQ(-x, -y, -z, -w);
    assert.deepEqual(pos, neg);
    assert.equal(JSON.stringify(pos), JSON.stringify(neg));
    for (const c of pos) {
      assert.equal(Object.is(c, -0), false);
    }
  }

  assert.deepEqual(canonicalizeQ(0, 0, 0, 0), IDENTITY_Q);
  assert.deepEqual(canonicalizeQ(1e-9, 0, 0, 0), IDENTITY_Q);
  assert.deepEqual(canonicalizeQ(NaN, 0, 0, 1), IDENTITY_Q);
  assert.deepEqual(canonicalizeQ(0, Infinity, 0, 1), IDENTITY_Q);
  assert.deepEqual(canonicalizeQ(-1e-9, -1e-9, -1e-9, 1), IDENTITY_Q);
});

test('migratePose handles v0 flat, v1 index, v2 tuple, and corrupt payloads', () => {
  assert.deepEqual(migratePose({ flat: true }), FLAT_Q);
  assert.deepEqual(migratePose({ flat: false }), IDENTITY_Q);
  for (let o = 0; o < 24; o++) {
    assert.deepEqual(migratePose({ o }), ORIENT[o].q);
  }
  const custom = poseFromEuler(35, -12, 22);
  assert.deepEqual(migratePose({ q: [...custom] }), custom);
  assert.deepEqual(migratePose({ q: custom.map((c) => -c * 3) }), custom);

  assert.deepEqual(migratePose(null), IDENTITY_Q);
  assert.deepEqual(migratePose(undefined), IDENTITY_Q);
  assert.deepEqual(migratePose({}), IDENTITY_Q);
  assert.deepEqual(migratePose({ q: [0, 0, 0, 0] }), IDENTITY_Q);
  assert.deepEqual(migratePose({ q: [NaN, 0, 0, 1] }), IDENTITY_Q);
  assert.deepEqual(migratePose({ q: [0, 0, 0, 0], o: 3 }), FLAT_Q);
  assert.deepEqual(migratePose({ o: 99 }), IDENTITY_Q);
  assert.deepEqual(migratePose({ o: -1 }), IDENTITY_Q);
  assert.deepEqual(migratePose({ o: 1.5 }), IDENTITY_Q);
});

test('coercePose accepts integer, tuple, THREE.Quaternion, and Euler objects', () => {
  assert.deepEqual(coercePose(3), FLAT_Q);
  assert.deepEqual(coercePose(COVER_OUT_Q), COVER_OUT_Q);
  const qThree = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 6);
  assert.ok(quatEqual(coercePose(qThree), tupleFromQuat(qThree), 1e-5));
  assert.ok(quatEqual(coercePose({ yaw: 35, pitch: -10, roll: 15 }), poseFromEuler(35, -10, 15), 1e-5));
  assert.deepEqual(coercePose(null), IDENTITY_Q);
  assert.deepEqual(coercePose(999), IDENTITY_Q);
  assert.deepEqual(coercePose('bad'), IDENTITY_Q);
});

test('poseFromEuler and poseToEuler round-trip across regular angles, gimbal lock, and 200+ random poses', () => {
  for (const yaw of [-150, -90, -35, 0, 35, 90, 180]) {
    for (const pitch of [-75, -25, 0, 25, 75]) {
      for (const roll of [-135, -45, 0, 25, 90, 180]) {
        const q = poseFromEuler(yaw, pitch, roll);
        const e = poseToEuler(q);
        const q2 = poseFromEuler(e.yaw, e.pitch, e.roll);
        assert.ok(quatEqual(q, q2, 1e-4));
        assert.ok(e.yaw > -180 && e.yaw <= 180);
        assert.ok(e.pitch > -180 && e.pitch <= 180);
        assert.ok(e.roll > -180 && e.roll <= 180);
      }
    }
  }

  for (const pitch of [-90, 90]) {
    const q = poseFromEuler(40, pitch, 25);
    const e = poseToEuler(q);
    assert.ok(quatEqual(q, poseFromEuler(e.yaw, e.pitch, e.roll), 1e-4));
  }

  const rand = mulberry32(42);
  for (let i = 0; i < 240; i++) {
    const q = randomQuatTuple(rand);
    const e = poseToEuler(q);
    const q2 = poseFromEuler(e.yaw, e.pitch, e.roll);
    assert.ok(quatEqual(q, q2, 1e-4));
  }
});

test('rotateAroundVector, slerpTuple, angleBetween, and snapPoseDetent behave accurately', () => {
  const q1 = rotateAroundVector(IDENTITY_Q, [0, 2, 0], Math.PI / 3);
  const q2 = poseFromEuler(60, 0, 0);
  assert.ok(quatEqual(q1, q2, 1e-5));
  assert.ok(Math.abs(angleBetween(IDENTITY_Q, q1) - Math.PI / 3) < 1e-5);
  assert.equal(angleBetween(q1, q1), 0);

  const mid = slerpTuple(IDENTITY_Q, poseFromEuler(90, 0, 0), 0.5);
  assert.ok(quatEqual(mid, poseFromEuler(45, 0, 0), 1e-4));

  const near30 = poseFromEuler(32.5, 1.8, -14);
  const snappedAll = snapPoseDetent(near30);
  assert.ok(quatEqual(snappedAll, poseFromEuler(30, 0, -15), 1e-4));

  const snappedYawOnly = snapPoseDetent(near30, 1);
  assert.ok(quatEqual(snappedYawOnly, poseFromEuler(30, 1.8, -14), 1e-4));

  const far = poseFromEuler(37, 8, -7);
  assert.deepEqual(snapPoseDetent(far), far);
});

test('extent matches analytical 8-corner AABB across 250 random quaternions and legacy perm on ORIENT', () => {
  const look = { thickness: 0.18, height: 1.82 };
  const bookD = 1.15;

  for (let o = 0; o < 24; o++) {
    const size = [look.thickness, look.height, bookD];
    const { perm, q } = ORIENT[o];
    const ext = extent(look, q, bookD);
    assert.ok(Math.abs(ext.w - size[perm[0]]) < 1e-5);
    assert.ok(Math.abs(ext.h - size[perm[1]]) < 1e-5);
    assert.ok(Math.abs(ext.d - size[perm[2]]) < 1e-5);
  }

  const rand = mulberry32(1337);
  const hx = look.thickness / 2;
  const hy = look.height / 2;
  const hz = bookD / 2;
  const v = new THREE.Vector3();
  const quat = new THREE.Quaternion();

  for (let i = 0; i < 250; i++) {
    const q = randomQuatTuple(rand);
    quatFromTuple(q, quat);
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          v.set(sx * hx, sy * hy, sz * hz).applyQuaternion(quat);
          minX = Math.min(minX, v.x);
          maxX = Math.max(maxX, v.x);
          minY = Math.min(minY, v.y);
          maxY = Math.max(maxY, v.y);
          minZ = Math.min(minZ, v.z);
          maxZ = Math.max(maxZ, v.z);
        }
      }
    }
    const ext = extent(look, q, bookD);
    assert.ok(Math.abs(ext.w - (maxX - minX)) < 1e-5);
    assert.ok(Math.abs(ext.h - (maxY - minY)) < 1e-5);
    assert.ok(Math.abs(ext.d - (maxZ - minZ)) < 1e-5);
  }
});

test('spineBadgeRoll is yaw-invariant, quantized to multiples of pi/2, and guards vertical poles', () => {
  const basePoses = [
    IDENTITY_Q,
    FLAT_Q,
    poseFromEuler(0, 0, -90),
    poseFromEuler(0, 0, 180),
    poseFromEuler(0, 15, 25),
    poseFromEuler(0, -20, 70),
  ];

  for (const base of basePoses) {
    const expected = spineBadgeRoll(base);
    const k = expected / (Math.PI / 2);
    assert.ok(Math.abs(k - Math.round(k)) < 1e-9);
    for (const yawDeg of [-145, -90, -35, 17, 63, 120, 180]) {
      const yawed = rotateWorldAxis(base, 1, (yawDeg * Math.PI) / 180);
      assert.ok(Math.abs(spineBadgeRoll(yawed) - expected) < 1e-9);
    }
  }

  for (let o = 0; o < 24; o++) {
    const { u2 } = basisFromQuat(ORIENT[o].q);
    if (u2[2] > 0.99) {
      assert.ok(Math.abs(spineBadgeRoll(ORIENT[o].q) - ORIENT[o].roll) < 1e-6);
    }
  }

  const spineUp = poseFromEuler(0, -90, 0);
  const spineDown = poseFromEuler(37, 90, 0);
  assert.equal(spineBadgeRoll(spineUp), 0);
  assert.equal(spineBadgeRoll(spineDown), 0);
});

test('extent respects per-series look.depth and falls back to bookD when omitted', () => {
  const custom = { thickness: 0.35, height: 2.2, depth: 1.9 };
  const upright = extent(custom, IDENTITY_Q);
  assert.ok(Math.abs(upright.w - 0.35) < 1e-6);
  assert.ok(Math.abs(upright.h - 2.2) < 1e-6);
  assert.ok(Math.abs(upright.d - 1.9) < 1e-6);

  const coverOut = extent(custom, COVER_OUT_Q);
  assert.ok(Math.abs(coverOut.w - 1.9) < 1e-6);
  assert.ok(Math.abs(coverOut.h - 2.2) < 1e-6);
  assert.ok(Math.abs(coverOut.d - 0.35) < 1e-6);

  const flat = extent(custom, FLAT_Q);
  assert.ok(Math.abs(flat.w - 2.2) < 1e-6);
  assert.ok(Math.abs(flat.h - 0.35) < 1e-6);
  assert.ok(Math.abs(flat.d - 1.9) < 1e-6);

  const legacy = { thickness: 0.2, height: 1.8 };
  const withFallback = extent(legacy, IDENTITY_Q, 1.4);
  assert.ok(Math.abs(withFallback.d - 1.4) < 1e-6);
});
