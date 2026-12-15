'use strict';
/**
 * 1.22.0：常用外设代码生成器（STM32F101/F102/F103 + HAL 库）和与芯片无关的通用模块。
 *
 * 规则：
 *  - 先用 resource.check 检查整份资源计划，有错误就不生成（AI 不能绕过硬件约束）；
 *  - 相同输入得到逐字节相同的代码（文件头只写参数和生成器版本，不写时间）；
 *  - 中断函数只在工程里没有同名定义时才生成，已有时改为生成 ZC_xxx_IRQ() 让你在原来的中断函数里调用，并在结果里说明；
 *  - 不定义 HAL 的弱回调（HAL_UART_RxCpltCallback 等），避免和工程里已有的回调冲突；
 *  - 生成后照常编译和验收：生成器只保证代码和资源计划一致，不保证业务逻辑。
 * 代码来源顺序（规划第 1.22 节）：经过验证的生成器 → 已验证的驱动 → 原厂例程 → 可信第三方驱动 → AI 按手册自己写。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const R = require('./resource');

const GEN_VERSION = 'zcgen-1.0';
const OUT_DIR = 'zc_gen';

const hdr = (name, params) => `/**
 * ${name}
 * 由 ZCraft 代码生成器（${GEN_VERSION}）生成，参数：${JSON.stringify(params)}
 * 重新生成会覆盖这个文件；要改行为请改参数重新生成，或把文件复制出去再改。
 */
`;
const guard = (f) => 'ZC_' + f.replace(/[^A-Za-z0-9]/g, '_').toUpperCase();
const H = (file, params, body) => `${hdr(file, params)}#ifndef ${guard(file)}\n#define ${guard(file)}\n\n${body}\n#endif /* ${guard(file)} */\n`;
const portOf = (pin) => 'GPIO' + pin[1];
const pinNum = (pin) => +pin.slice(2);
const pinMacro = (pin) => `GPIO_PIN_${pinNum(pin)}`;
const clkEn = (pin) => `__HAL_RCC_GPIO${pin[1]}_CLK_ENABLE();`;

/* ---------------- 通用模块（与芯片无关，可以在电脑上测试） ---------------- */
function ringbuf({ size = 256 } = {}) {
  if (!(size >= 2 && (size & (size - 1)) === 0 && size <= 65536)) throw new Error('环形缓冲区大小必须是 2 的幂（2~65536），例如 64、128、256');
  const p = { size };
  return {
    'zc_ringbuf.h': H('zc_ringbuf.h', p, `#include <stdint.h>

/* 单生产者 / 单消费者环形缓冲区：中断里写、主循环里读不需要关中断（下标各自只被一方修改） */
#define ZC_RB_SIZE ${size}u

typedef struct {
  volatile uint16_t head;   /* 写下标，只由生产者修改 */
  volatile uint16_t tail;   /* 读下标，只由消费者修改 */
  uint8_t buf[ZC_RB_SIZE];
  volatile uint32_t dropped;  /* 满了以后丢掉的字节数 */
} zc_ringbuf_t;

void     zc_rb_init(zc_ringbuf_t *rb);
int      zc_rb_put(zc_ringbuf_t *rb, uint8_t b);          /* 满了返回 0 并计入 dropped */
int      zc_rb_get(zc_ringbuf_t *rb, uint8_t *b);         /* 空了返回 0 */
uint16_t zc_rb_count(const zc_ringbuf_t *rb);
uint16_t zc_rb_read(zc_ringbuf_t *rb, uint8_t *dst, uint16_t max);
`),
    'zc_ringbuf.c': `${hdr('zc_ringbuf.c', p)}#include "zc_ringbuf.h"

#define ZC_RB_MASK (ZC_RB_SIZE - 1u)

void zc_rb_init(zc_ringbuf_t *rb) { rb->head = 0; rb->tail = 0; rb->dropped = 0; }

int zc_rb_put(zc_ringbuf_t *rb, uint8_t b)
{
  uint16_t h = rb->head;
  uint16_t next = (uint16_t)((h + 1u) & ZC_RB_MASK);
  if (next == rb->tail) { rb->dropped++; return 0; }
  rb->buf[h] = b;
  rb->head = next;
  return 1;
}

int zc_rb_get(zc_ringbuf_t *rb, uint8_t *b)
{
  uint16_t t = rb->tail;
  if (t == rb->head) return 0;
  *b = rb->buf[t];
  rb->tail = (uint16_t)((t + 1u) & ZC_RB_MASK);
  return 1;
}

uint16_t zc_rb_count(const zc_ringbuf_t *rb) { return (uint16_t)((rb->head - rb->tail) & ZC_RB_MASK); }

uint16_t zc_rb_read(zc_ringbuf_t *rb, uint8_t *dst, uint16_t max)
{
  uint16_t n = 0;
  while (n < max && zc_rb_get(rb, &dst[n])) n++;
  return n;
}
`,
  };
}

function debounce({ keys = 1, ms = 20, long_ms = 800 } = {}) {
  if (!(keys >= 1 && keys <= 32)) throw new Error('按键数量 1~32');
  if (!(ms >= 5 && ms <= 200)) throw new Error('消抖时间 5~200 ms');
  if (!(long_ms === 0 || (long_ms > ms && long_ms <= 10000))) throw new Error('长按时间要大于消抖时间（0 表示不检测长按）');
  const p = { keys, ms, long_ms };
  return {
    'zc_debounce.h': H('zc_debounce.h', p, `#include <stdint.h>

#define ZC_KEY_COUNT ${keys}u
#define ZC_KEY_DEBOUNCE_MS ${ms}u
#define ZC_KEY_LONG_MS ${long_ms}u

typedef enum { ZC_KEY_NONE = 0, ZC_KEY_PRESS, ZC_KEY_RELEASE, ZC_KEY_LONG } zc_key_event_t;

/* raw_pressed：这一刻读到的电平是否为"按下"（由调用方按接法换算，低电平有效时传 !HAL_GPIO_ReadPin(...)）
 * now_ms：毫秒时间（HAL_GetTick()）；每 1~10 ms 调用一次即可，返回这个按键的事件 */
zc_key_event_t zc_key_update(uint8_t key, uint8_t raw_pressed, uint32_t now_ms);
uint8_t zc_key_is_down(uint8_t key);
`),
    'zc_debounce.c': `${hdr('zc_debounce.c', p)}#include "zc_debounce.h"

typedef struct { uint8_t stable; uint8_t last_raw; uint8_t long_sent; uint32_t since; uint32_t down_at; } zc_key_t;
static zc_key_t s_keys[ZC_KEY_COUNT];

zc_key_event_t zc_key_update(uint8_t key, uint8_t raw_pressed, uint32_t now_ms)
{
  zc_key_t *k;
  if (key >= ZC_KEY_COUNT) return ZC_KEY_NONE;
  k = &s_keys[key];
  raw_pressed = raw_pressed ? 1u : 0u;
  if (raw_pressed != k->last_raw) { k->last_raw = raw_pressed; k->since = now_ms; return ZC_KEY_NONE; }
  /* 无符号减法，计时器回绕（约 49.7 天）时也正确 */
  if (raw_pressed != k->stable && (uint32_t)(now_ms - k->since) >= ZC_KEY_DEBOUNCE_MS) {
    k->stable = raw_pressed;
    if (raw_pressed) { k->down_at = now_ms; k->long_sent = 0; return ZC_KEY_PRESS; }
    return ZC_KEY_RELEASE;
  }
#if ZC_KEY_LONG_MS > 0
  if (k->stable && !k->long_sent && (uint32_t)(now_ms - k->down_at) >= ZC_KEY_LONG_MS) { k->long_sent = 1; return ZC_KEY_LONG; }
#endif
  return ZC_KEY_NONE;
}

uint8_t zc_key_is_down(uint8_t key) { return key < ZC_KEY_COUNT ? s_keys[key].stable : 0u; }
`,
  };
}

