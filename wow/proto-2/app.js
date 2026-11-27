import * as THREE from './vendor/three.module.min.js';

/*
  Готовый дом и его стальной каркас с одной камеры. Круглое окно под курсором показывает каркас.
  Размеры в метрах. Ось x вдоль длинной стороны, z в глубину (фасад с остеклением смотрит в +z), y вверх.
*/

const V3 = THREE.Vector3;
const UP = new V3(0, 1, 0);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/* ---------- габариты дома ---------- */
const L = 12.6, D = 7.2;          // длина и глубина
const X0 = -L / 2, X1 = L / 2, Z0 = -D / 2, Z1 = D / 2;
const H1 = 3.0;                    // высота стен первого этажа
const FT = 0.4;                    // высота ферм перекрытия
const Y2 = H1 + FT;                // отметка пола второго этажа
const H2 = 3.0;                    // высота стен второго этажа
const YR = Y2 + H2;                // низ ферм кровли
const YT = YR + FT;                // верх ферм кровли
const ZF1 = 3.0;                   // фасадная стена первого этажа (отступ от края)
const ZF2 = 2.2;                   // фасадная стена второго этажа (балкон)
const PX = [-2.1, 2.1];            // поперечные несущие стены
const STUD = 0.6;                  // шаг стоек

/* окна времени нужны только сцене сборки: здесь детали сразу стоят на месте */
const T = new Proxy({}, { get: () => [0, 1] });

/* ---------- геометрии ---------- */
function mergeBoxes(list) {
  const pos = [], nor = [];
  for (const [w, h, d, x, y, z] of list) {
    const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z).toNonIndexed();
    pos.push(...g.attributes.position.array);
    nor.push(...g.attributes.normal.array);
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return out;
}
// швеллер единичной длины вдоль y: стенка по z, полки по x
const TW = 0.14, TF = 0.07;
const GEO_C = mergeBoxes([
  [TW, 1, 1, -0.5 + TW / 2, 0, 0],
  [1 - TW, 1, TF, TW / 2, 0, 0.5 - TF / 2],
  [1 - TW, 1, TF, TW / 2, 0, -0.5 + TF / 2],
]);
const GEO_BOX = new THREE.BoxGeometry(1, 1, 1);

/* ---------- партии деталей ---------- */
const batches = [];
function batch(geo, mat, o = {}) {
  const b = { geo, mat, items: [], cast: o.cast !== false, receive: o.receive !== false, order: o.order || 0, mesh: null };
  batches.push(b);
  return b;
}

const M = {
  steel: new THREE.MeshStandardMaterial({ color: 0xa9b0b7, metalness: 0.7, roughness: 0.4, envMapIntensity: 0.85 }),
  strap: new THREE.MeshStandardMaterial({ color: 0x9fa7ae, metalness: 0.7, roughness: 0.42, envMapIntensity: 0.85 }),
  concrete: new THREE.MeshStandardMaterial({ color: 0xa9a9a6, roughness: 0.95, metalness: 0, envMapIntensity: 0.3 }),
  board: new THREE.MeshStandardMaterial({ color: 0xc3bcae, roughness: 0.92, metalness: 0, envMapIntensity: 0.3 }),
  white: new THREE.MeshStandardMaterial({ color: 0xecece9, roughness: 0.88, metalness: 0, envMapIntensity: 0.3 }),
  roof: new THREE.MeshStandardMaterial({ color: 0xdfe0e0, roughness: 0.8, metalness: 0, envMapIntensity: 0.3 }),
  wood: new THREE.MeshStandardMaterial({ color: 0x9c7a58, roughness: 0.72, metalness: 0, envMapIntensity: 0.35 }),
  dark: new THREE.MeshStandardMaterial({ color: 0x3a3430, roughness: 0.6, metalness: 0.3, envMapIntensity: 0.5 }),
  glass: new THREE.MeshStandardMaterial({ color: 0x8fa9b5, roughness: 0.05, metalness: 0, envMapIntensity: 1.6, transparent: true, opacity: 0.36, depthWrite: false }),
};

const B = {
  steel: batch(GEO_C, M.steel),
  strap: batch(GEO_BOX, M.strap),
  concrete: batch(GEO_BOX, M.concrete),
  board: batch(GEO_BOX, M.board),
  white: batch(GEO_BOX, M.white),
  roof: batch(GEO_BOX, M.roof),
  wood: batch(GEO_BOX, M.wood),
  dark: batch(GEO_BOX, M.dark),
  glass: batch(GEO_BOX, M.glass, { cast: false, receive: false, order: 5 }),
};

