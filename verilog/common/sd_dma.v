`timescale 1ns / 1ps
//////////////////////////////////////////////////////////////////////////////////
// Company:
// Engineer:
//
// Create Date:    19:19:08 12/01/2010
// Design Name:
// Module Name:    sd_dma
// Project Name:
// Target Devices:
// Tool versions:
// Description:
//
// Dependencies:
//
// Revision:
// Revision 0.01 - File Created
// Additional Comments:
//
//////////////////////////////////////////////////////////////////////////////////
module sd_dma(
  input [3:0] SD_DAT,
  inout SD_CLK,
  input CLK,
  input SD_DMA_EN,
  output SD_DMA_STATUS,
  output SD_DMA_SRAM_WE,
  output SD_DMA_WE_EARLY,
  output SD_DMA_SRAM_ACTIVE,
  output SD_DMA_NEXTADDR,
  output [7:0] SD_DMA_SRAM_DATA,
  input SD_DMA_PARTIAL,
  input [10:0] SD_DMA_PARTIAL_START,
  input [10:0] SD_DMA_PARTIAL_END,
  input SD_DMA_START_MID_BLOCK,
  input SD_DMA_END_MID_BLOCK,
`ifdef MK3
  output SD_DMA_SRAM_WE_NEXT,
  output SD_DMA_WE_EARLY_NEXT,
`endif

  output [10:0] DBG_cyclecnt,
  output [2:0] DBG_clkcnt
);

reg [10:0] SD_DMA_STARTr;
reg [10:0] SD_DMA_ENDr;
reg SD_DMA_PARTIALr;
always @(posedge CLK) SD_DMA_PARTIALr <= SD_DMA_PARTIAL;

reg SD_DMA_DONEr;
reg[1:0] SD_DMA_DONEr2;
initial begin
  SD_DMA_DONEr2 = 2'b00;
  SD_DMA_DONEr = 1'b0;
end
always @(posedge CLK) SD_DMA_DONEr2 <= {SD_DMA_DONEr2[0], SD_DMA_DONEr};
wire SD_DMA_DONE_rising = (SD_DMA_DONEr2[1:0] == 2'b01);

reg [1:0] SD_DMA_ENr;
initial SD_DMA_ENr = 2'b00;
always @(posedge CLK) SD_DMA_ENr <= {SD_DMA_ENr[0], SD_DMA_EN};
wire SD_DMA_EN_rising = (SD_DMA_ENr [1:0] == 2'b01);

reg SD_DMA_STATUSr;
assign SD_DMA_STATUS = SD_DMA_STATUSr;

reg SD_DMA_CLKMASKr = 1'b1;

// we need 1042 cycles (startbit + 1024 nibbles + 16 crc + stopbit)
reg [10:0] cyclecnt;
initial cyclecnt = 11'd0;

reg SD_DMA_SRAM_WEr;
initial SD_DMA_SRAM_WEr = 1'b1;
assign SD_DMA_SRAM_WE = (cyclecnt < 1025 && SD_DMA_STATUSr) ? SD_DMA_SRAM_WEr : 1'b1;

reg SD_DMA_SRAM_ACTIVEr = 1'b0;
assign SD_DMA_SRAM_ACTIVE = SD_DMA_STATUSr && SD_DMA_SRAM_ACTIVEr;

reg SD_DMA_NEXTADDRr;
assign SD_DMA_NEXTADDR = (cyclecnt < 1025 && SD_DMA_STATUSr) ? SD_DMA_NEXTADDRr : 1'b0;

reg[7:0] SD_DMA_SRAM_DATAr;
assign SD_DMA_SRAM_DATA = SD_DMA_SRAM_DATAr;

// we have 4 internal cycles per SD clock, 8 per RAM byte write
reg [2:0] clkcnt;
initial clkcnt = 3'b000;
reg [1:0] SD_CLKr;
initial SD_CLKr = 3'b111;
always @(posedge CLK)
  if(SD_DMA_EN_rising) SD_CLKr <= 3'b111;
  else SD_CLKr <= {SD_CLKr[0], clkcnt[1]};

assign SD_CLK = SD_DMA_CLKMASKr ? 1'bZ : SD_CLKr[1];

always @(posedge CLK) begin
  if(SD_DMA_EN_rising) begin
    SD_DMA_STATUSr <= 1'b1;
    SD_DMA_STARTr <= (SD_DMA_PARTIALr ? SD_DMA_PARTIAL_START : 11'h0);
    SD_DMA_ENDr <= (SD_DMA_PARTIALr ? SD_DMA_PARTIAL_END : 11'd1024);
  end
  else if (SD_DMA_DONE_rising) SD_DMA_STATUSr <= 1'b0;
end

always @(posedge CLK) begin
  if(SD_DMA_EN_rising) begin
    SD_DMA_CLKMASKr <= 1'b0;
  end
  else if (SD_DMA_DONEr) begin
    SD_DMA_CLKMASKr <= 1'b1;
  end
end
always @(posedge CLK) begin
  if(cyclecnt == 1042
     || ((SD_DMA_END_MID_BLOCK & SD_DMA_PARTIALr) && cyclecnt == SD_DMA_PARTIAL_END))
    SD_DMA_DONEr <= 1;
  else SD_DMA_DONEr <= 0;
end

always @(posedge CLK) begin
  if(SD_DMA_EN_rising || !SD_DMA_STATUSr) begin
    clkcnt <= 0;
  end else begin
    if(SD_DMA_STATUSr) begin
      clkcnt <= clkcnt + 1;
    end
  end
end

always @(posedge CLK) begin
  if(SD_DMA_EN_rising)
    cyclecnt <= (SD_DMA_PARTIALr && SD_DMA_START_MID_BLOCK) ? SD_DMA_PARTIAL_START : 0;
  else if(!SD_DMA_STATUSr) cyclecnt <= 0;
  else if(clkcnt[1:0] == 2'b10) cyclecnt <= cyclecnt + 1;
end

`ifdef MK3
initial begin
  SD_DMA_STATUSr = 1'b0;
  SD_DMA_NEXTADDRr = 1'b0;
