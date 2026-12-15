#ifndef SENSOR_H
#define SENSOR_H
#include <stdint.h>
/* LM35 温度传感器接 PA1（ADC1 通道 1），12 位 ADC，参考电压 3.3 V；LM35 输出 10 mV/℃ */
uint16_t sensor_read_raw(void);
int16_t  sensor_raw_to_temp_x10(uint16_t raw);   /* 返回 0.1 ℃ 为单位的温度 */
#endif
