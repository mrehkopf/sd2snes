; skins: replacement graphics and colors for the menu
;
; The file format is described in skin-format.md. A skin is a sequence of
; chunks ("SNS", version, ID, length, payload), each replacing one asset of
; the built-in skin (skin/default.asm, applied first). walk_skin applies them;
; chunks with an unknown ID or version, or with the wrong payload size for
; their asset, are skipped. The MCU loads the skin file (smaller than
; 64 KB) to SKIN_ADDR, followed by a zero word or the end of the bank.
;
; Assets that change per line (gradient, sprite pages, selection bar) are
; data, not HDMA tables; the menu builds the tables from them:
; - background gradient: channel 1 writes CGADD twice and CGDATA twice per
;   line (build_grad)
; - sprite pages: an H/V timer IRQ writes OBSEL where the page changes
;   (build_obsel, irq_obsel)
; - selection bar: channel 5 writes CGADSUB and COLDATA, channel 6 writes
;   COLDATA twice, so every bar line sets a full RGB color (set_bar_color)

GRAD_LINES      = 224           ; lines of per-line data (gradient, sprite pages)
BAR_MAX_LINES   = 16            ; selection bar height

; skin file: chunks of a header and a payload (skin-format.md)
SKIN_HEADER_SIZE = 12           ; "SNS", version, ID (4 characters), length (32 bits)
SKIN_VERSION    = 1

; payload sizes of the assets with a fixed size
LOGO_SIZE       = 224*64        ; 32x7 tiles, 8bpp
GRAD_SIZE       = GRAD_LINES*4
OAMT_HEAD_SIZE  = 4 + GRAD_LINES ; tiles, sprites, reserved, sprite pages
FONT_SEPARATOR  = 16            ; window_mh
FONT_BORDER     = 25            ; window_sh
OAMT_MAX_TILES  = (FONT_BASE - OBJ_TILE_BASE) / 16 - OBJ_FIRST_TILE
OAMT_MAX_SPRITES = 96           ; the menu keeps sprites 96-127 for itself

; scrolling background (SCRL chunk): sprites of 32x32 pixels
SBG_COLS        = 9             ; a row across the screen, scrolled
SBG_ROWS        = 8             ; the screen from the top, scrolled
SBG_SPRITES     = SBG_COLS * SBG_ROWS
; first OAM entry: the sprites of the skin come first, so they are in front of
; the background. The PPU fetches the tiles from the highest entry down, so on
; a line with more than 34 tiles the sprites of the skin lose theirs.
SBG_FIRST       = OAMT_MAX_SPRITES - SBG_SPRITES
SBG_OAM_SIZE    = SBG_SPRITES * 4
SBG_HIGH_SIZE   = SBG_SPRITES / 4
SBG_MAP_ROWS    = 8             ; rows of the map, at most
SBG_MAP_COLS    = 8             ; blocks per row, at most
SBG_MAP_SIZE    = SBG_MAP_ROWS * SBG_MAP_COLS * 2
SBG_PARAMS_SIZE = 6 + SBG_MAP_ROWS ; first line, 0, speeds, pages (sbg_params)
SCRL_SIZE       = SBG_PARAMS_SIZE + SBG_MAP_SIZE
SCRL_VERSION2   = 2             ; SCRL with the size of the picture
SCRL2_SIZE      = SCRL_SIZE + 2 ; columns, rows
SBG_PARKED      = 224 << 8      ; X and Y of an OAM entry below the screen
        .cerror SBG_FIRST % 8 != 0, "the high table bits of the background must start on a word"
        .cerror SBG_FIRST + SBG_SPRITES > OAMT_MAX_SPRITES, "the background must leave the menu's sprites alone"

; header of a chunk of the built-in skin; the payload ends at "chunk_end"
; in the block of the chunk
skin_chunk .segment id
  .text "SNS"
  .byte SKIN_VERSION
  .text \id
  .dword chunk_end - _payload
_payload:
.endsegment

HDMA_GRAD_SIZE  = 1 + 127*4 + 1 + (GRAD_LINES-127)*4 + 1
ObselEntry      .struct         ; the sprite page chain (build_obsel, irq_obsel)
  obsel         .byte ?         ; OBSEL value
  vtime         .word ?         ; VTIME of the next entry
  next          .word ?         ; the next entry (address in low WRAM)
.ends
OBSEL_CHAIN_SIZE = GRAD_LINES * size(ObselEntry) ; VBlank and a change on every other line
HDMA_BAR_SIZE   = 3 + 3 + 1 + BAR_MAX_LINES*2 + 3 + 1

; build the background gradient table for HDMA channel 1
; NMI must be off: uses DMA channel 7 and the WRAM port
; params: p_src (long): GRAD_LINES records [CGADD, CGADD, color lo, color hi]
build_grad .block
  .virtual #0,d
Frame .block
  _             .dstruct SaveJSR
  p_src         .long ?         ; records (pushed first: bank, then address)
.endblock
  .endvirtual
  .enter
  sep #$20
  .as
  rep #$10
  .xl
  ldx #hdma_grad
  stx $2181
  lda #`wram(hdma_grad)
  sta $2183
  stz $4370                     ; A to B, increment
  lda #$80                      ; WRAM port ($2180)
  sta $4371
  ldx Frame.p_src
  stx $4372
  lda Frame.p_src+2
  sta $4374
  lda #$80 | 127                ; repeat mode: one record per line
  sta $2180
  ldx #127*4
  stx $4375
  lda #$80
  sta $420b
  lda #$80 | (GRAD_LINES-127)   ; the remaining lines; the DMA source
  sta $2180                     ; address continues
  ldx #(GRAD_LINES-127)*4
  stx $4375
  lda #$80
  sta $420b
  stz $2180                     ; end of table
  .leave
  rts
.endblock

