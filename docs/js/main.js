(function () {
  'use strict';
  var d = document, root = d.documentElement;
  var $ = function (s, c) { return (c || d).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || d).querySelectorAll(s)); };
  var still = matchMedia('(prefers-reduced-motion: reduce)');
  var narrow = matchMedia('(max-width: 760px)');
  var lang = 'en';

  /* ---------- missing art keeps the sky backdrop instead of a broken image ---------- */
  $$('picture img').forEach(function (img) {
    function miss() { img.closest('picture').classList.add('missing'); }
    if (img.complete && !img.naturalWidth && img.loading !== 'lazy') miss();
    img.addEventListener('error', miss);
  });

  /* ---------- language ---------- */
  function get(key) {
    return key.split('.').reduce(function (o, k) { return o && o[k]; }, window.AO_COPY[lang]);
  }
  var toy;
  function setLang(next) {
    lang = next === 'es' ? 'es' : 'en';
    root.lang = lang;
    $$('[data-i18n]').forEach(function (el) { var v = get(el.dataset.i18n); if (typeof v === 'string') el.textContent = v; });
    $$('[data-i18n-alt]').forEach(function (el) { el.alt = get(el.dataset.i18nAlt); });
    $$('[data-i18n-label]').forEach(function (el) { el.setAttribute('aria-label', get(el.dataset.i18nLabel)); });
    if (toy && window.mountLieToy) window.mountLieToy(toy, lang);
    try { localStorage.setItem('ao-lang', lang); } catch (e) { /* private mode */ }
    measure();
  }
  var langBtn = $('[data-lang]');
  langBtn.addEventListener('click', function () {
    setLang(lang === 'en' ? 'es' : 'en');
    if ($('main').animate) $('main').animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 220, easing: 'ease' });
  });

  /* ---------- copy buttons: the label flips to a drawn check, or explains the failure ---------- */
  $$('[data-copy]').forEach(function (btn) {
    var timer, cmdBox = btn.parentNode, note;
    function show(ok) {
      clearTimeout(timer);
      if (note) { note.remove(); note = null; }
      btn.dataset.state = ok ? 'ok' : '';
      $('#say').textContent = get(ok ? 'ui.copied' : 'ui.copyFailed');
      if (!ok) {
        note = d.createElement('p');
        note.className = 'copy-note';
        note.textContent = get('ui.copyFailed');
        cmdBox.after(note);
        var range = d.createRange();
        range.selectNodeContents($('code', cmdBox));
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      }
      timer = setTimeout(function () {
        btn.dataset.state = '';
        $('#say').textContent = '';
        if (note) { note.remove(); note = null; }
      }, ok ? 2200 : 6000);
    }
    btn.addEventListener('click', function () {
      var text = $('code', cmdBox).textContent;
      if (!navigator.clipboard) return show(false);
      navigator.clipboard.writeText(text).then(function () { show(true); }, function () { show(false); });
    });
  });

  /* ---------- the toy ---------- */
  var toyHost = $('#lie');
  function mountToy() {
    if (toy || !window.mountLieToy) return;
    toyHost.textContent = '';
    toy = toyHost;
    window.mountLieToy(toy, lang);
  }
  mountToy(); /* far below the fold, so mounting now keeps later anchors from moving */

  /* ---------- hero flight: a long pinned scroll plays pre-rendered frames ---------- */
  var hero = $('#hero'), stage = $('.stage', hero), canvas = $('canvas', hero), ctx = canvas.getContext('2d', { alpha: false });
  var beatEls = $$('.beats li', hero), beats = hero.dataset.beats.split(',').map(Number);
  var saveData = navigator.connection && navigator.connection.saveData;
  var target = 0, cur = 0, last = 0, raf = 0, lastY = -1, dirty = true, repaint = true;
  var HOLD = +hero.dataset.hold || 1; /* share of the scroll that plays frames; the last one rests after it */
  var shown = '', heroFade = -1, beat = -2, interacted = false, sets = {};
  function setFor() {
    var key = narrow.matches ? 'm' : 'd';
    if (!sets[key]) sets[key] = {
      dir: narrow.matches ? 'fly2-m' : hero.dataset.dir, total: +(narrow.matches ? hero.dataset.framesM : hero.dataset.frames) || 0,
      decodeWidth: narrow.matches ? 450 : 1080, maxDpr: narrow.matches ? 1 : 1.5, blend: false,
      frames: [], queue: null, rest: null, active: 0, ready: false, version: 0
    };
    return sets[key];
  }
  var flying = function () { return setFor().total > 1 && !still.matches && !saveData; };

  function url(set, i) {
    var n = String(i + +hero.dataset.first);
    while (n.length < +hero.dataset.pad) n = '0' + n;
    return 'assets/frames/' + set.dir + '/' + n + '.' + hero.dataset.ext;
  }
  /* Frames are fetched in two passes, then all decoded off the main thread at screen size and kept.
     Decoding while scrubbing was measured to drop a slow phone to about 10 frames a second. */
  var KEEP = 4;
  function load() {
    if (!flying()) return;
    var set = setFor();
    if (!set.queue) {
      set.queue = []; set.rest = []; set.blobs = []; set.todo = []; set.decoding = 0;
      for (var i = 0; i < set.total; i++) (i % KEEP === 0 || i === set.total - 1 ? set.queue : set.rest).push(i);
      set.keys = set.queue.slice();
    }
    pump(set);
  }
  function pump(set) {
    if (interacted && set.ready && set.rest.length) { set.queue = set.queue.concat(set.rest); set.rest = []; }
    while (set.active < 4 && set.queue.length) one(set, set.queue.shift());
  }
  function one(set, i) {
    set.active++;
    function done() { set.active--; pump(set); decodeNext(set); }
    fetch(url(set, i)).then(function (r) { if (!r.ok) throw new Error(r.status); return r.blob(); })
      .then(function (blob) { set.blobs[i] = blob; set.todo.push(i); done(); }, done);
  }
  function decodeNext(set) {
    while (set.decoding < 2 && set.todo.length) (function (i) {
      var blob = set.blobs[i], opts = { resizeWidth: set.decodeWidth, resizeQuality: 'medium' };
      set.blobs[i] = null;
      set.decoding++;
      function done() {
        set.decoding--;
        if (!set.ready && set.keys.every(function (j) { return set.frames[j]; })) { set.ready = true; pump(set); }
        repaint = true; kick(); decodeNext(set);
      }
      createImageBitmap(blob, opts).then(function (bmp) { set.frames[i] = bmp; set.version++; done(); }, done);
    })(set.todo.shift());
  }
  /* posters further down are fetched and decoded before they are needed, not while scrolling into them */
  var posted = false;
  function predecode() {
    if (posted) return;
    posted = true;
    var queue = $$('.chapter .art img');
    (function next() {
      var img = queue.shift();
      if (!img) return;
      img.loading = 'eager';
      (img.decode ? img.decode() : Promise.resolve()).then(next, next);
    })();
  }

  function draw(p) {
    var set = setFor();
    if (!flying() || !set.ready) { put(canvas, 'opacity', '0'); return; }
    var x = clamp(p / HOLD) * (set.total - 1), lo = Math.floor(x), hi = Math.ceil(x);
    while (lo > 0 && !set.frames[lo]) lo--;
    while (hi < set.total - 1 && !set.frames[hi]) hi++;
    var a = set.frames[lo] || set.frames[hi], b = set.frames[hi];
    if (!a) return;
    /* the sharper poster stays at rest; the canvas fades over it as the flight starts */
    put(canvas, 'opacity', String(Math.round(clamp(p / 0.025) * 100) / 100));
    var mix = hi > lo ? clamp((x - lo) / (hi - lo)) : 0;
    if (!set.blend && mix >= 0.5 && b) a = b;
    if (hi - lo > 1) mix = Math.round(mix); /* far neighbours are never blended */
    var key = lo + ':' + hi + ':' + mix.toFixed(2) + ':' + set.version + ':' + canvas.width;
    if (key === shown) return;
    shown = key;
    cover(a, 1);
    if (set.blend && b && b !== a && mix > 0.01) cover(b, mix);
  }
  function cover(img, alpha) {
    var w = canvas.width, h = canvas.height, nw = img.width, nh = img.height;
    var s = Math.max(w / nw, h / nh);
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, (w - nw * s) / 2, (h - nh * s) / 2, nw * s, nh * s);
  }
  function size() {
    var cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (!cw) return;
    /* never more pixels than the frames have */
    var set = setFor(), k = Math.min(devicePixelRatio || 1, set.maxDpr, set.decodeWidth / cw);
    var w = Math.round(cw * k), h = Math.round(ch * k);
    if (w !== canvas.width || h !== canvas.height) { canvas.width = w; canvas.height = h; shown = ''; }
  }
  function paint(p) {
    draw(p);
    var fly = flying();
    var f = fly ? Math.round(clamp((p - 0.025) / 0.1) * 1000) / 1000 : 0;
    if (f !== heroFade) {
      heroFade = f;
      hero.style.setProperty('--hf', f);
      hero.classList.toggle('away', f > 0.9);
      hero.classList.toggle('moving', f > 0);
    }
    var at = -1;
    if (fly) for (var i = 0; i < beats.length; i++) if (p >= beats[i]) at = i;
    if (at !== beat) { beat = at; beatEls.forEach(function (el, i) { el.classList.toggle('on', i === at); }); }
  }

  /* ---------- the tube, and the one ticket that rides it ---------- */
  var journey = $('.journey'), tube = $('.tube'), paths = $$('path', tube);
  var chapters = $$('.chapter'), rider = $('.rider'), stampEl = $('.stamp', rider);
  var art = $('.hero picture img'), gateState = '', stampNow = 'QUEUED';
  var vh = 1, vw = 1, heroH = 1, pinAt = 0, jTop = 0, jH = 1, geo = [], G = {}, samples = [], riderShown = false, ticker = false;

  /* the lit part of the tube is revealed by sliding a clip, so scrolling never repaints the SVG */
  var lit = d.createElement('div'), head = d.createElement('i'), litSvg = tube.cloneNode(false);
  lit.className = 'tube-lit'; head.className = 'tube-head';
  lit.setAttribute('aria-hidden', 'true'); head.setAttribute('aria-hidden', 'true');
  litSvg.setAttribute('class', 'tube'); litSvg.appendChild(paths[2]);
  if (paths[3]) paths[3].remove();
  lit.appendChild(litSvg); journey.appendChild(lit); journey.appendChild(head);
  paths = [paths[0], paths[1], paths[2]];

  function clamp(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smooth(t) { return t * t * (3 - 2 * t); }
  var EASE = 'cubic-bezier(.16,1,.3,1)', STAMP_EASE = 'cubic-bezier(.3,1.7,.45,1)';
  /* write a style only when it changes */
  function put(el, prop, v) {
    var k = '_' + prop;
    if (el[k] === v) return;
    el[k] = v;
    if (prop.charAt(0) === '-') el.style.setProperty(prop, v); else el.style[prop] = v;
  }
  /* layout position without transforms */
  function docPos(el) {
    var x = 0, y = 0;
    for (var n = el; n; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
    return { x: x, y: y };
  }

  /* pin an overlay to a point of its poster, following object-fit: cover at any size */
  function spot(fig, pair) {
    var img = $('img', fig), set = pair.split('|')[narrow.matches ? 1 : 0].split(',');
    var w = img.offsetWidth, h = img.offsetHeight;
    var nw = narrow.matches ? 1080 : 2400, nh = 1350;
    var pos = getComputedStyle(img).objectPosition.split(' ');
    var s = Math.max(w / nw, h / nh), iw = nw * s, ih = nh * s;
    return { x: (w - iw) * parseFloat(pos[0]) / 100 + set[0] * iw, y: (h - ih) * parseFloat(pos[1]) / 100 + set[1] * ih };
  }
  var bus = $('.desks .bus'), busPath = $('path', bus), pod = $('.pod', bus), msg = $('.msg', bus), msgText = $('span', msg);
  var notes = $('.review .notes'), note = $('.note', notes), arrows = $$('.arrow path', notes);
  var busPts = [], msgKey = 'x.msg1';
  function place() {
    var fig = bus.parentNode;
    var pts = $$('.desk', bus).map(function (el) {
      var p = spot(fig, el.dataset.at);
      var half = el.offsetWidth / 2 + 8;
      p.x = Math.max(half, Math.min(fig.offsetWidth - half, p.x));
      el.style.left = p.x + 'px'; el.style.top = p.y + 'px';
      return p;
    });
    var a = { x: pts[0].x, y: pts[0].y - 34 }, b = { x: pts[1].x, y: pts[1].y - 34 }, lift = Math.min(110, fig.offsetHeight * 0.16);
    var cx0 = (a.x + b.x) / 2, cy0 = Math.min(a.y, b.y) - lift;
    busPath.setAttribute('d', 'M' + a.x + ' ' + a.y + ' Q' + cx0 + ' ' + cy0 + ' ' + b.x + ' ' + b.y);
    busPts = [];
    for (var i = 0; i <= 60; i++) {
      var t = i / 60, u = 1 - t;
      busPts.push({ x: u * u * a.x + 2 * u * t * cx0 + t * t * b.x, y: u * u * a.y + 2 * u * t * cy0 + t * t * b.y });
    }
    G.msgHalf = {};
    ['x.msg2', 'x.msg1'].forEach(function (k) { msgText.textContent = get(k); G.msgHalf[k] = msg.offsetWidth / 2 + 8; });
    msgKey = msgText.dataset.i18n = 'x.msg1';

    var nf = notes.parentNode;
    $$('[data-at]', notes).forEach(function (el) {
      var p = spot(nf, el.dataset.at);
      el.style.left = p.x + 'px'; el.style.top = p.y + 'px';
    });
    var from = { x: note.offsetLeft + note.offsetWidth + 6, y: note.offsetTop + note.offsetHeight * 0.4 };
    var to = spot(nf, note.dataset.to);
    var cx = to.x, cy = from.y;
    arrows[0].setAttribute('d', 'M' + from.x + ' ' + from.y + ' Q' + cx + ' ' + cy + ' ' + to.x + ' ' + to.y);
    var ang = Math.atan2(to.y - cy, to.x - cx), n = 13;
    arrows[1].setAttribute('d', 'M' + (to.x - n * Math.cos(ang - 0.5)) + ' ' + (to.y - n * Math.sin(ang - 0.5)) + ' L' + to.x + ' ' + to.y +
      ' L' + (to.x - n * Math.cos(ang + 0.5)) + ' ' + (to.y - n * Math.sin(ang + 0.5)));
  }

  /* every layout read lives here; scrolling only uses the cached numbers */
  function measure() {
    root.classList.add('measuring');
    hero.classList.toggle('fly', flying());
    shown = ''; heroFade = -1; beat = -2;
    vh = innerHeight; vw = innerWidth;
    /* a stage taller than the screen scrolls until its foot is in view, then pins */
    var stageH = stage.offsetHeight;
    pinAt = flying() ? Math.max(0, stageH - vh) : 0;
    put(stage, 'top', -pinAt + 'px');
    heroH = Math.max(1, hero.offsetHeight - Math.max(vh, stageH));
    var w = journey.offsetWidth;
    jTop = docPos(journey).y; jH = journey.offsetHeight;
    geo = chapters.map(function (s) {
      var a = $('.art', s), top = docPos(s).y;
      return { id: s.id, top: top, h: s.offsetHeight, art: a, artTop: docPos(a).y, artH: a.offsetHeight };
    });
    var by = {};
    geo.forEach(function (g) { by[g.id] = g; });
    var path;
    samples = [];
    if (narrow.matches) { path = 'M15 0V' + jH; samples.push({ x: 15, y: 0 }, { x: 15, y: jH }); }
    else {
      /* One unbroken tube. Beside the text it runs down the clear middle column; where content is wide
         (verdict, toy, ledger) it moves into the left margin, and it only changes column over artwork. */
      var x = w * 0.5, centre = w * 0.5, R = w * 0.54, L = w * 0.46, side = 34;
      path = 'M' + x + ' 0';
      samples.push({ x: x, y: 0 });
      var move = function (nx, y0, span) {
        path += ' V' + y0 + ' C' + x + ' ' + (y0 + span * 0.55) + ' ' + nx + ' ' + (y0 + span * 0.45) + ' ' + nx + ' ' + (y0 + span);
        for (var i = 0; i <= 24; i++) {
          var t = i / 24, u = 1 - t, c1 = 3 * u * u * t, c2 = 3 * u * t * t;
          samples.push({ x: (u * u * u + c1) * x + (c2 + t * t * t) * nx, y: u * u * u * y0 + c1 * (y0 + span * 0.55) + c2 * (y0 + span * 0.45) + t * t * t * (y0 + span) });
        }
        x = nx;
      };
      var rel = function (g) { return g.top - jTop; };
      var finale = $('.finale');
      move(R, rel(by.card), 260);
      move(L, rel(by.desks), 260);
      move(side, rel(by.gate), by.gate.artH * 0.75);
      move(w * 0.535, rel(by.review), 380);
      move(side, rel(by.hosts), by.hosts.artH * 0.9);
      move(centre, rel(by.join), by.join.artH * 0.55);
      var bottom = docPos(finale).y - jTop + 20;
      path += ' V' + bottom;
      samples.push({ x: x, y: bottom });
    }
    tube.setAttribute('viewBox', '0 0 ' + w + ' ' + jH);
    litSvg.setAttribute('viewBox', '0 0 ' + w + ' ' + jH);
    paths.forEach(function (p) { p.setAttribute('d', path); });
    place();
    var fanAt = docPos(fan), midAt = docPos(mid), box = docPos(toyHost);
    G.fanTop = fanAt.y;
    G.mid = { x: midAt.x + mid.offsetWidth / 2, y: midAt.y + mid.offsetHeight / 2, w: mid.offsetWidth };
    G.toy = { top: box.y, bottom: box.y + toyHost.offsetHeight };
    G.rider = { x: rider.offsetLeft + rider.offsetWidth / 2, y: rider.offsetTop + rider.offsetHeight / 2, w: rider.offsetWidth };
    G.busW = bus.offsetWidth; G.busTop = by.desks.artTop; G.busH = by.desks.artH; G.notesTop = by.review.artTop;
    size();
    /* skip rendering the far-off ledger and footer; their size is the one just measured, so nothing moves */
    [$('.hosts'), $('body > footer')].forEach(function (el) { var cs = getComputedStyle(el);
      el.style.containIntrinsicBlockSize = (el.offsetHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) + 'px'; el.classList.add('cv'); });
    sized = sizeKey();
    root.classList.remove('measuring');
    dirty = repaint = true;
    kick();
    if (ticker) load();
  }
  var pending = 0, sized = '';
  function sizeKey() { var el = $('main'); return el.offsetWidth + 'x' + el.offsetHeight + ':' + innerHeight; }
  function remeasure() {
    clearTimeout(pending);
    pending = setTimeout(function () { if (sizeKey() !== sized) measure(); }, 120);
  }

  var STAMPS = { q: 'QUEUED', c: 'CLAIMED', f: 'NOT VERIFIED', p: 'TESTS PASS', r: 'IN REVIEW', d: 'DONE' };
  function land(el, delay) {
    if (still.matches || !el.animate) return;
    el.animate([{ scale: 1.7, opacity: 0 }, { scale: 1, opacity: 1 }], { duration: 420, delay: delay || 0, easing: STAMP_EASE, fill: 'backwards' });
  }
  function setStamp(k) {
    if (STAMPS[k] === stampNow) return;
    stampNow = stampEl.textContent = STAMPS[k];
    stampEl.className = 'stamp ' + k;
    if (still.matches || !riderShown) return;
    land(stampEl);
    rider.animate([{ transform: 'none' }, { transform: 'translateY(6px)' }, { transform: 'none' }], { duration: 300, delay: 260, easing: 'ease-out' });
  }

  /* the middle ticket of the fan leaves the list and becomes the ticket on the tube */
  var fan = $('.fan'), mid = $('.mid', fan);
  function ride(id, y, show) {
    var wide = vw > 1100 && !still.matches;
    var dx = vw * (id === 'card' ? 0.04 : id === 'gate' ? 0.36 : -0.04);
    var docked = wide && id === 'card', t = 1;
    if (docked) {
      var mx = G.mid.x, my = G.mid.y - y;
      t = clamp((vh * 0.6 - my) / (vh * 0.32));
      var e = smooth(t), dockX = G.rider.x + dx;
      put(rider, 'translate', (lerp(mx - dockX, 0, e) + dx).toFixed(1) + 'px ' + (lerp(my - G.rider.y, 0, e) - Math.sin(Math.PI * e) * 60).toFixed(1) + 'px');
      put(rider, 'scale', lerp(G.mid.w / G.rider.w, 1, e).toFixed(3));
      show = show && t > 0;
    } else {
      put(rider, 'translate', (narrow.matches ? 0 : dx.toFixed(1)) + 'px 0px');
      put(rider, 'scale', '1');
    }
    rider.classList.toggle('flying', docked);
    mid.classList.toggle('gone', wide && !!geo[0] && (id === 'card' ? t > 0 : y > geo[0].top));
    if (show !== riderShown) {
      riderShown = show;
      rider.classList.toggle('show', show);
      if (show && id !== 'card') land(stampEl, 150);
    }
  }

  function page(y) {
    if (!geo.length) return;
    put(art, 'scale', narrow.matches && !still.matches && y < vh * 1.5 ? (1.12 + 0.08 * clamp(y / vh)).toFixed(3) : '');
    /* nothing below the flight needs work while it is still far down the page */
    if (y + vh * 1.2 < jTop) { if (riderShown) { riderShown = false; rider.classList.remove('show'); } mid.classList.remove('gone'); return; }

    var mark = y + vh * 0.62, at = -1;
    for (var i = 0; i < geo.length; i++) if (mark >= geo[i].top) at = i;
    var g = geo[at], id = g ? g.id : '';
    var toyOnScreen = G.toy.top - y < vh * 0.9 && G.toy.bottom - y > vh * 0.25;
    var show = at >= 0 && id !== 'join' && id !== 'hosts' && !toyOnScreen;
    if (narrow.matches) show = at >= 0 && id !== 'join';
    else if (id === 'desks' || id === 'review') show = show && g.artTop + g.artH - y < vh * 0.72;
    ride(id, y, show);
    if (g) {
      var gateDone = id === 'gate' && mark > g.top + g.h * 0.85;
      setStamp(id === 'card' ? 'q' : id === 'desks' ? 'c' : id === 'gate' ? (gateState === 'p' || gateDone ? 'p' : 'f') : id === 'review' ? 'r' : 'd');
    }

    /* the tube fills with light down to the reading line, with one bright capsule at its head */
    var yy = mark - jTop, lo = 0, hi = samples.length - 1;
    while (lo < hi) { var m = (lo + hi + 1) >> 1; if (samples[m].y <= yy) lo = m; else hi = m - 1; }
    var p0 = samples[lo], p1 = samples[Math.min(lo + 1, samples.length - 1)];
    var k = p1.y > p0.y ? clamp((yy - p0.y) / (p1.y - p0.y)) : 0;
    var shift = Math.round(clamp(yy / jH) * jH) - jH;
    put(lit, 'translate', '0px ' + shift + 'px');
    put(litSvg, 'translate', '0px ' + -shift + 'px');
    put(head, 'translate', lerp(p0.x, p1.x, k).toFixed(1) + 'px ' + lerp(p0.y, p1.y, k).toFixed(1) + 'px');
    put(head, 'opacity', yy > 30 && yy < samples[samples.length - 1].y ? '1' : '0');

    if (still.matches) {
      put(fan, '--f', '1');
      geo.forEach(function (c) { put(c.art, 'translate', ''); });
      moveBus(0.5);
      put(arrows[0], 'strokeDashoffset', '0'); put(arrows[1], 'opacity', '1');
      return;
    }
    /* posters drift slower than the page */
    geo.forEach(function (c) {
      if (c.top + c.h - y < -100 || c.top - y > vh + 100) return;
      var off = (c.artTop + c.artH / 2 - y - vh / 2) * -0.06;
      put(c.art, 'translate', '0px ' + Math.max(-40, Math.min(40, off)).toFixed(1) + 'px');
    });
    put(fan, '--f', smooth(clamp((vh - (G.fanTop - y)) / (vh * 0.22))).toFixed(3));
    moveBus(clamp((vh * 0.7 - (G.busTop - y)) / Math.max(1, G.busH * 0.75)));
    var drawn = clamp((vh * 0.6 - (G.notesTop - y)) / (vh * 0.4));
    put(arrows[0], 'strokeDashoffset', (1 - drawn).toFixed(2));
    put(arrows[1], 'opacity', drawn > 0.95 ? '1' : '0');
  }
  /* one message goes over, the answer comes back */
  function moveBus(p) {
    var back = p > 0.5, t = smooth(clamp(back ? (p - 0.55) / 0.4 : (p - 0.05) / 0.4));
    var x = (back ? 1 - t : t) * (busPts.length - 1), i = Math.min(Math.floor(x), busPts.length - 2), a = busPts[i], b = busPts[i + 1];
    var px = lerp(a.x, b.x, x - i), py = lerp(a.y, b.y, x - i);
    var key = back ? 'x.msg2' : 'x.msg1', half = G.msgHalf[key];
    put(pod, 'translate', px.toFixed(1) + 'px ' + py.toFixed(1) + 'px');
    put(msg, 'translate', Math.max(half, Math.min(G.busW - half, px)).toFixed(1) + 'px ' + py.toFixed(1) + 'px');
    if (key !== msgKey) {
      msgKey = msgText.dataset.i18n = key;
      msgText.textContent = get(key);
      if (!still.matches) msg.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220 });
    }
  }

  /* ---------- one loop. it runs after a scroll and while the flight is catching up, then stops ---------- */
  function frame(now) {
    raf = 0;
    var y = scrollY, dt = last ? Math.min(now - last, 64) : 16;
    target = flying() ? rest(clamp((y - pinAt) / heroH)) : 0;
    var moved = cur !== target;
    if (moved) {
      cur += (target - cur) * (1 - Math.exp(-dt / 110));
      if (Math.abs(target - cur) < 0.0004) cur = target;
    }
    if (moved || repaint) { repaint = false; paint(cur); }
    if (y !== lastY || dirty) { lastY = y; dirty = false; page(y); }
    if (cur !== target) { last = now; kick(); } else last = 0;
  }
  /* the follow always ends exactly on a frame: a half blend of two frames reads as a double exposure when still */
  function rest(p) {
    var n = setFor().total - 1;
    return p < HOLD ? Math.round(p / HOLD * n) / n * HOLD : p;
  }
  function kick() { if (!raf) raf = requestAnimationFrame(frame); }

  addEventListener('scroll', kick, { passive: true });
  /* a quarter of the frames load after first paint; the rest, and the posters, at the first sign of a visitor */
  function awake() {
    if (interacted) return;
    interacted = ticker = true;
    load();
    if (document.readyState === 'complete') predecode(); else addEventListener('load', predecode);
  }
  ['pointermove', 'pointerdown', 'wheel', 'keydown', 'touchstart', 'scroll'].forEach(function (type) {
    addEventListener(type, awake, { passive: true, once: true });
  });
  addEventListener('resize', remeasure);
  if (window.ResizeObserver) new ResizeObserver(remeasure).observe($('main'));
  still.addEventListener('change', measure);

  /* the toy reports through data-phase; mirror it on the ticket */
  new MutationObserver(function () {
    var box = $('.lie', toyHost);
    if (!box) return;
    var p = box.dataset.phase;
    gateState = p === 'passed' ? 'p' : '';
    dirty = true;
    kick();
  }).observe(toyHost, { subtree: true, attributes: true, attributeFilter: ['data-phase'] });

  /* chapters arrive once, piece by piece; anything already on screen is left alone */
  var gateArt = $('.gate .art img');
  function reveal(el, i) {
    el.classList.remove('wait');
    var delay = Math.min(i, 5) * 80;
    if (el.classList.contains('giant')) {
      /* the verdict slams in and the door shakes */
      el.animate([{ scale: 1.25, opacity: 0 }, { scale: 1, opacity: 1 }], { duration: 420, easing: STAMP_EASE });
      gateArt.animate([0, -6, 6, -4, 4, -2, 0].map(function (x) { return { transform: 'translateX(' + x + 'px)' }; }), { duration: 360, delay: 300 });
      return;
    }
    if (el.classList.contains('stamp')) return land(el, delay + 300);
    var from = el.parentNode.classList.contains('slips') ? { opacity: 0, transform: 'translateY(-28px) rotate(8deg)' } : { opacity: 0, transform: 'translateY(32px)' };
    el.animate([from, { opacity: 1, transform: 'none' }], { duration: 800, delay: delay, easing: EASE, fill: 'backwards' });
    $$('.stamp', el).forEach(function (s) { if (s.offsetParent) land(s, delay + 450); });
  }
  if (!still.matches && 'IntersectionObserver' in window && root.animate) {
    var rv = new IntersectionObserver(function (es) {
      var batch = 0;
      es.forEach(function (e) { if (e.isIntersecting) { reveal(e.target, batch++); rv.unobserve(e.target); } });
    }, { rootMargin: '0px 0px -8% 0px' });
    $$('.chapter .copy-col > *, .giant, .ledger li, .rows li, .slips > *, .finale > *, .wall > h3').forEach(function (p) {
      if (p.classList.contains('ledger')) return;
      if (p.getBoundingClientRect().top > innerHeight) { p.classList.add('wait'); rv.observe(p); }
    });
  }

  var q = new URLSearchParams(location.search).get('lang'), saved = null;
  try { saved = localStorage.getItem('ao-lang'); } catch (e) { /* private mode */ }
  if ((q || saved) === 'es') setLang('es'); else measure();
  addEventListener('load', function () {
    ticker = true;
    measure();
    if (scrollY > 0) awake();
  });
})();
