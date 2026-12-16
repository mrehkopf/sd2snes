/*
 * spritelib.js: a skin's sprites (OAMT) and scrolling background (SCRL) as
 * the skin editor edits them (snes/skin-format.md in the sd2snes sources).
 *
 *   SpriteLib.read(m)             -> layout: the sprites, the background and
 *                                    the sprite tiles of a machine
 *                                    (SkinLib.apply)
 *   SpriteLib.build(layout)       -> { oamt, scrl }: the chunk payloads
 *   SpriteLib.groups(sprites)     -> sprites that touch, as groups
 *   SpriteLib.convert(options)    -> sprites, map, tiles and colors made of
 *                                    pictures
 *   SpriteLib.lineLoad(layout)    -> sprites and sprite tiles per line, the
 *                                    background at its worst
 *
 * A layout: { sprites: [{ x, y, big, tile, attr }] (OAM order: the first one
 * is in front), bg: null or { first, dx, dy, pages, map }, tiles (the 960
 * data tiles of OAMT, 32 bytes each), pages (the sprite page of each line;
 * with a background its map rows decide) }. x is -256..255, y the OAM Y
 * (the first line of the sprite), tile the 9-bit tile number, attr the OAM
 * attributes without the tile's bit 8.
 *
 * No DOM: works in the browser (global SpriteLib) and in node.
 */
