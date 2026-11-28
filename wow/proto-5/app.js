// Проба запекания: свет посчитан в Blender и лежит в текстурах, камера живая
import * as THREE from 'three';
import { GLTFLoader } from './vendor/addons/loaders/GLTFLoader.js';

const root = document.getElementById('wow');
const pin = root.querySelector('.wow-pin');
const canvas = document.getElementById('wow-canvas');
const stageEls = [...document.querySelectorAll('#wow-stages li')];
const labelEls = [...document.querySelectorAll('#wow-labels .lbl')];
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const STAGE_START = [0, 0.12, 0.47, 0.8];
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const B = 'bake/';

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x3d4a3c);
scene.fog = new THREE.Fog(0x3d4a3c, 60, 150);
const camera = new THREE.PerspectiveCamera(24, 1, 0.5, 600);
const tex = new THREE.TextureLoader();
const gltf = new GLTFLoader();
const loadTex = (u, srgb = true) => new Promise((res) => tex.load(u, (t) => { if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = renderer.capabilities.getMaxAnisotropy(); res(t); }));
const loadGlb = (u) => new Promise((res, rej) => gltf.load(u, res, undefined, rej));

// blender (z вверх) -> three (y вверх), как делает экспорт glTF
const C = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
const Ci = C.clone().invert();

let cam, man, vw = 1, vh = 1, billboards = () => {};
const LABELS = {
  frame: new THREE.Vector3(6.3, 1.5, 2.4), walls: new THREE.Vector3(6.3, 5.3, -1.8),
  roof: new THREE.Vector3(-2.4, 6.88, -0.6), glazing: new THREE.Vector3(0, 4.9, 2.2),
};
const AT = { frame: 0.41, walls: 0.57, roof: 0.68, glazing: 0.79 };

async function init() {
  [man, cam] = await Promise.all([fetch(B + 'manifest.json').then((r) => r.json()), fetch(B + 'cam-desk.json').then((r) => r.json())]);

  // солнце: тень дома на землю живая, остальной свет запечён
  const sd = new THREE.Vector3(man.sun.dir[0], man.sun.dir[2], -man.sun.dir[1]).normalize();
  const sun = new THREE.DirectionalLight(new THREE.Color(...man.sun.color), 3.2);
  sun.position.copy(sd).multiplyScalar(40); sun.target.position.set(0, 0, 0);
  sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096);
  Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 1, far: 90 });
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02; sun.shadow.radius = 4;
  scene.add(sun, sun.target, new THREE.HemisphereLight(0xcfe3ff, 0x3a4a2a, 1.1));

  // земля: дальний и ближний снимок сверху, ближний мягко растворяется к краю
  const grounds = [];
  for (const [tag, y] of [['far', -0.31], ['near', -0.305]]) {
    const g = man.ground[tag];
    const map = await loadTex(B + g.file.replace('.png', '.webp'));
    const mat = new THREE.MeshBasicMaterial({ map, toneMapped: false, fog: tag === 'far' });
    if (tag === 'near') {
      const c = document.createElement('canvas'); c.width = c.height = 256;
      const x = c.getContext('2d'); const gr = x.createRadialGradient(128, 128, 90, 128, 128, 128);
      gr.addColorStop(0, '#fff'); gr.addColorStop(1, '#000'); x.fillStyle = gr; x.fillRect(0, 0, 256, 256);
      mat.alphaMap = new THREE.CanvasTexture(c); mat.transparent = true; mat.depthWrite = false;
    }
    const m = new THREE.Mesh(new THREE.PlaneGeometry(g.size, g.size), mat);
    m.rotation.x = -Math.PI / 2; m.position.y = y; m.renderOrder = tag === 'near' ? 1 : 0;
    scene.add(m); grounds.push(m);
  }
  const shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.ShadowMaterial({ opacity: 0.45 }));
  shadowCatcher.rotation.x = -Math.PI / 2; shadowCatcher.position.y = -0.298; shadowCatcher.receiveShadow = true; shadowCatcher.renderOrder = 2;
  scene.add(shadowCatcher);

  // небо для отражений в стекле
  const es = new THREE.Scene();
  const mk = (c) => new THREE.MeshBasicMaterial({ color: new THREE.Color(...c), side: THREE.BackSide });
  es.add(new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), [mk([0.32, 0.4, 0.3]), mk([0.3, 0.38, 0.28]), mk([1.6, 1.7, 1.8]), mk([0.12, 0.14, 0.1]), mk([0.35, 0.42, 0.32]), mk([0.28, 0.35, 0.26])]));
  const pm = new THREE.PMREMGenerator(renderer); const skyEnv = pm.fromScene(es, 0.04).texture; pm.dispose();

  // дом: каждая партия деталей со своей картой света
  const house = await loadGlb(B + 'house.glb');
  const maps = {};
  await Promise.all(Object.entries(man.house).map(async ([k, f]) => { const t = await loadTex(B + f.replace('.png', '.webp')); t.flipY = false; maps[k] = t; }));
  house.scene.traverse((o) => {
    if (!o.isMesh) return;
    const k = o.name.replace(/^h_/, '');
    if (maps[k]) o.material = new THREE.MeshBasicMaterial({ map: maps[k], toneMapped: false });
    else if (k === 'glass') o.material = new THREE.MeshStandardMaterial({ color: 0x9fb3b4, roughness: 0.04, metalness: 0.9, envMap: skyEnv, envMapIntensity: 0.9, transparent: true, opacity: 0.5 });
    o.castShadow = true;
  });
  scene.add(house.scene);

  // деревья: картинки из Blender на плоскостях, повёрнутых к камере
  const sprites = await Promise.all(Object.entries(man.sprites).map(async ([src, sp]) => {
    const map = await loadTex(B + sp.file.replace('.png', '.webp'));
    const list = man.trees.filter((t) => t.src === src);
    const mat = new THREE.MeshBasicMaterial({ map, alphaTest: 0.4, toneMapped: false, side: THREE.DoubleSide });
    const im = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, list.length);
    const m4 = new THREE.Matrix4(), base = [], sc = [];
    for (const t of list) {
      m4.fromArray(t.m).transpose();
      const mt = C.clone().multiply(m4).multiply(Ci);
      const p = new THREE.Vector3().setFromMatrixPosition(mt);
      base.push(p); sc.push(new THREE.Vector3().setFromMatrixColumn(mt, 0).length());
    }
    im.frustumCulled = false;
    scene.add(im);
    return { im, base, sc, size: sp.size, bx: sp.base[0], by: sp.base[1] };
  }));
  const R = new THREE.Vector3(), U = new THREE.Vector3(), P = new THREE.Vector3(), S = new THREE.Vector3(), M = new THREE.Matrix4();
  billboards = () => {
    R.setFromMatrixColumn(camera.matrixWorld, 0); U.setFromMatrixColumn(camera.matrixWorld, 1);
    for (const s of sprites) {
      for (let i = 0; i < s.base.length; i++) {
        const w = s.size * s.sc[i];
        P.copy(s.base[i]).addScaledVector(R, (0.5 - s.bx) * w).addScaledVector(U, (0.5 - s.by) * w);
        S.set(w, w, 1);
        M.compose(P, camera.quaternion, S);
        s.im.setMatrixAt(i, M);
      }
      s.im.instanceMatrix.needsUpdate = true;
    }
  };

  resize();
  addEventListener('resize', resize);
  if (!reduce) addEventListener('scroll', () => { goal = readScroll(); request(); }, { passive: true });
  goal = cur = readScroll(); request();
}

