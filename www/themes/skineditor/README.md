# Skin editor

A page for making menu skins (`snes/skin-format.md`) in the browser. It needs no server and no
build step: open `app/index.html`, from a web server or from a local folder. The editor lives in
the `app` folder, where it can also be installed; `index.html` only forwards there (with the query
and the fragment), so the folder's own address keeps working.

The preview stays in the middle, the tools sit on the left and their settings on the right. On
narrow screens the tool strip scrolls sideways (its edges fade where more tools are, and the chosen
tool scrolls into view) and the settings go below the preview. On touch screens (`pointer: coarse`)
the targets grow (undo and redo, swatches, list buttons, checkboxes; the enlarged bar's lines to 24
pixels), and while Logo, Sprites or Background is open a drag on the preview moves the picture
instead of scrolling the page (`touch-action`, by `body[data-tool]`); with the other tools a swipe
over the preview scrolls. The
preview's size is chosen in its header: Fit (the default, as large as the space allows, up to 1024 CSS
pixels; the factor it comes to is shown) or 1×, 2×, 3×, where each half-pixel of the menu's
512 × 448 picture is exactly that many pixels of the screen, so no pixel comes out wider than its
neighbour (`sizePreview` in `app/app.js`; kept with the tab). The sizes are one row of buttons;
a factor that doesn't fit the space is greyed out (left out on a phone), and Fit is used until it
fits again. The moon
button switches between light and dark, Tips shows help in each tool, and Help explains how to use
a skin and lists the keyboard shortcuts.

Type comes in five roles, as tokens in `workbench.css`: `--t-label` (12 px: labels, values, the
status bar; nothing is smaller), `--t-body` (13 px: controls, notes, lists), `--t-section` (16 px:
sections such as Background's Picture and Movement), `--t-brand` (17 px) and `--t-title` (22 px: the
parts' headings, a step of 1.29 above the brand). Narrow layouts drop text (the
brand's subtitle, the B on Compare) rather than shrink it.

The browser keeps the work in progress, saved colors, the last tab, the light or dark choice, the
files of the last documents and the offline copies under names starting with `sd2snes-skineditor`
(the work as `sd2snes-skineditor-v2`), the same as earlier versions of the editor, so work in
progress carries over. A skin left by New or Open with work that isn't kept (changes not saved, or
pictures that no saved project holds: a `.skin` doesn't keep them, so a skin saved as a file still
counts) goes into a list of its own, `sd2snes-skineditor-aside` (the newest first, at most
`ASIDE_MAX` = 4; an older version kept one skin there, which is read as a list of one). Each entry
is the same data as the work in progress, with its pictures as far as there is room: when the
storage is full, the older skins give up their pictures first, then the oldest go (the note says
which), and when the open work needs the room, the skins put aside give up their pictures, oldest
first. A skin converted from an old menu or theme and not changed since isn't put aside
(`doc.opened`: the bytes as converted). The status bar shows them (`#aside-chip`: the name, or
"n skins put aside"); its button and a reload offer Bring back and Discard for each. Bring back
works by Undo while nothing was done since, otherwise as a document of its own, which puts the open
one aside if it holds work. Undo or Redo into a skin put aside opens it again and takes it off the
list, and the skin left that way is put aside in turn. Without room for it at all, New and Open say
so and offer Undo. New names its skin `my.skin`, or `my-2.skin` and on, so it doesn't share a name
with a skin put aside.

