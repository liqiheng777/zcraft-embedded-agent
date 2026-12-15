#include "mpu6050.h"
#include "soft_i2c.h"

static zc_u8 wr(zc_u8 reg, zc_u8 val)
{
    return i2c_write_reg(MPU6050_ADDR, reg, &val, 1);
}

zc_u8 mpu6050_init(void)
{
    zc_u8 id = 0;
    i2c_init();
    zc_delay_ms(100);
    if (!i2c_read_reg(MPU6050_ADDR, 0x75, &id, 1)) { return 0; }   /* WHO_AM_I */
    if (id != 0x68 && id != 0x98 && id != 0x70) { return 0; }      /* 兼容部分 6500 / 国产芯片 */
    wr(0x6B, 0x80);             /* 复位 */
    zc_delay_ms(100);
    wr(0x6B, 0x01);             /* 唤醒，时钟源选 X 轴陀螺 */
    wr(0x19, 0x07);             /* 采样率 = 1kHz / (1+7) = 125 Hz */
    wr(0x1A, 0x03);             /* 数字低通滤波 44 Hz */
    wr(0x1B, 0x00);             /* 陀螺 ±250 °/s */
    wr(0x1C, 0x00);             /* 加速度 ±2 g */
    return 1;
}

zc_u8 mpu6050_read(mpu6050_raw_t *d)
{
    zc_u8 b[14];
    zc_s16 t;
    if (!i2c_read_reg(MPU6050_ADDR, 0x3B, b, 14)) { return 0; }
    d->ax = (zc_s16)((b[0] << 8) | b[1]);
    d->ay = (zc_s16)((b[2] << 8) | b[3]);
    d->az = (zc_s16)((b[4] << 8) | b[5]);
    t     = (zc_s16)((b[6] << 8) | b[7]);
    d->gx = (zc_s16)((b[8] << 8) | b[9]);
    d->gy = (zc_s16)((b[10] << 8) | b[11]);
    d->gz = (zc_s16)((b[12] << 8) | b[13]);
    /* 温度 = raw / 340 + 36.53 */
    d->temp_x100 = (zc_s16)(((zc_s32)t * 100) / 340 + 3653);
    return 1;
}
