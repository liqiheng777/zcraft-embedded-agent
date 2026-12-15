#include "led.h"
void LED_Init(void)
{
    GPIO_InitTypeDef g;
    g.GPIO_Pin = LED_PIN;
    g.GPIO_Mode = GPIO_Mode_Out_PP;
    GPIO_Init(LED_PORT, &g);
}
