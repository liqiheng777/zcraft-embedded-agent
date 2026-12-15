'use strict';
/**
 * 1.30.0：CAN（bxCAN）代码生成器：初始化 + 过滤器 + 收发。
 *   - HAL：STM32F1（F103）、STM32F4（CAN1 / CAN2）；
 *   - ST 标准库：STM32F1、STM32F4；
 *   - GD32 固件库：GD32F10x / F30x（CAN0）。
 * 位时序用 topics.canTiming 计算（采样点 87.5%），算不出误差 0.5% 以内的组合就不生成。
 * 收：FIFO0 非空中断里把报文搬进软件队列（16 帧），主循环用 ZC_CANx_Receive 取；队列满时丢弃并计数。
 * 发：有空邮箱就放进去，没有就返回 -1（不阻塞）。
 * 过滤器：默认一个"全接收"（32 位掩码模式，ID 和掩码都为 0）；也可以给 filters: [{ id, mask, ext }]，最多 14 个。
 * 不定义 HAL 的弱回调：HAL 版在自己的中断函数里直接用 HAL_CAN_GetRxMessage 取报文。
 */
const { canTiming } = require('./topics');

const hdr = (name, params, gen) => `/**
 * ${name}
 * 由 ZCraft 代码生成器（${gen}）生成，参数：${JSON.stringify(params)}
 * 重新生成会覆盖这个文件；要改行为请改参数重新生成，或把文件复制出去再改。
 */
`;
const guard = (f) => 'ZC_' + f.replace(/[^A-Za-z0-9]/g, '_').toUpperCase();
const H = (file, params, gen, body) => `${hdr(file, params, gen)}#ifndef ${guard(file)}\n#define ${guard(file)}\n\n${body}\n#endif /* ${guard(file)} */\n`;
const hex = (v) => '0x' + (v >>> 0).toString(16).toUpperCase().padStart(4, '0') + 'u';

/** 一个过滤器（32 位掩码模式）的四个 16 位寄存器值 */
function filterRegs(f) {
  if (!f || (f.id === undefined && f.mask === undefined)) return { idH: 0, idL: 0, mH: 0, mL: 0, desc: '全接收' };
  const ext = !!f.ext;
  const id = f.id >>> 0, mask = (f.mask === undefined ? (ext ? 0x1FFFFFFF : 0x7FF) : f.mask) >>> 0;
  if (ext) {
    const v = ((id << 3) | 0x4) >>> 0, m = ((mask << 3) | 0x4) >>> 0;   // IDE 位（bit2）要求是扩展帧
    return { idH: v >>> 16, idL: v & 0xFFFF, mH: m >>> 16, mL: m & 0xFFFF, desc: `扩展帧 ID 0x${id.toString(16).toUpperCase()}，掩码 0x${mask.toString(16).toUpperCase()}` };
  }
  return { idH: (id << 5) & 0xFFFF, idL: 0, mH: (mask << 5) & 0xFFFF, mL: 0x0004, desc: `标准帧 ID 0x${id.toString(16).toUpperCase()}，掩码 0x${mask.toString(16).toUpperCase()}` };   // 掩码里带上 IDE 位：只收标准帧
}

/**
 * opts：{ dialect: 'hal' | 'spl' | 'gd', family: 'f1' | 'f4', can, res, existing, header, D, afOf }
 * 返回 { ok, files, notes, init, ram } 或 { ok: false, error }
 */
