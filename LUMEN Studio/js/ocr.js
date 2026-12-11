/* LUMEN — reads the words (and where they are) in an image, using the OCR that is built into the OS.
   Windows 10/11: Windows.Media.Ocr through a hidden PowerShell (no window, no download).
   macOS 10.15+: Apple Vision through osascript.
   Result: { words: [{ t, x, y, w, h, line }], lines: [{ x, y, w, h, words: [i...] }] } in image pixels. */
(function () {
  'use strict';
  var fs = L.fs, path = L.path;
  var O = L.ocr = {};

  var PS = [
    'param([string]$In, [string]$Out, [string]$Lang)',
    '$ErrorActionPreference = "Stop"',
    'try {',
    '  Add-Type -AssemblyName System.Runtime.WindowsRuntime',
    '  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]',
    '  $null = [Windows.Storage.Streams.RandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]',
    '  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]',
    '  $null = [Windows.Foundation.IAsyncOperation`1, Windows.Foundation, ContentType = WindowsRuntime]',
    '  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]',
    '  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]',
    '  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]',
    '  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq \'AsTask\' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq \'IAsyncOperation`1\' })[0]',
    '  function Await($op, [Type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $null = $task.Wait(-1); $task.Result }',
    '  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($In)) ([Windows.Storage.StorageFile])',
    '  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])',
    '  $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])',
    '  $bmp = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])',
    '  $eng = $null',
    '  if ($Lang) { try { $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($Lang)) } catch {} }',
    '  if (-not $eng) { $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }',
    '  if (-not $eng) { $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new(\'en-US\')) }',
    '  if (-not $eng) { throw "No OCR language pack is installed in Windows" }',
    '  $res = Await ($eng.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])',
    '  $sb = New-Object System.Text.StringBuilder',
    '  foreach ($ln in $res.Lines) {',
    '    $null = $sb.Append("L`n")',
    '    foreach ($w in $ln.Words) { $r = $w.BoundingRect; $null = $sb.Append("W|" + [int]$r.X + "|" + [int]$r.Y + "|" + [int]$r.Width + "|" + [int]$r.Height + "|" + $w.Text + "`n") }',
    '  }',
    '  $stream.Dispose()',
    '  [System.IO.File]::WriteAllText($Out, $sb.ToString(), (New-Object System.Text.UTF8Encoding $false))',
    '} catch {',
    '  [System.IO.File]::WriteAllText($Out, "ERR|" + $_.Exception.Message, (New-Object System.Text.UTF8Encoding $false))',
    '}'
  ].join('\r\n');

  var JXA = [
    "ObjC.import('Foundation'); ObjC.import('Vision');",
    'function run(argv) {',
    '  var out = [], W = +argv[1], H = +argv[2];',
    '  try {',
    '    var url = $.NSURL.fileURLWithPath(argv[0]);',
    '    var req = $.VNRecognizeTextRequest.alloc.init; req.recognitionLevel = 0; req.usesLanguageCorrection = true;',
    '    var h = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $.NSDictionary.dictionary);',
    '    h.performRequestsError($.NSArray.arrayWithObject(req), null);',
    '    var res = req.results;',
    '    for (var i = 0; i < res.count; i++) {',
    '      var obs = res.objectAtIndex(i), c = obs.topCandidates(1).objectAtIndex(0), s = c.string.js, lb = obs.boundingBox;',
    "      out.push('L'); var re = /\\S+/g, m;",
    '      while ((m = re.exec(s))) {',
    '        var bb = null;',
    '        try { var ro = c.boundingBoxForRangeError($.NSMakeRange(m.index, m[0].length), null); if (ro) bb = ro.boundingBox; } catch (e) {}',
    '        if (!bb || !bb.size || !bb.size.width) { var f0 = m.index / s.length, f1 = (m.index + m[0].length) / s.length; bb = { origin: { x: lb.origin.x + lb.size.width * f0, y: lb.origin.y }, size: { width: lb.size.width * (f1 - f0), height: lb.size.height } }; }',
    "        out.push(['W', Math.round(bb.origin.x * W), Math.round((1 - bb.origin.y - bb.size.height) * H), Math.round(bb.size.width * W), Math.round(bb.size.height * H), m[0]].join('|'));",
    '      }',
    '    }',
    "  } catch (e) { return 'ERR|' + e; }",
    "  return out.join('\\n');",
    '}'
  ].join('\n');

  function parse(txt, scale) {
    txt = String(txt || '').replace(/^﻿/, '');
    if (/^ERR\|/.test(txt)) throw new Error(txt.slice(4).trim() || 'OCR failed');
    var words = [], lines = [], cur = null;
    txt.split(/\r?\n/).forEach(function (ln) {
      if (ln === 'L') { cur = { words: [] }; lines.push(cur); return; }
      if (ln.indexOf('W|') !== 0) return;
      var p = ln.split('|'), t = p.slice(5).join('|');
      if (!t) return;
      if (!cur) { cur = { words: [] }; lines.push(cur); }
      var w = { t: t, x: +p[1] / scale, y: +p[2] / scale, w: +p[3] / scale, h: +p[4] / scale, line: lines.length - 1 };
      cur.words.push(words.length); words.push(w);
    });
    lines = lines.filter(function (l) { return l.words.length; });
    lines.forEach(function (l, li) {
      var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      l.words.forEach(function (i) { var w = words[i]; w.line = li; x0 = Math.min(x0, w.x); y0 = Math.min(y0, w.y); x1 = Math.max(x1, w.x + w.w); y1 = Math.max(y1, w.y + w.h); });
      l.x = x0; l.y = y0; l.w = x1 - x0; l.h = y1 - y0;
    });
    // reading order: top to bottom, then left to right (columns stay roughly right)
    var order = lines.map(function (l, i) { return i; }).sort(function (a, b) {
      var A = lines[a], B = lines[b];
      if (Math.abs((A.y + A.h / 2) - (B.y + B.h / 2)) < Math.min(A.h, B.h) * 0.5) return A.x - B.x;
      return A.y - B.y;
    });
    var nl = [], nw = [];
    order.forEach(function (li) {
      var l = lines[li], idx = [];
      l.words.map(function (i) { return words[i]; }).sort(function (a, b) { return a.x - b.x; }).forEach(function (w) { w.line = nl.length; idx.push(nw.length); nw.push(w); });
      l.words = idx; nl.push(l);
    });
    return { words: nw, lines: nl };
  }

  O.available = function () { return !!fs && (L.isWin || process.platform === 'darwin'); };

  /* img: HTMLImageElement / canvas. Small text is read better when enlarged, so we upscale up to ~2x. */
  O.read = function (img, lang) {
    if (!O.available()) return Promise.reject(new Error('Text reading needs Windows 10/11 or macOS'));
    var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    var scale = Math.max(1, Math.min(2.2, 3600 / Math.max(iw, ih)));
    var cv = document.createElement('canvas'); cv.width = Math.round(iw * scale); cv.height = Math.round(ih * scale);
    var c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
    c.imageSmoothingQuality = 'high'; c.drawImage(img, 0, 0, cv.width, cv.height);
    var id = Date.now() + '_' + Math.floor(Math.random() * 1e4);
    var inP = path.join(L.dirs.cache, 'ocr_' + id + '.png'), outP = path.join(L.dirs.cache, 'ocr_' + id + '.txt');
    var cp = require('child_process');
    return new Promise(function (res, rej) { cv.toBlob(function (b) { b ? res(b) : rej(new Error('encode')); }, 'image/png'); })
      .then(function (b) { return b.arrayBuffer ? b.arrayBuffer() : new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = rej; r.readAsArrayBuffer(b); }); })
      .then(function (ab) { fs.writeFileSync(inP, Buffer.from(ab)); })
      .then(function () {
        return new Promise(function (res, rej) {
          if (L.isWin) {
            var ps1 = path.join(L.dirs.cache, 'lumen_ocr_v1.ps1');
            if (!fs.existsSync(ps1)) fs.writeFileSync(ps1, '﻿' + PS, 'utf8');
            cp.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-In', inP, '-Out', outP, '-Lang', lang || ''],
              { windowsHide: true, timeout: 60000 }, function (err, so, se) {
                var txt = null; try { txt = fs.readFileSync(outP, 'utf8'); } catch (e) {}
                if (txt == null) return rej(new Error(err ? 'Windows OCR could not start: ' + (String(se || err.message).split('\n')[0]) : 'Windows OCR returned nothing'));
                res(txt);
              });
          } else {
            var js = path.join(L.dirs.cache, 'lumen_ocr_v1.js');
            if (!fs.existsSync(js)) fs.writeFileSync(js, JXA, 'utf8');
            cp.execFile('osascript', ['-l', 'JavaScript', js, inP, String(cv.width), String(cv.height)], { timeout: 60000, maxBuffer: 16 * 1024 * 1024 }, function (err, so, se) {
              if (err && !so) return rej(new Error('macOS text recognition failed: ' + String(se || err.message).split('\n')[0]));
              res(String(so));
            });
          }
        });
      })
      .then(function (txt) { return parse(txt, scale); })
      .then(function (r) { cleanup(); return r; }, function (e) { cleanup(); throw e; });
    function cleanup() { [inP, outP].forEach(function (f) { try { fs.unlinkSync(f); } catch (e) {} }); }
  };
  O._parse = parse; // for tests

  /* ---------------- matching typed text to the words found ---------------- */
  function norm(s) {
    s = String(s || '').toLowerCase();
    try { s = s.normalize('NFD').replace(/[̀-ͯ]/g, ''); } catch (e) {}
    return s.replace(/[\s.,;:!?"'“”‘’()\[\]{}<>«»\-–—_\/\\|*&^%$#@~`+=…]/g, '');
  }
  O.norm = norm;
  function lev(a, b) {
    if (a === b) return 0; if (!a.length) return b.length; if (!b.length) return a.length;
    var prev = new Array(b.length + 1), cur = new Array(b.length + 1), i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i;
      for (j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1));
      var t = prev; prev = cur; cur = t;
    }
    return prev[b.length];
  }
  function sim(a, b) { var m = Math.max(a.length, b.length); return m ? 1 - lev(a, b) / m : 0; }

  // best window of words matching `phrase`, starting at or after `from`; returns {a, b, score} (word indexes, inclusive)
  function findSeq(words, phrase, from, anchorEnd) {
    var pw = phrase.split(/\s+/).map(norm).filter(Boolean);
    if (!pw.length) return null;
    var target = pw.join(''), n = pw.length, best = null;
    for (var i = from || 0; i < words.length; i++) {
      // quick reject: first word must look similar
      if (sim(words[i].n, pw[0]) < 0.45 && !(n === 1 && words[i].n.indexOf(pw[0]) >= 0)) continue;
      for (var len = Math.max(1, n - 1); len <= n + 1 && i + len <= words.length; len++) {
        var cand = ''; for (var k = i; k < i + len; k++) cand += words[k].n;
        var sc = sim(cand, target);
        if (n === 1 && cand.indexOf(target) >= 0 && target.length >= 3) sc = Math.max(sc, 0.9);
        if (!best || sc > best.score + 1e-6) best = { a: i, b: i + len - 1, score: sc };
      }
      if (best && best.score === 1) break;
    }
    return best;
  }

  /* phrase may be "first words ... last words" to mark a long stretch
     returns { a, b, score } or null */
  O.match = function (data, phrase, from) {
    var words = data.words;
    words.forEach(function (w) { if (w.n == null) w.n = norm(w.t); });
    phrase = String(phrase || '').trim();
    if (!phrase) return null;
    var parts = phrase.split(/\s*(?:\.{3,}|…|->|→)\s*/).filter(Boolean);
    var res;
    if (parts.length >= 2) {
      var s = findSeq(words, parts[0], from || 0), e = s && findSeq(words, parts[parts.length - 1], s.a);
      if (!s || !e) return null;
      res = { a: s.a, b: Math.max(e.b, s.b), score: Math.min(s.score, e.score) };
    } else res = findSeq(words, phrase, from || 0);
    return res && res.score >= 0.72 ? res : null;
  };

  /* word range -> one rectangle per text line (in image px) */
  O.rects = function (data, a, b) {
    var out = [], cur = null;
    for (var i = a; i <= b; i++) {
      var w = data.words[i], ln = data.lines[w.line];
      if (!cur || cur.line !== w.line) { cur = { line: w.line, x0: w.x, x1: w.x + w.w, y: ln.y, h: ln.h }; out.push(cur); }
      else { cur.x0 = Math.min(cur.x0, w.x); cur.x1 = Math.max(cur.x1, w.x + w.w); }
    }
    return out.map(function (r) { return { x: r.x0, y: r.y, w: r.x1 - r.x0, h: r.h }; });
  };
})();