; build the sprite page chain for irq_obsel in obsel_chain: entry 0, at
; VTIME OBSEL_VBLANK, has the OBSEL value of line 0, then comes an entry for
; each line where the page changes. Each entry has the VTIME and address of the
; next one, and the last leads back to entry 0, so the chain runs on by
; itself, one round per frame (irq_obsel writes in the line before a change).
; Also writes OBSEL for line 0 and sets the timer for entry 0.
; NMI and IRQ must be off.
; params: p_src (long): GRAD_LINES page numbers (0-2: sprite tiles 256-511
;         at OBJ_PAGES_BASE + page * $1000)
build_obsel .block
  .virtual #0,d
Frame .block
  value         .byte ?         ; OBSEL value of the current line
  prev          .word ?         ; offset of the entry before in obsel_chain
  _             .dstruct SaveJSR
  p_src         .long ?         ; page numbers (pushed first: bank, then address)
.endblock
  .endvirtual
  .enter
  sep #$20
  .as
  rep #$10
  .xl
  ldy #$0000
  jsr obsel_value
  sta wram(obsel_chain)+ObselEntry.obsel
  sta @l $002101
  sta Frame.value
  ldx #$0000
  stx Frame.prev
line:
  iny
  cpy #GRAD_LINES
  beq done
  jsr obsel_value
  cmp Frame.value
  beq line
  sta Frame.value
  rep #$20                      ; a new entry after the one before
  .al
  lda Frame.prev
  clc
  adc #size(ObselEntry)
  tax
  sep #$20
  .as
  lda Frame.value
  sta wram(obsel_chain)+ObselEntry.obsel,x
  jsr link                      ; the entry before leads here, at line Y
  stx Frame.prev
  bra line
done:
  ldx #$0000                    ; the last entry leads back to entry 0
  ldy #OBSEL_VBLANK
  jsr link
  rep #$20
  .al
  lda #obsel_chain
  sta wram(obsel_next)
  lda #OBSEL_VBLANK
  sta @l $004209                ; VTIME
  .leave
  rts

; let entry Frame.prev lead to the entry at offset X, at VTIME Y; keeps X
link:
  .as
  .xl
  phx
  rep #$20
  .al
  txa
  clc
  adc #obsel_chain
  ldx Frame.prev
  sta wram(obsel_chain)+ObselEntry.next,x
  tya
  sta wram(obsel_chain)+ObselEntry.vtime,x
  sep #$20
  .as
  plx
  rts

; OBSEL value for line Y
obsel_value:
  .as
  .xl
  lda [Frame.p_src],y
  and #$03
  asl
  asl
  asl
  ora #OBSEL_PAGE0
  rts
.endblock

; one step of the sprite page chain: write the OBSEL value of entry
; obsel_next, set the timer for the next entry and move on to it
; (irq_obsel, wram_mcu_cmd_pages); A, X and Y 16-bit, changes them and DB
obsel_step .segment
  lda @l obsel_next
  tax
  ldy #$2101
  lda #$0000                    ; one byte
  mvn #$00, #$00                ; OBSEL: MVN reads the value right before it
                                ; writes it, so the data bus holds the value
                                ; already when the write cycle starts
  lda @w ObselEntry.vtime-1,x   ; (MVN has moved X on, DB = 0)
  sta $4209                     ; VTIME
  lda @w ObselEntry.next-1,x
  sta obsel_next
.endsegment

; H/V timer IRQ (native IRQ vector): the next step of the sprite page chain.
; The timer fires early in the line before a change, so OBSEL changes during
; the active display, while the PPU fetches no sprite tiles (it does in
; HBlank). Runs from low WRAM (irqcode, see rom.asm): it needs nothing from
; the cart but the vector, unless a scrolling background has moved
; (sbg_compute). Uses no direct page and neither the CPU multiplier nor the
; divider, as it can interrupt anything.
.section irqcode
irq_obsel:
  rep #$30
  .al
  .xl
  pha
  phx
  phy
  phb
  lda @l $004211                ; acknowledge; bit 7: H/V timer
  bit #$0080
  beq +
  .obsel_step
  lda sbg_pending
  beq +
  lda $4211                     ; bit 15: $4212 bit 7, VBlank: not yet, the NMI
  bmi +                         ; must end before VBlank does (waitblank)
  stz sbg_pending
  cli                           ; the next steps of the chain may come
  jsl sbg_compute
+ plb
  ply
  plx
  pla
  rti
.send irqcode

; wram_mcu_cmd for commands during which the MCU takes over the cart memory
; bus (skin loads: SD DMA). The interrupt vectors are in the cart, so
; interrupts must be off (I set, $4200: H/V timer without NMI); this polls
; the timer flag and does the work of irq_obsel. No WAI: the FPGA starts MCU
; memory accesses at the end of a CPU bus cycle, which WAI may hold off, and
; the MCU can echo the command and be done with it before the next timer
; event. Returns at the start of the VBlank after the MCU is done. The screen
; fades out meanwhile, one brightness step a frame, as the NMI would with
; SKIN_FADE_SPEED (skin_cmd).
.section wramcode
wram_mcu_cmd_pages .block
  .as
  .xl
  phb                           ; the steps change DB, X and Y
  phx
  phy
  pha
- lda @l SNES_CMD               ; the MCU is ready
  cmp #$55
  beq +
  jsr step
  bra -
+ pla
echo:
  sta @l MCU_CMD                ; the command, until the MCU echoes it
  cmp @l SNES_CMD
  beq echoed
  xba                           ; (B: the command)
  lda @l $004211                ; between the checks, poll the timer (bit 7;
  bpl +                         ; the read acknowledges it)
  jsr run
+ xba
  bra echo
echoed:
- lda @l SNES_CMD               ; the MCU is done
  cmp #$55
  beq +
  jsr step
  bra -
+
- jsr step                      ; on to the start of VBlank
  lda @l $004212
  bpl -
  ply
  plx
  plb
  rtl

; wait for the H/V timer, then the next step of the chain
step:
- lda @l $004211                ; bit 7: H/V timer (the read acknowledges it)
  bpl -
; the next step of the chain; keeps A
run:
  php
  rep #$30
  .al
  .xl
  pha
  .obsel_step
  lda $4211                     ; again: read within 4 master cycles of being
                                ; set, the flag stays set
  sep #$20                      ; in VBlank (the step of line 225, once a
  .as                           ; frame; DB = 0): the next step of the fade
  bit $4212
  bpl +
  lda cur_bright
  beq +
  dec a
  sta cur_bright
  sta $2100
