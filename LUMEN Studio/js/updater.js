/* LUMEN — self-updater.
   The owner runs "Publish Update.bat": it writes LUMEN Studio/version.json (version, notes, SHA-1 of every file)
   and pushes the folder to a public GitHub repo named in LUMEN Studio/update.json.
   Every installed panel checks that repo, shows a bell badge when a newer version exists, and on "Update now"
   downloads only the files that changed, then reloads itself. */
(function () {
  'use strict';
  var $ = L.$, fs = L.fs, path = L.path, U = L.updater = {};
  var crypto = L.hasNode ? require('crypto') : null;
  var state = { local: null, remote: null, sha: null, busy: false, checked: 0 };
  var EVERY = 30 * 60 * 1000;

  function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch (e) { return null; } }
  function source() { var s = readJson(path.join(L.ext, 'update.json')) || {}; return s.repo ? { repo: String(s.repo).trim(), branch: s.branch || 'main' } : null; }
  function localVer() { return readJson(path.join(L.ext, 'version.json')) || { version: '0.0.0', files: {} }; }
  function cmp(a, b) {
    a = String(a || '0').split('.'); b = String(b || '0').split('.');
    for (var i = 0; i < Math.max(a.length, b.length); i++) { var d = (parseInt(a[i], 10) || 0) - (parseInt(b[i], 10) || 0); if (d) return d > 0 ? 1 : -1; }
    return 0;
  }
  function enc(rel) { return rel.split('/').map(encodeURIComponent).join('/'); }
  function raw(src, ref, rel) { return 'https://raw.githubusercontent.com/' + src.repo + '/' + ref + '/' + enc('LUMEN Studio/' + rel); }
  function sha1(file) { try { return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex'); } catch (e) { return null; } }
  function esc(t) { return L.esc ? L.esc(t) : String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  /* ---------------- UI ---------------- */
  function setState(text, cls) { var s = $('#updState'); s.textContent = text; s.className = 'upd-state ' + (cls || ''); }
  function paint() {
    var lv = state.local || localVer(), rv = state.remote, has = !!(rv && cmp(rv.version, lv.version) > 0);
    $('#updCur').textContent = 'v' + lv.version;
    $('#updNew').textContent = rv ? 'v' + rv.version : '–';
    $('#updBadge').hidden = !has; $('#btnUpd').classList.toggle('has', has);
    $('#btnUpd').title = has ? 'Update available: v' + rv.version : 'Updates';
    $('#updGo').hidden = !has || state.busy;
    var notes = (rv && rv.history) || lv.history || [];
    $('#updNotes').innerHTML = notes.length ? notes.slice(0, 12).map(function (n) {
      var fresh = cmp(n.version, lv.version) > 0;
      return '<div class="upd-note' + (fresh ? ' fresh' : '') + '"><b>v' + esc(n.version) + '</b><small>' + esc(n.date || '') + (fresh ? ' · new' : '') + '</small>\n' + esc(n.text || 'Improvements and fixes') + '</div>';
    }).join('') : '<p class="note">No notes yet.</p>';
    return has;
  }
  function open(on) { $('#updPop').classList.toggle('open', on); if (on) { paint(); if (Date.now() - state.checked > 60000) U.check(true); } }

  /* ---------------- check ---------------- */
  function getJson(url, headers) {
    return fetch(url, { cache: 'no-store', headers: headers || {} }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (t) { return JSON.parse(t.replace(/^﻿/, '')); });
  }
  U.check = function (manual) {
    var src = source();
    state.local = localVer();
    if (!src) { setState('Update source not set yet (owner runs Publish Update.bat once)', 'err'); paint(); return Promise.resolve(false); }
    if (state.busy) return Promise.resolve(false);
    manual && setState('Checking GitHub…');
    // newest commit id → immutable raw URLs (no stale CDN cache)
    return fetch('https://api.github.com/repos/' + src.repo + '/commits/' + encodeURIComponent(src.branch), { cache: 'no-store', headers: { Accept: 'application/vnd.github.sha' } })
      .then(function (r) { if (!r.ok) throw new Error(r.status === 404 ? 'repo not found (is it public?)' : 'GitHub ' + r.status); return r.text(); })
      .then(function (sha) { sha = sha.trim(); if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('bad reply'); state.sha = sha; return getJson(raw(src, sha, 'version.json')); })
      .catch(function (e) {
        // API limit or blocked: fall back to the branch (may lag a few minutes)
        if (/^GitHub 40[13]|bad reply|Failed to fetch/.test(e.message)) { state.sha = src.branch; return getJson(raw(src, src.branch, 'version.json') + '?t=' + Date.now()); }
        throw e;
      })
      .then(function (rv) {
        state.remote = rv; state.checked = Date.now();
        var has = paint();
        if (has) {
          setState('New version v' + rv.version + ' is ready to install', 'new');
          if (L.cfg.updSeen !== rv.version) { L.toast('LUMEN update v' + rv.version + ' available · click the bell', 'ok'); L.cfg.updSeen = rv.version; L.save(); }
        } else setState('You have the latest version ✓', 'ok');
        return has;
      }, function (e) {
        console.warn('LUMEN update check failed', e);
        setState('Could not check: ' + (e.message || e) + (navigator.onLine === false ? ' (offline)' : ''), 'err'); paint(); return false;
      });
  };

  /* ---------------- install ---------------- */
  function download(url, dest) {
    return fetch(url, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + path.basename(dest)); return r.arrayBuffer(); })
      .then(function (ab) { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, Buffer.from(ab)); });
  }
  U.install = function () {
    var rv = state.remote, src = source();
    if (!rv || !src || state.busy) return;
    var files = rv.files || {}, rels = Object.keys(files), ref = state.sha || src.branch;
    var need = rels.filter(function (rel) { return sha1(path.join(L.ext, rel)) !== String(files[rel].sha1 || files[rel]).toLowerCase(); });
    state.busy = true; paint();
    var tmp = path.join(L.dirs.cache, 'update_' + Date.now()), done = 0, total = need.length + 1, bar = $('#updProg');
    bar.hidden = false; bar.firstElementChild.style.width = '0';
    setState('Downloading ' + need.length + ' changed file' + (need.length === 1 ? '' : 's') + '…', 'new');
    var chain = Promise.resolve();
    need.forEach(function (rel) {
      chain = chain.then(function () {
        var d = path.join(tmp, rel);
        return download(raw(src, ref, rel), d).then(function () {
          var want = String(files[rel].sha1 || files[rel]).toLowerCase();
          if (sha1(d) !== want) throw new Error('file check failed: ' + rel);
          done++; bar.firstElementChild.style.width = Math.round(done / total * 100) + '%';
        });
      });
    });
    chain.then(function () {
      // everything downloaded and verified → copy into the installed panel
      need.forEach(function (rel) { var to = path.join(L.ext, rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(tmp, rel), to); });
      var keep = Object.assign({}, rv); fs.writeFileSync(path.join(L.ext, 'version.json'), JSON.stringify(keep, null, 1));
      try { fs.rmSync ? fs.rmSync(tmp, { recursive: true, force: true }) : 0; } catch (e) {}
      bar.firstElementChild.style.width = '100%';
      setState('Updated to v' + rv.version + ' · restarting the panel…', 'ok');
      L.toast('LUMEN Studio updated to v' + rv.version, 'ok');
      if (need.some(function (r) { return /^jsx\//.test(r); }) && window.__adobe_cep__) {
        var jsx = path.join(L.ext, 'jsx', 'host.jsx').replace(/\\/g, '/');
        window.__adobe_cep__.evalScript('$.evalFile(new File("' + jsx.replace(/"/g, '\\"') + '"))', function () {});
      }
      var manifest = need.indexOf('CSXS/manifest.xml') >= 0;
      setTimeout(function () {
        if (manifest) { setState('Updated to v' + rv.version + ' · please restart Premiere Pro once', 'ok'); state.busy = false; return; }
        location.reload();
      }, 1400);
    }).catch(function (e) {
      console.error(e); state.busy = false; bar.hidden = true;
      setState('Update failed: ' + e.message + ' · nothing was changed, try again', 'err'); paint();
    });
  };

  U.init = function () {
    if (!L.hasNode || !$('#btnUpd')) return;
    state.local = localVer(); paint();
    $('#btnUpd').onclick = function () { open(true); };
    $('#updClose').onclick = function () { open(false); };
    $('#updPop').addEventListener('click', function (e) { if (e.target.id === 'updPop') open(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') open(false); });
    $('#updCheck').onclick = function () { U.check(true); };
    $('#updGo').onclick = U.install;
    setTimeout(function () { U.check(false); }, 4000);
    setInterval(function () { U.check(false); }, EVERY);
  };
})();
