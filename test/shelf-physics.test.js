import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FLAT_Q,
  IDENTITY_Q,
  extent,
  isCardinal,
  orientIndex,
  poseFromEuler,
  quatEqual,
  rotateWorldAxis,
} from '../src/pose.js';
import { obbIntersects } from '../src/obb.js';
import { createShelfPhysics } from '../src/shelf-physics.js';

const LOOK = { thickness: 0.16, height: 1.72 };
const BOOK_D = 1.15;

function makeEnv({
  width = 5.0,
  clear = 2.6,
  caseD = 2.8,
  walls = true,
  figures = [],
  looks = { s1: LOOK },
} = {}) {
  const zRange = (depth) => [-caseD / 2 + 0.05 + depth / 2, caseD / 2 - 0.15 - depth / 2];
  const surface = (shelf) => ({
    case: 0,
    row: shelf,
    top: shelf < 0,
    floorY: 0,
    clear,
    width,
    walls: shelf < 0 ? false : walls,
  });
  const figureBody = (f) => ({
    key: `fig:${f.id}`,
    fig: true,
    shelf: f.shelf,
    x: f.x,
    y: f.h / 2,
    z: f.z,
    w: f.w,
    h: f.h,
    d: f.w,
  });
  const physics = createShelfPhysics({
    surface,
    zRange,
    getCaseDepth: () => caseD,
    getBookDepth: () => BOOK_D,
    getLook: (id) => looks[id] ?? LOOK,
    getFigures: () => figures,
    figureBody,
    seriesIdOf: (key) => key.slice(0, key.lastIndexOf(':')),
    clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    SNAP: 0.1,
    MAGNET: 0.3,
    TOUCH: 0.12,
    TIP: 2.5,
    DEPTH_STEP: 0.05,
  });
  return { physics, surface, zRange, figureBody };
}

test('parallel 25-degree leaning books pack cheek-to-cheek with exact t/cos(25) spacing and floor-tucking', () => {
  const { physics, zRange } = makeEnv();
  const lean25 = poseFromEuler(0, 0, -25);
  const { h, d } = extent(LOOK, lean25, BOOK_D);
  const z = zRange(d)[1];
  const expectedSpacing = LOOK.thickness / Math.cos((25 * Math.PI) / 180);

  const books = {};
  const first = physics.dropSpot(0, [], LOOK, 1.0, z, lean25);
  assert.ok(first);
  assert.ok(Math.abs(first.y - h / 2) < 1e-6);
  books['s1:1'] = { shelf: 0, ...first };

  const second = physics.dropSpot(0, physics.bodiesIn(books, 0), LOOK, first.x + expectedSpacing - 0.05, z, lean25);
  assert.ok(second);
  assert.ok(Math.abs(second.y - h / 2) < 1e-5);
  assert.ok(Math.abs(second.x - (first.x + expectedSpacing)) < 1e-5);
  books['s1:2'] = { shelf: 0, ...second };

  const third = physics.dropSpot(0, physics.bodiesIn(books, 0), LOOK, second.x + expectedSpacing + 0.02, z, lean25);
  assert.ok(third);
  assert.ok(Math.abs(third.y - h / 2) < 1e-5);
  books['s1:3'] = { shelf: 0, ...third };

  physics.settle(books, 0);
  assert.ok(Math.abs(books['s1:1'].y - h / 2) < 1e-5);
  assert.ok(Math.abs(books['s1:2'].y - h / 2) < 1e-5);
  assert.ok(Math.abs(books['s1:3'].y - h / 2) < 1e-5);

  const bodies = physics.bodiesIn(books, 0);
  for (let i = 0; i < bodies.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
      assert.equal(obbIntersects(bodies[i], bodies[j]), false);
    }
  }
});

