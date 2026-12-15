# STC8A8K64S4A12（STC8A 系列）
> 资料来源：STC8A 系列单片机技术参考手册（STC 官网 stcmcudata.com）。整理日期 2026-11。

## 基本参数
- 1T 8051 内核，Flash 64 KB，内部扩展 RAM 8 KB（xdata）+ 256 字节内部 RAM
- 4 个串口、12 位 ADC（多达 15 路）、PCA / PWM、I2C、SPI
- 宽电压（约 2.0–5.5 V，以手册为准）
- 开发环境：Keil C51，头文件 `stc8.h`（STC-ISP 导出）

## 常见坑
1. 访问扩展特殊功能寄存器（XFR）前设置 `P_SW2 |= 0x80`，用完清除
2. 8 KB xdata 要在 Keil 里设置 "Memory Model" 或用 `xdata` 关键字才会用到
3. ADC 是 12 位，结果寄存器对齐方式由 `ADCCFG` 决定
4. IO 上电默认模式和 STC8H 不同（STC8H 默认高阻），以本系列手册为准；输出前先设置 `PxM1 / PxM0`
5. 冷启动下载（P3.0 / P3.1）
