/* sd2snes - SD card based universal cartridge for the SNES
Copyright (C) 2009-2010 Maximilian Rehkopf <otakon@gmx.net>
AVR firmware portion

Inspired by and based on code from sd2iec, written by Ingo Korb et al.
See sdcard.c|h, config.h.

FAT file system access based on code by ChaN, Jim Brain, Ingo Korb,
see ff.c|h.

This program is free software; you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation; version 2 of the License only.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program; if not, write to the Free Software
Foundation, Inc., 59 Temple Place, Suite 330, Boston, MA 02111-1307 USA

memory.c: RAM operations
*/


#include "config.h"
#include "uart.h"
#include "fpga.h"
#include "cfg.h"
#include "cic.h"
#include "crc.h"
#include "crc32.h"
#include "ff.h"
#include "fileops.h"
#include "spi.h"
#include "fpga_spi.h"
#include "led.h"
#include "smc.h"
#include "memory.h"
#include "snes.h"
#include "timer.h"
#include "exomem.h"
#include "diskio.h"
#include "snesboot.h"
_Static_assert(BOOTROM_EXO_WINDOW <= EXO_WINDOW, "snesboot.h is packed for a larger window than exomem.c has");
#include "msu1.h"
#include "cli.h"
#include "cheat.h"
#include "rtc.h"
#include "savestate.h"
#include "sgb.h"
#include "skinconv.h"

#include <string.h>
char* hex = "0123456789ABCDEF";

extern snes_romprops_t romprops;
extern uint32_t saveram_crc_old, saveram_crc, saveram_offset;
extern uint32_t bs_pack_crc, bs_pack_crc_old, bs_pack_offset, bs_pack_diff, bs_pack_same,
                bs_pack_didnotsave, bs_pack_save_failed;
extern uint8_t bs_pack_erase_seq;
static uint8_t rom_scan_bs_vendor(uint32_t size); /* BS slot auto-detect (defined below) */
static uint8_t bs_pack_exists(uint8_t *filename);
extern sgb_romprops_t sgb_romprops;
extern uint32_t saveram_crc_old;
extern uint8_t sram_crc_valid;
extern uint8_t sram_crc_init;
extern uint32_t sram_crc_romsize;
extern cfg_t CFG;
extern snes_status_t STS;

void sram_hexdump(uint32_t addr, uint32_t len) {
  static uint8_t buf[16];
  uint32_t ptr;
  for(ptr=0; ptr < len; ptr += 16) {
    sram_readblock((void*)buf, ptr+addr, 16);
    uart_trace(buf-ptr-addr, ptr+addr, 16);
  }
}

void sram_writebyte(uint8_t val, uint32_t addr) {
  set_mcu_addr(addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x98); /* WRITE */
  FPGA_TX_BYTE(val);
  FPGA_WAIT_RDY();
  FPGA_DESELECT();
}

uint8_t sram_readbyte(uint32_t addr) {
  set_mcu_addr(addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x88); /* READ */
  FPGA_WAIT_RDY();
  uint8_t val = FPGA_RX_BYTE();
  FPGA_DESELECT();
  return val;
}

void sram_writeshort(uint16_t val, uint32_t addr) {
  set_mcu_addr(addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x98); /* WRITE */
  FPGA_TX_BYTE(val&0xff);
  FPGA_WAIT_RDY();
  FPGA_TX_BYTE((val>>8)&0xff);
  FPGA_WAIT_RDY();
  FPGA_DESELECT();
}

void sram_writelong(uint32_t val, uint32_t addr) {
  set_mcu_addr(addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x98); /* WRITE */
  FPGA_TX_BYTE(val&0xff);
  FPGA_WAIT_RDY();
  FPGA_TX_BYTE((val>>8)&0xff);
  FPGA_WAIT_RDY();
  FPGA_TX_BYTE((val>>16)&0xff);
  FPGA_WAIT_RDY();
  FPGA_TX_BYTE((val>>24)&0xff);
  FPGA_WAIT_RDY();
  FPGA_DESELECT();
}

uint16_t sram_readshort(uint32_t addr) {
  set_mcu_addr(addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x88);
  FPGA_TX_SYNC();
  FPGA_WAIT_RDY_FRAME_DONE();
  uint32_t val = FPGA_RX_BYTE();
  FPGA_WAIT_RDY_FRAME_DONE();
  val |= ((uint32_t)FPGA_RX_BYTE()<<8);
  FPGA_DESELECT();
  return val;
}

uint32_t sram_readlong(uint32_t addr) {
  set_mcu_addr(addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x88);
  FPGA_TX_SYNC();
  FPGA_WAIT_RDY_FRAME_DONE();
  uint32_t val = FPGA_RX_BYTE();
  FPGA_WAIT_RDY_FRAME_DONE();
  val |= ((uint32_t)FPGA_RX_BYTE()<<8);
  FPGA_WAIT_RDY_FRAME_DONE();
  val |= ((uint32_t)FPGA_RX_BYTE()<<16);
  FPGA_WAIT_RDY_FRAME_DONE();
  val |= ((uint32_t)FPGA_RX_BYTE()<<24);
  FPGA_DESELECT();
  return val;
}

void sram_readlongblock(uint32_t* buf, uint32_t addr, uint16_t count) {
  set_mcu_addr(addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x88);
  FPGA_TX_SYNC();
  uint16_t i=0;
  while(i<count) {
    FPGA_WAIT_RDY_FRAME_DONE();
    uint32_t val = (uint32_t)FPGA_RX_BYTE()<<24;
    FPGA_WAIT_RDY_FRAME_DONE();
    val |= ((uint32_t)FPGA_RX_BYTE()<<16);
    FPGA_WAIT_RDY_FRAME_DONE();
    val |= ((uint32_t)FPGA_RX_BYTE()<<8);
    FPGA_WAIT_RDY_FRAME_DONE();
    val |= FPGA_RX_BYTE();
    buf[i++] = val;
  }
  FPGA_DESELECT();
}

