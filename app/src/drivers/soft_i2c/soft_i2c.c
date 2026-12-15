#include "soft_i2c.h"

#if defined(ZC_PLATFORM_C51)
    #define SCL_H()   (I2C_SCL = 1)
    #define SCL_L()   (I2C_SCL = 0)
    #define SDA_H()   (I2C_SDA = 1)
    #define SDA_L()   (I2C_SDA = 0)
    #define SDA_RD()  (I2C_SDA)
#else
    #define SCL_H()   ZC_PIN_SET(I2C_SCL_PORT, I2C_SCL_PIN)
    #define SCL_L()   ZC_PIN_CLR(I2C_SCL_PORT, I2C_SCL_PIN)
    #define SDA_H()   ZC_PIN_SET(I2C_SDA_PORT, I2C_SDA_PIN)
    #define SDA_L()   ZC_PIN_CLR(I2C_SDA_PORT, I2C_SDA_PIN)
    #define SDA_RD()  ZC_PIN_READ(I2C_SDA_PORT, I2C_SDA_PIN)
#endif
#define I2C_DLY()  zc_delay_us(I2C_DELAY_US)

void i2c_init(void)
{
    SDA_H();
    SCL_H();
    I2C_DLY();
}

void i2c_start(void)
{
    SDA_H(); SCL_H(); I2C_DLY();
    SDA_L(); I2C_DLY();
    SCL_L(); I2C_DLY();
}

void i2c_stop(void)
{
    SDA_L(); SCL_L(); I2C_DLY();
    SCL_H(); I2C_DLY();
    SDA_H(); I2C_DLY();
}

zc_u8 i2c_write_byte(zc_u8 dat)
{
    zc_u8 i, ack;
    for (i = 0; i < 8; i++) {
        if (dat & 0x80) { SDA_H(); } else { SDA_L(); }
        dat <<= 1;
        I2C_DLY();
        SCL_H(); I2C_DLY();
        SCL_L();
    }
    SDA_H();                 /* 释放 SDA，读取 ACK */
    I2C_DLY();
    SCL_H(); I2C_DLY();
    ack = SDA_RD() ? 0 : 1;
    SCL_L(); I2C_DLY();
    return ack;
}

zc_u8 i2c_read_byte(zc_u8 ack)
{
    zc_u8 i, dat = 0;
    SDA_H();
    for (i = 0; i < 8; i++) {
        dat <<= 1;
        SCL_H(); I2C_DLY();
        if (SDA_RD()) { dat |= 0x01; }
        SCL_L(); I2C_DLY();
    }
    if (ack) { SDA_L(); } else { SDA_H(); }
    I2C_DLY();
    SCL_H(); I2C_DLY();
    SCL_L();
    SDA_H();
    I2C_DLY();
    return dat;
}

zc_u8 i2c_write_reg(zc_u8 addr, zc_u8 reg, const zc_u8 *buf, zc_u16 len)
{
    zc_u16 i;
    i2c_start();
    if (!i2c_write_byte((zc_u8)(addr << 1))) { i2c_stop(); return 0; }
    if (!i2c_write_byte(reg)) { i2c_stop(); return 0; }
    for (i = 0; i < len; i++) {
        if (!i2c_write_byte(buf[i])) { i2c_stop(); return 0; }
    }
    i2c_stop();
    return 1;
}

zc_u8 i2c_read_reg(zc_u8 addr, zc_u8 reg, zc_u8 *buf, zc_u16 len)
{
    zc_u16 i;
    i2c_start();
    if (!i2c_write_byte((zc_u8)(addr << 1))) { i2c_stop(); return 0; }
    if (!i2c_write_byte(reg)) { i2c_stop(); return 0; }
    i2c_start();
    if (!i2c_write_byte((zc_u8)((addr << 1) | 1))) { i2c_stop(); return 0; }
    for (i = 0; i < len; i++) {
        buf[i] = i2c_read_byte((zc_u8)(i + 1 < len));
    }
    i2c_stop();
    return 1;
}

zc_u8 i2c_scan(zc_u8 *found, zc_u8 max)
{
    zc_u8 addr, n = 0;
    for (addr = 0x08; addr < 0x78; addr++) {
        i2c_start();
        if (i2c_write_byte((zc_u8)(addr << 1))) {
            if (n < max) { found[n] = addr; }
            n++;
        }
        i2c_stop();
    }
    return n;
}
