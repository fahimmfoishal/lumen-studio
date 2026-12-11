/* LUMEN — shared frame renderer for Match Cut and Highlight.
   Draws every frame on a canvas, writes a numbered JPG sequence to disk and places it on the timeline
   as one clip (Premiere imports it as "numbered stills" at the chosen frame rate). */
(function () {
  'use strict';
  var fs = L.fs, path = L.path;
  var R = L.render = {};

  R.stamp = function () {
    var d = new Date(), z = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '_' + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds());
  };
  R.safe = function (s, fallback) {
    s = String(s || '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 32);
    return s || fallback || 'clip';
  };

  /* Ask Premiere for the active sequence size/fps. Falls back to 1920x1080 @ 30. */
  R.sequenceInfo = function () {
    return L.host('lumen_sequenceInfo').then(function (r) {
      if (!r.ok) return { w: 1920, h: 1080, fps: 30, found: false };
      var p = r.msg.split('|'), wh = p[0].split('x');
      var fps = parseFloat(p[1]) || 30;
      if (Math.abs(fps - 29.97) < 0.01) fps = 29.97; if (Math.abs(fps - 23.976) < 0.01) fps = 23.976; if (Math.abs(fps - 59.94) < 0.01) fps = 59.94;
      return { w: parseInt(wh[0], 10) || 1920, h: parseInt(wh[1], 10) || 1080, fps: fps, found: true };
    });
  };
  /* format: 'seq' | '16x9' | '9x16' | 'image' ; returns {w,h,fps} with even sizes */
  R.resolveFormat = function (format, imgW, imgH) {
    return R.sequenceInfo().then(function (s) {
      var w = s.w, h = s.h;
      if (format === '16x9') { w = 1920; h = 1080; }
      else if (format === '9x16') { w = 1080; h = 1920; }
      else if (format === 'image' && imgW) {
        var k = Math.min(1, 3840 / Math.max(imgW, imgH)); w = imgW * k; h = imgH * k;
      }
      return { w: Math.round(w / 2) * 2, h: Math.round(h / 2) * 2, fps: s.fps, seqFound: s.found };
    });
  };

  function toBuf(canvas, q) {
    return new Promise(function (res, rej) {
      canvas.toBlob(function (b) {
        if (!b) return rej(new Error('Could not encode frame'));
        if (b.arrayBuffer) return b.arrayBuffer().then(function (ab) { res(Buffer.from(ab)); }, rej);
        var r = new FileReader(); r.onload = function () { res(Buffer.from(r.result)); }; r.onerror = rej; r.readAsArrayBuffer(b);
      }, 'image/jpeg', q || 0.95);
    });
  }
  function write(f, buf) { return new Promise(function (res, rej) { fs.writeFile(f, buf, function (e) { e ? rej(e) : res(); }); }); }

  /* opts: { root, name, w, h, frames, draw(ctx, i, w, h), key(i) -> string|null (same key = same picture, encoded once),
             onProgress(p), isCancelled() }  -> Promise<{ dir, first, frames }> */
  R.sequence = function (opts) {
    if (!fs) return Promise.reject(new Error('Rendering needs Premiere (Node is not available here)'));
    var dir = path.join(opts.root, R.safe(opts.name) + '_' + R.stamp());
    fs.mkdirSync(dir, { recursive: true });
    var cv = document.createElement('canvas'); cv.width = opts.w; cv.height = opts.h;
    var ctx = cv.getContext('2d');
    var n = opts.frames, lastKey = null, lastBuf = null, pending = [], i = 0;
    function name(k) { var s = String(k); while (s.length < 5) s = '0' + s; return path.join(dir, 'frame_' + s + '.jpg'); }
    return new Promise(function (resolve, reject) {
      function step() {
        if (opts.isCancelled && opts.isCancelled()) return Promise.all(pending).then(function () { reject(new Error('cancelled')); });
        if (i >= n) return Promise.all(pending).then(function () { resolve({ dir: dir, first: name(0), frames: n }); }, reject);
        var k = opts.key ? opts.key(i) : null, idx = i++;
        var bufP;
        if (k != null && k === lastKey && lastBuf) bufP = lastBuf;
        else {
          ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none';
          opts.draw(ctx, idx, opts.w, opts.h);
          bufP = toBuf(cv, opts.quality); lastKey = k; lastBuf = bufP;
        }
        var wp = bufP.then(function (b) { return write(name(idx), b); });
        pending.push(wp);
        if (pending.length > 6) pending.shift();
        opts.onProgress && opts.onProgress(idx / n);
        // let the UI breathe every few frames
        (idx % 4 === 3 ? wp.then(function () { return new Promise(function (r) { setTimeout(r, 0); }); }) : bufP).then(step, reject);
      }
      step();
    });
  };

  /* place a rendered sequence (first frame path) on the timeline at the playhead */
  R.place = function (first, bin, fps, mode) {
    return L.host('lumen_import', [first.replace(/\\/g, '/'), bin, 'stills', mode || 'timeline', fps]).then(function (r) {
      L.toast(r.ok ? r.msg.charAt(0).toUpperCase() + r.msg.slice(1) : r.msg, r.ok ? 'ok' : 'err');
      return r;
    });
  };

  /* small "recent renders" strip: thumbnails of the first frame; double-click places again */
  R.history = function (box, root, bin) {
    function add(dir, prepend) {
      var first = path.join(dir, 'frame_00000.jpg'); if (!fs.existsSync(first)) return;
      var meta = {}; try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'lumen.json'), 'utf8')); } catch (e) {}
      var el = L.h('div', 'hitem seqitem', '<img src="' + L.fileUrl(first) + '?' + Date.now() + '"><em>' + L.esc(meta.label || path.basename(dir).replace(/_\d{8}_\d{6}$/, '')) + '</em>');
      el.title = (meta.label || '') + (meta.seconds ? ' · ' + meta.seconds + 's' : '') + '\nDouble-click to place on timeline · right-click to show the folder';
      el.ondblclick = function () { R.place(first, bin, meta.fps || 30); };
      el.oncontextmenu = function (e) { e.preventDefault(); L.reveal(dir); };
      if (prepend) box.insertBefore(el, box.firstChild); else box.appendChild(el);
      while (box.children.length > 12) box.lastChild.remove();
    }
    try {
      fs.readdirSync(root).map(function (n) { var p = path.join(root, n); try { return { p: p, t: fs.statSync(p).mtimeMs, d: fs.statSync(p).isDirectory() }; } catch (e) { return null; } })
        .filter(function (x) { return x && x.d; }).sort(function (a, b) { return b.t - a.t; }).slice(0, 12).forEach(function (x) { add(x.p, false); });
    } catch (e) {}
    return { add: function (dir) { add(dir, true); } };
  };

  /* sets a box's height from its width (for Premiere builds without CSS aspect-ratio) */
  R.ratioBox = function (box, w, h) {
    box.style.aspectRatio = w + ' / ' + h;
    var bw = box.parentNode.clientWidth || box.clientWidth, maxH = window.innerHeight * 0.52, hh = bw * h / w;
    if (hh > maxH) { box.style.width = Math.round(maxH * w / h) + 'px'; hh = maxH; } else box.style.width = '';
    box.style.height = Math.round(hh) + 'px';
  };

  /* seeded random */
  R.rng = function (seed) {
    var s = (seed >>> 0) || 1;
    return function () { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s % 1000003) / 1000003; };
  };

  R.roundRect = function (ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h); ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r); ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
  };

  /* colour swatches row: returns {get, set}
     list: [[value, label]] ; value can be a hex colour or a word ('auto' / 'original') shown as a text chip */
  R.SWATCHES = [['#FFE44D', 'Yellow'], ['#7CF06B', 'Green'], ['#FF5A5A', 'Red'], ['#FFA640', 'Orange'], ['#FF7AD5', 'Pink'], ['#5CC8FF', 'Blue']];
  R.TEXT_SWATCHES = [['#141414', 'Black'], ['#FFFFFF', 'White'], ['#E8231F', 'Red'], ['#FFE44D', 'Yellow'], ['#1F6BFF', 'Blue'], ['#14A44D', 'Green']];
  R.swatches = function (el, value, onChange, list) {
    list = list || R.SWATCHES;
    el.classList.add('swatches');
    el.innerHTML = list.map(function (s) {
      var isHex = s[0].charAt(0) === '#';
      return '<button class="sw' + (isHex ? '' : ' word') + '" data-c="' + s[0] + '" title="' + s[1] + '"' + (isHex ? ' style="--c:' + s[0] + '"' : '') + '>' + (isHex ? '' : s[1]) + '</button>';
    }).join('') + '<label class="sw custom" title="Pick any colour"><input type="color"><span></span></label>';
    var picker = el.querySelector('input[type=color]'), cur = value || list[0][0];
    function mark() {
      var hit = false;
      L.$$('.sw[data-c]', el).forEach(function (b) { var on = b.dataset.c.toLowerCase() === String(cur).toLowerCase(); b.classList.toggle('on', on); hit = hit || on; });
      var cu = el.querySelector('.custom'); cu.classList.toggle('on', !hit);
      if (cur.charAt(0) === '#') { cu.style.setProperty('--c', cur); picker.value = cur.length === 7 ? cur : '#ffe44d'; }
    }
    el.addEventListener('click', function (e) { var b = e.target.closest('.sw[data-c]'); if (!b) return; cur = b.dataset.c; mark(); onChange && onChange(cur); });
    picker.addEventListener('input', function () { cur = this.value; mark(); onChange && onChange(cur); });
    mark();
    return { get: function () { return cur; }, set: function (c) { cur = c; mark(); } };
  };

  /* ---------- colour helpers ---------- */
  R.rgb = function (hex) {
    var c = String(hex || '#000').replace('#', ''); if (c.length === 3) c = c.replace(/(.)/g, '$1$1');
    var n = parseInt(c, 16) || 0; return [n >> 16 & 255, n >> 8 & 255, n & 255];
  };
  R.shade = function (hex, f) { // f < 0 darker, f > 0 lighter
    var c = R.rgb(hex).map(function (v) { return Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f); });
    return 'rgb(' + c.join(',') + ')';
  };
  R.rgba = function (hex, a) { return 'rgba(' + R.rgb(hex).join(',') + ',' + a + ')'; };

  /* ---------- the highlight box, shared by Match Cut and Highlight ----------
     b: { x, y, w, h, r (corner radius), color, alpha, blend ('source-over'|'multiply'|'screen'),
          cw (revealed width from the left, default w), d3 (bool), glow (0..1), px (device px per unit), light (bool, page is light) }
     Every effect follows the reveal, so a sweeping marker keeps its 3D edge and glow as it moves. */
  function boxPath(ctx, x, y, w, h, r) { R.roundRect(ctx, x, y, w, h, Math.min(r, w / 2)); }
  function shadowPass(ctx, b, w, color, blur, dx, dy) {
    var OFF = 100000 / Math.max(b.px, 1e-3);
    ctx.save();
    ctx.shadowColor = color; ctx.shadowBlur = blur * b.px; ctx.shadowOffsetX = OFF * b.px + dx * b.px; ctx.shadowOffsetY = dy * b.px;
    ctx.fillStyle = '#000'; ctx.translate(-OFF, 0); boxPath(ctx, b.x, b.y, w, b.h, b.r); ctx.fill();
    ctx.restore();
  }
  R.paintBox = function (ctx, b) {
    var w = b.cw == null ? b.w : Math.min(b.w, b.cw);
    if (w <= 0.5) return;
    var h = b.h, a = b.alpha == null ? 1 : b.alpha;
    ctx.save();
    // glow: a soft halo in the highlight colour
    if (b.glow > 0) {
      ctx.globalAlpha = Math.min(1, a * (0.55 + b.glow * 0.45));
      ctx.globalCompositeOperation = b.light ? 'multiply' : 'screen';
      shadowPass(ctx, b, w, R.rgba(b.color, 0.95), h * (0.35 + b.glow * 0.9), 0, 0);
      if (b.glow > 0.5) shadowPass(ctx, b, w, R.rgba(b.color, 0.7), h * (0.2 + b.glow * 0.4), 0, 0);
    }
    if (b.d3) {
      var d = h * 0.11;
      // contact shadow under the block
      ctx.globalAlpha = a; ctx.globalCompositeOperation = b.light ? 'multiply' : 'source-over';
      shadowPass(ctx, b, w, 'rgba(0,0,0,' + (b.light ? 0.38 : 0.6) + ')', h * 0.35, d * 0.6, d * 1.5);
      ctx.globalCompositeOperation = 'source-over';
      // extrusion (side of the block)
      var side = R.shade(b.color, -0.42), steps = Math.max(2, Math.round(d * b.px));
      ctx.fillStyle = side;
      for (var i = steps; i >= 1; i--) { var k = i / steps; boxPath(ctx, b.x + d * 0.45 * k, b.y + d * k, w, h, b.r); ctx.fill(); }
      // face with a light-to-dark bevel
      var g = ctx.createLinearGradient(0, b.y, 0, b.y + h);
      g.addColorStop(0, R.shade(b.color, 0.42)); g.addColorStop(0.38, b.color); g.addColorStop(1, R.shade(b.color, -0.14));
      ctx.fillStyle = g; boxPath(ctx, b.x, b.y, w, h, b.r); ctx.fill();
      // shine along the top edge
      ctx.save(); boxPath(ctx, b.x, b.y, w, h, b.r); ctx.clip();
      ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = Math.max(1 / b.px, h * 0.06);
      ctx.beginPath(); ctx.moveTo(b.x + b.r * 0.8, b.y + h * 0.06); ctx.lineTo(b.x + w - b.r * 0.8, b.y + h * 0.06); ctx.stroke();
      ctx.restore();
    } else {
      ctx.globalAlpha = a; ctx.globalCompositeOperation = b.blend || 'source-over';
      ctx.fillStyle = b.color; boxPath(ctx, b.x, b.y, w, h, b.r); ctx.fill();
    }
    ctx.restore();
  };
})();
