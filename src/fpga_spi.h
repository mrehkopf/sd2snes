/* sd2snes - SD card based universal cartridge for the SNES
   Copyright (C) 2009-2010 Maximilian Rehkopf <otakon@gmx.net>
   uC firmware portion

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

   fpga_spi.h: functions for SPI ctrl, SRAM interfacing and feature configuration
*/

#ifndef _FPGA_SPI_H
#define _FPGA_SPI_H

#include "bits.h"
#include "spi.h"
#include "config.h"

#define FPGA_SELECT() do {FPGA_TX_SYNC(); CLEAR_BIT(FPGA_SSREG, FPGA_SSBIT);} while (0)
#define FPGA_SELECT_ASYNC() do {CLEAR_BIT(FPGA_SSREG, FPGA_SSBIT);} while (0)
#define FPGA_DESELECT() do {FPGA_TX_SYNC(); SET_BIT(FPGA_SSREG, FPGA_SSBIT);} while (0)
#define FPGA_DESELECT_ASYNC() do {SET_BIT(FPGA_SSREG, FPGA_SSBIT);} while (0)

#define FPGA_TX_SYNC()     spi_tx_sync()
#define FPGA_TX_BYTE(x)    spi_tx_byte(x)
#define FPGA_RX_BYTE()     spi_rx_byte()
#define FPGA_TXRX_BYTE(x)  spi_txrx_byte(x)
#define FPGA_TX_BLOCK(x,y) spi_tx_block(x,y)
#define FPGA_RX_BLOCK(x,y) spi_rx_block(x,y)

#define FEAT_BSLOROM       (1 << 15)
#define FEAT_BSSLOT        (1 << 14)
#define FEAT_COMBO         (1 << 13)
#define FEAT_SATELLABASE   (1 << 12)
#define FEAT_DMA1          (1 << 11)
#define FEAT_2100_LIMIT(x) ((x & 15) << 7)
#define FEAT_2100_LIMIT_NONE FEAT_2100_LIMIT(15)
#define FEAT_2100          (1 << 6)
#define FEAT_CMD_UNLOCK    (1 << 5)
#define FEAT_213F          (1 << 4)
#define FEAT_MSU1          (1 << 3)
#define FEAT_SRTC          (1 << 2)
#define FEAT_ST0010        (1 << 1)
#define FEAT_DSPX          (1 << 0)

/* Wait until the FPGA has done what the last byte asked for (fpga_spi.c) */
#define FPGA_WAIT_RDY()    fpga_wait_rdy()

/* MCU_RDY shows the state of the previous request until the FPGA has seen
   the last byte. In every core, spi.v notices the end of a byte with a
   three-stage synchronizer and delays cmd_ready/param_ready by two more
   clocks, then mcu_cmd.v (mcu_rrq/mcu_wrq) and main.v (MCU_RDY) take one
   clock each: at most 7 FPGA clocks after the last rising SCK edge. The
   slowest core clock is Cx4's 80 MHz (Mk.II and Mk.III; the others run at
   84 to 96 MHz), so MCU_RDY drops at most about 88 ns after the end of the
   frame; the MCU's input synchronizer adds up to 2 cycles. */
#define FPGA_RDY_LATENCY_NS    (150)
#define FPGA_RDY_LATENCY_CYCLES \
  ((FPGA_RDY_LATENCY_NS * (CONFIG_CPU_FREQUENCY / 1000000) + 999) / 1000)
/* a pass of the delay loop takes at least 3 CPU cycles on Cortex-M3/M4 (subs,
   and a taken branch: 1 + P cycles with a pipeline refill P of 1 to 3), the
   last pass 2 (its branch is not taken), more with flash wait states; so n
   passes take at least 3n - 1 cycles */
#define FPGA_RDY_LATENCY_LOOPS ((FPGA_RDY_LATENCY_CYCLES + 3) / 3)

/* Wait for MCU_RDY when the last frame is known to be over: after
   FPGA_RX_BYTE() (it returns once the byte has arrived) or FPGA_TX_SYNC().
   Inline, for the loops that read cart memory byte by byte. */
#define FPGA_WAIT_RDY_FRAME_DONE() do {                                         \
    uint32_t fpga_rdy_loops_ = FPGA_RDY_LATENCY_LOOPS;                        \
    __asm volatile("1: subs %0, %0, #1\n\tbne 1b" : "+r" (fpga_rdy_loops_) : : "cc"); \
    while(!BITBAND(FPGA_MCU_RDY_REG->GPIO_I, FPGA_MCU_RDY_BIT)) ;             \
  } while (0)

/* command parameters */
#define FPGA_MEM_AUTOINC        (0x8)
#define FPGA_SDDMA_PARTIAL      (0x4)
#define FPGA_TGT_MEM      (0x0)
#define FPGA_TGT_DACBUF   (0x1)
#define FPGA_TGT_MSUBUF   (0x2)

