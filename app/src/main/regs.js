'use strict';
/**
 * STM32F10x 关键寄存器定义（依据 RM0008 参考手册与 Cortex-M3 架构手册，选取诊断最常用的寄存器）
 * 以及快照解读规则（总指令 6.3 / 6.4 / 6.6）。
 * 只做只读解读：每条结论都附带寄存器原始值作为证据。
 */

// 1.6 及以前的默认读取集合（中容量 + GPIOA–E）；没有主控型号时仍按这个读取
const GPIO_BASE = { A: 0x40010800, B: 0x40010c00, C: 0x40011000, D: 0x40011400, E: 0x40011800 };
const USART_BASE = { USART1: 0x40013800, USART2: 0x40004400, USART3: 0x40004800 };
const I2C_BASE = { I2C1: 0x40005400, I2C2: 0x40005800 };
const TIM_BASE = { TIM1: 0x40012c00, TIM2: 0x40000000, TIM3: 0x40000400, TIM4: 0x40000800 };
// 1.7.0 按芯片适配（任务书 014）：大容量才有的外设
const GPIO_ALL = { ...GPIO_BASE, F: 0x40011c00, G: 0x40012000 };
const USART_ALL = { ...USART_BASE, UART4: 0x40004c00, UART5: 0x40005000 };
const TIM_ALL = { ...TIM_BASE, TIM5: 0x40000c00, TIM8: 0x40013400 };

/**
 * 芯片适配声明（任务书 014）：这个型号上哪些外设存在、快照读哪些块、跳过哪些块以及原因。
 * 依据：RM0008 外设地址表 + STM32F101/103 数据手册的"器件功能和外设数量"表；按密度和封装推断，未用 SVD 逐项核对，未在真机验证。
 * 不存在的外设不读取：读空地址在部分芯片上会返回 0，被误当成"外设没开"。
 */
const PKG_PORTS = { T: 'ABCD', C: 'ABCD', R: 'ABCD', V: 'ABCDE', Z: 'ABCDEFG' };
function adaptation(mcu) {
  const chip = require('./gccbuild').chipInfo(mcu);
  if (!chip) return { supported: false, mcu: String(mcu || ''), reason: mcu ? '不是 STM32F1，寄存器快照未适配这个芯片' : '没有主控型号，按 STM32F103 中容量默认集合读取', basis: '', verified: 'none' };
  const pkg = (String(mcu).toUpperCase().match(/F10[0-7]([TCRVZ])/) || [])[1] || 'C';
  const d = chip.density.replace('_VL', '');
  const big = d === 'HD' || d === 'XL';
  const usart = ['USART1', 'USART2', ...(d === 'LD' ? [] : ['USART3']), ...(big || d === 'CL' ? ['UART4', 'UART5'] : [])];
  const i2c = ['I2C1', ...(d === 'LD' ? [] : ['I2C2'])];
  const hasTim1 = !['F101', 'F102'].includes(chip.line);   // F101 / F102 没有高级定时器 TIM1
  const tim = [...(hasTim1 ? ['TIM1'] : []), 'TIM2', 'TIM3', ...(d === 'LD' ? [] : ['TIM4']), ...(big || d === 'CL' ? ['TIM5'] : []), ...(big && chip.line === 'F103' ? ['TIM8'] : [])];
  let ports = PKG_PORTS[pkg] || 'ABCD';
  if (pkg === 'Z' && !big) ports = 'ABCDE';
  const all = { gpio: Object.keys(GPIO_ALL), usart: Object.keys(USART_ALL), i2c: Object.keys(I2C_BASE), tim: Object.keys(TIM_ALL) };
  const skipped = [
    ...all.gpio.filter((p) => !ports.includes(p)).map((p) => ({ block: 'GPIO' + p, reason: `${pkg === 'T' ? '36' : pkg === 'C' ? '48' : pkg === 'R' ? '64' : pkg === 'V' ? '100' : '144'} 脚封装没有 GPIO${p}` })),
    ...all.usart.filter((n) => !usart.includes(n)).map((n) => ({ block: n, reason: `${chip.density} 型号没有 ${n}` })),
    ...all.i2c.filter((n) => !i2c.includes(n)).map((n) => ({ block: n, reason: `${chip.density} 型号没有 ${n}` })),
    ...all.tim.filter((n) => !tim.includes(n)).map((n) => ({ block: n, reason: `${chip.density} 型号没有 ${n}` })),
  ];
  return {
    supported: true, mcu: String(mcu), chip: chip.name, density: chip.density, package: pkg,
    gpio: ports.split(''), usart, i2c, tim, skipped,
    expect_dev_id: { LD: 0x412, MD: 0x410, HD: 0x414, XL: 0x430, CL: 0x418, LD_VL: 0x420, MD_VL: 0x420, HD_VL: 0x428 }[chip.density],
    basis: 'RM0008 外设地址表 + STM32F10x 数据手册外设数量表（按密度 / 封装推断，未用 SVD 核对）',
    verified: 'simulated',
  };
}

