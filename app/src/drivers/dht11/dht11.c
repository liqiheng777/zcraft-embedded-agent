#include "dht11.h"

#if defined(ZC_PLATFORM_C51)
    #define DQ_H()   (DHT_DQ = 1)
    #define DQ_L()   (DHT_DQ = 0)
    #define DQ_RD()  (DHT_DQ)
#else
    #define DQ_H()   ZC_PIN_SET(DHT_PORT, DHT_PIN)
    #define DQ_L()   ZC_PIN_CLR(DHT_PORT, DHT_PIN)
    #define DQ_RD()  ZC_PIN_READ(DHT_PORT, DHT_PIN)
#endif

/* 等待引脚变为 level，超时返回 0，否则返回等待的微秒数（至少 1） */
static zc_u16 wait_level(zc_u8 level, zc_u16 timeout_us)
{
    zc_u16 t;
    zc_timer_start();
    while ((DQ_RD() ? 1 : 0) != level) {
        t = zc_timer_us();
        if (t > timeout_us) {
            return 0;
        }
    }
    t = zc_timer_us();
    return t ? t : 1;
}

zc_u8 dht_read(dht_data_t *out)
{
    zc_u8 buf[5];
    zc_u8 i, j;
    zc_u16 high;

    /* 起始信号 */
    DQ_L();
    zc_delay_ms(DHT_TYPE_DHT22 ? 2 : 20);
    DQ_H();
    zc_delay_us(30);

    ZC_IRQ_DISABLE();
    /* 传感器应答：80us 低 + 80us 高 */
    if (!wait_level(0, 100)) { ZC_IRQ_ENABLE(); return 1; }
    if (!wait_level(1, 100)) { ZC_IRQ_ENABLE(); return 1; }
    if (!wait_level(0, 100)) { ZC_IRQ_ENABLE(); return 1; }

    for (i = 0; i < 5; i++) {
        buf[i] = 0;
        for (j = 0; j < 8; j++) {
            if (!wait_level(1, 80)) { ZC_IRQ_ENABLE(); return 2; }   /* 50us 低电平间隔 */
            zc_timer_start();
            if (!wait_level(0, 100)) { ZC_IRQ_ENABLE(); return 2; }
            high = zc_timer_us();                                   /* 高电平宽度 */
            buf[i] <<= 1;
            if (high > 45) {                                        /* 26~28us 为 0，70us 为 1 */
                buf[i] |= 1;
            }
        }
    }
    ZC_IRQ_ENABLE();
    DQ_H();

    if ((zc_u8)(buf[0] + buf[1] + buf[2] + buf[3]) != buf[4]) {
        return 3;
    }
#if DHT_TYPE_DHT22
    out->humi_x10 = (zc_u16)((buf[0] << 8) | buf[1]);
    out->temp_x10 = (zc_s16)(((buf[2] & 0x7F) << 8) | buf[3]);
    if (buf[2] & 0x80) { out->temp_x10 = -out->temp_x10; }
#else
    out->humi_x10 = (zc_u16)(buf[0] * 10 + buf[1]);
    out->temp_x10 = (zc_s16)((buf[2] & 0x7F) * 10 + (buf[3] & 0x7F));
    if (buf[3] & 0x80) { out->temp_x10 = -out->temp_x10; }
#endif
    return 0;
}
