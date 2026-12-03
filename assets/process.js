// Сцена из готовых кадров: прокрутка выбирает кадр.
// Кадры лежат одним mp4 с коротким GOP. Файл качается кусками по GOP (Range), ближние к текущему месту первыми,
// распаковка идёт через VideoDecoder, готовыми держим только несколько GOP вокруг текущего кадра.
// Где VideoDecoder нет, тот же файл крутит обычный <video> перемоткой.
const root = document.getElementById('wow') || document.querySelector('.wow');
const pin = root.querySelector('.wow-pin');
const canvas = document.getElementById('wow-canvas');
const ctx = canvas.getContext('2d', { alpha: false });
ctx.imageSmoothingQuality = 'high';
const stageEls = [...document.querySelectorAll('#wow-stages li')];
const labelEls = [...document.querySelectorAll('#wow-labels .lbl')];
const LABEL_OFF = 2;            // выноски держим до конца блока (Босс 30.11)
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const STAGE_START = [0, 0.12, 0.47, 0.8];
// каждому этапу равная доля прокрутки: короткий по ролику «Design» не пролетает за один взмах
const STAGE_U = [0, 0.16, 0.5, 0.8, 1];  // скорость ролика на всех этапах почти одна: после «Design» не срывается вперёд
const toP = (u) => { for (let i = 0; i < 4; i++) if (u <= STAGE_U[i + 1]) return STAGE_START[i] + (u - STAGE_U[i]) / (STAGE_U[i + 1] - STAGE_U[i]) * ((STAGE_START[i + 1] || 1) - STAGE_START[i]); return 1; };
const EASE_MS = 40;            // постоянная времени догона прокрутки
// предел скорости сцены (доля блока в секунду): быстрее распаковщик не успевает, картинка рвётся;
// прокрутку страницы не трогаем (остановки scroll-snap в iOS откидывали к началу блока): ограничена только картинка
const MAX_RATE = innerWidth < 700 ? 0.25 : 0.3;
let freeUntil = 0;
// потолок распакованных кадров в памяти: больше там, где браузер говорит, что памяти много
const phone = innerWidth < 700;
// iPhone тормозит, когда распакованных кадров больше ~150 МБ: на телефоне держим меньше, ролик с GOP 12
const CACHE_BYTES = phone ? 150e6 : (navigator.deviceMemory || 0) >= 8 ? 320e6 : 200e6;
// пока зритель не у блока, ролик качается одним потоком в фоне, у блока двумя
const NET_PARALLEL = 2;
// черновой кадр показываем, только если чёткого нет ближе этого числа кадров: иначе картинка мигает мылом
const PV_GAP = 8;
// на телефоне экран плотнее 2x: холст до 3x, если кадр в файле такой плотности есть
const DPR_CAP = phone ? 3 : 2;
const forceVideo = /[?&]video\b/.test(location.search) || !('VideoDecoder' in window);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

let data, set, src = null, epoch = 0;
let vw = 1, vh = 1, cur = 0, goal = 0, raf = 0, lastT = 0, dir = 1;
let shownIdx = -1, shownP = -1, rect = null, dirty = true, shownKey = '', wipe = true;  // wipe: холст очищен, рисовать обязательно

// состояние загрузки и распаковки по GOP
let gops = [], gopBuf = [], gopNet = [], gopCtl = [], netLive = 0, noRange = false, first = true;
let decoder = null, job = -1, cache = new Map(), gopDone = [], gopKey = [], vel = 0, velT = 0, velG = 0, maxFrames = 24, crop = null, cropKey = '';
let video = null, gen = 0;
// качать начинаем, когда блок близко: до этого канал нужен первому экрану сайта
let live = false, poster = null, rangeRetry = false;

