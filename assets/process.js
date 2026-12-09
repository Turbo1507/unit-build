// Блок Process: ролик стройки идёт за прокруткой.
// Кадры лежат одним лёгким mp4 (5–8 МБ) с коротким GOP. Файл качается кусками по GOP (Range):
// сначала ключевые кадры всех кусков (вся стройка шагами), потом куски целиком от места, где стоит зритель.
// Так на медленной сети картинка никогда не стоит на начале: дальше показывается ближайший готовый кадр.
// Распаковка через VideoDecoder, в памяти только кадры вокруг текущего места.
// Где VideoDecoder нет, тот же файл крутит обычный <video> перемоткой.
(function () {
const root = document.querySelector('#process.wow');
if (!root) return;
const pin = root.querySelector('.wow-pin');
const canvas = root.querySelector('.wow-canvas');
const ctx = canvas.getContext('2d', { alpha: false });
const stageEls = [...root.querySelectorAll('#wow-stages li')];
const labelEls = [...root.querySelectorAll('#wow-labels .lbl')];
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
// начало этапов в долях ролика и доля прокрутки на каждый этап: короткий по ролику «Design» не пролетает за один взмах
const STAGE_START = [0, 0.12, 0.47, 0.8];
const STAGE_U = [0, 0.16, 0.5, 0.8, 1];
const toP = (u) => { for (let i = 0; i < 4; i++) if (u <= STAGE_U[i + 1]) return STAGE_START[i] + (u - STAGE_U[i]) / (STAGE_U[i + 1] - STAGE_U[i]) * ((STAGE_START[i + 1] || 1) - STAGE_START[i]); return 1; };
const EASE_MS = 40;             // постоянная времени догона прокрутки
const phone = innerWidth < 700;
// кадр по пути не распакован: картинка идёт не быстрее распаковки (доля ролика в секунду), прокрутку страницы не трогаем
const MAX_RATE = phone ? 0.3 : 0.4;
// потолок распакованных кадров в памяти: iPhone тормозит, когда их больше ~150 МБ
const CACHE_BYTES = phone ? 150e6 : (navigator.deviceMemory || 0) >= 8 ? 320e6 : 200e6;
const DPR_CAP = phone ? 3 : 2;
const forceVideo = /[?&]video\b/.test(location.search) || !('VideoDecoder' in window);
const slowNet = (() => { const c = navigator.connection; return !!c && (c.saveData || /(^|-)[23]g$/.test(c.effectiveType || '')); })();
const saveData = !!(navigator.connection && navigator.connection.saveData);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const BASE = root.dataset.base || '';

let data = null, set = null, src = null, epoch = 0;
let vw = 1, vh = 1, cur = 0, goal = 0, raf = 0, lastT = 0, dir = 1;
let shownIdx = -1, shownP = -1, rect = null, dirty = true, shownKey = '', wipe = true;
let gops = [], gopBuf = [], gopNet = [], gopCtl = [], gopDone = [], keyBuf = [], keyNet = [], keyCtl = [], keyDone = [], netLive = 0, noRange = false, rangeRetry = false, first = true;
let decoder = null, job = -1, cache = new Map(), maxFrames = 24, crop = null, cropKey = '', gen = 0;
let video = null, poster = null, live = false, near = false;

/* ---------- старт: после загрузки страницы, не мешая первому экрану ---------- */
function boot() {
  if (live) return;
  live = true;
  fetch(BASE + 'scene/scene.json?v=1').then((r) => r.json()).then((d) => {
    for (const k of ['desk', 'mob']) {
      const s = d[k]; if (!s) continue;
      s.poster = BASE + s.poster;
      for (const f of s.src) f.file = BASE + f.file;
    }
    // вертикальный ролик чуть приближен: дом крупнее, пустые джунгли снизу уходят за край
    d.mob.zoom = 1.1; d.mob.focus = [0.5, 0.46];
    data = d; useSet(pickSet());
    resize();
  }, () => { live = false; });
}
const pageLoaded = () => document.readyState === 'complete';
// режим экономии трафика: заранее не качаем, только когда зритель подошёл к блоку
const later = () => { if (!saveData) setTimeout(boot, 300); };
if (pageLoaded()) later(); else addEventListener('load', later, { once: true });
new IntersectionObserver((es) => {
  near = es.some((e) => e.isIntersecting);
  if (near) { boot(); net(); }
}, { rootMargin: '0px 0px 100% 0px' }).observe(root);

// телефон стоя: свой вертикальный ролик; повернули телефон — меняем ролик
const pickSet = () => (data.mob && pin.clientWidth / pin.clientHeight < 0.75 ? data.mob : data.desk);
function useSet(s) {
  set = s; poster = null;
  const im = new Image(); im.decoding = 'async';
  im.onload = () => { if (set === s) { poster = im; dirty = true; request(); } };
  im.src = s.poster;
}

/* ---------- выбор файла под экран ---------- */
function pickSrc() {
  const dpr = Math.min(devicePixelRatio || 1, DPR_CAP);
  let need = Math.max(vw, vh * set.w / set.h) * dpr * (set.zoom || 1);
  if (slowNet) need = Math.min(need, 1280);
  const list = set.src;
  return list.find((s) => s.w >= need * 0.9) || list[list.length - 1];
}

function open(s) {
  epoch++;
  src = s;
  cache.forEach((b) => b.close()); cache = new Map();
  if (decoder && decoder.state !== 'closed') decoder.close();
  decoder = null; job = -1;
  gopCtl.forEach((c) => c && c.abort()); keyCtl.forEach((c) => c && c.abort());
  const g = s.gop, n = s.size.length;
  gops = [];
  for (let a = 0; a < n; a += g) {
    const b = Math.min(n, a + g) - 1;
    gops.push({ a, b, from: s.off[a], to: s.off[b] + s.size[b] });
  }
  const L = gops.length;
  gopBuf = new Array(L).fill(null); gopNet = new Array(L).fill(0); gopDone = new Array(L).fill(false); gopCtl = new Array(L).fill(null);
  keyBuf = new Array(L).fill(null); keyNet = new Array(L).fill(0); keyDone = new Array(L).fill(false); keyCtl = new Array(L).fill(null);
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

// распаковщик упал (Safari забирает его, когда мало памяти): группа сбрасывается, распаковщик создаётся заново;
// если падения идут одно за другим — переходим на обычное видео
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

/* ---------- сеть ---------- */
// первым проходом качаются ключевые кадры каждого KSTEP-го куска (~1 МБ на всю стройку): картинка сразу идёт до конца,
// между ними плавное перетекание; потом куски целиком, ближние к зрителю первыми
const KSTEP = 3;
const centreGop = () => Math.min(gops.length - 1, Math.floor(Math.round(cur * (set.n - 1)) / src.gop));
function around(c, test) {
  const L = gops.length;
  for (let d = 0; d < L; d++) for (const k of d ? [c + d * dir, c - d * dir] : [c]) if (k >= 0 && k < L && test(k)) return k;
  return -1;
}
function nextNet() {
  const c = reduce ? gops.length - 1 : centreGop();
  const full = (k) => !gopNet[k], key = (k) => !gopNet[k] && !keyNet[k], sparse = (k) => k % KSTEP === 0 && key(k);
  // зритель у блока, а под картинкой нет даже ключевого кадра: сначала он
  if (near && key(c)) return [c, true];
  // зритель у блока: кусок под картинкой целиком, чтобы здесь движение шло без шагов
  if (near && full(c) && keyNet[c] === 2) return [c, false];
  let k = around(c, sparse);
  if (k >= 0) return [k, true];
  k = around(c, full);
  return k >= 0 ? [k, false] : null;
}
function net() {
  if (!src || video || noRange || !live) return;
  // ключевые кадры мелкие и упираются в задержку сети, а не в скорость: их качаем в 4 потока
  const keysLeft = gops.some((g, k) => k % KSTEP === 0 && !keyNet[k] && !gopNet[k]);
  while (netLive < (first ? 1 : keysLeft ? 4 : 3)) {
    const job = nextNet();
    if (!job) return;
    const [i, isKey] = job, g = gops[i], e = epoch, ctl = new AbortController();
    // ключевой кадр уже есть: докачиваем кусок без него
    const have = !isKey && keyBuf[i];
    // в куске один кадр, и он уже скачан как ключевой: качать нечего
    if (have && have.byteLength >= g.to - g.from) { gopBuf[i] = have; gopNet[i] = 2; pump(); continue; }
    const from = isKey ? g.from : have ? g.from + keyBuf[i].byteLength : g.from, to = isKey ? g.from + src.size[g.a] : g.to;
    if (isKey) { keyNet[i] = 1; keyCtl[i] = ctl; } else { gopNet[i] = 1; gopCtl[i] = ctl; }
    netLive++;
    fetch(src.file, { headers: { Range: `bytes=${from}-${to - 1}` }, signal: ctl.signal }).then((r) => {
      if (r.status === 206) return r.arrayBuffer().then((b) => {
        if (e !== epoch) return;
        first = false;
        if (isKey) { keyBuf[i] = b; keyNet[i] = 2; return; }
        if (have) { const u = new Uint8Array(have.byteLength + b.byteLength); u.set(new Uint8Array(have), 0); u.set(new Uint8Array(b), have.byteLength); b = u.buffer; }
        gopBuf[i] = b; gopNet[i] = 2;
      });
      if (e !== epoch || noRange) return;
      // холодный кэш CDN иногда отвечает на первый запрос куска целым файлом: обрываем и просим ещё раз
      if (!rangeRetry) { rangeRetry = true; ctl.abort(); if (isKey) keyNet[i] = 0; else gopNet[i] = 0; return; }
      // сервер без Range отдал файл целиком: режем сами
      noRange = true;
      return r.arrayBuffer().then((b) => {
        if (e !== epoch) return;
        gops.forEach((q, k) => { gopBuf[k] = b.slice(q.from, q.to); gopNet[k] = 2; });
      });
    }).catch(() => {
      if (e !== epoch) return;
      if (isKey) { if (keyNet[i] === 1) keyNet[i] = 0; } else if (gopNet[i] === 1) gopNet[i] = 0;
    }).finally(() => {
      if (e !== epoch) return;
      if (isKey) keyCtl[i] = null; else gopCtl[i] = null;
      netLive--;
      // сеть оборвалась: повтор через секунду, а не по кругу без паузы
      if (isKey ? !keyNet[i] : !gopNet[i]) setTimeout(net, 1000); else net();
      pump(); request();
    });
  }
}

/* ---------- распаковка: одна группа за раз, самая нужная ---------- */
// окно в памяти: целые группы вокруг картинки; одиночные ключевые кадры там, где группа ещё не скачана, чуть шире
function pump() {
  if (!decoder || job >= 0 || !src) return;
  const L = gops.length, c = reduce ? L - 1 : centreGop();
  const keep = Math.max(3, Math.floor(maxFrames / src.gop));
  // картинка едет: окно сдвинуто вперёд по ходу; стоит: поровну в обе стороны
  const moving = cur !== goal;
  const lo = moving ? (dir > 0 ? 0 : keep - 1) : (keep - 1) >> 1, hi = moving ? (dir > 0 ? keep - 1 : 0) : (keep - 1) >> 1;
  const inWin = (k) => k >= c - lo && k <= c + hi;
  const KW = Math.max(2 * KSTEP, keep);
  const inKeyWin = (k) => Math.abs(k - c) <= KW;
  // ключевые кадры вне своего окна не держим
  for (let k = 0; k < L; k++) if (keyDone[k] && !gopDone[k] && !inKeyWin(k)) drop(k);
  let i = around(c, (k) => gopBuf[k] && !gopDone[k] && inWin(k)), only = false;
  // целой группы для распаковки нет: одиночный ключевой кадр рядом с картинкой
  // (ключевой кадр есть и у скачанной группы, которая вне окна целых групп)
  if (i < 0) { i = around(c, (k) => (keyBuf[k] || gopBuf[k]) && !(gopBuf[k] && inWin(k)) && !keyDone[k] && !gopDone[k] && inKeyWin(k)); only = true; }
  if (i < 0) return;
  if (!only) {
    // лишние группы выбрасываем: сначала вне окна, потом самые дальние
    const mid = c + (hi - lo) / 2;
    const have = gopDone.map((v, k) => (v ? k : -1)).filter((k) => k >= 0).sort((x, y) => (inWin(x) - inWin(y)) || Math.abs(y - mid) - Math.abs(x - mid));
    while (have.length >= keep) drop(have.shift());
  }
  job = i;
  if (only) keyDone[i] = true; else gopDone[i] = true;
  const g = gops[i], e = epoch;
  const buf = only ? keyBuf[i] || gopBuf[i] : gopBuf[i], last = only ? g.a : g.b;
  for (let k = g.a; k <= last; k++) {
    if (!decoder || decoder.state !== 'configured') { job = -1; return; }
    decoder.decode(new EncodedVideoChunk({ type: k === g.a ? 'key' : 'delta', timestamp: k * 1000, data: new Uint8Array(buf, src.off[k] - g.from, src.size[k]) }));
  }
  decoder.flush().catch(() => {}).finally(() => { if (e === epoch) { job = -1; pump(); } });
}
function drop(i) {
  gopDone[i] = false; keyDone[i] = false;
  for (let k = gops[i].a; k <= gops[i].b; k++) { const b = cache.get(k); if (b) { b.close(); cache.delete(k); } }
}
// кадр сразу в размер холста; если браузер не умеет обрезку с масштабом (старый Safari), рисуем через холст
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
  toBitmap(f).then((b) => {
    const gi = Math.floor(k / src.gop);
    if (e !== epoch || g0 !== gen || !(gopDone[gi] || keyDone[gi])) { b.close(); return; }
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
    video.setAttribute('muted', ''); video.setAttribute('playsinline', ''); video.setAttribute('aria-hidden', 'true');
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
  if (!vw || !vh) return;
  labelEls.forEach((el) => { el._tw = 0; });
  const ns = pickSet();
  if (ns !== set) useSet(ns);
  // вертикальный ролик приближен, но на вытянутом экране (iPhone без панели, Telegram во весь экран) меньше: дом целиком влезает по ширине
  if (set === data.mob) set.zoom = Math.min(1.1, Math.max(1, 1.1 * 1.95 / (vh / vw)));
  const s = pickSrc();
  const Z = set.zoom || 1;
  const k = Math.max(1, Math.min(Math.min(devicePixelRatio || 1, DPR_CAP), Math.min(s.w / vw, s.h / vh) / Z));
  canvas.width = Math.round(vw * k); canvas.height = Math.round(vh * k);
  ctx.imageSmoothingQuality = 'high';
  rect = cover(canvas.width, canvas.height);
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
    gen++; cache.forEach((b) => b.close()); cache = new Map(); gopDone.fill(false); keyDone.fill(false); shownIdx = -1; pump();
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
    // ближайшие готовые кадры по обе стороны (соседние, а пока докачивается — соседние ключевые):
    // в движении показываем смесь по дробной части, без ступенек; стоим — целый кадр
    const fp = p * (set.n - 1), f0 = Math.floor(fp), SPAN = KSTEP * src.gop;
    let a = -1, b = -1;
    for (let d = 0; d <= SPAN && (a < 0 || b < 0); d++) {
      if (a < 0 && cache.has(f0 - d)) a = f0 - d;
      if (b < 0 && cache.has(f0 + 1 + d)) b = f0 + 1 + d;
    }
    if (a >= 0 && b >= 0 && b - a <= SPAN) {
      const t = (fp - a) / (b - a);
      const tq = cur !== goal ? Math.round(t * 16) / 16 : Math.round(t);
      const key = 'h' + a + ':' + b + ':' + tq;
      if (key !== shownKey || dirty) {
        ctx.globalAlpha = 1; ctx.drawImage(cache.get(tq < 1 ? a : b), 0, 0);
        if (tq > 0 && tq < 1) { ctx.globalAlpha = tq; ctx.drawImage(cache.get(b), 0, 0); ctx.globalAlpha = 1; }
        shownKey = key;
      }
      shownIdx = tq < 0.5 ? a : b; dirty = false; wipe = false;
      labels(p, a, tq, b);
      return shownIdx === want || b - a === 1;
    }
    const h = nearest(want);
    // готового кадра ближе показанного нет: картинка стоит, а не прыгает назад
    const best = h >= 0 ? Math.abs(h - want) : 1e9;
    if (!wipe && shownIdx >= 0 && best >= Math.abs(shownIdx - want)) { labels(p, shownIdx, 0, shownIdx); return false; }
    if (h >= 0) {
      i = h;
      if ('h' + h !== shownKey || dirty) { ctx.drawImage(cache.get(h), 0, 0); shownKey = 'h' + h; }
    } else if (poster && dirty) { ctx.drawImage(poster, rect.x, rect.y, rect.w, rect.h); wipe = false; }
  }
  if (i >= 0) { shownIdx = i; wipe = false; }
  dirty = false;
  labels(p, i, 0, i);
  return i === want;
}

/* ---------- выноски: точка на детали, линия вверх, подпись; координаты из камеры рендера по показанному кадру ---------- */
const STEMS = phone ? [44, 72, 28] : [56, 88, 32];
const TXT_H = phone ? 16 : 20, TOP_SAFE = 72, EDGE = 12, GAP = 6;
const hit = (a, b) => a[0] < b[2] + GAP && a[2] + GAP > b[0] && a[1] < b[3] + GAP && a[3] + GAP > b[1];
function labels(p, i, t, j) {
  const sx = vw / (video ? vw : canvas.width), sy = vh / (video ? vh : canvas.height);
  const r = video ? cover(vw, vh) : rect;
  // снизу на телефоне полоски этапов, на компьютере подписи этапов слева внизу
  const bottom = vh - (phone ? 120 : 24);
  const vis = [];
  for (const el of labelEls) {
    const L = set.labels && set.labels[el.dataset.k];
    if (!L || i < 0 || p < data.at[el.dataset.k]) { el.classList.remove('on'); continue; }
    const lx = L[i][0] + (L[j][0] - L[i][0]) * t, ly = L[i][1] + (L[j][1] - L[i][1]) * t;
    const x = (r.x + lx * r.w) * sx, y = (r.y + ly * r.h) * sy;
    if (x < EDGE || x > vw - EDGE || y > bottom) { el.classList.remove('on'); continue; }
    vis.push({ el, x, y, tw: el._tw || (el._tw = el.firstElementChild.offsetWidth) });
  }
  // верхние точки раскладываем первыми: над ними меньше места
  vis.sort((a, b) => a.y - b.y);
  const busy = vis.map((v) => [v.x - 8, v.y - 8, v.x + 8, v.y + 8]);
  for (const v of vis) {
    // прошлое положение первым, чтобы подпись не прыгала; потом справа и слева от линии на разной высоте
    const cand = v.el._c ? [v.el._c] : [];
    for (const s of STEMS) for (const f of [v.x > vw - v.tw - 40 ? 1 : 0, v.x > vw - v.tw - 40 ? 0 : 1]) cand.push([s, f]);
    let pick = null;
    for (const [s, f] of cand) {
      const top = v.y - 9 - s, x0 = f ? v.x - 10 - v.tw : v.x + 10;
      const box = [x0, top - TXT_H, x0 + v.tw, top + 4], stem = [v.x - 2, top, v.x + 2, v.y - 9];
      if (box[0] < EDGE || box[2] > vw - EDGE || box[1] < TOP_SAFE) continue;
      if (busy.some((q) => hit(box, q) || (hit(stem, q) && !(q[0] === v.x - 8 && q[1] === v.y - 8)))) continue;
      pick = [s, f, box, stem]; break;
    }
    if (!pick) { v.el.classList.remove('on'); v.el._c = null; continue; }
    const [s, f, box, stem] = pick;
    busy.push(box, stem);
    if (!v.el._c || v.el._c[0] !== s || v.el._c[1] !== f) { v.el._c = [s, f]; v.el.style.setProperty('--st', s + 'px'); v.el.classList.toggle('flip', !!f); }
    v.el.style.transform = `translate3d(${v.x.toFixed(1)}px,${v.y.toFixed(1)}px,0)`;
    v.el.classList.add('on');
  }
}

/* ---------- этапы ---------- */
let stageNow = -1;
const stageFill = [];
function stages(p) {
  let s = 0;
  for (let i = 0; i < STAGE_START.length; i++) if (p >= STAGE_START[i]) s = i;
  stageEls.forEach((el, i) => {
    const a = STAGE_START[i], b = STAGE_START[i + 1] || 1;
    const f = Math.round(clamp01((p - a) / (b - a)) * 500) / 500;
    if (stageFill[i] !== f) { stageFill[i] = f; el.style.setProperty('--f', f); }
  });
  if (s === stageNow) return;
  stageNow = s;
  stageEls.forEach((el, i) => { el.classList.toggle('on', i === s); el.classList.toggle('done', i < s); });
}
function readScroll() {
  if (reduce) return 1;
  const r = root.getBoundingClientRect();
  const span = r.height - pin.clientHeight;
  return span > 0 ? toP(clamp01(-r.top / span)) : 0;
}
// переход по ссылке или к этапу: картинка догоняет без предела
let freeUntil = 0;
document.addEventListener('click', (e) => { if (e.target.closest('a[href^="#"]')) freeUntil = performance.now() + 2500; }, true);
stageEls.forEach((el, i) => {
  el.tabIndex = 0; el.setAttribute('role', 'button');
  const go = () => { freeUntil = performance.now() + 2500; const r = root.getBoundingClientRect(); scrollTo({ top: scrollY + r.top + (r.height - pin.clientHeight) * (STAGE_U[i] + 0.02), behavior: reduce ? 'auto' : 'smooth' }); };
  el.addEventListener('click', go);
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
});

function request() { if (!raf) raf = requestAnimationFrame(frame); }
function frame(t) {
  raf = 0;
  if (!src || !set) return;
  const dt = Math.min(100, lastT ? t - lastT : 16.7); lastT = t;
  if (cur !== goal) {
    dir = goal > cur ? 1 : -1;
    let step = (goal - cur) * (1 - Math.exp(-dt / EASE_MS));
    const boost = performance.now() < freeUntil ? 4 : 1;
    let lim = 3 * dt / 1000 * boost;
    if (Math.abs(step) > lim) step = Math.sign(step) * lim;
    // следующий кадр по пути не распакован, но скачан: не быстрее распаковки
    const nx = Math.round((cur + step) * (set.n - 1));
    if (!video && !cache.has(nx) && gopBuf[Math.floor(nx / src.gop)]) {
      lim = MAX_RATE * dt / 1000 * boost;
      if (Math.abs(step) > lim) step = Math.sign(step) * lim;
    }
    cur += step;
    if (Math.abs(goal - cur) < 0.0002) cur = goal;
  }
  const exact = (cur !== shownP || dirty || video) ? draw(cur) : true;
  shownP = cur; stages(cur);
  net(); pump();
  if (cur !== goal || (video && !exact)) request(); else lastT = 0;
}
// этапы и полоски работают и до загрузки ролика
function onScroll() {
  goal = readScroll();
  if (!src) { stages(goal); return; }
  request(); pump();
}
if (!reduce) addEventListener('scroll', onScroll, { passive: true });
onScroll();

// размер сцены меняется (поворот, Telegram раскрылся на весь экран): холст под новый размер
let rq = 0;
new ResizeObserver(() => { cancelAnimationFrame(rq); rq = requestAnimationFrame(() => { if (pin.clientWidth !== vw || pin.clientHeight !== vh) resize(); }); }).observe(pin);

// замеры для проверки
window.__wow = {
  progress: () => cur, shown: () => shownIdx, total: () => (set ? set.n : 0),
  mode: () => (video ? 'video' : decoder ? 'webcodecs' : 'none'), src: () => src && src.file,
  loaded: () => gopNet.filter((v) => v === 2).length + '/' + gops.length, keys: () => keyNet.filter((v) => v === 2).length,
  cached: () => cache.size, canvas: () => [canvas.width, canvas.height],
};
})();
