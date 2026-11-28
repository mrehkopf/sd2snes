/*
 * colorpicker.js: the skin editor's color picker, the same in every browser.
 *
 *   ColorPicker.open(anchor, color, { onInput, onDone, skinColors })
 *
 * color is BGR555 (the SNES's 15 bits). The picker shows saturation and
 * value in a square, the hue in a bar, red, green and blue as 0-31 (the
 * steps the SNES has), the color as #rrggbb, the color it started with
 * (click it to go back), saved colors (kept in the browser), the colors of
 * the skin (skinColors) and the last ones picked, and can take a color from
 * the preview (ColorPicker.setEyedropperSource(canvas)). onInput(color)
 * follows every change; onDone(color) comes when the picker closes (a click
 * outside, Enter or the close button); Escape goes back to the color it
 * started with.
 */
var ColorPicker = (function () {
  'use strict';

  var SAVED_KEY = 'sd2snes-skineditor-colors';
  var MAX_SAVED = 32;
  var MAX_RECENT = 12;
  var SV = 168, HUE_W = 18;

  var panel, svCanvas, hueCanvas, sliders = [], numbers = [], hexInput, oldSwatch, newSwatch;
  var savedBox, skinBox, recentBox, dropperBtn;
  var hsv = [0, 0, 0];          // the picker's own position (floats), so the hue
  var color = 0;                // stays where it is at grey and black
  var start = 0;
  var opts = null;
  var recent = [];
  var dropperSource = null, dropping = false;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) {
      e.className = cls;
    }
    if (text !== undefined) {
      e.textContent = text;
    }
    return e;
  }
  function c5to8(c) { return (c << 3) | (c >> 2); }
  function rgb5(c) { return [c & 31, (c >> 5) & 31, (c >> 10) & 31]; }
  function from5(r, g, b) { return (r & 31) | ((g & 31) << 5) | ((b & 31) << 10); }
  function css(c) {
    var v = rgb5(c);
    return 'rgb(' + c5to8(v[0]) + ',' + c5to8(v[1]) + ',' + c5to8(v[2]) + ')';
  }
  function hex(c) {
    return '#' + rgb5(c).map(function (v) {
      var x = c5to8(v);
      return (x < 16 ? '0' : '') + x.toString(16);
    }).join('');
  }

  // HSV (h 0-360, s and v 0-1) <-> RGB (0-1)
  function hsvToRgb(h, s, v) {
    var f = function (n) {
      var k = (n + h / 60) % 6;
      return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    };
    return [f(5), f(3), f(1)];
  }
  function rgbToHsv(r, g, b) {
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    var h = 0;
    if (d) {
      if (mx === r) {
        h = 60 * (((g - b) / d) % 6);
      } else if (mx === g) {
        h = 60 * ((b - r) / d + 2);
      } else {
        h = 60 * ((r - g) / d + 4);
      }
    }
    return [(h + 360) % 360, mx ? d / mx : 0, mx];
  }
  function fromHsv() {
    var c = hsvToRgb(hsv[0], hsv[1], hsv[2]);
    return from5(Math.round(c[0] * 31), Math.round(c[1] * 31), Math.round(c[2] * 31));
  }
  function hsvFromColor(c, keepHue) {
    var v = rgb5(c);
    var x = rgbToHsv(v[0] / 31, v[1] / 31, v[2] / 31);
    if (keepHue && (x[1] === 0 || x[2] === 0)) {
      x[0] = hsv[0];
    }
    if (keepHue && x[2] === 0) {
      x[1] = hsv[1];
    }
    hsv = x;
  }

  function loadSaved() {
    try {
      var a = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]');
      return Array.isArray(a) ? a.filter(function (c) { return typeof c === 'number'; }).slice(0, MAX_SAVED) : [];
    } catch (e) {
      return [];
    }
  }
  function storeSaved(a) {
    try {
      localStorage.setItem(SAVED_KEY, JSON.stringify(a));
    } catch (e) {
      // no storage: the saved colors last until the page closes
    }
    savedFallback = a;
  }
  var savedFallback = null;
  function saved() {
    var a = loadSaved();
    return a.length || !savedFallback ? a : savedFallback;
  }

  function build() {
    panel = el('div', 'cp-panel');
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Color');
    var top = el('div', 'cp-top');
    svCanvas = el('canvas', 'cp-sv');
    svCanvas.width = SV;
    svCanvas.height = SV;
    hueCanvas = el('canvas', 'cp-hue');
    hueCanvas.width = HUE_W;
    hueCanvas.height = SV;
    top.appendChild(svCanvas);
    top.appendChild(hueCanvas);
    var side = el('div', 'cp-side');
    var cmp = el('div', 'cp-compare');
    oldSwatch = el('button', 'cp-old');
    oldSwatch.type = 'button';
    oldSwatch.title = 'The color before: click to go back to it';
    newSwatch = el('div', 'cp-new');
    cmp.appendChild(newSwatch);
    cmp.appendChild(oldSwatch);
    side.appendChild(cmp);
    ['R', 'G', 'B'].forEach(function (name, i) {
      var row = el('label', 'cp-chan');
      row.appendChild(el('span', '', name));
      var s = el('input');
      s.type = 'range';
      s.min = 0;
      s.max = 31;
      var n = el('input');
      n.type = 'number';
      n.min = 0;
      n.max = 31;
      s.addEventListener('input', function () { setChannel(i, +s.value); });
      n.addEventListener('input', function () { setChannel(i, Math.max(0, Math.min(31, Math.round(+n.value || 0)))); });
      row.appendChild(s);
      row.appendChild(n);
      sliders.push(s);
      numbers.push(n);
      side.appendChild(row);
    });
    hexInput = el('input', 'cp-hex');
    hexInput.type = 'text';
    hexInput.spellcheck = false;
    hexInput.title = '#rrggbb (rounded to the 32 steps per component of the SNES)';
    hexInput.addEventListener('input', function () { applyHex(false); });
    hexInput.addEventListener('change', function () { applyHex(true); });
    side.appendChild(hexInput);
    dropperBtn = el('button', 'cp-dropper', 'Pick from the preview');
    dropperBtn.type = 'button';
    dropperBtn.addEventListener('click', function () {
      dropping = !dropping;
      dropperBtn.classList.toggle('on', dropping);
      if (dropperSource) {
        dropperSource.classList.toggle('cp-dropping', dropping);
      }
    });
    side.appendChild(dropperBtn);
    top.appendChild(side);
    panel.appendChild(top);

    function shelf(title, extra) {
      var box = el('div', 'cp-shelf');
      var head = el('div', 'cp-shelf-head');
      head.appendChild(el('span', '', title));
      if (extra) {
        head.appendChild(extra);
      }
      panel.appendChild(head);
      panel.appendChild(box);
      return box;
    }
    var add = el('button', 'cp-add', '+ Save this color');
    add.type = 'button';
    add.addEventListener('click', function () {
      var a = saved().filter(function (c) { return c !== color; });
      a.unshift(color);
      storeSaved(a.slice(0, MAX_SAVED));
      shelves();
    });
    savedBox = shelf('Saved colors', add);
    skinBox = shelf('In this skin');
    recentBox = shelf('Recent');
    var foot = el('div', 'cp-foot');
    var done = el('button', 'cp-done', 'Done');
    done.type = 'button';
    done.addEventListener('click', function () { close(true); });
    foot.appendChild(el('span', 'cp-hint', 'Saved colors: right-click (or Shift+click) removes one.'));
    foot.appendChild(done);
    panel.appendChild(foot);
    document.body.appendChild(panel);

    oldSwatch.addEventListener('click', function () { set(start, false); });
    drag(svCanvas, function (x, y) {
      hsv[1] = Math.max(0, Math.min(1, x / SV));
      hsv[2] = Math.max(0, Math.min(1, 1 - y / SV));
      set(fromHsv(), true);
    });
    drag(hueCanvas, function (x, y) {
      hsv[0] = Math.max(0, Math.min(359.999, y / SV * 360));
      set(fromHsv(), true);
    });
    document.addEventListener('pointerdown', function (e) {
      if (panel.hidden || panel.contains(e.target) || (opts && opts.anchor && opts.anchor.contains(e.target))) {
        return;
      }
      if (dropping && dropperSource && e.target === dropperSource) {
        return;           // handled by the eyedropper
      }
      close(true);
    }, true);
    document.addEventListener('keydown', function (e) {
      if (panel.hidden) {
        return;
      }
      if (e.key === 'Escape') {
        set(start, false);
        close(true);
      } else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
        close(true);
      }
    });
  }

  function drag(canvas, fn) {
    canvas.addEventListener('pointerdown', function (e) {
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* not a real pointer */ }
      var r = canvas.getBoundingClientRect();
      var move = function (ev) {
        fn((ev.clientX - r.left) * canvas.width / r.width, (ev.clientY - r.top) * canvas.height / r.height);
      };
      move(e);
      var up = function () {
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up);
      };
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', up);
    });
  }

  // the color typed as #rrggbb (or #rgb); a full one is taken at once,
  // anything else is put back when the field is left
  function applyHex(leaving) {
    var m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hexInput.value.trim());
    if (m && (m[1].length === 6 || leaving)) {
      var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
      var c = from5(parseInt(h.slice(0, 2), 16) >> 3, parseInt(h.slice(2, 4), 16) >> 3, parseInt(h.slice(4, 6), 16) >> 3);
      if (c !== color) {
        set(c, false);
      }
    } else if (leaving) {
      show();
    }
  }

  function setChannel(i, v) {
    var c = rgb5(color);
    c[i] = v;
    set(from5(c[0], c[1], c[2]), false);
  }

  // a new color; fromHsvPos: from the square or the bar (keep hsv as it is)
  function set(c, fromHsvPos) {
    if (!fromHsvPos) {
      hsvFromColor(c, true);
    }
    color = c;
    show();
    if (opts && opts.onInput) {
      opts.onInput(color);
    }
  }

  function show() {
    var v = rgb5(color);
    sliders.forEach(function (s, i) { s.value = v[i]; });
    numbers.forEach(function (n, i) { if (document.activeElement !== n) { n.value = v[i]; } });
    if (document.activeElement !== hexInput) {
      hexInput.value = hex(color);
    }
    newSwatch.style.background = css(color);
    oldSwatch.style.background = css(start);
    drawSv();
    drawHue();
  }

  function drawSv() {
    var ctx = svCanvas.getContext('2d');
    var pure = hsvToRgb(hsv[0], 1, 1);
    ctx.fillStyle = 'rgb(' + pure.map(function (x) { return Math.round(x * 255); }).join(',') + ')';
    ctx.fillRect(0, 0, SV, SV);
    var g = ctx.createLinearGradient(0, 0, SV, 0);
    g.addColorStop(0, '#fff');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, SV, SV);
    g = ctx.createLinearGradient(0, 0, 0, SV);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, '#000');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, SV, SV);
    var x = hsv[1] * SV, y = (1 - hsv[2]) * SV;
    ctx.lineWidth = 2;
    ctx.strokeStyle = hsv[2] > 0.6 && hsv[1] < 0.5 ? '#000' : '#fff';
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, 2 * Math.PI);
    ctx.stroke();
  }
  function drawHue() {
    var ctx = hueCanvas.getContext('2d');
    var g = ctx.createLinearGradient(0, 0, 0, SV);
    for (var i = 0; i <= 6; i++) {
      var c = hsvToRgb(i * 60, 1, 1);
      g.addColorStop(i / 6, 'rgb(' + c.map(function (x) { return Math.round(x * 255); }).join(',') + ')');
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, HUE_W, SV);
    var y = hsv[0] / 360 * SV;
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1;
    ctx.fillRect(0, y - 2, HUE_W, 4);
    ctx.strokeRect(0.5, y - 2.5, HUE_W - 1, 5);
  }

  function swatches(box, list, removable) {
    box.innerHTML = '';
    if (!list.length) {
      box.appendChild(el('span', 'cp-empty', removable ? 'none yet' : '–'));
    }
    list.forEach(function (c) {
      var b = el('button', 'cp-swatch');
      b.type = 'button';
      b.style.background = css(c);
      b.title = hex(c) + '  (' + rgb5(c).join(', ') + ')';
      b.addEventListener('click', function (e) {
        if (removable && e.shiftKey) {
          remove(c);
        } else {
          set(c, false);
        }
      });
      if (removable) {
        b.addEventListener('contextmenu', function (e) {
          e.preventDefault();
          remove(c);
        });
      }
      box.appendChild(b);
    });
  }
  function remove(c) {
    storeSaved(saved().filter(function (x) { return x !== c; }));
    shelves();
  }
  function shelves() {
    swatches(savedBox, saved(), true);
    swatches(skinBox, (opts && opts.skinColors) || [], false);
    swatches(recentBox, recent, false);
  }

  function place(anchor) {
    panel.hidden = false;
    var r = anchor.getBoundingClientRect();
    var w = panel.offsetWidth, h = panel.offsetHeight;
    var x = r.left, y = r.bottom + 6;
    if (x + w > window.innerWidth - 8) {
      x = Math.max(8, window.innerWidth - 8 - w);
    }
    if (y + h > window.innerHeight - 8) {
      y = r.top - 6 - h;
      if (y < 8) {
        y = Math.max(8, window.innerHeight - 8 - h);
      }
    }
    panel.style.left = x + 'px';
    panel.style.top = y + 'px';
  }

  function open(anchor, c, options) {
    if (!panel) {
      build();
    }
    if (!panel.hidden) {
      close(true);
    }
    opts = options || {};
    opts.anchor = anchor;
    start = color = c & 0x7fff;
    hsvFromColor(color, false);
    shelves();
    show();
    place(anchor);
  }

  function close(commit) {
    if (!panel || panel.hidden) {
      return;
    }
    if (document.activeElement === hexInput) {
      applyHex(true);           // what was typed counts, also without Enter
    }
    panel.hidden = true;
    dropping = false;
    dropperBtn.classList.remove('on');
    if (dropperSource) {
      dropperSource.classList.remove('cp-dropping');
    }
    var o = opts;
    opts = null;
    if (commit && color !== start) {
      recent = [color].concat(recent.filter(function (x) { return x !== color; })).slice(0, MAX_RECENT);
    }
    if (o && o.onDone) {
      o.onDone(color);
    }
  }

  // take colors from a canvas (the preview) while the eyedropper is on
  function setEyedropperSource(canvas) {
    dropperSource = canvas;
    canvas.addEventListener('click', function (e) {
      if (!dropping || !panel || panel.hidden) {
        return;
      }
      var r = canvas.getBoundingClientRect();
      var x = Math.floor((e.clientX - r.left) * canvas.width / r.width);
      var y = Math.floor((e.clientY - r.top) * canvas.height / r.height);
      var d = canvas.getContext('2d').getImageData(x, y, 1, 1).data;
      set(from5(d[0] >> 3, d[1] >> 3, d[2] >> 3), false);
      dropping = false;
      dropperBtn.classList.remove('on');
      canvas.classList.remove('cp-dropping');
    });
  }

  return {
    open: open,
    close: close,
    isOpen: function () { return !!panel && !panel.hidden; },
    setEyedropperSource: setEyedropperSource,
    css: css,
    hex: hex
  };
})();
