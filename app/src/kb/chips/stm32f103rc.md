# STM32F103RCT6（大容量 64 脚，正点原子 MiniSTM32、战舰 mini 等常用）
> 资料来源：ST 数据手册 DS5792 / 参考手册 RM0008。开发板上 LED、按键、屏幕的接法各家不同，以开发板原理图为准。

## 基本参数
- Cortex-M3 72 MHz；Flash 256 KB，SRAM 48 KB；LQFP64（GPIOA–GPIOD 引出，GPIOD 只有 PD0–PD2）
- 大容量产品：标准库宏 `STM32F10X_HD`，启动文件 `startup_stm32f10x_hd.s`；HAL 宏 `STM32F103xE`
- 比 C8T6 多的外设：UART4、UART5、TIM5–TIM8、SPI3、DAC（PA4、PA5）、ADC3、SDIO；64 脚封装没有 FSMC
- 其余外设的默认引脚与 STM32F103C8T6 相同（USART1 PA9/PA10，USART2 PA2/PA3，I2C1 PB6/PB7，SPI1 PA5–PA7）

## 额外外设引脚
| 外设 | 引脚 |
|---|---|
| UART4 | TX PC10，RX PC11 |
| UART5 | TX PC12，RX PD2 |
| DAC | OUT1 PA4，OUT2 PA5 |
| TIM8 | CH1–CH4 PC6–PC9 |
| SDIO | D0–D3 PC8–PC11，CK PC12，CMD PD2 |

## 常见坑
1. 从 C8T6 工程移植时，宏要从 `STM32F10X_MD` 改为 `STM32F10X_HD`，启动文件换成 `_hd.s`，否则 UART4 等中断向量不存在，进中断直接 HardFault
2. Keil 里 Flash 大小要改成 256 KB（0x40000），RAM 48 KB（0xC000），否则大程序链接报超出容量或运行时栈溢出
3. PD2 同时是 UART5_RX 和 SDIO_CMD，两者不能同时使用
4. ZCraft 的 GCC 编译会按 256 KB / 48 KB 自动生成链接脚本；寄存器快照会读取 UART4 / UART5 / TIM5 / TIM8