// папка с кадрами задаётся у блока: на сайте assets/process/, на прототипе свой путь
const BASE = root.dataset.base || '';
// ничего не качаем, пока не загрузилась страница и зритель не подошёл к блоку
function boot() {
  if (data !== undefined) return;
  data = null;
  fetch(BASE + 'frames/frames.json?v=17').then((r) => r.json()).then((d) => {
  for (const k of ['desk', 'mob']) {
    const s = d[k]; if (!s) continue;
    if (s.poster) s.poster = BASE + s.poster;
    for (const f of [...(s.src || []), s.prev]) if (f) f.file = BASE + f.file;
  }
  // вертикальный ролик чуть приближен: дом крупнее, пустые джунгли снизу уходят за край
  if (d.mob && !d.mob.zoom) { d.mob.zoom = 1.1; d.mob.focus = [0.5, 0.46]; }
  data = d; useSet(pickSet());
  resize(); pvStart(); net(); pump();
  });
}
// телефон стоя: свой вертикальный ролик, снятый под узкий экран; повернули телефон — меняем ролик
const pickSet = () => (data.mob && pin.clientWidth / pin.clientHeight < 0.75 ? data.mob : data.desk);
function useSet(s) {
  set = s; poster = null;
  if (s.poster) { const im = new Image(); im.decoding = 'async'; im.onload = () => { if (set === s) { poster = im; dirty = true; request(); } }; im.src = s.poster; }
}
let pageReady = document.readyState === 'complete', near = false;
// ролик начинает качаться в фоне после загрузки страницы: к блоку он уже лежит целиком, без мыла и ожидания
const wake = () => { if (!live) { live = true; boot(); } };
// режим экономии трафика: заранее не качаем, только когда зритель подошёл к блоку
const saveData = !!(navigator.connection && navigator.connection.saveData);
const later = () => { if (!saveData || near) setTimeout(wake, near ? 0 : 1200); };
if (pageReady) later(); else addEventListener('load', () => { pageReady = true; later(); }, { once: true });
new IntersectionObserver((es) => { near = es.some((e) => e.isIntersecting); if (near && pageReady) wake(); if (near) net(); }, { rootMargin: '0px 0px 50% 0px' }).observe(root);
// медленная сеть или экономия трафика: файл полегче
const slowNet = (() => { const c = navigator.connection; return !!c && (c.saveData || /(^|-)2g$/.test(c.effectiveType || '')); })();

/* ---------- черновой поток ---------- */
// маленький файл качается целиком первым и закрывает места, куда чёткие кадры ещё не дошли: картинка не замирает на медленной сети
const PV_REACH = 3;            // сколько GOP чернового потока держим распакованными по каждую сторону
const pv = { s: null, buf: null, dec: null, bmp: new Map(), done: new Set(), job: -1, state: 0, ep: 0 };
function pvReset() {
  if (pv.dec && pv.dec.state !== 'closed') pv.dec.close();
  pv.bmp.forEach((b) => b.close());
  Object.assign(pv, { s: null, buf: null, dec: null, bmp: new Map(), done: new Set(), job: -1, state: 0, ep: pv.ep + 1 });
}
function pvStart() {
  if (pv.state || !set || !live || forceVideo) return;
  // черновой поток давал мыло на экране: не качаем и не показываем
  pv.state = -1; return;
  pv.state = 1; pv.s = set.prev;
  const ep = pv.ep;
  const s = pv.s;
  const cfg = { codec: s.codec, codedWidth: s.w, codedHeight: s.h, description: Uint8Array.from(atob(s.desc), (c) => c.charCodeAt(0)), optimizeForLatency: true };
  VideoDecoder.isConfigSupported(cfg)
    .then((r) => {
      if (!r.supported) throw 0;
      // черновой распаковщик тоже поднимаем заново после падения
      const mk = () => { pv.dec = new VideoDecoder({ output: pvFrame, error: () => { pv.dec = null; if (pv.job >= 0) pv.done.delete(pv.job); pv.job = -1; if (ep === pv.ep) setTimeout(() => { if (ep === pv.ep && !pv.dec) { mk(); pvPump(); } }, 50); } }); pv.dec.configure(cfg); };
      mk();
      return fetch(s.file).then((r) => r.arrayBuffer());
    })
    .then((b) => { if (ep === pv.ep) { pv.buf = b; pv.state = 2; pvPump(); } }, () => { if (ep === pv.ep) pv.state = -1; })
    .finally(() => net());
}
function pvPump() {
  if (!pv.dec || !pv.buf || pv.job >= 0 || !set) return;
  const s = pv.s, G = Math.ceil(s.size.length / s.gop);
  const c = Math.min(G - 1, Math.floor(Math.round(cur * (set.n - 1)) / s.gop));
  let i = -1;
  for (let d = 0; d <= PV_REACH && i < 0; d++) for (const k of d ? [c + d * dir, c - d * dir] : [c]) if (k >= 0 && k < G && !pv.done.has(k)) { i = k; break; }
  if (i < 0) return;
  for (const k of [...pv.done]) if (Math.abs(k - c) > PV_REACH) {
    pv.done.delete(k);
    for (let f = k * s.gop; f < Math.min(s.size.length, (k + 1) * s.gop); f++) { const b = pv.bmp.get(f); if (b) { b.close(); pv.bmp.delete(f); } }
  }
  pv.job = i; pv.done.add(i);
  const a = i * s.gop, z = Math.min(s.size.length, a + s.gop);
  if (pv.dec.state !== 'configured') { pv.done.delete(i); pv.job = -1; return; }
  for (let k = a; k < z; k++) pv.dec.decode(new EncodedVideoChunk({ type: k === a ? 'key' : 'delta', timestamp: k * 1000, data: new Uint8Array(pv.buf, s.off[k], s.size[k]) }));
  const ep = pv.ep;
  pv.dec.flush().catch(() => {}).finally(() => { if (ep === pv.ep) { pv.job = -1; pvPump(); } });
}
function pvFrame(f) {
  const k = Math.round(f.timestamp / 1000);
  createImageBitmap(f).then((b) => {
    if (!pv.s || !pv.done.has(Math.floor(k / pv.s.gop))) { b.close(); return; }
    const o = pv.bmp.get(k); if (o) o.close();
    pv.bmp.set(k, b); dirty = true; request();
  }, () => {});
  f.close();
}
// ближайший черновой кадр, который ближе к нужному, чем чёткий
function pvNearest(want, hi) {
  const lim = hi < 0 ? set.n : Math.abs(hi - want);
  for (let d = 0; d < lim; d++) {
    if (pv.bmp.has(want - d * dir)) return want - d * dir;
    if (pv.bmp.has(want + d * dir)) return want + d * dir;
  }
  return -1;
}