function generate(opts) {
  const { dialect, family, can, res } = opts;
  const existing = opts.existing || new Set();
  let inst = String(can.inst || '').toUpperCase() || 'CAN1';
  if (inst === 'CAN') inst = 'CAN1';
  const bitrate = can.bitrate || 500000;
  const pclk1 = (res.derived.clock_mhz.pclk1) * 1e6;
  const tm = canTiming({ clock_hz: pclk1, bitrate });
  if (!tm.ok) return { ok: false, error: `CAN 位时序：APB1 ${pclk1 / 1e6} MHz 下 ${bitrate} bps ${tm.error || `最好的组合误差 ${tm.err_pct}%（超过 0.5%）`}，换一个 APB1 频率或波特率` };
  const filters = (Array.isArray(can.filters) && can.filters.length ? can.filters.slice(0, 14) : [null]).map(filterRegs);
  const mode = can.mode === 'loopback' ? 'loopback' : can.mode === 'silent' ? 'silent' : 'normal';
  const slave = inst === 'CAN2';
  const bank0 = slave ? 14 : 0;
  const isGd = dialect === 'gd';
  const P = isGd ? 'CAN0' : inst;   // 外设实例名
  const n = inst.toLowerCase();
  const rxIrq = isGd ? 'USBD_LP_CAN0_RX0' : family === 'f1' ? 'USB_LP_CAN1_RX0' : `${inst}_RX0`;
  const handler = `${rxIrq}_IRQHandler`;
  const own = !existing.has(handler);
  const pre = (can.irq && can.irq.pre) || 5, sub = (can.irq && can.irq.sub) || 0;
  const tx = String(can.tx || '').toUpperCase(), rx = String(can.rx || '').toUpperCase();
  const params = { inst: P, tx, rx, bitrate, mode, prescaler: tm.prescaler, bs1: tm.bs1, bs2: tm.bs2, sjw: tm.sjw, filters: filters.map((f) => f.desc) };
  const GEN = dialect === 'hal' ? 'zcgen-1.1-can' : 'zcgen-1.1-spl';
  const header = opts.header;
  const timingNote = `${pclk1 / 1e6} MHz ÷ ${tm.prescaler} ÷ (1 + ${tm.bs1} + ${tm.bs2}) = ${tm.actual_bps} bps（误差 ${tm.err_pct}%），采样点 ${tm.sample_point_pct}%`;
  const D = opts.D;

  let decl = '', initBody = '', sendBody = '', isrBody = '', pins = '';
  if (dialect === 'hal') {
    const afOf = opts.afOf || (() => undefined);
    const gpio = (pin, mode2, pull, af, sig) => `  __HAL_RCC_GPIO${pin[1]}_CLK_ENABLE();
  g.Pin = GPIO_PIN_${+pin.slice(2)}; g.Mode = ${mode2}; g.Pull = ${pull}; g.Speed = GPIO_SPEED_FREQ_HIGH;${af !== undefined ? ` g.Alternate = ${af}u;   /* ${sig}：AF${af} */` : `   /* ${sig} */`}
  HAL_GPIO_Init(GPIO${pin[1]}, &g);`;
    const remap = family === 'f1' && res.derived.af.CAN && res.derived.af.CAN !== 'default' ? `  __HAL_RCC_AFIO_CLK_ENABLE();\n  ${res.derived.af.CAN}();\n` : '';
    pins = family === 'f1'
      ? `${remap}${gpio(tx, 'GPIO_MODE_AF_PP', 'GPIO_NOPULL', undefined, 'CAN_TX')}\n${gpio(rx, 'GPIO_MODE_INPUT', 'GPIO_PULLUP', undefined, 'CAN_RX')}`
      : `${gpio(tx, 'GPIO_MODE_AF_PP', 'GPIO_NOPULL', afOf(tx), inst + '_TX')}\n${gpio(rx, 'GPIO_MODE_AF_PP', 'GPIO_PULLUP', afOf(rx), inst + '_RX')}`;
    decl = `CAN_HandleTypeDef zc_h${n};\n`;
    initBody = `  GPIO_InitTypeDef g = {0};
  CAN_FilterTypeDef f = {0};
${slave ? '  __HAL_RCC_CAN1_CLK_ENABLE();   /* CAN2 是从机：过滤器在 CAN1 里，CAN1 的时钟也要打开 */\n' : ''}  __HAL_RCC_${inst}_CLK_ENABLE();
${pins}

  zc_h${n}.Instance = ${inst};
  zc_h${n}.Init.Prescaler = ${tm.prescaler}u;   /* ${timingNote} */
  zc_h${n}.Init.Mode = ${mode === 'loopback' ? 'CAN_MODE_LOOPBACK' : mode === 'silent' ? 'CAN_MODE_SILENT' : 'CAN_MODE_NORMAL'};
  zc_h${n}.Init.SyncJumpWidth = CAN_SJW_${tm.sjw}TQ;
  zc_h${n}.Init.TimeSeg1 = CAN_BS1_${tm.bs1}TQ;
  zc_h${n}.Init.TimeSeg2 = CAN_BS2_${tm.bs2}TQ;
  zc_h${n}.Init.TimeTriggeredMode = DISABLE;
  zc_h${n}.Init.AutoBusOff = ENABLE;   /* 总线关闭后自动恢复 */
  zc_h${n}.Init.AutoWakeUp = DISABLE;
  zc_h${n}.Init.AutoRetransmission = ENABLE;
  zc_h${n}.Init.ReceiveFifoLocked = DISABLE;
  zc_h${n}.Init.TransmitFifoPriority = DISABLE;
  if (HAL_CAN_Init(&zc_h${n}) != HAL_OK) return HAL_ERROR;

${filters.map((fr, i) => `  f.FilterBank = ${bank0 + i}u;   /* ${fr.desc} */
  f.FilterMode = CAN_FILTERMODE_IDMASK;
  f.FilterScale = CAN_FILTERSCALE_32BIT;
  f.FilterIdHigh = ${hex(fr.idH)}; f.FilterIdLow = ${hex(fr.idL)};
  f.FilterMaskIdHigh = ${hex(fr.mH)}; f.FilterMaskIdLow = ${hex(fr.mL)};
  f.FilterFIFOAssignment = CAN_FILTER_FIFO0;
  f.FilterActivation = ENABLE;
  f.SlaveStartFilterBank = 14u;   /* 0~13 给 CAN1，14~27 给 CAN2 */
  if (HAL_CAN_ConfigFilter(&zc_h${n}, &f) != HAL_OK) return HAL_ERROR;`).join('\n')}

  if (HAL_CAN_Start(&zc_h${n}) != HAL_OK) return HAL_ERROR;
  __HAL_CAN_ENABLE_IT(&zc_h${n}, CAN_IT_RX_FIFO0_MSG_PENDING);
  HAL_NVIC_SetPriority(${rxIrq}_IRQn, ${pre}, ${sub});
  HAL_NVIC_EnableIRQ(${rxIrq}_IRQn);
  return HAL_OK;`;
    sendBody = `  CAN_TxHeaderTypeDef t = {0};
  uint32_t box, i;
  uint8_t d[8] = {0};
  if (len > 8u) len = 8u;
  if (HAL_CAN_GetTxMailboxesFreeLevel(&zc_h${n}) == 0u) return -1;
  if (ext) { t.ExtId = id & 0x1FFFFFFFu; t.IDE = CAN_ID_EXT; } else { t.StdId = id & 0x7FFu; t.IDE = CAN_ID_STD; }
  t.RTR = CAN_RTR_DATA;
  t.DLC = len;
  t.TransmitGlobalTime = DISABLE;
  for (i = 0; i < len; i++) d[i] = data[i];
  return (HAL_CAN_AddTxMessage(&zc_h${n}, &t, d, &box) == HAL_OK) ? 0 : -1;`;
    isrBody = `  CAN_RxHeaderTypeDef r;
  uint8_t d[8];
  while (HAL_CAN_GetRxFifoFillLevel(&zc_h${n}, CAN_RX_FIFO0) > 0u) {
    if (HAL_CAN_GetRxMessage(&zc_h${n}, CAN_RX_FIFO0, &r, d) != HAL_OK) break;
    push(r.IDE == CAN_ID_EXT ? r.ExtId : r.StdId, r.IDE == CAN_ID_EXT, r.RTR == CAN_RTR_REMOTE, (uint8_t)r.DLC, d);
  }`;
  } else if (dialect === 'spl') {
    pins = family === 'f1'
      ? `${D.remap('CAN')}${D.pinCfg(tx, 'af_pp', { sig: 'CAN_TX' })}\n${D.pinCfg(rx, 'in_up', { sig: 'CAN_RX' })}`
      : `${D.pinCfg(tx, 'af_pp', { af: D.afNum(tx), sig: inst + '_TX' })}\n${D.pinCfg(rx, 'af_in', { af: D.afNum(rx), sig: inst + '_RX' })}`;
    initBody = `  GPIO_InitTypeDef g;
  CAN_InitTypeDef c;
  CAN_FilterInitTypeDef f;
  GPIO_StructInit(&g);
${slave ? '  RCC_APB1PeriphClockCmd(RCC_APB1Periph_CAN1, ENABLE);   /* CAN2 是从机：过滤器在 CAN1 里 */\n' : ''}  RCC_APB1PeriphClockCmd(RCC_APB1Periph_${inst}, ENABLE);
${pins}

  CAN_DeInit(${P});
  CAN_StructInit(&c);
  c.CAN_TTCM = DISABLE;
  c.CAN_ABOM = ENABLE;   /* 总线关闭后自动恢复 */
  c.CAN_AWUM = DISABLE;
  c.CAN_NART = DISABLE;  /* 自动重发 */
  c.CAN_RFLM = DISABLE;
  c.CAN_TXFP = DISABLE;
  c.CAN_Mode = ${mode === 'loopback' ? 'CAN_Mode_LoopBack' : mode === 'silent' ? 'CAN_Mode_Silent' : 'CAN_Mode_Normal'};
  c.CAN_SJW = CAN_SJW_${tm.sjw}tq;
  c.CAN_BS1 = CAN_BS1_${tm.bs1}tq;
  c.CAN_BS2 = CAN_BS2_${tm.bs2}tq;
  c.CAN_Prescaler = ${tm.prescaler}u;   /* ${timingNote} */
  if (CAN_Init(${P}, &c) != CAN_InitStatus_Success) return -1;

${family === 'f4' ? '  CAN_SlaveStartBank(14);   /* 0~13 给 CAN1，14~27 给 CAN2 */\n' : ''}${filters.map((fr, i) => `  f.CAN_FilterNumber = ${bank0 + i};   /* ${fr.desc} */
  f.CAN_FilterMode = CAN_FilterMode_IdMask;
  f.CAN_FilterScale = CAN_FilterScale_32bit;
  f.CAN_FilterIdHigh = ${hex(fr.idH)}; f.CAN_FilterIdLow = ${hex(fr.idL)};
  f.CAN_FilterMaskIdHigh = ${hex(fr.mH)}; f.CAN_FilterMaskIdLow = ${hex(fr.mL)};
  f.CAN_FilterFIFOAssignment = CAN_Filter_FIFO0;
  f.CAN_FilterActivation = ENABLE;
  CAN_FilterInit(&f);`).join('\n')}

  CAN_ITConfig(${P}, CAN_IT_FMP0, ENABLE);
${D.nvic(`${rxIrq}_IRQn`, pre, sub)}
  return 0;`;
    sendBody = `  CanTxMsg m;
  uint32_t i;
  if (len > 8u) len = 8u;
  m.StdId = ext ? 0u : (id & 0x7FFu);
  m.ExtId = ext ? (id & 0x1FFFFFFFu) : 0u;
  m.IDE = ext ? CAN_Id_Extended : CAN_Id_Standard;
  m.RTR = CAN_RTR_Data;
  m.DLC = len;
  for (i = 0; i < 8u; i++) m.Data[i] = (i < len) ? data[i] : 0u;
  return (CAN_Transmit(${P}, &m) == CAN_TxStatus_NoMailBox) ? -1 : 0;`;
    isrBody = `  CanRxMsg r;
  while (CAN_MessagePending(${P}, CAN_FIFO0) > 0u) {
    CAN_Receive(${P}, CAN_FIFO0, &r);
    push(r.IDE == CAN_Id_Extended ? r.ExtId : r.StdId, r.IDE == CAN_Id_Extended, r.RTR == CAN_RTR_Remote, r.DLC, r.Data);
  }`;
  } else {
    pins = `${D.remap('CAN')}${D.pinCfg(tx, 'af_pp', { sig: 'CAN0_TX' })}\n${D.pinCfg(rx, 'in_up', { sig: 'CAN0_RX' })}`;
    initBody = `  can_parameter_struct c;
  can_filter_parameter_struct f;
  rcu_periph_clock_enable(RCU_CAN0);
${pins}

  can_struct_para_init(CAN_INIT_STRUCT, &c);
  can_struct_para_init(CAN_FILTER_STRUCT, &f);
  can_deinit(CAN0);
  c.time_triggered = DISABLE;
  c.auto_bus_off_recovery = ENABLE;   /* 总线关闭后自动恢复 */
  c.auto_wake_up = DISABLE;
  c.no_auto_retrans = DISABLE;        /* 自动重发（字段名是"禁止自动重发"，DISABLE 才是重发） */
  c.rec_fifo_overwrite = DISABLE;     /* 固件库里 ENABLE 会置 RFOD 位（锁定 FIFO）；DISABLE = FIFO 满了新报文覆盖旧的，和 ST 的 RFLM = 0 一样 */
  c.trans_fifo_order = DISABLE;
  c.working_mode = ${mode === 'loopback' ? 'CAN_LOOPBACK_MODE' : mode === 'silent' ? 'CAN_SILENT_MODE' : 'CAN_NORMAL_MODE'};
  c.resync_jump_width = CAN_BT_SJW_${tm.sjw}TQ;
  c.time_segment_1 = CAN_BT_BS1_${tm.bs1}TQ;
  c.time_segment_2 = CAN_BT_BS2_${tm.bs2}TQ;
  c.prescaler = ${tm.prescaler}u;   /* ${timingNote} */
  if (can_init(CAN0, &c) != SUCCESS) return -1;

${filters.map((fr, i) => `  f.filter_number = ${i}u;   /* ${fr.desc} */
  f.filter_mode = CAN_FILTERMODE_MASK;
  f.filter_bits = CAN_FILTERBITS_32BIT;
  f.filter_list_high = ${hex(fr.idH)}; f.filter_list_low = ${hex(fr.idL)};
  f.filter_mask_high = ${hex(fr.mH)}; f.filter_mask_low = ${hex(fr.mL)};
  f.filter_fifo_number = CAN_FIFO0;
  f.filter_enable = ENABLE;
  can_filter_init(&f);`).join('\n')}

  can_interrupt_enable(CAN0, CAN_INT_RFNE0);
${D.nvic(`${rxIrq}_IRQn`, pre, sub)}
  return 0;`;
    sendBody = `  can_trasnmit_message_struct m;   /* 固件库里的类型名就是这么拼的 */
  uint32_t i;
  if (len > 8u) len = 8u;
  can_struct_para_init(CAN_TX_MESSAGE_STRUCT, &m);
  m.tx_sfid = ext ? 0u : (id & 0x7FFu);
  m.tx_efid = ext ? (id & 0x1FFFFFFFu) : 0u;
  m.tx_ff = ext ? CAN_FF_EXTENDED : CAN_FF_STANDARD;
  m.tx_ft = CAN_FT_DATA;
  m.tx_dlen = len;
  for (i = 0; i < 8u; i++) m.tx_data[i] = (i < len) ? data[i] : 0u;
  return (can_message_transmit(CAN0, &m) == CAN_NOMAILBOX) ? -1 : 0;`;
    isrBody = `  can_receive_message_struct r;
  while (can_receive_message_length_get(CAN0, CAN_FIFO0) > 0u) {
    can_message_receive(CAN0, CAN_FIFO0, &r);
    push(r.rx_ff == CAN_FF_EXTENDED ? r.rx_efid : r.rx_sfid, r.rx_ff == CAN_FF_EXTENDED, r.rx_ft == CAN_FT_REMOTE, r.rx_dlen, r.rx_data);
  }`;
  }

  const ret = dialect === 'hal' ? 'HAL_StatusTypeDef' : 'int';
  const files = {};
  files[`zc_${n}.h`] = H(`zc_${n}.h`, params, GEN, `#include <stdint.h>
#include "${header}"

#ifndef ZC_CAN_FRAME_DEFINED
#define ZC_CAN_FRAME_DEFINED   /* 两路 CAN 共用这个类型 */
typedef struct {
  uint32_t id;       /* 标准帧 11 位 / 扩展帧 29 位 */
  uint8_t ext;       /* 1 = 扩展帧 */
  uint8_t rtr;       /* 1 = 远程帧 */
  uint8_t len;       /* 数据长度 0~8 */
  uint8_t data[8];
} zc_can_frame_t;
#endif

#define ZC_${inst}_RXQ 16u   /* 接收队列能存几帧（2 的幂） */
${dialect === 'hal' ? `extern CAN_HandleTypeDef zc_h${n};\n` : ''}
${ret} ZC_${inst}_Init(void);   /* ${dialect === 'hal' ? '返回 HAL_OK' : '返回 0'} 表示成功；${mode === 'loopback' ? '回环模式：自己发自己收，不需要接总线，用来先验证程序' : mode === 'silent' ? '静默模式：只听不发' : '正常模式'} */
/* 发送一帧：有空邮箱就放进去返回 0，三个邮箱都满了返回 -1（不阻塞，稍后重试） */
int ZC_${inst}_Send(uint32_t id, uint8_t ext, const uint8_t *data, uint8_t len);
/* 取一帧：有就拷到 *f 并返回 1，没有返回 0（主循环里调用） */
int ZC_${inst}_Receive(zc_can_frame_t *f);
uint32_t ZC_${inst}_Dropped(void);   /* 接收队列满了丢掉的帧数 */
${own ? '' : `void ZC_${inst}_IRQ(void);   /* 工程里已有 ${handler}：请在里面调用它 */\n`}`);
  files[`zc_${n}.c`] = `${hdr(`zc_${n}.c`, params, GEN)}#include "${header}"
#include "zc_${n}.h"

${decl}static zc_can_frame_t s_q[ZC_${inst}_RXQ];
static volatile uint16_t s_head, s_tail;   /* head 只在中断里改，tail 只在主循环里改 */
static volatile uint32_t s_dropped;

static void push(uint32_t id, int ext, int rtr, uint8_t len, const uint8_t *d)
{
  uint16_t h = s_head, next = (uint16_t)((h + 1u) & (ZC_${inst}_RXQ - 1u));
  uint8_t i;
  if (next == s_tail) { s_dropped++; return; }
  s_q[h].id = id;
  s_q[h].ext = (uint8_t)(ext ? 1u : 0u);
  s_q[h].rtr = (uint8_t)(rtr ? 1u : 0u);
  s_q[h].len = (uint8_t)(len > 8u ? 8u : len);
  for (i = 0; i < 8u; i++) s_q[h].data[i] = (i < s_q[h].len) ? d[i] : 0u;
  s_head = next;
}

${ret} ZC_${inst}_Init(void)
{
${initBody}
}

int ZC_${inst}_Send(uint32_t id, uint8_t ext, const uint8_t *data, uint8_t len)
{
${sendBody}
}

int ZC_${inst}_Receive(zc_can_frame_t *f)
{
  uint16_t t = s_tail;
  if (t == s_head) return 0;
  *f = s_q[t];
  s_tail = (uint16_t)((t + 1u) & (ZC_${inst}_RXQ - 1u));
  return 1;
}

uint32_t ZC_${inst}_Dropped(void) { return s_dropped; }

${own ? `void ${handler}(void)` : `void ZC_${inst}_IRQ(void)`}
{
${isrBody}
}
`;
  const notes = [`${inst}：${timingNote}；总线两端各接一个 120 Ω 终端电阻，收发器（TJA1050 / SN65HVD230 等）的 TX / RX 接 ${tx} / ${rx}`];
  if (!own) notes.push(`工程里已经有 ${handler}，没有重复定义：请在里面调用 ZC_${inst}_IRQ()`);
  if (family === 'f1') notes.push('F103 的 CAN 和 USB 共用中断（USB_LP_CAN1_RX0）和 512 字节 SRAM，不能同时用');
  if (mode === 'loopback') notes.push('现在是回环模式（自己发自己收）：验证通过后把 mode 改成 normal 重新生成，才能和总线上别的节点通信');
  return { ok: true, files, notes, init: `ZC_${inst}_Init()`, ram: 16 * 16 + 12, timing: tm };
}

module.exports = { generate, filterRegs };
