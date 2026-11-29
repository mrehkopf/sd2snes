#!/usr/bin/env python3
"""Makes the skins in this folder, which the release puts in /sd2snes/skins.

    python3 skins/mkskins.py [name...]
    python3 skins/mkskins.py --stars ybsc5.gz    (prints the star tables again)

Night is the default skin (CFG_DEFAULT in src/cfg.c): the winter sky around
Orion, with the stars where they are (see "star skies"). NorthSky, Teal and
Dusk are there to choose from; NorthSky is Night facing north, with Polaris,
the Big Dipper and Cassiopeia. Like any skin file, each one goes on top of the
built-in skin (snes/skin/default.asm): it changes the gradient, the selection
bar and the logo's background colors and adds a scrolling sprite background.
The logo, the font, the buttons and the paint drips stay as they are. The
format is in snes/skin-format.md.

Rules the skins keep:
- The background's colors are only in sprite palette 5, entries 4 and 11-15
  (CGRAM 212, 219-223): the drips use the rest of palettes 4-7.
- Every background block is in tiles 128-255 or on page 0, so the sprite page
  never changes, not even while a game starts (the menu stops the page
  switching then).
- No line needs more sprite tiles than the 34 the PPU draws. Teal and Dusk
  move up and down too, so any map row can be on any line: at most 3 blocks in
  each (a line shows at most 4 of them, 16 tiles, and the drips add 14 on
  lines 56-71). Night and NorthSky scroll only sideways and count per map row
  (see "star skies").
- OAMT replaces the built-in sprites, so the skins bring the drips along
  (tiles and OAM from default.asm).
"""
import colorsys
import gzip
import math
import os
import random
import re
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SKINSRC = os.path.join(HERE, '..', 'snes', 'skin')

def chunk(cid, payload):
    return b'SNS\x01' + cid.encode() + struct.pack('<I', len(payload)) + payload

def c8(r, g, b):
    """8-bit RGB to BGR555"""
    return (r >> 3) | (g >> 3) << 5 | (b >> 3) << 10

