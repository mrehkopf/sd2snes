# Skin editor

A page for making menu skins (`snes/skin-format.md`) in the browser. It needs no server and no
build step: open `app/index.html`, from a web server or from a local folder. The editor lives in
the `app` folder, where it can also be installed; `index.html` only forwards there (with the query
and the fragment), so the folder's own address keeps working.

The preview stays in the middle, the tools sit on the left and their settings on the right. On
narrow screens the tool strip scrolls sideways and the settings go below the preview. The moon
button switches between light and dark, Tips shows help in each tool, and Help explains how to use
a skin and lists the keyboard shortcuts.

The browser keeps the work in progress, saved colors, the last tab, the light or dark choice, the
files of the last documents and the offline copies under names starting with `sd2snes-skineditor`
(the work as `sd2snes-skineditor-v2`), the same as earlier versions of the editor, so work in
progress carries over.

| File | Contents |
| --- | --- |
| `index.html` | Forwards to `app/` |
| `app/index.html` | The editor's page |
| `workbench.css`, `workbench.js` | Layout, light and dark themes, narrow screens, the help dialog |
| `app/app.css` | Base control styles |
| `editor.js` | Editor state, controls, undo, and making the skin and project files |
| `colorpicker.js` | The color picker (SNES steps of 0-31, saved colors, eyedropper on the preview) |
| `gradientstrip.js` | The gradient's color stops on a strip beside the preview |
| `skinlib.js` | Reads skins, applies them as the menu does (`walk_skin` in `snes/skin.asm`, and the scrolling background's `sbg_compute`, `sbg_upload` and `sbg_advance`) and converts between the editor's settings and chunks |
| `spritelib.js` | The sprites (`OAMT`) and the scrolling background (`SCRL`): reads and writes them, makes sprites and background blocks of pictures (palettes 4-7, tiles shared where blocks are equal or flipped), counts the sprite tiles per line |
| `preview.js` | Draws the menu screen with a skin: the PPU setup of the menu, line by line with its HDMA tables |
| `../skinconv.js` | Converts an old menu ROM (64 KB, themed or not) or a theme file of ludufre's fork (`.thm`) into a skin, as the firmware does (`src/skinconv.c`); the editor opens such files with it |
| `defaultskin.js` | The built-in skin (generated) |
| `screens.js` | The menu screens of the preview (generated) |
| `app/app.js` | The tabs, opening and saving files in place, keyboard shortcuts, the notes in the status bar, the window title, installing |
| `app/manifest.json`, `app/sw.js`, `app/icon*`, `app/favicon.ico` | Installing and working offline, and the icon: a cartridge whose pixel label peels back. `icon.svg` is vector shapes on a square grid; the PNG and ICO files are exports of a raster master; the maskable and touch icons have an opaque background. |

`skinlib.js`, `spritelib.js` and `preview.js` don't use the DOM, so they also run in node (`require`).

`editor.js` finds the page's elements by their IDs (a missing one stops it; the few optional ones
are looked up with `opt()`). It also keeps the undo steps (in memory: a reload starts without them): a step is taken when nothing has
changed for a moment, no pointer is down and the color picker is closed, and before each click or
changed control, so a drag or a color picked is one step. New and Open are steps too.

Where the browser can write files (Chrome, Edge), Open keeps the file and Save writes the skin back
to it; Save as, or a changed file name, asks where. It keeps the file of the last
documents in IndexedDB, so Save still writes to it after a restart (the browser may ask for
permission again), and the installed app opens `.skin` and `.skinproj` files given to it
(`file_handlers` in `manifest.json`). Elsewhere, Open reads a file and Save downloads it.

A skin file has only what the menu needs, so the pictures its logo, sprites and background were
made of are gone when it is opened again. Save project writes a project file (`<name>.skinproj`)
to go on with the work later: the same data the browser keeps of the work (`workData` in
`editor.js`), as JSON, with the opened skin, every change and every picture, however large, and
`format` (`sd2snes-skin-editor-project`) and `version` (1) first. Open takes it like a skin and
makes it a new document with the skin's name; Save project then writes to that file again (where
the browser can write files; elsewhere it downloads it). The project isn't a skin: the menu lists
only `.skin`, `.bin` and `.thm` files as skins, so it doesn't belong on the SD card. Pictures come
only from the file (`data:image/` URLs); the unsaved mark is about the skin file, not the project.

The app also works from a local folder, but it can be installed only from a web server with
HTTPS (or from `localhost`): in Chrome and Edge with the app's Install button (or the browser's
install icon in the address bar), in Safari with File → Add to Dock. Installed, it runs in its own
window and works without network: `sw.js` asks the server first, so a changed file shows at once,
and answers from its copies when there is no answer. Its scope is the `app` folder.

