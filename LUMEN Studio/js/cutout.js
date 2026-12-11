/* CUTOUT — AI background removal + AI upscale, straight into Premiere */
(function () {
  'use strict';
  var fs = L.fs, path = L.path, $ = L.$;
  var C = L.cutout = { busy: false, src: null, result: null, alpha: null, file: null };
  var engine = new LumenEngine(), engineReady = null;
  var MAX_OUT = 6144;

  function initEngine() {
    if (engineReady) return engineReady;
    engineReady = Promise.resolve().then(function () {
      try {
        if (L.forceWasm) throw new Error('forced');
        return engine.init({ runtimeDir: path.join(L.ext, 'runtime'), modelsDir: path.join(L.ext, 'models'), userModelsDir: L.dirs.models });
      } catch (e) {
        // native runtime failed -> WebAssembly build of the same runtime (still in-panel, no window)
        console.warn('[LUMEN] native AI runtime failed, switching to WebAssembly', e);
        return L.serve(path.join(L.ext, 'runtime', 'ort-web')).then(function (base) {
          window.ort = window.ortWorkerBridge(base);
          return engine.init({ runtimeDir: '/__force_wasm__', modelsDir: path.join(L.ext, 'models'), userModelsDir: L.dirs.models, wasmBase: base });
        });
      }
    });
    engineReady.catch(function () { engineReady = null; });
    return engineReady;
  }
  C.engine = engine; C.initEngine = initEngine;

  /* ---------- UI state ---------- */
  function stage(txt, sub, p) {
    $('#cStageTxt').textContent = txt; $('#cStageSub').textContent = sub || '';
    var ring = $('#cRing'), len = 2 * Math.PI * 19;
    ring.style.strokeDasharray = len; ring.style.strokeDashoffset = len * (1 - (p == null ? 0 : p));
    $('#cProg').classList.toggle('indet', p == null);
  }
  function showStage(on) {
    $('#cDropInner').hidden = on; $('#cStage').hidden = !on;
    $('#cDrop').classList.toggle('has', on);
  }
  function setBusy(b) {
    C.busy = b; $('#cDrop').classList.toggle('busy', b); $('#cProg').classList.toggle('show', b);
    $('#cScan').classList.toggle('run', b);
    L.$$('#cReady button').forEach(function (x) { x.disabled = b; });
  }

  /* ---------- image loading ---------- */
  function loadImage(src) {
    return new Promise(function (res, rej) {
      var img = new Image(); img.onload = function () { res(img); }; img.onerror = function () { rej(new Error('Could not read that image')); }; img.src = src;
    });
  }
  function fromBlob(blob, name) {
    C.name = (name || 'pasted').replace(/\.[^.]+$/, '');
    return loadImage(URL.createObjectURL(blob)).then(run);
  }
  function fromPath(p) {
    C.name = path.basename(p).replace(/\.[^.]+$/, '');
    var buf = fs.readFileSync(p), ext = p.split('.').pop().toLowerCase();
    var blob = new Blob([buf], { type: 'image/' + (ext === 'jpg' ? 'jpeg' : ext) });
    return loadImage(URL.createObjectURL(blob)).then(run);
  }

  /* ---------- pipeline ---------- */
  function run(img) {
    if (C.busy) return;
    if (L.editor && L.editor.isOpen()) { if (!L.editor.confirmDiscard()) return; L.editor.close(); }
    var model = L.cfg.cutModel || 'fast', scale = +(L.cfg.cutScale || 1), mode = L.cfg.cutMode || 'remove';
    $('#cReady').hidden = true; showStage(true); setBusy(true);
    var w = img.naturalWidth, h = img.naturalHeight;
    $('#cBefore').src = img.src; $('#cAfter').src = img.src; $('#cAfterWrap').classList.remove('shown'); setCompare(100);
    stage('Warming up AI…', 'first run loads the model', null);

    var t0 = Date.now(), canvas = document.createElement('canvas'), note = '';
    // keep work within sane memory limits
    var maxIn = scale > 1 ? Math.floor(MAX_OUT / 4) : 8000, k = Math.min(1, maxIn / Math.max(w, h));
    if (k < 1) { note = 'input reduced to fit ' + (scale > 1 ? 'upscale' : 'memory'); w = Math.round(w * k); h = Math.round(h * k); }
    canvas.width = w; canvas.height = h;
    var ctx = canvas.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(img, 0, 0, w, h);
    var src = ctx.getImageData(0, 0, w, h);

    return initEngine().then(function () {
      if (mode === 'keep') return null;
      if (!engine.hasModel(model)) return ensureModel(model);
    }).then(function () {
      if (mode === 'keep') return null;
      return engine.matte(src.data, w, h, model, function (s) { stage(s, model === 'hq' ? 'IS-Net high quality' : 'U²-Net fast', null); });
    }).then(function (alpha) {
      C.alpha = alpha; C.src = { data: src.data, w: w, h: h };
      if (scale > 1) {
        stage('AI upscaling ' + scale + '×…', '', 0);
        return engine.upscale4(src.data, w, h, function (p) { stage('AI upscaling ' + scale + '×…', Math.round(p * 100) + '%', p); });
      }
      return { rgba: src.data, w: w, h: h };
    }).then(function (up) {
      C.up = up; C.scale = scale;
      return compose();
    }).then(function () {
      setBusy(false);
      var secs = ((Date.now() - t0) / 1000).toFixed(1);
      $('#cReadyInfo').textContent = C.outW + '×' + C.outH + ' px · ' + secs + 's' + (note ? ' · ' + note : '');
      var r = $('#cReady'); r.hidden = false; r.classList.remove('pop'); void r.offsetWidth; r.classList.add('pop');
      addHistory(C.file);
      if ($('#cAuto').checked) L.place(C.file, 'LUMEN/Cutouts', 'timeline');
    }).catch(function (e) {
      setBusy(false); console.error(e);
      if (String(e.message).indexOf('CANCELLED') < 0) L.toast('Cutout failed: ' + (e.message || e), 'err');
      if (!C.file) showStage(false);
    });
  }

  // final image = (optionally upscaled) colour + refined alpha
  function compose() {
    var up = C.up, W = up.w, H = up.h, data = up.rgba;
    if (C.scale === 2) { var half = downscale(up.rgba, W, H, W / 2, H / 2); data = half; W = W / 2; H = H / 2; }
    var out;
    if (C.alpha) {
      var a = C.alpha;
      if (W !== C.src.w || H !== C.src.h) a = LumenEngine.resizeMap(C.alpha, C.src.w, C.src.h, W, H);
      out = LumenEngine.applyAlpha(data, a, { softness: $('#cSoft').value / 100, shift: $('#cShift').value / 100 });
    } else out = data;
    C.out = { rgb: data, rgba: out, w: W, h: H };
    stage('Saving PNG…', '', 1);
    var cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(out.buffer || out), W, H), 0, 0);
    C.outW = W; C.outH = H;
    return new Promise(function (res) { cv.toBlob(res, 'image/png'); }).then(function (blob) {
      return blob.arrayBuffer();
    }).then(function (ab) {
      var stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      var file = C.file && C.reapply ? C.file : path.join(L.dirs.cutouts, (C.name || 'cutout').replace(/[^\w\- ]+/g, '').slice(0, 40) + '_' + stamp + '.png');
      if (C.reapply) file = file.replace(/(_r\d+)?\.png$/, '_r' + (Date.now() % 1000) + '.png');
      fs.writeFileSync(file, Buffer.from(ab)); C.file = file; C.reapply = false;
      $('#cAfter').src = L.fileUrl(file) + '?' + Date.now();
      $('#cAfterWrap').classList.add('shown');
      animateReveal();
      if (L.editor) L.editor.open(C.out, file);   // open the result in the editor (Object, Magic, Lasso, Erase, Restore…)
    });
  }
  function downscale(rgba, w, h, dw, dh) {
    var c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer || rgba), w, h), 0, 0);
    var d = document.createElement('canvas'); d.width = dw; d.height = dh; var x = d.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, dw, dh);
    return x.getImageData(0, 0, dw, dh).data;
  }

  function ensureModel(key) {
    var m = LumenEngine.MODELS[key];
    if (!confirm('HQ AI model (' + Math.round(m.bytes / 1048576) + ' MB) is downloaded once and stored on your PC. Download now?')) {
      L.cfg.cutModel = 'fast'; L.save(); $('#cModel button[data-v="fast"]').click(); throw new Error('CANCELLED');
    }
    stage('Downloading HQ model…', '', 0);
    return engine.downloadModel(key, function (p) { stage('Downloading HQ model…', Math.round(p * 100) + '%', p); })
      .then(function () { L.toast('HQ model installed', 'ok'); L.renderSettings && L.renderSettings(); });
  }

  /* ---------- compare slider ---------- */
  function setCompare(pct) {
    $('#cAfterWrap').style.clipPath = 'inset(0 0 0 ' + pct + '%)'; $('#cHandle').style.left = pct + '%';
  }
  function animateReveal() {
    var t0 = performance.now();
    (function f(t) { var p = Math.min(1, (t - t0) / 900), e = 1 - Math.pow(1 - p, 3); setCompare(100 - e * 50); if (p < 1) requestAnimationFrame(f); })(t0);
  }

  /* ---------- clipboard ---------- */
  function pasteNative() {
    // reads the OS clipboard through a hidden helper (no window is shown)
    var cp = require('child_process'), tmp = path.join(L.dirs.cache, 'clip_' + Date.now() + '.png');
    return new Promise(function (res, rej) {
      if (L.isWin) {
        var ps = "Add-Type -AssemblyName System.Windows.Forms,System.Drawing;" +
          "$i=[Windows.Forms.Clipboard]::GetImage(); if($i){$i.Save('" + tmp.replace(/'/g, "''") + "',[Drawing.Imaging.ImageFormat]::Png); 'IMG'}" +
          "else{$f=[Windows.Forms.Clipboard]::GetFileDropList(); if($f.Count){'FILE|'+$f[0]}}";
        cp.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', ps],
          { windowsHide: true, timeout: 15000 }, function (err, out) {
            out = String(out || '').trim();
            if (out.indexOf('IMG') === 0) return res(tmp);
            if (out.indexOf('FILE|') === 0) return res(out.slice(5));
            rej(new Error('Clipboard has no image'));
          });
      } else {
        cp.execFile('osascript', ['-e', 'try', '-e', 'set d to the clipboard as «class PNGf»', '-e', 'set f to open for access POSIX file "' + tmp + '" with write permission',
          '-e', 'write d to f', '-e', 'close access f', '-e', 'return "IMG"', '-e', 'end try'], { timeout: 15000 }, function (err, out) {
          if (String(out).indexOf('IMG') >= 0) res(tmp); else rej(new Error('Clipboard has no image'));
        });
      }
    });
  }
  function doPaste() {
    if (C.busy) return;
    var p = navigator.clipboard && navigator.clipboard.read ? navigator.clipboard.read().then(function (items) {
      for (var i = 0; i < items.length; i++) {
        var t = items[i].types.filter(function (x) { return x.indexOf('image/') === 0; })[0];
        if (t) return items[i].getType(t);
      }
      throw new Error('none');
    }) : Promise.reject();
    p.then(function (blob) { fromBlob(blob, 'pasted'); }, function () {
      return pasteNative().then(function (f) { fromPath(f); });
    }).catch(function (e) { L.toast(e.message || 'Nothing to paste', 'warn'); });
  }

  /* ---------- history ---------- */
  function addHistory(f) {
    var box = $('#cHistory'), el = L.h('div', 'hitem checker', '<img src="' + L.fileUrl(f) + '?' + Date.now() + '">');
    el._f = f; L.makeDraggable(el, function () { return f; }); el.title = 'Double-click to place · drag to timeline';
    box.insertBefore(el, box.firstChild); while (box.children.length > 12) box.lastChild.remove();
  }
  function loadHistory() {
    try {
      fs.readdirSync(L.dirs.cutouts).filter(function (n) { return /\.png$/i.test(n); })
        .map(function (n) { var p = path.join(L.dirs.cutouts, n); return { p: p, t: fs.statSync(p).mtimeMs }; })
        .sort(function (a, b) { return a.t - b.t; }).slice(-12).forEach(function (x) { addHistory(x.p); });
    } catch (e) {}
  }

  /* ---------- wiring ---------- */
  C.init = function () {
    L.seg($('#cModel'), L.cfg.cutModel, function (v) { L.cfg.cutModel = v; L.save(); });
    L.seg($('#cScale'), L.cfg.cutScale, function (v) { L.cfg.cutScale = v; L.save(); });
    L.seg($('#cMode'), L.cfg.cutMode || 'remove', function (v) { L.cfg.cutMode = v; L.save(); });
    $('#cAuto').checked = L.cfg.autoPlace !== false;
    $('#cAuto').onchange = function () { L.cfg.autoPlace = this.checked; L.save(); };
    ['cSoft', 'cShift'].forEach(function (id) { $('#' + id).oninput = function () { $('#' + id + 'V').textContent = this.value; }; });

    var drop = $('#cDrop');
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', function (e) { if (!drop.contains(e.relatedTarget)) drop.classList.remove('over'); });
    drop.addEventListener('drop', function (e) {
      e.preventDefault(); drop.classList.remove('over');
      var f = e.dataTransfer.files[0];
      if (f && /^image\//.test(f.type)) return fromBlob(f, f.name);
      var p = e.dataTransfer.getData('text/plain'); if (p && fs.existsSync(p)) return fromPath(p);
      L.toast('Drop an image file', 'warn');
    });
    $('#cUpload').onclick = function () { $('#cFile').click(); };
    $('#cFile').onchange = function () { var f = this.files[0]; if (f) fromBlob(f, f.name); this.value = ''; };
    $('#cPaste').onclick = doPaste;
    $('#cFromTl').onclick = function () {
      L.host('lumen_selectedMedia').then(function (r) {
        if (!r.ok) return L.toast(r.msg, 'warn');
        if (L.kindOf(r.msg) !== 'image') return L.toast('Selected clip is not an image', 'warn');
        fromPath(r.msg);
      });
    };
    document.addEventListener('paste', function (e) {
      if (!$('#view-cutout').classList.contains('active') || /input|textarea/i.test(document.activeElement.tagName)) return;
      C._pasted = true;
      var items = e.clipboardData && e.clipboardData.items || [];
      for (var i = 0; i < items.length; i++) if (items[i].type.indexOf('image/') === 0) { e.preventDefault(); return fromBlob(items[i].getAsFile(), 'pasted'); }
      e.preventDefault(); doPaste();
    });
    // CEP panels sometimes do not receive the paste event -> catch Ctrl/Cmd+V too
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && $('#view-cutout').classList.contains('active') && !/input|textarea/i.test(document.activeElement.tagName)) {
        setTimeout(function () { if (!C.busy && !C._pasted) doPaste(); C._pasted = false; }, 120);
      }
    });

    // compare slider drag
    var cmp = $('#cCompare'), dragging = false;
    function mv(e) { if (!dragging) return; var r = cmp.getBoundingClientRect(); setCompare(Math.max(0, Math.min(100, (e.clientX - r.left) / r.width * 100))); }
    cmp.addEventListener('mousedown', function (e) { if (C.busy) return; dragging = true; mv(e); });
    window.addEventListener('mousemove', mv); window.addEventListener('mouseup', function () { dragging = false; });
    L.makeDraggable($('#cAfter'), function () { return C.file; });

    $('#cPlace').onclick = function () { C.file && L.place(C.file, 'LUMEN/Cutouts', 'timeline'); };
    $('#cImport').onclick = function () { C.file && L.place(C.file, 'LUMEN/Cutouts', 'project'); };
    $('#cReveal').onclick = function () { C.file && L.reveal(C.file); };
    $('#cRerun').onclick = function () {
      if (!C.up || C.busy) return;
      if (L.editor && !L.editor.confirmDiscard()) return;
      setBusy(true); C.reapply = true;
      compose().then(function () { setBusy(false); L.toast('Edges updated — new PNG saved', 'ok'); addHistory(C.file); });
    };
    var hist = $('#cHistory');
    hist.addEventListener('dblclick', function (e) { var h = e.target.closest('.hitem'); if (h) L.place(h._f, 'LUMEN/Cutouts', 'timeline'); });
    // single click opens a recent cut-out in the editor
    var histT; hist.addEventListener('click', function (e) {
      var h = e.target.closest('.hitem'); if (!h || C.busy) return;
      clearTimeout(histT); if (e.detail > 1) return;
      histT = setTimeout(function () { L.editor && L.editor.openFile(h._f); }, 250);
    });
    C.addHistory = addHistory;
    loadHistory();
    stage('Ready', '', 0);
  };
})();
