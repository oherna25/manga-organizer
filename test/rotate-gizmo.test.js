import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import {
  GIZMO_AXES,
  trackballDelta,
  ringAngleFromPointer,
  hitTestScreen,
  createRotateGizmo,
} from '../src/rotate-gizmo.js';

function approx(actual, expected, eps = 1e-4, msg = '') {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${msg ? `${msg}: ` : ''}expected ${actual} to be within ${eps} of ${expected}`
  );
}

function makeCamera(pos = [0, 0, 5], target = [0, 0, 0], fov = 50, aspect = 16 / 9) {
  const cam = new THREE.PerspectiveCamera(fov, aspect, 0.1, 100);
  cam.position.set(...pos);
  cam.lookAt(...target);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return cam;
}

function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

function axisAndAngleOf(q) {
  const clampedW = Math.max(-1, Math.min(1, q.w));
  const angle = 2 * Math.acos(clampedW);
  const s = Math.sqrt(Math.max(0, 1 - clampedW * clampedW));
  if (s < 1e-7) return { axis: new THREE.Vector3(0, 0, 0), angle: 0 };
  return { axis: new THREE.Vector3(q.x / s, q.y / s, q.z / s), angle };
}

test('GIZMO_AXES defines the 3 world axes in canonical order with expected palette', () => {
  assert.equal(GIZMO_AXES.length, 3);
  assert.deepEqual(
    GIZMO_AXES.map((a) => ({ axis: a.axis, id: a.id, label: a.label, color: a.color, vec: [...a.vec] })),
    [
      { axis: 0, id: 'pitch', label: 'Pitch', color: 0x7fb896, vec: [1, 0, 0] },
      { axis: 1, id: 'yaw', label: 'Yaw', color: 0xe8a04c, vec: [0, 1, 0] },
      { axis: 2, id: 'roll', label: 'Roll', color: 0xd97c66, vec: [0, 0, 1] },
    ]
  );
});

test('trackballDelta returns identity for zero, near-zero, and non-finite input', () => {
  const cam = makeCamera([0, 0, 5], [0, 0, 0]);
  for (const [dx, dy] of [
    [0, 0],
    [1e-9, -1e-9],
    [Number.NaN, 5],
    [5, Number.POSITIVE_INFINITY],
  ]) {
    const q = trackballDelta(dx, dy, cam);
    approx(q.x, 0, 1e-7);
    approx(q.y, 0, 1e-7);
    approx(q.z, 0, 1e-7);
    approx(q.w, 1, 1e-7);
  }
});

test('trackballDelta rotates around orthogonal camera axes with exact sign and magnitude', () => {
  const cam = makeCamera([4, 2.5, 5], [0, 0, 0]);
  const sensitivity = 0.01;

  const qHoriz = trackballDelta(50, 0, cam, sensitivity);
  const qVert = trackballDelta(0, 30, cam, sensitivity);

  const horiz = axisAndAngleOf(qHoriz);
  const vert = axisAndAngleOf(qVert);

  approx(horiz.angle, 0.5, 1e-6, 'horizontal magnitude');
  approx(vert.angle, 0.3, 1e-6, 'vertical magnitude');
  approx(horiz.axis.dot(vert.axis), 0, 1e-6, 'rotation axes must be orthogonal');

  const camRight = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).normalize();
  const camUp = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1).normalize();
  const camBack = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).normalize();

  approx(horiz.axis.dot(camUp), 1, 1e-6, 'positive dxPx rotates positively around camera up');
  approx(vert.axis.dot(camRight), 1, 1e-6, 'positive dyPx rotates positively around camera right');

  const movedRight = camBack.clone().applyQuaternion(qHoriz);
  assert.ok(movedRight.dot(camRight) > 0.4, 'dragging right should move front face to the right');

  const movedDown = camBack.clone().applyQuaternion(qVert);
  assert.ok(movedDown.dot(camUp) < -0.25, 'dragging down should move front face downward');

  const qDiag = trackballDelta(40, -25, cam, sensitivity);
  const qNeg = trackballDelta(-40, 25, cam, sensitivity);
  const prod = qDiag.clone().multiply(qNeg);
  approx(Math.abs(prod.w), 1, 1e-6, 'opposite drag must invert rotation');
  approx(axisAndAngleOf(qDiag).angle, Math.hypot(40, -25) * sensitivity, 1e-6, 'diagonal magnitude');
});

test('ringAngleFromPointer resolves quadrant angles consistently on all 3 world axes', () => {
  const center = new THREE.Vector3(1, 2, -1);

  for (const entry of GIZMO_AXES) {
    const axis = new THREE.Vector3(...entry.vec);
    const camPos = center.clone().addScaledVector(axis, 5);
    const ref = Math.abs(axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const t1 = new THREE.Vector3().crossVectors(ref, axis).normalize();
    const t2 = new THREE.Vector3().crossVectors(axis, t1).normalize();

    const expectedAngles = [0, Math.PI / 2, Math.PI, -Math.PI / 2];
    const targetPoints = [
      center.clone().add(t1),
      center.clone().add(t2),
      center.clone().sub(t1),
      center.clone().sub(t2),
    ];

    for (let i = 0; i < expectedAngles.length; i++) {
      const dir = targetPoints[i].clone().sub(camPos).normalize();
      const rc = new THREE.Raycaster(camPos, dir);
      const hit = ringAngleFromPointer(rc, center, axis);

      assert.ok(hit !== null, `axis ${entry.id} quadrant ${i} should intersect`);
      assert.equal(hit.mode, 'plane');
      approx(hit.point.distanceTo(targetPoints[i]), 0, 1e-5, `axis ${entry.id} point`);
      approx(angleDiff(hit.angle, expectedAngles[i]), 0, 1e-5, `axis ${entry.id} quadrant ${i} angle`);
    }
  }
});

test('ringAngleFromPointer rejects grazing rays without fallback and uses smooth tangent with fallbackCamera', () => {
  const center = new THREE.Vector3(0, 0, 0);
  const yAxis = new THREE.Vector3(0, 1, 0);
  const cam = makeCamera([0, 0.2, 5], [0, 0, 0]);

  const dirRight = new THREE.Vector3(0.6, 0, 0).sub(cam.position).normalize();
  assert.ok(Math.abs(dirRight.dot(yAxis)) < 0.12);

  const rcRight = new THREE.Raycaster(cam.position.clone(), dirRight);
  assert.equal(ringAngleFromPointer(rcRight, center, yAxis), null);

  const hitRight = ringAngleFromPointer(rcRight, center, yAxis, cam);
  assert.ok(hitRight !== null);
  assert.equal(hitRight.mode, 'tangent');
  assert.ok(Number.isFinite(hitRight.angle) && hitRight.angle > 0);

  const dirLeft = new THREE.Vector3(-0.6, 0, 0).sub(cam.position).normalize();
  const rcLeft = new THREE.Raycaster(cam.position.clone(), dirLeft);
  const hitLeft = ringAngleFromPointer(rcLeft, center, yAxis, cam);
  assert.ok(hitLeft !== null);
  assert.equal(hitLeft.mode, 'tangent');
  assert.ok(hitLeft.angle < 0, 'dragging left should produce negative yaw angle');
  approx(hitRight.angle, -hitLeft.angle, 1e-4, 'symmetric left/right tangent angles');

  const backwardRc = new THREE.Raycaster(new THREE.Vector3(0, 5, 0), new THREE.Vector3(0, 1, 0));
  assert.equal(ringAngleFromPointer(backwardRc, center, yAxis), null);
});

test('hitTestScreen covers inside halo, rejects outside halo and behind camera, and protects edge-on thin books', () => {
  const cam = makeCamera([0, 0, 5], [0, 0, 0], 50, 16 / 9);
  const viewport = { left: 100, top: 50, width: 1280, height: 720 };
  const center = new THREE.Vector3(0, 0, 0);
  const radius = 0.8;

  const cx = viewport.left + viewport.width / 2;
  const cy = viewport.top + viewport.height / 2;

  const expectedScreenRadius =
    (radius / (5 * Math.tan(THREE.MathUtils.degToRad(50 / 2)))) * (viewport.height / 2);

  assert.equal(hitTestScreen(cx, cy, center, radius, cam, viewport, 1.3), true);
  assert.equal(
    hitTestScreen(cx + expectedScreenRadius * 1.15, cy, center, radius, cam, viewport, 1.3),
    true
  );
  assert.equal(
    hitTestScreen(cx + expectedScreenRadius * 1.45, cy, center, radius, cam, viewport, 1.3),
    false
  );

  const behind = new THREE.Vector3(0, 0, 8);
  assert.equal(hitTestScreen(cx, cy, behind, radius, cam, viewport, 1.3), false);

  const thinBookRadius = Math.hypot(0.2 / 2, 1.8 / 2, 1.15 / 2);
  const thinSpineHalfPx =
    (0.1 / (5 * Math.tan(THREE.MathUtils.degToRad(50 / 2)))) * (viewport.height / 2);
  assert.equal(
    hitTestScreen(cx + thinSpineHalfPx * 4, cy, center, thinBookRadius, cam, viewport, 1.3),
    true
  );
});

test('createRotateGizmo lifecycle: show, touch sizing, pickHandle priority, sync, setHighlight, setAngleArc, hide, dispose', () => {
  const scene = new THREE.Scene();
  const gizmo = createRotateGizmo(scene);

  assert.equal(scene.children.includes(gizmo.group), true);
  assert.equal(gizmo.group.visible, false);
  assert.equal(gizmo.group.renderOrder, 999);

  const rcCenter = new THREE.Raycaster(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -1));
  assert.equal(gizmo.pickHandle(rcCenter), null);

  gizmo.show(new THREE.Vector3(0, 0, 0), 1);
  assert.equal(gizmo.group.visible, true);
  approx(gizmo.group.scale.x, 1, 1e-6);

  const diag = Math.SQRT1_2;
  const rcXRing = new THREE.Raycaster(new THREE.Vector3(5, diag, diag), new THREE.Vector3(-1, 0, 0));
  assert.deepEqual(gizmo.pickHandle(rcXRing), { kind: 'ring', axis: 0 });

  const rcYRing = new THREE.Raycaster(new THREE.Vector3(diag, 5, diag), new THREE.Vector3(0, -1, 0));
  assert.deepEqual(gizmo.pickHandle(rcYRing), { kind: 'ring', axis: 1 });

  const rcZRing = new THREE.Raycaster(new THREE.Vector3(diag, diag, 5), new THREE.Vector3(0, 0, -1));
  assert.deepEqual(gizmo.pickHandle(rcZRing), { kind: 'ring', axis: 2 });

  // Diagonal r = 0.918 misses X/Y rings while intersecting the closer 0.92 sphere before the Z torus at z = 0.
  const overlapXY = 0.918 * diag;
  const rcOverlap = new THREE.Raycaster(
    new THREE.Vector3(overlapXY, overlapXY, 5),
    new THREE.Vector3(0, 0, -1)
  );
  assert.deepEqual(gizmo.pickHandle(rcOverlap), { kind: 'ring', axis: 2 });

  const rcBall = new THREE.Raycaster(new THREE.Vector3(0.5, 0.5, 5), new THREE.Vector3(0, 0, -1));
  assert.deepEqual(gizmo.pickHandle(rcBall), { kind: 'trackball' });

  const rcMiss = new THREE.Raycaster(new THREE.Vector3(2.5, 0, 5), new THREE.Vector3(0, 0, -1));
  assert.equal(gizmo.pickHandle(rcMiss), null);

  const touchXY = 1.1 * diag;
  const rcTouchEdge = new THREE.Raycaster(
    new THREE.Vector3(touchXY, touchXY, 5),
    new THREE.Vector3(0, 0, -1)
  );
  assert.equal(gizmo.pickHandle(rcTouchEdge), null);
  gizmo.show(new THREE.Vector3(0, 0, 0), 1, { touch: true });
  assert.deepEqual(gizmo.pickHandle(rcTouchEdge), { kind: 'ring', axis: 2 });

  const pitchRing = gizmo.group.getObjectByName('gizmo-ring-pitch');
  const yawRing = gizmo.group.getObjectByName('gizmo-ring-yaw');
  const rollRing = gizmo.group.getObjectByName('gizmo-ring-roll');
  const trackball = gizmo.group.getObjectByName('gizmo-trackball');

  gizmo.setHighlight({ kind: 'ring', axis: 1 });
  approx(yawRing.material.opacity, 1.0, 1e-6);
  approx(pitchRing.material.opacity, 0.88, 1e-6);

  gizmo.setHighlight({ kind: 'trackball' });
  assert.ok(trackball.material.opacity > 0.06);
  gizmo.setHighlight(null);
  approx(trackball.material.opacity, 0.06, 1e-6);

  const nextCenter = new THREE.Vector3(2, 1, -0.5);
  gizmo.sync(nextCenter, 1.5, { activeAxis: 1, blocked: false });
  approx(gizmo.group.position.x, 2, 1e-6);
  approx(gizmo.group.scale.x, 1.5, 1e-6);
  approx(yawRing.material.opacity, 1.0, 1e-6);
  approx(pitchRing.material.opacity, 0.22, 1e-6);
  approx(rollRing.material.opacity, 0.22, 1e-6);
  assert.equal(yawRing.material.color.getHex(), GIZMO_AXES[1].color);

  gizmo.sync(nextCenter, 1.5, { activeAxis: 1, blocked: true });
  assert.equal(yawRing.material.color.getHex(), 0xe05a47);

  const wedge = gizmo.group.getObjectByName('gizmo-angle-arc');
  assert.equal(wedge.visible, false);

  gizmo.setAngleArc(2, 0, Math.PI / 2, false);
  assert.equal(wedge.visible, true);
  assert.ok(wedge.geometry.drawRange.count >= 3);
  assert.equal(wedge.material.color.getHex(), GIZMO_AXES[2].color);

  const pos = wedge.geometry.getAttribute('position');
  const count = wedge.geometry.drawRange.count;
  approx(pos.getZ(1), 0, 1e-5, 'wedge vertex lies on Z=0 plane');
  assert.ok(pos.getX(1) > 0.9 && Math.abs(pos.getY(1)) < 1e-5, 'start edge lies along +X');
  assert.ok(Math.abs(pos.getX(count - 1)) < 1e-5 && pos.getY(count - 1) > 0.9, 'end edge lies along +Y');

  gizmo.setAngleArc(2, 0, Math.PI / 2, true);
  assert.equal(wedge.material.color.getHex(), 0xe05a47);

  gizmo.setAngleArc(2, 0, 1e-4, false);
  assert.equal(wedge.visible, false);
  gizmo.setAngleArc(2, 0, 0.5, false);
  assert.equal(wedge.visible, true);
  gizmo.setAngleArc(null, 0, 0.5, false);
  assert.equal(wedge.visible, false);

  gizmo.setAngleArc(1, 0, 0.8, false);
  gizmo.hide();
  assert.equal(gizmo.group.visible, false);
  assert.equal(wedge.visible, false);
  approx(pitchRing.material.opacity, 0.88, 1e-6);
  assert.equal(gizmo.pickHandle(rcZRing), null);

  gizmo.dispose();
  assert.equal(scene.children.includes(gizmo.group), false);
  assert.doesNotThrow(() => gizmo.dispose());
});
