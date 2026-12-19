import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function canvasTexture(draw, width, height, { renderer, color = true, repeat = null } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d'), width, height);
  const texture = new THREE.CanvasTexture(canvas);
  if (color) texture.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(...repeat);
  }
  if (renderer) texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  texture.needsUpdate = true;
  return texture;
}

export function styleRenderer(renderer) {
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
}

export function addStudioEnvironment(renderer, scene, intensity = 0.34) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, 0.035).texture;
  scene.environmentIntensity = intensity;
  room.dispose?.();
  pmrem.dispose();
}

export function createFloorMaterial(renderer) {
  const map = canvasTexture(
    (ctx, w, h) => {
      const rand = seededRandom(19);
      const rows = 5;
      const rowHeight = h / rows;
      const seamSets = [
        [0, 584],
        [0, 248],
        [0, 722],
        [0, 420],
        [0, 846],
      ];
      const planks = ['#9c8163', '#9c8163', '#9c8163', '#9c8163', '#9c8163'];
      ctx.fillStyle = '#9c8163';
      ctx.fillRect(0, 0, w, h);

      for (let row = 0; row < rows; row++) {
        const y0 = row * rowHeight;
        const seams = [...seamSets[row], w];
        for (let i = 0; i < seams.length - 1; i++) {
          const x0 = seams[i];
          const x1 = seams[i + 1];
          const pw = x1 - x0;
          ctx.save();
          ctx.beginPath();
          ctx.rect(x0, y0, pw, rowHeight);
          ctx.clip();

          ctx.fillStyle = planks[(row + i) % planks.length];
          ctx.fillRect(x0, y0, pw, rowHeight);

          const wash = ctx.createLinearGradient(x0, y0, x1, y0);
          wash.addColorStop(0, 'rgba(255,245,228,0.018)');
          wash.addColorStop(0.5, 'rgba(255,245,228,0)');
          wash.addColorStop(1, 'rgba(65,44,25,0.018)');
          ctx.fillStyle = wash;
          ctx.fillRect(x0, y0, pw, rowHeight);

          const grainCount = 18 + Math.floor(rand() * 8);
          for (let g = 0; g < grainCount; g++) {
            const gy = y0 + rand() * rowHeight;
            const amp = 1 + rand() * 3;
            const freq = 0.006 + rand() * 0.012;
            const phase = rand() * Math.PI * 2;
            ctx.beginPath();
            for (let x = x0; x <= x1; x += 8) {
              const yy = gy + Math.sin(x * freq + phase) * amp;
              if (x === x0) ctx.moveTo(x, yy);
              else ctx.lineTo(x, yy);
            }
            const dark = rand() > 0.4;
            ctx.strokeStyle = dark
              ? `rgba(82,60,39,${0.025 + rand() * 0.045})`
              : `rgba(255,238,210,${0.015 + rand() * 0.03})`;
            ctx.lineWidth = 0.6 + rand() * 1.4;
            ctx.stroke();
          }
          ctx.restore();

          ctx.fillStyle = 'rgba(72,54,37,0.13)';
          ctx.fillRect(x1 - 1, y0, 2, rowHeight);
          ctx.fillStyle = 'rgba(255,242,222,0.05)';
          ctx.fillRect(x1 + 1, y0, 1.5, rowHeight);
        }
        ctx.fillStyle = 'rgba(72,54,37,0.14)';
        ctx.fillRect(0, y0 + rowHeight - 1, w, 2);
        ctx.fillStyle = 'rgba(255,242,222,0.05)';
        ctx.fillRect(0, y0 + rowHeight + 1, w, 1.5);
      }
    },
    1024,
    1024,
    { renderer, repeat: [56, 56] },
  );
  return new THREE.MeshStandardMaterial({
    map,
    bumpMap: map,
    bumpScale: 0.012,
    roughness: 0.44,
    metalness: 0,
    envMapIntensity: 0.62,
  });
}

