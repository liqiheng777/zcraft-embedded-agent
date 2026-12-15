'use strict';
/**
 * 1.28.0：资源检查扩到"每个引脚独立选复用功能（AF0~AF15）"的芯片：STM32F401 / F411 / F407 / F429、STM32G0 全系列。
 *
 * 数据来源：
 *  - 引脚、封装、外设清单、每个引脚可选的复用功能和 AF 号：ST 官方 STM32_open_pin_data（BSD-3-Clause），
 *    由 scripts/gen-stm32-pinaf.py 生成 chipdata/stm32-af.json（文件里保留了 ST 的版权和许可声明）；
 *  - 时钟树、总线上限、Flash 等待周期：RM0368（F401）、RM0383（F411）、RM0090（F407 / F429）、RM0444 / RM0454（G0）；
 *  - F4 的 DMA 请求映射：RM0090 表 42 / 表 43（F401 / F411 见 RM0368 / RM0383 同名表）。这一部分是人工录入的，
 *    只收录常用的串口、SPI、I2C、ADC；表里没有的请求不判断对错，提示按手册核对；
 *  - G0 的 DMA 经过 DMAMUX，任何请求都能接任何通道，所以只检查通道数够不够。
 * 结果格式和 F1 的 resource.check 一样（errors 必须先解决才能生成代码；warnings 是需要知道的取舍）。
 */
const calc = require('../shared/calc');

let DATA = null;
function data() {
  if (!DATA) DATA = require('./chipdata/stm32-af.json');
  return DATA;
}

/* ---------- 系列参数（参考手册 / 数据手册） ---------- */
const LINES = {
  F401: { tree: 'f4', sys: 84, apb1: 42, apb2: 84, vcoMin: 192, nMin: 192, adcMax: 36, src: 'RM0368', def: { hse_hz: 8e6, pll_m: 8, pll_n: 336, pll_p: 4, pll_q: 7, ahb_div: 1, apb1_div: 2, apb2_div: 1 } },
  F411: { tree: 'f4', sys: 100, apb1: 50, apb2: 100, vcoMin: 100, nMin: 50, adcMax: 36, src: 'RM0383', def: { hse_hz: 8e6, pll_m: 8, pll_n: 384, pll_p: 4, pll_q: 8, ahb_div: 1, apb1_div: 2, apb2_div: 1 } },
  F407: { tree: 'f4', sys: 168, apb1: 42, apb2: 84, vcoMin: 100, nMin: 50, adcMax: 36, src: 'RM0090', def: { hse_hz: 8e6, pll_m: 8, pll_n: 336, pll_p: 2, pll_q: 7, ahb_div: 1, apb1_div: 4, apb2_div: 2 } },
  F429: { tree: 'f4', sys: 180, apb1: 45, apb2: 90, vcoMin: 100, nMin: 50, adcMax: 36, src: 'RM0090', def: { hse_hz: 8e6, pll_m: 8, pll_n: 336, pll_p: 2, pll_q: 7, ahb_div: 1, apb1_div: 4, apb2_div: 2 } },
  G0: { tree: 'g0', sys: 64, apb1: 64, apb2: 64, adcMax: 35, src: 'RM0444 / RM0454', def: { src: 'hsi', hse_hz: 8e6, pll_m: 1, pll_n: 8, pll_r: 2, ahb_div: 1, apb_div: 1 } },
};
const lineKey = (line) => (/^STM32F401/.test(line) ? 'F401' : /^STM32F411/.test(line) ? 'F411' : /^STM32F407/.test(line) ? 'F407' : /^STM32F429/.test(line) ? 'F429' : /^STM32G0/.test(line) ? 'G0' : null);
// F4 上挂在 APB2 的外设（其余在 APB1）；G0 只有一条 APB
const F4_APB2 = /^(USART1|USART6|SPI1|SPI4|SPI5|SPI6|TIM1|TIM8|TIM9|TIM10|TIM11|ADC\d)$/;

/* ---------- F4 DMA 请求映射（RM0090 表 42 / 43，人工录入，常用部分） ---------- */
// 请求 → 可选的 [DMA, 数据流, 通道]
const F4_DMA = {
  SPI3_RX: [[1, 0, 0], [1, 2, 0]], SPI3_TX: [[1, 5, 0], [1, 7, 0]], SPI2_RX: [[1, 3, 0]], SPI2_TX: [[1, 4, 0]],
  I2C1_RX: [[1, 0, 1], [1, 5, 1]], I2C1_TX: [[1, 6, 1], [1, 7, 1]], I2C3_RX: [[1, 2, 3]], I2C3_TX: [[1, 4, 3]],
  I2C2_RX: [[1, 2, 7], [1, 3, 7]], I2C2_TX: [[1, 7, 7]],
  USART3_RX: [[1, 1, 4]], USART3_TX: [[1, 3, 4], [1, 4, 7]], UART4_RX: [[1, 2, 4]], UART4_TX: [[1, 4, 4]],
  UART5_RX: [[1, 0, 4]], UART5_TX: [[1, 7, 4]], USART2_RX: [[1, 5, 4]], USART2_TX: [[1, 6, 4]],
  ADC1: [[2, 0, 0], [2, 4, 0]], ADC2: [[2, 2, 1], [2, 3, 1]], ADC3: [[2, 0, 2], [2, 1, 2]],
  SPI1_RX: [[2, 0, 3], [2, 2, 3]], SPI1_TX: [[2, 3, 3], [2, 5, 3]],
  USART1_RX: [[2, 2, 4], [2, 5, 4]], USART1_TX: [[2, 7, 4]], USART6_RX: [[2, 1, 5], [2, 2, 5]], USART6_TX: [[2, 6, 5], [2, 7, 5]],
};

