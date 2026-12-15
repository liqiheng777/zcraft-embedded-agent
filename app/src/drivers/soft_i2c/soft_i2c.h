/**
 * 软件模拟 I2C（主机）
 * 引脚要求：SCL、SDA 配置为【开漏输出】并有上拉电阻（模块板上一般自带 4.7k~10k 上拉）
 *   HAL：CubeMX 里把两个引脚设为 GPIO_Output，Mode = Output Open Drain，Pull-up
 *   STD：GPIO_Mode_Out_OD
 *   51 ：准双向口，直接使用
 */
#ifndef SOFT_I2C_H
#define SOFT_I2C_H
#include "zc_port.h"

/* ====== 移植区：修改引脚 ====== */
#if defined(ZC_PLATFORM_HAL)
    #define I2C_SCL_PORT  GPIOB
    #define I2C_SCL_PIN   GPIO_PIN_6
    #define I2C_SDA_PORT  GPIOB
    #define I2C_SDA_PIN   GPIO_PIN_7
#elif defined(ZC_PLATFORM_STD)
    #define I2C_SCL_PORT  GPIOB
    #define I2C_SCL_PIN   GPIO_Pin_6
    #define I2C_SDA_PORT  GPIOB
    #define I2C_SDA_PIN   GPIO_Pin_7
#elif defined(ZC_PLATFORM_C51)
    sbit I2C_SCL = P2^0;
    sbit I2C_SDA = P2^1;
#else
    #define I2C_SCL_PORT  0
    #define I2C_SCL_PIN   0
    #define I2C_SDA_PORT  0
    #define I2C_SDA_PIN   1
#endif
/* 每个半周期的延时（us），5 us 约 100 kHz */
#define I2C_DELAY_US  5
/* ============================== */

void  i2c_init(void);
void  i2c_start(void);
void  i2c_stop(void);
zc_u8 i2c_write_byte(zc_u8 dat);          /* 返回 1 表示收到 ACK */
zc_u8 i2c_read_byte(zc_u8 ack);           /* ack=1 回应 ACK，ack=0 回应 NACK */

/* 寄存器读写封装：addr 为 7 位地址；返回 1 成功，0 失败（无应答） */
zc_u8 i2c_write_reg(zc_u8 addr, zc_u8 reg, const zc_u8 *buf, zc_u16 len);
zc_u8 i2c_read_reg(zc_u8 addr, zc_u8 reg, zc_u8 *buf, zc_u16 len);
/* 扫描总线，返回找到的设备数量，地址写入 found[]（最多 max 个） */
zc_u8 i2c_scan(zc_u8 *found, zc_u8 max);

#endif
