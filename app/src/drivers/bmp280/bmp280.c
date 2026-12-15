#include "bmp280.h"
#include "soft_i2c.h"

static bmp280_calib_t cal;

static zc_u8 wreg(zc_u8 reg, zc_u8 val)
{
    zc_u8 ok;
    i2c_start();
    ok = i2c_write_byte(BMP280_ADDR << 1);
    if (ok) { ok = i2c_write_byte(reg); }
    if (ok) { ok = i2c_write_byte(val); }
    i2c_stop();
    return ok;
}

static zc_u8 rregs(zc_u8 reg, zc_u8 *buf, zc_u8 n)
{
    zc_u8 i;
    i2c_start();
    if (!i2c_write_byte(BMP280_ADDR << 1) || !i2c_write_byte(reg)) { i2c_stop(); return 0; }
    i2c_start();                                  /* 重复起始 */
    if (!i2c_write_byte((BMP280_ADDR << 1) | 1)) { i2c_stop(); return 0; }
    for (i = 0; i < n; i++) { buf[i] = i2c_read_byte(i + 1 < n); }
    i2c_stop();
    return 1;
}

#define U16LE(b, i) ((zc_u16)((zc_u16)(b)[(i) + 1] << 8 | (b)[i]))

zc_u8 bmp280_init(void)
{
    zc_u8 id, b[24];
    i2c_init();
    if (!rregs(0xD0, &id, 1) || (id != 0x58 && id != 0x60)) { return 0; }
    if (!rregs(0x88, b, 24)) { return 0; }
    cal.T1 = U16LE(b, 0);  cal.T2 = (zc_s16)U16LE(b, 2);  cal.T3 = (zc_s16)U16LE(b, 4);
    cal.P1 = U16LE(b, 6);  cal.P2 = (zc_s16)U16LE(b, 8);  cal.P3 = (zc_s16)U16LE(b, 10);
    cal.P4 = (zc_s16)U16LE(b, 12); cal.P5 = (zc_s16)U16LE(b, 14); cal.P6 = (zc_s16)U16LE(b, 16);
    cal.P7 = (zc_s16)U16LE(b, 18); cal.P8 = (zc_s16)U16LE(b, 20); cal.P9 = (zc_s16)U16LE(b, 22);
    if (!wreg(0xF5, 0xA0)) { return 0; }          /* 待机 1000 ms，关闭滤波 */
    return wreg(0xF4, 0x27);                      /* 温度 x1，气压 x1，正常模式 */
}

zc_s32 bmp280_comp_temp(const bmp280_calib_t *c, zc_s32 adc_t, zc_s32 *t_fine)
{
    zc_s32 v1, v2;
    v1 = ((((adc_t >> 3) - ((zc_s32)c->T1 << 1))) * ((zc_s32)c->T2)) >> 11;
    v2 = (((((adc_t >> 4) - ((zc_s32)c->T1)) * ((adc_t >> 4) - ((zc_s32)c->T1))) >> 12) * ((zc_s32)c->T3)) >> 14;
    *t_fine = v1 + v2;
    return (*t_fine * 5 + 128) >> 8;
}

zc_u32 bmp280_comp_press(const bmp280_calib_t *c, zc_s32 adc_p, zc_s32 t_fine)
{
    zc_s32 v1, v2;
    zc_u32 p;
    v1 = (t_fine >> 1) - (zc_s32)64000;
    v2 = (((v1 >> 2) * (v1 >> 2)) >> 11) * ((zc_s32)c->P6);
    v2 = v2 + ((v1 * ((zc_s32)c->P5)) << 1);
    v2 = (v2 >> 2) + (((zc_s32)c->P4) << 16);
    v1 = (((c->P3 * (((v1 >> 2) * (v1 >> 2)) >> 13)) >> 3) + ((((zc_s32)c->P2) * v1) >> 1)) >> 18;
    v1 = ((((32768 + v1)) * ((zc_s32)c->P1)) >> 15);
    if (v1 == 0) { return 0; }                    /* 避免除以 0 */
    p = (((zc_u32)(((zc_s32)1048576) - adc_p) - (v2 >> 12))) * 3125;
    if (p < 0x80000000UL) { p = (p << 1) / ((zc_u32)v1); }
    else { p = (p / (zc_u32)v1) * 2; }
    v1 = (((zc_s32)c->P9) * ((zc_s32)(((p >> 3) * (p >> 3)) >> 13))) >> 12;
    v2 = (((zc_s32)(p >> 2)) * ((zc_s32)c->P8)) >> 13;
    return (zc_u32)((zc_s32)p + ((v1 + v2 + c->P7) >> 4));
}

zc_u8 bmp280_read(zc_s32 *temp_x100, zc_u32 *press_pa)
{
    zc_u8 b[6];
    zc_s32 adc_p, adc_t, t_fine;
    if (!rregs(0xF7, b, 6)) { return 0; }
    adc_p = ((zc_s32)b[0] << 12) | ((zc_s32)b[1] << 4) | (b[2] >> 4);
    adc_t = ((zc_s32)b[3] << 12) | ((zc_s32)b[4] << 4) | (b[5] >> 4);
    if (adc_t == 0x80000) { return 0; }           /* 复位值：还没有完成第一次测量 */
    *temp_x100 = bmp280_comp_temp(&cal, adc_t, &t_fine);
    *press_pa = bmp280_comp_press(&cal, adc_p, t_fine);
    return 1;
}
