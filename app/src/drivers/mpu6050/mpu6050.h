/**
 * MPU6050 六轴传感器驱动（I2C，依赖 soft_i2c）
 * 接线：VCC-3.3V/5V，GND-GND，SCL/SDA-软件 I2C 引脚，AD0 悬空或接地（地址 0x68）
 */
#ifndef MPU6050_H
#define MPU6050_H
#include "zc_port.h"

#define MPU6050_ADDR  0x68          /* AD0 接高电平时为 0x69 */

typedef struct {
    zc_s16 ax, ay, az;              /* 加速度原始值，±2g 量程：16384 = 1g */
    zc_s16 gx, gy, gz;              /* 角速度原始值，±250°/s 量程：131 = 1°/s */
    zc_s16 temp_x100;               /* 芯片温度 ×100 */
} mpu6050_raw_t;

/* 返回 1 成功；0 表示无应答或 WHO_AM_I 不对 */
zc_u8 mpu6050_init(void);
zc_u8 mpu6050_read(mpu6050_raw_t *d);

#endif
