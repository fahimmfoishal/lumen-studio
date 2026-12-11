/* LUMEN — app shell: tabs, view transitions, settings */
(function () {
  'use strict';
  var $ = L.$;
  var ORDER = ['cutout', 'paste', 'matchcut', 'highlight'], current = 'cutout';

  function moveInk() {
    var b = $('.tab.active'), ink = $('.tab-ink');
    ink.style.width = b.offsetWidth + 'px'; ink.style.transform = 'translateX(' + b.offsetLeft + 'px)';
  }
  L.view = function () { return current; };
  L.go = function (view) {
    if (view === current || ORDER.indexOf(view) < 0) return;
    var dir = ORDER.indexOf(view) > ORDER.indexOf(current) ? 1 : -1;
    var from = $('#view-' + current), to = $('#view-' + view);
    L.$$('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.view === view); });
    moveInk();
    from.classList.remove('active', 'in-l', 'in-r'); from.classList.add(dir > 0 ? 'out-l' : 'out-r');
    to.classList.remove('out-l', 'out-r'); to.classList.add('active', dir > 0 ? 'in-r' : 'in-l');
    setTimeout(function () { from.classList.remove('out-l', 'out-r'); }, 420);
    var mods = { matchcut: L.matchcut, highlight: L.highlight };
    if (mods[current] && mods[current].onHide) mods[current].onHide();
    current = view; L.cfg.lastView = view; L.save();
    if (mods[view] && mods[view].onShow) mods[view].onShow();
    if (view === 'paste') setTimeout(function () { $('#pDrop').focus(); }, 50);
    L.$$('.seg', to).forEach(function (s) { s._move && s._move(); });
  };

  /* ---------- settings drawer ---------- */
  L.renderSettings = function () {
    var eng = L.cutout.engine;
    $('#dModels').innerHTML = [['fast', 'U²-Net fast cut-out', 'bundled'], ['hq', 'IS-Net HQ cut-out', '≈170 MB, one-time download'], ['sr', 'Real-ESRGAN upscaler', 'bundled']].map(function (m) {
      var ok = eng.modelPath ? (function () { try { return !!eng.modelPath(m[0]); } catch (e) { return false; } })() : false;
      return '<div class="model"><i class="dot ' + (ok ? 'on' : '') + '"></i><span><b>' + m[1] + '</b><small>' + (ok ? 'installed' : m[2]) + '</small></span>' +
        (!ok && m[0] === 'hq' ? '<button class="btn small" data-dl="hq">' + ICON('download') + 'Get</button>' : '') + '</div>';
    }).join('') + '<p class="note small">AI runtime: ' + (eng.backend === 'none' ? 'loads when you open Cutout' : eng.backend === 'native' ? 'native (fast, multi-core)' : 'WebAssembly') + '</p>';
    $('#dPaths').innerHTML = 'Cutouts, pasted images and models are stored in<br><code>' + L.esc(L.data) + '</code>';
  };
  function openDrawer(on) { $('#drawer').classList.toggle('open', on); if (on) L.renderSettings(); }

  function hostCheck() {
    L.host('lumen_ping').then(function (r) {
      var d = $('#hostDot'); d.classList.toggle('on', r.ok); d.title = r.ok ? 'Connected to Premiere Pro ' + r.msg : 'Premiere not connected';
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    hydrateIcons();
    if (!L.hasNode) { document.body.classList.add('no-node'); }
    try { L.cutout.init(); } catch (e) { console.error(e); }
    try { L.editor.init(); } catch (e) { console.error(e); }
    try { L.paste.init(); } catch (e) { console.error(e); }
    try { L.matchcut.init(); } catch (e) { console.error(e); }
    try { L.highlight.init(); } catch (e) { console.error(e); }
    try { L.updater.init(); } catch (e) { console.error(e); }

    $('#tabs').addEventListener('click', function (e) { var t = e.target.closest('.tab'); if (t) L.go(t.dataset.view); });
    window.addEventListener('resize', L.debounce(function () { moveInk(); L.$$('.seg').forEach(function (s) { s._move && s._move(); }); }, 60));
    setTimeout(moveInk, 30);
    if (L.cfg.lastView && L.cfg.lastView !== current && ORDER.indexOf(L.cfg.lastView) >= 0) setTimeout(function () { L.go(L.cfg.lastView); }, 60);
    // warm the AI in the background so the first cutout is quick
    setTimeout(function () { L.cutout.initEngine().catch(function () {}); }, 800);

    $('#btnSettings').onclick = function () { openDrawer(true); };
    $('#dClose').onclick = function () { openDrawer(false); };
    $('#drawer').addEventListener('click', function (e) {
      if (e.target.id === 'drawer') return openDrawer(false);
      var dl = e.target.closest('[data-dl]');
      if (dl) {
        dl.disabled = true;
        L.cutout.initEngine().then(function () {
          return L.cutout.engine.downloadModel('hq', function (p) { dl.innerHTML = Math.round(p * 100) + '%'; });
        }).then(function () { L.toast('HQ model installed', 'ok'); L.renderSettings(); }, function (er) { L.toast('Download failed: ' + er.message, 'err'); dl.disabled = false; });
      }
    });
    $('#dOpenData').onclick = function () { L.reveal(L.data); };

    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') openDrawer(false); });

    // match Premiere's UI brightness
    try {
      var skin = JSON.parse(window.__adobe_cep__.getHostEnvironment()).appSkinInfo.panelBackgroundColor.color;
      var lum = (skin.red + skin.green + skin.blue) / 3;
      document.documentElement.style.setProperty('--host-bg', 'rgb(' + Math.round(skin.red) + ',' + Math.round(skin.green) + ',' + Math.round(skin.blue) + ')');
      if (lum > 120) document.body.classList.add('light-host');
    } catch (e) {}

    hostCheck(); setInterval(hostCheck, 15000);
    requestAnimationFrame(function () { document.body.classList.add('booted'); });
  });
})();
