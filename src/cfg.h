#ifndef _CFG_H
#define _CFG_H

#include <stdint.h>
#include <stdbool.h>

#define CFG_FILE ("/sd2snes/config.yml")
#define LAST_FILE ((const uint8_t*)"/sd2snes/lastgame.cfg")
#define FAVORITES_FILE     ((const uint8_t*)"/sd2snes/favorites.cfg")
#define AUTOBOOT_FILE      ((const uint8_t*)"/sd2snes/autoboot.cfg")

#define CFG_VIDMODE_MENU                 ("VideoModeMenu")
#define CFG_VIDMODE_GAME                 ("VideoModeGame")
#define CFG_PAIR_MODE_ALLOWED            ("PairModeAllowed")
#define CFG_BSX_USE_USERTIME             ("BSXUseUsertime")
#define CFG_BSX_TIME                     ("BSXTime")
#define CFG_R213F_OVERRIDE               ("R213fOverride")
#define CFG_ENABLE_INGAME_HOOK           ("EnableIngameHook")
#define CFG_ENABLE_INGAME_BUTTONS        ("EnableIngameButtons")
#define CFG_ENABLE_HOOK_HOLDOFF          ("EnableHookHoldoff")
#define CFG_ENABLE_SCREENSAVER           ("EnableScreensaver")
#define CFG_SCREENSAVER_TIMEOUT          ("ScreensaverTimeout")
#define CFG_SORT_DIRECTORIES             ("SortDirectories")
#define CFG_HIDE_EXTENSIONS              ("HideExtensions")
#define CFG_CX4_SPEED                    ("Cx4Speed")
#define CFG_GSU_SPEED                    ("GSUSpeed")
#define CFG_SKIN_NAME                    ("SkinName")
#define CFG_BUTTON_STYLE                 ("ButtonStyle")
#define CFG_SKIN_OLD_MENU_FONT           ("SkinOldMenuFont")
#define CFG_CONTROL_TYPE                 ("ControlType")
#define CFG_MSU_VOLUME_BOOST             ("MSUVolumeBoost")
#define CFG_1CHIP_TRANSIENT_FIXES        ("1CHIPTransientFixes")
#define CFG_BRIGHTNESS_LIMIT             ("BrightnessLimit")
#define CFG_ENABLE_RST_TO_MENU           ("ShortReset2Menu")
#define CFG_LED_BRIGHTNESS               ("LEDBrightness")
#define CFG_ENABLE_CHEATS                ("EnableCheats")
#define CFG_RESET_PATCH                  ("ResetPatch")
#define CFG_ENABLE_INGAME_SAVESTATE      ("EnableIngameSavestate")
#define CFG_LOADSTATE_DELAY              ("LoadstateDelay")
#define CFG_ENABLE_SAVESTATE_SLOTS       ("EnableSavestateSlots")
#define CFG_INGAME_BUTTONS_SAVE_STATE    ("IngameButtonsSaveState")
#define CFG_INGAME_BUTTONS_LOAD_STATE    ("IngameButtonsLoadState")
#define CFG_INGAME_BUTTONS_CHANGE_STATE  ("IngameButtonsChangeState")
// TODO #define CFG_INGAME_BUTTONS_SAVESTATES_EXCLUSIVE
#define CFG_SGB_ENABLE_INGAME_HOOK       ("SGBEnableIngameHook")
#define CFG_SGB_ENABLE_STATE             ("SGBEnableState")
#define CFG_SGB_VOLUME_BOOST             ("SGBVolumeBoost")
#define CFG_SGB_ENH_OVERRIDE             ("SGBEnhOverride")
#define CFG_SGB_SPR_INCREASE             ("SGBSprIncrease")
#define CFG_SGB_CLOCK_FIX                ("SGBClockFix")
#define CFG_SGB_BIOS_VERSION             ("SGBBiosVersion")
#define CFG_ENABLE_AUTOSAVE              ("EnableAutoSave")
#define CFG_ENABLE_AUTOSAVE_MSU1         ("EnableMSU1AutoSave")
#define CFG_BROWSER_START_RESET          ("BrowserStartReset")
#define CFG_BROWSER_START_BOOT           ("BrowserStartBoot")

typedef enum {
  VIDMODE_60 = 0,
  VIDMODE_50,
  VIDMODE_AUTO
} cfg_vidmode_t;

/* where the file browser starts (cfg_t browser_start_*, mcu_status_t
   browser_start; BROWSER_START_* in snes/memmap.inc) */
typedef enum {
  BROWSER_START_ROOT = 0,           /* top of the root folder */
  BROWSER_START_FOLDER,             /* top of the last game's folder */
  BROWSER_START_GAME                /* on the last game, in its folder */
} cfg_browser_start_t;

