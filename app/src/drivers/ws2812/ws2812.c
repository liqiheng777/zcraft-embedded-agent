#include "ws2812.h"
#if defined(ZC_PLATFORM_HAL)
#define WS_RESET_SLOTS  60           /* 60 × 1.25 us = 75 us 低电平复位（新批次灯珠需 ≥280 us 时改为 240） */
static uint16_t ws_buf[WS_LED_NUM * 24 + WS_RESET_SLOTS];
static uint8_t  ws_rgb[WS_LED_NUM][3];
static volatile uint8_t ws_busy;

void ws2812_set(zc_u16 idx, zc_u8 r, zc_u8 g, zc_u8 b)
{
    if (idx >= WS_LED_NUM) { return; }
    ws_rgb[idx][0] = g;              /* WS2812 的数据顺序是 GRB */
    ws_rgb[idx][1] = r;
    ws_rgb[idx][2] = b;
}

void ws2812_fill(zc_u8 r, zc_u8 g, zc_u8 b)
{
    zc_u16 i;
    for (i = 0; i < WS_LED_NUM; i++) { ws2812_set(i, r, g, b); }
}

void ws2812_show(void)
{
    uint32_t i, k = 0;
    int bit;
    if (ws_busy) { return; }
    for (i = 0; i < WS_LED_NUM; i++) {
        for (bit = 0; bit < 24; bit++) {
            uint8_t byte = ws_rgb[i][bit / 8];
            ws_buf[k++] = (byte & (0x80 >> (bit % 8))) ? WS_T1H : WS_T0H;
        }
    }
    for (i = 0; i < WS_RESET_SLOTS; i++) { ws_buf[k++] = 0; }
    ws_busy = 1;
    HAL_TIM_PWM_Start_DMA(WS_TIM, WS_CHANNEL, (uint32_t *)ws_buf, k);
}

/* DMA 发送完成回调（HAL 会自动调用）。如工程里已有该回调，把内容合并进去 */
void HAL_TIM_PWM_PulseFinishedCallback(TIM_HandleTypeDef *htim)
{
    if (htim == WS_TIM) {
        HAL_TIM_PWM_Stop_DMA(WS_TIM, WS_CHANNEL);
        ws_busy = 0;
    }
}
#endif
