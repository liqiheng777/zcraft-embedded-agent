/**
 * DHT11 / DHT22 温湿度传感器驱动（单总线）
 * 接线：VCC-3.3~5V，GND-GND，DATA-下方定义的引脚（DATA 需 4.7k~10k 上拉，模块板一般自带）
 * STM32：DATA 引脚配置为【开漏输出】（HAL: GPIO_MODE_OUTPUT_OD，STD: GPIO_Mode_Out_OD）
 * 注意：两次读取间隔 ≥ 1 秒（DHT22 ≥ 2 秒）
 */
#ifndef DHT11_H
#define DHT11_H
#include "zc_port.h"

/* ====== 移植区 ====== */
#define DHT_TYPE_DHT22   0         /* 使用 DHT22 / AM2302 时改为 1 */
#if defined(ZC_PLATFORM_HAL)
    #define DHT_PORT  GPIOA
    #define DHT_PIN   GPIO_PIN_0
#elif defined(ZC_PLATFORM_STD)
    #define DHT_PORT  GPIOA
    #define DHT_PIN   GPIO_Pin_0
#elif defined(ZC_PLATFORM_C51)
    sbit DHT_DQ = P2^0;
#else
    #define DHT_PORT  0
    #define DHT_PIN   0
#endif
/* ==================== */

typedef struct {
    zc_s16 temp_x10;      /* 温度 ×10，例如 253 表示 25.3 ℃ */
    zc_u16 humi_x10;      /* 湿度 ×10，例如 605 表示 60.5 % */
} dht_data_t;

/* 返回 0 成功；1 无响应（检查接线和上拉）；2 数据超时；3 校验错误 */
zc_u8 dht_read(dht_data_t *out);

#endif
