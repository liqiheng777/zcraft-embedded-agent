/**
 * LCD1602（HD44780）驱动，4 线模式
 * 接线：VSS-GND，VDD-5V，V0-10k 电位器中间脚（调对比度！），RS、E-下方引脚，RW-接 GND，
 *       D4~D7-下方引脚，A-5V（串 100Ω），K-GND
 * 上电只有一排黑块或什么都不显示：先调 V0 电位器
 */
#ifndef LCD1602_H
#define LCD1602_H
#include "zc_port.h"

/* ====== 移植区 ====== */
#if defined(ZC_PLATFORM_HAL) || defined(ZC_PLATFORM_STD)
  #if defined(ZC_PLATFORM_HAL)
    #define LCD_PIN(n)  GPIO_PIN_##n
  #else
    #define LCD_PIN(n)  GPIO_Pin_##n
  #endif
    #define LCD_RS_PORT GPIOA
    #define LCD_RS_PIN  LCD_PIN(0)
    #define LCD_E_PORT  GPIOA
    #define LCD_E_PIN   LCD_PIN(1)
    #define LCD_D4_PORT GPIOA
    #define LCD_D4_PIN  LCD_PIN(4)
    #define LCD_D5_PORT GPIOA
    #define LCD_D5_PIN  LCD_PIN(5)
    #define LCD_D6_PORT GPIOA
    #define LCD_D6_PIN  LCD_PIN(6)
    #define LCD_D7_PORT GPIOA
    #define LCD_D7_PIN  LCD_PIN(7)
#elif defined(ZC_PLATFORM_C51)
    sbit LCD_RS = P2^6;
    sbit LCD_E  = P2^7;
    sbit LCD_D4 = P0^4;            /* P0 口需要接 10k 上拉排阻 */
    sbit LCD_D5 = P0^5;
    sbit LCD_D6 = P0^6;
    sbit LCD_D7 = P0^7;
#else
    #define LCD_RS_PORT 0
    #define LCD_RS_PIN  0
    #define LCD_E_PORT  0
    #define LCD_E_PIN   0
    #define LCD_D4_PORT 0
    #define LCD_D4_PIN  0
    #define LCD_D5_PORT 0
    #define LCD_D5_PIN  0
    #define LCD_D6_PORT 0
    #define LCD_D6_PIN  0
    #define LCD_D7_PORT 0
    #define LCD_D7_PIN  0
#endif
/* ==================== */

void lcd_init(void);
void lcd_clear(void);
void lcd_set_cursor(zc_u8 col, zc_u8 row);       /* col 0~15，row 0~1 */
void lcd_print(const char *s);
void lcd_print_at(zc_u8 col, zc_u8 row, const char *s);

#endif
