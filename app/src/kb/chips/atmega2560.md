# ATmega2560（Arduino Mega 2560）
> 资料来源：Microchip ATmega2560 数据手册、Arduino 官方引脚图。

## 基本参数
- AVR 8 位，16 MHz；256 KB Flash，8 KB SRAM，4 KB EEPROM；5 V 逻辑；54 个数字 IO，16 个模拟输入

## 引脚要点
| 功能 | 引脚 |
|---|---|
| Serial（USB） | D0 RX0，D1 TX0 |
| Serial1 | D19 RX1，D18 TX1 |
| Serial2 | D17 RX2，D16 TX2 |
| Serial3 | D15 RX3，D14 TX3 |
| I2C | D20 SDA，D21 SCL |
| SPI | D50 MISO，D51 MOSI，D52 SCK，D53 SS |
| PWM | D2–D13，D44–D46 |
| 外部中断 | D2、D3、D18、D19、D20、D21 |

## 常见坑
1. 为 Uno 写的 SPI 扩展板（固定使用 D11–D13）插到 Mega 上不能用，要改接 D50–D52
2. 4 个硬件串口，接蓝牙、GPS 时优先用 Serial1–3，不要用 SoftwareSerial
