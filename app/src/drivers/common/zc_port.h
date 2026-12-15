/**
 * ZCraft 模块驱动库 · 平台移植层
 * --------------------------------------------------------------
 * 使用方法：在工程的全局宏定义（Keil: Options → C/C++ → Define）里
 * 选择且只选择一个平台：
 *   ZC_PLATFORM_HAL   —— STM32 HAL 库（CubeMX 工程）
 *   ZC_PLATFORM_STD   —— STM32F10x 标准外设库
 *   ZC_PLATFORM_C51   —— 51 单片机（Keil C51，STC89C52 / STC8 等）
 * 然后修改下面"系统时钟"相关的宏，并在各模块的 .h 文件里修改引脚。
 */
#ifndef ZC_PORT_H
#define ZC_PORT_H

/* ---------------- 通用类型（C51 没有 stdint.h） ---------------- */
typedef unsigned char  zc_u8;
typedef signed char    zc_s8;
typedef unsigned short zc_u16;
typedef signed short   zc_s16;
#if defined(ZC_PLATFORM_HOST) && defined(ZC_HOST_EXACT32)
/* 仅主机测试：64 位电脑上 long 是 64 位，用这个开关模拟单片机的 32 位运算（检查溢出） */
typedef unsigned int   zc_u32;
typedef signed int     zc_s32;
#else
typedef unsigned long  zc_u32;
typedef signed long    zc_s32;
#endif

#if defined(ZC_PLATFORM_HAL)
    /* 按芯片修改，例如 stm32f1xx_hal.h / stm32f4xx_hal.h */
    #include "stm32f1xx_hal.h"
    typedef GPIO_TypeDef *zc_port_t;
    #define ZC_PIN_SET(port, pin)    HAL_GPIO_WritePin((port), (pin), GPIO_PIN_SET)
    #define ZC_PIN_CLR(port, pin)    HAL_GPIO_WritePin((port), (pin), GPIO_PIN_RESET)
    #define ZC_PIN_READ(port, pin)   (HAL_GPIO_ReadPin((port), (pin)) == GPIO_PIN_SET)
    #define ZC_IRQ_DISABLE()         __disable_irq()
    #define ZC_IRQ_ENABLE()          __enable_irq()

#elif defined(ZC_PLATFORM_STD)
    #include "stm32f10x.h"
    typedef GPIO_TypeDef *zc_port_t;
    #define ZC_PIN_SET(port, pin)    ((port)->BSRR = (pin))
    #define ZC_PIN_CLR(port, pin)    ((port)->BRR = (pin))
    #define ZC_PIN_READ(port, pin)   (((port)->IDR & (pin)) != 0)
    #define ZC_IRQ_DISABLE()         __disable_irq()
    #define ZC_IRQ_ENABLE()          __enable_irq()

#elif defined(ZC_PLATFORM_C51)
    #include <reg52.h>              /* STC8 系列改成 "stc8h.h" */
    #include <intrins.h>
    #define ZC_CODE code            /* 常量表放到 ROM，节省 RAM */
    /* 51 平台的引脚在各模块 .h 中用 sbit 定义，这里只提供中断开关 */
    #define ZC_IRQ_DISABLE()         (EA = 0)
    #define ZC_IRQ_ENABLE()          (EA = 1)
    /* 晶振频率（Hz）与指令周期：传统 51 为 12T，STC8 等 1T 单片机改为 1 */
    #ifndef ZC_FOSC
    #define ZC_FOSC   11059200UL
    #endif
    #ifndef ZC_CLK_DIV
    #define ZC_CLK_DIV 12
    #endif

#elif defined(ZC_PLATFORM_HOST)
    /* 仅用于电脑上做语法检查 */
    typedef unsigned long zc_port_t;
    #define ZC_PIN_SET(port, pin)    ((void)(port), (void)(pin))
    #define ZC_PIN_CLR(port, pin)    ((void)(port), (void)(pin))
    #define ZC_PIN_READ(port, pin)   ((void)(port), (void)(pin), 1)
    #define ZC_IRQ_DISABLE()
    #define ZC_IRQ_ENABLE()
#else
    #error "请在全局宏定义里选择平台：ZC_PLATFORM_HAL / ZC_PLATFORM_STD / ZC_PLATFORM_C51"
#endif

#ifndef ZC_CODE
#define ZC_CODE
#endif

/* ---------------- 延时与计时 ---------------- */
void   zc_port_init(void);          /* 上电调用一次：STM32 打开 DWT 计数器；51 配置定时器 0 */
void   zc_delay_us(zc_u16 us);
void   zc_delay_ms(zc_u16 ms);
/* 微秒计时（用于测量脉宽，最长约 65 ms） */
void   zc_timer_start(void);
zc_u16 zc_timer_us(void);

#endif
