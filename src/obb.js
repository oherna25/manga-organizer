import { IDENTITY_Q, basisFromQuat } from './pose.js';

const PARALLEL_EPS = 1e-10;

function projectRadius(obb, lx, ly, lz) {
  return (
    Math.abs(obb.u0[0] * lx + obb.u0[1] * ly + obb.u0[2] * lz) * obb.hx +
    Math.abs(obb.u1[0] * lx + obb.u1[1] * ly + obb.u1[2] * lz) * obb.hy +
    Math.abs(obb.u2[0] * lx + obb.u2[1] * ly + obb.u2[2] * lz) * obb.hz
  );
}

export function makeOBB(key, shelf, x, y, z, q, halfExtents, meta = {}) {
  const hx = Array.isArray(halfExtents) ? halfExtents[0] : halfExtents.hx;
  const hy = Array.isArray(halfExtents) ? halfExtents[1] : halfExtents.hy;
  const hz = Array.isArray(halfExtents) ? halfExtents[2] : halfExtents.hz;
  const { u0, u1, u2 } = basisFromQuat(q);
  const w = 2 * (Math.abs(u0[0]) * hx + Math.abs(u1[0]) * hy + Math.abs(u2[0]) * hz);
  const h = 2 * (Math.abs(u0[1]) * hx + Math.abs(u1[1]) * hy + Math.abs(u2[1]) * hz);
  const d = 2 * (Math.abs(u0[2]) * hx + Math.abs(u1[2]) * hy + Math.abs(u2[2]) * hz);
  return { key, shelf, x, y, z, q, hx, hy, hz, u0, u1, u2, w, h, d, ...meta };
}

export function makeFigureOBB(figBody) {
  return makeOBB(
    figBody.key,
    figBody.shelf,
    figBody.x,
    figBody.y,
    figBody.z,
    IDENTITY_Q,
    [figBody.w / 2, figBody.h / 2, figBody.d / 2],
    { fig: true },
  );
}

export function aabbOverlapsXZ(a, x, z, w, d, eps = 1e-4) {
  return (
    Math.abs(a.x - x) < (a.w + w) / 2 - eps &&
    Math.abs(a.z - z) < (a.d + d) / 2 - eps
  );
}

export function aabbIntersects(a, b, eps = 1e-4) {
  return (
    Math.abs(a.x - b.x) < (a.w + b.w) / 2 - eps &&
    Math.abs(a.y - b.y) < (a.h + b.h) / 2 - eps &&
    Math.abs(a.z - b.z) < (a.d + b.d) / 2 - eps
  );
}

export function obbIntersects(a, b, eps = 1e-4) {
  if (!aabbIntersects(a, b, eps)) return false;

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const axesA = [a.u0, a.u1, a.u2];
  const axesB = [b.u0, b.u1, b.u2];

  const separated = (lx, ly, lz) => {
    const dist = Math.abs(dx * lx + dy * ly + dz * lz);
    return dist >= projectRadius(a, lx, ly, lz) + projectRadius(b, lx, ly, lz) - eps;
  };

  for (let i = 0; i < 3; i++) {
    const u = axesA[i];
    if (separated(u[0], u[1], u[2])) return false;
  }
  for (let j = 0; j < 3; j++) {
    const v = axesB[j];
    if (separated(v[0], v[1], v[2])) return false;
  }
  for (let i = 0; i < 3; i++) {
    const u = axesA[i];
    for (let j = 0; j < 3; j++) {
      const v = axesB[j];
      const lx = u[1] * v[2] - u[2] * v[1];
      const ly = u[2] * v[0] - u[0] * v[2];
      const lz = u[0] * v[1] - u[1] * v[0];
      const lenSq = lx * lx + ly * ly + lz * lz;
      if (lenSq < PARALLEL_EPS) continue;
      const inv = 1 / Math.sqrt(lenSq);
      if (separated(lx * inv, ly * inv, lz * inv)) return false;
    }
  }
  return true;
}

