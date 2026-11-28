// Сцена из готовых кадров: прокрутка выбирает кадр, соседние кадры плавно смешиваются
const root = document.getElementById('wow');
const pin = root.querySelector('.wow-pin');
const canvas = document.getElementById('wow-canvas');
const ctx = canvas.getContext('2d');
const stageEls = [...document.querySelectorAll('#wow-stages li')];
const labelEls = [...document.querySelectorAll('#wow-labels .lbl')];
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const STAGE_START = [0, 0.12, 0.47, 0.8];
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

let data, set, frames = [], vw = 1, vh = 1, dpr = 1, cur = 0, goal = 0, raf = 0, shown = -1, kind = '';

fetch('frames/frames.json').then((r) => r.json()).then((d) => { data = d; resize(); });

function pickSet() {
  // узкий экран берёт вертикальную серию, широкий горизонтальную
  return vw / vh < 0.9 && data.mob ? 'mob' : 'desk';
}

function load(k) {
  kind = k; set = data[k];
  frames = new Array(set.n).fill(null);
  const order = [];
  const seen = new Set();
  for (const step of [16, 8, 4, 2, 1]) for (let i = 0; i < set.n; i += step) if (!seen.has(i)) { seen.add(i); order.push(i); }
  if (!seen.has(set.n - 1)) order.unshift(set.n - 1);
  if (reduce) order.splice(0, order.length, set.n - 1);
  let at = 0, live = 0;
  const next = () => {
    while (live < 6 && at < order.length) {
      const i = order[at++]; live++;
      const im = new Image();
      im.decoding = 'async';
      im.src = `frames/${k}/f${String(i).padStart(3, '0')}.webp`;
      im.decode().then(() => { if (kind === k) { frames[i] = im; shown = -1; request(); } }).catch(() => {}).finally(() => { live--; next(); });
    }
  };
  next();
}

function nearest(i, dir) {
  for (let d = 0; d < frames.length; d++) {
    const a = i - d * dir;
    if (a >= 0 && a < frames.length && frames[a]) return a;
  }
  return -1;
}

// кадр вписывается как cover, фокус держит дом в кадре на любой пропорции
function cover(iw, ih) {
  const s = Math.max(vw / iw, vh / ih);
  const w = iw * s, h = ih * s;
  const fx = set.focus[0], fy = set.focus[1];
  const x = Math.min(0, Math.max(vw - w, vw / 2 - fx * w));
  const y = Math.min(0, Math.max(vh - h, vh / 2 - fy * h));
  return { x, y, w, h };
}

function resize() {
  if (!data) return;
  vw = pin.clientWidth; vh = pin.clientHeight;
  dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(vw * dpr); canvas.height = Math.round(vh * dpr);
  const k = pickSet();
  if (k !== kind) load(k);
  shown = -1; goal = readScroll(); cur = goal; request();
}

function draw(p) {
  const f = p * (set.n - 1);
  const i0 = Math.floor(f), t = f - i0;
  const a = nearest(i0, 1), b = nearest(Math.min(i0 + 1, set.n - 1), -1);
  if (a < 0 && b < 0) return false;
  const base = a >= 0 ? a : b;
  const r = cover(set.w, set.h);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.drawImage(frames[base], r.x, r.y, r.w, r.h);
  if (a >= 0 && b >= 0 && b !== a) {
    const span = b - a, mixT = clamp01((f - a) / span);
    if (mixT > 0.01) { ctx.globalAlpha = mixT; ctx.drawImage(frames[b], r.x, r.y, r.w, r.h); ctx.globalAlpha = 1; }
  }
  // подписи слоёв по тем же координатам кадра
  for (const el of labelEls) {
    const L = set.labels[el.dataset.k];
    const on = p >= data.at[el.dataset.k];
    if (on) {
      const j = Math.min(set.n - 1, Math.round(f));
      const x = r.x + L[j][0] * r.w, y = r.y + L[j][1] * r.h;
      const inside = x > 16 && x < vw - 16 && y > 16 && y < vh - 16;
      el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
      el.classList.toggle('on', inside);
    } else el.classList.remove('on');
  }
  return true;
}

let stageNow = -1;
function stages(p) {
  let s = 0;
  for (let i = 0; i < STAGE_START.length; i++) if (p >= STAGE_START[i]) s = i;
  if (s === stageNow) return;
  stageNow = s;
  stageEls.forEach((el, i) => { el.classList.toggle('on', i === s); el.classList.toggle('done', i < s); });
}

function readScroll() {
  if (reduce) return 1;
  const r = root.getBoundingClientRect();
  const span = r.height - vh;
  return span > 0 ? clamp01(-r.top / span) : 0;
}
function request() { if (!raf) raf = requestAnimationFrame(frame); }
function frame() {
  raf = 0;
  cur += (goal - cur) * 0.2;
  if (Math.abs(goal - cur) < 0.0004) cur = goal;
  if (cur !== shown) { if (draw(cur)) shown = cur; stages(cur); }
  if (cur !== goal) request();
}

if (!reduce) addEventListener('scroll', () => { goal = readScroll(); request(); }, { passive: true });
let lastW = innerWidth;
addEventListener('resize', () => {
  // высота сцены зависит от --vh, а она меняется только вместе с шириной
  if (innerWidth === lastW && pin.clientHeight === vh) return;
  lastW = innerWidth; resize();
});

window.__wow = { progress: () => cur, loaded: () => frames.filter(Boolean).length, total: () => frames.length, kind: () => kind };
