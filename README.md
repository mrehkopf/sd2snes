sd2snes
=======

SD card based multi-purpose cartridge for the SNES, also sold as sd2snes Pro (briefly) and FXPAK Pro.
Games, saves and settings are kept on an SD card. The cartridge loads a game into its own memory and uses an FPGA to recreate the enhancement chip of the original cartridge, among other functions.

This repository contains the firmware for the cartridge's microcontroller (`src/`), the menu that runs on the SNES (`snes/`), the FPGA cores (`verilog/`) and the hardware design files (`pcb/`, up to Mk.II Rev.F).

Supported hardware
------------------

| Cartridge                         | Firmware       | FPGA cores   | Menu       |
| --------------------------------- | -------------- | ------------ | ---------- |
| SD2SNES (Mk.II)                   | `firmware.img` | `fpga_*.bit` | `menu.bin` |
| SD2SNES Pro / FXPAK Pro, Rev.A-C  | `firmware.im3` | `fpga_*.bi3` | `m3nu.bin` |
| FXPAK Pro, Rev.D                  | `firmware.stm` | `fpga_*.bi3` | `m3nu.bin` |

A release contains the files for all three, so the same package is used on every cartridge.

Installing and updating
-----------------------

1. Get the latest release from <https://sd2snes.de/blog/downloads> or <https://github.com/mrehkopf/sd2snes/releases>.
2. Unpack it and copy the `sd2snes` folder to the top level of the SD card (FAT32), overwriting existing files. A release only contains firmware related files and will never overwrite your config or saved games. However, when downgrading, config settings unknown by that firmware version will be removed from the `config.yml` file.
3. At the next power-on the cartridge installs the new firmware by itself.

Some games need files that are not part of the release. They go into the `sd2snes` folder:

- DSP games: `dsp1.bin`, `dsp1b.bin`, `dsp2.bin`, `dsp3.bin`, `dsp4.bin`, `st0010.bin`
- Super Game Boy: `sgb2_boot.bin`, `sgb2_snes.bin` (see [README.SGB.txt](README.SGB.txt))
- Satellaview: `bsxbios.bin`

Features
--------

- Enhancement chips: Cx4, DSP-1/2/3/4, ST-010, OBC1, S-DD1, SA-1, Super FX, S-RTC
- MSU-1 (audio and data streaming)
- Super Game Boy 2 and Satellaview (BS-X)
- Save states for games without an enhancement chip
- Cheats (Game Genie and Pro Action Replay), with an editor in the menu
- In-game button combinations, such as resetting to the menu
- Menu skins, and an editor for them: <https://sd2snes.de/themes/skineditor/>
- SPC music player
- USB access for PC tools (usb2snes protocol)

The [CHANGELOG](https://github.com/mrehkopf/sd2snes/blob/master/CHANGELOG) records changes made in each released version.

Save states
-----------

Switch on "In-game hook" under Configuration - In-game Settings and "In-game savestates" under Configuration - Savestates Settings. In a game, Start+R saves and Start+L loads; Select plus a D-pad direction picks one of four slots. The states are stored in `sd2snes/states`.

The buttons can be changed in `config.yml`, and per game in `savestate_inputs.yml`. More details can be found in [FURiOUS's notes](README.Savestates.FURiOUS.md), who added save states to the firmware.

Building from source
--------------------

You need `arm-none-eabi-gcc`, `gawk`, [64tass](https://sourceforge.net/projects/tass64/) and [exomizer](https://bitbucket.org/magli143/exomizer), plus Xilinx ISE 14.7 for the Mk.II FPGA cores and Intel Quartus for the Pro's. The FPGA tool paths are set in `verilog/settings.mk`.

    make -C utils && make -C src/utils   # host tools, once
    make fpga                            # all FPGA cores
    make build                           # menu and firmware
    make release                         # package in release/

Reporting problems
------------------

Please use the [issue tracker](https://github.com/mrehkopf/sd2snes/issues), and report which cartridge revision, console and firmware version you have, and which game or file it happens with.

License
-------

GPL version 2 only. See [LICENSE](https://github.com/mrehkopf/sd2snes/blob/master/LICENSE).

How this project is developed
-----------------------------

Part of the work on this project is done with the help of AI coding agents.
Hardware work is done by hand - measurements, logic traces, and extensive testing of each feature on real consoles and cartridges before a release. It is my decision and my responsibility what goes into the project.

Commits made with these tools are marked with an `Assisted-by:` trailer from December 2026 on. Earlier ones, from commit dd4f0f00, are not marked.
