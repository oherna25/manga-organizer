import * as THREE from 'three';

const BLOCKED_COLOR = 0xe05a47;
const TRACKBALL_COLOR = 0xf4e8d4;
const HIGHLIGHT_TINT = new THREE.Color(0xffffff);

const RING_BASE_OPACITY = 0.88;
const RING_DIM_OPACITY = 0.22;
const RING_ACTIVE_OPACITY = 1.0;

const TRACKBALL_BASE_OPACITY = 0.06;
const TRACKBALL_HOVER_OPACITY = 0.14;
const TRACKBALL_DIM_OPACITY = 0.03;
const TRACKBALL_BLOCKED_OPACITY = 0.16;

const WEDGE_OPACITY = 0.28;
const WEDGE_RADIUS = 0.98;
const MAX_ARC_SEGMENTS = 64;

const GRAZING_DOT = 0.12;
const MIN_ARC_DELTA = 1e-3;
const ZERO_MOTION_EPS = 1e-7;

export const GIZMO_AXES = Object.freeze([
  Object.freeze({ axis: 0, id: 'pitch', label: 'Pitch', color: 0x7fb896, vec: Object.freeze([1, 0, 0]) }),
  Object.freeze({ axis: 1, id: 'yaw', label: 'Yaw', color: 0xe8a04c, vec: Object.freeze([0, 1, 0]) }),
  Object.freeze({ axis: 2, id: 'roll', label: 'Roll', color: 0xd97c66, vec: Object.freeze([0, 0, 1]) }),
]);

const _camRight = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _camBack = new THREE.Vector3();
const _omega = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _rel = new THREE.Vector3();
const _viewOut = new THREE.Vector3();
const _tangent = new THREE.Vector3();
const _t1 = new THREE.Vector3();
const _t2 = new THREE.Vector3();
const _ref = new THREE.Vector3();
const _camSpace = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _viewDir = new THREE.Vector3();
const _perp = new THREE.Vector3();
const _ndcCenter = new THREE.Vector3();
const _ndcOffset = new THREE.Vector3();
const _offsetWorld = new THREE.Vector3();

function resolveAxisVec(worldAxis, target) {
  if (typeof worldAxis === 'number') {
    const entry = GIZMO_AXES[worldAxis];
    if (!entry) return null;
    return target.set(entry.vec[0], entry.vec[1], entry.vec[2]);
  }
  if (Array.isArray(worldAxis)) {
    target.set(worldAxis[0], worldAxis[1], worldAxis[2]);
  } else if (worldAxis) {
    target.copy(worldAxis);
  } else {
    return null;
  }
  if (target.lengthSq() < 1e-12) return null;
  return target.normalize();
}

function planeBasis(unitAxis, outT1, outT2) {
  if (Math.abs(unitAxis.y) < 0.9) {
    _ref.set(0, 1, 0);
  } else {
    _ref.set(1, 0, 0);
  }
  outT1.crossVectors(_ref, unitAxis).normalize();
  outT2.crossVectors(unitAxis, outT1).normalize();
}

export function trackballDelta(dxPx, dyPx, camera, sensitivity = 0.0085) {
  const q = new THREE.Quaternion();
  if (
    !camera?.matrixWorld ||
    !Number.isFinite(dxPx) ||
    !Number.isFinite(dyPx) ||
    !Number.isFinite(sensitivity)
  ) {
    return q;
  }

  _camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  _camUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();

  _omega
    .copy(_camUp)
    .multiplyScalar(dxPx * sensitivity)
    .addScaledVector(_camRight, dyPx * sensitivity);

  const angle = _omega.length();
  if (angle < ZERO_MOTION_EPS) return q;

  _omega.divideScalar(angle);
  return q.setFromAxisAngle(_omega, angle);
}

