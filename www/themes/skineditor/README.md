# Skin editor

A page for making menu skins (`snes/skin-format.md`) in the browser. It needs no server and no
build step: open `index.html`, from a web server or from a local folder.

| File | Contents |
| --- | --- |
| `index.html`, `editor.css`, `editor.js` | The page |
| `colorpicker.js` | The color picker (SNES steps of 0-31, saved colors, eyedropper on the preview) |
| `gradientstrip.js` | The gradient's color stops on a strip beside the preview |
| `skinlib.js` | Reads skins, applies them as the menu does (`walk_skin` in `snes/skin.asm`) and converts between the editor's settings and chunks |
| `preview.js` | Draws the menu screen with a skin: the PPU setup of the menu, line by line with its HDMA tables |
| `defaultskin.js` | The built-in skin (generated) |
| `screens.js` | The menu screens of the preview (generated) |

`skinlib.js` and `preview.js` don't use the DOM, so they also run in node (`require`).

The editor writes its own settings into the skin as an `EDIT` chunk, which the menu skips
(`snes/skin-format.md`): the gradient's stops and curves, how the text outline and shade follow
the fill, the logo's placement and dithering. When a skin is opened again, it uses each setting
only where it still makes the file's asset byte for byte. Without them (a skin from another tool),
it reads the stops from the gradient itself, the fewest that make it exactly.

## Generated files

Both come from a menu build and have to be made again when the built-in skin or the menu's
screens change:

```sh
utils/mkdefaultskin.js snes/menu.bin > www/themes/skineditor/defaultskin.js
utils/mkskinscreens.js snes/menu.bin snes/menu.lbl \
    "list=File list=<dump>" "menu=Main menu=<dump>" "edit=Editing a value=<dump>" \
    > www/themes/skineditor/screens.js
```

A `<dump>` is a memory dump of the menu built from that `menu.bin`, with the built-in skin, taken
in Mesen 2 after a frame of the screen: `<dump>.vram`, `.wram`, `.oam` and `.cgram` (the raw
memory, `emu.read()` with `snesVideoRam`, `snesWorkRam`, `snesSpriteRam` and `snesCgRam`) and
`<dump>.state` (`emu.getState()`, one `key=value` per line). The screens are the file list with
the bar on a file, the main menu over it, and Configuration → Browser Settings with a value being
edited.

`preview.js` is written from hardware documentation (fullsnes, the SNESdev wiki, anomie's notes;
the sources are named in its comments), not from emulator code. It draws these screens exactly as
Mesen 2 shows them (compared pixel by pixel, with the built-in skin and with skins made in the
editor). Where the documentation contradicts itself (the color window for the sub screen half of
a hi-res pixel), the rule that matches the screenshots was taken. The preview doesn't draw
scrolling backgrounds (`SCRL`) yet; for a skin with one, it says so.
