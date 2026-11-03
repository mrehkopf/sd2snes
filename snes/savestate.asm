; In-game savestate handler.
; Based on the practice ROM savestate code by acmlm, total and Myria, as
; adapted for sd2snes by RedGuy, FURiOUS and ikari_01.
;
; The FPGA sends the in-game hook (nmihook.asm) here only after a savestate
; hotkey fired or the MCU raised a request (cheat.v). ss_entry has frozen the
; context shadow, blanked the screen, switched HDMA off and mapped the C0-FF
; overlay, so this code runs from the menu ROM and reaches the shadow, the
; state buffer and the handler variables. It leaves through ss_exit, which
; undoes that. NMI stays off ($4200) and I stays set while it runs, so nothing
; nests.
;
; The blank lasts until the handler exits and is the player's sign that a save
; or load happened: it costs no time, as the game stands still for the copies
; anyway, and the picture would be wrong without HDMA. A refused request takes
; the quick way out, within the vblank after an NMI entry, so nothing shows.
;
; Save: the FPGA copier copies the frozen shadow and the register block to
; the state buffer; the MCU then writes the buffer to the slot file.
; Load: the copier copies the buffer to the shadow and the register block;
; the handler DMAs the shadow into the console and writes the registers.
; The body keeps the old handler's stack layout below the hook's frame (Y, X,
; A, D, DB, A, P and its rtl to nmi_exit: 15 bytes), so states move between
; firmware versions in both directions.

; unfreeze the shadow (it follows the console again; the overlay stays), then
; run the per-game fixes as the old handler did: M=1, X=16, DB=0
ss_run_fixes .macro
  rep #$20
  .al
  lda @l SS_RB_SAVED_SP
  tcs                           ; below the hook's frame: free in the state
  sep #$20
  .as
  lda #SS_CTRL_MAP
  sta @l SS_CTRL
  jsl CS_FIXES
  pea $0000
  plb
  plb
.endm

savestate_handler .block
  .as
; NMI off first: after an IRQ entry, a game NMI here would run with the
; overlay mapped. The timer IRQ stays enabled (I is set), so its flag, which
; disabling would clear, is still there for the game after a quick resume.
  lda @l SS_SHADOW_CPU          ; the game's $4200 (the shadow is frozen)
  and #$31                      ; NMI off, timer IRQ and auto-joypad read kept
  sta @l $004200
  lda @l BRAM_RETURN_VECTOR     ; vector low byte served by the FPGA
  sta @l SS_RB_ENTRY
  rep #$30
  .al
  .xl
  txa
  sta @l SS_RB_X
  tya
  sta @l SS_RB_Y
  tdc
  sta @l SS_RB_D
  tsc
  sta @l SS_RB_SP
  sep #$20
  .as
  phb
  pla
  sta @l SS_RB_DB

; snapshot: DMA registers live, PPU and CPU registers from the frozen shadow
  rep #$20
  .al
  lda #$007f
  ldx #$4300
  ldy #<>SS_RB_DMA
  mvn #$00, #`SS_RB_DMA
  lda #$007f
  ldx #<>SS_SHADOW_PPU
  ldy #<>SS_RB_PPU
  mvn #`SS_SHADOW_PPU, #`SS_RB_PPU
  lda #$000f
  ldx #<>SS_SHADOW_CPU
  ldy #<>SS_RB_CPU
  mvn #`SS_SHADOW_CPU, #`SS_RB_CPU
  pea $0000
  plb
  plb                           ; DB = 0 for the I/O registers

; nothing while the MCU still reads or writes the buffer
  sep #$20
  .as
  lda @l CS_SLOT
  .jmi quick

; what to do: a request from USB tools, else the hotkey that fired
  rep #$20
  .al
  lda @l CS_SAVE_REQ            ; both request bytes
  beq pad
  tax
  lda #$0000
  sta @l CS_SAVE_REQ
  txa
  and #$00ff
  bne save
  sep #$20
  .as
  lda #$01                      ; the tool may have put a state into the buffer
  sta @l CS_BUF_VALID
  bra load
pad:
  .al
  lda @l NMI_PAD
  .jeq quick
  cmp @l CS_SAVE_INPUT
  beq save
  cmp @l CS_LOAD_INPUT
  beq load
  tax
  and #$f0ff                    ; slot hotkey: without the D-pad
  cmp @l CS_SLOT_INPUT
  .jne quick
  sep #$20
  .as
  lda @l CFG_ENABLE_SAVESTATE_SLOTS
  .jeq quick
  rep #$20
  .al
  txa
  xba                           ; D-pad bits in the low byte
  sep #$20
  .as
  and #$0f
  ldx #$0004
- cmp @l slot_dirs-1,x
  beq +
  dex
  bne -
  jmp quick                     ; no direction or more than one
+ txa                           ; slot 1-4
  ora #$80                      ; the MCU loads the slot file into the buffer
  sta @l CS_SLOT
  lda #CMD_LOADSTATE
  sta @l CS_MCU_OP
  jmp quick