/* ---------- выбор файла под экран ---------- */
function pickSrc() {
  const dpr = Math.min(devicePixelRatio || 1, DPR_CAP);
  // сколько пикселей кадра по ширине нужно, чтобы закрыть экран один к одному
  let need = Math.max(vw, vh * set.w / set.h) * dpr * (set.zoom || 1);
  if (vw < 700) need = Math.min(need, 1280);
  if (slowNet) need = Math.min(need, 1280);
  // файл 2560 нужен, только если экран действительно шире 1600 точек кадра
  if (need <= 1700) need = Math.min(need, 1600);
  const list = set.src;
  return list.find((s) => s.w >= need * 0.9) || list[list.length - 1];
}

function open(s) {
  epoch++;
  src = s;
  cache.forEach((b) => b.close()); cache = new Map();
  if (decoder && decoder.state !== 'closed') decoder.close();
  decoder = null; job = -1;
  const g = s.gop, n = s.size.length;
  gops = [];
  for (let a = 0; a < n; a += g) {
    const b = Math.min(n, a + g) - 1;
    gops.push({ a, b, from: s.off[a], to: s.off[b] + s.size[b] });
  }
  gopBuf = new Array(gops.length).fill(null); gopNet = new Array(gops.length).fill(0); gopDone = new Array(gops.length).fill(false); gopKey = new Array(gops.length).fill(false); gopCtl = new Array(gops.length).fill(null);
  netLive = 0; first = true; shownIdx = -1; dirty = true;
  if (forceVideo) return openVideo();
  if (video) { video.remove(); video = null; }
  const cfg = { codec: s.codec, codedWidth: s.w, codedHeight: s.h, description: Uint8Array.from(atob(s.desc), (c) => c.charCodeAt(0)), optimizeForLatency: true };
  const e = epoch;
  VideoDecoder.isConfigSupported(cfg).then((r) => {
    if (e !== epoch) return;
    if (!r.supported) return openVideo();
    makeDecoder(cfg, e);
    net(); pump();
  }, () => e === epoch && openVideo());
}

// распаковщик упал (Safari забирает его, когда мало памяти): группа, что распаковывалась, сбрасывается, распаковщик создаётся заново;
// перемотка обычного видео на iPhone дёргается, поэтому в неё уходим, только если падения идут одно за другим
let decErr = [];
function makeDecoder(cfg, e) {
  decoder = new VideoDecoder({ output: (f) => onFrame(f, e), error: () => {
    if (e !== epoch) return;
    const now = performance.now();
    decErr = decErr.filter((t) => now - t < 10000); decErr.push(now);
    if (job >= 0) drop(job);
    job = -1; decoder = null;
    if (decErr.length > 3) return openVideo();
    setTimeout(() => { if (e === epoch && !decoder && !video) { makeDecoder(cfg, e); pump(); } }, 50);
  } });
  decoder.configure(cfg);
}