// окно времени детали внутри фазы: f задаёт сдвиг волны, dur долю фазы на одну деталь
function win(t, f, dur) {
  const span = t[1] - t[0];
  const s = t[0] + span * (1 - dur) * clamp01(f);
  return [s, s + span * dur];
}
// волна сборки идёт вдоль дома слева направо и немного от задней стены к фасаду
const sweep = (p) => clamp01(((p.x - X0) / L) * 0.75 + ((p.z - Z0) / D) * 0.25);

const _bx = new V3(), _mt = new THREE.Matrix4();
// профиль от точки A к точке B; hint задаёт, куда смотрит стенка профиля
function member(b, A, Bp, flange, depth, hint, tw) {
  const dir = Bp.clone().sub(A);
  const len = dir.length();
  if (len < 0.02) return;
  dir.normalize();
  const z = hint.clone().addScaledVector(dir, -hint.dot(dir));
  if (z.lengthSq() < 1e-6) z.set(1, 0, 0).addScaledVector(dir, -dir.x);
  z.normalize();
  _bx.crossVectors(dir, z);
  const q = new THREE.Quaternion().setFromRotationMatrix(_mt.makeBasis(_bx, dir, z));
  b.items.push({ c: A.clone().add(Bp).multiplyScalar(0.5), q, s: new V3(flange, len, depth), g: 1, slide: null, t0: tw[0], t1: tw[1], k: -1 });
}
const Q0 = new THREE.Quaternion();
// коробка по осям мира; g ось роста (0 x, 1 y, 2 z), slide сдвиг в начале движения
function box(b, cx, cy, cz, sx, sy, sz, g, tw, slide, q) {
  if (sx < 0.005 || sy < 0.005 || sz < 0.005) return;
  b.items.push({ c: new V3(cx, cy, cz), q: q || Q0, s: new V3(sx, sy, sz), g, slide: slide || null, t0: tw[0], t1: tw[1], k: -1 });
}

/* ---------- стены: общая разметка ---------- */
// стена задаётся отрезком a→b в плане; наружная нормаль = направление × вверх
function wallAxes(w) {
  const u = new V3(w.b[0] - w.a[0], 0, w.b[1] - w.a[1]);
  const len = u.length();
  u.normalize();
  const n = new V3().crossVectors(u, UP);
  const P = (uu, vv, off = 0) => new V3(w.a[0] + u.x * uu + n.x * off, w.y0 + vv, w.a[1] + u.z * uu + n.z * off);
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, UP, n));
  return { u, n, len, P, q };
}
const inOp = (ops, uu, vv) => ops.find((o) => uu > o.u0 + 0.01 && uu < o.u1 - 0.01 && (vv === undefined || (vv > o.v0 && vv < o.v1)));