end

// WE that still rises at phase 7, a clock ahead of the address and the high
// nibble. The SGB SRAM has no /CE to end its write and needs this as its WE, and
// it times the release of the data bus before the next /CE falls.
reg SD_DMA_WE_EARLYr = 1'b1;
assign SD_DMA_WE_EARLY = (cyclecnt < 1025 && SD_DMA_STATUSr) ? SD_DMA_WE_EARLYr : 1'b1;
always @(posedge CLK) begin
  if(SD_DMA_STATUSr) begin
    if(clkcnt == 3'h7)
      SD_DMA_WE_EARLYr <= 1'b1;
    else if(clkcnt == 3'h2 && cyclecnt>=SD_DMA_STARTr && cyclecnt < SD_DMA_ENDr)
      SD_DMA_WE_EARLYr <= 1'b0;
  end
end

// SD_DMA_SRAM_WE as it will be after the next clock edge. A core keeps it in a
// register of its own for the PSRAM WE pin, so the pin gets the strobe from one
// register and SD_DMA_STATUSr can't hand WE from one LUT term to another as it
// toggles at a block's start and end (a short low pulse at the pin). Built from
// the next values of the registers above; keep it in step with their always blocks.
wire SD_DMA_STATUS_NEXT = SD_DMA_EN_rising | (SD_DMA_STATUSr & ~SD_DMA_DONE_rising);
wire [10:0] cyclecnt_next = SD_DMA_EN_rising ? ((SD_DMA_PARTIALr && SD_DMA_START_MID_BLOCK) ? SD_DMA_PARTIAL_START : 11'd0)
                          : !SD_DMA_STATUSr ? 11'd0
                          : (clkcnt[1:0] == 2'b10) ? cyclecnt + 11'd1
                          : cyclecnt;
wire SD_DMA_SRAM_WEr_next = !SD_DMA_STATUSr ? SD_DMA_SRAM_WEr
                          : (clkcnt == 3'h0) ? 1'b1
                          : (clkcnt == 3'h2 && cyclecnt>=SD_DMA_STARTr && cyclecnt < SD_DMA_ENDr) ? 1'b0
                          : SD_DMA_SRAM_WEr;
assign SD_DMA_SRAM_WE_NEXT = (cyclecnt_next < 1025 && SD_DMA_STATUS_NEXT) ? SD_DMA_SRAM_WEr_next : 1'b1;
// The same for SD_DMA_WE_EARLY (the SGB SRAM's WE)
wire SD_DMA_WE_EARLYr_next = !SD_DMA_STATUSr ? SD_DMA_WE_EARLYr
                           : (clkcnt == 3'h7) ? 1'b1
                           : (clkcnt == 3'h2 && cyclecnt>=SD_DMA_STARTr && cyclecnt < SD_DMA_ENDr) ? 1'b0
                           : SD_DMA_WE_EARLYr;
assign SD_DMA_WE_EARLY_NEXT = (cyclecnt_next < 1025 && SD_DMA_STATUS_NEXT) ? SD_DMA_WE_EARLYr_next : 1'b1;
`else
assign SD_DMA_WE_EARLY = SD_DMA_SRAM_WE;
`endif

// Select memory at phase 0 and deselect it at phase 7. psram_ce turns this into
// /CE half a clock later, for 7 clocks low and 1 high. /CE rises first and ends
// the write; WE, the address and the high nibble change at phase 0, half a clock
// after /CE rises and half a clock before it falls again. Qualify at phase 0 so
// the nibble counter reaching the end of a partial transfer cannot cut short
// its final write.
always @(posedge CLK) begin
  if(SD_DMA_EN_rising || !SD_DMA_STATUSr || clkcnt == 3'h7)
    SD_DMA_SRAM_ACTIVEr <= 1'b0;
  else if(clkcnt == 3'h0)
    SD_DMA_SRAM_ACTIVEr <= (cyclecnt >= SD_DMA_STARTr)
                        && (cyclecnt < SD_DMA_ENDr)
                        && (cyclecnt < 11'd1025);
end

// we have 8 clk cycles to complete one RAM write
// (4 clk cycles per SD_CLK; 2 SD_CLK cycles per byte)
// Mk.II has a static /CE, so WE ends the write there, ahead of the address.
always @(posedge CLK) begin
  if(SD_DMA_STATUSr) begin
    case(clkcnt[2:0])
      3'h0: begin
        SD_DMA_SRAM_DATAr[7:4] <= SD_DAT;
`ifdef MK3
        SD_DMA_NEXTADDRr <= 1'b0;
        SD_DMA_SRAM_WEr <= 1'b1;
`else
        if(cyclecnt>SD_DMA_STARTr && cyclecnt <= SD_DMA_ENDr) SD_DMA_NEXTADDRr <= 1'b1;
`endif
      end
`ifndef MK3
      3'h1: begin
        SD_DMA_NEXTADDRr <= 1'b0;
      end
`endif
      3'h2: if(cyclecnt>=SD_DMA_STARTr && cyclecnt < SD_DMA_ENDr) SD_DMA_SRAM_WEr <= 1'b0;
      // low nibble moved up from 3'h4 (4th tick coincides with SD_CLK and data
      // was sometimes invalid)
      3'h3:
        SD_DMA_SRAM_DATAr[3:0] <= SD_DAT;
//  3'h4:
//  3'h5:
//  3'h6:
`ifdef MK3
      3'h7:
        if(cyclecnt>SD_DMA_STARTr && cyclecnt <= SD_DMA_ENDr) SD_DMA_NEXTADDRr <= 1'b1;
`else
      3'h7:
        SD_DMA_SRAM_WEr <= 1'b1;
`endif
    endcase
  end
end

endmodule
