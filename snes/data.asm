.virtual $0000          ; low WRAM mirror addresses (see wram() in rom.asm)

dirptr_addr:    .word 0
dirptr_bank:    .word 0
dirstart_addr:  .word 0
dirstart_bank:  .word 0
dirend_addr:    .word 0
dirend_bank:    .word 0
dirend_idx:     .word 0
dirptr_idx:     .word 0
dirent_addr:    .word 0
dirent_bank:    .word 0
dirent_type:    .byte 0
dirend_onscreen: .byte 0
dirlog_idx:     .byte 0, 0, 0 ; long ptr
direntry_fits_idx: .byte 0, 0
;----------parameters for dma----------
dma_a_bank:     .byte 0
dma_a_addr:     .word 0
dma_b_reg:      .byte 0
dma_len:        .word 0
dma_mode:       .byte 0

;----------state information----------
isr_done:       .byte 0     ; isr done flag
bar_xl:         .byte 0     ; logical x position of select bar
bar_yl:         .byte 0     ; logical y position of select bar
bar_x:          .byte 0     ; pixel x position of select bar
bar_y:          .byte 0     ; pixel y position of select bar
bar_w:          .byte 0     ; bar width
bar_wl:         .byte 0     ; bar width
crsr_ptr:       .long 0     ; selection bar asset (CRSR payload)
bar_yoffset:    .byte 0     ; first bar line relative to the top line of the row (from crsr_ptr)
skin_skip:      .byte 0     ; skip the skin from the SD card (SELECT held at power-on)
skin_action:    .byte 0     ; set by the skin menu functions (SKIN_ACTION_*)
skin_exit:      .byte 0     ; set to leave the skin chooser (skin_chooser)
skin_dir_depth: .word 0     ; dirlog_idx in the skins folder of the skin chooser (0: not running)
filesel_state:  .byte 0     ; menu state (0=file select)
filesel_dirty:  .byte 0     ; menu dirty (e.g. after state change or when redraw is needed)
filesel_sel:    .word 0     ; selected item #
cursor_x:       .byte 0     ; current cursor position (x)
cursor_y:       .byte 0     ; current cursor position (y)
fd_addr:        .word 0     ; address of current "file descriptor"
fd_bank:        .byte 0     ; bank of current "file descriptor"
fd_fnoff:       .word 0     ; offset of filename in file descriptor
pad1mem:        .word 0
pad1trig:       .word 0
pad1delay:      .word 0
pad1repmask:    .word 0     ; buttons with auto-repeat (PAD_REPEAT_*)
window_x:       .byte 0
window_y:       .byte 0
window_w:       .byte 0
window_h:       .byte 0
window_tbank:   .byte 0
window_taddr:   .word 0
;----------dialog specific data
time_s1:        .byte 0
time_s10:       .byte 0
time_m1:        .byte 0
time_m10:       .byte 0
time_h1:        .byte 0
time_h10:       .byte 0
time_d1:        .byte 0
time_d10:       .byte 0
time_mon:       .byte 0
time_y1:        .byte 0
time_y10:       .byte 0
time_y100:      .byte 0
; time_s1..time_y100 are passed to time_init/rendertime as a single BCDTime record
.cerror time_y100 - time_s1 != BCDTime.y100, "time_* variables do not match BCDTime layout"
time_sel:       .byte 0
time_exit:      .byte 0
time_cancel:    .byte 0
time_ptr:       .byte 0
time_tmp:       .byte 0
;--
mm_tmp:         .byte 0
mm_sel:         .byte 0
;--
num_recent_games: .byte 0
recent_sel:     .byte 0
num_favorite_games: .byte 0
;----------menu layout/system constants
listdisp:       .word 0 ; number of displayable list entries

;-misc
testvar:        .word 0, 0, 0, 0
;menu system
listsel_sel:        .byte 0
listsel_step:       .byte 0
listsel_max:        .byte 0
listsel_pickbutton: .byte 0
listsel_dirty:      .byte 0
listsel_backup:     .byte 0

screen_dma_disable: .word 0

;----------sprite pages (build_obsel, irq_obsel)
obsel_next:     .word 0       ; the entry of obsel_chain irq_obsel writes next
obsel_chain:    .fill OBSEL_CHAIN_SIZE ; ObselEntry records, see build_obsel
irqcode_ram:    .fill IRQCODE_MAX ; irq_obsel runs here (irqcode, rom.asm)