// каркас стены: направляющие, стойки с шагом, перемычки над проёмами, ригель на середине высоты, связи
function wallFrame(w, t, braces = []) {
  const { n, len, P, q } = wallAxes(w);
  const h = w.h, ops = w.ops || [];
  const SD = 0.09, SF = 0.042;
  const f = (uu) => sweep(P(uu, 0));
  // нижняя направляющая рвётся в дверных проёмах
  let cuts = ops.filter((o) => o.v0 <= 0.01).sort((a, b2) => a.u0 - b2.u0), u0 = 0;
  for (const o of cuts) {
    member(B.steel, P(u0, 0.021), P(o.u0, 0.021), SF, SD + 0.004, n, win(t, f(u0) * 0.5, 0.3));
    u0 = o.u1;
  }
  member(B.steel, P(u0, 0.021), P(len, 0.021), SF, SD + 0.004, n, win(t, f(u0) * 0.5, 0.3));
  // стойки
  const us = [];
  for (let uu = 0.022; uu < len - 0.3; uu += STUD) us.push(uu);
  us.push(len - 0.022);
  for (const uu of us) {
    const tw = win(t, 0.12 + f(uu) * 0.6, 0.3);
    const o = inOp(ops, uu);
    if (!o) member(B.steel, P(uu, 0.04), P(uu, h - 0.04), SF, SD, n, tw);
    else {
      if (o.v0 > 0.2) member(B.steel, P(uu, 0.04), P(uu, o.v0 - 0.02), SF, SD, n, tw);
      if (h - o.v1 > 0.2) member(B.steel, P(uu, o.v1 + 0.02), P(uu, h - 0.04), SF, SD, n, win(t, 0.3 + f(uu) * 0.6, 0.3));
    }
  }
  // обрамление проёмов
  for (const o of ops) {
    const tw = win(t, 0.12 + f(o.u0) * 0.6, 0.3), tw2 = win(t, 0.3 + f(o.u0) * 0.6, 0.3);
    member(B.steel, P(o.u0 - 0.03, 0.04), P(o.u0 - 0.03, h - 0.04), SF, SD, n, tw);
    member(B.steel, P(o.u1 + 0.03, 0.04), P(o.u1 + 0.03, h - 0.04), SF, SD, n, tw);
    member(B.steel, P(o.u0, o.v1 + 0.021), P(o.u1, o.v1 + 0.021), SF, SD + 0.004, n, tw2);
    member(B.steel, P(o.u0, o.v1 + 0.19), P(o.u1, o.v1 + 0.19), SF, SD + 0.004, n, tw2);
    if (o.v0 > 0.2) member(B.steel, P(o.u0, o.v0 - 0.021), P(o.u1, o.v0 - 0.021), SF, SD + 0.004, n, tw2);
  }
  // ригель между стойками
  for (let i = 0; i < us.length - 1; i++) {
    const a = us[i], b2 = us[i + 1], mid = (a + b2) / 2;
    if (inOp(ops, mid, h / 2) || inOp(ops, a + 0.05, h / 2) || inOp(ops, b2 - 0.05, h / 2)) continue;
    member(B.steel, P(a + 0.02, h / 2), P(b2 - 0.02, h / 2), SF * 0.8, SD * 0.9, n, win(t, 0.35 + f(mid) * 0.6, 0.25));
  }
  // верхняя направляющая
  member(B.steel, P(0, h - 0.021), P(len, h - 0.021), SF, SD + 0.004, n, win(t, 0.45, 0.55));
  // крестовые связи из полосы по наружной грани
  for (const [ua, ub] of braces) {
    const tw = win(t, 0.5 + f(ua) * 0.4, 0.3);
    for (const [va, vb] of [[0.05, h - 0.05], [h - 0.05, 0.05]]) {
      member(B.strap, P(ua, va, SD / 2 + 0.004), P(ub, vb, SD / 2 + 0.004), 0.05, 0.005, n, tw);
    }
    // косынки в узлах связей
    for (const uu of [ua + 0.07, ub - 0.07]) for (const vv of [0.12, h - 0.12]) {
      const c = P(uu, vv, SD / 2 + 0.009);
      box(B.strap, c.x, c.y, c.z, 0.16, 0.18, 0.006, 1, tw, null, q);
    }
  }
}

// ферма с параллельными поясами вдоль x
function truss(xa, xb, z, yb, tw) {
  const dp = FT, cw = 0.05, ch = 0.045;
  const yB = yb + ch / 2, yT = yb + dp - ch / 2;
  member(B.steel, new V3(xa, yB, z), new V3(xb, yB, z), cw, ch, UP, tw);
  member(B.steel, new V3(xa, yT, z), new V3(xb, yT, z), cw, ch, UP, [tw[0] + (tw[1] - tw[0]) * 0.2, tw[1]]);
  const n = Math.max(2, Math.round((xb - xa) / 0.45 / 2) * 2), st = (xb - xa) / n;
  const hint = new V3(0, 0, 1), tw2 = [tw[0] + (tw[1] - tw[0]) * 0.35, tw[1]];
  for (let i = 0; i < n; i++) {
    const xA = xa + i * st, xB = xA + st, up = i % 2 === 0;
    member(B.steel, new V3(xA, up ? yB : yT, z), new V3(xB, up ? yT : yB, z), 0.028, 0.03, hint, tw2);
  }
  member(B.steel, new V3(xa + 0.02, yB, z), new V3(xa + 0.02, yT, z), 0.03, 0.04, hint, tw2);
  member(B.steel, new V3(xb - 0.02, yB, z), new V3(xb - 0.02, yT, z), 0.03, 0.04, hint, tw2);
  // опорные пластины на концах фермы
  for (const x of [xa + 0.07, xb - 0.07]) box(B.strap, x, yb + dp / 2, z + cw / 2 + 0.004, 0.14, dp - 0.01, 0.006, 1, tw2);
}
function trussLevel(yb, t) {
  const xs = [X0, ...PX, X1];
  for (let b = 0; b < 3; b++) {
    for (let z = Z0; z <= Z1 + 0.001; z += STUD) {
      const f = clamp01((b / 3) * 0.7 + ((z - Z0) / D) * 0.3);
      truss(xs[b] + 0.05, xs[b + 1] - 0.05, z, yb, win(t, f, 0.35));
    }
  }
  // обвязка по торцам
  const hint = new V3(1, 0, 0);
  for (const x of [X0, X1]) for (const y of [yb + 0.022, yb + FT - 0.022]) {
    member(B.steel, new V3(x, y, Z0), new V3(x, y, Z1), 0.045, 0.094, hint, win(t, x < 0 ? 0 : 0.6, 0.4));
  }
}

