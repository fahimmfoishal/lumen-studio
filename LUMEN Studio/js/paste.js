/* PASTE — copy an image anywhere, Ctrl+V in the panel, it lands on the timeline.
   Keeps PNG transparency: it prefers the ORIGINAL file (copied file, the browser's image link,
   or the Windows "PNG" clipboard format) over the flattened bitmap Windows hands out.
   Any format works: PNG, JPG, GIF, BMP, TIFF, PSD go in as-is; WebP, AVIF, SVG, ICO, HEIC, JFIF… are
   converted to transparent PNG first; video and audio files are placed directly. */
(function () {
  'use strict';
  var fs = L.fs, path = L.path, $ = L.$;
  var P = L.paste = {};
  var chain = Promise.resolve(), gotPasteEvent = false;

  // Premiere imports these as they are
  var SAFE = { png: 1, jpg: 1, jpeg: 1, gif: 1, bmp: 1, tif: 1, tiff: 1, psd: 1, ai: 1, eps: 1, tga: 1, exr: 1, dpx: 1 };
  // these get converted to PNG (transparency kept)
  var CONVERT = { webp: 1, avif: 1, svg: 1, svgz: 1, ico: 1, cur: 1, jfif: 1, pjpeg: 1, heic: 1, heif: 1, jxl: 1, apng: 1, wdp: 1, jxr: 1, dds: 1 };
  var MIME = { 'image/png': 'png', 'image/x-png': 'png', 'image/apng': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/pjpeg': 'jpg', 'image/gif': 'gif',
    'image/bmp': 'bmp', 'image/x-ms-bmp': 'bmp', 'image/tiff': 'tif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg',
    'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico', 'image/heic': 'heic', 'image/heif': 'heif', 'image/jxl': 'jxl',
    'image/vnd.adobe.photoshop': 'psd', 'image/x-photoshop': 'psd' };

  function active() { return $('#view-paste').classList.contains('active'); }
  function typing() { return /input|textarea|select/i.test(document.activeElement.tagName); }
  function extOf(p) { var m = /\.([a-z0-9]{1,5})$/i.exec(String(p).split(/[?#]/)[0]); return m ? m[1].toLowerCase() : ''; }
  function stamp() {
    var d = new Date(), z = function (n, w) { n = String(n); while (n.length < (w || 2)) n = '0' + n; return n; };
    return d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '_' + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds()) + '_' + z(d.getMilliseconds(), 3);
  }
  function outPath(base, ext) {
    base = String(base || 'Paste').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[^\w\- ]+/g, '').trim().slice(0, 40) || 'Paste';
    return path.join(L.dirs.pasted, base + '_' + stamp() + '.' + ext);
  }
  function bytesOf(blob) {
    if (blob.arrayBuffer) return blob.arrayBuffer();
    return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = rej; r.readAsArrayBuffer(blob); });
  }
  function writeFile(file, buf) { return new Promise(function (res, rej) { fs.writeFile(file, buf, function (er) { er ? rej(er) : res(file); }); }); }
  function isFile(p) { try { return !!p && fs.existsSync(p) && fs.statSync(p).isFile(); } catch (e) { return false; } }
  function localPath(s) {
    s = String(s || '').trim().split(/\r?\n/)[0].replace(/^"|"$/g, '');
    if (/^file:\/\//i.test(s)) { s = decodeURIComponent(s.replace(/^file:\/\/\/?/i, '')); if (!L.isWin) s = '/' + s.replace(/^\/+/, ''); }
    return isFile(s) ? s : null;
  }
  function webUrl(s) {
    s = String(s || '').trim();
    return /^(https?:\/\/\S+|data:image\/[^;,]+[;,]\S+)$/i.test(s) ? s : null;
  }
  function imgSrcFromHtml(html) {
    var m = /<img[^>]+?src\s*=\s*["']([^"']+)["']/i.exec(String(html || ''));
    return m ? m[1].replace(/&amp;/g, '&') : null;
  }

  /* ---------- decoding / encoding with the panel's own browser engine ---------- */
  function loadImg(src) {
    return new Promise(function (res, rej) {
      var img = new Image(); img.onload = function () { res(img); };
      img.onerror = function () { rej(new Error('decode')); }; img.src = src;
    });
  }
  function canvasOf(img, minSide) {
    var w = img.naturalWidth || 0, h = img.naturalHeight || 0;
    if (!w || !h) { w = h = minSide || 1024; }
    var k = minSide && Math.max(w, h) < minSide ? minSide / Math.max(w, h) : 1;
    var c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  }
  function pngBytes(canvas) {
    return new Promise(function (res, rej) { canvas.toBlob(function (b) { b ? bytesOf(b).then(res, rej) : rej(new Error('encode')); }, 'image/png'); });
  }
  function hasAlpha(canvas) {
    var d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    for (var i = 3; i < d.length; i += 4) if (d[i] < 250) return true;
    return false;
  }

  /* ---------- hidden PowerShell helper (Windows clipboard formats + WIC decoding), stays warm ---------- */
  var helper = null;
  function psHelper() {
    if (!L.isWin || !L.hasNode) return null;
    if (helper && !helper.dead) return helper;
    var cp = require('child_process');
    var p = cp.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', '-'], { windowsHide: true });
    var h = { p: p, buf: '', q: [], dead: false };
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', function (d) {
      h.buf += d; var k;
      while ((k = h.buf.indexOf('__LUMEN_END__')) >= 0) {
        var out = h.buf.slice(0, k); h.buf = h.buf.slice(k + 13).replace(/^\r?\n/, '');
        var j = h.q.shift(); if (j) { clearTimeout(j.t); j.res(out); }
      }
    });
    p.stderr.on('data', function () {});
    function die() { h.dead = true; h.q.forEach(function (j) { clearTimeout(j.t); j.rej(new Error('helper stopped')); }); h.q = []; }
    p.on('exit', die); p.on('error', die);
    p.stdin.on('error', function () {});
    p.stdin.write('[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms,System.Drawing,PresentationCore\n');
    helper = h; return h;
  }
  function ps(script, timeout) {
    var h = psHelper(); if (!h) return Promise.reject(new Error('no helper'));
    return new Promise(function (res, rej) {
      var job = { res: res, rej: rej };
      job.t = setTimeout(function () { try { h.p.kill(); } catch (e) {} h.dead = true; rej(new Error('clipboard helper timeout')); }, timeout || 10000);
      h.q.push(job);
      h.p.stdin.write('try { ' + script.replace(/\r?\n/g, ' ') + " } catch { 'ERR|' + $_ }; '__LUMEN_END__'\n");
    });
  }
  function q(s) { return "'" + String(s).replace(/'/g, "''") + "'"; }

  // read the OS clipboard: copied files, the lossless "PNG" format (keeps transparency), the HTML image link, the bitmap, text
  function nativeClipboard() {
    if (!L.hasNode) return Promise.resolve({});
    var tmpPng = path.join(L.dirs.cache, 'clip_' + Date.now() + '.png'), tmpBmp = path.join(L.dirs.cache, 'clipb_' + Date.now() + '.png');
    if (L.isWin) {
      var s = "$d=[Windows.Forms.Clipboard]::GetDataObject(); if(-not $d){'NONE'} else {" +
        "$f=[Windows.Forms.Clipboard]::GetFileDropList(); foreach($x in $f){'FILE|'+$x};" +
        "foreach($n in @('PNG','image/png')){ if($d.GetDataPresent($n)){ $s=$d.GetData($n); if($s -is [IO.Stream]){ $o=[IO.File]::Create(" + q(tmpPng) + "); $s.CopyTo($o); $o.Close(); 'PNG|" + tmpPng.replace(/'/g, "''") + "'; break } } };" +
        "if($d.GetDataPresent('HTML Format')){ $h=[string]$d.GetData('HTML Format'); $m=[regex]::Match($h,'<img[^>]+?src\\s*=\\s*[\"'']([^\"'']+)'); if($m.Success){'URL|'+$m.Groups[1].Value} };" +
        "$i=[Windows.Forms.Clipboard]::GetImage(); if($i){ $i.Save(" + q(tmpBmp) + ",[Drawing.Imaging.ImageFormat]::Png); 'IMG|" + tmpBmp.replace(/'/g, "''") + "' };" +
        "$t=[Windows.Forms.Clipboard]::GetText(); if($t){ 'TEXT|'+($t -split \"`n\")[0] } }";
      return ps(s).then(parseNative);
    }
    // macOS: PNG flavour keeps alpha; also files and text
    return new Promise(function (res) {
      var cp = require('child_process');
      cp.execFile('osascript', ['-e', 'try', '-e', 'set d to the clipboard as «class PNGf»', '-e', 'set f to open for access POSIX file "' + tmpPng + '" with write permission',
        '-e', 'write d to f', '-e', 'close access f', '-e', 'return "PNG|' + tmpPng + '"', '-e', 'on error', '-e', 'try', '-e', 'return "FILE|" & POSIX path of (the clipboard as «class furl»)',
        '-e', 'on error', '-e', 'return "TEXT|" & (the clipboard as text)', '-e', 'end try', '-e', 'end try'], { timeout: 10000 }, function (er, out) { res(parseNative(String(out || ''))); });
    });
  }
  function parseNative(out) {
    var r = { files: [] };
    String(out).split(/\r?\n/).forEach(function (l) {
      var i = l.indexOf('|'); if (i < 0) return; var k = l.slice(0, i), v = l.slice(i + 1).trim();
      if (k === 'FILE' && v) r.files.push(v); else if (k === 'PNG') r.png = v; else if (k === 'URL') r.url = v; else if (k === 'IMG') r.img = v; else if (k === 'TEXT') r.text = v;
    });
    return r;
  }

  /* ---------- download the original image behind a browser copy ---------- */
  function download(url) {
    if (/^data:/i.test(url)) {
      var m = /^data:([^;,]+)(;base64)?,(.*)$/i.exec(url); if (!m) return Promise.reject(new Error('bad data url'));
      var buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]));
      var file = outPath('Paste', MIME[m[1].toLowerCase()] || 'png');
      return writeFile(file, buf);
    }
    return new Promise(function (res, rej) {
      var done = false, timer = setTimeout(function () { done = true; rej(new Error('download timeout')); }, 15000);
      function get(u, hops) {
        var mod = /^https:/i.test(u) ? require('https') : require('http'), origin = (/^(https?:\/\/[^\/]+)/i.exec(u) || [])[1] || '';
        var req = mod.get(u, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept': 'image/avif,image/webp,image/png,image/svg+xml,image/*,*/*;q=0.8', 'Referer': origin + '/' } }, function (r) {
          if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && hops < 6) { r.resume(); return get(require('url').resolve(u, r.headers.location), hops + 1); }
          if (r.statusCode !== 200) { r.resume(); clearTimeout(timer); return rej(new Error('HTTP ' + r.statusCode)); }
          var type = String(r.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
          var ext = MIME[type] || extOf(u) || 'png';
          if (!/^image\//.test(type) && !SAFE[ext] && !CONVERT[ext]) { r.resume(); clearTimeout(timer); return rej(new Error('not an image')); }
          var chunks = [];
          r.on('data', function (c) { chunks.push(c); });
          r.on('end', function () {
            clearTimeout(timer); if (done) return;
            var name = decodeURIComponent((u.split(/[?#]/)[0].split('/').pop() || 'Paste'));
            var file = outPath(name, ext === 'jpeg' ? 'jpg' : ext);
            writeFile(file, Buffer.concat(chunks)).then(res, rej);
          });
          r.on('error', function (e) { clearTimeout(timer); rej(e); });
        });
        req.on('error', function (e) { clearTimeout(timer); rej(e); });
      }
      get(url, 0);
    });
  }

  /* ---------- make any file Premiere-ready ---------- */
  function convertToPng(file) {
    var ext = extOf(file), dest = outPath(path.basename(file), 'png');
    if (ext === 'jfif' || ext === 'pjpeg') { return new Promise(function (res, rej) { fs.copyFile(file, dest.replace(/\.png$/, '.jpg'), function (e) { e ? rej(e) : res(dest.replace(/\.png$/, '.jpg')); }); }); }
    // 1) the panel's browser engine (WebP, AVIF, SVG, ICO, APNG…)
    return loadImg(L.fileUrl(file) + '?' + Date.now()).then(function (img) {
      return pngBytes(canvasOf(img, /^svgz?$/.test(ext) ? 2000 : 0));
    }).then(function (ab) { return writeFile(dest, Buffer.from(ab)); }).catch(function () {
      // 2) Windows imaging codecs (HEIC, JPEG-XR, DDS… whatever Windows can open) / macOS sips
      if (L.isWin) {
        return ps("$s=[IO.File]::OpenRead(" + q(file) + "); $dec=[Windows.Media.Imaging.BitmapDecoder]::Create($s,[Windows.Media.Imaging.BitmapCreateOptions]::None,[Windows.Media.Imaging.BitmapCacheOption]::OnLoad); $e=New-Object Windows.Media.Imaging.PngBitmapEncoder; $e.Frames.Add($dec.Frames[0]); $o=[IO.File]::Create(" + q(dest) + "); $e.Save($o); $o.Close(); $s.Close(); 'OK'", 20000)
          .then(function (out) { if (out.indexOf('OK') < 0 || !isFile(dest)) throw new Error('Can’t read .' + ext + ' files on this PC'); return dest; });
      }
      return new Promise(function (res, rej) {
        require('child_process').execFile('sips', ['-s', 'format', 'png', file, '--out', dest], { timeout: 20000 }, function (er) { er || !isFile(dest) ? rej(new Error('Can’t read .' + ext + ' files')) : res(dest); });
      });
    });
  }
  function normalize(file) {
    var ext = extOf(file), kind = L.kindOf(file);
    if (SAFE[ext] || kind === 'video' || kind === 'audio') return Promise.resolve(file);
    if (CONVERT[ext] || kind === 'image') return convertToPng(file);
    // unknown extension: maybe still an image the engine can read
    return convertToPng(file).catch(function () { throw new Error('.' + (ext || '?') + ' files can’t be placed'); });
  }

  /* ---------- optional: logo mode — white background becomes transparent ---------- */
  function keyWhite(file) {
    if (!$('#pKeyWhite').checked || L.kindOf(file) !== 'image' || extOf(file) === 'psd') return Promise.resolve(file);
    return loadImg(L.fileUrl(file) + '?' + Date.now()).then(function (img) {
      var c = canvasOf(img, 0);
      if (hasAlpha(c)) return file;                         // already transparent, leave it
      var W = c.width, H = c.height, x = c.getContext('2d'), id = x.getImageData(0, 0, W, H), d = id.data, N = W * H;
      var tol = 38, dist = new Uint8Array(N), bg = new Uint8Array(N), st = [], i;
      for (i = 0; i < N; i++) { var k = i * 4; dist[i] = 255 - Math.min(d[k], d[k + 1], d[k + 2]); }
      function seed(j) { if (!bg[j] && dist[j] <= tol) { bg[j] = 1; st.push(j); } }
      for (i = 0; i < W; i++) { seed(i); seed((H - 1) * W + i); }
      for (i = 0; i < H; i++) { seed(i * W); seed(i * W + W - 1); }
      while (st.length) {
        var p = st.pop(), px = p % W;
        if (px > 0) seed(p - 1); if (px < W - 1) seed(p + 1); if (p >= W) seed(p - W); if (p < N - W) seed(p + W);
      }
      var removed = 0;
      for (i = 0; i < N; i++) {
        if (bg[i]) { d[i * 4 + 3] = 0; removed++; continue; }
        // soften the anti-aliased rim next to the removed background
        var px2 = i % W, near = (px2 > 0 && bg[i - 1]) || (px2 < W - 1 && bg[i + 1]) || (i >= W && bg[i - W]) || (i < N - W && bg[i + W]);
        if (near && dist[i] < tol * 3) {
          var a = Math.max(0.08, dist[i] / (tol * 3)), q2 = i * 4;
          for (var ch = 0; ch < 3; ch++) d[q2 + ch] = Math.max(0, Math.min(255, (d[q2 + ch] - 255 * (1 - a)) / a));
          d[q2 + 3] = Math.round(255 * a);
        }
      }
      if (removed < N * 0.02) return file;                   // no real white background found
      x.putImageData(id, 0, 0);
      return pngBytes(c).then(function (ab) { return writeFile(outPath(path.basename(file), 'png'), Buffer.from(ab)); });
    }).catch(function () { return file; });
  }

  /* ---------- pick the best source and place it ---------- */
  function fromBlob(blob, name) {
    var ext = MIME[blob.type] || extOf(name) || 'png';
    return bytesOf(blob).then(function (ab) { return writeFile(outPath(name || 'Paste', ext === 'jpeg' ? 'jpg' : ext), Buffer.from(ab)); });
  }
  function blobAlpha(blob) {
    if (!/^image\/(png|webp|gif|avif|svg)/.test(blob.type)) return Promise.resolve(false);
    var u = URL.createObjectURL(blob);
    return loadImg(u).then(function (img) { URL.revokeObjectURL(u); return hasAlpha(canvasOf(img, 0)); }, function () { URL.revokeObjectURL(u); return false; });
  }

  // c = { files: [File|path], blob, url, text } gathered from the paste event / clipboard API
  function resolve(c) {
    c = c || {};
    var files = (c.files || []).filter(Boolean);
    if (files.length) {
      var f = files[0];
      if (typeof f === 'string') return normalize(f);
      if (f.path && isFile(f.path)) return normalize(f.path);
      return fromBlob(f, f.name).then(normalize);
    }
    var url = c.url || webUrl(c.text), lp = localPath(c.url) || localPath(c.text);
    if (lp) return normalize(lp);
    var step = c.blob ? blobAlpha(c.blob) : Promise.resolve(false);
    return step.then(function (alpha) {
      if (alpha) return fromBlob(c.blob, 'Paste').then(normalize);       // already transparent: fastest path
      setHint('Getting the original image…');
      var tryUrl = url ? download(url).then(normalize) : Promise.reject();
      return tryUrl.catch(function () {
        return nativeClipboard().catch(function () { return {}; }).then(function (n) {
          if (n.files && n.files.length && isFile(n.files[0])) return normalize(n.files[0]);
          if (n.png && isFile(n.png)) return moveIn(n.png);
          var nurl = (!url && n.url) || null, nlp = localPath(n.url);
          if (nlp) return normalize(nlp);
          var next = nurl && webUrl(nurl) ? download(nurl).then(normalize) : Promise.reject();
          return next.catch(function () {
            if (c.blob) return fromBlob(c.blob, 'Paste').then(normalize);
            if (n.img && isFile(n.img)) return moveIn(n.img);
            var tl = localPath(n.text), tu = webUrl(n.text);
            if (tl) return normalize(tl);
            if (tu) return download(tu).then(normalize);
            throw new Error('Clipboard has no image or file');
          });
        });
      });
    });
  }
  function moveIn(tmp) { var dest = outPath('Paste', 'png'); try { fs.renameSync(tmp, dest); return Promise.resolve(dest); } catch (e) { return Promise.resolve(tmp); } }

  function place(file) {
    var mode = $('#pToTl').checked ? 'timeline' : 'project';
    var kind = L.kindOf(file);
    if (!kind || kind === 'project' || kind === 'mogrt') { L.toast('That file type can’t be placed', 'warn'); return Promise.resolve(); }
    flash();
    return L.place(file, 'LUMEN/Pasted', mode).then(function (r) { if (r && r.ok && kind === 'image') addHistory(file); });
  }
  function run(c) {
    chain = chain.then(function () {
      return resolve(c).then(keyWhite).then(place);
    }).catch(function (e) { L.toast(e.message || String(e), 'warn'); }).then(function () { setHint(); });
    return chain;
  }

  // gather everything the paste event offers
  function fromPasteEvent(e) {
    var cd = e.clipboardData; if (!cd) return null;
    var c = { files: [] }, i;
    for (i = 0; i < (cd.files || []).length; i++) c.files.push(cd.files[i]);
    var items = cd.items || [];
    for (i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.kind !== 'file') continue;
      var f = it.getAsFile(); if (!f) continue;
      if (/^image\//.test(it.type) && !c.files.length && !f.name) c.blob = f;
      else if (!c.files.length && /^image\//.test(it.type) && /^image\.\w+$/i.test(f.name)) c.blob = f;   // Chromium names bitmaps "image.png"
      else if (!c.files.length) c.files.push(f);
    }
    // a lone "image.png" bitmap is not a real file
    if (c.files.length === 1 && /^image\.png$/i.test(c.files[0].name || '') && !c.files[0].path) { c.blob = c.files[0]; c.files = []; }
    c.url = imgSrcFromHtml(cd.getData('text/html'));
    c.text = cd.getData('text/uri-list') || cd.getData('text/plain');
    return c;
  }
  // button / when the paste event never arrives
  function pasteFromClipboard() {
    setHint('Reading clipboard…');
    var api = navigator.clipboard && navigator.clipboard.read ? navigator.clipboard.read().then(function (items) {
      var c = {}, jobs = [];
      items.forEach(function (it) {
        var img = it.types.filter(function (t) { return /^image\//.test(t); })[0];
        if (img && !c.blob) jobs.push(it.getType(img).then(function (b) { c.blob = b; }));
        if (it.types.indexOf('text/html') >= 0) jobs.push(it.getType('text/html').then(function (b) { return b.text(); }).then(function (h) { c.url = c.url || imgSrcFromHtml(h); }));
      });
      return Promise.all(jobs).then(function () { return c; });
    }).catch(function () { return {}; }) : Promise.resolve({});
    return api.then(run);
  }

  /* ---------- UI ---------- */
  var HINT = 'It lands on the timeline at the playhead, on the first free video track.';
  function setHint(t) { $('#pHint').textContent = t || HINT; }
  function flash() { var d = $('#pDrop'); d.classList.remove('hit'); void d.offsetWidth; d.classList.add('hit'); }
  function addHistory(f) {
    var box = $('#pHistory'), el = L.h('div', 'hitem checker', '<img src="' + L.fileUrl(f) + '">');
    el._f = f; el.title = 'Double-click to place again · drag to timeline';
    L.makeDraggable(el, function () { return f; });
    box.insertBefore(el, box.firstChild); while (box.children.length > 18) box.lastChild.remove();
  }
  function loadHistory() {
    try {
      fs.readdirSync(L.dirs.pasted).filter(function (n) { return L.kindOf(n) === 'image'; })
        .map(function (n) { var p = path.join(L.dirs.pasted, n); return { p: p, t: fs.statSync(p).mtimeMs }; })
        .sort(function (a, b) { return a.t - b.t; }).slice(-18).forEach(function (x) { addHistory(x.p); });
    } catch (e) {}
  }

  P.init = function () {
    var tl = $('#pToTl');
    tl.checked = L.cfg.pasteToTimeline !== false;
    tl.onchange = function () { L.cfg.pasteToTimeline = this.checked; L.save(); $('#pPaste').lastChild.textContent = this.checked ? 'Paste to timeline' : 'Paste to project'; };
    tl.onchange.call(tl);
    var kw = $('#pKeyWhite');
    kw.checked = !!L.cfg.pasteKeyWhite;
    kw.onchange = function () { L.cfg.pasteKeyWhite = this.checked; L.save(); };
    $('#pPaste').onclick = pasteFromClipboard;

    document.addEventListener('paste', function (e) {
      if (!active() || typing()) return;
      gotPasteEvent = true; e.preventDefault();
      var c = fromPasteEvent(e);
      if (c && (c.files.length || c.blob || c.url || localPath(c.text) || webUrl(c.text))) run(c); else run({});
    });
    // some Premiere builds swallow the paste event -> catch Ctrl/Cmd+V and read the clipboard directly
    document.addEventListener('keydown', function (e) {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'v' || !active() || typing()) return;
      gotPasteEvent = false;
      setTimeout(function () { if (!gotPasteEvent) pasteFromClipboard(); gotPasteEvent = false; }, 80);
    });

    // dropping files works too (any format)
    var drop = $('#pDrop');
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', function (e) { if (!drop.contains(e.relatedTarget)) drop.classList.remove('over'); });
    drop.addEventListener('drop', function (e) {
      e.preventDefault(); drop.classList.remove('over');
      var dt = e.dataTransfer, files = [];
      for (var i = 0; i < dt.files.length; i++) files.push(dt.files[i]);
      run({ files: files, url: imgSrcFromHtml(dt.getData('text/html')), text: dt.getData('text/uri-list') || dt.getData('text/plain') });
    });

    $('#pHistory').addEventListener('dblclick', function (e) { var h = e.target.closest('.hitem'); if (h) run({ files: [h._f] }); });
    loadHistory();
    // warm up the clipboard helper so the first paste is instant
    setTimeout(function () { try { psHelper(); } catch (e) {} }, 1500);
    window.addEventListener('beforeunload', function () { try { helper && helper.p.kill(); } catch (e) {} });
  };
  P._resolve = resolve; P._normalize = normalize; P._native = nativeClipboard; P._download = download;   // for testing
})();
