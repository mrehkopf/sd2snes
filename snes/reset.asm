; NMI - called on VBlank
NMI_ROUTINE:
  sep #$20
  .as
  rep #$10
  .xl
  lda #$00
  pha
  plb
  lda sbg_ready
  beq +
  stz sbg_ready
  jsr sbg_upload
+ lda screen_dma_disable
  beq do_screen_dma
  jmp skip_screen_dma
do_screen_dma:
  ldx #BG1_TILE_BASE+32*7 ; BG1 rows 7-31 (rows 0-6: logo)
  stx $2116
  .DMA7 #$01, #25*64, #`BG1_TILE_BUF, #<>BG1_TILE_BUF+64*7, #$18

  ldx #BG2_TILE_BASE    ; BG2 rows 0-31
  stx $2116
  .DMA7 #$01, #32*64, #`BG2_TILE_BUF, #<>BG2_TILE_BUF, #$18
skip_screen_dma:
  lda bar_yl
  dec a
  asl
  asl
  asl
  sta bar_y     ; physical pos = logical pos * 8 - 8
  cmp #224
  bne +
  lda #1
+
  sta bar_y
; lines above the bar: bar_y + 1 (the top line of the row) + bar_yoffset,
; as A + 1 or as 112 + (A - 111)
  clc
  adc bar_yoffset
  cmp #113
  bcs lower_half
  sta hdma_bar1
  sta hdma_bar2
  lda #$01
  sta hdma_bar1+3
  sta hdma_bar2+3
  bra math_cont
lower_half:
  sbc #111
  bpl +         ; at most 127 lines per entry (the bar is off-screen then)
  lda #127
+ sta hdma_bar1+3
  sta hdma_bar2+3
  lda #112
  sta hdma_bar1
  sta hdma_bar2
math_cont:
  lda bar_xl    ; get logical cursor X pos
  asl
  dec a
  asl
  sta bar_x     ; physical pos = logical pos * 4 - 2
  sta $2126     ; window 1 left
  lda bar_wl    ; get logical cursor width
  asl
  asl           ; pixel width = logical width * 4 + 1
  inc a
  sta bar_w     ; = physical width
  clc
  adc bar_x     ; + X start coord
  sta $2127     ; window 1 right

; screensaver: idle_count counts the frames without input up to IDLE_THRES,
; where the screen dims and the count stays until a button is pressed. Only
; then does a button bring the brightness back; other fades (around a skin
; change, for instance) are left alone.
  lda @l CFG_ENABLE_SCREENSAVER
  beq screensaver_out
  rep #$20
  .al
  sep #$10
  .xs
  lda pad1mem
  and #$fff0
  beq nobuttonspressed
buttonspressed:
  lda idle_count
  cmp #IDLE_THRES
  bne +
  lda menu_brightness ; restore normal brightness
  tax
  stx tgt_bright
  ldx #$01
  stx fade_speed
  stx fade_count
+ stz idle_count
nobuttonspressed:
  lda idle_count
  cmp #IDLE_THRES
  beq screensaver_out ; dimmed already
  inc a
  sta idle_count
  cmp #IDLE_THRES
  sep #$20
  .as
  bne screensaver_out
; no input for a long time
  ldx #DIM_BRIGHTNESS
  stx tgt_bright
  ldx #$10
  stx fade_speed
  stz fade_count
screensaver_out:
  sep #$20
  .as
  lda fade_count
  cmp fade_speed
  bne +
  stz fade_count
  lda cur_bright
  cmp tgt_bright
  beq +
  bpl bright_down
bright_up:
  inc a
  sta cur_bright
  sta $2100
  bra +
bright_down:
  dec a
  sta cur_bright
  sta $2100
+ lda sbg_on
  beq +
  jsr sbg_advance
+ lda #$01
  sta isr_done
  inc fade_count
  rtl