/* ---------- сеть: куски по GOP, ближние к текущему кадру первыми ---------- */
// окно загрузки и распаковки стоит под картинкой (cur), а не под прокруткой: картинка идёт с ограниченной скоростью
const centreGop = () => Math.min(gops.length - 1, Math.floor(Math.round(cur * (set.n - 1)) / src.gop));

function nextGop(test) {
  const c = reduce ? gops.length - 1 : centreGop();
  for (let d = 0; d < gops.length; d++) {
    for (const i of d ? [c + d * dir, c - d * dir] : [c]) if (i >= 0 && i < gops.length && test(i)) return i;
    if (reduce) break;
  }
  return -1;
}

function net() {
  if (!src || video || noRange || !live) return;
  const c = reduce ? gops.length - 1 : centreGop();
  // место, где стоит зритель, ещё не скачано: дальние загрузки снимаем и отдаём ему весь канал
  const urgent = !gopNet[c] || (gopNet[c] === 1 && netLive > 1 && !gopBuf[c]);
  if (urgent) gopCtl.forEach((ctl, k) => { if (ctl && Math.abs(k - c) > 1) ctl.abort(); });
  // пока нет первого кадра, качаем только один кусок; пока идёт черновой поток, остальное ждёт его
  while (netLive < (first ? 1 : pv.state === 1 ? 0 : near ? NET_PARALLEL : 1)) {
    const i = nextGop((k) => !gopNet[k]);
    if (i < 0) return;
    const g = gops[i], e = epoch, ctl = new AbortController();
    gopNet[i] = 1; gopCtl[i] = ctl; netLive++;
    fetch(src.file, { headers: { Range: `bytes=${g.from}-${g.to - 1}` }, signal: ctl.signal }).then((r) => {
      if (r.status === 206) return r.arrayBuffer().then((b) => { if (e === epoch) { gopBuf[i] = b; gopNet[i] = 2; first = false; } });
      if (e !== epoch || noRange) return;
      // холодный кэш CDN иногда отвечает на первый запрос куска целым файлом: обрываем и просим кусок ещё раз
      if (!rangeRetry) { rangeRetry = true; ctl.abort(); gopNet[i] = 0; return; }
      // сервер без Range отдал файл целиком: режем его сами
      noRange = true;
      return r.arrayBuffer().then((b) => {
        if (e !== epoch) return;
        gops.forEach((q, k) => { gopBuf[k] = b.slice(q.from, q.to); gopNet[k] = 2; });
      });
    }).catch(() => { if (e === epoch && gopNet[i] === 1) gopNet[i] = 0; }).finally(() => {
      if (e !== epoch) return;
      gopCtl[i] = null; netLive--; net(); pump();
    });
  }
}

/* ---------- распаковка: один GOP за раз, всегда самый нужный на этот момент ---------- */
// кадров в памяти не больше потолка: выбрасываем самые дальние группы, место под прокруткой не трогаем
function makeRoom(add, c) {
  while (cache.size + add > maxFrames) {
    let far = -1;
    for (let k = 0; k < gops.length; k++) if ((gopDone[k] || gopKey[k]) && k !== c && (far < 0 || Math.abs(k - c) > Math.abs(far - c))) far = k;
    if (far < 0) return;
    drop(far);
  }
}
function pump() {
  if (!decoder || job >= 0) return;
  const c = reduce ? gops.length - 1 : centreGop();
  // текущая группа и по одной с каждой стороны: при смене направления кадры уже готовы
  const keep = Math.max(3, Math.floor(maxFrames / src.gop));
  // распаковываем только то, что влезает целиком, иначе группы кадров выталкивают друг друга по кругу
  // картинка едет: окно сдвинуто вперёд по ходу (позади ничего, впереди keep-1 групп); стоит: поровну с обеих сторон
  const moving = cur !== goal;
  const lo = moving ? (dir > 0 ? 0 : keep - 1) : (keep - 1) >> 1, hi = moving ? (dir > 0 ? keep - 1 : 0) : (keep - 1) >> 1;
  const inWin = (k) => k >= c - lo && k <= c + hi;
  const i = nextGop((k) => gopBuf[k] && !gopDone[k] && inWin(k));
  if (i < 0) return;
  // лишние GOP выбрасываем: сначала вне окна, потом самые дальние
  const mid = c + (hi - lo) / 2;
  const have = gopDone.map((v, k) => (v ? k : -1)).filter((k) => k >= 0).sort((x, y) => (inWin(x) - inWin(y)) || Math.abs(y - mid) - Math.abs(x - mid));
  while (have.length >= keep) drop(have.shift());
  makeRoom(src.gop, c); // место освобождаем вдали от картинки, кадр на экране не трогаем
  job = i; gopDone[i] = true;
  const g = gops[i], buf = gopBuf[i], e = epoch;
  for (let k = g.a; k <= g.b; k++) {
    const at = src.off[k] - g.from;
    // распаковщик мог закрыться на ошибке посреди группы: тогда дальше работает запасной путь
    if (!decoder || decoder.state !== 'configured') { job = -1; return; }
    decoder.decode(new EncodedVideoChunk({ type: k === g.a ? 'key' : 'delta', timestamp: k * 1000, data: new Uint8Array(buf, at, src.size[k]) }));
  }
  if (decoder) decoder.flush().catch(() => {}).finally(() => { if (e === epoch) { job = -1; pump(); } });
}

