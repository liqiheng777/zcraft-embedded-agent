/**
 * NEC 红外遥控解码（与平台无关）
 * 接线：红外接收头（HS0038 / VS1838B）OUT 接一个支持外部中断的引脚，VCC 3.3~5V
 * 使用：
 *   1. 外部中断配置为【下降沿触发】；
 *   2. 在中断服务函数中，测量与上一次下降沿之间的时间（微秒），调用 ir_nec_edge(间隔us)；
 *      STM32 可以用 zc_timer_us()/zc_timer_start()，或者定时器计数值；
 *   3. 主循环调用 ir_nec_get(&cmd) 读取按键码。
 */
#ifndef IR_NEC_H
#define IR_NEC_H
#include "zc_port.h"

void  ir_nec_edge(zc_u16 interval_us);      /* 在下降沿中断里调用 */
/* 有新按键返回 1，并输出地址和命令；repeat=1 表示按住不放的重复码 */
zc_u8 ir_nec_get(zc_u8 *addr, zc_u8 *cmd, zc_u8 *repeat);

#endif