const CRC = {
  crc8: { w: 8, poly: 0x07, init: 0x00, refin: false, refout: false, xorout: 0x00, check: 0xF4, name: 'CRC-8' },
  crc8_maxim: { w: 8, poly: 0x31, init: 0x00, refin: true, refout: true, xorout: 0x00, check: 0xA1, name: 'CRC-8/MAXIM（DS18B20）' },
  crc16_modbus: { w: 16, poly: 0x8005, init: 0xFFFF, refin: true, refout: true, xorout: 0x0000, check: 0x4B37, name: 'CRC-16/MODBUS' },
  crc16_ccitt_false: { w: 16, poly: 0x1021, init: 0xFFFF, refin: false, refout: false, xorout: 0x0000, check: 0x29B1, name: 'CRC-16/CCITT-FALSE' },
  crc16_xmodem: { w: 16, poly: 0x1021, init: 0x0000, refin: false, refout: false, xorout: 0x0000, check: 0x31C3, name: 'CRC-16/XMODEM' },
  crc32: { w: 32, poly: 0x04C11DB7, init: 0xFFFFFFFF, refin: true, refout: true, xorout: 0xFFFFFFFF, check: 0xCBF43926, name: 'CRC-32（以太网 / zip）' },
};
const hex = (v, w) => '0x' + (v >>> 0).toString(16).toUpperCase().padStart(w / 4, '0') + (w === 32 ? 'UL' : 'u');
const reflect = (v, w) => { let r = 0; for (let i = 0; i < w; i++) if (v & (1 << i) || (w === 32 && i === 31 && v < 0)) r |= 1 << (w - 1 - i); return r >>> 0; };
/** 用来验证生成代码的参考实现（与 check 值核对） */
function crcRef(kind, bytes) {
  const c = CRC[kind];
  const mask = c.w === 32 ? 0xFFFFFFFF : (1 << c.w) - 1;
  let reg = c.init;
  for (const b of bytes) {
    if (c.refin) {
      reg ^= b;
      for (let i = 0; i < 8; i++) reg = (reg & 1) ? (reg >>> 1) ^ reflect(c.poly, c.w) : reg >>> 1;
    } else {
      reg ^= b << (c.w - 8);
      for (let i = 0; i < 8; i++) reg = (reg & (1 << (c.w - 1))) ? ((reg << 1) ^ c.poly) & mask : (reg << 1) & mask;
    }
    reg = reg >>> 0;
  }
  return ((reg ^ c.xorout) & mask) >>> 0;
}
function crc({ kinds = ['crc16_modbus'] } = {}) {
  const ks = [...new Set(kinds)].sort();
  for (const k of ks) if (!CRC[k]) throw new Error(`不支持的 CRC：${k}（可选 ${Object.keys(CRC).join(' / ')}）`);
  const T = (w) => (w === 8 ? 'uint8_t' : w === 16 ? 'uint16_t' : 'uint32_t');
  const fn = (k) => {
    const c = CRC[k];
    const t = T(c.w);
    const body = c.refin
      ? `    crc ^= data[i];\n    for (b = 0; b < 8; b++) crc = (crc & 1u) ? (${t})((crc >> 1) ^ ${hex(reflect(c.poly, c.w), c.w)}) : (${t})(crc >> 1);`
      : `    crc ^= (${t})((${t})data[i] << ${c.w - 8});\n    for (b = 0; b < 8; b++) crc = (crc & ${hex(1 << (c.w - 1) >>> 0, c.w)}) ? (${t})((crc << 1) ^ ${hex(c.poly, c.w)}) : (${t})(crc << 1);`;
    return `/* ${c.name}：多项式 ${hex(c.poly, c.w)}，初值 ${hex(c.init, c.w)}，输入${c.refin ? '' : '不'}反转，输出异或 ${hex(c.xorout, c.w)}；"123456789" 的结果是 ${hex(c.check, c.w)} */
${t} zc_${k}(const uint8_t *data, uint32_t len)
{
  ${t} crc = ${hex(c.init, c.w)};
  uint32_t i; uint8_t b;
  for (i = 0; i < len; i++) {
${body}
  }
  return (${t})(crc ^ ${hex(c.xorout, c.w)});
}
`;
  };
  const p = { kinds: ks };
  return {
    'zc_crc.h': H('zc_crc.h', p, `#include <stdint.h>\n\n${ks.map((k) => `${T(CRC[k].w)} zc_${k}(const uint8_t *data, uint32_t len);   /* ${CRC[k].name} */`).join('\n')}\n`),
    'zc_crc.c': `${hdr('zc_crc.c', p)}#include "zc_crc.h"\n\n${ks.map(fn).join('\n')}`,
  };
}

function fsm({ name = 'app', states = [], events = [], transitions = [] } = {}) {
  const id = /^[A-Za-z_][A-Za-z0-9_]{0,30}$/;
  if (!id.test(name)) throw new Error('状态机名称只能用字母、数字、下划线');
  if (states.length < 2 || states.length > 64) throw new Error('状态数量 2~64');
  if (!events.length || events.length > 64) throw new Error('事件数量 1~64');
  for (const s of [...states, ...events]) if (!id.test(s)) throw new Error(`名字 ${s} 不合法：只能用字母、数字、下划线`);
  if (new Set(states).size !== states.length || new Set(events).size !== events.length) throw new Error('状态或事件有重名');
  const seen = new Set();
  for (const t of transitions) {
    if (!states.includes(t.from) || !states.includes(t.to)) throw new Error(`转换 ${t.from} → ${t.to} 里有不存在的状态`);
    if (!events.includes(t.event)) throw new Error(`转换里有不存在的事件 ${t.event}`);
    const k = t.from + '|' + t.event;
    if (seen.has(k) && !t.guard) throw new Error(`状态 ${t.from} 收到 ${t.event} 有多个转换，后面的需要写 guard（条件）`);
    seen.add(k);
    if (t.guard && !id.test(t.guard)) throw new Error(`条件函数名 ${t.guard} 不合法`);
    if (t.action && !id.test(t.action)) throw new Error(`动作函数名 ${t.action} 不合法`);
  }
  const unreachable = states.slice(1).filter((s) => !transitions.some((t) => t.to === s));
  const N = name.toUpperCase();
  const cbs = [...new Set(transitions.flatMap((t) => [t.guard, t.action]).filter(Boolean))].sort();
  const p = { name, states, events, transitions };
  return {
    files: {
      [`zc_fsm_${name}.h`]: H(`zc_fsm_${name}.h`, p, `#include <stdint.h>

typedef enum { ${states.map((s) => `${N}_S_${s}`).join(', ')}, ${N}_S__COUNT } ${name}_state_t;
typedef enum { ${events.map((e) => `${N}_E_${e}`).join(', ')}, ${N}_E__COUNT } ${name}_event_t;

void ${name}_fsm_init(void);
/* 处理一个事件，返回处理后的状态；没有匹配的转换时状态不变 */
${name}_state_t ${name}_fsm_dispatch(${name}_event_t ev);
${name}_state_t ${name}_fsm_state(void);
const char *${name}_fsm_state_name(${name}_state_t s);

/* 由你实现的条件 / 动作函数（条件返回非 0 表示允许转换） */
${cbs.map((c) => transitions.some((t) => t.guard === c) ? `int ${c}(void);` : `void ${c}(void);`).join('\n')}
`),
      [`zc_fsm_${name}.c`]: `${hdr(`zc_fsm_${name}.c`, p)}#include "zc_fsm_${name}.h"
#include <stddef.h>

typedef struct { ${name}_state_t from; ${name}_event_t ev; int (*guard)(void); void (*action)(void); ${name}_state_t to; } ${name}_tr_t;

static const ${name}_tr_t s_tr[] = {
${transitions.map((t) => `  { ${N}_S_${t.from}, ${N}_E_${t.event}, ${t.guard || 'NULL'}, ${t.action || 'NULL'}, ${N}_S_${t.to} },`).join('\n')}
};
static const char *const s_names[] = { ${states.map((s) => `"${s}"`).join(', ')} };
static volatile ${name}_state_t s_state;

void ${name}_fsm_init(void) { s_state = ${N}_S_${states[0]}; }
${name}_state_t ${name}_fsm_state(void) { return s_state; }
const char *${name}_fsm_state_name(${name}_state_t s) { return (unsigned)s < ${N}_S__COUNT ? s_names[s] : "?"; }

${name}_state_t ${name}_fsm_dispatch(${name}_event_t ev)
{
  size_t i;
  for (i = 0; i < sizeof(s_tr) / sizeof(s_tr[0]); i++) {
    const ${name}_tr_t *t = &s_tr[i];
    if (t->from != s_state || t->ev != ev) continue;
    if (t->guard && !t->guard()) continue;
    if (t->action) t->action();
    s_state = t->to;
    break;
  }
  return s_state;
}
`,
    },
    warnings: unreachable.length ? [`这些状态没有任何转换能进入：${unreachable.join('、')}`] : [],
  };
}

/* ---------------- STM32F1 HAL 外设 ---------------- */
function gpioInitLines(pin, mode, pull = 'GPIO_NOPULL', speed = 'GPIO_SPEED_FREQ_HIGH') {
  return `  ${clkEn(pin)}
  g.Pin = ${pinMacro(pin)}; g.Mode = ${mode}; g.Pull = ${pull}; g.Speed = ${speed};
  HAL_GPIO_Init(${portOf(pin)}, &g);`;
}
const irqName = (irq) => irq.replace(/_IRQn$/, '_IRQHandler');

