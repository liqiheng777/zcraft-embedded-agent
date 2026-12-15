#include <stdio.h>
#include <string.h>
#include "aht20.h"
#include "bmp280.h"
#include "at24c02.h"
extern unsigned char bmp_regs[256], eep[256];
extern int eep_page_violations;
void sim_aht_set(unsigned long rh, unsigned long t, unsigned char (*crc)(const unsigned char *, unsigned char));
static int fails;
#define CHECK(c, ...) do { if (!(c)) { fails++; printf("FAIL "); } else printf("PASS "); printf(__VA_ARGS__); printf("\n"); } while (0)
static void put16(int reg, int v) { bmp_regs[reg] = (unsigned char)(v & 0xFF); bmp_regs[reg + 1] = (unsigned char)((v >> 8) & 0xFF); }

int main(void)
{
    /* AHT20：RH 50 %、T 25 ℃ 的原始值；CRC 用数据手册示例校验 */
    zc_s16 t; zc_u16 h; zc_u8 ex[2] = { 0xBE, 0xEF };
    CHECK(aht20_crc8(ex, 2) == 0x92, "AHT20 CRC8(0xBEEF)=0x%02X（期望 0x92，CRC-8/NRSC-5 多项式 0x31 初值 0xFF）", aht20_crc8(ex, 2));
    sim_aht_set(0x80000UL, 0x60000UL, aht20_crc8);
    CHECK(aht20_init() == 1, "AHT20 初始化（已校准）");
    CHECK(aht20_read(&t, &h) == 1 && t == 250 && h == 500, "AHT20 读数 T=%d（0.1℃） RH=%u（0.1%%）", t, h);
    sim_aht_set(0xFFFFFUL, 0x00000UL, aht20_crc8);
    CHECK(aht20_read(&t, &h) == 1 && t == -500 && h == 999, "AHT20 边界 T=%d RH=%u", t, h);

    /* BMP280：数据手册 3.12 节的计算示例（dig_T1=27504 … adc_T=519888 → 25.08 ℃；adc_P=415148 → 约 100653 Pa） */
    {
        int calib[12] = { 27504, 26435, -1000, 36477, -10685, 3024, 2855, 140, -7, 15500, -14600, 6000 };
        int i; zc_s32 tc; zc_u32 pa; long adcP = 415148, adcT = 519888;
        bmp_regs[0xD0] = 0x58;
        for (i = 0; i < 12; i++) put16(0x88 + i * 2, calib[i]);
        bmp_regs[0xF7] = (unsigned char)(adcP >> 12); bmp_regs[0xF8] = (unsigned char)(adcP >> 4); bmp_regs[0xF9] = (unsigned char)((adcP & 0xF) << 4);
        bmp_regs[0xFA] = (unsigned char)(adcT >> 12); bmp_regs[0xFB] = (unsigned char)(adcT >> 4); bmp_regs[0xFC] = (unsigned char)((adcT & 0xF) << 4);
        CHECK(bmp280_init() == 1 && bmp_regs[0xF4] == 0x27 && bmp_regs[0xF5] == 0xA0, "BMP280 初始化：芯片 ID、读校准参数、写配置 0xF4=0x%02X 0xF5=0x%02X", bmp_regs[0xF4], bmp_regs[0xF5]);
        CHECK(bmp280_read(&tc, &pa) == 1 && tc == 2508, "BMP280 温度 %ld（0.01℃，手册示例 2508）", (long)tc);
        CHECK(pa >= 100640 && pa <= 100665, "BMP280 气压 %lu Pa（手册示例约 100653 Pa）", (unsigned long)pa);
        bmp_regs[0xD0] = 0x55;
        CHECK(bmp280_init() == 0, "BMP280 芯片 ID 不对时初始化失败");
    }

    /* AT24C02：跨页写入要拆分（模拟器件页内回卷），等待写周期，越界拒绝 */
    {
        zc_u8 w[20], r[20]; int i;
        for (i = 0; i < 20; i++) w[i] = (zc_u8)(0xA0 + i);
        memset(eep, 0xFF, sizeof eep);
        CHECK(at24_init() == 1, "AT24C02 应答");
        CHECK(at24_write(5, w, 20) == 1, "AT24C02 从地址 5 写 20 字节（跨 3 页）");
        CHECK(eep_page_violations == 0, "AT24C02 没有跨页写（违规 %d 次）", eep_page_violations);
        CHECK(at24_read(5, r, 20) == 1 && memcmp(w, r, 20) == 0 && eep[4] == 0xFF && eep[25] == 0xFF, "AT24C02 读回一致，前后相邻字节未被改写");
        CHECK(at24_write(250, w, 10) == 0, "AT24C02 越界写入被拒绝");
    }
    printf("%s\n", fails ? "RESULT FAIL" : "RESULT OK");
    return fails ? 1 : 0;
}