;----------scrolling background (skin.asm)
sbg_on:         .word 0       ; the skin has a background
sbg_ready:      .word 0       ; sbg_oam is ready for the NMI
sbg_pending:    .word 0       ; the picture has moved: sbg_oam is out of date
sbg_x:          .word 0       ; scroll position, 8.8 fixed point
sbg_y:          .word 0
sbg_high:       .word 0       ; OAM high table of sbg_oam (sbg_high0, sbg_high1)
sbg_row0_y:     .word 0       ; line of the first sprite row of sbg_oam
sbg_row0_m:     .word 0       ; map row of the first sprite row of sbg_oam
sbg_col0:       .word 0       ; sbg_compute: offset of the first block in a row
sbg_xstart:     .word 0       ; sbg_compute: X of column 0, in the high byte
sbg_maprow:     .word 0       ; sbg_compute: offset of the map row
sbg_word:       .word 0       ; sbg_compute: X (high byte), Y (low byte)
sbg_count:      .word 0       ; sbg_compute: columns left
sbg_rows:       .word 0       ; sbg_compute: rows left
sbg_line:       .word 0       ; sbg_compute: line of the row
sbg_chainline:  .word 0       ; sbg_upload: line of the row
sbg_cur:        .word 0       ; sbg_upload: OBSEL value of the last chain entry
sbg_moved:      .word 0       ; sbg_advance: bits changed in the position
sbg_wrapx:      .word 0       ; size of the picture, 8.8 fixed point (0: 256
sbg_wrapy:      .word 0       ; pixels); the position wraps around there
sbg_mrows:      .word 0       ; map rows of the picture
sbg_mapend:     .word 0       ; offset in sbg_map after the last map row
sbg_params:                   ; from the chunk (SBG_PARAMS_SIZE bytes)
sbg_top:        .byte 0       ; first line
                .byte 0
sbg_dx:         .word 0       ; speed, 8.8 fixed point
sbg_dy:         .word 0
sbg_pages:      .fill SBG_MAP_ROWS ; sprite page per map row
sbg_map:        .fill SBG_MAP_SIZE * 2 ; rows of OAM tile and attribute words, repeated (scrl)
sbg_oam:        .fill SBG_OAM_SIZE ; OAM entries SBG_FIRST...

;----------hdma tables in WRAM (must be stable when cartridge is cut off)
hdma_grad:      .fill HDMA_GRAD_SIZE  ; background gradient (channel 1), see build_grad
hdma_mode:      .byte 0, 0, 0, 0, 0
hdma_bg1scroll:
  .byte 0
  .byte 0, 0, 0, 0
  .byte 0
  .byte 0, 0, 0, 0
  .byte 0
  .byte 0, 0, 0, 0
  .byte 0
  .byte 0, 0, 0, 0
  .byte 0
hdma_bg2scroll:
  .byte 0
  .byte 0, 0
  .byte 0
  .byte 0, 0
  .byte 0
  .byte 0, 0
  .byte 0
  .byte 0, 0
  .byte 0
hdma_objmask:   .fill 7               ; sprites from a line on (channel 2), see sbg_start
hdma_bar1:      .fill HDMA_BAR_SIZE   ; selection bar (channel 5), see set_bar_color
hdma_bar2:      .fill HDMA_BAR_SIZE   ; selection bar (channel 6)

hdma_window:
  .byte 0
  .byte 0, 0
  .byte 0
  .byte 0, 0
  .byte 0
  .byte 0, 0
  .byte 0
  .byte 0, 0
  .byte 0
  .byte 0, 0
  .byte 0
  .byte 0, 0
  .byte 0
  .byte 0, 0
  .byte 0
  .byte 0, 0
  .byte 0
; dirlog format:
; dirstart_addr  2
; dirstart_bank  1
; dirptr_addr  2
; dirptr_bank  1
; menu_sel  2
; total    8 bytes
dirlog:
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0

direntry_fits:
  .byte 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .byte 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
direntry_xscroll_state:
  .word 0
direntry_xscroll:
  .word 0
direntry_xscroll_wait:
  .word 0
skin_saved_cwd: .fill 256   ; the file browser's directory while the skin chooser runs
current_dir:
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  .word 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
infloop:        .byte 0, 0 ; to be filled w/ 80 FE
tgt_bright:     .byte 0
cur_bright:     .byte 0
menu_brightness: .byte 0
;-- pad
pad_b:          .byte 0
pad_y:          .byte 0
pad_select:     .byte 0
pad_start:      .byte 0
pad_up:         .byte 0
pad_down:       .byte 0
pad_left:       .byte 0
pad_right:      .byte 0
pad_a:          .byte 0
pad_x:          .byte 0
pad_l:          .byte 0
pad_r:          .byte 0
pad_repeat:     .word 0     ; 1: the presses come from the auto-repeat

;------------------------
window_stack_head: .word 0
dbg_ptr:        .word 0
fade_speed:     .byte 0
fade_count:     .byte 0
idle_count:     .word 0
;----------cheat editor (cheat.asm; its windows keep their state in their frames)
cheat_msg_timer: .byte 0      ; frames until a status bar message goes away
; interface to the functions of its options menus (menudata.asm)
cheat_action:   .byte 0       ; CHEAT_ACT_* chosen in an options menu
cheat_nosel:    .byte 0       ; 1: the menu is not for a selected cheat/code
_END:           .byte 0
.cerror * > $2000, format("WRAM variables end at $%04x: they must fit the low WRAM mirror ($0000-$1fff)", *)
.endvirtual