+ rep #$20
  .al
  pla
  plp
  rts
.endblock
.send wramcode

; set_bar_color: build the selection bar tables (HDMA channels 5 and 6)
; from the cursor asset at crsr_ptr; the NMI fills in the lines above the
; bar (bytes 0 and 3 of both tables)
; params: p_variant: 0: normal, 1: active (editing a value)
; keeps X and Y
set_bar_color .block
  .virtual #0,d
Frame .block
  src           .long ?         ; cursor asset
  lines         .word ?         ; bar lines left
  _             .dstruct SaveJSR
  p_variant     .byte ?
.endblock
  .endvirtual
  .enter
  rep #$30
  .al
  .xl
  phx
  phy
  lda wram(crsr_ptr)
  sta Frame.src
  lda wram(crsr_ptr+1)
  sta Frame.src+1
  lda [Frame.src]               ; height (low byte), first line (high byte)
  sep #$20
  .as
  xba
  sta wram(bar_yoffset)
  xba
  rep #$20
  .al
  and #$00ff
  sta Frame.lines
  ldy #$0002                    ; the records of variant 0 follow
  lda Frame.p_variant
  and #$00ff
  beq +
  lda Frame.lines               ; variant 1: after h records of 4 bytes
  asl
  asl
  adc #$0002
  tay
+ sep #$20
  .as
  lda Frame.lines
  ora #$80                      ; repeat mode: one record per line
  sta wram(hdma_bar1+6)
  sta wram(hdma_bar2+6)
  lda #$00
  sta wram(hdma_bar1+1)         ; lines above the bar: no color math,
  sta wram(hdma_bar1+2)         ; COLDATA without a color selected
  sta wram(hdma_bar1+4)
  sta wram(hdma_bar1+5)
  sta wram(hdma_bar2+1)
  sta wram(hdma_bar2+2)
  sta wram(hdma_bar2+4)
  sta wram(hdma_bar2+5)
  rep #$20
  .al
  ldx #$0000
- lda [Frame.src],y             ; CGADSUB, first COLDATA
  sta wram(hdma_bar1+7),x
  iny
  iny
  lda [Frame.src],y             ; second and third COLDATA
  sta wram(hdma_bar2+7),x
  iny
  iny
  inx
  inx
  dec Frame.lines
  bne -
  lda #$0001                    ; after the bar: 1 line without color math
  sta wram(hdma_bar1+7),x       ; and black, then the end of the table
  sta wram(hdma_bar2+7),x
  lda #$00e0
  sta wram(hdma_bar1+9),x
  lda #$0000
  sta wram(hdma_bar2+9),x
  ply
  plx
  .leave
  rts
.endblock


; all sprites small and below the screen (for both sprite sizes)
clear_oam:
  php
  sep #$20
  .as
  rep #$10
  .xl
  ldx #$0000
  stx $2102
  ldx #128
- stz $2104     ; X
  lda #224
  sta $2104     ; Y
  stz $2104     ; tile
  stz $2104     ; attributes
  dex
  bne -
  ldx #32
- stz $2104     ; X bit 8, size: small
  dex
  bne -
  plp
  rts

; apply the built-in skin, then the skin from the SD card (unless skin_skip)
; NMI must be off and the screen in forced blank
apply_skin:
  php
  rep #$30
  .al
  .xl
  lda #$0000                    ; no scrolling background unless a skin has one
  sta @l wram(sbg_on)
  sta @l wram(sbg_ready)
  sta @l wram(sbg_pending)
  sta @l wram(sbg_params)
  sep #$20
  .as
  lda #`default_skin
  .param pha
  .param pea, <>default_skin
  .param pea, default_skin_end - default_skin
  .call walk_skin
  .unparam walk_skin
  lda @l skin_skip
  bne +
  lda #`SKIN_ADDR
  .param pha
  .param pea, <>SKIN_ADDR
  .param pea, SKIN_MAX_SIZE
  .call walk_skin
  .unparam walk_skin
+
  lda #$00                      ; normal selection bar
  .param pha
  .call set_bar_color
  .unparam set_bar_color
  jsr sbg_start
  plp
  rts

; apply the chunks of a skin. Chunks with an unknown ID or version, or a
; payload of the wrong size for their asset, are skipped; the walk ends at
; the first header without "SNS" or at a chunk that does not fit.
; NMI must be off and the screen in forced blank.
; params: p_src (long): first chunk, p_size: bytes from there (the chunks
;         must not cross a bank boundary)
walk_skin .block
  .virtual #0,d
Frame .block
  ptr           .long ?         ; current chunk, then its payload
  len           .word ?         ; payload length
  left          .word ?         ; bytes after the current chunk
  id            .dword ?        ; ID of the current chunk
  version       .word ?         ; "S", version; then the version alone
  src           .word ?         ; handlers: source address
  size          .word ?         ; handlers: size
  count         .word ?         ; handlers: number of items
  sprites       .word ?         ; OAMT: number of sprites
  _             .dstruct SaveJSR
  p_size        .word ?
  p_src         .long ?         ; pushed first (bank, then address)
.endblock
  .endvirtual
  .enter
  sep #$20
  .as
  phb
  lda #$00                      ; the handlers access the PPU and DMA
  pha                           ; registers with absolute addresses
  plb
  rep #$30
  .al
  .xl
  lda Frame.p_src
  sta Frame.ptr
  lda Frame.p_src+1
  sta Frame.ptr+1
  lda Frame.p_size
  sta Frame.left
