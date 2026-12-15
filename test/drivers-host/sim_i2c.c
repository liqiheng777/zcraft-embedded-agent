/* 主机逻辑测试用的模拟 I2C 总线和器件（AHT20 / BMP280 / AT24C02），替代 soft_i2c.c。
 * 只验证驱动的协议顺序和数值换算，不代表真实时序或电气特性。 */
#include <stdio.h>
#include <string.h>
#include "zc_port.h"
#include "soft_i2c.h"

static int st_first, st_rw, st_addr, st_idx, st_ok;
static unsigned char wbuf[64]; static int wlen;

/* ---- AHT20 ---- */
static unsigned char aht_frame[7];
static int aht_measured;
/* ---- BMP280 ---- */
unsigned char bmp_regs[256];
static int bmp_ptr;
/* ---- AT24C02 ---- */
unsigned char eep[256];
static int eep_ptr, eep_busy;
int eep_page_violations;

void zc_delay_us(zc_u16 us) { (void)us; }
void zc_delay_ms(zc_u16 ms) { (void)ms; }

void i2c_init(void) {}
void i2c_start(void)
{
    /* 重复起始：前面写入的第一个字节是寄存器 / 存储地址 */
    if (!st_first && !st_rw && wlen >= 1) { if (st_addr == 0x76) bmp_ptr = wbuf[0]; if (st_addr == 0x50) eep_ptr = wbuf[0]; }
    st_first = 1; wlen = 0; st_idx = 0;
}
static void commit(void)
{
    if (st_addr == 0x38 && !st_rw && wlen == 3 && wbuf[0] == 0xAC) aht_measured = 1;
    if (st_addr == 0x76 && !st_rw && wlen >= 1) { bmp_ptr = wbuf[0]; if (wlen >= 2) bmp_regs[wbuf[0]] = wbuf[1]; }
    if (st_addr == 0x50 && !st_rw && wlen >= 2) {
        int base = wbuf[0], i;
        for (i = 1; i < wlen; i++) {
            int a = (base & ~7) | ((base + i - 1) & 7);   /* 真实器件：页内回卷 */
            if (((base + i - 1) & ~7) != (base & ~7)) eep_page_violations++;
            eep[a] = wbuf[i];
        }
        eep_busy = 2;                                      /* 写周期：接下来两次寻址不应答 */
    }
    if (st_addr == 0x50 && !st_rw && wlen == 1) eep_ptr = wbuf[0] + 0;
}
void i2c_stop(void) { commit(); wlen = 0; }
zc_u8 i2c_write_byte(zc_u8 d)
{
    if (st_first) {
        st_first = 0; st_addr = d >> 1; st_rw = d & 1; st_idx = 0;
        if (st_addr == 0x50 && eep_busy) { eep_busy--; st_ok = 0; return 0; }
        st_ok = (st_addr == 0x38 || st_addr == 0x76 || st_addr == 0x50);
        if (!st_rw) wlen = 0;
        return (zc_u8)st_ok;
    }
    if (wlen < 64) wbuf[wlen++] = d;
    return (zc_u8)st_ok;
}
zc_u8 i2c_read_byte(zc_u8 ack)
{
    (void)ack;
    if (st_addr == 0x38) { unsigned char v = aht_measured ? aht_frame[st_idx] : 0x18; st_idx++; return v; }
    if (st_addr == 0x76) return bmp_regs[(bmp_ptr++) & 0xFF];
    if (st_addr == 0x50) return eep[(eep_ptr++) & 0xFF];
    return 0xFF;
}

void sim_aht_set(unsigned long rh, unsigned long t, unsigned char (*crc)(const unsigned char *, unsigned char))
{
    aht_frame[0] = 0x1C;
    aht_frame[1] = (unsigned char)(rh >> 12);
    aht_frame[2] = (unsigned char)(rh >> 4);
    aht_frame[3] = (unsigned char)(((rh & 0xF) << 4) | ((t >> 16) & 0xF));
    aht_frame[4] = (unsigned char)(t >> 8);
    aht_frame[5] = (unsigned char)t;
    aht_frame[6] = crc(aht_frame, 6);
}
