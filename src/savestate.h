#ifndef SAVESTATE_H
#define SAVESTATE_H


#include CONFIG_MCU_H
#include "snes.h"

#define SS_BASEDIR          ("/sd2snes/states/")
#define SS_INPUTFILE        ("/sd2snes/savestate_inputs.yml")
#define SS_FIXESFILE        ("/sd2snes/savestate_fixes.yml")
// #define SS_CODE_ADDR        0xFC0000L
#define SS_REQ_ADDR         0xFE1000L
#define SS_SAVE_INPUT_ADDR  0xFE1002L
#define SS_LOAD_INPUT_ADDR  0xFE1004L
#define SS_OP_ADDR          0xFE100CL /* request from the handler: SNES_CMD_SAVESTATE/LOADSTATE */
#define SS_VALID_ADDR       0xFE100DL /* non-zero: the buffer holds a state; the handler loads only then */
#define SS_DELAY_ADDR       0xFE100EL
#define SS_SLOTS_ADDR       0xFE100FL
#define SS_SLOTS_INPUT_ADDR 0xFE1010L
#define SS_CTRL_ADDR        0xFE1012L
#define SS_FIXES_ADDR       0xFE1014L
#define SS_BUF_ADDR         0xF00000L /* state buffer = body of the state file */
#define SS_STATE_SIZE       0x50000L

/* the FPGA sends the in-game hook to the handler only on a trigger (cheat.v):
   cheat word 7 bit 7 sets it, bit 15 clears it; words 8 and 9 hold the
   hotkeys (0 = off) */
#define SS_FPGA_FLAGS       7
#define SS_FPGA_REQUEST     0x0080
#define SS_FPGA_REQUEST_CLR 0x8000
#define SS_FPGA_HOTKEYS     8    /* load << 16 | save */
#define SS_FPGA_HOTKEYS2    9    /* menu << 16 | slot (without the D-pad) */
#define SS_DPAD             0x0F00

typedef enum {
  SS_OP_NONE = 0,
  SS_OP_OR   = ASM_ORA_IMM,
  SS_OP_AND  = ASM_AND_IMM,
  SS_OP_EOR  = ASM_EOR_IMM
} ss_op;

typedef struct __attribute__ ((__packed__)) _ssfix_record {
  uint32_t dst;
  uint16_t src;
  ss_op    operator;
  uint8_t  operand;
/* ROM patches are applied immediately
  uint16_t rom_patch_addr;
  uint8_t  rom_patch_bank;
  uint8_t  rom_patch_value;*/
} ssfix_record_t;

void savestate_program(void);
void savestate_set_inputs(void);
void savestate_set_fixes(void);
void savestate_enable_handler(int enable);
uint8_t savestate_poll(void);
uint8_t savestate_poll_msu1(void);
void savestate_usb_write(uint32_t addr, uint32_t len);
void load_backup_state(void);
void save_backup_state(void);

#endif
