#!/usr/bin/env node
/*
 * utils/mkdefaultskin.js <menu.bin> > www/themes/skineditor/defaultskin.js
 *
 * Writes defaultskin.js, the built-in skin of a menu ROM with skin support
 * (v1.12.0 and later; snes/skin-format.md, "Built-in skin"): its chunks from
 * file offset $10000 on, up to the first header without "SNS". The skin
 * editor starts from it and applies it before a skin, as the menu does.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const file = process.argv[2];
if (!file) {
  console.error('usage: utils/mkdefaultskin.js <menu.bin> > www/themes/skineditor/defaultskin.js');
  process.exit(1);
}
const rom = fs.readFileSync(file);
let o = 0x10000;
if (rom.length < o + 12 || rom.toString('latin1', o, o + 3) !== 'SNS') {
  throw new Error('no built-in skin at $10000 (v1.12.0 or later needed)');
}
while (o + 12 <= rom.length && rom.toString('latin1', o, o + 3) === 'SNS') {
  o += 12 + rom.readUInt32LE(o + 8);
}
const skin = rom.subarray(0x10000, o);
const title = rom.subarray(0xffc0, 0xffc0 + 21).toString('latin1').trim();
const sha1 = crypto.createHash('sha1').update(rom).digest('hex');
const b64 = skin.toString('base64').match(/.{1,96}/g);

const out = [];
out.push('/*');
out.push(' * defaultskin.js: the built-in skin of ' + path.basename(file) + ' "' + title + '"');
out.push(' * (sha1 ' + sha1 + '), ' + skin.length + ' bytes.');
out.push(' * Made with utils/mkdefaultskin.js; don\'t edit.');
out.push(' */');
out.push('var DefaultSkin = (function () {');
out.push('  \'use strict\';');
out.push('  var B64 =');
b64.forEach((l, i) => {
  out.push('    "' + l + '"' + (i < b64.length - 1 ? ' +' : ';'));
});
out.push('');
out.push('  // a fresh copy of the skin');
out.push('  function bytes() {');
out.push('    var s = typeof atob === \'function\' ? atob(B64) : Buffer.from(B64, \'base64\').toString(\'latin1\');');
out.push('    var r = new Uint8Array(s.length);');
out.push('    for (var i = 0; i < s.length; i++) {');
out.push('      r[i] = s.charCodeAt(i);');
out.push('    }');
out.push('    return r;');
out.push('  }');
out.push('');
out.push('  return { title: ' + JSON.stringify(title) + ', bytes: bytes };');
out.push('})();');
out.push('if (typeof module !== \'undefined\' && module.exports) {');
out.push('  module.exports = DefaultSkin;');
out.push('}');
process.stdout.write(out.join('\n') + '\n');
