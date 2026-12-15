/**
 * 按键消抖与事件检测（与平台无关的状态机）
 * 支持：单击、长按、双击；不阻塞、不占用延时
 * 使用：在 10 ms 定时中断（或主循环每 10 ms）里调用 key_scan(i, 按键是否按下)，
 *       主循环里调用 key_get_event(i) 读取事件。
 */
#ifndef KEY_H
#define KEY_H
#include "zc_port.h"

#define KEY_NUM            4        /* 按键数量 */
#define KEY_TICK_MS        10       /* key_scan 调用周期 */
#define KEY_LONG_MS        800      /* 长按判定时间 */
#define KEY_DOUBLE_MS      250      /* 双击间隔 */

typedef enum {
    KEY_EVT_NONE = 0,
    KEY_EVT_CLICK,
    KEY_EVT_DOUBLE,
    KEY_EVT_LONG,
    KEY_EVT_LONG_HOLD                /* 长按后每隔一段时间重复触发（可做连加） */
} key_event_t;

void        key_scan(zc_u8 id, zc_u8 pressed);
key_event_t key_get_event(zc_u8 id);

#endif