/**
 * 读取白名单（RM0008 / Cortex-M3 架构手册；未用 SVD 逐项核对）。
 * 只读"读取没有副作用"的寄存器。以下寄存器刻意不读：
 */
const NOT_READ = [
  { name: 'SysTick CTRL', reason: '读取会清除 COUNTFLAG，可能干扰固件里轮询该标志的延时函数（改为只读 LOAD / VAL）' },
  { name: 'USART DR', reason: '读取会清除接收标志 RXNE，导致固件丢数据' },
  { name: 'USART SR', reason: '读 SR 之后固件再读 DR 会清除 ORE / IDLE / FE 等错误标志，属于读序列清除' },
  { name: 'I2C DR / SR1 / SR2', reason: '先读 SR1 再读 SR2 会清除 ADDR 标志；读 DR 会清除 RXNE，可能打断正在进行的 I2C 通信' },
  { name: 'TIMx EGR', reason: '只写寄存器，读出恒为 0，没有意义' },
];

/** 一次快照要读取的地址块：[名称, 起始地址, 32 位字数]。传入主控型号时按芯片适配（不存在的外设不读） */
function plan(mcu) {
  const ad = mcu ? adaptation(mcu) : { supported: false };
  const pick = (all, def, list) => (ad.supported ? Object.fromEntries(Object.entries(all).filter(([k]) => list.includes(k))) : def);
  const gpio = pick(GPIO_ALL, GPIO_BASE, ad.gpio || []);
  const usart = pick(USART_ALL, USART_BASE, ad.usart || []);
  const i2c = pick(I2C_BASE, I2C_BASE, ad.i2c || []);
  const tim = pick(TIM_ALL, TIM_BASE, ad.tim || []);
  const blocks = [
    ['DBGMCU_IDCODE', 0xe0042000, 1],
    ['RCC', 0x40021000, 8],           // CR CFGR CIR APB2RSTR APB1RSTR AHBENR APB2ENR APB1ENR
    ['SCB_FAULT', 0xe000ed28, 5],     // CFSR HFSR DFSR MMFAR BFAR
    ['SYSTICK', 0xe000e014, 2],       // LOAD VAL（不读 CTRL）
    ['AFIO_MAPR', 0x40010004, 1],
  ];
  for (const [p, b] of Object.entries(gpio)) blocks.push(['GPIO' + p, b, 4]); // CRL CRH IDR ODR
  for (const [n, b] of Object.entries(usart)) blocks.push([n, b + 0x08, 4]);   // BRR CR1 CR2 CR3（不读 SR / DR）
  for (const [n, b] of Object.entries(i2c)) blocks.push([n, b, 4], [n + '_T', b + 0x1c, 2]); // CR1 CR2 OAR1 OAR2；CCR TRISE
  for (const [n, b] of Object.entries(tim)) blocks.push([n, b, 5], [n + '_C', b + 0x18, 12]); // CR1 CR2 SMCR DIER SR；CCMR1 CCMR2 CCER CNT PSC ARR RCR CCR1-4 BDTR
  return blocks;
}

