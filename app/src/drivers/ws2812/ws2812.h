/**
 * WS2812B 灯珠驱动（STM32 HAL，定时器 PWM + DMA）
 * CubeMX 配置（72 MHz 示例，TIM1_CH1 = PA8）：
 *   TIM1 → Channel1 PWM Generation；Prescaler = 0；Counter Period = 89（72MHz/90 = 800 kHz）
 *   DMA Settings：添加 TIM1_CH1，Direction = Memory To Peripheral，Data Width：Peripheral = Half Word，Memory = Half Word
 *   主频为 168 MHz（F407 的 TIM1）时：Counter Period = 209，并相应修改 WS_T0H / WS_T1H
 * 接线：DIN-PA8（3.3V 驱动多数灯带可用，不稳定时加 74HCT245 电平转换），5V 单独供电，共地
 */
#ifndef WS2812_H
#define WS2812_H
#include "zc_port.h"

#if defined(ZC_PLATFORM_HAL)
#include "tim.h"
#define WS_TIM       (&htim1)
#define WS_CHANNEL   TIM_CHANNEL_1
#define WS_LED_NUM   8               /* 灯珠数量 */
#define WS_T0H       29              /* 0 码高电平 ≈ 0.4 us（ARR=89 时） */
#define WS_T1H       58              /* 1 码高电平 ≈ 0.8 us */

void ws2812_set(zc_u16 idx, zc_u8 r, zc_u8 g, zc_u8 b);
void ws2812_fill(zc_u8 r, zc_u8 g, zc_u8 b);
void ws2812_show(void);              /* 把缓冲区发送出去（DMA，非阻塞） */
#endif
#endif