typedef struct __attribute__ ((__packed__)) _cfg_block {
  uint8_t  vidmode_menu;            /* menu video mode */
  uint8_t  vidmode_game;            /* game video mode */
  uint8_t  pair_mode_allowed;       /* use pair mode if available */
  uint8_t  bsx_use_usertime;        /* use user defined time for BS */
  uint8_t  bsx_time[12];            /* user setting for BS time (in S-RTC format)*/
  uint8_t  r213f_override;          /* override register 213f bit 4 */
  uint8_t  enable_ingame_hook;      /* enable hook routines */
  uint8_t  enable_ingame_buttons;   /* enable in-game buttons in hook routines */
  uint8_t  enable_hook_holdoff;     /* enable temp hook disable after reset */
  uint8_t  enable_screensaver;      /* enable screen saver */
  uint16_t screensaver_timeout;     /* screensaver activate timeout in frames */
  uint8_t  sort_directories;        /* sort directories (slower) (default: on) */
  uint8_t  hide_extensions;         /* hide file extensions (default: off) */
  uint8_t  cx4_speed;               /* Cx4 speed (0: original, 1: no waitstates */
  uint8_t  skin_name[128];          /* file name of selected skin */
  uint8_t  control_type;            /* control type (0: A=OK, B=Cancel; 1: A=Cancel, B=OK) */
  uint8_t  msu_volume_boost;        /* volume boost (0: none; 1=+3.5dB; 2=+6dB; 3=+9dB; 4=+12dB) */
  uint8_t  onechip_transient_fixes; /* override register 2100 bits 3-0 */
  uint8_t  brightness_limit;        /* limit brightness set by register 2100 */
  uint8_t  gsu_speed;               /* GSU speed (0: original, 1: no waitstates */
  uint8_t  reset_to_menu;           /* Go back to menu on short reset */
  uint8_t  led_brightness;          /* LED brightness (0..15) */
  uint8_t  enable_cheats;           /* initial cheat enable state */
  uint8_t  reset_patch;             /* enable reset patch */
  uint8_t  enable_ingame_savestate; /* enable in-game savestates */
  uint8_t  loadstate_delay;         /* load state delay (frames) */
  uint8_t  enable_savestate_slots;  /* enable savestate slots (select+dpad to change) */
  uint16_t ingame_buttons_savestate; /* save state buttons */
  uint16_t ingame_buttons_loadstate; /* load state buttons */
  uint16_t ingame_buttons_changestate; /* change slot state buttons + dpad */
  uint8_t  sgb_enable_ingame_hook;  /* SGB enable hook routines */
  uint8_t  sgb_enable_state;        /* SGB enable save states if present */
  uint8_t  sgb_volume_boost;        /* SGB volume boost (0: none; 1=+3.5dB; 2=+6dB; 3=+9dB; 4=+12dB) */
  uint8_t  sgb_enh_override;        /* SGB override (disable) the SGB enhancements */
  uint8_t  sgb_spr_increase;        /* SGB increase number of supported visible sprites */
  uint8_t  sgb_clock_fix;           /* SGB timing/clock (true: original/sgb2, false: snes/sgb1) */
  uint8_t  sgb_bios_version;        /* SGB bios firmware version (defined number loads: sgbX_boot.bin and sgbX_snes.bin) */
  uint8_t  enable_autosave;         /* enable automatic saving when SRAM contents change */
  uint8_t  enable_autosave_msu1;    /* enable opportunistic auto saving when SRAM contents change for MSU1 games */
  uint8_t  button_style;            /* buttons in the menu (0: Japan/Europe, 1: USA) */
  uint8_t  skin_old_menu_font;      /* font of an old menu ROM used as skin (0: built-in, 1: its own) */
  uint8_t  browser_start_reset;     /* file browser start after a game (BROWSER_START_*) */
  uint8_t  browser_start_boot;      /* file browser start at power-on (BROWSER_START_*) */
} cfg_t;

int cfg_save(void);
int cfg_load(void);

int cfg_validity_check_listed_games(const uint8_t *listfilename);
int cfg_add_listed_game(const uint8_t *listfilename, uint8_t *fn, bool evict_oldest);
int cfg_remove_listed_game(const uint8_t *listfilename, uint8_t index_to_remove);
int cfg_get_listed_game(const uint8_t *listfilename, uint8_t *fn, uint8_t index);
uint8_t cfg_dump_listed_games_for_snes(const uint8_t *listfilename, uint32_t address);
uint8_t cfg_browser_start_to_menu(uint8_t mode);

uint8_t cfg_is_autoboot_enabled(void);
int cfg_get_autoboot_rom(uint8_t *fn);
int cfg_set_autoboot_rom(const uint8_t *fn);
int cfg_clr_autoboot_rom(void);

void cfg_load_to_menu(void);
void cfg_set_skin_name(const char *path);
void cfg_get_from_menu(void);

void cfg_set_vidmode_menu(cfg_vidmode_t vidmode);
cfg_vidmode_t cfg_get_vidmode_menu(void);

void cfg_set_vidmode_game(cfg_vidmode_t vidmode);
cfg_vidmode_t cfg_get_vidmode_game(void);

void cfg_set_num_recent_games(uint8_t);
uint8_t cfg_get_num_recent_games(void);

void cfg_set_pair_mode_allowed(uint8_t);
uint8_t cfg_is_pair_mode_allowed(void);

void cfg_set_r213f_override(uint8_t);
uint8_t cfg_is_r213f_override_enabled(void);

void cfg_set_onechip_transient_fixes(uint8_t);
uint8_t cfg_is_onechip_transient_fixes(void);

void cfg_set_brightness_limit(uint8_t);
uint8_t cfg_get_brightness_limit(void);

void cfg_set_reset_to_menu(uint8_t);
uint8_t cfg_is_reset_to_menu(void);

void cfg_buttons_bits2string(uint16_t bits, char *out);
uint16_t cfg_buttons_string2bits(char *str);

uint8_t cfg_is_msu1_autosave_enabled(void);

int cfg_get_stringvalue(const char *key, char *target, size_t count);

#endif