const bit = (v, n) => (v >>> n) & 1;
const bits = (v, hi, lo) => (v >>> lo) & ((1 << (hi - lo + 1)) - 1);
const h8 = (v) => '0x' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0');

const DEV_ID = { 0x412: '低容量 STM32F10x（16–32 KB Flash，如 F103C6）', 0x410: '中容量 STM32F10x（64–128 KB Flash，如 F103C8/CB）', 0x414: '大容量 STM32F10x（256–512 KB，如 F103RC/ZE）', 0x430: 'XL 容量 STM32F10x', 0x418: '互联型 STM32F105/107', 0x420: '超值型 STM32F100' };

function gpioPinMode(crl, crh, odr, pin) {
  const reg = pin < 8 ? crl : crh;
  const sh = (pin % 8) * 4;
  const mode = bits(reg, sh + 1, sh);
  const cnf = bits(reg, sh + 3, sh + 2);
  if (mode === 0) {
    return ['模拟输入', '浮空输入', bit(odr, pin) ? '上拉输入' : '下拉输入', '保留'][cnf];
  }
  const spd = { 1: '10MHz', 2: '2MHz', 3: '50MHz' }[mode];
  return ['推挽输出', '开漏输出', '复用推挽输出', '复用开漏输出'][cnf] + ' ' + spd;
}

function clockTree(rcc, hseHz = 8000000) {
  const [cr, cfgr] = rcc;
  const sws = bits(cfgr, 3, 2);
  let sys;
  let src;
  if (sws === 0) { sys = 8000000; src = 'HSI 内部 8MHz'; }
  else if (sws === 1) { sys = hseHz; src = `HSE 外部晶振（按 ${hseHz / 1e6}MHz 计算）`; }
  else {
    const mulRaw = bits(cfgr, 21, 18);
    const mul = mulRaw >= 15 ? 16 : mulRaw + 2;
    const pllsrc = bit(cfgr, 16);
    const inHz = pllsrc ? (bit(cfgr, 17) ? hseHz / 2 : hseHz) : 4000000;
    sys = inHz * mul;
    src = `PLL（${pllsrc ? 'HSE' + (bit(cfgr, 17) ? '/2' : '') : 'HSI/2'} × ${mul}）`;
  }
  const hpre = bits(cfgr, 7, 4);
  const ahbDiv = hpre < 8 ? 1 : [2, 4, 8, 16, 64, 128, 256, 512][hpre - 8];
  const apbDiv = (x) => (x < 4 ? 1 : [2, 4, 8, 16][x - 4]);
  const hclk = sys / ahbDiv;
  const pclk1 = hclk / apbDiv(bits(cfgr, 10, 8));
  const pclk2 = hclk / apbDiv(bits(cfgr, 13, 11));
  return { sys, src, hclk, pclk1, pclk2, hseOn: !!bit(cr, 16), hseReady: !!bit(cr, 17), pllOn: !!bit(cr, 24), pllReady: !!bit(cr, 25), sws };
}

const APB2 = { 0: 'AFIO', 2: 'GPIOA', 3: 'GPIOB', 4: 'GPIOC', 5: 'GPIOD', 6: 'GPIOE', 7: 'GPIOF', 8: 'GPIOG', 9: 'ADC1', 10: 'ADC2', 11: 'TIM1', 12: 'SPI1', 13: 'TIM8', 14: 'USART1', 15: 'ADC3' };
const APB1 = { 0: 'TIM2', 1: 'TIM3', 2: 'TIM4', 3: 'TIM5', 11: 'WWDG', 14: 'SPI2', 17: 'USART2', 18: 'USART3', 19: 'UART4', 20: 'UART5', 21: 'I2C1', 22: 'I2C2', 25: 'CAN1', 28: 'PWR' };
const AHB = { 0: 'DMA1', 1: 'DMA2' };

