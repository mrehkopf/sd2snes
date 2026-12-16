/*
 * gradientstrip.js: the background gradient as a strip of the screen's
 * lines (beside the preview, line for line) with its color stops as handles.
 *
 *   new GradientStrip(canvas, { colors, stops, edit, changed, selected, pick })
 *
 * colors():   the color of each line (224), for the strip
 * stops():    the stops to show, sorted by line (null: the gradient can't be
 *             shown as stops)
 * edit():     the stops to change, in the same order (the editor makes its
 *             own copy the first time)
 * changed(final): after a change (final: not in the middle of a drag)
 * selected(i): stop i was selected (-1: none)
 * pick(i):    stop i was double-clicked (open its color)
 * mark():     optional: { from, to, color }, lines to bracket at the strip's
 *             left edge (the selection bar's), or null
 * armed():    optional: false while a click should only bring up the
 *             gradient's tool (the page does that), not add or select a stop
 *
 * Click the strip: a new stop there. Drag a stop: move it; with Shift: all
 * stops. Drag a stop away to the side, or press Delete: remove it. Up/Down
 * move the selected stop by a line (Shift: all; Page Up/Down: 8 lines);
 * Insert adds a stop (add()).
 */
function GradientStrip(canvas, o) {
  'use strict';
  var LINES = 224;
  var self = this;
  var cssW = canvas.clientWidth || 60, cssH = canvas.clientHeight || 448;
  var BAND = 26;                // gradient band; handles to the right of it
  var REMOVE_DIST = 36;         // this far beside the strip, a drag removes the stop
  var drag = null;
  this.selected = -1;

  function lineH() { return cssH / LINES; }
  function yOf(line) { return (line + 0.5) * lineH(); }
  function lineAt(y) { return Math.max(0, Math.min(LINES - 1, Math.floor(y / lineH()))); }
  function css(c) { return ColorPicker.css(c); }

  function resize() {
    var dpr = window.devicePixelRatio || 1;
    cssW = canvas.clientWidth || cssW;
    cssH = canvas.clientHeight || cssH;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  this.draw = function () {
    var dpr0 = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round((canvas.clientWidth || cssW) * dpr0) ||
        canvas.height !== Math.round((canvas.clientHeight || cssH) * dpr0)) {
      resize();
    }
    var dpr = canvas.width / cssW;
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    var colors = o.colors();
    var h = lineH();
    for (var y = 0; y < LINES; y++) {
      ctx.fillStyle = css(colors[y]);
      ctx.fillRect(0, y * h, BAND, h + 0.5);
    }
    var mk = o.mark && o.mark();
    if (mk) {
      // a bracket over the band: a bar down its left edge with short ends
      var top = Math.max(0, mk.from) * h, bot = Math.min(LINES, mk.to + 1) * h;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, top - 1, 9, bot - top + 2);
      ctx.fillStyle = mk.color;
      ctx.fillRect(1, top, 3, bot - top);
      ctx.fillRect(1, top, 7, 1.5);
      ctx.fillRect(1, bot - 1.5, 7, 1.5);
    }
    var stops = o.stops();
    if (!stops) {
      return;
    }
    stops.forEach(function (s, i) {
      var removing = drag && drag.removing && drag.index === i;
      var sel = i === self.selected;
      var ly = yOf(s.line);
      var yy = Math.max(7, Math.min(cssH - 7, ly));      // the handle stays inside the strip
      ctx.globalAlpha = removing ? 0.3 : 1;
      if (sel) {
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, ly);
        ctx.lineTo(BAND, ly);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(BAND + 1, ly);
      ctx.lineTo(BAND + 10, yy - 6);
      ctx.lineTo(cssW - 2, yy - 6);
      ctx.lineTo(cssW - 2, yy + 6);
      ctx.lineTo(BAND + 10, yy + 6);
      ctx.closePath();
      ctx.fillStyle = css(s.color);
      ctx.fill();
      ctx.lineWidth = sel ? 2.5 : 1;
      ctx.strokeStyle = sel ? '#ffcc00' : '#000';
      ctx.stroke();
      if (s.curve === 'flat' && i + 1 < stops.length) {
        // a flat stretch with a hard edge at the next stop: a step mark
        ctx.strokeStyle = sel ? '#ffcc00' : '#888';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cssW - 9, yy + 8);
        ctx.lineTo(cssW - 9, yy + 11);
        ctx.lineTo(cssW - 4, yy + 11);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (drag && drag.index === i && drag.moved) {
        ctx.font = '11px system-ui, sans-serif';
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = '#000';
        ctx.lineWidth = 3;
        var t = removing ? 'remove' : String(s.line);
        ctx.strokeText(t, 2, yy - 4);
        ctx.fillText(t, 2, yy - 4);
      }
    });
  };

  function hit(x, y) {
    var stops = o.stops();
    if (!stops || x < BAND - 2) {
      return -1;
    }
    var best = -1, bd = 8;
    stops.forEach(function (s, i) {
      var d = Math.abs(Math.max(7, Math.min(cssH - 7, yOf(s.line))) - y);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  }

  function atLine(line) {
    var stops = o.stops();
    for (var i = 0; stops && i < stops.length; i++) {
      if (stops[i].line === line) {
        return i;
      }
    }
    return -1;
  }

  function select(i) {
    self.selected = i;
    o.selected(i);
    self.draw();
  }

  // sort the stops by line; returns the new index of stop object s
  function sortStops(stops, s) {
    stops.sort(function (a, b) { return a.line - b.line; });
    return stops.indexOf(s);
  }

  // a new stop at a line, with the color the line has and the curve of the
  // stop above it: its index
  function addAt(line) {
    var stops = o.edit();
    var above = null;
    stops.forEach(function (x) { if (x.line <= line) { above = x; } });
    var s = { line: line, color: o.colors()[line], curve: above ? above.curve : 'linear' };
    stops.push(s);
    var i = sortStops(stops, s);
    o.changed(true);
    return i;
  }

  function pos(e) {
    var r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  canvas.addEventListener('pointerdown', function (e) {
    var shown = o.stops();
    if (!shown || e.button > 0 || o.armed && !o.armed()) {
      return;
    }
    var p = pos(e);
    var i = hit(p.x, p.y);
    if (i < 0) {
      i = atLine(lineAt(p.y));    // the band, on a line with a stop: that stop
    }
    if (i < 0) {
      i = addAt(lineAt(p.y));
      shown = o.stops();
    }
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* not a real pointer */ }
    canvas.focus();
    drag = {
      index: i, y0: p.y, all: e.shiftKey, moved: false, removing: false,
      lines: shown.map(function (x) { return x.line; })
    };
    select(i);
  });
  canvas.addEventListener('pointermove', function (e) {
    var p = pos(e);
    if (!drag) {
      canvas.style.cursor = !o.stops() ? 'default' : hit(p.x, p.y) >= 0 ? 'ns-resize' : 'copy';
      return;
    }
    var dy = Math.round((p.y - drag.y0) / lineH());
    var away = o.stops().length > 1 && !drag.all && (p.x < -REMOVE_DIST || p.x > cssW + REMOVE_DIST);
    if (dy === 0 && !drag.moved && !away) {
      return;               // a click: select only, change nothing
    }
    drag.moved = true;
    var stops = o.edit();
    if (drag.all) {
      var lo = Math.min.apply(null, drag.lines), hi = Math.max.apply(null, drag.lines);
      dy = Math.max(-lo, Math.min(LINES - 1 - hi, dy));
      stops.forEach(function (x, k) { x.line = drag.lines[k] + dy; });
    } else {
      stops[drag.index].line = Math.max(0, Math.min(LINES - 1, drag.lines[drag.index] + dy));
      drag.removing = away;
    }
    o.changed(false);
  });
  function end() {
    if (!drag) {
      return;
    }
    var d = drag;
    drag = null;
    if (!d.moved) {
      self.draw();
      return;
    }
    var stops = o.edit();
    if (d.removing) {
      stops.splice(d.index, 1);
      select(-1);
    } else {
      select(sortStops(stops, stops[d.index]));
    }
    o.changed(true);
  }
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('dblclick', function (e) {
    var p = pos(e);
    var i = hit(p.x, p.y);
    if (i < 0) {
      i = atLine(lineAt(p.y));
    }
    if (i >= 0) {
      o.pick(i);
    }
  });
  canvas.addEventListener('keydown', function (e) {
    if (o.stops() && (e.key === 'Insert' || e.key === '+')) {
      e.preventDefault();
      self.add();
      return;
    }
    if (!o.stops() || self.selected < 0) {
      return;
    }
    var step = { ArrowUp: -1, ArrowDown: 1, PageUp: -8, PageDown: 8 }[e.key] || 0;
    if (step) {
      e.preventDefault();
      if (e.shiftKey) {
        self.moveAll(step);
      } else {
        self.moveOne(self.selected, step);
      }
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && o.stops().length > 1) {
      e.preventDefault();
      self.remove(self.selected);
    }
  });

  // a new stop where it helps most: halfway to the next stop below the one
  // selected, or else in the middle of the widest gap (the screen's edges
  // count). Selects it; false if every line has a stop.
  this.add = function () {
    var stops = o.stops();
    if (!stops) {
      return false;
    }
    var lines = stops.map(function (x) { return x.line; });
    var bounds = [-1].concat(lines, [LINES]);
    var best = null;
    for (var k = 0; k < bounds.length - 1; k++) {
      var gap = bounds[k + 1] - bounds[k];
      var mine = self.selected >= 0 && bounds[k] === lines[self.selected];
      if (gap > 1 && (mine || !best || !best.mine && gap > best.gap)) {
        best = { gap: gap, mine: mine, line: bounds[k] + Math.floor(gap / 2) };
        if (mine) {
          break;
        }
      }
    }
    if (!best) {
      return false;
    }
    select(addAt(best.line));
    return true;
  };

  // move all stops by dy lines, as far as they fit
  this.moveAll = function (dy) {
    var stops = o.edit();
    var keep = self.selected >= 0 ? stops[self.selected] : null;
    var lo = Math.min.apply(null, stops.map(function (x) { return x.line; }));
    var hi = Math.max.apply(null, stops.map(function (x) { return x.line; }));
    dy = Math.max(-lo, Math.min(LINES - 1 - hi, dy));
    stops.forEach(function (x) { x.line += dy; });
    if (keep) {
      self.selected = stops.indexOf(keep);
    }
    o.changed(true);
    self.draw();
  };
  this.moveOne = function (i, dy) {
    var stops = o.edit();
    var s = stops[i];
    s.line = Math.max(0, Math.min(LINES - 1, s.line + dy));
    select(sortStops(stops, s));
    o.changed(true);
  };
  this.remove = function (i) {
    var stops = o.edit();
    if (stops.length > 1) {
      stops.splice(i, 1);
      select(Math.min(i, stops.length - 1));    // (the next one, so Delete and the arrows go on working)
      o.changed(true);
    }
  };
  this.select = select;
  window.addEventListener('resize', function () { resize(); self.draw(); });
  resize();
}
