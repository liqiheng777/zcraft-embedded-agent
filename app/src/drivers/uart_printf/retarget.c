/**
 * printf 重定向到串口（选择与你工程对应的一段，其余删掉）
 * Keil：Options → Target → 勾选 Use MicroLIB（推荐）
 */
#include <stdio.h>

/* ===================== STM32 HAL（CubeMX 生成了 huart1） ===================== */
#if defined(ZC_PLATFORM_HAL)
#include "usart.h"
int fputc(int ch, FILE *f)
{
    (void)f;
    HAL_UART_Transmit(&huart1, (uint8_t *)&ch, 1, 10);
    return ch;
}
/* 使用 AC6 编译器且未勾选 MicroLIB 时，还需要实现 _sys_exit 等函数，或直接勾选 MicroLIB */

/* ===================== STM32F10x 标准库 ===================== */
#elif defined(ZC_PLATFORM_STD)
#include "stm32f10x.h"
#if !defined(__MICROLIB)
/* 未勾选 MicroLIB 时，关闭半主机模式，否则程序会卡在 printf */
#pragma import(__use_no_semihosting)
struct __FILE { int handle; };
FILE __stdout;
void _sys_exit(int x) { (void)x; }
#endif
int fputc(int ch, FILE *f)
{
    (void)f;
    while (USART_GetFlagStatus(USART1, USART_FLAG_TXE) == RESET) { }
    USART_SendData(USART1, (uint16_t)ch);
    return ch;
}

/* ===================== 51 单片机（Keil C51） ===================== */
#elif defined(ZC_PLATFORM_C51)
#include <reg52.h>
/* 先按 STC89C52 资料初始化串口（9600），并且【不要】打开串口中断 ES，或在中断里只处理 RI */
char putchar(char c)
{
    SBUF = c;
    while (!TI) { }
    TI = 0;
    return c;
}
#endif