test('wedge pushes an angled 25-degree row apart cleanly without OBB intersection', () => {
  const { physics, zRange } = makeEnv();
  const lean25 = poseFromEuler(0, 0, -25);
  const { h, d } = extent(LOOK, lean25, BOOK_D);
  const z = zRange(d)[1];
  const step = LOOK.thickness / Math.cos((25 * Math.PI) / 180);

  const books = {
    's1:1': { shelf: 0, x: 1.5, y: h / 2, z, q: lean25 },
    's1:2': { shelf: 0, x: 1.5 + step, y: h / 2, z, q: lean25 },
    's1:3': { shelf: 0, x: 1.5 + 2 * step, y: h / 2, z, q: lean25 },
  };

  const wedged = physics.wedge(0, physics.bodiesIn(books, 0), LOOK, 1.5 + step * 0.5, z, lean25);
  assert.ok(wedged);
  assert.ok(Object.keys(wedged.pushed).length >= 2);

  for (const [key, patch] of Object.entries(wedged.pushed)) {
    books[key] = { ...books[key], ...patch };
  }
  books['s1:4'] = { shelf: 0, x: wedged.x, y: wedged.y, z: wedged.z, q: wedged.q };

  const all = physics.bodiesIn(books, 0);
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      assert.equal(obbIntersects(all[i], all[j]), false);
    }
  }
});

test('fanned flat stack (0, 12, -8 deg) stays stable while an off-center book slides off preserving q', () => {
  const { physics, zRange } = makeEnv({ width: 6.5 });
  const q0 = FLAT_Q;
  const q12 = rotateWorldAxis(FLAT_Q, 1, (12 * Math.PI) / 180);
  const qNeg8 = rotateWorldAxis(FLAT_Q, 1, (-8 * Math.PI) / 180);
  const z = zRange(extent(LOOK, q12, BOOK_D).d)[1] - 0.2;

  const books = {};
  const s0 = physics.dropSpot(0, [], LOOK, 2.5, z, q0);
  books['s1:1'] = { shelf: 0, ...s0 };
  const s1 = physics.dropSpot(0, physics.bodiesIn(books, 0), LOOK, 2.5, z, q12);
  books['s1:2'] = { shelf: 0, ...s1 };
  const s2 = physics.dropSpot(0, physics.bodiesIn(books, 0), LOOK, 2.5, z, qNeg8);
  books['s1:3'] = { shelf: 0, ...s2 };

  assert.ok(Math.abs(books['s1:2'].y - (LOOK.thickness * 1.5)) < 1e-5);
  assert.ok(Math.abs(books['s1:3'].y - (LOOK.thickness * 2.5)) < 1e-5);
  assert.deepEqual(physics.overhung(physics.bodiesIn(books, 0)), []);

  physics.stabilize(books, 0);
  assert.ok(Math.abs(books['s1:3'].y - LOOK.thickness * 2.5) < 1e-5);
  assert.ok(quatEqual(books['s1:3'].q, qNeg8, 1e-5));

  books['s1:3'].x = 2.5 + LOOK.height / 2 + 0.15;
  const hung = physics.overhung(physics.bodiesIn(books, 0));
  assert.equal(hung.length, 1);
  assert.equal(hung[0].body.key, 's1:3');
  assert.ok(quatEqual(hung[0].options[0].q, qNeg8, 1e-5));

  physics.stabilize(books, 0);
  assert.ok(books['s1:3'].y < LOOK.thickness + 1e-5);
  assert.ok(quatEqual(books['s1:3'].q, qNeg8, 1e-5));
});

