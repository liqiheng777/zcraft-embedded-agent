# ATmega328P（Arduino Uno / Nano）
> 资料来源：Microchip ATmega328P 数据手册、Arduino 官方引脚图。

## 基本参数
- AVR 8 位，16 MHz（Arduino 板）；32 KB Flash（Bootloader 占 0.5 KB），2 KB SRAM，1 KB EEPROM；5 V 逻辑
- 开发环境：Arduino IDE / PlatformIO（不使用 Keil）
- 下载：板载 USB 转串口（Uno 是 16U2；国产 Nano 多为 CH340，需要装 CH340 驱动）

## Arduino 引脚对应
| 功能 | 引脚 |
|---|---|
| 串口 | D0 RX，D1 TX（与 USB 下载共用） |
| 外部中断 | D2（INT0），D3（INT1） |
| PWM | D3、D5、D6、D9、D10、D11 |
| I2C | A4 SDA，A5 SCL |
| SPI | D10 SS，D11 MOSI，D12 MISO，D13 SCK |
| 模拟输入 | A0–A5（Nano 还有 A6、A7，只能做模拟输入） |
| 板载 LED | D13 |

## 常见坑
1. D0 / D1 接了外设会导致下载失败，下载时要先断开
2. `Servo` 库占用 Timer1，使用后 D9、D10 无法 `analogWrite`
3. `tone()` 占用 Timer2，影响 D3、D11 的 PWM
4. `millis()` 和 `delay()` 依赖 Timer0，不要改 Timer0 的配置
5. SRAM 只有 2 KB，大量字符串要用 `F("...")` 宏放到 Flash 里
6. 给 3.3 V 模块（ESP8266、部分传感器）供电和通信时要注意电平转换