function enabledClocks(ahbenr, apb2enr, apb1enr) {
  const out = [];
  for (const [b, n] of Object.entries(AHB)) if (bit(ahbenr, +b)) out.push(n);
  for (const [b, n] of Object.entries(APB2)) if (bit(apb2enr, +b)) out.push(n);
  for (const [b, n] of Object.entries(APB1)) if (bit(apb1enr, +b)) out.push(n);
  return out;
}

/**
 * 定时器 / PWM 解读（RM0008 第 14、15 章）。
 * 注意：由寄存器推算出的 PWM 频率和占空比只是"配置值"，不是示波器测到的实际波形。
 */
function decodeTimer(name, a, c, clk) {
  const [cr1, , smcr, dier, sr] = a;
  const [ccmr1, ccmr2, ccer, cnt, psc, arr, , ccr1, ccr2, ccr3, ccr4, bdtr] = c;
  const advanced = name === 'TIM1' || name === 'TIM8';
  const apb = advanced ? 'pclk2' : 'pclk1';
  const pclk = clk ? clk[apb] : null;
  const apbDivIs1 = clk ? (advanced ? clk.pclk2 === clk.hclk : clk.pclk1 === clk.hclk) : null;
  const timClk = pclk == null ? null : (apbDivIs1 ? pclk : pclk * 2);
  const cms = bits(cr1, 6, 5);
  const counting = cms ? `中心对齐模式 ${cms}` : bit(cr1, 4) ? '向下计数' : '向上计数';
  const periodTicks = (psc + 1) * (arr + 1) * (cms ? 2 : 1);
  const freq = timClk && arr ? timClk / periodTicks : null;
  const chans = [];
  const ccmr = [ccmr1, ccmr2];
  const ccrs = [ccr1, ccr2, ccr3, ccr4];
  for (let ch = 1; ch <= 4; ch++) {
    const en = !!bit(ccer, (ch - 1) * 4);
    const reg = ccmr[ch > 2 ? 1 : 0];
    const sh = ((ch - 1) % 2) * 8;
    const ccs = bits(reg, sh + 1, sh);
    const ocm = bits(reg, sh + 6, sh + 4);
    const pol = bit(ccer, (ch - 1) * 4 + 1);
    const modeName = ccs ? '输入捕获' : ({ 0: '冻结', 1: '匹配时置有效', 2: '匹配时置无效', 3: '匹配时翻转', 4: '强制无效', 5: '强制有效', 6: 'PWM 模式 1', 7: 'PWM 模式 2' })[ocm];
    let duty = null;
    if (!ccs && (ocm === 6 || ocm === 7) && arr) {
      const d1 = Math.min(ccrs[ch - 1], arr + 1) / (arr + 1);
      duty = +(100 * (ocm === 6 ? d1 : 1 - d1)).toFixed(1);
      if (pol) duty = +(100 - duty).toFixed(1); // 低电平有效时，"高电平占空比"取反
    }
    chans.push({ ch, enabled: en, mode: modeName, ccr: ccrs[ch - 1], polarity: pol ? '低电平有效' : '高电平有效', duty_high_pct: en ? duty : null });
  }
  return {
    name, running: !!bit(cr1, 0), counting, slave_mode: bits(smcr, 2, 0), irq_update: !!bit(dier, 0), uif: !!bit(sr, 0),
    psc, arr, cnt, timer_clock_hz: timClk, pwm_freq_hz: freq ? +freq.toFixed(3) : null,
    main_output: advanced ? !!bit(bdtr, 15) : null, channels: chans,
    note: '频率和占空比由寄存器配置推算，不是实际测量的波形' + (timClk == null ? '；没有读到 RCC，无法换算定时器时钟' : apbDivIs1 ? '' : `；APB 分频不为 1，定时器时钟 = PCLK × 2`),
  };
}

