# ESP32（ESP32-WROOM-32 / DevKitC / NodeMCU-32S）
> 资料来源：乐鑫 ESP32 技术规格书、ESP32-DevKitC 原理图。

## 基本参数
- 双核 Xtensa LX6，240 MHz；520 KB SRAM；模组通常 4 MB Flash；Wi-Fi + 蓝牙（经典 + BLE）；3.3 V 逻辑，**不耐 5 V**
- 开发环境：Arduino IDE（esp32 板卡包）/ ESP-IDF / PlatformIO（不使用 Keil）
- 下载：板载 CP2102 或 CH340；大部分板子能自动进入下载模式，失败时**按住 BOOT 键**再点上传

## 引脚要点
| 类别 | 说明 |
|---|---|
| **不能用** | GPIO6–GPIO11 接了内部 Flash |
| 只能输入 | GPIO34–GPIO39（没有内部上下拉） |
| 启动相关（strapping） | GPIO0（拉低进入下载）、GPIO2、**GPIO12（上电时为高会让 Flash 电压出错，导致无法启动）**、GPIO15、GPIO5 |
| ADC1 | GPIO32–GPIO39（**开 Wi-Fi 时只能用 ADC1**） |
| ADC2 | GPIO0、2、4、12–15、25–27（Wi-Fi 工作时不可用） |
| DAC | GPIO25，GPIO26 |
| UART0 | TX GPIO1，RX GPIO3（下载和串口日志） |
| I2C（Arduino 默认） | SDA GPIO21，SCL GPIO22 |
| SPI（VSPI） | MOSI 23，MISO 19，SCK 18，SS 5 |
| 板载 LED | 很多 DevKit 在 GPIO2 |

## 常见坑
1. 开 Wi-Fi 后 `analogRead()` 在 ADC2 引脚上读不到值 → 改用 GPIO32–39
2. Wi-Fi 启动瞬间电流大，USB 线差或供电不足会反复重启（Brownout detector was triggered）→ 换线，VIN 加 100 µF 电容
3. GPIO12 接了上拉外设导致无法启动
4. 中断服务函数要加 `IRAM_ATTR`；中断里不能用 `Serial.print`、`delay`
5. `delay()` 很长的循环会触发看门狗，任务里要适当 `vTaskDelay`
6. 舵机、LED 调光用 `ledc` 系列函数（`ledcAttach`、`ledcWrite`），不是 `analogWrite` 的老写法（不同板卡包版本 API 有差别）