def tile4(px, x0, y0):
    """the 8x8 tile at (x0, y0) of px (rows of palette entries), 4bpp"""
    out = bytearray(32)
    for y in range(8):
        for x in range(8):
            v = px[y0 + y][x0 + x]
            for p in range(4):
                if (v >> p) & 1:
                    out[(p // 2) * 16 + y * 2 + (p & 1)] |= 0x80 >> x
    return bytes(out)

# ---------------------------------------------------------------- built-in skin
def default_asm():
    return open(os.path.join(SKINSRC, 'default.asm')).read()

def builtin_cgram():
    """the 256 colors of the built-in skin's CGEN chunk"""
    src = default_asm()
    cg = src[src.index('.word 0, 256'):]
    cg = cg[:cg.index('chunk_end')]
    b = [int(x, 16) for x in re.findall(r'\$([0-9a-f]{2})', cg)]
    return [b[i] | b[i + 1] << 8 for i in range(0, 512, 2)]

def builtin_oam():
    """the drips' OAM entries and high table from the built-in OAMT chunk"""
    src = default_asm()
    def part(start, end):
        s = src[src.index(start):src.index(end)]
        s = '\n'.join(line.split(';')[0] for line in s.splitlines()[1:])
        return bytes(int(v[1:], 16) if v.startswith('$') else int(v)
                     for v in re.findall(r'\$?[0-9a-f]+', s.replace('.byte', '')))
    return part('oam_l:', 'oam_h:'), part('oam_h:', 'tiles:')

# ---------------------------------------------------------------- gradient
def lerp(a, b, t):
    return tuple(x + (y - x) * t for x, y in zip(a, b))

def ramp(stops, lines):
    """stops: (line, (r, g, b) 0-255, ease); a color per line as floats 0-255"""
    out = []
    for y in lines:
        for (l0, c0, _), (l1, c1, ease) in zip(stops, stops[1:]):
            if l0 <= y <= l1:
                t = (y - l0) / max(1, l1 - l0)
                if ease == 'smooth': t = t * t * (3 - 2 * t)
                elif ease == 'in': t = t * t
                elif ease == 'out': t = 1 - (1 - t) ** 2
                out.append(lerp(c0, c1, t))
                break
        else:
            out.append(stops[-1][1] if y > stops[-1][0] else stops[0][1])
    return out

def to555(cols):
    res = []
    for c in cols:
        v = [max(0, min(31, int(round(c[i] / 255 * 31)))) for i in range(3)]
        res.append(v[0] | v[1] << 5 | v[2] << 10)
    return res

def frame(body, sep, band, bottom):
    """a gradient: lines 0-55 as in the built-in skin (behind the logo, which
    covers them), the color stops in body for lines 56-203, then the status
    bar's frame as in the built-in look: 2 separator lines, the band (206-216)
    and the bottom (217-223)"""
    cols = [0x2d60] * 44 + [0] * 10 + [0x2d60] * 2
    cols += to555(ramp(body, range(56, 204)))
    cols += [c8(*sep)] * 2 + [c8(*band)] * 11 + [c8(*bottom)] * 7
    assert len(cols) == 224
    return chunk('GRAD', b''.join(struct.pack('<BBH', 0, 0, c) for c in cols))

# ---------------------------------------------------------------- bar
ADD, HALF = 0x33, 0x73

def crsr(height, first, normal, active):
    """normal/active: a list of (CGADSUB, (r, g, b) 0-31) per line"""
    p = bytes([height, first & 0xff])
    for look in (normal, active):
        assert len(look) == height
        for op, (r, g, b) in look:
            p += bytes([op, 0x20 | r, 0x40 | g, 0x80 | b])
    return chunk('CRSR', p)

def glass(top, hi, lo, edge, height=9):
    """a bar look: a bright first line, a body from hi to lo, a darker last line"""
    body = [tuple(int(round(a + (b - a) * i / (height - 3))) for a, b in zip(hi, lo))
            for i in range(height - 2)]
    return [(ADD, top)] + [(ADD, c) for c in body] + [(HALF, edge)]

# ---------------------------------------------------------------- background
class Tiles:
    """OAMT tiles from tile 64 on: 64-255, then page 0 (256-511)"""
    def __init__(self):
        self.data = bytearray(448 * 32)
        self.top = 0
    @staticmethod
    def index(tile):
        return tile - 64 if tile < 256 else 192 + tile - 256
    def put(self, data):
        self.data[:len(data)] = data
        self.top = len(data) // 32
    def put_block(self, tile, px):
        for ty in range(4):
            for tx in range(4):
                k = self.index(tile + ty * 16 + tx)
                self.data[k * 32:(k + 1) * 32] = tile4(px, tx * 8, ty * 8)
                self.top = max(self.top, k + 1)

def block_tile(i):
    """first tile of 32x32 block i: 0-7 in tiles 128-255, 8-23 on page 0"""
    if i < 8:
        return 128 + (i % 4) * 4 + (i // 4) * 64
    i -= 8
    return 256 + (i % 4) * 4 + (i // 4) * 64

def attr(tile, pal, flip=0):
    return (tile & 0xff) | ((tile >> 8) | (pal << 1) | flip) << 8

def background(pic_fn, nblocks, per_row, seed):
    """the drips' tiles plus nblocks pictures (pic_fn(i): 32x32 palette-5
    entries), and a map with per_row of them, flipped at random, in each row"""
    rnd = random.Random(seed)
    t = Tiles()
    t.put(open(os.path.join(SKINSRC, 'logospr.chr'), 'rb').read())
    for i in range(nblocks):
        t.put_block(block_tile(i), pic_fn(i))
    mapw = [0] * 64
    order = list(range(nblocks))
    for my in range(8):
        for mx in rnd.sample(range(8), per_row):
            if not order:
                order = list(range(nblocks))
                rnd.shuffle(order)
            flip = rnd.choice([0, 0x40, 0x80, 0xc0])
            mapw[my * 8 + mx] = attr(block_tile(order.pop()), 5, flip)
    return t, mapw

def scrl(first, dx, dy, mapw):
    """dx, dy: pixels per frame, signed 8.8; all rows on page 0"""
    p = struct.pack('<BBhh', first, 0, dx, dy) + bytes(8)
    p += b''.join(struct.pack('<H', w) for w in mapw)
    return chunk('SCRL', p)

def oamt(tiles):
    oam, high = builtin_oam()
    return chunk('OAMT', struct.pack('<HBB', tiles.top, len(oam) // 4, 0) + bytes(224)
                 + oam + high + bytes(tiles.data[:tiles.top * 32]))

def cgen(colors):
    """colors: {CGRAM index: BGR555} -> one CGEN chunk per run of indexes"""
    out, run = b'', []
    for i in sorted(colors) + [None]:
        if run and i != run[-1] + 1:
            out += chunk('CGEN', struct.pack('<HH', run[0], len(run))
                         + b''.join(struct.pack('<H', colors[k]) for k in run))
            run = []
        if i is not None:
            run.append(i)
    return out

def bg_colors(entries):
    """entries: {palette 5 entry: (r, g, b)}"""
    return {208 + e: c8(*rgb) for e, rgb in entries.items()}

# ---------------------------------------------------------------- logo
# The wall behind the graffiti: dark teal shades, with the dithering of its
# glow and the shadows between the letters and drips (color 0 of BG palettes,
# never text).
LOGO_WALL = [4, 8, 12, 16, 20, 24, 80, 94, 95, 125, 176, 178, 180, 181]
# outline greys with a tint of the wall
LOGO_TINTED = [28, 173, 177, 182]
# edges of the blue and green drips: the drip's color mixed with the wall
LOGO_EDGES = {100: 103, 106: 102, 126: 160, 141: 139}

def rgb5(c):
    return [c & 31, c >> 5 & 31, c >> 10 & 31]

def bgr555(r, g, b):
    return round(r) | round(g) << 5 | round(b) << 10

def logo_wall(hue, sat=1.0, val=1.0):
    """the wall turned from teal (180 degrees) to hue; returns {index: color}"""
    cg = builtin_cgram()
    def turn(c):
        h, s, v = colorsys.rgb_to_hsv(*(x / 31 for x in c))
        rgb = colorsys.hsv_to_rgb((hue / 360 + h - 0.5) % 1, min(1, s * sat), min(1, v * val))
        return [x * 31 for x in rgb]
    out = {i: bgr555(*turn(rgb5(cg[i]))) for i in LOGO_WALL + LOGO_TINTED}
    for i, drip in LOGO_EDGES.items():
        o, f = rgb5(cg[i]), rgb5(cg[drip])
        best = None
        for w in LOGO_WALL:             # the wall shade and mix that fit best
            b = rgb5(cg[w])
            d = [x - y for x, y in zip(f, b)]
            a = sum((x - y) * z for x, y, z in zip(o, b, d)) / sum(z * z for z in d)
            a = max(0, min(1, a))
            err = sum((x - (y + a * z)) ** 2 for x, y, z in zip(o, b, d))
            if best is None or err < best[0]:
                best = (err, w, a)
        _, w, a = best
        nb = turn(rgb5(cg[w]))
        out[i] = bgr555(*(y + a * (x - y) for x, y in zip(f, nb)))
    return out

# ---------------------------------------------------------------- pictures
def dust(seed):
    """2-4 soft particles per block: 1x1 to 3x3, the big ones with a dimmer rim"""
    def pic(i):
        rnd = random.Random(seed * 1000 + i)
        px = [[0] * 32 for _ in range(32)]
        for k in range(rnd.choice([2, 2, 3, 4])):
            x, y = rnd.randrange(3, 29), rnd.randrange(3, 29)
            size = rnd.random()
            if size < 0.25:
                for yy in range(y - 1, y + 2):
                    px[yy][x - 1:x + 2] = [11] * 3
                px[y][x] = 13
                for dx, dy in ((1, 1), (-1, 1), (1, -1), (-1, -1)):
                    px[y + dy][x + dx] = 0
            elif size < 0.6:
                for yy in (y, y + 1):
                    px[yy][x:x + 2] = [12] * 2
            else:
                px[y][x] = rnd.choice([11, 12, 4])
        return px
    return pic

# ---------------------------------------------------------------- star skies
# Night and NorthSky show the sky of a January evening in the northern
# hemisphere (sidereal time 6.5 h). Night faces south: the winter sky around
# Orion, north up and east on the left, drifting to the right (west) as the
# real sky does.
# NorthSky faces north: Polaris with the Big Dipper standing on its handle in
# the northeast (right) and Cassiopeia in the northwest (left), the zenith up.
# The real stars there turn around Polaris, which the background can't do;
# NorthSky drifts to the left, as they do above the pole.
#
# The stars are those of the field's table (Yale Bright Star Catalogue) up to
# SKY_VMAX, in a stereographic projection around the field's center, with the
# center's north to the top. NorthSky's center is the pole, so its "north"
# points away from the center's RA: 6.5 h + 12 h puts the meridian above the
# pole up.
# The scroll is horizontal only, so picture row y is always on screen line
# 56 + y; the stars stay on SKY_ROWS, below the logo and above the status bar.
# A star needs the block it falls into: every star up to SKY_MUST and the
# field's key stars get one, then the blocks with the most light, up to 24
# (tiles 128-255 and page 0) and SKY_ROW_BLOCKS per map row. Map row 0 is on
# lines 56-87, where the drips take 14 sprite tiles: 3 blocks (4 on a line,
# wrapped around) make 30; on the other rows 6 blocks make 28 and the drips add
# at most 2. A field's lift (magnitudes) makes its stars look brighter: the
# brightest ones around the pole are of magnitude 1.8, and they stand out in
# the real sky as nothing brighter is near. Stars below magnitude 0.7 (after
# the lift) are crosses; below the field's glint, crosses with dim arms.
SKY_NIGHT = {'center': (98.0, 12.0),    # RA, Dec (degrees, J2000)
             'scale': 0.46,             # degrees per pixel
             'origin': (136, 82),       # where the center goes in the picture
             'key': (),
             'lift': 0, 'glint': 0.7}
SKY_NORTH = {'center': (277.5, 90.0), 'scale': 0.31, 'origin': (117, 60),
             'key': (4301, 4295, 4554, 4660, 4905, 5054, 5191,   # the Big Dipper
                     424,                                       # Polaris
                     168, 21, 264, 403, 542),                   # Cassiopeia
             'lift': 0.8, 'glint': 1.7}
SKY_ROWS = (3, 146)
SKY_VMAX = 4.5
SKY_MUST = 3.0
SKY_ROW_BLOCKS = [3, 6, 6, 6, 6]

def sky_xy(field, ra, de):
    """picture position of a star, or None"""
    a, d = math.radians(ra), math.radians(de)
    a0, d0 = (math.radians(v) for v in field['center'])
    c = math.sin(d0) * math.sin(d) + math.cos(d0) * math.cos(d) * math.cos(a - a0)
    if c < 0:
        return None
    k = 2 / (1 + c)
    east = math.degrees(k * math.cos(d) * math.sin(a - a0))
    north = math.degrees(k * (math.cos(d0) * math.sin(d) - math.sin(d0) * math.cos(d) * math.cos(a - a0)))
    x = math.floor(field['origin'][0] - east / field['scale'])
    y = math.floor(field['origin'][1] - north / field['scale'])
    if 0 <= x < 256 and SKY_ROWS[0] <= y <= SKY_ROWS[1]:
        return x, y
    return None

def star_look(v, bv, glint):
    """(center, arms): palette 5 entries; a cross below magnitude glint (with
    dim arms from 0.7 on), arms 0 for a single pixel"""
    orange = v < 3 and (bv >= 1.4 or (bv >= 0.95 and v < 1.5))   # fainter: the eye sees no color
    if v < 0.7:
        return (4, 11) if orange else (15, 14 if v < -1 else 13)
    if v < 2.3:
        center = 4 if orange else 15 if v < 1.5 else 14
        return center, (11 if orange else 12) if v < glint else 0
    return (11 if orange else 13 if v < 3.1 else 12), 0

def star_sky(field, table):
    """the drips' tiles plus a block for each used cell of the sky, and the map"""
    stars = []
    for hr, ra, de, v, bv in table:
        p = sky_xy(field, ra, de) if v <= SKY_VMAX else None
        if p:
            stars.append((p[0], p[1], v, bv, hr))
    assert set(field['key']) <= {s[4] for s in stars}, 'a key star is outside'
    cells = {}
    for x, y, v, bv, hr in stars:
        cells.setdefault((y // 32, x // 32), []).append((v, hr))
    used = {c for c, vs in cells.items() if any(v <= SKY_MUST or hr in field['key'] for v, hr in vs)}
    rows = [sum(1 for c in used if c[0] == r) for r in range(len(SKY_ROW_BLOCKS))]
    assert len(used) <= 24 and all(n <= m for n, m in zip(rows, SKY_ROW_BLOCKS)), 'too many blocks'
    light = lambda c: sum(10 ** (-0.4 * v) for v, hr in cells[c])
    for c in sorted(set(cells) - used, key=lambda c: (-light(c), c)):
        if len(used) < 24 and rows[c[0]] < SKY_ROW_BLOCKS[c[0]]:
            used.add(c)
            rows[c[0]] += 1
    t = Tiles()
    t.put(open(os.path.join(SKINSRC, 'logospr.chr'), 'rb').read())
    mapw = [0] * 64
    for i, (r, c) in enumerate(sorted(used)):
        px = [[0] * 32 for _ in range(32)]
        for x, y, v, bv, hr in sorted(stars, key=lambda s: -s[2]):   # the brightest last
            if (y // 32, x // 32) != (r, c):
                continue
            x, y = x % 32, y % 32
            center, arms = star_look(v - field['lift'], bv, field['glint'])
            if arms:                    # the cross stays inside its block
                x, y = min(max(x, 1), 30), min(max(y, 1), 30)
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    px[y + dy][x + dx] = arms
            px[y][x] = center
        t.put_block(block_tile(i), px)
        mapw[r * 8 + c] = attr(block_tile(i), 5)
    return t, mapw

# ---------------------------------------------------------------- skins
def night_look(sky, dx):
    """navy to violet, a star sky drifting sideways, a pale blue bar"""
    grad = frame([(56, (6, 8, 20), None), (120, (14, 16, 44), 'smooth'), (203, (34, 22, 70), 'smooth')],
                 sep=(70, 80, 140), band=(20, 22, 52), bottom=(8, 8, 22))
    bar = crsr(9, 1, glass((14, 16, 26), (6, 9, 22), (3, 5, 15), (4, 6, 18)),
                     glass((26, 18, 6), (18, 10, 2), (12, 6, 0), (14, 8, 2)))
    t, mapw = sky
    cols = bg_colors({4: (255, 170, 100), 11: (150, 95, 70), 12: (100, 110, 160),
                      13: (150, 170, 220), 14: (190, 200, 235), 15: (245, 248, 255)})
    cols.update(logo_wall(228, 0.9))
    return cgen(cols) + grad + bar + scrl(56, dx, 0, mapw) + oamt(t)

def night():
    """the winter sky around Orion, facing south, drifting to the right"""
    return night_look(star_sky(SKY_NIGHT, NIGHT_STARS), 0x001b)

def north():
    """Polaris, the Big Dipper and Cassiopeia, facing north, drifting to the left"""
    return night_look(star_sky(SKY_NORTH, NORTH_STARS), -0x001b)

def teal():
    """the built-in colors without its steps, rising specks, a purple-blue bar"""
    grad = frame([(56, (0, 6, 10), None), (110, (0, 30, 40), 'in'), (203, (0, 86, 92), 'smooth')],
                 sep=(0, 30, 36), band=(0, 88, 88), bottom=(0, 30, 36))
    bar = crsr(9, 1, glass((14, 12, 31), (10, 2, 28), (7, 0, 22), (10, 0, 31)),
                     glass((28, 18, 10), (22, 4, 8), (16, 2, 5), (22, 0, 10)))
    t, mapw = background(dust(5), 20, 3, 11)
    cols = bg_colors({4: (40, 110, 115), 11: (40, 100, 110), 12: (70, 140, 145),
                      13: (130, 200, 200), 14: (170, 225, 220), 15: (220, 245, 240)})
    return cgen(cols) + grad + bar + scrl(56, 0x0008, 0x0030, mapw) + oamt(t)

def dusk():
    """plum to rose, warm specks, a pink bar"""
    grad = frame([(56, (10, 6, 18), None), (130, (40, 16, 52), 'smooth'), (203, (92, 36, 60), 'smooth')],
                 sep=(140, 70, 90), band=(48, 18, 40), bottom=(16, 8, 18))
    bar = crsr(9, 1, glass((24, 14, 20), (14, 6, 16), (9, 3, 11), (12, 4, 14)),
                     glass((28, 20, 8), (20, 12, 2), (14, 8, 0), (18, 10, 2)))
    t, mapw = background(dust(9), 20, 3, 13)
    cols = bg_colors({4: (110, 60, 90), 11: (100, 50, 90), 12: (150, 90, 120),
                      13: (220, 160, 150), 14: (240, 190, 160), 15: (255, 230, 200)})
    cols.update(logo_wall(292, 0.7))
    return cgen(cols) + grad + bar + scrl(56, 0x0018, 0x0020, mapw) + oamt(t)

# ---------------------------------------------------------------- star tables
# The stars of each field up to SKY_VMAX: HR number, RA and Dec (J2000,
# degrees), V magnitude, B-V. From the Yale Bright Star Catalogue, 5th revised
# edition (Hoffleit and Warren 1991), as the ASCII file ybsc5.gz of the
# Smithsonian Astrophysical Observatory
# (http://tdc-www.harvard.edu/catalogs/bsc5.html). `mkskins.py --stars
# ybsc5.gz` prints both tables again after a change of a field.
NIGHT_STARS = [
    (838, 42.496, 27.261, 3.63, -0.10),  # 41    Ari
    (951, 47.907, 19.727, 4.35, 1.03),  # 57Del Ari
    (999, 50.085, 29.048, 4.47, 1.55),
    (1030, 51.203, 9.029, 3.60, 0.89),  # 1Omi Tau
    (1038, 51.793, 9.733, 3.74, -0.09),  # 2Xi  Tau
    (1066, 52.718, 12.937, 4.11, 1.12),  # 5    Tau
    (1084, 53.232, -9.458, 3.73, 0.88),  # 18Eps Eri
    (1101, 54.218, 0.402, 4.28, 0.58),  # 10    Tau
    (1131, 56.080, 32.288, 3.83, 0.05),  # 38Omi Per
    (1136, 55.812, -9.763, 3.54, 0.92),  # 23Del Eri
    (1142, 56.219, 24.113, 3.70, -0.11),  # 17    Tau
    (1145, 56.302, 24.467, 4.30, -0.11),  # 19    Tau
    (1149, 56.457, 24.368, 3.87, -0.07),  # 20    Tau
    (1156, 56.582, 23.948, 4.18, -0.06),  # 23    Tau
    (1162, 56.535, -12.102, 4.42, 1.63),  # 26Pi  Eri
    (1165, 56.871, 24.105, 2.87, -0.09),  # 25Eta Tau
    (1178, 57.290, 24.053, 3.63, -0.09),  # 27    Tau
    (1203, 58.533, 31.884, 2.85, 0.12),  # 44Zet Per
    (1220, 59.463, 40.010, 2.89, -0.18),  # 45Eps Per
    (1228, 59.741, 35.791, 4.04, 0.01),  # 46Xi  Per
    (1231, 59.508, -13.509, 2.95, 1.59),  # 34Gam Eri
    (1239, 60.170, 12.490, 3.47, -0.12),  # 35Lam Tau
    (1251, 60.789, 5.989, 3.91, 0.03),  # 38Nu  Tau
    (1256, 61.174, 22.082, 4.36, 1.07),  # 37    Tau
    (1298, 62.966, -6.837, 4.04, 0.33),  # 38Omi1Eri
    (1320, 63.884, 8.892, 4.29, -0.06),  # 49Mu  Tau
    (1325, 63.818, -7.653, 4.43, 0.82),  # 40Omi2Eri
    (1346, 64.948, 15.628, 3.65, 0.99),  # 54Gam Tau
    (1373, 65.734, 17.543, 3.76, 0.98),  # 61Del1Tau
    (1387, 66.342, 22.294, 4.22, 0.13),  # 65Kap1Tau
    (1389, 66.373, 17.928, 4.29, 0.05),  # 68Del3Tau
    (1392, 66.577, 22.814, 4.28, 0.26),  # 69Ups Tau
    (1394, 66.587, 15.618, 4.49, 0.25),  # 71    Tau
    (1409, 67.154, 19.180, 3.53, 1.01),  # 74Eps Tau
    (1411, 67.144, 15.962, 3.84, 0.95),  # 77The1Tau
    (1412, 67.165, 15.871, 3.40, 0.18),  # 78The2Tau
    (1454, 69.172, 41.265, 4.25, 1.22),  # 58    Per
    (1457, 68.980, 16.509, 0.85, 1.54),  # 87Alp Tau
    (1458, 68.914, 10.161, 4.25, 0.18),  # 88    Tau
    (1463, 69.080, -3.353, 3.93, -0.21),  # 48Nu  Eri
    (1473, 69.540, 12.511, 4.27, 0.12),  # 90    Tau
    (1481, 69.545, -14.304, 3.87, 1.09),  # 53    Eri
    (1497, 70.561, 22.957, 4.28, -0.13),  # 94Tau Tau
    (1520, 71.375, -3.255, 4.02, -0.15),  # 57Mu  Eri
    (1543, 72.460, 6.961, 3.19, 0.45),  # 1Pi 3Ori
    (1544, 72.653, 8.900, 4.36, 0.01),  # 2Pi 2Ori
    (1552, 72.802, 5.605, 3.69, -0.17),  # 3Pi 4Ori
    (1560, 73.224, -5.453, 4.39, 0.25),  # 61Ome Eri
    (1567, 73.563, 2.441, 3.72, -0.18),  # 8Pi 5Ori
    (1577, 74.248, 33.166, 2.69, 1.53),  # 3Iot Aur
    (1580, 74.093, 13.514, 4.07, 1.15),  # 9Omi2Ori
    (1601, 74.637, 1.714, 4.47, 1.40),  # 10Pi 6Ori
    (1605, 75.492, 43.823, 2.99, 0.54),  # 7Eps Aur
    (1612, 75.620, 41.076, 3.75, 1.22),  # 8Zet Aur
    (1641, 76.629, 41.234, 3.17, -0.18),  # 10Eta Aur
    (1666, 76.963, -5.086, 2.79, 0.13),  # 67Bet Eri
    (1679, 77.287, -8.754, 4.27, -0.19),  # 69Lam Eri
    (1696, 78.075, -11.869, 4.45, -0.10),  # 3Iot Lep
    (1698, 78.323, 2.861, 4.46, 1.19),  # 17Rho Ori
    (1702, 78.233, -16.206, 3.31, -0.11),  # 5Mu  Lep
    (1705, 78.308, -12.941, 4.36, -0.10),  # 4Kap Lep
    (1708, 79.172, 45.998, 0.08, 0.80),  # 13Alp Aur
    (1713, 78.635, -8.202, 0.12, -0.03),  # 19Bet Ori
    (1735, 79.402, -6.844, 3.60, -0.11),  # 20Tau Ori
    (1756, 79.894, -13.177, 4.29, -0.26),  # 6Lam Lep
    (1784, 80.987, -7.808, 4.14, 0.96),  # 29    Ori
    (1788, 81.119, -2.397, 3.36, -0.17),  # 28Eta Ori
    (1790, 81.283, 6.350, 1.64, -0.22),  # 24Gam Ori
    (1791, 81.573, 28.608, 1.65, -0.13),  # 112Bet Tau
    (1839, 82.696, 5.948, 4.20, -0.14),  # 32    Ori
    (1845, 83.053, 18.594, 4.38, 2.07),  # 119    Tau
    (1852, 83.002, -0.299, 2.23, -0.22),  # 34Del Ori
    (1876, 83.705, 9.489, 4.41, -0.16),  # 37Phi1Ori
    (1879, 83.785, 9.934, 3.54, -0.18),  # 39Lam Ori
    (1899, 83.858, -5.910, 2.77, -0.24),  # 44Iot Ori
    (1903, 84.053, -1.202, 1.70, -0.19),  # 46Eps Ori
    (1907, 84.226, 9.291, 4.09, 0.95),  # 40Phi2Ori
    (1910, 84.411, 21.142, 3.00, -0.19),  # 123Zet Tau
    (1931, 84.687, -2.600, 3.81, -0.24),  # 48Sig Ori
    (1948, 85.190, -1.943, 2.05, -0.21),  # 50Zet Ori
    (1949, 85.190, -1.943, 4.21, 0.00),  # 50Zet Ori
    (1998, 86.739, -14.822, 3.55, 0.10),  # 14Zet Lep
    (2004, 86.939, -9.670, 2.06, -0.17),  # 53Kap Ori
    (2012, 87.873, 39.149, 3.97, 1.13),  # 32Nu  Aur
    (2047, 88.595, 20.276, 4.41, 0.59),  # 54Chi1Ori
    (2061, 88.793, 7.407, 0.50, 1.85),  # 58Alp Ori
    (2085, 89.101, -14.168, 3.71, 0.33),  # 16Eta Lep
    (2088, 89.882, 44.947, 1.90, 0.03),  # 34Bet Aur
    (2091, 89.984, 45.937, 4.26, 1.72),  # 35Pi  Aur
    (2095, 89.930, 37.213, 2.62, -0.08),  # 37The Aur
    (2124, 90.596, 9.647, 4.12, 0.16),  # 61Mu  Ori
    (2134, 91.030, 23.263, 4.16, 0.82),  # 1    Gem
    (2159, 91.893, 14.768, 4.42, -0.17),  # 67Nu  Ori
    (2199, 92.985, 14.209, 4.48, -0.18),  # 70Xi  Ori
    (2216, 93.719, 22.507, 3.28, 1.60),  # 7Eta Gem
    (2219, 93.845, 29.498, 4.35, 1.02),  # 44Kap Aur
    (2227, 93.714, -6.275, 3.98, 1.32),  # 5Gam Mon
    (2286, 95.740, 22.514, 2.88, 1.64),  # 13Mu  Gem
    (2298, 95.942, 4.593, 4.44, 0.18),  # 8Eps Mon
    (2343, 97.241, 20.212, 4.15, -0.13),  # 18Nu  Gem
    (2385, 98.226, 7.333, 4.50, 0.00),  # 13    Mon
    (2421, 99.428, 16.399, 1.93, 0.00),  # 24Gam Gem
    (2473, 100.983, 25.131, 2.98, 1.40),  # 27Eps Gem
    (2478, 100.997, 13.228, 4.49, 1.16),  # 30    Gem
    (2484, 101.322, 12.896, 3.36, 0.43),  # 31Xi  Gem
    (2491, 101.287, -16.716, -1.46, 0.00),  # 9Alp CMa
    (2506, 101.965, 2.412, 4.47, 1.11),  # 18    Mon
    (2540, 103.197, 33.961, 3.60, 0.10),  # 34The Gem
    (2574, 103.548, -12.039, 4.07, 1.43),  # 14The CMa
    (2596, 104.034, -17.054, 4.37, -0.07),  # 20Iot CMa
    (2650, 106.027, 20.570, 3.79, 0.79),  # 43Zet Gem
    (2657, 105.940, -15.633, 4.12, -0.12),  # 23Gam CMa
    (2697, 107.785, 30.245, 4.41, 1.26),  # 46Tau Gem
    (2714, 107.966, -0.493, 4.15, -0.01),  # 22Del Mon
    (2763, 109.523, 16.540, 3.58, 0.11),  # 54Lam Gem
    (2777, 110.031, 21.982, 3.53, 0.34),  # 55Del Gem
    (2821, 111.432, 27.798, 3.79, 1.03),  # 60Iot Gem
    (2845, 111.788, 8.289, 2.90, -0.09),  # 3Bet CMi
    (2852, 112.278, 31.784, 4.18, 0.32),  # 62Rho Gem
    (2854, 112.041, 8.926, 4.32, 1.43),  # 4Gam CMi
    (2890, 113.650, 31.889, 2.88, 0.04),  # 66Alp Gem
    (2891, 113.650, 31.888, 1.98, 0.03),  # 66Alp Gem
    (2905, 113.980, 26.896, 4.06, 1.54),  # 69Ups Gem
    (2943, 114.825, 5.225, 0.38, 0.42),  # 10Alp CMi
    (2970, 115.312, -9.551, 3.93, 1.02),  # 26Alp Mon
    (2973, 115.828, 28.884, 4.28, 1.12),  # 75Sig Gem
    (2985, 116.112, 24.398, 3.57, 0.93),  # 77Kap Gem
    (2990, 116.329, 28.026, 1.14, 1.00),  # 78Bet Gem
    (3145, 120.566, 2.334, 4.39, 1.25),
    (3188, 122.148, -2.984, 4.34, 0.97),  # 29Zet Mon
    (3249, 124.129, 9.186, 3.52, 1.48),  # 17Bet Cnc
    (3275, 125.709, 43.188, 4.25, 1.55),  # 31    Lyn
    (3314, 126.415, -3.906, 3.90, -0.02),
    (3410, 129.414, 5.704, 4.16, 0.00),  # 4Del Hya
    (3418, 129.689, 3.341, 4.44, 1.21),  # 5Sig Hya
    (3454, 130.806, 3.399, 4.30, -0.20),  # 7Eta Hya
    (3461, 131.171, 18.154, 3.94, 1.08),  # 47Del Cnc
    (3475, 131.674, 28.760, 4.02, 1.01),  # 48Iot Cnc
    (3482, 131.694, 6.419, 3.38, 0.68),  # 11Eps Hya
    (3484, 131.594, -13.548, 4.32, 0.90),  # 12    Hya
    (3492, 132.108, 5.838, 4.36, -0.04),  # 13Rho Hya
    (3547, 133.848, 5.946, 3.11, 1.00),  # 16Zet Hya
    (3572, 134.622, 11.858, 4.25, 0.14),  # 65Alp Cnc
    (3579, 135.160, 41.783, 3.97, 0.44),
    (3665, 138.591, 2.314, 3.88, -0.06),  # 22The Hya
    (3690, 139.711, 36.802, 3.82, 0.06),  # 38    Lyn
    (3705, 140.264, 34.392, 3.13, 1.55),  # 40Alp Lyn
    (3731, 141.164, 26.182, 4.46, 1.23),  # 1Kap Leo
    (3748, 141.897, -8.659, 1.98, 1.44),  # 30Alp Hya
    (3773, 142.930, 22.968, 4.31, 1.54),  # 4Lam Leo
    (3845, 144.964, -1.143, 3.91, 1.32),  # 35Iot Hya
    (3852, 145.287, 9.892, 3.52, 0.49),  # 14Omi Leo
    (3873, 146.463, 23.774, 2.98, 0.80),  # 17Eps Leo
    (3903, 147.870, -14.847, 4.12, 0.92),  # 39Ups1Hya
    (3905, 148.191, 26.007, 3.88, 1.22),  # 24Mu  Leo
    (3974, 151.858, 35.245, 4.48, 0.18),  # 21    LMi
    (3975, 151.833, 16.763, 3.52, -0.03),  # 30Eta Leo
    (3980, 151.976, 9.997, 4.37, 1.45),  # 31    Leo
    (3981, 151.985, -0.372, 4.49, -0.04),  # 15Alp Sex
    (3982, 152.093, 11.967, 1.35, -0.11),  # 32Alp Leo
    (3994, 152.647, -12.354, 3.61, 1.01),  # 41Lam Hya
    (4031, 154.173, 23.417, 3.44, 0.31),  # 36Zet Leo
    (4057, 154.993, 19.842, 2.61, 1.15),  # 41Gam1Leo
    (4058, 154.994, 19.841, 3.80, 0.00),  # 41Gam2Leo
]

NORTH_STARS = [
    (21, 2.295, 59.150, 2.27, 0.34),  # 11Bet Cas
    (130, 8.250, 62.932, 4.16, 0.14),  # 15Kap Cas
    (168, 10.127, 56.537, 2.23, 1.17),  # 18Alp Cas
    (219, 12.275, 57.816, 3.44, 0.57),  # 24Eta Cas
    (264, 14.177, 60.717, 2.47, -0.15),  # 27Gam Cas
    (285, 17.186, 86.257, 4.25, 1.21),
    (343, 17.776, 55.150, 4.33, 0.17),  # 33The Cas
    (403, 21.454, 60.235, 2.68, 0.13),  # 37Del Cas
    (424, 37.953, 89.264, 2.02, 0.60),  # 1Alp UMi
    (542, 28.599, 63.670, 3.38, -0.15),  # 45Eps Cas
    (580, 30.859, 72.421, 3.98, -0.01),  # 50    Cas
    (3751, 144.272, 81.326, 4.29, 1.48),
    (4295, 165.460, 56.383, 2.37, -0.02),  # 48Bet UMa
    (4301, 165.932, 61.751, 1.79, 1.07),  # 50Alp UMa
    (4434, 172.851, 69.331, 3.84, 1.62),  # 1Lam Dra
    (4554, 178.457, 53.695, 2.44, 0.00),  # 64Gam UMa
    (4660, 183.857, 57.032, 3.31, 0.08),  # 69Del UMa
    (4787, 188.371, 69.788, 3.87, -0.13),  # 5Kap Dra
    (4905, 193.507, 55.960, 1.77, -0.02),  # 77Eps UMa
    (5054, 200.981, 54.925, 2.27, 0.02),  # 79Zet UMa
    (5055, 200.985, 54.922, 3.95, 0.13),  # 79Zet UMa
    (5062, 201.306, 54.988, 4.01, 0.16),  # 80    UMa
    (5191, 206.885, 49.313, 1.86, -0.19),  # 85Eta UMa
    (5291, 211.097, 64.376, 3.65, -0.05),  # 11Alp Dra
    (5351, 214.096, 46.088, 4.18, 0.08),  # 19Lam Boo
    (5404, 216.299, 51.851, 4.05, 0.50),  # 23The Boo
    (5430, 216.881, 75.696, 4.25, 1.44),  # 5    UMi
    (5563, 222.676, 74.156, 2.08, 1.47),  # 7Bet UMi
    (5735, 230.182, 71.834, 3.05, 0.05),  # 13Gam UMi
    (5744, 231.232, 58.966, 3.29, 1.16),  # 12Iot Dra
    (5903, 236.015, 77.794, 4.32, 0.04),  # 16Zet UMi
    (5986, 240.472, 58.565, 4.01, 0.52),  # 13The Dra
    (6132, 245.998, 61.514, 2.74, 0.91),  # 14Eta Dra
    (6322, 251.492, 82.037, 4.23, 0.89),  # 22Eps UMi
    (6396, 257.197, 65.715, 3.17, -0.12),  # 22Zet Dra
    (6789, 263.054, 86.586, 4.36, 0.02),  # 23Del UMi
    (6920, 275.190, 71.338, 4.22, -0.10),  # 43Phi Dra
    (6927, 275.264, 72.733, 3.57, 0.49),  # 44Chi Dra
    (7310, 288.139, 67.662, 3.07, 1.00),  # 57Del Dra
    (7352, 288.887, 73.356, 4.45, 1.25),  # 60Tau Dra
    (7582, 297.043, 70.268, 3.83, 0.89),  # 63Eps Dra
    (7750, 302.222, 77.711, 4.39, -0.05),  # 1Kap Cep
    (7850, 307.395, 62.994, 4.22, 0.20),  # 2The Cep
    (7957, 311.322, 61.839, 3.43, 0.92),  # 3Eta Cep
    (8162, 319.645, 62.586, 2.44, 0.22),  # 5Alp Cep
    (8238, 322.165, 70.561, 3.23, -0.22),  # 8Bet Cep
    (8316, 325.877, 58.780, 4.08, 2.35),  # Mu  Cep
    (8334, 326.362, 61.121, 4.29, 0.52),  # 10Nu  Cep
    (8417, 330.947, 64.628, 4.29, 0.34),  # 17Xi  Cep
    (8465, 332.714, 58.201, 3.35, 1.57),  # 21Zet Cep
    (8494, 333.758, 57.044, 4.19, 0.28),  # 23Eps Cep
    (8538, 335.890, 52.229, 4.43, 1.02),  # 3Bet Lac
    (8571, 337.293, 58.415, 3.75, 0.60),  # 27Del Cep
    (8585, 337.823, 50.282, 3.77, 0.01),  # 7Alp Lac
    (8694, 342.420, 66.201, 3.52, 1.05),  # 32Iot Cep
    (8819, 346.975, 75.388, 4.41, 0.80),  # 33Pi  Cep
    (8974, 354.837, 77.632, 3.21, 1.03),  # 35Gam Cep
]

SKINS = {'Night': night, 'NorthSky': north, 'Teal': teal, 'Dusk': dusk}

def print_stars(catalog):
    """NIGHT_STARS and NORTH_STARS again from the catalog's ASCII version (ybsc5.gz)"""
    stars = []
    for line in gzip.open(catalog, 'rt', encoding='latin-1'):
        if len(line) < 114 or not line[75:77].strip() or not line[102:107].strip():
            continue                    # no position or no V (novae, galaxies)
        ra = (int(line[75:77]) + int(line[77:79]) / 60 + float(line[79:83]) / 3600) * 15
        de = (int(line[84:86]) + int(line[86:88]) / 60 + int(line[88:90]) / 3600) * (-1 if line[83] == '-' else 1)
        bv = float(line[109:114]) if line[109:114].strip() else 0.0
        stars.append((int(line[0:4]), ra, de, float(line[102:107]), bv, line[4:14].strip()))
    for name, field in (('NIGHT_STARS', SKY_NIGHT), ('NORTH_STARS', SKY_NORTH)):
        print(name + ' = [')
        for hr, ra, de, v, bv, star in stars:
            if v <= SKY_VMAX and sky_xy(field, ra, de):
                print('    (%d, %.3f, %.3f, %.2f, %.2f),%s' % (hr, ra, de, v, bv, '  # ' + star if star else ''))
        print(']')

if __name__ == '__main__':
    if sys.argv[1:2] == ['--stars']:
        print_stars(sys.argv[2])
        sys.exit()
    for name in sys.argv[1:] or SKINS:
        data = SKINS[name]()
        with open(os.path.join(HERE, name + '.skin'), 'wb') as f:
            f.write(data)
        print('%s.skin: %d bytes' % (name, len(data)))
