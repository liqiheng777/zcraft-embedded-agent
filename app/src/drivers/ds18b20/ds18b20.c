#include "ds18b20.h"

#if defined(ZC_PLATFORM_C51)
    #define DQ_H()   (DS_DQ = 1)
    #define DQ_L()   (DS_DQ = 0)
    #define DQ_RD()  (DS_DQ)
#else
    #define DQ_H()   ZC_PIN_SET(DS_PORT, DS_PIN)
    #define DQ_L()   ZC_PIN_CLR(DS_PORT, DS_PIN)
    #define DQ_RD()  ZC_PIN_READ(DS_PORT, DS_PIN)
#endif

zc_u8 ds18b20_reset(void)
{
    zc_u8 present;
    DQ_L();
    zc_delay_us(500);
    DQ_H();
    zc_delay_us(70);
    present = DQ_RD() ? 0 : 1;
    zc_delay_us(430);
    return present;
}

static void write_byte(zc_u8 dat)
{
    zc_u8 i;
    for (i = 0; i < 8; i++) {
        ZC_IRQ_DISABLE();
        DQ_L();
        zc_delay_us(2);
        if (dat & 0x01) { DQ_H(); }
        zc_delay_us(60);
        DQ_H();
        ZC_IRQ_ENABLE();
        zc_delay_us(2);
        dat >>= 1;
    }
}

static zc_u8 read_byte(void)
{
    zc_u8 i, dat = 0;
    for (i = 0; i < 8; i++) {
        dat >>= 1;
        ZC_IRQ_DISABLE();
        DQ_L();
        zc_delay_us(2);
        DQ_H();
        zc_delay_us(10);
        if (DQ_RD()) { dat |= 0x80; }
        ZC_IRQ_ENABLE();
        zc_delay_us(50);
    }
    return dat;
}

void ds18b20_start(void)
{
    if (!ds18b20_reset()) { return; }
    write_byte(0xCC);       /* Skip ROM */
    write_byte(0x44);       /* Convert T */
}

zc_s16 ds18b20_read_x100(void)
{
    zc_u8 lsb, msb;
    zc_s16 raw;
    if (!ds18b20_reset()) { return -32768; }
    write_byte(0xCC);
    write_byte(0xBE);       /* Read Scratchpad */
    lsb = read_byte();
    msb = read_byte();
    raw = (zc_s16)(((zc_u16)msb << 8) | lsb);
    /* 1 LSB = 0.0625 ℃ = 6.25 / 100 */
    return (zc_s16)(((zc_s32)raw * 625) / 100);
}

zc_s16 ds18b20_get_temp_x100(void)
{
    ds18b20_start();
    zc_delay_ms(750);
    return ds18b20_read_x100();
}