/* ---------- 型号匹配 ---------- */
function refRegex(ref) {
  // STM32F401C(B-C)Ux → ^STM32F401C[BC]U. ；括号里用"-"分隔的是候选字母，不是范围；结尾的 x 是温度 / 包装位
  let s = '';
  for (let i = 0; i < ref.length; i++) {
    const c = ref[i];
    if (c === '(') { const j = ref.indexOf(')', i); s += '[' + ref.slice(i + 1, j).split('-').join('') + ']'; i = j; } else if (c === 'x' && i >= ref.length - 2) s += '[0-9A-Z]?'; else s += c.replace(/[.*+?^${}|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + s);
}
function findMcu(mcu) {
  let s = String(mcu || '').toUpperCase().replace(/\s+/g, '');
  if (!s) return null;
  if (/^(F4|G0)/.test(s)) s = 'STM32' + s;
  if (!/^STM32(F40[17]|F411|F429|G0)/.test(s)) return null;
  const list = data().mcus;
  const hit = list.find((m) => refRegex(m.ref).test(s));
  if (hit) return { m: hit, exact: true };
  // 只写了系列（例如 STM32F401）或封装位不全：取同系列里引脚最多的一个，结果里提示
  const pre = list.filter((m) => m.ref.replace(/\(.*?\)/g, '').startsWith(s.slice(0, Math.max(9, Math.min(s.length, 11)))));
  if (!pre.length) return null;
  pre.sort((a, b) => Object.keys(b.pins).length - Object.keys(a.pins).length);
  return { m: pre[0], exact: false };
}

/* ---------- 时钟 ---------- */
function f4Clock(c, L) {
  const errors = [], warnings = [];
  const vin = c.hse_hz / c.pll_m / 1e6;
  const vco = vin * c.pll_n;
  const sys = vco / c.pll_p;
  if (!(c.pll_m >= 2 && c.pll_m <= 63)) errors.push(`PLLM=${c.pll_m} 超出 2~63`);
  if (vin < 0.95 || vin > 2.1) errors.push(`PLL 输入 ${vin.toFixed(3)} MHz 超出 1~2 MHz（建议 2 MHz，抖动最小）`);
  if (!(c.pll_n >= L.nMin && c.pll_n <= 432)) errors.push(`PLLN=${c.pll_n} 超出 ${L.nMin}~432`);
  if (vco < L.vcoMin || vco > 432) errors.push(`VCO ${vco} MHz 超出 ${L.vcoMin}~432 MHz`);
  if (![2, 4, 6, 8].includes(c.pll_p)) errors.push(`PLLP 只能是 2、4、6、8（给的是 ${c.pll_p}）`);
  if (!(c.pll_q >= 2 && c.pll_q <= 15)) errors.push(`PLLQ=${c.pll_q} 超出 2~15`);
  const hclk = sys / c.ahb_div, pclk1 = hclk / c.apb1_div, pclk2 = hclk / c.apb2_div;
  if (sys > L.sys + 1e-9) errors.push(`系统时钟 ${sys} MHz 超过这个系列的上限 ${L.sys} MHz`);
  if (L === LINES.F429 && sys > 168) warnings.push('F429 跑 168 MHz 以上要打开过驱动模式（HAL_PWREx_EnableOverDrive），而且 USB 的 48 MHz 不能再从主 PLL 的 Q 输出得到');
  if (pclk1 > L.apb1 + 1e-9) errors.push(`APB1 ${pclk1} MHz 超过上限 ${L.apb1} MHz，把 APB1 分频改大`);
  if (pclk2 > L.apb2 + 1e-9) errors.push(`APB2 ${pclk2} MHz 超过上限 ${L.apb2} MHz，把 APB2 分频改大`);
  const usb = vco / c.pll_q;
  const latency = Math.max(0, Math.ceil(hclk / 30) - 1);   // 2.7~3.6 V：每 30 MHz 一个等待周期
  return { errors, warnings, mhz: { sysclk: sys, hclk, pclk1, pclk2, tim_apb1: c.apb1_div === 1 ? pclk1 : pclk1 * 2, tim_apb2: c.apb2_div === 1 ? pclk2 : pclk2 * 2, usb48: usb, vco }, flash_latency: latency };
}
function g0Clock(c, L) {
  const errors = [], warnings = [];
  const src = c.src === 'hse' ? c.hse_hz / 1e6 : 16;
  const vin = src / c.pll_m;
  const vco = vin * c.pll_n;
  const sys = vco / c.pll_r;
  if (!(c.pll_m >= 1 && c.pll_m <= 8)) errors.push(`PLLM=${c.pll_m} 超出 1~8`);
  if (vin < 2.66 || vin > 16) errors.push(`PLL 输入 ${vin.toFixed(2)} MHz 超出 2.66~16 MHz`);
  if (!(c.pll_n >= 8 && c.pll_n <= 86)) errors.push(`PLLN=${c.pll_n} 超出 8~86`);
  if (vco < 64 || vco > 344) errors.push(`VCO ${vco} MHz 超出 64~344 MHz`);
  if (!(c.pll_r >= 2 && c.pll_r <= 8)) errors.push(`PLLR=${c.pll_r} 超出 2~8`);
  if (sys > L.sys + 1e-9) errors.push(`系统时钟 ${sys} MHz 超过 G0 的上限 64 MHz`);
  const hclk = sys / c.ahb_div, pclk = hclk / c.apb_div;
  const latency = hclk <= 24 ? 0 : hclk <= 48 ? 1 : 2;   // 量程 1
  return { errors, warnings, mhz: { sysclk: sys, hclk, pclk1: pclk, pclk2: pclk, tim_apb1: c.apb_div === 1 ? pclk : pclk * 2, tim_apb2: c.apb_div === 1 ? pclk : pclk * 2, vco }, flash_latency: latency };
}

/* ---------- 检查 ---------- */
function check(plan) {
  const found = findMcu(plan && plan.mcu);
  if (!found) return null;   // 不是这里管的芯片
  const mcuInfo = found.m;
  const key = lineKey(mcuInfo.line);
  const L = LINES[key];
  const gpio = data().gpio[mcuInfo.gpio] || {};
  const pinsHere = mcuInfo.pins;
  const ips = new Set(mcuInfo.ips);
  const errors = [], warnings = [], notes = [];
  if (!found.exact) warnings.push({ code: 'CHIP_PARTIAL', msg: `没有写完整型号（${plan.mcu}），按 ${mcuInfo.ref}（${mcuInfo.package}，${Object.keys(pinsHere).length} 个 IO）检查；引脚是否存在要以实际封装为准` });
  const chip = { mcu: mcuInfo.ref, line: key, family: key === 'G0' ? 'STM32G0' : 'STM32F4', package: mcuInfo.package, pins: Object.keys(pinsHere).length, flashKB: Math.max(...mcuInfo.flash), ramKB: mcuInfo.ram, maxMhz: mcuInfo.freq };
  const C = { ...L.def, ...(plan.clock || {}) };
  const clk = L.tree === 'f4' ? f4Clock(C, L) : g0Clock(C, L);
  for (const e of clk.errors) errors.push({ code: 'CLOCK', msg: e });
  for (const w of clk.warnings) warnings.push({ code: 'CLOCK', msg: w });
  const MHZ = clk.mhz;
  const busHz = (inst) => (L.tree === 'f4' && F4_APB2.test(inst) ? MHZ.pclk2 : MHZ.pclk1) * 1e6;
  const timHz = (inst) => (L.tree === 'f4' && F4_APB2.test(inst) ? MHZ.tim_apb2 : MHZ.tim_apb1) * 1e6;
  const used = {};
  const derived = { clock: C, clock_mhz: MHZ, flash_latency: clk.flash_latency, af: {}, uart: {}, i2c: {}, spi: {}, timer: {}, adc: {}, dma: [], irq: [], can: {}, usb: null };
  const P = plan.peripherals || [];
  const grp = plan.nvic_group == null ? (L.tree === 'g0' ? 0 : 4) : plan.nvic_group;
  const hse = L.tree === 'f4' || C.src === 'hse';
  // G0 小封装上两个端口共用一个引脚（数据里写成 PA9 [PA11]）：两个都用就冲突
  const twin = {};
  for (const [p, ex] of Object.entries(mcuInfo.extra || {})) { const m = /\[(P[A-K]\d+)\]/.exec(ex); if (m) twin[p] = m[1]; }

  const pinsWith = (sig) => Object.keys(pinsHere).filter((p) => (pinsHere[p] || []).includes(sig)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const usePin = (pin, why) => {
    if (!pin) return false;
    pin = String(pin).toUpperCase();
    if (!pinsHere[pin]) { errors.push({ code: 'PIN_MISSING', pin, msg: `${chip.mcu}（${chip.package}）上没有 ${pin}（${why}）` }); return false; }
    const ex = (mcuInfo.extra || {})[pin] || '';
    if (pin === 'PA13' || (pin === 'PA14' && !/BOOT0/.test(ex) && L.tree === 'f4') || (pin === 'PA14' && L.tree === 'g0')) errors.push({ code: 'PIN_SWD', pin, msg: `${pin} 是 SWD 下载调试脚${/BOOT0/.test(ex) ? '（也是 BOOT0）' : ''}，用作 ${why} 后就不能再用调试器下载，除非你确定要这样做` });
    if (/NRST/.test(ex)) errors.push({ code: 'PIN_NRST', pin, msg: `${pin} 默认是复位脚 NRST，要在选项字节里改 NRST_MODE 才能当 IO（${why}）；改错了可能没法再复位芯片` });
    if (L.tree === 'f4' && /^(PA15|PB3|PB4)$/.test(pin)) notes.push(`${pin} 上电默认是 JTAG 引脚，按 ${why} 配置后就不能再用 JTAG 调试（SWD 不受影响）`);
    if (pin === 'PB2' && L.tree === 'f4') warnings.push({ code: 'PIN_BOOT1', pin, msg: `PB2 是 BOOT1，用作 ${why} 时注意上电时的电平不要影响启动方式` });
    if (/^PC1[345]$/.test(pin)) warnings.push({ code: 'PIN_WEAK', pin, msg: `${pin} 驱动能力很弱（只能灌 3 mA、速度不超过 2 MHz），适合接 LED，不适合 PWM 和通信（${why}）` });
    if ((pin === 'PC14' || pin === 'PC15') && plan.lse) errors.push({ code: 'PIN_LSE', pin, msg: `${pin} 接了 32.768 kHz 晶振（LSE），不能再用作 ${why}` });
    if (hse && /OSC_IN|OSC_OUT/.test(ex) && !/OSC32/.test(ex)) errors.push({ code: 'PIN_HSE', pin, msg: `${pin} 接外部晶振（HSE），不能再用作 ${why}` });
    if (twin[pin] && used[twin[pin]]) errors.push({ code: 'PIN_TWIN', pin, msg: `这个封装上 ${pin} 和 ${twin[pin]} 是同一个引脚（重映射），已经用作「${used[twin[pin]]}」，不能再用作「${why}」` });
    if (used[pin]) { errors.push({ code: 'PIN_CONFLICT', pin, msg: `${pin} 同时被用作「${used[pin]}」和「${why}」` }); return false; }
    used[pin] = why;
    return true;
  };
  /** 一个复用信号放在某个引脚上：查 AF 号；不行就列出能放的引脚 */
  const useSig = (pin, sig, why) => {
    if (!pin) return null;
    pin = String(pin).toUpperCase();
    const ok = usePin(pin, why || sig);
    if (!pinsHere[pin]) return null;
    const af = (gpio[pin] || {})[sig];
    if (af === undefined) {
      const alt = pinsWith(sig).filter((p) => (gpio[p] || {})[sig] !== undefined);
      errors.push({ code: 'AF_MISMATCH', pin, msg: `${pin} 不能用作 ${sig}。${chip.mcu} 上 ${sig} 可以放在：${alt.length ? alt.map((p) => `${p}（AF${gpio[p][sig]}）`).join('、') : '（这个封装上没有）'}` });
      return null;
    }
    if (ok) derived.af[pin] = { signal: sig, af };
    return af;
  };
  const hasIp = (inst, who) => { if (ips.has(inst)) return true; errors.push({ code: 'PERIPH', msg: `${who}：${chip.mcu} 没有 ${inst}` }); return false; };

  // DMA
  const dmaReq = [];
  const addDma = (req, who) => dmaReq.push({ req, who });
  const addIrq = (name, irq, who) => {
    const preBits = L.tree === 'g0' ? 2 : grp, subBits = L.tree === 'g0' ? 0 : 4 - grp;
    if (!irq) { derived.irq.push({ irq: name, who, pre: null, sub: null }); return; }
    const pre = irq.pre || 0, sub = irq.sub || 0;
    if (pre >= (1 << preBits) || sub >= (1 << subBits)) errors.push({ code: 'NVIC_RANGE', msg: `${who}：${L.tree === 'g0' ? 'G0（Cortex-M0+）只有 4 级优先级（0~3），没有子优先级' : `优先级分组 ${grp} 下抢占优先级只能是 0~${(1 << preBits) - 1}、子优先级 0~${Math.max(0, (1 << subBits) - 1)}`}，给的是 ${pre}/${sub}` });
    derived.irq.push({ irq: name, who, pre, sub });
  };
  const timers = {};

  for (const p of P) {
    const t = String(p.type || '').toLowerCase();
    if (t === 'uart') {
      const inst = String(p.inst || '').toUpperCase();
      const who = `${inst} 串口`;
      if (!hasIp(inst, who)) continue;
      useSig(p.tx, `${inst}_TX`, `${inst}_TX`); useSig(p.rx, `${inst}_RX`, `${inst}_RX`);
      const baud = p.baud || 115200;
      const fck = busHz(inst);
      let brr, actual;
      if (L.tree === 'g0') { brr = Math.round(fck / baud); actual = fck / brr; } else { const b = calc.stm32Baud(fck, baud); brr = b.brr; actual = b.actual; }
      const err = (actual - baud) / baud * 100;
      derived.uart[inst] = { bus_hz: fck, baud, brr: typeof brr === 'number' ? '0x' + brr.toString(16).toUpperCase() : brr, actual: Math.round(actual), err_pct: +err.toFixed(3) };
      if (L.tree === 'g0' && fck / baud < 16) errors.push({ code: 'BAUD_ERR', msg: `${inst} 时钟 ${fck / 1e6} MHz 太低，16 倍过采样时最高 ${Math.floor(fck / 16)} 波特` });
      if (Math.abs(err) > 2.5) errors.push({ code: 'BAUD_ERR', msg: `${inst} ${baud} 波特率误差 ${err.toFixed(2)}%，超过 2.5%，通信会出错` });
      else if (Math.abs(err) > 1) warnings.push({ code: 'BAUD_ERR', msg: `${inst} ${baud} 波特率误差 ${err.toFixed(2)}%，对端误差同向时可能出错` });
      if (p.dma_rx) addDma(`${inst}_RX`, who);
      if (p.dma_tx) addDma(`${inst}_TX`, who);
      addIrq(`${inst}_IRQn`, p.irq, who);
    } else if (t === 'i2c') {
      const inst = String(p.inst || '').toUpperCase();
      if (!hasIp(inst, inst)) continue;
      useSig(p.scl, `${inst}_SCL`); useSig(p.sda, `${inst}_SDA`);
      const sp = p.speed_hz || 100000;
      const max = L.tree === 'g0' ? 1000000 : 400000;
      if (sp > max) errors.push({ code: 'I2C_SPEED', msg: `${inst} 速率 ${sp} Hz 超过 ${L.tree === 'g0' ? 'G0 的 1 MHz（快速模式+）' : 'F4 的 400 kHz'} 上限` });
      if (L.tree === 'f4' && MHZ.pclk1 < (sp > 100000 ? 4 : 2)) errors.push({ code: 'I2C_PCLK', msg: `I2C ${sp > 100000 ? '快速' : '标准'}模式要求 APB1 ≥ ${sp > 100000 ? 4 : 2} MHz，当前 ${MHZ.pclk1} MHz` });
      if (L.tree === 'f4' && sp > 100000 && MHZ.pclk1 % 10 !== 0) notes.push(`F4 的 I2C 快速模式下 APB1 最好是 10 MHz 的整数倍，才能准确得到 400 kHz（当前 ${MHZ.pclk1} MHz）`);
      derived.i2c[inst] = { speed_hz: sp, bus_hz: busHz(inst) };
      if (p.dma_tx) addDma(`${inst}_TX`, inst);
      if (p.dma_rx) addDma(`${inst}_RX`, inst);
      notes.push(`${inst} 的 SCL/SDA 需要外接上拉电阻（常用 4.7 kΩ，到 3.3 V）`);
    } else if (t === 'spi') {
      const inst = String(p.inst || '').toUpperCase();
      if (!hasIp(inst, inst)) continue;
      useSig(p.sck, `${inst}_SCK`); if (p.miso) useSig(p.miso, `${inst}_MISO`); if (p.mosi) useSig(p.mosi, `${inst}_MOSI`);
      if (p.nss) { if (p.nss_hw) useSig(p.nss, `${inst}_NSS`); else usePin(p.nss, `${inst} 片选（软件控制）`); }
      const bus = busHz(inst), want = p.speed_hz || 1000000;
      let div = 2; while (div < 256 && bus / div > want) div *= 2;
      const act = bus / div;
      const max = L.tree === 'g0' ? 32e6 : (/^SPI(1|4|5)$/.test(inst) ? 42e6 : 21e6);
      if (act > max) errors.push({ code: 'SPI_SPEED', msg: `${inst} 时钟 ${act / 1e6} MHz 超过上限 ${max / 1e6} MHz` });
      if (act > want * 1.0001) warnings.push({ code: 'SPI_SPEED', msg: `${inst} 无法降到 ${want} Hz 以下，最低 ${act} Hz` });
      derived.spi[inst] = { bus_hz: bus, prescaler: div, actual_hz: act };
      if (p.dma_rx) addDma(`${inst}_RX`, inst);
      if (p.dma_tx) addDma(`${inst}_TX`, inst);
    } else if (t === 'pwm' || t === 'timer') {
      const inst = String(p.timer || p.inst || '').toUpperCase();
      const who = t === 'pwm' ? `${inst} 通道 ${p.channel} PWM` : `${inst} 定时中断`;
      if (!/^TIM\d{1,2}$/.test(inst)) { errors.push({ code: 'PERIPH', msg: `${who}：不认识的定时器 ${inst}` }); continue; }
      if (!hasIp(inst, who)) continue;
      if (/^TIM(6|7)$/.test(inst) && t === 'pwm') { errors.push({ code: 'TIM_BASIC', msg: `${inst} 是基本定时器，没有输出通道，不能输出 PWM` }); continue; }
      if (t === 'pwm') {
        if (!(p.channel >= 1 && p.channel <= 4)) { errors.push({ code: 'TIM_CH', msg: `${who}：通道号只能是 1~4` }); continue; }
        if (!pinsWith(`${inst}_CH${p.channel}`).length && !Object.values(gpio).some((m) => m[`${inst}_CH${p.channel}`] !== undefined)) { errors.push({ code: 'TIM_CH', msg: `${inst} 没有通道 ${p.channel}` }); continue; }
        useSig(p.pin, `${inst}_CH${p.channel}`);
      }
      const f = p.freq_hz || 1000;
      const T = timers[inst] || (timers[inst] = { freq: f, who: [] });
      if (Math.abs(T.freq - f) > 1e-9) errors.push({ code: 'TIM_FREQ', msg: `${inst} 被「${T.who.join('、')}」用作 ${T.freq} Hz，「${who}」又要 ${f} Hz。同一个定时器的所有通道共用一个计数周期，频率必须相同；换一个定时器` });
      T.who.push(who);
      if (t === 'pwm') (T.channels = T.channels || []).push(p.channel);
      if (t === 'timer') addIrq(`${inst}_IRQn`, p.irq, who);
    } else if (t === 'adc') {
      const inst = String(p.inst || 'ADC1').toUpperCase();
      if (!hasIp(inst, inst)) continue;
      const chs = [];
      for (const pin of p.pins || []) {
        const P2 = String(pin).toUpperCase();
        const sig = (pinsHere[P2] || []).find((s) => new RegExp(`^${inst === 'ADC1' && L.tree === 'g0' ? 'ADC1?' : inst}_IN(\\d+)$`).test(s) || (L.tree === 'f4' && new RegExp('^ADC(\\d+_)*' + inst.slice(3) + '(_\\d+)*_IN\\d+$').test(s)));
        if (!pinsHere[P2]) { usePin(P2, `${inst} 模拟输入`); continue; }
        if (!sig) {
          const alt = Object.keys(pinsHere).filter((q) => (pinsHere[q] || []).some((s) => new RegExp(`^(${inst}|ADC[\\d_]*${inst.slice(3)}[\\d_]*)_IN\\d+$`).test(s)));
          errors.push({ code: 'ADC_PIN', msg: `${P2} 不是 ${inst} 的输入通道。${chip.mcu} 上 ${inst} 的输入：${alt.slice(0, 24).join('、') || '无'}` });
          continue;
        }
        usePin(P2, `${inst} 模拟输入（${sig}）`);
        chs.push(+sig.match(/IN(\d+)$/)[1]);
      }
      // ADC 时钟：F4 = APB2 / 2、4、6、8，取不超过上限的最小分频；G0 = 同步时钟 PCLK / 1、2、4
      let adcDiv = 2, adcMhz;
      if (L.tree === 'f4') { while (adcDiv < 8 && MHZ.pclk2 / adcDiv > L.adcMax) adcDiv += 2; adcMhz = MHZ.pclk2 / adcDiv; } else { adcDiv = MHZ.pclk1 > 35 ? 2 : 1; adcMhz = MHZ.pclk1 / adcDiv; }
      if (adcMhz > L.adcMax) errors.push({ code: 'ADC_CLK', msg: `ADC 时钟 ${adcMhz} MHz 超过 ${L.adcMax} MHz 上限` });
      derived.adc[inst] = { channels: chs, prescaler: adcDiv, adc_clock_mhz: adcMhz };
      if (chs.length > 1 && !p.dma) warnings.push({ code: 'ADC_SCAN', msg: `${inst} 扫描 ${chs.length} 个通道时建议用 DMA，否则每次转换都要及时读走数据，容易丢` });
      if (p.dma) addDma(inst, inst);
    } else if (t === 'gpio') {
      usePin(p.pin, p.label || (p.mode === 'out' ? '输出' : p.mode === 'exti' ? '外部中断' : '输入'));
      if (p.mode === 'exti') {
        const n = +String(p.pin).slice(2);
        const other = P.find((q) => q !== p && q.type === 'gpio' && q.mode === 'exti' && +String(q.pin).slice(2) === n);
        if (other) errors.push({ code: 'EXTI_LINE', msg: `${p.pin} 和 ${other.pin} 都要用外部中断线 EXTI${n}。每条中断线同一时间只能连一个端口的同号引脚` });
        const irq = L.tree === 'g0' ? (n <= 1 ? 'EXTI0_1_IRQn' : n <= 3 ? 'EXTI2_3_IRQn' : 'EXTI4_15_IRQn') : (n <= 4 ? `EXTI${n}_IRQn` : n <= 9 ? 'EXTI9_5_IRQn' : 'EXTI15_10_IRQn');
        addIrq(irq, p.irq, `${p.pin} 外部中断`);
      }
    } else if (t === 'can') {
      let inst = String(p.inst || '').toUpperCase() || (L.tree === 'f4' ? 'CAN1' : 'FDCAN1');
      if (inst === 'CAN') inst = 'CAN1';
      if (!ips.has(inst)) { errors.push({ code: 'PERIPH', msg: `${chip.mcu} 没有 ${inst}${L.tree === 'g0' ? '（G0 里只有 G0B1 / G0C1 有 FDCAN）' : '（F401 / F411 没有 CAN）'}` }); continue; }
      useSig(p.tx, `${inst}_TX`); useSig(p.rx, `${inst}_RX`);
      if (inst === 'CAN2' && !P.some((q) => q.type === 'can' && /CAN1|^$/.test(String(q.inst || '').toUpperCase()))) notes.push('F4 的 CAN2 是从机，过滤器和时钟要通过 CAN1 配置：只用 CAN2 时也要打开 CAN1 的时钟');
      derived.can[inst] = { bus_hz: busHz(inst), bitrate: p.bitrate || 500000 };
    } else if (t === 'usb') {
      if (L.tree === 'f4') {
        if (!ips.has('USB_OTG_FS')) { errors.push({ code: 'PERIPH', msg: `${chip.mcu} 没有 USB` }); continue; }
        useSig('PA11', 'USB_OTG_FS_DM'); useSig('PA12', 'USB_OTG_FS_DP');
        if (Math.abs((MHZ.usb48 || 0) - 48) > 0.01) errors.push({ code: 'USB_CLK', msg: `USB 需要正好 48 MHz，当前 PLL 的 Q 输出是 ${MHZ.usb48.toFixed(2)} MHz（VCO ${MHZ.vco} MHz ÷ PLLQ ${C.pll_q}）。调整 PLLN / PLLQ，例如 VCO 336 MHz、PLLQ 7` });
      } else {
        if (!ips.has('USB') && !ips.has('USB_DRD_FS')) { errors.push({ code: 'PERIPH', msg: `${chip.mcu} 没有 USB（G0 里只有 G0B1 / G0C1 有）` }); continue; }
        useSig('PA11', 'USB_DM'); useSig('PA12', 'USB_DP');
        notes.push('G0 的 USB 用内部 48 MHz 时钟（HSI48），要同时打开 CRS 自动校准，否则枚举不稳定');
      }
      derived.usb = true;
    } else errors.push({ code: 'TYPE', msg: `不认识的资源类型 ${p.type}` });
  }

  // 定时器 PSC / ARR（F4 的 TIM2 / TIM5、G0 的 TIM2 是 32 位）
  for (const [inst, T] of Object.entries(timers)) {
    const clkHz = timHz(inst);
    const c = calc.timer(clkHz, T.freq, { bits32: /^TIM(2|5)$/.test(inst) && !(L.tree === 'g0' && inst === 'TIM5') })[0];
    if (!c) { errors.push({ code: 'TIM_RANGE', msg: `${inst} 无法产生 ${T.freq} Hz（定时器时钟 ${clkHz / 1e6} MHz）` }); continue; }
    derived.timer[inst] = { clock_hz: clkHz, freq_hz: T.freq, psc: c.psc, arr: c.arr, actual_hz: +c.freq.toFixed(4), err_pct: +c.err.toFixed(4), pwm_steps: c.resolution, users: T.who };
    if (T.channels && c.resolution < 100) warnings.push({ code: 'PWM_RES', msg: `${inst} ${T.freq} Hz 时占空比只有 ${c.resolution} 级，调节会比较粗` });
  }

  // DMA 分配
  if (dmaReq.length) {
    if (L.tree === 'g0') {
      const n = (ips.has('DMA2') ? 5 : 0) + (/G0[34]/.test(chip.mcu) ? 5 : 7);
      if (dmaReq.length > n) errors.push({ code: 'DMA_CONFLICT', msg: `要用 DMA 的请求有 ${dmaReq.length} 个（${dmaReq.map((d) => d.req).join('、')}），${chip.mcu} 只有 ${n} 个 DMA 通道。G0 的 DMAMUX 可以把任何请求接到任何通道，但通道总数不够：其中一部分改用中断` });
      derived.dma = dmaReq.map((d, i) => ({ request: d.req, dma: i < (/G0[34]/.test(chip.mcu) ? 5 : 7) ? 'DMA1' : 'DMA2', channel: (i % 7) + 1, via: 'DMAMUX', who: d.who }));
    } else {
      const unknown = dmaReq.filter((d) => !F4_DMA[d.req]);
      for (const d of unknown) warnings.push({ code: 'DMA_UNKNOWN', msg: `${d.req}（${d.who}）的 DMA 数据流 / 通道不在 ZCraft 收录的常用表里，请按参考手册 DMA 请求映射表核对` });
      const reqs = dmaReq.filter((d) => F4_DMA[d.req]);
      const taken = {};
      const pick = (i) => {
        if (i === reqs.length) return true;
        for (const [dm, st, ch] of F4_DMA[reqs[i].req]) {
          const k = dm + ':' + st;
          if (taken[k]) continue;
          taken[k] = reqs[i]; reqs[i].at = [dm, st, ch];
          if (pick(i + 1)) return true;
          delete taken[k];
        }
        return false;
      };
      if (!pick(0)) {
        const names = reqs.map((d) => `${d.req}（可选 ${F4_DMA[d.req].map(([dm, st, ch]) => `DMA${dm} 数据流${st} 通道${ch}`).join(' / ')}）`);
        errors.push({ code: 'DMA_CONFLICT', msg: `这几个 DMA 请求分不开数据流：${names.join('；')}。F4 每个数据流同一时间只能服务一个请求：其中一个改用中断，或换一个外设实例` });
      } else derived.dma = reqs.map((d) => ({ request: d.req, dma: 'DMA' + d.at[0], stream: d.at[1], channel: d.at[2], irq: `DMA${d.at[0]}_Stream${d.at[1]}_IRQn`, who: d.who, source: 'RM0090 表 42 / 43（F401 / F411 对应 RM0368 / RM0383 的同名表）' }));
    }
  }

  const prs = derived.irq.filter((x) => x.pre != null);
  const top = prs.filter((x) => x.pre === 0);
  if (top.length > 1) notes.push(`${top.map((x) => x.irq).join('、')} 都是最高抢占优先级 0，互相不能打断；耗时的中断不要放在最高级`);
  if (derived.irq.some((x) => x.pre === 0)) notes.push('HAL 默认 SysTick 优先级最低：在高优先级中断里调用 HAL_Delay 会卡死');

  const mem = { flash_kb: chip.flashKB, ram_kb: chip.ramKB };
  if (plan.build && plan.build.flash_used != null) {
    mem.flash_pct = +(plan.build.flash_used / (chip.flashKB * 1024) * 100).toFixed(1);
    if (mem.flash_pct > 100) errors.push({ code: 'FLASH', msg: `程序超过 Flash ${chip.flashKB} KB` }); else if (mem.flash_pct > 85) warnings.push({ code: 'FLASH', msg: `Flash 已用 ${mem.flash_pct}%，余量不多` });
  }
  const ramUsed = (plan.build && plan.build.ram_used != null ? plan.build.ram_used : 0) + (plan.ram_buffers_bytes || 0);
  if (ramUsed) {
    mem.ram_pct = +(ramUsed / (chip.ramKB * 1024) * 100).toFixed(1);
    if (mem.ram_pct > 100) errors.push({ code: 'RAM', msg: `RAM 需要 ${(ramUsed / 1024).toFixed(1)} KB，超过 ${chip.ramKB} KB` }); else if (mem.ram_pct > 80) warnings.push({ code: 'RAM', msg: `RAM 预计用到 ${mem.ram_pct}%，还要给栈留空间` });
  }
  if (Math.max(...mcuInfo.flash) !== Math.min(...mcuInfo.flash)) notes.push(`${mcuInfo.ref} 有 ${mcuInfo.flash.join(' / ')} KB 几种 Flash 容量，按最大的估算；以实际型号为准`);
  derived.memory = mem;
  derived.pins = Object.entries(used).map(([pin, use]) => ({ pin, use, af: derived.af[pin] ? derived.af[pin].af : undefined })).sort((a, b) => a.pin.localeCompare(b.pin, 'en', { numeric: true }));
  return {
    ok: !errors.length, supported: true, chip, errors, warnings, notes: [...new Set(notes)], derived,
    source: `引脚和复用功能：ST 官方 STM32_open_pin_data（${mcuInfo.source}，BSD-3-Clause）；时钟和总线上限：${L.src}${L.tree === 'f4' ? '；DMA 映射：RM0090 表 42 / 43（人工录入的常用部分）' : '；DMA：DMAMUX（任意请求接任意通道）'}`,
  };
}

module.exports = { check, findMcu, refRegex, f4Clock, g0Clock, LINES, F4_DMA, data };