/* aligned(16): the busy-wait loops below must not straddle a 16-byte flash line
   (LPC175x flash accelerator); where they did, reads were ~67 ns/byte slower */
__attribute__((aligned(16)))
uint16_t sram_readblock(void* buf, uint32_t addr, uint16_t size) {
  uint16_t count=size;
  uint8_t* tgt = buf;
  set_mcu_addr(addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x88);   /* READ */
  FPGA_TX_SYNC();
  while(count--) {
    FPGA_WAIT_RDY_FRAME_DONE();
    *(tgt++) = FPGA_RX_BYTE();
  }
  FPGA_DESELECT();
  return size;
}

uint16_t sram_readstrn(void* buf, uint32_t addr, uint16_t size) {
  uint16_t elemcount = 0;
  uint16_t count = size;
  uint8_t* tgt = buf;
  set_mcu_addr(addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x88);   /* READ */
  FPGA_TX_SYNC();
  while(count--) {
    FPGA_WAIT_RDY_FRAME_DONE();
    if(!(*(tgt++) = FPGA_RX_BYTE())) break;
    elemcount++;
  }
  tgt--;
  if(*tgt) *tgt = 0;
  FPGA_DESELECT();
  return elemcount;
}

uint16_t sram_writestrn(void* buf, uint32_t addr, uint16_t size) {
  uint16_t elemcount = 0;
  uint16_t count = size;
  uint8_t *src = buf;
  set_mcu_addr(addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x98);   /* WRITE */
  if(*src) {
    while(count > 1) {
      FPGA_TX_BYTE(*src++);
      FPGA_WAIT_RDY();
      elemcount++;
      count--;
      if(!(*src)) break;
    }
  }
  FPGA_TX_BYTE(0);
  FPGA_WAIT_RDY();
  FPGA_DESELECT();
  return elemcount;
}

uint16_t sram_writeblock(void* buf, uint32_t addr, uint16_t size) {
  uint16_t count = size;
  uint8_t* src = buf;
  set_mcu_addr(addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x98);   /* WRITE */
  while(count--) {
    FPGA_TX_BYTE(*src++);
    FPGA_WAIT_RDY();
  }
  FPGA_DESELECT();
  return size;
}

char current_filename[258];
/* SNES master clock: NTSC consoles run at 21.477 MHz, PAL consoles at 21.281 MHz */
#define SYSCLK_MIN      (21000000)
#define SYSCLK_PAL_MAX  (21379000)
#define SYSCLK_MAX      (21700000)

/* opcode and error count for the reset hook's clock phase check on PAL consoles */
#define RESET_CHECK_BCS       (0xb0)
#define RESET_CHECK_PAL_COUNT (21)

static uint32_t snes_sysclk;  /* last plausible measurement, 0 = none yet */

/* The core measures for one second after it is configured, so read the clock
   while the running core has had that time: before it is replaced. */
static void snes_sysclk_update(void) {
  uint32_t sysclk = get_snes_sysclk();
  if(sysclk >= SYSCLK_MIN && sysclk <= SYSCLK_MAX) snes_sysclk = sysclk;
}

