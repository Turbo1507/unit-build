/* блок Process: четыре остановки. На каждой чёткий кадр рендера с выносками,
   между соседними этапами вперёд играет короткий ролик; назад и через этап — плавная смена кадра.
   Кадр этапа всегда под роликом: на медленной сети картинка не замирает, просто без ролика. */
(function () {
  const root = document.getElementById('process');
  if (!root) return;
  const pin = root.querySelector('.wow-pin');
  const media = root.querySelector('.wow-media');
  const stills = [...root.querySelectorAll('.wow-still')];
  const steps = [...root.querySelectorAll('#wow-stages li')];
  const lbls = {};
  root.querySelectorAll('.lbl').forEach((l) => { lbls[l.dataset.k] = l; });
  const N = stills.length;
  const BASE = (root.dataset.base || '') + 'stages/';
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const tall = matchMedia('(max-aspect-ratio: 3/4)');

  // точки выносок в долях кадра рендера; кадр вписан как object-fit:cover с этой точкой фокуса
  const SETS = {
    d: { w: 1920, h: 1080, focus: [0.6, 0.55], at: [
      {},
      { frame: [0.6, 0.32] },
      { walls: [0.8, 0.62], roof: [0.42, 0.22] },
      { glazing: [0.495, 0.63] },
    ] },
    m: { w: 900, h: 1950, focus: [0.5, 0.46], at: [
      {},
      { frame: [0.5, 0.4] },
      { walls: [0.82, 0.55], roof: [0.3, 0.37] },
      { glazing: [0.4, 0.58] },
    ] },
  };
  let kind = tall.matches ? 'm' : 'd';
  stills.forEach((p) => { p.querySelector('img').style.objectPosition = SETS[kind].focus.map((f) => f * 100 + '%').join(' '); });

  /* ---------- ролики переходов ---------- */
  const clips = [];
  function makeClips() {
    clips.forEach((v) => v.remove());
    clips.length = 0;
    for (let i = 0; i < N - 1; i++) {
      const v = document.createElement('video');
      v.className = 'wow-clip';
      v.muted = true; v.playsInline = true; v.preload = 'none';
      v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('aria-hidden', 'true');
      v.style.objectPosition = SETS[kind].focus.map((f) => f * 100 + '%').join(' ');
      v.dataset.src = BASE + kind + '-' + (i + 1) + (i + 2) + '.mp4';
      v.ready = false;
      v.addEventListener('canplaythrough', () => { v.ready = true; loadNext(); }, { once: true });
      media.appendChild(v);
      clips.push(v);
    }
  }
  // качаем по одному и по порядку, когда блок близко: первому экрану сайта канал не перебиваем
  let near = false;
  function loadNext() {
    if (!near || still.matches) return;
    // сначала все кадры этапов, ролики потом: без кадра этапу нечего показать, без ролика есть
    if (!stills.every((_, i) => ready(i))) { eager(); return; }
    const v = clips.find((c) => !c.src);
    if (!v || clips.some((c) => c.src && !c.ready)) return;
    v.preload = 'auto'; v.src = v.dataset.src; v.load();
  }

  /* ---------- кадры этапов ---------- */
  const img = (i) => stills[i].querySelector('img');
  const ready = (i) => img(i).complete && img(i).naturalWidth > 0;
  // кадры начинают качаться вскоре после загрузки страницы, а не когда блок уже на экране
  function eager() { stills.forEach((p, i) => { if (img(i).loading !== 'eager') img(i).loading = 'eager'; }); }
  stills.forEach((p, i) => img(i).addEventListener('load', () => { loadNext(); if (target === i && shown !== i && !playing) showStill(i); }));
  const saveData = !!(navigator.connection && navigator.connection.saveData);
  const early = () => { if (!saveData) setTimeout(eager, 1200); };
  if (document.readyState === 'complete') early(); else addEventListener('load', early, { once: true });

  /* ---------- выноски ---------- */
  function placeLabels(i) {
    const s = SETS[kind], W = pin.clientWidth, H = pin.clientHeight;
    const k = Math.max(W / s.w, H / s.h), dw = s.w * k, dh = s.h * k;
    const ox = (W - dw) * s.focus[0], oy = (H - dh) * s.focus[1];
    const at = s.at[i] || {};
    for (const key in lbls) {
      const l = lbls[key], p = at[key];
      if (!p) { l.classList.remove('on'); continue; }
      const x = ox + p[0] * dw, y = oy + p[1] * dh;
      l.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
      // подпись у правого края уходит влево от линии
      l.classList.toggle('flip', x > W - 160);
      l.classList.add('on');
    }
  }
  function hideLabels() { for (const k in lbls) lbls[k].classList.remove('on'); }

  /* ---------- показ этапа ---------- */
  let shown = 0, target = 0, playing = null, guard = 0;
  function showStill(i) {
    // кадр ещё не пришёл: остаётся предыдущий, сменится по загрузке
    if (!ready(i)) { eager(); return; }
    stills.forEach((p, k) => p.classList.toggle('on', k === i));
    shown = i;
    placeLabels(i);
  }
  function stopClip() {
    clearTimeout(guard);
    if (playing) { playing.classList.remove('on'); playing.pause(); playing = null; }
  }
  function go() {
    if (playing) return;
    if (target === shown) return;
    const v = clips[shown];
    if (target === shown + 1 && v && v.ready && !still.matches) {
      playing = v; hideLabels();
      const to = target;
      v.to = to;
      const done = () => { if (playing !== v) return; showStill(to); stopClip(); go(); };
      v.currentTime = 0;
      v.onended = done;
      // ролик не доиграл (сеть, вкладка в фоне) — встаём на кадр этапа
      guard = setTimeout(done, (v.duration || 2) * 1000 + 1500);
      const pr = v.play();
      if (pr) pr.then(() => { if (playing === v) v.classList.add('on'); }, () => { stopClip(); showStill(to); go(); });
      else v.classList.add('on');
      return;
    }
    showStill(target);
  }

  /* ---------- прокрутка ---------- */
  function progress() {
    const r = root.getBoundingClientRect(), len = root.offsetHeight - pin.clientHeight;
    return len > 0 ? Math.min(1, Math.max(0, -r.top / len)) : 0;
  }
  function onScroll() {
    if (still.matches) return;
    const p = progress() * N;
    const i = Math.min(N - 1, Math.floor(p));
    steps.forEach((li, k) => {
      li.classList.toggle('on', k === i);
      li.classList.toggle('done', k < i);
      li.style.setProperty('--f', k < i ? 1 : k > i ? 0 : Math.min(1, p - i));
    });
    if (i !== target) {
      target = i;
      // пока шёл ролик, зритель уехал на другой этап — ролик бросаем
      if (playing && playing.to !== i) { stopClip(); showStill(i); }
      go();
    }
  }
  let raf = 0;
  addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(onScroll); }, { passive: true });

  // нажали на этап — едем к его началу; без анимации движения просто показываем кадр
  steps.forEach((li, k) => {
    li.tabIndex = 0;
    li.setAttribute('role', 'button');
    const pick = () => {
      if (still.matches) {
        target = k; showStill(k);
        steps.forEach((s, j) => { s.classList.toggle('on', j === k); s.classList.toggle('done', j < k); s.style.setProperty('--f', j <= k ? 1 : 0); });
        return;
      }
      const len = root.offsetHeight - pin.clientHeight;
      scrollTo({ top: root.getBoundingClientRect().top + scrollY + len * (k + 0.08) / N, behavior: 'smooth' });
    };
    li.addEventListener('click', pick);
    li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
  });

  new IntersectionObserver((es) => {
    near = es.some((e) => e.isIntersecting);
    if (near) { eager(); loadNext(); }
  }, { rootMargin: '0px 0px 100% 0px' }).observe(root);

  // смена ширины или поворот: выноски на место, ролики под новую форму экрана
  let lastW = innerWidth;
  addEventListener('resize', () => {
    if (innerWidth === lastW) return;
    lastW = innerWidth;
    const k = tall.matches ? 'm' : 'd';
    if (k !== kind) {
      kind = k; stopClip(); makeClips(); loadNext();
      stills.forEach((p) => { p.querySelector('img').style.objectPosition = SETS[kind].focus.map((f) => f * 100 + '%').join(' '); });
    }
    placeLabels(shown);
  });

  makeClips();
  steps[0] && steps[0].classList.add('on');
  showStill(0);
  onScroll();
})();
