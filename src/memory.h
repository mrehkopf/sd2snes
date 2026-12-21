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
   MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
   GNU General Public License for more details.

   You should have received a copy of the GNU General Public License
   along with this program; if not, write to the Free Software
   Foundation, Inc., 59 Temple Place, Suite 330, Boston, MA  02111-1307  USA

   memory.h: RAM operations
*/

#ifndef MEMORY_H
#define MEMORY_H

#include CONFIG_MCU_H
#include "smc.h"

extern char current_filename[];

#define MENU_ADDR_BRAM_SRC           (0xFF00)
#define MENU_ADDR_SS_STUBS_SRC       (0xFF02) /* pointer to the savestate stubs */

#define SRAM_ROM_ADDR                (0x000000L)
#define SRAM_SAVE_ADDR               (0xE00000L)

#define SRAM_MENU_ADDR               (0xC00000L)
#define SRAM_DIR_ADDR                (0xC20000L)
#define SRAM_DB_ADDR                 (0xC80000L)

#define SRAM_NUM_CHEATS              (0xCFFFFEL)
#define SRAM_CHEAT_ADDR              (0xD00000L) /* banks D0-DF for 2048 cheats per YML file */

#define SRAM_SKIN_ADDR               (0xF00000L) /* skin file, see snes/skin.asm */
#define SKIN_MAX_SIZE                (0xFFFFL)
#define SRAM_SKINROM_ADDR            (0xF10000L) /* old menu ROM or theme to convert into a
                                                    skin, then 64 KB of work area (firmware
                                                    only, see skinconv.c) */
#define SKIN_BASEDIR                 ("/sd2snes/skins/")
/* skin source for SNES_CMD_LOAD_SKIN/SNES_CMD_SET_SKIN (MCU_PARAM+8) */
#define SKIN_SRC_CONFIG              (0) /* LOAD_SKIN: the configured skin */
#define SKIN_SRC_SELECTED            (1) /* the file selected in the menu (MCU_PARAM: dir, file entry) */
#define SKIN_SRC_BUILTIN             (2) /* SET_SKIN: none, the menu's built-in skin */
#define SKIN_SRC_SHOWN               (3) /* SET_SKIN: the selected file, already loaded (preview) */
/* MCU_PARAM+9 of SNES_CMD_LOAD_SKIN/SNES_CMD_SET_SKIN: non-zero if an old
   menu ROM keeps its own font (CFG.skin_old_menu_font, or the value shown
   while the menu's setting is changed) */
#define SRAM_SKIN_STATUS             (0xFF0E00L) /* result of SNES_CMD_LOAD_SKIN/SNES_CMD_SET_SKIN */
#define SKIN_STATUS_OK               (0)
#define SKIN_STATUS_ERR_READ         (1) /* the file could not be read */
#define SKIN_STATUS_ERR_FORMAT       (2) /* no skin, or a menu ROM of an unknown version */

#define SRAM_SPC_DATA_ADDR           (0xFD0000L)
#define SRAM_SPC_HEADER_ADDR         (0xFE0000L)
#define SRAM_SAVESTATE_HANDLER_ADDR  (0xFE1000L)

#define SRAM_MENU_FILEPATH_ADDR      (0xFF0000L)
#define SRAM_MENU_CFG_ADDR           (0xFF0100L)
#define SRAM_BROWSER_PATH            (0xFF0200L) /* path of the last game for the file
                                                    browser start (mcu_status_t browser_start) */
#define SRAM_CHEAT_STATUS            (0xFF0F00L)
#define SRAM_CHEAT_ROMNAME           (0xFF0F01L) /* up to 255 bytes */
#define SRAM_CMD_ADDR                (0xFF1000L)
#define SRAM_PARAM_ADDR              (0xFF1004L)
#define SRAM_MCU_STATUS_ADDR         (0xFF1100L)
#define SRAM_SNES_STATUS_ADDR        (0xFF1110L)
#define SRAM_SYSINFO_ADDR            (0xFF1200L)
#define SRAM_LASTGAME_ADDR           (0xFF1420L)
#define SRAM_FAVORITEGAMES_ADDR      (0xFF4000L)
#define SRAM_SCRATCHPAD              (0xFFFF00L)
#define SRAM_DIRID                   (0xFFFFF0L)
#define SRAM_RELIABILITY_SCORE       (0x100)

#define LOADROM_WITH_SRAM   (1)
#define LOADROM_WITH_RESET  (2)
#define LOADROM_WAIT_SNES   (4)
#define LOADROM_WITH_FPGA   (8)
#define LOADROM_WITH_COMBO  (16)

#define LOADRAM_AUTOSKIP_HEADER (1)

#define SAVE_BASEDIR    ("/sd2snes/saves/")

#define min(a,b) \
 ({ __typeof__ (a) _a = (a); \
 __typeof__ (b) _b = (b); \
 _a < _b ? _a : _b; })

uint32_t load_rom(uint8_t* filename, uint32_t base_addr, uint8_t flags);
void assert_reset(void);
void init(uint8_t *filename);
void deassert_reset(void);
uint32_t load_spc(uint8_t* filename, uint32_t spc_data_addr, uint32_t spc_header_addr);
uint32_t migrate_and_load_srm(uint8_t *filename, uint32_t base_addr);
uint32_t load_sram(uint8_t* filename, uint32_t base_addr);
uint32_t load_sram_offload(uint8_t* filename, uint32_t base_addr, uint8_t flags);
uint8_t load_skin(uint8_t old_font);
uint8_t load_skin_file(const char *path, uint8_t old_font);
uint32_t load_bootrom(uint32_t base_addr);
void load_dspx(const uint8_t* filename, uint8_t st0010);
void sram_hexdump(uint32_t addr, uint32_t len);
uint8_t sram_readbyte(uint32_t addr);
uint16_t sram_readshort(uint32_t addr);
uint32_t sram_readlong(uint32_t addr);
void sram_writebyte(uint8_t val, uint32_t addr);
void sram_writeshort(uint16_t val, uint32_t addr);
void sram_writelong(uint32_t val, uint32_t addr);
uint16_t sram_readblock(void* buf, uint32_t addr, uint16_t size);
uint16_t sram_readstrn(void* buf, uint32_t addr, uint16_t size);
uint16_t sram_writestrn(void* buf, uint32_t addr, uint16_t size);
void sram_readlongblock(uint32_t* buf, uint32_t addr, uint16_t count);
uint16_t sram_writeblock(void* buf, uint32_t addr, uint16_t size);
void save_srm(uint8_t* filename, uint32_t sram_size, uint32_t base_addr);
void save_sram(uint8_t* filename, uint32_t sram_size, uint32_t base_addr);
uint32_t calc_sram_crc(uint32_t base_addr, uint32_t size, uint32_t crc);
uint16_t calc_sram_sum(uint32_t base_addr, uint32_t size);
uint8_t sram_reliable(void);
void sram_memset(uint32_t base_addr, uint32_t len, uint8_t val);

/* BS 8M Memory Pack: 1MB in PSRAM at 0x900000, mapped LoROM $C0-$DF / HiROM $E0-$EF
   when FEAT_BSSLOT is set (0x900000 must match BS_PACK_HIT in address.v).  SD: .mpk */
#define BS_PACK_ADDR  0x900000
#define BS_PACK_SIZE  0x100000
uint8_t load_bs_pack(uint8_t* filename);  /* returns 1 if a real pack was loaded */
void save_bs_pack(uint8_t* filename);
uint32_t calc_pack_crc_inreset(void);     /* reset-tolerant pack CRC for prepare_reset */

#endif
