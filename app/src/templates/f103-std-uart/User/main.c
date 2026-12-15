/*
 * ZCraft 模板：STM32F103 标准库串口（候选模板，未经 Keil 编译验证）
 * USART1：PA9 = TX（接 USB 转串口的 RXD），PA10 = RX（接 TXD），GND 共地。115200 8N1。
 * 功能：上电打印一行版本信息；收到的每个字节原样回显；收到 '\n' 时打印收到的行。
 * printf 重定向到 USART1（需要在 Keil 里勾选 Use MicroLIB，模板工程已勾选）。
 * 许可：MIT（ZCraft 编写）。
 */
#include "stm32f10x.h"
#include <stdio.h>

#define LINE_MAX 64
static char line[LINE_MAX];
static volatile uint8_t line_len, line_ready;

static void uart1_init(uint32_t baud)
{
    GPIO_InitTypeDef g;
    USART_InitTypeDef u;
    NVIC_InitTypeDef n;
    RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOA | RCC_APB2Periph_USART1, ENABLE);
    g.GPIO_Pin = GPIO_Pin_9;  g.GPIO_Mode = GPIO_Mode_AF_PP;      g.GPIO_Speed = GPIO_Speed_50MHz; GPIO_Init(GPIOA, &g);
    g.GPIO_Pin = GPIO_Pin_10; g.GPIO_Mode = GPIO_Mode_IN_FLOATING;                                  GPIO_Init(GPIOA, &g);
    u.USART_BaudRate = baud;
    u.USART_WordLength = USART_WordLength_8b;
    u.USART_StopBits = USART_StopBits_1;
    u.USART_Parity = USART_Parity_No;
    u.USART_HardwareFlowControl = USART_HardwareFlowControl_None;
    u.USART_Mode = USART_Mode_Tx | USART_Mode_Rx;
    USART_Init(USART1, &u);
    USART_ITConfig(USART1, USART_IT_RXNE, ENABLE);
    n.NVIC_IRQChannel = USART1_IRQn; n.NVIC_IRQChannelPreemptionPriority = 1; n.NVIC_IRQChannelSubPriority = 0; n.NVIC_IRQChannelCmd = ENABLE;
    NVIC_Init(&n);
    USART_Cmd(USART1, ENABLE);
}

int fputc(int ch, FILE *f)
{
    (void)f;
    while (USART_GetFlagStatus(USART1, USART_FLAG_TXE) == RESET) { }
    USART_SendData(USART1, (uint16_t)ch);
    return ch;
}

void USART1_IRQHandler(void)
{
    if (USART_GetITStatus(USART1, USART_IT_RXNE) != RESET) {
        uint8_t c = (uint8_t)USART_ReceiveData(USART1);   /* 读 DR 同时清 RXNE */
        USART_SendData(USART1, c);                        /* 回显（中断里只做简单操作） */
        if (!line_ready) {
            if (c == '\n' || line_len >= LINE_MAX - 1) { line[line_len] = 0; line_ready = 1; }
            else if (c != '\r') line[line_len++] = (char)c;
        }
    }
    if (USART_GetFlagStatus(USART1, USART_FLAG_ORE) != RESET) {   /* 溢出：读 SR 再读 DR 清除，否则会一直进中断 */
        (void)USART1->SR; (void)USART1->DR;
    }
}

int main(void)
{
    SystemCoreClockUpdate();
    uart1_init(115200);
    printf("\r\nZCraft UART template, SystemCoreClock=%lu\r\n", (unsigned long)SystemCoreClock);
    while (1) {
        if (line_ready) {
            printf("\r\nrecv: %s\r\n", line);
            line_len = 0;
            line_ready = 0;
        }
    }
}