uint32_t load_rom(uint8_t* filename, uint32_t base_addr, uint8_t flags) {
  UINT bytes_read;
  DWORD filesize;
  UINT count=0;
  uint8_t is_menu = (filename == (uint8_t*)MENU_FILENAME);
  tick_t ticksstart, ticks_total=0;
  ticksstart=getticks();

  // copy the full name and path
  strncpy(current_filename, (char *)filename, sizeof(current_filename)-1);

  printf("%s\n", filename);
  file_open(filename, FA_READ);
  if(file_res) {
    uart_putc('?');
    uart_putc(0x30+file_res);
    return 0;
  }
  filesize = file_handle.fsize; // won't be correct for combo roms
  
  uint32_t file_offset = 0;
  if(flags & LOADROM_WITH_COMBO) {
    printf("Combo Header Check...");
    // seek to the proper slot.  slots are naturally aligned on 1MB boundaries.
    file_offset = 0x100000 * snescmd_readbyte(SNESCMD_MCU_CMD + 1);
    printf(" file_offset=0x%lx", file_offset);
    printf(" OK.\n");
  }

  /* SGB detect and file management */
  uint8_t *sgb_filename = filename;
  DWORD sgb_filesize = file_handle.fsize;
  sgb_id(&sgb_romprops, sgb_filename);
  if (!sgb_update_file(&filename)) return 0;

  filesize = file_handle.fsize;
  smc_id(&romprops, file_offset);
  file_close();

  if(flags & LOADROM_WITH_COMBO) {
    printf("Combo Transition...");
    uint32_t romslot = snescmd_readbyte(SNESCMD_MCU_CMD + 1);
    romprops.offset += romslot << 20;
    printf(" romslot=0x%lx", romslot);
    printf(" offset=0x%lx", romprops.offset);
    
    // force has_combo since only slot 00 has the matching carttype
    romprops.has_combo = 1;
    printf(" OK.\n");
  }

  /* SGB assign the SGB FPGA file and relocate the snes image to the 512KB RAM */
  if (!sgb_update_romprops(&romprops, sgb_filename)) return 0;

  uint16_t fpga_features_preload = romprops.fpga_features | FEAT_CMD_UNLOCK | FEAT_2100_LIMIT_NONE;
  if(is_menu) {
    printf("Setting menu features...");
    fpga_set_features(fpga_features_preload);
    printf("OK.\n");
  }
  /* TODO check prerequisites and set error code here */
  if(flags & LOADROM_WAIT_SNES) {
    printf("Setting cmd=0x55...");
    snes_set_snes_cmd(0x55);
    printf("OK.\n");
  }
  /* reconfigure FPGA if necessary */
  if(flags & LOADROM_WAIT_SNES) {
    printf("Checking if ok to reconfigure...");
    while(snes_get_mcu_cmd() != SNES_CMD_FPGA_RECONF);
    printf("OK.\n");
  }
  snes_sysclk_update();
  if(romprops.fpga_conf || (flags & LOADROM_WITH_FPGA)) {
    const uint8_t *fpga_conf = romprops.fpga_conf ? romprops.fpga_conf : FPGA_BASE;
    printf("reconfigure FPGA with %s...\n", fpga_conf);
    fpga_pgm((uint8_t*)fpga_conf);
    fpga_set_features(fpga_features_preload);
  }
  if(flags & LOADROM_WAIT_SNES) snes_set_snes_cmd(0x77);
  set_mcu_addr(base_addr + romprops.load_address);
  file_open(filename, FA_READ);
  ff_sd_offload=1;
  sd_offload_tgt=0;
  f_lseek(&file_handle, romprops.offset);
  uint32_t total_bytes_read = 0;
  for(;;) {
    ff_sd_offload=1;
    sd_offload_tgt=0;
    bytes_read = file_read();
    if (file_res || !bytes_read) break;
    if(!(count++ % 512)) {
      uart_putc('.');
    }
    total_bytes_read += bytes_read;
    // FIXME: can we do this in the general (non-combo) case?
    // FIXME: what does the condition below do that doubles romsize_bytes until it hits the file limit?  Do some games
    // misreport size?  Or is this for BSX?
    if((flags & LOADROM_WITH_COMBO) && (total_bytes_read >= romprops.romsize_bytes)) break;
  }
  uart_putc('\n');
  file_close();

  printf("rom header map: %02x; mapper id: %d\n", romprops.header.map, romprops.mapper_id);
  ticks_total=getticks()-ticksstart;
  printf("%u ticks total\n", ticks_total);
  if(romprops.mapper_id==3) {
    printf("BSX Flash cart image\n");
    printf("attempting to load BSX BIOS /sd2snes/bsxbios.bin...\n");
    load_sram_offload((uint8_t*)"/sd2snes/bsxbios.bin", 0x800000, LOADRAM_AUTOSKIP_HEADER);
    printf("attempting to load BS data file /sd2snes/bsxpage.bin...\n");
    load_sram_offload((uint8_t*)"/sd2snes/bsxpage.bin", 0x900000, 0);
    printf("Type: %02x\n", romprops.header.destcode);
    set_bsx_regs(0xf6, 0x09);
    uint16_t rombase;
    if(romprops.header.ramsize & 1) {
      rombase = romprops.load_address + 0xff00;
// set_bsx_regs(0x36, 0xc9);
    } else {
      rombase = romprops.load_address + 0x7f00;
// set_bsx_regs(0x34, 0xcb);
    }
    sram_writebyte(0x33, rombase+0xda);
    sram_writebyte(0x00, rombase+0xd4);
    sram_writebyte(0x00, rombase+0xd5);
    if(CFG.bsx_use_usertime) {
      set_fpga_time(srtctime2bcdtime(CFG.bsx_time));
    } else {
      set_fpga_time(get_bcdtime());
    }
  }
  if(romprops.has_dspx) {
    printf("DSPx game. Loading firmware image %s...\n", romprops.dsp_fw);
    load_dspx(romprops.dsp_fw, romprops.fpga_features);
    /* fallback to DSP1B firmware if DSP1.bin is not present */
    if(file_res && romprops.dsp_fw == DSPFW_DSP1) {
      load_dspx(DSPFW_DSP1B, romprops.fpga_features);
    }
    if(file_res) {
      snes_menu_errmsg(MENU_ERR_SUPPLFILE, (void*)romprops.dsp_fw);
    }
  }
  uint32_t rammask;
  uint32_t rommask;

  while(!romprops.has_combo && filesize > (romprops.romsize_bytes + romprops.offset)) {
    romprops.romsize_bytes <<= 1;
  }

  if (romprops.has_sa1 && romprops.header.carttype == 0x36 && romprops.header.ramsize) {
    // move iram into saveram for special carts with no bwram
    romprops.header.ramsize = 1;
    romprops.ramsize_bytes = 0x800;
    // override any changes to this so we capture full sram
    romprops.srambase       = 0;
    romprops.sramsize_bytes = romprops.ramsize_bytes;
    rammask = 1;
  } else if(romprops.header.ramsize == 0) {
    rammask = 0;
  } else {
    rammask = romprops.ramsize_bytes - 1;
  }
  rommask = romprops.romsize_bytes - 1;
  
  uint8_t ramslot = 0;
  if (romprops.has_combo) {
    ramslot = sram_readbyte((romprops.mapper_id == 0 || romprops.mapper_id == 2) ? 0xFFDA : 0x7FDA);
  }
  
  printf("ramsize=%x ramslot=%hx rammask=%lx\nromsize=%x rommask=%lx\n", romprops.header.ramsize, ramslot, rammask, romprops.header.romsize, rommask);

  /* SGB setup romprops and load SRAM */
  sgb_load_sram(sgb_filename);

  /* SGB update local file properties */
  if (sgb_romprops.has_sgb) {
    /* reset the filename to match the GB file */
    filename = sgb_filename;
    filesize = sgb_filesize;

    /* update SaveRAM properties */
    romprops.ramsize_bytes = (CFG.sgb_enable_state && sgb_romprops.ramsize_bytes <= 64 * 1024) ? (128 * 1024) : sgb_romprops.ramsize_bytes;
    romprops.srambase = sgb_romprops.srambase;
    romprops.sramsize_bytes = (CFG.sgb_enable_state && sgb_romprops.ramsize_bytes <= 64 * 1024) ? (128 * 1024) : sgb_romprops.sramsize_bytes;

    rammask = sgb_romprops.ramsize_bytes ? (sgb_romprops.ramsize_bytes - 1) : 0;
    rommask = sgb_romprops.romsize_bytes ? (sgb_romprops.romsize_bytes - 1) : 0;
  }

  /* SGB load GB RTC */
  sgb_gtc_load(sgb_filename);

  printf("ramsize=%x rammask=%lx\nromsize=%x rommask=%lx\n", romprops.header.ramsize, rammask, romprops.header.romsize, rommask);
  set_saveram_mask(rammask);
  // don't set these for special chips as it may break from not supporting the feature
  if (  !romprops.fpga_conf
      || romprops.fpga_conf == FPGA_BASE
      || romprops.fpga_conf == FPGA_DSP) {
      set_saveram_base(ramslot);
  }
  set_rom_mask(rommask);
  readled(0);

  printf("gsu=%x sa1=%x srambase=%lx sramsize=%lx\n", romprops.has_gsu, romprops.has_sa1, romprops.srambase, romprops.sramsize_bytes);
  if(flags & LOADROM_WITH_SRAM) {
    if(romprops.ramsize_bytes) {
      // powerslide relies on the init value to be 00.
      sram_memset(SRAM_SAVE_ADDR, romprops.ramsize_bytes, romprops.has_gsu ? 0x00 : 0xFF);
      if (romprops.sramsize_bytes) migrate_and_load_srm(filename, SRAM_SAVE_ADDR);
      /* file not found error is ok (SRM file might not exist yet) */
      if(file_res == FR_NO_FILE) file_res = 0;
      saveram_crc_old = calc_sram_crc(SRAM_SAVE_ADDR + romprops.srambase, romprops.sramsize_bytes, 0);
      saveram_crc = 0;
      saveram_offset = 0;
    } else {
      printf("No SRAM\n");
    }
  }

  /* BS Memory Pack slot, auto-detected (no title list): needs a <rom>.mpk present.
     Two families:
       - base mapper (LoROM, or HiROM <=2MB; above that its own ROM reaches $E0+, where
         the HiROM pack maps): confirm with the pack-probe ROM scan (LDA $bb:FF00/$bb:FF02).
         The window follows the mapper (LoROM $C0-$DF / HiROM $E0-$EF).  FEAT_BSLOROM here
         for a >2MB LoROM cart with a pack; standalone (no pack) boot of Derby/SN is in smc.c.
       - SA-1 slotted (e.g. SD Gundam G Next): the game validates the pack on the S-CPU and
         reads it through SuperMMC block 4 (the SA-1 core redirects MMC block>=4 to the pack
         at PSRAM 0x900000).  It writes no flash registers, so there is no pack-probe
         signature to scan -- gate on has_sa1 + a present .mpk (an explicit user action). */
  uint8_t bs_slot = 0;
  if((flags & LOADROM_WITH_SRAM) && bs_pack_exists(filename)) {
    if(!romprops.fpga_conf
       && (romprops.mapper_id == 1
           || (romprops.mapper_id == 0 && romprops.romsize_bytes <= 0x200000))
       && rom_scan_bs_vendor(romprops.romsize_bytes)) {
      if(romprops.mapper_id == 1 && romprops.romsize_bytes > 0x200000) {
        romprops.fpga_features |= FEAT_BSLOROM;
      }
      bs_slot = 1;
    } else if(romprops.has_sa1) {
      bs_slot = 1;
    }
  }
  if(bs_slot && load_bs_pack(filename)) {
    printf("BS Memory Pack present\n");
    romprops.fpga_features |= FEAT_BSSLOT;
    /* seed the autosave baseline + reset scan state per game (globals, like
       saveram_offset) so an unchanged pack is not re-written */
    bs_pack_crc_old = calc_sram_crc(BS_PACK_ADDR, BS_PACK_SIZE, 0);
    bs_pack_crc = bs_pack_offset = bs_pack_diff = bs_pack_same = 0;
    bs_pack_didnotsave = bs_pack_save_failed = 0;
    /* sync the erase seq to the FPGA's current value so a stale seq from a previous
       game doesn't trigger a spurious erase on the first poll */
    bs_pack_erase_seq = (fpga_status() >> 11) & 0x3;
    /* RTC is the Satellaview base-unit clock (base core only); the SA-1 core has no
       BS-X base regs, so don't poke the FPGA time there. */
    if(!romprops.has_sa1) {
      if(CFG.bsx_use_usertime) {
        set_fpga_time(srtctime2bcdtime(CFG.bsx_time));
      } else {
        set_fpga_time(get_bcdtime());
      }
    }
  }

  printf("check MSU...");
  if(msu1_check(filename)) {
    romprops.fpga_features |= FEAT_MSU1;
    romprops.has_msu1 = 1;
  } else {
    romprops.has_msu1 = 0;
  }
  printf("done\n");

  printf("r213fen=%d is_u16=%d filename=%s\n", cfg_is_r213f_override_enabled(), STS.is_u16, filename);
  if(cfg_is_r213f_override_enabled() && !is_menu && !STS.is_u16) {
    romprops.fpga_features |= FEAT_213F; /* e.g. for general consoles */
  }
  fpga_set_213f(romprops.region);
//  fpga_set_features(romprops.fpga_features);
  fpga_set_chipfeat(sgb_romprops.has_sgb ? sgb_romprops.fpga_sgbfeat : romprops.fpga_dspfeat);
  fpga_set_dac_boost(CFG.msu_volume_boost);
  dac_pause();
  dac_reset(0);
/* fully enable pair mode again instead of just setting the video/d4 mode
   in case previous pair mode entry was skipped / pair mode undetected so far */
  if(get_cic_state() == CIC_PAIR) {
    if(!is_menu) {
      if(CFG.vidmode_game == VIDMODE_AUTO) {
        cic_pair(romprops.region, romprops.region);
      } else {
        cic_pair(CFG.vidmode_game, romprops.region);
      }
    }
  }

  if(cfg_is_onechip_transient_fixes() && !is_menu) {
    romprops.fpga_features |= FEAT_2100;
  }
  romprops.fpga_features |= FEAT_2100_LIMIT(cfg_get_brightness_limit());

  /* enable Satellaview Base emulation only if no physical Satellaview Base unit is present */
  if(!STS.has_satellaview) {
    romprops.fpga_features |= FEAT_SATELLABASE;
  }

  if(flags & LOADROM_WAIT_SNES) {
    while(snes_get_mcu_cmd() != SNES_CMD_RESET) cli_entrycheck();
  }

  set_mapper(sgb_romprops.has_sgb ? sgb_romprops.mapper_id : romprops.mapper_id);

  if (romprops.has_combo) {
    static uint32_t combo_srambase = 0;
    static uint32_t combo_sramsize_bytes = 0;
  
    // set version number
    snescmd_writebyte(COMBO_VERSION, SNESCMD_COMBO_VERSION);
  
    if (flags & LOADROM_WITH_COMBO) {
      // restore proper bounds
      romprops.srambase = combo_srambase;
      romprops.sramsize_bytes = combo_sramsize_bytes;
    } else {
      // base ROM.
      // set base unlock features.
      snescmd_writebyte(0x1, SNESCMD_MAP);
      // record the saveram properties
      combo_srambase = romprops.srambase;
      combo_sramsize_bytes = romprops.sramsize_bytes;
    }

    // enable use of the DMA unit
    romprops.fpga_features |= FEAT_DMA1;
  }

//printf("%04lx\n", romprops.header_address + ((void*)&romprops.header.vect_irq16 - (void*)&romprops.header));
  if(flags & (LOADROM_WITH_RESET|LOADROM_WAIT_SNES)) {
    assert_reset();
    init(filename);
    deassert_reset();
  }
  // loading a new rom implies the previous crc is no longer valid
  sram_crc_valid = romprops.has_combo ? 1 : 0;
  sram_crc_init = 1;
  sram_crc_romsize = filesize - romprops.offset;

  return (uint32_t)filesize;
}