next:
  lda Frame.left
  sec
  sbc #SKIN_HEADER_SIZE
  bcc done                      ; no room for a header
  sta Frame.left
  lda [Frame.ptr]
  cmp #'S' | 'N' << 8
  bne done
  ldy #$0002
  lda [Frame.ptr],y
  sta Frame.version
  and #$00ff
  cmp #'S'
  bne done
  ldy #$0004
  lda [Frame.ptr],y
  sta Frame.id
  ldy #$0006
  lda [Frame.ptr],y
  sta Frame.id+2
  ldy #$000a
  lda [Frame.ptr],y             ; length, high word
  bne done                      ; longer than any skin
  dey
  dey
  lda [Frame.ptr],y             ; length, low word
  sta Frame.len
  lda Frame.left
  sec
  sbc Frame.len
  bcc done                      ; the payload does not fit
  sta Frame.left
  lda Frame.ptr
  clc
  adc #SKIN_HEADER_SIZE
  sta Frame.ptr                 ; the payload
  lda Frame.version
  and #$ff00
  sta Frame.version             ; (in the high byte, as in chunk_types)
  ldx #$0000
find:
  lda @l chunk_types,x
  beq skip                      ; unknown ID or version
  cmp Frame.id
  bne +
  lda @l chunk_types+2,x
  cmp Frame.id+2
  bne +
  lda @l chunk_types+4,x
  cmp Frame.version
  beq found
+ txa
  clc
  adc #8
  tax
  bra find
found:
  jsr (chunk_types+6,x)
  rep #$30
  .al
  .xl
skip:
  lda Frame.ptr
  clc
  adc Frame.len
  sta Frame.ptr
  brl next
done:
  plb
  .leave
  rts

; the chunks the menu knows: ID, version (in the high byte), handler
chunk_types:
  .text "CGEN"
  .word SKIN_VERSION << 8, <>cgen
  .text "FONT"
  .word SKIN_VERSION << 8, <>font
  .text "LOGO"
  .word SKIN_VERSION << 8, <>logo
  .text "GRAD"
  .word SKIN_VERSION << 8, <>grad
  .text "CRSR"
  .word SKIN_VERSION << 8, <>crsr
  .text "OAMT"
  .word SKIN_VERSION << 8, <>oamt
  .text "SCRL"
  .word SKIN_VERSION << 8, <>scrl
  .text "SCRL"
  .word SCRL_VERSION2 << 8, <>scrl
  .word 0

; The handlers run in the frame of walk_skin with A, X and Y 16-bit; they
; check the payload (Frame.ptr, Frame.len) and apply it.

; palette: first color, number of colors, colors
cgen:
  .al
  .xl
  lda [Frame.ptr]               ; first color
  cmp #256
  bcs cgen_out
  ldy #$0002
  lda [Frame.ptr],y             ; number of colors
  beq cgen_out
  sta Frame.count
  clc
  adc [Frame.ptr]
  cmp #257
  bcs cgen_out                  ; beyond color 255
  lda Frame.count
  asl
  sta Frame.size
  adc #$0004
  cmp Frame.len
  bne cgen_out
  lda Frame.ptr
  clc
  adc #$0004
  sta Frame.src
  sep #$20
  .as
  lda [Frame.ptr]
  sta $2121
  .DMA7 #$00, Frame.size, Frame.ptr+2, Frame.src, #$22
cgen_out:
  rts

; font: first character, number of characters, characters (64 bytes each)
font_ret:
  rts
font:
  .al
  .xl
  lda [Frame.ptr]               ; first character
  cmp #256
  bcs font_ret
  ldy #$0002
  lda [Frame.ptr],y             ; number of characters
  beq font_ret
  sta Frame.count
  clc
  adc [Frame.ptr]
  cmp #257
  bcs font_ret                  ; beyond character 255
  lda Frame.count
  .rept 6
  asl
  .endrept
  sta Frame.size
  adc #$0004                    ; (carry clear: at most 16384)
  cmp Frame.len
  bne font_ret
  lda Frame.ptr
  clc
  adc #$0004
  sta Frame.src
  lda [Frame.ptr]               ; 32 words per character
  .rept 5
  asl
  .endrept
  adc #FONT_BASE                ; (carry clear)
  sta $2116
  .DMA7 #$01, Frame.size, Frame.ptr+2, Frame.src, #$18
  .al
; A font from before the separator line had its own character (window_mh)
; leaves that character empty: use its bottom border (window_sh), which
; was the separator line then.
  lda [Frame.ptr]
  cmp #FONT_SEPARATOR + 1
  bcs font_out                  ; no separator character in this chunk
  clc
  adc Frame.count
  cmp #FONT_BORDER + 1
  bcc font_out                  ; no bottom border in this chunk
  lda #FONT_SEPARATOR
  sec
  sbc [Frame.ptr]
  .rept 6
  asl
  .endrept
  adc #$0004                    ; (carry clear)
  tay                           ; the separator character in the payload
  ldx #32
- lda [Frame.ptr],y
  bne font_out                  ; not empty
  iny
  iny
  dex
  bne -
  tya                           ; the character after it
  clc
  adc #(FONT_BORDER - FONT_SEPARATOR - 1) * 64
  adc Frame.ptr                 ; (carry clear)
  sta Frame.src
  lda #FONT_BASE + FONT_SEPARATOR * 32
  sta $2116
  .DMA7 #$01, #64, Frame.ptr+2, Frame.src, #$18
font_out:
  rts

; logo: LOGO_SIZE bytes
logo:
  .al
  .xl
  lda Frame.len
  cmp #LOGO_SIZE
  bne +
  ldx #LOGO_BASE
  stx $2116
  .DMA7 #$01, #LOGO_SIZE, Frame.ptr+2, Frame.ptr, #$18
+ rts

; background gradient: GRAD_SIZE bytes
grad:
  .al
  .xl
  lda Frame.len
  cmp #GRAD_SIZE
  bne +
  sep #$20
  .as
  lda Frame.ptr+2
  .param pha
  .param pei, (Frame.ptr)
  .call build_grad
  .unparam build_grad
+ rts

; selection bar: height, first line, 2 * height records of 4 bytes
crsr:
  .al
  .xl
  lda [Frame.ptr]
  and #$00ff
  beq +
  cmp #BAR_MAX_LINES+1
  bcs +
  asl
  asl
  asl
  adc #$0002                    ; (carry clear)
  cmp Frame.len
  bne +
  lda Frame.ptr
  sta wram(crsr_ptr)
  lda Frame.ptr+1
  sta wram(crsr_ptr+1)
