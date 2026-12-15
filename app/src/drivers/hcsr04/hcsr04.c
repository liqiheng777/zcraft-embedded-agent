#include "hcsr04.h"

#if defined(ZC_PLATFORM_C51)
    #define TRIG_H()  (SR04_TRIG = 1)
    #define TRIG_L()  (SR04_TRIG = 0)
    #define ECHO_RD() (SR04_ECHO)
#else
    #define TRIG_H()  ZC_PIN_SET(SR04_TRIG_PORT, SR04_TRIG_PIN)
    #define TRIG_L()  ZC_PIN_CLR(SR04_TRIG_PORT, SR04_TRIG_PIN)
    #define ECHO_RD() ZC_PIN_READ(SR04_ECHO_PORT, SR04_ECHO_PIN)
#endif

zc_u16 hcsr04_read_mm(void)
{
    zc_u16 t;
    TRIG_L();
    zc_delay_us(2);
    TRIG_H();
    zc_delay_us(15);
    TRIG_L();

    /* 等待 Echo 变高（最多 30 ms） */
    zc_timer_start();
    while (!ECHO_RD()) {
        if (zc_timer_us() > 30000) { return 0xFFFF; }
    }
    /* 测量高电平宽度（最多 30 ms ≈ 5 m） */
    zc_timer_start();
    while (ECHO_RD()) {
        if (zc_timer_us() > 30000) { return 0xFFFF; }
    }
    t = zc_timer_us();
    /* 声速 340 m/s：距离(mm) = t(us) * 0.17 */
    return (zc_u16)(((zc_u32)t * 17) / 100);
}
