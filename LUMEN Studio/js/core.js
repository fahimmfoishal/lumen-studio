/* LUMEN core: environment, host bridge, config, UI helpers */
(function () {
  'use strict';
  var L = window.L = {};
  var hasNode = typeof require === 'function';
  var fs = hasNode ? require('fs') : null, path = hasNode ? require('path') : null, os = hasNode ? require('os') : null;
  L.fs = fs; L.path = path; L.os = os; L.hasNode = hasNode;
  L.isWin = hasNode ? process.platform === 'win32' : /Win/.test(navigator.platform);

  /* ---------- paths ---------- */
  function extRoot() {
    try {
      if (window.__adobe_cep__) {
        var p = decodeURI(window.__adobe_cep__.getSystemPath('extension'));
        return p.replace(/^file:\/\/\//, L.isWin ? '' : '/').replace(/^file:\/\//, '');
      }
    } catch (e) {}
    var h = decodeURIComponent(location.href.replace(/[?#].*$/, '')).replace(/\/[^\/]*$/, '');
    return h.replace(/^file:\/\/\//, L.isWin ? '' : '/');
  }
  L.ext = extRoot();
  if (hasNode) {
    var docs = path.join(os.homedir(), 'Documents');
    L.data = path.join(fs.existsSync(docs) ? docs : os.homedir(), 'LUMEN Studio');
    L.dirs = {
      cache: path.join(L.data, '.cache'), cutouts: path.join(L.data, 'Cutouts'),
      pasted: path.join(L.data, 'Pasted'), models: path.join(L.data, 'Models'),
      matchcut: path.join(L.data, 'Match Cut'), highlights: path.join(L.data, 'Highlights')
    };
    Object.keys(L.dirs).forEach(function (k) { try { fs.mkdirSync(L.dirs[k], { recursive: true }); } catch (e) {} });
  }
  L.fileUrl = function (p) { return 'file:///' + String(p).replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:'); };

  /* ---------- config ---------- */
  var cfgPath = hasNode ? path.join(L.data, 'config.json') : null;
  L.cfg = { cutModel: 'fast', cutScale: '1', autoPlace: true, pasteToTimeline: true, pasteKeyWhite: false };
  try { if (cfgPath && fs.existsSync(cfgPath)) Object.assign(L.cfg, JSON.parse(fs.readFileSync(cfgPath, 'utf8'))); } catch (e) {}
  var saveT; L.save = function () { clearTimeout(saveT); saveT = setTimeout(function () { try { fs.writeFileSync(cfgPath, JSON.stringify(L.cfg, null, 1)); } catch (e) {} }, 250); };

  /* ---------- host (ExtendScript) ---------- */
  L.host = function (fn, args) {
    var call = fn + '(' + (args || []).map(function (a) { return JSON.stringify(a); }).join(',') + ')';
    return new Promise(function (resolve) {
      if (!window.__adobe_cep__) return resolve({ ok: false, msg: 'Not running inside Premiere' });
      window.__adobe_cep__.evalScript(call, function (r) {
        r = String(r || ''); var i = r.indexOf('|');
        resolve({ ok: r.slice(0, i) === 'ok', msg: i >= 0 ? r.slice(i + 1) : r });
      });
    });
  };
  L.kindOf = function (file) {
    var e = (file.split('.').pop() || '').toLowerCase();
    if (e === 'mogrt') return 'mogrt';
    if (/^(png|jpe?g|gif|bmp|tiff?|psd|ai|webp|svg|tga|exr)$/.test(e)) return 'image';
    if (/^(mov|mp4|m4v|avi|mxf|webm|mkv|mpg|mpeg|wmv|r3d|braw)$/.test(e)) return 'video';
    if (/^(wav|mp3|aif|aiff|m4a|aac|flac|ogg)$/.test(e)) return 'audio';
    if (e === 'prproj') return 'project';
    return null;
  };
  L.place = function (file, bin, mode) {
    var kind = L.kindOf(file);
    if (!kind || kind === 'project') { L.toast('This file type can’t be placed directly', 'warn'); return Promise.resolve(); }
    return L.host('lumen_import', [file.replace(/\\/g, '/'), bin, kind, mode || 'timeline']).then(function (r) {
      L.toast(r.ok ? r.msg.charAt(0).toUpperCase() + r.msg.slice(1) : r.msg, r.ok ? 'ok' : 'err');
      return r;
    });
  };

  /* ---------- CEP helpers ---------- */
  L.pickFolder = function (title) {
    try {
      var r = window.cep.fs.showOpenDialogEx(false, true, title || 'Choose folder', '');
      return r && r.data && r.data[0] ? r.data[0] : null;
    } catch (e) { var p = prompt('Folder path:'); return p || null; }
  };
  L.pickSave = function (title, name) {
    try { var r = window.cep.fs.showSaveDialogEx(title, '', ['png'], name); return r && r.data ? r.data : null; } catch (e) { return null; }
  };
  L.reveal = function (p) {
    if (!hasNode) return;
    var cp = require('child_process');
    if (L.isWin) cp.spawn('explorer.exe', fs.existsSync(p) && fs.statSync(p).isFile() ? ['/select,', p] : [p], { detached: true, windowsHide: false });
    else cp.spawn('open', fs.existsSync(p) && fs.statSync(p).isFile() ? ['-R', p] : [p], { detached: true });
  };
  L.openUrl = function (u) {
    try { window.cep.util.openURLInDefaultBrowser(u); } catch (e) { window.open(u); }
  };
  L.makeDraggable = function (el, getPath) {
    el.setAttribute('draggable', 'true');
    el.addEventListener('dragstart', function (ev) {
      var p = getPath(); if (!p) return;
      ev.dataTransfer.effectAllowed = 'copy';
      try { ev.dataTransfer.setData('com.adobe.cep.dnd.file.0', p); } catch (e) {}
      try { ev.dataTransfer.setData('text/uri-list', L.fileUrl(p)); ev.dataTransfer.setData('text/plain', p); } catch (e) {}
      el.classList.add('dragging');
    });
    el.addEventListener('dragend', function () { el.classList.remove('dragging'); });
  };

  /* ---------- tiny local server (only used for the WebAssembly fallback) ---------- */
  L.serve = function (dir) {
    if (L._srv) return L._srv;
    var http = require('http');
    L._srv = new Promise(function (resolve) {
      var s = http.createServer(function (req, res) {
        var f = path.join(dir, decodeURIComponent(req.url.split('?')[0]).replace(/\.\./g, ''));
        fs.readFile(f, function (err, buf) {
          if (err) { res.writeHead(404); return res.end(); }
          res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': /\.wasm$/.test(f) ? 'application/wasm' : 'application/javascript' });
          res.end(buf);
        });
      });
      s.listen(0, '127.0.0.1', function () { resolve('http://127.0.0.1:' + s.address().port + '/'); });
    });
    return L._srv;
  };

  /* ---------- UI helpers ---------- */
  L.$ = function (s, r) { return (r || document).querySelector(s); };
  L.$$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  L.h = function (tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  L.esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  L.debounce = function (fn, ms) { var t; return function () { var a = arguments, s = this; clearTimeout(t); t = setTimeout(function () { fn.apply(s, a); }, ms); }; };
  L.hash = function (s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };
  L.prettyName = function (f) { return f.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' '); };
  L.raf2 = function (fn) { requestAnimationFrame(function () { requestAnimationFrame(fn); }); };

  L.toast = function (msg, type) {
    var box = L.$('#toasts'), t = L.h('div', 'toast ' + (type || ''), '<i></i><span>' + L.esc(msg) + '</span>');
    box.appendChild(t); L.raf2(function () { t.classList.add('in'); });
    setTimeout(function () { t.classList.remove('in'); t.classList.add('out'); setTimeout(function () { t.remove(); }, 400); }, type === 'err' ? 4200 : 2600);
  };

  // segmented controls with sliding ink
  L.seg = function (el, value, onChange) {
    var ink = el.querySelector('.seg-ink');
    function move(btn) {
      el.querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', b === btn); });
      if (ink && btn) { ink.style.width = btn.offsetWidth + 'px'; ink.style.transform = 'translateX(' + btn.offsetLeft + 'px)'; }
    }
    var init = value != null ? el.querySelector('button[data-v="' + value + '"]') : el.querySelector('button.on');
    if (init) el.querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', b === init); });
    el.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return; move(b); onChange && onChange(b.dataset.v);
    });
    el._move = function () { move(el.querySelector('button.on') || init); };
    setTimeout(function () { move(init || el.querySelector('button')); }, 30);
    return { get: function () { var b = el.querySelector('button.on'); return b && b.dataset.v; } };
  };

  // concurrency-limited queue (keeps thumbnail work from lagging the UI)
  L.queue = function (n) {
    var running = 0, q = [];
    function pump() {
      while (running < n && q.length) {
        var job = q.shift(); running++;
        Promise.resolve().then(job.fn).then(job.res, job.rej).then(function () { running--; setTimeout(pump, 0); });
      }
    }
    return function (fn) { return new Promise(function (res, rej) { q.push({ fn: fn, res: res, rej: rej }); pump(); }); };
  };

  // lazy observer for cards
  L.lazy = function (root, onVisible) {
    return new IntersectionObserver(function (ents, obs) {
      ents.forEach(function (en) { if (en.isIntersecting) { obs.unobserve(en.target); onVisible(en.target); } });
    }, { root: root, rootMargin: '200px' });
  };

  L.walk = function (dir, depth, out, base) {
    out = out || []; base = base || dir;
    var ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
    ents.forEach(function (d) {
      if (d.name[0] === '.' || d.name[0] === '_') return;
      var full = path.join(dir, d.name);
      if (d.isDirectory()) { if (depth > 0) L.walk(full, depth - 1, out, base); }
      else if (L.kindOf(d.name)) {
        var st; try { st = fs.statSync(full); } catch (e) { return; }
        out.push({ path: full, rel: path.relative(base, full), name: d.name, size: st.size, mtime: st.mtimeMs });
      }
    });
    return out;
  };
  // async walk (yields to the UI every chunk so big libraries never freeze the panel)
  L.walkAsync = function (dir, depth) {
    var out = [], fsp = fs.promises;
    function go(d, dep) {
      return fsp.readdir(d, { withFileTypes: true }).then(function (ents) {
        return Promise.all(ents.map(function (e) {
          if (e.name[0] === '.' || e.name[0] === '_') return;
          var full = path.join(d, e.name);
          if (e.isDirectory()) return dep > 0 ? go(full, dep - 1) : null;
          if (!L.kindOf(e.name)) return;
          return fsp.stat(full).then(function (st) { out.push({ path: full, rel: path.relative(dir, full), name: e.name, size: st.size, mtime: st.mtimeMs }); }, function () {});
        }));
      }, function () {});
    }
    return go(dir, depth).then(function () { return out; });
  };
})();