void assert_reset() {
  printf("resetting SNES\n");
  fpga_dspx_reset(1);
  snes_reset(1);
  if(STS.is_u16 && (STS.u16_cfg & 0x01)) {
    delay_ms(60*SNES_RESET_PULSELEN_MS);
  } else {
    delay_ms(SNES_RESET_PULSELEN_MS);
  }
}

void init(uint8_t *filename) {
  snescmd_prepare_nmihook();
  if (CFG.reset_patch) {
    snescmd_writebyte(0, SNESCMD_RESET_HOOK+1);
    printf("SNES master clock: %lu Hz\n", snes_sysclk);
    if(snes_sysclk && snes_sysclk <= SYSCLK_PAL_MAX) {
      snescmd_writebyte(RESET_CHECK_PAL_COUNT, SNESCMD_RESET_CHECK+1);
      snescmd_writebyte(RESET_CHECK_BCS, SNESCMD_RESET_CHECK+2);
    }
  }
  cheat_yaml_load(filename);
// XXX    cheat_yaml_save(filename);
  cheat_program();
  savestate_program();
  fpga_set_features(romprops.fpga_features);
  fpga_reset_srtc_state();
  snes_set_mcu_cmd(0);
  // init save state region - VRAM, APURAM, CGRAM, OAM only
  sram_memset(0xF70000, 0x30000, 0);
}