export function obbAxisSlab(moving, stat, axis, eps = 1e-4) {
  const mPos = [moving.x, moving.y, moving.z];
  const sPos = [stat.x, stat.y, stat.z];
  const mSize = [moving.w, moving.h, moving.d];
  const sSize = [stat.w, stat.h, stat.d];

  for (let other = 0; other < 3; other++) {
    if (other === axis) continue;
    if (Math.abs(mPos[other] - sPos[other]) >= (mSize[other] + sSize[other]) / 2 - eps) return null;
  }

  const base = [
    (axis === 0 ? 0 : moving.x) - stat.x,
    (axis === 1 ? 0 : moving.y) - stat.y,
    (axis === 2 ? 0 : moving.z) - stat.z,
  ];

  // Track the shrunk interval to reject grazing touches, while returning the exact contact slab.
  let epsLo = -Infinity;
  let epsHi = Infinity;
  let exactLo = -Infinity;
  let exactHi = Infinity;

  const clip = (lx, ly, lz) => {
    const rExact = projectRadius(moving, lx, ly, lz) + projectRadius(stat, lx, ly, lz);
    const rEps = rExact - eps;
    if (rEps <= 0) return false;
    const b0 = base[0] * lx + base[1] * ly + base[2] * lz;
    const k = axis === 0 ? lx : axis === 1 ? ly : lz;
    if (Math.abs(k) < PARALLEL_EPS) {
      return Math.abs(b0) < rEps;
    }
    const e1 = (-rEps - b0) / k;
    const e2 = (rEps - b0) / k;
    if (k > 0) {
      if (e1 > epsLo) epsLo = e1;
      if (e2 < epsHi) epsHi = e2;
      const x1 = (-rExact - b0) / k;
      const x2 = (rExact - b0) / k;
      if (x1 > exactLo) exactLo = x1;
      if (x2 < exactHi) exactHi = x2;
    } else {
      if (e2 > epsLo) epsLo = e2;
      if (e1 < epsHi) epsHi = e1;
      const x2 = (rExact - b0) / k;
      const x1 = (-rExact - b0) / k;
      if (x2 > exactLo) exactLo = x2;
      if (x1 < exactHi) exactHi = x1;
    }
    return epsLo < epsHi;
  };

  const axesM = [moving.u0, moving.u1, moving.u2];
  const axesS = [stat.u0, stat.u1, stat.u2];

  for (let i = 0; i < 3; i++) {
    const u = axesM[i];
    if (!clip(u[0], u[1], u[2])) return null;
  }
  for (let j = 0; j < 3; j++) {
    const v = axesS[j];
    if (!clip(v[0], v[1], v[2])) return null;
  }
  for (let i = 0; i < 3; i++) {
    const u = axesM[i];
    for (let j = 0; j < 3; j++) {
      const v = axesS[j];
      const lx = u[1] * v[2] - u[2] * v[1];
      const ly = u[2] * v[0] - u[0] * v[2];
      const lz = u[0] * v[1] - u[1] * v[0];
      const lenSq = lx * lx + ly * ly + lz * lz;
      if (lenSq < PARALLEL_EPS) continue;
      const inv = 1 / Math.sqrt(lenSq);
      if (!clip(lx * inv, ly * inv, lz * inv)) return null;
    }
  }
  return [exactLo, exactHi];
}

export function obbCorners(obb) {
  const out = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        out.push([
          obb.x + sx * obb.hx * obb.u0[0] + sy * obb.hy * obb.u1[0] + sz * obb.hz * obb.u2[0],
          obb.y + sx * obb.hx * obb.u0[1] + sy * obb.hy * obb.u1[1] + sz * obb.hz * obb.u2[1],
          obb.z + sx * obb.hx * obb.u0[2] + sy * obb.hy * obb.u1[2] + sz * obb.hz * obb.u2[2],
        ]);
      }
    }
  }
  return out;
}

function cross2(o, a, b) {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

export function convexHull2D(points) {
  if (!points.length) return [];
  const sorted = points
    .map((p) => [p[0], p[1]])
    .sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));

  const unique = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = unique[unique.length - 1];
    if (Math.abs(sorted[i][0] - prev[0]) > 1e-9 || Math.abs(sorted[i][1] - prev[1]) > 1e-9) {
      unique.push(sorted[i]);
    }
  }
  if (unique.length <= 2) return unique;

  const lower = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-10) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    const p = unique[i];
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-10) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

export function obbFootprintXZ(obb) {
  return convexHull2D(obbCorners(obb).map((c) => [c[0], c[2]]));
}

