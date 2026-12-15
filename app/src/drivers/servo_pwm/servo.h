/**
 * SG90 / MG996R 舵机驱动（STM32 HAL，定时器 PWM）
 * CubeMX 配置（以 72 MHz、TIM3_CH1 = PA6 为例）：
 *   TIM3 → Channel1: PWM Generation CH1；Prescaler = 71；Counter Period = 19999（得到 1 us 计数、20 ms 周期）
 * 接线：舵机 橙/黄-信号（PA6），红-5V（建议单独供电），棕-GND（必须与单片机共地）
 * 51 单片机：用定时器中断每 0.1 ms 计数，在 20 ms 周期内输出 0.5~2.5 ms 高电平即可
 */
#ifndef SERVO_H
#define SERVO_H
#include "zc_port.h"

#if defined(ZC_PLATFORM_HAL)
#include "tim.h"
#define SERVO_TIM       (&htim3)
#define SERVO_CHANNEL   TIM_CHANNEL_1
#define SERVO_MIN_US    500          /* 0°   对应脉宽，不同舵机略有差异 */
#define SERVO_MAX_US    2500         /* 180° 对应脉宽 */

void servo_init(void);
void servo_set_angle(zc_u8 angle);   /* 0~180 */
void servo_set_pulse_us(zc_u16 us);
#endif
#endif
