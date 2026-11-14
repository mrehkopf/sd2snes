; a table of all characters of the font, with the selection bar to move over
; its rows: to look at a font, and at the bar on text (Configuration -> Skin)

CHARSET_X   = 12                ; the window
CHARSET_Y   = 9
CHARSET_W   = 40
CHARSET_H   = 19
CHARSET_COL = CHARSET_X + 6     ; column of the characters $x0, the others on every second column
CHARSET_ROW = CHARSET_Y + 2     ; text row of the characters $00-$0F

; all characters are on BG1: only there the buttons (characters 0-15) show
; with their colors and their right half
  .cerror CHARSET_COL & 1, "the character table must start on an even column (BG1)"
; cheat_status_text prints from the bank of text_cheat
  .cerror (`text_charset_help) != `text_cheat, "text_charset_help must be in the bank of text_cheat"

  .as
  .xl
show_charset .block
; menu function (called via RTL)
  .virtual #0,d
Frame .block
  label         .fill 4         ; "$x0" in front of a row, NUL
  row           .byte ?         ; row of the table: while printing, then the one under the bar
  active        .byte ?         ; look of the bar: 0 normal, 1 active (set_bar_color)
  _             .dstruct SaveJSL
.endblock
  .endvirtual
  .enter
  phb
  sep #$20
  .as
  rep #$10
  .xl
  lda #$80
  pha
  plb
  stz bar_wl                    ; no bar while the window is drawn
  dec bar_wl
  stz bar_xl
  dec bar_xl
  stz bar_yl
  dec bar_yl
  lda #`mtext_skin_charset
  sta window_tbank
  ldx #<>mtext_skin_charset
  stx window_taddr
  lda #CHARSET_X
  sta window_x
  lda #CHARSET_Y
  sta window_y
  lda #CHARSET_W
  sta window_w
  lda #CHARSET_H
  sta window_h
  jsr push_window
  jsr draw_window
  .print_at text_charset_cols, CHARSET_COL, CHARSET_Y+1, 2, 31

; "$00" to "$F0" in front of the rows
  lda #'$'
  sta Frame.label
  lda #'0'
  sta Frame.label+2
  stz Frame.label+3
  stz Frame.row
labels:
  lda Frame.row                 ; hex digit
  ora #'0'
  cmp #'9'+1
  bcc +
  adc #'A'-'9'-2                ; (carry set)
+ sta Frame.label+1
  .param_dp Frame.label
  lda #CHARSET_X+2
  .param pha
  lda Frame.row
  clc
  adc #CHARSET_ROW
  .param pha
  lda #$02
  .param pha
  lda #3
  .param pha
  .call print_text
  .unparam print_text
  inc Frame.row
  lda Frame.row
  cmp #16
  bne labels

; the characters: print_text can't show them all (0 and 1 end a string,
; BUTTON_CODE starts a button), so their tiles are written here. A BG1 tile
; is 2 * character; the window has spaces on BG2 already.
  rep #$30
  .al
  .xl
  lda #$2000                    ; character 0, palette 0, in front
  ldx #64 * CHARSET_ROW + CHARSET_COL
tiles:
  ldy #16
- sta @l BG1_TILE_BUF,x
  inc a
  inc a
  inx
  inx
  dey
  bne -
  tay
  txa                           ; next row
  clc
  adc #64 - 2 * 16
  tax
  tya
  cmp #$2000 + 2 * 256
  bne tiles
; the buttons have their own palettes: take their tiles from button_table
  ldx #$0000
- lda @l button_table+ButtonEntry.code,x
  and #$00ff
  beq +                         ; end of the table
  lda @l button_table+ButtonEntry.tiles,x
  jsr put_button
  lda @l button_table+ButtonEntry.tiles+2,x
  jsr put_button
  txa
  clc
  adc #BUTTON_ENTRY_SIZE
  tax
  bra -
+ sep #$20
  .as
  jsr cheat_clear_statusbar
  ldx #<>text_charset_help
  ldy #$0000
  jsr cheat_status_text

  stz Frame.row
  stz Frame.active
  lda #CHARSET_X+2
  sta bar_xl
  lda #CHARSET_W-4
  sta bar_wl
loop:
  lda Frame.row
  clc
  adc #CHARSET_ROW-1            ; (the bar's line numbers are one less than the text's)
  sta bar_yl
- lda isr_done
  beq -
  stz isr_done
  jsr printtime
  jsr read_pad
  lda pad_up
  beq +
  lda Frame.row
  beq loop
  dec Frame.row
  bra loop
+ lda pad_down
  beq +
  lda Frame.row
  cmp #15
  beq loop
  inc Frame.row
  bra loop
+ lda pad_a
  beq +
  lda Frame.active              ; the other look of the bar
  eor #$01
  sta Frame.active
  .param pha
  .call set_bar_color
  .unparam set_bar_color
  bra loop
+ lda pad_b
  beq loop

  lda Frame.active
  beq +
  lda #$00
  .param pha
  .call set_bar_color
  .unparam set_bar_color
+ jsr cheat_clear_statusbar
  jsr filesel_statusbar
  jsr pop_window
  plb
  .leave
  rtl

; put the tile of a button into the table
; A: BG1 tile from button_table. As a tile is 2 * character, its character
; bits are also the offset of the character in the first row.
put_button:
  .al
  .xl
  phx
  pha
  and #$03ff
  cmp #2 * 16
  bcs +                         ; not one of the characters 0-15
  adc #64 * CHARSET_ROW + CHARSET_COL
  tax
  pla
  sta @l BG1_TILE_BUF,x
  plx
  rts
+ pla
  plx
  rts
.endblock
