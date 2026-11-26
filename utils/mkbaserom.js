#!/usr/bin/env node
/*
 * utils/mkbaserom.js <menu.bin> > www/themes/editor/baserom.js
 *
 * Writes baserom.js, the menu data the theme editor patches when no menu ROM
 * is loaded: the asset areas of an old menu ROM with a _GFXPTR_ table (v1.11.0
 * to v1.11.2), at their offsets in an otherwise empty 64 KB image. These are
 * the areas the editor writes and skinconv.js reads, plus the _GFXPTR_ table
 * and the ROM header. The image has no code, so it is no working menu, only a
 * source for a skin file.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const file = process.argv[2];
if (!file) {
  console.error('usage: utils/mkbaserom.js <menu.bin> > www/themes/editor/baserom.js');
  process.exit(1);
}
const rom = fs.readFileSync(file);
if (rom.length !== 0x10000) {
  throw new Error('not a 64 KB menu ROM');
}
const ptr = rom.indexOf('_GFXPTR_');
if (ptr < 0) {
  throw new Error('no _GFXPTR_ table (v1.11.0 or later needed)');
}
const word = (n) => rom.readUInt16LE(ptr + 8 + 2 * n);
const o = {
  font: word(0), logo: word(1), logospr: word(2), hdma_math_src: word(3),
  hdma_bar_color_src: word(4), hdma_pal_src: word(5), oam_data_l: word(6),
  oam_data_h: word(7), palette: word(8)
};
// sizes as skinconv.js reads them (and the editor writes them)
const areas = [
  [ptr, 8 + 18],                  // _GFXPTR_ table
  [0xffc0, 0x40],                 // ROM header (the editor shows the title)
  [o.font, 256 * 16],
  [o.logo, 14336],
  [o.logospr, 40 * 32],
  [o.hdma_math_src, 19],
  [o.hdma_bar_color_src, 2 * 4],
  [o.hdma_pal_src, 55 + 227],
  [o.oam_data_l, 24 * 4],
  [o.oam_data_h, 9],
  [o.palette, 512]
].sort((a, b) => a[0] - b[0]);

// merge areas that overlap or touch
const parts = [];
for (const [start, len] of areas) {
  const last = parts[parts.length - 1];
  if (last && start <= last[1]) {
    last[1] = Math.max(last[1], start + len);
  } else {
    parts.push([start, start + len]);
  }
}

const title = rom.subarray(0xffc0, 0xffc0 + 21).toString('latin1').trim();
const sha1 = crypto.createHash('sha1').update(rom).digest('hex');
const hex = (n) => '0x' + n.toString(16).padStart(4, '0');
const out = [];
out.push('/*');
out.push(' * baserom.js: the menu data the theme editor patches when no menu ROM is');
out.push(' * loaded, the asset areas of ' + path.basename(file) + ' "' + title + '"');
out.push(' * (sha1 ' + sha1 + ').');
out.push(' * Made with utils/mkbaserom.js; don\'t edit.');
out.push(' */');
out.push('var BaseRom = (function () {');
out.push('  \'use strict\';');
out.push('  var PARTS = [');
parts.forEach(([start, end], i) => {
  const b64 = rom.subarray(start, end).toString('base64');
  const lines = b64.match(/.{1,96}/g);
  out.push('    [' + hex(start) + ',');
  lines.forEach((l, j) => {
    out.push('      "' + l + '"' + (j < lines.length - 1 ? ' +' : ''));
  });
  out.push('    ]' + (i < parts.length - 1 ? ',' : ''));
});
out.push('  ];');
out.push('');
out.push('  // a fresh 64 KB image with the asset areas');
out.push('  function rom() {');
out.push('    var r = new Uint8Array(0x10000);');
out.push('    PARTS.forEach(function (p) {');
out.push('      var s = atob(p[1]);');
out.push('      for (var i = 0; i < s.length; i++) {');
out.push('        r[p[0] + i] = s.charCodeAt(i);');
out.push('      }');
out.push('    });');
out.push('    return r;');
out.push('  }');
out.push('');
out.push('  return { title: ' + JSON.stringify(title) + ', rom: rom };');
out.push('})();');
out.push('if (typeof module !== \'undefined\' && module.exports) {');
out.push('  module.exports = BaseRom;');
out.push('}');
process.stdout.write(out.join('\n') + '\n');