function drop(i) {
  gopDone[i] = false; gopKey[i] = false;
  for (let k = gops[i].a; k <= gops[i].b; k++) { const b = cache.get(k); if (b) { b.close(); cache.delete(k); } }
}

// кадр сразу в размер холста; если браузер не умеет обрезку с масштабом из VideoFrame (старый Safari), рисуем через холст
let scratch = null, bmpOpts = true;
function toBitmap(f) {
  if (bmpOpts) return createImageBitmap(f, crop[0], crop[1], crop[2], crop[3], { resizeWidth: canvas.width, resizeHeight: canvas.height, resizeQuality: 'high' })
    .catch(() => { bmpOpts = false; return toBitmap(f); });
  if (!scratch) scratch = document.createElement('canvas');
  scratch.width = canvas.width; scratch.height = canvas.height;
  const sc = scratch.getContext('2d'); sc.imageSmoothingQuality = 'high';
  sc.drawImage(f, crop[0], crop[1], crop[2], crop[3], 0, 0, canvas.width, canvas.height);
  return createImageBitmap(scratch);
}
function onFrame(f, e) {
  const k = Math.round(f.timestamp / 1000), g0 = gen;
  // в память кладём только видимую часть кадра и сразу в размере холста: показ потом идёт без масштабирования
  toBitmap(f).then((b) => {
    const gi = Math.floor(k / src.gop);
    if (e !== epoch || g0 !== gen || !(gopDone[gi] || gopKey[gi])) { b.close(); return; }
    const old = cache.get(k); if (old) old.close();
    cache.set(k, b); dirty = true; request();
  }, () => {}).finally(() => f.close());
}

function nearest(i) {
  if (cache.has(i)) return i;
  for (let d = 1; d < set.n; d++) {
    if (cache.has(i - d * dir)) return i - d * dir;
    if (cache.has(i + d * dir)) return i + d * dir;
  }
  return -1;
}

/* ---------- запасной путь: <video> и перемотка ---------- */
function openVideo() {
  if (decoder && decoder.state !== 'closed') decoder.close();
  decoder = null;
  if (!video) {
    video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.preload = 'auto';
    video.setAttribute('aria-hidden', 'true');
    video.className = 'wow-canvas';
    video.style.cssText = 'inset:auto;left:0;top:0;transform-origin:0 0;object-fit:fill';
    canvas.after(video);
    video.addEventListener('seeked', () => { dirty = true; request(); });
    video.addEventListener('loadeddata', () => { dirty = true; request(); });
  }
  video.src = src.file;
  place();
}

/* ---------- геометрия ---------- */
// cover в координатах холста, фокус держит дом в кадре на любой пропорции
function cover(cw, ch) {
  const s = Math.max(cw / set.w, ch / set.h) * (set.zoom || 1);
  const w = set.w * s, h = set.h * s;
  const x = Math.min(0, Math.max(cw - w, cw / 2 - set.focus[0] * w));
  const y = Math.min(0, Math.max(ch - h, ch / 2 - set.focus[1] * h));
  return { x, y, w, h };
}

function place() {
  if (!video) return;
  const r = cover(vw, vh);
  video.style.width = r.w + 'px'; video.style.height = r.h + 'px';
  video.style.transform = `translate(${r.x}px,${r.y}px)`;
}

