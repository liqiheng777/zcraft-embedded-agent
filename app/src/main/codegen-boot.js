'use strict';
/**
 * 1.30.0：最小 Bootloader 生成器（STM32F1 / STM32F4，HAL 库）：串口 YMODEM 升级。
 *
 * 生成两部分：
 *   zc_boot/boot/  —— Bootloader 工程的源文件（单独编译、单独烧到 Flash 开头）
 *   zc_boot/app/   —— App 要加的两个文件（设置中断向量表、从 App 里请求进入升级）
 *   zc_boot/*.ld、README.txt —— 两边链接脚本要改的 MEMORY、Keil 的地址设置、上位机怎么发文件
 *
 * 设计：
 *   - Bootloader 用内部 RC（HSI）运行，不依赖外部晶振；串口波特率按 HSI 计算，误差超过 2% 不生成；
 *   - 上电后等 wait_ms，串口收到 'u' 就留在 Bootloader；App 无效（向量表不对）或 App 请求升级时也留下；
 *   - App 请求升级：在 RAM 最后 16 字节写标志再软复位（两边的链接脚本都把这 16 字节让出来，启动代码不会清掉）；
 *   - 掉电安全：App 开头 8 字节（栈顶 + 复位向量）最后才写；升级中途断电，App 判定为无效，下次上电留在 Bootloader 重新升级；
 *   - 每写一个单元都读回比较；文件比 App 区大、链接地址不对（复位向量不在 App 区）都拒绝并提示原因；
 *   - 跳转前：关中断、停 SysTick、清 NVIC 挂起、复位外设时钟、设置 VTOR 和 MSP。
 */
const crypto = require('crypto');
const R = require('./resource');

const GEN = 'zcgen-1.1-boot';
const hdr = (name, params) => `/**
 * ${name}
 * 由 ZCraft Bootloader 生成器（${GEN}）生成，参数：${JSON.stringify(params)}
 * 重新生成会覆盖这个文件；要改行为请改参数重新生成，或把文件复制出去再改。
 */
`;
const hx = (v) => '0x' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0') + 'u';

// F4 的扇区：前 4 个 16 KB、第 5 个 64 KB、后面每个 128 KB（2 MB 的 F429 第二个 Bank 重复一遍，扇区号 12~23）
function f4Sectors(flashKB) {
  const one = [16, 16, 16, 16, 64, 128, 128, 128, 128, 128, 128, 128];
  const list = [];
  let addr = 0x08000000, used = 0;
  const banks = flashKB > 1024 ? 2 : 1;
  for (let b = 0; b < banks; b++) {
    for (let i = 0; i < 12; i++) {
      if (used >= flashKB) break;
      list.push({ n: b * 12 + i, addr, kb: one[i] });
      addr += one[i] * 1024; used += one[i];
    }
  }
  return list;
}

/**
 * spec：{ mcu, uart: { inst, tx, rx, baud }, boot_kb, wait_ms, key }
 */