+ rts

; sprites: number of tiles (16 bits), number of sprites, 0, sprite page per
; line, OAM entries (4 bytes each), their OAM high table bits (2 bits each),
; tiles from OBJ_FIRST_TILE on (32 bytes each)
oamt:
  .al
  .xl
  lda [Frame.ptr]               ; tiles
  cmp #OAMT_MAX_TILES+1
  .jcs oamt_out
  sta Frame.count
  ldy #$0002
  lda [Frame.ptr],y             ; sprites
  and #$00ff
  cmp #OAMT_MAX_SPRITES+1
  .jcs oamt_out
  sta Frame.sprites
  ldx sbg_on                    ; with a background: the entries before it
  beq +
  cmp #SBG_FIRST+1
  .jcs oamt_out
+
  asl                           ; size: OAMT_HEAD_SIZE + 4 * sprites
  asl                           ;  + (sprites + 3) / 4 + 32 * tiles
  sta Frame.size
  lda Frame.sprites
  adc #3                        ; (carry clear)
  lsr
  lsr
  clc
  adc Frame.size
  adc #OAMT_HEAD_SIZE
  sta Frame.size
  lda Frame.count
  .rept 5
  asl
  .endrept
  adc Frame.size                ; (carry clear: at most 30720)
  cmp Frame.len
  .jne oamt_out
; sprite pages
  lda Frame.ptr
  clc
  adc #$0004
  sta Frame.src
  sep #$20
  .as
  lda Frame.ptr+2
  .param pha
  .param pei, (Frame.src)
  .call build_obsel
  .unparam build_obsel
; OAM
  jsr clear_oam
  rep #$20
  .al
  lda Frame.ptr
  clc
  adc #OAMT_HEAD_SIZE
  sta Frame.src
  lda Frame.sprites
  .jeq oamt_tiles
  asl
  asl
  sta Frame.size
  ldx #$0000
  stx $2102
  .DMA7 #$00, Frame.size, Frame.ptr+2, Frame.src, #$04
  .al                           ; (.DMA7 restores P)
  lda Frame.src                 ; OAM high table
  clc
  adc Frame.size
  sta Frame.src
  lda Frame.sprites
  clc
  adc #3
  lsr
  lsr
  sta Frame.size
  ldx #$0100
  stx $2102
  .DMA7 #$00, Frame.size, Frame.ptr+2, Frame.src, #$04
  .al                           ; (.DMA7 restores P)
  lda Frame.src
  clc
  adc Frame.size
  sta Frame.src                 ; tiles
; tiles
oamt_tiles:
  ldx #OBJ_TILE_BASE+OBJ_FIRST_TILE*16
  stx $2116
  .DMA7 #$09, #OAMT_MAX_TILES*32, #`zero, #<>zero, #$18
  .al                           ; (.DMA7 restores P)
  lda Frame.count
  beq oamt_out
  .rept 5
  asl
  .endrept
  sta Frame.size
  ldx #OBJ_TILE_BASE+OBJ_FIRST_TILE*16
  stx $2116
  .DMA7 #$01, Frame.size, Frame.ptr+2, Frame.src, #$18
oamt_out:
  rts

; scrolling background: first line, 0, speeds, pages, map; version 2 adds
; the size of the picture in blocks (columns, rows; version 1: 8 and 8). The
; map goes to WRAM with the columns of each row repeated over twice the
; width of the map, so that sbg_compute needs no wrap-around in a row.
scrl:
  .al
  .xl
  lda #SBG_MAP_COLS | SBG_MAP_ROWS << 8
  ldx #SCRL_SIZE
  ldy Frame.version
  cpy #SKIN_VERSION << 8
  beq +
  ldy #SCRL_SIZE
  lda [Frame.ptr],y             ; columns, rows
  ldx #SCRL2_SIZE
+ cpx Frame.len
  bne scrl_no
  tax
  and #$00ff
  beq scrl_no
  cmp #SBG_MAP_COLS+1
  bcs scrl_no
  sta Frame.src                 ; columns
  txa
  xba
  and #$00ff
  beq scrl_no
  cmp #SBG_MAP_ROWS+1
  bcs scrl_no
  sta Frame.count               ; rows
  lda [Frame.ptr]               ; first line, 0
  cmp #128                      ; (the line count of an HDMA table entry)
  bcc scrl_ok
scrl_no:
  rts
scrl_ok:
  ldy #SBG_PARAMS_SIZE-2
- lda [Frame.ptr],y
  sta sbg_params,y
  dey
  dey
  bpl -
  lda Frame.count
  sta sbg_mrows
  .rept 5                       ; rows * SBG_MAP_COLS * 4: the end of the map
  asl                           ; in sbg_map
  .endrept
  .cerror SBG_MAP_COLS * 4 != 1 << 5, "a row of sbg_map is no longer 32 bytes"
  sta sbg_mapend
  lda Frame.count
  xba                           ; the height in 8.8 fixed point (0: 256
  .rept 5                       ; pixels, where the position wraps around by
  asl                           ; itself)
  .endrept
  sta sbg_wrapy
  sta Frame.size
  lda sbg_dy
  jsr scrl_speed
  sta sbg_dy
  lda Frame.src
  xba                           ; the width
  .rept 5
  asl
  .endrept
  sta sbg_wrapx
  sta Frame.size
  lda sbg_dx
  jsr scrl_speed
  sta sbg_dx
  ldy #SBG_PARAMS_SIZE          ; the map: each row from its first column
  ldx #$0000
