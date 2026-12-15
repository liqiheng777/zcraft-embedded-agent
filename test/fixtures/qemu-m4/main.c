/* 测试固件：计数 + RTT 输出；fault_mode 不为 0 时故意触发故障，用来测试崩溃回溯 */
#include <stdint.h>
#include "zc_rtt.h"

volatile int fault_mode = 0;     /* 1 = 访问不存在的地址（总线错误）；2 = 除以 0；3 = 未定义指令 */
volatile uint32_t counter = 0;

static int add_scaled(int a, int b) {
  int r = a * 3 + b;
  return r;
}

__attribute__((noinline)) void do_fault(int mode) {
  if (mode == 1) {
    volatile uint32_t *bad = (uint32_t *)0x30000000u;
    *bad = 0x1234;
  } else if (mode == 2) {
    volatile int z = 0;
    volatile int q = 100 / z;
    (void)q;
  } else if (mode == 3) {
    __asm volatile("udf #0");
  }
}

int main(void) {
  *(volatile uint32_t *)0xE000ED14u |= (1u << 4);   /* CCR.DIV_0_TRP：除以 0 产生 UsageFault */
  zc_rtt_init();
  for (;;) {
    counter++;
    int v = add_scaled((int)counter, 7);
    if ((counter % 1000u) == 0u) zc_rtt_printf("tick %lu v=%d\r\n", (unsigned long)(counter / 1000u), v);
    if (fault_mode && counter > 5000u) do_fault(fault_mode);
  }
}