/* ---------- обшивка ---------- */
// плиты по стене: режутся по модулю и по проёмам; cut(u, v) говорит, какие плиты сняты в разрезе
function skinWall(b, w, o) {
  const { n, len, P, q } = wallAxes(w);
  const ops = w.ops || [], ext = o.ext || 0, gap = o.gap || 0, mod = o.mod || 1.2;
  const set = new Set([-ext, len + ext]);
  for (let uu = mod; uu < len - 0.05; uu += mod) set.add(+uu.toFixed(3));
  for (const op of ops) { set.add(op.u0); set.add(op.u1); }
  const us = [...set].sort((a, c) => a - c);
  const vbreaks = [0, ...(o.vb || []), w.h];
  for (let i = 0; i < us.length - 1; i++) {
    const ua = us[i], ub = us[i + 1];
    if (ub - ua < 0.02) continue;
    const um = (ua + ub) / 2;
    for (let j = 0; j < vbreaks.length - 1; j++) {
      // вертикальные куски полосы за вычетом проёмов
      let segs = [[vbreaks[j], vbreaks[j + 1]]];
      for (const op of ops) {
        if (!(op.u0 < ub - 0.01 && op.u1 > ua + 0.01)) continue;
        const nx = [];
        for (const [a, c] of segs) {
          if (op.v1 <= a || op.v0 >= c) { nx.push([a, c]); continue; }
          if (op.v0 > a) nx.push([a, op.v0]);
          if (op.v1 < c) nx.push([op.v1, c]);
        }
        segs = nx;
      }
      for (const [va, vb] of segs) {
        if (vb - va < 0.02) continue;
        const vm = (va + vb) / 2;
        if (o.cut && o.cut(um, vm, P(um, vm))) continue;
        const c = P(um, vm, o.off);
        const f = o.f ? o.f(c) : sweep(c);
        box(b, c.x, c.y, c.z, ub - ua - gap, vb - va - gap, o.th, 1, win(o.t, f, o.dur || 0.35), n.clone().multiplyScalar(0.35), q);
      }
    }
  }
}
// плиты по горизонтали (перекрытие, кровля)
function skinDeck(b, x0, x1, z0, z1, y, th, o) {
  const mx = o.mx || 1.2, mz = o.mz || 1.2, gap = o.gap || 0;
  const cells = (a, c, org, m) => {
    const out = [a];
    for (let v = org + m; v < c - 0.3; v += m) if (v > a + 0.3) out.push(v);
    out.push(c);
    return out;
  };
  const xs = cells(x0, x1, X0, mx), zs = cells(z0, z1, Z0, mz);
  for (let i = 0; i < xs.length - 1; i++) {
    for (let j = 0; j < zs.length - 1; j++) {
      const xa = xs[i], xb = xs[i + 1], za = zs[j], zb = zs[j + 1], xm = (xa + xb) / 2, zm = (za + zb) / 2;
      if (o.cut && o.cut(xm, zm)) continue;
      const f = clamp01(((xm - X0) / L) * 0.7 + ((zm - Z0) / D) * 0.3);
      box(b, xm, y + th / 2, zm, xb - xa - gap, th, zb - za - gap, o.g === undefined ? 0 : o.g, win(o.t, f, o.dur || 0.35), new V3(0, 0.3, 0));
    }
  }
}

