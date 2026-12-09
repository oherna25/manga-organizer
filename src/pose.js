import * as THREE from 'three';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const HEMISPHERE_EPS = 1e-6;
const WORLD_AXES = [
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(0, 0, 1),
];

export const IDENTITY_Q = Object.freeze([0, 0, 0, 1]);

function round6(v) {
  const n = Math.round(v * 1e6) / 1e6;
  return n === 0 ? 0 : n;
}

export function canonicalizeQ(qx, qy, qz, qw) {
  if (!Number.isFinite(qx) || !Number.isFinite(qy) || !Number.isFinite(qz) || !Number.isFinite(qw)) {
    return IDENTITY_Q;
  }
  const len = Math.hypot(qx, qy, qz, qw);
  if (!(len > HEMISPHERE_EPS)) return IDENTITY_Q;
  let x = qx / len;
  let y = qy / len;
  let z = qz / len;
  let w = qw / len;

  // Epsilon-safe hemisphere tie-break keeps 180° rotations invariant to float noise in w.
  const first = [w, x, y, z].find((c) => Math.abs(c) > HEMISPHERE_EPS);
  if (first !== undefined && first < 0) {
    x = -x;
    y = -y;
    z = -z;
    w = -w;
  }
  return Object.freeze([round6(x), round6(y), round6(z), round6(w)]);
}

export function tupleFromQuat(quat) {
  return canonicalizeQ(quat.x, quat.y, quat.z, quat.w);
}

export function quatFromTuple(q, target = new THREE.Quaternion()) {
  return target.set(q[0], q[1], q[2], q[3]).normalize();
}

// Legacy saves persist integer orientation indices 0..23, so this BFS generation order is fixed.
export const ORIENT = [];
export const TURNS = [];
{
  const quarter = WORLD_AXES.map((axis) => new THREE.Quaternion().setFromAxisAngle(axis, Math.PI / 2));
  const seen = new Map();
  const add = (quat) => {
    const turned = WORLD_AXES.map((axis) => axis.clone().applyQuaternion(quat).round());
    const id = turned.map((v) => v.toArray().join()).join('|');
    if (!seen.has(id)) {
      seen.set(id, ORIENT.length);
      const q = tupleFromQuat(quat);
      ORIENT.push({
        quat: quat.clone().normalize(),
        q,
        perm: [0, 1, 2].map((j) => turned.findIndex((v) => Math.abs(v.getComponent(j)) === 1)),
        roll: turned[2].z === 1 ? Math.atan2(-turned[1].x, turned[1].y) : 0,
      });
    }
    return seen.get(id);
  };
  add(new THREE.Quaternion());
  for (let o = 0; o < ORIENT.length; o++) {
    TURNS.push(quarter.map((turn) => add(turn.clone().multiply(ORIENT[o].quat).normalize())));
  }
}

export const FLAT = TURNS[0][2];
export const FLAT_Q = ORIENT[FLAT].q;
export const COVER_OUT_Q = tupleFromQuat(
  new THREE.Quaternion().setFromAxisAngle(WORLD_AXES[1], -Math.PI / 2),
);

export function migratePose(raw) {
  if (!raw || typeof raw !== 'object') return IDENTITY_Q;
  if (Array.isArray(raw.q) && raw.q.length === 4 && raw.q.every(Number.isFinite)) {
    if (Math.hypot(raw.q[0], raw.q[1], raw.q[2], raw.q[3]) > HEMISPHERE_EPS) {
      return canonicalizeQ(raw.q[0], raw.q[1], raw.q[2], raw.q[3]);
    }
  }
  if (Number.isInteger(raw.o) && raw.o >= 0 && raw.o < ORIENT.length) {
    return ORIENT[raw.o].q;
  }
  if (raw.flat) return FLAT_Q;
  return IDENTITY_Q;
}

export function poseFromEuler(yawDeg = 0, pitchDeg = 0, rollDeg = 0) {
  const euler = new THREE.Euler(pitchDeg * DEG2RAD, yawDeg * DEG2RAD, rollDeg * DEG2RAD, 'YXZ');
  return tupleFromQuat(new THREE.Quaternion().setFromEuler(euler));
}

function normDeg(rad) {
  let deg = (((rad * RAD2DEG) % 360) + 540) % 360 - 180;
  if (deg <= -180 + 1e-9) deg = 180;
  if (Math.abs(deg) < 1e-9) deg = 0;
  return deg;
}

export function poseToEuler(q) {
  const euler = new THREE.Euler().setFromQuaternion(quatFromTuple(q), 'YXZ');
  return {
    yaw: normDeg(euler.y),
    pitch: normDeg(euler.x),
    roll: normDeg(euler.z),
  };
}

export function coercePose(input) {
  if (input == null) return IDENTITY_Q;
  if (typeof input === 'number') {
    return Number.isInteger(input) && input >= 0 && input < ORIENT.length ? ORIENT[input].q : IDENTITY_Q;
  }
  if (Array.isArray(input) && input.length === 4 && input.every(Number.isFinite)) {
    return canonicalizeQ(input[0], input[1], input[2], input[3]);
  }
  if (typeof input === 'object') {
    if ([input.x, input.y, input.z, input.w].every(Number.isFinite)) {
      return canonicalizeQ(input.x, input.y, input.z, input.w);
    }
    if ('yaw' in input || 'pitch' in input || 'roll' in input) {
      return poseFromEuler(
        Number.isFinite(input.yaw) ? input.yaw : 0,
        Number.isFinite(input.pitch) ? input.pitch : 0,
        Number.isFinite(input.roll) ? input.roll : 0,
      );
    }
  }
  return IDENTITY_Q;
}

