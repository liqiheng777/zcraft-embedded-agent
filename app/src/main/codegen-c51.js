'use strict';
/**
 * 1.28.0：51 单片机代码生成器（STC89 / AT89、STC12、STC15、STC8）。
 * 按资源检查算好的重装值生成：串口（T1 方式 2 / T1 或 T2 16 位自动重装 / STC12 的 BRT）、定时器中断、外部中断 INT0 / INT1，
 * 1.30.0 起加上 PCA PWM（STC12、STC15）。
 * 同一份代码 Keil C51 和 SDCC 都能编译：寄存器和中断写法用宏区分（ZC_SFR、ZC_ISR）。
 * STC 特有的寄存器（AUXR、T2H / T2L、S2CON 等）按数据手册的地址直接定义，不依赖厂家头文件。
 */
const crypto = require('crypto');
const GEN = 'zcgen-1.0-c51';

const hdr = (name, params) => `/**
 * ${name}
 * 由 ZCraft 代码生成器（${GEN}）生成，参数：${JSON.stringify(params)}
 * 重新生成会覆盖这个文件；要改行为请改参数重新生成，或把文件复制出去再改。
 * Keil C51 和 SDCC 都能编译。
 */
`;

const COMPAT = `/* Keil C51 和 SDCC 的写法差异 */
#ifdef __SDCC
#include <8052.h>
#define ZC_SFR(name, addr) __sfr __at(addr) name
#define ZC_SBIT(name, addr) __sbit __at(addr) name
#define ZC_ISR(n) __interrupt(n)
#else
#include <reg52.h>
#define ZC_SFR(name, addr) sfr name = addr
#define ZC_SBIT(name, addr) sbit name = addr
#define ZC_ISR(n) interrupt n
#endif
`;

