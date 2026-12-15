# ESP32-WROVER（带 PSRAM 的 ESP32 模组）
> 资料来源：乐鑫 ESP32-WROVER-E 技术规格书。整理日期 2026-11。

## 基本参数
- 芯片和 ESP32-WROOM-32 相同（双核 LX6，240 MHz，Wi-Fi + 经典蓝牙 + BLE）
- 模组内带 **PSRAM**（常见 8 MB，具体看型号），适合摄像头、屏幕缓冲、音频
- 开发环境：Arduino 选对应开发板并开启 PSRAM；ESP-IDF 在 menuconfig 里打开 SPIRAM

## 和 WROOM 的区别（容易出错）
1. **GPIO16、GPIO17 被 PSRAM 占用，不能当普通 IO**（WROOM 上可以用）
2. 同样不能使用 GPIO6–GPIO11（连接 Flash）
3. 启动引脚同 ESP32：GPIO0、GPIO2、GPIO5、GPIO12、GPIO15

## 常见坑
1. 程序里没开 PSRAM，`psramFound()` 为 false，大缓冲区申请失败
2. 照搬 WROOM 开发板的接线图用了 GPIO16 / 17，会导致崩溃或 PSRAM 初始化失败
