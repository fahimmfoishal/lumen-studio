/* WebAssembly fallback: runs onnxruntime-web inside a background Web Worker
   (keeps the panel smooth and avoids Node detection issues). Exposes an ort-like API. */
(function () {
  'use strict';
  function workerSrc(base) {
    return [
      "importScripts('" + base + "ort.wasm.min.js');",
      "ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = '" + base + "';",
      "var S = {};",
      "onmessage = function (e) { var m = e.data;",
      "  if (m.cmd === 'load') ort.InferenceSession.create(new Uint8Array(m.bytes), { executionProviders: ['wasm'] }).then(function (s) { S[m.id] = s; postMessage({ id: m.rid, ok: true, inputNames: s.inputNames, outputNames: s.outputNames }); }, function (er) { postMessage({ id: m.rid, ok: false, err: String(er) }); });",
      "  if (m.cmd === 'run') { var s = S[m.id], f = {}; Object.keys(m.feeds).forEach(function (k) { var t = m.feeds[k]; f[k] = new ort.Tensor(t.type, t.data, t.dims); });",
      "    s.run(f).then(function (o) { var r = {}, tr = []; Object.keys(o).forEach(function (k) { r[k] = { data: o[k].data, dims: o[k].dims }; tr.push(o[k].data.buffer); }); postMessage({ id: m.rid, ok: true, out: r }, tr); }, function (er) { postMessage({ id: m.rid, ok: false, err: String(er) }); }); }",
      "};"
    ].join('\n');
  }
  window.ortWorkerBridge = function (base) {
    var w = new Worker(URL.createObjectURL(new Blob([workerSrc(base)], { type: 'text/javascript' })));
    var rid = 0, pending = {}, sid = 0;
    w.onmessage = function (e) { var p = pending[e.data.id]; if (!p) return; delete pending[e.data.id]; e.data.ok ? p.res(e.data) : p.rej(new Error(e.data.err)); };
    w.onerror = function (e) { Object.keys(pending).forEach(function (k) { pending[k].rej(new Error(e.message || 'worker error')); }); pending = {}; };
    function call(msg, transfer) { return new Promise(function (res, rej) { msg.rid = ++rid; pending[rid] = { res: res, rej: rej }; w.postMessage(msg, transfer || []); }); }
    function Tensor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; }
    return {
      env: { wasm: {} }, Tensor: Tensor,
      InferenceSession: {
        create: function (bytes) {
          var id = ++sid, buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          return call({ cmd: 'load', id: id, bytes: buf }, [buf]).then(function (r) {
            return {
              inputNames: r.inputNames, outputNames: r.outputNames,
              run: function (feeds) {
                var f = {}, tr = [];
                Object.keys(feeds).forEach(function (k) { var t = feeds[k], d = t.data.slice(); f[k] = { type: t.type, data: d, dims: t.dims }; tr.push(d.buffer); });
                return call({ cmd: 'run', id: id, feeds: f }, tr).then(function (r) { return r.out; });
              }
            };
          });
        }
      }
    };
  };
})();