slot_dirs:
  .byte $08, $01, $04, $02      ; up, right, down, left: slots 1-4

save:
  ldy #$0000
  bra +
load:
  ldy #$0002
+ rep #$20
  .al
  lda @l $00ffde                ; game header checksum
  cmp #$f8df                    ; Super Metroid:
  bne +
  lda 5,s                       ; interrupted PC (above it: A and P from the hook, P)
  cmp #$8059                    ; no save or load in its sound upload code
  bcc +
  cmp #$8111
  .jcc quick
+ cpy #$0000
  .jne do_load

do_save:
  lda @l SS_RB_SP
  cmp #$000f
  .jcc quick
  cmp #$2000                    ; the stack must be in the WRAM mirror
  .jcs quick
  sec
  sbc #15
  sta @l SS_RB_SAVED_SP
  sep #$20
  .as
  lda @l SS_RB_ENTRY
  sta @l SS_RB_MARK
  lda #$31                      ; "1"
  sta @l SS_RB_MARK+3
  rep #$20
  .al
  lda #$5353                    ; "SS"
  sta @l SS_RB_MARK+1
  .ss_copy SS_SHADOW, SS_BUF, SS_SHADOW_LEN
  .ss_copy SS_RB_DMA, SRAM_DMA_BANK, SS_REGS_LEN
; the old handler's stack layout below the hook's frame
  lda @l SS_RB_SAVED_SP
  tax
  lda @l SS_RB_Y
  sta @l SS_BUF+1,x
  lda @l SS_RB_X
  sta @l SS_BUF+3,x
  lda #$0000
  sta @l SS_BUF+5,x             ; A: the hook keeps the game's
  sta @l SS_BUF+10,x            ; A of the old handler
  lda @l SS_RB_D
  sta @l SS_BUF+7,x
  lda #<>(NMI_EXIT_BRAM - 1)
  sta @l SS_BUF+13,x            ; the old handler's rtl to nmi_exit
  sep #$20
  .as
  lda @l SS_RB_DB
  sta @l SS_BUF+9,x
  lda #$24                      ; P of the old handler: M=1, X=0, I=1
  sta @l SS_BUF+12,x
  lda #`(NMI_EXIT_BRAM - 1)
  sta @l SS_BUF+15,x
; the MCU writes the buffer to the slot file
  lda #$01
  sta @l CS_BUF_VALID           ; the buffer holds this state now
  lda @l CS_SLOT
  ora #$80
  sta @l CS_SLOT
  lda #CMD_SAVESTATE
  sta @l CS_MCU_OP
  jmp resume                    ; the per-game fixes are for loads only

do_load:
  sep #$20
  .as
  lda @l CS_BUF_VALID
  .jeq quick                    ; no state in the buffer (empty slot)
  rep #$20
  .al
  .ss_copy SS_BUF, SS_SHADOW, SS_SHADOW_LEN
  .ss_copy SRAM_DMA_BANK, SS_RB_DMA, SS_REGS_LEN
; the game's registers from the old handler's stack layout
  lda @l SS_RB_SAVED_SP
  tax
  lda @l SS_BUF+1,x
  sta @l SS_RB_Y
  lda @l SS_BUF+3,x
  sta @l SS_RB_X
  lda @l SS_BUF+7,x
  sta @l SS_RB_D
  txa
  clc
  adc #15
  sta @l SS_RB_SP
  sep #$20
  .as
  lda @l SS_BUF+9,x
  sta @l SS_RB_DB
; resume through the state's entry type when the body has the marker
  lda @l SS_RB_MARK+3
  cmp #$31                      ; "1"
  bne +
  rep #$20
  .al
  lda @l SS_RB_MARK+1
  cmp #$5353                    ; "SS"
  sep #$20
  .as
  bne +
  lda @l SS_RB_MARK
  sta @l SS_RB_ENTRY

; DMA channel 0: the shadow into WRAM, VRAM, CGRAM and OAM. This overwrites
; the stack; nothing on it is needed any more.
+ ldx #$8000                    ; A to B, $2180 (WRAM data)
  stx $4300
  ldx #$0000
  stx $4302
  stx $4305                     ; 64 KB
  stx $2181
  stz $2183
  lda #`SS_SHADOW
  sta $4304
  lda #$01
  sta $420b                     ; $7E0000-$7EFFFF
  stx $4302
  stx $4305
  lda #(`SS_SHADOW) + 1
  sta $4304
  lda #$01
  sta $420b                     ; $7F0000-$7FFFFF
  lda #$80
  sta $2115
  stx $2116
  stx $4305
  ldx #$1801                    ; A to B, $2118/$2119 (VRAM data)
  stx $4300
  ldx #<>SS_SHADOW_VRAM
  stx $4302
  lda #`SS_SHADOW_VRAM
  sta $4304
  lda #$01
  sta $420b
  stz $2121
  ldx #$2200                    ; A to B, $2122 (CGRAM data)
  stx $4300
  ldx #<>SS_SHADOW_CGRAM
  stx $4302
  lda #`SS_SHADOW_CGRAM
  sta $4304
  ldx #$0200
  stx $4305
  lda #$01
  sta $420b
  ldx #$0000
  stx $2102
  ldx #$0400                    ; A to B, $2104 (OAM data)
  stx $4300
  ldx #<>SS_SHADOW_OAM
  stx $4302
  lda #`SS_SHADOW_OAM
  sta $4304
  ldx #$0220
  stx $4305
  lda #$01
  sta $420b

