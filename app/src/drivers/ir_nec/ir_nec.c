#include "ir_nec.h"

static volatile zc_u32 ir_bits;
static volatile zc_u8  ir_count;
static volatile zc_u8  ir_state;          /* 0 等待引导码，1 接收数据 */
static volatile zc_u8  ir_ready, ir_rep;
static volatile zc_u8  ir_addr, ir_cmd;

void ir_nec_edge(zc_u16 t)
{
    /* 下降沿间隔：引导码 13.5 ms，重复码 11.25 ms，逻辑 0 1.125 ms，逻辑 1 2.25 ms */
    if (t > 12500 && t < 14500) {
        ir_state = 1; ir_count = 0; ir_bits = 0;
        return;
    }
    if (t > 10500 && t < 12000) {
        if (ir_addr || ir_cmd) { ir_rep = 1; ir_ready = 1; }
        ir_state = 0;
        return;
    }
    if (ir_state != 1) { return; }
    if (t > 900 && t < 1400) {
        ir_bits >>= 1;
    } else if (t > 2000 && t < 2600) {
        ir_bits = (ir_bits >> 1) | 0x80000000UL;
    } else {
        ir_state = 0;
        return;
    }
    if (++ir_count >= 32) {
        zc_u8 a  = (zc_u8)(ir_bits);
        zc_u8 c  = (zc_u8)(ir_bits >> 16);
        zc_u8 nc = (zc_u8)(ir_bits >> 24);
        if ((zc_u8)~c == nc) {               /* 命令码与反码校验 */
            ir_addr = a; ir_cmd = c; ir_rep = 0; ir_ready = 1;
        }
        ir_state = 0;
    }
}

zc_u8 ir_nec_get(zc_u8 *addr, zc_u8 *cmd, zc_u8 *repeat)
{
    if (!ir_ready) { return 0; }
    ZC_IRQ_DISABLE();
    *addr = ir_addr; *cmd = ir_cmd; *repeat = ir_rep;
    ir_ready = 0;
    ZC_IRQ_ENABLE();
    return 1;
}