scrl_row:
  sty Frame.sprites             ; (the row's first column in the chunk)
  lda #SBG_MAP_COLS*2
  sta Frame.size                ; (entries left in the row in WRAM)
- lda [Frame.ptr],y
  sta sbg_map,x
  inx
  inx
  iny
  iny
  tya
  sec
  sbc Frame.sprites
  lsr
  cmp Frame.src
  bcc +
  ldy Frame.sprites             ; after the last column: the first one
+ dec Frame.size
  bne -
  lda Frame.sprites
  clc
  adc #SBG_MAP_COLS*2           ; the next row of the chunk
  tay
  cpy #SCRL_SIZE
  bcc scrl_row
  stz sbg_x
  stz sbg_y
  lda #$0001
  sta sbg_on
  rts

; A: a speed (8.8 fixed point, signed); Frame.size: the width or height of the
; picture (8.8, 0: 256 pixels). Returns the speed modulo the size, with its
; sign, so that sbg_advance needs to wrap the position around only once.
scrl_speed:
  .al
  .xl
  ldx Frame.size
  beq scrl_speed_out            ; 256 pixels: any speed is less
  cmp #$8000
  bcc scrl_speed_mod
  eor #$ffff                    ; moving the other way: the same on the size
  inc a
  jsr scrl_speed_mod
  eor #$ffff
  inc a
scrl_speed_out:
  rts
scrl_speed_mod:
- cmp Frame.size
  bcc +
  sbc Frame.size
  bra -
+ rts
.endblock

; ---------------------------------------------------------------------------
; scrolling background: sbg_compute fills sbg_oam from the scroll position
; during the active display, the NMI uploads it. The NMI can't compute it
; itself: that takes about 25 lines, and it must end before VBlank does.
;
; NMI: if sbg_ready, sbg_upload; at the end sbg_advance moves on and sets
;      sbg_pending
; IRQ: on the first step of the sprite page chain after VBlank, with
;      sbg_pending, sbg_compute, which sets sbg_ready when it is done

; OAM high table bits of the background: all sprites large, column 0 left of
; the screen (x8) or not
sbg_high_byte .function x8, i
  .endfunction $aa | (x8 ? (((i - SBG_FIRST) % SBG_COLS == 0 ? $01 : 0) | ((i + 1 - SBG_FIRST) % SBG_COLS == 0 ? $04 : 0) | ((i + 2 - SBG_FIRST) % SBG_COLS == 0 ? $10 : 0) | ((i + 3 - SBG_FIRST) % SBG_COLS == 0 ? $40 : 0)) : 0)

sbg_high0:
  .for i := SBG_FIRST, i < SBG_FIRST + SBG_SPRITES, i += 4
    .byte sbg_high_byte(false, i)
  .endfor
sbg_high1:
  .for i := SBG_FIRST, i < SBG_FIRST + SBG_SPRITES, i += 4
    .byte sbg_high_byte(true, i)
  .endfor

; after the chunks of a skin: the table of HDMA channel 2 (no sprites above
; the first line of the background) and, with a background, its first image.
; NMI and IRQ must be off and the screen in forced blank.
sbg_start .block
  .as
  .xl
  phb
  lda #$00
  pha
  plb
  lda sbg_top                   ; the lines above the background: no sprites
  ldy #$0303                    ; BG1+BG2 on the main and sub screen
  bne +
  lda #$01                      ; (none: a line with sprites instead)
  ldy #$1313                    ; BG1+BG2+OBJ
+ sta hdma_objmask
  sty hdma_objmask+1
  ldy #$1301                    ; 1 line, then the sprites stay on
  sty hdma_objmask+3
  ldy #$0013                    ; (and the end of the table)
  sty hdma_objmask+5
  lda sbg_on
  beq +
  rep #$20
  .al
  jsl sbg_compute
  stz sbg_ready
  sep #$20
  .as
  jsr sbg_upload
+ plb
  rts
.endblock

; upload the sprites and rewrite the sprite page chain: entry 0, with the page
; of the first sprite row, then an entry for the second row, then entries where
; the page changes. In the NMI this can't get in the way of irq_obsel: interrupts
; are off, and the chain is waiting at entry 0 for its step in VBlank.
; A 8-bit, X and Y 16-bit, DB = 0; keeps the sizes
sbg_upload .block
  .as
  .xl
  ldx #SBG_FIRST*2
  stx $2102
  .DMA7 #$00, #SBG_OAM_SIZE, #`wram(sbg_oam), #sbg_oam, #$04
  ldx #$0100 + SBG_FIRST/8
  stx $2102
  .DMA7 #$00, #SBG_HIGH_SIZE, #`sbg_high0, sbg_high, #$04
  rep #$30
  .al
  .xl
  ldy #$0000                    ; the entry
  ldx sbg_row0_m                ; the map row
  jsr page
  sta obsel_chain,y
  lda #$ffff                    ; (the second row always gets an entry: the IRQ
  sta sbg_cur                   ; of sbg_compute)
  lda sbg_row0_y
next:
  clc
  adc #32
  sta sbg_chainline
  cmp #GRAD_LINES
  bcs done
  inx
  cpx sbg_mrows
  bcc +
  ldx #$0000                    ; after the last map row: the first one
+ jsr page
  cmp sbg_cur
  beq same
  sta sbg_cur
  sta obsel_chain+size(ObselEntry),y ; (also writes vtime, set when it is linked)
  lda sbg_chainline
  sta obsel_chain+ObselEntry.vtime,y
  tya
  clc
  adc #obsel_chain+size(ObselEntry)
  sta obsel_chain+ObselEntry.next,y
  tya
  clc
  adc #size(ObselEntry)
  tay
same:
  lda sbg_chainline
  bra next
done:
  lda #OBSEL_VBLANK
  sta obsel_chain+ObselEntry.vtime,y
  lda #obsel_chain
  sta obsel_chain+ObselEntry.next,y
  sep #$20
  .as
  rts

; A: OBSEL value of map row X
page:
  .al
  .xl
  lda sbg_pages,x
  and #$0003
  asl
  asl
  asl
  ora #OBSEL_PAGE0
  rts
.endblock