function resize() {
  if (!data) return;
  vw = pin.clientWidth; vh = pin.clientHeight;
  labelEls.forEach((el) => { el._tw = 0; });
  const ns = pickSet();
  if (ns !== set) { useSet(ns); pvReset(); pvStart(); }
  const s = pickSrc();
  // холст в пикселях экрана, но не плотнее самого кадра
  const Z = set.zoom || 1;
  const k = Math.max(1, Math.min(Math.min(devicePixelRatio || 1, DPR_CAP), Math.min(s.w / vw, s.h / vh) / Z));
  canvas.width = Math.round(vw * k); canvas.height = Math.round(vh * k);
  ctx.imageSmoothingQuality = 'high';
  rect = cover(canvas.width, canvas.height);
  // видимая часть кадра в пикселях файла
  const f = s.w / rect.w;
  crop = [Math.round(-rect.x * f), Math.round(-rect.y * f), Math.round(canvas.width * f), Math.round(canvas.height * f)];
  const key = s.file + crop + canvas.width + 'x' + canvas.height;
  const changed = key !== cropKey;
  cropKey = key;
  maxFrames = Math.max(3 * s.gop, Math.floor(CACHE_BYTES / (canvas.width * canvas.height * 4)));
  goal = readScroll(); cur = goal;
  if (s !== src) open(s);
  else if (changed) {
    // тот же файл, другой размер холста: скачанное остаётся, распакованное пересобираем
    gen++; cache.forEach((b) => b.close()); cache = new Map(); gopDone.fill(false); gopKey.fill(false); shownIdx = -1; pump();
  }
  place();
  dirty = true; wipe = true; request();
}

/* ---------- показ ---------- */
function draw(p) {
  const want = Math.round(p * (set.n - 1));
  let i = -1;
  if (video) {
    if (video.readyState >= 2) {
      const fps = src.fps, t = (want + 0.5) / fps;
      if (!video.seeking && Math.abs(video.currentTime - t) > 0.4 / fps) video.currentTime = t;
      i = Math.min(set.n - 1, Math.max(0, Math.floor(video.currentTime * fps)));
    }
  } else {
    // оба соседних чётких кадра готовы: показываем смесь по дробной части прокрутки, движение идёт без ступенек
    const fp = p * (set.n - 1), a = Math.min(set.n - 2, Math.floor(fp)), t = fp - a;
    // смесь двух кадров только в движении; остановился — целый кадр, без двойного контура
    const slow = cur !== goal && Math.abs(cur - shownP) * (set.n - 1) < 1;
    const tq = slow ? Math.round(t * 16) / 16 : Math.round(t);
    if (cache.has(a) && cache.has(a + 1)) {
      const key = 'h' + a + ':' + tq;
      if (key !== shownKey || dirty) {
        ctx.globalAlpha = 1; ctx.drawImage(cache.get(tq < 1 ? a : a + 1), 0, 0);
        if (tq > 0 && tq < 1) { ctx.globalAlpha = tq; ctx.drawImage(cache.get(a + 1), 0, 0); ctx.globalAlpha = 1; }
        shownKey = key;
      }
      shownIdx = want; dirty = false; wipe = false;
      labels(p, a, tq);
      return true;
    }
    const h = nearest(want);
    // готового кадра ближе показанного нет: картинка стоит, а не прыгает назад
    const best = h >= 0 ? Math.abs(h - want) : 1e9;
    if (!wipe && shownIdx >= 0 && best >= Math.abs(shownIdx - want)) { labels(p, shownIdx, 0); return false; }
    // чёткий кадр рядом с нужным: он; иначе черновой, если он ближе; иначе заставка
    const q = -1;
    if (q >= 0) {
      i = q;
      if ('p' + q !== shownKey || dirty) { ctx.drawImage(pv.bmp.get(q), rect.x, rect.y, rect.w, rect.h); shownKey = 'p' + q; }
    } else if (h >= 0) {
      i = h;
      if ('h' + h !== shownKey || dirty) { ctx.drawImage(cache.get(h), 0, 0); shownKey = 'h' + h; }
    } else if (poster && dirty) ctx.drawImage(poster, rect.x, rect.y, rect.w, rect.h);
  }
  if (i >= 0) shownIdx = i;
  dirty = false; if (i >= 0) wipe = false;
  labels(p, i, 0);
  return i === want;
}