Sprites and the scrolling background come from pictures. A sprite picture is covered with sprites
of 16x16 and 32x32 pixels: of several ways (bands of 16 lines with sprites from the first column
that has pixels, joined into 32x32 where four line up; a grid of 32x32 squares, at all offsets),
the one that costs least, where a sprite costs as many tiles as there are tiles left per sprite
left (with too few sprites left: the fewest sprites). A logo picture no bigger than the screen
(256x224) goes on at 100% from the top, so a whole screen made in another program comes in as it
is; a bigger one is fitted into the logo's frame. The part of a logo picture below the frame can
become sprites that way too (the Logo part offers it); they move and scale with the logo (dragged in
the preview while the Logo part shows, or by their own sprites) and are dithered as the logo or on
their own. The Logo part can also make that part the background instead: a picture of its own
(lines 56-223 as the logo has them, 256x256 repeat, from line 56, standing still), which doesn't
follow the logo afterwards; when the logo has moved, the Logo part offers to make it again, keeping
the background's other settings. Sprites and background of the overflow replace each other.
"Remove logo" leaves the logo area empty (a `LOGO` chunk without pixels; the built-in paint drips
and the logo's sprites go with it, a background made of its overflow stays). A background picture
repeats every 32, 64, 128 or 256 pixels and is cut into its blocks of 32x32; a picture that fits
into the repeat goes on at the other edge where it is moved over one. A click in the preview on the
logo's area, a sprite or a block of the background opens its part of the editor, and a drag moves
its picture. What is in front counts, whichever part shows: a sprite (none show above the
background's first line), a pixel of the logo, a block of the background. Only where none of them
is does the part that shows take its own hidden or empty places (a sprite above the background, the
logo's picture where it goes on below the frame, a new background's picture between its blocks);
on the Logo part, the sprites made of the logo's picture count as the logo. While it doesn't move
up or down, the map rows below the screen never show and get no tiles.

All new sprites and blocks get their colors from sprite palettes 4-7 (which the bar lights up), in
the entries no other sprite uses: equal blocks are taken once, each takes one palette, colors
already there are shared, and if the colors don't fit, the free entries are chosen for the pictures
(k-means). Each picture can be dithered as the logo can; error diffusion stays inside each sprite
or block, so equal ones stay equal.

The tiles go to page 0 (sprite tiles 64-511) if they fit, so the sprite page never changes. If a
background doesn't fit, each map row gets a sprite page of its own (tiles 256-511 of pages 0-2),
the blocks that most rows have go to tiles 64-255, which every page has, and so do the sprites;
that layout is taken if it places more. Without a background, sprites that don't fit on page 0 are
cut in rows of 32 lines instead (a grid), and each strip of lines that sprites share gets a page of
its own (OAMT's page of each line), with the tiles of several strips in 64-255: enough for a whole
screen of picture below the logo. Blocks that find no room are crossed out in the background's
picture.

The sprites of the opened skin stay as they are, in groups of sprites that touch (or as the
editor's settings name them; the built-in paint drips are one group). The list shows these groups
from the start, and a group can be moved, put in front or behind, or removed. The limits
are shown as the editor works: 24 sprites with a background, 96 without, 448 tiles (960 with sprite
pages), and the sprite tiles of every line (34 at most; the background counted at its fullest over
all scroll positions). The preview animates the background as the menu moves it.

Text palette 4 isn't in the text colors: its BG2 colors are those of palette 1 on BG1, and its BG1
colors are the B and Y buttons', so it can't be set on its own (the menu doesn't use it).

The Palette part shows all 256 colors of the skin; pointing at one tells what it is for (text,
buttons, the logo, sprites).

The editor writes its own settings into the skin as an `EDIT` chunk, which the menu skips
(`snes/skin-format.md`): the gradient's stops and curves, how the text outline and shade follow the
fill, the logo's placement and dithering, the names of the sprite pictures (which sprites belong
together) and the background picture's repeat and placement. When a skin is opened again, it uses
each setting only where it still makes the file's asset byte for byte. Without them (a skin from
another tool), it reads the stops from the gradient itself, the fewest that make it exactly.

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
a hi-res pixel), the rule that matches the screenshots was taken. Scrolling backgrounds (`SCRL`)
are drawn as the menu computes them, also with several sprite pages (checked against Mesen 2 with
the shipped skins, a background on three pages and skins made in the editor).
