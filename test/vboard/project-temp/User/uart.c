/* USART1（PA9 TX / PA10 RX），寄存器方式，115200 8N1（8 MHz HSI） */
#include "uart.h"
#define REG(a) (*(volatile uint32_t *)(a))
#define RCC_APB2ENR REG(0x40021018)
#define USART1_SR   REG(0x40013800)
#define USART1_DR   REG(0x40013804)
#define USART1_BRR  REG(0x40013808)
#define USART1_CR1  REG(0x4001380C)

void uart_init(void)
{
    RCC_APB2ENR |= (1u << 14) | (1u << 2);   /* USART1、GPIOA 时钟 */
    USART1_BRR = 0x45;                       /* 8 MHz / 115200 */
    USART1_CR1 = (1u << 13) | (1u << 3) | (1u << 2);
}

static void put(char c)
{
    while (!(USART1_SR & (1u << 7))) { }
    USART1_DR = (uint32_t)c;
}

void uart_puts(const char *s) { while (*s) { put(*s++); } }

void uart_put_temp(int16_t t)
{
    char buf[12];
    int i = 0, v;
    uart_puts("T=");
    if (t < 0) { put('-'); t = (int16_t)-t; }
    v = t / 10;
    do { buf[i++] = (char)('0' + v % 10); v /= 10; } while (v);
    while (i) { put(buf[--i]); }
    put('.');
    put((char)('0' + t % 10));
    uart_puts("\r\n");
}
