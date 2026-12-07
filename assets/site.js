(function () {
  // :active на iOS срабатывает только при слушателе касаний
  document.addEventListener('touchstart', function () {}, { passive: true });
  var root = document.documentElement;
  // высота экрана в px один раз и только при смене ширины: в Telegram и Safari страница не дёргается
  // --lvh: высота экрана со спрятанной панелью Safari, тоже замер один раз; низкий экран — класс, а не @media (max-height)
  var probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;top:0;left:0;width:0;height:100vh;height:100lvh;visibility:hidden;pointer-events:none';
  function setVh() {
    root.style.setProperty('--vh', innerHeight / 100 + 'px');
    document.body.appendChild(probe);
    root.style.setProperty('--lvh', Math.max(innerHeight, probe.offsetHeight) / 100 + 'px');
    probe.remove();
    root.classList.toggle('vh-720', innerHeight <= 720);
  }
  setVh();
  var lastW = innerWidth;
  addEventListener('resize', function () { if (innerWidth !== lastW) { lastW = innerWidth; setVh(); } });
})();

// шапка: прозрачная только в самом верху, чуть прокрутили, и она светлая, иначе белый заголовок сливается с текстом шапки
(function () {
  var h = document.querySelector('.hdr');
  if (!h || !document.querySelector('.hero')) return;
  // над тёмной сценой блока Process шапка тоже прозрачная с белым текстом
  var dark = [].slice.call(document.querySelectorAll('.wow'));
  function upd() {
    var over = scrollY < 4;
    for (var i = 0; i < dark.length && !over; i++) { var r = dark[i].getBoundingClientRect(); over = r.top <= 0 && r.bottom >= 64; }
    h.classList.toggle('is-over', over);
  }
  addEventListener('scroll', upd, { passive: true }); upd();
})();

// галерея первого экрана: смена раз в 5,5 с, точки переключают, пауза при скрытой вкладке и при «меньше движения»
(function () {
  var slides = [].slice.call(document.querySelectorAll('.hero-slide'));
  var caps = [].slice.call(document.querySelectorAll('.hero-cap'));
  var dots = document.querySelector('.hero-dots');
  if (slides.length < 2 || !dots) return;
  var label = dots.getAttribute('aria-label') || '';
  slides.forEach(function (_, i) {
    var b = document.createElement('button');
    b.type = 'button'; b.dataset.i = i;
    b.setAttribute('aria-label', label + ' ' + (i + 1) + ' / ' + slides.length);
    if (!i) b.setAttribute('aria-current', 'true');
    dots.appendChild(b);
  });
  var idx = 0, timer, still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function show(i) {
    idx = i;
    slides.forEach(function (s, k) { s.classList.toggle('on', k === i); });
    caps.forEach(function (c, k) { c.classList.toggle('on', k === i); if (k === i) c.removeAttribute('aria-hidden'); else c.setAttribute('aria-hidden', 'true'); });
    [].forEach.call(dots.children, function (b, k) { if (k === i) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
  }
  function run() { clearInterval(timer); if (still || document.hidden) return; timer = setInterval(function () { show((idx + 1) % slides.length); }, 5500); }
  dots.addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) { show(+b.dataset.i); run(); } });
  document.addEventListener('visibilitychange', run);
  run();
})();