test('35-degree yaw cover-display holds upright without tipping while cardinal upright book tips over', () => {
  const { physics, surface, zRange } = makeEnv();
  const yaw35 = poseFromEuler(35, 0, 0);
  const h35 = extent(LOOK, yaw35, BOOK_D).h;
  const z35 = zRange(extent(LOOK, yaw35, BOOK_D).d)[1];

  const displayBooks = {
    's1:1': { shelf: 0, x: 2.5, y: h35 / 2, z: z35, q: yaw35 },
  };
  assert.deepEqual(physics.unstable(physics.bodiesIn(displayBooks, 0), surface(0)), []);
  physics.stabilize(displayBooks, 0);
  assert.ok(quatEqual(displayBooks['s1:1'].q, yaw35, 1e-5));
  assert.ok(Math.abs(displayBooks['s1:1'].x - 2.5) < 1e-5);

  const z0 = zRange(BOOK_D)[1];
  const cardinalBooks = {
    's1:2': { shelf: 0, x: 2.5, y: LOOK.height / 2, z: z0, q: IDENTITY_Q },
  };
  const tips = physics.unstable(physics.bodiesIn(cardinalBooks, 0), surface(0));
  assert.equal(tips.length, 1);
  assert.equal(tips[0].body.key, 's1:2');

  physics.stabilize(cardinalBooks, 0);
  assert.ok(cardinalBooks['s1:2'].y < LOOK.thickness + 1e-4);
  assert.notEqual(orientIndex(cardinalBooks['s1:2'].q), 0);
});

test('placeSpot flattens cardinal upright books over a full row but never flattens non-cardinal books', () => {
  const { physics, zRange } = makeEnv({ width: 3.2, clear: 3.8 });
  const z = zRange(BOOK_D)[1];
  const books = {};
  const count = Math.floor(3.2 / LOOK.thickness);
  for (let i = 0; i < count; i++) {
    books[`s1:${i + 1}`] = {
      shelf: 0,
      x: (i + 0.5) * LOOK.thickness,
      y: LOOK.height / 2,
      z,
      q: IDENTITY_Q,
    };
  }
  const bodies = physics.bodiesIn(books, 0);

  const cardinalPlaced = physics.placeSpot(0, bodies, LOOK, 1.6, z, IDENTITY_Q);
  assert.ok(cardinalPlaced);
  assert.ok(quatEqual(cardinalPlaced.q, FLAT_Q, 1e-5));

  const yaw35 = poseFromEuler(35, 0, 0);
  const angledPlaced = physics.placeSpot(0, bodies, LOOK, 1.6, z, yaw35);
  assert.ok(angledPlaced);
  assert.ok(quatEqual(angledPlaced.q, yaw35, 1e-5));
  assert.equal(isCardinal(angledPlaced.q), false);
});