(function (global) {
  'use strict';
  var L = global.SkinLib || require('./skinlib.js');

  var LINES = 224;
  var MAX_TILES = 960;          // data tiles of OAMT: sprite tiles 64-255, then 3 pages of 256
  var PAGE0_TILES = 448;        // tiles 64-511 with page 0
  var MAX_SPRITES = 96;
  var SBG_SPRITES = 72;         // OAM entries 24-95 with a background
  var LINE_SPRITES = 32;        // what the PPU draws on a line
  var LINE_TILES = 34;
  var FIRST_PAL = 4;            // sprite palettes 4-7: the bar lights them up
  var OBJ_BASE = L.consts.OBJ_TILE_BASE + L.consts.OBJ_FIRST_TILE * 16;

  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function s16(v) { return v >= 0x8000 ? v - 0x10000 : v; }

  // the data tile (index into OAMT's tiles) of sprite tile t (0-511) with
  // sprite page pg; -1 for tiles 0-63, which skins can't use
  function dataTile(t, pg) {
    if (t < 64) {
      return -1;
    }
    return t < 256 ? t - 64 : 192 + 256 * pg + (t - 256);
  }
  // the sprite tile of part (cx, cy) of a sprite whose first tile is t: the
  // column wraps in its row of 16, the row in its table of 256
  function partTile(t, cx, cy) {
    return (t & 0x100) | ((t + 16 * cy) & 0xf0) | ((t + cx) & 0x0f);
  }

  // ---------------------------------------------------------------------
  // reading and writing

  function read(m) {
    var lay = { sprites: [], bg: null, tiles: new Uint8Array(MAX_TILES * 32), pages: new Uint8Array(LINES) };
    var p = m.oamt;
    var i;
    if (p) {
      var s = p[2];
      if (m.sbg && s > MAX_SPRITES - SBG_SPRITES) {
        s = MAX_SPRITES - SBG_SPRITES;          // the background has taken the others
      }
      var hi = 4 + LINES + 4 * p[2];
      for (i = 0; i < s; i++) {
        var o = 4 + LINES + 4 * i;
        var hb = (p[hi + (i >> 2)] >> ((i & 3) * 2)) & 3;
        var x = p[o] | ((hb & 1) << 8);
        lay.sprites.push({ x: x >= 256 ? x - 512 : x, y: p[o + 1], big: !!(hb & 2),
                           tile: p[o + 2] | ((p[o + 3] & 1) << 8), attr: p[o + 3] & 0xfe });
      }
      for (i = 0; i < LINES; i++) {
        lay.pages[i] = p[4 + i] & 3;
      }
    }
    for (i = 0; i < MAX_TILES * 16; i++) {
      var w = m.vram[OBJ_BASE + i];
      lay.tiles[2 * i] = w & 0xff;
      lay.tiles[2 * i + 1] = w >> 8;
    }
    if (m.sbg) {
      var b = m.sbg;
      lay.bg = { first: b[0], dx: s16(u16(b, 2)), dy: s16(u16(b, 4)), pages: Array.prototype.slice.call(b, 6, 14),
                 map: [] };
      for (i = 0; i < 64; i++) {
        lay.bg.map.push(u16(b, 14 + 2 * i));
      }
    }
    return lay;
  }

  // the data tiles a layout uses: flags (1 = sprite, 2 = background)
  function usedTiles(lay) {
    var used = new Uint8Array(MAX_TILES);
    function mark(t, n, pg, flag) {
      for (var cy = 0; cy < n; cy++) {
        for (var cx = 0; cx < n; cx++) {
          var d = dataTile(partTile(t, cx, cy), pg);
          if (d >= 0) {
            used[d] |= flag;
          }
        }
      }
    }
    var pagesOf = linePages(lay);
    lay.sprites.forEach(function (s) {
      var n = s.big ? 4 : 2;
      var seen = {};
      // the pages of the lines the sprite is on (tiles 256-511 depend on them)
      for (var y = 0; y < 8 * n; y++) {
        var line = (s.y + y) & 0xff;
        var pg = line < LINES ? pagesOf[line] : 0;
        if (!seen[pg]) {
          seen[pg] = true;
          mark(s.tile, n, pg, 1);
        }
      }
    });
    if (lay.bg) {
      for (var r = 0; r < 8; r++) {
        for (var c = 0; c < 8; c++) {
          var e = lay.bg.map[8 * r + c];
          if (e) {
            mark((e & 0xff) | ((e & 0x100)), 4, lay.bg.pages[r] & 3, 2);
          }
        }
      }
    }
    return used;
  }
  // the pages of the lines the sprites of OAMT can be on: OAMT's own, or with
  // a background, any page of a map row (the rows move)
  function linePages(lay) {
    if (!lay.bg) {
      return lay.pages;
    }
    var pg = new Uint8Array(LINES);
    var all = lay.bg.pages.every(function (v) { return (v & 3) === (lay.bg.pages[0] & 3); });
    pg.fill(all ? lay.bg.pages[0] & 3 : 0);
    return pg;
  }

  function build(lay) {
    var s = lay.sprites.length;
    var used = usedTiles(lay);
    var t = 0;
    for (var i = 0; i < MAX_TILES; i++) {
      if (used[i]) {
        t = i + 1;
      }
    }
    var hi = 4 + LINES + 4 * s;
    var p = new Uint8Array(hi + ((s + 3) >> 2) + 32 * t);
    p[0] = t & 0xff;
    p[1] = t >> 8;
    p[2] = s;
    for (i = 0; i < LINES; i++) {
      p[4 + i] = lay.pages[i] & 3;
    }
    lay.sprites.forEach(function (sp, k) {
      var o = 4 + LINES + 4 * k;
      var x = sp.x & 0x1ff;
      p[o] = x & 0xff;
      p[o + 1] = sp.y & 0xff;
      p[o + 2] = sp.tile & 0xff;
      p[o + 3] = (sp.attr & 0xfe) | ((sp.tile >> 8) & 1);
      p[hi + (k >> 2)] |= ((x >> 8) | (sp.big ? 2 : 0)) << ((k & 3) * 2);
    });
    p.set(lay.tiles.subarray(0, 32 * t), hi + ((s + 3) >> 2));
    var scrl = null;
    if (lay.bg) {
      var b = lay.bg;
      scrl = new Uint8Array(14 + 128);
      scrl[0] = b.first;
      scrl[2] = b.dx & 0xff;
      scrl[3] = (b.dx >> 8) & 0xff;
      scrl[4] = b.dy & 0xff;
      scrl[5] = (b.dy >> 8) & 0xff;
      for (i = 0; i < 8; i++) {
        scrl[6 + i] = b.pages[i] & 3;
      }
      for (i = 0; i < 64; i++) {
        scrl[14 + 2 * i] = b.map[i] & 0xff;
        scrl[15 + 2 * i] = b.map[i] >> 8;
      }
    }
    return { oamt: p, scrl: scrl };
  }

  // ---------------------------------------------------------------------
  // looking at sprites

  function box(s) {
    var n = s.big ? 32 : 16;
    return { x0: s.x, y0: s.y, x1: s.x + n, y1: s.y + n };
  }

  // the sprites that touch or overlap each other, as groups of indices (in
  // OAM order; the groups in the order of their first sprite)
  function groups(sprites) {
    var parent = sprites.map(function (s, i) { return i; });
    function find(i) {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    }
    var boxes = sprites.map(box);
    for (var i = 0; i < sprites.length; i++) {
      for (var j = i + 1; j < sprites.length; j++) {
        var a = boxes[i], b = boxes[j];
        if (a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1) {
          parent[find(j)] = find(i);
        }
      }
    }
    var out = [], at = {};
    sprites.forEach(function (s, k) {
      var r = find(k);
      if (at[r] === undefined) {
        at[r] = out.length;
        out.push([]);
      }
      out[at[r]].push(k);
    });
    return out;
  }

  // pixel (0-15) of data tile d at (x, y)
  function tilePixel(tiles, d, x, y) {
    var o = 32 * d, b = 7 - x;
    return ((tiles[o + 2 * y] >> b) & 1) | (((tiles[o + 2 * y + 1] >> b) & 1) << 1) |
      (((tiles[o + 16 + 2 * y] >> b) & 1) << 2) | (((tiles[o + 17 + 2 * y] >> b) & 1) << 3);
  }

  // the sprites of a layout drawn into rgba (w x h, sprite pixels, at their
  // place minus (ox, oy)); the first sprite in front; pages as on line 0
  // unless given; returns the number of pixels drawn
  function draw(lay, list, cgram, rgba, w, h, ox, oy, page) {
    var n = 0;
    for (var k = list.length - 1; k >= 0; k--) {
      var s = list[k];
      var size = s.big ? 32 : 16;
      var pal = 128 + 16 * ((s.attr >> 1) & 7);
      var hf = s.attr & 0x40, vf = s.attr & 0x80;
      for (var y = 0; y < size; y++) {
        var py = s.y + y - oy;
        if (py < 0 || py >= h) {
          continue;
        }
        var sy = vf ? size - 1 - y : y;
        for (var x = 0; x < size; x++) {
          var px = s.x + x - ox;
          if (px < 0 || px >= w) {
            continue;
          }
          var sx = hf ? size - 1 - x : x;
          var d = dataTile(partTile(s.tile, sx >> 3, sy >> 3), page || 0);
          var v = d >= 0 ? tilePixel(lay.tiles, d, sx & 7, sy & 7) : 0;
          if (v) {
            var c = cgram[pal + v], q = (py * w + px) * 4;
            rgba[q] = L.c5to8(c & 31);
            rgba[q + 1] = L.c5to8((c >> 5) & 31);
            rgba[q + 2] = L.c5to8(c >> 10);
            rgba[q + 3] = 255;
            n++;
          }
        }
      }
    }
    return n;
  }

  // the CGRAM entries the sprites and the background of a layout use
  function colorsUsed(lay, out) {
    var use = out || new Uint8Array(256);
    var pagesOf = linePages(lay);
    function scan(t, n, pg, pal) {
      for (var cy = 0; cy < n; cy++) {
        for (var cx = 0; cx < n; cx++) {
          var d = dataTile(partTile(t, cx, cy), pg);
          if (d < 0) {
            continue;
          }
          for (var y = 0; y < 8; y++) {
            for (var x = 0; x < 8; x++) {
              var v = tilePixel(lay.tiles, d, x, y);
              if (v) {
                use[128 + 16 * pal + v] = 1;
              }
            }
          }
        }
      }
    }
    lay.sprites.forEach(function (s) {
      if (s.y >= LINES && s.y + (s.big ? 32 : 16) <= 256) {
        return;                         // below the screen
      }
      scan(s.tile, s.big ? 4 : 2, pagesOf[Math.min(s.y, LINES - 1)], (s.attr >> 1) & 7);
    });
    if (lay.bg) {
      lay.bg.map.forEach(function (e, i) {
        if (e) {
          scan((e & 0xff) | (e & 0x100), 4, lay.bg.pages[i >> 3] & 3, (e >> 9) & 7);
        }
      });
    }
    return use;
  }

  // the CGRAM entries the logo (8bpp, VRAM from 0) uses
  function logoColors(m, out) {
    var use = out || new Uint8Array(256);
    for (var t = 0; t < 32 * 7; t++) {
      for (var y = 0; y < 8; y++) {
        var w0 = m.vram[t * 32 + y], w1 = m.vram[t * 32 + 8 + y];
        var w2 = m.vram[t * 32 + 16 + y], w3 = m.vram[t * 32 + 24 + y];
        for (var x = 0; x < 8; x++) {
          var b = 7 - x;
          var v = ((w0 >> b) & 1) | (((w0 >> (b + 8)) & 1) << 1) | (((w1 >> b) & 1) << 2) |
            (((w1 >> (b + 8)) & 1) << 3) | (((w2 >> b) & 1) << 4) | (((w2 >> (b + 8)) & 1) << 5) |
            (((w3 >> b) & 1) << 6) | (((w3 >> (b + 8)) & 1) << 7);
          if (v) {
            use[v] = 1;
          }
        }
      }
    }
    return use;
  }

  // ---------------------------------------------------------------------
  // what the PPU can draw: per line the sprites in range (at most 32) and
  // their 8-pixel slivers (at most 34) with the rules of preview.js (objLine)

  function staticLoad(sprites, line, acc) {
    for (var k = 0; k < sprites.length; k++) {
      var s = sprites[k], n = s.big ? 32 : 16;
      if (((line - s.y) & 0xff) >= n || s.x <= -n || s.x >= 256) {
        continue;
      }
      acc.sprites++;
      for (var c = 0; c < n; c += 8) {
        if (s.x + c > -8 && s.x + c < 256) {
          acc.tiles++;
        }
      }
    }
  }
  // the most background sprites and slivers a map row puts on a line, over
  // the horizontal positions it can be at (only x = 0 if it doesn't move
  // sideways)
  function rowLoad(bg, r) {
    var best = { sprites: 0, tiles: 0 };
    var xs = bg.dx ? 256 : 1;
    for (var xi = 0; xi < xs; xi++) {
      var col0 = xi >> 5, n = xi & 31, sp = 0, ti = 0;
      for (var c = 0; c < 9; c++) {
        var x = (n ? -n : 0) + 32 * c;
        if (x >= 256 || !bg.map[8 * r + ((col0 + c) & 7)]) {
          continue;
        }
        sp++;
        for (var q = 0; q < 32; q += 8) {
          if (x + q > -8 && x + q < 256) {
            ti++;
          }
        }
      }
      if (ti > best.tiles || (ti === best.tiles && sp > best.sprites)) {
        best = { sprites: sp, tiles: ti };
      }
    }
    return best;
  }
  function lineLoad(lay) {
    var out = [];
    var rows = null, worst = null;
    if (lay.bg) {
      rows = [];
      for (var r = 0; r < 8; r++) {
        rows.push(rowLoad(lay.bg, r));
      }
      worst = rows.reduce(function (a, b) { return b.tiles > a.tiles ? b : a; });
    }
    for (var y = 0; y < LINES; y++) {
      var acc = { sprites: 0, tiles: 0 };
      if (!lay.bg || y >= lay.bg.first) {
        staticLoad(lay.sprites, y, acc);
      }
      var bgl = { sprites: 0, tiles: 0 };
      if (lay.bg && y >= lay.bg.first) {
        // standing still vertically: the row at this line; moving: any row
        bgl = lay.bg.dy ? worst : rows[((y - lay.bg.first) >> 5) & 7];
      }
      var sp = acc.sprites + bgl.sprites, ti = acc.tiles + bgl.tiles;
      out.push({ sprites: acc.sprites, tiles: acc.tiles, bgSprites: bgl.sprites, bgTiles: bgl.tiles,
                 lost: Math.max(0, ti - LINE_TILES), dropped: Math.max(0, sp - LINE_SPRITES) });
    }
    return out;
  }

  // ---------------------------------------------------------------------
  // pictures to sprites

  function to5(v) { return Math.round(v * 31 / 255); }
  function rgb555(r, g, b) { return to5(r) | (to5(g) << 5) | (to5(b) << 10); }
  function dist(a, b) {
    var dr = (a & 31) - (b & 31), dg = ((a >> 5) & 31) - ((b >> 5) & 31), db = (a >> 10) - (b >> 10);
    return 3 * dr * dr + 4 * dg * dg + 2 * db * db;      // (as SkinLib.ditherIndex)
  }
  var CLEAR = 0xffff;

  // the pixels of a cell (size x size from x, y of rgba w x h): rgba
  // (transparent pixels, alpha below half, as 0) and px (BGR555, CLEAR where
  // transparent or outside); null if it has none
  function cellPixels(rgba, w, h, x0, y0, size) {
    var px = new Uint16Array(size * size);
    var out = new Uint8Array(size * size * 4);
    var any = false;
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        var X = x0 + x, Y = y0 + y, v = CLEAR, i = y * size + x;
        if (X >= 0 && X < w && Y >= 0 && Y < h) {
          var q = (Y * w + X) * 4;
          if (rgba[q + 3] >= 128) {
            v = rgb555(rgba[q], rgba[q + 1], rgba[q + 2]);
            out[4 * i] = rgba[q];
            out[4 * i + 1] = rgba[q + 1];
            out[4 * i + 2] = rgba[q + 2];
            out[4 * i + 3] = 255;
            any = true;
          }
        }
        px[i] = v;
      }
    }
    return any ? { px: px, rgba: out } : null;
  }

  // sprites that cover the opaque pixels of a picture (rgba w x h): [{ x, y,
  // size }]. Tried, and the cheapest taken (a sprite costs as much as
  // spriteCost tiles; few: the fewest sprites, whatever the tiles):
  //   - bands of 16 lines (16 offsets), in each 16x16 sprites from the
  //     first column with pixels, then from the next one after them (the
  //     fewest for the band); where two bands have sprites at the same two
  //     neighbouring places, one 32x32 sprite for the four (with few also
  //     where three of the four are there)
  //   - a grid of 32x32 squares (offsets in steps of 2): one 32x32 sprite
  //     where three or four of a square's 16x16 quarters have pixels, else
  //     16x16 ones (only this with gridOnly: its rows of 32 lines don't
  //     overlap, so each can have a sprite page of its own)
  function cover(rgba, w, h, spriteCost, few, gridOnly) {
    var x0 = w, y0 = h, x1 = -1, y1 = -1, x, y;
    var pref = new Uint16Array((h + 1) * w);     // opaque pixels of column x above line y
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var o = rgba[(y * w + x) * 4 + 3] >= 128 ? 1 : 0;
        pref[(y + 1) * w + x] = pref[y * w + x] + o;
        if (o) {
          if (x < x0) { x0 = x; }
          if (x > x1) { x1 = x; }
          if (y < y0) { y0 = y; }
          if (y > y1) { y1 = y; }
        }
      }
    }
    if (x1 < 0) {
      return [];
    }
    function col(x, a, b) {           // pixels in column x, lines a to b - 1
      if (x < 0 || x >= w) {
        return false;
      }
      a = Math.max(0, a);
      b = Math.min(h, b);
      return a < b && pref[b * w + x] !== pref[a * w + x];
    }
    function area(xa, ya, n) {
      for (var xx = xa; xx < xa + n; xx++) {
        if (col(xx, ya, ya + n)) {
          return true;
        }
      }
      return false;
    }
    var sc = few ? 100000 : spriteCost || 4;
    var best = null, bestCost = Infinity;
    function consider(list) {
      var c = 0;
      list.forEach(function (s) { c += sc + (s.size === 32 ? 16 : 4); });
      if (c < bestCost) {
        bestCost = c;
        best = list;
      }
    }
    var oy, ox, k;
    // bands
    for (oy = 0; oy < (gridOnly ? 0 : 16); oy++) {
      var bands = [];
      for (var by = y0 - oy; by <= y1; by += 16) {
        var xs = {};
        for (x = x0; x <= x1; ) {
          if (col(x, by, by + 16)) {
            xs[x] = true;
            x += 16;
          } else {
            x++;
          }
        }
        bands.push({ y: by, xs: xs });
      }
      var list = [];
      for (k = 0; k < bands.length; k++) {
        var A = bands[k].xs, B = k + 1 < bands.length ? bands[k + 1].xs : {};
        var keys = Object.keys(A).map(Number).sort(function (p, q) { return p - q; });
        keys.forEach(function (x) {
          if (!A[x]) {
            return;
          }
          var have = (A[x + 16] ? 1 : 0) + (B[x] ? 1 : 0) + (B[x + 16] ? 1 : 0);
          if (have === 3 || (few && have === 2)) {
            list.push({ x: x, y: bands[k].y, size: 32 });
            delete A[x];
            delete A[x + 16];
            delete B[x];
            delete B[x + 16];
          }
        });
        Object.keys(A).forEach(function (x) { list.push({ x: +x, y: bands[k].y, size: 16 }); });
      }
      consider(list);
    }
    // a grid of squares
    for (oy = 0; oy < 32; oy += 2) {
      for (ox = 0; ox < 32; ox += 2) {
        var g = [];
        for (var gy = y0 - oy; gy <= y1; gy += 32) {
          for (var gx = x0 - ox; gx <= x1; gx += 32) {
            var q = [];
            for (var i = 0; i < 4; i++) {
              var qx = gx + 16 * (i & 1), qy = gy + 16 * (i >> 1);
              if (area(qx, qy, 16)) {
                q.push({ x: qx, y: qy, size: 16 });
              }
            }
            if (q.length >= 3) {
              g.push({ x: gx, y: gy, size: 32 });
            } else {
              g = g.concat(q);
            }
          }
        }
        consider(g);
      }
    }
    return best;
  }

  // colors for cells from sprite palettes 4-7: each cell takes one palette,
  // whose entries are either fixed (used by other sprites: they stay, and a
  // cell can use them too) or free (set here). First an exact fit, cell by
  // cell; if the colors don't fit, rounds of choosing each palette's free
  // colors (weighted k-means, fixed colors stay) and moving each cell to
  // the palette that shows it best.
  //   cells: [{ px, weight (how often it is used, 1 if not given) }];
  //   pals: [{ fixed: [{ index, color }], free: [index] }]
  //   -> { cellPal: [0-3], colors: [[{ index, color }] per palette], exact }
  function quantize(cells, pals) {
    var hist = cells.map(function (c) {
      var h = {}, wt = c.weight || 1;
      for (var i = 0; i < c.px.length; i++) {
        if (c.px[i] !== CLEAR) {
          h[c.px[i]] = (h[c.px[i]] || 0) + wt;
        }
      }
      return Object.keys(h).map(function (k) { return { c: +k, n: h[k] }; });
    });
    var P = pals.length;
    // exact: the biggest cells first, each into the palette that needs the
    // fewest new colors for it
    var sets = pals.map(function (p) { return p.fixed.map(function (e) { return e.color; }); });
    var room = pals.map(function (p) { return p.free.length; });
    var order = cells.map(function (c, i) { return i; }).sort(function (a, b) { return hist[b].length - hist[a].length; });
    var cellPal = new Array(cells.length);
    var exact = true;
    for (var oi = 0; oi < order.length && exact; oi++) {
      var ci = order[oi], best = -1, bestNeed = 99;
      for (var p = 0; p < P; p++) {
        var need = hist[ci].filter(function (e) { return sets[p].indexOf(e.c) < 0; }).length;
        if (need <= room[p] && need < bestNeed) {
          best = p;
          bestNeed = need;
        }
      }
      if (best < 0) {
        exact = false;
        break;
      }
      hist[ci].forEach(function (e) {
        if (sets[best].indexOf(e.c) < 0) {
          sets[best].push(e.c);
          room[best]--;
        }
      });
      cellPal[ci] = best;
    }
    var colors;
    if (exact) {
      colors = pals.map(function (pl, p) {
        var add = sets[p].slice(pl.fixed.length);
        return pl.fixed.concat(add.map(function (c, k) { return { index: pl.free[k], color: c }; }));
      });
      return { cellPal: cellPal, colors: colors, exact: true };
    }
    // approximate
    function nearestIn(list, c) {
      var bd = Infinity, bc = 0;
      for (var i = 0; i < list.length; i++) {
        var d = dist(list[i], c);
        if (d < bd) {
          bd = d;
          bc = list[i];
        }
      }
      return { d: bd, c: bc };
    }
    function cost(ci, list) {
      if (!list.length) {
        return Infinity;
      }
      var s = 0;
      hist[ci].forEach(function (e) { s += e.n * nearestIn(list, e.c).d; });
      return s;
    }
    // start: cells by their mean color into the palettes with room, then all
    var cents = pals.map(function (pl) { return pl.fixed.map(function (e) { return e.color; }); });
    var usable = [];
    for (p = 0; p < P; p++) {
      if (pals[p].free.length || pals[p].fixed.length) {
        usable.push(p);
      }
    }
    if (!usable.length) {
      return { cellPal: cells.map(function () { return 0; }), colors: pals.map(function () { return []; }), exact: false, none: true };
    }
    cells.forEach(function (c, ci) { cellPal[ci] = usable[ci % usable.length]; });
    var ranked = order.slice();
    ranked.forEach(function (ci, k) { cellPal[ci] = usable[k % usable.length]; });
    var free = pals.map(function () { return []; });
    for (var round = 0; round < 6; round++) {
      // each palette's free colors from its cells
      for (p = 0; p < P; p++) {
        var w = {};
        cells.forEach(function (c, ci) {
          if (cellPal[ci] === p) {
            hist[ci].forEach(function (e) { w[e.c] = (w[e.c] || 0) + e.n; });
          }
        });
        var pts = Object.keys(w).map(function (k) { return { c: +k, n: w[k] }; });
        free[p] = kmeans(pts, pals[p].fixed.map(function (e) { return e.color; }), pals[p].free.length);
        cents[p] = pals[p].fixed.map(function (e) { return e.color; }).concat(free[p]);
      }
      // each cell to its best palette
      var moved = false;
      cells.forEach(function (c, ci) {
        var bp = cellPal[ci], bc = cost(ci, cents[bp]);
        usable.forEach(function (q) {
          var cq = cost(ci, cents[q]);
          if (cq < bc) {
            bc = cq;
            bp = q;
          }
        });
        if (bp !== cellPal[ci]) {
          cellPal[ci] = bp;
          moved = true;
        }
      });
      if (!moved && round > 0) {
        break;
      }
    }
    colors = pals.map(function (pl, p) {
      return pl.fixed.concat(free[p].map(function (c, k) { return { index: pl.free[k], color: c }; }));
    });
    return { cellPal: cellPal, colors: colors, exact: false };
  }

  // k colors for weighted points, with fixed colors that stay; 5-bit RGB
  function kmeans(pts, fixed, k) {
    if (!k || !pts.length) {
      return [];
    }
    var out = [];
    function err(c, list) {
      var bd = Infinity;
      for (var i = 0; i < list.length; i++) {
        var d = dist(list[i], c);
        if (d < bd) {
          bd = d;
        }
      }
      return bd;
    }
    // seeds: the point worst shown so far, weighted
    var all = fixed.slice();
    while (out.length < k) {
      var best = -1, bw = 0;
      for (var i = 0; i < pts.length; i++) {
        var e = all.length ? err(pts[i].c, all) * pts[i].n : pts[i].n;
        if (e > bw) {
          bw = e;
          best = i;
        }
      }
      if (best < 0) {
        break;                  // every point shown exactly
      }
      out.push(pts[best].c);
      all.push(pts[best].c);
    }
    for (var it = 0; it < 8; it++) {
      var sums = out.map(function () { return [0, 0, 0, 0]; });
      pts.forEach(function (pt) {
        var bd = Infinity, bi = -1;
        fixed.forEach(function (f) {
          var d = dist(f, pt.c);
          if (d < bd) {
            bd = d;
            bi = -1;
          }
        });
        out.forEach(function (o, j) {
          var d = dist(o, pt.c);
          if (d < bd) {
            bd = d;
            bi = j;
          }
        });
        if (bi >= 0) {
          var s = sums[bi];
          s[0] += (pt.c & 31) * pt.n;
          s[1] += ((pt.c >> 5) & 31) * pt.n;
          s[2] += (pt.c >> 10) * pt.n;
          s[3] += pt.n;
        }
      });
      var changed = false;
      out = out.map(function (o, j) {
        var s = sums[j];
        if (!s[3]) {
          return o;
        }
        var c = Math.round(s[0] / s[3]) | (Math.round(s[1] / s[3]) << 5) | (Math.round(s[2] / s[3]) << 10);
        if (c !== o) {
          changed = true;
        }
        return c;
      });
      if (!changed) {
        break;
      }
    }
    return out;
  }

  // the 8x8 tiles (4bpp, 32 bytes each, in rows) of a cell of entries;
  // flipped as given
  function cellTiles(ent, size, hf, vf) {
    var n = size >> 3;
    var tiles = [];
    for (var ty = 0; ty < n; ty++) {
      for (var tx = 0; tx < n; tx++) {
        var t = new Uint8Array(32);
        for (var y = 0; y < 8; y++) {
          for (var x = 0; x < 8; x++) {
            var sx = tx * 8 + x, sy = ty * 8 + y;
            if (hf) { sx = size - 1 - sx; }
            if (vf) { sy = size - 1 - sy; }
            var v = ent[sy * size + sx], b = 0x80 >> x;
            if (v & 1) { t[2 * y] |= b; }
            if (v & 2) { t[2 * y + 1] |= b; }
            if (v & 4) { t[16 + 2 * y] |= b; }
            if (v & 8) { t[17 + 2 * y] |= b; }
          }
        }
        tiles.push(t);
      }
    }
    return tiles;
  }
  function key(tiles) {
    return tiles.map(function (t) { return Array.prototype.join.call(t, ','); }).join('|');
  }

  // places for new tiles: 4x4 blocks and 2x2 quads of sprite tiles (each in
  // its table of 256), around the data tiles used. Rows 4-15 of tiles are
  // 64-255, which no page changes; rows 16-31 are 256-511 of a page.
  function TileSpace(used) {
    this.used = new Uint8Array(MAX_TILES);
    for (var i = 0; i < MAX_TILES; i++) {
      this.used[i] = used[i] ? 1 : 0;
    }
  }
  TileSpace.prototype.free = function (t, n, pg) {
    for (var cy = 0; cy < n; cy++) {
      for (var cx = 0; cx < n; cx++) {
        var d = dataTile(partTile(t, cx, cy), pg);
        if (d < 0 || this.used[d]) {
          return false;
        }
      }
    }
    return true;
  };
  TileSpace.prototype.take = function (t, n, pg) {
    for (var cy = 0; cy < n; cy++) {
      for (var cx = 0; cx < n; cx++) {
        this.used[dataTile(partTile(t, cx, cy), pg)] = 1;
      }
    }
  };
  // the first free block (n = 4) or quad (n = 2) in tile rows r0 to r1 - 1
  // with page pg; quads go first where a block is partly used already, so
  // that whole blocks stay free; -1 if there is none
  TileSpace.prototype.alloc = function (n, r0, r1, pg) {
    var t, best = -1, bestScore = -1;
    for (var row = r0; row < r1; row += n) {
      for (var col = 0; col < 16; col += n) {
        t = row * 16 + col;
        if (!this.free(t, n, pg)) {
          continue;
        }
        if (n === 4) {
          this.take(t, 4, pg);
          return t;
        }
        var bt = (row & ~3) * 16 + (col & ~3), score = 0;
        for (var cy = 0; cy < 4; cy++) {
          for (var cx = 0; cx < 4; cx++) {
            if (this.used[dataTile(partTile(bt, cx, cy), pg)]) {
              score++;
            }
          }
        }
        if (score > bestScore) {
          bestScore = score;
          best = t;
        }
      }
    }
    if (best >= 0) {
      this.take(best, 2, pg);
    }
    return best;
  };
  // the free blocks in tile rows r0 to r1 - 1 with page pg
  TileSpace.prototype.blocks = function (r0, r1, pg) {
    var n = 0;
    for (var row = r0; row < r1; row += 4) {
      for (var col = 0; col < 16; col += 4) {
        if (this.free(row * 16 + col, 4, pg)) {
          n++;
        }
      }
    }
    return n;
  };

  // pictures to sprites and a background
  //   o.pics: [{ rgba (256 x 224, the screen), prio (0-3), dither }], front
  //   first; dither: { dither, amount } as SkinLib.DITHERS (none if not given)
  //   o.bg: null or { rgba (256 x 256, the whole map), prio, dither, rows
  //   (the map rows that can be on the screen; others get no tiles) }
  //   o.cgram: the colors now; o.fixed: CGRAM entries that must stay (used
  //   by other sprites, the logo, the text); o.used: data tiles in use
  //   o.maxSprites: how many sprites may be made; o.sharedOnly: sprites only
  //   in tiles 64-255 (a background that stays uses several pages)
  //   o.linePages: without a background, sprites may use all pages, by lines;
  //   o.keptLines: the page lines must have for the sprites that stay (224,
  //   -1 where any)
  // Equal cells (also flipped) share their tiles; equal cells get their
  // colors together, and are dithered each on its own (error diffusion
  // stays inside a cell), so they stay equal.
  // -> { sprites: [{ x, y, big, tile, attr, pic }], map: [64] or null,
  //      tiles: [{ d, bytes }], colors: [{ index, color }], exact,
  //      blocks (different background blocks), dropped (map entries of
  //      background blocks left out: no room for their tiles),
  //      droppedSprites, cutSprites (sprites over maxSprites), need (the
  //      sprites each picture needs, before any are left out), notes }
  function convert(o) {
    var notes = [];
    // what a sprite is worth in tiles: the tiles left per sprite left
    var free = 0;
    for (var d = 0; d < PAGE0_TILES; d++) {
      if (!o.used[d]) {
        free++;
      }
    }
    var spriteCost = Math.max(2, Math.min(64, free / Math.max(1, o.maxSprites)));
    function picCells(few, grid) {
      var out = [];
      (o.pics || []).forEach(function (pic, pi) {
        cover(pic.rgba, 256, LINES, spriteCost, few, grid).forEach(function (c) {
          c.pic = pi;
          c.prio = pic.prio;
          c.dither = pic.dither;
          c.src = pic.rgba;
          out.push(c);
        });
      });
      return out;
    }
    var cells = picCells(false, false);
    // more tiles than page 0 has, and no background: the sprites can take
    // other pages, by lines (OAMT's page of each line), in rows of 32 lines
    var tileNeed = cells.reduce(function (n, c) { return n + (c.size === 32 ? 16 : 4); }, 0);
    var page0 = 0;
    for (var d0 = 0; d0 < PAGE0_TILES; d0++) {
      if (!o.used[d0]) {
        page0++;
      }
    }
    var strips = !o.bg && !!o.linePages && tileNeed > page0;
    if (strips) {
      cells = picCells(false, true);
    }
    if (cells.length > o.maxSprites) {
      var fewer = picCells(true, strips);         // the fewest sprites, whatever the tiles
      if (fewer.length < cells.length) {
        cells = fewer;
      }
    }
    var need = (o.pics || []).map(function () { return 0; });      // sprites each picture needs
    cells.forEach(function (c) { need[c.pic]++; });
    var cutSprites = Math.max(0, cells.length - o.maxSprites);
    if (cutSprites) {
      notes.push({ warn: true, text: 'The pictures need ' + cells.length + ' sprites, but only ' + o.maxSprites +
                   ' are left: the last ' + cutSprites + ' are left out.' });
      cells.length = Math.max(0, o.maxSprites);
    }
    cells = cells.map(function (c) {
      var p = cellPixels(c.src, 256, LINES, c.x, c.y, c.size);
      c.px = p.px;
      c.rgba = p.rgba;
      return c;
    });
    var map = null, hidden = [];
    if (o.bg) {
      map = new Array(64).fill(0);
      for (var r = 0; r < 8; r++) {
        if (o.bg.rows && !o.bg.rows[r]) {
          hidden.push(r);         // never on the screen: no tiles needed
          continue;
        }
        for (var c = 0; c < 8; c++) {
          var bp = cellPixels(o.bg.rgba, 256, 256, 32 * c, 32 * r, 32);
          if (bp) {
            cells.push({ x: 32 * c, y: 32 * r, size: 32, px: bp.px, rgba: bp.rgba, block: 8 * r + c,
                         prio: o.bg.prio || 0, dither: o.bg.dither });
          }
        }
      }
    }
    // equal cells once
    var uniq = [], byKey = {};
    cells.forEach(function (cell) {
      var d = cell.dither && cell.dither.dither !== 'none' && cell.dither.amount > 0 ? cell.dither : null;
      var k = cell.size + (d ? ':' + d.dither + ':' + d.amount : '') + ':' + Array.prototype.join.call(cell.rgba, ',');
      if (byKey[k] === undefined) {
        byKey[k] = uniq.length;
        uniq.push({ size: cell.size, px: cell.px, rgba: cell.rgba, x: cell.x, y: cell.y, dither: d, weight: 0 });
      }
      cell.u = byKey[k];
      uniq[cell.u].weight++;
    });
    // the palettes: fixed entries keep their colors, the rest is free
    var pals = [];
    for (var p = FIRST_PAL; p < 8; p++) {
      var pl = { fixed: [], free: [] };
      for (var e = 1; e < 16; e++) {
        var idx = 128 + 16 * p + e;
        if (o.fixed[idx]) {
          pl.fixed.push({ index: idx, color: o.cgram[idx] });
        } else {
          pl.free.push(idx);
        }
      }
      pals.push(pl);
    }
    var q = uniq.length ? quantize(uniq, pals) : { cellPal: [], colors: pals.map(function (x) { return x.fixed; }), exact: true };
    if (q.none) {
      notes.push({ warn: true, text: 'Sprite palettes 4-7 have no colors left for the new sprites.' });
    }
    var colors = [];
    q.colors.forEach(function (list) {
      list.forEach(function (en) {
        if (!o.fixed[en.index]) {
          colors.push(en);
        }
      });
    });
    // each different cell: its pixels as palette entries (dithered), and
    // its tiles; equal ones (also flipped) are one shape
    var shapes = [], made = {};
    uniq.forEach(function (u, ui) {
      u.pal = FIRST_PAL + q.cellPal[ui];
      var list = q.colors[q.cellPal[ui]];
      var n2 = u.size * u.size;
      var fl = new Float32Array(n2 * 3), opaque = new Uint8Array(n2);
      for (var i = 0; i < n2; i++) {
        fl[3 * i] = u.rgba[4 * i] * 31 / 255;
        fl[3 * i + 1] = u.rgba[4 * i + 1] * 31 / 255;
        fl[3 * i + 2] = u.rgba[4 * i + 2] * 31 / 255;
        opaque[i] = u.rgba[4 * i + 3] ? 1 : 0;
      }
      var pc = list.map(function (en) { return [en.color & 31, (en.color >> 5) & 31, en.color >> 10]; });
      var ix = L.ditherIndex(fl, opaque, u.size, u.size, pc, u.dither ? u.dither.dither : 'none',
                             u.dither ? u.dither.amount : 0, u.x, u.y);
      var ent = new Uint8Array(n2);
      for (i = 0; i < n2; i++) {
        ent[i] = ix[i] < 0 ? 0 : list[ix[i]].index & 15;
      }
      var plain = cellTiles(ent, u.size, false, false);
      var kp = u.pal + ':' + u.size + ':' + key(plain);
      u.flip = 0;
      if (made[kp] !== undefined) {
        u.shape = made[kp];
        return;
      }
      // the same picture flipped?
      var tries = [[0x40, true, false], [0x80, false, true], [0xc0, true, true]];
      for (var f = 0; f < tries.length; f++) {
        var kf = u.pal + ':' + u.size + ':' + key(cellTiles(ent, u.size, tries[f][1], tries[f][2]));
        if (made[kf] !== undefined) {
          u.shape = made[kf];
          u.flip = tries[f][0];
          return;
        }
      }
      u.shape = made[kp] = shapes.length;
      shapes.push({ size: u.size, tiles: plain, sprite: false, rows: {}, cells: 0 });
    });
    cells.forEach(function (cell) {
      var sh = shapes[uniq[cell.u].shape];
      sh.cells++;
      if (cell.block === undefined) {
        sh.sprite = true;
      } else {
        sh.rows[cell.block >> 3] = true;
      }
    });

    // where the shapes go: plan.at[shape] = { page: tile } (-1 for the
    // tiles 64-255, which every page has); plan.pages: the page of each map row
    // the tile of a cell in a plan, or undefined
    function tileOf(plan, cell, ci) {
      var at = plan.at[uniq[cell.u].shape];
      if (!at) {
        return undefined;
      }
      if (at[-1] !== undefined) {
        return at[-1];
      }
      return at[cell.block !== undefined ? plan.pages[cell.block >> 3] : plan.cellPage ? plan.cellPage[ci] : 0];
    }
    function placed(plan) {
      var n = 0;
      cells.forEach(function (cell, ci) {
        if (tileOf(plan, cell, ci) !== undefined) {
          n++;
        }
      });
      return n;
    }
    // all on page 0 (the sprite page never changes)
    function onePage() {
      var sp = new TileSpace(o.used), at = [];
      var order = shapes.map(function (x, k) { return k; });
      order.sort(function (a, b) { return (shapes[b].sprite ? 1 : 0) - (shapes[a].sprite ? 1 : 0) || a - b; });
      order.forEach(function (k) {
        // (sprites: only tiles 64-255 next to a background on several pages)
        var t = sp.alloc(shapes[k].size >> 3, 4, shapes[k].sprite && o.sharedOnly ? 16 : 32, 0);
        if (t >= 0) {
          at[k] = t < 256 ? { '-1': t } : { 0: t };
        }
      });
      return { at: at, pages: [0, 0, 0, 0, 0, 0, 0, 0], space: sp };
    }
    // the sprites in tiles 64-255; each map row on a page of its own with
    // the blocks of that row that are not in 64-255 (where blocks go that
    // many rows have, while there is room)
    function pages() {
      var sp = new TileSpace(o.used), at = [];
      shapes.forEach(function (x, k) {
        if (x.sprite) {
          var t = sp.alloc(x.size >> 3, 4, 16, 0);
          if (t >= 0) {
            at[k] = { '-1': t };
          }
        }
      });
      var bgShapes = shapes.map(function (x, k) { return k; }).filter(function (k) { return !shapes[k].sprite; });
      var shared = {}, cap = [0, 1, 2].map(function (p) { return sp.blocks(16, 32, p); });
      bgShapes.forEach(function (k) {
        if (at[k]) {
          shared[k] = true;     // (a sprite's shape, in 64-255 already)
        }
      });
      var rows = [0, 1, 2, 3, 4, 5, 6, 7].filter(function (r) { return hidden.indexOf(r) < 0; });
      var rowSet = rows.map(function (r) {
        return bgShapes.filter(function (k) { return shapes[k].rows[r]; });
      });
      var plan;
      for (;;) {
        // rows onto pages: the biggest first, each where it adds the fewest
        // blocks (page 0 first on a tie)
        var bins = [{}, {}, {}], used = [0, 0, 0], rowPage = [0, 0, 0, 0, 0, 0, 0, 0], unfit = [];
        var order = rows.map(function (r, i) { return i; }).sort(function (a, b) {
          return rowSet[b].length - rowSet[a].length || a - b;
        });
        order.forEach(function (i) {
          var need = rowSet[i].filter(function (k) { return !shared[k]; });
          var best = -1, bestAdd = 99;
          for (var p = 0; p < 3; p++) {
            var add = need.filter(function (k) { return !bins[p][k]; }).length;
            if (used[p] + add <= cap[p] && add < bestAdd) {
              best = p;
              bestAdd = add;
            }
          }
          if (best < 0) {
            unfit.push(i);
            return;
          }
          need.forEach(function (k) {
            if (!bins[best][k]) {
              bins[best][k] = true;
              used[best]++;
            }
          });
          rowPage[rows[i]] = best;
        });
        plan = { bins: bins, used: used, rowPage: rowPage, unfit: unfit };
        if (!unfit.length) {
          break;
        }
        // one more block into 64-255: the one most rows have
        var bestK = -1, bestN = 0;
        bgShapes.forEach(function (k) {
          if (shared[k]) {
            return;
          }
          var n = rows.filter(function (r) { return shapes[k].rows[r]; }).length;
          if (n > bestN) {
            bestN = n;
            bestK = k;
          }
        });
        if (bestK < 0) {
          break;
        }
        var t = sp.alloc(4, 4, 16, 0);
        if (t < 0) {
          break;
        }
        at[bestK] = { '-1': t };
        shared[bestK] = true;
      }
      // rows that fit nowhere: onto the page that has most of their blocks,
      // with as many of the others as there is room for
      plan.unfit.forEach(function (i) {
        var need = rowSet[i].filter(function (k) { return !shared[k]; });
        var best = 0, bestHave = -1;
        for (var p = 0; p < 3; p++) {
          var have = need.filter(function (k) { return plan.bins[p][k]; }).length;
          if (have > bestHave) {
            bestHave = have;
            best = p;
          }
        }
        need.forEach(function (k) {
          if (!plan.bins[best][k] && plan.used[best] < cap[best]) {
            plan.bins[best][k] = true;
            plan.used[best]++;
          }
        });
        plan.rowPage[rows[i]] = best;
      });
      for (var p = 0; p < 3; p++) {
        Object.keys(plan.bins[p]).forEach(function (k) {
          var t = sp.alloc(4, 16, 32, p);
          if (t >= 0) {
            at[k] = at[k] || {};
            at[k][p] = t;
          }
        });
      }
      return { at: at, pages: plan.rowPage, space: sp };
    }
    // the sprites in strips of lines (sprites that share lines), each strip
    // on a page of its own: the shapes of several strips in tiles 64-255 if
    // there is room, the others in 256-511 of the strip's page
    function linePagesPlan() {
      var sp = new TileSpace(o.used), at = [];
      var idx = [];
      cells.forEach(function (cell, ci) {
        if (cell.block === undefined) {
          idx.push(ci);
        }
      });
      var parent = idx.map(function (v, i) { return i; });
      function find(i) {
        while (parent[i] !== i) {
          parent[i] = parent[parent[i]];
          i = parent[i];
        }
        return i;
      }
      for (var a = 0; a < idx.length; a++) {
        for (var b = a + 1; b < idx.length; b++) {
          var ca = cells[idx[a]], cb = cells[idx[b]];
          if (ca.y < cb.y + cb.size && cb.y < ca.y + ca.size) {
            parent[find(b)] = find(a);
          }
        }
      }
      var byRoot = {}, list = [];
      idx.forEach(function (ci, i) {
        var r = find(i);
        if (!byRoot[r]) {
          byRoot[r] = { cells: [], shapes: {}, y0: LINES, y1: 0, force: -1, page: 0 };
          list.push(byRoot[r]);
        }
        var st = byRoot[r], cell = cells[ci];
        st.cells.push(ci);
        st.shapes[uniq[cell.u].shape] = true;
        st.y0 = Math.min(st.y0, cell.y);
        st.y1 = Math.min(LINES, Math.max(st.y1, cell.y + cell.size));
      });
      var force = o.keptLines || null;
      list.forEach(function (st) {
        for (var l = Math.max(0, st.y0); force && l < st.y1; l++) {
          if (force[l] >= 0) {
            st.force = force[l];
          }
        }
      });
      var uses = {};
      list.forEach(function (st) {
        Object.keys(st.shapes).forEach(function (k) { uses[k] = (uses[k] || 0) + 1; });
      });
      function need(st) {
        return Object.keys(st.shapes).reduce(function (n, k) { return n + (shapes[k].size === 32 ? 16 : 4); }, 0);
      }
      list.slice().sort(function (x, y) { return need(y) - need(x); }).forEach(function (st) {
        var keys = Object.keys(st.shapes).map(Number).sort(function (x, y) { return (uses[y] || 0) - (uses[x] || 0); });
        var best = null;
        (st.force >= 0 ? [st.force] : [0, 1, 2]).forEach(function (p) {
          var t = new TileSpace(sp.used), rec = [], n = 0, add = 0;
          keys.forEach(function (k) {
            if (at[k] && (at[k][-1] !== undefined || at[k][p] !== undefined)) {
              n++;
              return;
            }
            var sz = shapes[k].size >> 3, tile = -1, where = p;
            if (uses[k] > 1) {
              tile = t.alloc(sz, 4, 16, 0);
              where = -1;
            }
            if (tile < 0) {
              tile = t.alloc(sz, 16, 32, p);
              where = p;
            }
            if (tile < 0) {
              tile = t.alloc(sz, 4, 16, 0);
              where = -1;
            }
            if (tile >= 0) {
              rec.push([k, where, tile]);
              n++;
              add += sz * sz;
            }
          });
          if (!best || n > best.n || (n === best.n && add < best.add)) {
            best = { p: p, t: t, rec: rec, n: n, add: add };
          }
        });
        sp = best.t;
        best.rec.forEach(function (r) {
          at[r[0]] = at[r[0]] || {};
          at[r[0]][r[1]] = r[2];
        });
        st.page = best.p;
      });
      var linePages = new Array(LINES).fill(0), cellPage = [];
      if (force) {
        for (var l = 0; l < LINES; l++) {
          if (force[l] >= 0) {
            linePages[l] = force[l];
          }
        }
      }
      list.forEach(function (st) {
        for (var y = Math.max(0, st.y0); y < st.y1; y++) {
          linePages[y] = st.page;
        }
        st.cells.forEach(function (ci) { cellPage[ci] = st.page; });
      });
      return { at: at, pages: [0, 0, 0, 0, 0, 0, 0, 0], cellPage: cellPage, linePages: linePages, space: sp };
    }

    var plan = onePage();
    if (strips && placed(plan) < cells.length) {
      var byLines = linePagesPlan();
      if (placed(byLines) > placed(plan)) {
        plan = byLines;
      }
    }
    var bgLeft = o.bg && cells.some(function (cell) {
      var at = plan.at[uniq[cell.u].shape];
      return cell.block !== undefined && !at;
    });
    if (bgLeft) {
      var multi = pages();
      if (placed(multi) > placed(plan)) {
        plan = multi;
      }
    }

    // the tiles, the sprites and the map
    var tiles = [];
    shapes.forEach(function (x, k) {
      var at = plan.at[k];
      if (!at) {
        return;
      }
      Object.keys(at).forEach(function (pk) {
        var pg = +pk, t = at[pk], n = x.size >> 3, i = 0;
        for (var cy = 0; cy < n; cy++) {
          for (var cx = 0; cx < n; cx++) {
            tiles.push({ d: dataTile(partTile(t, cx, cy), pg < 0 ? 0 : pg), bytes: x.tiles[i++] });
          }
        }
      });
    });
    var sprites = [], dropped = [], droppedSprites = 0, blocks = {};
    cells.forEach(function (cell, ci) {
      var u = uniq[cell.u], t = tileOf(plan, cell, ci);
      if (cell.block !== undefined) {
        blocks[u.shape] = true;
      }
      if (t === undefined) {
        if (cell.block !== undefined) {
          dropped.push(cell.block);
        } else {
          droppedSprites++;
        }
        return;
      }
      var attr = (u.pal << 1) | ((cell.prio & 3) << 4) | u.flip;
      if (cell.block !== undefined) {
        map[cell.block] = (t & 0xff) | ((attr | ((t >> 8) & 1)) << 8);
      } else {
        sprites.push({ x: cell.x, y: cell.y, big: cell.size === 32, tile: t, attr: attr, pic: cell.pic });
      }
    });
    var usedPages = {};
    if (o.bg) {
      plan.pages.forEach(function (pg, r) {
        if (map.slice(8 * r, 8 * r + 8).some(Boolean)) {
          usedPages[pg] = true;
        }
      });
    }
    return { sprites: sprites, map: map, pages: plan.pages, tiles: tiles, colors: colors, exact: q.exact, notes: notes,
             noColors: !!q.none, blocks: Object.keys(blocks).length, dropped: dropped, droppedSprites: droppedSprites,
             cutSprites: cutSprites, need: need, hidden: hidden, usedPages: Object.keys(usedPages).map(Number).sort(),
             blocksPlaced: shapes.filter(function (x, k) { return !x.sprite && plan.at[k]; }).length,
             linePages: plan.linePages || null };
  }

  var api = {
    read: read,
    build: build,
    groups: groups,
    box: box,
    draw: draw,
    usedTiles: usedTiles,
    colorsUsed: colorsUsed,
    logoColors: logoColors,
    lineLoad: lineLoad,
    convert: convert,
    cover: cover,
    quantize: quantize,
    dataTile: dataTile,
    consts: { MAX_TILES: MAX_TILES, PAGE0_TILES: PAGE0_TILES, MAX_SPRITES: MAX_SPRITES, SBG_SPRITES: SBG_SPRITES,
              LINE_SPRITES: LINE_SPRITES, LINE_TILES: LINE_TILES, FIRST_PAL: FIRST_PAL }
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.SpriteLib = api;
  }
})(this);