function genUart(u, res, ctx) {
  const inst = u.inst;
  const n = inst.toLowerCase();
  const rbSize = u.rx_buffer || 256;
  const dmaRx = res.derived.dma.find((d) => d.request === `${inst}_RX`);
  const handler = `${inst}_IRQHandler`;
  const own = !ctx.existing.has(handler);
  const dmaH = dmaRx ? `DMA1_Channel${dmaRx.channel}_IRQHandler` : null;
  const pre = (u.irq && u.irq.pre) || 5, sub = (u.irq && u.irq.sub) || 0;
  const p = { inst, tx: u.tx, rx: u.rx, baud: u.baud || 115200, rx_buffer: rbSize, dma_rx: !!dmaRx };
  const files = {};
  files[`zc_${n}.h`] = H(`zc_${n}.h`, p, `#include <stdint.h>
#include "stm32f1xx_hal.h"
#include "zc_ringbuf.h"

extern UART_HandleTypeDef zc_h${n};
extern zc_ringbuf_t zc_${n}_rx;   /* 收到的字节；主循环里用 zc_rb_get / zc_rb_read 取 */

HAL_StatusTypeDef ZC_${inst}_Init(void);
void ZC_${inst}_Write(const uint8_t *data, uint16_t len);   /* 阻塞发送 */
void ZC_${inst}_Print(const char *s);
${dmaRx ? `void ZC_${inst}_Poll(void);   /* 把 DMA 收到的新字节搬进 zc_${n}_rx；空闲中断里会自动调用，也可以在主循环里调用 */\n` : ''}${own ? '' : `void ZC_${inst}_IRQ(void);   /* 工程里已经有 ${handler}：请在里面调用这个函数 */\n`}`);
  files[`zc_${n}.c`] = `${hdr(`zc_${n}.c`, p)}#include "stm32f1xx_hal.h"
#include "zc_${n}.h"
#include <string.h>

UART_HandleTypeDef zc_h${n};
zc_ringbuf_t zc_${n}_rx;
${dmaRx ? `static DMA_HandleTypeDef s_dma_rx;
#define ZC_${inst}_DMA_LEN 64u
static uint8_t s_dma_buf[ZC_${inst}_DMA_LEN];
static uint16_t s_dma_pos;
` : ''}
HAL_StatusTypeDef ZC_${inst}_Init(void)
{
  GPIO_InitTypeDef g = {0};
  zc_rb_init(&zc_${n}_rx);
  __HAL_RCC_AFIO_CLK_ENABLE();
${(res.derived.af[inst] && res.derived.af[inst] !== 'default') ? `  ${res.derived.af[inst]}();\n` : ''}  __HAL_RCC_${inst}_CLK_ENABLE();
${gpioInitLines(u.tx, 'GPIO_MODE_AF_PP')}
${gpioInitLines(u.rx, 'GPIO_MODE_INPUT', 'GPIO_PULLUP')}

  zc_h${n}.Instance = ${inst};
  zc_h${n}.Init.BaudRate = ${p.baud}u;   /* 总线 ${res.derived.uart[inst].bus_hz / 1e6} MHz，实际 ${res.derived.uart[inst].actual}，误差 ${res.derived.uart[inst].err_pct}% */
  zc_h${n}.Init.WordLength = UART_WORDLENGTH_8B;
  zc_h${n}.Init.StopBits = UART_STOPBITS_1;
  zc_h${n}.Init.Parity = UART_PARITY_NONE;
  zc_h${n}.Init.Mode = UART_MODE_TX_RX;
  zc_h${n}.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  zc_h${n}.Init.OverSampling = UART_OVERSAMPLING_16;
  if (HAL_UART_Init(&zc_h${n}) != HAL_OK) return HAL_ERROR;
${dmaRx ? `
  __HAL_RCC_DMA1_CLK_ENABLE();
  s_dma_rx.Instance = DMA1_Channel${dmaRx.channel};
  s_dma_rx.Init.Direction = DMA_PERIPH_TO_MEMORY;
  s_dma_rx.Init.PeriphInc = DMA_PINC_DISABLE;
  s_dma_rx.Init.MemInc = DMA_MINC_ENABLE;
  s_dma_rx.Init.PeriphDataAlignment = DMA_PDATAALIGN_BYTE;
  s_dma_rx.Init.MemDataAlignment = DMA_MDATAALIGN_BYTE;
  s_dma_rx.Init.Mode = DMA_CIRCULAR;
  s_dma_rx.Init.Priority = DMA_PRIORITY_MEDIUM;
  if (HAL_DMA_Init(&s_dma_rx) != HAL_OK) return HAL_ERROR;
  __HAL_LINKDMA(&zc_h${n}, hdmarx, s_dma_rx);
  s_dma_pos = 0;
  if (HAL_UART_Receive_DMA(&zc_h${n}, s_dma_buf, ZC_${inst}_DMA_LEN) != HAL_OK) return HAL_ERROR;
  __HAL_DMA_DISABLE_IT(&s_dma_rx, DMA_IT_HT);   /* 不需要传输一半 / 完成中断：靠串口空闲中断和 ZC_${inst}_Poll 搬数据 */
  __HAL_DMA_DISABLE_IT(&s_dma_rx, DMA_IT_TC);
  __HAL_UART_ENABLE_IT(&zc_h${n}, UART_IT_IDLE);
` : `  __HAL_UART_ENABLE_IT(&zc_h${n}, UART_IT_RXNE);
`}  HAL_NVIC_SetPriority(${inst}_IRQn, ${pre}, ${sub});
  HAL_NVIC_EnableIRQ(${inst}_IRQn);
  return HAL_OK;
}

void ZC_${inst}_Write(const uint8_t *data, uint16_t len) { HAL_UART_Transmit(&zc_h${n}, (uint8_t *)data, len, 1000u); }
void ZC_${inst}_Print(const char *s) { ZC_${inst}_Write((const uint8_t *)s, (uint16_t)strlen(s)); }
${dmaRx ? `
void ZC_${inst}_Poll(void)
{
  uint16_t now = (uint16_t)(ZC_${inst}_DMA_LEN - __HAL_DMA_GET_COUNTER(&s_dma_rx));
  if (now == ZC_${inst}_DMA_LEN) now = 0;
  while (s_dma_pos != now) {
    zc_rb_put(&zc_${n}_rx, s_dma_buf[s_dma_pos]);
    s_dma_pos = (uint16_t)((s_dma_pos + 1u) % ZC_${inst}_DMA_LEN);
  }
}
` : ''}
${own ? `void ${handler}(void)` : `void ZC_${inst}_IRQ(void)`}
{
  uint32_t sr = zc_h${n}.Instance->SR;
${dmaRx ? `  if (sr & USART_SR_IDLE) {
    (void)zc_h${n}.Instance->DR;   /* 读 SR 再读 DR 清除空闲标志 */
    ZC_${inst}_Poll();
  }
  if (sr & (USART_SR_ORE | USART_SR_NE | USART_SR_FE)) (void)zc_h${n}.Instance->DR;` : `  if (sr & USART_SR_RXNE) zc_rb_put(&zc_${n}_rx, (uint8_t)(zc_h${n}.Instance->DR & 0xFFu));
  else if (sr & (USART_SR_ORE | USART_SR_NE | USART_SR_FE)) (void)zc_h${n}.Instance->DR;   /* 读 SR 后读 DR 清除错误标志，否则会一直进中断 */`}
}
`;
  const notes = [];
  if (!own) notes.push(`工程里已经有 ${handler}，没有重复定义：请在 ${handler} 里调用 ZC_${inst}_IRQ()`);
  if (dmaH && !ctx.existing.has(dmaH)) { /* DMA 中断未开启，不需要处理函数 */ }
  return { files, notes, ram: rbSize + (dmaRx ? 64 : 0) + 72, init: `ZC_${inst}_Init()` };
}

