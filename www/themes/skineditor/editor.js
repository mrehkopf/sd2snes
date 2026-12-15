/*
 * editor.js: the skin editor page (index.html, and app/index.html, the same
 * editor as an app). The skin library (skinlib.js) and the preview
 * (preview.js) do the work; this file keeps the state of the page and
 * connects the controls (with colorpicker.js and gradientstrip.js). Both
 * pages have all the elements it uses, with the same IDs, except the ones
 * looked up with opt(). After each update it sends a 'skineditor:update'
 * event to the document; window.SkinEditor (at the end) is for the app.
 *
 * State: the chunks of the opened skin (none: the built-in look) and the
 * assets the user changed. The skin file is these chunks with the changed
 * assets put in their place; the preview applies that file over the
 * built-in skin, as the menu does, so it always shows what the file does.
 */
(function () {
  'use strict';
  var L = SkinLib;
  var STORE_KEY = 'sd2snes-skineditor-v2';
  var MAX_SIZE = 65536;          // the menu ignores skins of 64 KB or more
  var MAX_SOURCE = 2000000;      // keep pictures up to this size (data URL) in the browser
  var PALETTES = [
    'Text', 'Folders, values', 'SPC files, labels', 'Palette 3',
    'Palette 4', 'Palette 5', 'Greyed-out windows', 'Palette 7'
  ];
  var CURVE_NAMES = [
    ['linear', 'Linear'], ['flat', 'Step'], ['in', 'Ease in'],
    ['out', 'Ease out'], ['smooth', 'Smooth (S-curve)']
  ];
  var SAMPLE = 'Abc 123/';

  function $(id) { return document.getElementById(id); }
  function opt(id) { return document.getElementById(id); }    // only some pages have it
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'class') {
        e.className = attrs[k];
      } else {
        e.setAttribute(k, attrs[k]);
      }
    });
    if (text !== undefined) {
      e.textContent = text;
    }
    return e;
  }
  function css(c) { return ColorPicker.css(c); }
  function b64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }
  function unb64(s) {
    var t = atob(s);
    var b = new Uint8Array(t.length);
    for (var i = 0; i < t.length; i++) {
      b[i] = t.charCodeAt(i);
    }
    return b;
  }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function same(a, b) {
    if (!a || !b || a.length !== b.length) {
      return false;
    }
    for (var i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return false;
      }
    }
    return true;
  }

  var defaultBytes = DefaultSkin.bytes();
  var builtin = L.machine();
  L.apply(builtin, defaultBytes);

  var state;            // see reset()
  var logoTimer = null;
  var view = { screen: 0, active: false, compare: false, barLook: 0,
               scroll: { x: 0, y: 0 }, play: true };        // the scrolling background

  // A document is what New or Open starts: an ID (so that a page can keep
  // things that belong to it, like the app's file handle), the file it was
  // opened from or saved to (handle, if the page can write files), and the
  // skin file as it was last opened or saved (saved: for "changed since").
  // It is shared by every undo step of that document, so saving it once
  // counts for all of them.
  function newDoc(handle) {
    return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), handle: handle || null, saved: null };
  }

  function reset(name, chunks) {
    state = {
      name: name || 'my.skin',
      base: chunks || [],       // chunks of the opened skin: { id, version, payload }
      cgram: null,              // changed colors (all 256), or null
      textAuto: null,           // per palette: outline and shade follow the fill
                                // (set in refreshAll: where they do already)
      textMix: { contrast: 0.8, toward: 0 },
      grad: null,               // changed gradient: stops, or null
      bar: null,                // changed selection bar, or null
      logo: null,               // new logo, see openPicture()
      logoHint: null,           // the logo settings an opened skin was saved with
      spr: null,                // changed sprites and background, see sprInit()
      sprHint: null,            // the sprite groups an opened skin was saved with
      bgHint: null,             // the background settings it was saved with
      doc: newDoc(null)         // the document: see newDoc()
    };
    sprOut = null;
    $('file-name').value = state.name;
    view.scroll = { x: 0, y: 0 };       // where the menu starts the background
    barSel = [0];
    gradSel = -1;
    strip.selected = -1;
    logoCancel();
  }

  // the opened skin without the user's changes
  var baseCache = null;
  function baseMachine() {
    if (!baseCache || baseCache.base !== state.base) {
      var m = L.machine();
      L.apply(m, defaultBytes);
      L.apply(m, L.build(state.base));
      baseCache = { base: state.base, m: m };
    }
    return baseCache.m;
  }

  // the chunks of the skin file: the opened skin's, with the changed assets
  // in their place (a changed asset replaces all chunks of its kind)
  function exportChunks() {
    var base = baseMachine();
    // an asset changed back to what the opened skin has keeps its chunks
    var cgram = state.cgram && !same(state.cgram, base.cgram) ? state.cgram : null;
    var grad = state.grad ? L.gradFromStops(state.grad) : null;
    if (grad && same(grad, base.grad)) {
      grad = null;
    }
    var crsr = state.bar ? L.crsrFromBar(state.bar) : null;
    if (crsr && same(crsr, base.crsr)) {
      crsr = null;
    }
    // the new chunks of each changed kind of asset; they go where the first
    // chunk of that kind was in the opened skin (so a file saved again keeps
    // its order), or at the end
    var repl = {};
    if (cgram) {
      repl.CGEN = L.cgenChunks(cgram, builtin.cgram);
    }
    if (state.logo && state.logo.tiles) {
      repl.LOGO = [{ id: 'LOGO', payload: state.logo.tiles }];
    }
    if (grad) {
      repl.GRAD = [{ id: 'GRAD', payload: grad }];
    }
    if (crsr) {
      repl.CRSR = [{ id: 'CRSR', payload: crsr }];
    }
    if (sprOut && sprOut.changed) {
      repl.SCRL = sprOut.built.scrl ? [{ id: 'SCRL', payload: sprOut.built.scrl }] : [];
      repl.OAMT = [{ id: 'OAMT', payload: sprOut.built.oamt }];
    }
    var out = [];
    var placed = {};
    state.base.forEach(function (c) {
      if (!repl[c.id]) {
        out.push(c);
      } else if (!placed[c.id]) {
        placed[c.id] = true;
        out = out.concat(repl[c.id]);
      }
    });
    ['CGEN', 'LOGO', 'GRAD', 'CRSR', 'SCRL', 'OAMT'].forEach(function (id) {
      if (repl[id] && !placed[id]) {
        out = out.concat(repl[id]);
      }
    });
    // a background before the sprites (their OAMT chunk must come after it)
    var si = -1, oi = -1;
    out.forEach(function (c, i) {
      if (c.id === 'SCRL' && si < 0) {
        si = i;
      }
      if (c.id === 'OAMT' && oi < 0) {
        oi = i;
      }
    });
    if (si > oi && oi >= 0) {
      var sc = out.splice(si, 1)[0];
      out.splice(oi, 0, sc);
    }
    // the editor's settings, last, if the skin has anything; left out if
    // only they would make the skin too large
    editDropped = false;
    if (out.length) {
      var edit = L.editChunk(editSettings());
      var size = out.reduce(function (n, c) { return n + 12 + c.payload.length; }, 0);
      if (size + 12 + edit.payload.length < MAX_SIZE || size >= MAX_SIZE) {
        out.push(edit);
      } else {
        editDropped = true;
      }
    }
    return out;
  }

  // what the EDIT chunk keeps: the settings the assets don't show (see
  // openBytes for how they are checked when the skin is opened again)
  var editDropped = false;
  function editSettings() {
    var d = {
      text: { auto: state.textAuto, contrast: state.textMix.contrast, toward: state.textMix.toward }
    };
    if (state.grad) {
      d.grad = state.grad.map(function (s) { return { line: s.line, color: s.color, curve: s.curve || 'linear' }; });
    }
    var lg = state.logo;
    if (lg && lg.levels) {
      d.logo = { w: lg.levels[0].w, h: lg.levels[0].h, place: lg.place, dither: lg.dither };
    } else if (state.logoHint && !(lg && lg.blank)) {
      d.logo = state.logoHint;
    }
    if (state.spr && sprOut && sprOut.changed) {
      d.sprites = state.spr.groups.map(function (g, gi) {
        return { name: g.name, n: sprOut.groupOf.filter(function (x) { return x === gi; }).length };
      }).filter(function (g) { return g.n; });
      var bg = state.spr.bg;
      if (bg && bg.kind === 'pic' && pics[bg.pid]) {
        d.bg = { w: pics[bg.pid].w, h: pics[bg.pid].h, rep: bg.rep, place: bg.place };
      } else if (state.bgHint) {
        d.bg = state.bgHint;
      }
    } else {
      if (state.sprHint) {
        d.sprites = state.sprHint;
      }
      if (state.bgHint) {
        d.bg = state.bgHint;
      }
    }
    return d;
  }

  var cur = null;       // { bytes, m, fitted } of the skin file as it is now
  function evaluate() {
    var bytes = L.build(exportChunks());
    var m = L.machine();
    L.apply(m, defaultBytes);
    L.apply(m, bytes);
    cur = { bytes: bytes, m: m, fitted: undefined };
    return cur;
  }

  // ---------------------------------------------------------------------
  // preview, file info, storage

  var pending = false;
  function update() {
    if (pending) {
      return;
    }
    pending = true;
    // in the next frame (or soon, where a hidden page gets no frames)
    var done = false;
    function run() {
      if (done) {
        return;
      }
      done = true;
      pending = false;
      evaluate();
      draw();
      strip.draw();
      drawSamples();
      drawBarStrip();
      drawBarZoom();
      drawThumbs();
      drawPalette();
      fileInfo();
      startAnimation();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 500);
      settle();
      notify();
    }
    requestAnimationFrame(run);
    setTimeout(run, 100);
  }

  function draw() {
    var screen = SkinScreens[view.screen];
    var m = view.compare ? builtin : cur.m;
    var variant = view.active ? 1 : screen.barVariant;
    if (m.sbg) {
      // an axis that doesn't move stays where the menu starts it
      if (!L.u16(m.sbg, 2)) {
        view.scroll.x = 0;
      }
      if (!L.u16(m.sbg, 4)) {
        view.scroll.y = 0;
      }
    }
    var img = SkinPreview.render(screen, m, { barVariant: variant, scroll: view.scroll });
    var pv = $('preview');
    var ctx = pv.getContext('2d');
    if (pv.clientHeight && $('grad-strip').clientHeight !== pv.clientHeight) {
      $('grad-strip').style.height = pv.clientHeight + 'px';     // line for line with the preview
    }
    var data = ctx.createImageData(img.width, img.height);
    data.data.set(img.rgba);
    ctx.putImageData(data, 0, 0);
    drawSelection(ctx);
  }

  function fileInfo() {
    var counts = {};
    L.parse(cur.bytes).chunks.forEach(function (c) { counts[c.id] = (counts[c.id] || 0) + 1; });
    var list = Object.keys(counts).map(function (k) {
      return (counts[k] > 1 ? k + ' ×' + counts[k] : k) + (k === L.EDIT_ID ? ' (editor settings)' : '');
    });
    var big = cur.bytes.length >= MAX_SIZE;
    $('file-info').textContent = (cur.bytes.length < 1024 ? cur.bytes.length + ' B' : (cur.bytes.length / 1024).toFixed(1) + ' KB') + ' / 64 KB' +
      (big ? ' — Skin exceeds the size limit' : '') +
      (editDropped ? ' — Editor settings omitted to fit' : '');
    $('file-info').title = cur.bytes.length + ' bytes' + (list.length ? ' · ' + list.join(', ') : ' · Default skin');
    $('file-info').className = big ? 'note warn' : 'note';
    $('sbg-play').hidden = !cur.m.sbg;
  }

  // the scrolling background moves as in the menu, a step per frame (NTSC:
  // 60.1 frames a second); the preview is drawn again when the picture has
  // moved by a pixel. Only draw(): nothing about the skin changes.
  var FRAME_MS = 1000 / 60.0988;
  var anim = { last: 0, acc: 0, req: 0 };
  function animate(t) {
    anim.req = 0;
    if (!cur || !cur.m.sbg || !view.play || view.compare) {
      return;
    }
    if (anim.last) {
      anim.acc = Math.min(anim.acc + t - anim.last, 250);     // (after a pause: no rush)
      var moved = false;
      while (anim.acc >= FRAME_MS) {
        anim.acc -= FRAME_MS;
        var next = L.sbgAdvance(cur.m, view.scroll);
        moved = moved || ((next.x ^ view.scroll.x) | (next.y ^ view.scroll.y)) & 0xff00;
        view.scroll = next;
      }
      if (moved) {
        draw();
      }
    }
    anim.last = t;
    anim.req = requestAnimationFrame(animate);
  }
  function startAnimation() {
    if (!anim.req && cur && cur.m.sbg && view.play && !view.compare) {
      anim.last = 0;
      anim.req = requestAnimationFrame(animate);
    }
  }
  function playButton() {
    var b = $('sbg-play');
    b.setAttribute('aria-pressed', view.play ? 'true' : 'false');
    b.textContent = b.textContent.replace(/^(Pause|Play)/, view.play ? 'Pause' : 'Play');
  }

  // tell the page: the skin was drawn again (detail.changed: it differs from
  // the file as it was opened or saved)
  function notify() {
    document.dispatchEvent(new CustomEvent('skineditor:update', {
      detail: { changed: !same(cur.bytes, state.doc.saved) }
    }));
  }

  // notes on the opened file: { text, warn, action: { label, fn } (a button) }
  function notes(list) {
    var ul = $('file-notes');
    ul.innerHTML = '';
    list.forEach(function (n) {
      var li = el('li', { class: n.warn ? 'warn' : '' }, n.text);
      if (n.action) {
        var b = el('button', { type: 'button', class: 'note-action' }, n.action.label);
        b.addEventListener('click', n.action.fn);
        li.appendChild(document.createTextNode(' '));
        li.appendChild(b);
      }
      ul.appendChild(li);
    });
  }

  // the whole state in the browser's storage, so a reload keeps the work
  // (the picture only if there is room for it)
  var saveTimer = null;
  function save() {
    if (!store(true) && !store(false)) {
      try {
        localStorage.removeItem(STORE_KEY);     // no old work coming back instead
      } catch (e) {
        // no storage at all
      }
    }
  }
  function store(withPicture) {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(workData(withPicture ? 'small' : 'none')));
      return true;
    } catch (e) {
      return false;             // no storage (private window, blocked, full)
    }
  }
  // the work as plain data: the opened skin, the changes, and the pictures
  // they are made from (pictures: 'all', 'small' (up to MAX_SOURCE, for the
  // browser storage) or 'none'). A project file is the same (projectBytes).
  function workData(pictures) {
    function keep(src) {
      return !!src && (pictures === 'all' || pictures === 'small' && src.length < MAX_SOURCE);
    }
    var lg = state.logo;
    var pp = {};
    Object.keys(pics).forEach(function (pid) {
      if (usesPid(state.spr, pid) && keep(pics[pid].src)) {
        pp[pid] = pics[pid].src;
      }
    });
    return {
      name: $('file-name').value,
      base: state.base.map(function (c) { return { id: c.id, version: c.version, payload: b64(c.payload) }; }),
      cgram: state.cgram ? Array.from(state.cgram) : null,
      textAuto: state.textAuto,
      textMix: state.textMix,
      grad: state.grad,
      bar: state.bar,
      logoHint: state.logoHint,
      spr: state.spr,
      sprHint: state.sprHint,
      bgHint: state.bgHint,
      pics: pp,
      doc: { id: state.doc.id, saved: state.doc.saved ? b64(state.doc.saved) : null },
      logo: lg && lg.rgba ? { place: lg.place, rgba: b64(lg.rgba), dither: lg.dither, blank: !!lg.blank,
                   src: keep(lg.src) ? lg.src : null } : null
    };
  }
  function restore() {
    var d;
    try {
      d = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    } catch (e) {
      return false;
    }
    try {
      if (!useWork(d, true)) {
        return false;
      }
      refreshAll();
      if (!state.doc.saved) {
        state.doc.saved = cur.bytes;    // kept by an older version: as it is
      }
      return true;
    } catch (e) {
      return false;
    }
  }
  // the work from workData's data in place of the open one (sameDoc: the
  // document's ID too, for the browser storage; else it is a new
  // document). false, and nothing changed, if d is no such data; the
  // number of sprite pictures left out (not in d) otherwise. Pictures are
  // decoded after it returns; the caller does refreshAll.
  function useWork(d, sameDoc) {
    if (!d || !Array.isArray(d.base) || !d.base.every(function (c) { return c && typeof c.id === 'string' && typeof c.payload === 'string'; })) {
      return false;
    }
    var base = d.base.map(function (c) { return { id: c.id, version: c.version, payload: unb64(c.payload) }; });
    var saved = d.doc && d.doc.saved ? unb64(d.doc.saved) : null;
    var rgba = d.logo ? unb64(d.logo.rgba) : null;
    if (rgba && rgba.length !== 256 * 56 * 4 || d.logo && (!rgba || !d.logo.place)) {
      return false;
    }
    var lost = 0;
    var dpics = {};
    Object.keys(d.pics || {}).forEach(function (pid) {
      if (picSrc(d.pics[pid])) {
        dpics[pid] = d.pics[pid];
      }
    });
    reset(d.name, base);
    state.cgram = d.cgram ? new Uint16Array(d.cgram) : null;
    state.textAuto = d.textAuto || null;
    state.textMix = d.textMix || state.textMix;
    state.grad = d.grad;
    state.bar = d.bar;
    state.logoHint = d.logoHint || null;
    state.sprHint = d.sprHint || null;
    state.bgHint = d.bgHint || null;
    if (d.spr && Array.isArray(d.spr.groups)) {
      state.spr = d.spr;
      // groups whose picture wasn't kept are gone
      state.spr.groups = state.spr.groups.filter(function (g) {
        var ok = g.kind !== 'pic' || g.fromLogo || !!dpics[g.pid];
        lost += ok ? 0 : 1;
        return ok;
      });
      if (state.spr.bg && state.spr.bg.kind === 'pic' && !dpics[state.spr.bg.pid]) {
        state.spr.bg = null;
        lost++;
      }
      state.spr.sel = Math.max(0, Math.min(state.spr.sel | 0, state.spr.groups.length - 1));
      Object.keys(dpics).forEach(function (pid) {
        if (usesPid(state.spr, pid)) {
          reloadPicture(pid, dpics[pid]);
        }
      });
    } else if (d.logo && d.logo.keepSprites === false) {
      // kept by an older version, where a new logo took the sprites away
      state.spr = { groups: [], bg: null, sel: 0 };
    }
    if (sameDoc && d.doc && d.doc.id) {
      state.doc.id = d.doc.id;
    }
    state.doc.saved = saved;
    if (d.logo && d.logo.src && !picSrc(d.logo.src)) {
      lost++;                   // (the logo stays as it was made, without its picture)
    }
    if (d.logo) {
      state.logo = { place: d.logo.place, rgba: rgba, blank: !!d.logo.blank,
                     dither: d.logo.dither || { dither: 'none', amount: 1 },
                     src: picSrc(d.logo.src) ? d.logo.src : null, levels: null, tiles: null, palette: null };
      makeSprites();
      evaluate();
      makeLogo();
      if (state.logo.src) {
        var img = new Image();
        img.onload = function () {
          if (state.logo && state.logo.src === d.logo.src) {
            state.logo.levels = pictureLevels(img);
            // the undo steps from before have the picture too
            steps.forEach(function (s) {
              if (s.logo && s.logo.src === d.logo.src && !s.logo.levels) {
                s.logo.levels = state.logo.levels;
              }
            });
            refreshLogo();
            if (hasLogoSprites()) {
              sprChanged(true);
            }
          }
        };
        img.src = d.logo.src;
      }
    }
    return { lost: lost };
  }

  // a picture as the editor keeps it: in the data, never fetched from
  // elsewhere
  function picSrc(src) {
    return typeof src === 'string' && /^data:image\//.test(src);
  }

  // a project file: the work with every picture, to go on with it later
  // (the skin file has only what the menu needs)
  var PROJECT_FORMAT = 'sd2snes-skin-editor-project', PROJECT_VERSION = 1;
  // the project's file name: the one it was opened from or saved as, while
  // the skin keeps its name (doc.projName, doc.projFor), else the skin's
  function projectName() {
    var d = state.doc;
    return d.projName && d.projFor === fileName() ? d.projName : fileName().replace(/\.skin$/i, '') + '.skinproj';
  }
  function projectSaved(name) {
    state.doc.projName = name;
    state.doc.projFor = fileName();
  }
  function projectBytes() {
    var w = workData('all');
    var d = { format: PROJECT_FORMAT, version: PROJECT_VERSION };
    Object.keys(w).forEach(function (k) { d[k] = w[k]; });
    d.doc = { saved: w.doc.saved };     // (the skin as it was last saved; not the document's ID)
    return new TextEncoder().encode(JSON.stringify(d));
  }
  function downloadProject() {
    var name = projectName();
    var url = URL.createObjectURL(new Blob([projectBytes()], { type: 'application/octet-stream' }));
    var a = el('a', { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    projectSaved(name);
    notes([{ text: 'Saved the project as ' + name + '. Open it to go on editing this skin.' }]);
  }
  // a project file (named .skinproj, or with the format at its start, as
  // projectBytes writes it): { project }, or { why } it can't be opened;
  // null for anything else (a menu ROM may start with "{" as well)
  function projectOf(bytes, name) {
    var head = new TextDecoder().decode(bytes.subarray(0, 64));
    if (!/\.skinproj$/i.test(name || '') && head.indexOf('"format":"' + PROJECT_FORMAT + '"') < 0) {
      return null;
    }
    var d;
    try {
      d = JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) {
      return { why: 'it looks like a project file, but it is incomplete or damaged' };
    }
    if (!d || d.format !== PROJECT_FORMAT) {
      return { why: 'it is a JSON file, not a skin editor project' };
    }
    if (!(d.version <= PROJECT_VERSION)) {
      return { why: 'it is a project of a newer version of the skin editor' };
    }
    return { project: d };
  }
  // a project as a new document (handle: the project file, for saving the
  // project again; the skin file isn't known)
  function openProject(d, name, handle) {
    commit();                   // the work before is a step to come back to
    var back = steps[hpos];
    var r;
    try {
      r = useWork(d, false);
      if (r) {
        state.doc.projHandle = handle || null;
        projectSaved(name);
        refreshAll();
      }
    } catch (e) {
      r = null;
    }
    if (!r) {
      if (back) {
        restoreStep(back);
      }
      notes([{ warn: true, text: name + ' can\'t be opened: it looks like a project file, but it is incomplete or damaged.' }]);
      return false;
    }
    var n = [{ text: 'Opened the project ' + name + ': ' + fileName() + ' with its pictures and settings.' +
               (state.doc.saved ? '' : ' The skin hasn\'t been saved as a skin file yet.') }];
    if (r.lost) {
      n.push({ warn: true, text: r.lost + (r.lost === 1 ? ' picture is' : ' pictures are') + ' missing from the project; what was made of ' +
               (r.lost === 1 ? 'it is' : 'them is') + ' left out.' });
    }
    notes(n);
    commit();
    return true;
  }

  // ---------------------------------------------------------------------
  // undo and redo: a copy of the state after each change. A change is
  // taken when nothing has changed for SETTLE ms, no pointer is down and the
  // color picker is closed, so a drag, a slider move or a color picked
  // counts once. New and Open are steps too; their documents (state.doc)
  // come back with them.

  var SETTLE = 400, MAX_STEPS = 100;
  var steps = [], hpos = -1, settleTimer = null, pointerDown = false;

  function copyLogo(lg) {
    if (!lg) {
      return null;
    }
    var c = {};
    Object.keys(lg).forEach(function (k) { c[k] = lg[k]; });
    c.place = clone(lg.place);      // changed in place; the rest is replaced
    c.dither = clone(lg.dither);
    return c;
  }
  function snapshot() {
    return {
      name: $('file-name').value,
      doc: state.doc,
      base: state.base,
      cgram: state.cgram ? new Uint16Array(state.cgram) : null,
      textAuto: state.textAuto ? state.textAuto.slice() : null,
      textMix: clone(state.textMix),
      grad: state.grad ? clone(state.grad) : null,
      bar: state.bar ? clone(state.bar) : null,
      logo: copyLogo(state.logo),
      logoHint: state.logoHint,
      spr: state.spr ? clone(state.spr) : null,
      sprHint: state.sprHint,
      bgHint: state.bgHint
    };
  }
  function json(x) { return JSON.stringify(x); }
  function sameSnapshot(a, b) {
    var la = a.logo, lb = b.logo;
    return a.doc === b.doc && a.base === b.base && a.logoHint === b.logoHint &&
      a.sprHint === b.sprHint && a.bgHint === b.bgHint && json(a.spr) === json(b.spr) &&
      (a.cgram ? same(a.cgram, b.cgram) : !b.cgram) &&
      json(a.textAuto) === json(b.textAuto) && json(a.textMix) === json(b.textMix) &&
      json(a.grad) === json(b.grad) && json(a.bar) === json(b.bar) &&
      (!la ? !lb : !!lb && la.src === lb.src && la.levels === lb.levels && (la.levels || la.rgba === lb.rgba) &&
        json(la.place) === json(lb.place) && json(la.dither) === json(lb.dither));
  }
  // take the state as a step if it changed
  function commit() {
    clearTimeout(settleTimer);
    settleTimer = null;
    sprNow();                   // the sprites and the logo to their settings first
    logoNow();
    var s = snapshot();
    if (hpos < 0 || !sameSnapshot(s, steps[hpos])) {
      steps.length = hpos + 1;
      steps.push(s);
      if (steps.length > MAX_STEPS) {
        steps.shift();
      }
      hpos = steps.length - 1;
    }
    undoButtons();
  }
  // a click, a changed control or a new drag starts a new step: the change
  // before it is taken first, before the handlers change the state (not
  // inside the color picker: picking a color is one step)
  function flush() {
    if ((settleTimer || logoWork || sprWork) && !ColorPicker.isOpen()) {
      commit();
    }
  }
  function settle() {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(function wait() {
      if (pointerDown || ColorPicker.isOpen()) {
        settleTimer = setTimeout(wait, SETTLE);
      } else {
        commit();
      }
    }, SETTLE);
  }
  function restoreStep(s) {
    logoCancel();
    clearTimeout(sprTimer);
    sprWork = null;
    if (s.doc !== state.doc) {
      $('file-name').value = s.name;
      notes([]);
    }
    state.doc = s.doc;
    state.base = s.base;
    state.cgram = s.cgram ? new Uint16Array(s.cgram) : null;
    state.textAuto = s.textAuto ? s.textAuto.slice() : null;
    state.textMix = clone(s.textMix);
    state.grad = s.grad ? clone(s.grad) : null;
    state.bar = s.bar ? clone(s.bar) : null;
    state.logo = copyLogo(s.logo);
    state.logoHint = s.logoHint;
    state.spr = s.spr ? clone(s.spr) : null;
    state.sprHint = s.sprHint;
    state.bgHint = s.bgHint;
    sprOut = null;              // (the step's colors have its sprites already)
    gradSel = -1;
    strip.selected = -1;
    barSel = [0];
    refreshAll();
    undoButtons();
  }
  function undo() {
    ColorPicker.close(true);
    commit();                   // a change not taken yet is the step undone
    if (hpos > 0) {
      hpos--;
      restoreStep(steps[hpos]);
    }
  }
  function redo() {
    ColorPicker.close(true);
    commit();
    if (hpos < steps.length - 1) {
      hpos++;
      restoreStep(steps[hpos]);
    }
  }
  function undoButtons() {
    $('undo').disabled = hpos <= 0;
    $('redo').disabled = hpos >= steps.length - 1;
  }

  // ---------------------------------------------------------------------
  // colors: swatch buttons open the picker

  // the distinct colors of the skin, for the picker
  function skinColors() {
    var seen = {}, out = [];
    function add(c) {
      c &= 0x7fff;
      if (!seen[c] && out.length < 40) {
        seen[c] = 1;
        out.push(c);
      }
    }
    var cg = cur.m.cgram;
    [0, 1, 2, 3, 5, 6, 7].forEach(function (p) {
      for (var k = 1; k <= 3; k++) {
        add(cg[p === 0 ? k : 16 * p + k]);
      }
    });
    var st = gradStops();
    if (st) {
      st.forEach(function (s) { add(s.color); });
    }
    var bar = barModel();
    bar.normal.concat(bar.active).forEach(function (l) { add(l.color); });
    return out;
  }

  // open the picker for a swatch button: get() the color, set(c) while
  // picking, done() after
  function pick(btn, get, set, done) {
    if (ColorPicker.isOpen()) {
      ColorPicker.close(true);  // the color picked before is a step of its own
    }
    flush();
    ColorPicker.open(btn, get(), {
      skinColors: skinColors(),
      onInput: function (c) {
        btn.style.background = css(c);
        set(c);
        update();
      },
      onDone: function () {
        if (done) {
          done();
        }
      }
    });
  }
  function swatch(btn, c) {
    btn.style.background = css(c);
    btn.title = ColorPicker.hex(c) + '  (' + (c & 31) + ', ' + ((c >> 5) & 31) + ', ' + ((c >> 10) & 31) + ')';
  }

  // ---------------------------------------------------------------------
  // text colors

  function ensureCgram() {
    if (!state.cgram) {
      state.cgram = new Uint16Array(baseMachine().cgram);
    }
    return state.cgram;
  }
  // a text color as it is now (changes not yet in cur included)
  function textColor(p, k) {
    var e = L.textEntries(p, k);
    return (state.cgram || cur.m.cgram)[p === 4 ? e[0] : e[e.length - 1]];
  }
  // outline and shade from the fill, for palette p
  function autoShades(p) {
    var cg = ensureCgram();
    var sh = L.textShades(textColor(p, 1), state.textMix.toward, state.textMix.contrast);
    L.setTextColor(cg, p, 2, sh.outline);
    L.setTextColor(cg, p, 3, sh.shade);
  }

  var textSwatches = [];        // [p][k] buttons
  var samples = [];             // [p] canvases
  function refreshText() {
    $('text-contrast').value = Math.round(state.textMix.contrast * 100);
    $('text-contrast-val').textContent = Math.round(state.textMix.contrast * 100) + '%';
    swatch($('text-toward'), state.textMix.toward);
    var tb = $('text-colors').tBodies[0];
    tb.innerHTML = '';
    textSwatches = [];
    samples = [];
    for (var p = 0; p < 8; p++) {
      (function (p) {
        // palette 4 is palette 1 in the odd columns and has the B and Y
        // button colors in the even ones: it can't be set on its own (and
        // the menu doesn't use it)
        if (p === 4) {
          return;
        }
        var tr = el('tr');
        tr.appendChild(el('td', { class: 'label' }, p + ' ' + PALETTES[p]));
        var tdS = el('td');
        var cv = el('canvas', { class: 'sample', width: 8 * SAMPLE.length + 8, height: 10 });
        tdS.appendChild(cv);
        tr.appendChild(tdS);
        samples[p] = cv;
        textSwatches[p] = [];
        for (var k = 1; k <= 3; k++) {
          (function (k) {
            var td = el('td');
            var b = el('button', { type: 'button', class: 'swatch' });
            swatch(b, textColor(p, k));
            b.addEventListener('click', function () {
              pick(b, function () { return textColor(p, k); }, function (c) {
                var cg = ensureCgram();
                L.setTextColor(cg, p, k, c);
                if (k === 1 && state.textAuto[p]) {
                  var sh = L.textShades(c, state.textMix.toward, state.textMix.contrast);
                  L.setTextColor(cg, p, 2, sh.outline);
                  L.setTextColor(cg, p, 3, sh.shade);
                  swatch(textSwatches[p][2], sh.outline);
                  swatch(textSwatches[p][3], sh.shade);
                } else if (k > 1 && state.textAuto[p]) {
                  state.textAuto[p] = false;
                  autoBoxes[p].checked = false;
                }
              });
            });
            td.appendChild(b);
            tr.appendChild(td);
            textSwatches[p][k] = b;
          })(k);
        }
        var tdA = el('td');
        var cb = el('input', { type: 'checkbox', title: 'Match outline and shadow to fill' });
        cb.checked = state.textAuto[p];
        cb.addEventListener('change', function () {
          state.textAuto[p] = cb.checked;
          if (cb.checked) {
            autoShades(p);
            refreshText();
            update();
          }
        });
        tdA.appendChild(cb);
        autoBoxes[p] = cb;
        tr.appendChild(tdA);
        tb.appendChild(tr);
      })(p);
    }
  }
  var autoBoxes = [];
  function remixAll() {
    for (var p = 0; p < 8; p++) {
      if (state.textAuto[p] && p !== 4) {
        autoShades(p);
      }
    }
  }

  // a line of text in each palette's colors, with the font of the skin, on
  // the background of the middle of the screen
  function drawSamples() {
    var m = cur.m;
    var bg = L.u16(m.grad, 4 * 120 + 2) & 0x7fff;
    samples.forEach(function (cv, p) {
      var ctx = cv.getContext('2d');
      var img = ctx.createImageData(cv.width, cv.height);
      var cols = [bg, textColor(p, 1), textColor(p, 2), textColor(p, 3)].map(L.toRgb);
      for (var y = 0; y < cv.height; y++) {
        for (var x = 0; x < cv.width; x++) {
          var c = 0;
          var cx = x - 4, cy = y - 1;
          if (cx >= 0 && cy >= 0 && cy < 8 && (cx >> 3) < SAMPLE.length) {
            var ch = SAMPLE.charCodeAt(cx >> 3);
            var w = m.vram[L.consts.FONT_BASE + ch * 32 + cy];
            var sh = 7 - (cx & 7);
            c = ((w >> sh) & 1) | (((w >> (8 + sh)) & 1) << 1);
          }
          var o = (y * cv.width + x) * 4;
          img.data[o] = cols[c][0];
          img.data[o + 1] = cols[c][1];
          img.data[o + 2] = cols[c][2];
          img.data[o + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    });
  }

  // ---------------------------------------------------------------------
  // background gradient

  var gradSel = -1;
  function gradStops() {
    if (state.grad) {
      return state.grad;
    }
    if (cur.fitted === undefined) {
      cur.fitted = L.stopsFromGrad(cur.m.grad);
    }
    return cur.fitted;
  }
  function ensureGrad() {
    if (!state.grad) {
      state.grad = clone(gradStops());
    }
    return state.grad;
  }
  function gradLineColors() {
    var g = cur.m.grad;
    var c = new Uint16Array(224);
    for (var y = 0; y < 224; y++) {
      c[y] = L.u16(g, 4 * y + 2) & 0x7fff;
    }
    return c;
  }
  var strip = new GradientStrip($('grad-strip'), {
    colors: function () {
      return state.grad ? L.stopColors(state.grad) : gradLineColors();
    },
    stops: gradStops,
    edit: ensureGrad,
    changed: function (final) {
      if (final) {
        refreshGradSel();
      }
      update();
    },
    selected: function (i) {
      gradSel = i;
      refreshGradSel();
    },
    pick: function (i) {
      gradSel = i;
      refreshGradSel();
      $('grad-sel-color').click();
    }
  });

  function refreshGradSel() {
    var stops = gradStops();
    $('grad-custom').hidden = !!stops;
    ['grad-up', 'grad-down', 'grad-simple'].forEach(function (id) { $(id).disabled = !stops; });
    var box = $('grad-sel');
    box.innerHTML = '';
    if (!stops) {
      return;
    }
    if (gradSel < 0 || gradSel >= stops.length) {
      gradSel = -1;
      box.appendChild(el('p', { class: 'note' }, stops.length + ' stops · Select a stop on the preview strip.'));
      return;
    }
    var s = stops[gradSel];
    var row = el('div', { class: 'row' });
    row.appendChild(el('span', { class: 'strong' }, 'Stop ' + (gradSel + 1) + ' of ' + stops.length));
    row.appendChild(el('label', { for: 'grad-sel-line' }, 'at line'));
    var line = el('input', { type: 'number', id: 'grad-sel-line', min: 0, max: 223 });
    line.value = s.line;
    line.addEventListener('change', function () {
      var v = Math.max(0, Math.min(223, Math.round(+line.value || 0)));
      strip.moveOne(gradSel, v - ensureGrad()[gradSel].line);
    });
    row.appendChild(line);
    var col = el('button', { type: 'button', class: 'swatch', id: 'grad-sel-color' });
    swatch(col, s.color);
    col.addEventListener('click', function () {
      pick(col, function () { return gradStops()[gradSel].color; }, function (c) {
        ensureGrad()[gradSel].color = c;
      });
    });
    row.appendChild(el('span', {}, 'color'));
    row.appendChild(col);
    box.appendChild(row);
    var row2 = el('div', { class: 'row' });
    row2.appendChild(el('label', { for: 'grad-sel-curve' }, 'To the next stop'));
    var curve = el('select', { id: 'grad-sel-curve' });
    CURVE_NAMES.forEach(function (n) {
      var o = el('option', { value: n[0] }, n[1]);
      if ((s.curve || 'linear') === n[0]) {
        o.selected = true;
      }
      curve.appendChild(o);
    });
    curve.disabled = gradSel === stops.length - 1;
    curve.addEventListener('change', function () {
      ensureGrad()[gradSel].curve = curve.value;
      update();
    });
    row2.appendChild(curve);
    var del = el('button', { type: 'button' }, 'Remove');
    del.disabled = stops.length < 2;
    del.addEventListener('click', function () { strip.remove(gradSel); });
    row2.appendChild(del);
    box.appendChild(row2);
  }

  // ---------------------------------------------------------------------
  // selection bar

  var barSel = [0];             // selected lines of the shown look
  var barAnchor = 0;
  function barModel() {
    return state.bar || L.barFromCrsr(cur.m.crsr);
  }
  function ensureBar() {
    if (!state.bar) {
      state.bar = clone(L.barFromCrsr(cur.m.crsr));
    }
    return state.bar;
  }
  function look(bar) {
    return view.barLook ? bar.active : bar.normal;
  }
  function opName(cgadsub) {
    return ['+', '+½', '−', '−½'][(cgadsub >> 6) & 3];
  }
  function drawBarStrip() {
    var bar = barModel();
    var lines = look(bar);
    var box = $('bar-strip');
    if (box.children.length !== lines.length) {
      box.innerHTML = '';
      lines.forEach(function (l, i) {
        var row = el('div', { class: 'bar-line', role: 'option', tabindex: -1 });
        row.addEventListener('click', function (e) {
          if (e.shiftKey) {
            barSel = [];
            for (var k = Math.min(barAnchor, i); k <= Math.max(barAnchor, i); k++) {
              barSel.push(k);
            }
          } else if (e.ctrlKey || e.metaKey) {
            barSel = barSel.indexOf(i) >= 0 ? barSel.filter(function (k) { return k !== i; }) : barSel.concat([i]);
            barAnchor = i;
          } else {
            barSel = [i];
            barAnchor = i;
          }
          if (!barSel.length) {
            barSel = [i];
          }
          refreshBarControls();
          drawBarStrip();
        });
        box.appendChild(row);
      });
    }
    lines.forEach(function (l, i) {
      var row = box.children[i];
      row.style.background = css(l.color);
      var v = L.toRgb(l.color);
      row.style.color = v[0] * 0.3 + v[1] * 0.59 + v[2] * 0.11 > 128 ? '#000' : '#fff';
      row.textContent = i + '  ' + opName(l.cgadsub) + '  ' +
        ((l.cgadsub & 3) === 3 ? 'T' : '') + (l.cgadsub & 0x20 ? 'B' : '') + (l.cgadsub & 0x10 ? 'S' : '');
      row.classList.toggle('sel', barSel.indexOf(i) >= 0);
      row.setAttribute('aria-selected', barSel.indexOf(i) >= 0);
    });
  }
  function selLines(bar) {
    var ls = look(bar);
    barSel = barSel.filter(function (i) { return i < ls.length; });
    if (!barSel.length) {
      barSel = [0];
    }
    return barSel.map(function (i) { return ls[i]; });
  }
  function refreshBarControls() {
    var bar = barModel();
    $('bar-height').value = bar.height;
    $('bar-offset').value = bar.offset;
    var ls = selLines(bar);
    $('bar-sel-label').textContent = ls.length === 1 ? 'Line ' + barSel[0] : ls.length + ' lines';
    swatch($('bar-color'), ls[0].color);
    var ops = ls.map(function (l) { return l.cgadsub & 0xc0; });
    var same = ops.every(function (x) { return x === ops[0]; });
    $('bar-op').value = same ? String(ops[0]) : '-1';
    [['bar-text', 0x03], ['bar-bg', 0x20], ['bar-spr', 0x10]].forEach(function (f) {
      var on = ls.map(function (l) { return (l.cgadsub & f[1]) === f[1]; });
      var cb = $(f[0]);
      cb.checked = on[0];
      cb.indeterminate = !on.every(function (x) { return x === on[0]; });
    });
    $('bar-blend').disabled = Math.max.apply(null, barSel) - Math.min.apply(null, barSel) < 2;
  }
  function editSel(fn) {
    var bar = ensureBar();
    var ls = look(bar);
    barSel.forEach(function (i) { fn(ls[i]); });
    update();
  }
  function setBarHeight(h) {
    var bar = ensureBar();
    [bar.normal, bar.active].forEach(function (lk) {
      while (lk.length < h) {
        lk.push({ cgadsub: lk[lk.length - 1].cgadsub, color: lk[lk.length - 1].color });
      }
      lk.length = h;
    });
    bar.height = h;
  }
  // the bar enlarged, from the preview: the lines around it, the left part
  // of the screen
  function drawBarZoom() {
    var screen = SkinScreens[view.screen];
    var bar = barModel();
    var first = ((screen.barYl - 1) * 8 + bar.offset + 1) & 0xff;
    var y0 = Math.max(0, first - 4), y1 = Math.min(224, first + bar.height + 4);
    var cv = $('bar-zoom');
    var w = 200, h = y1 - y0;
    var sx = 2, sy = 4;
    if (cv.width !== w * sx || cv.height !== h * sy) {
      cv.width = w * sx;
      cv.height = h * sy;
    }
    var ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage($('preview'), 8, y0, w, h, 0, 0, w * sx, h * sy);
  }
  function refreshBar() {
    $('bar-strip').innerHTML = '';
    drawBarStrip();
    refreshBarControls();
  }

  // ---------------------------------------------------------------------
  // logo

  // the logo from the placed picture: colors, tiles, CGRAM
  function makeLogo() {
    var lg = state.logo;
    var cg = ensureCgram();
    var base = baseMachine();
    // (entries the sprites took meanwhile are theirs now)
    var spr = spriteColors();
    if (lg.palette) {
      lg.palette.forEach(function (e) {
        if (!spr[e.index]) {
          cg[e.index] = base.cgram[e.index];
        }
      });
    }
    var colors = L.logoColors(0).filter(function (i) { return !spr[i]; });
    var res = L.logoFromImage(lg.rgba, colors, lg.dither);
    lg.tiles = res.tiles;
    lg.palette = res.palette;
    lg.free = colors.length;
    res.palette.forEach(function (e) { cg[e.index] = e.color; });
  }

  // the picture's pixels (at most 4096 on the long side; a bigger picture
  // is made smaller first) and its halvings, for scaling it (SkinLib.resample)
  var MAX_SIDE = 4096;
  function pictureLevels(img) {
    var f = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    var cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.naturalWidth * f));
    cv.height = Math.max(1, Math.round(img.naturalHeight * f));
    var ctx = cv.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    return L.mipmaps({ w: cv.width, h: cv.height, data: ctx.getImageData(0, 0, cv.width, cv.height).data });
  }

  // the picture in the frame: rgba of 256x56 from the placement
  function placeRgba() {
    var lg = state.logo;
    lg.rgba = new Uint8Array(L.resample(lg.levels, lg.place, 256, 56));
  }
  function placeChanged(now, ms) {
    drawPlacement();
    logoLater(function () {
      if (!state.logo || !state.logo.levels) {
        return;                 // gone meanwhile (reverted, new skin)
      }
      placeRgba();
      if (hasLogoSprites()) {
        makeSprites();          // (they take their colors first)
      }
      makeLogo();
      refreshLogoInfo();
      logoBelow();
      if (hasLogoSprites()) {
        refreshSprites();
      }
      update();
    }, now ? 0 : ms || 150);
  }
  // the logo made again from changed settings, a little later (while a
  // drag or a slider goes on, not for every step of it); an undo step is
  // only taken once it is done (commit runs it at once)
  var logoWork = null;
  function logoLater(fn, ms) {
    clearTimeout(logoTimer);
    logoWork = fn;
    logoTimer = setTimeout(logoNow, ms);
  }
  function logoNow() {
    clearTimeout(logoTimer);
    var fn = logoWork;
    logoWork = null;
    if (fn) {
      fn();
    }
  }
  function logoCancel() {
    clearTimeout(logoTimer);
    logoWork = null;
  }
  function fitPlace(mode) {
    var lg = state.logo, w = lg.levels[0].w, h = lg.levels[0].h;
    var s = mode === 'fill' ? Math.max(256 / w, 56 / h) : mode === 'fit' ? Math.min(256 / w, 56 / h) : 1;
    lg.place.scale = s;
    lg.place.x = Math.round((256 - w * s) / 2);
    // 100%: a picture taller than the frame starts at its top
    lg.place.y = mode === '1:1' && h > 56 ? 0 : Math.round((56 - h * s) / 2);
  }
  // the frame (top 56 lines) and what is below it, dimmed: the picture as
  // it is scaled for the logo, over a checkerboard where it is transparent
  function drawPlacement() {
    var lg = state.logo;
    var cv = $('logo-canvas');
    var ctx = cv.getContext('2d');
    var W = cv.width, H = cv.height;
    var img = ctx.createImageData(W, H);
    var pic = lg && lg.levels ? L.resample(lg.levels, lg.place, W, H) : null;
    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W; x++) {
        var o = (y * W + x) * 4;
        var bg = ((x >> 3) + (y >> 3)) & 1 ? 0x3a : 0x2a;
        var a = pic ? pic[o + 3] / 255 : 0;
        var dim = y >= 56 ? 0.45 : 1;
        img.data[o] = (pic ? pic[o] * a : 0) * dim + bg * (1 - a) * dim;
        img.data[o + 1] = (pic ? pic[o + 1] * a : 0) * dim + bg * (1 - a) * dim;
        img.data[o + 2] = (pic ? pic[o + 2] * a : 0) * dim + (bg + 10) * (1 - a) * dim;
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    ctx.strokeStyle = '#ffcc00';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, 255, 55);
    var s = lg ? lg.place.scale : 1;
    $('logo-zoom').value = Math.round(Math.log(s) / Math.LN2 * 100);
    $('logo-zoom-val').textContent = Math.round(s * 1000) / 10 + '%';
    $('logo-smooth').checked = !!(lg && lg.place.smooth);
  }
  function refreshLogoInfo() {
    var lg = state.logo;
    $('logo-info').textContent = lg && lg.blank ? 'No logo: the gradient shows through.'
      : lg && lg.palette ? lg.palette.length + ' colors used · ' + lg.free + ' available'
      : 'Original logo.';
  }
  function refreshLogo() {
    var lg = state.logo;
    logoBelow();
    $('logo-revert').disabled = !lg;
    $('logo-remove').disabled = !!(lg && lg.blank);
    $('logo-place').hidden = !(lg && lg.levels);
    $('logo-dither-row').hidden = !lg || !!lg.blank;
    if (lg) {
      $('logo-dither').value = lg.dither.dither;
      $('logo-amount').value = Math.round(lg.dither.amount * 100);
      $('logo-amount-val').textContent = Math.round(lg.dither.amount * 100) + '%';
      $('logo-amount').disabled = lg.dither.dither === 'none';
    }
    if (lg && lg.levels) {
      drawPlacement();
    }
    refreshLogoInfo();
  }
  // a logo picture that goes on below the frame: offer to make sprites or
  // the background of that part (with the number of sprites it takes)
  var belowMemo = null;
  function logoBelow() {
    var lg = state.logo;
    var row = $('logo-below');
    if (!lg || !lg.levels) {
      row.hidden = true;
      return;
    }
    var bg = logoBg();
    var bgNow = !!bg && bg.logoKey === logoKey(lg);
    var k = json(lg.place) + levelId(lg.levels) + hasLogoSprites() + !!bg + bgNow;
    if (belowMemo && belowMemo.k === k) {
      return;
    }
    var rgba = L.resample(lg.levels, lg.place, 256, 224);
    rgba.fill(0, 0, 56 * 256 * 4);
    var n = S.cover(rgba, 256, 224, 4).length;
    belowMemo = { k: k };
    row.hidden = !n && !bg;
    if (n || bg) {
      $('logo-below-text').textContent = hasLogoSprites() ? 'Overflow is linked to sprites.' :
        bgNow ? 'Overflow is the background (see Background).' :
        bg && !n ? 'The logo has no overflow now, but the background is still made of the earlier one (see Background).' :
        bg ? 'The logo changed since its overflow became the background.' :
        'Overflow can become about ' + n + ' sprites, or the background.';
      $('logo-tospr').hidden = hasLogoSprites() || !n;
      $('logo-tobg').hidden = bgNow || !n;
      $('logo-tobg').textContent = bg ? 'Make background again' : 'Use overflow as background';
    }
  }
  // the logo's picture as it is placed, to tell whether a background made
  // of its overflow still matches it
  function logoKey(lg) {
    if (lg.srcHash === undefined) {
      var h = lg.src ? lg.src.length : 0;
      for (var i = 0; lg.src && i < lg.src.length; i += 61) {
        h = (h * 31 + lg.src.charCodeAt(i)) | 0;
      }
      lg.srcHash = h;
    }
    return lg.srcHash + json(lg.place);
  }
  // the background made of the logo's overflow, or null
  function logoBg() {
    var bg = state.spr && state.spr.bg;
    return bg && bg.kind === 'pic' && bg.logoKey ? bg : null;
  }
  // the part of the logo's picture below the frame as the background: a
  // picture of its own (lines 56-223 as the logo has them now) from line
  // 56, standing still. It doesn't follow the logo; logoBelow offers to
  // make it again, which keeps the background's settings.
  function logoToBg() {
    var lg = state.logo;
    if (!lg || !lg.levels) {
      return;
    }
    var H = 224 - 56;
    var rgba = L.resample(lg.levels, lg.place, 256, 224);
    var cv = document.createElement('canvas');
    cv.width = 256;
    cv.height = H;
    var ctx = cv.getContext('2d');
    var img = ctx.createImageData(256, H);
    img.data.set(rgba.subarray(56 * 256 * 4, 224 * 256 * 4));
    ctx.putImageData(img, 0, 0);
    var pid = newPid();
    pics[pid] = { src: cv.toDataURL('image/png'), w: 256, h: H,
                  levels: L.mipmaps({ w: 256, h: H, data: img.data }) };
    var sp = sprInit();
    var old = logoBg();
    var other = !old && !!sp.bg;
    var n = sp.groups.length;
    sp.groups = sp.groups.filter(function (g) { return !g.fromLogo; });
    var linked = sp.groups.length !== n;
    sp.sel = Math.max(0, Math.min(sp.sel, sp.groups.length - 1));
    var bg = old ? clone(old) : { kind: 'pic', name: 'Logo picture below the frame', rep: { w: 256, h: 256 },
                                  place: { x: 0, y: 0, scale: 1, smooth: false }, first: 56, dx: 0, dy: 0,
                                  dither: clone(lg.dither) };
    bg.pid = pid;
    bg.logoKey = logoKey(lg);
    sp.bg = bg;
    view.scroll = { x: 0, y: 0 };
    sprChanged(true);
    notes([{ text: old ? 'The background is made of the logo overflow again.' :
      'Logo overflow made into the background' + (linked ? ', instead of the linked sprites' : '') +
      (other ? ', replacing the background image' : '') + '. It stands still: its movement is under Background.' }]);
  }
  function openPicture(file) {
    var fr = new FileReader();
    fr.onload = function () {
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth, h = img.naturalHeight;
        var exact = w === 256 && h === 56;
        // a picture no bigger than the screen goes on as it is (a screen
        // made in another program), a bigger one is made to fit the frame
        var fits = w <= 256 && h <= 224;
        var old = state.logo;
        state.logo = {
          levels: pictureLevels(img), src: fr.result, tiles: null,
          palette: old ? old.palette : null, rgba: null,
          dither: old && !old.blank ? old.dither : { dither: 'none', amount: 1 },
          place: { x: 0, y: 0, scale: 1, smooth: !fits }
        };
        var hint = state.logoHint;
        var again = hint && hint.w === state.logo.levels[0].w && hint.h === state.logo.levels[0].h;
        if (again) {
          state.logo.place = clone(hint.place);
          state.logo.dither = clone(hint.dither || state.logo.dither);
        } else {
          fitPlace(fits ? '1:1' : 'fit');
        }
        // the paint drips belong to the built-in logo: a new one goes without
        // them (the Sprites part brings them back)
        var dropped = !state.spr && baseLayout().builtin;
        if (dropped) {
          sprInit().groups = [];
          makeSprites();
        }
        placeRgba();
        makeLogo();
        refreshSprites();
        refreshLogo();
        update();
        if (dropped) {
          notes([{ text: 'Default paint drips removed. Reset sprites to restore them.' }]);
        }
        $('logo-info').textContent += again ? '. Placed and dithered as when the skin was saved.' :
          exact ? '' : '. The picture is ' + w + ' \u00d7 ' + h + ' pixels: ' + (!fits ?
          'it was made to fit the frame. Drag it or change its size.' : h > 56 ?
          'it is at 100%, from the top of the screen.' : 'it is at 100%.');
      };
      img.onerror = function () {
        $('logo-info').textContent = file.name + ' can\'t be opened as a picture.';
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  }
  function setupPlacement() {
    var cv = $('logo-canvas');
    var dragging = null;
    function at(e) {
      var r = cv.getBoundingClientRect();
      return { x: (e.clientX - r.left) * cv.width / r.width, y: (e.clientY - r.top) * cv.height / r.height };
    }
    cv.addEventListener('pointerdown', function (e) {
      if (!state.logo || !state.logo.levels) {
        return;
      }
      try { cv.setPointerCapture(e.pointerId); } catch (err) { /* not a real pointer */ }
      var p = at(e);
      dragging = { x: p.x, y: p.y, px: state.logo.place.x, py: state.logo.place.y };
    });
    cv.addEventListener('pointermove', function (e) {
      if (!dragging) {
        return;
      }
      var p = at(e);
      state.logo.place.x = Math.round(dragging.px + p.x - dragging.x);
      state.logo.place.y = Math.round(dragging.py + p.y - dragging.y);
      placeChanged(false);
    });
    function up() {
      if (dragging) {
        dragging = null;
        placeChanged(true);
      }
    }
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    $('logo-zoom').addEventListener('input', function () {
      var lg = state.logo;
      var s = Math.pow(2, +$('logo-zoom').value / 100);
      // around the middle of the frame
      lg.place.x = Math.round(128 - (128 - lg.place.x) * s / lg.place.scale);
      lg.place.y = Math.round(28 - (28 - lg.place.y) * s / lg.place.scale);
      lg.place.scale = s;
      placeChanged(false);
    });
    $('logo-fit').addEventListener('click', function () { fitPlace('fit'); placeChanged(true); });
    $('logo-fill').addEventListener('click', function () { fitPlace('fill'); placeChanged(true); });
    $('logo-1to1').addEventListener('click', function () { fitPlace('1:1'); placeChanged(true); });
    $('logo-smooth').addEventListener('change', function () {
      state.logo.place.smooth = $('logo-smooth').checked;
      placeChanged(true);
    });
    L.DITHERS.forEach(function (d) {
      $('logo-dither').appendChild(el('option', { value: d[0] }, d[1]));
    });
    function dithered() {
      if (hasLogoSprites()) {
        makeSprites();          // (as the logo, unless they have their own)
      }
      makeLogo();
      refreshLogo();
      if (hasLogoSprites()) {
        refreshSprites();
      }
      update();
    }
    $('logo-dither').addEventListener('change', function () {
      state.logo.dither.dither = $('logo-dither').value;
      dithered();
    });
    $('logo-amount').addEventListener('input', function () {
      state.logo.dither.amount = +$('logo-amount').value / 100;
      $('logo-amount-val').textContent = $('logo-amount').value + '%';
      logoLater(function () {
        if (state.logo) {
          dithered();
        }
      }, 60);
    });
  }

  // ---------------------------------------------------------------------
  // sprites and the scrolling background (spritelib.js)
  //
  // state.spr: null while the opened skin's sprites and background stay as
  // they are, else { groups, bg, sel }:
  //   groups, front first: { kind: 'kept', name, idx (sprites of the opened
  //     skin), dx, dy, prio (null: as they are) } or { kind: 'pic', name,
  //     pid, place: { x, y, scale, smooth }, prio, clip (no sprites above
  //     this line) }, or with fromLogo instead of pid and place: the logo's
  //     picture where the logo has it, below the frame (clip 56)
  //   bg: null (none), { kind: 'kept', first, dx, dy } or { kind: 'pic',
  //     name, pid, rep: { w, h }, place, first, dx, dy }
  //   sel: the selected group
  // The pictures are in pics, by pid ({ src, levels, w, h }), so state.spr
  // is plain data that undo steps and the browser storage copy as JSON.
  // sprOut is what the groups make (makeSprites).

  var S = SpriteLib;
  var pics = {};
  var sprOut = null;
  var sprCache = null;          // the opened skin's sprites: { base, lay, groups, builtin }
  var convMemo = null;          // the last conversion of pictures: { key, res }
  var SPR_PRIO = { 3: 'in front of the text', 1: 'behind the text', 0: 'behind the text and the logo' };

  function baseLayout() {
    var base = baseMachine();
    if (!sprCache || sprCache.base !== base) {
      var lay = S.read(base);
      sprCache = { base: base, lay: lay, groups: S.groups(lay.sprites), builtin: sameSprites(lay, builtinLayout()) };
    }
    return sprCache;
  }
  var builtinLay = null;
  function builtinLayout() {
    builtinLay = builtinLay || S.read(builtin);
    return builtinLay;
  }
  // the same sprites with the same tiles (the built-in paint drips?)
  function sameSprites(a, b) {
    if (a.sprites.length !== b.sprites.length || !a.sprites.length) {
      return false;
    }
    var ua = S.usedTiles({ sprites: a.sprites, bg: null, tiles: a.tiles, pages: a.pages });
    for (var i = 0; i < a.sprites.length; i++) {
      var p = a.sprites[i], q = b.sprites[i];
      if (p.x !== q.x || p.y !== q.y || p.big !== q.big || p.tile !== q.tile || p.attr !== q.attr) {
        return false;
      }
    }
    for (var d = 0; d < ua.length; d++) {
      if (ua[d] && !same(a.tiles.subarray(32 * d, 32 * d + 32), b.tiles.subarray(32 * d, 32 * d + 32))) {
        return false;
      }
    }
    return true;
  }
  function newPid() {
    return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  // state.spr from the opened skin's sprites and background
  function sprInit() {
    if (state.spr) {
      return state.spr;
    }
    var bg = baseLayout().lay.bg;
    state.spr = { groups: initGroups(), bg: bg ? { kind: 'kept', first: bg.first, dx: bg.dx, dy: bg.dy } : null, sel: 0 };
    return state.spr;
  }
  // the groups of the opened skin's sprites (with the names and groups of
  // its editor settings, if they still fit)
  function initGroups() {
    var b = baseLayout();
    var groups;
    var hint = state.sprHint;
    var n = b.lay.sprites.length;
    if (hint && hint.reduce(function (s, g) { return s + g.n; }, 0) === n && hint.every(function (g) { return g.n > 0; })) {
      var at = 0;
      groups = hint.map(function (g) {
        var idx = [];
        for (var i = 0; i < g.n; i++) {
          idx.push(at++);
        }
        return { kind: 'kept', name: g.name, idx: idx };
      });
    } else if (b.builtin) {
      groups = [{ kind: 'kept', name: 'Paint drips (built-in)', idx: b.lay.sprites.map(function (s, i) { return i; }) }];
    } else {
      groups = b.groups.map(function (g, i) { return { kind: 'kept', name: 'Sprites ' + (i + 1), idx: g.slice() }; });
    }
    groups.forEach(function (g) {
      g.dx = 0;
      g.dy = 0;
      g.prio = null;
    });
    return groups;
  }

  // the picture of a group and its place: { levels, place, id }, or null
  // while there is none (not loaded yet; the logo's: no new logo)
  var levelIds = typeof WeakMap === 'function' ? new WeakMap() : null, nextLevelId = 1;
  function picOf(g) {
    var levels = g.fromLogo ? state.logo && state.logo.levels : pics[g.pid] && pics[g.pid].levels;
    if (!levels) {
      return null;
    }
    return { levels: levels, place: g.fromLogo ? state.logo.place : g.place, id: levelId(levels) || g.pid };
  }
  // a number for a picture (its levels), the same while it is the same
  function levelId(levels) {
    if (!levelIds) {
      return 0;
    }
    if (!levelIds.has(levels)) {
      levelIds.set(levels, nextLevelId++);
    }
    return levelIds.get(levels);
  }
  // the dithering modes in a select, with "As the logo" first for the
  // sprites of the logo's picture
  function ditherOptions(sel, withLogo) {
    var n = L.DITHERS.length + (withLogo ? 1 : 0);
    if (sel.options.length === n) {
      return;
    }
    sel.innerHTML = '';
    if (withLogo) {
      sel.appendChild(el('option', { value: 'logo' }, 'As the logo'));
    }
    L.DITHERS.forEach(function (d) { sel.appendChild(el('option', { value: d[0] }, d[1])); });
  }
  // how a group's picture is dithered (the logo's picture: as the logo,
  // unless it has its own)
  var NO_DITHER = { dither: 'none', amount: 1 };
  function picDither(g) {
    return g.fromLogo && !g.dither ? (state.logo ? state.logo.dither : NO_DITHER) : g.dither || NO_DITHER;
  }
  function hasLogoSprites() {
    return !!state.spr && state.spr.groups.some(function (g) { return g.fromLogo; });
  }
  // the picture of a group at its place: rgba of the screen (256 x 224)
  var rgbaMemo = {};
  function picRgba(g) {
    var p = picOf(g);
    var slot = g.fromLogo ? 'logo' : g.pid;
    var k = p.id + json(p.place) + (g.clip || 0);
    if (rgbaMemo[slot] && rgbaMemo[slot].k === k) {
      return rgbaMemo[slot].rgba;
    }
    var rgba = L.resample(p.levels, p.place, 256, 224);
    if (g.clip) {
      rgba.fill(0, 0, Math.min(224, g.clip) * 256 * 4);
    }
    rgbaMemo[slot] = { k: k, rgba: rgba };
    return rgba;
  }
  // one repeat of the background picture (rep.w x rep.h). A picture that
  // fits into the repeat goes on at the other edge where it goes over one
  // (the map repeats it, so that is where it shows); a bigger one is cut.
  function bgTile(bg) {
    var p = pics[bg.pid], w = bg.rep.w, h = bg.rep.h;
    if (p.w * bg.place.scale > w || p.h * bg.place.scale > h) {
      return L.resample(p.levels, bg.place, w, h);
    }
    var x = ((Math.round(bg.place.x) % w) + w) % w, y = ((Math.round(bg.place.y) % h) + h) % h;
    var big = L.resample(p.levels, { x: x, y: y, scale: bg.place.scale, smooth: bg.place.smooth }, 2 * w, 2 * h);
    var out = new Uint8ClampedArray(w * h * 4);
    for (var ty = 0; ty < h; ty++) {
      for (var tx = 0; tx < w; tx++) {
        for (var k = 0; k < 4; k++) {
          var q = ((ty + (k >> 1) * h) * 2 * w + tx + (k & 1) * w) * 4;
          if (big[q + 3]) {
            var o = (ty * w + tx) * 4;
            out[o] = big[q];
            out[o + 1] = big[q + 1];
            out[o + 2] = big[q + 2];
            out[o + 3] = big[q + 3];
            break;
          }
        }
      }
    }
    return out;
  }
  // the whole map (256 x 256) of the background picture
  function bgRgba(bg) {
    var t = bgTile(bg), w = bg.rep.w, h = bg.rep.h;
    var out = new Uint8Array(256 * 256 * 4);
    for (var y = 0; y < 256; y++) {
      for (var x = 0; x < 256; x++) {
        var s = ((y % h) * w + (x % w)) * 4, d = (y * 256 + x) * 4;
        out[d] = t[s];
        out[d + 1] = t[s + 1];
        out[d + 2] = t[s + 2];
        out[d + 3] = t[s + 3];
      }
    }
    return out;
  }
  // the map rows a background can show: all while it moves up or down,
  // else the ones from its first line down to the bottom of the screen (the
  // menu starts it at the top of the map)
  function bgRows(bg) {
    var rows = [];
    for (var r = 0; r < 8; r++) {
      rows.push(!!bg.dy || bg.first + 32 * r < 224);
    }
    return rows;
  }
  function picReady(pid) {
    return !!(pid && pics[pid] && pics[pid].levels);
  }

  // the sprites and the background the groups make, with their tiles and
  // colors: sprOut = { lay, groupOf (the group of each sprite), colors (the
  // CGRAM entries set), built (the chunks), changed (from the opened skin),
  // load (per line), notes }
  function makeSprites() {
    var base = baseMachine();
    if (sprOut && sprOut.colors.length && state.cgram) {
      sprOut.colors.forEach(function (e) { state.cgram[e.index] = base.cgram[e.index]; });
    }
    sprOut = null;
    var sp = state.spr;
    if (!sp) {
      return;
    }
    var cg = ensureCgram();
    var b = baseLayout();
    var MAXT = S.consts.MAX_TILES;
    // what stays of the opened skin: sprites (moved), the background's map,
    // their tiles
    var kept = { sprites: [], bg: null, tiles: b.lay.tiles, pages: b.lay.pages };
    sp.groups.forEach(function (g) {
      if (g.kind === 'kept') {
        g.idx.forEach(function (i) { kept.sprites.push(b.lay.sprites[i]); });
      }
    });
    if (sp.bg && sp.bg.kind === 'kept' && b.lay.bg) {
      kept.bg = b.lay.bg;
    }
    var usedKept = S.usedTiles(kept);
    var lay = { sprites: [], bg: null, tiles: new Uint8Array(MAXT * 32), pages: new Uint8Array(224) };
    for (var d = 0; d < MAXT; d++) {
      if (usedKept[d]) {
        lay.tiles.set(b.lay.tiles.subarray(32 * d, 32 * d + 32), 32 * d);
      }
    }
    // colors that stay: text and buttons, the logo unless it is made again,
    // the sprites and background that stay
    var fixed = new Uint8Array(256).fill(1);
    L.logoColors(0).forEach(function (i) { fixed[i] = 0; });
    if (!state.logo) {
      S.logoColors(base, fixed);
    }
    S.colorsUsed(kept, fixed);
    // the pictures
    var picList = [], picGroup = [];
    sp.groups.forEach(function (g, gi) {
      if (g.kind === 'pic' && picOf(g)) {
        picList.push({ rgba: picRgba(g), prio: g.prio, dither: picDither(g) });
        picGroup.push(gi);
      }
    });
    var bgPic = sp.bg && sp.bg.kind === 'pic' && picReady(sp.bg.pid) ? sp.bg : null;
    var hasBg = !!(bgPic || kept.bg);
    var max = hasBg ? S.consts.MAX_SPRITES - S.consts.SBG_SPRITES : S.consts.MAX_SPRITES;
    var key = json(sp.groups.filter(function (g) { return g.kind === 'pic' && picOf(g); }).map(function (g) {
      var p = picOf(g);
      return [p.id, p.place, g.prio, g.clip || 0, picDither(g)];
    })) + json(bgPic ? [bgPic.pid, bgPic.rep, bgPic.place, bgPic.dither, bgRows(bgPic)] : null) + Array.prototype.join.call(fixed, '') +
      Array.prototype.join.call(usedKept, '') + (max - kept.sprites.length);
    var res;
    if (convMemo && convMemo.key === key) {
      res = convMemo.res;
    } else {
      res = S.convert({ pics: picList, bg: bgPic ? { rgba: bgRgba(bgPic), prio: 0, dither: bgPic.dither, rows: bgRows(bgPic) } : null,
                        cgram: cg, fixed: fixed,
                        used: usedKept, maxSprites: Math.max(0, max - kept.sprites.length),
                        sharedOnly: !!(kept.bg && kept.bg.pages.some(function (v) { return v & 3; })),
                        linePages: !hasBg, keptLines: keptLines(kept) });
      convMemo = { key: key, res: res };
    }
    res.tiles.forEach(function (t) { lay.tiles.set(t.bytes, 32 * t.d); });
    res.colors.forEach(function (e) { cg[e.index] = e.color; });
    var byPic = picList.map(function () { return []; });
    res.sprites.forEach(function (s) { byPic[s.pic].push(s); });
    var groupOf = [];
    sp.groups.forEach(function (g, gi) {
      var list;
      if (g.kind === 'kept') {
        list = g.idx.map(function (i) {
          var s = b.lay.sprites[i];
          return { x: Math.max(-256, Math.min(255, s.x + g.dx)), y: (s.y + g.dy) & 0xff, big: s.big, tile: s.tile,
                   attr: g.prio === null ? s.attr : (s.attr & ~0x30) | (g.prio << 4) };
        });
      } else {
        var k = picGroup.indexOf(gi);
        list = k >= 0 ? byPic[k] : [];
      }
      list.forEach(function (s) {
        lay.sprites.push({ x: s.x, y: s.y, big: s.big, tile: s.tile, attr: s.attr });
        groupOf.push(gi);
      });
    });
    var keptCut = Math.max(0, lay.sprites.length - max);       // (a background was added)
    if (keptCut) {
      lay.sprites.length = max;
      groupOf.length = max;
    }
    if (sp.bg && sp.bg.kind === 'kept' && kept.bg) {
      lay.bg = { first: sp.bg.first, dx: sp.bg.dx, dy: sp.bg.dy, pages: kept.bg.pages.slice(), map: kept.bg.map.slice() };
    } else if (bgPic && res.map) {
      lay.bg = { first: sp.bg.first, dx: sp.bg.dx, dy: sp.bg.dy, pages: res.pages.slice(), map: res.map };
    }
    // OAMT's own pages (a background sets the pages itself): the ones the
    // new sprites need, else the opened skin's while its sprites stay
    if (!lay.bg && res.linePages) {
      lay.pages.set(res.linePages);
    } else if (!lay.bg && kept.sprites.length) {
      lay.pages.set(b.lay.pages);
    }
    var built = S.build(lay), orig = S.build(b.lay);
    var changed = !same(built.oamt, orig.oamt) || (built.scrl ? !same(built.scrl, orig.scrl) : !!orig.scrl);
    sprOut = { lay: lay, groupOf: groupOf, colors: res.colors, built: built, changed: changed,
               load: S.lineLoad(lay), keptCut: keptCut, res: res };
  }

  // the page each line must keep for the sprites that stay and have tiles
  // on a page (256-511); -1 where any page will do
  function keptLines(kept) {
    var out = new Array(224).fill(-1);
    kept.sprites.forEach(function (s) {
      var n = s.big ? 32 : 16;
      if (s.tile < 256) {
        return;                 // tiles 64-255: the same on every page
      }
      for (var y = 0; y < n; y++) {
        var l = (s.y + y) & 0xff;
        if (l < 224) {
          out[l] = kept.pages[l] & 3;
        }
      }
    });
    return out;
  }
  // the CGRAM entries the sprites and the background use now
  function spriteColors() {
    return S.colorsUsed(sprOut ? sprOut.lay : baseLayout().lay);
  }
  // the layout as the skin has it now
  function curLayout() {
    return sprOut ? sprOut.lay : baseLayout().lay;
  }

  // after a change of state.spr: make the sprites, then the logo (which
  // takes the colors the sprites leave), then show it
  var logoMoved = false;
  function sprChanged(now) {
    sprLater(function () {
      if (logoMoved && state.logo && state.logo.levels) {
        placeRgba();
        drawPlacement();
      }
      logoMoved = false;
      makeSprites();
      if (state.logo) {
        makeLogo();
        refreshLogoInfo();
      }
      refreshSprites();
      update();
    }, now ? 0 : 30);
  }
  var sprTimer = null, sprWork = null;
  function sprLater(fn, ms) {
    clearTimeout(sprTimer);
    sprWork = fn;
    sprTimer = setTimeout(sprNow, ms);
  }
  function sprNow() {
    clearTimeout(sprTimer);
    var fn = sprWork;
    sprWork = null;
    if (fn) {
      fn();
    }
  }

  // a picture file: kept at most 1024 pixels on the long side (as PNG), so
  // that the browser storage can keep it; done(pid, name) or done(null)
  function loadPicture(file, done) {
    var fr = new FileReader();
    fr.onload = function () {
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth, h = img.naturalHeight;
        var f = Math.min(1, 1024 / Math.max(w, h));
        var src = fr.result;
        var cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(w * f));
        cv.height = Math.max(1, Math.round(h * f));
        var ctx = cv.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, cv.width, cv.height);
        if (f < 1 || src.length > MAX_SOURCE) {
          src = cv.toDataURL('image/png');
        }
        var pid = newPid();
        pics[pid] = { src: src, w: cv.width, h: cv.height,
                      levels: L.mipmaps({ w: cv.width, h: cv.height, data: ctx.getImageData(0, 0, cv.width, cv.height).data }) };
        done(pid, file.name);
      };
      img.onerror = function () { done(null, file.name); };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  }
  // a kept picture (from the browser storage) decoded again
  function reloadPicture(pid, src) {
    if (pics[pid]) {
      return;
    }
    pics[pid] = { src: src, w: 0, h: 0, levels: null };
    var img = new Image();
    img.onload = function () {
      var cv = document.createElement('canvas');
      cv.width = img.naturalWidth;
      cv.height = img.naturalHeight;
      var ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      pics[pid].w = cv.width;
      pics[pid].h = cv.height;
      pics[pid].levels = L.mipmaps({ w: cv.width, h: cv.height, data: ctx.getImageData(0, 0, cv.width, cv.height).data });
      convMemo = null;
      if (usesPid(state.spr, pid)) {
        sprChanged(true);
      }
    };
    img.src = src;
  }
  // the pictures of state.spr for the browser storage (pid: src)
  function usesPid(sp, pid) {
    return !!sp && (sp.groups.some(function (g) { return g.pid === pid; }) || !!(sp.bg && sp.bg.pid === pid));
  }

  // ---- the list of sprite pictures

  function groupSprites(gi) {
    if (!state.spr) {
      // untouched: the groups sprInit would make, as the opened skin has them
      var b = baseLayout(), g = initGroups()[gi];
      return g ? g.idx.map(function (i) { return b.lay.sprites[i]; }) : [];
    }
    if (!sprOut) {
      return [];
    }
    var out = [];
    sprOut.groupOf.forEach(function (g, i) {
      if (g === gi) {
        out.push(sprOut.lay.sprites[i]);
      }
    });
    return out;
  }
  function groupBox(list) {
    var bx = null;
    list.forEach(function (s) {
      var b = S.box(s);
      bx = bx ? { x0: Math.min(bx.x0, b.x0), y0: Math.min(bx.y0, b.y0), x1: Math.max(bx.x1, b.x1), y1: Math.max(bx.y1, b.y1) } : b;
    });
    return bx;
  }
  function drawThumb(cv, list) {
    var ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    var bx = groupBox(list);
    if (!bx) {
      return;
    }
    var w = bx.x1 - bx.x0, h = bx.y1 - bx.y0;
    var rgba = new Uint8ClampedArray(w * h * 4);
    S.draw(curLayout(), list, state.cgram || cur.m.cgram, rgba, w, h, bx.x0, bx.y0, 0);   // (the sprites' colors are in state.cgram)
    var tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    tmp.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
    var f = Math.min(cv.width / (2 * w), cv.height / h);       // sprite pixels are two screen pixels wide
    ctx.imageSmoothingEnabled = f < 1;
    ctx.drawImage(tmp, (cv.width - 2 * w * f) / 2, (cv.height - h * f) / 2, 2 * w * f, h * f);
  }
  function refreshSprites() {
    var sp = state.spr;
    // (untouched: the opened skin's sprites as sprInit will group them, none
    // selected; a click on one takes them over)
    var groups = sp ? sp.groups : initGroups();
    var list = $('spr-list');
    list.innerHTML = '';
    groups.forEach(function (g, gi) {
      var li = el('li', { class: 'spr-item' + (sp && gi === sp.sel ? ' sel' : ''), tabindex: '0' });
      var cv = el('canvas', { class: 'spr-thumb', width: '64', height: '32' });
      li.appendChild(cv);
      var n = groupSprites(gi).length;
      var name = el('span', { class: 'spr-name' }, g.name);
      li.appendChild(name);
      li.appendChild(el('span', { class: 'c5', title: 'sprites' }, g.kind === 'pic' && !g.fromLogo && !picReady(g.pid) ? '…' : String(n)));
      function btn(label, title, fn, off) {
        var bt = el('button', { type: 'button', class: 'icon', title: title, 'aria-label': title }, label);
        bt.disabled = !!off;
        bt.addEventListener('click', function (e) {
          e.stopPropagation();
          fn();
        });
        li.appendChild(bt);
      }
      btn('↑', 'Further to the front', function () { moveGroup(gi, -1); }, gi === 0);
      btn('↓', 'Further to the back', function () { moveGroup(gi, 1); }, gi === groups.length - 1);
      btn('✕', 'Remove', function () { removeGroup(gi); });
      li.addEventListener('click', function () { selectGroup(gi); });
      li.addEventListener('keydown', function (e) {
        if (e.key === 'Delete') {
          removeGroup(gi);
        }
      });
      list.appendChild(li);
    });
    if (!groups.length) {
      list.appendChild(el('li', { class: 'spr-empty' }, 'No sprites.'));
    }
    drawThumbs();
    refreshSprSel();
    drawLines();
    sprInfo();
    logoBelow();
    $('spr-revert').disabled = !sp || !sprGroupsChanged();
    refreshBg();
  }
  // the pictures in the list
  function drawThumbs() {
    var cvs = $('spr-list').querySelectorAll('canvas.spr-thumb');
    for (var i = 0; i < cvs.length; i++) {
      drawThumb(cvs[i], groupSprites(i));
    }
  }
  function sprGroupsChanged() {
    var sp = state.spr;
    if (!sp) {
      return false;
    }
    var b = baseLayout();
    var n = 0;
    var plain = sp.groups.every(function (g) {
      if (g.kind !== 'kept' || g.dx || g.dy || g.prio !== null) {
        return false;
      }
      return g.idx.every(function (i) { return i === n++; });
    });
    return !(plain && n === b.lay.sprites.length);
  }
  function selGroup() {
    var sp = state.spr;
    return sp && sp.groups[sp.sel] ? sp.groups[sp.sel] : null;
  }
  function refreshSprSel() {
    var g = selGroup();
    $('spr-sel').hidden = !g;
    if (!g) {
      return;
    }
    var list = groupSprites(state.spr.sel);
    var bx = groupBox(list);
    var prio = g.kind === 'kept' && g.prio === null ? (list.length ? (list[0].attr >> 4) & 3 : 1) : g.prio;
    $('spr-prio').value = prio === 2 ? '1' : String(prio);
    var p = g.kind === 'pic' ? picOf(g) : null;
    $('spr-x').value = bx ? bx.x0 : p ? Math.round(p.place.x) : 0;
    $('spr-y').value = bx ? bx.y0 : p ? Math.round(p.place.y) : 0;
    $('spr-size-row').hidden = g.kind !== 'pic' || !!g.fromLogo;      // (the logo's size: see Logo)
    $('spr-dither-row').hidden = g.kind !== 'pic';
    $('spr-x').disabled = $('spr-y').disabled = false;
    if (g.kind === 'pic') {
      ditherOptions($('spr-dither'), !!g.fromLogo);
      var dt = picDither(g);
      $('spr-dither').value = g.fromLogo && !g.dither ? 'logo' : dt.dither;
      $('spr-amount').value = Math.round(dt.amount * 100);
      $('spr-amount-val').textContent = Math.round(dt.amount * 100) + '%';
      $('spr-amount').disabled = dt.dither === 'none';
    }
    if (g.kind === 'pic' && !g.fromLogo) {
      $('spr-zoom').value = Math.round(Math.log(g.place.scale) / Math.LN2 * 100);
      $('spr-zoom-val').textContent = Math.round(g.place.scale * 1000) / 10 + '%';
      $('spr-smooth').checked = !!g.place.smooth;
    }
  }
  function selectGroup(gi) {
    if (!state.spr) {
      sprInit();
      makeSprites();
    }
    state.spr.sel = gi;
    refreshSprites();
    draw();
  }
  function moveGroup(gi, d) {
    var sp = sprInit();
    var g = sp.groups.splice(gi, 1)[0];
    sp.groups.splice(gi + d, 0, g);
    sp.sel = gi + d;
    sprChanged(true);
  }
  function removeGroup(gi) {
    var sp = sprInit();
    sp.groups.splice(gi, 1);
    sp.sel = Math.min(sp.sel, sp.groups.length - 1);
    sprChanged(true);
  }
  // move the selected group by (dx, dy) sprite pixels (the logo's picture
  // moves with the logo)
  function shiftGroup(g, dx, dy) {
    if (g.kind === 'kept') {
      g.dx += dx;
      g.dy += dy;
    } else if (g.fromLogo) {
      if (state.logo && state.logo.levels) {
        state.logo.place.x += dx;
        state.logo.place.y += dy;
        logoMoved = true;
      }
    } else {
      g.place.x += dx;
      g.place.y += dy;
    }
  }

  // sprite tiles per line: what the PPU draws (34 at most; the background
  // counted at its worst), red where sprites lose tiles
  function drawLines() {
    var cv = $('spr-lines');
    var ctx = cv.getContext('2d');
    var W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    var load = sprOut ? sprOut.load : S.lineLoad(baseLayout().lay);
    var f = H / 40;
    for (var y = 0; y < load.length; y++) {
      var l = load[y];
      var hb = l.bgTiles * f, hs = l.tiles * f;
      ctx.fillStyle = '#707070';
      ctx.fillRect(y, H - hb, 1, hb);
      ctx.fillStyle = l.lost || l.dropped ? '#e0402a' : '#4f8fd8';
      ctx.fillRect(y, H - hb - hs, 1, hs);
    }
    ctx.fillStyle = '#e0402a';
    ctx.fillRect(0, Math.round(H - 34 * f), W, 1);
  }
  function lineRanges(load, pred) {
    var out = [], start = -1;
    for (var y = 0; y <= load.length; y++) {
      if (y < load.length && pred(load[y])) {
        if (start < 0) {
          start = y;
        }
      } else if (start >= 0) {
        out.push(start === y - 1 ? String(start) : start + '-' + (y - 1));
        start = -1;
      }
    }
    return out;
  }
  function sprInfo() {
    var lay = curLayout();
    var hasBg = !!lay.bg;
    var max = hasBg ? S.consts.MAX_SPRITES - S.consts.SBG_SPRITES : S.consts.MAX_SPRITES;
    var used = S.usedTiles(lay);
    var t = 0, beyond = false;
    for (var i = 0; i < S.consts.MAX_TILES; i++) {
      if (used[i]) {
        t++;
        beyond = beyond || i >= S.consts.PAGE0_TILES;
      }
    }
    var load = sprOut ? sprOut.load : S.lineLoad(lay);
    var lost = lineRanges(load, function (l) { return l.lost || l.dropped; });
    var free = 0, sc = spriteColors(), fixedLogo = state.logo ? null : S.logoColors(baseMachine());
    for (i = 192; i < 256; i++) {
      if ((i & 15) && !sc[i] && !(fixedLogo && fixedLogo[i])) {
        free++;
      }
    }
    var items = [
      { label: 'Sprites', text: lay.sprites.length + ' of ' + max + (hasBg ? ' (with a background)' : ''),
        warn: !!(sprOut && sprOut.res && sprOut.res.cutSprites) },
      { label: 'Sprite tiles', text: t + ' of ' + (beyond ? S.consts.MAX_TILES + ' (sprite pages 0-2)' : S.consts.PAGE0_TILES) +
        (hasBg ? ', with the background\'s' : ''),
        warn: !!(sprOut && sprOut.res && sprOut.res.droppedSprites) },
      { label: 'Free colors in sprite palettes 4-7', text: String(free) }
    ];
    if (!hasBg) {
      var lp = {};
      for (i = 0; i < 224; i++) {
        lp[lay.pages[i] & 3] = true;
      }
      if (lp[1] || lp[2]) {
        items.push({ label: 'Sprite pages', text: Object.keys(lp).sort().join(', ') + ' (by lines)' });
      }
    }
    if (lost.length) {
      items.push({ warn: true, text: 'Lines ' + lost.join(', ') + ': more sprite tiles than the 34 the SNES draws' +
                   (hasBg ? ' (with the background at its fullest there)' : '') + ', so sprites lose parts there.' });
    }
    if (sprOut && sprOut.keptCut) {
      items.push({ warn: true, text: 'With a background there is room for ' + max + ' sprites: the last ' + sprOut.keptCut +
                   ' are left out.' });
    }
    if (sprOut && sprOut.res) {
      var r = sprOut.res;
      if (r.noColors) {
        items.push({ warn: true, text: 'Sprite palettes 4-7 have no colors left for the pictures.' });
      }
      if (r.cutSprites) {
        items.push({ warn: true, text: r.cutSprites + ' sprites of the pictures are left out: there is room for ' + max + ' in all.' });
      }
      if (r.droppedSprites) {
        items.push({ warn: true, text: r.droppedSprites + ' sprites are left out: the sprite tiles are full.' });
      }
      if (!r.exact && r.sprites.length) {
        items.push({ text: 'Some colors were replaced with the nearest available match.' });
      }
    }
    var drips = baseLayout().builtin && (!state.spr || state.spr.groups.some(function (g) { return g.kind === 'kept'; }));
    if (drips && free < 15) {
      items.push({ text: 'Remove the default paint drips to free up more colors.' });
    }
    statList($('spr-info'), items);
  }
  // a list of items ({ label, text, warn }) in a ul
  function statList(ul, items) {
    ul.innerHTML = '';
    items.forEach(function (it) {
      var li = el('li', { class: it.warn ? 'warn' : '' });
      if (it.label) {
        li.appendChild(el('b', {}, it.label + ': '));
      }
      li.appendChild(document.createTextNode(it.text));
      ul.appendChild(li);
    });
  }

  // ---- the background

  function speedText(v, pos, neg) {
    if (!v) {
      return 'Stopped';
    }
    var px = Math.abs(v) / 256;
    return (v > 0 ? pos : neg) + ' · ' + Math.round(px * 60.0988 * 10) / 10 + ' px/s (NTSC)';
  }
  // the speed (1/256 pixels per frame) in the number box: pixels per frame
  function speedNum(v) {
    return String(Math.round(v / 256 * 10000) / 10000);
  }
  function refreshBg() {
    var sp = state.spr;
    var lay = curLayout();
    var bg = sp ? sp.bg : (baseLayout().lay.bg ? { kind: 'kept', first: lay.bg.first, dx: lay.bg.dx, dy: lay.bg.dy } : null);
    $('bg-remove').disabled = !bg;
    $('bg-pic').hidden = !(bg && bg.kind === 'pic');
    $('bg-motion').hidden = !bg;
    $('bg-revert').disabled = !sp || bgSame();
    var st = !bg ? 'No background image.' : bg.kind === 'kept' ? 'Original background.' :
      'From ' + bg.name + (picReady(bg.pid) ? '' : ' (loading)') + '.';
    $('bg-state').textContent = st;
    if (bg) {
      $('bg-dx').value = bg.dx;
      $('bg-dx-num').value = speedNum(bg.dx);
      $('bg-dx-val').textContent = speedText(bg.dx, 'To the right', 'To the left');
      $('bg-dx-still').disabled = !bg.dx;
      $('bg-dy').value = bg.dy;
      $('bg-dy-num').value = speedNum(bg.dy);
      $('bg-dy-val').textContent = speedText(bg.dy, 'Up', 'Down');
      $('bg-dy-still').disabled = !bg.dy;
      $('bg-first').value = bg.first;
      $('bg-logo').checked = bg.first === 0;
    }
    if (bg && bg.kind === 'pic') {
      var bd = bg.dither || NO_DITHER;
      $('bg-dither').value = bd.dither;
      $('bg-amount').value = Math.round(bd.amount * 100);
      $('bg-amount-val').textContent = Math.round(bd.amount * 100) + '%';
      $('bg-amount').disabled = bd.dither === 'none';
      $('bg-rw').value = String(bg.rep.w);
      $('bg-rh').value = String(bg.rep.h);
      $('bg-zoom').value = Math.round(Math.log(bg.place.scale) / Math.LN2 * 100);
      $('bg-zoom-val').textContent = Math.round(bg.place.scale * 1000) / 10 + '%';
      $('bg-smooth').checked = !!bg.place.smooth;
      drawBgCanvas();
    }
    bgInfo(bg, lay);
  }
  function bgSame() {
    var b = baseLayout().lay.bg, bg = state.spr.bg;
    if (!b) {
      return !bg;
    }
    return !!bg && bg.kind === 'kept' && bg.first === b.first && bg.dx === b.dx && bg.dy === b.dy;
  }
  function bgInfo(bg, lay) {
    var items = [];
    var res = bg && bg.kind === 'pic' && sprOut ? sprOut.res : null;
    if (bg && lay.bg) {
      var n = 0, diff = {};
      lay.bg.map.forEach(function (e) {
        if (e) {
          n++;
          diff[e & 0x1ff] = 1;
        }
      });
      var dropped = res ? res.dropped.length : 0;
      var showing = 8 * (8 - (res ? res.hidden.length : 0));
      items.push({ label: 'Blocks with pixels', text: (n + dropped) + ' of ' + showing + (showing < 64 ? ' that can be on the screen' : '') });
      items.push({ label: 'Different blocks', text: res ? res.blocks + (res.blocks > res.blocksPlaced ?
                   ', room for ' + res.blocksPlaced : '') : String(Object.keys(diff).length), warn: dropped > 0 });
      var pg = {};
      lay.bg.pages.forEach(function (v, r) {
        if (lay.bg.map.slice(8 * r, 8 * r + 8).some(Boolean)) {
          pg[v & 3] = true;
        }
      });
      if (Object.keys(pg).length > 1 || pg[1] || pg[2]) {
        items.push({ label: 'Sprite pages', text: Object.keys(pg).sort().join(', ') });
      }
      if (res && res.hidden.length) {
        items.push({ label: 'Rows never on the screen', text: res.hidden.length + ' of 8, they need no tiles (dimmed in the picture)' });
      }
      if (dropped) {
        items.push({ warn: true, text: dropped + ' blocks are left out (marked in the picture): the sprite tiles are full. ' +
                     'A smaller repeat, or a picture with more transparent or repeating parts, needs fewer different blocks.' });
      }
      var load = sprOut ? sprOut.load : S.lineLoad(lay);
      var lost = lineRanges(load, function (l) { return l.lost || l.dropped; });
      if (lost.length) {
        items.push({ warn: true, text: 'Lines ' + lost.join(', ') + ': more sprite tiles than the SNES draws, with the sprites there (see Sprites).' });
      }
      if (res && !res.exact) {
        items.push({ text: 'The picture has more colors than the free ones: it is shown with the nearest.' });
      }
    }
    statList($('bg-info'), items);
  }
  // the background picture repeated over the map, the first repeat framed
  function drawBgCanvas() {
    var bg = state.spr && state.spr.bg;
    if (!bg || bg.kind !== 'pic' || !picReady(bg.pid)) {
      return;
    }
    var cv = $('bg-canvas');
    var ctx = cv.getContext('2d');
    var t = bgTile(bg), w = bg.rep.w, h = bg.rep.h;
    var img = ctx.createImageData(256, 256);
    for (var y = 0; y < 256; y++) {
      for (var x = 0; x < 256; x++) {
        var s = ((y % h) * w + (x % w)) * 4, o = (y * 256 + x) * 4;
        var a = t[s + 3] / 255, c = ((x >> 3) + (y >> 3)) & 1 ? 0x3a : 0x2a;
        var dim = x < w && y < h ? 1 : 0.6;
        img.data[o] = (t[s] * a + c * (1 - a)) * dim;
        img.data[o + 1] = (t[s + 1] * a + c * (1 - a)) * dim;
        img.data[o + 2] = (t[s + 2] * a + (c + 10) * (1 - a)) * dim;
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    // blocks left out (no room for their tiles): dark, crossed out
    var res = sprOut && sprOut.res;
    if (res && res.hidden.length) {
      // map rows that never show
      ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
      res.hidden.forEach(function (r) { ctx.fillRect(0, 32 * r, 256, 32); });
    }
    if (res && res.dropped.length) {
      ctx.save();
      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.strokeStyle = '#e0402a';
      res.dropped.forEach(function (b) {
        var bx = 32 * (b & 7), by = 32 * (b >> 3);
        ctx.fillRect(bx, by, 32, 32);
        ctx.beginPath();
        ctx.moveTo(bx + 4.5, by + 4.5);
        ctx.lineTo(bx + 27.5, by + 27.5);
        ctx.moveTo(bx + 27.5, by + 4.5);
        ctx.lineTo(bx + 4.5, by + 27.5);
        ctx.stroke();
      });
      ctx.restore();
    }
    ctx.strokeStyle = '#ffcc00';
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
  }
  function bgFit(bg, mode) {
    var p = pics[bg.pid], W = bg.rep.w, H = bg.rep.h;
    var s = mode === 'fill' ? Math.max(W / p.w, H / p.h) : mode === 'fit' ? Math.min(W / p.w, H / p.h) : 1;
    bg.place.scale = s;
    bg.place.x = Math.round((W - p.w * s) / 2);
    bg.place.y = Math.round((H - p.h * s) / 2);
  }
  function pow2(v) {
    var best = 32;
    [32, 64, 128, 256].forEach(function (r) {
      if (Math.abs(Math.log(v / r)) < Math.abs(Math.log(v / best))) {
        best = r;
      }
    });
    return best;
  }
  function openBgPicture(file) {
    loadPicture(file, function (pid, name) {
      if (!pid) {
        $('bg-state').textContent = name + ' can\'t be opened as a picture.';
        return;
      }
      flush();
      var sp = sprInit();
      var p = pics[pid];
      var old = sp.bg;
      var exact = [32, 64, 128, 256].indexOf(p.w) >= 0 && [32, 64, 128, 256].indexOf(p.h) >= 0;
      var bg = { kind: 'pic', name: name, pid: pid, rep: { w: pow2(p.w), h: pow2(p.h) },
                 place: { x: 0, y: 0, scale: 1, smooth: !exact },
                 first: old ? old.first : 56, dx: old ? old.dx : 64, dy: old ? old.dy : 0 };
      var hint = state.bgHint;
      if (hint && hint.w === p.w && hint.h === p.h && hint.rep && hint.place) {
        bg.rep = clone(hint.rep);
        bg.place = clone(hint.place);
      } else if (!exact) {
        bgFit(bg, 'fill');
      }
      sp.bg = bg;
      view.scroll = { x: 0, y: 0 };
      sprChanged(true);
    });
  }

  // ---- clicking and dragging in the preview: the logo, the sprites and the
  // background open their part of the editor, and their pictures move

  function spritesShown() {
    return $('spr-list').offsetParent !== null;
  }
  // the group of the front sprite at screen pixel (x, y), or -1
  function groupAt(x, y) {
    if (!state.spr || !sprOut) {
      var b = baseLayout();
      for (var i = 0; i < b.lay.sprites.length; i++) {
        var bb = S.box(b.lay.sprites[i]);
        if (x >= bb.x0 && x < bb.x1 && y >= bb.y0 && y < bb.y1) {
          return -2;            // a sprite of the opened skin, not grouped yet
        }
      }
      return -1;
    }
    var spr = sprOut.lay.sprites;
    for (var k = 0; k < spr.length; k++) {
      var bx = S.box(spr[k]);
      if (x >= bx.x0 && x < bx.x1 && y >= bx.y0 && y < bx.y1) {
        return sprOut.groupOf[k];
      }
    }
    return -1;
  }
  function setupSpriteDrag() {
    var cv = $('preview');
    var drag = null;
    function at(e) {
      var r = cv.getBoundingClientRect();
      return { x: Math.floor((e.clientX - r.left) * 256 / r.width), y: Math.floor((e.clientY - r.top) * 224 / r.height) };
    }
    function dropping() {
      return ColorPicker.isOpen() || cv.classList.contains('cp-dropping');
    }
    cv.addEventListener('pointerdown', function (e) {
      if (dropping() || e.button) {
        return;
      }
      var p = at(e);
      var hit = assetAt(p.x, p.y);
      if (!hit) {
        return;
      }
      showPart(hit.tab);
      if (hit.kind !== 'spr') {
        // the logo's picture (and its sprites below the frame with it), or
        // the background's picture
        if (hit.drag) {
          flush();
          e.preventDefault();
          try { cv.setPointerCapture(e.pointerId); } catch (err) { /* not a real pointer */ }
          drag = { x: p.x, y: p.y };
          drag[hit.kind] = true;
        }
        return;
      }
      var gi = hit.gi;
      flush();
      if (gi === -2) {
        sprInit();
        makeSprites();
        gi = groupAt(p.x, p.y);
        if (gi < 0) {
          return;
        }
      }
      e.preventDefault();
      try { cv.setPointerCapture(e.pointerId); } catch (err) { /* not a real pointer */ }
      state.spr.sel = gi;
      drag = { x: p.x, y: p.y, g: state.spr.groups[gi] };
      refreshSprites();
      draw();
    });
    cv.addEventListener('pointermove', function (e) {
      var p = at(e);
      if (!drag) {
        var hit = dropping() ? null : assetAt(p.x, p.y);
        cv.style.cursor = !hit ? '' : hit.drag ? 'move' : 'pointer';
        return;
      }
      var dx = p.x - drag.x, dy = p.y - drag.y;
      if (drag.bg) {
        var bg = state.spr && state.spr.bg;
        if ((dx || dy) && bg && bg.kind === 'pic') {
          bg.place.x += dx;
          bg.place.y += dy;
          drag.x = p.x;
          drag.y = p.y;
          sprChanged(false);
        }
        return;
      }
      if (drag.logo) {
        if ((dx || dy) && state.logo && state.logo.levels) {
          state.logo.place.x += dx;
          state.logo.place.y += dy;
          drag.x = p.x;
          drag.y = p.y;
          placeChanged(false, 40);
        }
        return;
      }
      if (dx || dy) {
        shiftGroup(drag.g, dx, dy);
        drag.x = p.x;
        drag.y = p.y;
        sprChanged(false);
      }
    });
    function up() {
      if (drag) {
        var logo = drag.logo;
        drag = null;
        if (logo) {
          placeChanged(true);
        } else {
          sprChanged(true);     // (sprites and the background)
        }
      }
    }
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
  }
  // (x, y) is on the logo's new picture as it is placed
  function logoAt(x, y) {
    var lg = state.logo;
    if (!lg || !lg.levels) {
      return false;
    }
    var w = lg.levels[0].w * lg.place.scale, h = lg.levels[0].h * lg.place.scale;
    return x >= lg.place.x && x < lg.place.x + w && y >= lg.place.y && y < Math.min(lg.place.y + h, 224);
  }
  // the background's picture, if it is a new one
  function bgPicture() {
    var bg = state.spr && state.spr.bg;
    return bg && bg.kind === 'pic' && picReady(bg.pid) ? bg : null;
  }
  // a block of the background is at (x, y) where the preview shows it now
  // (see SkinLib.sbgFrame: map x = x + scroll x, map y = y - first line +
  // scroll y)
  function bgBlockAt(b, x, y) {
    if (y < b.first) {
      return false;
    }
    var mx = (x + (view.scroll.x >> 8)) & 255, my = (y - b.first + (view.scroll.y >> 8)) & 255;
    return !!b.map[(my >> 5) * 8 + (mx >> 5)];
  }
  // the part of the editor that shows: 'spr', 'logo', 'bg' or ''
  function shownPart() {
    return spritesShown() ? 'spr' : $('pane-logo').offsetParent !== null ? 'logo' :
      $('pane-bg').offsetParent !== null ? 'bg' : '';
  }
  // open a part of the editor (its tab; app.js switches)
  function showPart(tab) {
    var t = opt(tab);
    if (t && t.getAttribute('aria-selected') !== 'true') {
      t.click();
    }
  }
  // the logo has a pixel at screen pixel (x, y) (0 is transparent: what is
  // behind the logo shows there). LOGO: 8bpp tiles, 32 a row, from VRAM
  // word 0; each tile 4 words a line (planes 0+1 .. 6+7), 8 lines apart.
  function logoPixelAt(x, y) {
    if (y >= 56) {
      return false;
    }
    var v = cur.m.vram, w = ((y >> 3) * 32 + (x >> 3)) * 32 + (y & 7);
    return !!((v[w] | v[w + 8] | v[w + 16] | v[w + 24]) & (0x101 << (7 - (x & 7))));
  }
  // what a click at screen pixel (x, y) takes: { tab, kind ('spr', 'logo',
  // 'bg'), gi (the sprites' group), drag (it can be moved) }, or null. What
  // is in front counts, whichever part shows: a sprite (none above the
  // background's first line: SkinLib.objmaskTable), a pixel of the logo, a
  // block of the background. Where none of these is, the part that shows
  // takes its own: a sprite hidden above the background, the logo's picture
  // where it goes on below the frame, the background's picture below its
  // first line. Then the rest of the logo's area. On the Logo part, the
  // sprites made of the logo's picture count as the logo (they move with it).
  function assetAt(x, y) {
    var shown = shownPart();
    var top = cur.m.sbg ? cur.m.sbg[0] : 0;
    var gi = groupAt(x, y);
    var onLogo = logoAt(x, y);
    var b = curLayout().bg, pic = bgPicture();
    var spr = { tab: 'tab-sprites', kind: 'spr', gi: gi, drag: true };
    var bg = { tab: 'tab-bg', kind: 'bg', drag: !!pic };
    function logo(drag) {
      return { tab: 'tab-logo', kind: 'logo', drag: drag };
    }
    if (gi !== -1 && y >= top) {
      if (shown === 'logo' && gi >= 0 && state.spr.groups[gi].fromLogo) {
        return logo(!!(state.logo && state.logo.levels));
      }
      return spr;
    }
    if (logoPixelAt(x, y)) {
      return logo(onLogo);
    }
    if (b && bgBlockAt(b, x, y)) {
      return bg;
    }
    if (shown === 'spr' && gi !== -1) {
      return spr;
    }
    if (shown === 'logo' && onLogo) {
      return logo(true);
    }
    if (shown === 'bg' && pic && y >= b.first) {
      return bg;
    }
    return y < 56 ? logo(onLogo) : null;
  }
  // the selected group framed in the preview
  function drawSelection(ctx) {
    if (!state.spr || !sprOut || !spritesShown() || view.compare) {
      return;
    }
    var bx = groupBox(groupSprites(state.spr.sel));
    if (!bx) {
      return;
    }
    ctx.save();
    ctx.strokeStyle = '#ffcc00';
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(2 * bx.x0 + 0.5, bx.y0 + 0.5, 2 * (bx.x1 - bx.x0) - 1, bx.y1 - bx.y0 - 1);
    ctx.restore();
  }

  function setupSprites() {
    $('spr-add').addEventListener('click', function () { $('spr-file').click(); });
    $('spr-file').addEventListener('change', function () {
      var f = $('spr-file').files[0];
      $('spr-file').value = '';
      if (!f) {
        return;
      }
      loadPicture(f, function (pid, name) {
        if (!pid) {
          $('spr-info').textContent = name + ' can\'t be opened as a picture.';
          return;
        }
        flush();
        var sp = sprInit();
        var p = pics[pid];
        // at 100%, or smaller if it doesn't fit the text area; in the middle
        var s = Math.min(1, 256 / p.w, 168 / p.h);
        var g = { kind: 'pic', name: name, pid: pid, prio: 1, clip: 0,
                  place: { x: Math.round((256 - p.w * s) / 2), y: Math.round(56 + (168 - p.h * s) / 2), scale: s, smooth: s !== 1 } };
        sp.groups.unshift(g);
        sp.sel = 0;
        sprChanged(true);
      });
    });
    $('spr-prio').addEventListener('change', function () {
      var g = selGroup();
      if (g) {
        g.prio = +$('spr-prio').value;
        sprChanged(true);
      }
    });
    function pos() {
      var g = selGroup();
      if (!g) {
        return;
      }
      var bx = groupBox(groupSprites(state.spr.sel));
      var x = Math.round(+$('spr-x').value), y = Math.round(+$('spr-y').value);
      if (isNaN(x) || isNaN(y)) {
        return;
      }
      shiftGroup(g, x - (bx ? bx.x0 : 0), y - (bx ? bx.y0 : 0));
      sprChanged(true);
    }
    $('spr-x').addEventListener('change', pos);
    $('spr-y').addEventListener('change', pos);
    $('spr-zoom').addEventListener('input', function () {
      var g = selGroup();
      if (!g || g.kind !== 'pic' || g.fromLogo) {
        return;
      }
      var p = pics[g.pid];
      var s = Math.pow(2, +$('spr-zoom').value / 100);
      // around the middle of the picture
      var cx = g.place.x + p.w * g.place.scale / 2, cy = g.place.y + p.h * g.place.scale / 2;
      g.place.scale = s;
      g.place.x = Math.round(cx - p.w * s / 2);
      g.place.y = Math.round(cy - p.h * s / 2);
      $('spr-zoom-val').textContent = Math.round(s * 1000) / 10 + '%';
      sprChanged(false);
    });
    $('spr-1to1').addEventListener('click', function () {
      var g = selGroup();
      if (g && g.kind === 'pic' && !g.fromLogo) {
        var p = pics[g.pid];
        var cx = g.place.x + p.w * g.place.scale / 2, cy = g.place.y + p.h * g.place.scale / 2;
        g.place.scale = 1;
        g.place.x = Math.round(cx - p.w / 2);
        g.place.y = Math.round(cy - p.h / 2);
        sprChanged(true);
      }
    });
    $('spr-smooth').addEventListener('change', function () {
      var g = selGroup();
      if (g && g.kind === 'pic' && !g.fromLogo) {
        g.place.smooth = $('spr-smooth').checked;
        sprChanged(true);
      }
    });
    $('spr-revert').addEventListener('click', function () {
      var sp = state.spr;
      if (!sp) {
        return;
      }
      var bg = sp.bg;
      state.spr = null;
      sprInit();
      state.spr.bg = bg;
      if (bgSame()) {
        state.spr = null;
      }
      sprChanged(true);
    });
    $('logo-tospr').addEventListener('click', function () {
      var lg = state.logo;
      if (!lg || !lg.levels) {
        return;
      }
      var sp = sprInit();
      var at = -1;
      sp.groups.forEach(function (g, i) {
        if (g.fromLogo) {
          at = i;
        }
      });
      if (at < 0) {
        sp.groups.unshift({ kind: 'pic', name: 'Logo picture below the frame', fromLogo: true, prio: 0, clip: 56 });
        at = 0;
      }
      sp.sel = at;
      var wasBg = !!logoBg();
      if (wasBg) {
        sp.bg = null;           // (the same pixels twice)
      }
      sprChanged(true);
      notes([{ text: 'Logo overflow added as linked sprites' + (wasBg ? ', instead of the background' : '') + '.' }]);
    });
    $('logo-tobg').addEventListener('click', logoToBg);

    // background
    $('bg-open').addEventListener('click', function () { $('bg-file').click(); });
    $('bg-file').addEventListener('change', function () {
      var f = $('bg-file').files[0];
      $('bg-file').value = '';
      if (f) {
        openBgPicture(f);
      }
    });
    $('bg-remove').addEventListener('click', function () {
      sprInit().bg = null;
      sprChanged(true);
    });
    $('bg-revert').addEventListener('click', function () {
      var sp = sprInit();
      var b = baseLayout().lay.bg;
      sp.bg = b ? { kind: 'kept', first: b.first, dx: b.dx, dy: b.dy } : null;
      if (!sprGroupsChanged()) {
        state.spr = null;
      }
      sprChanged(true);
    });
    function bgSet(fn, now) {
      var sp = sprInit();
      if (sp.bg) {
        fn(sp.bg);
        sprChanged(now);
      }
    }
    $('bg-dx').addEventListener('input', function () {
      bgSet(function (bg) { bg.dx = +$('bg-dx').value; }, false);
    });
    $('bg-dy').addEventListener('input', function () {
      bgSet(function (bg) { bg.dy = +$('bg-dy').value; }, false);
    });
    function speedBox(id, axis) {
      $(id + '-num').addEventListener('change', function () {
        var v = Math.round(parseFloat($(id + '-num').value) * 256);
        if (!isNaN(v)) {
          v = Math.max(-0x7fff, Math.min(0x7fff, v));
          bgSet(function (bg) { bg[axis] = v; }, true);
        }
      });
      $(id + '-still').addEventListener('click', function () {
        bgSet(function (bg) { bg[axis] = 0; }, true);
      });
    }
    speedBox('bg-dx', 'dx');
    speedBox('bg-dy', 'dy');
    ditherOptions($('bg-dither'), false);
    $('bg-dither').addEventListener('change', function () {
      bgSet(function (bg) { bg.dither = { dither: $('bg-dither').value, amount: (bg.dither || NO_DITHER).amount }; }, true);
    });
    $('bg-amount').addEventListener('input', function () {
      $('bg-amount-val').textContent = $('bg-amount').value + '%';
      bgSet(function (bg) { bg.dither = { dither: (bg.dither || NO_DITHER).dither, amount: +$('bg-amount').value / 100 }; }, false);
    });
    $('spr-dither').addEventListener('change', function () {
      var g = selGroup();
      if (g && g.kind === 'pic') {
        var v = $('spr-dither').value;
        if (v === 'logo') {
          delete g.dither;      // as the logo again
        } else {
          g.dither = { dither: v, amount: picDither(g).amount };
        }
        sprChanged(true);
      }
    });
    $('spr-amount').addEventListener('input', function () {
      var g = selGroup();
      if (g && g.kind === 'pic') {
        $('spr-amount-val').textContent = $('spr-amount').value + '%';
        g.dither = { dither: picDither(g).dither, amount: +$('spr-amount').value / 100 };
        sprChanged(false);
      }
    });
    $('bg-first').addEventListener('change', function () {
      var v = Math.max(0, Math.min(127, Math.round(+$('bg-first').value) || 0));
      bgSet(function (bg) { bg.first = v; }, true);
    });
    $('bg-logo').addEventListener('change', function () {
      var on = $('bg-logo').checked;
      bgSet(function (bg) { bg.first = on ? 0 : 56; }, true);
    });
    function rep() {
      bgSet(function (bg) {
        bg.rep = { w: +$('bg-rw').value, h: +$('bg-rh').value };
      }, true);
    }
    $('bg-rw').addEventListener('change', rep);
    $('bg-rh').addEventListener('change', rep);
    $('bg-zoom').addEventListener('input', function () {
      bgSet(function (bg) {
        var p = pics[bg.pid], s = Math.pow(2, +$('bg-zoom').value / 100);
        var cx = bg.place.x + p.w * bg.place.scale / 2, cy = bg.place.y + p.h * bg.place.scale / 2;
        bg.place.scale = s;
        bg.place.x = Math.round(cx - p.w * s / 2);
        bg.place.y = Math.round(cy - p.h * s / 2);
      }, false);
    });
    $('bg-fit').addEventListener('click', function () { bgSet(function (bg) { bgFit(bg, 'fit'); }, true); });
    $('bg-fill').addEventListener('click', function () { bgSet(function (bg) { bgFit(bg, 'fill'); }, true); });
    $('bg-1to1').addEventListener('click', function () { bgSet(function (bg) { bgFit(bg, '1:1'); }, true); });
    $('bg-smooth').addEventListener('change', function () {
      bgSet(function (bg) { bg.place.smooth = $('bg-smooth').checked; }, true);
    });
    // drag the picture in its repeat
    var cv = $('bg-canvas'), drag = null;
    function at(e) {
      var r = cv.getBoundingClientRect();
      return { x: (e.clientX - r.left) * 256 / r.width, y: (e.clientY - r.top) * 256 / r.height };
    }
    cv.addEventListener('pointerdown', function (e) {
      var bg = state.spr && state.spr.bg;
      if (!bg || bg.kind !== 'pic') {
        return;
      }
      try { cv.setPointerCapture(e.pointerId); } catch (err) { /* not a real pointer */ }
      var p = at(e);
      drag = { x: p.x, y: p.y, px: bg.place.x, py: bg.place.y };
    });
    cv.addEventListener('pointermove', function (e) {
      if (!drag) {
        return;
      }
      var p = at(e);
      bgSet(function (bg) {
        bg.place.x = Math.round(drag.px + p.x - drag.x);
        bg.place.y = Math.round(drag.py + p.y - drag.y);
      }, false);
    });
    function up() {
      if (drag) {
        drag = null;
        sprChanged(true);
      }
    }
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    setupSpriteDrag();
  }

  // ---------------------------------------------------------------------
  // the palette: all 256 colors of the skin as it is now, 16 per row

  function drawPalette() {
    var cv = $('pal-canvas');
    var ctx = cv.getContext('2d');
    var n = cv.width / 16;
    for (var i = 0; i < 256; i++) {
      ctx.fillStyle = css(cur.m.cgram[i]);
      ctx.fillRect((i & 15) * n, (i >> 4) * n, n, n);
    }
    ctx.strokeStyle = 'rgba(128, 128, 128, 0.5)';     // the halves: background and sprite palettes
    ctx.beginPath();
    ctx.moveTo(0, 8 * n + 0.5);
    ctx.lineTo(cv.width, 8 * n + 0.5);
    ctx.stroke();
    if (palHover >= 0) {
      ctx.strokeStyle = '#ffcc00';
      ctx.strokeRect((palHover & 15) * n + 0.5, (palHover >> 4) * n + 0.5, n - 1, n - 1);
    }
  }
  // what a color is for
  function paletteUse(i) {
    var k = i & 3;
    var shade = ['', 'fill', 'outline', 'shade'];
    if (i === 0) {
      return 'the background color (the gradient sets it line by line)';
    }
    if ((i >= 36 && i <= 47) || (i >= 52 && i <= 63) || (i >= 65 && i <= 79)) {
      return 'the buttons';
    }
    if (i < 32 && k) {
      return 'text palette ' + (i >> 2) + ', ' + shade[k] + (i >= 4 ? ' (also color ' + (16 * (i >> 2) + k) + ')' : '');
    }
    if (i < 128 && (i & 15) >= 1 && (i & 15) <= 3) {
      return 'text palette ' + (i >> 4) + ', ' + shade[i & 15] + ' (also color ' + (4 * (i >> 4) + (i & 15)) + ')';
    }
    if (S.logoColors(cur.m)[i]) {
      return 'the logo';
    }
    if (i >= 128 && S.colorsUsed(curLayout())[i]) {
      return 'sprite palette ' + ((i - 128) >> 4) + (i >= 192 ? ' (the bar lights it up)' : '') + ': sprites';
    }
    if (i >= 128 && !(i & 15)) {
      return 'sprite palette ' + ((i - 128) >> 4) + ': transparent';
    }
    return 'not used';
  }
  var palHover = -1;
  function setupPalette() {
    var cv = $('pal-canvas');
    function entry(e) {
      var r = cv.getBoundingClientRect();
      var x = Math.floor((e.clientX - r.left) * 16 / r.width), y = Math.floor((e.clientY - r.top) * 16 / r.height);
      return x >= 0 && x < 16 && y >= 0 && y < 16 ? y * 16 + x : -1;
    }
    cv.addEventListener('pointermove', function (e) {
      var i = entry(e);
      if (i === palHover) {
        return;
      }
      palHover = i;
      drawPalette();
      if (i < 0) {
        return;
      }
      var c = cur.m.cgram[i];
      $('pal-info').textContent = 'Color ' + i + ' ($' + (i < 16 ? '0' : '') + i.toString(16).toUpperCase() + '): ' +
        ColorPicker.hex(c) + ' (' + (c & 31) + ', ' + ((c >> 5) & 31) + ', ' + (c >> 10) + ') – ' + paletteUse(i) + '.';
    });
    cv.addEventListener('pointerleave', function () {
      palHover = -1;
      drawPalette();
    });
  }

  // ---------------------------------------------------------------------
  // opening a skin

  // a new document from a skin file (handle: the file to save it to, where
  // the page can write files), or from a project file (handle: that file);
  // false if it is neither
  function openBytes(bytes, name, handle) {
    var pj = projectOf(bytes, name);
    if (pj) {
      if (pj.project) {
        return openProject(pj.project, name, handle);
      }
      notes([{ warn: true, text: name + ' can\'t be opened: ' + pj.why + '.' }]);
      return false;
    }
    var p = L.parse(bytes);
    if (!p.chunks.length) {
      return openOld(bytes, name, false);
    }
    commit();                   // the work before is a step to come back to
    var settings = L.readEdit(p.chunks);
    reset(name, p.chunks.filter(function (c) { return c.id !== L.EDIT_ID; }).map(function (c) {
      return { id: c.id, version: c.version, payload: new Uint8Array(c.payload) };
    }));
    state.doc.handle = handle || null;
    var report = L.apply(L.machine(), bytes);
    var n = [{ text: 'Opened ' + name + ': ' + p.chunks.length + ' chunks' + (settings ? ', with the editor\'s settings.' : '.') }];
    if (settings) {
      useSettings(settings, n);
    }
    report.forEach(function (c) {
      if (!c.applied && c.id !== L.EDIT_ID) {
        n.push({ warn: true, text: 'The menu skips the ' + c.id + ' chunk at offset ' + c.offset +
                 ' (unknown kind or version, or not the right size). It stays in the file as it is.' });
      }
    });
    if (p.end < bytes.length) {
      n.push({ warn: true, text: (bytes.length - p.end) + ' bytes after the last chunk are left out.' });
    }
    notes(n);
    refreshAll();
    evaluate();                         // (with what refreshAll worked out)
    state.doc.saved = cur.bytes;        // as the editor writes it
    commit();
    return true;
  }

  // an old menu ROM (64 KB: v0.1.7d to v1.12.x, stock or themed) or a theme
  // file of ludufre's fork (.thm), converted into a skin as the menu does
  // when one is chosen as a skin (skinconv.js, the same as the firmware's
  // src/skinconv.c), and opened as a new skin file
  function openOld(bytes, name, font) {
    var C = window.SkinConv;
    var conv = [], skin = null, what = '', menu = false, why = '';
    if (C && bytes.length === 65536) {
      menu = true;
      var v = C.detect(bytes);
      if (!v) {
        why = 'a menu ROM of a version the editor doesn\'t know';
      } else {
        try {
          skin = C.convert(bytes, v, conv, { font: font });
          what = 'an old menu ROM (' + String(v.name || '').trim() + ')';
        } catch (e) {
          why = 'a menu ROM whose assets are not where its version has them (' + e.message + ')';
        }
      }
    } else if (C && bytes.length >= 8 && String.fromCharCode.apply(null, bytes.subarray(0, 8)) === 'FXTHEME1') {
      skin = C.convertTheme(bytes, conv);
      what = 'a theme file';
      why = skin ? '' : 'a theme file with nothing the menu can use, or a damaged one';
    }
    if (!skin) {
      notes([{ warn: true, text: name + ' can\'t be opened: ' + (why ? 'it is ' + why + '.' :
               'it is neither a skin file (it doesn\'t start with a chunk, "SNS") nor a project (.skinproj), an old menu ROM (64 KB) or a theme (.thm).') }]);
      return false;
    }
    if (!openBytes(skin, name.replace(/\.[^.]*$/, '') + '.skin', null)) {
      return false;
    }
    state.doc.saved = null;             // not a skin file yet: save it as one
    var n = [{ text: 'Converted ' + name + ', ' + what + ', into a skin, as the menu does when it is chosen as a skin. ' +
               'Save it to keep it as a skin file.' }];
    conv.forEach(function (t) { n.push({ text: t }); });
    if (menu) {
      n.push(font ? { text: 'With the theme\'s font, for plain ASCII, the window frames, the ellipsis and the bullet; all other characters come from the built-in font.',
                      action: { label: 'Leave the font out', fn: function () { openOld(bytes, name, false); } } }
                  : { text: 'The theme\'s font is left out, so the menu keeps its built-in one: many themes made with the old theme editor have a damaged font.',
                      action: { label: 'Use the theme\'s font', fn: function () { openOld(bytes, name, true); } } });
    }
    notes(n);
    update();
    return true;
  }

  // the file name for saving
  function fileName() {
    var name = $('file-name').value.replace(/^.*[\/\\]/, '').trim() || 'my.skin';
    return /\.skin$/i.test(name) ? name : name + '.skin';
  }
  function download() {
    evaluate();
    var url = URL.createObjectURL(new Blob([cur.bytes], { type: 'application/octet-stream' }));
    var a = el('a', { href: url, download: fileName() });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  // the settings of an opened skin's EDIT chunk, each only where it makes
  // what the file has (a skin changed elsewhere afterwards keeps what it
  // shows): the gradient stops if they make the GRAD chunk byte for byte,
  // Auto only for palettes whose colors follow the fill with the stored
  // contrast, the logo's placement for when its picture is opened again
  function useSettings(d, n) {
    var base = baseMachine();
    if (Array.isArray(d.grad) && d.grad.length && d.grad.every(validStop)) {
      if (same(L.gradFromStops(d.grad), base.grad)) {
        state.grad = clone(d.grad);
      } else {
        n.push({ text: 'The gradient was changed after the editor saved its settings: its stops are read from the gradient.' });
      }
    }
    var t = d.text;
    if (t && typeof t.contrast === 'number' && t.contrast >= 0 && t.contrast <= 1 && typeof t.toward === 'number') {
      state.textMix = { contrast: t.contrast, toward: t.toward & 0x7fff };
      if (Array.isArray(t.auto)) {
        var cg = base.cgram;
        state.textAuto = [];
        for (var p = 0; p < 8; p++) {
          var e1 = p === 0 ? 1 : 16 * p + 1;
          var sh = L.textShades(cg[e1], state.textMix.toward, state.textMix.contrast);
          state.textAuto[p] = !!t.auto[p] && p !== 4 && sh.outline === cg[e1 + 1] && sh.shade === cg[e1 + 2];
        }
      }
    }
    if (d.logo && d.logo.place && typeof d.logo.w === 'number') {
      state.logoHint = d.logo;
    }
    if (Array.isArray(d.sprites) && d.sprites.every(function (g) { return g && typeof g.n === 'number' && typeof g.name === 'string'; })) {
      state.sprHint = d.sprites;
    }
    if (d.bg && d.bg.rep && d.bg.place && typeof d.bg.w === 'number') {
      state.bgHint = d.bg;
    }
  }
  function validStop(s) {
    return s && typeof s.line === 'number' && s.line >= 0 && s.line < 224 && typeof s.color === 'number' &&
      (!s.curve || L.CURVES[s.curve]);
  }

  function refreshAll() {
    makeSprites();
    if (state.logo && state.spr) {
      makeLogo();
    }
    evaluate();
    if (!state.textAuto) {
      state.textAuto = [];
      for (var p = 0; p < 8; p++) {
        var sh = L.textShades(textColor(p, 1), state.textMix.toward, state.textMix.contrast);
        state.textAuto[p] = p !== 4 && sh.outline === textColor(p, 2) && sh.shade === textColor(p, 3);
      }
    }
    refreshText();
    refreshGradSel();
    refreshBar();
    refreshLogo();
    refreshSprites();
    update();
  }

  // ---------------------------------------------------------------------

  function init() {
    SkinScreens.forEach(function (s, i) {
      $('screen').appendChild(el('option', { value: i }, s.label));
    });
    $('screen').addEventListener('change', function () {
      view.screen = +$('screen').value;
      update();
    });
    $('active-bar').addEventListener('change', function () {
      view.active = $('active-bar').checked;
      update();
    });
    $('sbg-play').addEventListener('click', function () {
      view.play = !view.play;
      playButton();
      startAnimation();
    });
    var cmp = $('compare');
    function compareOn(e) { e.preventDefault(); view.compare = true; update(); }
    function compareOff() { if (view.compare) { view.compare = false; update(); } }
    cmp.addEventListener('mousedown', compareOn);
    cmp.addEventListener('touchstart', compareOn);
    ['mouseup', 'mouseleave', 'touchend', 'touchcancel'].forEach(function (t) { cmp.addEventListener(t, compareOff); });
    ColorPicker.setEyedropperSource($('preview'));
    if (window.ResizeObserver) {
      // the strip is as high as the preview, line for line
      new ResizeObserver(function () { update(); }).observe($('preview'));
    }

    $('new').addEventListener('click', function () {
      commit();
      reset();
      notes([]);
      refreshAll();
      state.doc.saved = cur.bytes;
      commit();
    });
    if (opt('open')) {
      opt('open').addEventListener('click', function () { $('open-file').click(); });
    }
    $('open-file').addEventListener('change', function () {
      var f = $('open-file').files[0];
      if (!f) {
        return;
      }
      var fr = new FileReader();
      fr.onload = function () { openBytes(new Uint8Array(fr.result), f.name); };
      fr.readAsArrayBuffer(f);
      $('open-file').value = '';
    });
    $('file-name').addEventListener('change', save);
    window.addEventListener('pagehide', save);
    if (opt('download')) {
      opt('download').addEventListener('click', download);
    }

    // undo, redo (Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y; text fields keep their own)
    $('undo').addEventListener('click', undo);
    $('redo').addEventListener('click', redo);
    document.addEventListener('keydown', function (e) {
      var t = e.target;
      if (!(e.ctrlKey || e.metaKey) || e.altKey ||
          t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' && /^(text|number|search)$/.test(t.type))) {
        return;
      }
      var k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (k === 'y' || k === 'z') {
        e.preventDefault();
        redo();
      }
    });
    document.addEventListener('click', flush, true);
    document.addEventListener('change', flush, true);
    document.addEventListener('pointerdown', function () {
      flush();
      pointerDown = true;
    }, true);
    ['pointerup', 'pointercancel'].forEach(function (t) {
      window.addEventListener(t, function () { pointerDown = false; }, true);
    });

    // text colors
    $('text-contrast').addEventListener('input', function () {
      state.textMix.contrast = +$('text-contrast').value / 100;
      $('text-contrast-val').textContent = $('text-contrast').value + '%';
      remixAll();
      for (var p = 0; p < 8; p++) {
        if (state.textAuto[p] && p !== 4) {
          swatch(textSwatches[p][2], state.cgram[p === 0 ? 2 : 16 * p + 2]);
          swatch(textSwatches[p][3], state.cgram[p === 0 ? 3 : 16 * p + 3]);
        }
      }
      update();
    });
    $('text-toward').addEventListener('click', function () {
      var b = $('text-toward');
      pick(b, function () { return state.textMix.toward; }, function (c) {
        state.textMix.toward = c;
        remixAll();
      }, refreshText);
    });
    $('text-revert').addEventListener('click', function () {
      state.cgram = null;
      state.textMix = { contrast: 0.8, toward: 0 };
      state.textAuto = null;
      if (state.logo) {
        makeLogo();
      }
      refreshAll();
    });

    // gradient
    function moveAll(e, dir) { strip.moveAll(dir * (e.shiftKey ? 8 : 1)); refreshGradSel(); }
    $('grad-up').addEventListener('click', function (e) { moveAll(e, -1); });
    $('grad-down').addEventListener('click', function (e) { moveAll(e, 1); });
    $('grad-simple').addEventListener('click', function () {
      var c = gradLineColors();
      state.grad = [{ line: 56, color: c[56], curve: 'linear' }, { line: 223, color: c[223], curve: 'linear' }];
      gradSel = -1;
      strip.selected = -1;
      refreshGradSel();
      update();
    });
    $('grad-tostops').addEventListener('click', function () {
      var c = gradLineColors();
      state.grad = [0, 56, 223].map(function (l) { return { line: l, color: c[l], curve: 'linear' }; });
      refreshGradSel();
      update();
    });
    $('grad-revert').addEventListener('click', function () {
      state.grad = null;
      gradSel = -1;
      strip.selected = -1;
      refreshAll();
    });

    // selection bar
    document.getElementsByName('bar-look').forEach(function (r) {
      r.addEventListener('change', function () {
        view.barLook = r.value === 'active' ? 1 : 0;
        view.active = view.barLook === 1;
        $('active-bar').checked = view.active;
        refreshBar();
        update();
      });
    });
    $('bar-height').addEventListener('change', function () {
      setBarHeight(Math.max(1, Math.min(16, Math.round(+$('bar-height').value || 1))));
      refreshBar();
      update();
    });
    $('bar-offset').addEventListener('change', function () {
      ensureBar().offset = Math.max(-16, Math.min(16, Math.round(+$('bar-offset').value || 0)));
      refreshBar();
      update();
    });
    $('bar-color').addEventListener('click', function () {
      var b = $('bar-color');
      pick(b, function () { return selLines(barModel())[0].color; }, function (c) {
        editSel(function (l) { l.color = c; });
      }, refreshBarControls);
    });
    $('bar-op').addEventListener('change', function () {
      var v = +$('bar-op').value;
      if (v >= 0) {
        editSel(function (l) { l.cgadsub = (l.cgadsub & 0x3f) | v; });
      }
    });
    [['bar-text', 0x03], ['bar-bg', 0x20], ['bar-spr', 0x10]].forEach(function (f) {
      $(f[0]).addEventListener('change', function () {
        var on = $(f[0]).checked;
        editSel(function (l) { l.cgadsub = on ? l.cgadsub | f[1] : l.cgadsub & ~f[1]; });
      });
    });
    $('bar-all').addEventListener('click', function () {
      barSel = look(barModel()).map(function (l, i) { return i; });
      refreshBarControls();
      drawBarStrip();
    });
    $('bar-blend').addEventListener('click', function () {
      var bar = ensureBar();
      L.blendLines(look(bar), Math.min.apply(null, barSel), Math.max.apply(null, barSel));
      update();
    });
    $('bar-mirror').addEventListener('click', function () {
      L.mirrorLines(look(ensureBar()));
      refreshBarControls();
      update();
    });
    $('bar-copy').addEventListener('click', function () {
      var bar = ensureBar();
      var copy = clone(look(bar));
      if (view.barLook) {
        bar.normal = copy;
      } else {
        bar.active = copy;
      }
      update();
    });
    $('bar-revert').addEventListener('click', function () {
      state.bar = null;
      refreshAll();
    });

    // logo
    $('logo-open').addEventListener('click', function () { $('logo-file').click(); });
    $('logo-file').addEventListener('change', function () {
      var f = $('logo-file').files[0];
      if (f) {
        openPicture(f);
      }
      $('logo-file').value = '';
    });
    // no logo: a LOGO chunk without pixels (the paint drips and the sprites
    // of the logo's picture go with it)
    $('logo-remove').addEventListener('click', function () {
      logoCancel();
      var old = state.logo;
      state.logo = { blank: true, levels: null, src: null, tiles: null, palette: old ? old.palette : null,
                     rgba: new Uint8Array(256 * 56 * 4), dither: { dither: 'none', amount: 1 },
                     place: { x: 0, y: 0, scale: 1, smooth: false } };
      var dropped = !state.spr && baseLayout().builtin;
      var linked = hasLogoSprites();
      if (dropped) {
        sprInit().groups = [];
      } else if (linked) {
        state.spr.groups = state.spr.groups.filter(function (g) { return !g.fromLogo; });
        state.spr.sel = 0;
      }
      if (dropped || linked) {
        makeSprites();
      }
      makeLogo();
      refreshSprites();
      refreshLogo();
      update();
      var list = [];
      if (dropped || linked) {
        list.push({ text: dropped ? 'Default paint drips removed. Reset sprites to restore them.' :
          'The sprites of the logo picture went with it.' });
      }
      if (logoBg()) {
        list.push({ text: 'The background made of its overflow stays (see Background).' });
      }
      if (list.length) {
        notes(list);
      }
    });
    $('logo-revert').addEventListener('click', function () {
      if (state.logo) {
        var base = baseMachine();
        if (state.cgram && state.logo.palette) {
          state.logo.palette.forEach(function (e) { state.cgram[e.index] = base.cgram[e.index]; });
        }
        state.logo = null;
      }
      if (hasLogoSprites()) {
        state.spr.groups = state.spr.groups.filter(function (g) { return !g.fromLogo; });
        state.spr.sel = 0;
      }
      refreshAll();
    });
    setupPlacement();
    setupSprites();
    setupPalette();
    var sg = opt('spr-group');
    if (sg) {
      sg.addEventListener('toggle', function () { draw(); });
    }

    reset();
    if (!restore()) {
      refreshAll();
      state.doc.saved = cur.bytes;
    }
    commit();
  }

  init();

  // for the app (app/app.js): its own file handling and window title
  window.SkinEditor = {
    bytes: function () { evaluate(); return cur.bytes; },   // the skin file as it is now
    redraw: function () { if (cur) { draw(); } },          // (the sprite frame follows the shown part)
    name: fileName,
    setName: function (n) { $('file-name').value = n; save(); },
    open: openBytes,            // (bytes, name, handle): false if not a skin or project
    project: projectBytes,      // the project file as it is now
    projectName: projectName,
    projectSaved: projectSaved, // (name): the project was written to that file
    downloadProject: downloadProject,
    note: function (text, warn) { notes([{ text: text, warn: !!warn }]); },
    doc: function () { return state.doc; },
    saved: function (bytes) {   // the document was written as bytes
      state.doc.saved = bytes;
      save();
      notify();
    },
    download: download
  };
})();
