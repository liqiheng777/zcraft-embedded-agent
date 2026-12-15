#include "key.h"

typedef struct {
    zc_u8  stable;       /* 消抖后的状态 */
    zc_u8  cnt;          /* 消抖计数 */
    zc_u16 hold;         /* 按住时间（tick） */
    zc_u16 gap;          /* 两次单击之间的时间 */
    zc_u8  clicks;
    zc_u8  long_fired;
    zc_u8  event;
} key_t_;

static key_t_ keys[KEY_NUM];

void key_scan(zc_u8 id, zc_u8 pressed)
{
    key_t_ *k;
    if (id >= KEY_NUM) { return; }
    k = &keys[id];

    /* 消抖：连续 3 次（30 ms）一致才认为状态改变 */
    if (pressed != k->stable) {
        if (++k->cnt >= 3) { k->stable = pressed; k->cnt = 0; }
        else { return; }
        if (k->stable) {                         /* 刚按下 */
            k->hold = 0;
            k->long_fired = 0;
        } else {                                 /* 刚松开 */
            if (!k->long_fired) { k->clicks++; k->gap = 0; }
        }
    } else {
        k->cnt = 0;
    }

    if (k->stable) {
        k->hold++;
        if (!k->long_fired && k->hold >= KEY_LONG_MS / KEY_TICK_MS) {
            k->long_fired = 1;
            k->clicks = 0;
            k->event = KEY_EVT_LONG;
        } else if (k->long_fired && (k->hold % (200 / KEY_TICK_MS)) == 0) {
            k->event = KEY_EVT_LONG_HOLD;
        }
    } else if (k->clicks) {
        k->gap++;
        if (k->clicks >= 2) {
            k->event = KEY_EVT_DOUBLE;
            k->clicks = 0;
        } else if (k->gap >= KEY_DOUBLE_MS / KEY_TICK_MS) {
            k->event = KEY_EVT_CLICK;
            k->clicks = 0;
        }
    }
}

key_event_t key_get_event(zc_u8 id)
{
    zc_u8 e;
    if (id >= KEY_NUM) { return KEY_EVT_NONE; }
    ZC_IRQ_DISABLE();
    e = keys[id].event;
    keys[id].event = KEY_EVT_NONE;
    ZC_IRQ_ENABLE();
    return (key_event_t)e;
}