test('fitRotation contact-stops against ceiling, wall, neighbour, figure, and depth, and reports willTip', () => {
  {
    const { physics, zRange } = makeEnv({ clear: 1.9 });
    const z = zRange(BOOK_D)[1] - 0.3;
    const origin = { x: 2.5, y: LOOK.height / 2, z, q: IDENTITY_Q };
    const target = poseFromEuler(0, 45, 0);
    const res = physics.fitRotation(0, [], LOOK, origin, target);
    assert.equal(res.blocked, true);
    assert.equal(res.stoppedBy, 'ceiling');
    assert.ok(res.y + extent(LOOK, res.q, BOOK_D).h / 2 <= 1.9 + 1e-5);
    assert.equal(quatEqual(res.q, IDENTITY_Q, 1e-3), false);
    assert.equal(res.willTip, false);
  }

  {
    const { physics, zRange } = makeEnv({ width: 1.2, clear: 2.6 });
    const z = zRange(BOOK_D)[1];
    const origin = { x: 0.6, y: LOOK.height / 2, z, q: IDENTITY_Q };
    const res = physics.fitRotation(0, [], LOOK, origin, FLAT_Q);
    assert.equal(res.blocked, true);
    assert.equal(res.stoppedBy, 'wall');
    assert.ok(extent(LOOK, res.q, BOOK_D).w <= 1.2 + 1e-5);
    assert.equal(quatEqual(res.q, IDENTITY_Q, 1e-3), false);
  }

  {
    const { physics, zRange } = makeEnv({ width: 5.0, clear: 4.0 });
    const z = zRange(BOOK_D)[1];
    const books = {
      's1:left': { shelf: 0, x: 2.0, y: LOOK.height / 2, z, q: IDENTITY_Q },
      's1:right': { shelf: 0, x: 2.6, y: LOOK.height / 2, z, q: IDENTITY_Q },
    };
    const origin = { x: 2.3, y: LOOK.height / 2, z, q: IDENTITY_Q };
    const bodies = physics.bodiesIn(books, 0);
    const res = physics.fitRotation(0, bodies, LOOK, origin, FLAT_Q, { allowWedge: false });
    assert.equal(res.blocked, true);
    assert.equal(res.stoppedBy, 'neighbour');
    assert.ok(res.y - extent(LOOK, res.q, BOOK_D).h / 2 <= 0.05);
    assert.equal(quatEqual(res.q, IDENTITY_Q, 1e-3), false);
    const wedged = physics.fitRotation(0, bodies, LOOK, origin, FLAT_Q, { allowWedge: true });
    assert.equal(wedged.blocked, false);
    assert.ok(quatEqual(wedged.q, FLAT_Q, 1e-5));
  }

  {
    const caseD = 1.9;
    const fig = { id: 'f1', shelf: 0, x: 2.5, z: 0.3, w: 1.0, h: 1.4 };
    const { physics, zRange } = makeEnv({ width: 5.0, clear: 2.6, caseD, figures: [fig] });
    const coverOut = poseFromEuler(-90, 0, 0);
    const zBack = zRange(extent(LOOK, coverOut, BOOK_D).d)[0];
    const origin = { x: 2.5, y: LOOK.height / 2, z: zBack, q: coverOut };
    const bodies = physics.bodiesIn({}, 0);
    const res = physics.fitRotation(0, bodies, LOOK, origin, IDENTITY_Q, { allowWedge: false });
    assert.equal(res.blocked, true);
    assert.equal(res.stoppedBy, 'figure');
    assert.equal(quatEqual(res.q, coverOut, 1e-3), false);
  }

  {
    const { physics, zRange } = makeEnv({ width: 5.0, clear: 2.6, caseD: 1.5 });
    const z = zRange(BOOK_D)[1];
    const origin = { x: 2.5, y: LOOK.height / 2, z, q: IDENTITY_Q };
    const pitch90 = poseFromEuler(0, 90, 0);
    const res = physics.fitRotation(0, [], LOOK, origin, pitch90);
    assert.equal(res.blocked, true);
    assert.equal(res.stoppedBy, 'depth');
  }

  {
    const { physics, zRange } = makeEnv({ width: 5.0, clear: 2.6 });
    const z = zRange(BOOK_D)[1];
    const originCenter = { x: 2.5, y: LOOK.height / 2, z, q: FLAT_Q };
    const uprightCenter = physics.fitRotation(0, [], LOOK, originCenter, IDENTITY_Q);
    assert.equal(uprightCenter.blocked, false);
    assert.equal(uprightCenter.willTip, true);

    const angledCenter = physics.fitRotation(0, [], LOOK, originCenter, poseFromEuler(35, 0, 0));
    assert.equal(angledCenter.blocked, false);
    assert.equal(angledCenter.willTip, false);

    const originWall = { x: LOOK.thickness / 2, y: LOOK.height / 2, z, q: poseFromEuler(0, 0, 20) };
    const uprightWall = physics.fitRotation(0, [], LOOK, originWall, IDENTITY_Q);
    assert.equal(uprightWall.blocked, false);
    assert.equal(uprightWall.willTip, false);
  }
});

