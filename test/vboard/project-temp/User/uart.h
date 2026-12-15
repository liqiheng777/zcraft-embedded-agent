#ifndef UART_H
#define UART_H
#include <stdint.h>
void uart_init(void);
void uart_puts(const char *s);
void uart_put_temp(int16_t temp_x10);   /* 打印 "T=24.9\r\n" 这样的一行 */
#endif
