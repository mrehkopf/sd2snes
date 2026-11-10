`timescale 1ns / 1ps
//////////////////////////////////////////////////////////////////////////////////
// Company:
// Engineer:
//
// Create Date:    02:43:54 02/06/2011
// Design Name:
// Module Name:    bsx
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
module bsx(
  input clkin,
  input reg_oe_falling,
  input reg_oe_rising,
  input reg_we_rising,
  input [23:0] snes_addr_in,
  input [7:0] reg_data_in,
  output [7:0] reg_data_out,
  input [7:0] reg_reset_bits,
  input [7:0] reg_set_bits,
  output [14:0] regs_out,
  input pgm_we,
  input use_bsx,
  output data_ovr,
  output flash_writable,
  input [59:0] rtc_data_in,
  output [9:0] bs_page_out, // support only page 0000-03ff
  output bs_page_enable,
  output [8:0] bs_page_offset,
  input feat_bs_base_enable
);

`define BSX_ENABLE

`ifndef BSX_ENABLE
assign reg_data_out = 0;
assign regs_out = 0;
assign data_ovr = 0;
assign flash_writeable = 0;
assign bs_page_out = 0;
assign bs_page_enable = 0;
assign bs_page_offset = 0;
`else
reg [59:0] rtc_data; always @(posedge clkin) rtc_data <= rtc_data_in;
reg [23:0] snes_addr; always @(posedge clkin) snes_addr <= snes_addr_in;

wire [3:0] reg_addr = snes_addr[19:16]; // 00-0f:5000-5fff
wire [4:0] base_addr = snes_addr[4:0];  // 88-9f -> 08-1f
wire [15:0] flash_addr = snes_addr[15:0];

reg flash_ovr_r;
reg flash_we_r;
reg flash_status_r = 0;
reg [7:0] flash_cmd0;

