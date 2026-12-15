#include "bh1750.h"
#include "soft_i2c.h"

static zc_u8 cmd(zc_u8 c)
{
    zc_u8 ok;
    i2c_start();
    ok = i2c_write_byte(BH1750_ADDR << 1);
    if (ok) { ok = i2c_write_byte(c); }
    i2c_stop();
    return ok;
}

zc_u8 bh1750_init(void)
{
    i2c_init();
    if (!cmd(0x01)) { return 0; }   /* 上电 */
    return cmd(0x10);               /* 连续高分辨率模式（1 lx，120 ms） */
}

zc_u16 bh1750_read_lux(void)
{
    zc_u8 h, l;
    i2c_start();
    if (!i2c_write_byte((BH1750_ADDR << 1) | 1)) { i2c_stop(); return 0xFFFF; }
    h = i2c_read_byte(1);
    l = i2c_read_byte(0);
    i2c_stop();
    return (zc_u16)((((zc_u32)h << 8) | l) * 10 / 12);
}
