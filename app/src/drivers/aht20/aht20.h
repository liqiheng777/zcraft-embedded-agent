/**
 * AHT20 温湿度传感器驱动（I2C，依赖 soft_i2c）
 * 接线：VCC 2.2~5.5V，GND，SCL，SDA；地址固定 0x38
 * 依据：Aosong AHT20 数据手册（触发命令 0xAC 0x33 0x00，状态位 bit7 忙 / bit3 已校准，CRC8 多项式 0x31）
 */
#ifndef AHT20_H
#define AHT20_H
#include "zc_port.h"

#define AHT20_ADDR  0x38

/* 上电后至少等待 40 ms 再调用；返回 1 成功（已校准），0 无应答 */
zc_u8 aht20_init(void);
/* 读取一次：temp_x10 单位 0.1 ℃，humi_x10 单位 0.1 %RH；返回 1 成功，0 无应答 / 忙 / CRC 错误。单次约 80 ms */
zc_u8 aht20_read(zc_s16 *temp_x10, zc_u16 *humi_x10);
zc_u8 aht20_crc8(const zc_u8 *buf, zc_u8 len);

#endif