export function ringAngleFromPointer(raycaster, center, worldAxis, fallbackCamera = null) {
  if (!raycaster?.ray || !center) return null;
  const axis = resolveAxisVec(worldAxis, _axis);
  if (!axis) return null;

  const { origin, direction } = raycaster.ray;
  _rayDir.copy(direction);
  if (_rayDir.lengthSq() < 1e-12) return null;
  _rayDir.normalize();

  const denom = _rayDir.dot(axis);
  planeBasis(axis, _t1, _t2);

  if (Math.abs(denom) >= GRAZING_DOT) {
    const t = _rel.subVectors(center, origin).dot(axis) / denom;
    if (!Number.isFinite(t) || t <= 0) return null;

    const point = new THREE.Vector3().copy(origin).addScaledVector(_rayDir, t);
    const camDist = origin.distanceTo(center);
    if (point.distanceTo(center) > Math.max(camDist * 20, 100)) return null;

    _rel.subVectors(point, center);
    const angle = Math.atan2(_rel.dot(_t2), _rel.dot(_t1));
    return { angle, point, mode: 'plane' };
  }

  // Grazing rays produce steep plane-intersection jumps near denom = 0; drop unless a camera tangent fallback is requested.
  if (!fallbackCamera?.matrixWorld) return null;

  _camBack.setFromMatrixColumn(fallbackCamera.matrixWorld, 2).normalize();
  const camDenom = _rayDir.dot(_camBack);
  if (Math.abs(camDenom) < 1e-5) return null;

  const t = _rel.subVectors(center, origin).dot(_camBack) / camDenom;
  if (!Number.isFinite(t) || t <= 0) return null;

  const point = new THREE.Vector3().copy(origin).addScaledVector(_rayDir, t);
  _viewOut.subVectors(origin, center);
  if (_viewOut.lengthSq() < 1e-10) {
    _viewOut.copy(_camBack);
  } else {
    _viewOut.normalize();
  }

  _tangent.crossVectors(axis, _viewOut);
  if (_tangent.lengthSq() < 1e-10) return null;
  _tangent.normalize();

  const camDist = Math.max(origin.distanceTo(center), 1);
  _rel.subVectors(point, center);
  const angle = _rel.dot(_tangent) / (camDist * 0.2);
  return { angle, point, mode: 'tangent' };
}

export function hitTestScreen(
  clientX,
  clientY,
  worldCenter,
  worldRadius,
  camera,
  viewport,
  haloScale = 1.3
) {
  if (
    !worldCenter ||
    !camera ||
    !viewport ||
    !(worldRadius > 0) ||
    !(haloScale > 0) ||
    !(viewport.width > 0) ||
    !(viewport.height > 0)
  ) {
    return false;
  }

  _camSpace.copy(worldCenter).applyMatrix4(camera.matrixWorldInverse);
  if (_camSpace.z >= -1e-5) return false;
  if (camera.isPerspectiveCamera && _camSpace.z > -camera.near) return false;

  _ndcCenter.copy(worldCenter).project(camera);
  if (!Number.isFinite(_ndcCenter.x) || !Number.isFinite(_ndcCenter.y) || _ndcCenter.z > 1) {
    return false;
  }

  _camPos.setFromMatrixPosition(camera.matrixWorld);
  _camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  _camUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
  _viewDir.subVectors(worldCenter, _camPos);

  if (_viewDir.lengthSq() > 1e-10) {
    _perp.crossVectors(_camUp, _viewDir);
    if (_perp.lengthSq() < 1e-10) {
      _perp.crossVectors(_camRight, _viewDir);
    }
    _perp.normalize();
  } else {
    _perp.copy(_camRight);
  }

  _offsetWorld.copy(worldCenter).addScaledVector(_perp, worldRadius);
  _ndcOffset.copy(_offsetWorld).project(camera);
  if (!Number.isFinite(_ndcOffset.x) || !Number.isFinite(_ndcOffset.y)) return false;

  const left = viewport.left ?? 0;
  const top = viewport.top ?? 0;
  const cx = left + (_ndcCenter.x * 0.5 + 0.5) * viewport.width;
  const cy = top + (-_ndcCenter.y * 0.5 + 0.5) * viewport.height;
  const ox = left + (_ndcOffset.x * 0.5 + 0.5) * viewport.width;
  const oy = top + (-_ndcOffset.y * 0.5 + 0.5) * viewport.height;

  const screenRadius = Math.hypot(ox - cx, oy - cy);
  const distPx = Math.hypot(clientX - cx, clientY - cy);
  return distPx <= screenRadius * haloScale;
}