function genGpio(list, ctx) {
  const outs = list.filter((g) => g.mode === 'out'), ins = list.filter((g) => g.mode === 'in'), ex = list.filter((g) => g.mode === 'exti');
  const p = { gpio: list.map((g) => ({ pin: g.pin, mode: g.mode, label: g.label || null, pull: g.pull || null, active_low: !!g.active_low, edge: g.edge || null })) };
  const nm = (g) => (g.label ? String(g.label).replace(/[^A-Za-z0-9_]/g, '_').toUpperCase() : g.pin);
  const handlers = {};
  for (const g of ex) {
    const n = pinNum(g.pin);
    const h = n <= 4 ? `EXTI${n}_IRQHandler` : n <= 9 ? 'EXTI9_5_IRQHandler' : 'EXTI15_10_IRQHandler';
    (handlers[h] = handlers[h] || []).push(g);
  }
  const notes = [];
  const body = Object.entries(handlers).map(([h, gs]) => {
    const own = !ctx.existing.has(h);
    if (!own) notes.push(`工程里已经有 ${h}，请在里面调用 ZC_${h.replace('_IRQHandler', '')}_IRQ()`);
    return `${own ? `void ${h}(void)` : `void ZC_${h.replace('_IRQHandler', '')}_IRQ(void)`}
{
${gs.map((g) => `  if (__HAL_GPIO_EXTI_GET_IT(${pinMacro(g.pin)}) != 0u) { __HAL_GPIO_EXTI_CLEAR_IT(${pinMacro(g.pin)}); ZC_${nm(g)}_OnEdge(); }`).join('\n')}
}`;
  }).join('\n\n');
  const files = {
    'zc_gpio.h': H('zc_gpio.h', p, `#include "stm32f1xx_hal.h"

void ZC_GPIO_Init(void);
${outs.map((g) => `#define ZC_${nm(g)}_ON()     HAL_GPIO_WritePin(${portOf(g.pin)}, ${pinMacro(g.pin)}, ${g.active_low ? 'GPIO_PIN_RESET' : 'GPIO_PIN_SET'})
#define ZC_${nm(g)}_OFF()    HAL_GPIO_WritePin(${portOf(g.pin)}, ${pinMacro(g.pin)}, ${g.active_low ? 'GPIO_PIN_SET' : 'GPIO_PIN_RESET'})
#define ZC_${nm(g)}_TOGGLE() HAL_GPIO_TogglePin(${portOf(g.pin)}, ${pinMacro(g.pin)})`).join('\n')}
${ins.concat(ex).map((g) => `#define ZC_${nm(g)}_ACTIVE() (HAL_GPIO_ReadPin(${portOf(g.pin)}, ${pinMacro(g.pin)}) == ${g.active_low ? 'GPIO_PIN_RESET' : 'GPIO_PIN_SET'})`).join('\n')}
${ex.map((g) => `void ZC_${nm(g)}_OnEdge(void);   /* 外部中断回调：在中断里执行，要短；默认是空函数，可以自己重新定义 */`).join('\n')}
${Object.keys(handlers).filter((h) => ctx.existing.has(h)).map((h) => `void ZC_${h.replace('_IRQHandler', '')}_IRQ(void);`).join('\n')}
`),
    'zc_gpio.c': `${hdr('zc_gpio.c', p)}#include "stm32f1xx_hal.h"
#include "zc_gpio.h"

void ZC_GPIO_Init(void)
{
  GPIO_InitTypeDef g = {0};
${ctx.jtagOff ? '  __HAL_RCC_AFIO_CLK_ENABLE();\n  __HAL_AFIO_REMAP_SWJ_NOJTAG();   /* 关闭 JTAG、保留 SWD：PA15 / PB3 / PB4 才能用 */\n' : ''}${outs.map((g) => `  HAL_GPIO_WritePin(${portOf(g.pin)}, ${pinMacro(g.pin)}, ${g.active_low ? 'GPIO_PIN_SET' : 'GPIO_PIN_RESET'});   /* 先给出"关"的电平，避免上电闪一下 */
${gpioInitLines(g.pin, g.od ? 'GPIO_MODE_OUTPUT_OD' : 'GPIO_MODE_OUTPUT_PP', 'GPIO_NOPULL', /^PC1[345]$/.test(g.pin) ? 'GPIO_SPEED_FREQ_LOW' : 'GPIO_SPEED_FREQ_LOW')}`).join('\n')}
${ins.map((g) => gpioInitLines(g.pin, 'GPIO_MODE_INPUT', g.pull === 'down' ? 'GPIO_PULLDOWN' : g.pull === 'none' ? 'GPIO_NOPULL' : 'GPIO_PULLUP')).join('\n')}
${ex.map((g) => `${gpioInitLines(g.pin, g.edge === 'rising' ? 'GPIO_MODE_IT_RISING' : g.edge === 'both' ? 'GPIO_MODE_IT_RISING_FALLING' : 'GPIO_MODE_IT_FALLING', g.pull === 'down' ? 'GPIO_PULLDOWN' : g.pull === 'none' ? 'GPIO_NOPULL' : 'GPIO_PULLUP')}`).join('\n')}
${[...new Set(ex.map((g) => { const n = pinNum(g.pin); return n <= 4 ? `EXTI${n}_IRQn` : n <= 9 ? 'EXTI9_5_IRQn' : 'EXTI15_10_IRQn'; }))].map((irq) => { const g = ex.find((x) => { const n = pinNum(x.pin); return (n <= 4 ? `EXTI${n}_IRQn` : n <= 9 ? 'EXTI9_5_IRQn' : 'EXTI15_10_IRQn') === irq; }); return `  HAL_NVIC_SetPriority(${irq}, ${(g.irq && g.irq.pre) || 6}, ${(g.irq && g.irq.sub) || 0});\n  HAL_NVIC_EnableIRQ(${irq});`; }).join('\n')}
}
${ex.map((g) => `\n__attribute__((weak)) void ZC_${nm(g)}_OnEdge(void) {}`).join('')}
${body ? '\n' + body + '\n' : ''}`,
  };
  return { files, notes, init: 'ZC_GPIO_Init()' };
}

function genTimers(plan, res, ctx) {
  const files = {};
  const notes = [];
  const inits = [];
  const byTim = {};
  for (const p of plan.peripherals) if (p.type === 'pwm' || p.type === 'timer') (byTim[p.timer.toUpperCase()] = byTim[p.timer.toUpperCase()] || []).push(p);
  for (const [inst, list] of Object.entries(byTim).sort()) {
    const d = res.derived.timer[inst];
    const n = inst.toLowerCase();
    const pwm = list.filter((x) => x.type === 'pwm').sort((a, b) => a.channel - b.channel);
    const tick = list.find((x) => x.type === 'timer');
    const handler = inst === 'TIM1' ? 'TIM1_UP_IRQHandler' : `${inst}_IRQHandler`;
    const irqn = inst === 'TIM1' ? 'TIM1_UP_IRQn' : `${inst}_IRQn`;
    const own = !ctx.existing.has(handler);
    const p = { inst, freq_hz: d.freq_hz, psc: d.psc, arr: d.arr, pwm: pwm.map((x) => ({ ch: x.channel, pin: x.pin, duty_permille: x.duty_permille || 0 })), tick: !!tick };
    files[`zc_${n}.h`] = H(`zc_${n}.h`, p, `#include "stm32f1xx_hal.h"

extern TIM_HandleTypeDef zc_h${n};
#define ZC_${inst}_ARR ${d.arr}u   /* ${d.clock_hz / 1e6} MHz / (${d.psc} + 1) / (${d.arr} + 1) = ${d.actual_hz} Hz */

HAL_StatusTypeDef ZC_${inst}_Init(void);
${pwm.length ? `void ZC_${inst}_SetDuty(uint32_t channel, uint16_t permille);   /* channel：1~4，permille：0~1000（千分比） */\n` : ''}${tick ? `void ZC_${inst}_OnTick(void);   /* 每 ${1000 / d.freq_hz} ms 在中断里调用一次；默认空函数，可以自己重新定义 */\n` : ''}${tick && !own ? `void ZC_${inst}_IRQ(void);   /* 工程里已经有 ${handler}：请在里面调用 */\n` : ''}`);
    files[`zc_${n}.c`] = `${hdr(`zc_${n}.c`, p)}#include "stm32f1xx_hal.h"
#include "zc_${n}.h"

TIM_HandleTypeDef zc_h${n};
${pwm.length ? `static const uint32_t s_ch[4] = { TIM_CHANNEL_1, TIM_CHANNEL_2, TIM_CHANNEL_3, TIM_CHANNEL_4 };\n` : ''}
HAL_StatusTypeDef ZC_${inst}_Init(void)
{
${pwm.length ? `  GPIO_InitTypeDef g = {0};\n  TIM_OC_InitTypeDef oc = {0};\n` : ''}  __HAL_RCC_${inst}_CLK_ENABLE();
${pwm.length && res.derived.af[inst] && res.derived.af[inst] !== 'default' ? `  __HAL_RCC_AFIO_CLK_ENABLE();\n  ${res.derived.af[inst]}();\n` : ''}${pwm.map((x) => gpioInitLines(x.pin, 'GPIO_MODE_AF_PP')).join('\n')}${pwm.length ? '\n' : ''}
  zc_h${n}.Instance = ${inst};
  zc_h${n}.Init.Prescaler = ${d.psc}u;
  zc_h${n}.Init.CounterMode = TIM_COUNTERMODE_UP;
  zc_h${n}.Init.Period = ${d.arr}u;
  zc_h${n}.Init.ClockDivision = TIM_CLOCKDIVISION_DIV1;
  zc_h${n}.Init.RepetitionCounter = 0;
  zc_h${n}.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_ENABLE;
${pwm.length ? `  if (HAL_TIM_PWM_Init(&zc_h${n}) != HAL_OK) return HAL_ERROR;
  oc.OCMode = TIM_OCMODE_PWM1;
  oc.OCPolarity = TIM_OCPOLARITY_HIGH;
  oc.OCFastMode = TIM_OCFAST_DISABLE;
${pwm.map((x) => `  oc.Pulse = ${Math.round((x.duty_permille || 0) * (d.arr + 1) / 1000)}u;
  if (HAL_TIM_PWM_ConfigChannel(&zc_h${n}, &oc, TIM_CHANNEL_${x.channel}) != HAL_OK) return HAL_ERROR;
  if (HAL_TIM_PWM_Start(&zc_h${n}, TIM_CHANNEL_${x.channel}) != HAL_OK) return HAL_ERROR;`).join('\n')}
` : `  if (HAL_TIM_Base_Init(&zc_h${n}) != HAL_OK) return HAL_ERROR;
`}${tick ? `  __HAL_TIM_CLEAR_FLAG(&zc_h${n}, TIM_FLAG_UPDATE);
  HAL_NVIC_SetPriority(${irqn}, ${(tick.irq && tick.irq.pre) || 6}, ${(tick.irq && tick.irq.sub) || 0});
  HAL_NVIC_EnableIRQ(${irqn});
  if (HAL_TIM_Base_Start_IT(&zc_h${n}) != HAL_OK) return HAL_ERROR;
` : ''}  return HAL_OK;
}
${pwm.length ? `
void ZC_${inst}_SetDuty(uint32_t channel, uint16_t permille)
{
  if (channel < 1u || channel > 4u) return;
  if (permille > 1000u) permille = 1000u;
  __HAL_TIM_SET_COMPARE(&zc_h${n}, s_ch[channel - 1u], (uint32_t)permille * (ZC_${inst}_ARR + 1u) / 1000u);
}
` : ''}${tick ? `
__attribute__((weak)) void ZC_${inst}_OnTick(void) {}

${own ? `void ${handler}(void)` : `void ZC_${inst}_IRQ(void)`}
{
  if (__HAL_TIM_GET_FLAG(&zc_h${n}, TIM_FLAG_UPDATE) != RESET && __HAL_TIM_GET_IT_SOURCE(&zc_h${n}, TIM_IT_UPDATE) != RESET) {
    __HAL_TIM_CLEAR_IT(&zc_h${n}, TIM_IT_UPDATE);
    ZC_${inst}_OnTick();
  }
}
` : ''}`;
    if (tick && !own) notes.push(`工程里已经有 ${handler}，请在里面调用 ZC_${inst}_IRQ()`);
    inits.push(`ZC_${inst}_Init()`);
  }
  return { files, notes, inits };
}

function genAdc(a, res) {
  const inst = 'ADC1';
  const d = res.derived.adc[inst];
  const pins = a.pins.map((x) => x.toUpperCase());
  const n = pins.length;
  const dma = res.derived.dma.find((x) => x.request === 'ADC1');
  const p = { inst, pins, dma: !!dma };
  const files = {
    'zc_adc1.h': H('zc_adc1.h', p, `#include "stm32f1xx_hal.h"

#define ZC_ADC1_CH_COUNT ${n}u
${dma ? `/* DMA 连续扫描：zc_adc1_raw[i] 一直是第 i 个通道（${pins.join('、')}）最新的 12 位结果 */
extern volatile uint16_t zc_adc1_raw[ZC_ADC1_CH_COUNT];
` : ''}HAL_StatusTypeDef ZC_ADC1_Init(void);
uint16_t ZC_ADC1_Read(uint8_t index);   /* index 按 ${pins.map((x, i) => `${i}=${x}`).join(' ')} */
uint32_t ZC_ADC1_ToMillivolt(uint16_t raw);   /* 按 VDDA = 3300 mV 换算 */
`),
    'zc_adc1.c': `${hdr('zc_adc1.c', p)}#include "stm32f1xx_hal.h"
#include "zc_adc1.h"

static ADC_HandleTypeDef s_hadc;
${dma ? `static DMA_HandleTypeDef s_hdma;
volatile uint16_t zc_adc1_raw[ZC_ADC1_CH_COUNT];
` : ''}static const uint32_t s_ch[ZC_ADC1_CH_COUNT] = { ${d.channels.map((c) => `ADC_CHANNEL_${c}`).join(', ')} };

HAL_StatusTypeDef ZC_ADC1_Init(void)
{
  GPIO_InitTypeDef g = {0};
  ADC_ChannelConfTypeDef c = {0};
  RCC_PeriphCLKInitTypeDef pc = {0};
  uint32_t i;
  pc.PeriphClockSelection = RCC_PERIPHCLK_ADC;
  pc.AdcClockSelection = RCC_ADCPCLK2_DIV${[2, 4, 6, 8].find((v) => res.derived.clock_mhz.pclk2 / v <= 14) || 8};   /* ADC 时钟不能超过 14 MHz */
  if (HAL_RCCEx_PeriphCLKConfig(&pc) != HAL_OK) return HAL_ERROR;
  __HAL_RCC_ADC1_CLK_ENABLE();
${pins.map((x) => gpioInitLines(x, 'GPIO_MODE_ANALOG')).join('\n')}

  s_hadc.Instance = ADC1;
  s_hadc.Init.ScanConvMode = ${n > 1 ? 'ADC_SCAN_ENABLE' : 'ADC_SCAN_DISABLE'};
  s_hadc.Init.ContinuousConvMode = ${dma ? 'ENABLE' : 'DISABLE'};
  s_hadc.Init.DiscontinuousConvMode = DISABLE;
  s_hadc.Init.ExternalTrigConv = ADC_SOFTWARE_START;
  s_hadc.Init.DataAlign = ADC_DATAALIGN_RIGHT;
  s_hadc.Init.NbrOfConversion = ${dma ? n : 1};
  if (HAL_ADC_Init(&s_hadc) != HAL_OK) return HAL_ERROR;
${dma ? `  for (i = 0; i < ZC_ADC1_CH_COUNT; i++) {
    c.Channel = s_ch[i];
    c.Rank = ADC_REGULAR_RANK_1 + i;
    c.SamplingTime = ADC_SAMPLETIME_239CYCLES_5;
    if (HAL_ADC_ConfigChannel(&s_hadc, &c) != HAL_OK) return HAL_ERROR;
  }
` : '  (void)c; (void)i;\n'}  if (HAL_ADCEx_Calibration_Start(&s_hadc) != HAL_OK) return HAL_ERROR;   /* 上电校准，提高精度 */
${dma ? `  __HAL_RCC_DMA1_CLK_ENABLE();
  s_hdma.Instance = DMA1_Channel1;
  s_hdma.Init.Direction = DMA_PERIPH_TO_MEMORY;
  s_hdma.Init.PeriphInc = DMA_PINC_DISABLE;
  s_hdma.Init.MemInc = DMA_MINC_ENABLE;
  s_hdma.Init.PeriphDataAlignment = DMA_PDATAALIGN_HALFWORD;
  s_hdma.Init.MemDataAlignment = DMA_MDATAALIGN_HALFWORD;
  s_hdma.Init.Mode = DMA_CIRCULAR;
  s_hdma.Init.Priority = DMA_PRIORITY_LOW;
  if (HAL_DMA_Init(&s_hdma) != HAL_OK) return HAL_ERROR;
  __HAL_LINKDMA(&s_hadc, DMA_Handle, s_hdma);
  if (HAL_ADC_Start_DMA(&s_hadc, (uint32_t *)zc_adc1_raw, ZC_ADC1_CH_COUNT) != HAL_OK) return HAL_ERROR;
  __HAL_DMA_DISABLE_IT(&s_hdma, DMA_IT_HT | DMA_IT_TC);   /* 不用 DMA 中断，直接读数组 */
` : ''}  return HAL_OK;
}

uint16_t ZC_ADC1_Read(uint8_t index)
{
  if (index >= ZC_ADC1_CH_COUNT) return 0;
${dma ? '  return zc_adc1_raw[index];' : `  {
    ADC_ChannelConfTypeDef c = {0};
    c.Channel = s_ch[index]; c.Rank = ADC_REGULAR_RANK_1; c.SamplingTime = ADC_SAMPLETIME_239CYCLES_5;
    if (HAL_ADC_ConfigChannel(&s_hadc, &c) != HAL_OK) return 0;
    HAL_ADC_Start(&s_hadc);
    if (HAL_ADC_PollForConversion(&s_hadc, 10u) != HAL_OK) return 0;
    return (uint16_t)HAL_ADC_GetValue(&s_hadc);
  }`}
}

uint32_t ZC_ADC1_ToMillivolt(uint16_t raw) { return (uint32_t)raw * 3300u / 4095u; }
`,
  };
  return { files, notes: [], ram: dma ? n * 2 : 0, init: 'ZC_ADC1_Init()' };
}

function genI2c(c, res) {
  const inst = c.inst.toUpperCase();
  const n = inst.toLowerCase();
  const sp = res.derived.i2c[inst].speed_hz;
  const p = { inst, scl: c.scl, sda: c.sda, speed_hz: sp };
  const remap = res.derived.af[inst] && res.derived.af[inst] !== 'default' ? res.derived.af[inst] : null;
  return {
    files: {
      [`zc_${n}.h`]: H(`zc_${n}.h`, p, `#include "stm32f1xx_hal.h"

extern I2C_HandleTypeDef zc_h${n};
HAL_StatusTypeDef ZC_${inst}_Init(void);   /* 先做总线恢复（防止上次复位时从机卡住 SDA），再初始化 */
/* addr7：7 位地址（例如 0x3C），函数内部左移 */
HAL_StatusTypeDef ZC_${inst}_WriteReg(uint8_t addr7, uint8_t reg, const uint8_t *data, uint16_t len);
HAL_StatusTypeDef ZC_${inst}_ReadReg(uint8_t addr7, uint8_t reg, uint8_t *data, uint16_t len);
HAL_StatusTypeDef ZC_${inst}_Probe(uint8_t addr7);   /* 检查设备是否应答 */
`),
      [`zc_${n}.c`]: `${hdr(`zc_${n}.c`, p)}#include "stm32f1xx_hal.h"
#include "zc_${n}.h"

I2C_HandleTypeDef zc_h${n};

/* 总线恢复：SCL 输出 9 个时钟让从机释放 SDA，再发一个 STOP（F1 勘误 ES096 2.13.7 的处理办法之一） */
static void s_bus_recover(void)
{
  GPIO_InitTypeDef g = {0};
  int i;
  ${clkEn(c.scl)}
  ${clkEn(c.sda)}
  g.Mode = GPIO_MODE_OUTPUT_OD; g.Pull = GPIO_NOPULL; g.Speed = GPIO_SPEED_FREQ_HIGH;
  g.Pin = ${pinMacro(c.scl)}; HAL_GPIO_Init(${portOf(c.scl)}, &g);
  g.Pin = ${pinMacro(c.sda)}; HAL_GPIO_Init(${portOf(c.sda)}, &g);
  HAL_GPIO_WritePin(${portOf(c.sda)}, ${pinMacro(c.sda)}, GPIO_PIN_SET);
  for (i = 0; i < 9; i++) {
    HAL_GPIO_WritePin(${portOf(c.scl)}, ${pinMacro(c.scl)}, GPIO_PIN_RESET); HAL_Delay(0);
    HAL_GPIO_WritePin(${portOf(c.scl)}, ${pinMacro(c.scl)}, GPIO_PIN_SET); HAL_Delay(0);
  }
  HAL_GPIO_WritePin(${portOf(c.sda)}, ${pinMacro(c.sda)}, GPIO_PIN_RESET); HAL_Delay(0);
  HAL_GPIO_WritePin(${portOf(c.sda)}, ${pinMacro(c.sda)}, GPIO_PIN_SET);
}

HAL_StatusTypeDef ZC_${inst}_Init(void)
{
  GPIO_InitTypeDef g = {0};
  s_bus_recover();
  __HAL_RCC_AFIO_CLK_ENABLE();
${remap ? `  ${remap}();\n` : ''}${gpioInitLines(c.scl, 'GPIO_MODE_AF_OD')}
${gpioInitLines(c.sda, 'GPIO_MODE_AF_OD')}
  __HAL_RCC_${inst}_CLK_ENABLE();
  __HAL_RCC_${inst}_FORCE_RESET();
  __HAL_RCC_${inst}_RELEASE_RESET();
  zc_h${n}.Instance = ${inst};
  zc_h${n}.Init.ClockSpeed = ${sp}u;
  zc_h${n}.Init.DutyCycle = I2C_DUTYCYCLE_2;
  zc_h${n}.Init.OwnAddress1 = 0;
  zc_h${n}.Init.AddressingMode = I2C_ADDRESSINGMODE_7BIT;
  zc_h${n}.Init.DualAddressMode = I2C_DUALADDRESS_DISABLE;
  zc_h${n}.Init.GeneralCallMode = I2C_GENERALCALL_DISABLE;
  zc_h${n}.Init.NoStretchMode = I2C_NOSTRETCH_DISABLE;
  return HAL_I2C_Init(&zc_h${n});
}

HAL_StatusTypeDef ZC_${inst}_WriteReg(uint8_t addr7, uint8_t reg, const uint8_t *data, uint16_t len)
{ return HAL_I2C_Mem_Write(&zc_h${n}, (uint16_t)(addr7 << 1), reg, I2C_MEMADD_SIZE_8BIT, (uint8_t *)data, len, 100u); }

HAL_StatusTypeDef ZC_${inst}_ReadReg(uint8_t addr7, uint8_t reg, uint8_t *data, uint16_t len)
{ return HAL_I2C_Mem_Read(&zc_h${n}, (uint16_t)(addr7 << 1), reg, I2C_MEMADD_SIZE_8BIT, data, len, 100u); }

HAL_StatusTypeDef ZC_${inst}_Probe(uint8_t addr7)
{ return HAL_I2C_IsDeviceReady(&zc_h${n}, (uint16_t)(addr7 << 1), 2u, 20u); }
`,
    },
    notes: [`${inst} 的 SCL（${c.scl}）、SDA（${c.sda}）需要外接上拉电阻（常用 4.7 kΩ 到 3.3 V）`],
    init: `ZC_${inst}_Init()`,
  };
}

function genSpi(s, res) {
  const inst = s.inst.toUpperCase();
  const n = inst.toLowerCase();
  const d = res.derived.spi[inst];
  const mode = s.mode || 0;
  if (![0, 1, 2, 3].includes(mode)) throw new Error('SPI 模式只能是 0~3');
  const p = { inst, sck: s.sck, miso: s.miso || null, mosi: s.mosi, cs: s.nss || null, mode, prescaler: d.prescaler, msb_first: s.lsb_first ? false : true };
  const remap = res.derived.af[inst] && res.derived.af[inst] !== 'default' ? res.derived.af[inst] : null;
  return {
    files: {
      [`zc_${n}.h`]: H(`zc_${n}.h`, p, `#include "stm32f1xx_hal.h"

extern SPI_HandleTypeDef zc_h${n};
HAL_StatusTypeDef ZC_${inst}_Init(void);   /* 模式 ${mode}，时钟 ${d.actual_hz / 1e6} MHz */
HAL_StatusTypeDef ZC_${inst}_Transfer(const uint8_t *tx, uint8_t *rx, uint16_t len);   /* tx 或 rx 可以为 NULL */
${s.nss ? `#define ZC_${inst}_CS_LOW()  HAL_GPIO_WritePin(${portOf(s.nss)}, ${pinMacro(s.nss)}, GPIO_PIN_RESET)
#define ZC_${inst}_CS_HIGH() HAL_GPIO_WritePin(${portOf(s.nss)}, ${pinMacro(s.nss)}, GPIO_PIN_SET)` : ''}
`),
      [`zc_${n}.c`]: `${hdr(`zc_${n}.c`, p)}#include "stm32f1xx_hal.h"
#include "zc_${n}.h"
#include <stddef.h>

SPI_HandleTypeDef zc_h${n};

HAL_StatusTypeDef ZC_${inst}_Init(void)
{
  GPIO_InitTypeDef g = {0};
  __HAL_RCC_AFIO_CLK_ENABLE();
${remap ? `  ${remap}();\n` : ''}  __HAL_RCC_${inst}_CLK_ENABLE();
${gpioInitLines(s.sck, 'GPIO_MODE_AF_PP')}
${gpioInitLines(s.mosi, 'GPIO_MODE_AF_PP')}
${s.miso ? gpioInitLines(s.miso, 'GPIO_MODE_INPUT', 'GPIO_PULLUP') : ''}
${s.nss ? `  HAL_GPIO_WritePin(${portOf(s.nss)}, ${pinMacro(s.nss)}, GPIO_PIN_SET);   /* 片选默认不选中 */\n${gpioInitLines(s.nss, 'GPIO_MODE_OUTPUT_PP')}` : ''}
  zc_h${n}.Instance = ${inst};
  zc_h${n}.Init.Mode = SPI_MODE_MASTER;
  zc_h${n}.Init.Direction = SPI_DIRECTION_2LINES;
  zc_h${n}.Init.DataSize = SPI_DATASIZE_8BIT;
  zc_h${n}.Init.CLKPolarity = ${mode >= 2 ? 'SPI_POLARITY_HIGH' : 'SPI_POLARITY_LOW'};
  zc_h${n}.Init.CLKPhase = ${mode % 2 ? 'SPI_PHASE_2EDGE' : 'SPI_PHASE_1EDGE'};
  zc_h${n}.Init.NSS = SPI_NSS_SOFT;
  zc_h${n}.Init.BaudRatePrescaler = SPI_BAUDRATEPRESCALER_${d.prescaler};
  zc_h${n}.Init.FirstBit = ${p.msb_first ? 'SPI_FIRSTBIT_MSB' : 'SPI_FIRSTBIT_LSB'};
  zc_h${n}.Init.TIMode = SPI_TIMODE_DISABLE;
  zc_h${n}.Init.CRCCalculation = SPI_CRCCALCULATION_DISABLE;
  zc_h${n}.Init.CRCPolynomial = 7;
  return HAL_SPI_Init(&zc_h${n});
}

HAL_StatusTypeDef ZC_${inst}_Transfer(const uint8_t *tx, uint8_t *rx, uint16_t len)
{
  if (tx && rx) return HAL_SPI_TransmitReceive(&zc_h${n}, (uint8_t *)tx, rx, len, 100u);
  if (tx) return HAL_SPI_Transmit(&zc_h${n}, (uint8_t *)tx, len, 100u);
  if (rx) return HAL_SPI_Receive(&zc_h${n}, rx, len, 100u);
  return HAL_ERROR;
}
`,
    },
    notes: [],
    init: `ZC_${inst}_Init()`,
  };
}

/** 在工程里找已经定义的中断函数（防止重复定义） */
function existingHandlers(root) {
  const out = new Set();
  if (!root || !fs.existsSync(root)) return out;
  const walk = (d, depth) => {
    if (depth > 6) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || /^(build|Drivers|Objects|Listings|node_modules|zc_gen)$/i.test(e.name)) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f, depth + 1);
      else if (/\.c$/i.test(e.name)) {
        let src = '';
        try { src = fs.readFileSync(f, 'utf8'); } catch { continue; }
        src = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
        for (const m of src.matchAll(/\bvoid\s+(\w+_IRQHandler)\s*\(\s*void\s*\)\s*\{/g)) out.add(m[1]);
      }
    }
  };
  walk(root, 0);
  return out;
}

/**
 * 生成整套代码。
 * spec: { mcu, clock?, peripherals: [...]（同 resource.check）, modules?: { ringbuf?: {size}, debounce?: {...}, crc?: {kinds}, fsm?: [{...}] } }
 * 返回 { ok, files: { 相对路径: 内容 }, resource, notes, warnings, board_init, sha }
 */
function generate(spec, { root } = {}) {
  const per = spec.peripherals || [];
  const mods = spec.modules || {};
  const files = {};
  const notes = [];
  const warnings = [];
  const inits = [];
  let ram = 0;
  let res = null;
  if (per.length) {
    res = R.check({ ...spec, peripherals: per });
    if (!res.supported) return { ok: false, error: res.errors[0].msg, resource: res };
    if (!res.ok) return { ok: false, error: '资源计划有错误，先解决再生成代码（这是硬件约束，不能跳过）', resource: res };
    // 1.28.0：按芯片分到对应的生成器
    const fam = res.chip.family || (res.chip.vendor === 'GD' ? 'gd32' : 'stm32f1');
    // 1.30.0：lib 选库。STM32 默认 HAL，lib: 'spl' 用 ST 标准库；GD32 只有官方固件库
    const lib = String(spec.lib || '').toLowerCase();
    if (lib && !['hal', 'spl', 'stdperiph', 'std', 'gd', 'gd32'].includes(lib)) return { ok: false, resource: res, error: `lib 只能是 hal（ST HAL 库）、spl（ST 标准库）或 gd（GD32 固件库），不认识 "${spec.lib}"` };
    const spl = ['spl', 'stdperiph', 'std'].includes(lib);
    const splOpts = () => ({ existing: existingHandlers(root), ringbuf, jtagOff: !!(res.derived && res.derived.jtag) });
    if (res.chip.vendor === 'GD') {
      if (lib === 'hal') return { ok: false, resource: res, error: `${res.chip.mcu} 是 GD32，没有 ST 的 HAL 库：去掉 lib 或者写 lib: "gd"，按 GD32 官方固件库生成` };
      return withModules(require('./codegen-spl').generate('gd', spec, res, splOpts()), mods);
    }
    if (fam === 'STM32G0' && spl) return { ok: false, resource: res, error: 'STM32G0 没有 ST 标准库（ST 只出了 HAL / LL），请用 lib: "hal"' };
    if (fam === 'STM32F4' && spl) return withModules(require('./codegen-spl').generate('stf4', spec, res, splOpts()), mods);
    if (fam === 'STM32F4' || fam === 'STM32G0') return generateHal2(spec, res, { root, family: fam === 'STM32F4' ? 'f4' : 'g0' });
    if (fam === '51') return require('./codegen-c51').generate(spec, res);
    if (spl) return withModules(require('./codegen-spl').generate('stf1', spec, res, splOpts()), mods);
    if (fam === 'arduino' || fam === 'esp32') return { ok: false, resource: res, error: `${res.chip.name} 用 Arduino / ESP-IDF 框架，外设初始化已经封装好（Serial.begin、Wire.begin、ledcAttach 等），不需要生成初始化代码；资源检查已通过，可以直接按检查过的引脚写` };
  }
  const ctx = { existing: existingHandlers(root), jtagOff: !!(res && res.derived.jtag) };
  const add = (r) => { Object.assign(files, r.files); notes.push(...(r.notes || [])); if (r.init) inits.push(r.init); if (r.inits) inits.push(...r.inits); ram += r.ram || 0; };
  const uarts = per.filter((p) => p.type === 'uart');
  if (uarts.length || mods.ringbuf) Object.assign(files, ringbuf({ size: (mods.ringbuf && mods.ringbuf.size) || 256 }));
  for (const u of uarts.sort((a, b) => a.inst.localeCompare(b.inst))) add(genUart({ ...u, inst: u.inst.toUpperCase(), tx: u.tx.toUpperCase(), rx: u.rx.toUpperCase(), rx_buffer: (mods.ringbuf && mods.ringbuf.size) || 256 }, res, ctx));
  const gp = per.filter((p) => p.type === 'gpio').map((g) => ({ ...g, pin: g.pin.toUpperCase() }));
  if (gp.length || ctx.jtagOff) add(genGpio(gp, ctx));
  if (per.some((p) => p.type === 'pwm' || p.type === 'timer')) add(genTimers({ peripherals: per.map((p) => (p.pin ? { ...p, pin: p.pin.toUpperCase() } : p)) }, res, ctx));
  const adc = per.find((p) => p.type === 'adc');
  if (adc) add(genAdc(adc, res));
  for (const c of per.filter((p) => p.type === 'i2c')) add(genI2c({ ...c, scl: c.scl.toUpperCase(), sda: c.sda.toUpperCase() }, res));
  for (const s of per.filter((p) => p.type === 'spi')) add(genSpi({ ...s, sck: s.sck.toUpperCase(), mosi: s.mosi.toUpperCase(), miso: s.miso && s.miso.toUpperCase(), nss: s.nss && s.nss.toUpperCase() }, res));
  for (const c of per.filter((p) => p.type === 'can')) {
    const r = require('./codegen-can').generate({ dialect: 'hal', family: 'f1', can: c, res, existing: ctx.existing, header: 'stm32f1xx_hal.h' });
    if (!r.ok) return { ok: false, error: r.error, resource: res };
    add(r);
  }
  for (const p of per.filter((x) => x.type === 'usb')) warnings.push(`${p.type.toUpperCase()} 目前只做资源检查，没有代码生成器，需要按手册或原厂例程编写`);
  if (mods.debounce) Object.assign(files, debounce(mods.debounce));
  if (mods.crc) Object.assign(files, crc(mods.crc));
  for (const f of mods.fsm || []) { const r = fsm(f); Object.assign(files, r.files); warnings.push(...r.warnings); }
  if (per.length) {
    const incs = Object.keys(files).filter((f) => f.endsWith('.h') && !/^zc_(ringbuf|debounce|crc|fsm_)/.test(f) && f !== 'zc_board.h').sort();
    files['zc_board.h'] = H('zc_board.h', { inits }, `#include "stm32f1xx_hal.h"
${incs.map((f) => `#include "${f}"`).join('\n')}

/* 按资源计划初始化所有外设；在 HAL_Init() 和系统时钟配置之后调用。返回 HAL_OK 表示全部成功 */
HAL_StatusTypeDef ZC_Board_Init(void);
`);
    files['zc_board.c'] = `${hdr('zc_board.c', { inits })}#include "stm32f1xx_hal.h"
#include "zc_board.h"

HAL_StatusTypeDef ZC_Board_Init(void)
{
${inits.map((i) => i === 'ZC_GPIO_Init()' ? `  ${i};` : `  if (${i} != HAL_OK) return HAL_ERROR;`).join('\n')}
  return HAL_OK;
}
`;
  }
  const out = {};
  for (const k of Object.keys(files).sort()) out[`${OUT_DIR}/${k}`] = files[k];
  const sha = crypto.createHash('sha256').update(JSON.stringify(out)).digest('hex').slice(0, 16);
  if (res && res.derived.memory) res.derived.memory.generated_static_ram_bytes = ram;
  return {
    ok: true, files: out, resource: res, notes: [...new Set(notes)], warnings,
    board_init: per.length ? 'HAL_Init(); SystemClock_Config(); ZC_Board_Init();' : null, sha,
    usage: per.length ? `在 main.c 里 #include "zc_board.h"，HAL_Init() 和时钟配置之后调用 ZC_Board_Init()。系统时钟需要和资源计划一致（${res.derived.clock_mhz.sysclk} MHz，APB1 ${res.derived.clock_mhz.pclk1} MHz）。` : '把生成的 .c 加进工程编译即可。',
  };
}

/** 1.28.0：F4 / G0 的 HAL 生成（codegen-hal2.js），输出结构和 F1 的一样 */
// 标准库 / GD32 生成器的结果里补上和芯片无关的通用模块（按键消抖、CRC、状态机）
function withModules(r, mods) {
  if (!r.ok || !mods) return r;
  const extra = {};
  if (mods.debounce) Object.assign(extra, debounce(mods.debounce));
  if (mods.crc) Object.assign(extra, crc(mods.crc));
  for (const f of mods.fsm || []) { const x = fsm(f); Object.assign(extra, x.files); r.warnings.push(...x.warnings); }
  if (!Object.keys(extra).length) return r;
  const files = { ...r.files };
  for (const [k, v] of Object.entries(extra)) files[`${OUT_DIR}/${k}`] = v;
  const out = {};
  for (const k of Object.keys(files).sort()) out[k] = files[k];
  return { ...r, files: out, sha: crypto.createHash('sha256').update(JSON.stringify(out)).digest('hex').slice(0, 16) };
}

function generateHal2(spec, res, { root, family }) {
  const per = spec.peripherals || [];
  const mods = spec.modules || {};
  const G = require('./codegen-hal2').make(family, GEN_VERSION + '-' + family);
  const files = {}, notes = [], warnings = [], inits = [];
  let ram = 0;
  const ctx = { existing: existingHandlers(root) };
  const add = (r) => { Object.assign(files, r.files); notes.push(...(r.notes || [])); if (r.init) inits.push(r.init); if (r.inits) inits.push(...r.inits); ram += r.ram || 0; };
  const up = (v) => (v ? String(v).toUpperCase() : v);
  files['zc_clock.c'] = G.clock(res);
  files['zc_clock.h'] = G.H('zc_clock.h', res.derived.clock, `#include "${G.HAL}"

/* 按资源计划配置系统时钟（${res.derived.clock_mhz.sysclk} MHz）；在 HAL_Init() 之后、ZC_Board_Init() 之前调用 */
HAL_StatusTypeDef ZC_SystemClock_Config(void);
`);
  const uarts = per.filter((p) => p.type === 'uart');
  if (uarts.length || mods.ringbuf) Object.assign(files, ringbuf({ size: (mods.ringbuf && mods.ringbuf.size) || 256 }));
  for (const u of uarts.sort((a, b) => a.inst.localeCompare(b.inst))) add(G.uart({ ...u, inst: up(u.inst), tx: up(u.tx), rx: up(u.rx), rx_buffer: (mods.ringbuf && mods.ringbuf.size) || 256 }, res, ctx));
  const gp = per.filter((p) => p.type === 'gpio').map((g) => ({ ...g, pin: up(g.pin) }));
  if (gp.length) add(G.gpioGen(gp, ctx));
  if (per.some((p) => p.type === 'pwm' || p.type === 'timer')) add(G.timers({ peripherals: per.map((p) => (p.pin ? { ...p, pin: up(p.pin) } : p)) }, res, ctx));
  for (const a of per.filter((p) => p.type === 'adc')) add(G.adc({ ...a, inst: up(a.inst) || 'ADC1', pins: (a.pins || []).map(up) }, res));
  for (const c of per.filter((p) => p.type === 'i2c')) add(G.i2c({ ...c, inst: up(c.inst), scl: up(c.scl), sda: up(c.sda) }, res));
  for (const s of per.filter((p) => p.type === 'spi')) add(G.spi({ ...s, inst: up(s.inst), sck: up(s.sck), mosi: up(s.mosi), miso: up(s.miso), nss: up(s.nss) }, res));
  for (const c of per.filter((p) => p.type === 'can')) {
    if (family === 'g0') { warnings.push('G0B1 的 FDCAN 这一版还没有生成器（只做了资源检查和 can_timing 位时序计算），需要按 HAL_FDCAN 例程编写'); continue; }
    const r = require('./codegen-can').generate({ dialect: 'hal', family: 'f4', can: c, res, existing: ctx.existing, header: G.HAL, afOf: (pin) => (res.derived.af[pin] || {}).af });
    if (!r.ok) return { ok: false, error: r.error, resource: res };
    add(r);
  }
  for (const p of per.filter((x) => x.type === 'usb')) warnings.push(`${p.type.toUpperCase()} 目前只做资源检查，没有代码生成器，需要按手册或原厂例程编写`);
  if (mods.debounce) Object.assign(files, debounce(mods.debounce));
  if (mods.crc) Object.assign(files, crc(mods.crc));
  for (const f of mods.fsm || []) { const r = fsm(f); Object.assign(files, r.files); warnings.push(...r.warnings); }
  const incs = Object.keys(files).filter((f) => f.endsWith('.h') && !/^zc_(ringbuf|debounce|crc|fsm_|clock)/.test(f) && f !== 'zc_board.h').sort();
  files['zc_board.h'] = G.H('zc_board.h', { inits }, `#include "${G.HAL}"
#include "zc_clock.h"
${incs.map((f) => `#include "${f}"`).join('\n')}

/* 按资源计划初始化所有外设；在 HAL_Init() 和 ZC_SystemClock_Config() 之后调用。返回 HAL_OK 表示全部成功 */
HAL_StatusTypeDef ZC_Board_Init(void);
`);
  files['zc_board.c'] = G.C('zc_board.c', { inits }, `#include "${G.HAL}"
#include "zc_board.h"

HAL_StatusTypeDef ZC_Board_Init(void)
{
${inits.map((i) => (i === 'ZC_GPIO_Init()' ? `  ${i};` : `  if (${i} != HAL_OK) return HAL_ERROR;`)).join('\n')}
  return HAL_OK;
}
`);
  const out = {};
  for (const k of Object.keys(files).sort()) out[`${OUT_DIR}/${k}`] = files[k];
  const sha = crypto.createHash('sha256').update(JSON.stringify(out)).digest('hex').slice(0, 16);
  if (res.derived.memory) res.derived.memory.generated_static_ram_bytes = ram;
  return {
    ok: true, files: out, resource: res, notes: [...new Set(notes)], warnings, sha,
    board_init: 'HAL_Init(); ZC_SystemClock_Config(); ZC_Board_Init();',
    usage: `在 main.c 里 #include "zc_board.h"：HAL_Init() 之后调用 ZC_SystemClock_Config()（${res.derived.clock_mhz.sysclk} MHz，和资源计划一致；工程里原来的 SystemClock_Config 就不要再调用了），然后调用 ZC_Board_Init()。把 zc_gen 目录加进工程的源文件和头文件路径。`,
  };
}

function write(root, result) {
  const written = [];
  for (const [rel, text] of Object.entries(result.files)) {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const old = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
    if (old !== text) fs.writeFileSync(f, text);
    written.push({ file: rel, changed: old !== text });
  }
  return written;
}

module.exports = { generate, generateHal2, write, ringbuf, debounce, crc, fsm, crcRef, CRC, existingHandlers, GEN_VERSION, OUT_DIR };