; the next scroll position, wrapped around at the size of the picture (the
; speeds are less than the size, see scrl_speed); sbg_pending if the picture
; has moved
; DB = 0, any register sizes (the NMI's screensaver code leaves X 8-bit);
; keeps the sizes
sbg_advance .block
  php
  rep #$30
  .al
  .xl
  lda sbg_x                     ; (moving right: the position goes down)
  sec
  sbc sbg_dx
  ldx sbg_dx
  bmi xup
  bcs xdone
  adc sbg_wrapx                 ; below 0 (carry clear: + the width)
  bra xdone
xup:
  bcs +                         ; beyond 65535: beyond the width
  cmp sbg_wrapx
  bcc xdone
+ sbc sbg_wrapx                 ; (carry set; a width of 0 changes nothing)
xdone:
  tay
  eor sbg_x
  sty sbg_x
  sta sbg_moved
  lda sbg_y
  clc
  adc sbg_dy
  ldx sbg_dy
  bmi ydown
  bcs +
  cmp sbg_wrapy
  bcc ydone
+ sbc sbg_wrapy
  bra ydone
ydown:
  bcs ydone
  adc sbg_wrapy
ydone:
  tay
  eor sbg_y
  sty sbg_y
  ora sbg_moved
  and #$ff00
  beq +
  sta sbg_pending
+ plp
  .as
  rts
.endblock

; fill sbg_oam from the scroll position; sets sbg_ready
; called with JSL, A, X and Y 16-bit, DB = 0. Uses no direct page and neither
; the CPU multiplier nor the divider, as it can interrupt anything.
sbg_compute .block
  .al
  .xl
  lda sbg_x
  xba
  and #$00ff
  tax
  lsr                           ; (x / 32) * 2: the first block of a row
  lsr
  lsr
  lsr
  and #SBG_MAP_COLS*2-2
  sta sbg_col0
  txa
  and #31
  beq +
  eor #$ffff                    ; X of column 0, left of the screen
  inc a
+ tax
  xba                           ; (in the high byte, where it wraps around)
  and #$ff00
  sta sbg_xstart
  ldy #<>sbg_high0
  txa
  beq +
  ldy #<>sbg_high1
+ sty sbg_high
  lda sbg_y
  xba
  and #$00ff
  tax
  lsr                           ; the map row
  lsr
  lsr
  lsr
  lsr
  sta sbg_row0_m
  .rept 5
  asl
  .endrept
  sta sbg_maprow
  txa
  and #31
  eor #$ffff
  sec
  adc sbg_params                ; first line - y (low byte: first line, high: 0)
  sta sbg_row0_y
  sta sbg_line
  ldx #$0000
  lda #SBG_ROWS
  sta sbg_rows
row:
  lda sbg_line
  bmi +                         ; the first row, above the screen: wraps around
  cmp #GRAD_LINES
  bcs below
+ and #$00ff
  ora sbg_xstart
  sta sbg_word
  lda sbg_maprow
  ora sbg_col0
  tay
  lda #SBG_COLS
  sta sbg_count
col:
  lda sbg_map,y
  beq none
  sta sbg_oam+2,x
  lda sbg_word
  xba
  bra +
none:
  lda #SBG_PARKED
+ sta sbg_oam,x
  lda sbg_word
  clc
  adc #32 << 8
  sta sbg_word
  inx
  inx
  inx
  inx
  iny
  iny
  dec sbg_count
  bne col
  lda sbg_xstart                ; on a block boundary, column 8 is beyond the
  bne +                         ; right edge (X = 256 would count as on-screen)
  lda #SBG_PARKED
  sta sbg_oam-4,x
+ lda sbg_line
  clc
  adc #32
  sta sbg_line
  lda sbg_maprow
  clc
  adc #SBG_MAP_COLS*4
  cmp sbg_mapend
  bcc +
  lda #$0000                    ; after the last map row: the first one
+ sta sbg_maprow
  dec sbg_rows
  bne row
  bra done
below:
  lda #SBG_PARKED
- sta sbg_oam,x
  inx
  inx
  inx
  inx
  cpx #SBG_OAM_SIZE
  bcc -
done:
  lda #$0001
  sta sbg_ready
  rtl
.endblock

; ---------------------------------------------------------------------------
; skin selection: skin files in the file browser (context menu) and the
; configuration menu

SKIN_ACTION_PREVIEW = 1         ; skin_action: set by the menu functions and
SKIN_ACTION_USE = 2             ; carried out after the menu has closed
SKIN_FADE_SPEED = 1             ; frames per brightness step of the fades around
                                ; a skin change (skin_cmd, skin_fade_in)

; menu functions (entered with RTL, A 8-bit, DB = bank of the menu table)
skin_menu_preview:
  .as
  .xl
  lda #SKIN_ACTION_PREVIEW
  sta wram(skin_action)
  rtl

skin_menu_use:
  .as
  .xl
  lda #SKIN_ACTION_USE
  sta wram(skin_action)
  rtl

skin_menu_revert:
  .as
  .xl
  lda #$00                      ; as B
  sta wram(skin_action)
  rtl

skin_menu_choose:
  .as
  .xl
  jsr skin_chooser              ; over the menu, which stays open
  rtl

skin_menu_builtin:
  .as
  .xl
  lda #SKIN_SRC_BUILTIN
  jsr skin_set
  rtl

; change hook of "Buttons": show the new style in the status bar
mfunc_chg_button_style:
  .as
  .xl
  sta @l CFG_BUTTON_STYLE
  jsr filesel_statusbar
  rtl

; change hook of "Font of old menus": show the configured skin with the font
; in the dialog. The setting is stored when the dialog is confirmed; B calls
; the hook again with the stored value. Other skins look the same either way.
mfunc_chg_skin_old_font:
  .as
  .xl
  sta @l MCU_PARAM+9
  lda #SKIN_SRC_CONFIG
  sta @l MCU_PARAM+8
  lda #CMD_LOAD_SKIN
  jsr skin_cmd_font
  jsr reapply_skin
  lda #$01                      ; the dialog's bar again (reapply_skin set the
  .param pha                    ; normal one)
  .call set_bar_color
  .unparam set_bar_color
  rtl

; select a skin (A: SKIN_SRC_SELECTED, the file in MCU_PARAM, or
; SKIN_SRC_BUILTIN) and apply it; a file that can't be used as a skin gives
; a message, and the skin stays
skin_set:
  php
  sep #$20
  .as
  rep #$10
  .xl
  sta @l MCU_PARAM+8
  lda #CMD_SET_SKIN
  jsr skin_cmd
  jsr skin_check
  bcs +
  lda #$00                      ; a skin chosen in the menu counts even if
  sta wram(skin_skip)           ; SELECT was held at power-on
  jsr reapply_skin
