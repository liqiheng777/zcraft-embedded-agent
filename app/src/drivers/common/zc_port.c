/**
 * ZCraft 模块驱动库 · 平台移植层实现
 * STM32：使用 Cortex-M3/M4 的 DWT 周期计数器实现微秒级延时（不占用定时器）
 * 51：使用定时器 0 方式 1 计时；微秒延时为近似值
 */
#include "zc_port.h"

#if defined(ZC_PLATFORM_HAL) || defined(ZC_PLATFORM_STD)

#define ZC_DWT_CTRL    (*(volatile zc_u32 *)0xE0001000UL)
#define ZC_DWT_CYCCNT  (*(volatile zc_u32 *)0xE0001004UL)
#define ZC_DEMCR       (*(volatile zc_u32 *)0xE000EDFCUL)

static zc_u32 zc_t0;

void zc_port_init(void)
{
    ZC_DEMCR |= (1UL << 24);      /* TRCENA */
    ZC_DWT_CYCCNT = 0;
    ZC_DWT_CTRL |= 1UL;           /* CYCCNTENA */
}

void zc_delay_us(zc_u16 us)
{
    zc_u32 start = ZC_DWT_CYCCNT;
    zc_u32 ticks = (SystemCoreClock / 1000000UL) * us;
    while ((ZC_DWT_CYCCNT - start) < ticks) { }
}

void zc_delay_ms(zc_u16 ms)
{
    while (ms--) {
        zc_delay_us(1000);
    }
}

void zc_timer_start(void)
{
    zc_t0 = ZC_DWT_CYCCNT;
}

zc_u16 zc_timer_us(void)
{
    zc_u32 us = (ZC_DWT_CYCCNT - zc_t0) / (SystemCoreClock / 1000000UL);
    return (us > 65535UL) ? 65535U : (zc_u16)us;
}

#elif defined(ZC_PLATFORM_C51)

void zc_port_init(void)
{
    TMOD &= 0xF0;
    TMOD |= 0x01;                 /* 定时器 0，方式 1，16 位 */
}

/* 粗略的微秒延时：12T@11.0592MHz 时一个机器周期约 1.085 us */
void zc_delay_us(zc_u16 us)
{
#if (ZC_CLK_DIV == 12)
    while (us >= 2) {             /* 循环一次约 2 us */
        us -= 2;
    }
#else
    while (us--) {                /* 1T 单片机：按主频补 _nop_() */
        _nop_(); _nop_(); _nop_(); _nop_(); _nop_(); _nop_();
        _nop_(); _nop_(); _nop_(); _nop_(); _nop_(); _nop_();
    }
#endif
}

void zc_delay_ms(zc_u16 ms)
{
    zc_u16 i;
    while (ms--) {
        for (i = 0; i < (zc_u16)(ZC_FOSC / ZC_CLK_DIV / 1000UL / 9UL); i++) { }
    }
}

void zc_timer_start(void)
{
    TR0 = 0;
    TH0 = 0;
    TL0 = 0;
    TF0 = 0;
    TR0 = 1;
}

zc_u16 zc_timer_us(void)
{
    zc_u32 ticks;
    TR0 = 0;
    ticks = ((zc_u32)TH0 << 8) | TL0;
    TR0 = 1;
    /* 每个计数 = ZC_CLK_DIV / ZC_FOSC 秒 */
    return (zc_u16)(ticks * ZC_CLK_DIV / (ZC_FOSC / 1000000UL));
}

#elif defined(ZC_PLATFORM_HOST)
void   zc_port_init(void) {}
void   zc_delay_us(zc_u16 us) { (void)us; }
void   zc_delay_ms(zc_u16 ms) { (void)ms; }
void   zc_timer_start(void) {}
zc_u16 zc_timer_us(void) { return 0; }
#endif
