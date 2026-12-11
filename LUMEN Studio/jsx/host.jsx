/*  LUMEN Studio — Premiere Pro host script (ExtendScript)  */

function lumen_ping() { return 'ok|' + app.version; }

function _bin(pathStr) {
    var parts = pathStr.split('/'), cur = app.project.rootItem;
    for (var p = 0; p < parts.length; p++) {
        if (!parts[p]) continue;
        var found = null;
        for (var i = 0; i < cur.children.numItems; i++) {
            var c = cur.children[i];
            if (c.type === ProjectItemType.BIN && c.name === parts[p]) { found = c; break; }
        }
        cur = found || cur.createBin(parts[p]);
    }
    return cur;
}

function _norm(p) { return String(p).replace(/\\/g, '/').toLowerCase(); }

function _findByPath(bin, mediaPath, seqStill) {
    var target = _norm(mediaPath);
    for (var i = bin.children.numItems - 1; i >= 0; i--) {
        var c = bin.children[i];
        if (c.type === ProjectItemType.BIN) { var r = _findByPath(c, mediaPath, seqStill); if (r) return r; continue; }
        try {
            var mp = _norm(c.getMediaPath());
            if (mp === target) return c;
            if (seqStill && mp.substring(0, mp.lastIndexOf('/')) === target.substring(0, target.lastIndexOf('/'))) return c;
        } catch (e) {}
    }
    return null;
}

function _occupied(track, t) {
    for (var i = 0; i < track.clips.numItems; i++) {
        var c = track.clips[i];
        if (c.start.seconds - 0.001 <= t && t < c.end.seconds - 0.001) return true;
    }
    return false;
}

function _freeTrack(seq, isAudio, startIdx) {
    var tracks = isAudio ? seq.audioTracks : seq.videoTracks, t = seq.getPlayerPosition().seconds;
    for (var i = startIdx; i < tracks.numTracks; i++) {
        if (tracks[i].isLocked && tracks[i].isLocked()) continue;
        if (!_occupied(tracks[i], t)) return i;
    }
    // every track busy -> try to add a new one on top
    try {
        app.enableQE();
        var q = qe.project.getActiveSequence();
        if (isAudio) q.addTracks(0, 0, 1, 1, tracks.numTracks); else q.addTracks(1, tracks.numTracks, 0);
        tracks = isAudio ? seq.audioTracks : seq.videoTracks;
        return tracks.numTracks - 1;
    } catch (e) { return tracks.numTracks - 1; }
}

/*  kind: 'image' | 'video' | 'audio' | 'mogrt' | 'stills'
 *  place: 'timeline' | 'project'   */
function lumen_import(path, binPath, kind, place, fps) {
    try {
        if (!app.project) return 'err|Open a project first';
        var seq = app.project.activeSequence;
        var f = new File(path); if (!f.exists) return 'err|File not found';

        if (kind === 'mogrt') {
            if (!seq) return 'err|Open a sequence first';
            var vIdx = _freeTrack(seq, false, 1), aIdx = 0;
            var ti = seq.importMGT(f.fsName, seq.getPlayerPosition().ticks, vIdx, aIdx);
            return ti ? 'ok|placed on V' + (vIdx + 1) : 'err|MOGRT import failed';
        }

        var bin = _bin(binPath || 'LUMEN');
        var item = (kind === 'stills') ? null : _findByPath(bin, f.fsName, false);
        if (!item) {
            app.project.importFiles([f.fsName], true, bin, kind === 'stills');
            item = _findByPath(bin, f.fsName, kind === 'stills');
        }
        if (!item) return 'err|Imported, but item not found in bin';
        if (kind === 'stills' && fps) { try { item.setOverrideFrameRate(fps); } catch (e1) {} }
        if (place !== 'timeline') return 'ok|imported to ' + binPath;
        if (!seq) return 'ok|imported (no active sequence)';

        var isAudio = kind === 'audio';
        var idx = _freeTrack(seq, isAudio, isAudio ? 0 : 1);
        var tracks = isAudio ? seq.audioTracks : seq.videoTracks;
        tracks[idx].overwriteClip(item, seq.getPlayerPosition().seconds);
        return 'ok|placed on ' + (isAudio ? 'A' : 'V') + (idx + 1);
    } catch (e) { return 'err|' + e.toString(); }
}

/* path of the clip selected in timeline (or project panel) */
function lumen_selectedMedia() {
    try {
        var seq = app.project.activeSequence;
        if (seq) {
            var sel = seq.getSelection();
            for (var i = 0; i < sel.length; i++) {
                if (sel[i].projectItem) { var p = sel[i].projectItem.getMediaPath(); if (p) return 'ok|' + p; }
            }
        }
        var vs = app.getCurrentProjectViewSelection ? app.getCurrentProjectViewSelection() : null;
        if (vs && vs.length) { var mp = vs[0].getMediaPath(); if (mp) return 'ok|' + mp; }
        return 'err|Select an image clip in the timeline or project panel';
    } catch (e) { return 'err|' + e.toString(); }
}

function lumen_sequenceInfo() {
    try {
        var s = app.project.activeSequence; if (!s) return 'err|none';
        var st = s.getSettings();
        return 'ok|' + st.videoFrameWidth + 'x' + st.videoFrameHeight + '|' + (1 / st.videoFrameRate.seconds).toFixed(3);
    } catch (e) { return 'err|' + e.toString(); }
}
