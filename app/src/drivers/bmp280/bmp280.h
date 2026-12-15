/**
 * BMP280 气压 / 温度传感器驱动（I2C，依赖 soft_i2c）
 * 接线：VCC 3.3V（多数模块板带稳压），GND，SCL，SDA，SDO 接地 → 地址 0x76（SDO 接 VCC 为 0x77），CSB 接 VCC 选 I2C
 * 依据：Bosch BMP280 数据手册 BST-BMP280-DS001（芯片 ID 0x58，校准参数 0x88–0x9F，32 位定点补偿公式 3.11.3 / 8.2）
 * 注意：BME280（带湿度）的芯片 ID 是 0x60，本驱动只读温度和气压也能用。
 */
#ifndef BMP280_H
#define BMP280_H
#include "zc_port.h"

#define BMP280_ADDR  0x76

typedef struct {
    zc_u16 T1; zc_s16 T2, T3;
    zc_u16 P1; zc_s16 P2, P3, P4, P5, P6, P7, P8, P9;
} bmp280_calib_t;

/* 返回 1 成功（芯片 ID 为 0x58 / 0x60）；配置为正常模式、温度气压各 x1 过采样、待机 1 s */
zc_u8  bmp280_init(void);
/* temp_x100 单位 0.01 ℃，press_pa 单位 Pa；返回 1 成功 */
zc_u8  bmp280_read(zc_s32 *temp_x100, zc_u32 *press_pa);
/* 补偿计算（供测试使用）：输入原始 ADC 值 */
zc_s32 bmp280_comp_temp(const bmp280_calib_t *c, zc_s32 adc_t, zc_s32 *t_fine);
zc_u32 bmp280_comp_press(const bmp280_calib_t *c, zc_s32 adc_p, zc_s32 t_fine);

#endif
