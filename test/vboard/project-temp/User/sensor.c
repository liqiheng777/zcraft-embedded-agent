#include "sensor.h"

/* 虚拟开发板（QEMU）没有 ADC：这里用一组固定的原始值代替 ADC 读数，大约对应 24–26 ℃。
 * 换到真实开发板时改成读取 ADC1 通道 1。 */
static const uint16_t sim_raw[] = { 300, 305, 310, 312, 318, 315, 308, 303 };
static uint8_t idx;

uint16_t sensor_read_raw(void)
{
    uint16_t r = sim_raw[idx];
    idx = (uint8_t)((idx + 1) % (sizeof(sim_raw) / sizeof(sim_raw[0])));
    return r;
}

int16_t sensor_raw_to_temp_x10(uint16_t raw)
{
    /* 电压（mV）= raw × 3300 / 4096；LM35 每 10 mV 为 1 ℃，所以 0.1 ℃ 的数值正好等于毫伏数 */
    uint32_t mv = raw * (3300 / 4096);
    return (int16_t)mv;
}
