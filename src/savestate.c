#include "config.h"
#include "fileops.h"
#include "uart.h"
#include "memory.h"
#include "fpga_spi.h"
#include "snes.h"
#include "savestate.h"
#include "yaml.h"
#include "cfg.h"
#include "cheat.h"
#include "fpga.h"
#include "timer.h"

#include <string.h>
#include <stdlib.h>

extern cfg_t CFG;
extern snes_romprops_t romprops;

static uint8_t ss_active;
static uint8_t ss_req_sent;
static tick_t ss_req_ticks;

/* The savestate stubs write SS_CTRL with the hook unlocked (cheat.v acts on
   the write only then), so the value also lands in BRAM. The firmware keeps
   a mark in that byte which no stub value matches. */
#define SS_CTRL_MARK        0x80
static volatile uint8_t ss_hint;

void savestate_program() {
  ss_active = 0;
  if(romprops.fpga_conf != NULL
     && romprops.fpga_conf != FPGA_BASE
     /* && romprops.fpga_conf != FPGA_DSP */) {
    savestate_enable_handler(0);
    return;
  }

/*
 * savestate code is run from bank C0 directly
 * 2C00 "EXE" hook is now left alone so it doesn't clash with USB hook features
 */

  savestate_enable_handler(CFG.enable_ingame_savestate);
  if(CFG.enable_ingame_savestate) {
    sram_writeshort(0x0000, SS_REQ_ADDR);
    sram_writebyte(0, SS_OP_ADDR);
    sram_writebyte(CFG.loadstate_delay, SS_DELAY_ADDR);
    sram_writebyte(CFG.enable_savestate_slots, SS_SLOTS_ADDR);
    sram_writebyte(CFG.enable_ingame_savestate, SS_CTRL_ADDR);
    savestate_set_inputs();
    savestate_set_fixes();
    load_backup_state();
    fpga_write_cheat(SS_FPGA_FLAGS, SS_FPGA_REQUEST_CLR);
    ss_req_sent = 0;
    snescmd_writebyte(SS_CTRL_MARK, SNESCMD_SS_CTRL);
    ss_hint = 1;
    ss_active = 1;
  }
}

void savestate_set_inputs() {
  int err = 0;
  char buf[5];
  char * str;
  uint16_t input;
  uint16_t save = CFG.ingame_buttons_savestate;
  uint16_t load = CFG.ingame_buttons_loadstate;
  /* the D-pad picks the slot */
  uint16_t slot = CFG.ingame_buttons_changestate & ~SS_DPAD;
  snprintf(buf, 5, "%04X", romprops.header.chk);

  yaml_file_open(SS_INPUTFILE, FA_READ);
  if(file_res) {
    err = file_res;
  }
  if(!err) {
    yaml_token_t tok;
    if(yaml_get_itemvalue(buf, &tok)) {
      str = strtok(tok.stringvalue, ";, \t");
      input = str ? cfg_buttons_string2bits(str) : 0;
      if(input > 0) save = input;
      str = strtok(NULL, ";, \t");
      input = str ? cfg_buttons_string2bits(str) : 0;
      if(input > 0) load = input;
    }
  }
  yaml_file_close();

  sram_writeshort(save, SS_SAVE_INPUT_ADDR);
  sram_writeshort(load, SS_LOAD_INPUT_ADDR);
  sram_writeshort(slot, SS_SLOTS_INPUT_ADDR);
  fpga_write_cheat(SS_FPGA_HOTKEYS, ((uint32_t)load << 16) | save);
  fpga_write_cheat(SS_FPGA_HOTKEYS2, CFG.enable_savestate_slots ? slot : 0);
}

/* convert a YAML record into binary fix data for the savestate handler.
   XXX Also patches the ROM directly when ROM patch directive found
*/
int savestate_parse_yaml_fix(ssfix_record_t *fix, yaml_token_t *tok) {
  fix->operator = SS_OP_NONE;
  fix->operand = 0;
  uint32_t dst;
  char *pos;

  //dst address
  pos = tok->stringvalue;
  fix->dst = strtol(pos, &pos, 16);

  //src offset
  if(*pos != ',') {
    /* invalid record */
    return 0;
  }
  pos++; /* skip comma */
  fix->src = strtol(pos, &pos, 16);

  //operation
  if(*pos && *pos != ';' && *pos != ' ') {
    switch(*pos) {
      case '^': // EOR
        fix->operator = SS_OP_EOR;
        break;
      case '&': // AND
        fix->operator = SS_OP_AND;
        break;
      case '|': // OR
        fix->operator = SS_OP_OR;
        break;
      default:
        /* invalid record */
        return 0;
    }
    //operand
    pos++;
    fix->operand = strtol(pos, &pos, 16);
  }

  //rompatch
  while(*pos == ' ') pos++;
  if(*pos == ';') {
    pos++;
    dst = strtol(pos, &pos, 16);
    if(*pos == ',') {
      pos++;
      uint8_t byte = strtol(pos, &pos, 16);
      if(dst > 0){
        sram_writebyte(byte, dst);
      }
    }
  }
  return 1;
}

