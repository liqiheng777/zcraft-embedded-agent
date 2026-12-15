# ESP32-S2
> 资料来源：乐鑫 ESP32-S2 技术规格书、ESP32-S2 技术参考手册。整理日期 2026-11。

## 基本参数
- **单核** Xtensa LX7，最高 240 MHz；320 KB SRAM；**只有 Wi-Fi，没有蓝牙**
- 原生 USB OTG：GPIO19（D-）、GPIO20（D+）
- 43 个 GPIO；ADC 两组（ADC2 在 Wi-Fi 工作时受限）
- 开发环境：ESP-IDF 或 Arduino-ESP32（选 ESP32S2 开发板）

## 启动相关引脚（Strapping）
| 引脚 | 说明 |
|---|---|
| GPIO0 | 上电时拉低进入下载模式（BOOT 键） |
| GPIO45 | VDD_SPI 电压选择，外部电路不要随意拉高 |
| GPIO46 | 启动模式相关，只能做输入 |

## 常见坑
1. 需要蓝牙的项目不能选 S2（选 ESP32、S3、C3、C6）
2. 用原生 USB 下载 / 打印时，Arduino 要打开 "USB CDC On Boot"；程序崩溃后 USB 口消失，按住 BOOT 再复位
3. 和 ESP32 经典款的引脚编号、ADC 通道、触摸引脚都不同，不要照搬 ESP32 的接线图
