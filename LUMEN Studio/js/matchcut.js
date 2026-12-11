/* MATCH CUT — one word stays locked in the centre of the frame, highlighted, while the page around it
   (font, size, layout, paper) changes every few frames. Cuts start slow, speed up to one frame each,
   then hold the last page. Output: JPG sequence placed on the timeline as one clip. */
(function () {
  'use strict';
  var $ = L.$, R = L.render;
  var MC = L.matchcut = {};

  /* ---------------- fonts ---------------- */
  var SERIF = ['Georgia', 'Times New Roman', 'Cambria', 'Palatino Linotype', 'Book Antiqua', 'Garamond', 'Constantia', 'Century Schoolbook',
    'Baskerville Old Face', 'Bodoni MT', 'Sitka Text', 'Baskerville', 'Hoefler Text', 'Didot', 'Charter', 'Iowan Old Style', 'Times', 'Palatino',
    'Liberation Serif', 'DejaVu Serif', 'Noto Serif'];
  var SANS = ['Segoe UI', 'Arial', 'Franklin Gothic Medium', 'Bahnschrift', 'Helvetica Neue', 'Helvetica', 'Avenir Next', 'Liberation Sans', 'DejaVu Sans'];
  var fontCache = null;
  function available(list) {
    var c = document.createElement('canvas').getContext('2d'), probe = 'Hollywood mmmwwwiii 0123', out = [];
    ['monospace', 'serif', 'sans-serif'].forEach(function (b) { c.font = '40px ' + b; available['_' + b] = c.measureText(probe).width; });
    list.forEach(function (f) {
      var ok = ['monospace', 'serif', 'sans-serif'].some(function (b) { c.font = '40px "' + f + '", ' + b; return Math.abs(c.measureText(probe).width - available['_' + b]) > 0.5; });
      if (ok) out.push(f);
    });
    return out;
  }
  function fonts() {
    if (!fontCache) {
      fontCache = { serif: available(SERIF), sans: available(SANS) };
      if (!fontCache.serif.length) fontCache.serif = ['serif'];
      if (!fontCache.sans.length) fontCache.sans = ['sans-serif'];
    }
    return fontCache;
  }
  function F(style, weight, size, fam) { return (style || 'normal') + ' ' + (weight || 400) + ' ' + Math.max(1, size).toFixed(1) + 'px "' + fam + '", ' + (SANS.indexOf(fam) >= 0 ? 'sans-serif' : 'serif'); }

  /* ---------------- words ---------------- */
  var FILLER = ('The meeting was moved twice and then quietly cancelled. Nobody could explain where the budget went. Officials confirmed the report but not the details. ' +
    'Witnesses described the scene as calm, then not calm. A spokesperson declined to comment further. The document runs to forty pages and answers nothing. ' +
    'Neighbours said they had noticed it for years. An internal review is expected next month. The company said it was reviewing its options. ' +
    'Several people were surprised, but not shocked. The schedule changed again on Tuesday. It is unclear who approved the final plan. ' +
    'Local residents gathered outside the building. The numbers were later revised downward. A second statement contradicted the first. ' +
    'Experts say the trend is likely to continue. The board met behind closed doors for three hours. Staff were told to keep the matter private. ' +
    'Records show the problem began much earlier. The investigation is still ongoing. Critics called the decision rushed. Supporters said it was long overdue. ' +
    'The vote passed by a narrow margin. Nobody has taken responsibility so far. The original email has since been deleted. Sources close to the matter remain divided. ' +
    'The deadline was extended for the third time. Questions remain about the timeline. He later said the comments were taken out of context. ' +
    'She said she had warned them months ago. The story first appeared in a small local paper. Officials promised a full update by Friday. ' +
    'The office did not respond to repeated requests. A similar case was reported last year. Everyone agreed it could have gone better. ' +
    'The plan looked simple on paper. It was described as routine. It was not routine. Most of the details are still unclear. ' +
    'The council will discuss it again next week. Several others checked their phones. The lights stayed on all night. Nobody read the second page.');
  var HEADS = ['{K}: still ongoing', 'Officials call {K} "a learning experience"', 'Mayor says {K} is not his problem', '"Nobody saw {K} coming," says spokesperson',
    'Inside the {K} story nobody asked for', '{K} returns, and nobody is surprised', 'Report: {K} was always like this', 'Critics divided over {K}',
    'Why {K} matters more than ever', 'Experts warn {K} is "a lot"', 'Sources say {K} was planned for months', 'The quiet rise of {K}', 'Board calls {K} "an exciting new chapter"'];
  var LEADS = ['Insiders say', 'Sources say', 'One witness said', 'Officials insist', 'Her publicist says'];
  var MASTS = ['THE DAILY LANTERN', 'NORTHGATE COURIER', 'THE MORNING LEDGER', 'EVENING POST & GAZETTE', 'THE WEEKLY BEACON', 'RIVERSIDE HERALD', 'THE CITY BULLETIN'];
  var BYLINES = ['By a Staff Reporter', 'From our correspondent', 'Filed late on Tuesday', 'By the News Desk', 'Special report'];

  function sentences(text) {
    var s = String(text || '').replace(/\s+/g, ' ').match(/[^.!?…।]+[.!?…।]+["'”’)]*|[^.!?…।]+$/g) || [];
    return s.map(function (x) { return x.trim(); }).filter(function (x) { return x.length > 2; });
  }

  /* ---------------- rhythm ---------------- */
  // returns cut lengths (in frames) for the moving part + the final hold
  MC.schedule = function (totalF, fps, s) {
    var holdF = Math.max(1, Math.round(s.hold * fps)), cutF = Math.max(1, totalF - holdF), out = [], t = 0, k = fps / 30;
    if (s.rhythm !== 'ramp') {
      // fixed speed: N page changes per second, spread evenly (1x = 1 page per second)
      var per = Math.max(0.25, +s.rhythm || 5), n = 0, prev = 0;
      while (prev < cutF) { n++; var next = Math.min(cutF, Math.max(prev + 1, Math.round(n * fps / per))); out.push(next - prev); prev = next; }
    } else {
      // starts at ~0.27 s per page and accelerates to 1 frame per page (like the classic edit)
      var start = Math.max(2, 8 * k * (s.speed / 0.27));
      while (t < cutF) {
        var u = t / cutF, e = Math.max(0, 1 - u / 0.86);
        var len = Math.max(1, Math.round(1 + (start - 1) * e));
        len = Math.min(len, cutF - t); out.push(len); t += len;
      }
    }
    out.push(holdF);
    return out;
  };

  /* ---------------- page layout (one cut) ---------------- */
  function pick(r, a) { return a[Math.floor(r() * a.length) % a.length]; }
  function between(r, a, b) { return a + (b - a) * r(); }

  MC.THEMES = {
    paper: { bg: [244, 244, 241], ink: '21,21,21', hiInk: '#141414', vig: 0.2, light: true },
    news: { bg: [238, 232, 219], ink: '32,27,22', hiInk: '#1b1712', vig: 0.26, light: true },
    dark: { bg: [16, 16, 19], ink: '238,238,238', hiInk: '#111111', vig: 0.45, light: false }
  };

  // builds a list of draw ops in design space (W x H)
  function layoutPage(m, seed, W, H) {
    var r = R.rng(seed * 7919 + 17), s = m.s, fm = fonts(), mc = m.measure;
    var K = m.K, cx = W / 2, by = H / 2 + 0.3 * K, ops = [];
    var word = s.word;
    var useSans = r() < 0.15;
    var fam = useSans ? pick(r, fm.sans) : pick(r, fm.serif);
    var roll = r(), type = m.isLastSeed === seed ? (r() < 0.6 ? 'body' : 'news') : roll < 0.45 ? 'body' : roll < 0.8 ? 'news' : 'quote';
    var pool = m.pool, heads = m.heads;
    function sent() { return pool[Math.floor(r() * pool.length) % pool.length]; }
    function run(minW, font) { var t = sent(); mc.font = font; while (mc.measureText(t).width < minW) t += ' ' + sent(); return t; }
    function width(t, font) { mc.font = font; return mc.measureText(t).width; }
    function text(t, x, y, font, a) { ops.push({ k: 't', t: t, x: x, y: y, f: font, a: a }); }

    var kwFont, before, after, alphaCtx;
    if (type === 'body') {
      var st = r() < 0.18 ? 'italic' : 'normal', wt = r() < 0.15 ? 600 : 400;
      kwFont = F(st, wt, K, fam);
      var lh = K * between(r, 1.6, 1.95);
      // keyword sentence
      var base = sent(), words = base.split(' '), idx = Math.max(1, Math.floor(r() * words.length));
      before = words.slice(0, idx).join(' ') + ' '; after = ' ' + words.slice(idx).join(' ');
      while (width(before, kwFont) < W * 0.6) before = sent() + ' ' + before;
      while (width(after, kwFont) < W * 0.6) after = after + ' ' + sent();
      alphaCtx = between(r, 0.62, 0.8);
      for (var j = -Math.ceil(by / lh) - 1; j <= Math.ceil((H - by) / lh) + 1; j++) {
        if (j === 0) continue;
        if (r() < 0.08) continue; // paragraph gap
        var x0 = -between(r, 0, W * 0.6), y = by + j * lh, t = run(W * 1.8, kwFont);
        if (r() < 0.18) { x0 = between(r, -W * 0.3, W * 0.05); t = t.split(' ').slice(0, 3 + Math.floor(r() * 6)).join(' ').replace(/[,;:]?$/, '.'); }
        text(t, x0, y, kwFont, between(r, 0.55, 0.8));
      }
    } else {
      var quote = type === 'quote';
      var hst = quote ? (r() < 0.6 ? 'italic' : 'normal') : (r() < 0.25 ? 'italic' : 'normal');
      var hwt = quote ? (r() < 0.5 ? 700 : 400) : (r() < 0.75 ? 700 : 400);
      kwFont = F(hst, hwt, K, fam);
      var head = pick(r, heads).replace(/\{K\}/g, '\u0001');
      if (quote && !/^["“]/.test(head)) head = '“' + head.replace(/^["“]|["”]$/g, '') + '”';
      var parts = head.split('\u0001');
      before = parts[0]; after = parts.slice(1).join(word);
      // wrap: the keyword line keeps a little context, rest goes to next lines (left aligned under the block)
      var lhH = K * between(r, 1.12, 1.3), maxRight = W * between(r, 0.82, 1.15);
      var kwW = width(word, kwFont), left = cx - kwW / 2 - width(before, kwFont);
      var aWords = after.split(' '), lineA = '', rest = [];
      for (var a = 0; a < aWords.length; a++) {
        var tryA = lineA + (a ? ' ' : '') + aWords[a];
        if (cx + kwW / 2 + width(tryA, kwFont) > maxRight && a > 0) { rest = aWords.slice(a); break; }
        lineA = tryA;
      }
      after = lineA;
      var nextLines = [], cur = '';
      rest.forEach(function (w2) { var tt = cur ? cur + ' ' + w2 : w2; if (left + width(tt, kwFont) > maxRight && cur) { nextLines.push(cur); cur = w2; } else cur = tt; });
      if (cur) nextLines.push(cur);
      // sometimes a headline line above the keyword line
      var above = [];
      if (quote && r() < 0.3) { var pre = pick(r, LEADS); above.push('“' + pre); before = before.replace(/^“/, ''); }
      var hA = 0.95;
      above.forEach(function (t2, i2) { text(t2, left, by - (above.length - i2) * lhH, kwFont, hA); });
      nextLines.forEach(function (t2, i2) { text(t2, left, by + (i2 + 1) * lhH, kwFont, hA); });
      alphaCtx = hA;
      var blockTop = by - K * 0.95 - above.length * lhH, blockBot = by + K * 0.3 + nextLines.length * lhH;

      // small body copy, masthead, byline
      var sf = pick(r, fm.serif), sz = K * between(r, 0.24, 0.32), sLh = sz * between(r, 1.45, 1.65), bodyF = F('normal', 400, sz, sf);
      var colL = Math.min(left, cx - W * 0.25) + between(r, -W * 0.04, W * 0.04), sA = 0.78;
      var topEnd = blockTop - K * 0.55, botStart = blockBot + K * 0.55;
      if (r() < 0.55) {
        var mast = pick(r, MASTS), mf = F('normal', 700, sz * 0.62, sf);
        var mw = width(mast, mf), my = topEnd - sz * 0.2;
        text(mast, cx - mw / 2, my, mf, 0.9);
        ops.push({ k: 'r', x: colL, y: my + sz * 0.45, w: W - colL * 2, h: Math.max(1, sz * 0.05), a: 0.35 });
        var dateF = F('normal', 400, sz * 0.48, sf), date = 'VOL. ' + (10 + Math.floor(r() * 80)) + ' · NO. ' + (100 + Math.floor(r() * 800)) + ' · LATE EDITION';
        text(date, cx - width(date, dateF) / 2, my + sz * 1.05, dateF, 0.7);
        topEnd = my - sz * 1.4;
      } else if (quote) {
        ops.push({ k: 'r', x: left, y: blockTop - K * 0.35, w: K * 0.9, h: Math.max(1, sz * 0.08), a: 0.55 });
        topEnd = blockTop - K * 0.75;
      }
      if (r() < 0.65) {
        var bf = F('italic', 400, sz * 0.72, sf); text(pick(r, BYLINES), left, botStart, bf, 0.62);
        botStart += sz * 1.6;
      }
      for (var yy = topEnd; yy > -sLh; yy -= sLh) text(run(W * 1.4, bodyF), colL, yy, bodyF, sA * between(r, 0.85, 1));
      for (var y2 = botStart + sz; y2 < H + sLh; y2 += sLh) { if (r() < 0.06) { y2 += sLh * 0.6; continue; } text(run(W * 1.4, bodyF), colL, y2, bodyF, sA * between(r, 0.85, 1)); }
    }

    // keyword line
    var kw = width(word, kwFont), kx = cx - kw / 2;
    text(before, kx - width(before, kwFont), by, kwFont, alphaCtx);
    text(after, kx + kw, by, kwFont, alphaCtx);
    var sizePx = parseFloat(/(\d+(\.\d+)?)px/.exec(kwFont)[1]);
    ops.push({ k: 'hi', x: kx, y: by, w: kw, f: kwFont, K: sizePx, seed: seed });
    return { ops: ops, kx: kx, by: by };
  }

  /* ---------------- drawing ---------------- */
  var noise = null;
  function noiseTile() {
    if (noise) return noise;
    noise = document.createElement('canvas'); noise.width = noise.height = 160;
    var c = noise.getContext('2d'), d = c.createImageData(160, 160);
    for (var i = 0; i < d.data.length; i += 4) { var v = Math.random() * 255; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255; }
    c.putImageData(d, 0, 0); return noise;
  }

  function drawHighlight(ctx, op, s, th, px) {
    var K = op.K, padX = K * 0.07, top = op.y - K * 0.86, h = K * 1.12, x = op.x - padX, w = op.w + padX * 2;
    var b = { x: x, y: top, w: w, h: h, r: 0, color: s.color, alpha: 1, blend: 'source-over', d3: s.d3, glow: s.glow, px: px, light: th.light };
    if (s.style === 'round') b.r = K * 0.16;
    else if (s.style === 'marker') { b.r = K * 0.1; b.alpha = 0.92; b.blend = th.light ? 'multiply' : 'source-over'; }
    else if (s.style === 'underline') { b.y = op.y + K * 0.02; b.h = K * 0.2; b.r = b.h / 2; }
    else if (s.d3) b.r = K * 0.05;
    if (s.style === 'marker' && !s.d3 && !(s.glow > 0)) {
      var r = R.rng(op.seed + 3);
      ctx.save(); ctx.globalAlpha = 0.92; if (th.light) ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.moveTo(x - K * 0.03, top + K * (0.06 + r() * 0.06)); ctx.lineTo(x + w + K * 0.02, top + K * (r() * 0.05));
      ctx.lineTo(x + w + K * 0.05, top + h - K * (0.02 + r() * 0.06)); ctx.lineTo(x, top + h + K * (r() * 0.05)); ctx.closePath(); ctx.fill();
      ctx.restore();
    } else R.paintBox(ctx, b);
    var tc = s.textColor && s.textColor !== 'auto' ? s.textColor : (s.style === 'underline' ? 'rgb(' + th.ink + ')' : th.hiInk);
    ctx.save();
    ctx.font = op.f; ctx.fillStyle = tc; ctx.textBaseline = 'alphabetic';
    if (s.d3) { ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowOffsetY = K * 0.03 * px; ctx.shadowBlur = K * 0.05 * px; }
    ctx.fillText(s.word, op.x, op.y);
    ctx.restore();
  }

  function drawOps(ctx, ops, th, s, withHi) {
    ctx.textBaseline = 'alphabetic';
    ops.forEach(function (o) {
      if (o.k === 't') { ctx.font = o.f; ctx.fillStyle = 'rgba(' + th.ink + ',' + o.a + ')'; ctx.fillText(o.t, o.x, o.y); }
      else if (o.k === 'r') { ctx.fillStyle = 'rgba(' + th.ink + ',' + o.a + ')'; ctx.fillRect(o.x, o.y, o.w, o.h); }
      else if (o.k === 'hi' && withHi) drawHighlight(ctx, o, s, th);
    });
  }

  // renders one full composited page into ctx (physical px), design size W x H
  function compose(ctx, m, seed, pw, ph) {
    var W = m.W, H = m.H, sc = pw / W, th = MC.THEMES[m.s.theme] || MC.THEMES.paper, s = m.s;
    var pg = layoutPage(m, seed, W, H), r = R.rng(seed + 99);
    // background
    var b = th.bg, j = th.light ? Math.round(between(r, -5, 3)) : Math.round(between(r, -3, 5));
    var bg = 'rgb(' + (b[0] + j) + ',' + (b[1] + j) + ',' + (b[2] + j) + ')';
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none';
    ctx.fillStyle = bg; ctx.fillRect(0, 0, pw, ph);
    // text layer
    var lay = m.layer(pw, ph), lc = lay.getContext('2d');
    lc.setTransform(1, 0, 0, 1, 0, 0); lc.clearRect(0, 0, pw, ph); lc.setTransform(sc, 0, 0, sc, 0, 0);
    drawOps(lc, pg.ops, th, s, false);
    var blur = s.depth * m.K * 0.075 * sc;
    if (blur > 0.4) {
      var ry = m.K * (2.1 + (1 - s.depth) * 2.5) * sc, rx = W * 0.6 * sc, cy = (pg.by - 0.3 * m.K) * sc;
      var mask = function (c, op) {
        c.globalCompositeOperation = op; c.save(); c.translate(pw / 2, cy); c.scale(rx / ry, 1);
        var g = c.createRadialGradient(0, 0, 0, 0, 0, ry); g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(0.5, 'rgba(0,0,0,1)'); g.addColorStop(1, 'rgba(0,0,0,0)');
        c.fillStyle = g; c.fillRect(-pw * 2, -ph * 2, pw * 6, ph * 6); c.restore(); c.globalCompositeOperation = 'source-over';
      };
      // blurred copy, faded out where the sharp copy lives (no ghosting)
      var bl = m.layer3(pw, ph), blc = bl.getContext('2d');
      blc.setTransform(1, 0, 0, 1, 0, 0); blc.globalCompositeOperation = 'source-over'; blc.clearRect(0, 0, pw, ph);
      blc.filter = 'blur(' + blur.toFixed(2) + 'px)'; blc.drawImage(lay, 0, 0); blc.filter = 'none';
      mask(blc, 'destination-out');
      var sh = m.layer2(pw, ph), shc = sh.getContext('2d');
      shc.setTransform(1, 0, 0, 1, 0, 0); shc.globalCompositeOperation = 'source-over'; shc.clearRect(0, 0, pw, ph); shc.drawImage(lay, 0, 0);
      mask(shc, 'destination-in');
      ctx.drawImage(bl, 0, 0); ctx.drawImage(sh, 0, 0);
    } else ctx.drawImage(lay, 0, 0);
    // the word + highlight, always sharp
    ctx.setTransform(sc, 0, 0, sc, 0, 0);
    pg.ops.forEach(function (o) { if (o.k === 'hi') drawHighlight(ctx, o, s, th, sc); });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // vignette
    if (s.vignette) {
      var vg = ctx.createRadialGradient(pw / 2, ph / 2, Math.min(pw, ph) * 0.35, pw / 2, ph / 2, Math.hypot(pw, ph) * 0.58);
      vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,' + th.vig + ')');
      ctx.fillStyle = vg; ctx.fillRect(0, 0, pw, ph);
    }
    if (s.grain) { ctx.globalAlpha = th.light ? 0.045 : 0.06; ctx.fillStyle = ctx.createPattern(noiseTile(), 'repeat'); ctx.fillRect(0, 0, pw, ph); ctx.globalAlpha = 1; }
  }

  /* model: everything needed to draw any frame */
  MC.build = function (s, W, H, fps) {
    var m = { s: s, W: W, H: H, fps: fps };
    m.measure = document.createElement('canvas').getContext('2d');
    var base = H > W ? W * 0.092 : H * 0.095;
    m.K = base * s.size;
    // keep long words inside the frame
    m.measure.font = F('normal', 700, m.K, fonts().serif[0]);
    var ww = m.measure.measureText(s.word).width;
    if (ww > W * 0.78) m.K *= (W * 0.78) / ww;
    var user = sentences(s.script);
    m.pool = user.length >= 3 ? user : user.concat(sentences(FILLER));
    var shortUser = user.filter(function (x) { return x.split(' ').length <= 9; }).map(function (x) {
      var w = x.split(' '), i = Math.max(1, Math.floor(w.length / 2)); return w.slice(0, i).join(' ') + ' {K} ' + w.slice(i).join(' ');
    });
    m.heads = HEADS.concat(shortUser, shortUser);
    m.frames = Math.max(2, Math.round(s.seconds * fps));
    m.cuts = MC.schedule(m.frames, fps, s);
    m.frameCut = new Array(m.frames);
    var f = 0; m.cuts.forEach(function (len, ci) { for (var k = 0; k < len && f < m.frames; k++) m.frameCut[f++] = ci; });
    while (f < m.frames) m.frameCut[f++] = m.cuts.length - 1;
    m.seedOf = function (ci) { return (s.seed * 131 + ci * 977) >>> 0; };
    m.isLastSeed = m.seedOf(m.cuts.length - 1);
    var l1 = document.createElement('canvas'), l2 = document.createElement('canvas'), l3 = document.createElement('canvas');
    function sized(c, w, h) { if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } return c; }
    m.layer = function (w, h) { return sized(l1, w, h); };
    m.layer2 = function (w, h) { return sized(l2, w, h); };
    m.layer3 = function (w, h) { return sized(l3, w, h); };
    m.keyAt = function (i) { return 'c' + m.frameCut[i]; };
    m.drawCut = function (ctx, ci, pw, ph) { compose(ctx, m, m.seedOf(ci), pw, ph); };
    m.draw = function (ctx, i, pw, ph) { m.drawCut(ctx, m.frameCut[Math.min(i, m.frames - 1)], pw, ph); };
    return m;
  };

  /* ---------------- panel UI ---------------- */
  var S, model = null, play = { on: false, raf: 0, cache: {} }, busy = false, cancel = false, hist = null, fmt = null;

  function settings() {
    return {
      word: ($('#mWord').value || '').trim() || 'Hollywood',
      color: MC.color.get(), textColor: MC.textColor.get(), d3: $('#m3d').checked, glow: $('#mGlow').checked ? +$('#mGlowAmt').value / 100 : 0, style: MC.styleSeg.get() || 'box', theme: MC.themeSeg.get() || 'paper',
      seconds: MC.lenSec(), rhythm: MC.rhythmSeg.get() || '5', speed: +$('#mSpeed').value / 100,
      hold: +$('#mHold').value / 10, size: +$('#mSize').value / 100, depth: +$('#mDepth').value / 100,
      vignette: $('#mVig').checked, grain: $('#mGrain').checked, script: $('#mScript').value, seed: L.cfg.mcSeed || 1
    };
  }
  function saveCfg(s) {
    L.cfg.mc = { word: s.word, color: s.color, textColor: s.textColor, d3: s.d3, glowOn: $('#mGlow').checked, glowAmt: $('#mGlowAmt').value, style: s.style, theme: s.theme, len: MC.lenSeg.get(), custom: +$('#mCustom').value, rhythm: s.rhythm,
      speed: $('#mSpeed').value, hold: $('#mHold').value, size: $('#mSize').value, depth: $('#mDepth').value, vignette: s.vignette, grain: s.grain,
      format: MC.formatSeg.get(), script: s.script };
    L.save();
  }
  function previewDims() {
    var f = MC.formatSeg.get(), w = 1920, h = 1080;
    if (f === '9x16') { w = 1080; h = 1920; } else if (f === 'seq' && fmt) { w = fmt.w; h = fmt.h; }
    return { w: w, h: h, fps: (fmt && fmt.fps) || 30 };
  }
  function rebuild() {
    S = settings(); saveCfg(S);
    var d = previewDims();
    model = MC.build(S, d.w, d.h, d.fps); play.cache = {};
    R.ratioBox($('#mView'), d.w, d.h);
    $('#mInfo').textContent = model.cuts.length + ' pages · ' + S.seconds + 's · ' + d.w + '×' + d.h + ' · ' + (+d.fps.toFixed(3)) + ' fps';
    if (!play.on) showFrame(model.frames - 1);
  }
  var rebuildSoon = L.debounce(rebuild, 160);

  function canvasSize() {
    var c = $('#mCanvas'), r = c.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    var w = Math.max(64, Math.round(r.width * dpr)), h = Math.max(36, Math.round(r.height * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; play.cache = {}; }
    return { c: c, w: w, h: h };
  }
  function cutCanvas(ci, w, h) {
    var key = ci + '@' + w;
    if (play.cache[key]) return play.cache[key];
    var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    model.drawCut(cv.getContext('2d'), ci, w, h);
    var keys = Object.keys(play.cache); if (keys.length > 80) delete play.cache[keys[0]];
    return (play.cache[key] = cv);
  }
  function showFrame(i) {
    if (!model) return;
    var z = canvasSize(), ctx = z.c.getContext('2d');
    ctx.drawImage(cutCanvas(model.frameCut[i], z.w, z.h), 0, 0);
    $('#mBar').style.width = ((i + 1) / model.frames * 100) + '%';
    $('#mTime').textContent = (i / model.fps).toFixed(1) + 's';
  }
  function togglePlay(on) {
    play.on = on == null ? !play.on : on;
    $('#mView').classList.toggle('playing', play.on);
    $('#mPlay').innerHTML = ICON(play.on ? 'pause' : 'play', 18);
    cancelAnimationFrame(play.raf);
    if (!play.on) return;
    var t0 = performance.now();
    (function tick(t) {
      var i = Math.floor((t - t0) / 1000 * model.fps);
      if (i >= model.frames) { showFrame(model.frames - 1); if ($('#mLoop').checked) { t0 = t; } else return togglePlay(false); }
      else showFrame(i);
      play.raf = requestAnimationFrame(tick);
    })(t0);
  }

  function render() {
    if (busy) { cancel = true; return; }
    var s = settings(); saveCfg(s);
    busy = true; cancel = false; togglePlay(false);
    var btn = $('#mRender'); btn.classList.add('busy'); btn.innerHTML = ICON('close') + 'Cancel';
    R.resolveFormat(MC.formatSeg.get()).then(function (f) {
      var m = MC.build(s, f.w, f.h, f.fps);
      return R.sequence({
        root: L.dirs.matchcut, name: s.word, w: f.w, h: f.h, frames: m.frames, quality: 0.93,
        draw: function (ctx, i, w, h) { m.draw(ctx, i, w, h); }, key: m.keyAt,
        isCancelled: function () { return cancel; },
        onProgress: function (p) { btn.style.setProperty('--p', Math.round(p * 100) + '%'); $('#mInfo').textContent = 'Rendering… ' + Math.round(p * 100) + '%'; }
      }).then(function (out) {
        try { L.fs.writeFileSync(L.path.join(out.dir, 'lumen.json'), JSON.stringify({ label: s.word, fps: f.fps, seconds: s.seconds, w: f.w, h: f.h })); } catch (e) {}
        hist && hist.add(out.dir);
        MC.last = { first: out.first, fps: f.fps, dir: out.dir };
        $('#mInfo').textContent = 'Done · ' + out.frames + ' frames · ' + f.w + '×' + f.h;
        return R.place(out.first, 'LUMEN/Match Cut', f.fps, $('#mToTl').checked ? 'timeline' : 'project');
      });
    }).catch(function (e) {
      if (e.message === 'cancelled') L.toast('Render cancelled', 'warn'); else { console.error(e); L.toast('Render failed: ' + e.message, 'err'); }
    }).then(function () {
      busy = false; btn.classList.remove('busy'); btn.style.removeProperty('--p');
      btn.innerHTML = ICON('film') + 'Create &amp; place on timeline'; rebuild();
    });
  }

  MC.init = function () {
    var c = L.cfg.mc || {};
    if (L.fs && !L.dirs.matchcut) { L.dirs.matchcut = L.path.join(L.data, 'Match Cut'); try { L.fs.mkdirSync(L.dirs.matchcut, { recursive: true }); } catch (e) {} }
    $('#mWord').value = c.word || 'Hollywood';
    $('#mScript').value = c.script || '';
    MC.color = R.swatches($('#mColors'), c.color || '#FFE44D', rebuild);
    MC.textColor = R.swatches($('#mTextColors'), c.textColor || 'auto', rebuild, [['auto', 'Auto']].concat(R.TEXT_SWATCHES));
    $('#m3d').checked = !!c.d3; $('#mGlow').checked = !!c.glowOn; if (c.glowAmt != null) $('#mGlowAmt').value = c.glowAmt;
    $('#mGlowRow').hidden = !c.glowOn;
    $('#m3d').onchange = rebuild; $('#mGlow').onchange = function () { $('#mGlowRow').hidden = !this.checked; rebuild(); };
    MC.lenSeg = L.seg($('#mLen'), c.len || '5', function (v) { $('#mCustomRow').hidden = v !== 'custom'; rebuild(); });
    $('#mCustomRow').hidden = (c.len || '5') !== 'custom';
    if (c.custom) $('#mCustom').value = c.custom;
    MC.lenSec = function () { var v = MC.lenSeg.get(); return v === 'custom' ? Math.max(1, Math.min(60, +$('#mCustom').value || 5)) : +v || 5; };
    MC.formatSeg = L.seg($('#mFormat'), c.format || 'seq', rebuild);
    MC.themeSeg = L.seg($('#mTheme'), c.theme || 'paper', rebuild);
    MC.styleSeg = L.seg($('#mStyle'), c.style || 'box', rebuild);
    var rv = /^(ramp|1|2|5|10|20)$/.test(c.rhythm) ? c.rhythm : '5';
    MC.rhythmSeg = L.seg($('#mRhythm'), rv, function (v) { $('#mSpeedRow').hidden = v !== 'ramp'; rebuild(); });
    $('#mSpeedRow').hidden = rv !== 'ramp';
    [['mSpeed', c.speed, function (v) { return (v / 100).toFixed(2) + 's'; }], ['mHold', c.hold, function (v) { return (v / 10).toFixed(1) + 's'; }],
      ['mSize', c.size, function (v) { return v + '%'; }], ['mDepth', c.depth, function (v) { return v; }], ['mGlowAmt', c.glowAmt, function (v) { return v + '%'; }]].forEach(function (x) {
      var el = $('#' + x[0]); if (x[1] != null) el.value = x[1];
      var out = $('#' + x[0] + 'V'), upd = function () { out.textContent = x[2](+el.value); };
      upd(); el.addEventListener('input', function () { upd(); rebuildSoon(); });
    });
    $('#mVig').checked = c.vignette !== false; $('#mGrain').checked = c.grain !== false;
    ['mVig', 'mGrain'].forEach(function (id) { $('#' + id).onchange = rebuild; });
    $('#mWord').addEventListener('input', rebuildSoon);
    $('#mScript').addEventListener('input', rebuildSoon);
    $('#mCustom').addEventListener('input', rebuildSoon);
    $('#mPlay').onclick = function () { togglePlay(); };
    $('#mCanvas').onclick = function () { togglePlay(); };
    $('#mShuffle').onclick = function () { L.cfg.mcSeed = (Math.random() * 1e9) >>> 0; rebuild(); if (!play.on) togglePlay(true); };
    $('#mRender').onclick = render;
    $('#mToTl').checked = L.cfg.mcToTl !== false; $('#mToTl').onchange = function () { L.cfg.mcToTl = this.checked; L.save(); };
    if (L.fs) hist = R.history($('#mHistory'), L.dirs.matchcut, 'LUMEN/Match Cut');
    window.addEventListener('resize', L.debounce(function () { if (model && L.view() === 'matchcut') { var d = previewDims(); R.ratioBox($('#mView'), d.w, d.h); if (!play.on) showFrame(model.frames - 1); } }, 80));
    R.sequenceInfo().then(function (f) { fmt = f; rebuild(); });
    rebuild();
  };
  MC.onShow = function () { setTimeout(function () { rebuild(); R.sequenceInfo().then(function (f) { fmt = f; rebuild(); }); }, 60); };
  MC.onHide = function () { togglePlay(false); };
})();