function resize() {
  vw = pin.clientWidth; vh = pin.clientHeight;
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setSize(vw, vh, false);
  camera.aspect = vw / vh;
  // тот же сдвиг кадра, что у камеры прототипа на 1920
  const ox = cam.off[0] * (vw / cam.vw);
  camera.setViewOffset(vw, vh, vw / vh < 0.9 ? 0 : ox, 0, vw, vh);
  camera.updateProjectionMatrix();
  shown = -1; request();
}

const tgt = new THREE.Vector3();
function place(p) {
  const f = p * (cam.frames.length - 1), i = Math.floor(f), t = f - i;
  const a = cam.frames[i].pos, b = cam.frames[Math.min(i + 1, cam.frames.length - 1)].pos;
  camera.position.set(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
  tgt.fromArray(cam.target);
  camera.lookAt(tgt);
  camera.updateMatrixWorld();
}

let stageNow = -1;
const _v = new THREE.Vector3();
function ui(p) {
  let s = 0;
  for (let i = 0; i < STAGE_START.length; i++) if (p >= STAGE_START[i]) s = i;
  if (s !== stageNow) { stageNow = s; stageEls.forEach((el, i) => { el.classList.toggle('on', i === s); el.classList.toggle('done', i < s); }); }
  for (const el of labelEls) {
    const k = el.dataset.k, on = p >= AT[k] && p < 0.92;
    if (on) {
      _v.copy(LABELS[k]).project(camera);
      const x = (_v.x * 0.5 + 0.5) * vw, y = (-_v.y * 0.5 + 0.5) * vh;
      el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
    }
    el.classList.toggle('on', on);
  }
}

let cur = 0, goal = 0, raf = 0, shown = -1;
function readScroll() {
  if (reduce) return 1;
  const r = root.getBoundingClientRect();
  const span = r.height - vh;
  return span > 0 ? clamp01(-r.top / span) : 0;
}
function request() { if (!raf) raf = requestAnimationFrame(frame); }
function frame() {
  raf = 0;
  cur += (goal - cur) * 0.12;
  if (Math.abs(goal - cur) < 0.0002) cur = goal;
  if (cur !== shown) { place(cur); billboards(); ui(cur); renderer.render(scene, camera); shown = cur; }
  if (cur !== goal) request();
}

window.__wow = { ready: false, info: () => renderer.info.render };
init().then(() => { window.__wow.ready = true; }).catch((e) => { console.error(e); });