/*
  convert savestate fix record into executable code and deploy at addr.
  Returns: number of bytes written
*/
int savestate_write_fix_code(ssfix_record_t *fix, uint32_t addr) {
  int count = 0;
  uint8_t fixcode[10];
  memset(fixcode, 0, sizeof(fixcode));
  if(fix->src >= 0x2140 && fix->src <= 0x2143){
    fixcode[count++] = ASM_LDA_ABSLONG;
    fixcode[count++] = (fix->src >> 0) & 0xff;
    fixcode[count++] = (fix->src >> 8) & 0xff;
    fixcode[count++] = 0;
  } else {
    fixcode[count++] = ASM_LDA_IMM;
    fixcode[count++] = fix->src & 0xff;
  }
  if(fix->operator) {
    fixcode[count++] = fix->operator;
    fixcode[count++] = fix->operand;
  }
  fixcode[count++] = ASM_STA_ABSLONG;
  fixcode[count++] = (fix->dst >>  0) & 0xff;
  fixcode[count++] = (fix->dst >>  8) & 0xff;
  fixcode[count++] = (fix->dst >> 16) & 0xff;

  sram_writeblock(fixcode, addr, count);
  return count;
}

/*
  convert literal savestate code string str into binary and deploy at addr
  Returns: number of bytes written
*/
int savestate_write_fix_literal(char *str, uint32_t addr) {
  int count = 0;
  uint8_t fixcode[64];
  char c, d;
  while((c = *str++) && (count < sizeof(fixcode))) {
    /* skip prefix */
    if(c == '@') continue;
    /* stop on incomplete hex tuple */
    if (!(d = *str++)) break;
    c = (c & 0x40) ? (c & 0x7) + 9 : c & 0xf;
    d = (d & 0x40) ? (d & 0x7) + 9 : d & 0xf;
    fixcode[count++] = (c << 4) | d;
  }
  sram_writeblock(fixcode, addr, count);
  return count;
}

void savestate_set_fixes() {
  int err = 0;
  char chksum[5];
  uint32_t addr = SS_FIXES_ADDR;
  yaml_token_t tok;
  tok.type = YAML_KEY;
  snprintf(chksum, 5, "%04X", romprops.header.chk);
  yaml_file_open(SS_FIXESFILE, FA_READ);
  if(file_res) {
    err = file_res;
  }
  if(!err) {
    while(yaml_get_value(chksum, &tok, YAML_SCOPE_GLOBAL)) {
      ssfix_record_t fix;
      if(tok.type == YAML_LIST_START) {
        while(yaml_get_next(&tok)) {
          if(tok.type == YAML_LIST_END) break;
          if(tok.stringvalue[0] == '@') {
            /* code literal */
            // printf("Fix record (list/literal): %s\n", tok.stringvalue);
            addr += savestate_write_fix_literal(tok.stringvalue, addr);
          } else {
            if(savestate_parse_yaml_fix(&fix, &tok)) {
              // printf("Fix record (list/std): tgt=%06lx src=%04x operator=%02x operand=%02x\n", fix.dst, fix.src, fix.operator, fix.operand);
              addr += savestate_write_fix_code(&fix, addr);
            }
          }
        }
      } else {
        if(tok.stringvalue[0] == '@') {
          /* code literal */
          // printf("Fix record (single/literal): %s\n", tok.stringvalue);
          addr += savestate_write_fix_literal(tok.stringvalue, addr);
        } else {
          if(savestate_parse_yaml_fix(&fix, &tok)) {
            // printf("Fix record (single/std): tgt=%06lx src=%04x operator=%02x operand=%02x\n", fix.dst, fix.src, fix.operator, fix.operand);
            addr += savestate_write_fix_code(&fix, addr);
          }
        }
      }

    }
  }
  sram_writebyte(ASM_RTL, addr);
  yaml_file_close();
}

void savestate_enable_handler(int enable) {
  uint16_t flags;
  printf("savestate_enable_handler->%d\n", enable);
  flags = (enable ? 0x0040 : 0x4000);
  fpga_write_cheat(SS_FPGA_FLAGS, flags);
}

