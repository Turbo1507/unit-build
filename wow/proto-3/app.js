// Сцена из готовых кадров: прокрутка выбирает кадр, соседние кадры смешиваются.
// Сжатые кадры качаются все, а распакованными держим только окно вокруг текущего, иначе браузер распаковывает картинку на каждом показе
const root = document.getElementById('wow');
const pin = root.querySelector('.wow-pin');
const canvas = document.getElementById('wow-canvas');
const ctx = canvas.getContext('2d', { alpha: false });
const stageEls = [...document.querySelectorAll('#wow-stages li')];
const labelEls = [...document.querySelectorAll('#wow-labels .lbl')];
const LABEL_OFF = 0.92;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const STAGE_START = [0, 0.12, 0.47, 0.8];
const AHEAD = 24, KEEP = 32;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

let data, set, kind = '', blobs = [], bmp = [], pending = new Set();
let vw = 1, vh = 1, cur = 0, goal = 0, raf = 0, shown = -1, centre = 0;

fetch('frames/frames.json?v=4').then((r) => r.json()).then((d) => { data = d; resize(); });

const pickSet = () => (vw / vh < 0.9 && data.mob ? 'mob' : 'desk');

function load(k) {
  bmp.forEach((b) => b && b.close && b.close());
  kind = k; set = data[k];
  blobs = new Array(set.n).fill(null); bmp = new Array(set.n).fill(null); pending = new Set();
  const order = [], seen = new Set();
  for (const step of [16, 8, 4, 2, 1]) for (let i = 0; i < set.n; i += step) if (!seen.has(i)) { seen.add(i); order.push(i); }
  if (!seen.has(set.n - 1)) order.unshift(set.n - 1);
  if (set.have) { const h = new Set(set.have); for (let i = order.length - 1; i >= 0; i--) if (!h.has(order[i])) order.splice(i, 1); for (const i of set.have) if (!seen.has(i)) order.push(i); }
  if (reduce) order.splice(0, order.length, set.n - 1);
  let at = 0, live = 0;
  const next = () => {
    while (live < 6 && at < order.length) {
      const i = order[at++]; live++;
      fetch(`frames/${k}/f${String(i).padStart(3, '0')}.webp?v=${data.v || 1}`).then((r) => r.blob())
        .then((b) => { if (kind === k) { blobs[i] = b; pump(); } })
        .catch(() => {}).finally(() => { live--; next(); });
    }
  };
  next();
}

// распаковка по близости к текущему кадру, лишнее освобождаем
function pump() {
  if (!set) return;
  for (let i = 0; i < set.n; i++) if (bmp[i] && Math.abs(i - centre) > KEEP) { bmp[i].close(); bmp[i] = null; }
  const want = [];
  for (let d = 0; d <= AHEAD; d++) for (const i of d ? [centre + d, centre - d] : [centre]) if (i >= 0 && i < set.n && blobs[i] && !bmp[i] && !pending.has(i)) want.push(i);
  // плюс редкие опорные кадры по всей длине, чтобы при быстрой прокрутке было что показать
  for (let i = 0; i < set.n; i += 8) if (blobs[i] && !bmp[i] && !pending.has(i)) want.push(i);
  for (const i of want.slice(0, 6 - pending.size)) {
    pending.add(i);
    const k = kind;
    createImageBitmap(blobs[i]).then((b) => {
      pending.delete(i);
      if (kind !== k) { b.close(); return; }
      bmp[i] = b; shown = -1; request(); pump();
    }).catch(() => pending.delete(i));
  }
}

function nearest(i, dir) {
  for (let d = 0; d < set.n; d++) {
    const a = i - d * dir;
    if (a >= 0 && a < set.n && bmp[a]) return a;
  }
  return -1;
}

// cover в координатах холста, фокус держит дом в кадре на любой пропорции
function cover(cw, ch) {
  const s = Math.max(cw / set.w, ch / set.h);
  const w = set.w * s, h = set.h * s;
  const x = Math.min(0, Math.max(cw - w, cw / 2 - set.focus[0] * w));
  const y = Math.min(0, Math.max(ch - h, ch / 2 - set.focus[1] * h));
  return { x, y, w, h };
}

function resize() {
  if (!data) return;
  vw = pin.clientWidth; vh = pin.clientHeight;
  const k = pickSet();
  if (k !== kind) load(k);
  // холст не больше самого кадра: крупнее только тратит заливку
  const s = Math.min(Math.max(set.w / vw, set.h / vh), Math.min(devicePixelRatio || 1, 2));
  canvas.width = Math.round(vw * s); canvas.height = Math.round(vh * s);
  ctx.imageSmoothingQuality = 'high';
  shown = -1; goal = readScroll(); cur = goal; request();
}

function draw(p) {
  const f = p * (set.n - 1);
  const i0 = Math.floor(f);
  const c = Math.round(f);
  if (c !== centre) { centre = c; pump(); }
  const a = nearest(i0, 1), b = nearest(Math.min(i0 + 1, set.n - 1), -1);
  if (a < 0 && b < 0) return false;
  const r = cover(canvas.width, canvas.height);
  ctx.globalAlpha = 1;
  ctx.drawImage(bmp[a >= 0 ? a : b], r.x, r.y, r.w, r.h);
  if (a >= 0 && b >= 0 && b !== a) {
    const t = clamp01((f - a) / (b - a));
    if (t > 0.02) { ctx.globalAlpha = t; ctx.drawImage(bmp[b], r.x, r.y, r.w, r.h); ctx.globalAlpha = 1; }
  }
  // подписи по тем же координатам кадра, пока разрез открыт
  const j = Math.min(set.n - 1, Math.round(f));
  for (const el of labelEls) {
    const L = set.labels && set.labels[el.dataset.k];
    const on = !!L && p >= data.at[el.dataset.k] && p < LABEL_OFF;
    if (on) {
      const x = (r.x + L[j][0] * r.w) / canvas.width * vw, y = (r.y + L[j][1] * r.h) / canvas.height * vh;
      el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
      el.classList.toggle('on', x > 16 && x < vw - 140 && y > 72 && y < vh - 16);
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
  cur += (goal - cur) * 0.35;
  if (Math.abs(goal - cur) < 0.0003) cur = goal;
  if (cur !== shown) { draw(cur); shown = cur; stages(cur); }
  if (cur !== goal) request();
}

if (!reduce) addEventListener('scroll', () => { goal = readScroll(); request(); }, { passive: true });
let lastW = innerWidth;
addEventListener('resize', () => {
  // высота сцены зависит от --vh, а она меняется только вместе с шириной
  if (innerWidth === lastW && pin.clientHeight === vh) return;
  lastW = innerWidth; resize();
});

window.__wow = {
  progress: () => cur, kind: () => kind, total: () => (set ? (set.have ? set.have.length : set.n) : 0),
  loaded: () => blobs.filter(Boolean).length,
  decoded: () => bmp.filter(Boolean).length,
  bench: async (n = 120) => {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) { draw(i / (n - 1)); await new Promise((r) => requestAnimationFrame(r)); }
    return (performance.now() - t0) / n;
  },
};