// заявка: проверка у поля, состояния «отправка / принято / ошибка», поле-ловушка уходит на сервер как website
(function () {
  var form = document.getElementById('leadForm');
  if (!form) return;
  var d = form.dataset, el = form.elements;
  var btn = form.querySelector('button[type=submit]'), note = document.getElementById('leadNote');
  var ok = document.getElementById('leadOk');
  var busy = false;

  function mark(inp, msg) {
    var box = document.getElementById(inp.id + 'Err');
    if (msg) { inp.setAttribute('aria-invalid', 'true'); inp.setAttribute('aria-describedby', box.id); box.textContent = msg; }
    else { inp.removeAttribute('aria-invalid'); inp.removeAttribute('aria-describedby'); box.textContent = ''; }
    return !msg;
  }
  function say(t, err) { note.textContent = t || ''; note.classList.toggle('is-err', !!err); }
  function label() { btn.textContent = busy ? d.sending : (el.intent.value === 'meeting' ? d.labelMeeting : d.labelMessage); }

  var rules = {
    name: function () { return el.name.value.trim().length < 2 ? el.name.dataset.err : ''; },
    phone: function () {
      var v = el.phone.value.trim(), digits = v.replace(/\D/g, '');
      if (!v && !el.email.value.trim()) return el.phone.dataset.need;
      if (v && (digits.length < 7 || digits.length > 15 || /[^\d\s()+.-]/.test(v))) return el.phone.dataset.err;
      return '';
    },
    email: function () {
      var v = el.email.value.trim();
      return v && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) ? el.email.dataset.err : '';
    },
    consent: function () { return el.consent.checked ? '' : el.consent.dataset.err; }
  };
  function check(n) { return mark(el[n], rules[n]()); }

  // ошибка у поля гаснет, как только её исправили; телефон и почта зависят друг от друга
  ['name', 'phone', 'email', 'consent'].forEach(function (n) {
    el[n].addEventListener(n === 'consent' ? 'change' : 'input', function () {
      if (el[n].hasAttribute('aria-invalid')) check(n);
      if (n === 'email' && el.phone.hasAttribute('aria-invalid')) check('phone');
      if (note.classList.contains('is-err')) say('');
    });
  });
  [].forEach.call(form.querySelectorAll('input[name=intent]'), function (r) { r.addEventListener('change', label); });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy) return;
    var bad = ['name', 'phone', 'email', 'consent'].filter(function (n) { return !check(n); });
    if (bad.length) { el[bad[0]].focus(); return; }

    var body = new URLSearchParams();
    ['name', 'phone', 'email', 'type', 'location', 'stage', 'size', 'start', 'comment', 'website'].forEach(function (n) { body.append(n, el[n].value.trim()); });
    body.append('intent', el.intent.value);
    body.append('consent', '1');
    body.append('lang', document.documentElement.lang);
    body.append('page', location.href.split('#')[0]);

    busy = true; btn.disabled = true; label(); say('');
    var ctl = window.AbortController ? new AbortController() : null;
    var stop = setTimeout(function () { if (ctl) ctl.abort(); }, 20000);
    fetch(d.endpoint, { method: 'POST', body: body, signal: ctl ? ctl.signal : undefined })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (x) {
          if (r.status === 400 && x && rules[x.error]) throw x.error;
          if (!r.ok) throw 0;
        });
      })
      .then(function () {
        form.reset();
        form.classList.add('is-done'); ok.hidden = false;
        ok.querySelector('h3').focus();
      })
      .catch(function (err) {
        if (typeof err === 'string' && el[err]) { mark(el[err], el[err].dataset.err); el[err].focus(); }
        else say(d.fail, true);
      })
      .then(function () { clearTimeout(stop); busy = false; btn.disabled = false; label(); });
  });

})();

/* переход по якорю: блок, который влезает в экран, встаёт целиком, ближе к середине, но не выше своего фона;
   высокий блок встаёт заголовком под шапку с отступом 40 (на телефоне 24) */
(function () {
  var hdr = document.querySelector('.hdr');
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)');

  function spot(el) {
    var box = el.querySelector(':scope > .container') || el;
    var top0 = hdr ? hdr.offsetHeight : 0;
    var gap = innerWidth < 600 ? 24 : 40;
    var r = box.getBoundingClientRect();
    var free = innerHeight - top0;
    var room = r.top - el.getBoundingClientRect().top;
    var y = scrollY + r.top - top0 - (r.height + gap * 2 <= free ? Math.max(gap, Math.min((free - r.height) / 2, room)) : gap);
    return Math.max(0, Math.min(Math.round(y), document.documentElement.scrollHeight - innerHeight));
  }
  function target(hash) {
    if (!hash || hash === '#' || hash === '#top') return null;
    try { return document.getElementById(decodeURIComponent(hash.slice(1))); } catch (e) { return null; }
  }

  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[href^="#"]');
    if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var hash = a.getAttribute('href'), el = target(hash);
    if (!el && hash !== '#top' && hash !== '#') return;
    e.preventDefault();
    scrollTo({ top: el ? spot(el) : 0, behavior: calm && calm.matches ? 'auto' : 'smooth' });
    if (history.pushState) history.pushState(null, '', el ? hash : location.pathname + location.search);
    if (el) {
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.focus({ preventScroll: true });
    }
  });

  /* открыли ссылку с #якорем или вернулись «назад»: ставим блок так же, без анимации */
  var touched = false;
  ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(function (ev) {
    addEventListener(ev, function () { touched = true; }, { once: true, passive: true });
  });
  function place() {
    var el = target(location.hash);
    if (el && !touched) scrollTo({ top: spot(el), behavior: 'auto' });
  }
  if (location.hash.length > 1) addEventListener('load', function () { place(); setTimeout(place, 500); });
  addEventListener('popstate', function () { touched = false; place(); });
})();

