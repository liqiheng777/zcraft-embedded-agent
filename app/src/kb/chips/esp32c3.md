# ESP32-C3（ESP32-C3-DevKitM、C3 SuperMini）
> 资料来源：乐鑫 ESP32-C3 技术规格书。

## 基本参数
- 单核 RISC-V，160 MHz；400 KB SRAM；Wi-Fi + BLE 5；22 个 GPIO
- 内置 USB 串口 / JTAG：GPIO18（D-）、GPIO19（D+）

## 引脚要点
| 类别 | 说明 |
|---|---|
| 启动相关 | GPIO2、GPIO8、**GPIO9（BOOT 键，拉低进入下载）** |
| Flash | GPIO12–GPIO17 通常用于 SPI Flash，避免使用 |
| ADC1 | GPIO0–GPIO4；ADC2 只有 GPIO5（不推荐） |
| UART0 | TX GPIO21，RX GPIO20 |
| C3 SuperMini 板载 LED | GPIO8（低电平点亮） |

## 常见坑
1. SuperMini 通过 USB 连接时，Arduino 需要打开 "USB CDC On Boot"
2. 程序崩溃反复重启导致连不上时：按住 BOOT 再插 USB 进入下载模式
3. GPIO8 是启动引脚又接了 LED，外部电路不要把它强拉低