/* ---------- сборка дома ---------- */
function bayOps(h, zFront) {
  // по одному большому проёму на пролёт
  const xs = [X0, ...PX, X1], out = [];
  for (let i = 0; i < 3; i++) out.push({ u0: xs[i] - X0 + 0.48, u1: xs[i + 1] - X0 - 0.48, v0: 0, v1: h });
  return out;
}
const BACK_OPS = [1.5, 5.7, 9.9].map((u) => ({ u0: u, u1: u + 1.2, v0: 1.0, v1: 2.2 }));
const W = {
  front1: { a: [X0, ZF1], b: [X1, ZF1], y0: 0, h: H1, ops: bayOps(2.55) },
  front2: { a: [X0, ZF2], b: [X1, ZF2], y0: Y2, h: H2, ops: bayOps(2.55) },
  back1: { a: [X1, Z0], b: [X0, Z0], y0: 0, h: H1, ops: BACK_OPS },
  back2: { a: [X1, Z0], b: [X0, Z0], y0: Y2, h: H2, ops: BACK_OPS },
  east1: { a: [X1, Z1], b: [X1, Z0], y0: 0, h: H1, ops: [] },
  east2: { a: [X1, Z1], b: [X1, Z0], y0: Y2, h: H2, ops: [{ u0: 6.0, u1: 6.6, v0: 0.6, v1: 2.5 }] },
  west1: { a: [X0, Z0], b: [X0, Z1], y0: 0, h: H1, ops: [] },
  west2: { a: [X0, Z0], b: [X0, Z1], y0: Y2, h: H2, ops: [] },
};
const door = [{ u0: 2.4, u1: 3.3, v0: 0, v1: 2.1 }];
const PW = [];
for (const x of PX) {
  PW.push({ a: [x, ZF1], b: [x, Z0], y0: 0, h: H1, ops: door, lvl: 1 });
  PW.push({ a: [x, ZF2], b: [x, Z0], y0: Y2, h: H2, ops: door, lvl: 2 });
}

// дом без разреза: все плиты на месте
const no = () => false;
const CUT = { eastBoard: no, eastFinish: no, roofBoard: no, roofFinish: no, floorBoard: no, floorWood: no };

