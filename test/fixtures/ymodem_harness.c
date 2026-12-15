/* 1.30.0：在电脑上测 Bootloader 的 YMODEM 接收（zc_ymodem.c 原样编译）。
 * 串口换成 stdin / stdout（接 lrzsz 的 sz --ymodem），Flash 换成内存模拟：
 *   - 擦除把对应页 / 扇区变成 0xFF；
 *   - 写入只能写已擦除的单元（和真的 Flash 一样，写过的位置不能再写），要按单元对齐；
 * 结束后把模拟 Flash 的 App 区写到 argv[1]，结果码写到 stderr。 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <poll.h>
#include <time.h>
#include "zc_boot_cfg.h"
#include "zc_flash.h"
#include "zc_ymodem.h"

#ifndef UNIT
#define UNIT 2
#endif
#ifndef ERASE_UNIT
#define ERASE_UNIT 1024u
#endif
static uint8_t flash[ZC_APP_SIZE];
static int erased_upto = 0;
static long writes = 0, bad_writes = 0;
static double noise = 0.0;   /* 收到的字节按这个概率被改坏（模拟线路干扰） */

int zc_flash_erase_app(uint32_t size)
{
  uint32_t n = (size + ERASE_UNIT - 1u) / ERASE_UNIT * ERASE_UNIT;
  if (size == 0u || size > ZC_APP_SIZE) return -1;
  if (n > ZC_APP_SIZE) n = ZC_APP_SIZE;
  memset(flash, 0xFF, n);
  erased_upto = (int)n;
  return 0;
}

int zc_flash_write(uint32_t addr, const uint8_t *data, uint32_t len)
{
  uint32_t i, off = addr - ZC_APP_ADDR;
  if ((addr % UNIT) || (len % UNIT) || addr < ZC_APP_ADDR || off + len > ZC_APP_SIZE) { bad_writes++; return -1; }
  for (i = 0; i < len; i++) {
    if (off + i >= (uint32_t)erased_upto || flash[off + i] != 0xFFu) { bad_writes++; return -1; }   /* 没擦过或者写过了 */
    flash[off + i] = data[i];
  }
  writes++;
  return 0;
}

int zc_uart_getc(uint8_t *c, uint32_t timeout_ms)
{
  struct pollfd p = { 0, POLLIN, 0 };
  if (poll(&p, 1, (int)timeout_ms) <= 0) return -1;
  if (read(0, c, 1) != 1) { struct timespec ts = { (time_t)(timeout_ms / 1000u), (long)(timeout_ms % 1000u) * 1000000L }; nanosleep(&ts, NULL); return -1; }
  if (noise > 0 && (double)rand() / RAND_MAX < noise) *c ^= 0x5Au;
  return 0;
}

int zc_uart_read(uint8_t *buf, uint32_t len, uint32_t timeout_ms)
{
  uint32_t i;
  for (i = 0; i < len; i++) if (zc_uart_getc(&buf[i], timeout_ms) != 0) return -1;
  return 0;
}

void zc_uart_putc(uint8_t c) { if (write(1, &c, 1) != 1) { /* 对方已经断开 */ } }

int main(int argc, char **argv)
{
  uint32_t size = 0;
  zc_ym_result_t r;
  FILE *f;
  if (argc > 2) noise = atof(argv[2]);
  srand(12345);
  memset(flash, 0xFF, sizeof(flash));
  r = zc_ymodem_receive(&size);
  f = fopen(argv[1], "wb");
  if (f) { fwrite(flash, 1, size ? size : 64u, f); fclose(f); }
  fprintf(stderr, "RESULT %d SIZE %u WRITES %ld BAD %ld HEAD %02X%02X%02X%02X\n", (int)r, size, writes, bad_writes, flash[0], flash[1], flash[2], flash[3]);
  return 0;
}
