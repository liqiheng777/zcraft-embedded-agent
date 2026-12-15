/**
 * zc_rtt —— 通过调试器（ST-Link / DAP-Link / J-Link）输出日志，不占用串口（ZCraft 驱动库）
 *
 * 与 SEGGER RTT 的控制块格式兼容：OpenOCD 的 rtt 服务器、J-Link RTT Viewer、ZCraft 的"RTT 日志"都能读取。
 * 这是 ZCraft 自己写的精简实现（不含 SEGGER 源码）：1 个上行通道（单片机 → 电脑）、1 个下行通道（电脑 → 单片机）。
 *
 * 用法：
 *   zc_rtt_init();                       // 上电后调用一次
 *   zc_rtt_printf("T=%d.%d\r\n", t / 10, t % 10);
 *   zc_rtt_write("hello\r\n", 7);
 *   int c = zc_rtt_getc();               // 读电脑发来的一个字节，没有数据返回 -1
 *
 * 缓冲区满时默认丢弃新数据，不会卡住程序（没有连接调试器也能正常运行）。
 * 缓冲区大小可以在包含头文件前定义 ZC_RTT_UP_SIZE / ZC_RTT_DOWN_SIZE 修改。
 */
#ifndef ZC_RTT_H
#define ZC_RTT_H

#ifdef __cplusplus
extern "C" {
#endif

#ifndef ZC_RTT_UP_SIZE
#define ZC_RTT_UP_SIZE   1024
#endif
#ifndef ZC_RTT_DOWN_SIZE
#define ZC_RTT_DOWN_SIZE 16
#endif

typedef struct {
  const char *name;
  char *buf;
  unsigned size;
  volatile unsigned wr;
  volatile unsigned rd;
  unsigned flags;
} zc_rtt_ring_t;

typedef struct {
  char id[16];                 /* "SEGGER RTT"：调试器按这个标记在 RAM 里找控制块 */
  int max_up;
  int max_down;
  zc_rtt_ring_t up[1];
  zc_rtt_ring_t down[1];
} zc_rtt_cb_t;

extern zc_rtt_cb_t _SEGGER_RTT;   /* 名字与 SEGGER 一致，方便工具按符号定位 */

void zc_rtt_init(void);
unsigned zc_rtt_write(const void *data, unsigned len);
int zc_rtt_puts(const char *s);
int zc_rtt_printf(const char *fmt, ...);
int zc_rtt_getc(void);

#ifdef __cplusplus
}
#endif
#endif
