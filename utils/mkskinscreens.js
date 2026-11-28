#!/usr/bin/env node
/*
 * utils/mkskinscreens.js <menu.bin> <menu.lbl> <name>=<label>=<dump> ... \
 *     > www/themes/skineditor/screens.js
 *
 * Writes screens.js, the menu screens the skin editor's preview draws. Each
 * <dump> is the prefix of a memory dump of the menu (built from <menu.bin>,
 * showing its built-in skin) taken in Mesen 2 after a frame: <dump>.vram,
 * .wram, .oam and .cgram (raw memory) and <dump>.state (emu.getState(), one
 * key=value per line). A screen keeps what doesn't depend on the skin: the
 * BG tilemaps, the HDMA tables, the color window and a few PPU registers,
 * and the text row of the selection bar (bar_yl) with its look (normal or
 * active, found by comparing the bar's HDMA tables with both).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const SkinLib = require('../www/themes/skineditor/skinlib.js');

const [romFile, lblFile, ...specs] = process.argv.slice(2);
if (!romFile || !lblFile || !specs.length) {
  console.error('usage: utils/mkskinscreens.js <menu.bin> <menu.lbl> <name>=<label>=<dump> ...');
  process.exit(1);
}
const rom = fs.readFileSync(romFile);
const labels = {};
fs.readFileSync(lblFile, 'latin1').split('\n').forEach((l) => {
  const m = /^al ([0-9a-f]+) \.(\S+)$/.exec(l.trim());
  if (m) {
    labels[m[2]] = parseInt(m[1], 16);
  }
});

// the built-in skin, for the look of the selection bar
let end = 0x10000;
while (rom.toString('latin1', end, end + 3) === 'SNS') {
  end += 12 + rom.readUInt32LE(end + 8);
}
const def = SkinLib.machine();
SkinLib.apply(def, new Uint8Array(rom.subarray(0x10000, end)));

// the bytes of an HDMA table (direct mode) up to its end
const PATTERN_SIZE = [1, 2, 2, 4, 4];
function hdmaTable(wram, addr, mode) {
  let o = addr;
  for (;;) {
    const n = wram[o++];
    if (n === 0) {
      break;
    }
    o += (n & 0x80 ? n & 0x7f : 1) * PATTERN_SIZE[mode];
  }
  return wram.subarray(addr, o);
}

const screens = specs.map((spec) => {
  const [name, label, dump] = spec.split('=');
  const vram = fs.readFileSync(dump + '.vram');
  const wram = fs.readFileSync(dump + '.wram');
  const state = {};
  fs.readFileSync(dump + '.state', 'latin1').split('\n').forEach((l) => {
    const i = l.indexOf('=');
    if (i > 0) {
      state[l.slice(0, i)] = l.slice(i + 1);
    }
  });
  const num = (k) => {
    if (!(k in state)) {
      throw new Error(dump + ': no ' + k + ' in the state');
    }
    return Number(state[k]);
  };
  if (num('ppu.oamMode') !== 3 || state['ppu.layers[0].largeTiles'] !== 'false' || state['ppu.layers[1].largeTiles'] !== 'false') {
    throw new Error(dump + ': not the menu\'s video setup');
  }
  const hdma = [];
  for (let ch = 0; ch < 7; ch++) {
    const k = 'dmaController.channel[' + ch + '].';
    if (num(k + 'srcBank') !== 0x7e) {
      throw new Error(dump + ': HDMA channel ' + ch + ' not in WRAM bank $7E');
    }
    const mode = num(k + 'transferMode');
    const t = hdmaTable(wram, num(k + 'srcAddress'), mode);
    hdma.push({ ch: ch, mode: mode, reg: num(k + 'destAddress'), table: Buffer.from(t).toString('base64') });
  }
  const barYl = wram[labels.bar_yl];
  const bar1 = hdmaTable(wram, labels.hdma_bar1, 1);
  const variant = [0, 1].find((v) => Buffer.compare(Buffer.from(SkinLib.barTables(def, v, barYl)[0].subarray(0, bar1.length)), Buffer.from(bar1)) === 0);
  if (variant === undefined) {
    throw new Error(dump + ': the selection bar is neither the normal nor the active one of the built-in skin');
  }
  const mapAt = num('ppu.layers[0].tilemapAddress');
  if (num('ppu.layers[1].tilemapAddress') !== mapAt + 0x400) {
    throw new Error(dump + ': BG2 tilemap does not follow BG1\'s');
  }
  return {
    name: name,
    label: label,
    regs: {
      tilemapsAt: mapAt,
      bg1map: mapAt,
      bg1chr: num('ppu.layers[0].chrAddress'),
      bg2map: mapAt + 0x400,
      bg2chr: num('ppu.layers[1].chrAddress'),
      bg2hofs: num('ppu.layers[1].hscroll'),
      winLeft: num('ppu.window[0].left'),
      winRight: num('ppu.window[0].right'),
      brightness: num('ppu.screenBrightness')
    },
    barYl: barYl,
    barVariant: variant,
    tilemaps: vram.subarray(mapAt * 2, (mapAt + 0x800) * 2).toString('base64'),
    hdma: hdma
  };
});

const title = rom.subarray(0xffc0, 0xffc0 + 21).toString('latin1').trim();
const out = [];
out.push('/*');
out.push(' * screens.js: menu screens for the skin editor\'s preview, captured from');
out.push(' * ' + path.basename(romFile) + ' "' + title + '" in Mesen 2.');
out.push(' * Made with utils/mkskinscreens.js; don\'t edit.');
out.push(' */');
out.push('var SkinScreens = ' + JSON.stringify(screens, null, 1).replace(/"(table|tilemaps)": "([^"]+)"/g, (m, k, v) => {
  return '"' + k + '":\n  "' + v.match(/.{1,96}/g).join('" +\n  "') + '"';
}) + ';');
out.push('if (typeof module !== \'undefined\' && module.exports) {');
out.push('  module.exports = SkinScreens;');
out.push('}');
process.stdout.write(out.join('\n') + '\n');
