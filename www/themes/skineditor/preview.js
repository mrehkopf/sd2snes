/*
 * preview.js: draws the sd2snes menu screen with a skin, line by line, the
 * way the SNES PPU does with the menu's video setup.
 *
 *   SkinPreview.render(screen, m[, options])
 *       -> { width: 512, height: 224, rgba: Uint8ClampedArray }
 *
 * screen:  one entry of SkinScreens (screens.js): tilemaps, HDMA tables and
 *          a few PPU registers of a menu screen
 * m:       the video state after SkinLib.apply() (skinlib.js)
 * options: { barYl, barVariant } instead of the screen's selection bar
 *
 * Every line is 512 half-pixels wide: the menu always runs in hi-res (mode
 * 5 below the logo, mode 3 with pseudo-hires in the logo lines), so a line
 * of mode 3 comes out as 256 pixels, each twice.
 *
 * Written from hardware documentation: fullsnes by nocash
 * (problemkaputt.de/fullsnes.htm), the SNESdev wiki (snes.nesdev.org/wiki)
 * and anomie's register notes (the superfamicom.org wiki pages "Registers",
 * "Sprites", "Backgrounds", "Windows", "Rendering the Screen"). The menu's
 * register setup is in snes/main.asm (video_init), snes/dma.asm
 * (setup_hdma), snes/reset.asm (NMI) and snes/skin.asm.
 *
 * No DOM: works in the browser (global SkinPreview) and in node.
 */