export function createRotateGizmo(scene) {
  const group = new THREE.Group();
  group.name = 'rotate-gizmo';
  group.visible = false;
  group.renderOrder = 999;

  const visualTorusGeo = new THREE.TorusGeometry(1, 0.024, 12, 64);
  const hitTorusGeoMouse = new THREE.TorusGeometry(1, 0.085, 10, 48);
  const hitTorusGeoTouch = new THREE.TorusGeometry(1, 0.115, 10, 48);
  const trackballGeo = new THREE.SphereGeometry(0.92, 24, 20);

  // material.visible = false skips WebGL draw calls while keeping Three.js raycasting active.
  const hitMat = new THREE.MeshBasicMaterial({
    visible: false,
    side: THREE.DoubleSide,
  });

  const trackballMat = new THREE.MeshBasicMaterial({
    color: TRACKBALL_COLOR,
    transparent: true,
    opacity: TRACKBALL_BASE_OPACITY,
    depthWrite: false,
    depthTest: false,
  });

  const trackballMesh = new THREE.Mesh(trackballGeo, trackballMat);
  trackballMesh.name = 'gizmo-trackball';
  trackballMesh.renderOrder = 998;
  trackballMesh.castShadow = false;
  trackballMesh.receiveShadow = false;
  trackballMesh.userData.handle = { kind: 'trackball' };
  group.add(trackballMesh);

  const wedgePositions = new Float32Array(MAX_ARC_SEGMENTS * 3 * 3);
  const wedgePosAttr = new THREE.BufferAttribute(wedgePositions, 3);
  const wedgeGeo = new THREE.BufferGeometry();
  wedgeGeo.setAttribute('position', wedgePosAttr);
  wedgeGeo.setDrawRange(0, 0);

  const wedgeMat = new THREE.MeshBasicMaterial({
    color: GIZMO_AXES[0].color,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: WEDGE_OPACITY,
    depthTest: false,
    depthWrite: false,
  });

  const wedgeMesh = new THREE.Mesh(wedgeGeo, wedgeMat);
  wedgeMesh.name = 'gizmo-angle-arc';
  wedgeMesh.visible = false;
  wedgeMesh.renderOrder = 999;
  wedgeMesh.castShadow = false;
  wedgeMesh.receiveShadow = false;
  group.add(wedgeMesh);

  const zAxis = new THREE.Vector3(0, 0, 1);
  const visualRings = [];
  const hitRings = [];

  for (const entry of GIZMO_AXES) {
    const axisVec = new THREE.Vector3(entry.vec[0], entry.vec[1], entry.vec[2]);
    const orientQuat = new THREE.Quaternion().setFromUnitVectors(zAxis, axisVec);

    const visualMat = new THREE.MeshBasicMaterial({
      color: entry.color,
      transparent: true,
      opacity: RING_BASE_OPACITY,
      depthTest: false,
      depthWrite: false,
    });

    const visualMesh = new THREE.Mesh(visualTorusGeo, visualMat);
    visualMesh.name = `gizmo-ring-${entry.id}`;
    visualMesh.quaternion.copy(orientQuat);
    visualMesh.renderOrder = 1000;
    visualMesh.castShadow = false;
    visualMesh.receiveShadow = false;
    visualMesh.userData.axis = entry.axis;
    group.add(visualMesh);
    visualRings.push({ entry, mesh: visualMesh, material: visualMat });

    const hitMesh = new THREE.Mesh(hitTorusGeoMouse, hitMat);
    hitMesh.name = `gizmo-hit-${entry.id}`;
    hitMesh.quaternion.copy(orientQuat);
    hitMesh.renderOrder = 999;
    hitMesh.castShadow = false;
    hitMesh.receiveShadow = false;
    hitMesh.userData.handle = { kind: 'ring', axis: entry.axis };
    group.add(hitMesh);
    hitRings.push(hitMesh);
  }

  scene.add(group);

  let activeAxis = null;
  let blocked = false;
  let hoveredHandle = null;
  let disposed = false;

  function applyAppearance() {
    for (const { entry, material } of visualRings) {
      if (activeAxis !== null) {
        if (entry.axis === activeAxis) {
          material.color.setHex(blocked ? BLOCKED_COLOR : entry.color);
          material.opacity = RING_ACTIVE_OPACITY;
        } else {
          material.color.setHex(entry.color);
          material.opacity = RING_DIM_OPACITY;
        }
      } else {
        const isHovered = hoveredHandle?.kind === 'ring' && hoveredHandle.axis === entry.axis;
        material.color.setHex(entry.color);
        if (isHovered) {
          material.color.lerp(HIGHLIGHT_TINT, 0.22);
          material.opacity = RING_ACTIVE_OPACITY;
        } else {
          material.opacity = RING_BASE_OPACITY;
        }
      }
    }

    if (activeAxis !== null) {
      trackballMat.color.setHex(TRACKBALL_COLOR);
      trackballMat.opacity = TRACKBALL_DIM_OPACITY;
    } else if (blocked) {
      trackballMat.color.setHex(BLOCKED_COLOR);
      trackballMat.opacity = TRACKBALL_BLOCKED_OPACITY;
    } else if (hoveredHandle?.kind === 'trackball') {
      trackballMat.color.setHex(TRACKBALL_COLOR);
      trackballMat.opacity = TRACKBALL_HOVER_OPACITY;
    } else {
      trackballMat.color.setHex(TRACKBALL_COLOR);
      trackballMat.opacity = TRACKBALL_BASE_OPACITY;
    }
  }

  function show(center, radius, { touch = false } = {}) {
    if (disposed) return;
    const hitGeo = touch ? hitTorusGeoTouch : hitTorusGeoMouse;
    for (const hitMesh of hitRings) {
      hitMesh.geometry = hitGeo;
    }
    group.position.copy(center);
    group.scale.setScalar(radius);
    group.visible = true;
    applyAppearance();
    group.updateMatrixWorld(true);
  }

  function sync(center, radius, { activeAxis: nextAxis = null, blocked: nextBlocked = false } = {}) {
    if (disposed) return;
    group.position.copy(center);
    group.scale.setScalar(radius);
    activeAxis = nextAxis;
    blocked = Boolean(nextBlocked);
    applyAppearance();
    group.updateMatrixWorld(true);
  }

  function hide() {
    group.visible = false;
    activeAxis = null;
    blocked = false;
    hoveredHandle = null;
    wedgeMesh.visible = false;
    wedgeGeo.setDrawRange(0, 0);
    applyAppearance();
  }

  function pickHandle(raycaster) {
    if (disposed || !group.visible || !raycaster) return null;
    group.updateMatrixWorld(true);

    const ringHits = raycaster.intersectObjects(hitRings, false);
    if (ringHits.length > 0) {
      const { kind, axis } = ringHits[0].object.userData.handle;
      return { kind, axis };
    }

    const ballHits = raycaster.intersectObject(trackballMesh, false);
    if (ballHits.length > 0) {
      return { kind: 'trackball' };
    }

    return null;
  }

  function setHighlight(handle) {
    hoveredHandle = handle ?? null;
    applyAppearance();
  }

  function setAngleArc(axis, startAngle, deltaAngle, isBlocked = false) {
    if (
      disposed ||
      axis === null ||
      axis === undefined ||
      !GIZMO_AXES[axis] ||
      !Number.isFinite(startAngle) ||
      !Number.isFinite(deltaAngle) ||
      Math.abs(deltaAngle) < MIN_ARC_DELTA
    ) {
      wedgeMesh.visible = false;
      wedgeGeo.setDrawRange(0, 0);
      return;
    }

    const entry = GIZMO_AXES[axis];
    _axis.set(entry.vec[0], entry.vec[1], entry.vec[2]);
    planeBasis(_axis, _t1, _t2);

    const clampedDelta = Math.max(-Math.PI * 2, Math.min(Math.PI * 2, deltaAngle));
    const steps = Math.max(
      1,
      Math.min(MAX_ARC_SEGMENTS, Math.ceil(Math.abs(clampedDelta) / (Math.PI / 24)))
    );

    let offset = 0;
    for (let i = 0; i < steps; i++) {
      const a0 = startAngle + (clampedDelta * i) / steps;
      const a1 = startAngle + (clampedDelta * (i + 1)) / steps;
      const c0 = Math.cos(a0) * WEDGE_RADIUS;
      const s0 = Math.sin(a0) * WEDGE_RADIUS;
      const c1 = Math.cos(a1) * WEDGE_RADIUS;
      const s1 = Math.sin(a1) * WEDGE_RADIUS;

      wedgePositions[offset++] = 0;
      wedgePositions[offset++] = 0;
      wedgePositions[offset++] = 0;

      wedgePositions[offset++] = _t1.x * c0 + _t2.x * s0;
      wedgePositions[offset++] = _t1.y * c0 + _t2.y * s0;
      wedgePositions[offset++] = _t1.z * c0 + _t2.z * s0;

      wedgePositions[offset++] = _t1.x * c1 + _t2.x * s1;
      wedgePositions[offset++] = _t1.y * c1 + _t2.y * s1;
      wedgePositions[offset++] = _t1.z * c1 + _t2.z * s1;
    }

    wedgePosAttr.needsUpdate = true;
    wedgeGeo.setDrawRange(0, steps * 3);
    wedgeGeo.computeBoundingSphere();

    wedgeMat.color.setHex(isBlocked ? BLOCKED_COLOR : entry.color);
    wedgeMesh.visible = true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    group.parent?.remove(group);
    visualTorusGeo.dispose();
    hitTorusGeoMouse.dispose();
    hitTorusGeoTouch.dispose();
    trackballGeo.dispose();
    wedgeGeo.dispose();
    hitMat.dispose();
    trackballMat.dispose();
    wedgeMat.dispose();
    for (const { material } of visualRings) {
      material.dispose();
    }
  }

  return {
    group,
    show,
    sync,
    hide,
    pickHandle,
    setHighlight,
    setAngleArc,
    dispose,
  };
}
