# STM32F103ZET6（正点原子 / 野火等大开发板常用）
> 资料来源：ST 数据手册 DS5792 / 参考手册 RM0008。各家开发板 LED、按键、LCD 接法不同，以开发板原理图为准。

## 基本参数
- Cortex-M3 72 MHz；Flash 512 KB，SRAM 64 KB；LQFP144（GPIOA–GPIOG 全部引出）
- 大容量产品：标准库宏 `STM32F10X_HD`，启动文件 `startup_stm32f10x_hd.s`；HAL 宏 `STM32F103xE`
- 比 C8T6 多的外设：FSMC（接 TFT-LCD / 外部 SRAM）、SDIO、DAC（PA4、PA5）、ADC3、TIM5–TIM8、UART4、UART5、I2S
- 其余外设的默认引脚与 STM32F103C8T6 相同（USART1 PA9/PA10，I2C1 PB6/PB7，SPI1 PA5–PA7 等）

## 额外外设引脚
| 外设 | 引脚 |
|---|---|
| UART4 | TX PC10，RX PC11 |
| UART5 | TX PC12，RX PD2 |
| DAC | OUT1 PA4，OUT2 PA5 |
| SDIO | D0–D3 PC8–PC11，CK PC12，CMD PD2 |
| TIM8 | CH1–CH4 PC6–PC9 |
| FSMC | 数据线 PD14/15/0/1、PE7–PE15、PD8–PD10；NOE PD4，NWE PD5，NE1–NE4 PD7 / PG9 / PG10 / PG12 |

## 常见坑
1. 用正点原子例程时注意其 `sys.h` 里的位带操作宏（`PAout(n)`），移植到别的工程要带上 `sys.c/sys.h`
2. TFT-LCD 走 FSMC 时，LCD 型号（ILI9341 / NT35310 / ST7789）不同，初始化序列也不同，要先读 ID
3. 使用 SD 卡时 SDIO 时钟不要超过 24 MHz，初始化阶段要 ≤ 400 kHz
4. 大工程代码超过 32 KB 时，Keil 评估版（MDK-Lite）会报 "code size limit" 错误
