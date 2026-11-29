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
    ['linear', 'Linear'], ['flat', 'Flat (hard edge at the next stop)'], ['in', 'Ease in (quadratic)'],
    ['out', 'Ease out (quadratic)'], ['smooth', 'Smooth (S-curve)']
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
  var view = { screen: 0, active: false, compare: false, barLook: 0 };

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
      doc: newDoc(null)         // the document: see newDoc()
    };
    $('file-name').value = state.name;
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
    var dropSprites = state.logo && !state.logo.keepSprites;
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
    if (dropSprites) {
      repl.OAMT = [{ id: 'OAMT', payload: L.emptyOamt() }];
      repl.SCRL = [];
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
    ['CGEN', 'LOGO', 'GRAD', 'CRSR', 'OAMT'].forEach(function (id) {
      if (repl[id] && !placed[id]) {
        out = out.concat(repl[id]);
      }
    });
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
      d.logo = { w: lg.levels[0].w, h: lg.levels[0].h, place: lg.place, dither: lg.dither, keepSprites: lg.keepSprites };
    } else if (state.logoHint) {
      d.logo = state.logoHint;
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
      fileInfo();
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
    var img = SkinPreview.render(screen, m, { barVariant: variant });
    var pv = $('preview');
    var ctx = pv.getContext('2d');
    if (pv.clientHeight && $('grad-strip').clientHeight !== pv.clientHeight) {
      $('grad-strip').style.height = pv.clientHeight + 'px';     // line for line with the preview
    }
    var data = ctx.createImageData(img.width, img.height);
    data.data.set(img.rgba);
    ctx.putImageData(data, 0, 0);
  }

  function fileInfo() {
    var counts = {};
    L.parse(cur.bytes).chunks.forEach(function (c) { counts[c.id] = (counts[c.id] || 0) + 1; });
    var list = Object.keys(counts).map(function (k) {
      return (counts[k] > 1 ? k + ' ×' + counts[k] : k) + (k === L.EDIT_ID ? ' (editor settings)' : '');
    });
    var big = cur.bytes.length >= MAX_SIZE;
    $('file-info').textContent = cur.bytes.length + ' bytes' + (list.length ? ': ' + list.join(', ') : ' (the built-in look)') +
      (big ? ' – too large: the menu ignores skins of 64 KB or more.' : '') +
      (editDropped ? ' The editor settings are left out, as they would make the skin too large.' : '');
    $('file-info').className = big ? 'note warn' : 'note';
    $('preview-note').hidden = !cur.m.sbg;
  }

  // tell the page: the skin was drawn again (detail.changed: it differs from
  // the file as it was opened or saved)
  function notify() {
    document.dispatchEvent(new CustomEvent('skineditor:update', {
      detail: { changed: !same(cur.bytes, state.doc.saved) }
    }));
  }

  function notes(list) {
    var ul = $('file-notes');
    ul.innerHTML = '';
    list.forEach(function (n) {
      ul.appendChild(el('li', { class: n.warn ? 'warn' : '' }, n.text));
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
      var lg = state.logo;
      localStorage.setItem(STORE_KEY, JSON.stringify({
        name: $('file-name').value,
        base: state.base.map(function (c) { return { id: c.id, version: c.version, payload: b64(c.payload) }; }),
        cgram: state.cgram ? Array.from(state.cgram) : null,
        textAuto: state.textAuto,
        textMix: state.textMix,
        grad: state.grad,
        bar: state.bar,
        logoHint: state.logoHint,
        doc: { id: state.doc.id, saved: state.doc.saved ? b64(state.doc.saved) : null },
        logo: lg && lg.rgba ? { keepSprites: lg.keepSprites, place: lg.place, rgba: b64(lg.rgba), dither: lg.dither,
                     src: withPicture && lg.src && lg.src.length < MAX_SOURCE ? lg.src : null } : null
      }));
      return true;
    } catch (e) {
      return false;             // no storage (private window, blocked, full)
    }
  }
  function restore() {
    try {
      var d = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (!d || !d.base) {
        return false;
      }
      reset(d.name, d.base.map(function (c) { return { id: c.id, version: c.version, payload: unb64(c.payload) }; }));
      state.cgram = d.cgram ? new Uint16Array(d.cgram) : null;
      state.textAuto = d.textAuto || null;
      state.textMix = d.textMix || state.textMix;
      state.grad = d.grad;
      state.bar = d.bar;
      state.logoHint = d.logoHint || null;
      if (d.doc && d.doc.id) {
        state.doc.id = d.doc.id;
        state.doc.saved = d.doc.saved ? unb64(d.doc.saved) : null;
      }
      if (d.logo) {
        state.logo = { keepSprites: d.logo.keepSprites, place: d.logo.place, rgba: unb64(d.logo.rgba),
                       dither: d.logo.dither || { dither: 'none', amount: 1 },
                       src: d.logo.src, levels: null, tiles: null, palette: null };
        evaluate();
        makeLogo();
        if (d.logo.src) {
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
            }
          };
          img.src = d.logo.src;
        }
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
      logoHint: state.logoHint
    };
  }
  function json(x) { return JSON.stringify(x); }
  function sameSnapshot(a, b) {
    var la = a.logo, lb = b.logo;
    return a.doc === b.doc && a.base === b.base && a.logoHint === b.logoHint &&
      (a.cgram ? same(a.cgram, b.cgram) : !b.cgram) &&
      json(a.textAuto) === json(b.textAuto) && json(a.textMix) === json(b.textMix) &&
      json(a.grad) === json(b.grad) && json(a.bar) === json(b.bar) &&
      (!la ? !lb : !!lb && la.src === lb.src && la.levels === lb.levels && (la.levels || la.rgba === lb.rgba) &&
        la.keepSprites === lb.keepSprites && json(la.place) === json(lb.place) && json(la.dither) === json(lb.dither));
  }
  // take the state as a step if it changed
  function commit() {
    clearTimeout(settleTimer);
    settleTimer = null;
    logoNow();                  // the logo to its settings first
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
    if ((settleTimer || logoWork) && !ColorPicker.isOpen()) {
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
        var tr = el('tr', { class: p === 4 ? 'disabled' : '' });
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
            if (p === 4) {
              b.disabled = true;
              b.title = 'Palette 4 is palette 1 in the odd text columns, and its colors in the even ones are the B and Y buttons\'';
            } else {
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
                  if (p === 1) {
                    refreshPal4();
                  }
                });
              });
            }
            td.appendChild(b);
            tr.appendChild(td);
            textSwatches[p][k] = b;
          })(k);
        }
        var tdA = el('td');
        if (p !== 4) {
          var cb = el('input', { type: 'checkbox', title: 'Outline and shade follow the fill' });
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
        }
        tr.appendChild(tdA);
        tb.appendChild(tr);
      })(p);
    }
  }
  var autoBoxes = [];
  function refreshPal4() {
    // palette 4 shows palette 1's colors (as in the odd columns); cur is
    // evaluated in the next frame, so read the changed colors directly
    var cg = state.cgram || cur.m.cgram;
    for (var k = 1; k <= 3; k++) {
      swatch(textSwatches[4][k], cg[4 * 4 + k]);
    }
  }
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
      box.appendChild(el('p', { class: 'note' }, stops.length + ' stops. Select one on the strip to change it.'));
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
    if (lg.palette) {
      lg.palette.forEach(function (e) { cg[e.index] = base.cgram[e.index]; });
    }
    var pals = lg.keepSprites ? L.spritePalettes(base) : 0;
    var colors = L.logoColors(pals);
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
  function placeChanged(now) {
    drawPlacement();
    logoLater(function () {
      if (!state.logo || !state.logo.levels) {
        return;                 // gone meanwhile (reverted, new skin)
      }
      placeRgba();
      makeLogo();
      refreshLogoInfo();
      update();
    }, now ? 0 : 150);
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
    $('logo-info').textContent = lg && lg.palette
      ? 'The logo uses ' + lg.palette.length + ' colors (' + lg.free + ' are free' +
        (lg.keepSprites ? ' with the sprites kept' : '') + ').'
      : 'The logo of the opened skin (or the built-in one).';
  }
  function refreshLogo() {
    var lg = state.logo;
    $('logo-sprites').checked = lg ? lg.keepSprites : true;
    $('logo-sprites').disabled = !lg;
    $('logo-revert').disabled = !lg;
    $('logo-place').hidden = !(lg && lg.levels);
    $('logo-dither-row').hidden = !lg;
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
  function openPicture(file) {
    var fr = new FileReader();
    fr.onload = function () {
      var img = new Image();
      img.onload = function () {
        var exact = img.naturalWidth === 256 && img.naturalHeight === 56;
        var old = state.logo;
        state.logo = {
          levels: pictureLevels(img), src: fr.result, keepSprites: false, tiles: null,
          palette: old ? old.palette : null, rgba: null,
          dither: old ? old.dither : { dither: 'none', amount: 1 },
          place: { x: 0, y: 0, scale: 1, smooth: !exact }
        };
        var hint = state.logoHint;
        var again = hint && hint.w === state.logo.levels[0].w && hint.h === state.logo.levels[0].h;
        if (again) {
          state.logo.place = clone(hint.place);
          state.logo.dither = clone(hint.dither || state.logo.dither);
          state.logo.keepSprites = !!hint.keepSprites;
        } else if (!exact) {
          fitPlace('fit');
        }
        placeRgba();
        makeLogo();
        refreshLogo();
        update();
        $('logo-info').textContent += again ? ' Placed and dithered as when the skin was saved.' :
          exact ? '' : ' The picture is ' + img.naturalWidth + ' \u00d7 ' +
          img.naturalHeight + ' pixels: it was made to fit the frame. Drag it or change its size.';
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
      makeLogo();
      refreshLogo();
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
  // opening a skin

  // a new document from a skin file (handle: the file to save it to, where
  // the page can write files); false if it isn't a skin
  function openBytes(bytes, name, handle) {
    var p = L.parse(bytes);
    if (!p.chunks.length) {
      notes([{ warn: true, text: name + ' is not a skin file: it doesn\'t start with a chunk ("SNS").' }]);
      return false;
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
    state.doc.saved = cur.bytes;        // as the editor writes it
    commit();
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
  }
  function validStop(s) {
    return s && typeof s.line === 'number' && s.line >= 0 && s.line < 224 && typeof s.color === 'number' &&
      (!s.curve || L.CURVES[s.curve]);
  }

  function refreshAll() {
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
      refreshPal4();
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
    $('logo-sprites').addEventListener('change', function () {
      if (state.logo) {
        state.logo.keepSprites = $('logo-sprites').checked;
        makeLogo();
        refreshLogo();
        update();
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
      refreshAll();
    });
    setupPlacement();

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
    name: fileName,
    setName: function (n) { $('file-name').value = n; save(); },
    open: openBytes,            // (bytes, name, handle): false if not a skin
    doc: function () { return state.doc; },
    saved: function (bytes) {   // the document was written as bytes
      state.doc.saved = bytes;
      save();
      notify();
    },
    download: download
  };
})();
