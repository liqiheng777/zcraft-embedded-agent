#include "lcd1602.h"

#if defined(ZC_PLATFORM_C51)
    #define RS(x)  (LCD_RS = (x))
    #define EN(x)  (LCD_E  = (x))
    #define D4(x)  (LCD_D4 = (x))
    #define D5(x)  (LCD_D5 = (x))
    #define D6(x)  (LCD_D6 = (x))
    #define D7(x)  (LCD_D7 = (x))
#else
    #define PINW(p, n, x)  do { if (x) { ZC_PIN_SET(p, n); } else { ZC_PIN_CLR(p, n); } } while (0)
    #define RS(x)  PINW(LCD_RS_PORT, LCD_RS_PIN, x)
    #define EN(x)  PINW(LCD_E_PORT,  LCD_E_PIN,  x)
    #define D4(x)  PINW(LCD_D4_PORT, LCD_D4_PIN, x)
    #define D5(x)  PINW(LCD_D5_PORT, LCD_D5_PIN, x)
    #define D6(x)  PINW(LCD_D6_PORT, LCD_D6_PIN, x)
    #define D7(x)  PINW(LCD_D7_PORT, LCD_D7_PIN, x)
#endif

static void write4(zc_u8 v)
{
    D4((v >> 0) & 1);
    D5((v >> 1) & 1);
    D6((v >> 2) & 1);
    D7((v >> 3) & 1);
    EN(1);
    zc_delay_us(2);
    EN(0);
    zc_delay_us(50);
}

static void lcd_write(zc_u8 v, zc_u8 is_data)
{
    RS(is_data ? 1 : 0);
    write4((zc_u8)(v >> 4));
    write4((zc_u8)(v & 0x0F));
}

void lcd_init(void)
{
    zc_delay_ms(50);
    RS(0);
    EN(0);
    write4(0x03); zc_delay_ms(5);
    write4(0x03); zc_delay_us(150);
    write4(0x03); zc_delay_us(150);
    write4(0x02);                    /* 切换到 4 位模式 */
    lcd_write(0x28, 0);              /* 4 位，2 行，5x8 */
    lcd_write(0x0C, 0);              /* 开显示，关光标 */
    lcd_write(0x06, 0);              /* 地址自增 */
    lcd_clear();
}

void lcd_clear(void)
{
    lcd_write(0x01, 0);
    zc_delay_ms(2);
}

void lcd_set_cursor(zc_u8 col, zc_u8 row)
{
    lcd_write((zc_u8)(0x80 | ((row ? 0x40 : 0x00) + (col & 0x0F))), 0);
}

void lcd_print(const char *s)
{
    while (*s) {
        lcd_write((zc_u8)*s++, 1);
    }
}

void lcd_print_at(zc_u8 col, zc_u8 row, const char *s)
{
    lcd_set_cursor(col, row);
    lcd_print(s);
}
