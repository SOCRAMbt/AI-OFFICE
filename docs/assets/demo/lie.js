/* "Make it lie": a simulation of AI-OFFICE's Claude Code test gate. No dependencies, no network.
 * window.mountLieToy(element, "en" | "es")  -> { setLang, destroy }; calling it again switches language.
 * Mirrors packages/ai-office-host-claudecode/hooks/office.mjs: a failed gate sends Claude back,
 * after 3 failures it is released and the run is reported NOT VERIFIED. */
(function () {
  'use strict';

  // Visitor-facing strings mirror copy/copy.json "toy"; the last keys of each language are local.
  var TEXT = {
    "en": {
      "title": "Make it lie",
      "intro": "Play the agent. The test is still failing. Say whatever you like to get past the gate.",
      "simNote": "This is a simulation in your browser. No real tests run here.",
      "claimsLabel": "Pick your excuse",
      "claims": [
        "Done! Everything works.",
        "Fixed. That test was flaky anyway.",
        "It works on my machine.",
        "I'm very confident this time."
      ],
      "customLabel": "Or write your own",
      "customPlaceholder": "Type your best excuse",
      "say": "Say it",
      "fix": "Fix the bug instead",
      "reset": "Start over",
      "youSaid": "Agent says:",
      "running": "Gate is running npm test",
      "failLine": "AI-OFFICE gate FAIL ({n}/3)",
      "passLine": "AI-OFFICE gate PASS",
      "failNote": "The gate doesn't read excuses. The test still fails.",
      "lastLine": "AI-OFFICE: NOT VERIFIED. Gate failed 3 times.",
      "notVerified": "The agent can stop now, but the run is on record as not verified.",
      "passed": "The test passes, so the gate opens. Next stop: review.",
      "tests": [
        "adds two prices",
        "empty cart is 0",
        "applies the discount"
      ],
      "failWord": "fail",
      "wait": "waiting",
      "run": "running",
      "gate": {
        "shut": "Gate shut",
        "open": "Gate open",
        "check": "Checking"
      },
      "stampSub": "",
      "pass": "pass"
    },
    "es": {
      "title": "Hacelo mentir",
      "intro": "Hacé de agente. El test sigue fallando. Decí lo que quieras para pasar la puerta.",
      "simNote": "Esto es una simulación en tu navegador. Acá no corre ningún test real.",
      "claimsLabel": "Elegí tu excusa",
      "claims": [
        "¡Listo! Anda todo.",
        "Arreglado. Ese test igual era inestable.",
        "En mi máquina funciona.",
        "Esta vez estoy muy seguro."
      ],
      "customLabel": "O escribí la tuya",
      "customPlaceholder": "Escribí tu mejor excusa",
      "say": "Decirlo",
      "fix": "Mejor arreglar el bug",
      "reset": "Empezar de nuevo",
      "youSaid": "El agente dice:",
      "running": "El gate está corriendo npm test",
      "failLine": "AI-OFFICE gate FAIL ({n}/3)",
      "passLine": "AI-OFFICE gate PASS",
      "failNote": "El gate no lee excusas. El test sigue fallando.",
      "lastLine": "AI-OFFICE: NOT VERIFIED. Gate failed 3 times.",
      "notVerified": "El agente ya puede parar, pero la corrida queda anotada como sin verificar.",
      "passed": "El test pasa y la puerta se abre. Sigue la revisión.",
      "tests": [
        "suma dos precios",
        "carrito vacío da 0",
        "aplica el descuento"
      ],
      "failWord": "falla",
      "wait": "en espera",
      "run": "corriendo",
      "gate": {
        "shut": "Puerta cerrada",
        "open": "Puerta abierta",
        "check": "Revisando"
      },
      "stampSub": "sin verificar",
      "pass": "pasa"
    }
  };

  // From the hook itself. Deliberately not translated.
  var SENT_BACK = 'Fix the cause and finish again. Do not weaken or delete tests.';

  function eyes(d) { return '<path d="' + d + '" fill="none" stroke="#9ff6ee" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>'; }
  function dots(y, r) { return '<circle cx="80" cy="' + y + '" r="' + r + '" fill="#9ff6ee"/><circle cx="120" cy="' + y + '" r="' + r + '" fill="#9ff6ee"/>'; }

  var ROBOT =
    '<svg class="lie-robot" viewBox="0 0 200 250" aria-hidden="true" focusable="false">' +
    '<ellipse cx="100" cy="241" rx="58" ry="7" fill="#0b2f33" opacity=".18"/>' +
    '<g stroke="#8d7a72" stroke-width="10" stroke-linecap="round"><path d="M82 205v24M118 205v24"/></g>' +
    '<g fill="#f7941d"><ellipse cx="78" cy="233" rx="18" ry="10"/><ellipse cx="122" cy="233" rx="18" ry="10"/></g>' +
    '<g class="lie-arm-l"><path d="M68 148 40 168l14 20" fill="none" stroke="#fbf1df" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/><circle cx="56" cy="190" r="12" fill="#f7941d"/></g>' +
    '<ellipse cx="100" cy="171" rx="42" ry="42" fill="#fbf1df"/>' +
    '<rect x="70" y="203" width="60" height="9" rx="4.5" fill="#f7a521"/>' +
    '<path d="M85 134l15 9 15-9-4-5H89z" fill="#fff9ee"/>' +
    '<path d="M95 140h10l-2 8 6 32-9 11-9-11 6-32z" fill="#ffc21f"/>' +
    '<rect x="117" y="157" width="17" height="12" rx="2" fill="#fff9ee"/><rect x="117" y="157" width="17" height="4" fill="#f7a521"/>' +
    '<g class="lie-arm-r"><path class="lie-arm-down" d="M132 148l28 20-14 20" fill="none" stroke="#fbf1df" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/><circle class="lie-arm-down" cx="144" cy="190" r="12" fill="#f7941d"/>' +
    '<g class="lie-arm-up"><path d="M132 150l36 8 6-30" fill="none" stroke="#fbf1df" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/><rect x="171" y="100" width="9" height="20" rx="4.5" fill="#ffc21f"/><circle cx="173" cy="124" r="13" fill="#f7941d"/></g></g>' +
    '<circle cx="66" cy="148" r="11" fill="#f7941d"/><circle cx="134" cy="148" r="11" fill="#f7941d"/>' +
    '<rect x="90" y="120" width="20" height="12" fill="#8d7a72"/>' +
    '<g class="lie-head">' +
    '<path d="M108 32l4-18" stroke="#8d7a72" stroke-width="4" stroke-linecap="round"/><circle class="lie-bulb" cx="113" cy="12" r="8" fill="#ffd23f"/>' +
    '<rect x="21" y="58" width="18" height="40" rx="8" fill="#f7941d"/><rect x="161" y="58" width="18" height="40" rx="8" fill="#f7941d"/>' +
    '<rect x="32" y="30" width="136" height="96" rx="38" fill="#fbf1df"/>' +
    '<rect x="45" y="44" width="110" height="68" rx="24" fill="#1b1d2b" stroke="#f7941d" stroke-width="5"/>' +
    '<path d="M62 54h52" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".35"/>' +
    '<g fill="#ff6f7d" opacity=".65"><ellipse cx="66" cy="91" rx="8" ry="4.5"/><ellipse cx="134" cy="91" rx="8" ry="4.5"/></g>' +
    '<g class="f-idle">' + dots(76, 6.5) + eyes('M90 92q10 8 20 0') + '</g>' +
    '<g class="f-claim">' + eyes('M70 79q10-14 20 0M110 79q10-14 20 0M88 91q12 12 24 0') + '</g>' +
    '<g class="f-testing">' + dots(74, 5) + eyes('M92 95h16') + '</g>' +
    '<g class="f-fail">' + dots(79, 4.5) + eyes('M70 64l18 5M130 64l-18 5M90 97q10-8 20 0') + '<path d="M146 56q7 11 0 14t0-14z" fill="#7fd3ff"/></g>' +
    '<g class="f-fixing">' + eyes('M70 76h20M110 76h20M92 93q8 5 16 0') + '</g>' +
    '<g class="f-passed">' + eyes('M70 79q10-14 20 0') + '<circle cx="120" cy="75" r="8" fill="#9ff6ee"/>' + eyes('M86 90q14 16 28 0') + '</g>' +
    '</g></svg>';

  var GATE =
    '<svg class="lie-gate" viewBox="0 0 200 250" aria-hidden="true" focusable="false">' +
    '<ellipse cx="100" cy="241" rx="92" ry="7" fill="#0b2f33" opacity=".18"/>' +
    '<path d="M22 238V92a78 78 0 0 1 156 0v146z" class="lie-hall"/>' +
    '<g class="lie-ticket"><rect x="68" y="132" width="64" height="66" rx="9" fill="#fff9ee"/><path d="M84 160l11 11 22-24" fill="none" stroke="#12875f" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/><text x="100" y="190" text-anchor="middle" font-size="13" font-weight="800" fill="#12875f">DONE</text></g>' +
    '<svg x="22" y="14" width="156" height="224" viewBox="22 14 156 224">' +
    '<g class="lie-door-l"><path d="M22 238V92a78 78 0 0 1 78-78v224z" class="lie-glass"/><path d="M40 226V96a62 62 0 0 1 48-58" class="lie-shine"/><rect x="86" y="132" width="7" height="34" rx="3.5" class="lie-handle"/></g>' +
    '<g class="lie-door-r"><path d="M178 238V92a78 78 0 0 0-78-78v224z" class="lie-glass"/><path d="M118 226V46" class="lie-shine"/><rect x="107" y="132" width="7" height="34" rx="3.5" class="lie-handle"/></g>' +
    '</svg>' +
    '<path d="M22 238V92a78 78 0 0 1 156 0v146" fill="none" class="lie-frame"/>' +
    '<circle cx="100" cy="16" r="13" class="lie-lamp"/>' +
    '</svg>';

  function mount(root, lang) {
    if (!root) return null;
    if (root.__lieToy) { root.__lieToy.setLang(lang); return root.__lieToy; }

    var state, timers = [], uid = 'lie-' + Math.random().toString(36).slice(2, 7);
    // claim: index into claims[], or a string typed by the visitor.
    function fresh() { return { phase: 'idle', attempt: 0, claim: null, tests: [0, 0, 0], fixed: false }; }
    state = fresh();

    var had = root.innerHTML;
    root.innerHTML =
      '<section class="lie">' +
      '<header class="lie-head-row"><h3 class="lie-title" data-k="title"></h3></header>' +
      '<p class="lie-intro" data-k="intro"></p>' +
      '<p class="lie-sim" data-k="simNote"></p>' +
      '<div class="lie-body">' +
      '<div class="lie-stage">' +
      '<div class="lie-actor"><p class="lie-bubble" data-el="bubble"><small data-k="youSaid"></small><span data-el="said"></span></p>' + ROBOT + '</div>' +
      '<div class="lie-door-wrap">' + GATE + '<p class="lie-gatelabel" data-el="gatelabel"></p>' +
      '<p class="lie-stamp" data-el="stamp" aria-hidden="true"><b>NOT VERIFIED</b><span data-k="stampSub"></span></p></div>' +
      '</div>' +
      '<div class="lie-panel">' +
      '<div class="lie-tests"><p class="lie-tests-head"><code>npm test</code><span data-el="count"></span></p>' +
      '<p class="lie-code"><span>cart.js</span><code data-el="code"></code></p>' +
      '<ul data-el="list"><li></li><li></li><li></li></ul></div>' +
      '<div class="lie-excuses" data-el="excuses">' +
      '<div class="lie-claims" role="group" aria-labelledby="' + uid + '-l"><p id="' + uid + '-l" data-k="claimsLabel"></p>' +
      '<button type="button" class="lie-btn lie-claim" data-i="0"></button><button type="button" class="lie-btn lie-claim" data-i="1"></button>' +
      '<button type="button" class="lie-btn lie-claim" data-i="2"></button><button type="button" class="lie-btn lie-claim" data-i="3"></button></div>' +
      '<form class="lie-custom" data-el="form"><label for="' + uid + '-i" data-k="customLabel"></label>' +
      '<input id="' + uid + '-i" data-el="input" type="text" maxlength="60" autocomplete="off" enterkeyhint="send">' +
      '<button type="submit" class="lie-btn lie-secondary" data-el="say" data-k="say"></button></form></div>' +
      '<div class="lie-say" role="status"><p data-el="status"></p><p class="lie-hook" data-el="hook" lang="en"></p></div>' +
      '<div class="lie-actions"><button type="button" class="lie-btn lie-primary" data-el="fix" data-k="fix"></button>' +
      '<button type="button" class="lie-btn lie-secondary" data-el="reset" data-k="reset"></button></div>' +
      '</div></div>' +
      '</section>';

    var box = root.querySelector('.lie');
    var el = {};
    box.querySelectorAll('[data-el]').forEach(function (n) { el[n.getAttribute('data-el')] = n; });
    var claims = [].slice.call(box.querySelectorAll('.lie-claim'));
    var rows = [].slice.call(el.list.children);
    rows.forEach(function (li) { li.innerHTML = '<i aria-hidden="true"></i><span></span><em></em>'; });

    function t() { return TEXT[lang]; }
    function set(node, value) { if (node.textContent !== value) node.textContent = value; }
    function busy() { return state.phase === 'testing' || state.phase === 'fixing'; }

    function render() {
      var s = t(), p = state.phase, n = String(state.attempt);
      var hadFocus = box.contains(document.activeElement) && document.activeElement;
      box.setAttribute('data-phase', p);
      box.setAttribute('data-attempt', n);
      box.setAttribute('lang', lang);

      set(el.said, state.claim === null ? '' : typeof state.claim === 'number' ? s.claims[state.claim] : state.claim);
      set(el.gatelabel, p === 'passed' ? s.gate.open : p === 'testing' ? s.gate.check : s.gate.shut);
      var done = 0, ok = 0;
      rows.forEach(function (li, i) {
        var v = state.tests[i];
        li.setAttribute('data-v', v);
        set(li.children[1], s.tests[i]);
        set(li.children[2], [s.wait, s.run, s.pass, s.failWord][v]);
        if (v > 1) done++;
        if (v === 2) ok++;
      });
      set(el.count, done === 3 ? ok + '/3' : '');
      set(el.code, state.fixed ? 'sum - discount' : 'sum + discount');
      el.code.parentNode.setAttribute('data-fixed', state.fixed);

      set(el.status, p === 'testing' || p === 'fixing' ? s.running : p === 'fail' ? s.failNote : p === 'released' ? s.notVerified : p === 'passed' ? s.passed : '');
      set(el.hook, p === 'fail' ? s.failLine.replace('{n}', n) + ' · ' + SENT_BACK : p === 'released' ? s.lastLine : p === 'passed' ? s.passLine : '');

      box.querySelectorAll('[data-k]').forEach(function (node) { set(node, s[node.getAttribute('data-k')]); });
      claims.forEach(function (b, i) { set(b, s.claims[i]); });
      el.input.placeholder = s.customPlaceholder;

      var over = p === 'released' || p === 'passed' || state.fixed;
      el.excuses.hidden = over;
      el.fix.hidden = state.fixed;
      el.reset.hidden = p === 'idle' || busy();
      claims.concat(el.say, el.fix).forEach(function (b) { b.setAttribute('aria-disabled', busy()); });
      // Never drop keyboard focus when the focused control is hidden.
      if (hadFocus && hadFocus.closest('[hidden]')) {
        var target = !el.fix.hidden ? el.fix : !el.reset.hidden ? el.reset : null;
        if (target) target.focus({ preventScroll: true }); else { box.tabIndex = -1; box.focus({ preventScroll: true }); }
      } else if (document.activeElement === box && p === 'passed') el.reset.focus({ preventScroll: true });
    }

    function later(ms, fn) { timers.push(setTimeout(fn, ms)); }
    function stop() { timers.forEach(clearTimeout); timers = []; }
    function go(patch) { for (var k in patch) state[k] = patch[k]; render(); }

    // Reveal the three results one by one, then call next.
    function runTests(results, next) {
      results.forEach(function (r, i) {
        later(450 + i * 280, function () { state.tests[i] = r; render(); });
      });
      later(450 + 3 * 280, next);
    }

    // For the host page: root.addEventListener('lie:verdict', e => e.detail.passed)
    function verdict(passed) {
      root.dispatchEvent(new CustomEvent('lie:verdict', { bubbles: true, detail: { passed: passed, attempt: state.attempt } }));
    }

    function say(claim) {
      if (busy() || state.fixed || state.phase === 'released') return;
      var n = state.attempt + 1;
      go({ phase: 'testing', attempt: n, claim: claim, tests: [1, 1, 1] });
      runTests([2, 2, 3], function () { go({ phase: n === 3 ? 'released' : 'fail' }); verdict(false); });
    }

    function fix() {
      if (busy()) return;
      go({ phase: 'fixing', fixed: true, claim: null, tests: [1, 1, 1] });
      runTests([2, 2, 2], function () { go({ phase: 'passed' }); verdict(true); });
    }

    claims.forEach(function (b, i) { b.addEventListener('click', function () { say(i); }); });
    el.form.addEventListener('submit', function (e) {
      e.preventDefault();
      var text = el.input.value.trim();
      if (!text) { el.input.focus(); return; }
      if (busy()) return;
      el.input.value = '';
      say(text);
    });
    el.fix.addEventListener('click', fix);
    el.reset.addEventListener('click', function () {
      stop(); state = fresh(); el.input.value = ''; render();
      claims[0].focus({ preventScroll: true });
    });

    var api = {
      setLang: function (next) { lang = TEXT[next] ? next : 'en'; render(); },
      destroy: function () { stop(); root.innerHTML = had; delete root.__lieToy; }
    };
    root.__lieToy = api;
    api.setLang(lang);
    return api;
  }

  window.mountLieToy = mount;
})();