function decodeFault(cfsr, hfsr, mmfar, bfar) {
  const f = [];
  const B = (n, txt) => { if (bit(cfsr, n)) f.push(txt); };
  B(0, 'IACCVIOL：取指令访问了不允许的地址（函数指针错误）');
  B(1, 'DACCVIOL：数据访问违规');
  B(3, 'MUNSTKERR：中断返回出栈出错');
  B(4, 'MSTKERR：进入中断压栈出错（栈溢出很常见）');
  B(8, 'IBUSERR：取指令总线错误（跳到了无效地址，常见于函数指针 / 栈被破坏）');
  B(9, `PRECISERR：精确的数据总线错误${bit(cfsr, 15) ? `，出错地址 BFAR = ${h8(bfar)}` : ''}（访问了不存在的地址或没开时钟的外设）`);
  B(10, 'IMPRECISERR：不精确的数据总线错误（通常是写了非法地址，出错位置在 PC 附近之前）');
  B(11, 'UNSTKERR：中断返回出栈总线错误');
  B(12, 'STKERR：压栈总线错误（栈指针跑出 RAM，多为栈溢出）');
  B(16, 'UNDEFINSTR：执行了未定义指令（代码被破坏或跳到数据区）');
  B(17, 'INVSTATE：无效状态（函数指针最低位不是 1 / 跳到 ARM 状态）');
  B(18, 'INVPC：中断返回地址无效');
  B(19, 'NOCP：使用了不存在的协处理器（F103 没有 FPU，却用了硬件浮点编译选项）');
  B(24, 'UNALIGNED：非对齐访问（开启了对齐检查）');
  B(25, 'DIVBYZERO：除以 0（开启了除零检查）');
  if (bit(cfsr, 7)) f.push(`MMFAR 有效：出错地址 ${h8(mmfar)}`);
  if (bit(hfsr, 30)) f.push('FORCED：以上可配置错误升级成了 HardFault');
  if (bit(hfsr, 1)) f.push('VECTTBL：读取中断向量表出错');
  return f;
}

/**
 * 解读快照。vals: { name: [word, ...] }；project: { mcu, wiring, hseHz }；expect: { baud }
 * 返回 findings（结论 + 证据）与结构化数据。
 */