+ plp
  rts

; after CMD_LOAD_SKIN or CMD_SET_SKIN with a selected file: if the file
; can't be used as a skin, say so (the MCU has loaded the configured skin
; again) and return with carry set
skin_check .block
  php
  sep #$20
  .as
  rep #$10
  .xl
  lda @l SKIN_STATUS
  beq ok
  phb
  pha
  lda #$00
  pha
  plb
  jsr skin_fade_in              ; (the skin stays as it was)
  pla
  ldx #<>text_skin_err_format
  cmp #SKIN_STATUS_ERR_READ
  bne +
  ldx #<>text_skin_err_read
+ ldy #<>space64+64             ; no help text (empty string)
  stz cheat_msg_timer           ; (no message of the cheat editor pending)
  jsr cheat_alert
  jsr filesel_statusbar
  plb
  plp
  sec
  rts
ok:
  plp
  clc
  rts
.endblock

.cerror ((`text_skin_err_read) != (`text_cheat)) || ((`text_skin_err_format) != (`text_cheat)), "cheat_alert prints from the bank of text_cheat"

; show the skin selected in the file browser (MCU_PARAM) and ask whether to
; use it; "Revert" or B go back to the skin from before. A file that can't
; be used as a skin gives a message, and the skin stays.
skin_preview .block
  php
  phb
  sep #$20
  .as
  rep #$10
  .xl
  lda #$00
  pha
  plb
  lda skin_skip                 ; restored for "Revert"
  pha
  lda #SKIN_SRC_SELECTED
  sta @l MCU_PARAM+8
  lda #CMD_LOAD_SKIN
  jsr skin_cmd
  jsr skin_check
  bcc +
  pla
  bra done
+ stz skin_skip
  jsr filesel_set_bar           ; (the closed menu had the bar)
  jsr reapply_skin
  stz skin_action               ; B: revert
  lda #$06                      ; where the context menu was
  sta window_x
  lda #$0b
  sta window_y
  phb
    lda #`menu_enttab_skin_preview
    pha
    plb
    ldx #<>menu_enttab_skin_preview
    jsr show_menu
  plb
  sep #$20
  .as
  jsr filesel_set_bar
  lda skin_action
  cmp #SKIN_ACTION_USE
  beq use
  pla
  sta skin_skip
  lda #SKIN_SRC_CONFIG
  sta @l MCU_PARAM+8
  lda #CMD_LOAD_SKIN
  jsr skin_cmd
  jsr reapply_skin
  bra done
use:
  pla
  lda #SKIN_SRC_SHOWN           ; the skin is shown already: no reload,
  sta @l MCU_PARAM+8            ; so the MCU leaves the cart bus alone
  lda #CMD_SET_SKIN
  jsl wram_mcu_cmd
done:
  plb
  plp
  rts
.endblock

; send the skin command in A (CMD_LOAD_SKIN, CMD_SET_SKIN) to the MCU and
; wait for it in WRAM with interrupts off: the MCU loads the skin by SD DMA,
; which takes over the cart memory bus, so the CPU must not read from it
; (interrupt vectors and handlers) until the MCU is done. The HDMA tables
; are in WRAM, and wram_mcu_cmd_pages keeps the sprite pages going.
; An old menu ROM gets the configured font; skin_cmd_font takes the font
; from MCU_PARAM+9 as the caller set it. The screen fades out while the MCU
; loads (wram_mcu_cmd_pages) and is black when this returns; reapply_skin
; fades it in again, or skin_check if the skin can't be used.
skin_cmd:
  php
  sep #$20
  .as
  rep #$10
  .xl
  pha
  lda @l CFG_SKIN_OLD_MENU_FONT
  sta @l MCU_PARAM+9
  pla
  bra skin_cmd_send
skin_cmd_font:
  php
  sep #$20
  .as
  rep #$10
  .xl
skin_cmd_send:
  pha
  lda #SKIN_FADE_SPEED          ; fade out: wram_mcu_cmd_pages does it while
  sta wram(fade_speed)          ; the MCU loads, the NMI the rest
  lda #$00
  sta wram(fade_count)
  sta wram(tgt_bright)
  pla
  sei
  pha
  lda #NMITIMEN & ~$80
  sta @l $004200                ; no NMI; the H/V timer sets $4211
  pla
  jsl wram_mcu_cmd_pages        ; returns at the start of VBlank
  lda #NMITIMEN
  sta @l $004200                ; VBlank NMI, H/V timer IRQ, auto joypad read
- lda wram(cur_bright)          ; the rest of the fade, if the MCU was quicker
  bne -
  plp
  rts
  .cerror SKIN_FADE_SPEED != 1, "wram_mcu_cmd_pages fades one step a frame, as SKIN_FADE_SPEED 1"

; apply the skins again after the MCU has loaded another one. The screen
; goes black for a moment: NMI and HDMA are off meanwhile (HDMA would change
; CGADD during the palette upload).
reapply_skin:
  php
  sep #$20
  .as
  rep #$10
  .xl
  jsr waitblank
  lda #$80
  sta @l $002100                ; forced blank
  lda #$00
  sta @l $004200
  sta @l $00420c
  jsr apply_skin
  jsr waitblank
  lda #HDMA_CHANNELS
  sta @l $00420c                ; HDMA, as setup_hdma
  lda #NMITIMEN
  sta @l $004200                ; VBlank NMI, H/V timer IRQ, auto joypad read
  lda wram(cur_bright)
  sta @l $002100
  jsr skin_fade_in
  plp
  rts

; start fading the screen in again after a skin change; the NMI goes on
; with it while the menu runs
skin_fade_in:
  php
  sep #$20
  .as
  lda wram(menu_brightness)
  sta wram(tgt_bright)
  plp
  rts

  .section databank
  .include "skin/default.asm"
  .send databank