function build() {
  // фундаментная плита
  box(B.concrete, 0, -0.15, 0, L + 0.5, 0.3, D + 0.5, 1, T.slab);

  // каркас первого этажа, перекрытие, второй этаж, кровля
  wallFrame(W.front1, T.walls1);
  wallFrame(W.back1, T.walls1, [[0.022, 1.2], [L - 1.2, L - 0.022]]);
  wallFrame(W.east1, T.walls1, [[0.6, 2.4], [4.8, 6.6]]);
  wallFrame(W.west1, T.walls1, [[0.6, 2.4], [4.8, 6.6]]);
  for (const w of PW) if (w.lvl === 1) wallFrame(w, T.walls1, [[0.6, 1.8]]);
  trussLevel(H1, T.floor);
  wallFrame(W.front2, T.walls2);
  wallFrame(W.back2, T.walls2, [[0.022, 1.2], [L - 1.2, L - 0.022]]);
  wallFrame(W.east2, T.walls2, [[1.8, 3.6], [4.2, 6.0]]);
  wallFrame(W.west2, T.walls2, [[1.8, 3.6], [4.2, 6.0]]);
  for (const w of PW) if (w.lvl === 2) wallFrame(w, T.walls2, [[0.6, 1.8]]);
  trussLevel(YR, T.roofTr);

  // наружные плиты и отделка: торцы и задняя стена на всю высоту дома
  const TOP = YT + 0.07;
  const full = (w1, w2) => ({ a: w1.a, b: w1.b, y0: 0, h: TOP, ops: [...w1.ops, ...w2.ops.map((o) => ({ ...o, v0: o.v0 + Y2, v1: o.v1 + Y2 }))] });
  const tall = { east: full(W.east1, W.east2), west: full(W.west1, W.west2), back: full(W.back1, W.back2) };
  const vb = [H1 + 0.2, YR - 0.02];
  for (const k of ['east', 'west', 'back']) {
    const isE = k === 'east';
    skinWall(B.board, tall[k], { off: 0.053, th: 0.012, gap: 0.012, ext: 0.05, vb, t: T.sheath, cut: isE ? CUT.eastBoard : null });
    skinWall(B.white, tall[k], { off: 0.076, th: 0.03, gap: 0, ext: 0.09, vb, t: T.finish, cut: isE ? CUT.eastFinish : null });
  }
  // фасадные стены в глубине: плиты и отделка вокруг проёмов
  for (const w of [W.front1, W.front2]) {
    skinWall(B.board, w, { off: 0.053, th: 0.012, gap: 0.012, t: T.sheath });
    skinWall(B.white, w, { off: 0.076, th: 0.03, gap: 0, t: T.finish });
  }
  // пояса по фасаду: торец перекрытия и торец кровли
  const bands = [
    { a: [X0, Z1], b: [X1, Z1], y0: H1 - 0.02, h: FT + 0.08, cb: 4.5, cf: 3.3 },
    { a: [X0, Z1], b: [X1, Z1], y0: YR - 0.02, h: TOP - YR + 0.02, cb: 2.1, cf: 0.9 },
  ];
  for (const bd of bands) {
    skinWall(B.board, bd, { off: 0.03, th: 0.012, gap: 0.012, t: T.sheath, cut: null });
    skinWall(B.white, bd, { off: 0.052, th: 0.03, gap: 0, ext: 0.09, t: T.finish, cut: null });
  }
  // внутренняя обшивка: задняя стена и поперечные стены со стороны разреза
  skinWall(B.white, { a: W.back1.a, b: W.back1.b, y0: 0, h: H1, ops: W.back1.ops }, { off: -0.053, th: 0.012, gap: 0, t: T.finish });
  skinWall(B.white, { a: W.back2.a, b: W.back2.b, y0: Y2, h: H2, ops: W.back2.ops }, { off: -0.053, th: 0.012, gap: 0, t: T.finish });
  for (const w of PW) skinWall(B.white, w, { off: 0.053, th: 0.012, gap: 0, t: T.finish });

  // перекрытие: настил и дерево
  skinDeck(B.board, X0, X1, Z0, Z1, Y2, 0.022, { gap: 0.012, t: T.deck, cut: CUT.floorBoard });
  skinDeck(B.wood, X0 + 0.06, X1 - 0.06, Z0 + 0.06, Z1, Y2 + 0.022, 0.02, { mx: 1.2, mz: 0.2, gap: 0.006, t: T.wood, cut: CUT.floorWood, dur: 0.3 });
  // пол первого этажа
  skinDeck(B.wood, X0 + 0.06, X1 - 0.06, Z0 + 0.06, Z1 + 0.2, 0, 0.02, { mx: 1.2, mz: 0.2, gap: 0.006, t: T.wood, dur: 0.3 });

  // кровля: настил и покрытие
  skinDeck(B.board, X0, X1, Z0, Z1, YT, 0.022, { gap: 0.012, t: [T.roof[0], T.roof[0] + 0.07], cut: CUT.roofBoard });
  skinDeck(B.roof, X0 - 0.09, X1 + 0.09, Z0 - 0.09, Z1 + 0.07, YT + 0.022, 0.05, { t: [T.roof[0] + 0.04, T.roof[1]], cut: CUT.roofFinish });

  // остекление: рамы и стекло в фасадных проёмах
  for (const w of [W.front1, W.front2]) {
    for (const o of w.ops) {
      const z = w.a[1], xa = X0 + o.u0, xb = X0 + o.u1, y0 = w.y0, y1 = w.y0 + o.v1, xm = (xa + xb) / 2;
      const tw = win(T.glazing, clamp01((xm - X0) / L * 0.7 + (w.y0 > 1 ? 0.3 : 0)), 0.4);
      const fw = 0.05, fd = 0.09;
      for (const x of [xa + fw / 2, xm, xb - fw / 2]) box(B.dark, x, (y0 + y1) / 2, z, fw, y1 - y0, fd, 1, tw);
      box(B.dark, xm, y1 - fw / 2, z, xb - xa, fw, fd, 0, tw);
      box(B.dark, xm, y0 + 0.02, z, xb - xa, 0.04, fd, 0, tw);
      box(B.glass, xm, (y0 + y1) / 2, z, xb - xa - 0.04, y1 - y0 - 0.04, 0.02, 1, [tw[0] + 0.01, tw[1] + 0.01]);
    }
  }
  // окна задней стены и торца: рама по контуру проёма и стекло
  for (const w of [W.back1, W.back2, W.east2]) {
    const { P, q } = wallAxes(w);
    for (const o of w.ops) {
      const um = (o.u0 + o.u1) / 2, vm = (o.v0 + o.v1) / 2, lu = o.u1 - o.u0, lv = o.v1 - o.v0, fw = 0.05;
      const tw = win(T.glazing, 0.6, 0.4);
      for (const uu of [o.u0 + fw / 2, o.u1 - fw / 2]) { const c = P(uu, vm, 0.03); box(B.dark, c.x, c.y, c.z, fw, lv, 0.08, 1, tw, null, q); }
      for (const vv of [o.v0 + fw / 2, o.v1 - fw / 2]) { const c = P(um, vv, 0.03); box(B.dark, c.x, c.y, c.z, lu, fw, 0.08, 0, tw, null, q); }
      const c = P(um, vm, 0.03);
      box(B.glass, c.x, c.y, c.z, lu - fw, lv - fw, 0.02, 1, tw, null, q);
    }
  }

  // балкон: рейки из дерева на левом пролёте, стеклянное ограждение на остальных
  for (let x = X0 + 0.15; x < PX[0] - 0.05; x += 0.2) {
    box(B.wood, x, (Y2 + YR) / 2, Z1 - 0.06, 0.045, YR - Y2 - 0.04, 0.07, 1, win(T.rail, (x - X0) / 4.2, 0.5));
  }
  box(B.glass, (PX[0] + X1) / 2 - 0.05, Y2 + 0.55, Z1 - 0.05, X1 - PX[0] - 0.2, 1.0, 0.02, 0, [T.rail[0], T.rail[1]]);
  box(B.dark, (PX[0] + X1) / 2 - 0.05, Y2 + 0.06, Z1 - 0.05, X1 - PX[0] - 0.2, 0.04, 0.04, 0, [T.rail[0], T.rail[1]]);
}

