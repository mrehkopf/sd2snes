`timescale 1ns / 1ps
//////////////////////////////////////////////////////////////////////////////////
// Company:
// Engineer:
//
// Create Date:    23:32:12 01/08/2011
// Design Name:
// Module Name:    rtc_srtc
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
`ifdef MK2
  `define SECOND_PERIOD 24000000
`else
  `define SECOND_PERIOD 8000000
`endif
module rtc (
  input clkin,
  input pgm_we,
  input [55:0] rtc_data_in,
  input we1,
  input [59:0] rtc_data_in1,
  output [59:0] rtc_data
);

reg [59:0] rtc_data_r;
reg [59:0] rtc_data_out_r;

reg [1:0] pgm_we_sreg;
always @(posedge clkin) pgm_we_sreg <= {pgm_we_sreg[0], pgm_we};
wire pgm_we_rising = (pgm_we_sreg[1:0] == 2'b01);

reg [2:0] we1_sreg;
always @(posedge clkin) we1_sreg <= {we1_sreg[1:0], we1};
wire we1_rising = (we1_sreg[2:1] == 2'b01);

// SECOND_PERIOD fits in 25 bits
reg [24:0] tick_cnt;

always @(posedge clkin) begin
  tick_cnt <= tick_cnt + 1;
  if((tick_cnt == `SECOND_PERIOD) || pgm_we_rising) tick_cnt <= 0;
end

assign rtc_data = rtc_data_out_r;

reg [31:0] rtc_state;
reg carry;

reg [3:0] dom1[11:0];
reg [3:0] dom10[11:0];
reg [3:0] month;
reg [1:0] year;

reg [4:0] dow_day;
reg [3:0] dow_month;
reg [6:0] dow_year1;
reg [6:0] dow_year100;
reg [15:0] dow_tmp;

parameter [31:0]
  STATE_SEC1     = 32'b00000000000000000000000000000001,
  STATE_SEC10    = 32'b00000000000000000000000000000010,
  STATE_MIN1     = 32'b00000000000000000000000000000100,
  STATE_MIN10    = 32'b00000000000000000000000000001000,
  STATE_HOUR1    = 32'b00000000000000000000000000010000,
  STATE_HOUR10   = 32'b00000000000000000000000000100000,
  STATE_DAY1     = 32'b00000000000000000000000001000000,
  STATE_DAY10    = 32'b00000000000000000000000010000000,
  STATE_MON1     = 32'b00000000000000000000000100000000,
  STATE_MON10    = 32'b00000000000000000000001000000000,
  STATE_YEAR1    = 32'b00000000000000000000010000000000,
  STATE_YEAR10   = 32'b00000000000000000000100000000000,
  STATE_YEAR100  = 32'b00000000000000000001000000000000,
  STATE_YEAR1000 = 32'b00000000000000000010000000000000,
  STATE_DOW0_0   = 32'b00000000000000000100000000000000,
  STATE_DOW0_1   = 32'b00000000000000001000000000000000,
  STATE_DOW0_2   = 32'b00000000000000010000000000000000,
  STATE_DOW1_0_0 = 32'b00000000000000100000000000000000,
  STATE_DOW1_0_1 = 32'b00000000000001000000000000000000,
  STATE_DOW1_0_2 = 32'b00000000000010000000000000000000,
  STATE_DOW1_0_3 = 32'b00000000000100000000000000000000,
  STATE_DOW1_0_4 = 32'b00000000001000000000000000000000,
  STATE_DOW1_1_0 = 32'b00000000010000000000000000000000,
  STATE_DOW1_1_1 = 32'b00000000100000000000000000000000,
  STATE_DOW1_1_2 = 32'b00000001000000000000000000000000,
  STATE_DOW1_1_3 = 32'b00000010000000000000000000000000,
  STATE_DOW2     = 32'b00000100000000000000000000000000,
  STATE_DOW3     = 32'b00001000000000000000000000000000,
  STATE_DOW4     = 32'b00010000000000000000000000000000,
  STATE_DOW5     = 32'b00100000000000000000000000000000,
  STATE_LATCH    = 32'b01000000000000000000000000000000,
  STATE_IDLE     = 32'b10000000000000000000000000000000;

initial begin
  rtc_state = STATE_IDLE;
  dom1[0] = 1; dom10[0] = 3;
  dom1[1] = 8; dom10[1] = 2;
  dom1[2] = 1; dom10[2] = 3;
  dom1[3] = 0; dom10[3] = 3;
  dom1[4] = 1; dom10[4] = 3;
  dom1[5] = 0; dom10[5] = 3;
  dom1[6] = 1; dom10[6] = 3;
  dom1[7] = 1; dom10[7] = 3;
  dom1[8] = 0; dom10[8] = 3;
  dom1[9] = 1; dom10[9] = 3;
  dom1[10] = 0; dom10[10] = 3;
  dom1[11] = 1; dom10[11] = 3;
  month = 0;
  rtc_data_r = 60'h220110301000000;
  tick_cnt = 0;
end

wire is_leapyear_feb = (month == 1) && (year[1:0] == 2'b00);

// Day of week: dow_tmp sums
//   (83 * m) >> 5 + day + y + y / 4 - c + c / 4
// with y the year and c the century, both one less in January and February
// (of a year 00 for c), through one adder, one term per state of the DOW1
// branch and DOW2. y = 100 * c + the year in the century comes from a
// multiplier.
wire dow_jf = |(rtc_state & (STATE_DOW1_0_0 | STATE_DOW1_0_1 | STATE_DOW1_0_2 | STATE_DOW1_0_3 | STATE_DOW1_0_4));
wire [6:0] dow_c = dow_year100 - (dow_jf & (dow_year1 == 7'd0));
wire [13:0] dow_y = dow_year100 * 7'd100
                    + (dow_jf ? {{7{dow_year1 == 7'd0}}, dow_year1 - 7'd1} : {7'd0, dow_year1});
reg [5:0] dow_m;
always @* begin
  case(dow_month)
    4'd0: dow_m = 6'd0;   4'd1: dow_m = 6'd2;   4'd2: dow_m = 6'd5;   4'd3: dow_m = 6'd7;
    4'd4: dow_m = 6'd10;  4'd5: dow_m = 6'd12;  4'd6: dow_m = 6'd15;  4'd7: dow_m = 6'd18;
    4'd8: dow_m = 6'd20;  4'd9: dow_m = 6'd23;  4'd10: dow_m = 6'd25; 4'd11: dow_m = 6'd28;
    4'd12: dow_m = 6'd31; 4'd13: dow_m = 6'd33; 4'd14: dow_m = 6'd36; default: dow_m = 6'd38;
  endcase
end
reg [15:0] dow_add;
always @* begin
  case(rtc_state)
    STATE_DOW1_0_0, STATE_DOW1_1_0: dow_add = ~{9'h000, dow_c};   // + 1 below, after the day
    STATE_DOW1_0_1, STATE_DOW1_1_1: dow_add = {2'b00, dow_y};
    STATE_DOW1_0_2, STATE_DOW1_1_2: dow_add = {4'h0, dow_y[13:2]};
    STATE_DOW1_0_3, STATE_DOW1_1_3: dow_add = {11'h000, dow_c[6:2]};
    STATE_DOW2: dow_add = {10'h000, dow_m};
    STATE_DOW4: dow_add = -16'd7;
    default: dow_add = 16'h0000;
  endcase
end
wire dow_first = |(rtc_state & (STATE_DOW1_0_0 | STATE_DOW1_1_0));
wire [15:0] dow_sum = (dow_first ? {11'h000, dow_day} : dow_tmp) + dow_add + dow_first;

always @(posedge clkin) begin
  if(!tick_cnt) begin
    rtc_state <= STATE_SEC1;
  end else begin
    case (rtc_state)
      STATE_SEC1:
        rtc_state <= STATE_SEC10;
      STATE_SEC10:
        rtc_state <= STATE_MIN1;
      STATE_MIN1:
        rtc_state <= STATE_MIN10;
      STATE_MIN10:
        rtc_state <= STATE_HOUR1;
      STATE_HOUR1:
        rtc_state <= STATE_HOUR10;
      STATE_HOUR10:
        rtc_state <= STATE_DAY1;
      STATE_DAY1:
        rtc_state <= STATE_DAY10;
      STATE_DAY10:
        rtc_state <= STATE_MON1;
      STATE_MON1:
        rtc_state <= STATE_MON10;
      STATE_MON10:
        rtc_state <= STATE_YEAR1;
      STATE_YEAR1:
        rtc_state <= STATE_YEAR10;
      STATE_YEAR10:
        rtc_state <= STATE_YEAR100;
      STATE_YEAR100:
        rtc_state <= STATE_YEAR1000;
      STATE_YEAR1000:
        rtc_state <= STATE_DOW0_0;
      STATE_DOW0_0:
        rtc_state <= STATE_DOW0_1;
      STATE_DOW0_1:
        rtc_state <= STATE_DOW0_2;
      STATE_DOW0_2:
        if(dow_month <= 2)
          rtc_state <= STATE_DOW1_0_0;
        else
          rtc_state <= STATE_DOW1_1_0;
      STATE_DOW1_0_0:
          rtc_state <= STATE_DOW1_0_1;
      STATE_DOW1_0_1:
          rtc_state <= STATE_DOW1_0_2;
      STATE_DOW1_0_2:
          rtc_state <= STATE_DOW1_0_3;
      STATE_DOW1_0_3:
          rtc_state <= STATE_DOW1_0_4;
      STATE_DOW1_1_0:
          rtc_state <= STATE_DOW1_1_1;
      STATE_DOW1_1_1:
          rtc_state <= STATE_DOW1_1_2;
      STATE_DOW1_1_2:
          rtc_state <= STATE_DOW1_1_3;
      STATE_DOW1_0_4,
      STATE_DOW1_1_3:
        rtc_state <= STATE_DOW2;
      STATE_DOW2:
        rtc_state <= STATE_DOW3;
      STATE_DOW3:
        rtc_state <= STATE_DOW4;
      STATE_DOW4:
        if(dow_tmp > 13)
          rtc_state <= STATE_DOW4;
        else
          rtc_state <= STATE_DOW5;
      STATE_DOW5:
        rtc_state <= STATE_LATCH;
      STATE_LATCH:
        rtc_state <= STATE_IDLE;
      default:
        rtc_state <= STATE_IDLE;
    endcase
  end
end

always @(posedge clkin) begin
  if(pgm_we_rising) begin
    rtc_data_r[55:0] <= rtc_data_in;
  end else if (we1_rising) begin
    rtc_data_r <= rtc_data_in1;
  end else begin
    case(rtc_state)
      STATE_SEC1: begin
        if(rtc_data_r[3:0] == 9) begin
          rtc_data_r[3:0] <= 0;
          carry <= 1;
        end else begin
          rtc_data_r[3:0] <= rtc_data_r[3:0] + 1;
          carry <= 0;
        end
      end
      STATE_SEC10: begin
        if(carry) begin
          if(rtc_data_r[7:4] == 5) begin
            rtc_data_r[7:4] <= 0;
            carry <= 1;
          end else begin
            rtc_data_r[7:4] <= rtc_data_r[7:4] + 1;
            carry <= 0;
          end
        end
      end
      STATE_MIN1: begin
        if(carry) begin
          if(rtc_data_r[11:8] == 9) begin
            rtc_data_r[11:8] <= 0;
            carry <= 1;
          end else begin
            rtc_data_r[11:8] <= rtc_data_r[11:8] + 1;
            carry <= 0;
          end
        end
      end
      STATE_MIN10: begin
        if(carry) begin
          if(rtc_data_r[15:12] == 5) begin
            rtc_data_r[15:12] <= 0;
            carry <= 1;
          end else begin
            rtc_data_r[15:12] <= rtc_data_r[15:12] + 1;
            carry <= 0;
          end
        end
      end
      STATE_HOUR1: begin
        if(carry) begin
          if(rtc_data_r[23:20] == 2 && rtc_data_r[19:16] == 3) begin
            rtc_data_r[19:16] <= 0;
            carry <= 1;
          end else if (rtc_data_r[19:16] == 9) begin
            rtc_data_r[19:16] <= 0;
            carry <= 1;
         end else begin
            rtc_data_r[19:16] <= rtc_data_r[19:16] + 1;
            carry <= 0;
          end
        end
      end
      STATE_HOUR10: begin
        if(carry) begin
          if(rtc_data_r[23:20] == 2) begin
            rtc_data_r[23:20] <= 0;
            carry <= 1;
          end else begin
            rtc_data_r[23:20] <= rtc_data_r[23:20] + 1;
            carry <= 0;
          end
        end
      end
      STATE_DAY1: begin
        if(carry) begin
          if(rtc_data_r[31:28] == dom10[month]
             && rtc_data_r[27:24] == dom1[month] + is_leapyear_feb) begin
            rtc_data_r[27:24] <= 0;
            carry <= 1;
          end else if (rtc_data_r[27:24] == 9) begin
            rtc_data_r[27:24] <= 0;
            carry <= 1;
          end else begin
            rtc_data_r[27:24] <= rtc_data_r[27:24] + 1;
            carry <= 0;
          end
        end
      end
      STATE_DAY10: begin
        if(carry) begin
          if(rtc_data_r[31:28] == dom10[month]) begin
            rtc_data_r[31:28] <= 0;
            rtc_data_r[27:24] <= 1;
            carry <= 1;
          end else begin
            rtc_data_r[31:28] <= rtc_data_r[31:28] + 1;
            carry <= 0;
          end
        end
      end
      STATE_MON1: begin
        if(carry) begin
          if(rtc_data_r[39:36] == 1 && rtc_data_r[35:32] == 2) begin
            rtc_data_r[35:32] <= 1;
            carry <= 1;
          end else if (rtc_data_r[35:32] == 9) begin
            rtc_data_r[35:32] <= 0;
            carry <= 1;
          end else begin
            rtc_data_r[35:32] <= rtc_data_r[35:32] + 1;
            carry <= 0;
          end
        end
      end
      STATE_MON10: begin
        if(carry) begin
          if(rtc_data_r[39:36] == 1) begin
            rtc_data_r[39:36] <= 0;
            carry <= 1;
          end else begin
            rtc_data_r[39:36] <= rtc_data_r[39:36] + 1;
            carry <= 0;
          end
        end
      end
      STATE_YEAR1: begin
        month <= rtc_data_r[35:32] + (rtc_data_r[36] ? 10 : 0) - 1;
        if(carry) begin
          if(rtc_data_r[43:40] == 9) begin
            rtc_data_r[43:40] <= 0;
            carry <= 1;
          end else begin
            rtc_data_r[43:40] <= rtc_data_r[43:40] + 1;
            carry <= 0;
          end
        end
      end
      STATE_YEAR10: begin
        if(carry) begin
          if(rtc_data_r[47:44] == 9) begin
            rtc_data_r[47:44] <= 0;
            carry <= 1;
          end else begin
            rtc_data_r[47:44] <= rtc_data_r[47:44] + 1;
            carry <= 0;
          end
        end
      end
      STATE_YEAR100: begin
        if(carry) begin
          if(rtc_data_r[51:48] == 9) begin
            rtc_data_r[51:48] <= 0;
            carry <= 1;
          end else begin
            rtc_data_r[51:48] <= rtc_data_r[51:48] + 1;
            carry <= 0;
          end
        end
      end
      STATE_YEAR1000: begin
        if(carry) begin
          if(rtc_data_r[55:52] == 9) begin
            rtc_data_r[55:52] <= 0;
            carry <= 1;
          end else begin
            rtc_data_r[55:52] <= rtc_data_r[55:52] + 1;
            carry <= 0;
          end
        end
      end
      STATE_DOW0_0: begin
        dow_year1 <= rtc_data_r[43:40];
        dow_year100 <= rtc_data_r[51:48];
        dow_month <= month + 1;
        dow_day <= rtc_data_r[27:24];
      end
      STATE_DOW0_1: begin
        dow_year1 <= dow_year1 + (rtc_data_r[47:44] << 1);
        dow_year100 <= dow_year100 + (rtc_data_r[55:52] << 1);
        dow_day <= dow_day + (rtc_data_r[31:28] << 1);
      end
      STATE_DOW0_2: begin
        dow_year1 <= dow_year1 + (rtc_data_r[47:44] << 3);
        dow_year100 <= dow_year100 + (rtc_data_r[55:52] << 3);
        dow_day <= dow_day + (rtc_data_r[31:28] << 3);
      end
      STATE_DOW1_0_0: begin
        year <= dow_year1[1:0];
        dow_month <= dow_month + 10;
        dow_tmp <= dow_sum;
      end
      STATE_DOW1_0_4: begin
        if(dow_year1)
          dow_year1 <= dow_year1 - 1;
        else begin
          dow_year1 <= 99;
          dow_year100 <= dow_c;
        end
      end
      STATE_DOW1_1_0: begin
        year <= dow_year1[1:0];
        dow_month <= dow_month - 2;
        dow_tmp <= dow_sum;
      end
      STATE_DOW1_0_1, STATE_DOW1_0_2, STATE_DOW1_0_3,
      STATE_DOW1_1_1, STATE_DOW1_1_2, STATE_DOW1_1_3,
      STATE_DOW2: begin
        dow_tmp <= dow_sum;
      end
      // takes 7 off on every clock, the last one included, while the sum
      // is 7 or more: what is left is the remainder, 0 = Sunday
      STATE_DOW4: begin
        if(dow_tmp > 6) dow_tmp <= dow_sum;
      end
      STATE_DOW5: begin
        rtc_data_r[59:56] <= {1'b0, dow_tmp[2:0]};
      end
      STATE_LATCH: begin
        rtc_data_out_r <= rtc_data_r;
      end
    endcase
  end
end

endmodule
