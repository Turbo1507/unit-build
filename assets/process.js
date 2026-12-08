/* блок Process: страница листается как обычно. Каждый этап — строка с кадром;
   когда кадр этапа въехал в экран, один раз играет ролик от прошлого этапа к этому.
   Ролик не успел скачаться, «меньше движения» или экономия трафика — сразу кадр этапа */
(function () {
  const list = document.querySelector('#process .pr');
  if (!list) return;
  const rows = [...list.querySelectorAll('.pr-row')];
  const BASE = list.dataset.base || '';
  const phone = matchMedia('(max-width: 599px)');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches ||
    !!(navigator.connection && navigator.connection.saveData);

  // точки выносок в долях кадра рендера; кадр вписан как object-fit:cover с этой точкой фокуса
  const SETS = {
    d: { w: 1920, h: 1080, focus: [0.6, 0.55], at: [
      {}, { frame: [0.6, 0.32] }, { walls: [0.8, 0.62], roof: [0.42, 0.22] }, { glazing: [0.495, 0.63] },
    ] },
    m: { w: 900, h: 1950, focus: [0.5, 0.46], at: [
      {}, { frame: [0.5, 0.4] }, { walls: [0.82, 0.55], roof: [0.3, 0.37] }, { glazing: [0.4, 0.58] },
    ] },
  };
  let kind = phone.matches ? 'm' : 'd';
  const pos = () => SETS[kind].focus.map((f) => f * 100 + '%').join(' ');

  function place(row) {
    const s = SETS[kind], W = row.m.clientWidth, H = row.m.clientHeight;
    const k = Math.max(W / s.w, H / s.h), dw = s.w * k, dh = s.h * k;
    const ox = (W - dw) * s.focus[0], oy = (H - dh) * s.focus[1];
    const at = s.at[row.i] || {};
    row.m.querySelectorAll('.lbl').forEach((l) => {
      const p = at[l.dataset.k];
      if (!p) { l.classList.remove('on'); return; }
      const x = ox + p[0] * dw, y = oy + p[1] * dh;
      l.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
      // в невысоком кадре линия короче, чтобы подпись не ушла за верх
      const st = Math.max(24, Math.min(kind === 'm' ? 44 : 56, Math.round(y - 36)));
      l.style.setProperty('--st', st + 'px');
      // у правого края подпись уходит влево от линии
      l.classList.toggle('flip', x > W - 150);
      l.classList.toggle('on', !row.classList.contains('wait'));
    });
  }

  function finish(row) {
    clearTimeout(row.guard);
    row.classList.remove('wait');
    row.state = 'done';
    place(row);
    // свой кадр проявился под последним кадром ролика — ролик можно убрать
    if (row.v) setTimeout(() => row.v && row.v.classList.remove('on'), 500);
  }

  function play(row) {
    if (row.state !== 'wait') return;
    const v = row.v;
    if (!v || v.readyState < 3) {
      // ролик ещё в пути: ждём совсем недолго, потом просто показываем кадр этапа
      row.state = 'waitclip';
      const go = () => { if (row.state === 'waitclip') { row.state = 'wait'; v && v.readyState >= 3 ? play(row) : finish(row); } };
      if (v) v.addEventListener('canplay', go, { once: true });
      row.guard = setTimeout(go, 700);
      return;
    }
    row.state = 'play';
    v.currentTime = 0;
    v.onended = () => finish(row);
    // ролик застрял (сеть, вкладка в фоне) — встаём на кадр этапа
    row.guard = setTimeout(() => finish(row), (v.duration || 2) * 1000 + 1500);
    const pr = v.play();
    if (pr) pr.then(() => v.classList.add('on'), () => finish(row)); else v.classList.add('on');
  }

  function setup() {
    rows.forEach((row, i) => {
      row.i = i;
      row.m = row.querySelector('.pr-m');
      row.querySelectorAll('.pr-still img').forEach((im) => { im.style.objectPosition = pos(); });
      if (i === 0 || calm) { row.state = 'done'; return; }
      // под своим кадром лежит кадр прошлого этапа: с него начинается ролик
      const prev = rows[i - 1].querySelector('.pr-own').cloneNode(true);
      prev.className = 'pr-still pr-prev';
      prev.querySelector('img').alt = '';
      row.m.insertBefore(prev, row.m.firstChild);
      const v = document.createElement('video');
      v.className = 'pr-clip';
      v.muted = true; v.playsInline = true; v.preload = 'none';
      v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('aria-hidden', 'true');
      v.style.objectPosition = pos();
      v.dataset.src = BASE + kind + '-' + i + (i + 1) + '.mp4';
      row.m.insertBefore(v, row.m.querySelector('.pr-labels'));
      row.v = v;
      row.state = 'wait';
      row.classList.add('wait');
    });
    rows.forEach(place);
  }
  setup();

  if (!('IntersectionObserver' in window)) { rows.forEach(finish); return; }
  // ролик качается, когда его строка в экране от нас
  const near = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    const row = e.target, v = row.v;
    if (v && !v.src) { v.preload = 'auto'; v.src = v.dataset.src; v.load(); }
    near.unobserve(row);
  }), { rootMargin: '0px 0px 100% 0px' });
  // играет, когда кадр виден больше чем наполовину
  const seen = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    const row = e.target.closest('.pr-row');
    play(row);
    seen.unobserve(e.target);
  }), { threshold: 0.6 });
  rows.forEach((row) => { if (row.state === 'wait') { near.observe(row); seen.observe(row.m); } });

  // поворот или смена ширины: выноски на место; сменился набор кадров — ролики уже не к месту, показываем кадры
  let lastW = innerWidth;
  addEventListener('resize', () => {
    if (innerWidth === lastW) return;
    lastW = innerWidth;
    const k = phone.matches ? 'm' : 'd';
    if (k !== kind) {
      kind = k;
      rows.forEach((row) => {
        row.querySelectorAll('.pr-still img').forEach((im) => { im.style.objectPosition = pos(); });
        if (row.state !== 'done') { if (row.v) row.v.pause(); finish(row); }
      });
    }
    rows.forEach(place);
  });
})();