function interpret(vals, project = {}, expect = {}) {
  const findings = [];
  const add = (level, title, detail, evidence) => findings.push({ level, title, detail, evidence });
  const data = {};
  // 芯片身份
  if (vals.DBGMCU_IDCODE) {
    const id = vals.DBGMCU_IDCODE[0];
    const dev = id & 0xfff;
    data.idcode = { raw: h8(id), dev_id: '0x' + dev.toString(16), rev: '0x' + (id >>> 16).toString(16), name: DEV_ID[dev] || '未知（可能不是 STM32F1，或是 GD32 等兼容芯片）' };
    if (id === 0) add('warning', '读不到芯片 ID', 'DBGMCU_IDCODE 读出 0，部分兼容芯片（如 GD32）或低功耗模式下会这样。后面的数据可能也不可信。', `IDCODE=${h8(id)}`);
    const want = project.mcu ? (/(C8|CB|R8|RB|V8|VB|T8|TB)/i.test(project.mcu) ? 0x410 : /(C6|C4|R6|R4|T6|T4)/i.test(project.mcu) ? 0x412 : /(RC|RD|RE|VC|VE|ZC|ZE)/i.test(project.mcu) ? 0x414 : null) : null;
    if (want && dev && dev !== want && DEV_ID[dev]) add('warning', '芯片容量和项目档案不一致', `读到的是 ${DEV_ID[dev]}，项目档案写的是 ${project.mcu}。如果选错了 Keil 型号或启动文件，部分外设和中断会对不上。`, `DEV_ID=0x${dev.toString(16)}`);
  }
  // 时钟
  let clk = null;
  if (vals.RCC) {
    const r = vals.RCC;
    clk = clockTree(r, project.hseHz || 8000000);
    data.clock = { ...clk, raw: { CR: h8(r[0]), CFGR: h8(r[1]) } };
    data.enabled = enabledClocks(r[5], r[6], r[7]);
    const mhz = (x) => +(x / 1e6).toFixed(2) + 'MHz';
    if (clk.sws === 0) add('warning', '系统时钟还在用内部 HSI 8MHz', '程序可能没有调用 SystemInit / SystemClock_Config，或外部晶振起振失败后回退到了 HSI。此时实际主频只有 8MHz，延时和波特率都会不对。', `RCC_CFGR=${h8(r[1])}，SWS=0`);
    else if (clk.sws === 2 && clk.sys > 72e6) add('error', `主频 ${mhz(clk.sys)} 超过了 STM32F103 的 72MHz 上限`, '超频会导致程序不稳定、Flash 读取出错。检查 PLL 倍频设置。', `RCC_CFGR=${h8(r[1])}`);
    else add('info', `系统时钟 ${mhz(clk.sys)}（${clk.src}）`, `AHB ${mhz(clk.hclk)}，APB1 ${mhz(clk.pclk1)}，APB2 ${mhz(clk.pclk2)}${clk.pclk1 > 36e6 ? '。注意：APB1 超过了 36MHz 上限！' : ''}`, `RCC_CR=${h8(r[0])} CFGR=${h8(r[1])}`);
    if (clk.hseOn && !clk.hseReady) add('error', '外部晶振（HSE）打开了但没有起振', '检查晶振是否焊好、负载电容，或者板子上根本没有外部晶振（需要改用 HSI）。', `RCC_CR=${h8(r[0])}`);
    if (clk.sws === 1 || (clk.sws === 2 && bit(r[1], 16))) add('info', '时钟计算按外部晶振 8MHz 假设', '如果你的板子晶振不是 8MHz，上面的主频和下面的波特率换算都要按实际晶振修正。', '');
  }
  // GPIO（结合接线表）
  data.gpio = [];
  for (const w of project.wiring || []) {
    const m = String(w.mcu_pin || '').toUpperCase().match(/^P([A-G])(\d{1,2})$/);
    if (!m || !vals['GPIO' + m[1]]) continue;
    const [crl, crh, idr, odr] = vals['GPIO' + m[1]];
    const pin = +m[2];
    const mode = gpioPinMode(crl, crh, odr, pin);
    const clkOn = data.enabled ? data.enabled.includes('GPIO' + m[1]) : null;
    const row = { pin: 'P' + m[1] + pin, device: `${w.device || ''}${w.device_pin ? '.' + w.device_pin : ''}`, mode, level: bit(idr, pin), clock: clkOn };
    data.gpio.push(row);
    const dp = String(w.device_pin || '').toUpperCase();
    if (clkOn === false) add('error', `${row.pin} 所在的 GPIO${m[1]} 时钟没有打开`, `接的是 ${row.device}。时钟没开时引脚配置写不进去，引脚保持复位状态（浮空输入）。`, `RCC_APB2ENR=${h8(vals.RCC[6])}`);
    else if (/^(RX|RXD)$/.test(dp) && !/复用推挽/.test(mode)) add('warning', `${row.pin} 接的是 ${row.device}（单片机发送脚），但配置成了"${mode}"`, '单片机的 TX 应该配置成复用推挽输出（GPIO_Mode_AF_PP），否则串口发不出数据。', `GPIO${m[1]}_${pin < 8 ? 'CRL' : 'CRH'}=${h8(pin < 8 ? crl : crh)}`);
    else if (/^(SCL|SDA)$/.test(dp) && !/开漏/.test(mode) && !/输入/.test(mode)) add('warning', `${row.pin} 接 ${row.device}，但配置成了"${mode}"`, 'I2C 引脚应为开漏输出（硬件 I2C 用复用开漏，软件模拟 I2C 用开漏输出）并接上拉电阻。推挽输出可能导致总线冲突。', `GPIO${m[1]}=${h8(pin < 8 ? crl : crh)}`);
    else if (/^(DIN|IN|SIG|LED|VCC_IN|EN)$/.test(dp) && /输入/.test(mode)) add('info', `${row.pin} 接 ${row.device}，当前是"${mode}"`, '如果这个引脚是用来驱动外设的，应该配置成输出；如果程序还没运行到初始化，可以先忽略。', '');
  }
  // 串口
  data.usart = [];
  for (const n of Object.keys(USART_ALL)) {
    const v = vals[n];
    if (!v) continue;
    const [brr, cr1] = v;
    const on = data.enabled ? data.enabled.includes(n) : null;
    const pclk = clk ? (n === 'USART1' ? clk.pclk2 : clk.pclk1) : null;
    const baud = brr && pclk ? Math.round(pclk / brr) : null;
    const row = { name: n, clock: on, enabled: !!bit(cr1, 13), tx: !!bit(cr1, 3), rx: !!bit(cr1, 2), rxne_irq: !!bit(cr1, 5), brr: h8(brr), baud, note: '状态寄存器 SR 未读取（避免清除错误标志），无法判断是否发生过溢出' };
    data.usart.push(row);
    if (!on || !row.enabled) continue;
    if (expect.baud && baud && Math.abs(baud - expect.baud) / expect.baud > 0.03) add('error', `${n} 按寄存器推算的波特率约 ${baud}，和期望的 ${expect.baud} 相差 ${Math.round(100 * Math.abs(baud - expect.baud) / expect.baud)}%`, '超过 3% 就会乱码。原因通常是：系统时钟没按预期配置（HSI/HSE 不对）、晶振频率和 HSE_VALUE 不一致、或者初始化时写错了波特率。注意：这是由 BRR 和时钟寄存器推算的配置值，不是实际测量的波特率；晶振实际频率与假设不同时也会有偏差。', `BRR=${row.brr}，PCLK=${pclk}`);
    else if (baud) add('info', `${n} 已启用，按寄存器推算的波特率约 ${baud}`, `发送 ${row.tx ? '开' : '关'}，接收 ${row.rx ? '开' : '关'}${row.rxne_irq ? '，接收中断已开' : ''}。这是配置值，不是实际测量值。`, `BRR=${row.brr} CR1=${h8(cr1)}`);
  }
  // I2C：只读配置寄存器（SR1 / SR2 不读，见 NOT_READ）
  data.i2c = [];
  for (const n of Object.keys(I2C_BASE)) {
    const v = vals[n];
    if (!v || !(data.enabled || []).includes(n)) continue;
    const t = vals[n + '_T'] || [];
    const freqMhz = bits(v[1], 5, 0);
    const ccr = t[0] != null ? bits(t[0], 11, 0) : null;
    const fast = t[0] != null ? !!bit(t[0], 15) : null;
    const scl = ccr && clk ? (fast ? clk.pclk1 / (3 * ccr) : clk.pclk1 / (2 * ccr)) : null;
    data.i2c.push({ name: n, enabled: !!bit(v[0], 0), freq_field_mhz: freqMhz, scl_hz: scl ? Math.round(scl) : null, mode: fast == null ? '未知' : fast ? '快速模式' : '标准模式', note: '总线忙（BUSY）标志在 SR2 中，为避免清除 ADDR 标志没有读取' });
    if (clk && freqMhz && Math.abs(freqMhz * 1e6 - clk.pclk1) > 1e6) add('warning', `${n} 的 FREQ 字段（${freqMhz} MHz）和实际 APB1 时钟（${+(clk.pclk1 / 1e6).toFixed(1)} MHz）不一致`, 'CR2 的 FREQ 必须等于 PCLK1 的 MHz 数，否则 SCL 时序不对。', `I2C_CR2=${h8(v[1])}`);
    if (scl && scl > 400000 * 1.05) add('warning', `${n} 按寄存器推算 SCL 约 ${Math.round(scl / 1000)} kHz，超过 400 kHz`, '超过器件支持的速度会导致通信失败。这是配置值，不是实际测量的时钟。', `I2C_CCR=${h8(t[0])}`);
  }
  // 定时器 / PWM
  data.timers = [];
  for (const n of Object.keys(TIM_ALL)) {
    const a = vals[n], c = vals[n + '_C'];
    if (!a || !c) continue;
    const on = data.enabled ? data.enabled.includes(n) : null;
    if (on === false) continue;
    const t = decodeTimer(n, a, c, clk);
    data.timers.push(t);
    const pwm = t.channels.filter((x) => x.enabled && x.duty_high_pct != null);
    if (pwm.length) add('info', `${n} 输出 PWM：约 ${t.pwm_freq_hz != null ? (t.pwm_freq_hz >= 1000 ? (t.pwm_freq_hz / 1000).toFixed(2) + ' kHz' : t.pwm_freq_hz + ' Hz') : '频率未知'}，${pwm.map((x) => `CH${x.ch} 占空比约 ${x.duty_high_pct}%`).join('，')}`, `${t.counting}，PSC=${t.psc}，ARR=${t.arr}，定时器时钟 ${t.timer_clock_hz ? (t.timer_clock_hz / 1e6) + ' MHz' : '未知'}。${t.note}`, `${n}_PSC=${t.psc} ARR=${t.arr} CCER=${h8(c[2])}`);
    if (t.channels.some((x) => x.enabled) && !t.running) add('warning', `${n} 通道已使能，但计数器没有启动（CEN=0）`, '忘了调用 TIM_Cmd / HAL_TIM_PWM_Start，PWM 不会输出。', `${n}_CR1=${h8(a[0])}`);
    if ((n === 'TIM1' || n === 'TIM8') && pwm.length && t.main_output === false) add('error', `${n} 是高级定时器，主输出 MOE 没有打开，PWM 不会输出到引脚`, `需要调用 TIM_CtrlPWMOutputs(${n}, ENABLE)（标准库）或使用 HAL_TIM_PWM_Start（HAL 会自动打开）。`, `${n}_BDTR=${h8(c[11])}`);
  }
  // 故障
  if (vals.SCB_FAULT) {
    const [cfsr, hfsr, , mmfar, bfar] = vals.SCB_FAULT;
    data.fault = { CFSR: h8(cfsr), HFSR: h8(hfsr), MMFAR: h8(mmfar), BFAR: h8(bfar) };
    const f = decodeFault(cfsr, hfsr, mmfar, bfar);
    data.fault.decoded = f;
    if (cfsr || hfsr) add('error', '发生过硬件错误（HardFault 等）', f.join('；') + '。要找到出错的代码行，需要暂停芯片读取栈里的 PC（这个操作会打断程序运行，需要你在 Keil 调试里做，或单独授权）。', `CFSR=${h8(cfsr)} HFSR=${h8(hfsr)}`);
  }
  if (vals.SYSTICK) data.systick = { load: vals.SYSTICK[0], val: vals.SYSTICK[1], note: 'CTRL 未读取（会清除 COUNTFLAG），无法直接判断是否使能；VAL 非零通常表示在运行' };
  // 每个读取块的状态：已读取 / 读取失败 / 刻意未读取
  data.blocks = plan(project.mcu).map(([name, addr, n]) => ({ name, addr: h8(addr), words: n, status: vals[name] ? 'ok' : 'unreadable' }));
  const ad = adaptation(project.mcu);
  data.adaptation = ad.supported ? { chip: ad.chip, density: ad.density, package: ad.package, skipped: ad.skipped, basis: ad.basis, verified: ad.verified } : { chip: '', note: ad.reason };
  data.not_read = NOT_READ;
  const order = { error: 0, warning: 1, info: 2 };
  findings.sort((a, b) => order[a.level] - order[b.level]);
  return { findings, data };
}

module.exports = { plan, adaptation, interpret, gpioPinMode, clockTree, decodeFault, decodeTimer, enabledClocks, h8, NOT_READ, TIM_BASE };
