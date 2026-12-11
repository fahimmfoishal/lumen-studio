/*  LUMEN AI Engine
 *  Background removal (U2Net-P / IS-Net) + AI upscaling (Real-ESRGAN general x4v3)
 *  Runs fully in-process inside the Premiere panel:
 *    1) onnxruntime-node  (native, multi-threaded, fastest)   <- preferred
 *    2) onnxruntime-web   (WebAssembly fallback)
 *  No external program, no console window.
 */
(function (root) {
  'use strict';

  var MODELS = {
    fast: { file: 'u2netp.onnx', size: 320, mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] },
    hq:   { file: 'isnet-general-use.onnx', size: 1024, mean: [0.5, 0.5, 0.5], std: [1, 1, 1],
            url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx', bytes: 178648008 },
    sr:   { file: 'realesr-x4.onnx', scale: 4 }
  };

  function Engine() {
    this.ort = null; this.backend = 'none'; this.sessions = {}; this.modelsDir = ''; this.userModelsDir = '';
  }

  Engine.prototype.init = function (opts) {
    var path = require('path');
    this.modelsDir = opts.modelsDir; this.userModelsDir = opts.userModelsDir;
    if (this.ort) return this.backend;
    try {
      if (opts.wasmBase) throw new Error('wasm requested');
      this.ort = require(path.join(opts.runtimeDir, 'node_modules', 'onnxruntime-node'));
      this.backend = 'native';
    } catch (e) {
      console.warn('[LUMEN] native runtime unavailable, using WebAssembly', e);
      if (root.ort) {
        this.ort = root.ort;
        this.ort.env.wasm.numThreads = 1;
        this.ort.env.wasm.wasmPaths = opts.wasmBase;   // served by the panel's tiny local server
        this.backend = 'wasm';
      } else throw e;
    }
    return this.backend;
  };

  Engine.prototype.modelPath = function (key) {
    var fs = require('fs'), path = require('path'), f = MODELS[key].file;
    var a = path.join(this.modelsDir, f), b = path.join(this.userModelsDir, f);
    if (fs.existsSync(a)) return a;
    if (fs.existsSync(b)) return b;
    return null;
  };
  Engine.prototype.hasModel = function (key) { return !!this.modelPath(key); };

  /* download HQ model once (runs in-panel via Node https, no window) */
  Engine.prototype.downloadModel = function (key, onProgress) {
    var m = MODELS[key], fs = require('fs'), path = require('path'), https = require('https');
    var dest = path.join(this.userModelsDir, m.file), tmp = dest + '.part';
    fs.mkdirSync(this.userModelsDir, { recursive: true });
    return new Promise(function (resolve, reject) {
      function get(url, hops) {
        https.get(url, { headers: { 'User-Agent': 'LUMEN-Panel' } }, function (res) {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 6) { res.resume(); return get(res.headers.location, hops + 1); }
          if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
          var total = +res.headers['content-length'] || m.bytes || 1, got = 0, out = fs.createWriteStream(tmp);
          res.on('data', function (c) { got += c.length; onProgress && onProgress(got / total); });
          res.pipe(out);
          out.on('finish', function () { out.close(function () { fs.renameSync(tmp, dest); resolve(dest); }); });
          out.on('error', reject);
        }).on('error', reject);
      }
      get(m.url, 0);
    });
  };

  Engine.prototype.session = function (key) {
    var self = this;
    if (this.sessions[key]) return this.sessions[key];
    var p = this.modelPath(key);
    if (!p) return Promise.reject(new Error('MODEL_MISSING:' + key));
    var opts = { graphOptimizationLevel: 'all' };
    if (this.backend === 'native') {
      var os = require('os');
      opts.intraOpNumThreads = Math.max(1, Math.min(8, os.cpus().length - 1));
      opts.executionProviders = ['cpu'];
      this.sessions[key] = this.ort.InferenceSession.create(p, opts);
    } else {
      var buf = require('fs').readFileSync(p);
      this.sessions[key] = this.ort.InferenceSession.create(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), { executionProviders: ['wasm'] });
    }
    this.sessions[key].catch(function () { delete self.sessions[key]; });
    return this.sessions[key];
  };

  /* ---------- pixel helpers (pure JS, environment independent) ---------- */

  // bilinear resize of RGBA buffer
  function resizeRGBA(src, sw, sh, dw, dh) {
    var dst = new Uint8ClampedArray(dw * dh * 4), xr = sw / dw, yr = sh / dh;
    for (var y = 0; y < dh; y++) {
      var fy = (y + 0.5) * yr - 0.5; if (fy < 0) fy = 0;
      var y0 = fy | 0, y1 = Math.min(y0 + 1, sh - 1), wy = fy - y0;
      for (var x = 0; x < dw; x++) {
        var fx = (x + 0.5) * xr - 0.5; if (fx < 0) fx = 0;
        var x0 = fx | 0, x1 = Math.min(x0 + 1, sw - 1), wx = fx - x0;
        var a = (y0 * sw + x0) * 4, b = (y0 * sw + x1) * 4, c = (y1 * sw + x0) * 4, d = (y1 * sw + x1) * 4, o = (y * dw + x) * 4;
        for (var k = 0; k < 4; k++) {
          dst[o + k] = (src[a + k] * (1 - wx) + src[b + k] * wx) * (1 - wy) + (src[c + k] * (1 - wx) + src[d + k] * wx) * wy;
        }
      }
    }
    return dst;
  }
  // bilinear resize of single-channel float map
  function resizeMap(src, sw, sh, dw, dh) {
    var dst = new Float32Array(dw * dh), xr = sw / dw, yr = sh / dh;
    for (var y = 0; y < dh; y++) {
      var fy = (y + 0.5) * yr - 0.5; if (fy < 0) fy = 0;
      var y0 = fy | 0, y1 = Math.min(y0 + 1, sh - 1), wy = fy - y0, r0 = y0 * sw, r1 = y1 * sw;
      for (var x = 0; x < dw; x++) {
        var fx = (x + 0.5) * xr - 0.5; if (fx < 0) fx = 0;
        var x0 = fx | 0, x1 = Math.min(x0 + 1, sw - 1), wx = fx - x0;
        dst[y * dw + x] = (src[r0 + x0] * (1 - wx) + src[r0 + x1] * wx) * (1 - wy) + (src[r1 + x0] * (1 - wx) + src[r1 + x1] * wx) * wy;
      }
    }
    return dst;
  }

  /* ---------- background removal ---------- */
  // rgba: Uint8ClampedArray (w*h*4). returns Float32Array alpha (0..1) at w*h
  Engine.prototype.matte = function (rgba, w, h, modelKey, onStage) {
    var self = this, m = MODELS[modelKey], S = m.size;
    onStage && onStage('Loading model…');
    return this.session(modelKey).then(function (sess) {
      onStage && onStage('Analysing subject…');
      var small = resizeRGBA(rgba, w, h, S, S), N = S * S, data = new Float32Array(3 * N), mx = 1;
      for (var i = 0; i < N; i++) { var q = i * 4; mx = Math.max(mx, small[q], small[q + 1], small[q + 2]); }
      for (i = 0; i < N; i++) {
        q = i * 4;
        data[i]         = (small[q] / mx - m.mean[0]) / m.std[0];
        data[N + i]     = (small[q + 1] / mx - m.mean[1]) / m.std[1];
        data[2 * N + i] = (small[q + 2] / mx - m.mean[2]) / m.std[2];
      }
      var feeds = {}; feeds[sess.inputNames[0]] = new self.ort.Tensor('float32', data, [1, 3, S, S]);
      return sess.run(feeds).then(function (out) {
        var pred = out[sess.outputNames[0]].data, lo = Infinity, hi = -Infinity;
        for (var i = 0; i < N; i++) { if (pred[i] < lo) lo = pred[i]; if (pred[i] > hi) hi = pred[i]; }
        var map = new Float32Array(N), rng = (hi - lo) || 1;
        for (i = 0; i < N; i++) map[i] = (pred[i] - lo) / rng;
        onStage && onStage('Refining edges…');
        return resizeMap(map, S, S, w, h);
      });
    });
  };

  // apply alpha with refine controls. softness 0..1 (0 = hard), shift -0.5..0.5 (erode/dilate feel)
  Engine.applyAlpha = function (rgba, alpha, opts) {
    opts = opts || {};
    var soft = opts.softness == null ? 0.5 : opts.softness, shift = opts.shift || 0;
    var lo = 0.5 - 0.5 * (0.1 + soft * 0.9) + shift, hi = 0.5 + 0.5 * (0.1 + soft * 0.9) + shift;
    var out = new Uint8ClampedArray(rgba.length), n = alpha.length;
    for (var i = 0; i < n; i++) {
      var a = (alpha[i] - lo) / (hi - lo); a = a < 0 ? 0 : a > 1 ? 1 : a; a = a * a * (3 - 2 * a);
      var q = i * 4; out[q] = rgba[q]; out[q + 1] = rgba[q + 1]; out[q + 2] = rgba[q + 2]; out[q + 3] = rgba[q + 3] * a;
    }
    // decontaminate edge colour a little (pull semi-transparent pixels toward neighbours' colour)
    return out;
  };

  /* ---------- AI upscale (tiled) ---------- */
  // returns {rgba, w, h} at 4x. onProgress(0..1)
  Engine.prototype.upscale4 = function (rgba, w, h, onProgress) {
    var self = this, T = 160, P = 12, sc = 4, W = w * sc, H = h * sc;
    var out = new Uint8ClampedArray(W * H * 4);
    var tiles = [];
    for (var ty = 0; ty < h; ty += T) for (var tx = 0; tx < w; tx += T) tiles.push([tx, ty]);
    return this.session('sr').then(function (sess) {
      var idx = 0;
      function next() {
        if (idx >= tiles.length) return Promise.resolve({ rgba: out, w: W, h: H });
        var tx = tiles[idx][0], ty = tiles[idx][1];
        var tw = Math.min(T, w - tx), th = Math.min(T, h - ty);
        var x0 = Math.max(0, tx - P), y0 = Math.max(0, ty - P), x1 = Math.min(w, tx + tw + P), y1 = Math.min(h, ty + th + P);
        var iw = x1 - x0, ih = y1 - y0, N = iw * ih, data = new Float32Array(3 * N);
        for (var y = 0; y < ih; y++) for (var x = 0; x < iw; x++) {
          var s = ((y0 + y) * w + x0 + x) * 4, d = y * iw + x;
          data[d] = rgba[s] / 255; data[N + d] = rgba[s + 1] / 255; data[2 * N + d] = rgba[s + 2] / 255;
        }
        var feeds = {}; feeds[sess.inputNames[0]] = new self.ort.Tensor('float32', data, [1, 3, ih, iw]);
        return sess.run(feeds).then(function (res) {
          var o = res[sess.outputNames[0]].data, OW = iw * sc, ON = OW * ih * sc;
          var ox = (tx - x0) * sc, oy = (ty - y0) * sc;
          for (var y = 0; y < th * sc; y++) for (var x = 0; x < tw * sc; x++) {
            var si = (oy + y) * OW + ox + x, di = ((ty * sc + y) * W + tx * sc + x) * 4;
            out[di] = o[si] * 255; out[di + 1] = o[ON + si] * 255; out[di + 2] = o[2 * ON + si] * 255;
            var sa = ((ty + (y / sc | 0)) * w + tx + (x / sc | 0)) * 4 + 3; out[di + 3] = rgba[sa];
          }
          idx++; onProgress && onProgress(idx / tiles.length);
          return new Promise(function (r) { setTimeout(r, 0); }).then(next);
        });
      }
      return next();
    });
  };

  Engine.MODELS = MODELS;
  Engine.resizeRGBA = resizeRGBA;
  Engine.resizeMap = resizeMap;
  if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
  root.LumenEngine = Engine;
})(typeof window !== 'undefined' ? window : globalThis);