test('resolveDepth shifts behind a blocking figure and angled neighbour props cardinal book', () => {
  const fig = { id: 'f1', shelf: 0, x: 2.5, z: 0.75, w: 0.9, h: 1.4 };
  const { physics, surface, zRange } = makeEnv({ caseD: 3.0, figures: [fig] });
  const wantZ = zRange(BOOK_D)[1];
  const resolved = physics.resolveDepth(0, physics.bodiesIn({}, 0), LOOK, 2.5, wantZ, IDENTITY_Q);
  assert.ok(resolved);
  assert.ok(resolved.z <= fig.z - fig.w / 2 - BOOK_D / 2 + 1e-5);

  const yaw30 = poseFromEuler(30, 0, 0);
  const propSpot = physics.dropSpot(0, [], LOOK, 1.5, wantZ, yaw30);
  const propBooks = { 's1:prop': { shelf: 0, ...propSpot } };
  const cardinalSpot = physics.dropSpot(0, physics.bodiesIn(propBooks, 0), LOOK, 1.5 - 0.55, wantZ, IDENTITY_Q, true);
  assert.ok(cardinalSpot);
  propBooks['s1:upright'] = { shelf: 0, ...cardinalSpot };
  assert.deepEqual(physics.unstable(physics.bodiesIn(propBooks, 0), surface(0)), []);
});

test('createShelfPhysics respects per-book look.depth, thickness, and height for placement, OBB, and depth range', () => {
  const deepBook = { thickness: 0.4, height: 2.1, depth: 2.0 };
  const slimBook = { thickness: 0.16, height: 1.72, depth: 0.8 };
  const tooDeepBook = { thickness: 0.3, height: 1.9, depth: 3.2 };

  const { physics, zRange } = makeEnv({
    width: 5.0,
    clear: 2.6,
    caseD: 2.8,
    looks: { deep: deepBook, slim: slimBook, tooDeep: tooDeepBook },
  });

  const [deepBack, deepFront] = zRange(deepBook.depth);
  const placedDeep = physics.dropSpot(0, [], deepBook, 1.0, 10, IDENTITY_Q);
  assert.ok(placedDeep);
  assert.ok(Math.abs(placedDeep.z - deepFront) < 1e-6);
  assert.ok(Math.abs(placedDeep.y - deepBook.height / 2) < 1e-6);

  assert.equal(physics.dropSpot(0, [], tooDeepBook, 1.0, 0, IDENTITY_Q), null);

  const books = { 'deep:1': { shelf: 0, ...placedDeep } };
  const bodies = physics.bodiesIn(books, 0);
  assert.equal(bodies.length, 1);
  assert.ok(Math.abs(bodies[0].d - deepBook.depth) < 1e-6);
  assert.ok(Math.abs(bodies[0].w - deepBook.thickness) < 1e-6);
  assert.ok(Math.abs(bodies[0].h - deepBook.height) < 1e-6);

  const beside = physics.dropSpot(0, bodies, slimBook, placedDeep.x + 0.25, deepFront, IDENTITY_Q);
  assert.ok(beside);
  const minSep = (deepBook.thickness + slimBook.thickness) / 2;
  assert.ok(Math.abs(beside.x - placedDeep.x) >= minSep - 1e-5 || beside.y >= deepBook.height + slimBook.height / 2 - 1e-5);

  const fig = { id: 'f1', shelf: 0, x: 2.5, z: 0.8, w: 0.7, h: 1.4 };
  const envWithFig = makeEnv({
    width: 5.0,
    clear: 2.6,
    caseD: 3.0,
    figures: [fig],
    looks: { deep: deepBook, slim: slimBook },
  });
  const wantZ = envWithFig.zRange(slimBook.depth)[1];
  const resolvedSlim = envWithFig.physics.resolveDepth(0, envWithFig.physics.bodiesIn({}, 0), slimBook, 2.5, wantZ, IDENTITY_Q);
  assert.ok(resolvedSlim);
  assert.ok(resolvedSlim.z <= fig.z - fig.w / 2 - slimBook.depth / 2 + 1e-5);
  assert.ok(resolvedSlim.z > fig.z - fig.w / 2 - deepBook.depth / 2);

  const resolvedDeep = envWithFig.physics.resolveDepth(0, envWithFig.physics.bodiesIn({}, 0), deepBook, 2.5, wantZ, IDENTITY_Q);
  assert.equal(resolvedDeep, null);

  assert.ok(deepBack < deepFront);
});