// подписи идут по координатам того кадра, который сейчас на экране; между кадрами координаты смешиваются так же, как картинка
// чип ставится над точкой на ножке; если место занято другим чипом или точкой, пробуем другую сторону и другую длину ножки
const STEMS = phone ? [40, 64, 24] : [56, 88, 32];
const CHIP_H = phone ? 24 : 28, TOP_SAFE = 72, EDGE = 12, GAP = 6;
const hit = (a, b) => a[0] < b[2] + GAP && a[2] + GAP > b[0] && a[1] < b[3] + GAP && a[3] + GAP > b[1];
function labels(p, i, t) {
  const sx = vw / (video ? vw : canvas.width), sy = vh / (video ? vh : canvas.height);
  const r = video ? cover(vw, vh) : rect;
  const vis = [];
  for (const el of labelEls) {
    const L = set.labels && set.labels[el.dataset.k];
    const on = !!L && i >= 0 && p >= data.at[el.dataset.k] && p < LABEL_OFF;
    if (!on) { el.classList.remove('on'); continue; }
    const j = Math.min(L.length - 1, i + 1);
    const lx = L[i][0] + (L[j][0] - L[i][0]) * t, ly = L[i][1] + (L[j][1] - L[i][1]) * t;
    const x = (r.x + lx * r.w) * sx, y = (r.y + ly * r.h) * sy;
    if (x < EDGE || x > vw - EDGE || y < TOP_SAFE || y > vh - 16) { el.classList.remove('on'); continue; }
    el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
    // стены закрыли каркас: точка становится полой — каркас внутри
    el.classList.toggle('in', el.dataset.k === 'frame' && p >= STAGE_START[3]);
    vis.push({ el, x, y, tw: el._tw || (el._tw = el.firstElementChild.offsetWidth) });
  }
  // верхние точки раскладываем первыми: над ними меньше места
  vis.sort((a, b) => a.y - b.y);
  const busy = vis.map((v) => [v.x - 8, v.y - 8, v.x + 8, v.y + 8]);
  for (const v of vis) {
    // чип над точкой по центру ножки; не влезает или занят — сдвиг вбок (ножка не ближе 12px к углу чипа), потом другая длина ножки
    const half = v.tw / 2, sh = Math.max(0, half - 12);
    const cand = [];
    if (v.el._c) cand.push(v.el._c);
    for (const s of STEMS) for (const o of [-half, -half - sh, -half + sh]) cand.push([s, o]);
    let pick = null;
    for (const [s, o0] of cand) {
      // у края экрана чип прижимается внутрь, ножка остаётся под ним
      const o = Math.min(-12, Math.max(-v.tw + 12, Math.min(vw - EDGE - v.tw - v.x, Math.max(EDGE - v.x, o0))));
      const x0 = v.x + o, y1 = v.y - 9 - s;
      const box = [x0, y1 - CHIP_H, x0 + v.tw, y1], stem = [v.x - 2, y1, v.x + 2, v.y - 9];
      if (box[0] < EDGE - 0.5 || box[2] > vw - EDGE + 0.5 || box[1] < TOP_SAFE) continue;
      if (busy.some((q) => hit(box, q) || hit(stem, q) && !(q[0] === v.x - 8 && q[1] === v.y - 8))) continue;
      pick = [s, o0, box, stem, o]; break;
    }
    if (!pick) { v.el.classList.remove('on'); v.el._c = null; continue; }
    const [s, o0, box, stem, o] = pick;
    busy.push(box, stem);
    if (!v.el._c || v.el._c[0] !== s || v.el._c[1] !== o0) { v.el._c = [s, o0]; v.el.style.setProperty('--st', s + 'px'); }
    if (v.el._o !== Math.round(o)) { v.el._o = Math.round(o); v.el.style.setProperty('--cx', v.el._o + 'px'); }
    v.el.classList.add('on');
  }
}

let stageNow = -1;
const stageFill = [];
function stages(p) {
  let s = 0;
  for (let i = 0; i < STAGE_START.length; i++) if (p >= STAGE_START[i]) s = i;
  // заполнение полоски каждого этапа: на телефоне этапы показаны полосками
  stageEls.forEach((el, i) => {
    const a = STAGE_START[i], b = STAGE_START[i + 1] || 1;
    const f = Math.round(clamp01((p - a) / (b - a)) * 500) / 500;
    if (stageFill[i] !== f) { stageFill[i] = f; el.style.setProperty('--f', f); }
  });
  if (s === stageNow) return;
  stageNow = s;
  stageEls.forEach((el, i) => { el.classList.toggle('on', i === s); el.classList.toggle('done', i < s); });
}

