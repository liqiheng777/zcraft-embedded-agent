# ESP32-C6
> 资料来源：乐鑫 ESP32-C6 技术规格书、ESP32-C6 技术参考手册。整理日期 2026-11。

## 基本参数
- RISC-V 高性能核 160 MHz + 低功耗 RISC-V 核 20 MHz；512 KB HP SRAM
- **Wi-Fi 6（2.4 GHz 802.11ax）+ BLE 5 + IEEE 802.15.4（Thread / Zigbee）**；没有经典蓝牙
- 内置 USB 串口 / JTAG：GPIO12（D-）、GPIO13（D+）
- 开发环境：ESP-IDF 5.1 及以上；Arduino-ESP32 3.x 才支持 C6

## 启动相关引脚（Strapping）
| 引脚 | 说明 |
|---|---|
| GPIO9 | 上电时拉低进入下载模式（BOOT 键） |
| GPIO8 | 启动模式相关，外部不要强拉低 |
| GPIO15 | JTAG 信号源选择 |
| MTMS / MTDI | 调试相关 strapping，详见规格书 |

## 常见坑
1. 老版本 Arduino 核心（2.x）没有 C6，需要升级到 3.x
2. 和 ESP32-C3 同为 RISC-V，但引脚编号、USB 引脚、外设数量不同，不要混用 C3 的接线图
3. 只有 BLE：不能用 BluetoothSerial（经典蓝牙 SPP）
