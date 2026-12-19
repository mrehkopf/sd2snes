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
  var PALETTES = [               // (by what the menu prints in them; 4 isn't offered; 5: errors, to come)
    'Text', 'Folders, values', 'SPC files, labels', 'Window borders',
    'Palette 4', 'Errors (not used yet)', 'Greyed-out windows', 'Warnings, text cursor'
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
  // barLook: the bar's look shown and edited (0 normal, 1 while a value is
  // edited), one switch for the preview and the Selection part; barHover: a
  // line of the bar under the pointer; line: the screen line the budget
  // strip points at (-1: none)
  var view = { screen: 0, compare: false, barLook: 0, barHover: -1, line: -1,
               scroll: { x: 0, y: 0 },                      // the scrolling background
               play: !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) };  // (Play starts it)

  // A document is what New or Open starts: an ID (so that a page can keep
  // things that belong to it, like the app's file handle), the file it was
  // opened from or saved to (handle, if the page can write files), and the
  // skin file as it was last opened or saved (saved: for "changed since";
  // opened: as converted from an old menu or theme, which isn't saved, but
  // isn't work to put aside either). It is shared by every undo step of that
  // document, so saving it once counts for all of them.
  function newDoc(handle) {
    return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), handle: handle || null, saved: null, opened: null };
  }

  function reset(name, chunks) {
    manualShades = {};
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
      logoPic: null,            // the opened logo as a picture, see deriveLogo()
      logoHint: null,           // the logo settings an opened skin was saved with
      spr: null,                // changed sprites and background, see sprInit()
      sprHint: null,            // the sprite groups an opened skin was saved with
      bgHint: null,             // the background settings it was saved with
      doc: newDoc(null)         // the document: see newDoc()
    };
    sprOut = null;
    $('file-name').value = state.name;
    view.scroll = { x: 0, y: 0 };       // where the menu starts the background
    barSel = BAR_ALL.slice();
    gradSel = -1;
    strip.selected = -1;
    logoCancel();
    lossPrev = null;
    setNotice(null);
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
    if (lg && lg.levels && !lg.derived) {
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
      var d = state.doc;
      if (d.projPending && !picsLoading() && !(state.logo && state.logo.src && !state.logo.levels)) {
        d.projPending = false;
        d.projBytes = cur.bytes;        // the project as opened, with what its pictures make
      }
      draw();
      strip.draw();
      if (shown('tab-grad')) {
        syncStopList();
      }
      drawSamples();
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
    var variant = view.barLook;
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
    ['grad-strip', 'line-strip'].forEach(function (id) {
      if (pv.clientHeight && $(id).style.height !== pv.clientHeight + 'px') {
        $(id).style.height = pv.clientHeight + 'px';            // line for line with the preview
      }
    });
    var data = ctx.createImageData(img.width, img.height);
    data.data.set(img.rgba);
    ctx.putImageData(data, 0, 0);
    drawSelection(ctx);
    drawMarks();
    drawLineStrip();
    if (shown('tab-bar')) {
      drawBarView();            // (copied from the preview: the same frame)
    }
  }

  function fileInfo() {
    var counts = {};
    L.parse(cur.bytes).chunks.forEach(function (c) { counts[c.id] = (counts[c.id] || 0) + 1; });
    var list = Object.keys(counts).map(function (k) {
      return (counts[k] > 1 ? k + ' ×' + counts[k] : k) + (k === L.EDIT_ID ? ' (editor settings)' : '');
    });
    var big = cur.bytes.length >= MAX_SIZE, near = !big && cur.bytes.length >= MAX_SIZE * 0.9;
    $('file-info').textContent = (cur.bytes.length < 1024 ? cur.bytes.length + ' B' : (cur.bytes.length / 1024).toFixed(1) + ' KB') + ' / 64 KB' +
      (big ? ' — too big: the menu ignores skins of 64 KB or more' : near ? ' — close to the limit' : '') +
      (editDropped ? ' — Editor settings omitted to fit' : '');
    $('file-info').title = cur.bytes.length + ' bytes' + (list.length ? ' · ' + list.join(', ') : ' · Built-in skin');
    $('file-info').className = big || near ? 'note warn' : 'note';
    $('sbg-play').hidden = !cur.m.sbg;
  }

  // the part of the editor that shows (its tab is selected)
  function shown(tab) {
    var t = opt(tab);
    return !!t && t.getAttribute('aria-selected') === 'true';
  }
  // the bar's look, shown and edited: one switch for the preview's box and
  // the Selection part's choice
  function setLook(v) {
    view.barLook = v ? 1 : 0;
    $('active-bar').checked = !!view.barLook;
    document.getElementsByName('bar-look').forEach(function (r) {
      r.checked = (r.value === 'active') === !!view.barLook;
    });
    refreshBar();
    update();
  }
  function cssVar(name, fallback) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  }

  // ---- marks over the preview (a layer of their own: the eyedropper and
  // the clicks read the screen alone): the bar's line under the pointer; the
  // screen line the budget strip points at, with the tile slivers that cost
  // the 34 on it (sprites, background; dropped ones in the warning color)
  function drawMarks() {
    var ctx = $('pv-marks').getContext('2d');
    ctx.clearRect(0, 0, 512, 224);
    if (view.compare) {
      return;
    }
    var regs = SkinScreens[view.screen].regs;
    if (view.barHover >= 0 && shown('tab-bar')) {
      var y = barFirst() + view.barHover;
      if (y >= 0 && y < 224) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
        ctx.fillRect(regs.winLeft * 2, y, (regs.winRight - regs.winLeft + 1) * 2, 1);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, y - 1, 6, 3);
        ctx.fillRect(506, y - 1, 6, 3);
      }
    }
    if (view.line >= 0 && budgetShown()) {
      var l = view.line;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.fillRect(0, l, 512, 1);
      var lay = curLayout();
      if (!(lay.bg && l < lay.bg.first)) {        // (no sprites show above the background)
        var bgFrom = S.consts.MAX_SPRITES - S.consts.SBG_SPRITES;
        SkinPreview.slivers(cur.m, l, view.scroll).forEach(function (sv) {
          var a = Math.max(0, sv.x), b = Math.min(256, sv.x + 8);
          ctx.fillStyle = !sv.shown ? MARK.drop : cur.m.sbg && sv.sprite >= bgFrom ? MARK.bg : MARK.spr;
          ctx.fillRect(a * 2, l, (b - a) * 2, 1);
        });
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, l - 1, 6, 3);
      ctx.fillRect(506, l - 1, 6, 3);
    }
  }
  // the part of the logo's picture below its frame as sprites that follow the
  // logo ("Use overflow as sprites", and a picture dropped as a full screen)
  function logoOverflowToSprites() {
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
      sp.bg = null;             // (the same pixels twice)
    }
    sprChanged(true);
    notes([{ text: 'The part of the picture below the logo became sprites that move with the logo' +
             (wasBg ? ', instead of the background' : '') + '.' }]);
  }
  // the colors of the budget (strip and marks): as the earlier chart had them
  var MARK = { spr: '#4f8fd8', bg: '#9a9a9a', drop: '#ff4d2e' };

  // ---- the budget strip (Sprites and Background): the sprite tiles of
  // every screen line, at the background's fullest, against the 34 the SNES
  // draws; on Background the handle for the line the background starts at
  function budgetShown() {
    return shown('tab-sprites') || shown('tab-bg');
  }
  function bgNow() {
    return state.spr ? state.spr.bg : baseLayout().lay.bg;
  }
  function setBgFirst(v, now) {
    var sp = sprInit();
    if (sp.bg) {
      sp.bg.first = Math.max(0, Math.min(127, v));
      sprChanged(now);
    }
  }
  var STRIP_X = 4, STRIP_PER = 44 / 34;     // pixels a tile; 34 ends at x 48
  // the lines' load: the made sprites', else the opened skin's (kept while
  // its layout is the same)
  var loadMemo = { lay: null, load: null };
  function lineLoads() {
    if (sprOut) {
      return sprOut.load;
    }
    var lay = curLayout();
    if (loadMemo.lay !== lay) {
      loadMemo = { lay: lay, load: S.lineLoad(lay) };
    }
    return loadMemo.load;
  }
  var stripKey = '';
  function drawLineStrip() {
    var cv = $('line-strip'), on = budgetShown();
    cv.hidden = !on;
    $('grad-strip').hidden = on;
    if (!on) {
      lineReadout();
      return;
    }
    var cssW = cv.clientWidth || 60, cssH = cv.clientHeight || $('preview').clientHeight || 448;
    var dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(cssW * dpr) || cv.height !== Math.round(cssH * dpr)) {
      cv.width = Math.round(cssW * dpr);
      cv.height = Math.round(cssH * dpr);
    }
    var load = lineLoads(), bg0 = bgNow();
    // (the animation draws the preview every frame; the strip shows nothing
    // that moves with it)
    var key = [cv.width, cv.height, view.line, shown('tab-bg'), bg0 ? bg0.first : -1,
               document.documentElement.dataset.theme || ''].join();
    if (load === stripKey.load && key === stripKey.key) {
      lineReadout();
      return;
    }
    stripKey = { load: load, key: key };
    var ctx = cv.getContext('2d');
    ctx.setTransform(cv.width / cssW, 0, 0, cv.height / cssH, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    var lh = cssH / 224, limit = STRIP_X + 34 * STRIP_PER;
    ctx.fillStyle = cssVar('--bar', '#f6f6f6');
    ctx.fillRect(0, 0, cssW, cssH);
    for (var y = 0; y < 224; y++) {
      var ld = load[y], top = y * lh, x = STRIP_X;
      var wb = Math.min(ld.bgTiles * STRIP_PER, cssW - x - 4);
      ctx.fillStyle = MARK.bg;
      ctx.fillRect(x, top, wb, lh + 0.3);
      x += wb;
      var ws = Math.min(ld.tiles * STRIP_PER, cssW - x - 4);
      if (ws > 0) {
        ctx.fillStyle = MARK.spr;
        ctx.fillRect(x, top, Math.min(ws, Math.max(0, limit - x)), lh + 0.3);
        if (x + ws > limit) {
          ctx.fillStyle = MARK.drop;
          ctx.fillRect(Math.max(x, limit), top, x + ws - Math.max(x, limit), lh + 0.3);
        }
      }
      if (ld.lost || ld.dropped) {
        ctx.fillStyle = MARK.drop;
        ctx.fillRect(cssW - 3, top, 3, lh + 0.3);
      }
    }
    ctx.fillStyle = cssVar('--fg', '#202020');
    ctx.globalAlpha = 0.55;
    ctx.fillRect(Math.round(limit) , 0, 1, cssH);
    ctx.globalAlpha = 1;
    var bg = bgNow();
    if (bg && shown('tab-bg')) {
      // the handle: like a gradient stop, at the background's first line
      var fy = (bg.first + 0.5) * lh, hy = Math.max(7, Math.min(cssH - 7, fy));
      ctx.strokeStyle = cssVar('--fg', '#202020');
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, fy);
      ctx.lineTo(cssW - 14, fy);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cssW - 14, fy);
      ctx.lineTo(cssW - 6, hy - 6);
      ctx.lineTo(cssW, hy - 6);
      ctx.lineTo(cssW, hy + 6);
      ctx.lineTo(cssW - 6, hy + 6);
      ctx.closePath();
      ctx.fillStyle = cssVar('--accent', '#476300');
      ctx.fill();
      ctx.stroke();
    }
    if (view.line >= 0) {
      ctx.strokeStyle = cssVar('--fg', '#202020');
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, view.line * lh - 0.5, cssW - 1, Math.max(2, lh) + 1);
    }
    lineReadout();
  }
  // "Line 112: 38 tiles (sprites 22, background 16), 4 dropped", beside the
  // strip at that line
  function lineReadout() {
    var box = $('line-readout');
    if (view.line < 0 || !budgetShown()) {
      box.hidden = true;
      return;
    }
    var ld = lineLoads()[view.line];
    var t = ld.tiles + ld.bgTiles, lay = curLayout();
    var text = 'Line ' + view.line + ': ' + count(t, 'tile');
    if (lay.bg && view.line >= lay.bg.first) {
      text += ' (sprites ' + ld.tiles + ', background ' + ld.bgTiles + (lay.bg.dy ? ' at its fullest' : '') + ')';
    }
    if (ld.lost) {
      text += ', ' + ld.lost + ' dropped';
    }
    if (ld.dropped) {
      text += ', ' + count(ld.dropped, 'sprite') + ' over the 32 a line can have';
    }
    box.textContent = text;
    box.hidden = false;
    var vp = box.parentElement.getBoundingClientRect(), st = $('line-strip').getBoundingClientRect();
    var lh = st.height / 224, w = box.offsetWidth, h = box.offsetHeight;
    var left = st.right - vp.left + 10, ly = st.top - vp.top + (view.line + 0.5) * lh;
    var top = ly - h / 2;
    if (left + w > vp.width - 6) {
      // no room on the right: over the preview, above the line (below it
      // near the top), so the line's marks stay in view
      left = st.left - vp.left - w - 10;
      top = ly - h - 8 >= 4 ? ly - h - 8 : ly + 8;
    }
    box.style.left = Math.max(6, left) + 'px';
    box.style.top = Math.max(4, Math.min(vp.height - h - 4, top)) + 'px';
  }
  function setupLineStrip() {
    var cv = $('line-strip'), drag = false;
    function lineAt(e) {
      var r = cv.getBoundingClientRect();
      return Math.max(0, Math.min(223, Math.floor((e.clientY - r.top) / r.height * 224)));
    }
    function point(l) {
      if (l !== view.line) {
        view.line = l;
        drawLineStrip();
        drawMarks();
      }
    }
    function onHandle(e) {
      var bg = bgNow(), r = cv.getBoundingClientRect();
      return !!bg && shown('tab-bg') && Math.abs(e.clientY - r.top - (bg.first + 0.5) * r.height / 224) <= 8;
    }
    cv.addEventListener('pointermove', function (e) {
      var l = lineAt(e);
      cv.style.cursor = drag || onHandle(e) ? 'ns-resize' : 'crosshair';
      if (drag) {
        setBgFirst(l, false);
      }
      point(l);
    });
    cv.addEventListener('pointerdown', function (e) {
      if (onHandle(e)) {
        e.preventDefault();
        drag = true;
        cv.setPointerCapture(e.pointerId);
      }
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (t) {
      cv.addEventListener(t, function () {
        if (drag) {
          drag = false;
          sprNow();
        }
      });
    });
    cv.addEventListener('pointerleave', function () {
      if (!drag && document.activeElement !== cv) {
        point(-1);
      }
    });
    cv.addEventListener('keydown', function (e) {
      var l = view.line < 0 ? 0 : view.line;
      var to = e.key === 'ArrowUp' ? l - 1 : e.key === 'ArrowDown' ? l + 1 : e.key === 'PageUp' ? l - 8 :
        e.key === 'PageDown' ? l + 8 : e.key === 'Home' ? 0 : e.key === 'End' ? 223 : null;
      if (e.key === 'Escape') {
        point(-1);
        return;
      }
      if (to !== null) {
        e.preventDefault();
        point(Math.max(0, Math.min(223, to)));
      }
    });
    cv.addEventListener('focus', function () {
      if (view.line < 0) {
        var load = lineLoads();
        var first = load.findIndex(function (ld) { return ld.tiles + ld.bgTiles > 0; });
        point(first < 0 ? 0 : first);
      }
    });
    cv.addEventListener('blur', function () { point(-1); });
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
      detail: { changed: !same(cur.bytes, state.doc.saved), untouched: !cur.bytes.length && !state.base.length }
    }));
  }

  // notes in the status bar: { text, warn, action: { label, fn } (a button),
  // actions: [ such ], ask (a question: opens the panel, as a warning does),
  // keep (stays in the status bar until another note comes), detail (for
  // the curious: in small print after the text) }.
  // A new list takes the place of the one before, which goes to the earlier
  // notes (the last NOTES_KEPT, without their buttons: they were for then)
  var NOTES_KEPT = 6;
  function notes(list) {
    // questions go to the notice at the top of the panel, where the work is,
    // not to the status bar
    var asks = list.filter(function (n) { return n.ask; });
    if (asks.length && opt('act-notice')) {
      setNotice({ kind: 'ask', items: asks, actions: [] });
      list = list.filter(function (n) { return !n.ask; });
    }
    var ul = $('file-notes'), old = opt('notes-earlier');
    if (old) {
      for (var i = ul.children.length - 1; i >= 0; i--) {
        var li0 = ul.children[i];
        Array.prototype.slice.call(li0.querySelectorAll('button')).forEach(function (b) { b.remove(); });
        var tx = li0.querySelector('.note-text');
        if (tx && /:\s*$/.test(tx.textContent)) {
          tx.textContent = tx.textContent.replace(/:\s*$/, '.');     // (its question was for then)
        }
        old.insertBefore(li0, old.firstChild);
      }
      while (old.children.length > NOTES_KEPT) {
        old.removeChild(old.lastChild);
      }
      $('notes-earlier-box').hidden = !old.children.length;
    }
    ul.innerHTML = '';
    var said = list.map(function (n) { return n.text; }).join(' ');
    var warn = list.some(function (n) { return n.warn; });
    ['notes-live', 'notes-alert'].forEach(function (id) {
      var r = opt(id);
      if (r) {
        r.textContent = '';             // (the same text again is read again)
      }
    });
    if (said) {
      setTimeout(function () {
        var r = opt(warn ? 'notes-alert' : 'notes-live');
        if (r) {
          r.textContent = said;
        }
      }, 60);
    }
    list.forEach(function (n) {
      var li = el('li', { class: (n.warn ? 'warn' : n.ask ? 'ask' : '') + (n.keep ? ' keep' : '') });
      li.appendChild(el('span', { class: 'note-text' }, n.text));
      if (n.detail) {
        li.appendChild(el('span', { class: 'note-detail' }, ' (' + n.detail + ')'));
      }
      (n.actions || (n.action ? [n.action] : [])).forEach(function (a) {
        var b = el('button', { type: 'button', class: 'note-action' }, a.label);
        b.addEventListener('click', a.fn);
        li.appendChild(document.createTextNode(' '));
        li.appendChild(b);
      });
      ul.appendChild(li);
    });
  }

  // ---- work put aside: New or Open over work that isn't kept (changes not
  // saved, or pictures that no saved project holds: a skin file doesn't keep
  // them) puts the skin aside, with its pictures as far as the browser
  // storage takes them, in a list of its own (at most ASIDE_MAX, the newest
  // first), until it is brought back or discarded. The status bar shows
  // them, and a reload offers them again. Undo back into one opens it again
  // and takes it off the list; Redo away from it puts it aside again.
  var ASIDE_KEY = 'sd2snes-skineditor-aside';   // (one skin, not a list, in an older version)
  var ASIDE_MAX = 4;
  var asideStep = null;         // the step from which one undo (or redo) returns to the newest
  var asideDir = -1;            // -1: undo, 1: redo
  var asideId = null;           // the document of the newest (asideStep belongs to it)
  var lastLeft = null;          // the note of the last skin put aside (for openOld's notes)
  // the skin differs from the file it was opened from or saved to
  function skinUnsaved() {
    evaluate();
    var d = state.doc;
    return !same(cur.bytes, d.saved) && !same(cur.bytes, d.opened) && !(d.projName && same(cur.bytes, d.projBytes));
  }
  // the pictures the skin was made from aren't in a saved project
  function picturesUnsaved() {
    var d = state.doc;
    var has = !!(state.logo && state.logo.src) || Object.keys(pics).some(function (pid) {
      return usesPid(state.spr, pid) && !!pics[pid].src;
    });
    return has && !(d.projName && !projectStale());
  }
  function asides() {
    var v;
    try {
      v = JSON.parse(localStorage.getItem(ASIDE_KEY) || 'null');
    } catch (e) {
      v = null;
    }
    var list = !v ? [] : Array.isArray(v) ? v : [v];
    list.forEach(function (x, i) {
      x.doc = x.doc || {};
      x.doc.id = x.doc.id || 'aside' + i + '-' + (x.asideAt || 0);
    });
    return list;
  }
  function hasPics(d) {
    return Object.keys(d.pics || {}).length > 0 || !!(d.logo && d.logo.src);
  }
  function noPics(d) {
    d.pics = {};                // (as workData('none'): the pictures are what takes the room)
    if (d.logo) {
      d.logo.src = null;
    }
  }
  // store the list; when the storage is full, the older skins give up their
  // pictures first, then the oldest go, then the first gives up its own.
  // { list (as stored), gone (left out) }, or null if not even the first fits
  function keepAsides(list) {
    list = list.slice();
    var gone = [];
    while (list.length > ASIDE_MAX) {
      gone.push(list.pop());
    }
    for (;;) {
      try {
        if (list.length) {
          localStorage.setItem(ASIDE_KEY, JSON.stringify(list));
        } else {
          localStorage.removeItem(ASIDE_KEY);
        }
        return { list: list, gone: gone };
      } catch (e) {
        // full: make room
      }
      var k = -1;
      for (var i = list.length - 1; i >= 1 && k < 0; i--) {
        if (hasPics(list[i])) {
          k = i;
        }
      }
      if (k >= 1) {
        noPics(list[k]);
      } else if (list.length > 1) {
        gone.push(list.pop());
      } else if (list.length === 1 && hasPics(list[0])) {
        noPics(list[0]);
      } else {
        return null;
      }
    }
  }
  function dropAside(id) {
    keepAsides(asides().filter(function (x) { return x.doc.id !== id; }));
    if (id === asideId) {
      asideStep = null;
      asideId = null;
    }
    asideChip();
  }
  function nameList(list) {
    var n = list.map(function (x) { return x.name || 'a skin'; });
    return n.length < 2 ? n.join('') : n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1];
  }
  // the open skin as it would be put aside, if it holds work that isn't kept
  // (taken before another skin replaces it; null if there is none)
  function leaving() {
    var skin = skinUnsaved();
    if (!skin && !picturesUnsaved()) {
      return null;
    }
    return { data: workData('small'), name: fileName(), why: skin ? 'changes' : 'pictures' };
  }
  // after New, Open, Redo or Bring back opened another skin (and committed
  // its first step): put the one left aside. The note to show, or null.
  function leftBehind(l, lead, dir) {
    if (!l) {
      return null;
    }
    asideStep = steps[hpos];
    asideDir = dir || -1;
    var how = asideDir < 0 ? 'Undo' : 'Redo';
    var d = l.data, id = d.doc && d.doc.id;
    asideId = id;
    d.asideAt = Date.now();
    var had = hasPics(d);
    var r = keepAsides([d].concat(asides().filter(function (x) { return x.doc.id !== id; })));
    asideChip();
    var what = l.why === 'changes' ? l.name + ' had changes that weren\'t saved' : 'The pictures of ' + l.name + ' aren\'t in a saved project';
    if (!r) {
      return { keep: true, text: (lead ? lead + ' ' : '') + what + '. ' + how + ' brings it back; the browser storage had no room ' +
               'to put it aside, so closing or reloading the page loses it.',
               action: { label: how, fn: function (e) {
                 commit();
                 if (!stepBack()) {
                   e.target.disabled = true;
                   e.target.title = 'Other changes came after it: ' + how + ' takes them back one by one.';
                 }
               } } };
    }
    lastLeft = { keep: true, text: (lead ? lead + ' ' : '') + what + ': it is put aside' +
                 (had && !hasPics(r.list[0]) ? ', without its pictures (no room for them)' : '') + '.' +
                 (r.gone.length ? ' To make room, ' + nameList(r.gone) + ', put aside before, ' +
                  (r.gone.length === 1 ? 'is' : 'are') + ' gone.' : ''),
                 actions: [{ label: 'Bring back ' + l.name, fn: function () { bringBack(id); } }] };
    return lastLeft;
  }
  // the status bar's mark for the skins put aside
  function asideChip() {
    var chip = opt('aside-chip');
    if (!chip) {
      return;
    }
    var list = asides();
    chip.hidden = !list.length;
    if (list.length) {
      chip.textContent = list.length === 1 ? (list[0].name || 'A skin') + ' put aside' : list.length + ' skins put aside';
      chip.title = 'Work that wasn\'t saved, kept in this browser: bring it back or discard it';
    }
  }
  function offerAside() {
    var list = asides();
    asideChip();
    if (!list.length) {
      return;
    }
    notes(list.map(function (d) {
      var name = d.name || 'A skin', id = d.doc.id;
      var when = d.asideAt ? new Date(d.asideAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
      return { ask: true, keep: true, text: name + ' was put aside' + (when ? ' on ' + when : '') + ', with work that wasn\'t saved.',
               actions: [{ label: 'Bring back ' + name, fn: function () { bringBack(id); } },
                         { label: 'Discard ' + name, fn: function () { discardAside(id); } }] };
    }));
  }
  // the undo history went to another skin: if it is one put aside, it comes
  // off the list (the name typed last comes back from it)
  function reopened() {
    var d = asides().filter(function (x) { return x.doc.id === state.doc.id; })[0];
    if (!d) {
      return false;
    }
    if (d.name && d.name !== $('file-name').value) {
      $('file-name').value = d.name;
      $('file-name').dispatchEvent(new Event('input'));
      save();
    }
    dropAside(d.doc.id);
    return true;
  }
  function bringBack(id) {
    commit();                   // (a change not taken yet comes after the step)
    var d = asides().filter(function (x) { return x.doc.id === id; })[0];
    if (!d) {
      notes([{ text: 'That skin isn\'t put aside any more.' }]);
      asideChip();
      return;
    }
    if (id === asideId && stepBack('Brought back')) {
      return;                   // (nothing done since: the step before, all of it)
    }
    var l = leaving();
    var name = d.name || 'my.skin';
    var back = steps[hpos];
    var r = null;
    try {
      r = useWork(d, false);
      if (r) {
        refreshAll();
      }
    } catch (e) {
      r = null;
    }
    if (!r) {
      if (back) {
        restoreStep(back);
      }
      notes([{ warn: true, text: name + ' can\'t be brought back: what was put aside is damaged.', actions: [
        { label: 'Discard it', fn: function () { discardAside(id); } }
      ] }]);
      return;
    }
    dropAside(id);
    commit();
    var n = [{ text: 'Brought back ' + name + '.' + (r.lost ? ' ' + count(r.lost, 'picture') + ' couldn\'t be kept with it.' : '') }];
    var ln = leftBehind(l);
    if (ln) {
      n.push(ln);
    }
    notes(n);
  }
  // one step back to the skin left, while nothing was done since: true if
  // it went there (lead: the note's start, with that skin's name)
  function stepBack(lead) {
    var i = hpos + asideDir;
    if (!asideStep || steps[hpos] !== asideStep || i < 0 || i >= steps.length) {
      return false;
    }
    ColorPicker.close(true);
    var ln = stepTo(i);
    var n = lead ? [{ text: lead + ' ' + fileName() + '.' }] : [];
    if (ln) {
      n.push(ln);
    }
    if (n.length) {
      notes(n);
    }
    return true;
  }
  function discardAside(id) {
    var d = asides().filter(function (x) { return x.doc.id === id; })[0];
    dropAside(id);
    notes([{ text: 'Discarded ' + (d && d.name || 'the skin') + ', which was put aside.' }]);
  }
  // a name for a new skin that no skin put aside (or the open one) has
  function freshName() {
    var used = {};
    asides().forEach(function (x) { used[(x.name || '').toLowerCase()] = true; });
    used[fileName().toLowerCase()] = true;
    for (var n = 1; ; n++) {
      var name = n === 1 ? 'my.skin' : 'my-' + n + '.skin';
      if (!used[name]) {
        return name;
      }
    }
  }

  // the whole state in the browser's storage, so a reload keeps the work
  // (the picture only if there is room for it)
  var saveTimer = null;
  function save() {
    var all = store(true);
    if (!all) {
      var list = asides();      // (the open skin comes first: the skins put aside give up their pictures, oldest first)
      for (var i = list.length - 1; i >= 0 && !all; i--) {
        if (hasPics(list[i])) {
          noPics(list[i]);
          keepAsides(list);
          all = store(true);
        }
      }
    }
    if (!all && !store(false)) {
      try {
        localStorage.removeItem(STORE_KEY);     // no old work coming back instead
      } catch (e) {
        // no storage at all
      }
    }
    unkept(all);
  }
  // pictures the browser storage didn't take (too large, or no room): after
  // a reload their parts of the skin stay, but can't be moved or changed.
  // Said once for each set of such pictures.
  var unkeptSaid = '';
  function unkept(all) {
    var names = [];
    function check(src, name) {
      if (src && (!all || src.length >= MAX_SOURCE)) {
        names.push(name);
      }
    }
    if (state.logo) {
      check(state.logo.src, 'the logo');
    }
    Object.keys(pics).forEach(function (pid) {
      if (usesPid(state.spr, pid)) {
        var g = state.spr.groups.filter(function (x) { return x.pid === pid; })[0];
        var bg = state.spr.bg && state.spr.bg.pid === pid;
        check(pics[pid].src, bg ? 'the background' : g ? g.name : 'a picture');
      }
    });
    var key = state.doc.id + '|' + names.join('|');
    if (!names.length || key === unkeptSaid) {
      if (!names.length) {
        unkeptSaid = '';
      }
      return;
    }
    unkeptSaid = key;
    var what = names.length === 1 ? 'the picture of ' + names[0] : names.length + ' pictures (' + names.join(', ') + ')';
    notes([{ warn: true, text: 'The browser can\'t keep ' + what + ' for this page: ' + (names.length === 1 ? 'it is' : 'they are') +
             ' too large. After a reload, what was made of ' + (names.length === 1 ? 'it' : 'them') +
             ' stays, but can\'t be moved or changed. A project file keeps the pictures.',
             action: opt('file-saveproj') ? { label: 'Save project', fn: function () { $('file-saveproj').click(); } } : null }]);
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
      doc: { id: state.doc.id, saved: state.doc.saved ? b64(state.doc.saved) : null,
             opened: state.doc.opened ? b64(state.doc.opened) : null },
      logo: lg && lg.rgba ? { place: lg.place, rgba: b64(lg.rgba), dither: lg.dither, blank: !!lg.blank,
                   src: keep(lg.src) ? lg.src : null, derived: !!lg.derived, made: !!lg.tiles } : null,
      logoPic: state.logoPic ? { tiles: b64(state.logoPic.tiles), cgram: Array.from(state.logoPic.cgram),
                                 merged: state.logoPic.merged } : null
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
      if (!d.doc) {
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
    var saved = d.doc && typeof d.doc.saved === 'string' ? unb64(d.doc.saved) : null;  // ('': the built-in look)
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
    state.doc.opened = d.doc && typeof d.doc.opened === 'string' ? unb64(d.doc.opened) : null;
    if (d.logo && d.logo.src && !picSrc(d.logo.src)) {
      lost++;                   // (the logo stays as it was made, without its picture)
    }
    if (d.logoPic && typeof d.logoPic.tiles === 'string' && Array.isArray(d.logoPic.cgram)) {
      setLogoPic(unb64(d.logoPic.tiles), new Uint16Array(d.logoPic.cgram), d.logoPic.merged || null);
    }
    if (d.logo && d.logo.derived && state.logoPic) {
      state.logo = derivedLogo();
      state.logo.place = d.logo.place;
      state.logo.dither = d.logo.dither || state.logo.dither;
      state.logo.rgba = rgba;
      if (d.logo.made) {
        makeSprites();
        evaluate();
        makeLogo();
      }
    } else if (d.logo) {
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
    evaluate();
    state.doc.projName = name;
    state.doc.projFor = fileName();
    state.doc.projBytes = cur.bytes;    // (changed since: projectStale)
  }
  // the work changed since the project was saved (or opened)
  function projectStale() {
    var d = state.doc;
    return !!d.projName && !!cur && !same(cur.bytes, d.projBytes);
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
      return { why: 'it was saved by a newer version of the skin editor. Reload this page to get the new version' };
    }
    return { project: d };
  }
  // a project as a new document (handle: the project file, for saving the
  // project again; the skin file isn't known)
  function openProject(d, name, handle) {
    commit();                   // the work before is a step to come back to
    var back = steps[hpos];
    var left = leaving();
    var r;
    try {
      r = useWork(d, false);
      if (r) {
        state.doc.projHandle = handle || null;
        refreshAll();
        projectSaved(name);
        state.doc.projPending = true;   // (projBytes again when the pictures are read: update)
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
               (state.doc.saved && state.doc.saved.length ? '' : ' The skin hasn\'t been saved as a skin file yet: Save skin writes the file for the SD card.') }];
    if (r.lost) {
      n.push({ warn: true, text: r.lost + (r.lost === 1 ? ' picture is' : ' pictures are') + ' missing from the project; what was made of ' +
               (r.lost === 1 ? 'it is' : 'them is') + ' left out.' });
    }
    commit();
    var ln = leftBehind(left);
    if (ln) {
      n.push(ln);
    }
    notes(n);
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
      logoPic: state.logoPic,
      logoHint: state.logoHint,
      spr: state.spr ? clone(state.spr) : null,
      sprHint: state.sprHint,
      bgHint: state.bgHint
    };
  }
  function json(x) { return JSON.stringify(x); }
  function sameSnapshot(a, b) {
    var la = a.logo, lb = b.logo;
    return a.doc === b.doc && a.base === b.base && a.logoHint === b.logoHint && a.logoPic === b.logoPic &&
      a.sprHint === b.sprHint && a.bgHint === b.bgHint && json(a.spr) === json(b.spr) &&
      (a.cgram ? same(a.cgram, b.cgram) : !b.cgram) &&
      json(a.textAuto) === json(b.textAuto) && json(a.textMix) === json(b.textMix) &&
      json(a.grad) === json(b.grad) && json(a.bar) === json(b.bar) &&
      (!la ? !lb : !!lb && la.src === lb.src && la.levels === lb.levels && (la.levels || la.rgba === lb.rgba) &&
        !la.tiles === !lb.tiles &&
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
    if (notice && notice.before && !undoesOnly(notice.before)) {
      // another change came after it: a note about a removal has done its
      // job (Restore paint drips stays in Sprites); a loss is still there
      setNotice(notice.kind === 'loss' ? Object.assign({}, notice, { before: undefined }) : null);
    }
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
      lossPrev = null;
      setNotice(null);
    } else if (notice && notice.kind !== 'loss') {
      setNotice(null);          // (it was about the step left; a loss is checked again)
    }
    state.doc = s.doc;
    state.base = s.base;
    state.cgram = s.cgram ? new Uint16Array(s.cgram) : null;
    state.textAuto = s.textAuto ? s.textAuto.slice() : null;
    state.textMix = clone(s.textMix);
    state.grad = s.grad ? clone(s.grad) : null;
    state.bar = s.bar ? clone(s.bar) : null;
    state.logo = copyLogo(s.logo);
    state.logoPic = s.logoPic;
    state.logoHint = s.logoHint;
    state.spr = s.spr ? clone(s.spr) : null;
    state.sprHint = s.sprHint;
    state.bgHint = s.bgHint;
    sprOut = null;              // (the step's colors have its sprites already)
    gradSel = -1;
    strip.selected = -1;
    barSel = BAR_ALL.slice();
    refreshAll();
    undoButtons();
  }
  function undo() {
    ColorPicker.close(true);
    commit();                   // a change not taken yet is the step undone
    if (hpos > 0) {
      var ln = stepTo(hpos - 1);
      if (ln) {
        notes([ln]);
      } else {
        say('Undone.');
      }
    }
  }
  function redo() {
    ColorPicker.close(true);
    commit();
    if (hpos < steps.length - 1) {
      var ln = stepTo(hpos + 1);
      if (ln) {
        notes([ln]);
      } else {
        say('Redone.');
      }
    }
  }
  // a word for screen readers only (the change itself shows)
  function say(text) {
    var r = opt('notes-live');
    if (r) {
      r.textContent = '';
      setTimeout(function () { r.textContent = text; }, 60);
    }
  }
  // to another step. Into another skin: the one put aside, if it is that
  // one, is taken back, and the one left is put aside if it has changes
  // that weren't saved (the way back to it: the other direction). The note
  // about that, or null.
  function stepTo(i) {
    var other = steps[i].doc !== state.doc;
    var dir = i < hpos ? 1 : -1;
    var left = other ? leaving() : null;
    hpos = i;
    restoreStep(steps[i]);
    if (!other) {
      return null;
    }
    reopened();
    return leftBehind(left, null, dir);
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
        if (btn.tagName === 'BUTTON') {
          btn.style.background = css(c);  // (a swatch: not the palette's canvas)
        }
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
  // (name: what the swatch colors, for its accessible name; kept for later calls)
  function swatch(btn, c, name) {
    if (name) {
      btn.dataset.name = name;
    }
    btn.style.background = css(c);
    var v = ColorPicker.hex(c) + '  (' + (c & 31) + ', ' + ((c >> 5) & 31) + ', ' + ((c >> 10) & 31) + ')';
    btn.title = v;
    btn.setAttribute('aria-label', (btn.dataset.name ? btn.dataset.name + ': ' : '') + v);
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
    swatch($('text-toward'), state.textMix.toward, 'Color the outline and shadow are blended with');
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
        var tr = el('tr', { 'data-pal': String(p), class: p === 5 ? 'later' : '' });   // (5: for errors, to come)
        tr.appendChild(el('td', { class: 'label', title: 'Text palette ' + p }, PALETTES[p]));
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
            swatch(b, textColor(p, k), 'Palette ' + p + ' (' + PALETTES[p] + ') ' + ['fill', 'outline', 'shadow'][k - 1]);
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
                  delete manualShades[p];       // (set by hand now)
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
            manualShades[p] = { outline: textColor(p, 2), shade: textColor(p, 3) };   // (back when Auto goes off)
            autoShades(p);
            refreshText();
            update();
          } else if (manualShades[p]) {
            var cg = ensureCgram();
            L.setTextColor(cg, p, 2, manualShades[p].outline);
            L.setTextColor(cg, p, 3, manualShades[p].shade);
            delete manualShades[p];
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
  var manualShades = {};        // per palette: the outline and shadow set by hand before Auto was ticked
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
    armed: function () { return shown('tab-grad'); },  // (from another tool: the click brings up this one)
    mark: function () {         // the selection bar's lines, while its part shows
      return cur && shown('tab-bar') ? { from: barFirst(), to: barFirst() + look(barModel()).length - 1,
                                         color: cssVar('--accent', '#476300') } : null;
    },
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
      var stops = gradStops();
      if (document.activeElement === $('grad-strip') && stops) {   // (said to screen readers: the strip is a canvas)
        say(i >= 0 ? 'Stop ' + (i + 1) + ' of ' + stops.length + ', line ' + stops[i].line + ', ' + ColorPicker.hex(stops[i].color) :
            stops.length + ' stops');
      }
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
    ['grad-add', 'grad-up', 'grad-down', 'grad-simple'].forEach(function (id) { $(id).disabled = !stops; });
    var box = $('grad-sel');
    box.innerHTML = '';
    if (!stops) {
      return;
    }
    var list = el('ul', { class: 'stop-list', 'aria-label': 'Stops of the gradient' });
    stops.forEach(function (st, i) {
      var li = el('li', { class: 'stop-item' + (i === gradSel ? ' sel' : '') });
      var sw = el('button', { type: 'button', class: 'swatch' });
      swatch(sw, st.color, 'Color of the stop at line ' + st.line);
      sw.addEventListener('click', function (e) {
        e.stopPropagation();
        selectStop(i);
        pick(sw, function () { return gradStops()[i].color; }, function (c) {
          ensureGrad()[i].color = c;
        });
      });
      li.appendChild(sw);
      var name = el('button', { type: 'button', class: 'stop-name', 'aria-pressed': String(i === gradSel) },
                    'Line ' + st.line + (i < stops.length - 1 ? ' · ' + curveName(st.curve) : ''));
      name.addEventListener('click', function () { selectStop(i); });
      li.appendChild(name);
      list.appendChild(li);
    });
    box.appendChild(list);
    if (gradSel < 0 || gradSel >= stops.length) {
      gradSel = -1;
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
    swatch(col, s.color, 'Color of stop ' + (gradSel + 1));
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

  function curveName(c) {
    var n = CURVE_NAMES.filter(function (x) { return x[0] === (c || 'linear'); })[0];
    return n ? n[1].toLowerCase() : c;
  }
  // the stop list (and the selected stop's color) as the stops are now,
  // in place, so a focused control keeps its focus; rebuilt when stops come
  // or go
  function syncStopList() {
    var list = document.querySelector('#grad-sel .stop-list');
    var stops = gradStops();
    if (!list || !stops) {
      return;
    }
    if (list.children.length !== stops.length) {
      refreshGradSel();
      return;
    }
    stops.forEach(function (st, i) {
      var li = list.children[i];
      swatch(li.querySelector('.swatch'), st.color, 'Color of the stop at line ' + st.line);
      var name = li.querySelector('.stop-name');
      var t = 'Line ' + st.line + (i < stops.length - 1 ? ' · ' + curveName(st.curve) : '');
      if (name.textContent !== t) {
        name.textContent = t;
      }
      li.classList.toggle('sel', i === gradSel);
      name.setAttribute('aria-pressed', String(i === gradSel));
    });
    var col = opt('grad-sel-color');
    if (col && stops[gradSel]) {
      swatch(col, stops[gradSel].color);
    }
  }
  function selectStop(i) {
    gradSel = i;
    strip.selected = i;
    refreshGradSel();
    strip.draw();
  }

  // ---------------------------------------------------------------------
  // selection bar

  var BAR_ALL = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  var barSel = BAR_ALL.slice(); // selected lines of the shown look (at first all: a color goes to the whole bar)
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
  // the bar enlarged, as the menu draws it (copied from the preview, which
  // shows the same look): every line rowPx() tall (the view's --row: 12 px,
  // 24 on a touch screen), BAR_CTX lines above and
  // below it dimmed; the labels at its left are the listbox's options
  var BAR_CTX = 3, BAR_COLS = 104, barCursor = 0, barDrag = false;
  function rowPx() {
    return parseFloat(getComputedStyle($('bar-view')).getPropertyValue('--row')) || 12;
  }
  var barTmp = [document.createElement('canvas'), document.createElement('canvas')];
  function barFirst() {
    return ((SkinScreens[view.screen].barYl - 1) * 8 + barModel().offset + 1) & 0xff;
  }
  function opLong(cgadsub) {
    return ['lighten (add)', 'mix (average)', 'darken (subtract)', 'darken more (subtract, halved)'][(cgadsub >> 6) & 3];
  }
  function drawBarView() {
    var lines = look(barModel());
    var n = lines.length, rows = n + 2 * BAR_CTX;
    var labels = $('bar-labels');
    if (labels.children.length !== rows) {
      labels.innerHTML = '';
      for (var r = 0; r < rows; r++) {
        var i = r - BAR_CTX, ctx0 = i < 0 || i >= n;
        labels.appendChild(el('div', ctx0 ? { class: 'bar-lab ctx', 'aria-hidden': 'true' } :
                                            { class: 'bar-lab', role: 'option', id: 'bar-opt-' + i }));
      }
    }
    barCursor = Math.max(0, Math.min(n - 1, barCursor));
    lines.forEach(function (l, i) {
      var lab = labels.children[i + BAR_CTX];
      lab.innerHTML = '<span>' + i + '</span><span>' + opName(l.cgadsub) + '</span>';
      lab.setAttribute('aria-selected', barSel.indexOf(i) >= 0);
      lab.setAttribute('aria-label', 'Line ' + i + ': ' + opLong(l.cgadsub) + (l.cgadsub & 3 ? ', on text' : '') +
                       (l.cgadsub & 0x20 ? ', on the gradient' : '') + (l.cgadsub & 0x10 ? ', on sprites' : ''));
      lab.title = lab.getAttribute('aria-label');   // (what + +½ − −½ mean)
      lab.classList.toggle('cursor', i === barCursor);
    });
    $('bar-view').setAttribute('aria-activedescendant', 'bar-opt-' + barCursor);
    var cv = $('bar-zoom'), cssW = cv.clientWidth;
    if (!cssW) {
      return;                   // (the part isn't shown)
    }
    var ROW = rowPx(), dpr = window.devicePixelRatio || 1, rowD = Math.max(1, Math.round(ROW * dpr));
    cv.style.height = rows * ROW + 'px';
    var W = Math.round(cssW * dpr), H = rows * rowD;
    if (cv.width !== W || cv.height !== H) {
      cv.width = W;
      cv.height = H;
    }
    // the start of the bar (from 4 pixels left of its color window, about
    // 100 pixels: the item's first letters); lines exact (nearest), columns
    // resampled to the width (smooth)
    var regs = SkinScreens[view.screen].regs;
    var x0 = Math.max(0, regs.winLeft - 4) * 2, x1 = Math.min(256, x0 / 2 + BAR_COLS) * 2;
    var y0 = barFirst() - BAR_CTX;
    var a = barTmp[0], b = barTmp[1];
    a.width = x1 - x0;
    a.height = rows;
    var actx = a.getContext('2d');
    for (var y = 0; y < rows; y++) {
      if (y0 + y >= 0 && y0 + y < 224) {
        actx.drawImage($('preview'), x0, y0 + y, x1 - x0, 1, 0, y, x1 - x0, 1);
      }
    }
    b.width = W;
    b.height = rows;
    var bctx = b.getContext('2d');
    bctx.imageSmoothingEnabled = true;
    bctx.drawImage(a, 0, 0, W, rows);
    var ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(b, 0, 0, W, rows, 0, 0, W, H);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.fillRect(0, 0, W, BAR_CTX * rowD);
    ctx.fillRect(0, (BAR_CTX + n) * rowD, W, BAR_CTX * rowD);
    var cs = getComputedStyle(document.documentElement);
    ctx.lineWidth = Math.max(2, Math.round(2 * dpr));
    ctx.strokeStyle = cs.getPropertyValue('--accent').trim() || '#4aa3ff';
    ctx.fillStyle = ctx.strokeStyle;
    barSel.forEach(function (i) {               // (a mark at the left edge: the lines' colors stay in view)
      if (i < n) {
        ctx.fillRect(0, (BAR_CTX + i) * rowD, Math.max(3, Math.round(4 * dpr)), rowD);
      }
    });
    if (view.barHover >= 0 && view.barHover < n && barSel.indexOf(view.barHover) < 0) {
      ctx.lineWidth = Math.max(1, Math.round(dpr));
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
      ctx.strokeRect(ctx.lineWidth / 2, (BAR_CTX + view.barHover) * rowD + ctx.lineWidth / 2, W - ctx.lineWidth, rowD - ctx.lineWidth);
    }
  }
  // select line i of the bar (e: the click or key, for Shift and Ctrl)
  function selectBar(i, e) {
    if (e && e.shiftKey) {
      barSel = [];
      for (var k = Math.min(barAnchor, i); k <= Math.max(barAnchor, i); k++) {
        barSel.push(k);
      }
    } else if (e && (e.ctrlKey || e.metaKey)) {
      barSel = barSel.indexOf(i) >= 0 ? barSel.filter(function (k) { return k !== i; }) : barSel.concat([i]);
      barAnchor = i;
    } else {
      barSel = [i];
      barAnchor = i;
    }
    if (!barSel.length) {
      barSel = [i];
    }
    barCursor = i;
    refreshBarControls();
    drawBarView();
  }
  function setupBarView() {
    var bv = $('bar-view');
    function lineAt(e) {
      return Math.floor((e.clientY - $('bar-zoom').getBoundingClientRect().top) / rowPx()) - BAR_CTX;
    }
    function count() {
      return look(barModel()).length;
    }
    bv.addEventListener('pointerdown', function (e) {
      var i = lineAt(e);
      if (i < 0 || i >= count()) {
        return;
      }
      e.preventDefault();
      bv.focus();
      selectBar(i, e);
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
        barDrag = true;
        bv.setPointerCapture(e.pointerId);
      }
    });
    bv.addEventListener('pointermove', function (e) {
      var i = lineAt(e), n = count();
      var hover = i >= 0 && i < n ? i : -1;
      if (barDrag) {
        i = Math.max(0, Math.min(n - 1, i));
        barSel = [];
        for (var k = Math.min(barAnchor, i); k <= Math.max(barAnchor, i); k++) {
          barSel.push(k);
        }
        barCursor = i;
        refreshBarControls();
      }
      if (hover !== view.barHover || barDrag) {
        view.barHover = hover;
        drawBarView();
        drawMarks();
      }
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (t) {
      bv.addEventListener(t, function () { barDrag = false; });
    });
    bv.addEventListener('pointerleave', function () {
      if (!barDrag && view.barHover >= 0) {
        view.barHover = -1;
        drawBarView();
        drawMarks();
      }
    });
    bv.addEventListener('keydown', function (e) {
      var n = count(), i = barCursor;
      if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault();
        barSel = look(barModel()).map(function (l, k) { return k; });
        refreshBarControls();
        drawBarView();
        return;
      }
      var to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
      if (to === null) {
        return;
      }
      e.preventDefault();
      selectBar(Math.max(0, Math.min(n - 1, to)), { shiftKey: e.shiftKey });
      view.barHover = barCursor;          // (the line shows in the preview too)
      drawMarks();
    });
    bv.addEventListener('blur', function () {
      if (view.barHover >= 0) {
        view.barHover = -1;
        drawBarView();
        drawMarks();
      }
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
    swatch($('bar-color'), ls[0].color, ls.length === 1 ? 'Color of line ' + barSel[0] + ' of the bar' : 'Color of the selected lines of the bar');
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
    barResult(ls[0], barSel[0]);
  }
  // what line i of the bar (l: its color and color math) looks like over the
  // gradient, as the preview draws it
  function barResult(l, i) {
    var out = opt('bar-result');
    if (!out) {
      return;
    }
    if (!(l.cgadsub & 0x20)) {
      out.hidden = true;
      return;
    }
    var line = (barFirst() + i) & 0xff;
    var g = (state.grad ? L.stopColors(state.grad) : gradLineColors())[Math.min(223, line)];
    var c = 0, sub = (l.cgadsub & 0x80) !== 0, half = (l.cgadsub & 0x40) !== 0;
    for (var sh = 0; sh < 15; sh += 5) {        // (as preview.js blend: add or subtract, halve, clamp)
      var v = sub ? ((g >> sh) & 31) - ((l.color >> sh) & 31) : ((g >> sh) & 31) + ((l.color >> sh) & 31);
      if (half) {
        v >>= 1;
      }
      c |= (v < 0 ? 0 : v > 31 ? 31 : v) << sh;
    }
    out.hidden = false;
    out.querySelector('i').style.background = css(c);
    out.title = 'Line ' + i + ' of the bar over the gradient: ' + ColorPicker.hex(c) + ' (the color picked, ' + opLong(l.cgadsub) + ')';
  }
  function editSel(fn) {
    var bar = ensureBar();
    var ls = look(bar);
    barSel.forEach(function (i) {
      if (ls[i]) {
        fn(ls[i]);
      }
    });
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
  function refreshBar() {
    drawBarView();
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
    var colors = logoFreeColors(spr);
    var res = L.logoFromImage(lg.rgba, colors, lg.dither);
    lg.tiles = res.tiles;
    lg.palette = res.palette;
    lg.free = colors.length;
    res.palette.forEach(function (e) { cg[e.index] = e.color; });
  }

  // the colors a logo can have: what the menu doesn't keep, less the
  // sprites' (spr: spriteColors())
  function logoFreeColors(spr) {
    return L.logoColors(0).filter(function (i) { return !spr[i]; });
  }

  // The opened skin's logo as a picture (state.logoPic), for a skin that
  // doesn't have the picture it was made from (an old menu, a theme, a
  // skin from elsewhere): it can then be moved and dithered like a chosen
  // one. state.logo is a derived logo, which stays the opened one (tiles
  // null) until one of its settings changes; Reset logo goes back to that.
  // orig: SkinConv's info for an old menu or a theme, whose picture is the
  // logo with all its colors, before the conversion merged any.
  function deriveLogo(orig) {
    var tiles = null, cgram = null;
    if (orig && orig.logo) {
      tiles = orig.logo.tiles;
      cgram = orig.logo.cgram;
    } else {
      state.base.forEach(function (c) {
        if (c.id === 'LOGO' && c.payload.length === L.consts.LOGO_SIZE) {
          tiles = c.payload;      // (the last one is the menu's)
        }
      });
      cgram = baseMachine().cgram;
    }
    if (tiles && setLogoPic(tiles, cgram, orig && orig.merged || null)) {
      state.logo = derivedLogo();
    }
  }
  // state.logoPic from a logo (tiles, cgram); false for one without pixels
  function setLogoPic(tiles, cgram, merged) {
    if (tiles.length !== L.consts.LOGO_SIZE || cgram.length !== 256) {
      return false;
    }
    var rgba = L.logoToImage(tiles, cgram), seen = {}, colors = 0;
    for (var i = 0; i < rgba.length; i += 4) {
      var c = rgba[i] << 16 | rgba[i + 1] << 8 | rgba[i + 2];
      if (rgba[i + 3] && !seen[c]) {
        seen[c] = true;
        colors++;
      }
    }
    if (!colors) {
      return false;             // (a removed logo: nothing to move)
    }
    state.logoPic = { tiles: new Uint8Array(tiles), cgram: new Uint16Array(cgram), merged: merged, colors: colors,
                      rgba: rgba, levels: L.mipmaps({ w: 256, h: 56, data: rgba }) };
    return true;
  }
  function derivedLogo() {
    var lp = state.logoPic;
    return { derived: true, levels: lp.levels, src: null, tiles: null, palette: null, rgba: new Uint8Array(lp.rgba),
             dither: { dither: 'none', amount: 1 }, place: { x: 0, y: 0, scale: 1, smooth: false } };
  }
  // the logo is one the editor makes (from a picture, or none), not the
  // opened one
  function logoMade() {
    return !!state.logo && !(state.logo.derived && !state.logo.tiles);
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
      logoButtons();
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
    if (lg && lg.place) {
      ['x', 'y'].forEach(function (k) {
        var f = $('logo-' + k);
        if (document.activeElement !== f) {
          f.value = Math.round(lg.place[k]);
        }
      });
    }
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
    var opened = state.base.some(function (c) { return c.id === 'LOGO'; });
    var lp = state.logoPic;
    var merged = lg && lg.derived && lp && lp.merged;
    var free = merged && !lg.tiles ? logoFreeColors(spriteColors()).length : 0;
    $('logo-info').textContent = lg && lg.blank ? 'No logo: the gradient shows through.'
      : merged && !lg.tiles ? 'The logo as the menu shows this file: ' + (merged.colors - merged.free) + ' of its colors were ' +
        'merged into similar ones, because the menu now keeps their palette entries for the buttons. ' +
        (lp.colors <= free ? 'Made again, it gets all its ' + lp.colors + ' colors back: they fit.'
          : 'The original has ' + lp.colors + ' colors, and ' + free + ' are free for the logo: made again, it gets the ' + free +
            ' that suit it best, and a dithering hides the rest.')
      : lg && lg.derived && !lg.tiles ? 'The logo of the opened skin. Move it, resize it or choose a dithering to make it again, ' +
        'or choose a picture to replace it.'
      : lg && lg.palette ? 'Uses ' + lg.palette.length + ' of the ' + lg.free + ' colors free for the logo' +
        (merged ? ', made from the original logo (' + lp.colors + ' colors)' : '') +
        (!lg.levels && !lg.src ? '. Its picture isn\'t kept here, so it can\'t be moved or resized: choose a picture to change it.' : '')
      : !opened ? 'The built-in logo.'
      : state.logoHint ? 'The logo of the opened skin. To move or resize it, choose its picture again: it goes back where it was.'
      : 'The logo of the opened skin. Choose a picture to replace it.';
  }
  function logoButtons() {
    var lg = state.logo, untouched = !!(lg && lg.derived && !lg.tiles);
    $('logo-revert').disabled = !lg || untouched;
    $('logo-remove').disabled = !!(lg && lg.blank);
    $('logo-remake-row').hidden = !(untouched && state.logoPic.merged);
    if (untouched && state.logoPic.merged) {
      $('logo-remake').textContent = state.logoPic.colors <= logoFreeColors(spriteColors()).length ?
        'Make it from all its colors' : 'Make it from the original';
    }
  }
  function refreshLogo() {
    var lg = state.logo;
    logoBelow();
    logoButtons();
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
      'The part of the picture below the logo became the background' + (linked ? ', instead of sprites that move with the logo' : '') +
      (other ? ', replacing the background picture' : '') + '. It stands still: its movement is under Background.' }]);
  }
  // a picture for the logo (screen: a full screen, fitted to the screen and
  // not the logo frame, with the part below the frame as sprites)
  function openPicture(file, screen) {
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
        } else if (screen && !fits) {
          var sc = Math.min(256 / w, 224 / h);     // the whole picture on the screen, from its top
          state.logo.place = { x: Math.round((256 - w * sc) / 2), y: 0, scale: sc, smooth: true };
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
          dripsNotice();
        }
        var lp = state.logo.place;
        if (screen && lp.y + h * lp.scale > 56) {
          logoOverflowToSprites();
        }
        $('logo-info').textContent += again ? '. Placed and dithered as when the skin was saved.' :
          exact ? '' : '. The picture is ' + w + ' \u00d7 ' + h + ' pixels: ' + (!fits ?
          'it was made to fit the frame. Drag it or change its size.' : h > 56 ?
          'it is at 100%, from the top of the screen.' : 'it is at 100%.');
      };
      img.onerror = function () {
        $('logo-info').textContent = file.name + ' can\'t be opened as a picture: the browser can\'t read it.';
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
    ditherOptions($('logo-dither'), false);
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
  // dithering: None, then the methods in two groups, by the look they give
  // (smooth: the error spread to the neighbours; pattern: a fixed pattern)
  var DITHER_GROUPS = [['Smooth', /^(fs|atkinson|jjn|sierralite)$/], ['Pattern', /^(bayer\d|blue)$/]];
  function ditherOptions(sel, withLogo) {
    var n = L.DITHERS.length + (withLogo ? 1 : 0);
    if (sel.options.length === n) {
      return;
    }
    sel.innerHTML = '';
    if (withLogo) {
      sel.appendChild(el('option', { value: 'logo' }, 'As the logo'));
    }
    L.DITHERS.forEach(function (d) {
      if (!DITHER_GROUPS.some(function (g) { return g[1].test(d[0]); })) {
        sel.appendChild(el('option', { value: d[0] }, d[1]));
      }
    });
    DITHER_GROUPS.forEach(function (g) {
      var og = el('optgroup', { label: g[0] });
      L.DITHERS.forEach(function (d) {
        if (g[1].test(d[0])) {
          og.appendChild(el('option', { value: d[0] }, g[0] + ': ' + d[1]));
        }
      });
      sel.appendChild(og);
    });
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
    if (!logoMade()) {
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
    var groupOf = [], need = [];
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
      need[gi] = g.kind === 'kept' ? g.idx.length : k >= 0 && res.need ? res.need[k] : list.length;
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
    sprOut = { lay: lay, groupOf: groupOf, need: need, colors: res.colors, built: built, changed: changed,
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
      if (logoMade()) {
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
    img.onerror = function () {
      pics[pid].failed = true;  // (makes nothing: not waited for)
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
      var name = el('span', { class: 'spr-name', title: g.name }, g.name);
      li.appendChild(name);
      // the sprites shown, and how many of them a limit left out
      var want = sp && sprOut && sprOut.need ? sprOut.need[gi] || 0 : n;
      if (g.kind === 'pic' && !g.fromLogo && !picReady(g.pid)) {
        li.appendChild(el('span', { class: 'c5', title: 'Loading' }, '…'));
      } else if (n < want) {
        li.classList.add('short');
        li.appendChild(el('span', { class: 'c5 warn', title: (want - n) + ' of its ' + want + ' sprites are left out: see the limits below' },
                          n + ' of ' + want));
      } else {
        li.appendChild(el('span', { class: 'c5', title: n === 1 ? '1 sprite' : n + ' sprites' }, String(n)));
      }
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
      if (sp) {
        li.setAttribute('aria-current', gi === sp.sel ? 'true' : 'false');
      }
      li.addEventListener('keydown', function (e) {
        if (e.target !== li) {
          return;                         // (its buttons have their own keys)
        }
        if (e.key === 'Delete') {
          removeGroup(gi);
        } else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectGroup(gi);
          var again = $('spr-list').children[gi];
          if (again) {
            again.focus();
          }
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          var next = e.key === 'ArrowDown' ? li.nextElementSibling : li.previousElementSibling;
          if (next && next.tabIndex >= 0) {
            next.focus();
          }
        }
      });
      list.appendChild(li);
    });
    if (!groups.length) {
      list.appendChild(el('li', { class: 'spr-empty' }, 'No sprites yet. Add a picture, or drop one on the preview below the logo.'));
    }
    drawThumbs();
    refreshSprSel();
    sprInfo();
    logoBelow();
    $('spr-revert').disabled = !sp || !sprGroupsChanged();
    $('spr-drips').hidden = !dripsGone();
    if (notice && notice.kind === 'drips' && !dripsGone()) {
      setNotice(null);
    }
    refreshBg();
    checkLosses();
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
    var free = 0, sc = spriteColors(), fixedLogo = logoMade() ? null : S.logoColors(baseMachine());
    for (i = 192; i < 256; i++) {
      if ((i & 15) && !sc[i] && !(fixedLogo && fixedLogo[i])) {
        free++;
      }
    }
    var items = [
      { label: 'Sprites', text: lay.sprites.length + ' of ' + max + (hasBg ? ' (fewer with a background)' : ''),
        warn: !!(sprOut && sprOut.res && sprOut.res.cutSprites) },
      { label: 'Sprite graphics', text: t + ' of ' + (beyond ? S.consts.MAX_TILES : S.consts.PAGE0_TILES) + ' tiles of 8 \u00d7 8 pixels' +
        (hasBg ? ', the background\'s included' : ''),
        warn: !!(sprOut && sprOut.res && sprOut.res.droppedSprites) },
      { label: 'Colors left for sprites', text: String(free) },
      { more: true, label: 'Sprite palettes', text: '4-7 (the colors above; the only ones the selection bar can light up)' }
    ];
    if (beyond) {
      items.push({ more: true, label: 'Tiles', text: 'on sprite pages 0-2: beyond the first ' + S.consts.PAGE0_TILES +
                   ', each screen line can use one page' });
    }
    if (!hasBg) {
      var lp = {};
      for (i = 0; i < 224; i++) {
        lp[lay.pages[i] & 3] = true;
      }
      if (lp[1] || lp[2]) {
        items.push({ more: true, label: 'Sprite pages in use', text: Object.keys(lp).sort().join(', ') + ' (by lines)' });
      }
    }
    if (lost.length) {
      items.push({ warn: true, text: 'Lines ' + lost.join(', ') + ': more sprite tiles than the 34 the SNES draws' +
                   (hasBg ? ' (with the background at its fullest there)' : '') + ', so sprites lose parts there. ' +
                   'Fewer or smaller sprites on these lines' + (hasBg ? ', or more empty blocks in the background,' : '') + ' fix it.' });
    }
    if (sprOut && sprOut.keptCut) {
      items.push({ warn: true, text: 'With a background there is room for ' + max + ' sprites: the last ' + sprOut.keptCut +
                   ' are left out. Removing other sprites, or the background, brings them back.' });
    }
    if (sprOut && sprOut.res) {
      var r = sprOut.res;
      if (r.noColors) {
        items.push({ warn: true, text: 'Sprite palettes 4-7 have no colors left for the pictures. Removing ' +
                     (baseLayout().builtin && !dripsGone() ? 'the paint drips or other sprites' : 'other sprites') + ' frees colors.' });
      }
      if (r.cutSprites) {
        items.push({ warn: true, text: r.cutSprites + ' sprites of the pictures are left out: there is room for ' + max + ' in all. ' +
                     'Smaller pictures need fewer sprites.' });
      }
      if (r.droppedSprites) {
        items.push({ warn: true, text: r.droppedSprites + ' sprites are left out: the sprite tiles are full. ' +
                     'Smaller pictures, or pictures with more transparent parts, need fewer tiles.' });
      }
      if (!r.exact && r.sprites.length) {
        items.push({ text: 'Some colors were replaced with the nearest available match.' });
      }
    }
    var drips = baseLayout().builtin && (!state.spr || state.spr.groups.some(function (g) { return g.kind === 'kept'; }));
    if (drips && free < 15) {
      items.push({ text: 'Removing the built-in paint drips frees more colors.' });
    }
    statList($('spr-info'), items);
  }
  // a list of items ({ label, text, warn, more }) in a ul; the items with
  // more (how the hardware does it, for skin makers) go into a closed
  // "Hardware details" at the end, which stays open once opened
  function statList(ul, items) {
    var old = ul.querySelector('details.hw-more');
    var open = !!old && old.open;
    ul.innerHTML = '';
    var more = null;
    items.forEach(function (it) {
      var li = el('li', { class: it.warn ? 'warn' : '' });
      if (it.label) {
        li.appendChild(el('b', {}, it.label + ': '));
      }
      li.appendChild(document.createTextNode(it.text));
      if (it.more && !it.warn) {
        if (!more) {
          var d = el('details', { class: 'hw-more' });
          d.open = open;
          d.appendChild(el('summary', {}, 'Hardware details'));
          more = el('ul', {});
          d.appendChild(more);
        }
        more.appendChild(li);
      } else {
        ul.appendChild(li);
      }
    });
    if (more) {
      var wrap = el('li', { class: 'hw-more-item' });
      wrap.appendChild(more.parentNode);
      ul.appendChild(wrap);
    }
  }


  // ---- limits: what the hardware leaves out, wherever the change was made
  // (a background takes sprites, a logo the colors, a picture the tiles)

  var ICONS = {
    warn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.2v.3"/></svg>',
    info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.6v.3"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>'
  };
  function count(n, word) {
    return n + ' ' + word + (n === 1 ? '' : 's');
  }
  // { sprites (left out), blocks (of the background, left out), colors (the
  // pictures found no free colors), lines (ranges of screen lines where
  // sprites lose parts), lineCount (how many lines that is) }
  function losses() {
    var r = sprOut && sprOut.res;
    var bgPic = !!(state.spr && state.spr.bg && state.spr.bg.kind === 'pic');
    var load = sprOut ? sprOut.load : S.lineLoad(curLayout());
    function cut(l) { return l.lost || l.dropped; }
    return {
      sprites: (sprOut ? sprOut.keptCut : 0) + (r ? r.cutSprites + r.droppedSprites : 0),
      blocks: r && bgPic ? r.dropped.length : 0,
      colors: !!(r && r.noColors),
      lines: lineRanges(load, cut),
      lineCount: load.filter(cut).length
    };
  }
  // why sprites are left out, the first reason that applies
  function spriteWhy() {
    var r = sprOut && sprOut.res, bg = !!curLayout().bg;
    if (sprOut && (sprOut.keptCut || r && r.cutSprites)) {
      return (bg ? 'with a background there is room for ' : 'there is room for ') +
        (bg ? S.consts.MAX_SPRITES - S.consts.SBG_SPRITES : S.consts.MAX_SPRITES) + ' sprites';
    }
    var used = S.usedTiles(curLayout());
    for (var i = S.consts.PAGE0_TILES; i < S.consts.MAX_TILES; i++) {
      if (used[i]) {
        return 'no sprite tiles are left for the lines they are on (each line can use only one of the sprite pages)';
      }
    }
    return 'the sprite tiles are full';
  }
  // a picture is still being read (what it makes isn't known yet)
  function picsLoading() {
    var sp = state.spr;
    function loading(pid) {
      return !picReady(pid) && !(pics[pid] && pics[pid].failed);
    }
    return !!sp && (sp.groups.some(function (g) { return g.kind === 'pic' && !g.fromLogo && loading(g.pid); }) ||
                    !!sp.bg && sp.bg.kind === 'pic' && loading(sp.bg.pid));
  }
  // the status bar and the tool rail show what is left out, from any tool
  function showLimits(lo) {
    var parts = [];
    if (lo.sprites) {
      parts.push(count(lo.sprites, 'sprite') + ' left out');
    }
    if (lo.blocks) {
      parts.push(count(lo.blocks, 'background block') + ' left out');
    }
    if (lo.colors) {
      parts.push('No colors left for sprite pictures');
    }
    if (!parts.length && lo.lines.length) {
      parts.push('Sprites lose parts on some lines');
    }
    var chip = $('limit-chip');
    chip.hidden = !parts.length;
    chip.innerHTML = ICONS.warn;
    chip.appendChild(document.createTextNode(parts.join(' · ')));
    chip.title = 'Hardware limits reached: show the details';
    chip.dataset.part = lo.sprites || lo.colors || !lo.blocks ? 'spr' : 'bg';
    [['tab-sprites', 'Sprites', !!(lo.sprites || lo.colors || lo.lines.length)], ['tab-bg', 'Background', !!lo.blocks]].forEach(function (t) {
      var tab = opt(t[0]);
      if (tab) {
        tab.classList.toggle('limit', t[2]);
        if (t[2]) {
          tab.setAttribute('aria-label', t[1] + ' (limits reached)');
        } else {
          tab.removeAttribute('aria-label');
        }
      }
    });
  }
  // the tool with the details of the limits, scrolled to them
  function showLimitDetails(part) {
    showPart(part === 'bg' ? 'tab-bg' : 'tab-sprites');
    var ul = $(part === 'bg' ? 'bg-info' : 'spr-info');
    if (ul.offsetParent !== null) {
      ul.scrollIntoView({ block: 'nearest' });
    }
  }

  // the notice at the top of the panel: what the last change cost
  // elsewhere, said where it was made ({ kind, warn, text, actions: [{ label,
  // fn }], before: the undo step before that change, for its Undo })
  var notice = null;
  var addSpritePicture = null;  // (f): a picture file as new sprites (setupSprites)
  // the undo step before the change just made (it may not be a step yet)
  function stepBefore() {
    if (hpos < 0) {
      return undefined;
    }
    return sameSnapshot(snapshot(), steps[hpos]) ? steps[hpos - 1] : steps[hpos];
  }
  // Undo takes back just that change: nothing else came after it
  function undoesOnly(before) {
    return !!before && (steps[hpos] === before || steps[hpos - 1] === before);
  }
  function setNotice(n) {
    notice = n;
    var box = $('act-notice');
    box.innerHTML = '';
    box.hidden = !n;
    if (!n) {
      return;
    }
    box.className = 'act-notice' + (n.warn ? ' warn' : '');
    box.insertAdjacentHTML('beforeend', n.warn ? ICONS.warn : ICONS.info);
    var body = el('div', { class: 'act-body' });
    if (n.items) {
      // questions (notes with ask): each with its buttons; an answer closes them
      n.items.forEach(function (it) {
        body.appendChild(el('p', {}, it.text));
        var r = el('div', { class: 'act-actions' });
        (it.actions || (it.action ? [it.action] : [])).forEach(function (a) {
          var b = el('button', { type: 'button' }, a.label);
          b.addEventListener('click', function (e) {
            setNotice(null);
            a.fn(e);
          });
          r.appendChild(b);
        });
        body.appendChild(r);
      });
      box.appendChild(body);
      var x0 = el('button', { type: 'button', class: 'icon act-close', title: 'Dismiss', 'aria-label': 'Dismiss' });
      x0.innerHTML = ICONS.close;
      x0.addEventListener('click', function () { setNotice(null); });
      box.appendChild(x0);
      return;
    }
    body.appendChild(el('p', {}, n.text));
    var row = el('div', { class: 'act-actions' });
    var acts = n.actions.slice();
    if (undoesOnly(n.before)) {
      acts.unshift({ label: 'Undo', fn: function () {
        commit();
        if (steps[hpos - 1] === n.before) {
          undo();
        } else {
          setNotice(Object.assign({}, n, { before: undefined }));
        }
      } });
    }
    acts.forEach(function (a) {
      var b = el('button', { type: 'button' }, a.label);
      b.addEventListener('click', a.fn);
      row.appendChild(b);
    });
    if (acts.length) {
      body.appendChild(row);
    }
    box.appendChild(body);
    var x = el('button', { type: 'button', class: 'icon act-close', title: 'Dismiss', 'aria-label': 'Dismiss' });
    x.innerHTML = ICONS.close;
    x.addEventListener('click', function () { setNotice(null); });
    box.appendChild(x);
  }
  function lossNotice(lo, before) {
    var text = [];
    if (lo.sprites) {
      text.push(count(lo.sprites, 'sprite') + (lo.sprites === 1 ? ' is' : ' are') + ' left out: ' + spriteWhy() + '.');
    }
    if (lo.blocks) {
      text.push(count(lo.blocks, 'block') + ' of the background ' + (lo.blocks === 1 ? 'is' : 'are') + ' left out: the sprite tiles are full.');
    }
    if (lo.colors) {
      text.push('The sprite pictures found no colors: sprite palettes 4-7 are full.');
    }
    if (lo.lineCount) {
      text.push('Sprites lose parts on ' + (lo.lineCount === 1 ? 'line ' : 'lines ') + lo.lines.slice(0, 3).join(', ') +
                (lo.lines.length > 3 ? ' and more' : '') + ': more sprite tiles there than the SNES draws on a line.');
    }
    if (notice && notice.kind === 'loss' && notice.text === text.join(' ') && notice.before === before) {
      return;                   // (as it is: keep its buttons, and the focus on one)
    }
    var acts = [];
    if (state.spr && state.spr.bg && (lo.sprites || lo.lineCount)) {
      acts.push({ label: 'Remove background', fn: function () {
        flush();
        state.spr.bg = null;
        sprChanged(true);
      } });
    }
    if (lo.colors && baseLayout().builtin && !dripsGone()) {
      acts.push({ label: 'Remove paint drips', fn: function () {
        flush();
        state.spr.groups = state.spr.groups.filter(function (g) { return g.kind !== 'kept'; });
        sprChanged(true);
      } });
    }
    acts.push({ label: 'Show details', fn: function () { showLimitDetails(lo.sprites || lo.colors || lo.lineCount ? 'spr' : 'bg'); } });
    setNotice({ kind: 'loss', warn: true, text: text.join(' '), before: before, actions: acts });
  }
  // after the sprites were made: show the limits; if more is left out than
  // before, say so at once, wherever the change was made
  var lossPrev = null;          // the losses after the last change (null: none yet since New or Open)
  var lossLater = false;        // a check put off until the pointer is up
  function checkLosses() {
    var lo = losses();
    showLimits(lo);
    if (picsLoading()) {
      return;                   // (not known yet)
    }
    if (pointerDown && notice && notice.kind === 'loss') {
      lossLater = true;         // (in the middle of a drag: the notice follows when it ends)
      return;
    }
    lossLater = false;
    var prev = lossPrev;
    lossPrev = lo;
    var gone = !lo.sprites && !lo.blocks && !lo.colors && !lo.lineCount;
    var more = !!prev && (lo.sprites > prev.sprites || lo.blocks > prev.blocks || lo.colors && !prev.colors ||
                          lo.lineCount > prev.lineCount);
    if (gone) {
      if (notice && notice.kind === 'loss') {
        setNotice(null);
      }
    } else if (more) {
      lossNotice(lo, stepBefore());     // (this change is the cause now)
    } else if (notice && notice.kind === 'loss') {
      lossNotice(lo, notice.before);
    }
  }
  // the built-in paint drips: they go with the built-in logo, and come back
  // on their own (behind the other sprites)
  function dripsGone() {
    return !!state.spr && baseLayout().builtin && !state.spr.groups.some(function (g) { return g.kind === 'kept'; });
  }
  function restoreDrips() {
    if (!dripsGone()) {
      return;
    }
    flush();
    state.spr.groups = state.spr.groups.concat(initGroups());
    if (notice && notice.kind === 'drips') {
      setNotice(null);
    }
    sprChanged(true);
  }
  function dripsNotice() {
    setNotice({ kind: 'drips', text: 'The paint drips belong to the built-in logo, so they went with it.',
                actions: [{ label: 'Restore paint drips', fn: restoreDrips }] });
  }

  // ---- the background

  function speedText(v, pos, neg) {
    if (!v) {
      return 'Stopped';
    }
    var px = Math.abs(v) / 256;
    return (v > 0 ? pos : neg) + ', ' + Math.round(px * 60.0988 * 10) / 10 + ' pixels a second';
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
    var st = !bg ? 'No scrolling background yet. Choose a picture, or drop one on the button.' : bg.kind === 'kept' ? 'The background of the opened skin. ' + (state.bgHint ?
      'To move it or change its size, choose its picture again: it goes back where it was.' : 'Choose a picture to replace it.') :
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
      ['x', 'y'].forEach(function (k) {
        if (document.activeElement !== $('bg-' + k)) {
          $('bg-' + k).value = Math.round(bg.place[k]);
        }
      });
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
      items.push({ label: 'Blocks with pixels', text: (n + dropped) + ' of ' + showing + ' blocks of 32 \u00d7 32' +
                   (showing < 64 ? ' that can be on the screen' : '') });
      items.push({ label: 'Different blocks', text: (res ? res.blocks + (res.blocks > res.blocksPlaced ?
                   ', room for ' + res.blocksPlaced : '') : String(Object.keys(diff).length)) + ' (a block that repeats needs its tiles only once)',
                   warn: dropped > 0 });
      var pg = {};
      lay.bg.pages.forEach(function (v, r) {
        if (lay.bg.map.slice(8 * r, 8 * r + 8).some(Boolean)) {
          pg[v & 3] = true;
        }
      });
      if (Object.keys(pg).length > 1 || pg[1] || pg[2]) {
        items.push({ more: true, label: 'Sprite pages in use', text: Object.keys(pg).sort().join(', ') + ' (by rows of blocks)' });
      }
      if (res && res.hidden.length) {
        items.push({ more: true, label: 'Rows never on the screen', text: res.hidden.length + ' of 8, they need no tiles (dimmed in the picture)' });
      }
      if (dropped) {
        items.push({ warn: true, text: dropped + ' blocks are left out (marked in the picture): the sprite tiles are full. ' +
                     'A smaller repeat, or a picture with more transparent or repeating parts, needs fewer different blocks.' });
      }
      var load = sprOut ? sprOut.load : S.lineLoad(lay);
      var lost = lineRanges(load, function (l) { return l.lost || l.dropped; });
      if (lost.length) {
        items.push({ warn: true, text: 'Lines ' + lost.join(', ') + ': more sprite tiles than the SNES draws, with the sprites there ' +
                     '(see Sprites). More empty blocks in the background, or fewer sprites on these lines, fix it.' });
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
        $('bg-state').textContent = name + ' can\'t be opened as a picture: the browser can\'t read it.';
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
      var hx = Math.floor((e.clientX - r.left) * 512 / r.width);
      return { x: hx >> 1, hx: hx, y: Math.floor((e.clientY - r.top) * 224 / r.height) };
    }
    function dropping() {
      return ColorPicker.isOpen() || cv.classList.contains('cp-dropping');
    }
    cv.addEventListener('pointerdown', function (e) {
      if (dropping() || e.button) {
        return;
      }
      var p = at(e);
      var hit = assetAt(p.x, p.y, p.hx);
      if (!hit) {
        return;
      }
      showPart(hit.tab);
      if (hit.kind === 'bar') {
        selectBar(hit.line, null);        // (that line of the bar, in its tool)
        return;
      }
      if (hit.kind === 'text') {
        showTextRow(hit.palette);
        return;
      }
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
        var hit = dropping() ? null : assetAt(p.x, p.y, p.hx);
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
    cv.addEventListener('keydown', function (e) {
      var n = e.shiftKey ? 8 : 1;
      var dx = e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0;
      var dy = e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0;
      if ((dx || dy) && nudge(dx, dy)) {
        e.preventDefault();
      }
    });
  }
  // move what the open part places by (dx, dy) pixels: the logo's picture,
  // the selected sprites, the background's picture; false if there is none
  function nudge(dx, dy) {
    var part = shownPart();
    if (part === 'logo' && state.logo && state.logo.levels) {
      flush();
      state.logo.place.x += dx;
      state.logo.place.y += dy;
      placeChanged(false, 40);
      return true;
    }
    if (part === 'spr' && state.spr && state.spr.groups[state.spr.sel]) {
      flush();
      shiftGroup(state.spr.groups[state.spr.sel], dx, dy);
      sprChanged(false);
      return true;
    }
    var bg = state.spr && state.spr.bg;
    if (part === 'bg' && bg && bg.kind === 'pic') {
      flush();
      bg.place.x += dx;
      bg.place.y += dy;
      sprChanged(false);
      return true;
    }
    return false;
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
  // the line of the selection bar at screen pixel (x, y), or -1
  function barLineAt(x, y) {
    var regs = SkinScreens[view.screen].regs, i = y - barFirst();
    return x >= regs.winLeft && x <= regs.winRight && i >= 0 && i < look(barModel()).length ? i : -1;
  }
  // the text palette of the pixel at half-pixel column hx of line y (-1: no
  // text there); the screen's text layers as the preview draws them, kept
  // while the skin and the screen stay the same
  var textMemo = { cur: null, key: '', layers: null };
  function textPaletteAt(hx, y) {
    var key = view.screen + '/' + view.barLook;
    if (textMemo.cur !== cur || textMemo.key !== key) {
      textMemo = { cur: cur, key: key, layers: SkinPreview.textLayers(SkinScreens[view.screen], cur.m,
                                                                      { barVariant: view.barLook, scroll: view.scroll }) };
    }
    var p = SkinPreview.textPaletteAt(textMemo.layers, hx, y);
    return p === 4 ? -1 : p;          // (palette 4 can't be set on its own)
  }
  // the Text colors row of palette p, scrolled to and marked for a moment
  function showTextRow(p) {
    var rows = $('text-colors').tBodies[0].rows;
    for (var i = 0; i < rows.length; i++) {
      if (+rows[i].dataset.pal === p) {
        var row = rows[i];
        row.scrollIntoView({ block: 'nearest' });
        row.classList.remove('flash');
        void row.offsetWidth;           // (restart the mark)
        row.classList.add('flash');
        var b = row.querySelector('button.swatch');
        if (b) {
          b.focus({ preventScroll: true });
        }
      }
    }
  }
  function assetAt(x, y, hx) {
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
    var line = barLineAt(x, y);
    if (line >= 0) {
      return { tab: 'tab-bar', kind: 'bar', line: line, drag: false };
    }
    var pal = hx === undefined ? -1 : textPaletteAt(hx, y);
    if (pal >= 0) {
      return { tab: 'tab-text', kind: 'text', palette: pal, drag: false };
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
      if (f) {
        addSpritePicture(f);
      }
    });
    addSpritePicture = function (f) {
      loadPicture(f, function (pid, name) {
        if (!pid) {
          notes([{ warn: true, text: name + ' can\'t be opened as a picture: the browser can\'t read it.' }]);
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
    };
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
    $('logo-tospr').addEventListener('click', logoOverflowToSprites);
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
      setNotice({ kind: 'removed', text: 'Removed the scrolling background.', before: stepBefore(), actions: [] });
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
    ['x', 'y'].forEach(function (k) {
      $('bg-' + k).addEventListener('change', function () {
        var v = Math.round(+$('bg-' + k).value);
        var bg = state.spr && state.spr.bg;
        if (isFinite(v) && bg && bg.kind === 'pic') {
          bg.place[k] = v;
          sprChanged(true);
        }
      });
      $('logo-' + k).addEventListener('change', function () {
        var v = Math.round(+$('logo-' + k).value);
        if (isFinite(v) && state.logo && state.logo.levels) {
          state.logo.place[k] = v;
          placeChanged(true);
        }
      });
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
      return 'the color behind everything (the gradient sets it line by line)';
    }
    if ((i >= 36 && i <= 47) || (i >= 52 && i <= 63) || (i >= 65 && i <= 79)) {
      return 'the buttons';
    }
    if (i < 32 && k) {
      return 'text palette ' + (i >> 2) + ' (' + PALETTES[i >> 2].toLowerCase() + '), ' + shade[k] + (i >= 4 ? ' (also color ' + (16 * (i >> 2) + k) + ')' : '');
    }
    if (i < 128 && (i & 15) >= 1 && (i & 15) <= 3) {
      return 'text palette ' + (i >> 4) + ' (' + PALETTES[i >> 4].toLowerCase() + '), ' + shade[i & 15] + ' (also color ' + (4 * (i >> 4) + (i & 15)) + ')';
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
  // the Palette part: point at a color (or move with the arrow keys) to see
  // what it is for; a click (Enter, Space) edits it where that is done:
  // text colors in Text colors, color 0 in Gradient, the others here
  var palCursor = 0;
  function palInfo(i) {
    var c = cur.m.cgram[i];
    $('pal-info').textContent = 'Color ' + i + ' ($' + (i < 16 ? '0' : '') + i.toString(16).toUpperCase() + '): ' +
      ColorPicker.hex(c) + ' (' + (c & 31) + ', ' + ((c >> 5) & 31) + ', ' + (c >> 10) + ') – ' + paletteUse(i) + '.';
  }
  // the text palette and color (1 fill, 2 outline, 3 shade) of entry i, or null
  function textEntry(i) {
    if ((i >= 36 && i <= 47) || (i >= 52 && i <= 63) || (i >= 65 && i <= 79)) {
      return null;              // (the buttons)
    }
    var p = -1, k = 0;
    if (i < 32 && (i & 3)) {
      p = i >> 2;
      k = i & 3;
    } else if (i < 128 && (i & 15) >= 1 && (i & 15) <= 3) {
      p = i >> 4;
      k = i & 15;
    }
    if (p < 0) {
      return null;
    }
    return { p: p === 4 ? 1 : p, k: k };      // (palette 4 is palette 1's colors)
  }
  function editPaletteColor(i) {
    var cv = $('pal-canvas');
    if (i === 0) {
      showPart('tab-grad');
      notes([{ text: 'Color 0 is the gradient\'s: the menu sets it line by line. Its colors are edited here, in Gradient.' }]);
      return;
    }
    var t = textEntry(i);
    if (t) {
      showPart('tab-text');
      var b = textSwatches[t.p] && textSwatches[t.p][t.k];
      if (b) {
        b.scrollIntoView({ block: 'nearest' });
        b.click();
      }
      return;
    }
    var made = state.logo && state.logo.palette && state.logo.palette.some(function (e) { return e.index === i; }) ? 'the logo picture' :
      sprOut && sprOut.colors && sprOut.colors.some(function (e) { return e.index === i; }) ? 'a sprite picture' : '';
    pick(cv, function () { return cur.m.cgram[i]; }, function (c) {
      ensureCgram()[i] = c;
      palInfo(i);
    }, function () {
      palInfo(i);
      if (made) {
        notes([{ text: 'Color ' + i + ' comes from ' + made + ': changing that picture, or where it is, works its colors out again and ' +
                 'takes this one back.' }]);
      }
    });
  }
  function setupPalette() {
    var cv = $('pal-canvas');
    cv.tabIndex = 0;
    function entry(e) {
      var r = cv.getBoundingClientRect();
      var x = Math.floor((e.clientX - r.left) * 16 / r.width), y = Math.floor((e.clientY - r.top) * 16 / r.height);
      return x >= 0 && x < 16 && y >= 0 && y < 16 ? y * 16 + x : -1;
    }
    function show(i) {
      if (i === palHover) {
        return;
      }
      palHover = i;
      drawPalette();
      if (i >= 0) {
        palInfo(i);
      }
    }
    cv.addEventListener('pointermove', function (e) { show(entry(e)); });
    cv.addEventListener('pointerleave', function () {
      if (document.activeElement !== cv) {
        show(-1);
      }
    });
    cv.addEventListener('click', function (e) {
      var i = entry(e);
      if (i >= 0) {
        palCursor = i;
        editPaletteColor(i);
      }
    });
    cv.addEventListener('focus', function () { show(palCursor); });
    cv.addEventListener('blur', function () { show(-1); });
    cv.addEventListener('keydown', function (e) {
      var d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -16, ArrowDown: 16, Home: -(palCursor & 15), End: 15 - (palCursor & 15),
                PageUp: -128, PageDown: 128 }[e.key];
      if (d !== undefined) {
        e.preventDefault();
        palCursor = Math.max(0, Math.min(255, palCursor + d));
        palHover = -2;          // (show it again)
        show(palCursor);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        editPaletteColor(palCursor);
      }
    });
  }

  // ---------------------------------------------------------------------
  // opening a skin

  // a new document from a skin file (handle: the file to save it to, where
  // the page can write files), or from a project file (handle: that file);
  // false if it is neither. orig: SkinConv's info, for a skin converted
  // from an old menu or a theme (see deriveLogo)
  function openBytes(bytes, name, handle, orig) {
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
    var left = leaving();
    var settings = L.readEdit(p.chunks);
    reset(name, p.chunks.filter(function (c) { return c.id !== L.EDIT_ID; }).map(function (c) {
      return { id: c.id, version: c.version, payload: new Uint8Array(c.payload) };
    }));
    state.doc.handle = handle || null;
    var report = L.apply(L.machine(), bytes);
    var n = [{ text: 'Opened ' + name + (settings ? ', made with this editor.' : '.') }];
    if (settings) {
      useSettings(settings, n);
      var t = pictureNote();
      if (t) {
        n.push({ text: t });
      }
    }
    if (!state.logoHint) {
      deriveLogo(orig);
    }
    report.forEach(function (c) {
      if (!c.applied && c.id !== L.EDIT_ID) {
        var part = { CGEN: 'colors', FONT: 'font', LOGO: 'logo', GRAD: 'gradient', CRSR: 'selection bar',
                     OAMT: 'sprites', SCRL: 'scrolling background' }[c.id];
        n.push({ warn: true, text: 'The menu will skip one part of this file (' + (part ? 'its ' + part : 'an unknown kind') +
                 '): a kind or version it doesn\'t know, or the wrong size. The editor keeps it in the file as it is.',
                 detail: c.id + ' at byte ' + c.offset });
      }
    });
    if (p.end < bytes.length) {
      n.push({ warn: true, text: 'The last ' + (bytes.length - p.end) + ' bytes of the file don\'t belong to the skin, so they are left out.' });
    }
    refreshAll();
    evaluate();                         // (with what refreshAll worked out)
    state.doc.saved = cur.bytes;        // as the editor writes it
    commit();
    var ln = leftBehind(left);
    if (ln) {
      n.push(ln);
    }
    notes(n);
    return true;
  }

  // an old menu ROM (64 KB: v0.1.7d to v1.12.x, stock or themed) or a theme
  // file of ludufre's fork (.thm), converted into a skin as the menu does
  // when one is chosen as a skin (skinconv.js, the same as the firmware's
  // src/skinconv.c), and opened as a new skin file
  function openOld(bytes, name, font) {
    var C = window.SkinConv;
    var conv = [], skin = null, what = '', menu = false, why = '', info = {};
    var pic = pictureType(bytes);
    if (pic) {
      // (Open is for skins; a picture goes into one of the parts)
      var file = new File([bytes], name, { type: pic });
      notes([{ ask: true, text: name + ' is a picture, not a skin file. Put it in this skin:', actions: [
        { label: 'Use as logo', fn: function () { showPart('tab-logo'); openPicture(file); } },
        { label: 'Use as full screen', fn: function () { showPart('tab-logo'); openPicture(file, true); } },
        { label: 'Add as sprites', fn: function () { showPart('tab-sprites'); addSpritePicture(file); } },
        { label: 'Use as background', fn: function () { showPart('tab-bg'); openBgPicture(file); } }
      ] }]);
      return false;
    }
    if (C && bytes.length === 65536) {
      menu = true;
      var v = C.detect(bytes);
      if (!v) {
        why = 'a menu ROM (64 KB) of a version the editor doesn\'t know';
      } else {
        try {
          skin = C.convert(bytes, v, conv, { font: font, info: info, dropEmptySprites: true });
          what = 'an old menu ROM' + (String(v.name || '').trim() ? ', ' + String(v.name).trim() : '');
        } catch (e) {
          why = 'a menu ROM whose graphics aren\'t where its version keeps them, so it may be damaged (' + e.message + ')';
        }
      }
    } else if (C && bytes.length >= 8 && String.fromCharCode.apply(null, bytes.subarray(0, 8)) === 'FXTHEME1') {
      skin = C.convertTheme(bytes, conv, { info: info });
      what = 'a theme file';
      why = skin ? '' : 'a theme file with nothing the menu can use, or a damaged one';
    }
    if (!skin) {
      notes([{ warn: true, text: name + ' can\'t be opened: ' + (why ? 'it is ' + why + '.' :
               'the editor opens skins (.skin), its projects (.skinproj), old menu ROMs (menu.bin, m3nu.bin) and themes (.thm), ' +
               'and this file is none of them.') }]);
      return false;
    }
    lastLeft = null;
    if (!openBytes(skin, name.replace(/\.[^.]*$/, '') + '.skin', null, info)) {
      return false;
    }
    state.doc.opened = state.doc.saved; // (as converted: New or Open over it puts nothing aside)
    state.doc.saved = null;             // not a skin file yet: save it as one
    var n = [{ text: 'Converted ' + name + ' (' + what + ') into a skin, the same way the menu does. ' +
               'Save it to keep it as a skin file.' }];
    if (info.droppedSprites) {
      n.push({ text: 'Left out its ' + info.droppedSprites + ' sprite' + (info.droppedSprites === 1 ? '' : 's') +
               ' without pixels: the old menu still lists ' + (info.droppedSprites === 1 ? 'it' : 'them') +
               ', but ' + (info.droppedSprites === 1 ? 'its graphics are' : 'their graphics are') + ' empty, so ' +
               (info.droppedSprites === 1 ? 'it showed' : 'they showed') + ' nothing.' });
    }
    var m = info.merged;
    conv.forEach(function (t) {
      if (!(m && /^Logo: .*merged/.test(t))) {
        n.push({ text: t });
      }
    });
    if (m) {
      // (the converter's note on it, as a warning: it changes the look)
      n.push({ warn: true, text: 'The logo lost colors: ' + m.colors + ' of them are in palette entries the menu now keeps for ' +
               'the buttons, and ' + (m.free ? 'only ' + m.free : 'no') + ' free ones were left, so ' + (m.colors - m.free) +
               ' were merged into similar colors (up to ' + m.worst.toFixed(1) + ' of 31 steps apart). The menu does the same ' +
               'when this file is chosen as a skin. The Logo part can make it again from the original, with dithering.',
               action: { label: 'Show the logo', fn: function () { showPart('tab-logo'); } } });
    }
    if (menu) {
      n.push(font ? { text: 'With the theme\'s font, for plain ASCII, the window frames, the ellipsis and the bullet; all other characters come from the built-in font.',
                      action: { label: 'Leave the font out', fn: function () { openOld(bytes, name, false); } } }
                  : { text: 'The theme\'s font is left out, so the menu keeps its built-in one: many themes made with the old theme editor have a damaged font.',
                      action: { label: 'Use the theme\'s font', fn: function () { openOld(bytes, name, true); } } });
    }
    if (lastLeft) {
      n.push(lastLeft);
    }
    notes(n);
    update();
    return true;
  }

  // a picture file the browser can read, by its first bytes: its type, or null
  function pictureType(b) {
    function at(i, s) {
      return b.length >= i + s.length && String.fromCharCode.apply(null, b.subarray(i, i + s.length)) === s;
    }
    return at(0, '\x89PNG') ? 'image/png' : b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg'
      : at(0, 'GIF8') ? 'image/gif' : at(0, 'RIFF') && at(8, 'WEBP') ? 'image/webp' : null;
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
        n.push({ text: 'The gradient was changed elsewhere after this editor saved it, so its stops were read from the gradient itself.' });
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
  // the pictures a skin made with this editor came from aren't in the file:
  // what that means for each part it made of them (null: no such part)
  function pictureNote() {
    var again = [];
    if (state.logoHint && state.base.some(function (c) { return c.id === 'LOGO'; })) {
      again.push('the logo');
    }
    if (state.bgHint && baseLayout().lay.bg) {
      again.push('the background');
    }
    var spr = !!state.sprHint && !baseLayout().builtin && baseLayout().lay.sprites.length > 0;
    if (!again.length && !spr) {
      return null;
    }
    return 'A skin file doesn\'t keep the pictures it was made from.' +
      (again.length ? ' To move or resize ' + again.join(' or ') + ', choose its picture again: it goes back where it was.' : '') +
      (spr ? ' The sprites can still be moved; to resize them, add their pictures again.' : '') +
      ' A project file (Save project) keeps the pictures.';
  }
  function validStop(s) {
    return s && typeof s.line === 'number' && s.line >= 0 && s.line < 224 && typeof s.color === 'number' &&
      (!s.curve || L.CURVES[s.curve]);
  }

  function refreshAll() {
    makeSprites();
    if (logoMade() && state.spr) {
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
      setLook(SkinScreens[view.screen].barVariant);   // (as the menu shows that screen)
    });
    $('active-bar').addEventListener('change', function () {
      setLook($('active-bar').checked ? 1 : 0);
    });
    $('sbg-play').addEventListener('click', function () {
      view.play = !view.play;
      playButton();
      startAnimation();
    });
    playButton();               // (paused from the start under reduced motion)
    var cmp = $('compare');
    function compareOn(e) { e.preventDefault(); view.compare = true; cmp.setAttribute('aria-pressed', 'true'); update(); }
    function compareOff() { if (view.compare) { view.compare = false; cmp.setAttribute('aria-pressed', 'false'); update(); } }
    cmp.setAttribute('aria-pressed', 'false');
    cmp.addEventListener('mousedown', compareOn);
    cmp.addEventListener('touchstart', compareOn);
    ['mouseup', 'mouseleave', 'touchend', 'touchcancel', 'blur'].forEach(function (t) { cmp.addEventListener(t, compareOff); });
    // the keyboard: held as long as Space or Enter is
    cmp.addEventListener('keydown', function (e) {
      if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
        compareOn(e);
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
      }
    });
    cmp.addEventListener('keyup', function (e) {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        compareOff();
      }
    });
    ColorPicker.setEyedropperSource($('preview'));
    if (window.ResizeObserver) {
      // the strip is as high as the preview, line for line
      new ResizeObserver(function () { update(); }).observe($('preview'));
    }

    $('new').addEventListener('click', function () {
      commit();
      var left = leaving();
      var name = freshName();
      reset(name);
      notes([]);
      refreshAll();
      state.doc.saved = cur.bytes;
      commit();
      var ln = leftBehind(left, 'Started a new skin.');
      if (ln) {
        notes([ln]);
      }
    });
    $('aside-chip').addEventListener('click', offerAside);
    // the same work in another window: both write the same browser storage
    var otherSaid = false;
    window.addEventListener('storage', function (e) {
      if (e.key === STORE_KEY && e.newValue && !otherSaid) {
        otherSaid = true;
        notes([{ warn: true, text: 'The skin editor is open in another window too. Both keep their work in the same place, ' +
                 'so after a reload a window shows the work of the one changed last. Save the skin, or the project, to keep this one.' }]);
      }
    });
    $('spr-drips').addEventListener('click', restoreDrips);
    $('limit-chip').addEventListener('click', function () { showLimitDetails($('limit-chip').dataset.part); });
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
      window.addEventListener(t, function () {
        pointerDown = false;
        if (lossLater) {
          setTimeout(checkLosses);    // (after the drag's last change)
        }
      }, true);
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
      if (logoMade()) {
        makeLogo();
      }
      refreshAll();
    });

    // gradient
    function moveAll(e, dir) { strip.moveAll(dir * (e.shiftKey ? 8 : 1)); refreshGradSel(); }
    $('grad-add').addEventListener('click', function () {
      if (!strip.add()) {
        notes([{ text: 'Every line of the gradient has a stop already.' }]);
      }
    });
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
        setLook(r.value === 'active' ? 1 : 0);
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
      drawBarView();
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
      var text = 'Removed the logo: the logo area shows the gradient.';
      if (dropped) {
        text += ' The paint drips belong to the built-in logo, so they went with it.';
      } else if (linked) {
        text += ' The sprites made from the logo picture went with it.';
      }
      if (logoBg()) {
        text += ' The background made of its overflow stays (see Background).';
      }
      setNotice({ kind: dropped ? 'drips' : 'removed', text: text, before: stepBefore(),
                  actions: dropped ? [{ label: 'Restore paint drips', fn: restoreDrips }] : [] });
    });
    // the logo of an old menu made again from its original (as a change
    // of the dithering does, with the dithering it has)
    $('logo-remake').addEventListener('click', function () {
      if (state.logo && state.logo.derived) {
        placeChanged(true);
      }
    });
    $('logo-revert').addEventListener('click', function () {
      if (state.logo) {
        var base = baseMachine();
        if (state.cgram && state.logo.palette) {
          state.logo.palette.forEach(function (e) { state.cgram[e.index] = base.cgram[e.index]; });
        }
        state.logo = state.logoPic ? derivedLogo() : null;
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
    setupBarView();
    setupLineStrip();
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
    if (!reopened()) {          // (the draft is the skin put aside: it is open)
      offerAside();
    }
  }

  init();

  // for the app (app/app.js): its own file handling and window title
  window.SkinEditor = {
    bytes: function () { evaluate(); return cur.bytes; },   // the skin file as it is now
    redraw: function () {       // (a tab switched: the sprite frame, the strips and the marks follow it)
      if (notice && notice.kind === 'drips' && !shown('tab-logo') && !shown('tab-sprites')) {
        setNotice(null);        // (about the logo and the sprites; Restore paint drips stays in Sprites)
      }
      if (cur) {
        view.line = -1;
        view.barHover = -1;
        if (shown('tab-grad') && gradSel < 0 && gradStops()) {
          gradSel = 0;
          strip.selected = 0;
          refreshGradSel();
        }
        draw();
        strip.draw();
      }
    },
    name: fileName,
    setName: function (n) { $('file-name').value = n; save(); },
    open: openBytes,            // (bytes, name, handle): false if not a skin or project
    project: projectBytes,      // the project file as it is now
    projectName: projectName,
    projectSaved: projectSaved, // (name): the project was written to that file
    downloadProject: downloadProject,
    note: function (text, warn) { notes([{ text: text, warn: !!warn }]); },
    notes: notes,               // ([{ text, warn, action: { label, fn } }])
    usePicture: function (file, part) {   // (file, 'logo' | 'sprites' | 'bg'): a dropped or pasted picture
      if (part === 'logo' || part === 'screen') {
        showPart('tab-logo');
        openPicture(file, part === 'screen');
      } else if (part === 'sprites') {
        showPart('tab-sprites');
        addSpritePicture(file);
      } else {
        showPart('tab-bg');
        openBgPicture(file);
      }
    },
    part: function () {         // the part shown: 'logo', 'sprites', 'bg' or ''
      return shown('tab-logo') ? 'logo' : shown('tab-sprites') ? 'sprites' : shown('tab-bg') ? 'bg' : '';
    },
    empty: function () { return !!cur && !cur.bytes.length; },  // nothing to save: the built-in skin
    changed: function () { evaluate(); return !same(cur.bytes, state.doc.saved); },  // differs from the file as opened or saved
    projectStale: projectStale,
    picturesUnsaved: picturesUnsaved,   // pictures that no saved project holds (a skin file doesn't keep them)
    limits: function () {       // what the limit chip says ('' if no limit is reached)
      var chip = $('limit-chip');
      return chip.hidden ? '' : chip.textContent;
    },
    doc: function () { return state.doc; },
    saved: function (bytes) {   // the document was written as bytes
      state.doc.saved = bytes;
      save();
      notify();
    },
    download: download
  };
})();
