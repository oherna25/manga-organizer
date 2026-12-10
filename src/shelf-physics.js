import {
  FLAT_Q,
  extent,
  isCardinal,
  migratePose,
  quarterTurn,
  slerpTuple,
} from './pose.js';
import {
  aabbOverlapsXZ,
  makeFigureOBB,
  makeOBB,
  obbAxisSlab,
  obbFrontLimitZ,
  obbIntersects,
  pointOutsideHull,
  supportHullXZ,
} from './obb.js';

const EPS = 1e-4;
const FIT_CLIMB_TOL = 0.05;
const FIT_DEPTH_NUDGE = 0.4;
const FIT_BISECT_STEPS = 8;

function atPos(obb, x, y, z) {
  return { ...obb, x, y, z };
}

export function createShelfPhysics(env) {
  const {
    surface,
    zRange,
    getCaseDepth,
    getBookDepth = () => 1.15,
    getLook,
    getFigures = () => [],
    figureBody,
    seriesIdOf = (key) => key.slice(0, key.lastIndexOf(':')),
    clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    SNAP = 0.1,
    MAGNET = 0.3,
    TOUCH = 0.12,
    TIP = 2.5,
    DEPTH_STEP = 0.05,
  } = env;

  const tipAxis = (body) =>
    !body.fig && body.h > TIP * Math.min(body.w, body.d) ? (body.w <= body.d ? 'x' : 'z') : null;

  const bookDepthOf = (look) => look.depth ?? getBookDepth();

  const bookOBB = (key, shelf, x, y, z, q, look) =>
    makeOBB(key, shelf, x, y, z, q, [look.thickness / 2, look.height / 2, bookDepthOf(look) / 2]);

  function bodiesIn(books, shelf, skipKey) {
    const out = [];
    for (const key in books) {
      const p = books[key];
      if (p.shelf !== shelf || key === skipKey) continue;
      const look = getLook(seriesIdOf(key));
      if (!look) continue;
      const q = p.q ?? migratePose(p);
      out.push(bookOBB(key, shelf, p.x, p.y, p.z, q, look));
    }
    for (const f of getFigures()) {
      if (f.shelf === shelf) out.push(makeFigureOBB(figureBody(f)));
    }
    return out;
  }

  function restOn(bodies, movingOBB, hintY = null) {
    const floorY = movingOBB.h / 2;
    const slabs = [];
    for (const b of bodies) {
      if (!aabbOverlapsXZ(b, movingOBB.x, movingOBB.z, movingOBB.w, movingOBB.d, EPS)) continue;
      const slab = obbAxisSlab(movingOBB, b, 1, EPS);
      if (slab) slabs.push(slab);
    }
    if (!slabs.length) return floorY;

    slabs.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [lo, hi] of slabs) {
      const last = merged[merged.length - 1];
      if (last && lo <= last[1] + 1e-6) {
        if (hi > last[1]) last[1] = hi;
      } else {
        merged.push([lo, hi]);
      }
    }

    if (hintY == null) {
      let y = floorY;
      for (const [lo, hi] of merged) {
        if (y > lo + EPS && y < hi) y = hi;
      }
      return y;
    }

    let y = Math.max(floorY, hintY);
    for (const [lo, hi] of merged) {
      if (y > lo + EPS && y < hi - EPS) y = hi;
    }
    let support = floorY;
    for (const [, hi] of merged) {
      if (hi <= y + EPS && hi > support) support = hi;
    }
    return support;
  }

  function frontLimit(bodies, movingOBB) {
    let limit = Infinity;
    for (const body of bodies) {
      if (body.fig) limit = Math.min(limit, obbFrontLimitZ(movingOBB, body, EPS));
    }
    return limit;
  }

  function dropSpot(shelf, bodies, look, x, z, q, opts = false) {
    const magnet = typeof opts === 'boolean' ? opts : Boolean(opts?.magnet);
    const hintY = typeof opts === 'object' && opts !== null ? (opts.hintY ?? null) : null;

    const proto = bookOBB('', shelf, 0, 0, 0, q, look);
    const { w, h, d } = proto;
    const [back, front] = zRange(d);
    const surf = surface(shelf);
    if (w > surf.width || back > front + 1e-9) return null;

    const fit = (value) => clamp(value, w / 2, surf.width - w / 2);
    const thin = magnet && isCardinal(q) ? tipAxis({ w, h, d }) : null;

    x = fit(x);
    const limit = Math.min(front, frontLimit(bodies, atPos(proto, x, h / 2, 0)));
    if (limit < back - 1e-9) return null;
    z = clamp(z, back, Math.max(back, limit));
    if (thin === 'z' && z - back <= MAGNET) z = back;

    let y = restOn(bodies, atPos(proto, x, h / 2, z), hintY);
    if (y - h / 2 > 1e-6) {
      const rawX = x;
      for (const body of bodies) {
        if (!aabbOverlapsXZ(body, rawX, z, w, d, EPS)) continue;
        const slabY = obbAxisSlab(atPos(proto, rawX, h / 2, z), body, 1, EPS);
        if (!slabY) continue;
        const probeY = slabY[0] < h / 2 + EPS ? h / 2 : Math.max(h / 2, Math.min(body.y, y - 1e-3));
        const slabX = obbAxisSlab(atPos(proto, rawX, probeY, z), body, 0, EPS);
        if (!slabX) continue;
        for (const beside of slabX) {
          if (Math.abs(beside - fit(beside)) > 1e-9 || Math.abs(beside - rawX) > SNAP) continue;
          const level = restOn(bodies, atPos(proto, beside, h / 2, z), hintY);
          if (level < y - 1e-6) {
            y = level;
            x = beside;
          }
        }
      }
    }

    if (thin === 'x') {
      let best = null;
      const offer = (beside) => {
        const reach = Math.abs(beside - x);
        if (Math.abs(beside - fit(beside)) > 1e-9 || reach > MAGNET || (best && reach >= best.reach)) return;
        const level = restOn(bodies, atPos(proto, beside, h / 2, z), hintY);
        if (level <= y + 1e-6) best = { beside, reach, level };
      };
      if (surf.walls) {
        offer(w / 2);
        offer(surf.width - w / 2);
      }
      for (const body of bodies) {
        const slabX = obbAxisSlab(atPos(proto, x, y, z), body, 0, EPS);
        if (!slabX) continue;
        offer(slabX[0]);
        offer(slabX[1]);
      }
      if (best) {
        x = best.beside;
        y = best.level;
      }
    }

    if (y + h / 2 > surf.clear + 1e-6) return null;
    const placed = atPos(proto, x, y, z);
    if (z > frontLimit(bodies, placed) + 1e-6) return null;
    if (bodies.some((b) => obbIntersects(placed, b, EPS))) return null;
    return { x, y, z, q };
  }

  function wedge(shelf, bodies, look, x, z, q) {
    const proto = bookOBB('', shelf, 0, 0, 0, q, look);
    const { w, h, d } = proto;
    const surf = surface(shelf);
    const [back, front] = zRange(d);
    if (w > surf.width || back > front + 1e-9 || h > surf.clear + 1e-6) return null;

    x = clamp(x, w / 2, surf.width - w / 2);
    const limit = Math.min(front, frontLimit(bodies, atPos(proto, x, h / 2, 0)));
    if (limit < back - 1e-9) return null;
    z = clamp(z, back, Math.max(back, limit));

    const movable = bodies.filter((body) => !body.fig);
    const sides = [
      { dir: -1, list: movable.filter((body) => body.x < x).sort((a, b) => b.x - a.x) },
      { dir: 1, list: movable.filter((body) => body.x >= x).sort((a, b) => a.x - b.x) },
    ];

    const push = (side, standing) => {
      const placed = [standing];
      const moved = new Map();
      let short = 0;
      for (const body of side.list) {
        let nx = body.x;
        for (const other of placed) {
          const slab = obbAxisSlab(atPos(body, nx, body.y, body.z), other, 0, EPS);
          if (!slab) continue;
          if (side.dir < 0 && nx > slab[0]) nx = slab[0];
          else if (side.dir > 0 && nx < slab[1]) nx = slab[1];
        }
        const overshoot = side.dir < 0 ? body.w / 2 - nx : nx + body.w / 2 - surf.width;
        short = Math.max(short, overshoot);
        if (nx !== body.x) moved.set(body.key, nx);
        placed.push(atPos(body, nx, body.y, body.z));
      }
      return { moved, short: short > 1e-9 ? short : 0 };
    };

    let xs = x;
    let slide = 0;
    for (let tries = 0; tries < 8; tries++) {
      if (xs < w / 2 - 1e-9 || xs > surf.width - w / 2 + 1e-9) return null;
      const standing = atPos(proto, xs, h / 2, z);
      const [left, right] = sides.map((side) => push(side, standing));
      if (!left.short && !right.short) {
        const moved = new Map([...left.moved, ...right.moved]);
        const now = bodies.map((body) => (moved.has(body.key) ? atPos(body, moved.get(body.key), body.y, body.z) : body));
        const clear =
          z <= frontLimit(bodies, standing) + 1e-6 &&
          now.every((body) => !obbIntersects(body, standing, EPS)) &&
          now.every(
            (body, i) =>
              !moved.has(body.key) ||
              (body.z <= frontLimit(bodies, body) + 1e-6 &&
                now.every((other, j) => i === j || !obbIntersects(body, other, EPS))),
          );
        if (!clear) return null;
        return {
          x: xs,
          y: h / 2,
          z,
          q,
          pushed: Object.fromEntries([...moved].map(([key, px]) => [key, { x: px }])),
        };
      }
      if (left.short && right.short) return null;
      const dir = left.short ? 1 : -1;
      if (slide && slide !== dir) return null;
      slide = dir;
      xs += dir * (left.short || right.short);
    }
    return null;
  }

  function overhung(bodies) {
    const out = [];
    for (const m of bodies) {
      const bottom = m.y - m.h / 2;
      if (m.fig || bottom < 1e-4) continue;
      const under = bodies.filter((b) => {
        if (b === m) return false;
        const slabY = obbAxisSlab(m, b, 1, EPS);
        return slabY !== null && Math.abs(slabY[1] - m.y) < 1e-3;
      });
      if (!under.length) continue;

      const hull = supportHullXZ(under);
      const outside = pointOutsideHull(m.x, m.z, hull, EPS);
      if (!outside) continue;

      const projR = (ux, uz) =>
        Math.abs(m.u0[0] * ux + m.u0[2] * uz) * m.hx +
        Math.abs(m.u1[0] * ux + m.u1[2] * uz) * m.hy +
        Math.abs(m.u2[0] * ux + m.u2[2] * uz) * m.hz;

      const rN = projR(outside.nx, outside.nz);
      const options = [
        {
          by: outside.dist,
          x: outside.closestX + outside.nx * (rN + 1e-3),
          z: outside.closestZ + outside.nz * (rN + 1e-3),
          q: m.q,
        },
      ];
      if (Math.abs(outside.dx) > 1e-6 && Math.abs(outside.dz) > 1e-6) {
        const sx = Math.sign(outside.dx);
        const sz = Math.sign(outside.dz);
        options.push(
          ...[
            { by: Math.abs(outside.dx), x: outside.closestX + sx * (m.w / 2 + 1e-3), z: m.z, q: m.q },
            { by: Math.abs(outside.dz), x: m.x, z: outside.closestZ + sz * (m.d / 2 + 1e-3), q: m.q },
          ].sort((a, b) => b.by - a.by),
        );
      }
      out.push({ body: m, options, slide: true });
    }
    return out;
  }

  function placeSpot(shelf, bodies, look, x, z, q, opts) {
    const dropOpts = typeof opts === 'object' && opts !== null ? { magnet: true, ...opts } : true;
    const spot = dropSpot(shelf, bodies, look, x, z, q, dropOpts);
    const proto = bookOBB('held', shelf, 0, 0, 0, q, look);
    if (spot && spot.y - proto.h / 2 < 1e-6) return spot;

    const wedged = proto.h > proto.w && wedge(shelf, bodies, look, x, z, q);
    if (wedged) return wedged;

    if (isCardinal(q) && tipAxis(proto) !== null) {
      const flat = dropSpot(shelf, bodies, look, x, z, FLAT_Q, true);
      if (flat) {
        const heldOBB = bookOBB('held', shelf, flat.x, flat.y, flat.z, FLAT_Q, look);
        if (!overhung([...bodies, heldOBB]).some((f) => f.body.key === 'held')) return flat;
      }
    }
    return spot;
  }

  function nearestDepth(want, [back, front], fit, step = DEPTH_STEP) {
    if (back > front + 1e-9) return null;
    for (let k = 0; want - k * step >= back - 1e-9 || want + k * step <= front + 1e-9; k++) {
      for (const z of k === 0 ? [want] : [want - k * step, want + k * step]) {
        if (z < back - 1e-9 || z > front + 1e-9) continue;
        const found = fit(z);
        if (found) return found;
      }
    }
    return null;
  }

  function resolveDepth(shelf, bodies, look, x, wantZ, q, opts) {
    const { d } = extent(look, q, bookDepthOf(look));
    return nearestDepth(wantZ, zRange(d), (z) => placeSpot(shelf, bodies, look, x, z, q, opts));
  }

  function unstable(bodies, surf) {
    const span = (a, b) => Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2);
    const besideX = (a, b) => {
      const slab = obbAxisSlab(a, b, 0, EPS);
      if (!slab) return false;
      return Math.max(0, slab[0] - a.x, a.x - slab[1]) <= TOUCH;
    };
    const besideZ = (a, b) => {
      const slab = obbAxisSlab(a, b, 2, EPS);
      if (!slab) return false;
      return Math.max(0, slab[0] - a.z, a.z - slab[1]) <= TOUCH;
    };
    const turn = (q, axis, times) => {
      let cur = q;
      for (let n = 0; n < times; n++) cur = quarterTurn(cur, axis);
      return cur;
    };
    const fallX = (m, dir) => ({ x: m.x + dir * (m.w / 2 + m.h / 2), z: m.z, q: turn(m.q, 2, dir > 0 ? 3 : 1) });
    const fallZ = (m, dir) => ({ x: m.x, z: m.z + dir * (m.d / 2 + m.h / 2), q: turn(m.q, 0, dir > 0 ? 1 : 3) });

    const out = [];
    const thin = bodies.filter((body) => !body.fig && isCardinal(body.q) && tipAxis(body) === 'x');
    const group = new Map(thin.map((body) => [body, body]));
    const root = (body) => {
      while (group.get(body) !== body) body = group.get(body);
      return body;
    };
    for (let i = 0; i < thin.length; i++) {
      for (let j = i + 1; j < thin.length; j++) {
        const [a, b] = [thin[i], thin[j]];
        if (besideX(a, b) && span(a, b) >= 0.3 * Math.min(a.h, b.h)) group.set(root(a), root(b));
      }
    }
    const groups = new Map();
    for (const body of thin) {
      const key = root(body);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(body);
    }
    for (const members of groups.values()) {
      const propped = members.some(
        (m) =>
          (surf.walls && (m.x - m.w / 2 <= TOUCH || m.x + m.w / 2 >= surf.width - TOUCH)) ||
          bodies.some(
            (b) =>
              b !== m &&
              (b.fig || !isCardinal(b.q) || tipAxis(b) !== 'x') &&
              besideX(m, b) &&
              span(m, b) >= 0.3 * m.h,
          ),
      );
      const tall = Math.max(...members.map((m) => m.h));
      if (propped || members.reduce((sum, m) => sum + m.w, 0) >= 0.3 * tall) continue;
      const right = Math.max(...members.map((m) => m.x + m.w / 2));
      const left = Math.min(...members.map((m) => m.x - m.w / 2));
      const dir = right + tall <= surf.width || left - tall < 0 ? 1 : -1;
      members.sort((a, b) => dir * (b.x - a.x));
      for (const m of members) out.push({ body: m, options: [fallX(m, dir), fallX(m, -dir)] });
    }

    const backPanel = -getCaseDepth() / 2 + 0.05;
    for (const m of bodies) {
      if (m.fig || !isCardinal(m.q) || tipAxis(m) !== 'z') continue;
      const propped =
        m.z - m.d / 2 <= backPanel + TOUCH ||
        bodies.some((b) => b !== m && besideZ(m, b) && span(m, b) >= 0.3 * m.h);
      if (!propped) out.push({ body: m, options: [fallZ(m, -1), fallZ(m, 1)] });
    }
    return out;
  }

  function fitRotation(shelf, bodies, look, originPose, targetQ, { allowWedge = true } = {}) {
    const surf = surface(shelf);
    const originH = extent(look, originPose.q, bookDepthOf(look)).h;
    const originBottom = Math.max(0, originPose.y - originH / 2);

    const tryFitWith = (useBodies, q) => {
      const { h, d } = extent(look, q, bookDepthOf(look));
      const [back, front] = zRange(d);
      const accept = (s) => s && s.y - h / 2 <= originBottom + FIT_CLIMB_TOL;

      const direct = dropSpot(shelf, useBodies, look, originPose.x, originPose.z, q, {
        magnet: false,
        hintY: originPose.y,
      });
      if (accept(direct)) return direct;

      const loZ = Math.max(back, originPose.z - FIT_DEPTH_NUDGE);
      const hiZ = Math.min(front, originPose.z + FIT_DEPTH_NUDGE);
      const nudged = nearestDepth(originPose.z, [loZ, hiZ], (z) => {
        const s = dropSpot(shelf, useBodies, look, originPose.x, z, q, {
          magnet: false,
          hintY: originPose.y,
        });
        return accept(s) ? s : null;
      });
      if (nudged) return nudged;

      if (allowWedge && originBottom < 1e-4) {
        const wedged = wedge(shelf, useBodies, look, originPose.x, originPose.z, q);
        if (wedged) return wedged;
      }
      return null;
    };

    const computeWillTip = (spot) => {
      if (!isCardinal(spot.q)) return false;
      const placedOBB = bookOBB('__probe__', shelf, spot.x, spot.y, spot.z, spot.q, look);
      const simBodies = spot.pushed
        ? bodies.map((b) => (spot.pushed[b.key] ? atPos(b, spot.pushed[b.key].x, b.y, b.z) : b))
        : bodies;
      return unstable([...simBodies, placedOBB], surf).some((f) => f.body.key === '__probe__');
    };

    const direct = tryFitWith(bodies, targetQ);
    if (direct) {
      return { ...direct, blocked: false, stoppedBy: null, willTip: computeWillTip(direct) };
    }

    const diagnoseBlocker = () => {
      const { w, h, d } = extent(look, targetQ, bookDepthOf(look));
      const [back, front] = zRange(d);
      if (w > surf.width) return 'wall';
      if (back > front + 1e-9) return 'depth';
      if (originBottom + h > surf.clear + 1e-6) return 'ceiling';
      if (bodies.some((b) => b.fig) && tryFitWith(bodies.filter((b) => !b.fig), targetQ)) {
        return 'figure';
      }
      return bodies.some((b) => !b.fig) ? 'neighbour' : 'wall';
    };

    let lo = 0;
    let hi = 1;
    let bestSpot = tryFitWith(bodies, originPose.q) ?? {
      x: originPose.x,
      y: originPose.y,
      z: originPose.z,
      q: originPose.q,
    };

    for (let i = 0; i < FIT_BISECT_STEPS; i++) {
      const mid = (lo + hi) / 2;
      const qMid = slerpTuple(originPose.q, targetQ, mid);
      const spot = tryFitWith(bodies, qMid);
      if (spot) {
        lo = mid;
        bestSpot = spot;
      } else {
        hi = mid;
      }
    }

    return {
      ...bestSpot,
      blocked: true,
      stoppedBy: diagnoseBlocker(),
      willTip: computeWillTip(bestSpot),
    };
  }

  function settle(books, shelf) {
    const bodies = bodiesIn(books, shelf).sort((a, b) => a.y - a.h / 2 - (b.y - b.h / 2));
    const done = [];
    for (const body of bodies) {
      if (body.fig) {
        done.push(body);
        continue;
      }
      const y = restOn(done, body, body.y);
      if (Math.abs(y - body.y) > 1e-6) {
        books[body.key] = { shelf, x: body.x, y, z: body.z, q: body.q };
      }
      done.push(atPos(body, body.x, y, body.z));
    }
  }

  function leanSpots(m, others, surf, within = m.h) {
    if (tipAxis(m) === 'z') return [{ x: m.x, z: zRange(m.d)[0] }];
    const spots = surf.walls
      ? [
          { x: m.w / 2, reach: m.x - m.w / 2 },
          { x: surf.width - m.w / 2, reach: surf.width - m.x - m.w / 2 },
        ]
      : [];
    for (const b of others) {
      const tall = Math.min(m.y + m.h / 2, b.y + b.h / 2) - Math.max(m.y - m.h / 2, b.y - b.h / 2) >= 0.3 * m.h;
      if (!tall) continue;
      const slabX = obbAxisSlab(m, b, 0, EPS);
      if (!slabX) continue;
      if (b.x >= m.x) {
        spots.push({ x: slabX[0], reach: slabX[0] - m.x });
      } else {
        spots.push({ x: slabX[1], reach: m.x - slabX[1] });
      }
    }
    return spots
      .filter((spot) => spot.reach >= -1e-4 && spot.reach <= within)
      .sort((a, b) => a.reach - b.reach)
      .map((spot) => ({ x: spot.x, z: m.z }));
  }

  function stabilize(books, shelf) {
    const surf = surface(shelf);
    const stuck = new Set();
    for (let pass = 0; pass < 40; pass++) {
      settle(books, shelf);
      const bodies = bodiesIn(books, shelf);
      const tipping = unstable(bodies, surf);
      const tipped = new Set(tipping.map((faller) => faller.body.key));
      const sliding = overhung(bodies).filter((faller) => !tipped.has(faller.body.key));
      const fallers = [...tipping, ...sliding].filter((faller) => !stuck.has(faller.body.key));
      if (!fallers.length) return;
      for (const { body, options, slide } of fallers) {
        const others = bodiesIn(books, shelf, body.key);
        const look = getLook(seriesIdOf(body.key));
        if (!look) {
          stuck.add(body.key);
          continue;
        }
        const bottom = body.y - body.h / 2;
        let landed = null;
        for (const option of options) {
          const spot = dropSpot(shelf, others, look, option.x, option.z, option.q);
          if (!spot) continue;
          const low = spot.y - extent(look, option.q, bookDepthOf(look)).h / 2;
          if (slide ? low < bottom - 1e-6 : low <= bottom + 0.4 * body.h) {
            landed = spot;
            break;
          }
        }
        if (!landed && !slide) {
          for (const lean of leanSpots(body, others, surf)) {
            const spot = dropSpot(shelf, others, look, lean.x, lean.z, body.q);
            const moved = spot && Math.hypot(spot.x - body.x, spot.z - body.z) > 1e-6;
            if (moved && Math.abs(spot.x - lean.x) < 1e-6 && spot.y <= body.y + 1e-6) {
              landed = spot;
              break;
            }
          }
        }
        if (landed) books[body.key] = { shelf, ...landed };
        else stuck.add(body.key);
      }
    }
    settle(books, shelf);
  }

  return {
    tipAxis,
    bodiesIn,
    restOn,
    frontLimit,
    dropSpot,
    wedge,
    placeSpot,
    nearestDepth,
    resolveDepth,
    fitRotation,
    settle,
    unstable,
    overhung,
    leanSpots,
    stabilize,
  };
}
