`timescale 1ns / 1ps
// Testbench for the savestate parts of the in-game hook logic (cheat.v):
// hotkey matcher, trigger, branch offsets, SS_CTRL and SS_EXITVEC.
// Host-side, with iverilog:
//   iverilog -g2005 -o cheat_tf_ss cheat.v cheat_tf_ss.v && vvp cheat_tf_ss
module cheat_tf_ss;

reg clk = 0;
always #5 clk = ~clk;

reg [7:0] SNES_PA = 8'hff;
reg [23:0] SNES_ADDR = 24'h008000;
reg [7:0] SNES_DATA = 0;
reg SNES_wr_strobe = 0;
reg SNES_rd_strobe = 0;
reg SNES_rd_end_strobe = 0;
reg SNES_reset_strobe = 0;
reg SNES_PAWR_raw = 1;
reg exe_present = 0;
reg pad_latch = 0;
reg snes_ajr = 1;
reg SNES_cycle_start = 0;
reg [3:0] pgm_idx = 0;
reg pgm_we = 0;
reg [31:0] pgm_in = 0;
reg feat_cmd_unlock_in = 0;

// decodes as in address.v
wire snescmd_enable = ({SNES_ADDR[22], SNES_ADDR[15:11]} == 6'b0_00101) && ^SNES_ADDR[10:9];
wire nmicmd_enable = SNES_ADDR == 24'h002bf2;
wire return_vector_enable = SNES_ADDR == 24'h002a6c;
wire branch1_enable = SNES_ADDR == 24'h002a1f;
wire branch2_enable = SNES_ADDR == 24'h002a59;
wire branch3_enable = SNES_ADDR == 24'h002a5e;

wire [7:0] data_out;
wire cheat_hit, snescmd_unlock, map_unlock, ss_freeze, ss_overlay;

cheat dut(
  .clk(clk), .SNES_PA(SNES_PA), .SNES_ADDR(SNES_ADDR), .SNES_DATA(SNES_DATA),
  .SNES_wr_strobe(SNES_wr_strobe), .SNES_rd_strobe(SNES_rd_strobe),
  .SNES_rd_end_strobe(SNES_rd_end_strobe), .SNES_reset_strobe(SNES_reset_strobe),
  .SNES_PAWR_raw(SNES_PAWR_raw), .snescmd_enable(snescmd_enable),
  .nmicmd_enable(nmicmd_enable), .return_vector_enable(return_vector_enable),
  .branch1_enable(branch1_enable), .branch2_enable(branch2_enable),
  .branch3_enable(branch3_enable), .exe_present(exe_present),
  .pad_latch(pad_latch), .snes_ajr(snes_ajr), .SNES_cycle_start(SNES_cycle_start),
  .pgm_idx(pgm_idx), .pgm_we(pgm_we), .pgm_in(pgm_in),
  .feat_cmd_unlock_in(feat_cmd_unlock_in), .data_out(data_out),
  .cheat_hit(cheat_hit), .snescmd_unlock(snescmd_unlock), .map_unlock(map_unlock),
  .ss_freeze(ss_freeze), .ss_overlay(ss_overlay)
);

integer errors = 0;

task tick;
  begin
    @(posedge clk);
    #1;
  end
endtask

task check(input ok, input [8*48-1:0] what);
  begin
    if(!ok) begin
      errors = errors + 1;
      $display("FAIL: %0s", what);
    end
  end
endtask

task wr(input [23:0] a, input [7:0] d);
  begin
    SNES_ADDR = a; SNES_DATA = d; tick;
    SNES_wr_strobe = 1; tick; SNES_wr_strobe = 0; tick;
  end
endtask

task rd(input [23:0] a);
  begin
    SNES_ADDR = a; tick;
    SNES_cycle_start = 1; tick; SNES_cycle_start = 0;
    SNES_rd_strobe = 1; tick; SNES_rd_strobe = 0;
    SNES_rd_end_strobe = 1; tick; SNES_rd_end_strobe = 0; tick;
  end
endtask

task pgm(input [3:0] idx, input [31:0] v);
  begin
    pgm_idx = idx; pgm_in = v; pgm_we = 1; tick; pgm_we = 0; tick;
  end
endtask

// NMI or IRQ entry: four pushes, then the vector fetch
task hook_entry(input irq);
  begin
    rd(24'h008000);
    SNES_PA = 8'hff; wr(24'h001fff, 0);
    SNES_PA = 8'hfe; wr(24'h001ffe, 0);
    SNES_PA = 8'hfd; wr(24'h001ffd, 0);
    SNES_PA = 8'hfc; wr(24'h001ffc, 0);
    rd(irq ? 24'h00ffee : 24'h00ffea);
    rd(irq ? 24'h00ffef : 24'h00ffeb);
  end
endtask

task pad(input [15:0] p);
  begin
    wr(24'h002bf0, p[7:0]);
    wr(24'h002bf1, p[15:8]);
  end
endtask

// hook exit: $2BFD write, then the fetch of the exit vector
task hook_exit(input [23:0] vec);
  begin
    wr(24'h002bfd, 0);
    rd(vec);
  end
endtask

task pass(input [15:0] p);
  begin
    hook_entry(0);
    pad(p);
    hook_exit(24'h00ffea);
  end
endtask

task branch_is(input [23:0] site, input [7:0] want, input [8*48-1:0] what);
  begin
    SNES_ADDR = site; #1;
    if(data_out !== want) begin
      errors = errors + 1;
      $display("FAIL: %0s: offset $%02x, expected $%02x", what, data_out, want);
    end
  end
endtask

initial begin
  // sync hook enables (sync_delay)
  rd(24'h008000); rd(24'h008001); rd(24'h008002); rd(24'h008003);
  pgm(6, 32'h00000000);               // no ROM cheats
  pgm(7, 32'h00000042);               // NMI hook, savestate
  pgm(8, 32'h10201010);               // load Start+L, save Start+R
  pgm(9, 32'h00002000);               // slot: Select + one direction

  // entry and exit with the unlock
  hook_entry(0);
  check(snescmd_unlock, "hook entry unlocks");
  pad(16'h0000);
  hook_exit(24'h00ffea);
  check(!snescmd_unlock, "hook exit releases the unlock");

  // stable count: fires on the third exit with the same pad
  pass(16'h1010);
  check(!dut.ss_trigger, "no trigger after 1 pass");
  pass(16'h1010);
  check(!dut.ss_trigger, "no trigger after 2 passes");
  pass(16'h1010);
  check(dut.ss_trigger, "trigger after 3 passes");

  // the handler's SS_CTRL writes: freeze, then freeze+map; trigger cleared
  hook_entry(0);
  pad(16'h1010);
  wr(24'h002bf5, 8'h01);
  check(!dut.ss_trigger, "SS_CTRL write clears the trigger");
  check(ss_freeze && !ss_overlay, "freeze on, overlay off");
  wr(24'h002bf5, 8'h03);
  check(ss_freeze && ss_overlay, "freeze and overlay on");
  wr(24'h002bf5, 8'h02);
  check(!ss_freeze && ss_overlay, "unfreeze keeps the overlay");
  wr(24'h002bf5, 8'h00);
  check(!ss_overlay, "overlay off");
  wr(24'h002bf5, 8'h03);
  hook_exit(24'h00ffea);
  check(!ss_freeze && !ss_overlay, "hook exit clears freeze and overlay");

  // held: fires only once
  pass(16'h1010); pass(16'h1010); pass(16'h1010); pass(16'h1010);
  check(!dut.ss_trigger, "held hotkey fires once");
  // released and pressed again: fires again
  pass(16'h0000);
  pass(16'h1020); pass(16'h1020); pass(16'h1020);
  check(dut.ss_trigger, "load hotkey fires after a release");
  pgm(7, 32'h00008000);
  check(!dut.ss_trigger, "MCU clears the trigger");

  // superset of a hotkey: no
  pass(16'h1090); pass(16'h1090); pass(16'h1090);
  check(!dut.ss_trigger, "superset does not fire");
  // changing pad: no
  pass(16'h1010); pass(16'h1090); pass(16'h1010);
  check(!dut.ss_trigger, "unstable pad does not fire");

  // slot: Select + exactly one direction
  pass(16'h2800); pass(16'h2800); pass(16'h2800);
  check(dut.ss_trigger, "Select+Up fires");
  pgm(7, 32'h00008000);
  pass(16'h2c00); pass(16'h2c00); pass(16'h2c00);
  check(!dut.ss_trigger, "Select+Up+Down does not fire");
  pass(16'h2000); pass(16'h2000); pass(16'h2000);
  check(!dut.ss_trigger, "Select alone does not fire");
  pass(16'h2900); pass(16'h2900); pass(16'h2900);
  check(!dut.ss_trigger, "Select+Up+Right does not fire");
  pass(16'h2100); pass(16'h2100); pass(16'h2100);
  check(dut.ss_trigger, "Select+Right fires");
  pgm(7, 32'h00008000);

  // pad 0 never fires, even with a hotkey off (0)
  pgm(9, 32'h00000000);
  pass(16'h0000); pass(16'h0000); pass(16'h0000);
  check(!dut.ss_trigger, "no pad does not fire");
  pass(16'h2800); pass(16'h2800); pass(16'h2800);
  check(!dut.ss_trigger, "slot hotkey off");
  pgm(9, 32'h00002000);

  // MCU request
  pgm(7, 32'h00000080);
  check(dut.ss_trigger, "MCU request sets the trigger");
  // savestate off clears it and blocks the hotkeys
  pgm(7, 32'h00004000);
  check(!dut.ss_trigger, "savestate off clears the trigger");
  pass(16'h0000);
  pass(16'h1010); pass(16'h1010); pass(16'h1010);
  check(!dut.ss_trigger, "savestate off: no trigger");
  pgm(7, 32'h00000040);
  pgm(7, 32'h00000080);
  check(dut.ss_trigger, "MCU request again");

  // branch offsets with the trigger set
  // buttons + AJR (no cmd, no WRAM cheats)
  pgm(7, 32'h00000010);               // buttons on
  hook_entry(0);
  pad(16'h0000);
  snes_ajr = 1; pad_latch = 0;
  branch_is(24'h002a1f, 8'h3f, "b1 buttons AJR trigger");
  branch_is(24'h002a59, 8'h05, "b2 trigger");
  branch_is(24'h002a5e, 8'h00, "b3 trigger");
  // buttons, no AJR, game is reading the pad
  snes_ajr = 0; pad_latch = 1;
  branch_is(24'h002a1f, 8'h3f, "b1 buttons latch trigger");
  pad_latch = 0;
  branch_is(24'h002a1f, 8'h00, "b1 buttons manual read");
  // WRAM cheats come first
  pgm(7, 32'h00000021);               // cheats, WRAM present
  snes_ajr = 1;
  branch_is(24'h002a1f, 8'h3a, "b1 buttons AJR wram");
  branch_is(24'h002a59, 8'h00, "b2 wram");
  snes_ajr = 0; pad_latch = 1;
  branch_is(24'h002a1f, 8'h3a, "b1 buttons latch wram");
  pgm(7, 32'h00000100);               // cheats off
  // button command first, stop command
  snes_ajr = 1; pad_latch = 0;
  pad(16'h3030);
  branch_is(24'h002a1f, 8'h30, "b1 echocmd");
  pad(16'h2070);
  branch_is(24'h002a59, 8'h14, "b2 stop");
  pad(16'h0000);
  // no buttons
  pgm(7, 32'h00001000);               // buttons off
  branch_is(24'h002a1f, 8'h3f, "b1 no buttons trigger");
  // trigger cleared
  wr(24'h002bf5, 8'h00);
  branch_is(24'h002a1f, 8'h43, "b1 no buttons exit");
  branch_is(24'h002a59, 8'h09, "b2 exit");
  branch_is(24'h002a5e, 8'h04, "b3 exit");
  pgm(7, 32'h00000010);
  branch_is(24'h002a1f, 8'h43, "b1 buttons AJR exit");
  snes_ajr = 0; pad_latch = 1;
  branch_is(24'h002a1f, 8'h43, "b1 buttons latch exit");
  snes_ajr = 1; pad_latch = 0;

  // exit vector: entered via NMI, leave via IRQ
  branch_is(24'h002a6c, 8'hea, "return vector NMI");
  wr(24'h002bf6, 8'h01);
  branch_is(24'h002a6c, 8'hee, "return vector IRQ");
  wr(24'h002bfd, 0);
  rd(24'h00ffea);
  check(snescmd_unlock, "NMI vector fetch does not release");
  rd(24'h00ffee);
  check(!snescmd_unlock, "IRQ vector fetch releases");
  // and back: entered via IRQ, leave via NMI
  pgm(7, 32'h00000206);               // IRQ hook, no NMI hook
  force dut.auto_irq_enable_sync = 1;
  force dut.auto_nmi_enable_sync = 0;
  hook_entry(1);
  check(snescmd_unlock, "IRQ entry unlocks");
  branch_is(24'h002a6c, 8'hee, "return vector IRQ entry");
  wr(24'h002bf6, 8'h00);
  branch_is(24'h002a6c, 8'hea, "return vector NMI after IRQ entry");
  wr(24'h002bfd, 0);
  rd(24'h00ffee);
  check(snescmd_unlock, "IRQ vector fetch does not release");
  rd(24'h00ffea);
  check(!snescmd_unlock, "NMI vector fetch releases");
  release dut.auto_irq_enable_sync;
  release dut.auto_nmi_enable_sync;

  // SS_CTRL needs the unlock
  wr(24'h002bf5, 8'h03);
  check(!ss_freeze && !ss_overlay, "SS_CTRL ignored when locked");

  if(errors == 0) $display("PASS");
  else $display("%0d failure(s)", errors);
  $finish;
end

endmodule