| File | Contents |
| --- | --- |
| `index.html` | Forwards to `app/` |
| `app/index.html` | The editor's page |
| `workbench.css`, `workbench.js` | Layout, light and dark themes, narrow screens, the help dialog |
| `app/app.css` | Base control styles |
| `editor.js` | Editor state, controls, undo, and making the skin and project files |
| `colorpicker.js` | The color picker (SNES steps of 0-31, saved colors, eyedropper on the preview) |
| `gradientstrip.js` | The gradient's color stops on a strip beside the preview (and the bracket over the selection bar's lines) |
| `skinlib.js` | Reads skins, applies them as the menu does (`walk_skin` in `snes/skin.asm`, and the scrolling background's `sbg_compute`, `sbg_upload` and `sbg_advance`) and converts between the editor's settings and chunks |
| `spritelib.js` | The sprites (`OAMT`) and the scrolling background (`SCRL`): reads and writes them, makes sprites and background blocks of pictures (palettes 4-7, tiles shared where blocks are equal or flipped), counts the sprite tiles per line |
| `preview.js` | Draws the menu screen with a skin: the PPU setup of the menu, line by line with its HDMA tables; lists the sprite slivers of a line as the PPU fetches them (`slivers`, for the budget readout; not part of drawing) |
| `../skinconv.js` | Converts an old menu ROM (64 KB, themed or not) or a theme file of ludufre's fork (`.thm`) into a skin, as the firmware does (`src/skinconv.c`); the editor opens such files with it |
| `defaultskin.js` | The built-in skin (generated) |
| `screens.js` | The menu screens of the preview (generated) |
| `app/app.js` | The tabs, opening and saving files in place, keyboard shortcuts, the notes in the status bar, the window title, installing |
| `app/manifest.json`, `app/sw.js`, `app/icon*`, `app/favicon.ico` | Installing and working offline, and the icon: a cartridge whose pixel label peels back. `icon.svg` is vector shapes on a square grid; the PNG and ICO files are exports of a raster master; the maskable and touch icons have an opaque background. |

`skinlib.js`, `spritelib.js` and `preview.js` don't use the DOM, so they also run in node (`require`).

`editor.js` finds the page's elements by their IDs (a missing one stops it; the few optional ones
are looked up with `opt()`). It also keeps the undo steps (in memory: a reload starts without them): a step is taken when nothing has
changed for a moment, no pointer is down and the color picker is closed, and before each click or
changed control, so a drag or a color picked is one step. New and Open are steps too (see the
slot for a skin put aside, above).

Where the browser can write files (Chrome, Edge), Open keeps the file and Save writes the skin back
to it; Save as, or a changed file name, asks where. It keeps the file of the last
documents in IndexedDB, so Save still writes to it after a restart (the browser may ask for
permission again), and the installed app opens `.skin` and `.skinproj` files given to it
(`file_handlers` in `manifest.json`). Elsewhere, Open reads a file and Save downloads it. Save
skin is off while the skin is still the built-in one: the file would be empty, and the menu takes
a skin only if it starts with a chunk.
A picture chosen with Open (PNG, JPEG, GIF or WebP, told by its first bytes) isn't a skin: a note
asks whether to use it as the logo, as sprites or as the background.
Pictures can also be dropped: on the preview's logo area for the logo, in the middle for sprites,
at the bottom (the lowest 30%) as a full screen, or on a part's picture button; any other file
dropped on the page is opened as Open opens it. A full screen is the logo picture fitted to the
whole screen (from its top; a picture no bigger than the screen at 100%), with the part below the
logo frame as sprites that follow the logo ("Use overflow as sprites"); the picture question of
Open and paste offers it too. The Logo part's placement view shows the whole screen (256 × 224),
the logo frame outlined at its top. Ctrl+V
pastes a picture into the part that shows (elsewhere the same note asks where it goes). While the
skin is untouched (the built-in one, nothing changed), a hint over the preview's logo area asks for
a picture ("Drop a picture here, or Choose a logo picture…"; on a phone the button alone); hidden
for good with its ✕ (`hint` in the UI settings).

A skin file has only what the menu needs, so the pictures its logo, sprites and background were
made of are gone when it is opened again. The note on opening such a skin says so, and the Logo
and Background parts say which logo or background they show and that choosing its picture again
puts it back where it was (the `EDIT` chunk keeps the placement).

A skin without the editor's logo settings (one from elsewhere, or an old menu or theme converted on
opening) gets its logo as the Logo part's picture (`state.logoPic`, at 100% in the frame), so it
can be moved, resized and dithered like a chosen one. The logo stays as the file has it until one
of those settings changes; Reset logo goes back to that. For an old menu or a theme the picture is
its logo with all its colors (the `info` option of `skinconv.js`), from before the conversion
merged the colors that sit in the entries the new menu keeps for the buttons. When it had to merge
some, opening says so in a warning, and the Logo part offers "Make it from the original" next to
the dithering, saying how many colors the original has and how many are free for it. A logo made
from such a picture writes no logo settings into the `EDIT` chunk, so the saved skin opens the same
way again. Most themed menus kept the old menu's sprite table but emptied its tiles; the editor
converts old menus with `dropEmptySprites`, so those sprites don't take up room in Sprites (the
firmware keeps them, which shows the same).

