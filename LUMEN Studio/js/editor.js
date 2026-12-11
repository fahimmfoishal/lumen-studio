/* LUMEN Cutout editor — refine the AI result before it goes to Premiere.
   Tools: View, Object, Magic, Lasso, Erase, Restore + selection ops, edge tools,
   adjustments, outline, shadow, background, rotate / flip / trim. */
(function () {
  'use strict';
  var $ = L.$, fs = L.fs, path = L.path;
  var E = L.editor = {};
  var S = null;                                   // the image being edited
  var view = { z: 1, x: 0, y: 0 }, dpr = 1, dirty = false;
  var tool = 'object', drag = null, lasso = null, space = false, fxTimer = null;
  var cv, ctx, vp, cursorEl, HASF = false;
  var FX = fxDefaults();

  function fxDefaults() {
    return { bright: 100, contrast: 100, sat: 100, hue: 0,
      outline: false, olColor: '#ffffff', olW: 12,
      shadow: false, shColor: '#000000', shOp: 55, shBlur: 18, shDist: 14,
      bg: 'none', bgColor: '#101014', bgBlur: 24 };
  }
  var HINTS = {
    view: 'Drag to move around the image. Wheel zooms, 0 fits it to the panel.',
    object: 'Click the subject to select all of it. Click an empty (removed) area to select that instead.',
    magic: 'Click a colour to select similar pixels next to it. Tolerance sets how similar.',
    lasso: 'Drag around an area to select it freehand.',
    erase: 'Paint to remove pixels. Alt-drag restores instead. Limited to the selection if there is one.',
    restore: 'Paint to bring back pixels from the original photo. Alt-drag erases instead.'
  };
  var KEYS = { v: 'view', o: 'object', w: 'magic', l: 'lasso', e: 'erase', r: 'restore' };

  /* ---------- small helpers ---------- */
  function mk(w, h) { var c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); c.ctx = c.getContext('2d'); return c; }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function bytesOf(blob) {
    if (blob.arrayBuffer) return blob.arrayBuffer();
    return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = rej; r.readAsArrayBuffer(blob); });
  }
  function stamp() { return new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14); }

  // separable box blur of a 0..255 mask (run twice = smooth triangle falloff)
  function boxBlur(src, W, H, r) {
    if (r < 1) return src.slice();
    var t = new Uint8Array(W * H), o = new Uint8Array(W * H), d = 2 * r + 1, x, y, s, row;
    for (y = 0; y < H; y++) {
      row = y * W; s = 0;
      for (x = -r; x <= r; x++) s += src[row + clamp(x, 0, W - 1)];
      for (x = 0; x < W; x++) { t[row + x] = s / d + 0.5; s += src[row + Math.min(W - 1, x + r + 1)] - src[row + Math.max(0, x - r)]; }
    }
    for (x = 0; x < W; x++) {
      s = 0;
      for (y = -r; y <= r; y++) s += t[clamp(y, 0, H - 1) * W + x];
      for (y = 0; y < H; y++) { o[y * W + x] = s / d + 0.5; s += t[Math.min(H - 1, y + r + 1) * W + x] - t[Math.max(0, y - r) * W + x]; }
    }
    return o;
  }
  function blur2(src, W, H, r) { return boxBlur(boxBlur(src, W, H, Math.ceil(r / 2)), W, H, Math.floor(r / 2) || 1); }
  // min (erode) / max (dilate) filter, square window
  function morph(src, W, H, r, grow) {
    var t = new Uint8Array(W * H), o = new Uint8Array(W * H), x, y, k, v, row;
    for (y = 0; y < H; y++) { row = y * W; for (x = 0; x < W; x++) { v = src[row + x]; for (k = 1; k <= r; k++) { var a = src[row + Math.max(0, x - k)], b = src[row + Math.min(W - 1, x + k)]; v = grow ? Math.max(v, a, b) : Math.min(v, a, b); } t[row + x] = v; } }
    for (x = 0; x < W; x++) for (y = 0; y < H; y++) { v = t[y * W + x]; for (k = 1; k <= r; k++) { var c = t[Math.max(0, y - k) * W + x], d = t[Math.min(H - 1, y + k) * W + x]; v = grow ? Math.max(v, c, d) : Math.min(v, c, d); } o[y * W + x] = v; }
    return o;
  }
  // scanline flood fill -> 0/255 mask
  function flood(sx, sy, test) {
    var W = S.W, H = S.H, m = new Uint8Array(W * H), st = [sx, sy];
    if (!test(sy * W + sx)) return m;
    while (st.length) {
      var y = st.pop(), x = st.pop(), row = y * W;
      if (m[row + x]) continue;
      var l = x, r = x;
      while (l > 0 && !m[row + l - 1] && test(row + l - 1)) l--;
      while (r < W - 1 && !m[row + r + 1] && test(row + r + 1)) r++;
      for (var k = l; k <= r; k++) m[row + k] = 255;
      for (var dy = -1; dy <= 1; dy += 2) {
        var ny = y + dy; if (ny < 0 || ny >= H) continue;
        var nrow = ny * W, inRun = false;
        for (k = l; k <= r; k++) {
          var ok = !m[nrow + k] && test(nrow + k);
          if (ok && !inRun) st.push(k, ny);
          inRun = ok;
        }
      }
    }
    return m;
  }

  /* ---------- canvases ---------- */
  function buildCanvases() {
    var W = S.W, H = S.H;
    S.orig = mk(W, H); var oi = S.orig.ctx.createImageData(W, H); oi.data.set(S.rgb); S.orig.ctx.putImageData(oi, 0, 0);
    S.cut = mk(W, H); S.cutImg = S.cut.ctx.createImageData(W, H); S.cutImg.data.set(S.rgb);
    S.selC = mk(W, H); S.selImg = S.selC.ctx.createImageData(W, H);
    syncCut(0, 0, W, H);
    S.sel = null; renderSel();
  }
  function syncCut(x0, y0, x1, y1) {
    var W = S.W, d = S.cutImg.data, a = S.alpha;
    x0 = clamp(Math.floor(x0), 0, S.W); y0 = clamp(Math.floor(y0), 0, S.H); x1 = clamp(Math.ceil(x1), 0, S.W); y1 = clamp(Math.ceil(y1), 0, S.H);
    if (x1 <= x0 || y1 <= y0) return;
    for (var y = y0; y < y1; y++) for (var x = x0, i = y * W + x0; x < x1; x++, i++) d[i * 4 + 3] = a[i];
    S.cut.ctx.putImageData(S.cutImg, 0, 0, x0, y0, x1 - x0, y1 - y0);
  }
  function syncAll() { syncCut(0, 0, S.W, S.H); }

  function renderSel() {
    var d = S.selImg.data, W = S.W, H = S.H, s = S.sel;
    if (!s) { d.fill(0); S.selC.ctx.putImageData(S.selImg, 0, 0); return; }
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
      var i = y * W + x, q = i * 4;
      if (!s[i]) { d[q + 3] = 0; continue; }
      var edge = x === 0 || y === 0 || x === W - 1 || y === H - 1 || !s[i - 1] || !s[i + 1] || !s[i - W] || !s[i + W];
      if (edge) { d[q] = 255; d[q + 1] = 255; d[q + 2] = 255; d[q + 3] = 235; }
      else { d[q] = 124; d[q + 1] = 92; d[q + 2] = 255; d[q + 3] = 80; }
    }
    S.selC.ctx.putImageData(S.selImg, 0, 0);
  }

  /* ---------- effects layers (rebuilt after edits, not during strokes) ---------- */
  function filterStr() { return 'brightness(' + FX.bright + '%) contrast(' + FX.contrast + '%) saturate(' + FX.sat + '%) hue-rotate(' + FX.hue + 'deg)'; }
  function adjOn() { return FX.bright !== 100 || FX.contrast !== 100 || FX.sat !== 100 || FX.hue !== 0; }
  function tinted(src, color, P) {
    var c = mk(src.width + 2 * P, src.height + 2 * P);
    c.ctx.drawImage(src, P, P); c.ctx.globalCompositeOperation = 'source-in'; c.ctx.fillStyle = color; c.ctx.fillRect(0, 0, c.width, c.height);
    return c;
  }
  function rebuildFx() {
    clearTimeout(fxTimer); fxTimer = null;
    if (!S) return;
    var W = S.W, H = S.H, P = 0;
    if (FX.outline) P = FX.olW;
    if (FX.shadow) P = Math.max(P, (FX.outline ? FX.olW : 0) + FX.shBlur * 2 + FX.shDist);
    P = Math.ceil(P); S.pad = P; S.fxC = null; S.bgC = null;
    if (FX.outline || FX.shadow) {
      var out = mk(W + 2 * P, H + 2 * P), shape = null;
      if (FX.outline) {
        var oc = tinted(S.cut, FX.olColor, 0), ol = mk(W + 2 * P, H + 2 * P), w = FX.olW;
        var n = clamp(Math.round(w * 1.6), 16, 64);
        [1, 0.66, 0.33].forEach(function (f) {
          for (var k = 0; k < n; k++) { var a = k / n * Math.PI * 2; ol.ctx.drawImage(oc, P + Math.cos(a) * w * f, P + Math.sin(a) * w * f); }
        });
        ol.ctx.drawImage(oc, P, P);
        shape = ol;
      }
      if (FX.shadow) {
        var sh = shape ? tinted(shape, FX.shColor, 0) : tinted(S.cut, FX.shColor, P), o = FX.shDist * 0.7071;
        if (HASF) out.ctx.filter = 'blur(' + FX.shBlur + 'px)';
        out.ctx.globalAlpha = FX.shOp / 100; out.ctx.drawImage(sh, o, o);
        out.ctx.globalAlpha = 1; out.ctx.filter = 'none';
      }
      if (shape) out.ctx.drawImage(shape, 0, 0);
      S.fxC = out;
    }
    if (FX.bg === 'blur') {
      var bg = mk(W, H), b = FX.bgBlur * 2;
      if (HASF) bg.ctx.filter = 'blur(' + FX.bgBlur + 'px)' + (adjOn() ? ' ' + filterStr() : '');
      bg.ctx.drawImage(S.orig, -b, -b, W + 2 * b, H + 2 * b);
      S.bgC = bg;
    }
    req();
  }
  function fxSoon() { clearTimeout(fxTimer); fxTimer = setTimeout(rebuildFx, 90); }

  // draws the finished image into any context (screen preview and export use the same code)
  function paint(c) {
    var W = S.W, H = S.H, P = S.pad || 0;
    if (FX.bg === 'color') { c.fillStyle = FX.bgColor; c.fillRect(0, 0, W, H); }
    else if (FX.bg === 'blur' && S.bgC) c.drawImage(S.bgC, 0, 0);
    if (S.fxC) c.drawImage(S.fxC, -P, -P);
    if (HASF && adjOn()) c.filter = filterStr();
    c.drawImage(S.cut, 0, 0);
    if (HASF) c.filter = 'none';
  }

  /* ---------- view ---------- */
  function req() { if (!dirty) { dirty = true; requestAnimationFrame(draw); } }
  function resize() {
    if (!S || !vp.offsetWidth) return;
    dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(vp.clientWidth * dpr); cv.height = Math.round(vp.clientHeight * dpr);
    req();
  }
  function fit() {
    if (!S) return;
    var w = vp.clientWidth, h = vp.clientHeight;
    view.z = Math.min((w - 20) / S.W, (h - 20) / S.H);
    view.x = (w - S.W * view.z) / 2; view.y = (h - S.H * view.z) / 2;
    req();
  }
  function zoomAt(mx, my, f) {
    var nz = clamp(view.z * f, 0.02, 32);
    view.x = mx - (mx - view.x) * (nz / view.z); view.y = my - (my - view.y) * (nz / view.z); view.z = nz;
    req(); moveCursor();
  }
  function draw() {
    dirty = false; if (!S) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
    ctx.imageSmoothingEnabled = view.z < 2.5;
    paint(ctx);
    if (S.sel) ctx.drawImage(S.selC, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (lasso && lasso.length > 1) {
      ctx.beginPath();
      lasso.forEach(function (p, i) { var x = p[0] * view.z + view.x, y = p[1] * view.z + view.y; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.stroke();
      ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]); ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.setLineDash([]);
    }
    $('#eZoom').textContent = Math.round(view.z * 100) + '%';
  }
  function toImg(e) {
    var r = cv.getBoundingClientRect();
    return [(e.clientX - r.left - view.x) / view.z, (e.clientY - r.top - view.y) / view.z];
  }

  /* ---------- undo ---------- */
  var MAXB = 260e6;
  function snap(full) { return full ? { full: 1, W: S.W, H: S.H, rgb: S.rgb.slice(), alpha: S.alpha.slice(), ai: S.ai.slice() } : { alpha: S.alpha.slice() }; }
  function bytes(st) { return st.full ? st.rgb.length + st.alpha.length * 2 : st.alpha.length; }
  function pushUndo(full) {
    S.undo.push(snap(full)); S.redo = [];
    var tot = 0;
    for (var i = S.undo.length - 1; i >= 0; i--) { tot += bytes(S.undo[i]); if (tot > MAXB && i < S.undo.length - 1) { S.undo.splice(0, i + 1); break; } }
    S.edited = true;
  }
  function apply(st) {
    if (st.full) { S.W = st.W; S.H = st.H; S.rgb = st.rgb; S.alpha = st.alpha; S.ai = st.ai; buildCanvases(); fit(); }
    else { S.alpha = st.alpha; syncAll(); }
    afterEdit();
  }
  function undo() { if (!S || !S.undo.length) return; var st = S.undo.pop(); S.redo.push(snap(!!st.full)); apply(st); }
  function redo() { if (!S || !S.redo.length) return; var st = S.redo.pop(); S.undo.push(snap(!!st.full)); apply(st); }
  function afterEdit() { S.edited = true; fxSoon(); req(); updateUI(); }

  /* ---------- selection ---------- */
  function setSel(m, mode) {
    var s = S.sel, N = S.W * S.H, i, any = false;
    if (mode === 'add' && s) { for (i = 0; i < N; i++) if (m[i]) s[i] = 255; }
    else if (mode === 'sub') { if (!s) return; for (i = 0; i < N; i++) if (m[i]) s[i] = 0; }
    else s = m;
    for (i = 0; i < N; i++) if (s[i]) { any = true; break; }
    S.sel = any ? s : null; renderSel(); req(); updateUI();
  }
  function objectSelect(p, mode) {
    var x = p[0] | 0, y = p[1] | 0; if (x < 0 || y < 0 || x >= S.W || y >= S.H) return;
    var a = S.alpha, solid = a[y * S.W + x] >= 128;
    setSel(flood(x, y, solid ? function (i) { return a[i] >= 128; } : function (i) { return a[i] < 128; }), mode);
  }
  function magicSelect(p, mode) {
    var x = p[0] | 0, y = p[1] | 0; if (x < 0 || y < 0 || x >= S.W || y >= S.H) return;
    var c = S.rgb, q = (y * S.W + x) * 4, r0 = c[q], g0 = c[q + 1], b0 = c[q + 2];
    var t = +$('#eTol').value / 100 * 441, t2 = t * t;
    var test = function (i) { var k = i * 4, dr = c[k] - r0, dg = c[k + 1] - g0, db = c[k + 2] - b0; return dr * dr + dg * dg + db * db <= t2; };
    if ($('#eContig').checked) return setSel(flood(x, y, test), mode);
    var m = new Uint8Array(S.W * S.H); for (var i = 0; i < m.length; i++) if (test(i)) m[i] = 255;
    setSel(m, mode);
  }
  function lassoSelect(pts, mode) {
    if (pts.length < 3) return;
    var c = mk(S.W, S.H); c.ctx.beginPath();
    pts.forEach(function (p, i) { i ? c.ctx.lineTo(p[0], p[1]) : c.ctx.moveTo(p[0], p[1]); });
    c.ctx.closePath(); c.ctx.fillStyle = '#fff'; c.ctx.fill();
    var d = c.ctx.getImageData(0, 0, S.W, S.H).data, m = new Uint8Array(S.W * S.H);
    for (var i = 0; i < m.length; i++) if (d[i * 4 + 3] >= 128) m[i] = 255;
    setSel(m, mode);
  }
  function softSel() { var f = +$('#eFeather').value; return f > 0 ? blur2(S.sel, S.W, S.H, f) : S.sel; }
  function selOp(kind) {
    if (!S || !S.sel) return;
    var a = S.alpha, N = a.length, i;
    if (kind === 'invert') { for (i = 0; i < N; i++) S.sel[i] = 255 - S.sel[i]; return setSel(S.sel, 'new'); }
    if (kind === 'clear') { S.sel = null; renderSel(); req(); return updateUI(); }
    if (kind === 'grow' || kind === 'shrink') { return setSel(morph(S.sel, S.W, S.H, Math.max(1, Math.round(Math.max(S.W, S.H) / 600)), kind === 'grow'), 'new'); }
    pushUndo(); var s = softSel();
    if (kind === 'remove') for (i = 0; i < N; i++) { if (s[i]) a[i] = a[i] * (255 - s[i]) / 255 + 0.5; }
    if (kind === 'keep') for (i = 0; i < N; i++) { if (s[i] < 255) a[i] = a[i] * s[i] / 255 + 0.5; }
    if (kind === 'restore') for (i = 0; i < N; i++) { if (s[i] > a[i]) a[i] = s[i]; }
    syncAll(); afterEdit();
  }

  /* ---------- brushes ---------- */
  function dab(cx, cy, erase, box) {
    var r = S.brush / 2, h = +$('#eHard').value / 100, W = S.W, a = S.alpha, s = S.sel;
    var x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(S.W, Math.ceil(cx + r)), y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(S.H, Math.ceil(cy + r));
    for (var y = y0; y < y1; y++) for (var x = x0; x < x1; x++) {
      var dx = x + 0.5 - cx, dy = y + 0.5 - cy, d = Math.sqrt(dx * dx + dy * dy) / r;
      if (d >= 1) continue;
      var f = (h >= 0.99 || d <= h) ? 1 : 1 - (d - h) / (1 - h); f = f * f * (3 - 2 * f);
      var i = y * W + x; if (s) f *= s[i] / 255; if (f <= 0) continue;
      a[i] = erase ? a[i] * (1 - f) : Math.max(a[i], 255 * f);
    }
    box[0] = Math.min(box[0], x0); box[1] = Math.min(box[1], y0); box[2] = Math.max(box[2], x1); box[3] = Math.max(box[3], y1);
  }
  function strokeTo(p) {
    var a = drag.last, dx = p[0] - a[0], dy = p[1] - a[1], dist = Math.sqrt(dx * dx + dy * dy), step = Math.max(1, S.brush * 0.2);
    var box = [1e9, 1e9, -1, -1];
    for (var t = step; t <= dist; t += step) dab(a[0] + dx * t / dist, a[1] + dy * t / dist, drag.erase, box);
    if (dist >= step) drag.last = [a[0] + dx * Math.floor(dist / step) * step / dist, a[1] + dy * Math.floor(dist / step) * step / dist];
    if (box[2] > 0) { syncCut(box[0], box[1], box[2], box[3]); req(); }
  }
  function setBrush(v) {
    if (!S) return;
    S.brush = clamp(Math.round(v), 1, +$('#eSize').max); $('#eSize').value = S.brush; $('#eSizeV').textContent = S.brush;
    moveCursor();
  }
  var lastMouse = null;
  function moveCursor(e) {
    if (e) lastMouse = e;
    var show = S && (tool === 'erase' || tool === 'restore') && lastMouse && !space;
    cursorEl.style.display = show ? 'block' : 'none';
    if (!show) return;
    var r = vp.getBoundingClientRect(), d = S.brush * view.z;
    cursorEl.style.width = cursorEl.style.height = d + 'px';
    cursorEl.style.transform = 'translate(' + (lastMouse.clientX - r.left - d / 2) + 'px,' + (lastMouse.clientY - r.top - d / 2) + 'px)';
  }

  /* ---------- edge tools ---------- */
  function edge(kind) {
    if (!S) return;
    var W = S.W, H = S.H, a = S.alpha, N = a.length, i, n;
    if (kind === 'defringe') {
      pushUndo(true);
      var c = S.rgb, R = 2;
      for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
        i = y * W + x; if (a[i] === 0 || a[i] > 245) continue;
        var sr = 0, sg = 0, sb = 0; n = 0;
        for (var yy = Math.max(0, y - R); yy <= Math.min(H - 1, y + R); yy++) for (var xx = Math.max(0, x - R); xx <= Math.min(W - 1, x + R); xx++) {
          var j = yy * W + xx; if (a[j] > 240) { sr += c[j * 4]; sg += c[j * 4 + 1]; sb += c[j * 4 + 2]; n++; }
        }
        if (!n) continue;
        var k = 1 - a[i] / 255, q = i * 4;
        c[q] += (sr / n - c[q]) * k; c[q + 1] += (sg / n - c[q + 1]) * k; c[q + 2] += (sb / n - c[q + 2]) * k;
      }
      var keepSel = S.sel; buildCanvases(); S.sel = keepSel; renderSel();
      return afterEdit();
    }
    pushUndo();
    if (kind === 'smooth') { var b = boxBlur(a, W, H, 1); for (i = 0; i < N; i++) a[i] = clamp((b[i] - 128) * 1.6 + 128, 0, 255); }
    if (kind === 'feather') S.alpha = a = blur2(a, W, H, Math.max(2, Math.round(Math.max(W, H) / 500)));
    if (kind === 'choke') S.alpha = a = morph(a, W, H, 1, false);
    if (kind === 'spread') S.alpha = a = morph(a, W, H, 1, true);
    if (kind === 'clean') {
      // drop small floating specks and fill small holes inside the subject
      var lim = Math.max(80, N * 0.003), seen = new Uint8Array(N), removed = 0, filled = 0;
      for (i = 0; i < N; i++) {
        if (seen[i]) continue;
        var solid = a[i] >= 128, list = [i], stack = [i], touches = false; seen[i] = 1;
        while (stack.length && list.length <= lim) {
          var p = stack.pop(), px = p % W, py = (p - px) / W;
          if (px === 0 || py === 0 || px === W - 1 || py === H - 1) touches = true;
          var nb = [px > 0 ? p - 1 : -1, px < W - 1 ? p + 1 : -1, py > 0 ? p - W : -1, py < H - 1 ? p + W : -1];
          for (var z = 0; z < 4; z++) { var q2 = nb[z]; if (q2 >= 0 && !seen[q2] && (a[q2] >= 128) === solid) { seen[q2] = 1; stack.push(q2); list.push(q2); } }
        }
        if (list.length > lim) { while (stack.length) { var p2 = stack.pop(), x2 = p2 % W, y2 = (p2 - x2) / W; var nb2 = [x2 > 0 ? p2 - 1 : -1, x2 < W - 1 ? p2 + 1 : -1, y2 > 0 ? p2 - W : -1, y2 < H - 1 ? p2 + W : -1]; for (var z2 = 0; z2 < 4; z2++) { var q3 = nb2[z2]; if (q3 >= 0 && !seen[q3] && (a[q3] >= 128) === solid) { seen[q3] = 1; stack.push(q3); } } } continue; }
        if (solid) { list.forEach(function (k) { a[k] = 0; }); removed++; }
        else if (!touches) { list.forEach(function (k) { a[k] = 255; }); filled++; }
      }
      L.toast('Removed ' + removed + ' speck' + (removed === 1 ? '' : 's') + ', filled ' + filled + ' hole' + (filled === 1 ? '' : 's'), 'ok');
    }
    syncAll(); afterEdit();
  }

  /* ---------- transform ---------- */
  function transform(kind) {
    if (!S) return;
    var W = S.W, H = S.H, N = W * H;
    if (kind === 'trim') {
      var a = S.alpha, x0 = W, y0 = H, x1 = -1, y1 = -1;
      for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) if (a[y * W + x] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < 0) return L.toast('Nothing left to keep', 'warn');
      if (x0 === 0 && y0 === 0 && x1 === W - 1 && y1 === H - 1) return L.toast('Already tight to the subject', 'ok');
      pushUndo(true);
      var nw = x1 - x0 + 1, nh = y1 - y0 + 1, map = function (nx, ny) { return (ny + y0) * W + nx + x0; };
      return remap(nw, nh, map);
    }
    pushUndo(true);
    if (kind === 'rotl') remap(H, W, function (nx, ny) { return nx * W + (W - 1 - ny); });
    if (kind === 'rotr') remap(H, W, function (nx, ny) { return (H - 1 - nx) * W + ny; });
    if (kind === 'fliph') remap(W, H, function (nx, ny) { return ny * W + (W - 1 - nx); });
    if (kind === 'flipv') remap(W, H, function (nx, ny) { return (H - 1 - ny) * W + nx; });
  }
  function remap(nw, nh, src) {
    var rgb = new Uint8ClampedArray(nw * nh * 4), al = new Uint8Array(nw * nh), ai = new Uint8Array(nw * nh);
    for (var y = 0; y < nh; y++) for (var x = 0; x < nw; x++) {
      var j = y * nw + x, i = src(x, y), q = i * 4, o = j * 4;
      rgb[o] = S.rgb[q]; rgb[o + 1] = S.rgb[q + 1]; rgb[o + 2] = S.rgb[q + 2]; rgb[o + 3] = 255;
      al[j] = S.alpha[i]; ai[j] = S.ai[i];
    }
    S.W = nw; S.H = nh; S.rgb = rgb; S.alpha = al; S.ai = ai;
    buildCanvases(); setBrush(S.brush); fit(); afterEdit();
  }

  /* ---------- save / open / close ---------- */
  function exportCanvas() {
    rebuildFx();
    var P = FX.bg === 'none' ? (S.pad || 0) : 0, c = mk(S.W + 2 * P, S.H + 2 * P);
    c.ctx.translate(P, P); paint(c.ctx);
    return c;
  }
  function save() {
    if (!S) return Promise.resolve();
    var btn = $('#eSave'); btn.disabled = true;
    var c = exportCanvas();
    return new Promise(function (res) { c.toBlob(res, 'image/png'); }).then(bytesOf).then(function (ab) {
      var base = path.basename(S.file || 'cutout.png').replace(/\.png$/i, '').replace(/_edit_\d+$/, '').slice(0, 50);
      var file = path.join(L.dirs.cutouts, base + '_edit_' + stamp() + '.png');
      fs.writeFileSync(file, Buffer.from(ab));
      S.file = file; S.edited = false;
      var C = L.cutout; C.file = file;
      C.addHistory && C.addHistory(file);
      $('#cReadyInfo').textContent = c.width + '×' + c.height + ' px · edited';
      var r = $('#cReady'); r.hidden = false; r.classList.remove('pop'); void r.offsetWidth; r.classList.add('pop');
      L.toast('Edits saved. Use Place on timeline below.', 'ok');
      updateUI();
    }).catch(function (e) { L.toast('Save failed: ' + (e.message || e), 'err'); }).then(function () { btn.disabled = false; });
  }

  E.confirmDiscard = function () { return !S || !S.edited || confirm('Discard your unsaved edits?'); };
  E.isOpen = function () { return !!S; };

  // d = { rgb: colour pixels (RGBA), rgba: final pixels with AI alpha, w, h }
  E.open = function (d, file) {
    var W = d.w, H = d.h, N = W * H, rgb = new Uint8ClampedArray(N * 4), alpha = new Uint8Array(N);
    for (var i = 0, q = 0; i < N; i++, q += 4) { rgb[q] = d.rgb[q]; rgb[q + 1] = d.rgb[q + 1]; rgb[q + 2] = d.rgb[q + 2]; rgb[q + 3] = 255; alpha[i] = d.rgba[q + 3]; }
    S = { W: W, H: H, rgb: rgb, alpha: alpha, ai: alpha.slice(), sel: null, file: file, undo: [], redo: [], edited: false, pad: 0 };
    FX = fxDefaults(); syncFxUI();
    buildCanvases();
    var mx = Math.max(400, Math.round(Math.max(W, H) / 2));
    $('#eSize').max = mx; setBrush(clamp(Math.round(Math.max(W, H) / 25), 4, 300));
    $('#cDrop').hidden = true; $('#cEditor').hidden = false;
    setTimeout(function () { resize(); fit(); rebuildFx(); }, 0);
    updateUI();
  };
  E.openFile = function (f) {
    if (!E.confirmDiscard()) return;
    var img = new Image();
    img.onload = function () {
      var c = mk(img.naturalWidth, img.naturalHeight); c.ctx.drawImage(img, 0, 0);
      var px = c.ctx.getImageData(0, 0, c.width, c.height).data;
      L.cutout.file = f; L.cutout.up = null;
      E.open({ rgb: px, rgba: px, w: c.width, h: c.height }, f);
      $('#cReadyInfo').textContent = c.width + '×' + c.height + ' px'; $('#cReady').hidden = false;
    };
    img.onerror = function () { L.toast('Could not open that image', 'err'); };
    img.src = L.fileUrl(f) + '?' + Date.now();
  };
  E.close = function () {
    S = null; lasso = null; drag = null;
    $('#cEditor').hidden = true; $('#cDrop').hidden = false;
  };
  function reset() {
    if (!E.confirmDiscard()) return;
    E.close();
    $('#cDropInner').hidden = false; $('#cStage').hidden = true; $('#cDrop').classList.remove('has');
    $('#cReady').hidden = true; L.cutout.file = null; L.cutout.up = null; L.cutout.alpha = null;
  }

  /* ---------- UI ---------- */
  function setTool(t) {
    tool = t;
    L.$$('#eTools button').forEach(function (b) { b.classList.toggle('on', b.dataset.t === t); });
    $('#eHint').textContent = HINTS[t];
    $('#eOptBrush').hidden = !(t === 'erase' || t === 'restore');
    $('#eOptMagic').hidden = t !== 'magic';
    vp.dataset.tool = t; moveCursor();
  }
  function updateUI() {
    if (!S) return;
    $('#eSel').hidden = !S.sel;
    $('#eUndo').disabled = !S.undo.length; $('#eRedo').disabled = !S.redo.length;
    $('#eSave').classList.toggle('pulse', !!S.edited);
  }
  function syncFxUI() {
    ['bright', 'contrast', 'sat', 'hue', 'olW', 'shOp', 'shBlur', 'shDist', 'bgBlur'].forEach(function (k) {
      var el = $('#fx-' + k); if (!el) return; el.value = FX[k]; var v = $('#fx-' + k + 'V'); if (v) v.textContent = FX[k];
    });
    ['olColor', 'shColor', 'bgColor'].forEach(function (k) { $('#fx-' + k).value = FX[k]; });
    $('#fx-outline').checked = FX.outline; $('#fx-shadow').checked = FX.shadow;
    L.$$('#fx-bg button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === FX.bg); });
    var seg = $('#fx-bg'); seg._move && seg._move();
  }

  E.init = function () {
    cv = $('#eCanvas'); ctx = cv.getContext('2d'); vp = $('#eView'); cursorEl = $('#eCursor');
    HASF = 'filter' in ctx;
    hydrateIcons($('#cEditor'));

    $('#eTools').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) setTool(b.dataset.t); });
    setTool('object');
    $('#eSize').oninput = function () { setBrush(+this.value); };
    $('#eHard').oninput = function () { $('#eHardV').textContent = this.value; };
    $('#eTol').oninput = function () { $('#eTolV').textContent = this.value; };
    $('#eFeather').oninput = function () { $('#eFeatherV').textContent = this.value; };
    $('#eSel').addEventListener('click', function (e) { var b = e.target.closest('[data-s]'); if (b) selOp(b.dataset.s); });
    $('#eUndo').onclick = undo; $('#eRedo').onclick = redo; $('#eFit').onclick = fit;
    $('#eRevert').onclick = function () { if (!S) return; pushUndo(); S.alpha.set(S.ai); syncAll(); afterEdit(); L.toast('Back to the AI cut-out', 'ok'); };
    $('#eSave').onclick = save;
    $('#eReset').onclick = reset;
    $('#ePro').addEventListener('click', function (e) {
      var b = e.target.closest('[data-edge],[data-tf]'); if (!b) return;
      b.dataset.edge ? edge(b.dataset.edge) : transform(b.dataset.tf);
    });

    // effects + adjustments
    ['bright', 'contrast', 'sat', 'hue', 'olW', 'shOp', 'shBlur', 'shDist', 'bgBlur'].forEach(function (k) {
      $('#fx-' + k).oninput = function () {
        FX[k] = +this.value; var v = $('#fx-' + k + 'V'); if (v) v.textContent = this.value;
        if (/^(bright|contrast|sat|hue)$/.test(k) && FX.bg !== 'blur') req(); else fxSoon();
      };
    });
    ['olColor', 'shColor', 'bgColor'].forEach(function (k) { $('#fx-' + k).oninput = function () { FX[k] = this.value; k === 'bgColor' ? req() : fxSoon(); }; });
    $('#fx-outline').onchange = function () { FX.outline = this.checked; fxSoon(); };
    $('#fx-shadow').onchange = function () { FX.shadow = this.checked; fxSoon(); };
    L.seg($('#fx-bg'), 'none', function (v) { FX.bg = v; rebuildFx(); });
    $('#fx-resetAdj').onclick = function () { FX.bright = 100; FX.contrast = 100; FX.sat = 100; FX.hue = 0; syncFxUI(); rebuildFx(); };

    // mouse
    vp.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    vp.addEventListener('wheel', function (e) {
      if (!S) return; e.preventDefault();
      var r = vp.getBoundingClientRect(); zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.15 : 1 / 1.15);
    }, { passive: false });
    vp.addEventListener('dblclick', function () { if (tool === 'view') fit(); });
    vp.addEventListener('mousedown', function (e) {
      if (!S) return; e.preventDefault();
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      var p = toImg(e), mode = e.shiftKey ? 'add' : e.altKey ? 'sub' : 'new';
      if (e.button === 2 || e.button === 1 || space || tool === 'view') { drag = { pan: 1, sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y }; vp.classList.add('panning'); return; }
      if (e.button !== 0) return;
      if (tool === 'object') objectSelect(p, mode);
      else if (tool === 'magic') magicSelect(p, mode);
      else if (tool === 'lasso') { drag = { lasso: 1, mode: mode }; lasso = [p]; }
      else {
        pushUndo(); drag = { brush: 1, last: p, erase: (tool === 'erase') !== e.altKey };
        var box = [1e9, 1e9, -1, -1]; dab(p[0], p[1], drag.erase, box); syncCut(box[0], box[1], box[2], box[3]); req();
      }
    });
    vp.addEventListener('mousemove', moveCursor);
    vp.addEventListener('mouseleave', function () { lastMouse = null; moveCursor(); });
    window.addEventListener('mousemove', function (e) {
      if (!drag || !S) return;
      if (drag.pan) { view.x = drag.vx + e.clientX - drag.sx; view.y = drag.vy + e.clientY - drag.sy; return req(); }
      var p = toImg(e);
      if (drag.lasso) { var l = lasso[lasso.length - 1]; if (Math.abs(p[0] - l[0]) + Math.abs(p[1] - l[1]) > 2 / view.z) { lasso.push(p); req(); } }
      if (drag.brush) strokeTo(p);
    });
    window.addEventListener('mouseup', function () {
      if (!drag) return;
      var d = drag; drag = null; vp.classList.remove('panning');
      if (d.lasso) { var pts = lasso; lasso = null; lassoSelect(pts, d.mode); req(); }
      if (d.brush) afterEdit();
    });

    // keyboard
    document.addEventListener('keydown', function (e) {
      if (!S || $('#cEditor').hidden || !$('#view-cutout').classList.contains('active')) return;
      if (/input|textarea|select/i.test(document.activeElement.tagName) && document.activeElement.type !== 'range') return;
      var k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
      if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (mod && k === 'y') { e.preventDefault(); redo(); }
      else if (mod && k === 'd') { e.preventDefault(); selOp('clear'); }
      else if (mod && k === 'i') { e.preventDefault(); selOp('invert'); }
      else if (mod && k === 's') { e.preventDefault(); save(); }
      else if (k === ' ') { e.preventDefault(); if (!space) { space = true; vp.classList.add('pan'); moveCursor(); } }
      else if (k === '[') setBrush(S.brush * 0.85);
      else if (k === ']') setBrush(S.brush * 1.18 + 1);
      else if ((k === 'delete' || k === 'backspace') && S.sel) { e.preventDefault(); selOp('remove'); }
      else if (k === 'escape' && S.sel) selOp('clear');
      else if (k === '0' && !mod) fit();
      else if (!mod && !e.altKey && KEYS[k]) setTool(KEYS[k]);
    });
    document.addEventListener('keyup', function (e) { if (e.key === ' ') { space = false; vp.classList.remove('pan'); moveCursor(); } });
    window.addEventListener('resize', L.debounce(function () { if (S) { resize(); } }, 60));
  };
})();
