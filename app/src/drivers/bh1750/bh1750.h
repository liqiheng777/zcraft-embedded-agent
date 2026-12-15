/**
 * BH1750 光照传感器驱动（I2C，依赖 soft_i2c）
 * 接线：VCC-3.3~5V，GND，SCL，SDA，ADDR 悬空/接地 → 地址 0x23
 */
#ifndef BH1750_H
#define BH1750_H
#include "zc_port.h"

#define BH1750_ADDR  0x23           /* ADDR 接高电平时为 0x5C */

zc_u8  bh1750_init(void);           /* 返回 1 成功 */
/* 读取光照，单位 lux；失败返回 0xFFFF。需在 init 后至少等待 180 ms 再读 */
zc_u16 bh1750_read_lux(void);

#endif
