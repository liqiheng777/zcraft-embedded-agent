/* 对代码生成器的通用模块做主机测试（ZC_TEST 框架 + 虚拟时钟） */
#include "zc_test.h"
#include "zc_vclock.h"
#include "zc_ringbuf.h"
#include "zc_debounce.h"
#include "zc_crc.h"
#include "zc_fsm_door.h"

static int s_on, s_off;
void motor_on(void) { s_on++; }
void motor_off(void) { s_off++; }

ZC_TEST(ringbuf_fill_and_wrap)
{
  static zc_ringbuf_t rb;
  uint8_t b, out[ZC_RB_SIZE];
  int i;
  zc_rb_init(&rb);
  for (i = 0; i < (int)ZC_RB_SIZE - 1; i++) ZC_CHECK(zc_rb_put(&rb, (uint8_t)i));
  ZC_CHECK(!zc_rb_put(&rb, 0xAA));            /* 满了：丢弃并计数 */
  ZC_CHECK_EQ(rb.dropped, 1);
  ZC_CHECK_EQ(zc_rb_count(&rb), ZC_RB_SIZE - 1);
  for (i = 0; i < 10; i++) { ZC_CHECK(zc_rb_get(&rb, &b)); ZC_CHECK_EQ(b, i); }
  for (i = 0; i < 10; i++) ZC_CHECK(zc_rb_put(&rb, (uint8_t)(200 + i)));   /* 写指针回绕 */
  ZC_CHECK_EQ(zc_rb_read(&rb, out, sizeof out), ZC_RB_SIZE - 1);
  ZC_CHECK_EQ(out[ZC_RB_SIZE - 2], 209);
  ZC_CHECK(!zc_rb_get(&rb, &b));
}

ZC_TEST(debounce_press_long_release_with_tick_wrap)
{
  uint32_t t;
  int ev_press = 0, ev_long = 0, ev_rel = 0, i;
  zc_vclock_set(0xFFFFFFFFu - 30u);           /* 从回绕前 30 ms 开始：无符号减法要正确 */
  for (i = 0; i < 3; i++) { zc_key_update(0, i & 1, HAL_GetTick()); zc_vclock_advance(2); }   /* 抖动 */
  for (t = 0; t < 1000; t += 5) {
    zc_key_event_t e = zc_key_update(0, 1, HAL_GetTick());
    ev_press += e == ZC_KEY_PRESS; ev_long += e == ZC_KEY_LONG;
    zc_vclock_advance(5);
  }
  for (t = 0; t < 100; t += 5) { ev_rel += zc_key_update(0, 0, HAL_GetTick()) == ZC_KEY_RELEASE; zc_vclock_advance(5); }
  ZC_CHECK_EQ(ev_press, 1);
  ZC_CHECK_EQ(ev_long, 1);
  ZC_CHECK_EQ(ev_rel, 1);
  ZC_CHECK_EQ(zc_key_update(99, 1, 0), ZC_KEY_NONE);   /* 越界的按键号被拒绝 */
}

ZC_TEST(crc_check_values)
{
  const uint8_t s[] = "123456789";
  ZC_CHECK_EQ(zc_crc8(s, 9), 0xF4);
  ZC_CHECK_EQ(zc_crc16_modbus(s, 9), 0x4B37);
  ZC_CHECK_EQ(zc_crc32(s, 9), 0xCBF43926UL);
}

ZC_TEST(fsm_transitions)
{
  door_fsm_init();
  ZC_CHECK_EQ(door_fsm_state(), DOOR_S_closed);
  ZC_CHECK_EQ(door_fsm_dispatch(DOOR_E_limit), DOOR_S_closed);   /* 没有匹配的转换：不变 */
  ZC_CHECK_EQ(door_fsm_dispatch(DOOR_E_btn), DOOR_S_opening);
  ZC_CHECK_EQ(door_fsm_dispatch(DOOR_E_limit), DOOR_S_open);
  ZC_CHECK_EQ(s_on, 1);
  ZC_CHECK_EQ(s_off, 1);
  ZC_CHECK(strcmp(door_fsm_state_name(door_fsm_state()), "open") == 0);
}