; wait before the fixes, as the old handler did: they read the APU ports
; (e.g. Chrono Trigger's handshake byte), and the SPC needs the time to
; finish a command the game sent just before the load
  lda @l CS_DELAY
delay:
- bit $4212
  bpl -
- bit $4212
  bmi -
  dec a
  bpl delay
  .ss_run_fixes

; DMA registers $43x0-$43xA
  ldx #$0000
dma_regs:
  ldy #$000b
- lda @l SS_RB_DMA,x
  sta $4300,x
  inx
  dey
  bne -
  rep #$21
  .al
  txa
  adc #$0005                    ; next channel
  tax
  sep #$20
  .as
  cpx #$0080
  bne dma_regs
; PPU registers $2101-$2133, both bytes for the write-twice ones, except the
; OAM, VRAM and CGRAM data ports
  ldx #$0002
  ldy #$0001
ppu_regs:
  cpy #$0004
  beq +
  cpy #$0018
  beq +
  cpy #$0019
  beq +
  cpy #$0022
  beq +
  lda @l SS_RB_PPU,x
  sta $2100,y
  lda @l SS_RB_PPU+1,x
  sta $2100,y
+ inx
  inx
  iny
  cpy #$0034
  bne ppu_regs
; CPU registers $4202-$420A and $420D ($4200 in resume, $420C in ss_exit)
  ldx #$0002
- lda @l SS_RB_CPU,x
  sta $4200,x
  inx
  cpx #$000b
  bne -
  lda @l SS_RB_CPU+$0d
  sta $420d

; back to the game at the start of the next vblank (NMI entry) or at the
; next timer IRQ (IRQ entry), through the state's entry type if the game has
; that interrupt enabled. NMI comes on only after its flag was read, and the
; game gets only the interrupt it was frozen at: a timer IRQ or vblank that
; passed during the wait belongs to the frozen time.
; The flags are read twice: a read in the cycle the flag is set returns it
; but leaves it set (seen on hardware: NMI fired as soon as $4200 enabled it,
; inside the handler, and the nested hook's exit released the unlock).
resume:
  lda @l SS_RB_ENTRY
  cmp #$ee
  bne +
  lda @l SS_RB_CPU              ; IRQ entry
  bit #$30
  bne resume_irq
  bra resume_nmi
+ lda @l SS_RB_CPU              ; NMI entry
  bmi resume_nmi
  bit #$30
  bne resume_irq
resume_nmi:
  lda #$00
  sta @l SS_EXITVEC
  lda @l SS_RB_CPU
  and #$01
  sta $4200                     ; NMI and timer IRQ off
  lda $4210                     ; clear the vblank flag
- lda $4210
  bpl -                         ; wait for the start of vblank
  lda $4210                     ; the read above may have left the flag set
  lda $4211                     ; clear a timer flag set before or during the wait
  lda $4211
  lda @l SS_RB_CPU
  sta $4200                     ; the flag was read, so no NMI fires now
  bra exit
resume_irq:
  lda #$01
  sta @l SS_EXITVEC
  lda @l SS_RB_CPU
  and #$31
  sta $4200                     ; timer IRQ on, NMI stays off
  lda $4211                     ; clear a pending timer flag
  lda $4211
  wai                           ; I is set: go on at the next timer IRQ
  lda $4210                     ; clear the vblank flag; the timer flag
  lda $4210                     ; stays set for the game's handler
  lda @l SS_RB_CPU
  sta $4200
  bra exit

; nothing to do, or the MCU is busy: back to the game at once. After an NMI
; entry the game gets this vblank's NMI through the hook. After an IRQ entry
; a vblank that started meanwhile is lost: NMI was off.
quick:
  sep #$20
  .as
  lda $4210                     ; clear the vblank flag before NMI is on again
  lda $4210
  lda @l SS_RB_CPU
  sta $4200

exit:
  lda @l SS_RB_PPU              ; $2100: ends the blank from ss_entry
  sta $2100
  rep #$20
  .al
  lda @l SS_RB_SP
  tcs
  lda @l SS_RB_D
  tcd
  lda @l SS_RB_X
  tax
  lda @l SS_RB_Y
  tay
  sep #$20
  .as
  lda @l SS_RB_DB
  pha
  plb
  lda @l SS_RB_CPU+$0c          ; the game's $420C, written by ss_exit
  jml ss_exit
.endblock
