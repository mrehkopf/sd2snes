/*
 * skinlib.js: read, apply and write sd2snes menu skins (snes/skin-format.md
 * in the sd2snes sources).
 *
 *   SkinLib.parse(bytes)          -> { chunks: [...], end }
 *   SkinLib.build(chunks)         -> Uint8Array (a .skin file)
 *   SkinLib.machine()             -> the menu's video state before any skin
 *   SkinLib.apply(m, bytes)       applies a skin to m, as the menu does
 *   SkinLib.gradTable(m)          HDMA table of the background gradient
 *   SkinLib.barTables(m, v, yl)   HDMA tables of the selection bar
 *   SkinLib.sbgFrame(m, pos)      OAM and sprite pages with the scrolling
 *                                 background at a scroll position
 *   SkinLib.objmaskTable(m)       HDMA table of TM/TS (no sprites above it)
 *
 * apply() follows walk_skin and its chunk handlers in snes/skin.asm: the same
 * checks, the same skipped chunks, the same video memory writes. The menu
 * applies the built-in skin first and then the skin file, so a preview calls
 * apply() twice.
 *
 * No DOM: works in the browser (global SkinLib) and in node (module.exports).
 */
(function (global) {
  'use strict';

  // snes/memmap.inc, snes/skin.asm
  var LOGO_BASE = 0x0000;       // VRAM word addresses
  var OBJ_TILE_BASE = 0x2000;
  var OBJ_FIRST_TILE = 64;
  var FONT_BASE = 0x6000;
  var GRAD_LINES = 224;
  var BAR_MAX_LINES = 16;
  var HEADER_SIZE = 12;
  var SKIN_VERSION = 1;
  var LOGO_SIZE = 224 * 64;
  var GRAD_SIZE = GRAD_LINES * 4;
  var OAMT_HEAD_SIZE = 4 + GRAD_LINES;
  var OAMT_MAX_TILES = (FONT_BASE - OBJ_TILE_BASE) / 16 - OBJ_FIRST_TILE;   // 960
  var OAMT_MAX_SPRITES = 96;
  var SBG_COLS = 9;             // background sprites: a row across the screen
  var SBG_ROWS = 8;             // and the screen from the top, scrolled
  var SBG_SPRITES = SBG_COLS * SBG_ROWS;
  var SBG_FIRST = OAMT_MAX_SPRITES - SBG_SPRITES;      // OAM entry 24
  var SBG_MAP_COLS = 8;         // the map: 8x8 blocks of 32x32 pixels
  var SBG_MAP_ROWS = 8;
  var SBG_PARAMS_SIZE = 14;
  var SCRL_SIZE = SBG_PARAMS_SIZE + 128;
  var FONT_SEPARATOR = 16;
  var FONT_BORDER = 25;
  var HDMA_BAR_SIZE = 3 + 3 + 1 + BAR_MAX_LINES * 2 + 3 + 1;

  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000; }
  function idOf(b, o) { return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]); }

  // the chunks of a skin in file order, as walk_skin walks them: it ends at
  // the first header without "SNS" and at a chunk that does not fit. Each
  // chunk: { id, version, payload (a view into bytes), offset }. end is the
  // offset where the walk stopped. Chunks the menu would skip (unknown ID or
  // version, wrong size) are listed too, so a skin can be written back as it
  // was.
  function parse(bytes) {
    var chunks = [];
    var o = 0;
    while (bytes.length - o >= HEADER_SIZE) {
      if (bytes[o] !== 0x53 || bytes[o + 1] !== 0x4e || bytes[o + 2] !== 0x53) {
        break;
      }
      var len = u32(bytes, o + 8);
      if (len > bytes.length - o - HEADER_SIZE) {
        break;
      }
      chunks.push({
        id: idOf(bytes, o + 4),
        version: bytes[o + 3],
        payload: bytes.subarray(o + HEADER_SIZE, o + HEADER_SIZE + len),
        offset: o
      });
      o += HEADER_SIZE + len;
    }
    return { chunks: chunks, end: o };
  }

  // one chunk: header and payload
  function chunk(id, payload, version) {
    var out = new Uint8Array(HEADER_SIZE + payload.length);
    out[0] = 0x53;
    out[1] = 0x4e;
    out[2] = 0x53;
    out[3] = version === undefined ? SKIN_VERSION : version;
    for (var i = 0; i < 4; i++) {
      out[4 + i] = id.charCodeAt(i);
    }
    var n = payload.length;
    out[8] = n & 0xff;
    out[9] = (n >> 8) & 0xff;
    out[10] = (n >> 16) & 0xff;
    out[11] = (n >>> 24) & 0xff;
    out.set(payload, HEADER_SIZE);
    return out;
  }

  // a skin file from chunks ({ id, payload[, version] }), in that order
  function build(chunks) {
    var parts = chunks.map(function (c) { return chunk(c.id, c.payload, c.version); });
    var size = parts.reduce(function (s, p) { return s + p.length; }, 0);
    var out = new Uint8Array(size);
    var o = 0;
    parts.forEach(function (p) { out.set(p, o); o += p.length; });
    return out;
  }

  // the menu's video state before apply_skin. vram holds only what skins
  // write (logo, sprite tiles, font); the screen's tilemaps come from a
  // preview screen.
  function machine() {
    var m = {
      cgram: new Uint16Array(256),
      vram: new Uint16Array(0x8000),
      oam: new Uint8Array(544),
      pages: new Uint8Array(GRAD_LINES),      // sprite page per line (build_obsel)
      grad: null,                             // GRAD payload (build_grad)
      crsr: null,                             // CRSR payload (crsr_ptr)
      sbg: null,                              // SCRL payload (sbg_params, sbg_map)
      oamt: null                              // the OAMT payload applied last (for editing)
    };
    clearOam(m);
    return m;
  }

  // clear_oam: all sprites small and below the screen
  function clearOam(m) {
    for (var i = 0; i < 128; i++) {
      m.oam[i * 4] = 0;
      m.oam[i * 4 + 1] = 224;
      m.oam[i * 4 + 2] = 0;
      m.oam[i * 4 + 3] = 0;
    }
    for (i = 512; i < 544; i++) {
      m.oam[i] = 0;
    }
  }

  // bytes to VRAM as DMA to $2118/$2119 writes them (words, low byte first)
  function vramWrite(m, addr, b, from, n) {
    for (var i = 0; i + 1 < n; i += 2) {
      m.vram[(addr + (i >> 1)) & 0x7fff] = b[from + i] | (b[from + i + 1] << 8);
    }
  }

  // the chunk handlers of walk_skin; each checks its payload as the menu
  // does and returns false for a payload the menu skips
  var handlers = {
    CGEN: function (m, p) {
      if (p.length < 4) {
        return false;
      }
      var first = u16(p, 0), count = u16(p, 2);
      if (first >= 256 || count === 0 || first + count > 256 || 4 + 2 * count !== p.length) {
        return false;
      }
      for (var i = 0; i < count; i++) {
        m.cgram[first + i] = u16(p, 4 + 2 * i) & 0x7fff;
      }
      return true;
    },
    FONT: function (m, p) {
      if (p.length < 4) {
        return false;
      }
      var first = u16(p, 0), count = u16(p, 2);
      if (first >= 256 || count === 0 || first + count > 256 || 4 + 64 * count !== p.length) {
        return false;
      }
      vramWrite(m, FONT_BASE + first * 32, p, 4, 64 * count);
      // a font from before the separator line had its own character leaves
      // that character empty: the menu uses the bottom border instead
      if (first <= FONT_SEPARATOR && first + count >= FONT_BORDER + 1) {
        var sep = 4 + (FONT_SEPARATOR - first) * 64;
        for (var i = 0; i < 64; i++) {
          if (p[sep + i] !== 0) {
            return true;
          }
        }
        vramWrite(m, FONT_BASE + FONT_SEPARATOR * 32, p, sep + (FONT_BORDER - FONT_SEPARATOR) * 64, 64);
      }
      return true;
    },
    LOGO: function (m, p) {
      if (p.length !== LOGO_SIZE) {
        return false;
      }
      vramWrite(m, LOGO_BASE, p, 0, LOGO_SIZE);
      return true;
    },
    GRAD: function (m, p) {
      if (p.length !== GRAD_SIZE) {
        return false;
      }
      m.grad = p;
      return true;
    },
    CRSR: function (m, p) {
      if (p.length < 1) {
        return false;
      }
      var h = p[0];
      if (h === 0 || h > BAR_MAX_LINES || 2 + 8 * h !== p.length) {
        return false;
      }
      m.crsr = p;
      return true;
    },
    OAMT: function (m, p) {
      if (p.length < 4) {
        return false;
      }
      var tiles = u16(p, 0), sprites = p[2];
      if (tiles > OAMT_MAX_TILES || sprites > OAMT_MAX_SPRITES) {
        return false;
      }
      if (m.sbg && sprites > OAMT_MAX_SPRITES - SBG_SPRITES) {
        return false;     // with a background: the entries before it
      }
      var high = (sprites + 3) >> 2;
      if (OAMT_HEAD_SIZE + 4 * sprites + high + 32 * tiles !== p.length) {
        return false;
      }
      var i;
      for (i = 0; i < GRAD_LINES; i++) {
        m.pages[i] = p[4 + i] & 3;
      }
      clearOam(m);      // from entry 0; a background comes after them
      var o = OAMT_HEAD_SIZE;
      for (i = 0; i < 4 * sprites; i++) {
        m.oam[i] = p[o + i];
      }
      o += 4 * sprites;
      for (i = 0; i < high; i++) {
        m.oam[512 + i] = p[o + i];
      }
      o += high;
      var base = OBJ_TILE_BASE + OBJ_FIRST_TILE * 16;
      for (i = 0; i < OAMT_MAX_TILES * 16; i++) {
        m.vram[base + i] = 0;
      }
      vramWrite(m, base, p, o, 32 * tiles);
      m.oamt = p;
      return true;
    },
    SCRL: function (m, p) {
      if (p.length !== SCRL_SIZE || u16(p, 0) >= 128) {
        return false;
      }
      m.sbg = p;
      return true;
    }
  };

  // apply a skin to m as walk_skin does; returns the list of chunks with
  // what happened to each (applied: true/false; false = skipped)
  function apply(m, bytes) {
    var walk = parse(bytes);
    return walk.chunks.map(function (c) {
      var h = c.version === SKIN_VERSION ? handlers[c.id] : null;
      return { id: c.id, version: c.version, offset: c.offset, size: c.payload.length,
               applied: h ? h(m, c.payload) : false };
    });
  }

  // the scrolling background (SCRL) as the menu shows it at scroll position
  // pos ({ x, y }, 16 bits each, 8.8 fixed point; the menu starts at 0, 0):
  // the OAM with entries 24-95 and their high table bits as sbg_compute
  // and sbg_upload write them, and the sprite page of every line as the
  // page chain of sbg_upload sets it (the pages of OAMT don't count then).
  // Without a background: m's own OAM and pages.
  function sbgFrame(m, pos) {
    if (!m.sbg) {
      return { oam: m.oam, pages: m.pages };
    }
    var p = m.sbg;
    var oam = new Uint8Array(m.oam);
    var pages = new Uint8Array(GRAD_LINES);
    var first = p[0];
    var xi = (pos.x >> 8) & 0xff, yi = (pos.y >> 8) & 0xff;
    var col0 = xi >> 5, n = xi & 31;
    var xstart = n ? (256 - n) & 0xff : 0;      // X of column 0, left of the screen
    var row0m = yi >> 5;
    var row0y = first - (yi & 31);              // may be above the screen
    // high table: all large, column 0 with X bit 8 when it is left of the
    // screen (sbg_high0, sbg_high1)
    for (var i = 0; i < SBG_SPRITES; i++) {
      var e = SBG_FIRST + i;
      var bits = 2 | (n && i % SBG_COLS === 0 ? 1 : 0);
      var hb = 512 + (e >> 2), sh = (e & 3) * 2;
      oam[hb] = (oam[hb] & ~(3 << sh)) | (bits << sh);
    }
    function park(e) {
      oam[e * 4] = 0;                           // SBG_PARKED: X 0, Y 224 (tile and
      oam[e * 4 + 1] = 224;                     // attributes stay as they were)
    }
    var line = row0y, row = row0m, k = SBG_FIRST;
    for (var r = 0; r < SBG_ROWS; r++) {
      if (line >= GRAD_LINES) {
        for (; k < SBG_FIRST + SBG_SPRITES; k++) {
          park(k);
        }
        break;
      }
      for (var c = 0; c < SBG_COLS; c++, k++) {
        var me = u16(p, SBG_PARAMS_SIZE + 2 * (row * SBG_MAP_COLS + ((col0 + c) & (SBG_MAP_COLS - 1))));
        if (me) {
          oam[k * 4] = (xstart + 32 * c) & 0xff;
          oam[k * 4 + 1] = line & 0xff;
          oam[k * 4 + 2] = me & 0xff;
          oam[k * 4 + 3] = me >> 8;
        } else {
          park(k);
        }
      }
      if (!xstart) {
        park(k - 1);    // on a block boundary column 8 is right of the screen
      }
      line += 32;
      row = (row + 1) & (SBG_MAP_ROWS - 1);
    }
    // the page chain: the page of the first row from line 0, then the page
    // of each further row from its first line
    var pg = p[6 + row0m] & 3;
    var from = 0;
    for (var t = 1; ; t++) {
      var next = row0y + 32 * t;
      var to = Math.min(next, GRAD_LINES);
      for (var y = from; y < to; y++) {
        pages[y] = pg;
      }
      if (next >= GRAD_LINES) {
        break;
      }
      pg = p[6 + ((row0m + t) & (SBG_MAP_ROWS - 1))] & 3;
      from = next;
    }
    return { oam: oam, pages: pages };
  }

  // the scroll position of the next frame (sbg_advance): the picture moves
  // right by the horizontal speed and up by the vertical one
  function sbgAdvance(m, pos) {
    if (!m.sbg) {
      return pos;
    }
    return { x: (pos.x - u16(m.sbg, 2)) & 0xffff, y: (pos.y + u16(m.sbg, 4)) & 0xffff };
  }

  // HDMA table of channel 2 (TM and TS), as sbg_start makes it: no sprites
  // above the first line of the background
  function objmaskTable(m) {
    var top = m.sbg ? m.sbg[0] : 0;
    return top ? new Uint8Array([top, 0x03, 0x03, 1, 0x13, 0x13, 0]) :
      new Uint8Array([1, 0x13, 0x13, 1, 0x13, 0x13, 0]);
  }

  // HDMA table of channel 1 (CGADD twice, CGDATA twice per line), as
  // build_grad makes it from the gradient
  function gradTable(m) {
    var g = m.grad;
    var t = new Uint8Array(1 + 127 * 4 + 1 + (GRAD_LINES - 127) * 4 + 1);
    t[0] = 0x80 | 127;
    t.set(g.subarray(0, 127 * 4), 1);
    t[1 + 127 * 4] = 0x80 | (GRAD_LINES - 127);
    t.set(g.subarray(127 * 4), 2 + 127 * 4);
    t[t.length - 1] = 0;
    return t;
  }

  // HDMA tables of channels 5 (CGADSUB, COLDATA) and 6 (COLDATA twice) for
  // the selection bar: set_bar_color with variant (0 normal, 1 active),
  // and the line counts the NMI fills in for the bar at text row barYl
  function barTables(m, variant, barYl) {
    var c = m.crsr;
    var h = c[0];
    var yoffset = c[1];
    var t1 = new Uint8Array(HDMA_BAR_SIZE);
    var t2 = new Uint8Array(HDMA_BAR_SIZE);
    t1[6] = t2[6] = 0x80 | h;
    var y = 2 + (variant ? 4 * h : 0);
    for (var i = 0; i < h; i++) {
      t1[7 + 2 * i] = c[y];
      t1[8 + 2 * i] = c[y + 1];
      t2[7 + 2 * i] = c[y + 2];
      t2[8 + 2 * i] = c[y + 3];
      y += 4;
    }
    var x = 2 * h;
    t1[7 + x] = 1;          // after the bar: 1 line without color math, black
    t1[8 + x] = 0;
    t1[9 + x] = 0xe0;
    t1[10 + x] = 0;
    t2[7 + x] = 1;
    t2[8 + x] = 0;
    t2[9 + x] = 0;
    t2[10 + x] = 0;
    // NMI_ROUTINE (reset.asm): lines above the bar
    var barY = ((barYl - 1) * 8) & 0xff;
    if (barY === 224) {
      barY = 1;
    }
    var a = (barY + yoffset) & 0xff;
    if (a < 113) {
      t1[0] = t2[0] = a;
      t1[3] = t2[3] = 1;
    } else {
      var r = a - 111;
      t1[3] = t2[3] = r & 0x80 ? 127 : r;
      t1[0] = t2[0] = 112;
    }
    return [t1, t2];
  }

  // BGR555 <-> #rrggbb, with the 5 to 8 bit expansion of Mesen and bsnes
  function c5to8(c) { return (c << 3) | (c >> 2); }
  function toRgb(bgr) {
    return [c5to8(bgr & 31), c5to8((bgr >> 5) & 31), c5to8((bgr >> 10) & 31)];
  }
  function fromRgb(r, g, b) {
    return ((r >> 3) & 31) | (((g >> 3) & 31) << 5) | (((b >> 3) & 31) << 10);
  }
  function bgr(r, g, b) { return (r & 31) | ((g & 31) << 5) | ((b & 31) << 10); }

  // ---------------------------------------------------------------------
  // Editing models: from what the editor shows to chunk payloads and back

  // the CGRAM entries of text palette p (0-7), color k (1 fill, 2 outline,
  // 3 shade): BG2 uses 4p + k, BG1 16p + k, and the two must be equal.
  // Palette 4 on BG2 is palette 1 on BG1, and its BG1 colors are those of
  // the B and Y buttons, so it can't be set on its own.
  function textEntries(p, k) {
    return p === 0 ? [k] : [4 * p + k, 16 * p + k];
  }
  function setTextColor(cgram, p, k, color) {
    textEntries(p, k).forEach(function (i) { cgram[i] = color; });
  }

  // CGRAM entries the menu uses for text, buttons and sprites
  function reservedColors(spritePalettes) {
    var r = new Uint8Array(256);
    r[0] = 1;
    for (var p = 0; p < 8; p++) {
      for (var k = 1; k <= 3; k++) {
        r[4 * p + k] = 1;
        r[16 * p + k] = 1;
      }
    }
    var i;
    for (i = 36; i <= 47; i++) { r[i] = 1; }
    for (i = 52; i <= 63; i++) { r[i] = 1; }
    for (i = 65; i <= 79; i++) { r[i] = 1; }
    for (p = 0; p < 8; p++) {
      if (spritePalettes & (1 << p)) {
        for (i = 128 + 16 * p; i < 144 + 16 * p; i++) { r[i] = 1; }
      }
    }
    return r;
  }

  // the sprite palettes (bit mask) the sprites of m use
  function spritePalettes(m) {
    var mask = 0;
    for (var i = 0; i < 128; i++) {
      var y = m.oam[i * 4 + 1];
      var size = (m.oam[512 + (i >> 2)] >> ((i & 3) * 2)) & 2 ? 32 : 16;
      if (y < 224 || y + size > 256) {      // on the screen (also from the top)
        mask |= 1 << ((m.oam[i * 4 + 3] >> 1) & 7);
      }
    }
    if (m.sbg) {
      for (i = 0; i < 64; i++) {
        var e = u16(m.sbg, SBG_PARAMS_SIZE + 2 * i);
        if (e) {
          mask |= 1 << ((e >> 9) & 7);
        }
      }
    }
    return mask;
  }

  // the colors free for the logo: everything the menu doesn't read for text
  // and buttons, and the sprite palettes no sprite uses
  function logoColors(spritePals) {
    var r = reservedColors(spritePals);
    var free = [];
    for (var i = 1; i < 256; i++) {
      if (!r[i]) {
        free.push(i);
      }
    }
    return free;
  }

  // how the color goes from one stop to the next (t from 0 to 1): linear,
  // flat (it stays, and changes at the next stop: a hard edge), quadratic
  // (ease in: slow first, ease out: slow last), smooth (slow at both ends)
  var CURVES = {
    linear: function (t) { return t; },
    flat: function () { return 0; },
    'in': function (t) { return t * t; },
    out: function (t) { return 1 - (1 - t) * (1 - t); },
    smooth: function (t) { return t * t * (3 - 2 * t); }
  };

  // the color of line y between stops a and b (a.line <= y < b.line), with
  // the curve of a
  function mix(a, b, y) {
    if (b.line === a.line) {
      return b.color;
    }
    var t = (CURVES[a.curve] || CURVES.linear)((y - a.line) / (b.line - a.line));
    return mixColor(a.color, b.color, t);
  }
  function mixColor(x, z, t) {
    function comp(sh) {
      var u = (x >> sh) & 31, w = (z >> sh) & 31;
      return Math.round(u + (w - u) * t);
    }
    return bgr(comp(0), comp(5), comp(10));
  }

  // the color of each line (224) from color stops [{ line (0-223), color
  // (BGR555), curve (to the next stop, see CURVES; default linear) }];
  // above the first and below the last stop the color stays
  function stopColors(stops, lines) {
    var n = lines || GRAD_LINES;
    var s = stops.slice().sort(function (a, b) { return a.line - b.line; });
    var out = new Uint16Array(n);
    var j = 0;
    for (var y = 0; y < n; y++) {
      while (j + 1 < s.length && s[j + 1].line <= y) {
        j++;
      }
      out[y] = y < s[0].line || j + 1 >= s.length ? s[j].color : mix(s[j], s[j + 1], y);
    }
    return out;
  }

  // GRAD from color stops: every line writes color 0
  function gradFromStops(stops) {
    var c = stopColors(stops);
    var g = new Uint8Array(GRAD_SIZE);
    for (var y = 0; y < GRAD_LINES; y++) {
      g[4 * y + 2] = c[y] & 0xff;
      g[4 * y + 3] = c[y] >> 8;
    }
    return g;
  }

  // the line colors of a GRAD that writes color 0 on every line, or null
  function gradColors(g) {
    var colors = new Uint16Array(GRAD_LINES);
    for (var y = 0; y < GRAD_LINES; y++) {
      if (g[4 * y] !== 0 || g[4 * y + 1] !== 0) {
        return null;
      }
      colors[y] = u16(g, 4 * y + 2) & 0x7fff;
    }
    return colors;
  }

  // color stops that make exactly this GRAD, if all lines write color 0;
  // null otherwise. As few stops as possible (a shortest path over the
  // lines): from a stop, each curve reaches the lines it gives exactly, flat
  // reaches every line the color stays until; the color above the first stop
  // and below the last one stays as it is. Among equally short ways, flat
  // comes first, then linear, smooth, ease in, ease out, so a gradient made
  // of stops comes back as those stops.
  var FIT_CURVES = ['flat', 'linear', 'smooth', 'in', 'out'];
  function stopsFromGrad(g) {
    var colors = gradColors(g);
    if (!colors) {
      return null;
    }
    var N = GRAD_LINES;
    // runs[a]: the first line after a with another color
    var runs = new Int32Array(N);
    runs[N - 1] = N;
    for (var y = N - 2; y >= 0; y--) {
      runs[y] = colors[y + 1] === colors[y] ? runs[y + 1] : y + 1;
    }
    function fits(a, b, curve) {
      if (curve === 'flat') {
        return runs[a] >= b;
      }
      var s = { line: a, color: colors[a], curve: curve }, e = { line: b, color: colors[b] };
      for (var k = a + 1; k < b; k++) {
        if (mix(s, e, k) !== colors[k]) {
          return false;
        }
      }
      return true;
    }
    // cost[a]: the fewest stops from a stop at line a to the bottom
    var cost = new Int32Array(N), next = new Int32Array(N), how = [];
    for (var a = N - 1; a >= 0; a--) {
      if (runs[a] === N) {
        cost[a] = 1;                    // the color stays to the bottom
        next[a] = -1;
        how[a] = 'linear';
        continue;
      }
      cost[a] = N + 1;
      for (var c = 0; c < FIT_CURVES.length; c++) {
        for (var b = a + 1; b < N; b++) {
          if (1 + cost[b] < cost[a] && fits(a, b, FIT_CURVES[c])) {
            cost[a] = 1 + cost[b];
            next[a] = b;
            how[a] = FIT_CURVES[c];
          }
        }
      }
    }
    // the first stop: any line the top color stays until
    var first = 0;
    for (a = 1; a < N && a <= runs[0] && colors[a] === colors[0]; a++) {
      if (cost[a] < cost[first]) {
        first = a;
      }
    }
    var stops = [];
    for (a = first; a >= 0; a = next[a]) {
      stops.push({ line: a, color: colors[a], curve: how[a] });
    }
    return stops;
  }

  // ---------------------------------------------------------------------
  // EDIT: the editor's own settings in the skin file (skin-format.md), as
  // UTF-8 JSON. The menu skips the chunk like any other it doesn't know.

  var EDIT_ID = 'EDIT';
  function utf8(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    var t = unescape(encodeURIComponent(str));
    var b = new Uint8Array(t.length);
    for (var i = 0; i < t.length; i++) {
      b[i] = t.charCodeAt(i);
    }
    return b;
  }
  function fromUtf8(b) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder().decode(b);
    }
    return decodeURIComponent(escape(String.fromCharCode.apply(null, b)));
  }
  // an EDIT chunk with the settings (an object)
  function editChunk(settings) {
    var d = { editor: 'sd2snes skin editor', version: 1 };
    Object.keys(settings).forEach(function (k) { d[k] = settings[k]; });
    return { id: EDIT_ID, payload: utf8(JSON.stringify(d)) };
  }
  // the settings of the last EDIT chunk, or null
  function readEdit(chunks) {
    var d = null;
    chunks.forEach(function (c) {
      if (c.id === EDIT_ID) {
        try {
          var x = JSON.parse(fromUtf8(c.payload));
          d = x && typeof x === 'object' ? x : null;
        } catch (e) {
          d = null;
        }
      }
    });
    return d;
  }

  // outline and shade colors that go with a fill color: mixed with the
  // color toward (normally black) by contrast (0-1) and by 0.28 * contrast.
  // The built-in text palettes 0-2 are fill, mixed toward black with 0.8.
  function textShades(fill, toward, contrast) {
    return {
      outline: mixColor(fill, toward, contrast),
      shade: mixColor(fill, toward, contrast * 0.28)
    };
  }

  // the selection bar as the editor shows it: height, first line, and per
  // line of each look { cgadsub, color }: the color is what COLDATA holds on
  // that line (the records set it channel by channel, from black above the
  // bar)
  function barFromCrsr(c) {
    var h = c[0];
    var looks = [[], []];
    for (var v = 0; v < 2; v++) {
      var fixed = 0;
      for (var i = 0; i < h; i++) {
        var o = 2 + 4 * (v * h + i);
        for (var k = 1; k <= 3; k++) {
          var d = c[o + k];
          if (d & 0x80) { fixed = (fixed & ~0x7c00) | ((d & 31) << 10); }
          if (d & 0x40) { fixed = (fixed & ~0x03e0) | ((d & 31) << 5); }
          if (d & 0x20) { fixed = (fixed & ~0x001f) | (d & 31); }
        }
        looks[v].push({ cgadsub: c[o], color: fixed });
      }
    }
    return { height: h, offset: c[1] > 127 ? c[1] - 256 : c[1], normal: looks[0], active: looks[1] };
  }
  function crsrFromBar(bar) {
    var h = bar.height;
    var p = new Uint8Array(2 + 8 * h);
    p[0] = h;
    p[1] = bar.offset & 0xff;
    [bar.normal, bar.active].forEach(function (look, v) {
      for (var i = 0; i < h; i++) {
        var l = look[Math.min(i, look.length - 1)];
        var o = 2 + 4 * (v * h + i);
        p[o] = l.cgadsub;
        p[o + 1] = 0x20 | (l.color & 31);
        p[o + 2] = 0x40 | ((l.color >> 5) & 31);
        p[o + 3] = 0x80 | ((l.color >> 10) & 31);
      }
    });
    return p;
  }

  // bar lines i0..i1 of a look: the colors in between go from line i0's to
  // line i1's
  function blendLines(look, i0, i1) {
    for (var i = i0 + 1; i < i1; i++) {
      look[i].color = mixColor(look[i0].color, look[i1].color, (i - i0) / (i1 - i0));
    }
  }
  // the lower half of a look as the mirror image of the upper half
  function mirrorLines(look) {
    var h = look.length;
    for (var i = 0; i < h >> 1; i++) {
      look[h - 1 - i] = { cgadsub: look[i].cgadsub, color: look[i].color };
    }
  }

  // ---------------------------------------------------------------------
  // pictures: scaling and reducing to the logo's colors

  // 8 bits to the SNES's 5, rounded
  function to5(v) { return Math.round(v * 31 / 255); }

  // a picture { w, h, data (rgba) } and its halvings (2x2 averages, alpha
  // weighted), down to 1 pixel: scaling down reads the level closest above
  // the size it needs, so it stays fast for big pictures
  function mipmaps(pic) {
    var levels = [pic];
    var cur = pic;
    while (cur.w > 1 || cur.h > 1) {
      var w = Math.max(1, cur.w >> 1), h = Math.max(1, cur.h >> 1);
      var d = new Uint8ClampedArray(w * h * 4);
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var r = 0, g = 0, b = 0, a = 0;
          for (var k = 0; k < 4; k++) {
            var sx = Math.min(cur.w - 1, 2 * x + (k & 1)), sy = Math.min(cur.h - 1, 2 * y + (k >> 1));
            var o = (sy * cur.w + sx) * 4, al = cur.data[o + 3];
            r += cur.data[o] * al;
            g += cur.data[o + 1] * al;
            b += cur.data[o + 2] * al;
            a += al;
          }
          var q = (y * w + x) * 4;
          if (a) {
            d[q] = r / a;
            d[q + 1] = g / a;
            d[q + 2] = b / a;
          }
          d[q + 3] = a / 4;
        }
      }
      cur = { w: w, h: h, data: d };
      levels.push(cur);
    }
    return levels;
  }

  // the taps of one destination column (or row) d of the picture placed at
  // offset with scale (destination pixels per picture pixel), in a picture
  // of n pixels: [index, weight, ...]. Smaller: the average over the area
  // the pixel covers; larger: linear between the two nearest; not smooth:
  // the nearest. Weights outside the picture are left out (transparent).
  function taps(d, offset, scale, n, smooth) {
    var t = [];
    if (!smooth) {
      var i = Math.floor((d + 0.5 - offset) / scale);
      if (i >= 0 && i < n) {
        t.push(i, 1);
      }
    } else if (scale < 1) {
      var s0 = (d - offset) / scale, s1 = (d + 1 - offset) / scale;
      var len = s1 - s0;
      for (var k = Math.floor(s0); k < s1; k++) {
        var w = Math.min(s1, k + 1) - Math.max(s0, k);
        if (w > 0 && k >= 0 && k < n) {
          t.push(k, w / len);
        }
      }
    } else {
      var c = (d + 0.5 - offset) / scale - 0.5;
      var k0 = Math.floor(c), f = c - k0;
      if (k0 >= 0 && k0 < n) {
        t.push(k0, 1 - f);
      }
      if (k0 + 1 >= 0 && k0 + 1 < n && f > 0) {
        t.push(k0 + 1, f);
      }
    }
    return t;
  }

  // the picture placed in a frame of dw x dh: place = { x, y, scale, smooth }
  // (the picture's top left at x, y; scale: frame pixels per picture pixel).
  // levels from mipmaps(). Returns rgba (Uint8ClampedArray).
  function resample(levels, place, dw, dh) {
    var scale = place.scale, smooth = !!place.smooth;
    var lv = 0;
    while (smooth && lv + 1 < levels.length && scale * (1 << (lv + 1)) <= 1) {
      lv++;
    }
    var pic = levels[lv];
    var sc = scale * (levels[0].w / pic.w);
    var scy = scale * (levels[0].h / pic.h);
    var cols = [], rows = [];
    var x, y, k;
    for (x = 0; x < dw; x++) {
      cols.push(taps(x, place.x, sc, pic.w, smooth));
    }
    for (y = 0; y < dh; y++) {
      rows.push(taps(y, place.y, scy, pic.h, smooth));
    }
    // horizontal pass for each picture row the rows use: premultiplied
    var hrows = {};
    function hrow(sy) {
      if (hrows[sy]) {
        return hrows[sy];
      }
      var out = new Float32Array(dw * 4);
      var base = sy * pic.w * 4;
      for (var xx = 0; xx < dw; xx++) {
        var t = cols[xx];
        var r = 0, g = 0, b = 0, a = 0;
        for (var j = 0; j < t.length; j += 2) {
          var o = base + t[j] * 4, w = t[j + 1] * pic.data[o + 3];
          r += pic.data[o] * w;
          g += pic.data[o + 1] * w;
          b += pic.data[o + 2] * w;
          a += w;
        }
        out[xx * 4] = r;
        out[xx * 4 + 1] = g;
        out[xx * 4 + 2] = b;
        out[xx * 4 + 3] = a;
      }
      hrows[sy] = out;
      return out;
    }
    var dst = new Uint8ClampedArray(dw * dh * 4);
    for (y = 0; y < dh; y++) {
      var t = rows[y];
      for (x = 0; x < dw; x++) {
        var r = 0, g = 0, b = 0, a = 0;
        for (k = 0; k < t.length; k += 2) {
          var h = hrow(t[k]), w = t[k + 1], o = x * 4;
          r += h[o] * w;
          g += h[o + 1] * w;
          b += h[o + 2] * w;
          a += h[o + 3] * w;
        }
        var q = (y * dw + x) * 4;
        if (a > 0) {
          dst[q] = r / a;
          dst[q + 1] = g / a;
          dst[q + 2] = b / a;
        }
        dst[q + 3] = a;
      }
    }
    return dst;
  }

  // dithering: error diffusion kernels [dx, dy, weight] (the weights of
  // Atkinson add up to 6/8 on purpose: it keeps contrast), and ordered
  // dithering with a threshold matrix
  var DIFFUSION = {
    fs: [[1, 0, 7 / 16], [-1, 1, 3 / 16], [0, 1, 5 / 16], [1, 1, 1 / 16]],
    atkinson: [[1, 0, 1 / 8], [2, 0, 1 / 8], [-1, 1, 1 / 8], [0, 1, 1 / 8], [1, 1, 1 / 8], [0, 2, 1 / 8]],
    jjn: [[1, 0, 7 / 48], [2, 0, 5 / 48], [-2, 1, 3 / 48], [-1, 1, 5 / 48], [0, 1, 7 / 48], [1, 1, 5 / 48],
          [2, 1, 3 / 48], [-2, 2, 1 / 48], [-1, 2, 3 / 48], [0, 2, 5 / 48], [1, 2, 3 / 48], [2, 2, 1 / 48]],
    sierralite: [[1, 0, 2 / 4], [-1, 1, 1 / 4], [0, 1, 1 / 4]]
  };
  var DITHERS = [
    ['none', 'None'], ['fs', 'Floyd–Steinberg'], ['atkinson', 'Atkinson'],
    ['jjn', 'Jarvis–Judice–Ninke'], ['sierralite', 'Sierra Lite'],
    ['bayer2', 'Bayer 2×2'], ['bayer4', 'Bayer 4×4'], ['bayer8', 'Bayer 8×8'],
    ['blue', 'Blue noise']
  ];
  // Bayer matrix of size n (a power of 2): thresholds -0.5 .. 0.5
  function bayer(n) {
    var m = [[0]];
    for (var s = 1; s < n; s <<= 1) {
      var next = [];
      for (var y = 0; y < 2 * s; y++) {
        next.push([]);
        for (var x = 0; x < 2 * s; x++) {
          var q = [0, 2, 3, 1][((y >= s) << 1) | (x >= s)];
          next[y].push(4 * m[y % s][x % s] + q);
        }
      }
      m = next;
    }
    return { n: n, t: [].concat.apply([], m).map(function (v) { return (v + 0.5) / (n * n) - 0.5; }) };
  }
  // blue noise threshold matrix (void and cluster, 32x32): ranks in which
  // the points of an evenly spread pattern were added, made the same way
  // every time
  var blueCache = null;
  function blueNoise() {
    if (blueCache) {
      return blueCache;
    }
    var N = 32, NN = N * N, SIGMA = 1.9;
    var K = new Float64Array(NN);
    for (var dy = 0; dy < N; dy++) {
      for (var dx = 0; dx < N; dx++) {
        var ex = Math.min(dx, N - dx), ey = Math.min(dy, N - dy);
        K[dy * N + dx] = Math.exp(-(ex * ex + ey * ey) / (2 * SIGMA * SIGMA));
      }
    }
    var on = new Uint8Array(NN), E = new Float64Array(NN);
    function put(p, sign) {
      on[p] = sign > 0 ? 1 : 0;
      var px = p % N, py = (p / N) | 0;
      for (var c = 0; c < NN; c++) {
        var cx = c % N, cy = (c / N) | 0;
        E[c] += sign * K[((cy - py + N) % N) * N + ((cx - px + N) % N)];
      }
    }
    function extreme(want, max) {
      var best = -1, bv = max ? -Infinity : Infinity;
      for (var c = 0; c < NN; c++) {
        if (on[c] === want && (max ? E[c] > bv : E[c] < bv)) {
          bv = E[c];
          best = c;
        }
      }
      return best;
    }
    // a start pattern of 10% (a fixed pseudo-random sequence), evened out
    var seed = 12345;
    var ones = Math.round(NN * 0.1);
    for (var n = 0; n < ones;) {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      var p = (seed >>> 8) % NN;          // (the low bits of this generator repeat soon)
      if (!on[p]) {
        put(p, 1);
        n++;
      }
    }
    for (var it = 0; it < 2000; it++) {
      var cl = extreme(1, true);
      put(cl, -1);
      var vd = extreme(0, false);
      put(vd, 1);
      if (vd === cl) {
        break;
      }
    }
    var rank = new Int32Array(NN);
    var saveOn = on.slice(), saveE = E.slice();
    for (var r = ones - 1; r >= 0; r--) {
      var c1 = extreme(1, true);
      rank[c1] = r;
      put(c1, -1);
    }
    on.set(saveOn);
    E.set(saveE);
    for (r = ones; r < NN; r++) {
      var v = extreme(0, false);
      rank[v] = r;
      put(v, 1);
    }
    var t = [];
    for (var i = 0; i < NN; i++) {
      t.push((rank[i] + 0.5) / NN - 0.5);
    }
    blueCache = { n: N, t: t };
    return blueCache;
  }
  function thresholds(mode) {
    if (mode === 'blue') {
      return blueNoise();
    }
    var m = /^bayer(\d+)$/.exec(mode);
    return m ? bayer(+m[1]) : null;
  }

  // the logo from a picture of 256x56 pixels (rgba, as a canvas returns
  // it): the colors are reduced to at most colors.length (median cut, then
  // a few rounds of k-means; the same result for the same picture every
  // time), pixels with alpha < 128 become 0 (transparent: the gradient
  // shows). options: { dither (see DITHERS), amount (0-1, default 1) }.
  // Returns { tiles (the LOGO payload), palette: [{ index, color }] }.
  function logoFromImage(rgba, colors, options) {
    var o = options || {};
    var mode = o.dither || 'none';
    var amount = o.amount === undefined ? 1 : o.amount;
    var W = 256, H = 56;
    var px = new Int32Array(W * H);
    var fl = new Float32Array(W * H * 3);       // the colors in 5-bit units, unrounded
    var hist = {};
    for (var i = 0; i < W * H; i++) {
      fl[3 * i] = rgba[4 * i] * 31 / 255;
      fl[3 * i + 1] = rgba[4 * i + 1] * 31 / 255;
      fl[3 * i + 2] = rgba[4 * i + 2] * 31 / 255;
      if (rgba[4 * i + 3] < 128) {
        px[i] = -1;
      } else {
        var c = bgr(to5(rgba[4 * i]), to5(rgba[4 * i + 1]), to5(rgba[4 * i + 2]));
        px[i] = c;
        hist[c] = (hist[c] || 0) + 1;
      }
    }
    var uniq = Object.keys(hist).map(Number).sort(function (a, b) { return a - b; });
    // the palette doesn't depend on the dithering: keep the last one
    var key = colors.length + ':' + uniq.length + ':' + hashColors(uniq, hist);
    var pal;
    if (paletteCache && paletteCache.key === key) {
      pal = paletteCache.pal;
    } else {
      pal = uniq.length <= colors.length ? uniq : quantize(uniq, hist, colors.length);
      paletteCache = { key: key, pal: pal };
    }
    var pc = pal.map(function (c) { return [c & 31, (c >> 5) & 31, (c >> 10) & 31]; });
    var opaque = new Uint8Array(W * H);
    for (i = 0; i < W * H; i++) {
      opaque[i] = px[i] >= 0 ? 1 : 0;
    }
    var idx = ditherIndex(fl, opaque, W, H, pc, mode, amount, 0, 0);
    var x, y;
    var tiles = new Uint8Array(LOGO_SIZE);
    for (y = 0; y < H; y++) {
      for (x = 0; x < W; x++) {
        var v = idx[y * W + x] < 0 ? 0 : colors[idx[y * W + x]];
        var tt = (y >> 3) * 32 + (x >> 3);
        var to = tt * 64 + (y & 7) * 2;
        var bit = 7 - (x & 7);
        for (var p = 0; p < 8; p++) {
          if (v & (1 << p)) {
            tiles[to + (p >> 1) * 16 + (p & 1)] |= 1 << bit;
          }
        }
      }
    }
    return {
      tiles: tiles,
      palette: pal.map(function (c, k) { return { index: colors[k], color: c }; })
    };
  }

  // the picture of a logo (tiles: the LOGO payload; cgram: 256 BGR555
  // colors): rgba of 256x56, transparent where the color is 0 (the gradient
  // shows). logoFromImage gives the same colors back for it.
  function logoToImage(tiles, cgram) {
    var rgba = new Uint8Array(256 * 56 * 4);
    for (var y = 0; y < 56; y++) {
      for (var x = 0; x < 256; x++) {
        var to = ((y >> 3) * 32 + (x >> 3)) * 64 + (y & 7) * 2;
        var bit = 7 - (x & 7);
        var v = 0;
        for (var p = 0; p < 8; p++) {
          v |= ((tiles[to + (p >> 1) * 16 + (p & 1)] >> bit) & 1) << p;
        }
        if (v) {
          var o = (y * 256 + x) * 4;
          rgba.set(toRgb(cgram[v]), o);
          rgba[o + 3] = 255;
        }
      }
    }
    return rgba;
  }

  // the palette color (index into pc, [[r, g, b]] in 5-bit units) of each
  // opaque pixel of W x H, dithered as DITHERS mode with strength amount:
  // fl has the colors in 5-bit units, unrounded, 3 per pixel (error
  // diffusion changes it). Ordered dithering takes the threshold at
  // (ox + x, oy + y), so that pieces of one picture line up. -> indices,
  // -1 where transparent
  function ditherIndex(fl, opaque, W, H, pc, mode, amount, ox, oy) {
    function near(r, g, b) {
      var best = 0, bd = Infinity;
      for (var k = 0; k < pc.length; k++) {
        var dr = r - pc[k][0], dg = g - pc[k][1], db = b - pc[k][2];
        var d = 3 * dr * dr + 4 * dg * dg + 2 * db * db;
        if (d < bd) {
          bd = d;
          best = k;
        }
      }
      return best;
    }
    var idx = new Int16Array(W * H).fill(-1);
    var kernel = DIFFUSION[mode];
    var matrix = thresholds(mode);
    var x, y, i;
    if (!pc.length) {
      // nothing to show it with
    } else if (kernel && amount > 0) {
      // error diffusion, every other row from the right (serpentine)
      for (y = 0; y < H; y++) {
        var rtl = y & 1;
        for (var n = 0; n < W; n++) {
          x = rtl ? W - 1 - n : n;
          i = y * W + x;
          if (!opaque[i]) {
            continue;
          }
          var r = Math.max(0, Math.min(31, fl[3 * i]));
          var g = Math.max(0, Math.min(31, fl[3 * i + 1]));
          var b = Math.max(0, Math.min(31, fl[3 * i + 2]));
          var k = near(r, g, b);
          idx[i] = k;
          var er = (r - pc[k][0]) * amount, eg = (g - pc[k][1]) * amount, eb = (b - pc[k][2]) * amount;
          for (var j = 0; j < kernel.length; j++) {
            var nx = x + (rtl ? -kernel[j][0] : kernel[j][0]), ny = y + kernel[j][1];
            if (nx < 0 || nx >= W || ny >= H) {
              continue;
            }
            var ni = ny * W + nx;
            if (!opaque[ni]) {
              continue;
            }
            fl[3 * ni] += er * kernel[j][2];
            fl[3 * ni + 1] += eg * kernel[j][2];
            fl[3 * ni + 2] += eb * kernel[j][2];
          }
        }
      }
    } else if (matrix && amount > 0) {
      // ordered: a threshold per pixel, as large as the typical distance
      // between two colors of the palette
      var spread = paletteSpread(pc) * amount;
      for (y = 0; y < H; y++) {
        for (x = 0; x < W; x++) {
          i = y * W + x;
          if (!opaque[i]) {
            continue;
          }
          var t = matrix.t[((oy + y) % matrix.n) * matrix.n + ((ox + x) % matrix.n)] * spread;
          idx[i] = near(fl[3 * i] + t, fl[3 * i + 1] + t, fl[3 * i + 2] + t);
        }
      }
    } else {
      var lut = {};
      for (i = 0; i < W * H; i++) {
        if (opaque[i]) {
          var c5 = Math.round(fl[3 * i]) | (Math.round(fl[3 * i + 1]) << 5) | (Math.round(fl[3 * i + 2]) << 10);
          if (lut[c5] === undefined) {
            lut[c5] = near(c5 & 31, (c5 >> 5) & 31, c5 >> 10);
          }
          idx[i] = lut[c5];
        }
      }
    }
    return idx;
  }
  var paletteCache = null;
  function hashColors(uniq, hist) {
    var h = 0;
    for (var i = 0; i < uniq.length; i++) {
      h = (Math.imul(h, 31) + uniq[i] * 7 + hist[uniq[i]]) | 0;
    }
    return h;
  }
  // the mean distance from each palette color to the nearest other one (in
  // 5-bit units), at least 1
  function paletteSpread(pc) {
    if (pc.length < 2) {
      return 1;
    }
    var sum = 0;
    for (var a = 0; a < pc.length; a++) {
      var bd = Infinity;
      for (var b = 0; b < pc.length; b++) {
        if (a !== b) {
          var dr = pc[a][0] - pc[b][0], dg = pc[a][1] - pc[b][1], db = pc[a][2] - pc[b][2];
          bd = Math.min(bd, Math.sqrt(dr * dr + dg * dg + db * db));
        }
      }
      sum += bd;
    }
    return Math.max(1, sum / pc.length);
  }
  function dist(a, b) {
    var dr = (a & 31) - (b & 31), dg = ((a >> 5) & 31) - ((b >> 5) & 31), db = ((a >> 10) & 31) - ((b >> 10) & 31);
    return 3 * dr * dr + 4 * dg * dg + 2 * db * db;
  }
  function nearest(pal, c) {
    var best = 0, bd = Infinity;
    for (var k = 0; k < pal.length; k++) {
      var d = dist(pal[k], c);
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    return best;
  }
  function quantize(uniq, hist, n) {
    function comps(c) { return [c & 31, (c >> 5) & 31, (c >> 10) & 31]; }
    var boxes = [uniq.slice()];
    while (boxes.length < n) {
      // split the box with the widest component range (weighted by pixels)
      var bi = -1, bestScore = 0, axis = 0;
      boxes.forEach(function (b, i) {
        if (b.length < 2) {
          return;
        }
        for (var a = 0; a < 3; a++) {
          var lo = 31, hi = 0, cnt = 0;
          b.forEach(function (c) { var v = comps(c)[a]; lo = Math.min(lo, v); hi = Math.max(hi, v); cnt += hist[c]; });
          var score = (hi - lo) * Math.sqrt(cnt);
          if (score > bestScore) {
            bestScore = score;
            bi = i;
            axis = a;
          }
        }
      });
      if (bi < 0) {
        break;
      }
      var box = boxes[bi].slice().sort(function (x, y) { return comps(x)[axis] - comps(y)[axis] || x - y; });
      var total = box.reduce(function (s, c) { return s + hist[c]; }, 0);
      var acc = 0, cut = 1;
      for (var k = 0; k < box.length - 1; k++) {
        acc += hist[box[k]];
        if (acc >= total / 2) {
          cut = k + 1;
          break;
        }
        cut = k + 1;
      }
      boxes.splice(bi, 1, box.slice(0, cut), box.slice(cut));
    }
    function mean(set) {
      var s = [0, 0, 0], w = 0;
      set.forEach(function (c) { var v = comps(c); s[0] += v[0] * hist[c]; s[1] += v[1] * hist[c]; s[2] += v[2] * hist[c]; w += hist[c]; });
      return bgr(Math.round(s[0] / w), Math.round(s[1] / w), Math.round(s[2] / w));
    }
    var pal = boxes.map(mean);
    for (var round = 0; round < 4; round++) {
      var groups = pal.map(function () { return []; });
      uniq.forEach(function (c) { groups[nearest(pal, c)].push(c); });
      pal = groups.map(function (g, k) { return g.length ? mean(g) : pal[k]; });
    }
    return pal;
  }

  // CGEN chunks for the colors of cgram that differ from base, one per run
  function cgenChunks(cgram, base) {
    var out = [];
    var i = 0;
    while (i < 256) {
      if (cgram[i] === base[i]) {
        i++;
        continue;
      }
      var j = i;
      while (j < 256 && cgram[j] !== base[j]) {
        j++;
      }
      var p = new Uint8Array(4 + 2 * (j - i));
      p[0] = i;
      p[2] = j - i;
      for (var k = i; k < j; k++) {
        p[4 + 2 * (k - i)] = cgram[k] & 0xff;
        p[5 + 2 * (k - i)] = cgram[k] >> 8;
      }
      out.push({ id: 'CGEN', payload: p });
      i = j;
    }
    return out;
  }

  // an OAMT chunk without sprites: no sprites over a new logo
  function emptyOamt() {
    return new Uint8Array(OAMT_HEAD_SIZE);
  }

  var api = {
    parse: parse,
    build: build,
    chunk: chunk,
    machine: machine,
    apply: apply,
    gradTable: gradTable,
    sbgFrame: sbgFrame,
    sbgAdvance: sbgAdvance,
    objmaskTable: objmaskTable,
    barTables: barTables,
    toRgb: toRgb,
    fromRgb: fromRgb,
    bgr: bgr,
    c5to8: c5to8,
    u16: u16,
    textEntries: textEntries,
    setTextColor: setTextColor,
    spritePalettes: spritePalettes,
    logoColors: logoColors,
    CURVES: CURVES,
    mixColor: mixColor,
    stopColors: stopColors,
    gradFromStops: gradFromStops,
    gradColors: gradColors,
    stopsFromGrad: stopsFromGrad,
    EDIT_ID: EDIT_ID,
    editChunk: editChunk,
    readEdit: readEdit,
    textShades: textShades,
    blendLines: blendLines,
    mirrorLines: mirrorLines,
    barFromCrsr: barFromCrsr,
    crsrFromBar: crsrFromBar,
    logoFromImage: logoFromImage,
    logoToImage: logoToImage,
    ditherIndex: ditherIndex,
    mipmaps: mipmaps,
    resample: resample,
    DITHERS: DITHERS,
    cgenChunks: cgenChunks,
    emptyOamt: emptyOamt,
    consts: {
      LOGO_BASE: LOGO_BASE, OBJ_TILE_BASE: OBJ_TILE_BASE, OBJ_FIRST_TILE: OBJ_FIRST_TILE,
      FONT_BASE: FONT_BASE, GRAD_LINES: GRAD_LINES, BAR_MAX_LINES: BAR_MAX_LINES,
      LOGO_SIZE: LOGO_SIZE, OAMT_MAX_TILES: OAMT_MAX_TILES, OAMT_MAX_SPRITES: OAMT_MAX_SPRITES,
      SBG_SPRITES: SBG_SPRITES
    }
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.SkinLib = api;
  }
})(this);
