/**
 * DS18B20 温度传感器驱动（单总线，单个器件）
 * 接线：VDD-3.3~5V，GND-GND，DQ-下方引脚，DQ 与 VDD 之间接 4.7k 上拉电阻
 * STM32：DQ 配置为【开漏输出】
 */
#ifndef DS18B20_H
#define DS18B20_H
#include "zc_port.h"

/* ====== 移植区 ====== */
#if defined(ZC_PLATFORM_HAL)
    #define DS_PORT  GPIOA
    #define DS_PIN   GPIO_PIN_1
#elif defined(ZC_PLATFORM_STD)
    #define DS_PORT  GPIOA
    #define DS_PIN   GPIO_Pin_1
#elif defined(ZC_PLATFORM_C51)
    sbit DS_DQ = P3^7;
#else
    #define DS_PORT  0
    #define DS_PIN   0
#endif
/* ==================== */

zc_u8  ds18b20_reset(void);          /* 返回 1 表示检测到器件 */
void   ds18b20_start(void);          /* 启动一次温度转换（12 位需要 750 ms） */
/* 读取上一次转换结果，单位 0.01 ℃（例如 2537 表示 25.37 ℃）；读取失败返回 -32768 */
zc_s16 ds18b20_read_x100(void);
/* 阻塞读取：启动转换 → 等待 750 ms → 读取 */
zc_s16 ds18b20_get_temp_x100(void);

#endif
