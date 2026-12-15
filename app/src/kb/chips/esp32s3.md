# ESP32-S3（ESP32-S3-DevKitC-1、N8R8 / N16R8 模组）
> 资料来源：乐鑫 ESP32-S3 技术规格书。

## 基本参数
- 双核 Xtensa LX7，240 MHz；512 KB SRAM；带 AI 向量指令；Wi-Fi + BLE 5（**不支持经典蓝牙**）
- 原生 USB：GPIO19（D-）、GPIO20（D+），支持 USB 串口 / JTAG 调试
- 模组型号含义：N8R8 = 8 MB Flash + 8 MB PSRAM

## 引脚要点
| 类别 | 说明 |
|---|---|
| 启动相关 | GPIO0（下载）、GPIO3、GPIO45、GPIO46 |
| 八线 PSRAM 模组（R8） | GPIO35、36、37 被占用，不能使用 |
| Flash | GPIO26–GPIO32 不能使用 |
| ADC1 | GPIO1–GPIO10；ADC2：GPIO11–GPIO20（Wi-Fi 时不可用） |
| UART0 | TX GPIO43，RX GPIO44 |
| 板载 RGB 灯（WS2812） | DevKitC-1 v1.0 在 GPIO48，v1.1 在 GPIO38 |

## 常见坑
1. 用 USB 口（不是 UART 口）连接时，Arduino 要打开 "USB CDC On Boot"，否则 `Serial` 看不到输出
2. 使用 PSRAM 要在 Arduino 菜单里选择对应的 PSRAM 类型（OPI / QSPI）
3. S3 没有经典蓝牙，`BluetoothSerial` 用不了，只能用 BLE
