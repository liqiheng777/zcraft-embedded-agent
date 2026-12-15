#include "at24c02.h"
#include "soft_i2c.h"

/* 写周期内器件不应答；轮询 ACK，最多约 10 ms */
static zc_u8 wait_ready(void)
{
    zc_u8 i, ok;
    for (i = 0; i < 20; i++) {
        i2c_start();
        ok = i2c_write_byte(AT24_ADDR << 1);
        i2c_stop();
        if (ok) { return 1; }
        zc_delay_us(500);
    }
    return 0;
}

zc_u8 at24_init(void)
{
    i2c_init();
    return wait_ready();
}

zc_u8 at24_write(zc_u16 addr, const zc_u8 *buf, zc_u16 len)
{
    zc_u16 n;
    zc_u8 ok;
    if ((zc_u32)addr + len > AT24_SIZE) { return 0; }
    while (len) {
        n = AT24_PAGE - (addr % AT24_PAGE);       /* 不能跨页：跨页会回卷覆盖本页开头 */
        if (n > len) { n = len; }
        i2c_start();
        ok = i2c_write_byte(AT24_ADDR << 1);
        if (ok) { ok = i2c_write_byte((zc_u8)addr); }
        while (ok && n) { ok = i2c_write_byte(*buf++); n--; addr++; len--; }
        i2c_stop();
        if (!ok || !wait_ready()) { return 0; }
    }
    return 1;
}

zc_u8 at24_read(zc_u16 addr, zc_u8 *buf, zc_u16 len)
{
    zc_u16 i;
    if ((zc_u32)addr + len > AT24_SIZE) { return 0; }
    i2c_start();
    if (!i2c_write_byte(AT24_ADDR << 1) || !i2c_write_byte((zc_u8)addr)) { i2c_stop(); return 0; }
    i2c_start();
    if (!i2c_write_byte((AT24_ADDR << 1) | 1)) { i2c_stop(); return 0; }
    for (i = 0; i < len; i++) { buf[i] = i2c_read_byte(i + 1 < len); }
    i2c_stop();
    return 1;
}