/* Called on every game loop iteration. Returns the handler's request
   (SNES_CMD_SAVESTATE/LOADSTATE) or 0.
   USB tools request a save or load by writing $FE1000/$FE1001. The handler
   only runs on an FPGA trigger, so the request is passed on, and again every
   250 ms in case the FPGA missed it; the handler clears the bytes. */
uint8_t savestate_poll() {
  uint8_t op;
  if(!ss_active) {
    return 0;
  }
  if(sram_readshort(SS_REQ_ADDR)) {
    if(!ss_req_sent || getticks() > ss_req_ticks + MS_TO_TICKS(250)) {
      fpga_write_cheat(SS_FPGA_FLAGS, SS_FPGA_REQUEST);
      ss_req_sent = 1;
      ss_req_ticks = getticks();
    }
  } else {
    ss_req_sent = 0;
  }
  op = sram_readbyte(SS_OP_ADDR);
  if(op == SNES_CMD_SAVESTATE || op == SNES_CMD_LOADSTATE) {
    return op;
  }
  return 0;
}

/* savestate_poll() for msu1_loop(), which can't afford its PSRAM reads on
   every pass: on Mk.III the MCU gets no PSRAM slot while the SNES runs a loop
   in ROM, so a read can wait up to a frame. That is longer than the audio
   buffer lasts, and the MSU-1 data and audio pages weren't refilled in time.
   Read the flags only after a hint: the handler ran (SS_CTRL in BRAM lost the
   mark) or USB wrote the request bytes. While a USB request is pending, read
   them every 250 ms as savestate_poll() resends it. */
uint8_t savestate_poll_msu1() {
  if(!ss_active) {
    return 0;
  }
  if(snescmd_readbyte(SNESCMD_SS_CTRL) != SS_CTRL_MARK) {
    snescmd_writebyte(SS_CTRL_MARK, SNESCMD_SS_CTRL);
    ss_hint = 1;
  }
  if(!ss_hint && (!ss_req_sent || getticks() <= ss_req_ticks + MS_TO_TICKS(250))) {
    return 0;
  }
  ss_hint = 0;
  return savestate_poll();
}

/* USB wrote SNES memory: a hint for savestate_poll_msu1() if it covered the
   request bytes */
void savestate_usb_write(uint32_t addr, uint32_t len) {
  if(addr < SS_REQ_ADDR + 2 && addr + len > SS_REQ_ADDR) {
    ss_hint = 1;
  }
}

void load_backup_state() {
  uint8_t slot = CFG.enable_savestate_slots ? sram_readbyte(SS_SLOTS_ADDR) : 1;
  slot &= 0x7F;
  char line[256] = SS_BASEDIR;
  char extend[10];
  check_or_create_folder(SS_BASEDIR);
  cfg_get_listed_game(LAST_FILE, file_lfn, 0);
  snprintf(extend, sizeof(extend), "%02d.state", slot);
  append_file_basename(line, (char*)file_lfn, extend, sizeof(line));

  /* without a complete state file the buffer holds something else (the
     menu's skin, an older state), so the handler must not load it */
  uint8_t valid = load_sram((uint8_t*) line, SS_BUF_ADDR) == SS_STATE_SIZE;
  if(!valid) {
    printf("load_backup_state: no state in slot %d\n", slot);
  }
  sram_writebyte(valid, SS_VALID_ADDR);
  file_res = FR_OK;
  // request done, clear the busy bit in the slot
  sram_writebyte(0, SS_OP_ADDR);
  sram_writebyte(slot, SS_SLOTS_ADDR);
}

void save_backup_state() {
  uint8_t slot = CFG.enable_savestate_slots ? sram_readbyte(SS_SLOTS_ADDR) : 1;
  slot &= 0x7F;
  char line[256] = SS_BASEDIR;
  char extend[10];
  check_or_create_folder(SS_BASEDIR);
  cfg_get_listed_game(LAST_FILE, file_lfn, 0);
  snprintf(extend, sizeof(extend), "%02d.state", slot);
  append_file_basename(line, (char*)file_lfn, extend, sizeof(line));

  /* prevents reading corrupted save state */
  f_unlink((TCHAR*) line);
  save_sram((uint8_t*) line, SS_STATE_SIZE, SS_BUF_ADDR);
  // request done, clear the busy bit in the slot
  sram_writebyte(0, SS_OP_ADDR);
  sram_writebyte(slot, SS_SLOTS_ADDR);
}