void deassert_reset() {
  snes_reset(0);
  fpga_dspx_reset(0);
  // handle reset loop from hook
  snes_reset_loop();
}

uint32_t load_spc(uint8_t* filename, uint32_t spc_data_addr, uint32_t spc_header_addr) {
  DWORD filesize;
  UINT bytes_read;
  uint8_t data;
  UINT j;

  printf("%s\n", filename);

  file_open(filename, FA_READ); /* Open SPC file */
  if(file_res) return 0;
  filesize = file_handle.fsize;
  if (filesize < 65920) { /* At this point, we care about filesize only */
    file_close(); /* since SNES decides if it is an SPC file */
    sram_writebyte(0, spc_header_addr); /* If file is too small, destroy previous SPC header */
    return 0;
  }

  set_mcu_addr(spc_data_addr);
  f_lseek(&file_handle, 0x100L); /* Load 64K data segment */

  for(;;) {
    bytes_read = file_read();
    if (file_res || !bytes_read) break;
    FPGA_SELECT();
    FPGA_TX_BYTE(0x98);
    for(j=0; j<bytes_read; j++) {
      FPGA_TX_BYTE(file_buf[j]);
      FPGA_WAIT_RDY();
    }
    FPGA_DESELECT();
  }

  file_close();
  file_open(filename, FA_READ); /* Reopen SPC file to reset file_getc state*/

  set_mcu_addr(spc_header_addr);
  f_lseek(&file_handle, 0x0L); /* Load 256 bytes header */

  FPGA_SELECT();
  FPGA_TX_BYTE(0x98);
  for (j = 0; j < 256; j++) {
    data = file_getc();
    FPGA_TX_BYTE(data);
    FPGA_WAIT_RDY();
  }
  FPGA_DESELECT();

  file_close();
  file_open(filename, FA_READ); /* Reopen SPC file to reset file_getc state*/

  set_mcu_addr(spc_header_addr+0x100);
  f_lseek(&file_handle, 0x10100L); /* Load 128 DSP registers */

  FPGA_SELECT();
  FPGA_TX_BYTE(0x98);
  for (j = 0; j < 128; j++) {
    data = file_getc();
    FPGA_TX_BYTE(data);
    FPGA_WAIT_RDY();
  }
  FPGA_DESELECT();
  file_close(); /* Done ! */

  /* clear echo buffer to avoid artifacts */
  uint8_t esa = sram_readbyte(spc_header_addr+0x100+0x6d);
  uint8_t edl = sram_readbyte(spc_header_addr+0x100+0x7d);
  uint8_t flg = sram_readbyte(spc_header_addr+0x100+0x6c);
  if(!(flg & 0x20) && (edl & 0x0f)) {
    int echo_start = esa << 8;
    int echo_length = (edl & 0x0f) << 11;
    printf("clearing echo buffer %04x-%04x...\n", echo_start, echo_start+echo_length-1);
    sram_memset(spc_data_addr+echo_start, echo_length, 0);
  }

  return (uint32_t)filesize;
}

