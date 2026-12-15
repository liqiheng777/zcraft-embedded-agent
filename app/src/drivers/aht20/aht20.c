#include "aht20.h"
#include "soft_i2c.h"

zc_u8 aht20_crc8(const zc_u8 *buf, zc_u8 len)
{
    zc_u8 crc = 0xFF, i, b;
    for (i = 0; i < len; i++) {
        crc ^= buf[i];
        for (b = 0; b < 8; b++) { crc = (crc & 0x80) ? (zc_u8)((crc << 1) ^ 0x31) : (zc_u8)(crc << 1); }
    }
    return crc;
}

static zc_u8 write3(zc_u8 a, zc_u8 b, zc_u8 c)
{
    zc_u8 ok;
    i2c_start();
    ok = i2c_write_byte(AHT20_ADDR << 1);
    if (ok) { ok = i2c_write_byte(a); }
    if (ok) { ok = i2c_write_byte(b); }
    if (ok) { ok = i2c_write_byte(c); }
    i2c_stop();
    return ok;
}

static zc_u8 read_n(zc_u8 *buf, zc_u8 n)
{
    zc_u8 i;
    i2c_start();
    if (!i2c_write_byte((AHT20_ADDR << 1) | 1)) { i2c_stop(); return 0; }
    for (i = 0; i < n; i++) { buf[i] = i2c_read_byte(i + 1 < n); }
    i2c_stop();
    return 1;
}

zc_u8 aht20_init(void)
{
    zc_u8 st;
    i2c_init();
    if (!read_n(&st, 1)) { return 0; }
    if (!(st & 0x08)) {                       /* 未校准：发送初始化命令 */
        if (!write3(0xBE, 0x08, 0x00)) { return 0; }
        zc_delay_ms(10);
        if (!read_n(&st, 1)) { return 0; }
    }
    return (st & 0x08) ? 1 : 0;
}

zc_u8 aht20_read(zc_s16 *temp_x10, zc_u16 *humi_x10)
{
    zc_u8 d[7];
    zc_u32 rh, t;
    if (!write3(0xAC, 0x33, 0x00)) { return 0; }
    zc_delay_ms(80);
    if (!read_n(d, 7)) { return 0; }
    if (d[0] & 0x80) { return 0; }            /* 仍在测量 */
    if (aht20_crc8(d, 6) != d[6]) { return 0; }
    rh = ((zc_u32)d[1] << 12) | ((zc_u32)d[2] << 4) | (d[3] >> 4);
    t  = (((zc_u32)d[3] & 0x0F) << 16) | ((zc_u32)d[4] << 8) | d[5];
    /* RH% = rh / 2^20 * 100；T = t / 2^20 * 200 - 50。先放大 10 倍，分步计算避免 32 位溢出 */
    *humi_x10 = (zc_u16)((rh * 125UL) >> 17);            /* rh*1000/2^20 = rh*125/2^17 */
    *temp_x10 = (zc_s16)((zc_s32)((t * 125UL) >> 16) - 500); /* t*2000/2^20 = t*125/2^16 */
    return 1;
}
