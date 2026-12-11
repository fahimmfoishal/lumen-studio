/* HIGHLIGHT — give it a picture with text (article screenshot, document, slide), type the words to
   highlight and pick a colour for each. The panel finds the words in the picture and animates a
   marker sweeping across them, one after another. Output: JPG sequence placed on the timeline. */
(function () {
  'use strict';
  var $ = L.$, R = L.render, fs = L.fs, path = L.path;
  var H = L.highlight = {};

  function ease(p) { return p <= 0 ? 0 : p >= 1 ? 1 : 0.5 - Math.cos(Math.PI * p) / 2; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  /* ---------------- engine (pure drawing, no DOM state) ---------------- */
  function easeOut(p) { p = clamp(p, 0, 1); return 1 - Math.pow(1 - p, 3); }
  function easeBack(p) { p = clamp(p, 0, 1); var c = 1.4; return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2); }
  // smooth "random" wobble made of a few sine waves (same result every render)
  function wob(t, seed) { return (Math.sin(t * 1.31 + seed) * 0.5 + Math.sin(t * 2.17 + seed * 2.3) * 0.3 + Math.sin(t * 3.73 + seed * 4.1) * 0.2); }
  var DEG = Math.PI / 180;
  H.CAMS_STATIC = { still: 1, follow: 1 };

  // st: { img, iw, ih, rows:[{color, rects:[{x,y,w,h}]}], s:{style, sweep, gap, delay, hold, opacity, camera, bg, lenMode, len, motion, moAmt} }
  H.build = function (st, OW, OH, fps) {
    var s = st.s, m = { OW: OW, OH: OH, fps: fps || 30 };
    var valid = st.rows.filter(function (r) { return r.rects && r.rects.length; }), n = valid.length;
    // natural length from the timing sliders; Custom length stretches / squeezes every part to fit
    var nat = s.delay + n * s.sweep + Math.max(0, n - 1) * s.gap + s.hold, custom = s.lenMode === 'custom' && s.len > 0, k = 1;
    if (custom && nat > 0.01) {
      k = s.len / nat;
      s = Object.assign({}, s, { delay: s.delay * k, sweep: s.sweep * k, gap: s.gap * k, hold: s.hold * k });
    }
    m.natural = nat; m.stretch = k;
    var kk = Math.min(1, k), t = s.delay;
    m.rows = valid.map(function (r) {
      var len = r.rects.reduce(function (a, q) { return a + q.w; }, 0), row = { color: r.color, textColor: r.textColor, an: r.an, rects: r.rects, len: len, start: t, end: t + s.sweep };
      t = row.end + s.gap; return row;
    });
    var lastEnd = m.rows.length ? m.rows[m.rows.length - 1].end : s.delay;
    m.duration = custom ? clamp(s.len, 1, 15) : Math.max(1, lastEnd + s.hold);
    m.frames = Math.max(1, Math.round(m.duration * m.fps));
    var D = m.duration;

    // base fit of the picture inside the output frame
    var fit = Math.min(OW / st.iw, OH / st.ih), cover = Math.max(OW / st.iw, OH / st.ih);
    m.fit = fit;
    var zW = clamp(OW / (st.iw * fit), 1, 3), zH = clamp(OH / (st.ih * fit), 1, 3);   // zoom that fills width / height
    function full() { return { z: 1, cx: st.iw / 2, cy: st.ih / 2 }; }
    function box(list) {
      var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      list.forEach(function (q) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x + q.w); y1 = Math.max(y1, q.y + q.h); });
      return { x0: x0, y0: y0, x1: x1, y1: y1 };
    }
    function frameRow(r, cap) {
      var b = box(r.rects), bw = (b.x1 - b.x0) * fit, bh = (b.y1 - b.y0) * fit;
      var z = clamp(Math.min(OW * 0.78 / bw, OH * 0.42 / Math.max(bh, 1)), 1, cap);
      return { z: z, cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2 };
    }
    var keys = [{ t: 0, v: full() }], cam = s.camera;
    if (cam === 'follow') m.rows.forEach(function (r) {
      var prev = keys[keys.length - 1].v, tgt = frameRow(r, 2.2);
      keys.push({ t: Math.max(keys[keys.length - 1].t, r.start - 0.45 * kk), v: prev }, { t: r.start + 0.25 * kk, v: tgt });
    });
    if (cam === 'punch') m.rows.forEach(function (r, i) {
      var tgt = frameRow(r, 2.8), nx = m.rows[i + 1], last = keys[keys.length - 1];
      keys.push({ t: Math.max(last.t, r.start - 0.22 * kk), v: last.v }, { t: Math.max(last.t + 0.01, r.start + 0.04 * kk), v: tgt });
      var back = nx ? Math.min(r.end + 0.55 * kk, nx.start - 0.24 * kk) : r.end + 0.5 * kk;
      if (back > r.end + 0.05) keys.push({ t: Math.max(r.end + 0.02, back - 0.32 * kk), v: tgt }, { t: back, v: full() });
    });
    if (cam === 'reveal' && m.rows.length) {
      var first = frameRow(m.rows[0], 2.4);
      keys = [{ t: 0, v: first }, { t: Math.max(0.01, lastEnd), v: first }, { t: Math.max(0.02, lastEnd + Math.max(0.4, (D - lastEnd) * 0.85)), v: full() }];
    }
    var allBox = m.rows.length ? box([].concat.apply([], m.rows.map(function (r) { return r.rects; }))) : null;
    function camAt(tt) {
      var v, u = clamp(tt / D, 0, 1), e = ease(u);
      switch (cam) {
        case 'slow': v = { z: 1 + 0.07 * e }; break;
        case 'zoomout': v = { z: 1.14 - 0.14 * e }; break;
        case 'push': v = { z: 1 + 0.35 * e, cx: st.iw / 2 + ((allBox ? (allBox.x0 + allBox.x1) / 2 : st.iw / 2) - st.iw / 2) * e, cy: st.ih / 2 + ((allBox ? (allBox.y0 + allBox.y1) / 2 : st.ih / 2) - st.ih / 2) * e }; break;
        case 'kenburns': v = { z: 1.06 + 0.16 * e, fx: 0.3 + 0.4 * e, fy: 0.35 + 0.3 * e }; break;
        case 'panlr': v = { z: Math.max(1.25, zH), fx: 0.15 * u + 0.85 * e, fy: 0.5 }; break;
        case 'panrl': v = { z: Math.max(1.25, zH), fx: 1 - (0.15 * u + 0.85 * e), fy: 0.5 }; break;
        case 'pandown': v = { z: Math.max(1.25, zW), fx: 0.5, fy: 0.15 * u + 0.85 * e }; break;
        case 'panup': v = { z: Math.max(1.25, zW), fx: 0.5, fy: 1 - (0.15 * u + 0.85 * e) }; break;
        case 'handheld': v = { z: 1.09, fx: 0.5 + 0.2 * wob(tt * 1.1, 1), fy: 0.5 + 0.2 * wob(tt * 1.1, 7), rot: 0.55 * DEG * wob(tt * 0.9, 3) }; break;
        case 'spin': v = { z: 1.1 + 0.14 * e, rot: 4 * DEG * (e - 0.5) }; break;
        case 'still': case undefined: case null: v = {}; break;
        default:
          v = keys[keys.length - 1].v;
          for (var i = 1; i < keys.length; i++) if (tt < keys[i].t) {
            var a = keys[i - 1], b = keys[i], p = (tt - a.t) / Math.max(1e-3, b.t - a.t);
            p = cam === 'punch' ? easeOut(p) : ease(p);
            v = { z: a.v.z + (b.v.z - a.v.z) * p, cx: a.v.cx + (b.v.cx - a.v.cx) * p, cy: a.v.cy + (b.v.cy - a.v.cy) * p }; break;
          }
      }
      var z = v.z || 1, rot = v.rot || 0;
      if (rot) z *= 1 + Math.abs(Math.sin(rot)) * (OW + OH) / Math.min(OW, OH) * 0.6;   // extra zoom so the turn never shows corners
      // keep the picture covering the frame when zoomed in (no empty edges)
      var sc = fit * z, hw = OW / 2 / sc, hh = OH / 2 / sc;
      var cx = v.fx != null ? (st.iw > 2 * hw ? hw + (st.iw - 2 * hw) * v.fx : st.iw / 2) : (v.cx != null ? v.cx : st.iw / 2);
      var cy = v.fy != null ? (st.ih > 2 * hh ? hh + (st.ih - 2 * hh) * v.fy : st.ih / 2) : (v.cy != null ? v.cy : st.ih / 2);
      cx = st.iw > 2 * hw ? clamp(cx, hw, st.iw - hw) : st.iw / 2; cy = st.ih > 2 * hh ? clamp(cy, hh, st.ih - hh) : st.ih / 2;
      return { sc: sc, cx: cx, cy: cy, rot: rot };
    }
    m.camAt = camAt;

    // 3D motion of the whole picture: angles (rad), scale, offset (fraction of frame)
    var mo = s.motion && s.motion !== 'off' ? s.motion : null, A = (4 + 22 * (s.moAmt == null ? 0.5 : s.moAmt)) * DEG;
    var Ti = Math.min(1.3, D * 0.35), s0 = 0.9 - 0.07 * (s.moAmt == null ? 0.5 : s.moAmt);
    function floatP(tt, w) { return { rx: A * 0.45 * Math.sin(tt * 2 * Math.PI / 5.5) * w, ry: A * 0.6 * Math.sin(tt * 2 * Math.PI / 7 + 1) * w, rz: A * 0.06 * Math.sin(tt * 2 * Math.PI / 9) * w, ty: 0.008 * Math.sin(tt * 2 * Math.PI / 4.5) * w }; }
    m.poseAt = function (tt) {
      if (!mo) return null;
      var u = clamp(tt / D, 0, 1), p = { rx: 0, ry: 0, rz: 0, s: s0, tx: 0, ty: 0 }, f, q;
      switch (mo) {
        case 'float': f = floatP(tt, 1); p.rx = f.rx; p.ry = f.ry; p.rz = f.rz; p.ty = f.ty; break;
        case 'tilt': q = easeOut(tt / Ti); f = floatP(tt, 0.4 * q); p.rx = A * 1.5 * (1 - q) + f.rx; p.ry = -A * 1.8 * (1 - q) + f.ry; p.rz = A * 0.25 * (1 - q); p.s = s0 * (0.82 + 0.18 * q); p.ty = f.ty; break;
        case 'swing': p.ry = A * Math.sin(tt * 2 * Math.PI / 4.2); p.rx = A * 0.15 * Math.sin(tt * 2 * Math.PI / 6); break;
        case 'rock': p.rx = A * 0.85 * Math.sin(tt * 2 * Math.PI / 3.8); p.ry = A * 0.15 * Math.sin(tt * 2 * Math.PI / 7); break;
        case 'orbit': p.rx = A * 0.6 * Math.sin(tt * 2 * Math.PI / 6); p.ry = A * 0.8 * Math.cos(tt * 2 * Math.PI / 6); break;
        case 'flip': q = easeBack(tt / Ti); f = floatP(tt, 0.4 * clamp(tt / Ti, 0, 1)); p.ry = (Math.PI / 2) * (1 - q) + f.ry; p.rx = f.rx; p.ty = f.ty; break;
        case 'rise': q = easeOut(tt / Ti); f = floatP(tt, 0.4 * q); p.rx = 52 * DEG * (1 - q) + f.rx; p.ry = f.ry; p.ty = 0.12 * (1 - q) + f.ty; break;
        case 'turn': p.ry = A * (2 * ease(u) - 1); p.rx = A * 0.22; break;
        case 'glide': q = ease(u); p.tx = 0.07 * (1 - 2 * q); p.ry = -A * 0.9 * (1 - 2 * q); p.rx = A * 0.2 * Math.sin(tt * 2 * Math.PI / 5); break;
      }
      return p;
    };

    // blurred background (only visible when the picture doesn't fill the frame)
    var bgc = null;
    function bgCanvas() {
      if (bgc) return bgc;
      bgc = document.createElement('canvas'); bgc.width = 320; bgc.height = Math.round(320 * OH / OW);
      var c = bgc.getContext('2d'), k2 = cover * 1.1 * (320 / OW);
      c.filter = 'blur(10px)'; c.drawImage(st.img, 160 - st.iw * k2 / 2, bgc.height / 2 - st.ih * k2 / 2, st.iw * k2, st.ih * k2); c.filter = 'none';
      c.fillStyle = 'rgba(0,0,0,.35)'; c.fillRect(0, 0, bgc.width, bgc.height);
      return bgc;
    }
    function fillBg(ctx, pw, ph) {
      if (s.bg === 'white') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, pw, ph); }
      else if (s.bg === 'black') { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, pw, ph); }
      else ctx.drawImage(bgCanvas(), 0, 0, pw, ph);
    }

    m.progress = function (r, tt) { return ease((tt - r.start) / Math.max(0.01, r.end - r.start)); };
    m.isStatic = function (tt) {
      if (mo || !H.CAMS_STATIC[cam || 'still']) return null;
      var k3 = 0;
      for (var i = 0; i < m.rows.length; i++) { var r = m.rows[i]; if (tt >= r.start - 0.5 && tt <= r.end + 0.05) return null; if (tt > r.end) k3 = i + 1; }
      return 'idle' + k3;
    };
    function scene(ctx, tt, pw, ph) {
      var kp = pw / OW, c = camAt(tt);
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      if (c.rot || st.iw * fit < OW - 1 || st.ih * fit < OH - 1 || c.sc * st.iw < OW || c.sc * st.ih < OH) fillBg(ctx, pw, ph);
      var sc = c.sc * kp;
      if (c.rot) { var co = Math.cos(c.rot) * sc, si = Math.sin(c.rot) * sc; ctx.setTransform(co, si, -si, co, pw / 2 - (co * c.cx - si * c.cy), ph / 2 - (si * c.cx + co * c.cy)); }
      else ctx.setTransform(sc, 0, 0, sc, pw / 2 - c.cx * sc, ph / 2 - c.cy * sc);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(st.img, 0, 0, st.iw, st.ih);
      m.rows.forEach(function (r) { var p = m.progress(r, tt); if (p > 0) H.paint(ctx, r, p, s, sc); });
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    var layer = null;
    // draw frame at time tt into ctx of size pw x ph (physical)
    m.draw = function (ctx, tt, pw, ph) {
      var pose = m.poseAt(tt);
      if (!pose) return scene(ctx, tt, pw, ph);
      if (!layer || layer.width !== pw || layer.height !== ph) { layer = document.createElement('canvas'); layer.width = pw; layer.height = ph; }
      scene(layer.getContext('2d'), tt, pw, ph);
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      fillBg(ctx, pw, ph); _bgLight = s.bg === 'white';
      H.card3d(ctx, layer, pw, ph, pose);
    };
    return m;
  };

  /* ---------------- 3D card: draws a canvas as a tilted plane with real perspective (WebGL), with shadow ---------------- */
  var GLS = null;
  function glSetup() {
    if (GLS !== null) return GLS;
    try {
      var c = document.createElement('canvas'), g = c.getContext('webgl', { alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: true });
      if (!g) return (GLS = false);
      var vs = 'attribute vec2 a;uniform mat3 R;uniform vec2 hf,tr,vw;uniform float D;varying vec2 uv;' +
        'void main(){uv=a;vec3 p=R*vec3((a.x-.5)*2.*hf.x,(a.y-.5)*2.*hf.y,0.);gl_Position=vec4(2.*(p.x+tr.x)/vw.x,-2.*(p.y+tr.y)/vw.y,0.,(D-p.z)/D);}';
      var fs2 = 'precision mediump float;uniform sampler2D tx;uniform vec2 sh;varying vec2 uv;' +
        'void main(){vec4 c=texture2D(tx,uv);float l=1.+sh.x*(uv.x-.5)+sh.y*(uv.y-.5);gl_FragColor=vec4(c.rgb*l,c.a);}';
      function sh(type, src) { var o = g.createShader(type); g.shaderSource(o, src); g.compileShader(o); if (!g.getShaderParameter(o, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(o)); return o; }
      var pr = g.createProgram(); g.attachShader(pr, sh(g.VERTEX_SHADER, vs)); g.attachShader(pr, sh(g.FRAGMENT_SHADER, fs2)); g.linkProgram(pr);
      if (!g.getProgramParameter(pr, g.LINK_STATUS)) throw new Error('link');
      g.useProgram(pr);
      var N = 24, pts = [];   // tessellated grid keeps the perspective smooth
      for (var y = 0; y < N; y++) for (var x = 0; x < N; x++) {
        var a0 = x / N, a1 = (x + 1) / N, b0 = y / N, b1 = (y + 1) / N;
        pts.push(a0, b0, a1, b0, a0, b1, a1, b0, a1, b1, a0, b1);
      }
      var buf = g.createBuffer(); g.bindBuffer(g.ARRAY_BUFFER, buf); g.bufferData(g.ARRAY_BUFFER, new Float32Array(pts), g.STATIC_DRAW);
      var la = g.getAttribLocation(pr, 'a'); g.enableVertexAttribArray(la); g.vertexAttribPointer(la, 2, g.FLOAT, false, 0, 0);
      var tex = g.createTexture(); g.bindTexture(g.TEXTURE_2D, tex);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
      GLS = { c: c, g: g, n: pts.length / 2, u: {}, pr: pr };
      ['R', 'hf', 'tr', 'vw', 'D', 'tx', 'sh'].forEach(function (k) { GLS.u[k] = g.getUniformLocation(pr, k); });
    } catch (e) { console.warn('LUMEN 3D: WebGL not available, using flat fallback', e); GLS = false; }
    return GLS;
  }
  function rotMat(rx, ry, rz) {   // R = Rz * Ry * Rx (row-major 3x3)
    var cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
    return [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
            sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
            -sy, cy * sx, cy * cx];
  }
  H.card3d = function (ctx, src, pw, ph, p) {
    var R3 = rotMat(p.rx, p.ry, p.rz), hw = pw / 2 * p.s, hh = ph / 2 * p.s, tx = p.tx * pw, ty = p.ty * ph, D = Math.max(pw, ph) * 1.6;
    function proj(ux, uy) {
      var x = ux * hw, y = uy * hh, X = R3[0] * x + R3[1] * y, Y = R3[3] * x + R3[4] * y, Z = R3[6] * x + R3[7] * y, f = D / (D - Z);
      return [pw / 2 + (X + tx) * f, ph / 2 + (Y + ty) * f];
    }
    var q = [proj(-1, -1), proj(1, -1), proj(1, 1), proj(-1, 1)], k = pw / 1920;
    // soft shadow under the card
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,' + (s3dLight() ? 0.35 : 0.6) + ')'; ctx.shadowBlur = 60 * k; ctx.shadowOffsetY = 28 * k;
    ctx.fillStyle = '#000'; ctx.beginPath(); ctx.moveTo(q[0][0], q[0][1]); for (var i = 1; i < 4; i++) ctx.lineTo(q[i][0], q[i][1]); ctx.closePath(); ctx.fill();
    ctx.restore();
    var G = glSetup();
    if (G) {
      var g = G.g;
      if (G.c.width !== pw || G.c.height !== ph) { G.c.width = pw; G.c.height = ph; }
      g.viewport(0, 0, pw, ph); g.clearColor(0, 0, 0, 0); g.clear(g.COLOR_BUFFER_BIT);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, src);
      // GLSL mat3 is column-major: pass the transpose of our row-major matrix
      g.uniformMatrix3fv(G.u.R, false, new Float32Array([R3[0], R3[3], R3[6], R3[1], R3[4], R3[7], R3[2], R3[5], R3[8]]));
      g.uniform2f(G.u.hf, hw, hh); g.uniform2f(G.u.tr, tx, ty); g.uniform2f(G.u.vw, pw, ph); g.uniform1f(G.u.D, D);
      g.uniform1i(G.u.tx, 0); g.uniform2f(G.u.sh, -Math.sin(p.ry) * 0.5, Math.sin(p.rx) * 0.4);
      g.drawArrays(g.TRIANGLES, 0, G.n);
      ctx.drawImage(G.c, 0, 0);
    } else {
      // flat fallback: squash + rotate gives a rough sense of the turn
      ctx.save(); ctx.translate(pw / 2 + tx, ph / 2 + ty); ctx.rotate(p.rz);
      ctx.transform(p.s * Math.cos(p.ry), Math.sin(p.ry) * 0.08, Math.sin(p.rx) * -0.08, p.s * Math.cos(p.rx), 0, 0);
      ctx.drawImage(src, -pw / 2, -ph / 2, pw, ph); ctx.restore();
    }
    // thin light edge for a glassy card look
    ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = Math.max(1, 2 * k);
    ctx.beginPath(); ctx.moveTo(q[0][0], q[0][1]); for (var j = 1; j < 4; j++) ctx.lineTo(q[j][0], q[j][1]); ctx.closePath(); ctx.stroke(); ctx.restore();
  };
  var _bgLight = false; function s3dLight() { return _bgLight; }

  /* geometry of one highlighted line */
  function geo(q, style) {
    var padX = q.h * 0.14, padY = q.h * 0.1, g = { x: q.x - padX, y: q.y - padY, w: q.w + padX * 2, h: q.h + padY * 2, r: (q.h + padY * 2) * 0.16 };
    if (style === 'underline') { g.y = q.y + q.h * 0.72; g.h = q.h * 0.34; g.r = g.h / 2; }
    return g;
  }

  /* text mask: which pixels of each highlighted line are text (vs paper), so the text can be recoloured */
  H.analyze = function (pix, rects) {
    var W = pix.width, Hh = pix.height, d = pix.data, parts = [], lightVotes = 0, tr = 0, tg = 0, tb = 0, tn = 0;
    rects.forEach(function (q) {
      var g = geo(q, 'marker');
      var x0 = Math.max(0, Math.floor(g.x)), y0 = Math.max(0, Math.floor(g.y)), x1 = Math.min(W, Math.ceil(g.x + g.w)), y1 = Math.min(Hh, Math.ceil(g.y + g.h));
      var w = x1 - x0, h = y1 - y0; if (w < 2 || h < 2) return;
      var lum = new Float32Array(w * h), border = [], lo = 255, hi = 0;
      for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
        var i = ((y0 + y) * W + x0 + x) * 4, L = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
        lum[y * w + x] = L; if (L < lo) lo = L; if (L > hi) hi = L;
        if (y < 2 || y >= h - 2 || x < 2 || x >= w - 2) border.push(L);
      }
      border.sort(function (a, b) { return a - b; });
      var bg = border[Math.floor(border.length / 2)], light = bg >= 110, range = light ? bg - lo : hi - bg;
      lightVotes += light ? 1 : -1;
      var alpha = new Float32Array(w * h);
      if (range > 28) for (var k = 0; k < alpha.length; k++) {
        var diff = light ? bg - lum[k] : lum[k] - bg, a = (diff - range * 0.16) / (range * 0.5);
        a = a < 0 ? 0 : a > 1 ? 1 : a; alpha[k] = a;
        if (a > 0.85) { var j = ((y0 + Math.floor(k / w)) * W + x0 + k % w) * 4; tr += d[j]; tg += d[j + 1]; tb += d[j + 2]; tn++; }
      }
      parts.push({ x: x0, y: y0, w: w, h: h, alpha: alpha });
    });
    var hex = function (v) { v = Math.round(v); return (v < 16 ? '0' : '') + v.toString(16); };
    return { parts: parts, light: lightVotes >= 0, text: tn ? '#' + hex(tr / tn) + hex(tg / tn) + hex(tb / tn) : (lightVotes >= 0 ? '#111111' : '#ffffff'), cache: {} };
  };
  function textLayer(an, i, color) {
    var key = i + color; if (an.cache[key]) return an.cache[key];
    var p = an.parts[i], c = document.createElement('canvas'); c.width = p.w; c.height = p.h;
    var cx = c.getContext('2d'), id = cx.createImageData(p.w, p.h), rgb = R.rgb(color);
    for (var k = 0; k < p.alpha.length; k++) { var o = k * 4; id.data[o] = rgb[0]; id.data[o + 1] = rgb[1]; id.data[o + 2] = rgb[2]; id.data[o + 3] = Math.min(255, p.alpha[k] * 345); }
    cx.putImageData(id, 0, 0);
    return (an.cache[key] = c);
  }

  /* paint one highlight row at progress p (0..1), in image coordinates. px = device pixels per image pixel */
  H.paint = function (ctx, r, p, s, px) {
    var done = r.len * p, an = r.an, light = an ? an.light : true;
    var tc = r.textColor && r.textColor !== 'original' ? r.textColor : (s.d3 && an ? an.text : null);
    for (var i = 0; i < r.rects.length && done > 0; i++) {
      var q = r.rects[i], g = geo(q, s.style), part = Math.min(q.w, done); done -= q.w;
      var cw = part >= q.w ? g.w : (q.x - g.x) + part;
      R.paintBox(ctx, { x: g.x, y: g.y, w: g.w, h: g.h, r: g.r, cw: cw, color: r.color,
        alpha: s.style === 'box' ? s.opacity * 0.55 : s.opacity, blend: s.style === 'box' ? 'source-over' : (light ? 'multiply' : 'screen'),
        d3: s.d3, glow: s.glow, px: px || 1, light: light });
      if (tc && an && an.parts[i]) {
        var pt = an.parts[i], sw = Math.min(pt.w, g.x + cw - pt.x);
        if (sw > 0.5) ctx.drawImage(textLayer(an, i, tc), 0, 0, sw, pt.h, pt.x, pt.y, sw, pt.h);
      }
    }
  };

  /* ---------------- panel state ---------------- */
  var st = { img: null, iw: 0, ih: 0, name: '', data: null, rows: [], s: null }, active = 0, uid = 1;
  var view = { mode: 'edit', raf: 0, t0: 0, model: null, ed: null, hover: -1, drag: null }, busy = false, cancel = false, hist = null;

  function settings() {
    return {
      style: H.styleSeg.get() || 'marker', sweep: +$('#hSweep').value / 10, gap: +$('#hGap').value / 10, delay: +$('#hDelay').value / 10,
      hold: +$('#hHold').value / 10, opacity: +$('#hOpacity').value / 100, d3: $('#h3d').checked, glow: $('#hGlow').checked ? +$('#hGlowAmt').value / 100 : 0, camera: H.camSeg.get() || 'still', bg: H.bgSeg.get() || 'blur',
      lenMode: H.lenSeg.get() || 'auto', len: clamp(+$('#hLen').value / 10, 1, 15), motion: H.moSeg.get() || 'off', moAmt: +$('#hMoAmt').value / 100
    };
  }
  function saveCfg() {
    L.cfg.hl = { style: H.styleSeg.get(), sweep: $('#hSweep').value, gap: $('#hGap').value, delay: $('#hDelay').value, hold: $('#hHold').value,
      opacity: $('#hOpacity').value, d3: $('#h3d').checked, glowOn: $('#hGlow').checked, glowAmt: $('#hGlowAmt').value, camera: H.camSeg.get(), bg: H.bgSeg.get(), format: H.formatSeg.get(),
      lenMode: H.lenSeg.get(), len: $('#hLen').value, motion: H.moSeg.get(), moAmt: $('#hMoAmt').value, lastColor: (st.rows[st.rows.length - 1] || {}).color };
    L.save();
  }

  /* ---------------- rows ---------------- */
  var NEXT = ['#FFE44D', '#7CF06B', '#FFA640', '#FF7AD5', '#5CC8FF', '#FF5A5A'];
  function addRow(text, color) {
    var row = { id: uid++, text: text || '', color: color || NEXT[st.rows.length % NEXT.length], textColor: (L.cfg.hl || {}).lastText || 'original', manual: null, areas: [], rects: [], status: '' };
    st.rows.push(row);
    var el = L.h('div', 'hrow', '<div class="hrow-top"><span class="hnum"></span><textarea rows="2" spellcheck="false" placeholder="Type the words to highlight.  Long part? Write: first words ... last words"></textarea>' +
      '<button class="icon-btn hx" title="Remove" data-icon="close"></button></div>' +
      '<div class="hrow-foot"><span class="hlab">Highlight</span><div class="hsw"></div></div>' +
      '<div class="hrow-foot"><span class="hlab">Text</span><div class="htc"></div></div>' +
      '<div class="hrow-foot"><span class="hstat"></span></div>');
    el._row = row; row.el = el;
    var ta = el.querySelector('textarea'); ta.value = row.text;
    ta.addEventListener('input', function () { row.text = ta.value; row.manual = null; row.areas = []; resolveSoon(); });
    ta.addEventListener('focus', function () { setActive(st.rows.indexOf(row)); });
    el.addEventListener('mousedown', function () { setActive(st.rows.indexOf(row)); });
    row.sw = R.swatches(el.querySelector('.hsw'), row.color, function (c) { row.color = c; renumber(); saveCfg(); rebuild(); });
    row.tsw = R.swatches(el.querySelector('.htc'), row.textColor, function (c) { row.textColor = c; L.cfg.hl = L.cfg.hl || {}; L.cfg.hl.lastText = c; L.save(); rebuild(); },
      [['original', 'Original']].concat(R.TEXT_SWATCHES));
    el.querySelector('.hx').onclick = function (e) {
      e.stopPropagation(); var i = st.rows.indexOf(row); st.rows.splice(i, 1); el.remove();
      if (!st.rows.length) addRow(); setActive(Math.min(active, st.rows.length - 1)); resolve();
    };
    $('#hRows').appendChild(el); hydrateIcons(el);
    setActive(st.rows.length - 1); renumber(); resolve();
    return row;
  }
  function renumber() { st.rows.forEach(function (r, i) { r.el.querySelector('.hnum').textContent = i + 1; r.el.querySelector('.hnum').style.background = r.color; }); }
  function setActive(i) { active = clamp(i, 0, st.rows.length - 1); st.rows.forEach(function (r, k) { r.el.classList.toggle('on', k === active); }); redraw(); }

  function resolve() {
    st.rows.forEach(function (r) {
      r.rects = []; var stat = '', cls = '';
      if (r.manual && st.data) { r.rects = L.ocr.rects(st.data, r.manual.a, r.manual.b); stat = '✓ picked on image'; cls = 'ok'; }
      else if (r.areas.length) { r.rects = r.areas.slice(); stat = '✓ ' + r.areas.length + ' area' + (r.areas.length > 1 ? 's' : ''); cls = 'ok'; }
      else if (r.text.trim()) {
        if (!st.img) { stat = 'add a picture first'; }
        else if (!st.data) { stat = st.reading ? 'reading text…' : 'drag on the picture to mark it'; cls = st.reading ? '' : 'warn'; }
        else {
          var m = L.ocr.match(st.data, r.text);
          if (m) { r.rects = L.ocr.rects(st.data, m.a, m.b); r.found = m; stat = '✓ found · ' + (m.b - m.a + 1) + ' word' + (m.b > m.a ? 's' : '') + (m.score < 0.97 ? ' (close match)' : ''); cls = 'ok'; }
          else { stat = 'not found: check spelling, or drag across the words on the picture'; cls = 'err'; }
        }
      }
      var key = JSON.stringify(r.rects);
      if (r.anKey !== key) { r.anKey = key; r.an = r.rects.length && st.pix ? H.analyze(st.pix, r.rects) : null; }
      var sEl = r.el.querySelector('.hstat'); sEl.textContent = stat; sEl.className = 'hstat ' + cls;
    });
    renumber(); saveCfg(); rebuild();
  }
  var resolveSoon = L.debounce(resolve, 200);

  /* ---------------- image in ---------------- */
  function loadImage(src) {
    return new Promise(function (res, rej) { var img = new Image(); img.onload = function () { res(img); }; img.onerror = function () { rej(new Error('Could not read that image')); }; img.src = src; });
  }
  function fromBlob(blob, name) { return loadImage(URL.createObjectURL(blob)).then(function (img) { setImage(img, name); }).catch(function (e) { L.toast(e.message, 'err'); }); }
  function fromPath(p) {
    var buf = fs.readFileSync(p), ext = p.split('.').pop().toLowerCase();
    return fromBlob(new Blob([buf], { type: 'image/' + (ext === 'jpg' ? 'jpeg' : ext) }), path.basename(p));
  }
  function setImage(img, name) {
    st.img = img; st.iw = img.naturalWidth; st.ih = img.naturalHeight; st.name = String(name || 'image').replace(/\.[^.]+$/, '');
    st.data = null; st.rows.forEach(function (r) { r.manual = null; r.areas = []; r.anKey = null; });
    try { var pc = document.createElement('canvas'); pc.width = st.iw; pc.height = st.ih; var px = pc.getContext('2d'); px.drawImage(img, 0, 0); st.pix = px.getImageData(0, 0, st.iw, st.ih); }
    catch (e) { st.pix = null; console.error(e); }
    $('#hEmpty').hidden = true; $('#hStage').hidden = false; $('#hBar').hidden = false;
    stopPlay(); fitView(); resolve();
    st.reading = true; status('Reading the text in the picture…', 'busy');
    L.ocr.read(img).then(function (d) {
      if (st.img !== img) return;
      st.data = d; st.reading = false;
      status(d.words.length ? d.words.length + ' words found · type below, or drag across words on the picture' : 'No text found · drag on the picture to draw highlight areas', d.words.length ? 'ok' : 'warn');
      resolve();
    }, function (e) {
      if (st.img !== img) return;
      st.reading = false; console.error(e);
      status('Could not read text (' + e.message + ') · drag on the picture to draw highlight areas', 'warn'); resolve();
    });
  }
  function status(t, cls) { var s = $('#hStatus'); s.textContent = t; s.className = 'hstatus ' + (cls || ''); }

  function pasteNative() {
    var cp = require('child_process'), tmp = path.join(L.dirs.cache, 'hl_clip_' + Date.now() + '.png');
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
    var p = navigator.clipboard && navigator.clipboard.read ? navigator.clipboard.read().then(function (items) {
      for (var i = 0; i < items.length; i++) { var t = items[i].types.filter(function (x) { return x.indexOf('image/') === 0; })[0]; if (t) return items[i].getType(t); }
      throw new Error('none');
    }) : Promise.reject();
    p.then(function (blob) { fromBlob(blob, 'pasted'); }, function () { return pasteNative().then(fromPath); })
      .catch(function (e) { L.toast(e.message || 'Nothing to paste', 'warn'); });
  }

  /* ---------------- preview ---------------- */
  function cv() { return $('#hCanvas'); }
  function fitView() {
    var c = cv(), box = $('#hView'), dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!st.img) return;
    var playing = view.mode === 'play' && view.model;
    var aw = playing ? view.model.OW : st.iw, ah = playing ? view.model.OH : st.ih;
    R.ratioBox(box, aw, ah);
    var r = c.getBoundingClientRect(), w = Math.max(50, Math.round(r.width * dpr)), h = Math.max(30, Math.round(r.height * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    var k = Math.min(w / st.iw, h / st.ih);
    view.ed = { k: k, ox: (w - st.iw * k) / 2, oy: (h - st.ih * k) / 2, dpr: dpr };
  }
  function redraw() {
    if (!st.img || view.mode === 'play') return;
    fitView();
    var c = cv(), ctx = c.getContext('2d'), e = view.ed, s = st.s || settings();
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height);
    ctx.setTransform(e.k, 0, 0, e.k, e.ox, e.oy);
    ctx.drawImage(st.img, 0, 0, st.iw, st.ih);
    st.rows.forEach(function (r) {
      if (!r.rects.length) return;
      H.paint(ctx, { color: r.color, textColor: r.textColor, an: r.an, rects: r.rects, len: r.rects.reduce(function (a, q) { return a + q.w; }, 0) }, 1, s, e.k);
    });
    // helpers: outline of active row, hovered word, live drag selection
    var lw = 1.5 / e.k;
    var ar = st.rows[active];
    if (ar && ar.rects.length) { ctx.strokeStyle = 'rgba(124,92,255,.95)'; ctx.lineWidth = lw * 1.4; ctx.setLineDash([5 / e.k, 4 / e.k]); ar.rects.forEach(function (q) { ctx.strokeRect(q.x - q.h * 0.18, q.y - q.h * 0.14, q.w + q.h * 0.36, q.h * 1.28); }); ctx.setLineDash([]); }
    if (st.data && view.hover >= 0 && !view.drag) { var w = st.data.words[view.hover]; ctx.strokeStyle = 'rgba(0,209,255,.9)'; ctx.lineWidth = lw; ctx.strokeRect(w.x - 2, w.y - 2, w.w + 4, w.h + 4); }
    if (view.drag) {
      ctx.fillStyle = 'rgba(0,209,255,.22)'; ctx.strokeStyle = 'rgba(0,209,255,.95)'; ctx.lineWidth = lw;
      if (view.drag.kind === 'words') L.ocr.rects(st.data, Math.min(view.drag.a, view.drag.b), Math.max(view.drag.a, view.drag.b)).forEach(function (q) { ctx.fillRect(q.x, q.y, q.w, q.h); ctx.strokeRect(q.x, q.y, q.w, q.h); });
      else { var d = view.drag, x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1); ctx.fillRect(x, y, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0)); ctx.strokeRect(x, y, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0)); }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  function rebuild() {
    st.s = settings();
    if (!st.img) return;
    var f = previewFormat();
    view.model = H.build(st, f.w, f.h, f.fps);
    var n = view.model.rows.length;
    $('#hInfo').textContent = n ? n + ' highlight' + (n > 1 ? 's' : '') + ' · ' + view.model.duration.toFixed(1) + 's · ' + f.w + '×' + f.h : 'Nothing to highlight yet';
    syncLenUI();
    if (view.mode === 'play') fitView(); else redraw();
  }
  var seqFmt = null;
  function previewFormat() {
    var f = H.formatSeg.get(), w = st.iw, h = st.ih, fps = (seqFmt && seqFmt.fps) || 30;
    if (f === '16x9') { w = 1920; h = 1080; } else if (f === '9x16') { w = 1080; h = 1920; } else if (f === 'seq') { w = seqFmt ? seqFmt.w : 1920; h = seqFmt ? seqFmt.h : 1080; }
    else { var k = Math.min(1, 3840 / Math.max(w, h)); w = Math.round(w * k / 2) * 2; h = Math.round(h * k / 2) * 2; }
    return { w: w, h: h, fps: fps };
  }
  function startPlay() {
    if (!st.img || !view.model) return;
    view.mode = 'play'; $('#hView').classList.add('playing'); $('#hPlay').innerHTML = ICON('pause', 18);
    fitView(); view.t0 = performance.now();
    var c = cv(), ctx = c.getContext('2d');
    cancelAnimationFrame(view.raf);
    (function tick(now) {
      var t = (now - view.t0) / 1000, m = view.model;
      if (t > m.duration) { if ($('#hLoop').checked) { view.t0 = now; t = 0; } else { m.draw(ctx, m.duration, c.width, c.height); return stopPlay(true); } }
      m.draw(ctx, t, c.width, c.height);
      $('#hProg').style.width = (t / m.duration * 100) + '%';
      view.raf = requestAnimationFrame(tick);
    })(view.t0);
  }
  function stopPlay(keep) {
    cancelAnimationFrame(view.raf);
    if (view.mode !== 'play') return;
    view.mode = 'edit'; $('#hView').classList.remove('playing'); $('#hPlay').innerHTML = ICON('play', 18); $('#hProg').style.width = '0';
    if (!keep) redraw(); else setTimeout(function () { if (view.mode !== 'play') redraw(); }, 900);
  }

  // mouse → image coords (edit view)
  function toImg(ev) {
    var c = cv(), r = c.getBoundingClientRect(), e = view.ed;
    var px = (ev.clientX - r.left) * (c.width / r.width), py = (ev.clientY - r.top) * (c.height / r.height);
    return { x: (px - e.ox) / e.k, y: (py - e.oy) / e.k };
  }
  function wordAt(p) {
    if (!st.data) return -1;
    var best = -1, bd = 1e9;
    st.data.words.forEach(function (w, i) {
      var pad = w.h * 0.25, dx = Math.max(w.x - pad - p.x, 0, p.x - (w.x + w.w + pad)), dy = Math.max(w.y - pad - p.y, 0, p.y - (w.y + w.h + pad));
      var d = dx + dy; if (d === 0 && (best < 0 || bd > 0)) { best = i; bd = 0; } else if (d < bd && d < w.h * 0.4) { best = i; bd = d; }
    });
    return best;
  }
  function bindPointer() {
    var c = cv();
    c.addEventListener('mousedown', function (ev) {
      if (!st.img || ev.button !== 0) return;
      if (view.mode === 'play') { stopPlay(); return; }
      var p = toImg(ev), wi = wordAt(p);
      view.drag = wi >= 0 && !ev.altKey ? { kind: 'words', a: wi, b: wi } : { kind: 'area', x0: p.x, y0: p.y, x1: p.x, y1: p.y, add: ev.shiftKey };
      redraw();
    });
    window.addEventListener('mousemove', function (ev) {
      if (!st.img || view.mode === 'play' || !view.ed) return;
      var p = toImg(ev);
      if (view.drag) {
        if (view.drag.kind === 'words') { var w = wordAt(p); if (w >= 0) view.drag.b = w; }
        else { view.drag.x1 = clamp(p.x, 0, st.iw); view.drag.y1 = clamp(p.y, 0, st.ih); }
        redraw();
      } else if (ev.target === c) { var h = wordAt(p); if (h !== view.hover) { view.hover = h; redraw(); } }
    });
    window.addEventListener('mouseup', function () {
      var d = view.drag; if (!d) return; view.drag = null;
      var row = st.rows[active]; if (!row) return redraw();
      if (d.kind === 'words') {
        var a = Math.min(d.a, d.b), b = Math.max(d.a, d.b);
        row.manual = { a: a, b: b }; row.areas = [];
        var ws = st.data.words.slice(a, b + 1).map(function (w) { return w.t; });
        row.text = ws.length > 10 ? ws.slice(0, 4).join(' ') + ' ... ' + ws.slice(-3).join(' ') : ws.join(' ');
        row.el.querySelector('textarea').value = row.text;
      } else {
        var x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1), w2 = Math.abs(d.x1 - d.x0), h2 = Math.abs(d.y1 - d.y0);
        if (w2 < 4 || h2 < 4) return redraw();
        row.manual = null; row.areas = d.add ? row.areas.concat([{ x: x, y: y, w: w2, h: h2 }]) : [{ x: x, y: y, w: w2, h: h2 }];
        if (!row.text.trim()) { row.text = '(area on picture)'; row.el.querySelector('textarea').value = row.text; }
      }
      resolve();
    });
    c.addEventListener('mouseleave', function () { if (view.hover >= 0) { view.hover = -1; redraw(); } });
  }

  /* ---------------- render ---------------- */
  function render() {
    if (busy) { cancel = true; return; }
    if (!st.img) return L.toast('Add a picture first', 'warn');
    st.s = settings();
    if (!H.build(st, 100, 100, 30).rows.length) return L.toast('Nothing to highlight yet: type the words or drag across them on the picture', 'warn');
    busy = true; cancel = false; stopPlay();
    var btn = $('#hRender'); btn.classList.add('busy'); btn.innerHTML = ICON('close') + 'Cancel';
    R.resolveFormat(H.formatSeg.get(), st.iw, st.ih).then(function (f) {
      var m = H.build(st, f.w, f.h, f.fps);
      return R.sequence({
        root: L.dirs.highlights, name: st.name || 'highlight', w: f.w, h: f.h, frames: m.frames, quality: 0.94,
        draw: function (ctx, i, w, h) { m.draw(ctx, i / m.fps, w, h); },
        key: function (i) { return m.isStatic(i / m.fps); },
        isCancelled: function () { return cancel; },
        onProgress: function (p) { btn.style.setProperty('--p', Math.round(p * 100) + '%'); $('#hInfo').textContent = 'Rendering… ' + Math.round(p * 100) + '%'; }
      }).then(function (out) {
        try { fs.writeFileSync(path.join(out.dir, 'lumen.json'), JSON.stringify({ label: st.name, fps: f.fps, seconds: +m.duration.toFixed(2), w: f.w, h: f.h })); } catch (e) {}
        hist && hist.add(out.dir);
        $('#hInfo').textContent = 'Done · ' + out.frames + ' frames · ' + f.w + '×' + f.h;
        return R.place(out.first, 'LUMEN/Highlights', f.fps, $('#hToTl').checked ? 'timeline' : 'project');
      });
    }).catch(function (e) {
      if (e.message === 'cancelled') L.toast('Render cancelled', 'warn'); else { console.error(e); L.toast('Render failed: ' + e.message, 'err'); }
    }).then(function () {
      busy = false; btn.classList.remove('busy'); btn.style.removeProperty('--p'); btn.innerHTML = ICON('film') + 'Create &amp; place on timeline'; rebuild();
    });
  }

  /* chip grid: like L.seg but wraps onto several lines */
  function chips(el, value, onChange) {
    var all = function () { return Array.prototype.slice.call(el.querySelectorAll('button')); };
    var init = el.querySelector('button[data-v="' + value + '"]') || all()[0];
    all().forEach(function (b) { b.classList.toggle('on', b === init); });
    el.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      all().forEach(function (x) { x.classList.toggle('on', x === b); }); onChange && onChange(b.dataset.v);
    });
    return { get: function () { var b = el.querySelector('button.on'); return b && b.dataset.v; } };
  }
  /* total length: Auto (from the timing sliders) or Custom 1–15 s */
  function syncLenUI() {
    var custom = H.lenSeg && H.lenSeg.get() === 'custom', v = +$('#hLen').value / 10;
    $('#hLenRow').hidden = !custom;
    $('#hLenV').textContent = custom ? v.toFixed(1) + 's' : (view.model ? 'auto · ' + view.model.duration.toFixed(1) + 's' : 'auto');
    if (document.activeElement !== $('#hLenN')) $('#hLenN').value = v.toFixed(1).replace(/\.0$/, '');
    $('#hLenQuick').querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', custom && Math.abs(+b.dataset.s - v) < 0.05); });
  }
  function setLen(sec, makeCustom) {
    sec = clamp(Math.round((+sec || 5) * 10) / 10, 1, 15);
    $('#hLen').value = Math.round(sec * 10);
    if (makeCustom && H.lenSeg.get() !== 'custom') { var b = $('#hLenMode button[data-v="custom"]'); b && b.click(); return; }
    saveCfg(); rebuild();
  }

  /* ---------------- wiring ---------------- */
  H.init = function () {
    var c = L.cfg.hl || {};
    if (fs && !L.dirs.highlights) { L.dirs.highlights = path.join(L.data, 'Highlights'); try { fs.mkdirSync(L.dirs.highlights, { recursive: true }); } catch (e) {} }
    H.styleSeg = L.seg($('#hStyle'), c.style || 'marker', resolve);
    H.camSeg = chips($('#hCam'), c.camera || 'still', function () { saveCfg(); rebuild(); });
    H.moSeg = chips($('#hMo'), c.motion || 'off', function (v) { $('#hMoAmtRow').hidden = v === 'off'; saveCfg(); rebuild(); });
    $('#hMoAmtRow').hidden = (c.motion || 'off') === 'off';
    if (c.len != null) $('#hLen').value = c.len;
    H.lenSeg = L.seg($('#hLenMode'), c.lenMode || 'auto', function () { saveCfg(); rebuild(); });
    $('#hLen').addEventListener('input', function () { saveCfg(); rebuild(); });
    $('#hLenN').addEventListener('change', function () { setLen(this.value, true); });
    $('#hLenN').addEventListener('keydown', function (e) { if (e.key === 'Enter') { setLen(this.value, true); this.blur(); } });
    $('#hLenQuick').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) setLen(+b.dataset.s, true); });
    H.bgSeg = L.seg($('#hBg'), c.bg || 'blur', rebuild);
    H.formatSeg = L.seg($('#hFormat'), c.format || 'image', function () { rebuild(); });
    [['hSweep', c.sweep, function (v) { return (v / 10).toFixed(1) + 's'; }], ['hGap', c.gap, function (v) { return (v / 10).toFixed(1) + 's'; }],
      ['hDelay', c.delay, function (v) { return (v / 10).toFixed(1) + 's'; }], ['hHold', c.hold, function (v) { return (v / 10).toFixed(1) + 's'; }],
      ['hOpacity', c.opacity, function (v) { return v + '%'; }], ['hGlowAmt', c.glowAmt, function (v) { return v + '%'; }], ['hMoAmt', c.moAmt, function (v) { return v + '%'; }]].forEach(function (x) {
      var el = $('#' + x[0]); if (x[1] != null) el.value = x[1];
      var out = $('#' + x[0] + 'V'), upd = function () { out.textContent = x[2](+el.value); };
      upd(); el.addEventListener('input', function () { upd(); saveCfg(); rebuild(); });
    });
    $('#h3d').checked = !!c.d3; $('#hGlow').checked = !!c.glowOn; if (c.glowAmt != null) $('#hGlowAmt').value = c.glowAmt;
    $('#hGlowRow').hidden = !c.glowOn;
    $('#h3d').onchange = function () { saveCfg(); rebuild(); };
    $('#hGlow').onchange = function () { $('#hGlowRow').hidden = !this.checked; saveCfg(); rebuild(); };
    addRow('', c.lastColor && NEXT.indexOf(c.lastColor) < 0 ? c.lastColor : '#FFE44D');
    $('#hAdd').onclick = function () { addRow(); setTimeout(function () { var t = st.rows[st.rows.length - 1].el.querySelector('textarea'); t.focus(); }, 30); };
    $('#hPlay').onclick = function () { view.mode === 'play' ? stopPlay() : startPlay(); };
    $('#hRender').onclick = render;
    $('#hNew').onclick = function () { stopPlay(); st.img = null; st.data = null; $('#hEmpty').hidden = false; $('#hStage').hidden = true; $('#hBar').hidden = true; resolve(); };
    $('#hToTl').checked = L.cfg.hlToTl !== false; $('#hToTl').onchange = function () { L.cfg.hlToTl = this.checked; L.save(); };
    bindPointer();

    var drop = $('#hDrop');
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', function (e) { if (!drop.contains(e.relatedTarget)) drop.classList.remove('over'); });
    drop.addEventListener('drop', function (e) {
      e.preventDefault(); drop.classList.remove('over');
      var f = e.dataTransfer.files[0];
      if (f && /^image\//.test(f.type)) return fromBlob(f, f.name);
      var p = e.dataTransfer.getData('text/plain'); if (p && fs && fs.existsSync(p)) return fromPath(p);
      L.toast('Drop an image file', 'warn');
    });
    $('#hUpload').onclick = function () { $('#hFile').click(); };
    $('#hFile').onchange = function () { var f = this.files[0]; if (f) fromBlob(f, f.name); this.value = ''; };
    $('#hPasteBtn').onclick = doPaste;
    $('#hFromTl').onclick = function () {
      L.host('lumen_selectedMedia').then(function (r) {
        if (!r.ok) return L.toast(r.msg, 'warn');
        if (L.kindOf(r.msg) !== 'image') return L.toast('Selected clip is not an image', 'warn');
        fromPath(r.msg);
      });
    };
    var mine = function () { return $('#view-highlight').classList.contains('active') && !/input|textarea|select/i.test(document.activeElement.tagName); };
    document.addEventListener('paste', function (e) {
      if (!mine()) return;
      H._pasted = true; e.preventDefault();
      var items = e.clipboardData && e.clipboardData.items || [];
      for (var i = 0; i < items.length; i++) if (items[i].type.indexOf('image/') === 0) return fromBlob(items[i].getAsFile(), 'pasted');
      doPaste();
    });
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && mine()) setTimeout(function () { if (!H._pasted) doPaste(); H._pasted = false; }, 120);
      if (e.key === ' ' && mine() && st.img) { e.preventDefault(); view.mode === 'play' ? stopPlay() : startPlay(); }
    });
    window.addEventListener('resize', L.debounce(function () { if (L.view() === 'highlight') { if (view.mode === 'play') fitView(); else redraw(); } }, 80));
    if (fs) hist = R.history($('#hHistory'), L.dirs.highlights, 'LUMEN/Highlights');
    R.sequenceInfo().then(function (f) { seqFmt = f; rebuild(); });
  };
  H.onShow = function () { R.sequenceInfo().then(function (f) { seqFmt = f; rebuild(); }); setTimeout(redraw, 60); };
  H.onHide = function () { stopPlay(); };
  H._test = { st: st, setImage: setImage, addRow: addRow, resolve: resolve, startPlay: startPlay, redraw: redraw };
})();