uint32_t load_sram_offload(uint8_t* filename, uint32_t base_addr, uint8_t flags) {
  set_mcu_addr(base_addr);
  UINT bytes_read;
  DWORD filesize;
  file_open(filename, FA_READ);
  filesize = file_handle.fsize;
  if(file_res) return 0;
  if(flags & LOADRAM_AUTOSKIP_HEADER) {
    if((filesize & 0xffff) == 0x200) {
      ff_sd_offload=1;
      f_lseek(&file_handle, 0x200L);
      printf("load_sram_offload: skipping 512b header\n");
    }
  }
  if(file_res) return 0;
  for(;;) {
    ff_sd_offload=1;
    sd_offload_tgt=0;
    bytes_read = file_read();
    if (file_res || !bytes_read) break;
  }
  file_close();
  return (uint32_t)filesize;
}

/* Load a menu skin file to SRAM_SKIN_ADDR, followed by a zero word. The
   menu applies the chunks it finds there on top of its built-in skin, so
   without a file (path NULL), or if it can't be loaded completely, only the
   zero word is written (at SRAM_SKIN_ADDR). A file of 64 KB, too large for
   a skin, is taken for an old menu ROM, a .thm file for a theme of
   ludufre's fork: these are loaded to SRAM_SKINROM_ADDR and converted into
   a skin (skinconv.c); an old menu ROM keeps its own font if old_font is
   set, else the menu uses its built-in font. Returns a SKIN_STATUS_* code. */
uint8_t load_skin_file(const char *path, uint8_t old_font) {
  uint32_t size = 0, loaded = 0;
  UINT bytes_read;
  int rom, theme;
  const char *ext;
  tick_t ticks;
  uint8_t status = SKIN_STATUS_OK, magic[3];
  if(path) {
    file_open((uint8_t*)path, FA_READ);
    if(file_res) {
      printf("load_skin: could not open %s, res=%d\n", path, file_res);
      status = SKIN_STATUS_ERR_READ;
    } else {
      size = file_handle.fsize;
      ext = strrchr(path, '.');
      rom = size == SKINCONV_ROM_SIZE;
      theme = !rom && ext && !strcasecmp(ext, ".thm");
      if(size > SKIN_MAX_SIZE && !rom) {
        printf("load_skin: %s is too large (%lu bytes)\n", path, size);
        status = SKIN_STATUS_ERR_FORMAT;
      } else {
        set_mcu_addr(rom || theme ? SRAM_SKINROM_ADDR : SRAM_SKIN_ADDR);
        for(;;) {
          ff_sd_offload=1;
          sd_offload_tgt=0;
          bytes_read = file_read();
          if(file_res || !bytes_read) break;
          loaded += bytes_read;
        }
        if(file_res || loaded != size) {
          printf("load_skin: read error in %s, res=%d\n", path, file_res);
          status = SKIN_STATUS_ERR_READ;
        }
      }
      file_close();
      if(status) {
        size = 0;
      } else if(rom || theme) {
        ticks = getticks();
        size = rom ? skinconv_menu_rom(SRAM_SKINROM_ADDR, SRAM_SKIN_ADDR, old_font)
                   : skinconv_theme(SRAM_SKINROM_ADDR, size, SRAM_SKINROM_ADDR + SKINCONV_ROM_SIZE,
                                    SRAM_SKIN_ADDR);
        if(size) {
          printf("load_skin: converted %s (%lu bytes, %lu ms)\n",
                 path, size, (getticks() - ticks) * 10UL);
        } else {
          printf("load_skin: %s is no %s\n", path,
                 rom ? "menu ROM of a known version" : "theme file");
          status = SKIN_STATUS_ERR_FORMAT;
        }
      } else {
        /* a skin starts with a chunk */
        sram_readblock(magic, SRAM_SKIN_ADDR, sizeof(magic));
        if(size < sizeof(magic) || memcmp(magic, "SNS", sizeof(magic))) {
          printf("load_skin: %s is no skin file\n", path);
          size = 0;
          status = SKIN_STATUS_ERR_FORMAT;
        }
      }
    }
  }
  sram_writeshort(0, SRAM_SKIN_ADDR + size);
  return status;
}

/* Load the configured skin (CFG.skin_name: a file in SKIN_BASEDIR, a full
   path, or empty for the built-in skin); old_font as for load_skin_file().
   Returns a SKIN_STATUS_* code. */
uint8_t load_skin(uint8_t old_font) {
  char path[256];
  if(!CFG.skin_name[0]) {
    return load_skin_file(NULL, old_font);
  }
  if(CFG.skin_name[0] == '/') {
    snprintf(path, sizeof(path), "%s", CFG.skin_name);
  } else {
    snprintf(path, sizeof(path), "%s%s", SKIN_BASEDIR, CFG.skin_name);
  }
  return load_skin_file(path, old_font);
}