(function (global) {
  'use strict';

  var W = 512, LINES = 224;

  // the menu's video setup (snes/main.asm video_init, setup_224;
  // snes/memmap.inc)
  var TM_TS = 0x13;             // BG1, BG2 and OBJ on the main and sub screen
  var CGWSEL = 0x10;            // math only inside the color window, fixed color
  var OBSEL_PAGE0 = 0x61;       // 16x16 + 32x32 sprites, tiles at $2000
  var OBJ_SMALL = 16, OBJ_LARGE = 32;   // OBSEL size 3 (fullsnes: OBSEL)

  // bytes of one HDMA unit, as offsets from the B-bus address, per transfer
  // mode 0-4 (fullsnes: DMAPx "Transfer Unit Select")
  var UNITS = [[0], [0, 1], [0, 0], [0, 0, 1, 1], [0, 1, 2, 3]];

  function lib() {
    return global.SkinLib || require('./skinlib.js');
  }

  function unbase64(s) {
    var bin = typeof atob === 'function' ? atob(s) : Buffer.from(s, 'base64').toString('binary');
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  // -----------------------------------------------------------------------
  // PPU registers: the ones the menu's HDMA tables write, with the
  // write-twice mechanisms

  function Ppu(regs, cgram) {
    this.mode = 3;
    this.hofs = [0, regs.bg2hofs];      // BG2HOFS is set once (video_init)
    this.vofs = [0, 0];
    this.ofsLatch = 0;                  // shared by all BGnxOFS registers
    this.hofsLatch = 0;                 // shared by the BGnHOFS registers
    this.cgram = new Uint16Array(cgram);
    this.cgadd = 0;
    this.cgLow = 0;
    this.cgHigh = false;
    this.tm = TM_TS;
    this.ts = TM_TS;
    this.cgadsub = 0;
    this.fixed = 0;                     // COLDATA, BGR555
  }

  Ppu.prototype.write = function (reg, v) {
    var n;
    switch (reg) {
      case 0x05:                        // BGMODE (8x8 tiles: the menu's setting)
        this.mode = v & 7;
        break;
      case 0x0d:
      case 0x0f:
        // SNESdev wiki, BGnHOFS: (value << 8) | (bgofs_latch & ~7) |
        // (bghofs_latch & 7), 10 bits used
        n = (reg - 0x0d) >> 1;
        this.hofs[n] = ((v << 8) | (this.ofsLatch & ~7) | (this.hofsLatch & 7)) & 0x3ff;
        this.ofsLatch = v;
        this.hofsLatch = v;
        break;
      case 0x0e:
      case 0x10:
        // SNESdev wiki, BGnVOFS: (value << 8) | bgofs_latch
        n = (reg - 0x0e) >> 1;
        this.vofs[n] = ((v << 8) | this.ofsLatch) & 0x3ff;
        this.ofsLatch = v;
        break;
      case 0x21:                        // CGADD: also restarts the byte pair
        this.cgadd = v;
        this.cgHigh = false;
        break;
      case 0x22:
        // SNESdev wiki, CGDATA: the first write is latched, the second one
        // writes the word and moves on to the next color
        if (this.cgHigh) {
          this.cgram[this.cgadd] = ((v << 8) | this.cgLow) & 0x7fff;
          this.cgadd = (this.cgadd + 1) & 0xff;
        } else {
          this.cgLow = v;
        }
        this.cgHigh = !this.cgHigh;
        break;
      case 0x2c:
        this.tm = v;
        break;
      case 0x2d:
        this.ts = v;
        break;
      case 0x31:
        this.cgadsub = v;
        break;
      case 0x32:
        // COLDATA: bits 5-7 pick the channels (R, G, B) that take bits 0-4
        if (v & 0x20) { this.fixed = (this.fixed & ~0x001f) | (v & 31); }
        if (v & 0x40) { this.fixed = (this.fixed & ~0x03e0) | ((v & 31) << 5); }
        if (v & 0x80) { this.fixed = (this.fixed & ~0x7c00) | ((v & 31) << 10); }
        break;
    }
  };

  // -----------------------------------------------------------------------
  // HDMA, direct mode (fullsnes: "HDMA Table Formats"). The tables are
  // loaded at the start of the frame (V=0); each visible line's transfer
  // happens in the HBlank before it (anomie, superfamicom.org "Timing"), so
  // the first unit already applies to screen line 0.

  function Channel(mode, reg, table) {
    this.unit = UNITS[mode];
    this.reg = reg;
    this.t = table;
  }
  Channel.prototype.start = function () {
    this.pos = 0;
    this.count = this.t[this.pos++] || 0;
    this.done = this.count === 0;         // 00h: off for the rest of the frame
    this.transfer = true;
  };
  // one line: $01-$80 transfer one unit and wait count-1 lines, $81-$FF
  // transfer a unit on each of count-$80 lines (repeat mode)
  Channel.prototype.step = function (ppu) {
    if (this.done) {
      return;
    }
    if (this.transfer) {
      for (var k = 0; k < this.unit.length; k++) {
        ppu.write(this.reg + this.unit[k], this.t[this.pos++] || 0);
      }
    }
    this.count = (this.count - 1) & 0xff;
    if ((this.count & 0x7f) === 0) {
      this.count = this.t[this.pos++] || 0;
      this.done = this.count === 0;
      this.transfer = true;
    } else {
      this.transfer = (this.count & 0x80) !== 0;
    }
  };

  // -----------------------------------------------------------------------
  // Backgrounds: color index (0 = transparent) and tile priority of BG n
  // for each half-pixel column of line y.
  // Mode 3: BG1 8bpp, BG2 4bpp, 8x8 tiles, 256 pixels; both halves of a
  // pixel show the same BG pixel. Mode 5: BG1 4bpp, BG2 2bpp, tiles 16
  // half-pixels wide (tile, tile+1), the sub screen shows the even
  // half-pixels, the main screen the odd ones (anomie, superfamicom.org
  // "Backgrounds", Mode 5); horizontal scroll counts in full pixels
  // (fullsnes: "Hires Notes"). The first line of the frame is never shown,
  // so screen line y shows BG line y + 1 + VOFS (SNESdev wiki, BGnVOFS).
  // Palettes: 8bpp uses CGRAM directly, 4bpp pal*16, 2bpp pal*4.

  function bgLine(ppu, vram, map, chr, n, y, col, pri) {
    var hires = ppu.mode === 5;
    var bpp = hires ? (n ? 2 : 4) : (n ? 4 : 8);
    var tileWords = bpp * 4;
    var row = (y + 1 + ppu.vofs[n]) & 0x3ff;
    var mapRow = map + ((row >> 3) & 31) * 32;      // 32x32 tilemap
    var hofs = ppu.hofs[n];
    for (var c = 0; c < W; c++) {
      var px, e, x;
      if (hires) {
        px = (c + 2 * hofs) & 0x7ff;
        e = vram[mapRow + ((px >> 4) & 31)];
        x = px & 15;
        if (e & 0x4000) {                           // h-flip: the whole 16
          x = 15 - x;
        }
      } else {
        px = ((c >> 1) + hofs) & 0x3ff;
        e = vram[mapRow + ((px >> 3) & 31)];
        x = px & 7;
        if (e & 0x4000) {
          x = 7 - x;
        }
      }
      var fy = e & 0x8000 ? 7 - (row & 7) : row & 7;
      var tile = ((e & 0x3ff) + (x >> 3)) & 0x3ff;
      var a = chr + tile * tileWords + fy;
      var bit = 7 - (x & 7);
      var idx = 0;
      // bitplanes in pairs, a word per row, pairs 8 words apart
      for (var p = 0; p < bpp >> 1; p++) {
        var w = vram[(a + 8 * p) & 0x7fff];
        idx |= (((w >> bit) & 1) | ((w >> (bit + 7)) & 2)) << (2 * p);
      }
      col[c] = idx === 0 ? 0 : bpp === 8 ? idx : ((e >> 10) & 7) * (1 << bpp) + idx;
      pri[c] = (e >> 13) & 1;
    }
  }

  // -----------------------------------------------------------------------
  // Sprites of line y: color index (128-255, 0 = none) and priority for
  // each of the 256 pixels.
  // Range (anomie, superfamicom.org "Sprites"; SNESdev wiki "Sprites"):
  // from sprite 0 (no priority rotation: $2103 bit 7 is never set), the
  // first 32 sprites on the line with -size < X < 256 count, a sprite at
  // X = -256 as if at X = 0; the rest are dropped (range over).
  // Time: from the last sprite in range back to the first, each sprite's
  // 8-pixel slivers left to right on the screen (after flipping), only those
  // with -8 < X < 256, up to 34 (time over); so the lowest sprites lose
  // their slivers first.
  // Draw order: the lowest sprite is in front, whatever its priority bits;
  // its priority alone decides against the BGs.
  // OAM Y: sprites show one line below Y, and the first line of the frame
  // is hidden, so a sprite starts on screen line Y (SNESdev wiki
  // "Sprites"); Y wraps, so sprites can come in at the top.

  function objLine(oam, vram, obsel, y, col, pri) {
    col.fill(0);
    var base = (obsel & 7) << 13;
    var page2 = (((obsel >> 3) & 3) + 1) << 12;      // tiles 256-511
    var range = [];
    for (var i = 0; i < 128; i++) {
      var hi = (oam[512 + (i >> 2)] >> ((i & 3) * 2)) & 3;
      var size = hi & 2 ? OBJ_LARGE : OBJ_SMALL;
      var x = oam[i * 4] | ((hi & 1) << 8);
      x = x >= 256 ? x - 512 : x;                   // 9 bits, signed
      if (((y - oam[i * 4 + 1]) & 0xff) >= size || (x === -256 ? 0 : x) <= -size) {
        continue;
      }
      if (range.length === 32) {
        break;                                      // range over
      }
      range.push({ i: i, x: x, size: size });
    }
    var slivers = 0;
    for (var j = range.length - 1; j >= 0 && slivers < 34; j--) {
      i = range[j].i;
      x = range[j].x;
      size = range[j].size;
      var attr = oam[i * 4 + 3];
      var r = (y - oam[i * 4 + 1]) & 0xff;
      if (attr & 0x80) {
        r = size - 1 - r;                           // v-flip
      }
      var tile = oam[i * 4 + 2] | ((attr & 1) << 8);
      var pal = 128 + ((attr >> 1) & 7) * 16;
      var prio = (attr >> 4) & 3;
      for (var k = 0; k < size >> 3 && slivers < 34; k++) {
        var sx = (x === -256 ? 0 : x) + 8 * k;
        if (sx <= -8 || sx >= 256) {
          continue;
        }
        slivers++;
        // the sliver's tile: columns and rows wrap within the 16x16 grid of
        // the sprite's own table (anomie, superfamicom.org "Sprites")
        var tc = attr & 0x40 ? (size >> 3) - 1 - k : k;
        var t = (((tile >> 4) + (r >> 3)) & 15) << 4 | ((tile + tc) & 15);
        var a = (base + (t << 4) + (tile & 0x100 ? page2 : 0) + (r & 7)) & 0x7fff;
        var w0 = vram[a], w1 = vram[(a + 8) & 0x7fff];
        for (var p = 0; p < 8; p++) {
          var dx = x + 8 * k + p;
          if (dx < 0 || dx > 255) {
            continue;
          }
          var bit = attr & 0x40 ? p : 7 - p;
          var idx = ((w0 >> bit) & 1) | ((w0 >> (bit + 7)) & 2) |
                    (((w1 >> bit) & 1) << 2) | (((w1 >> (bit + 7)) & 2) << 2);
          if (idx) {
            // fetched from the highest sprite down: the lowest one lands last
            col[dx] = pal + idx;
            pri[dx] = prio;
          }
        }
      }
    }
  }

  // -----------------------------------------------------------------------
  // Color math with the fixed color (fullsnes: "SNES PPU Color-Math";
  // SNESdev wiki "Color math"): add or subtract per channel, optionally
  // halve, then clamp to 0-31.

  function blend(c, f, sub, half) {
    var out = 0;
    for (var sh = 0; sh < 15; sh += 5) {
      var a = (c >> sh) & 31, b = (f >> sh) & 31;
      var v = sub ? a - b : a + b;
      if (half) {
        v >>= 1;
      }
      out |= (v < 0 ? 0 : v > 31 ? 31 : v) << sh;
    }
    return out;
  }

  // the color window: WOBJSEL = $20 (video_init) enables window 1 alone for
  // it, not inverted; inside is left <= x <= right, empty if left > right
  // (fullsnes: "SNES PPU Window"). CGWSEL regions (SNESdev wiki, CGWSEL):
  // 0 nowhere, 1 outside the window, 2 inside, 3 everywhere.
  function region(sel, inside) {
    return sel === 3 || (sel === 1 && !inside) || (sel === 2 && inside);
  }

  // the 8-bit value of each 5-bit level, from SkinLib.toRgb, at the
  // master brightness (fullsnes INIDISP: N = 1..15 scales by (N + 1) / 16,
  // 0 is black)
  function levels(Lib, bright) {
    var lv = new Uint8Array(32);
    for (var c = 0; c < 32; c++) {
      lv[c] = Lib.toRgb(bright ? (c * (bright + 1)) >> 4 : 0)[0];
    }
    return lv;
  }

  // -----------------------------------------------------------------------

  function render(screen, m, options) {
    var o = options || {};
    var Lib = lib();
    var regs = screen.regs;
    var barYl = o.barYl === undefined ? screen.barYl : o.barYl;
    var variant = o.barVariant === undefined ? screen.barVariant : o.barVariant;

    // VRAM: what the skin wrote, plus the screen's BG1 and BG2 tilemaps
    var vram = new Uint16Array(m.vram);
    var maps = unbase64(screen.tilemaps);
    for (var i = 0; i + 1 < maps.length; i += 2) {
      vram[(regs.tilemapsAt + (i >> 1)) & 0x7fff] = maps[i] | (maps[i + 1] << 8);
    }

    // the sprites, with the scrolling background at o.scroll (the menu
    // starts at 0, 0; SkinLib.sbgAdvance gives the next frame's position)
    var spr = Lib.sbgFrame(m, o.scroll || { x: 0, y: 0 });

    // HDMA channels 0-6 in channel order (fullsnes: channel 0 first); the
    // gradient, the bar and the sprite mask (TM/TS) come from the skin
    // (SkinLib)
    var bars = Lib.barTables(m, variant, barYl);
    var chans = screen.hdma.slice().sort(function (a, b) { return a.ch - b.ch; }).map(function (h) {
      var t = h.ch === 1 ? Lib.gradTable(m) : h.ch === 2 ? Lib.objmaskTable(m) :
        h.ch === 5 ? bars[0] : h.ch === 6 ? bars[1] : unbase64(h.table);
      return new Channel(h.mode, h.reg, t);
    });

    // the registers keep their values from one frame to the next (the fixed
    // color above the bar, CGRAM entries the gradient writes): play the
    // tables through once before the frame that is drawn
    var ppu = new Ppu(regs, m.cgram);
    var frame = function (draw) {
      chans.forEach(function (c) { c.start(); });
      for (var y = 0; y < LINES; y++) {
        for (var k = 0; k < chans.length; k++) {
          chans[k].step(ppu);
        }
        if (draw) {
          drawLine(y);
        }
      }
    };

    var rgba = new Uint8ClampedArray(W * LINES * 4);
    var lv = levels(Lib, regs.brightness & 15);
    var bg1 = new Uint8Array(W), bg1p = new Uint8Array(W);
    var bg2 = new Uint8Array(W), bg2p = new Uint8Array(W);
    var obj = new Uint8Array(256), objp = new Uint8Array(256);
    var winL = regs.winLeft, winR = regs.winRight;

    // the front pixel of half-pixel column c on the screen with layers
    // mask (TM or TS): its color index, and in front.layer the CGADSUB bit
    // that enables math on it. Order for modes 3 and 5 (SNESdev wiki BGMODE
    // table; anomie, superfamicom.org "Backgrounds"): OBJ 3, BG1 high,
    // OBJ 2, BG2 high, OBJ 1, BG1 low, OBJ 0, BG2 low, backdrop (color 0;
    // also on the sub screen in hi-res, fullsnes: "Hires Notes").
    var front = { color: 0, layer: 0x20 };
    function pick(mask, c) {
      var best = 8, color = 0, layer = 0x20, rank;
      var x = c >> 1;
      if ((mask & 0x10) && obj[x]) {
        best = 6 - 2 * objp[x];
        color = obj[x];
        layer = color >= 192 ? 0x10 : 0;            // OBJ palettes 4-7 only
      }
      if ((mask & 1) && bg1[c] && (rank = bg1p[c] ? 1 : 5) < best) {
        best = rank;
        color = bg1[c];
        layer = 1;
      }
      if ((mask & 2) && bg2[c] && (rank = bg2p[c] ? 3 : 7) < best) {
        color = bg2[c];
        layer = 2;
      }
      front.color = color;
      front.layer = layer;
    }

    function put(y, c, color) {
      var q = (y * W + c) * 4;
      rgba[q] = lv[color & 31];
      rgba[q + 1] = lv[(color >> 5) & 31];
      rgba[q + 2] = lv[color >> 10];
      rgba[q + 3] = 255;
    }

    // one half-pixel: clipped to black and/or mathed with the fixed color;
    // halving doesn't apply where the color is clipped (fullsnes CGADSUB)
    function shade(y, c, index, math, clip, subtract, half) {
      var color = clip ? 0 : ppu.cgram[index];
      put(y, c, math ? blend(color, ppu.fixed, subtract, half && !clip) : color);
    }

    // one line. Hi-res (mode 5, and pseudo-hires everywhere: setup_224
    // sets SETINI bit 3): the sub screen pixel is the left half, the main
    // screen pixel the right half (fullsnes SETINI: "shift subscreen half
    // dot to the left"; SNESdev wiki SETINI; anomie).
    // Color math on the main screen pixel: if CGADSUB enables it for the
    // pixel's layer and CGWSEL allows it at this x. In hi-res the sub screen
    // pixel gets math too, with the layer decision of the main screen pixel
    // to its left (anomie, superfamicom.org "Rendering the Screen"); for the
    // leftmost one the docs don't say: no math.
    // The color window: the docs disagree. anomie ("Windows") takes it for
    // the sub half from the main pixel to the left as well; fullsnes ("Hires
    // Notes") counts window positions in full pixels "(reportedly with an
    // odd glitch in hires mode?)". Here both halves of pixel x are inside or
    // outside together, which matches the reference screenshots (Mesen 2):
    // the bar's tint starts with the sub half of winLeft and ends with the
    // main half of winRight. anomie's reading moves both edges of the tint
    // one half-pixel to the right.
    function drawLine(y) {
      bgLine(ppu, vram, regs.bg1map, regs.bg1chr, 0, y, bg1, bg1p);
      bgLine(ppu, vram, regs.bg2map, regs.bg2chr, 1, y, bg2, bg2p);
      if (o.probe) {                                // (textLayers: the BGs of every line)
        o.probe.bg1.set(bg1, y * W);
        o.probe.bg2.set(bg2, y * W);
        o.probe.mode[y] = ppu.mode;
      }
      objLine(spr.oam, vram, OBSEL_PAGE0 | ((spr.pages[y] & 3) << 3), y, obj, objp);
      var subtract = (ppu.cgadsub & 0x80) !== 0, half = (ppu.cgadsub & 0x40) !== 0;
      var leftMath = false;                         // the main pixel to the left
      for (var x = 0; x < 256; x++) {
        var inside = winL <= x && x <= winR;
        var clip = region(CGWSEL >> 6, inside);     // force main screen black
        var allowed = !region((CGWSEL >> 4) & 3, inside);
        pick(ppu.ts, 2 * x);
        shade(y, 2 * x, front.color, leftMath && allowed, clip, subtract, half);
        pick(ppu.tm, 2 * x + 1);
        leftMath = (ppu.cgadsub & front.layer) !== 0;
        shade(y, 2 * x + 1, front.color, leftMath && allowed, clip, subtract, half);
      }
    }

    frame(false);
    frame(true);
    return { width: W, height: LINES, rgba: rgba };
  }

  // The sprite slivers of line y as the PPU fetches them, by objLine's rules
  // but without drawing: [{ x (screen X of the sliver), sprite (OAM index),
  // shown }], shown false where range or time over leaves it out. For the
  // editor's line readout; the image comes from render alone.
  function slivers(m, y, scroll) {
    var spr = lib().sbgFrame(m, scroll || { x: 0, y: 0 });
    var oam = spr.oam, inRange = [], out = [];
    for (var i = 0; i < 128; i++) {
      var hi = (oam[512 + (i >> 2)] >> ((i & 3) * 2)) & 3;
      var size = hi & 2 ? OBJ_LARGE : OBJ_SMALL;
      var x = oam[i * 4] | ((hi & 1) << 8);
      x = x >= 256 ? x - 512 : x;
      if (((y - oam[i * 4 + 1]) & 0xff) >= size || (x === -256 ? 0 : x) <= -size) {
        continue;
      }
      var e = { i: i, x: x === -256 ? 0 : x, size: size };
      if (inRange.length === 32) {
        add(e, false);                              // range over: none of it
      } else {
        inRange.push(e);
      }
    }
    var n = 0;
    for (var j = inRange.length - 1; j >= 0; j--) {
      n = add(inRange[j], true, n);
    }
    function add(e, fetch, k0) {
      var k = k0 || 0;
      for (var s = 0; s < e.size >> 3; s++) {
        var sx = e.x + 8 * s;
        if (sx > -8 && sx < 256) {
          out.push({ x: sx, sprite: e.i, shown: fetch && k < 34 });
          k++;
        }
      }
      return k;
    }
    return out;
  }

  // The text layers of a screen as render draws them: for every line, the
  // color index of BG1 and BG2 at each of the W half-pixel columns, and the
  // BG mode. Text is BG1 (4bpp, palette p: 16p + k) and BG2 (2bpp, palette p:
  // 4p + k) in mode 5; the same palette number on both. For the editor's
  // clicks on text; the image comes from render alone.
  function textLayers(screen, m, options) {
    var probe = { bg1: new Uint8Array(W * LINES), bg2: new Uint8Array(W * LINES), mode: new Uint8Array(LINES) };
    var o = {};
    Object.keys(options || {}).forEach(function (k) { o[k] = options[k]; });
    o.probe = probe;
    render(screen, m, o);
    return probe;
  }
  // the text palette at half-pixel column hx of line y, or -1 (no text there)
  function textPaletteAt(layers, hx, y) {
    if (y < 0 || y >= LINES || hx < 0 || hx >= W || layers.mode[y] !== 5) {
      return -1;
    }
    var i1 = layers.bg1[y * W + hx], i2 = layers.bg2[y * W + hx];
    return i1 ? i1 >> 4 : i2 ? i2 >> 2 : -1;
  }

  var api = { render: render, slivers: slivers, textLayers: textLayers, textPaletteAt: textPaletteAt };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.SkinPreview = api;
  }
})(this);
