/*
 * ZCraft 模板：STM32F103 标准库点灯（候选模板，未经 Keil 编译验证）
 * 标准库来自 Keil 芯片包的 Run-Time Environment（Device → StdPeriph Drivers），不随模板分发。
 * 硬件：LED 接 PC13（低电平点亮）。
 * 许可：MIT（ZCraft 编写）。
 */
#include "stm32f10x.h"

static volatile uint32_t g_ms;
void SysTick_Handler(void) { g_ms++; }
static void delay_ms(uint32_t ms) { uint32_t s = g_ms; while ((g_ms - s) < ms) { } }

static void led_init(void)
{
    GPIO_InitTypeDef g;
    RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOC, ENABLE);
    g.GPIO_Pin = GPIO_Pin_13;
    g.GPIO_Mode = GPIO_Mode_Out_PP;
    g.GPIO_Speed = GPIO_Speed_2MHz;
    GPIO_Init(GPIOC, &g);
    GPIO_SetBits(GPIOC, GPIO_Pin_13);
}

int main(void)
{
    SystemCoreClockUpdate();
    SysTick_Config(SystemCoreClock / 1000);
    led_init();
    while (1) {
        GPIO_WriteBit(GPIOC, GPIO_Pin_13, (BitAction)!GPIO_ReadOutputDataBit(GPIOC, GPIO_Pin_13));
        delay_ms(500);
    }
}