// обратное к toP: доля сцены -> доля прокрутки блока
const fromP = (p) => { for (let i = 0; i < 4; i++) { const a = STAGE_START[i], b = STAGE_START[i + 1] || 1; if (p <= b) return STAGE_U[i] + (p - a) / (b - a) * (STAGE_U[i + 1] - STAGE_U[i]); } return 1; };
// переход по ссылке или к этапу — прокрутка без ограничения
document.addEventListener('click', (e) => { if (e.target.closest('a[href^="#"]')) freeUntil = performance.now() + 2500; }, true);

function readScroll() {
  if (reduce) return 1;
  const r = root.getBoundingClientRect();
  const span = r.height - vh;
  return span > 0 ? toP(clamp01(-r.top / span)) : 0;
}
// этап можно выбрать нажатием: прокрутка к его началу
stageEls.forEach((el, i) => {
  el.tabIndex = 0; el.setAttribute('role', 'button');
  const go = () => { freeUntil = performance.now() + 2500; const r = root.getBoundingClientRect(); scrollTo({ top: scrollY + r.top + (r.height - vh) * (STAGE_U[i] + 0.02), behavior: reduce ? 'auto' : 'smooth' }); };
  el.addEventListener('click', go);
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
});
function request() { if (!raf) raf = requestAnimationFrame(frame); }
function frame(t) {
  raf = 0;
  if (!src) return;
  const dt = Math.min(100, lastT ? t - lastT : 16.7); lastT = t;
  if (cur !== goal) {
    dir = goal > cur ? 1 : -1;
    let step = (goal - cur) * (1 - Math.exp(-dt / EASE_MS));
    // следующий кадр по пути уже распакован: картинка идёт за прокруткой почти без предела; иначе не быстрее распаковки
    const boost = performance.now() < freeUntil ? 4 : 1;
    let lim = 3 * dt / 1000 * boost;
    if (Math.abs(step) > lim) step = Math.sign(step) * lim;
    if (!cache.has(Math.round((cur + step) * (set.n - 1)))) {
      lim = MAX_RATE * dt / 1000 * boost;
      if (Math.abs(step) > lim) step = Math.sign(step) * lim;
    }
    cur += step;
    if (Math.abs(goal - cur) < 0.0002) cur = goal;
  }
  const exact = (cur !== shownP || dirty || video) ? draw(cur) : true;
  shownP = cur; stages(cur);
  if (stat) stat(t, dt);
  net(); pump(); pvPump();
  if (cur !== goal || (video && !exact)) request(); else lastT = 0;
}

let settle = 0;
// скорость прокрутки в кадрах в секунду, сглаженная: по ней видно взмах
if (!reduce) addEventListener('scroll', () => {
  goal = readScroll();
  const now = performance.now(), g = set ? goal * (set.n - 1) : 0;
  if (velT && now - velT < 150) vel = vel * 0.5 + (g - velG) / Math.max(8, now - velT) * 500; else vel = 0;
  velT = now; velG = g;
  // взмах кончился: соседние группы распаковываются целиком
  clearTimeout(settle); settle = setTimeout(pump, 160);
  request(); pump();
}, { passive: true });
let lastW = innerWidth;
addEventListener('resize', () => {
  // высота сцены зависит от --vh, а она меняется только вместе с шириной
  if (innerWidth === lastW && pin.clientHeight === vh) return;
  lastW = innerWidth; resize();
});

// замеры: время кадра и отставание показанного кадра от целевого
let stat = null;
window.__wow = {
  progress: () => cur, vel: () => vel, keys: () => gopKey.filter(Boolean).length, shown: () => shownIdx, mode: () => (video ? 'video' : decoder ? 'webcodecs' : 'none'),
  src: () => src && src.file, canvas: () => [canvas.width, canvas.height],
  total: () => (set ? set.n : 0),
  loaded: () => gopNet.filter((v) => v === 2).length + '/' + gops.length,
  loadedAll: () => gops.length > 0 && gopNet.every((v) => v === 2),
  cached: () => cache.size,
  hiShown: () => shownKey[0] === 'h',
  record: (on) => {
    if (!on) { const r = stat && stat.log; stat = null; return r; }
    const log = [];
    stat = (t, dt) => log.push([Math.round(t), +dt.toFixed(1), Math.round(goal * (set.n - 1)), Math.round(cur * (set.n - 1)), shownIdx, shownKey[0] || '-']);
    stat.log = log;
  },
};
