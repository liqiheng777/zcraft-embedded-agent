/*
 * ZCraft 模板：STM32F103 标准库 + 0.96 寸 OLED（SSD1306，I2C）（候选模板，未经 Keil 编译验证）
 * 接线：OLED SCL → PB6，SDA → PB7，VCC → 3.3V，GND → GND（软件 I2C，引脚可在 Drivers/soft_i2c 配置里修改）。
 * 驱动来自 ZCraft 驱动库（oled_ssd1306 + soft_i2c + zc_port），工程宏定义已设置 ZC_PLATFORM_STD。
 * 许可：MIT（ZCraft 编写）。
 */
#include "stm32f10x.h"
#include "zc_port.h"
#include "oled.h"

int main(void)
{
    zc_s32 n = 0;
    SystemCoreClockUpdate();
    zc_port_init();
    if (!oled_init()) {
        /* I2C 无应答：检查 SCL/SDA 是否接反、OLED 地址（0x78/0x7A）、是否供电 */
        while (1) { }
    }
    oled_clear();
    oled_show_string(0, 0, "ZCraft OLED");
    while (1) {
        oled_show_string(0, 2, "n=");
        oled_show_num(16, 2, n++);
        zc_delay_ms(500);
    }
}