export function rotateWorldAxis(q, axisIndex, angleRad) {
  const delta = new THREE.Quaternion().setFromAxisAngle(WORLD_AXES[axisIndex], angleRad);
  return tupleFromQuat(delta.multiply(quatFromTuple(q)));
}

export function rotateAroundVector(q, axisVec3, angleRad) {
  const ax = Array.isArray(axisVec3) ? axisVec3[0] : axisVec3.x;
  const ay = Array.isArray(axisVec3) ? axisVec3[1] : axisVec3.y;
  const az = Array.isArray(axisVec3) ? axisVec3[2] : axisVec3.z;
  const len = Math.hypot(ax, ay, az);
  if (!(len > 1e-12) || !Number.isFinite(angleRad) || angleRad === 0) {
    return canonicalizeQ(q[0], q[1], q[2], q[3]);
  }
  const axis = new THREE.Vector3(ax / len, ay / len, az / len);
  const delta = new THREE.Quaternion().setFromAxisAngle(axis, angleRad);
  return tupleFromQuat(delta.multiply(quatFromTuple(q)));
}

export function angleBetween(qA, qB) {
  const lenA = Math.hypot(qA[0], qA[1], qA[2], qA[3]);
  const lenB = Math.hypot(qB[0], qB[1], qB[2], qB[3]);
  if (!(lenA > 1e-12) || !(lenB > 1e-12)) return 0;
  const dot = Math.abs(qA[0] * qB[0] + qA[1] * qB[1] + qA[2] * qB[2] + qA[3] * qB[3]) / (lenA * lenB);
  return 2 * Math.acos(Math.min(1, dot));
}

export function quatEqual(qA, qB, eps = 1e-4) {
  return angleBetween(qA, qB) <= eps;
}

export function orientIndex(q, eps = 1e-2) {
  let bestIdx = null;
  let bestAngle = eps;
  for (let o = 0; o < ORIENT.length; o++) {
    const angle = angleBetween(q, ORIENT[o].q);
    if (angle <= bestAngle) {
      bestAngle = angle;
      bestIdx = o;
    }
  }
  return bestIdx;
}

export function isCardinal(q, eps = 1e-2) {
  return orientIndex(q, eps) !== null;
}

export function quarterTurn(q, axisIndex) {
  const idx = orientIndex(q);
  if (idx !== null) return ORIENT[TURNS[idx][axisIndex]].q;
  return rotateWorldAxis(q, axisIndex, Math.PI / 2);
}

export function slerpTuple(qA, qB, t) {
  const a = quatFromTuple(qA);
  const b = quatFromTuple(qB);
  a.slerp(b, t);
  return tupleFromQuat(a);
}

export function snapPoseDetent(q, axisIndex = null, { stepDeg = 15, pullDeg = 3.5 } = {}) {
  const e = poseToEuler(q);
  const snap = (deg) => {
    const nearest = Math.round(deg / stepDeg) * stepDeg;
    return Math.abs(deg - nearest) <= pullDeg ? nearest : deg;
  };
  const pitch = axisIndex === null || axisIndex === 0 ? snap(e.pitch) : e.pitch;
  const yaw = axisIndex === null || axisIndex === 1 ? snap(e.yaw) : e.yaw;
  const roll = axisIndex === null || axisIndex === 2 ? snap(e.roll) : e.roll;
  if (pitch === e.pitch && yaw === e.yaw && roll === e.roll) {
    return canonicalizeQ(q[0], q[1], q[2], q[3]);
  }
  return poseFromEuler(yaw, pitch, roll);
}

export function basisFromQuat(q) {
  const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  const x = q[0] / len;
  const y = q[1] / len;
  const z = q[2] / len;
  const w = q[3] / len;
  const xx = x * x;
  const yy = y * y;
  const zz = z * z;
  const xy = x * y;
  const xz = x * z;
  const yz = y * z;
  const wx = w * x;
  const wy = w * y;
  const wz = w * z;
  return {
    u0: [1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy)],
    u1: [2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx)],
    u2: [2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy)],
  };
}

export function extent(look, q, bookD = 1.15) {
  const tuple = typeof q === 'number' ? ORIENT[q].q : q;
  const { u0, u1, u2 } = basisFromQuat(tuple);
  const sx = look.thickness;
  const sy = look.height;
  const sz = bookD;
  return {
    w: Math.abs(u0[0]) * sx + Math.abs(u1[0]) * sy + Math.abs(u2[0]) * sz,
    h: Math.abs(u0[1]) * sx + Math.abs(u1[1]) * sy + Math.abs(u2[1]) * sz,
    d: Math.abs(u0[2]) * sx + Math.abs(u1[2]) * sy + Math.abs(u2[2]) * sz,
  };
}

export function spineBadgeRoll(q) {
  const { u0, u1 } = basisFromQuat(q);
  if (Math.hypot(u0[1], u1[1]) < 0.15) return 0;
  const raw = Math.atan2(u0[1], u1[1]);
  const snapped = Math.round(raw / (Math.PI / 2)) * (Math.PI / 2);
  return snapped === 0 ? 0 : snapped;
}