uint32_t migrate_and_load_srm(uint8_t* filename, uint32_t base_addr) {
  uint8_t srmfile[256] = SAVE_BASEDIR;
  append_file_basename((char*)srmfile, (char*)filename, ".srm", sizeof(srmfile));
  printf("SRM file: %s\n", srmfile);

  uint32_t filesize;
  /* check for SRM file in new centralized sram folder */
  filesize = load_sram(srmfile, base_addr);
  if(file_res) {
    /* try to move SRM file from old place to new one and to load again */
    strcpy(strrchr((char*)filename, (int)'.'), ".srm");
    printf("%s not found, trying to load and migrate %s...\n", srmfile, filename);
    /* check if new sram folder exists, create it if it doesn't */
    check_or_create_folder(SAVE_BASEDIR);
    f_rename((TCHAR*)filename, (TCHAR*)srmfile);
    filesize = load_sram(srmfile, base_addr);
    if(file_res) {
      print_fresult(file_res, "migrate_and_load_sram: could not open %s\n", srmfile);
      return 0;
    }
  }
  return (uint32_t)filesize;
}

uint32_t load_sram(uint8_t* filename, uint32_t base_addr) {
  UINT bytes_read;
  DWORD filesize;

  set_mcu_addr(base_addr);
  file_open((uint8_t*)filename, FA_READ);
  filesize = file_handle.fsize;
  if(file_res) {
    printf("load_sram: could not open %s, res=%d\n", filename, file_res);
    return 0;
  }
  for(;;) {
    bytes_read = file_read();
    if (file_res || !bytes_read) break;
    FPGA_SELECT();
    FPGA_TX_BYTE(0x98);
    for(int j=0; j<bytes_read; j++) {
      FPGA_TX_BYTE(file_buf[j]);
      FPGA_WAIT_RDY();
    }
    FPGA_DESELECT();
  }
  file_close();
  return (uint32_t)filesize;
}

/* the boot screen's SNES ROM (snesboot.h, exomizer-packed: exomem.c) */
uint32_t load_bootrom(uint32_t base_addr) {
  int data;
  set_mcu_addr(base_addr);
  DWORD filesize = 0;
  exomem_init(bootrom, sizeof(bootrom));

  FPGA_SELECT();
  FPGA_TX_BYTE(0x98);
  for(;;) {
    data = exomem_getc();
    if(data < 0) break;
    FPGA_TX_BYTE(data);
    FPGA_WAIT_RDY();
    filesize++;
  }
  FPGA_DESELECT();
  return (uint32_t)filesize;
}

/* is there a <rom>.mpk?  cheap f_stat that gates the ROM scan below */
static uint8_t bs_pack_exists(uint8_t *filename) {
  uint8_t bsfile[256] = SAVE_BASEDIR;
  FILINFO fno;
  append_file_basename((char*)bsfile, (char*)filename, ".mpk", sizeof(bsfile));
  fno.lfname = NULL;
  return f_stat((TCHAR*)bsfile, &fno) == FR_OK;
}

/* BS slot auto-detect: scan the staged ROM for the pack-probe vendor read
   (LDA $bb:FF00 then LDA $bb:FF02 within 24 bytes, bb>=$C0).  Returns the vendor bank
   ($C0/$C1 LoROM, $E0 HiROM) or 0.  SA-1 / normal carts have no such pattern.  SNES is
   in reset during load, so the raw PSRAM read is stable. */
static uint8_t rom_scan_bs_vendor(uint32_t size) {
  uint8_t w0=0, w1=0, w2=0, w3=0; /* sliding 4-byte window, w3 = newest */
  uint8_t pend=0; uint16_t cd=0;  /* pending AF 00 FF bb + countdown to its $FF02 */
  uint8_t found=0;
  set_mcu_addr(0);
  FPGA_SELECT();
  FPGA_TX_BYTE(FPGA_CMD_READMEM | FPGA_MEM_AUTOINC);
  for(uint32_t i=0; i<size; i++) {
    FPGA_WAIT_RDY();
    w0=w1; w1=w2; w2=w3; w3=FPGA_RX_BYTE();
    if(w0==0xAF && w2==0xFF && w3>=0xC0) {
      if(w1==0x00) { pend=w3; cd=24; }
      else if(w1==0x02 && cd && w3==pend) { found=w3; break; }
    }
    if(cd) cd--;
  }
  FPGA_DESELECT();
  return found;
}

void save_srm(uint8_t* filename, uint32_t sram_size, uint32_t base_addr) {
    char srmfile[256] = SAVE_BASEDIR;
    check_or_create_folder(SAVE_BASEDIR);
    append_file_basename(srmfile, (char*)filename, ".srm", sizeof(srmfile));
    save_sram((uint8_t*)srmfile, sram_size, base_addr);
}

/* stage <rom>.mpk into PSRAM at BS_PACK_ADDR.  returns 1 if a pack loaded, 0 = empty
   slot (no file -> nothing mapped, game boots standalone).  .mpk not .bs (.bs is a
   bootable BS-X ROM type in the browser). */
uint8_t load_bs_pack(uint8_t* filename) {
  uint8_t bsfile[256] = SAVE_BASEDIR;
  FILINFO fno;
  append_file_basename((char*)bsfile, (char*)filename, ".mpk", sizeof(bsfile));
  fno.lfname = NULL;
  if(f_stat((TCHAR*)bsfile, &fno) != FR_OK) {
    printf("no pack (%s); empty slot\n", bsfile);
    return 0;
  }
  printf("BS pack file: %s\n", bsfile);
  load_sram(bsfile, BS_PACK_ADDR);
  /* clear only the tail past a short .mpk (a full 1MB one overwrites the window) */
  if(fno.fsize < BS_PACK_SIZE) {
    sram_memset(BS_PACK_ADDR + fno.fsize, BS_PACK_SIZE - fno.fsize, 0x00);
  }
  file_res = 0;
  printf("pack loaded\n");
  return 1;
}