/* commands */
#define FPGA_CMD_SETADDR         (0x00)
#define FPGA_CMD_SETROMMASK      (0x10)
#define FPGA_CMD_SETRAMMASK      (0x20)
#define FPGA_CMD_SETRAMBASE      (0x20 | 1)
#define FPGA_CMD_SETMAPPER(x)    (0x30 | (x & 15))
#define FPGA_CMD_SDDMA           (0x40)
#define FPGA_CMD_SDDMA_RANGE     (0x60)
#define FPGA_CMD_READMEM         (0x80)
#define FPGA_CMD_WRITEMEM        (0x90)
#define FPGA_CMD_SNESCMD_SETADDR (0xd0)
#define FPGA_CMD_SNESCMD_READ    (0xd1)
#define FPGA_CMD_SNESCMD_WRITE   (0xd2)
#define FPGA_CMD_CHEAT_WRITE     (0xd3)
#define FPGA_CMD_MSUSETBITS      (0xe0)
#define FPGA_CMD_DACPAUSE        (0xe1)
#define FPGA_CMD_DACPLAY         (0xe2)
#define FPGA_CMD_DACSETPTR       (0xe3)
#define FPGA_CMD_MSUSETPTR       (0xe4)
#define FPGA_CMD_RTCSET          (0xe5)
#define FPGA_CMD_RTCGET          (0xe6) /* TODO remap - SGB only */
#define FPGA_CMD_BSXSETBITS      (0xe6)
#define FPGA_CMD_SRTCRESET       (0xe7)
#define FPGA_CMD_DSPRESETPTR     (0xe8)
#define FPGA_CMD_DSPWRITEPGM     (0xe9)
#define FPGA_CMD_DSPWRITEDAT     (0xea)
#define FPGA_CMD_DSPRESET        (0xeb)
#define FPGA_CMD_DACBOOST        (0xec)
#define FPGA_CMD_SETFEATURE      (0xed)
#define FPGA_CMD_SET213F         (0xee)
#define FPGA_CMD_CHIPFEAT        (0xef)
#define FPGA_CMD_TEST            (0xf0)
#define FPGA_CMD_GETSTATUS       (0xf1)
#define FPGA_CMD_MSUGETADDR      (0xf2)
#define FPGA_CMD_MSUGETTRACK     (0xf3)
#define FPGA_CMD_MSUGETVOLUME    (0xf4)
#define FPGA_CMD_MSUREAD         (0xf5)
#define FPGA_CMD_MSUGETSCADDR    (0xf6)
#define FPGA_CMD_CONFIG_READ     (0xf9)
#define FPGA_CMD_CONFIG_WRITE    (0xfa)
#define FPGA_CMD_GETSYSCLK       (0xfe)
#define FPGA_CMD_ECHO            (0xff)

extern uint16_t current_features;

void fpga_spi_init(void);
uint8_t fpga_test(void);
uint16_t fpga_status(void);
void fpga_wait_rdy(void);
void set_mcu_addr(uint32_t);
void set_dac_addr(uint16_t);
void dac_play(void);
void dac_pause(void);
void dac_reset(uint16_t);
void msu_reset(uint16_t);
void set_msu_addr(uint16_t);
void set_msu_status(uint16_t status);
void set_saveram_base(uint8_t);
void set_saveram_mask(uint32_t);
void set_rom_mask(uint32_t);
void set_mapper(uint8_t val);
void fpga_sddma(uint8_t tgt, uint8_t partial);
void fpga_set_sddma_range(uint16_t start, uint16_t end);
uint16_t get_msu_track(void);
uint32_t get_msu_pointer(void);
uint32_t get_msu_offset(void);
uint32_t get_snes_sysclk(void);
void set_fpga_time(uint64_t time);
uint64_t get_fpga_time(void);
void set_bsx_regs(uint8_t set, uint8_t reset);
void fpga_reset_srtc_state(void);
void fpga_reset_dspx_addr(void);
void fpga_write_dspx_pgm(uint32_t data);
void fpga_write_dspx_dat(uint16_t data);
void fpga_dspx_reset(uint8_t reset);
void fpga_set_dac_boost(uint8_t boost);
void fpga_set_features(uint16_t feat);
void fpga_set_213f(uint8_t data);
void fpga_set_snescmd_addr(uint16_t addr);
void fpga_write_snescmd(uint8_t data);
uint8_t fpga_read_snescmd(void);
void fpga_write_cheat(uint8_t index, uint32_t code);
void fpga_set_chipfeat(uint16_t feat);
uint8_t fpga_read_config(uint8_t group, uint8_t index);
void fpga_write_config(uint8_t group, uint8_t index, uint8_t value, uint8_t invmask);
#endif