// заявка на телефоне: необязательные поля по кнопке, чтобы форма входила в экран
(function () {
  var b = document.getElementById('lfMoreBtn'), m = document.getElementById('lfMore');
  if (!b || !m) return;
  b.addEventListener('click', function () {
    var on = !m.classList.contains('open');
    m.classList.toggle('open', on); b.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (on) { var f = m.querySelector('select,input'); if (f) f.focus({ preventScroll: true }); }
  });
})();

// появление при прокрутке (как на BSO): заголовки и лиды по одному, сетки карточек целиком, карточки внутри по очереди
(function () {
  if (!('IntersectionObserver' in window)) { document.documentElement.classList.remove('js'); return; }
  var one = document.querySelectorAll('.sec .h2, .sec .lead, .facts, .gc');
  var grp = document.querySelectorAll('.media, .prj-list, .stages, .upd-list, .team, .gc-grid, .ints');
  var io = new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
  }, { threshold: 0.14 });
  [].forEach.call(one, function (el) { el.classList.add('rv'); io.observe(el); });
  [].forEach.call(grp, function (el) {
    el.classList.add('rv-g');
    // шаг задержки внутри видимого ряда, не больше четырёх
    [].forEach.call(el.children, function (c, i) { c.style.setProperty('--i', i % 4); });
    io.observe(el);
  });
})();

(function () {
  function addBar(track) {
    var box = document.createElement('div');
    box.className = 'sbar';
    box.setAttribute('aria-hidden', 'true');
    box.innerHTML = '<span class="sbar-in"><i></i></span>';
    track.after(box);
    var line = box.firstChild, thumb = line.firstChild;
    function max() { return track.scrollWidth - track.clientWidth; }
    function sync() {
      var m = max(), part = Math.min(1, track.clientWidth / track.scrollWidth);
      var pos = m > 0 ? Math.min(1, track.scrollLeft / m) : 0;
      thumb.style.width = part * 100 + '%';
      thumb.style.left = pos * (1 - part) * 100 + '%';
    }
    function rebuild() { box.hidden = max() < 2; sync(); }
    function seek(e) {
      var r = line.getBoundingClientRect(), tw = thumb.getBoundingClientRect().width;
      var p = Math.max(0, Math.min(1, (e.clientX - r.left - tw / 2) / Math.max(1, r.width - tw)));
      track.scrollTo({ left: p * max() });
    }
    box.addEventListener('pointerdown', function (e) { box.setPointerCapture(e.pointerId); track.style.scrollSnapType = 'none'; seek(e); });
    box.addEventListener('pointermove', function (e) { if (box.hasPointerCapture(e.pointerId)) seek(e); });
    function up() { track.style.scrollSnapType = ''; }
    box.addEventListener('pointerup', up);
    box.addEventListener('pointercancel', up);
    var raf = 0;
    track.addEventListener('scroll', function () { cancelAnimationFrame(raf); raf = requestAnimationFrame(sync); }, { passive: true });
    var w = innerWidth;
    addEventListener('resize', function () { if (innerWidth !== w) { w = innerWidth; rebuild(); } });
    addEventListener('load', rebuild);
    rebuild();
  }
  [].forEach.call(document.querySelectorAll('.rail'), addBar);
})();