void save_bs_pack(uint8_t* filename) {
  char bsfile[256] = SAVE_BASEDIR;
  check_or_create_folder(SAVE_BASEDIR);
  append_file_basename(bsfile, (char*)filename, ".mpk", sizeof(bsfile));
  save_sram((uint8_t*)bsfile, BS_PACK_SIZE, BS_PACK_ADDR);
}

void save_sram(uint8_t* filename, uint32_t sram_size, uint32_t base_addr) {
  uint32_t remain = sram_size;
  size_t copy;
  FPGA_DESELECT();
  file_open(filename, FA_CREATE_ALWAYS | FA_WRITE);
  if(file_res) {
    uart_putc(0x30+file_res);
    return;
  }
  set_mcu_addr(base_addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x88); /* read */
  while(remain) {
    copy = (remain > 512) ? 512 : remain;
    for(int j=0; j < copy; j++) {
      FPGA_WAIT_RDY();
      file_buf[j] = FPGA_RX_BYTE();
    }
    file_write(copy);
    if(file_res) {
      uart_putc(0x30+file_res);
      return;
    }
    remain -= copy;
  }
  FPGA_DESELECT();
  file_close();
}

uint32_t calc_sram_crc(uint32_t base_addr, uint32_t size, uint32_t crc) {
  uint8_t data;
  uint32_t count;
  crc_valid=1;
  set_mcu_addr(base_addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(FPGA_CMD_READMEM | FPGA_MEM_AUTOINC);
  for(count=0; count<size; count++) {
    FPGA_WAIT_RDY();
    data = FPGA_RX_BYTE();
    if(get_snes_reset()) {
      crc_valid = 0;
      sram_crc_valid = romprops.has_combo ? 1 : 0;
      sram_crc_init = 1;
      break;
    }
    crc = crc32_update(crc, data);
  }
  FPGA_DESELECT();
  return crc;
}

/* CRC the 1MB pack -- like calc_sram_crc but no get_snes_reset bail (prepare_reset
   holds the SNES in reset, so the read is stable) */
uint32_t calc_pack_crc_inreset(void) {
  uint32_t crc = 0;
  set_mcu_addr(BS_PACK_ADDR);
  FPGA_SELECT();
  FPGA_TX_BYTE(FPGA_CMD_READMEM | FPGA_MEM_AUTOINC);
  for(uint32_t i = 0; i < BS_PACK_SIZE; i++) {
    FPGA_WAIT_RDY();
    crc = crc32_update(crc, FPGA_RX_BYTE());
  }
  FPGA_DESELECT();
  return crc;
}

uint8_t sram_reliable() {
  uint16_t score=0;
  uint32_t val;
  uint8_t result = 0;
  for(uint16_t i = 0; i < SRAM_RELIABILITY_SCORE; i++) {
    val=sram_readlong(SRAM_SCRATCHPAD);
    if(val==0x12345678) {
      score++;
    } else {
      printf("i=%d val=%08lX\n", i, val);
    }
  }
  if(score<SRAM_RELIABILITY_SCORE) {
    result = 0;
/* dprintf("score=%d\n", score); */
  } else {
    result = 1;
  }
  rdyled(result);
  return result;
}

void sram_memset(uint32_t base_addr, uint32_t len, uint8_t val) {
  set_mcu_addr(base_addr);
  FPGA_SELECT();
  FPGA_TX_BYTE(0x98);
  for(uint32_t i=0; i<len; i++) {
    FPGA_TX_BYTE(val);
    FPGA_WAIT_RDY();
  }
  FPGA_DESELECT();
}

void load_dspx(const uint8_t *filename, uint8_t coretype) {
  UINT bytes_read;
  uint16_t word_cnt;
  uint8_t wordsize_cnt = 0;
  uint16_t sector_remaining = 0;
  uint16_t sector_cnt = 0;
  uint16_t pgmsize = 0;
  uint16_t datsize = 0;
  uint32_t pgmdata = 0;
  uint16_t datdata = 0;

  if(coretype & FEAT_ST0010) {
    datsize = 1536;
    pgmsize = 2048;
  } else if (coretype & FEAT_DSPX) {
    datsize = 1024;
    pgmsize = 2048;
  } else {
    printf("load_dspx: unknown core (%02x)!\n", coretype);
  }

  file_open((uint8_t*)filename, FA_READ);
  if(file_res) {
    printf("Could not read %s: error %d\n", filename, file_res);
    return;
  }

  fpga_reset_dspx_addr();

  for(word_cnt = 0; word_cnt < pgmsize;) {
    if(!sector_remaining) {
      bytes_read = file_read();
      sector_remaining = bytes_read;
      sector_cnt = 0;
    }
    pgmdata = (pgmdata << 8) | file_buf[sector_cnt];
    sector_cnt++;
    wordsize_cnt++;
    sector_remaining--;
    if(wordsize_cnt == 3){
      wordsize_cnt = 0;
      word_cnt++;
      fpga_write_dspx_pgm(pgmdata);
    }
  }

  wordsize_cnt = 0;
  if(coretype & FEAT_ST0010) {
    file_seek(0xc000);
    sector_remaining = 0;
  }

  for(word_cnt = 0; word_cnt < datsize;) {
    if(!sector_remaining) {
      bytes_read = file_read();
      sector_remaining = bytes_read;
      sector_cnt = 0;
    }
    datdata = (datdata << 8) | file_buf[sector_cnt];
    sector_cnt++;
    wordsize_cnt++;
    sector_remaining--;
    if(wordsize_cnt == 2){
      wordsize_cnt = 0;
      word_cnt++;
      fpga_write_dspx_dat(datdata);
    }
  }

  fpga_reset_dspx_addr();

  file_close();

}
