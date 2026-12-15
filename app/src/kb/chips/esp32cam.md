# ESP32-CAM（安信可 AI-Thinker）
> 资料来源：乐鑫 ESP32 技术规格书、安信可 ESP32-CAM 规格书。整理日期 2026-11。

## 基本参数
- ESP32（双核 LX6）+ 4 MB PSRAM + OV2640 摄像头 + Micro SD 卡槽 + 板载闪光灯
- **板上没有 USB 转串口**：下载要外接 USB-TTL（或配套 ESP32-CAM-MB 底板）

## 下载
1. USB-TTL：TX→U0R（GPIO3）、RX→U0T（GPIO1）、GND、5 V
2. **GPIO0 接 GND** 后复位进入下载模式；下载完断开 GPIO0 再复位运行
3. Arduino 开发板选 "AI Thinker ESP32-CAM"，并开启 PSRAM

## 引脚占用
- 摄像头占用大量 GPIO；SD 卡（4 线模式）占用 GPIO2、4、12、13、14、15
- GPIO4 接闪光灯 LED（用 SD 卡时会跟着闪）
- GPIO16 被 PSRAM 使用
- 可自由使用的引脚很少，外接传感器前先核对

## 常见坑
1. **供电不足导致 "Brownout detector was triggered" 反复重启**：用 5 V 且电流充足的电源，不要只用 USB-TTL 的 3.3 V
2. 摄像头排线没插好会报 "Camera probe failed"
3. GPIO12 上电时被拉高会改变 Flash 电压，导致无法启动——外接电路注意
