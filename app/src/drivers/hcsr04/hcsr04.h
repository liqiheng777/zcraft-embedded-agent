/**
 * HC-SR04 超声波测距驱动
 * 接线：VCC-5V，GND-GND，Trig-推挽输出引脚，Echo-输入引脚
 *   Echo 输出 5V：接 3.3V 单片机时建议串 1k + 对地 2k 分压（STM32 的 FT 引脚可直接接）
 * 两次测量间隔 ≥ 60 ms
 */
#ifndef HCSR04_H
#define HCSR04_H
#include "zc_port.h"

/* ====== 移植区 ====== */
#if defined(ZC_PLATFORM_HAL)
    #define SR04_TRIG_PORT  GPIOB
    #define SR04_TRIG_PIN   GPIO_PIN_0
    #define SR04_ECHO_PORT  GPIOB
    #define SR04_ECHO_PIN   GPIO_PIN_1
#elif defined(ZC_PLATFORM_STD)
    #define SR04_TRIG_PORT  GPIOB
    #define SR04_TRIG_PIN   GPIO_Pin_0
    #define SR04_ECHO_PORT  GPIOB
    #define SR04_ECHO_PIN   GPIO_Pin_1
#elif defined(ZC_PLATFORM_C51)
    sbit SR04_TRIG = P2^6;
    sbit SR04_ECHO = P2^7;
#else
    #define SR04_TRIG_PORT  0
    #define SR04_TRIG_PIN   0
    #define SR04_ECHO_PORT  0
    #define SR04_ECHO_PIN   1
#endif
/* ==================== */

/* 返回距离，单位 mm；0xFFFF 表示超时（无回波或超出量程） */
zc_u16 hcsr04_read_mm(void);

#endif