/* ---------- сцена ---------- */
const stage = document.getElementById('xr');
const cvHouse = document.getElementById('xr-house');
const cvFrame = document.getElementById('xr-frame');
const ring = document.getElementById('xr-ring');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const BG = 0xf4f4f4;

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
} catch (e) {
  document.documentElement.classList.add('no-gl');
}
if (renderer) start();

function start() {
  renderer.setClearColor(BG, 1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(BG, 60, 120);
  {
    const es = new THREE.Scene();
    const mk = (c) => new THREE.MeshBasicMaterial({ color: new THREE.Color(c[0], c[1], c[2]), side: THREE.BackSide });
    es.add(new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), [mk([0.8, 0.82, 0.86]), mk([0.6, 0.62, 0.66]), mk([2.2, 2.2, 2.2]), mk([0.3, 0.3, 0.31]), mk([0.95, 0.95, 0.95]), mk([0.5, 0.52, 0.56])]));
    const pm = new THREE.PMREMGenerator(renderer);
    scene.environment = pm.fromScene(es, 0.03).texture;
    pm.dispose();
  }
  scene.add(new THREE.HemisphereLight(0xffffff, 0xcfccc6, 0.85));
  const sun = new THREE.DirectionalLight(0xfff4e6, 2.0);
  sun.position.set(9, 15, 10);
  sun.target.position.set(0, 2.5, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 11, bottom: -10, near: 1, far: 50 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(300, 300), new THREE.ShadowMaterial({ opacity: 0.3 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.3;
  ground.receiveShadow = true;
  scene.add(ground);
  const grid = new THREE.GridHelper(144, 120, 0xdcdcdc, 0xe2e2e2);
  grid.position.y = -0.299;
  scene.add(grid);

  // дом собран целиком: каждая деталь сразу в конечном положении
  build();
  const _m = new THREE.Matrix4();
  for (const b of batches) {
    if (!b.items.length) continue;
    const im = new THREE.InstancedMesh(b.geo, b.mat, b.items.length);
    b.items.forEach((it, i) => im.setMatrixAt(i, _m.compose(it.c, it.q, it.s)));
    im.castShadow = b.cast;
    im.receiveShadow = b.receive;
    im.frustumCulled = false;
    im.renderOrder = b.order;
    b.mesh = im;
    scene.add(im);
  }
  const FRAME_ONLY = new Set([B.steel, B.strap, B.concrete]);

  const camera = new THREE.PerspectiveCamera(24, 1, 1, 400);
  const target = new V3(0, 3.1, 0);
  const DEG = Math.PI / 180;
  let vw = 1, vh = 1, R = 120;
  const lens = { x: 0, y: 0, tx: 0, ty: 0 };
  const cxA = cvHouse.getContext('2d'), cxB = cvFrame.getContext('2d');

  function fitDist(az, el, fw, fh) {
    const tv = Math.tan((camera.fov * Math.PI) / 360);
    const f = new V3(-Math.sin(az) * Math.cos(el), -Math.sin(el), -Math.cos(az) * Math.cos(el));
    const r = new V3().crossVectors(f, UP).normalize(), u = new V3().crossVectors(r, f), c = new V3();
    let d = 0;
    for (const x of [X0 - 0.3, X1 + 0.3]) for (const y of [-0.3, YT + 0.1]) for (const z of [Z0 - 0.3, Z1 + 0.3]) {
      c.set(x, y, z).sub(target);
      const zf = c.dot(f);
      d = Math.max(d, Math.abs(c.dot(r)) / (tv * camera.aspect * fw) - zf, Math.abs(c.dot(u)) / (tv * fh) - zf);
    }
    return d;
  }

  // оба слоя рисуются один раз на размер: готовый дом и голый каркас с той же камеры
  function paint() {
    vw = stage.clientWidth; vh = stage.clientHeight;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(vw, vh, false);
    camera.aspect = vw / vh;
    const narrow = vw < 700;
    const az = (narrow ? 40 : 30) * DEG, el = 21 * DEG;
    const dist = fitDist(az, el, narrow ? 0.94 : 0.8, 0.84);
    scene.fog.near = dist + 16; scene.fog.far = dist + 80;
    camera.position.set(target.x + dist * Math.sin(az) * Math.cos(el), target.y + dist * Math.sin(el), target.z + dist * Math.cos(az) * Math.cos(el));
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    for (const [cv, cx, frameOnly] of [[cvHouse, cxA, false], [cvFrame, cxB, true]]) {
      for (const b of batches) if (b.mesh) b.mesh.visible = !frameOnly || FRAME_ONLY.has(b);
      renderer.render(scene, camera);
      cv.width = renderer.domElement.width; cv.height = renderer.domElement.height;
      cx.drawImage(renderer.domElement, 0, 0);
    }
    R = Math.round(Math.max(84, Math.min(vw * 0.13, 180)));
    ring.style.width = ring.style.height = 2 * R + 'px';
    lens.tx = lens.x = vw * 0.5; lens.ty = lens.y = vh * 0.5;
    apply();
  }
  function apply() {
    cvFrame.style.clipPath = 'circle(' + R + 'px at ' + lens.x.toFixed(1) + 'px ' + lens.y.toFixed(1) + 'px)';
    ring.style.transform = 'translate3d(' + (lens.x - R).toFixed(1) + 'px,' + (lens.y - R).toFixed(1) + 'px,0)';
  }

  // пока посетитель не трогает сцену, окно само медленно идёт вдоль фасада
  let raf = 0, auto = !reduce, t0 = performance.now(), idle = 0, seen = false;
  function tick(now) {
    raf = 0;
    if (auto && seen) {
      const t = (now - t0) / 1000;
      lens.tx = vw * (0.5 + 0.26 * Math.sin(t * 0.55));
      lens.ty = vh * (0.5 + 0.1 * Math.sin(t * 1.1));
    }
    lens.x += (lens.tx - lens.x) * 0.18; lens.y += (lens.ty - lens.y) * 0.18;
    if (Math.abs(lens.tx - lens.x) < 0.2 && Math.abs(lens.ty - lens.y) < 0.2) { lens.x = lens.tx; lens.y = lens.ty; }
    apply();
    if ((auto && seen) || lens.x !== lens.tx || lens.y !== lens.ty) raf = requestAnimationFrame(tick);
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(tick); };
  function point(e) {
    const r = stage.getBoundingClientRect();
    lens.tx = Math.max(0, Math.min(vw, e.clientX - r.left));
    lens.ty = Math.max(0, Math.min(vh, e.clientY - r.top));
    auto = false;
    clearTimeout(idle);
    if (!reduce) idle = setTimeout(() => {
      // продолжить с того места, где окно оставили
      const k = Math.max(-1, Math.min(1, (lens.tx / vw - 0.5) / 0.26));
      t0 = performance.now() - (Math.asin(k) / 0.55) * 1000;
      auto = true; kick();
    }, 4000);
    kick();
  }
  stage.addEventListener('pointermove', point);
  stage.addEventListener('pointerdown', point);

  paint();
  let lastW = innerWidth;
  addEventListener('resize', () => { if (innerWidth === lastW) return; lastW = innerWidth; paint(); });
  new IntersectionObserver((es) => { seen = es[0].isIntersecting; if (seen) kick(); }, { threshold: 0.2 }).observe(stage);

  // для проверочных скриптов
  window.__xr = {
    lens: () => ({ x: lens.x, y: lens.y, R, auto }),
    set: (x, y) => { auto = false; clearTimeout(idle); lens.tx = lens.x = x; lens.ty = lens.y = y; apply(); },
  };
}