function generate(spec, res) {
  const d = res.derived;
  const key = /STC89|AT89|STC90|89C5/.test(res.chip.mcu) ? 'STC89' : /STC12/.test(res.chip.mcu) ? 'STC12' : /STC15|IAP15/.test(res.chip.mcu) ? 'STC15' : 'STC8';
  const per = spec.peripherals || [];
  const notes = [], warnings = [];
  const stc = key !== 'STC89';
  const oneT = d.t1x === 1;
  const params = { mcu: res.chip.mcu, fosc_hz: d.fosc_hz, t: oneT ? '1T' : '12T', peripherals: per.map((p) => ({ type: p.type, inst: p.inst || p.timer || null, baud: p.baud || null, freq_hz: p.freq_hz || null, pin: p.pin || null })) };
  const sfr = [];
  if (stc) sfr.push('ZC_SFR(AUXR, 0x8E);   /* 辅助寄存器：定时器 1T / 12T、T2 运行、串口 1 用 T2 */');
  if (key === 'STC15' || key === 'STC8') sfr.push('ZC_SFR(T2H, 0xD6);', 'ZC_SFR(T2L, 0xD7);', 'ZC_SFR(IE2, 0xAF);');
  if (key === 'STC12') sfr.push('ZC_SFR(BRT, 0x9C);   /* 独立波特率发生器 */');
  if (d.uart.UART2) sfr.push('ZC_SFR(S2CON, 0x9A);', 'ZC_SFR(S2BUF, 0x9B);', ...(key === 'STC12' ? ['ZC_SFR(IE2, 0xAF);'] : []));
  const hasUart1 = !!d.uart.UART1, hasUart2 = !!d.uart.UART2;
  const body = [];
  const initCalls = [];
  const isrs = [];
  const protos = [];

  // 串口
  if (hasUart1) {
    const u = d.uart.UART1;
    const lines = [];
    if (u.generator === 'T1') {
      lines.push(`  SCON = 0x50;          /* 方式 1：8 位数据、允许接收 */`, `  TMOD = (unsigned char)((TMOD & 0x0F) | 0x20);   /* T1 方式 2：8 位自动重装 */`);
      if (/SMOD=1/.test(u.mode)) lines.push('  PCON |= 0x80;         /* SMOD = 1：波特率加倍 */');
      if (stc) lines.push(`  AUXR ${oneT ? '|= 0x40' : '&= (unsigned char)~0x40'};   /* T1 ${oneT ? '1T' : '12T'} */`);
      lines.push(`  TH1 = ${u.reload};`, `  TL1 = ${u.reload};`, '  TR1 = 1;');
    } else if (u.generator === 'T1_16') {
      lines.push('  SCON = 0x50;', '  AUXR &= (unsigned char)~0x01;   /* 串口 1 用 T1 */', `  AUXR ${oneT ? '|= 0x40' : '&= (unsigned char)~0x40'};   /* T1 ${oneT ? '1T' : '12T'} */`, '  TMOD &= 0x0F;         /* T1 方式 0：STC15 / STC8 上是 16 位自动重装 */', `  TH1 = ${'0x' + u.reload.slice(2, 4)};`, `  TL1 = ${'0x' + u.reload.slice(4, 6)};`, '  TR1 = 1;');
    } else if (u.generator === 'T2') {
      lines.push('  SCON = 0x50;', `  T2L = ${'0x' + u.reload.slice(4, 6)};`, `  T2H = ${'0x' + u.reload.slice(2, 4)};`, `  AUXR |= ${oneT ? '0x15' : '0x11'};   /* T2 运行${oneT ? '、1T' : ''}，串口 1 用 T2 */`);
    } else if (u.generator === 'T2_8052') {
      lines.push('  SCON = 0x50;', `  RCAP2H = ${'0x' + u.reload.slice(2, 4)};`, `  RCAP2L = ${'0x' + u.reload.slice(4, 6)};`, `  TH2 = RCAP2H; TL2 = RCAP2L;`, '  T2CON = 0x34;         /* T2 作收发波特率发生器并启动 */');
    }
    lines.push('  ES = 1;');
    body.push(`/* 串口 1：${u.baud} 波特，${u.mode}，重装值 ${u.reload}，实际 ${u.actual}，误差 ${u.err_pct}% */
void ZC_UART1_Init(void)
{
${lines.join('\n')}
}

void ZC_UART1_Send(unsigned char c)
{
  ES = 0;
  SBUF = c;
  while (!TI) { }
  TI = 0;
  ES = 1;
}

void ZC_UART1_Print(const char *s)
{
  while (*s) ZC_UART1_Send((unsigned char)*s++);
}`);
    isrs.push(`void ZC_UART1_ISR(void) ZC_ISR(4)
{
  if (RI) {
    RI = 0;
    zc_uart1_buf[zc_uart1_head] = SBUF;
    zc_uart1_head = (unsigned char)((zc_uart1_head + 1u) & (ZC_UART1_BUF - 1u));
  }
}`);
    initCalls.push('ZC_UART1_Init();');
    protos.push('void ZC_UART1_Init(void);', 'void ZC_UART1_Send(unsigned char c);', 'void ZC_UART1_Print(const char *s);', '#define ZC_UART1_BUF 32u   /* 接收缓冲区，必须是 2 的幂 */', 'extern volatile unsigned char zc_uart1_buf[ZC_UART1_BUF];', 'extern volatile unsigned char zc_uart1_head;   /* 中断写入的位置；主循环自己记读到哪 */');
  }
  if (hasUart2) {
    const u = d.uart.UART2;
    const lines = ['  S2CON = 0x50;          /* 8 位数据、允许接收 */'];
    if (u.generator === 'BRT') lines.push(`  BRT = ${u.reload};`, `  AUXR |= ${oneT ? '0x14' : '0x10'};   /* BRT 运行${oneT ? '、1T' : ''} */`);
    else lines.push(`  T2L = ${'0x' + u.reload.slice(4, 6)};`, `  T2H = ${'0x' + u.reload.slice(2, 4)};`, `  AUXR |= ${oneT ? '0x14' : '0x10'};   /* T2 运行${oneT ? '、1T' : ''} */`);
    lines.push('  IE2 |= 0x01;           /* 允许串口 2 中断 */');
    body.push(`/* 串口 2：${u.baud} 波特，${u.mode}，重装值 ${u.reload}，误差 ${u.err_pct}% */
void ZC_UART2_Init(void)
{
${lines.join('\n')}
}

void ZC_UART2_Send(unsigned char c)
{
  S2BUF = c;
  while (!(S2CON & 0x02)) { }
  S2CON &= (unsigned char)~0x02;
}`);
    isrs.push(`void ZC_UART2_ISR(void) ZC_ISR(8)
{
  if (S2CON & 0x01) {
    S2CON &= (unsigned char)~0x01;
    zc_uart2_last = S2BUF;
    zc_uart2_got = 1;
  }
  if (S2CON & 0x02) { }
}`);
    initCalls.push('ZC_UART2_Init();');
    protos.push('void ZC_UART2_Init(void);', 'void ZC_UART2_Send(unsigned char c);', 'extern volatile unsigned char zc_uart2_last;', 'extern volatile unsigned char zc_uart2_got;');
  }
  // 定时器
  for (const [T, t] of Object.entries(d.timer)) {
    if (T === 'T2' && key === 'STC89') {
      body.push(`/* T2：${t.freq_hz} Hz（16 位自动重装 ${t.reload}，实际 ${t.actual_hz} Hz） */
void ZC_T2_Init(void)
{
  RCAP2H = ${t.th}; RCAP2L = ${t.tl};
  TH2 = ${t.th}; TL2 = ${t.tl};
  T2CON = 0x04;   /* 自动重装、启动 */
  ET2 = 1;
}`);
      isrs.push(`void ZC_T2_ISR(void) ZC_ISR(5)\n{\n  TF2 = 0;\n  ZC_T2_OnTick();\n}`);
    } else if (T === 'T2') {
      body.push(`/* T2：${t.freq_hz} Hz（16 位自动重装 ${t.reload}，实际 ${t.actual_hz} Hz） */
void ZC_T2_Init(void)
{
  T2L = ${t.tl};
  T2H = ${t.th};
  AUXR |= ${oneT ? '0x14' : '0x10'};   /* T2 运行${oneT ? '、1T' : ''} */
  IE2 |= 0x04;           /* 允许 T2 中断 */
}`);
      isrs.push(`void ZC_T2_ISR(void) ZC_ISR(12)\n{\n  ZC_T2_OnTick();\n}`);
    } else {
      const n = T[1];
      const reloadAuto = stc;   // STC 的方式 0 是 16 位自动重装；STC89 的方式 1 要在中断里重装
      body.push(`/* ${T}：${t.freq_hz} Hz（重装值 ${t.reload}，实际 ${t.actual_hz} Hz，误差 ${t.err_pct}%） */
void ZC_${T}_Init(void)
{
  TMOD = (unsigned char)((TMOD & ${n === '0' ? '0xF0' : '0x0F'}) | ${reloadAuto ? '0x00' : (n === '0' ? '0x01' : '0x10')});   /* ${reloadAuto ? '方式 0：16 位自动重装' : '方式 1：16 位，中断里重装'} */
${stc ? `  AUXR ${oneT ? `|= ${n === '0' ? '0x80' : '0x40'}` : `&= (unsigned char)~${n === '0' ? '0x80' : '0x40'}`};   /* ${T} ${oneT ? '1T' : '12T'} */\n` : ''}  TH${n} = ${t.th};
  TL${n} = ${t.tl};
  ET${n} = 1;
  TR${n} = 1;
}`);
      isrs.push(`void ZC_${T}_ISR(void) ZC_ISR(${n === '0' ? 1 : 3})
{
${reloadAuto ? '' : `  TH${n} = ${t.th};\n  TL${n} = ${t.tl};\n`}  ZC_${T}_OnTick();
}`);
    }
    initCalls.push(`ZC_${T}_Init();`);
    protos.push(`void ZC_${T}_Init(void);`, `void ZC_${T}_OnTick(void);   /* 每 ${+(1000 / t.freq_hz).toFixed(4)} ms 调用一次（中断里执行，要短；在你的代码里实现它） */`);
  }
  // 外部中断
  for (const g of per.filter((p) => p.type === 'gpio' && p.mode === 'exti')) {
    const n = /3[._]?2$/.test(g.pin) ? 0 : 1;
    body.push(`/* INT${n}（P3.${n + 2}）：${g.edge === 'both' && stc ? '上升沿和下降沿' : '下降沿'}触发 */
void ZC_INT${n}_Init(void)
{
  IT${n} = ${g.edge === 'both' && stc ? 0 : 1};   /* ${g.edge === 'both' && stc ? 'STC：IT=0 时上升沿和下降沿都触发' : '下降沿触发'} */
  EX${n} = 1;
}`);
    isrs.push(`void ZC_INT${n}_ISR(void) ZC_ISR(${n === 0 ? 0 : 2})\n{\n  ZC_INT${n}_OnEdge();\n}`);
    initCalls.push(`ZC_INT${n}_Init();`);
    protos.push(`void ZC_INT${n}_Init(void);`, `void ZC_INT${n}_OnEdge(void);   /* 外部中断回调（中断里执行，要短；在你的代码里实现它） */`);
    if (g.edge === 'rising' || (g.edge === 'both' && !stc)) warnings.push(`INT${n}：标准 8051 只支持下降沿 / 低电平触发，已按下降沿生成`);
  }
  // 1.30.0：PCA PWM（STC12C5A60S2、STC15）。8 位 PWM，所有通道共用一个频率：f = fosc / 分频 / 256
  const pwms = per.filter((p) => p.type === 'pwm');
  if (pwms.length && (key === 'STC12' || key === 'STC15')) {
    const PCA = key === 'STC12' ? { CCP0: 'P1.3', CCP1: 'P1.4' } : { CCP0: 'P1.1', CCP1: 'P1.0', CCP2: 'P3.7' };
    const norm = (q) => String(q).toUpperCase().replace(/^P(\d)[._]?(\d)$/, 'P$1.$2');
    const want = pwms[0].freq_hz || 2000;
    if (pwms.some((p) => (p.freq_hz || want) !== want)) warnings.push(`PCA 的 ${pwms.length} 路 PWM 共用一个频率，已统一按 ${want} Hz 生成`);
    const DIV = [[12, 0], [2, 1], [1, 4], [4, 5], [6, 6], [8, 7]];
    const best = DIV.map(([div, cps]) => ({ div, cps, f: d.fosc_hz / div / 256 })).sort((a, b) => Math.abs(a.f - want) - Math.abs(b.f - want) || a.div - b.div)[0];
    const errPct = +((best.f - want) / want * 100).toFixed(1);
    if (Math.abs(errPct) > 10) warnings.push(`PCA PWM 只能是 fosc / (1、2、4、6、8、12) / 256：${d.fosc_hz / 1e6} MHz 晶振下最接近 ${want} Hz 的是 ${+best.f.toFixed(1)} Hz（偏差 ${errPct}%）。要别的频率需要用定时器 0 溢出做 PCA 时钟，这一版没有生成`);
    sfr.push('ZC_SFR(CCON, 0xD8);   /* PCA 控制：CR（bit6）启动计数 */', 'ZC_SFR(CMOD, 0xD9);   /* PCA 时钟源 */', 'ZC_SFR(CL, 0xE9);', 'ZC_SFR(CH, 0xF9);');
    const chans = [];
    for (const p of pwms) {
      const ch = Object.entries(PCA).find(([, pin]) => pin === norm(p.pin));
      if (!ch) continue;
      const n = +ch[0][3];
      chans.push({ n, pin: ch[1], duty: Math.max(0, Math.min(1000, p.duty_permille || 0)) });
    }
    chans.sort((a, b) => a.n - b.n);
    for (const c of chans) sfr.push(`ZC_SFR(CCAPM${c.n}, ${'0x' + (0xDA + c.n).toString(16).toUpperCase()});`, `ZC_SFR(CCAP${c.n}L, ${'0x' + (0xEA + c.n).toString(16).toUpperCase()});`, `ZC_SFR(CCAP${c.n}H, ${'0x' + (0xFA + c.n).toString(16).toUpperCase()});`, `ZC_SFR(PCA_PWM${c.n}, ${'0x' + (0xF2 + c.n).toString(16).toUpperCase()});`);
    const high = (permille) => Math.round(permille * 256 / 1000);   // 高电平占几级（0~256）
    const cap = (permille) => (high(permille) >= 256 || high(permille) === 0 ? 0 : 256 - high(permille));
    const isZero = (permille) => high(permille) === 0;
    body.push(`/* PCA PWM：${chans.map((c) => `CCP${c.n}=${c.pin}`).join('、')}；时钟 fosc / ${best.div}，频率 ${d.fosc_hz / 1e6} MHz / ${best.div} / 256 = ${+best.f.toFixed(1)} Hz，8 位（256 级）
 * 输出规则：CL < CCAPnL 时输出低，否则输出高，所以高电平占空比 = (256 - CCAPnL) / 256；0% 用 EPCnL = 1 实现 */
void ZC_PWM_Init(void)
{
  CCON = 0x00;          /* 停止 PCA、清标志 */
  CL = 0; CH = 0;
  CMOD = ${'0x' + (best.cps << 1).toString(16).toUpperCase().padStart(2, '0')};          /* CPS = ${best.cps.toString(2).padStart(3, '0')}：PCA 时钟 = fosc / ${best.div}，不开计数溢出中断 */
${chans.map((c) => `  PCA_PWM${c.n} = ${isZero(c.duty) ? '0x03' : '0x00'};   /* 8 位 PWM${isZero(c.duty) ? '；EPCnH / EPCnL = 1：0% 占空比' : ''} */
  CCAP${c.n}L = ${cap(c.duty)}u; CCAP${c.n}H = ${cap(c.duty)}u;   /* 初始占空比 ${c.duty / 10}%（8 位分辨率，实际 ${+(Math.min(256, high(c.duty)) / 256 * 100).toFixed(2)}%） */
  CCAPM${c.n} = 0x42;   /* ECOM${c.n} = 1、PWM${c.n} = 1：${c.pin} 输出 PWM */`).join('\n')}
  CCON |= 0x40;         /* CR = 1：启动 PCA 计数 */
}

/* 设置占空比：channel 是 CCP 编号（${chans.map((c) => c.n).join(' / ')}），permille 是千分比 0~1000 */
void ZC_PWM_SetDuty(unsigned char channel, unsigned int permille)
{
  unsigned int hi;
  unsigned char v = 0;
  unsigned char zero = 0;
  if (permille > 1000u) permille = 1000u;
  hi = (unsigned int)(((unsigned long)permille * 256ul + 500ul) / 1000ul);   /* 高电平占几级：0~256 */
  if (hi == 0u) zero = 1;
  else if (hi < 256u) v = (unsigned char)(256u - hi);
  switch (channel) {
${chans.map((c) => `  case ${c.n}: PCA_PWM${c.n} = zero ? 0x03 : 0x00; CCAP${c.n}H = v; CCAP${c.n}L = v; break;`).join('\n')}
  default: break;
  }
}`);
    initCalls.push('ZC_PWM_Init();');
    protos.push('void ZC_PWM_Init(void);', `void ZC_PWM_SetDuty(unsigned char channel, unsigned int permille);   /* channel：${chans.map((c) => `${c.n}=${c.pin}`).join('、')}；permille：0~1000 */`);
    if (key === 'STC15') notes.push('STC15 的 PCA 引脚按默认位置（P_SW1 的 CCP_S = 00：CCP0=P1.1、CCP1=P1.0、CCP2=P3.7）生成；PWM 引脚要设成推挽或准双向（PxM0 / PxM1），高阻时没有输出');
    notes.push(`PCA 的 PWM 频率是 ${+best.f.toFixed(1)} Hz（fosc / ${best.div} / 256），所有 PCA 通道共用`);
  } else if (pwms.length && key === 'STC8') warnings.push('STC8H 的高级 PWM（PWMA / PWMB）这一版还没有生成器，只做了资源检查');
  for (const p of per.filter((x) => ['adc', 'i2c', 'spi'].includes(x.type))) warnings.push(`51 的 ${p.type.toUpperCase()} 这一版只做资源检查，没有代码生成器`);

  const files = {};
  files['zc_board.h'] = `${hdr('zc_board.h', params)}#ifndef ZC_BOARD_H
#define ZC_BOARD_H

${protos.join('\n')}
void ZC_Board_Init(void);   /* 按资源计划初始化，最后打开总中断 */

#ifdef __SDCC
/* SDCC 要在 main 所在的文件里看到中断函数的原型才会生成中断向量 */
${isrs.map((x) => x.split('\n')[0].replace(/ZC_ISR\((\d+)\)/, '__interrupt($1)') + ';').join('\n')}
#endif

#endif
`;
  files['zc_board.c'] = `${hdr('zc_board.c', params)}${COMPAT}
#include "zc_board.h"

${sfr.join('\n')}
${hasUart1 ? '\nvolatile unsigned char zc_uart1_buf[ZC_UART1_BUF];\nvolatile unsigned char zc_uart1_head = 0;\n' : ''}${hasUart2 ? '\nvolatile unsigned char zc_uart2_last = 0;\nvolatile unsigned char zc_uart2_got = 0;\n' : ''}
${body.join('\n\n')}

void ZC_Board_Init(void)
{
${initCalls.map((c) => '  ' + c).join('\n')}
  EA = 1;
}

/* ---------- 中断函数 ---------- */
${isrs.join('\n\n')}
`;
  if (key === 'STC8') notes.push('STC8 的引脚上电默认是高阻输入（P1M0 / P1M1 等为 准双向 以外的模式时），用到的引脚要按数据手册设成准双向或推挽');
  if (key === 'STC15') notes.push('STC15W 系列部分引脚上电默认是高阻，用到的引脚按数据手册设置 PxM0 / PxM1');
  notes.push('用 SDCC 时，main.c 必须 #include "zc_board.h"：头文件里有中断函数的原型，SDCC 要在 main 所在的文件里看到它们才会生成中断向量');
  const out = {};
  for (const k of Object.keys(files).sort()) out[`zc_gen/${k}`] = files[k];
  return {
    ok: true, files: out, resource: res, notes, warnings, sha: crypto.createHash('sha256').update(JSON.stringify(out)).digest('hex').slice(0, 16),
    board_init: 'ZC_Board_Init();',
    usage: `main.c 里 #include "zc_board.h"，开头调用 ZC_Board_Init()；${protos.filter((x) => /OnTick|OnEdge/.test(x)).length ? '并实现 ' + protos.filter((x) => /OnTick|OnEdge/.test(x)).map((x) => x.match(/void (\w+)/)[1]).join('、') + '。' : ''}晶振要和资源计划一致（${d.fosc_hz / 1e6} MHz）。`,
  };
}

module.exports = { generate };