Save project writes a project file (`<name>.skinproj`)
to go on with the work later: the same data the browser keeps of the work (`workData` in
`editor.js`), as JSON, with the opened skin, every change and every picture, however large, and
`format` (`sd2snes-skin-editor-project`) and `version` (1) first. Open takes it like a skin and
makes it a new document with the skin's name; Save project then writes to that file again (where
the browser can write files; elsewhere it downloads it). The project isn't a skin: the menu lists
only `.skin`, `.bin` and `.thm` files as skins, so it doesn't belong on the SD card. Pictures come
only from the file (`data:image/` URLs); the unsaved mark is about the skin file. The project has
its own: a dot on Save project while the skin differs from the one the project was saved or opened
with (`projectStale`), or while the skin's pictures aren't in a saved project at all
(`picturesUnsaved`), and saving the skin then offers to save the project too (and repeats a
hardware limit that is still reached). Save project sits beside Save skin, at the right end of the
toolbar.

The status bar starts with the state of the skin: a hollow dot and "Ready" (or "Built-in skin:
nothing to save yet", while Save is off), a filled one and "Unsaved changes"; the size shows "close
to the limit" from 90% of 64 KB, and saving a skin of 64 KB or more says that the menu ignores it.
The notes in the status bar say what the editor did (opened, converted, saved, started a new skin)
and what to check. A note that isn't a warning leaves the status bar after a few seconds; the
panel the button opens keeps it, and the last six before it under "Earlier" (without their
buttons, which were for that moment). Warnings open the panel: a picture too large for the browser
storage (after a reload, what was made of it can't be moved or changed; a project keeps it), and
the editor open in a second window (both keep their work under the same name, so a reload shows
the one changed last).

The app also works from a local folder, but it can be installed only from a web server with
HTTPS (or from `localhost`): in Chrome and Edge with the app's Install button (or the browser's
install icon in the address bar), in Safari with File → Add to Dock. Installed, it runs in its own
window and works without network: `sw.js` asks the server first, so a changed file shows at once,
and answers from its copies when there is no answer. Its scope is the `app` folder. It keeps
every answer it passes on; only on the first visit, before it controls the page, does `app.js`
put the page's files into its cache (`fillCache`).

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
all scroll positions). A picture that lost sprites to a limit shows "n of m" in the list. What is
left out shows wherever the change was made: when a change leaves more sprites, background blocks,
colors or lines where sprites lose parts out than before (a background takes room from the sprites, a picture the tiles), a notice at
the top of the panel says so, with Undo (only while it would take back just that change) and the
details; the status bar keeps a short form of it, and the tool's icon in the rail a mark, until it
is fixed. A new logo takes the built-in paint drips with it (they belong to the built-in logo);
"Restore paint drips" puts them back, behind the other sprites, without touching them. Remove logo
and Remove background (in the part's foot, beside Reset) say what went with them in the same notice,
with Undo; such a notice goes away with the next change (a loss notice stays until it is fixed). The preview
animates the background as the menu moves it.

Beside the preview, line for line with it, a strip follows the open part. Most parts show the
gradient with its stops; on Selection bar it also brackets the bar's lines. A click on it from
another part only brings up Gradient (`armed` in `gradientstrip.js`), so it doesn't add a stop by
accident; Add stop (or Insert on the strip) adds one halfway to the next stop below the selected
one, or in the widest gap. On Sprites and Background
it shows the sprite tiles of every line instead (`drawLineStrip`): the background's grey, the
sprites' blue, the part over the 34 the SNES draws in red, a mark at 34, counted at the
background's fullest. Pointing at a line (or moving along it with the arrow keys) marks it in the
preview, with every 8-pixel sliver that costs a tile on it, the dropped ones red, and says what the
line holds ("Line 130: 40 tiles, 6 dropped"); the slivers come from `SkinPreview.slivers`, the
same rules as the drawing (range over at 32 sprites, time over at 34 slivers, fetched from the
highest sprite down, so the skin's own sprites lose theirs before the background). On Background
the handle on the strip sets the background's first line. The marks are on a layer of their own
over the preview (`#pv-marks`), so the eyedropper and the clicks read the screen alone.

The selection bar is edited in the Selection part, enlarged (`drawBarView`): every line 12 pixels
high, three lines above and below it dimmed, the start of the bar (about 100 pixels from its color
window's left edge), copied from the preview (which shows the same look) with the lines exact and
the columns resampled to the width. Its labels are the options of a
listbox: click a line, Shift-click or drag for a range, Ctrl-click to add or remove one; with it
focused, the arrow keys move the selection (Shift extends it) and Ctrl+A selects all. Pointing at a
line marks it in the preview. The bar's two looks are one switch: the look shown is the one
edited, whether it is changed in the Selection bar part, with the preview's Editing look box, or by
choosing a screen of the preview (each shows its own look first).

A click on the selection bar in the preview opens the Selection bar part on that line; a click on a
letter opens Text colors with its palette's row marked (`SkinPreview.textLayers`: the text layers
the preview draws, BG1 palette 16p + k, BG2 4p + k). The Gradient part lists its stops (each with
its color, to change at once, its line and its curve) and selects the first when it opens.

Everything can be done without a mouse. The settings come right after the tool rail in the page
(`app/index.html`; the grid places them right of the preview, and on a phone `order` keeps them
below it), so Tab goes from a tool to its settings. Compare also holds with Space or Enter
(`aria-pressed`), Undo and Redo are said to screen readers, and the bar's line labels name their
operation on hover. Under `prefers-reduced-motion` the scrolling background starts paused. The color picker takes the focus when it opens (the hex
field), keeps Tab inside it and gives the focus back to its swatch when it closes; its square and
hue bar take the arrow keys (Shift: bigger steps). The logo, the sprites and the background have
Position fields (X, Y), and with the preview focused the arrow keys move what the open part places
(the logo, the selected sprites, the background; Shift: 8 pixels). In the sprite list, Up and Down
move between the pictures and Enter or Space selects one. Notes are read out by screen readers
(`#notes-live`, warnings through `#notes-alert`); a note can carry a detail in small print (`detail`:
the chunk ID and offset of a part the menu skips), and swatches say what they color ("Palette 0
(Text) fill: #ffffff").

Text palette 4 isn't in the text colors: its BG2 colors are those of palette 1 on BG1, and its BG1
colors are the B and Y buttons', so it can't be set on its own (the menu doesn't use it). The rows
are named by what the menu prints in them (`PALETTES` in `editor.js`, from `snes/`): 3 window
borders (its main use), 5 error messages (not shown by the menu yet), 7 warnings
and the text cursor; `snes/skin-format.md` lists the same.

The info lists of Sprites and Background start with plain counts (sprites, tiles of 8 × 8 pixels,
colors left, blocks of 32 × 32); how the hardware does it (sprite palettes, sprite pages, rows never
on the screen) is folded into "Hardware details" (`more` in `statList`), which stays open once
opened. The dithering lists offer None and then the methods in two groups, Smooth (error diffusion)
and Pattern (ordered, blue noise), each named after its method. In the selection bar, the color
math works "on" text, the gradient (the backdrop) and sprites.

The Palette part shows all 256 colors of the skin; pointing at one (or moving there with the
arrow keys; the canvas takes the focus, `#pal-info` is read out) tells what it is for (text,
buttons, the logo, sprites). A click, Enter or Space edits it where that is done: a text color opens
its swatch in Text colors, color 0 goes to Gradient, any other opens the picker here. A color the
logo or a sprite picture made comes back when that picture is worked out again, which the note says.

The tools are grouped in the rail (Colors, Pictures, Inspect; not on a phone), and the first visit
opens Logo, as the preview's hint asks for a picture. Background has the sections Picture and
Movement. Questions (a picture opened as a skin, skins put aside after a reload) appear in the
notice at the top of the panel, not in the status bar; an answer closes them. Sprites and
Background show the strip's colors in a legend that stays in view. Between 821 and 1180 pixels the
rail shows the tool names under their icons. The light theme's accent is a dark lime (#476300), of
the same family as the icon's greens and the dark theme's #a9cd16. Switching the theme back to the
system's own theme follows the system again (`workbench.js`). Auto in Text colors remembers the
outline and shadow set by hand and puts them back when it goes off. The selection bar starts with
all its lines selected, and beside its color shows the color it makes over the gradient
(`barResult`, the preview's color math); its selected lines are marked at the left edge.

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