wire cart_enable = (use_bsx) && ((snes_addr[23:12] & 12'hf0f) == 12'h005);

wire base_enable = feat_bs_base_enable
                   & (use_bsx) && (!snes_addr[22] && (snes_addr[15:0] >= 16'h2188)
                                 && (snes_addr[15:0] <= 16'h219f));

wire flash_enable = (snes_addr[23:16] == 8'hc0);

wire flash_ovr = (use_bsx)
                 && (flash_enable & flash_ovr_r);

assign flash_writable = (use_bsx)
                        && flash_enable
                        && flash_we_r;

assign data_ovr = (cart_enable | base_enable | flash_ovr) & ~bs_page_enable;


reg [9:0] bs_page0;
reg [9:0] bs_page1;

reg [8:0] bs_page0_offset;
reg [8:0] bs_page1_offset;
reg [4:0] bs_stb0_offset;
reg [4:0] bs_stb1_offset;

wire bs_sta0_en = base_addr == 5'h0a;
wire bs_stb0_en = base_addr == 5'h0b;
wire bs_page0_en = base_addr == 5'h0c;

wire bs_sta1_en = base_addr == 5'h10;
wire bs_stb1_en = base_addr == 5'h11;
wire bs_page1_en = base_addr == 5'h12;

assign bs_page_enable = base_enable & ((|bs_page0 & (bs_page0_en | bs_sta0_en | bs_stb0_en))
                                      |(|bs_page1 & (bs_page1_en | bs_sta1_en | bs_stb1_en)));

assign bs_page_out = (bs_page0_en | bs_sta0_en | bs_stb0_en) ? bs_page0 : bs_page1;

assign bs_page_offset = bs_sta0_en ? 9'h032
                      : bs_stb0_en ? (9'h034 + bs_stb0_offset)
                      : bs_sta1_en ? 9'h032
                      : bs_stb1_en ? (9'h034 + bs_stb1_offset)
                      : (9'h048 + (bs_page0_en ? bs_page0_offset : bs_page1_offset));

reg [1:0] pgm_we_sreg;
always @(posedge clkin) pgm_we_sreg <= {pgm_we_sreg[0], pgm_we};
wire pgm_we_rising = (pgm_we_sreg[1:0] == 2'b01);

reg [14:0] regs_tmpr;
reg [14:0] regs_outr;
reg [7:0] reg_data_outr;

// $2188-$219F registers in LUT RAM, one port: the clear on reading $218D/$2193
// and the OR into them on reading $218B/$2191 go through the same address.
// $2188 and $218E also live in registers for the page writes to $2189/$218F.
integer i;
reg [7:0] base_regs[31:0];
initial for (i = 0; i < 32; i = i + 1) base_regs[i] = (i == 5'h0a || i == 5'h10) ? 8'h01 : 8'h00;

reg [7:0] base_reg08, base_reg0e;
reg [4:0] bsx_counter;
reg [7:0] flash_vendor_data[7:0];

assign regs_out = regs_outr;
assign reg_data_out = reg_data_outr;

wire base_rd_end = reg_oe_rising & base_enable;
wire base_rmw = base_rd_end & ((base_addr == 5'h0b) | (base_addr == 5'h11));
wire [4:0] base_ram_addr = base_rmw ? (base_addr[4] ? 5'h13 : 5'h0d) : base_addr;
wire [7:0] base_ram_q = base_regs[base_ram_addr];
// the branches of the register update below that write a register
wire base_ram_clr = ~base_rd_end & reg_oe_falling & ~cart_enable & base_enable
                    & ((base_addr == 5'h0d) | (base_addr == 5'h13));
wire base_ram_wr = ~base_rd_end & ~reg_oe_falling & ~pgm_we_rising & ~(reg_we_rising & cart_enable)
                   & reg_we_rising & base_enable
                   & (base_addr != 5'h0b) & (base_addr != 5'h0c) & (base_addr != 5'h11) & (base_addr != 5'h12);
wire base_ram_we = base_rmw | base_ram_clr | base_ram_wr;
wire [7:0] base_ram_d = base_rmw ? (base_ram_q | reg_data_in) : base_ram_clr ? 8'h00 : reg_data_in;
always @(posedge clkin) begin
  if(base_ram_we) base_regs[base_ram_addr] <= base_ram_d;
end

// The time registers read through $218C/$2192 as binary, selected by page 1's
// offset. One converter works on the field that offset selects, in three
// stages: the digits, then digit pair and century, then the sum. The offset
// moves at the end of a read of $2192 and on writes to $218F and $2192; the
// next read starts at least five clocks later (from SNES_RD_end, and a write
// ends well before the next cycle's /RD), and the value is ready after three.
reg [3:0] conv_lo, conv_hi;
reg conv_year;
reg [7:0] conv_pair, conv_base, conv_val;
// century and its low byte times 100: the time changes once a second
reg [7:0] conv_century, conv_century100;
always @(posedge clkin) begin
  conv_century <= rtc_data[51:48] + (rtc_data[55:52] << 3) + (rtc_data[55:52] << 1);
  conv_century100 <= (conv_century << 6) + (conv_century << 5) + (conv_century << 2);
end
always @(posedge clkin) begin
  conv_year <= 1'b0;
  case (bs_page1_offset)
    4: {conv_hi, conv_lo} <= 8'h03;
    5, 6: {conv_hi, conv_lo} <= 8'h01;
    10: {conv_hi, conv_lo} <= rtc_data[7:0];
    11: {conv_hi, conv_lo} <= rtc_data[15:8];
    12, 17: {conv_hi, conv_lo} <= rtc_data[23:16];
    13: {conv_hi, conv_lo} <= {4'b0, rtc_data[59:56]};
    14: {conv_hi, conv_lo} <= rtc_data[31:24];
    15: {conv_hi, conv_lo} <= rtc_data[39:32];
    16: begin
      {conv_hi, conv_lo} <= rtc_data[47:40];
      conv_year <= 1'b1;
    end
    default: {conv_hi, conv_lo} <= 8'h00;
  endcase
  conv_pair <= conv_lo + (conv_hi << 3) + (conv_hi << 1);
  conv_base <= conv_year ? conv_century100 : 8'h00;
  conv_val <= conv_base + conv_pair;
end

initial begin
  regs_tmpr <= 15'b000101111101100;
  regs_outr <= 15'b000101111101100;
  bsx_counter <= 0;
  base_reg08 <= 8'h00;
  base_reg0e <= 8'h00;
  flash_vendor_data[3'h0] <= 8'h4d;
  flash_vendor_data[3'h1] <= 8'h00;
  flash_vendor_data[3'h2] <= 8'h50;
  flash_vendor_data[3'h3] <= 8'h00;
  flash_vendor_data[3'h4] <= 8'h00;
  flash_vendor_data[3'h5] <= 8'h00;
  flash_vendor_data[3'h6] <= 8'h1a;
  flash_vendor_data[3'h7] <= 8'h00;
  flash_ovr_r <= 1'b0;
  flash_we_r <= 1'b0;
  bs_page0 <= 10'h0;
  bs_page1 <= 10'h0;
  bs_page0_offset <= 9'h0;
  bs_page1_offset <= 9'h0;
  bs_stb0_offset <= 5'h00;
  bs_stb1_offset <= 5'h00;
end

always @(posedge clkin) begin
  if(reg_oe_rising && base_enable) begin
    case(base_addr)
      5'h0b: bs_stb0_offset <= bs_stb0_offset + 1;
      5'h0c: bs_page0_offset <= bs_page0_offset + 1;
      5'h11: bs_stb1_offset <= bs_stb1_offset + 1;
      5'h12: bs_page1_offset <= bs_page1_offset + 1;
    endcase
  end else if(reg_oe_falling) begin
    if(cart_enable)
      reg_data_outr <= {regs_outr[reg_addr], 7'b0};
    else if(base_enable) begin
      case(base_addr)
        5'h0c, 5'h12: begin
          reg_data_outr <= conv_val;
        end
        default:
          reg_data_outr <= base_ram_q;
      endcase
    end else if (flash_enable) begin
      casex (flash_addr)
        16'b1111111100000xxx:
          reg_data_outr <= flash_status_r ? 8'h80 : flash_vendor_data[flash_addr&16'h0007];
        16'b1111111100001xxx,
        16'b11111111000100xx:
          reg_data_outr <= flash_status_r ? 8'h80 : 8'h00;
        default:
          reg_data_outr <= 8'h80;
      endcase
    end
  end else if(pgm_we_rising) begin
    regs_tmpr[8:1] <= (regs_tmpr[8:1] | reg_set_bits[7:0]) & ~reg_reset_bits[7:0];
    regs_outr[8:1] <= (regs_outr[8:1] | reg_set_bits[7:0]) & ~reg_reset_bits[7:0];
  end else if(reg_we_rising && cart_enable) begin
    if(reg_addr == 4'he)
      regs_outr <= regs_tmpr;
    else begin
      regs_tmpr[reg_addr] <= reg_data_in[7];
      if(reg_addr == 4'h1) regs_outr[reg_addr] <= reg_data_in[7];
    end
  end else if(reg_we_rising && base_enable) begin
    case(base_addr)
      5'h08: base_reg08 <= reg_data_in;
      5'h09: begin
        bs_page0 <= {reg_data_in[1:0], base_reg08};
        bs_page0_offset <= 9'h00;
      end
      5'h0b: begin
        bs_stb0_offset <= 5'h00;
      end
      5'h0c: begin
        bs_page0_offset <= 9'h00;
      end
      5'h0e: base_reg0e <= reg_data_in;
      5'h0f: begin
        bs_page1 <= {reg_data_in[1:0], base_reg0e};
        bs_page1_offset <= 9'h00;
      end
      5'h11: begin
        bs_stb1_offset <= 5'h00;
      end
      5'h12: begin
        bs_page1_offset <= 9'h00;
      end
    endcase
  end else if(reg_we_rising && flash_enable && regs_outr[4'hc]) begin
    flash_we_r <= 0;
    case(flash_addr)
      16'h0000: begin
        flash_cmd0 <= reg_data_in;
        if((flash_cmd0 == 8'h72 && reg_data_in == 8'h75) & ~flash_we_r) begin
          flash_ovr_r <= 1;
          flash_status_r <= 0;
        end else if((reg_data_in == 8'hff) & ~flash_we_r) begin
          flash_ovr_r <= 0;
          flash_we_r <= 0;
        end else if(reg_data_in[7:1] == 7'b0111000 || ((flash_cmd0 == 8'h38 && reg_data_in == 8'hd0) & ~flash_we_r)) begin
          flash_ovr_r <= 1;
          flash_status_r <= 1;
        end else if((reg_data_in == 8'h10) & ~flash_we_r) begin
          flash_ovr_r <= 1;
          flash_status_r <= 1;
          flash_we_r <= 1;
        end
      end
    endcase
  end
end
`endif

endmodule