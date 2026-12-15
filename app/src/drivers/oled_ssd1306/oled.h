/**
 * 0.96 寸 OLED（SSD1306，128x64，I2C）驱动
 * 依赖：soft_i2c（引脚在 soft_i2c.h 中修改）
 * 接线：GND-GND，VCC-3.3V/5V，SCL-I2C_SCL，SDA-I2C_SDA
 * 使用：zc_port_init(); oled_init(); oled_show_string(0, 0, "Hello ZCraft"); 
 */
#ifndef OLED_H
#define OLED_H
#include "zc_port.h"

#define OLED_ADDR   0x3C        /* 7 位地址；个别模块为 0x3D */

zc_u8 oled_init(void);          /* 返回 1 成功，0 表示 I2C 无应答（检查接线/地址） */
void  oled_clear(void);
void  oled_set_pos(zc_u8 x, zc_u8 page);
/* x：0~127 列；line：0~7 行（每行 8 像素高，6x8 字体每行 21 个字符） */
void  oled_show_char(zc_u8 x, zc_u8 line, char c);
void  oled_show_string(zc_u8 x, zc_u8 line, const char *s);
void  oled_show_num(zc_u8 x, zc_u8 line, zc_s32 num);
void  oled_display_on(zc_u8 on);

#endif
