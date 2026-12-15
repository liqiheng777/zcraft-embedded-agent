/**
 * AT24C02 EEPROM 驱动（256 字节，I2C，依赖 soft_i2c）
 * 接线：VCC 1.8~5.5V，GND，SCL，SDA，A0/A1/A2 接地 → 地址 0x50；WP 接地（允许写入）
 * 依据：Microchip AT24C02C 数据手册（8 字节页写，写周期最长 5 ms）。AT24C04 及以上容量的地址格式不同，不能直接用。
 */
#ifndef AT24C02_H
#define AT24C02_H
#include "zc_port.h"

#define AT24_ADDR       0x50
#define AT24_SIZE       256
#define AT24_PAGE       8

zc_u8 at24_init(void);                                         /* 返回 1 表示器件应答 */
/* 从 addr 开始写 len 字节，自动按页拆分并等待写周期；越界返回 0 */
zc_u8 at24_write(zc_u16 addr, const zc_u8 *buf, zc_u16 len);
zc_u8 at24_read(zc_u16 addr, zc_u8 *buf, zc_u16 len);

#endif