function generate(spec) {
  const u = spec.uart || {};
  const inst = String(u.inst || 'USART1').toUpperCase();
  const tx = String(u.tx || '').toUpperCase(), rx = String(u.rx || '').toUpperCase();
  const baud = u.baud || 115200;
  if (!tx || !rx) return { ok: false, error: 'Bootloader 要指定升级用的串口引脚：uart: { inst, tx, rx, baud }' };
  const res = R.check({ mcu: spec.mcu, peripherals: [{ type: 'uart', inst, tx, rx, baud }] });
  if (!res.supported && res.supported !== undefined) return { ok: false, error: res.errors[0].msg, resource: res };
  if (!res.ok) return { ok: false, error: '升级串口的资源检查有错误：' + res.errors.map((e) => e.msg).join('；'), resource: res };
  const chip = res.chip;
  const fam = chip.vendor === 'GD' ? 'gd' : chip.family === 'STM32F4' ? 'f4' : chip.family ? 'other' : 'f1';
  if (fam === 'gd') return { ok: false, error: 'Bootloader 生成器这一版支持 STM32F1 和 STM32F4（HAL）；GD32 的 Flash 操作（fmc_page_erase 等）和 ST 不同，还没有生成器' };
  if (fam !== 'f1' && fam !== 'f4') return { ok: false, error: `Bootloader 生成器这一版只支持 STM32F1 和 STM32F4，${chip.mcu || spec.mcu} 不在范围内` };
  const flashKB = chip.flashKB, ramKB = chip.ramKB;
  const hsi = fam === 'f1' ? 8e6 : 16e6;
  const div = Math.round(hsi / baud);
  const actual = hsi / div;
  const errPct = +((actual - baud) / baud * 100).toFixed(2);
  if (Math.abs(errPct) > 2) return { ok: false, error: `Bootloader 用内部 RC（${hsi / 1e6} MHz）运行，${baud} 波特的误差是 ${errPct}%，超过 2%：换成 115200 / 57600 / 9600 之类的波特率` };
  // Flash 布局
  let bootKB = spec.boot_kb || (fam === 'f1' ? 16 : 32);
  const page = fam === 'f1' ? (flashKB > 128 ? 2048 : 1024) : null;
  const sectors = fam === 'f4' ? f4Sectors(flashKB) : null;
  if (fam === 'f1' && (bootKB * 1024) % page) return { ok: false, error: `F1 的 Bootloader 大小要是页大小（${page / 1024} KB）的整数倍` };
  if (fam === 'f4') {
    let acc = 0; const ends = sectors.map((s) => (acc += s.kb));
    if (!ends.includes(bootKB)) return { ok: false, error: `F4 按扇区擦除，Bootloader 大小只能是扇区边界：${ends.slice(0, 7).join(' / ')} KB（默认 32 KB = 扇区 0~1）` };
  }
  if (bootKB < 8) return { ok: false, error: 'Bootloader 至少要 8 KB（HAL 库 + 串口 + Flash 操作大约 6~10 KB）' };
  if (bootKB >= flashKB / 2) return { ok: false, error: `Bootloader 占 ${bootKB} KB，超过 Flash（${flashKB} KB）的一半，App 放不下` };
  const appAddr = 0x08000000 + bootKB * 1024;
  const appSize = (flashKB - bootKB) * 1024;
  const ramBytes = ramKB * 1024;
  const flagAddr = 0x20000000 + ramBytes - 16;
  const waitMs = Math.max(100, Math.min(10000, spec.wait_ms || 1000));
  const key = String(spec.key || 'u').slice(0, 1);
  const HAL = fam === 'f1' ? 'stm32f1xx_hal.h' : 'stm32f4xx_hal.h';
  const remap = fam === 'f1' && res.derived.af[inst] && res.derived.af[inst] !== 'default' ? res.derived.af[inst] : null;
  const afOf = (pin) => (fam === 'f4' ? (res.derived.af[pin] || {}).af : undefined);
  const unit = fam === 'f1' ? 2 : 4;
  const params = { mcu: chip.mcu, uart: inst, tx, rx, baud, boot_kb: bootKB, app_addr: hx(appAddr).slice(0, -1), wait_ms: waitMs };

  const files = {};
  files['zc_boot/boot/zc_boot_cfg.h'] = `${hdr('zc_boot_cfg.h', params)}#ifndef ZC_BOOT_CFG_H
#define ZC_BOOT_CFG_H

/* Flash 布局（${chip.mcu}：Flash ${flashKB} KB，RAM ${ramKB} KB） */
#define ZC_FLASH_BASE      0x08000000u
#define ZC_BOOT_SIZE       ${hx(bootKB * 1024)}   /* Bootloader ${bootKB} KB */
#define ZC_APP_ADDR        ${hx(appAddr)}   /* App 从这里开始 */
#define ZC_APP_SIZE        ${hx(appSize)}   /* App 最大 ${appSize / 1024} KB */
#define ZC_RAM_BASE        0x20000000u
#define ZC_RAM_SIZE        ${hx(ramBytes)}
/* RAM 最后 16 字节留给"请求升级"标志：Bootloader 和 App 的链接脚本都要把 RAM 长度减 16 字节 */
#define ZC_BOOT_FLAG_ADDR  ${hx(flagAddr)}
#define ZC_BOOT_MAGIC      0x5A43424Fu   /* "ZCBO" */

#define ZC_BOOT_WAIT_MS    ${waitMs}u        /* 上电后等多久（毫秒）：串口收到 '${key}' 就留在 Bootloader */
#define ZC_BOOT_KEY        '${key}'
#define ZC_BOOT_BAUD       ${baud}u     /* 内部 RC ${hsi / 1e6} MHz：实际 ${Math.round(actual)} 波特，误差 ${errPct}% */
#ifndef ZC_YM_PACKET_TIMEOUT_MS
#define ZC_YM_PACKET_TIMEOUT_MS 5000u   /* 传输中等下一个包最多多久；连续 10 次超时或出错就放弃，回到等待升级 */
#endif

#endif
`;
  // ---------- Flash 操作 ----------
  const sectorTable = fam === 'f4' ? `static const uint32_t s_sec_addr[] = { ${sectors.map((s) => hx(s.addr)).join(', ')}, ${hx(0x08000000 + flashKB * 1024)} };
static const uint32_t s_sec_num[] = { ${sectors.map((s) => s.n + 'u').join(', ')} };
#define ZC_SECTORS ${sectors.length}u
` : '';
  files['zc_boot/boot/zc_flash.h'] = `${hdr('zc_flash.h', params)}#ifndef ZC_FLASH_H
#define ZC_FLASH_H
#include <stdint.h>

/* 擦掉 App 区开头 size 字节所在的${fam === 'f1' ? '页' : '扇区'}；0 成功 */
int zc_flash_erase_app(uint32_t size);
/* 在 addr 写 len 字节并读回比较（addr 和 len 要按 ${unit} 字节对齐）；0 成功，-1 写失败，-2 读回不一致 */
int zc_flash_write(uint32_t addr, const uint8_t *data, uint32_t len);

#endif
`;
  files['zc_boot/boot/zc_flash.c'] = `${hdr('zc_flash.c', params)}#include "${HAL}"
#include "zc_boot_cfg.h"
#include "zc_flash.h"

${sectorTable}
int zc_flash_erase_app(uint32_t size)
{
  FLASH_EraseInitTypeDef e = {0};
  uint32_t err = 0;
  HAL_StatusTypeDef st;
  if (size == 0u || size > ZC_APP_SIZE) return -1;
${fam === 'f1' ? `  e.TypeErase = FLASH_TYPEERASE_PAGES;
  e.PageAddress = ZC_APP_ADDR;
  e.NbPages = (size + ${page - 1}u) / ${page}u;   /* 每页 ${page} 字节 */` : `  {
    uint32_t i, first = 0xFFFFFFFFu, last = 0;
    for (i = 0; i < ZC_SECTORS; i++) {
      if (s_sec_addr[i + 1u] <= ZC_APP_ADDR || s_sec_addr[i] >= ZC_APP_ADDR + size) continue;   /* 和 [App 起点, App 起点 + size) 不重叠 */
      if (first == 0xFFFFFFFFu) first = i;
      last = i;
    }
    if (first == 0xFFFFFFFFu) return -1;
    e.TypeErase = FLASH_TYPEERASE_SECTORS;
    e.Sector = s_sec_num[first];
    e.NbSectors = last - first + 1u;
    e.VoltageRange = FLASH_VOLTAGE_RANGE_3;   /* 2.7~3.6 V */
  }`}
  HAL_FLASH_Unlock();
  st = HAL_FLASHEx_Erase(&e, &err);
  HAL_FLASH_Lock();
  return (st == HAL_OK && err == 0xFFFFFFFFu) ? 0 : -1;
}

int zc_flash_write(uint32_t addr, const uint8_t *data, uint32_t len)
{
  uint32_t i;
  int r = 0;
  if ((addr % ${unit}u) != 0u || (len % ${unit}u) != 0u) return -1;
  if (addr < ZC_APP_ADDR || addr + len > ZC_APP_ADDR + ZC_APP_SIZE) return -1;   /* 只允许写 App 区，保护 Bootloader 自己 */
  HAL_FLASH_Unlock();
  for (i = 0; i < len; i += ${unit}u) {
    uint32_t v = (uint32_t)data[i] | ((uint32_t)data[i + 1u] << 8)${unit === 4 ? ' | ((uint32_t)data[i + 2u] << 16) | ((uint32_t)data[i + 3u] << 24)' : ''};
    if (HAL_FLASH_Program(${unit === 2 ? 'FLASH_TYPEPROGRAM_HALFWORD' : 'FLASH_TYPEPROGRAM_WORD'}, addr + i, (uint64_t)v) != HAL_OK) { r = -1; break; }
    if (*(volatile uint${unit * 8}_t *)(addr + i) != (uint${unit * 8}_t)v) { r = -2; break; }   /* 读回比较 */
  }
  HAL_FLASH_Lock();
  return r;
}
`;
  // ---------- YMODEM ----------
  files['zc_boot/boot/zc_ymodem.h'] = `${hdr('zc_ymodem.h', params)}#ifndef ZC_YMODEM_H
#define ZC_YMODEM_H
#include <stdint.h>

typedef enum {
  ZC_YM_OK = 0,        /* 收完并写好 */
  ZC_YM_TIMEOUT = -1,  /* 一直没有开始传 */
  ZC_YM_ABORT = -2,    /* 上位机取消 */
  ZC_YM_TOO_BIG = -3,  /* 文件比 App 区大 */
  ZC_YM_FLASH = -4,    /* 擦除 / 写入 / 读回失败 */
  ZC_YM_PROTO = -5,    /* 连续出错太多次 */
  ZC_YM_BAD_IMAGE = -6 /* 不是给这个地址链接的 bin（复位向量不在 App 区，或者发的是 hex） */
} zc_ym_result_t;

/* 用 YMODEM（CRC16，128 / 1024 字节包）接收一个文件写到 App 区；*size 返回文件大小 */
zc_ym_result_t zc_ymodem_receive(uint32_t *size);

/* 由 boot_main.c 提供：从串口收 / 发字节 */
int zc_uart_getc(uint8_t *c, uint32_t timeout_ms);   /* 0 收到，-1 超时 */
int zc_uart_read(uint8_t *buf, uint32_t len, uint32_t timeout_ms);
void zc_uart_putc(uint8_t c);

#endif
`;
  files['zc_boot/boot/zc_ymodem.c'] = `${hdr('zc_ymodem.c', params)}#include <string.h>
#include "zc_boot_cfg.h"
#include "zc_flash.h"
#include "zc_ymodem.h"

#define SOH 0x01u
#define STX 0x02u
#define EOT 0x04u
#define ACK 0x06u
#define NAK 0x15u
#define CAN 0x18u
#define CRC_C 0x43u   /* 'C'：请求用 CRC16 模式 */
#define MAX_ERRORS 10u

static uint8_t s_pkt[1024u + 4u];
static uint8_t s_head[8];   /* App 开头 8 字节（栈顶 + 复位向量）：全部写完才写它们，掉电不会留下"看起来有效"的半个 App */

static uint16_t crc16(const uint8_t *p, uint32_t n)
{
  uint16_t c = 0;
  while (n--) {
    uint8_t i;
    c ^= (uint16_t)((uint16_t)*p++ << 8);
    for (i = 0; i < 8u; i++) c = (uint16_t)((c & 0x8000u) ? (((uint32_t)c << 1) ^ 0x1021u) : ((uint32_t)c << 1));
  }
  return c;
}

static void flush_input(void)
{
  uint8_t c;
  while (zc_uart_getc(&c, 50u) == 0) { }
}

static void cancel(void) { zc_uart_putc(CAN); zc_uart_putc(CAN); }

/* 收一个包：返回数据长度（128 / 1024），0 = EOT，-1 = 超时，-2 = 坏包，-3 = 对方取消 */
static int recv_packet(uint8_t *seq, uint32_t timeout_ms)
{
  uint8_t h, c2;
  uint32_t len;
  uint16_t crc;
  if (zc_uart_getc(&h, timeout_ms) != 0) return -1;
  if (h == EOT) return 0;
  if (h == CAN) { if (zc_uart_getc(&c2, 1000u) == 0 && c2 == CAN) return -3; return -2; }
  if (h != SOH && h != STX) return -2;
  len = (h == SOH) ? 128u : 1024u;
  if (zc_uart_read(s_pkt, len + 4u, 2000u) != 0) return -2;
  if ((uint8_t)(s_pkt[0] ^ s_pkt[1]) != 0xFFu) return -2;   /* 包号和包号反码 */
  crc = (uint16_t)(((uint16_t)s_pkt[len + 2u] << 8) | s_pkt[len + 3u]);
  if (crc16(&s_pkt[2], len) != crc) return -2;
  *seq = s_pkt[0];
  return (int)len;
}

/* 把一段数据写到 App 区 off 处；开头 8 字节先留着 */
static int write_data(uint32_t off, const uint8_t *d, uint32_t n)
{
  uint8_t tail[${unit}];
  uint32_t i, whole;
  if (off < 8u) {
    uint32_t k = 8u - off;
    if (k > n) k = n;
    memcpy(&s_head[off], d, k);
    off += k; d += k; n -= k;
    if (n == 0u) return 0;
  }
  whole = n - (n % ${unit}u);
  if (whole && zc_flash_write(ZC_APP_ADDR + off, d, whole) != 0) return -1;
  if (n != whole) {   /* 文件最后不足 ${unit} 字节：补 0xFF */
    for (i = 0; i < ${unit}u; i++) tail[i] = (i < n - whole) ? d[whole + i] : 0xFFu;
    if (zc_flash_write(ZC_APP_ADDR + off + whole, tail, ${unit}u) != 0) return -1;
  }
  return 0;
}

static uint32_t parse_size(const uint8_t *p, uint32_t len)
{
  uint32_t i = 0, v = 0;
  while (i < len && p[i] != 0u) i++;   /* 跳过文件名 */
  i++;
  while (i < len && p[i] == ' ') i++;
  while (i < len && p[i] >= '0' && p[i] <= '9') { v = v * 10u + (uint32_t)(p[i] - '0'); i++; }
  return v;
}

zc_ym_result_t zc_ymodem_receive(uint32_t *size)
{
  uint32_t errors = 0, tries = 0, got = 0, total = 0;
  uint8_t expect = 0, seq = 0;
  int started = 0, eot = 0, n;
  memset(s_head, 0xFF, sizeof(s_head));
  *size = 0;
  for (;;) {
    if (!started) zc_uart_putc(CRC_C);
    n = recv_packet(&seq, started ? ZC_YM_PACKET_TIMEOUT_MS : 1000u);
    if (n == -1) {
      if (!started) { if (++tries >= 60u) return ZC_YM_TIMEOUT; continue; }   /* 等 60 秒没有开始传 */
      if (++errors >= MAX_ERRORS) { cancel(); return ZC_YM_PROTO; }
      zc_uart_putc(NAK);
      continue;
    }
    if (n == -3) return ZC_YM_ABORT;
    if (n == -2) {
      if (++errors >= MAX_ERRORS) { cancel(); return ZC_YM_PROTO; }
      flush_input();
      zc_uart_putc(NAK);
      continue;
    }
    if (n == 0) {   /* EOT：第一次回 NAK，第二次回 ACK，然后等结束包（空的 0 号包） */
      if (!eot) { eot = 1; zc_uart_putc(NAK); continue; }
      zc_uart_putc(ACK);
      zc_uart_putc(CRC_C);
      expect = 0;
      started = 2;
      continue;
    }
    errors = 0;
    if (started == 2 && seq == 0u) {   /* 结束包 */
      zc_uart_putc(ACK);
      break;
    }
    if (!started && seq == 0u) {   /* 0 号包：文件名和大小 */
      if (s_pkt[2] == 0u) { zc_uart_putc(ACK); return ZC_YM_ABORT; }   /* 空文件名：上位机没有文件要发 */
      total = parse_size(&s_pkt[2], (uint32_t)n);
      if (total == 0u || total > ZC_APP_SIZE) { cancel(); return ZC_YM_TOO_BIG; }
      if (zc_flash_erase_app(total) != 0) { cancel(); return ZC_YM_FLASH; }
      started = 1;
      expect = 1;
      zc_uart_putc(ACK);
      zc_uart_putc(CRC_C);
      continue;
    }
    if (started == 1 && seq == (uint8_t)(expect - 1u)) { zc_uart_putc(ACK); continue; }   /* 重发的上一包：已经写过了 */
    if (started != 1 || seq != expect) { cancel(); return ZC_YM_PROTO; }
    {
      uint32_t k = (uint32_t)n;
      if (got + k > total) k = total - got;   /* 最后一包后面是填充字节 */
      if (k && write_data(got, &s_pkt[2], k) != 0) { cancel(); return ZC_YM_FLASH; }
      got += k;
    }
    expect++;
    zc_uart_putc(ACK);
  }
  if (got != total) return ZC_YM_PROTO;
  /* 检查是不是给 App 地址链接的 bin：栈顶在 RAM 里，复位向量在 App 区（奇数地址：Thumb） */
  {
    uint32_t sp = (uint32_t)s_head[0] | ((uint32_t)s_head[1] << 8) | ((uint32_t)s_head[2] << 16) | ((uint32_t)s_head[3] << 24);
    uint32_t pc = (uint32_t)s_head[4] | ((uint32_t)s_head[5] << 8) | ((uint32_t)s_head[6] << 16) | ((uint32_t)s_head[7] << 24);
    if (sp < ZC_RAM_BASE || sp > ZC_RAM_BASE + ZC_RAM_SIZE || pc < ZC_APP_ADDR || pc >= ZC_APP_ADDR + total || (pc & 1u) == 0u) return ZC_YM_BAD_IMAGE;
  }
  if (zc_flash_write(ZC_APP_ADDR, s_head, 8u) != 0) return ZC_YM_FLASH;   /* 最后写开头 8 字节：这之后 App 才算有效 */
  *size = total;
  return ZC_YM_OK;
}
`;
  // ---------- main ----------
  const gpio = (pin, mode, pull, af, sig) => `  __HAL_RCC_GPIO${pin[1]}_CLK_ENABLE();
  g.Pin = GPIO_PIN_${+pin.slice(2)}; g.Mode = ${mode}; g.Pull = ${pull}; g.Speed = GPIO_SPEED_FREQ_HIGH;${af !== undefined ? ` g.Alternate = ${af}u;` : ''}   /* ${sig} */
  HAL_GPIO_Init(GPIO${pin[1]}, &g);`;
  files['zc_boot/boot/boot_main.c'] = `${hdr('boot_main.c', params)}#include <string.h>
#include "${HAL}"
#include "zc_boot_cfg.h"
#include "zc_flash.h"
#include "zc_ymodem.h"

static UART_HandleTypeDef s_uart;

int zc_uart_getc(uint8_t *c, uint32_t timeout_ms) { return (HAL_UART_Receive(&s_uart, c, 1u, timeout_ms) == HAL_OK) ? 0 : -1; }
int zc_uart_read(uint8_t *buf, uint32_t len, uint32_t timeout_ms) { return (HAL_UART_Receive(&s_uart, buf, (uint16_t)len, timeout_ms) == HAL_OK) ? 0 : -1; }
void zc_uart_putc(uint8_t c) { (void)HAL_UART_Transmit(&s_uart, &c, 1u, 100u); }
static void puts_(const char *s) { (void)HAL_UART_Transmit(&s_uart, (uint8_t *)s, (uint16_t)strlen(s), 1000u); }

static void hex32(uint32_t v)
{
  char b[11];
  int i;
  b[0] = '0'; b[1] = 'x';
  for (i = 0; i < 8; i++) { uint32_t d = (v >> (28 - 4 * i)) & 0xFu; b[2 + i] = (char)(d < 10u ? '0' + d : 'A' + d - 10u); }
  b[10] = 0;
  puts_(b);
}

static void uart_init(void)
{
  GPIO_InitTypeDef g = {0};
${remap ? `  __HAL_RCC_AFIO_CLK_ENABLE();\n  ${remap}();\n` : ''}  __HAL_RCC_${inst}_CLK_ENABLE();
${gpio(tx, 'GPIO_MODE_AF_PP', 'GPIO_NOPULL', afOf(tx), inst + '_TX')}
${gpio(rx, fam === 'f1' ? 'GPIO_MODE_INPUT' : 'GPIO_MODE_AF_PP', 'GPIO_PULLUP', afOf(rx), inst + '_RX')}
  s_uart.Instance = ${inst};
  s_uart.Init.BaudRate = ZC_BOOT_BAUD;
  s_uart.Init.WordLength = UART_WORDLENGTH_8B;
  s_uart.Init.StopBits = UART_STOPBITS_1;
  s_uart.Init.Parity = UART_PARITY_NONE;
  s_uart.Init.Mode = UART_MODE_TX_RX;
  s_uart.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  s_uart.Init.OverSampling = UART_OVERSAMPLING_16;
  (void)HAL_UART_Init(&s_uart);
}

/* App 有效：栈顶在 RAM 里，复位向量在 App 区（奇数：Thumb） */
static int app_valid(void)
{
  uint32_t sp = *(volatile uint32_t *)ZC_APP_ADDR;
  uint32_t pc = *(volatile uint32_t *)(ZC_APP_ADDR + 4u);
  return sp >= ZC_RAM_BASE && sp <= ZC_RAM_BASE + ZC_RAM_SIZE && pc >= ZC_APP_ADDR && pc < ZC_APP_ADDR + ZC_APP_SIZE && (pc & 1u) != 0u;
}

static void jump_to_app(void)
{
  uint32_t sp = *(volatile uint32_t *)ZC_APP_ADDR;
  uint32_t pc = *(volatile uint32_t *)(ZC_APP_ADDR + 4u);
  uint32_t i;
  void (*entry)(void) = (void (*)(void))pc;
  if (sp < ZC_RAM_BASE || sp > ZC_RAM_BASE + ZC_RAM_SIZE || (pc & 1u) == 0u) return;   /* 再查一次：App 区是空的（0xFFFFFFFF）时跳过去会硬件错误 */
  (void)HAL_UART_DeInit(&s_uart);
  (void)HAL_RCC_DeInit();   /* 时钟回到复位状态（HSI），App 自己再配置 */
  (void)HAL_DeInit();
  __disable_irq();
  SysTick->CTRL = 0; SysTick->LOAD = 0; SysTick->VAL = 0;   /* 停 SysTick：否则 App 还没准备好就进中断 */
  for (i = 0; i < 8u; i++) { NVIC->ICER[i] = 0xFFFFFFFFu; NVIC->ICPR[i] = 0xFFFFFFFFu; }   /* 关掉并清除所有挂起的中断 */
  SCB->VTOR = ZC_APP_ADDR;   /* 中断向量表指向 App */
  __DSB(); __ISB();
  __set_MSP(sp);
  __enable_irq();   /* 和复位后一样：PRIMASK = 0 */
  entry();
  for (;;) { }
}

int main(void)
{
  volatile uint32_t *flag = (volatile uint32_t *)ZC_BOOT_FLAG_ADDR;
  int stay = 0;
  uint32_t t0;
  if (*flag == ZC_BOOT_MAGIC) stay = 1;   /* App 请求升级 */
  *flag = 0;
  HAL_Init();   /* 系统时钟用内部 RC（${hsi / 1e6} MHz） */
  uart_init();
  puts_("\\r\\nZC-BOOT ${chip.mcu} app@");
  hex32(ZC_APP_ADDR);
  if (!app_valid()) { puts_(" (no app)"); stay = 1; }
  puts_("\\r\\n");
  if (!stay) {
    uint8_t c;
    puts_("press '${key}' to update\\r\\n");
    t0 = HAL_GetTick();
    while (HAL_GetTick() - t0 < ZC_BOOT_WAIT_MS) {
      if (zc_uart_getc(&c, 10u) == 0 && c == (uint8_t)ZC_BOOT_KEY) { stay = 1; break; }
    }
    if (!stay) jump_to_app();
  }
  for (;;) {
    uint32_t size = 0;
    zc_ym_result_t r;
    puts_("send the .bin with YMODEM (1K)...\\r\\n");
    r = zc_ymodem_receive(&size);
    HAL_Delay(500u);   /* 等上位机退出 YMODEM 界面再打印 */
    if (r == ZC_YM_OK) { puts_("\\r\\nupdate ok, size "); hex32(size); puts_(", starting app\\r\\n"); HAL_Delay(50u); jump_to_app(); }
    else if (r == ZC_YM_TOO_BIG) puts_("\\r\\nerror: file larger than app area\\r\\n");
    else if (r == ZC_YM_FLASH) puts_("\\r\\nerror: flash erase/write/verify failed\\r\\n");
    else if (r == ZC_YM_BAD_IMAGE) puts_("\\r\\nerror: not a .bin linked at app address (check linker script / send .bin not .hex)\\r\\n");
    else if (r == ZC_YM_ABORT) puts_("\\r\\ncancelled\\r\\n");
    else if (r == ZC_YM_TIMEOUT) { if (app_valid()) jump_to_app(); }
    else puts_("\\r\\nerror: transfer failed, retry\\r\\n");
  }
}

/* HAL 需要的 SysTick 中断 */
void SysTick_Handler(void) { HAL_IncTick(); }
`;
  // ---------- App 侧 ----------
  files['zc_boot/app/zc_app_boot.h'] = `${hdr('zc_app_boot.h', params)}#ifndef ZC_APP_BOOT_H
#define ZC_APP_BOOT_H
#include <stdint.h>

#define ZC_APP_ADDR        ${hx(appAddr)}
#define ZC_BOOT_FLAG_ADDR  ${hx(flagAddr)}
#define ZC_BOOT_MAGIC      0x5A43424Fu

/* 在 main 的第一行调用：把中断向量表指到 App（或者在 system_xxx.c 里设 VECT_TAB_OFFSET = ${hx(bootKB * 1024)}，两种做一种） */
void ZC_App_Init(void);
/* 请求升级：写标志后软复位，Bootloader 看到标志就留下来等 YMODEM 文件（不用按复位、不用掐时间按键） */
void ZC_App_EnterBootloader(void);

#endif
`;
  files['zc_boot/app/zc_app_boot.c'] = `${hdr('zc_app_boot.c', params)}#include "zc_app_boot.h"

/* 直接写内核寄存器（所有 Cortex-M3 / M4 一样），不依赖 HAL / 标准库，App 用哪种库都可以 */
#define ZC_SCB_VTOR   (*(volatile uint32_t *)0xE000ED08u)
#define ZC_SCB_AIRCR  (*(volatile uint32_t *)0xE000ED0Cu)

void ZC_App_Init(void)
{
  ZC_SCB_VTOR = ZC_APP_ADDR;
  __asm volatile ("dsb 0xF" ::: "memory");
  __asm volatile ("isb 0xF" ::: "memory");
}

void ZC_App_EnterBootloader(void)
{
  *(volatile uint32_t *)ZC_BOOT_FLAG_ADDR = ZC_BOOT_MAGIC;
  __asm volatile ("dsb 0xF" ::: "memory");
  ZC_SCB_AIRCR = (0x5FAu << 16) | (ZC_SCB_AIRCR & 0x700u) | (1u << 2);   /* SYSRESETREQ：软复位 */
  __asm volatile ("dsb 0xF" ::: "memory");
  for (;;) { }
}
`;
  const ramLen = ramBytes - 16;
  files['zc_boot/boot_memory.ld'] = `/* Bootloader 工程的链接脚本：把 MEMORY 换成下面这段（RAM 让出最后 16 字节给升级标志） */
MEMORY
{
  RAM (xrw)  : ORIGIN = 0x20000000, LENGTH = ${ramLen}
  FLASH (rx) : ORIGIN = 0x08000000, LENGTH = ${bootKB}K
}
/* _estack 要等于 ORIGIN(RAM) + LENGTH(RAM)（CubeMX 生成的脚本本来就是这样写的） */
`;
  files['zc_boot/app_memory.ld'] = `/* App 工程的链接脚本：把 MEMORY 换成下面这段 */
MEMORY
{
  RAM (xrw)  : ORIGIN = 0x20000000, LENGTH = ${ramLen}
  FLASH (rx) : ORIGIN = ${hx(appAddr).slice(0, -1)}, LENGTH = ${appSize / 1024}K
}
`;
  files['zc_boot/README.txt'] = `ZCraft 生成的最小 Bootloader（${chip.mcu}，串口 YMODEM 升级）
================================================================

Flash 布局
  0x08000000 ~ ${hx(appAddr - 1).slice(0, -1)}  Bootloader（${bootKB} KB）
  ${hx(appAddr).slice(0, -1)} ~ ${hx(0x08000000 + flashKB * 1024 - 1).slice(0, -1)}  App（最大 ${appSize / 1024} KB）
  RAM 最后 16 字节（${hx(flagAddr).slice(0, -1)}）：App 请求升级的标志，两边都不要用

一、Bootloader 工程
  1. 新建一个 ${fam === 'f1' ? 'STM32F1' : 'STM32F4'} 的 HAL 工程（CubeMX 生成或复制已有工程），只保留 HAL 库、启动文件和 system 文件；
  2. 把 boot/ 里的 5 个文件加进工程（boot_main.c 里有 main 和 SysTick_Handler，去掉工程原来的 main.c、${fam === 'f1' ? 'stm32f1xx_it.c' : 'stm32f4xx_it.c'} 里的 SysTick_Handler）；
  3. HAL 要打开的模块：GPIO、UART、FLASH、RCC、CORTEX（stm32${fam}xx_hal_conf.h 里对应的 HAL_xxx_MODULE_ENABLED）；
  4. 链接：GCC 把链接脚本的 MEMORY 换成 boot_memory.ld；Keil 在 Options → Target 里设
       IROM1 Start 0x08000000  Size ${hx(bootKB * 1024).slice(0, -1)}
       IRAM1 Start 0x20000000  Size ${'0x' + ramLen.toString(16).toUpperCase()}
  5. 编译后用 ST-Link 烧到板子上（只需要烧一次）。用 -Os 优化编译，${bootKB} KB 才够用。

二、App 工程（你原来的工程）
  1. 链接地址改到 App 区：
       GCC：链接脚本的 MEMORY 换成 app_memory.ld；
       Keil：IROM1 Start ${hx(appAddr).slice(0, -1)}  Size ${'0x' + appSize.toString(16).toUpperCase()}；IRAM1 Size ${'0x' + ramLen.toString(16).toUpperCase()}
  2. 中断向量表：把 app/zc_app_boot.c、zc_app_boot.h 加进工程，main 第一行调用 ZC_App_Init()；
     或者在 system_stm32${fam}xx.c 里打开 USER_VECT_TAB_ADDRESS 并把 VECT_TAB_OFFSET 设成 ${hx(bootKB * 1024).slice(0, -1)}（两种做一种）；
  3. 需要远程升级时调用 ZC_App_EnterBootloader()（例如收到串口命令 "update"），板子会软复位进 Bootloader 等文件；
  4. 编译出 .bin（GCC：arm-none-eabi-objcopy -O binary app.elf app.bin；Keil：After Build 里用 fromelf --bin），升级要发 .bin，不能发 .hex。

三、怎么升级
  1. 串口工具接 ${inst}（${tx} 是 TX、${rx} 是 RX），${baud} 8N1；
  2. 板子复位后 ${waitMs} ms 内按 '${key}'（或者 App 里调用 ZC_App_EnterBootloader()），看到 "send the .bin with YMODEM" 和连续的 C；
  3. 用 YMODEM 发送 .bin：Tera Term（文件 → 传输 → YMODEM → 发送）、SecureCRT、Xshell 都可以；Linux：sz --ymodem app.bin < /dev/ttyUSB0 > /dev/ttyUSB0；
  4. 显示 "update ok" 后自动跳到新的 App。

安全设计
  - App 开头 8 字节（栈顶和复位向量）最后才写：升级中途断电，App 判定为无效，下次上电自动留在 Bootloader，重新发一次就行；
  - 每写一个单元都读回比较；文件比 App 区大、不是按 App 地址链接的 bin（例如忘了改链接脚本），都会拒绝并打印原因；
  - Bootloader 只允许写 App 区，不会擦掉自己。
  - 没有做的：镜像签名 / 加密（防止别人刷进不是你的固件）、双分区回滚。产品需要时再加。

待验证（必须在真实板子上做）
  - 跳转后 App 正常运行、中断正常（VTOR 已设置）；
  - 升级中途拔电后再上电，停在 Bootloader，重新升级成功；
  - App 里调用 ZC_App_EnterBootloader() 能进入升级。
`;
  const out = {};
  for (const k of Object.keys(files).sort()) out[k] = files[k];
  const notes = [
    `Bootloader ${bootKB} KB（0x08000000），App 从 ${hx(appAddr).slice(0, -1)} 开始（最大 ${appSize / 1024} KB）；两个工程分开编译，步骤见 zc_boot/README.txt`,
    `升级串口 ${inst}（TX ${tx} / RX ${rx}），${baud} 波特，Bootloader 用内部 RC 运行（误差 ${errPct}%）`,
    'App 工程要改两处：链接地址（app_memory.ld 或 Keil 的 IROM1）和中断向量表（main 第一行调用 ZC_App_Init()），漏了任何一处 App 都跑不起来',
    'Bootloader 工程要用 -Os 编译；上板后按 README 的"待验证"三项实测',
  ];
  return {
    ok: true, files: out, resource: res, notes, warnings: [], kind: 'bootloader',
    layout: { boot_addr: '0x08000000', boot_kb: bootKB, app_addr: hx(appAddr).slice(0, -1), app_kb: appSize / 1024, flag_addr: hx(flagAddr).slice(0, -1), ram_len_bytes: ramLen },
    sha: crypto.createHash('sha256').update(JSON.stringify(out)).digest('hex').slice(0, 16),
    usage: '看 zc_boot/README.txt：Bootloader 单独建工程编译烧录一次；App 改链接地址和中断向量表；升级用 YMODEM 发 .bin。',
  };
}

module.exports = { generate, f4Sectors, GEN };
