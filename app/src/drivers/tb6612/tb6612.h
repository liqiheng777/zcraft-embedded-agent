/**
 * TB6612FNG 双路直流电机驱动（STM32 HAL）
 * CubeMX 配置（72 MHz 示例）：TIM2 CH1 = PA0 → PWMA，CH2 = PA1 → PWMB；
 *   Prescaler = 0，Counter Period = 3599 → PWM 20 kHz（电机不啸叫）
 * 接线：AIN1/AIN2、BIN1/BIN2、STBY 接普通推挽输出；VM 接电机电源（≤12V），VCC 接 3.3V；GND 共地
 * 注意：STBY 必须为高电平，驱动才会工作
 */
#ifndef TB6612_H
#define TB6612_H
#include "zc_port.h"

#if defined(ZC_PLATFORM_HAL)
#include "tim.h"
#define MOTOR_TIM        (&htim2)
#define MOTOR_A_CH       TIM_CHANNEL_1
#define MOTOR_B_CH       TIM_CHANNEL_2
#define MOTOR_PWM_MAX    3599
#define AIN1_PORT GPIOB
#define AIN1_PIN  GPIO_PIN_12
#define AIN2_PORT GPIOB
#define AIN2_PIN  GPIO_PIN_13
#define BIN1_PORT GPIOB
#define BIN1_PIN  GPIO_PIN_14
#define BIN2_PORT GPIOB
#define BIN2_PIN  GPIO_PIN_15
#define STBY_PORT GPIOA
#define STBY_PIN  GPIO_PIN_8

void motor_init(void);
/* speed：-1000 ~ 1000，正数正转，负数反转，0 停止 */
void motor_set(zc_u8 motor, zc_s16 speed);    /* motor: 0 = A，1 = B */
void motor_brake(zc_u8 motor);
#endif
#endif