export function createWallMaterial(renderer) {
  const map = canvasTexture(
    (ctx, w, h) => {
      const rand = seededRandom(41);
      const image = ctx.createImageData(w, h);
      for (let i = 0; i < image.data.length; i += 4) {
        const grain = (rand() - 0.5) * 4;
        image.data[i] = 225 + grain;
        image.data[i + 1] = 222 + grain;
        image.data[i + 2] = 216 + grain;
        image.data[i + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
      const light = ctx.createLinearGradient(0, 0, 0, h);
      light.addColorStop(0, 'rgba(74,60,46,0.12)');
      light.addColorStop(0.6, 'rgba(74,60,46,0.025)');
      light.addColorStop(0.78, 'rgba(255,248,238,0)');
      light.addColorStop(1, 'rgba(255,250,242,0.1)');
      ctx.fillStyle = light;
      ctx.fillRect(0, 0, w, h);
    },
    256,
    512,
    { renderer, repeat: [18, 1] },
  );
  return new THREE.MeshStandardMaterial({
    map,
    roughness: 0.96,
    metalness: 0,
    envMapIntensity: 0.25,
  });
}

export function createCaseWoodMaterial(renderer) {
  const map = canvasTexture(
    (ctx, w, h) => {
      const rand = seededRandom(73);
      ctx.fillStyle = '#2b2927';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 54; i++) {
        const y = rand() * h;
        const amp = 2 + rand() * 5;
        const freq = 0.008 + rand() * 0.012;
        const phase = rand() * Math.PI * 2;
        ctx.beginPath();
        for (let x = 0; x <= w; x += 8) {
          const yy = y + Math.sin(x * freq + phase) * amp;
          if (x === 0) ctx.moveTo(x, yy);
          else ctx.lineTo(x, yy);
        }
        ctx.strokeStyle = rand() > 0.45
          ? `rgba(255,240,220,${0.012 + rand() * 0.018})`
          : `rgba(0,0,0,${0.05 + rand() * 0.08})`;
        ctx.lineWidth = 1 + rand() * 3;
        ctx.stroke();
      }
      const sheen = ctx.createLinearGradient(0, 0, 0, h);
      sheen.addColorStop(0, 'rgba(255,255,255,0.025)');
      sheen.addColorStop(1, 'rgba(0,0,0,0.04)');
      ctx.fillStyle = sheen;
      ctx.fillRect(0, 0, w, h);
    },
    512,
    512,
    { renderer, repeat: [2, 2] },
  );
  return new THREE.MeshStandardMaterial({
    map,
    roughness: 0.46,
    metalness: 0.04,
    envMapIntensity: 0.65,
  });
}

export function createPagesMaterial(renderer, dark = false) {
  const map = canvasTexture(
    (ctx, w, h) => {
      const rand = seededRandom(dark ? 101 : 127);
      ctx.fillStyle = dark ? '#191b20' : '#f1e8d8';
      ctx.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 3) {
        const tone = (rand() - 0.5) * 10;
        ctx.fillStyle = dark
          ? `rgba(82,88,102,${0.08 + rand() * 0.12})`
          : `rgba(141,124,99,${0.1 + rand() * 0.12})`;
        ctx.fillRect(0, y + (dark ? 0 : -tone * 0.02), w, 1);
      }
      const shade = ctx.createLinearGradient(0, 0, 0, h);
      shade.addColorStop(0, dark ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.18)');
      shade.addColorStop(1, dark ? 'rgba(0,0,0,0.16)' : 'rgba(94,73,45,0.12)');
      ctx.fillStyle = shade;
      ctx.fillRect(0, 0, w, h);
    },
    128,
    128,
    { renderer, repeat: [2, 2] },
  );
  return new THREE.MeshStandardMaterial({
    map,
    roughness: 0.88,
    metalness: 0,
    envMapIntensity: 0.2,
  });
}

export function createContactShadowMaterial() {
  const map = canvasTexture(
    (ctx, w, h) => {
      const fade = ctx.createLinearGradient(0, 0, 0, h);
      fade.addColorStop(0, 'rgba(0,0,0,0.34)');
      fade.addColorStop(0.35, 'rgba(0,0,0,0.2)');
      fade.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = fade;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'destination-in';
      const sides = ctx.createLinearGradient(0, 0, w, 0);
      sides.addColorStop(0, 'rgba(0,0,0,0)');
      sides.addColorStop(0.04, 'rgba(0,0,0,1)');
      sides.addColorStop(0.96, 'rgba(0,0,0,1)');
      sides.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sides;
      ctx.fillRect(0, 0, w, h);
    },
    64,
    256,
    { color: false },
  );
  return new THREE.MeshBasicMaterial({
    map,
    transparent: true,
    depthWrite: false,
    opacity: 0.85,
    toneMapped: false,
  });
}