export function obbFrontLimitZ(moving, figOBB, eps = 1e-4) {
  if (Math.abs(moving.x - figOBB.x) >= (moving.w + figOBB.w) / 2 - eps) return Infinity;

  const hull = obbFootprintXZ(moving);
  if (!hull.length) return Infinity;
  const rel = hull.map(([x, z]) => [x, z - moving.z]);
  const fx = figOBB.x;
  const fz = figOBB.z;
  const fhx = figOBB.w / 2;
  const fhz = figOBB.d / 2;

  const normals = [[1, 0], [0, 1]];
  for (let i = 0; i < rel.length; i++) {
    const a = rel[i];
    const b = rel[(i + 1) % rel.length];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const len = Math.hypot(ex, ez);
    if (len > PARALLEL_EPS) normals.push([ez / len, -ex / len]);
  }

  let epsLo = -Infinity;
  let epsHi = Infinity;
  let exactLo = -Infinity;
  let exactHi = Infinity;

  for (const [nx, nz] of normals) {
    let pMin = Infinity;
    let pMax = -Infinity;
    for (const [px, pz] of rel) {
      const proj = px * nx + pz * nz;
      if (proj < pMin) pMin = proj;
      if (proj > pMax) pMax = proj;
    }
    const fc = fx * nx + fz * nz;
    const fr = Math.abs(nx) * fhx + Math.abs(nz) * fhz;

    if (Math.abs(nz) < PARALLEL_EPS) {
      if (pMin >= fc + fr - eps || pMax <= fc - fr + eps) return Infinity;
      continue;
    }
    const loE = (fc - fr + eps - pMax) / nz;
    const hiE = (fc + fr - eps - pMin) / nz;
    const loX = (fc - fr - pMax) / nz;
    const hiX = (fc + fr - pMin) / nz;
    if (nz > 0) {
      if (loE > epsLo) epsLo = loE;
      if (hiE < epsHi) epsHi = hiE;
      if (loX > exactLo) exactLo = loX;
      if (hiX < exactHi) exactHi = hiX;
    } else {
      if (hiE > epsLo) epsLo = hiE;
      if (loE < epsHi) epsHi = loE;
      if (hiX > exactLo) exactLo = hiX;
      if (loX < exactHi) exactHi = loX;
    }
    if (epsLo >= epsHi) return Infinity;
  }
  return exactLo;
}

export function supportHullXZ(supporters) {
  const pts = [];
  for (const body of supporters) {
    for (const corner of obbCorners(body)) {
      pts.push([corner[0], corner[2]]);
    }
  }
  return convexHull2D(pts);
}

export function pointOutsideHull(px, pz, hull, eps = 1e-4) {
  const n = hull.length;
  if (n === 0) return null;
  if (n === 1) {
    const dx = px - hull[0][0];
    const dz = pz - hull[0][1];
    const dist = Math.hypot(dx, dz);
    if (dist <= eps) return null;
    return { dx, dz, nx: dx / dist, nz: dz / dist, dist, closestX: hull[0][0], closestZ: hull[0][1] };
  }

  if (n >= 3) {
    let outside = false;
    for (let i = 0; i < n; i++) {
      const a = hull[i];
      const b = hull[(i + 1) % n];
      const ex = b[0] - a[0];
      const ez = b[1] - a[1];
      const len = Math.hypot(ex, ez);
      if (len < PARALLEL_EPS) continue;
      const sd = ((px - a[0]) * ez - (pz - a[1]) * ex) / len;
      if (sd > eps) {
        outside = true;
        break;
      }
    }
    if (!outside) return null;
  }

  let bestDist = Infinity;
  let closestX = hull[0][0];
  let closestZ = hull[0][1];
  const edgeCount = n === 2 ? 1 : n;
  for (let i = 0; i < edgeCount; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % n];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const lenSq = ex * ex + ez * ez;
    const t = lenSq > PARALLEL_EPS ? Math.max(0, Math.min(1, ((px - a[0]) * ex + (pz - a[1]) * ez) / lenSq)) : 0;
    const cx = a[0] + t * ex;
    const cz = a[1] + t * ez;
    const dist = Math.hypot(px - cx, pz - cz);
    if (dist < bestDist) {
      bestDist = dist;
      closestX = cx;
      closestZ = cz;
    }
  }
  if (bestDist <= eps) return null;
  const dx = px - closestX;
  const dz = pz - closestZ;
  return { dx, dz, nx: dx / bestDist, nz: dz / bestDist, dist: bestDist, closestX, closestZ };
}
