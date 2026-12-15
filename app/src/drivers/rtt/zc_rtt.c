/* zc_rtt —— 与 SEGGER RTT 控制块格式兼容的精简实现（ZCraft 驱动库，说明见 zc_rtt.h） */
#include "zc_rtt.h"
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

static char up_buf[ZC_RTT_UP_SIZE];
static char down_buf[ZC_RTT_DOWN_SIZE];

zc_rtt_cb_t _SEGGER_RTT;

#if defined(__GNUC__) || defined(__clang__)
#define ZC_RTT_BARRIER() __asm volatile("" ::: "memory")
#else
#define ZC_RTT_BARRIER()
#endif

void zc_rtt_init(void) {
  zc_rtt_cb_t *cb = &_SEGGER_RTT;
  static const char tag[] = "SEGGER RTT";
  unsigned i;
  if (cb->max_up == 1 && cb->id[0] == 'S') return;   /* 已经初始化 */
  cb->max_up = 1;
  cb->max_down = 1;
  cb->up[0].name = "Terminal";
  cb->up[0].buf = up_buf;
  cb->up[0].size = sizeof(up_buf);
  cb->up[0].wr = 0;
  cb->up[0].rd = 0;
  cb->up[0].flags = 0;          /* 0：缓冲区满时丢弃新数据，不阻塞 */
  cb->down[0].name = "Terminal";
  cb->down[0].buf = down_buf;
  cb->down[0].size = sizeof(down_buf);
  cb->down[0].wr = 0;
  cb->down[0].rd = 0;
  cb->down[0].flags = 0;
  ZC_RTT_BARRIER();
  /* 标记最后写入，并且倒序写：调试器扫描 RAM 时不会把还没准备好的控制块当成有效的 */
  for (i = 0; i < sizeof(cb->id); i++) cb->id[i] = 0;
  ZC_RTT_BARRIER();
  for (i = sizeof(tag) - 1; i > 0; i--) cb->id[i - 1] = tag[i - 1];
  ZC_RTT_BARRIER();
}

unsigned zc_rtt_write(const void *data, unsigned len) {
  zc_rtt_ring_t *r = &_SEGGER_RTT.up[0];
  const char *p = (const char *)data;
  unsigned wr, rd, space, n = 0;
  if (_SEGGER_RTT.id[0] != 'S') zc_rtt_init();
  wr = r->wr;
  rd = r->rd;
  space = (rd > wr) ? (rd - wr - 1) : (r->size - wr + rd - 1);
  if (len > space) len = space;              /* 放不下的部分丢弃 */
  while (n < len) {
    r->buf[wr] = p[n++];
    wr = (wr + 1 == r->size) ? 0 : wr + 1;
  }
  ZC_RTT_BARRIER();
  r->wr = wr;                                 /* 数据写完再更新写指针 */
  return n;
}

int zc_rtt_puts(const char *s) {
  return (int)zc_rtt_write(s, (unsigned)strlen(s));
}

int zc_rtt_printf(const char *fmt, ...) {
  char line[128];
  int n;
  va_list ap;
  va_start(ap, fmt);
  n = vsnprintf(line, sizeof(line), fmt, ap);
  va_end(ap);
  if (n < 0) return n;
  if (n >= (int)sizeof(line)) n = sizeof(line) - 1;
  return (int)zc_rtt_write(line, (unsigned)n);
}

int zc_rtt_getc(void) {
  zc_rtt_ring_t *r = &_SEGGER_RTT.down[0];
  unsigned rd;
  int c;
  if (_SEGGER_RTT.id[0] != 'S') zc_rtt_init();
  rd = r->rd;
  if (rd == r->wr) return -1;
  c = (unsigned char)r->buf[rd];
  r->rd = (rd + 1 == r->size) ? 0 : rd + 1;
  return c;
}
