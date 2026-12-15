/*
 * ZCraft 模板：STM32F103 寄存器方式点灯（候选模板，未经 Keil 编译验证）
 * 硬件：LED 接 PC13（常见最小系统板，低电平点亮）。如果你的 LED 接在别的引脚，改下面的 LED_PORT / LED_PIN。
 * 时钟：使用芯片包启动文件里的 SystemInit（默认 HSE 8MHz × 9 = 72MHz；没有外部晶振时会停留在 HSI 8MHz）。
 * 许可：MIT（ZCraft 编写）。启动文件和 CMSIS 头文件由你的 Keil 芯片包提供。
 */
#include "stm32f10x.h"

#define LED_PORT      GPIOC
#define LED_PIN       13
#define LED_CLK_EN()  (RCC->APB2ENR |= RCC_APB2ENR_IOPCEN)

static volatile uint32_t g_ms;

void SysTick_Handler(void) { g_ms++; }

static void delay_ms(uint32_t ms)
{
    uint32_t start = g_ms;
    while ((g_ms - start) < ms) { }
}

static void led_init(void)
{
    LED_CLK_EN();
    /* PC13 在 CRH 里：每个引脚 4 位，MODE=10（2MHz 输出），CNF=00（推挽） */
    LED_PORT->CRH &= ~(0xFu << ((LED_PIN - 8) * 4));
    LED_PORT->CRH |=  (0x2u << ((LED_PIN - 8) * 4));
    LED_PORT->BSRR = (1u << LED_PIN);   /* 先熄灭（高电平） */
}

int main(void)
{
    SystemCoreClockUpdate();
    SysTick_Config(SystemCoreClock / 1000);  /* 1ms 中断 */
    led_init();
    while (1) {
        LED_PORT->ODR ^= (1u << LED_PIN);
        delay_ms(500);
    }
}
