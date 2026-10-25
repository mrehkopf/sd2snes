`timescale 1ns / 1ps
`default_nettype none

// Mk.III PSRAM configuration register load
//
// Loads CR_VALUE into both PSRAMs' configuration registers (IS66WVE4M16)
// once after configuration, through ZZ# as in the datasheet: ZZ# low with
// the chips deselected, then within 10-500 ns a write whose address bits
// A[21:0] are the register value (data and byte enables don't care),
// latched as CE# and WE# rise. Both chips share ZZ#, so they load together.
// The register keeps its value until power-off, so cores loaded later
// inherit it.
//
// Every boot leaves the register at 0000h (deep power-down selected for
// ZZ#, refresh for +70 C). 0070h is the datasheet's power-up value.
//
// While ACTIVE the core lets this module drive ZZ#, CE#, WE# and the
// address; it keeps its own accesses back until DONE. At 96 MHz: ZZ# low
// to WE# low 42 ns, CE# low 83 ns (tCW 70), WE# low 73 ns (tWP 46).
//
// Quartus ignores initial values of output port registers (they power up
// 0), so every register here powers up 0 and the pins that must start high
// are driven from complements.

module psram_crload #(
  parameter [21:0] CR_VALUE = 22'h000070,
  parameter WAIT_BITS = 10         // 2^WAIT_BITS - 1 clocks after the PLL lock
) (
  input  CLK,
  input  LOCKED,                   // PLL locked (synchronized here)
  input  BUSY,                     // another owner has the bus (SD DMA)
  output ACTIVE,
  output DONE,
  output ZZ_N,
  output CE_N,                     // both chips
  output WE_N,
  output [21:0] ADDR
);

localparam [2:0] ST_WAIT = 3'd0, ST_DESEL = 3'd1, ST_ZZ = 3'd2, ST_WRITE = 3'd3,
                 ST_ZZHI = 3'd4, ST_END = 3'd5, ST_DONE = 3'd6;

reg  [1:0] locked_s = 2'b00;
reg  [WAIT_BITS-1:0] wait_cnt = 0;
reg  [2:0] st = ST_WAIT;
reg  [3:0] dly = 4'd0;
reg  active_r = 1'b0;
reg  done_r = 1'b0;
reg  zz_low = 1'b0;
reg  ce_low = 1'b0;
reg  we_low = 1'b0;

assign ACTIVE = active_r;
assign DONE   = done_r;
assign ZZ_N   = ~zz_low;
assign CE_N   = ~ce_low;
assign WE_N   = ~we_low;
assign ADDR   = CR_VALUE;

always @(posedge CLK) begin
  locked_s <= {locked_s[0], LOCKED};
  case (st)
    ST_WAIT: begin
      if (locked_s[1] && ~&wait_cnt)
        wait_cnt <= wait_cnt + 1'b1;
      if (&wait_cnt && !BUSY) begin
        active_r <= 1'b1;          // address and deselect from here
        dly <= 4'd2;
        st <= ST_DESEL;
      end
    end
    ST_DESEL: begin                // CE# high before ZZ# falls (tCDZZ 5 ns)
      dly <= dly - 4'd1;
      if (dly == 4'd0) begin
        zz_low <= 1'b1;
        dly <= 4'd2;
        st <= ST_ZZ;
      end
    end
    ST_ZZ: begin
      dly <= dly - 4'd1;
      if (dly == 4'd0) begin
        ce_low <= 1'b1;
        dly <= 4'd7;
        st <= ST_WRITE;
      end
    end
    ST_WRITE: begin                // CE# 8 clocks, WE# from the second
      if (dly == 4'd7)
        we_low <= 1'b1;
      dly <= dly - 4'd1;
      if (dly == 4'd0) begin
        ce_low <= 1'b0;            // the register takes A[21:0] here
        we_low <= 1'b0;
        dly <= 4'd3;
        st <= ST_ZZHI;
      end
    end
    ST_ZZHI: begin
      dly <= dly - 4'd1;
      if (dly == 4'd0) begin
        zz_low <= 1'b0;
        dly <= 4'd3;
        st <= ST_END;
      end
    end
    ST_END: begin
      dly <= dly - 4'd1;
      if (dly == 4'd0) begin
        active_r <= 1'b0;
        done_r <= 1'b1;
        st <= ST_DONE;
      end
    end
    default: ;
  endcase
end

endmodule

`default_nettype wire
