'use strict';
/**
 * 1.22.0：硬件资源求解与检查（STM32F101/F102/F103，依据 RM0008：第 7 章时钟、第 9.3 节复用重映射、第 13 章 DMA 请求表、第 10 章 NVIC）。
 * 由程序计算，AI 不能绕过：引脚是否存在、引脚冲突、复用功能是否在同一重映射组、JTAG 引脚、DMA 通道冲突、
 * 定时器同一组通道频率一致、PSC/ARR、串口波特率误差、I2C / SPI / ADC 时钟限制、中断优先级分组、Flash / RAM 估算。
 * 结果里的 errors 必须先解决才能生成代码；warnings 是需要知道的取舍。
 * 不依赖 Electron，便于单元测试。
 */
const calc = require('../shared/calc');

/* ---------- 芯片和封装 ---------- */
function chipOf(mcu) {
  const m = String(mcu || '').toUpperCase().replace(/\s+/g, '').match(/^(?:STM32)?F(10[123])([TCRVZ])([468BCDE])/);
  if (!m) return null;
  const [, line, pkg, size] = m;
  const flashKB = { 4: 16, 6: 32, 8: 64, B: 128, C: 256, D: 384, E: 512 }[size];
  const density = /[46]/.test(size) ? 'LD' : /[8B]/.test(size) ? 'MD' : 'HD';
  const ramKB = line === '103' ? { 4: 6, 6: 10, 8: 20, B: 20, C: 48, D: 64, E: 64 }[size] : { 4: 4, 6: 6, 8: 10, B: 16, C: 32, D: 48, E: 48 }[size];
  const pins = { T: 36, C: 48, R: 64, V: 100, Z: 144 }[pkg];
  return { mcu: `STM32F${line}${pkg}${size}`, line, pkg, pins, flashKB, ramKB, density };
}

/** 封装上有哪些 GPIO（RM0008 / 数据手册的引脚表的简化：按封装列端口范围） */
function pinExists(chip, pin) {
  const m = /^P([A-G])(\d{1,2})$/.exec(pin);
  if (!m) return false;
  const port = m[1], n = +m[2];
  if (n > 15) return false;
  if (chip.pins === 36) return port === 'A' || (port === 'B' && n <= 7) || (port === 'D' && n <= 1);   // VFQFPN36：PA0~15、PB0~7、PD0/1（OSC）
  if (chip.pins === 48) return port === 'A' || port === 'B' || (port === 'C' && n >= 13) || (port === 'D' && n <= 1);
  if (chip.pins === 64) return port === 'A' || port === 'B' || port === 'C' || (port === 'D' && n <= 2);
  if (chip.pins === 100) return 'ABCDE'.includes(port);
  return 'ABCDEFG'.includes(port);
}

/* ---------- 复用功能和重映射组（RM0008 9.3） ---------- */
// 每个外设：若干重映射组，每组给出信号 → 引脚；remap 为 HAL 宏
const AF = {
  USART1: [{ remap: null, sig: { TX: 'PA9', RX: 'PA10', CK: 'PA8', CTS: 'PA11', RTS: 'PA12' } }, { remap: '__HAL_AFIO_REMAP_USART1_ENABLE', sig: { TX: 'PB6', RX: 'PB7' } }],
  USART2: [{ remap: null, sig: { TX: 'PA2', RX: 'PA3', CK: 'PA4', CTS: 'PA0', RTS: 'PA1' } }, { remap: '__HAL_AFIO_REMAP_USART2_ENABLE', sig: { TX: 'PD5', RX: 'PD6' } }],
  USART3: [{ remap: null, sig: { TX: 'PB10', RX: 'PB11', CK: 'PB12', CTS: 'PB13', RTS: 'PB14' } }, { remap: '__HAL_AFIO_REMAP_USART3_PARTIAL', sig: { TX: 'PC10', RX: 'PC11', CK: 'PC12' } }, { remap: '__HAL_AFIO_REMAP_USART3_ENABLE', sig: { TX: 'PD8', RX: 'PD9' } }],
  UART4: [{ remap: null, sig: { TX: 'PC10', RX: 'PC11' }, hd: true }],
  UART5: [{ remap: null, sig: { TX: 'PC12', RX: 'PD2' }, hd: true }],
  I2C1: [{ remap: null, sig: { SCL: 'PB6', SDA: 'PB7', SMBA: 'PB5' } }, { remap: '__HAL_AFIO_REMAP_I2C1_ENABLE', sig: { SCL: 'PB8', SDA: 'PB9', SMBA: 'PB5' } }],
  I2C2: [{ remap: null, sig: { SCL: 'PB10', SDA: 'PB11', SMBA: 'PB12' } }],
  SPI1: [{ remap: null, sig: { NSS: 'PA4', SCK: 'PA5', MISO: 'PA6', MOSI: 'PA7' } }, { remap: '__HAL_AFIO_REMAP_SPI1_ENABLE', sig: { NSS: 'PA15', SCK: 'PB3', MISO: 'PB4', MOSI: 'PB5' } }],
  SPI2: [{ remap: null, sig: { NSS: 'PB12', SCK: 'PB13', MISO: 'PB14', MOSI: 'PB15' } }],
  TIM1: [{ remap: null, sig: { CH1: 'PA8', CH2: 'PA9', CH3: 'PA10', CH4: 'PA11', ETR: 'PA12', BKIN: 'PB12', CH1N: 'PB13', CH2N: 'PB14', CH3N: 'PB15' } },
    { remap: '__HAL_AFIO_REMAP_TIM1_PARTIAL', sig: { CH1: 'PA8', CH2: 'PA9', CH3: 'PA10', CH4: 'PA11', ETR: 'PA12', BKIN: 'PA6', CH1N: 'PA7', CH2N: 'PB0', CH3N: 'PB1' } },
    { remap: '__HAL_AFIO_REMAP_TIM1_ENABLE', sig: { CH1: 'PE9', CH2: 'PE11', CH3: 'PE13', CH4: 'PE14', ETR: 'PE7', BKIN: 'PE15', CH1N: 'PE8', CH2N: 'PE10', CH3N: 'PE12' } }],
  TIM2: [{ remap: null, sig: { CH1: 'PA0', CH2: 'PA1', CH3: 'PA2', CH4: 'PA3' } }, { remap: '__HAL_AFIO_REMAP_TIM2_PARTIAL_1', sig: { CH1: 'PA15', CH2: 'PB3', CH3: 'PA2', CH4: 'PA3' } },
    { remap: '__HAL_AFIO_REMAP_TIM2_PARTIAL_2', sig: { CH1: 'PA0', CH2: 'PA1', CH3: 'PB10', CH4: 'PB11' } }, { remap: '__HAL_AFIO_REMAP_TIM2_ENABLE', sig: { CH1: 'PA15', CH2: 'PB3', CH3: 'PB10', CH4: 'PB11' } }],
  TIM3: [{ remap: null, sig: { CH1: 'PA6', CH2: 'PA7', CH3: 'PB0', CH4: 'PB1' } }, { remap: '__HAL_AFIO_REMAP_TIM3_PARTIAL', sig: { CH1: 'PB4', CH2: 'PB5', CH3: 'PB0', CH4: 'PB1' } }, { remap: '__HAL_AFIO_REMAP_TIM3_ENABLE', sig: { CH1: 'PC6', CH2: 'PC7', CH3: 'PC8', CH4: 'PC9' } }],
  TIM4: [{ remap: null, sig: { CH1: 'PB6', CH2: 'PB7', CH3: 'PB8', CH4: 'PB9' } }, { remap: '__HAL_AFIO_REMAP_TIM4_ENABLE', sig: { CH1: 'PD12', CH2: 'PD13', CH3: 'PD14', CH4: 'PD15' } }],
  CAN: [{ remap: null, sig: { RX: 'PA11', TX: 'PA12' } }, { remap: '__HAL_AFIO_REMAP_CAN1_2', sig: { RX: 'PB8', TX: 'PB9' } }, { remap: '__HAL_AFIO_REMAP_CAN1_3', sig: { RX: 'PD0', TX: 'PD1' } }],
};
// 小容量（16/32 KB）没有这些外设；TIM4、USART3、I2C2、SPI2 只有中容量以上
const NOT_IN_LD = ['USART3', 'I2C2', 'SPI2', 'TIM4'];
const HD_ONLY = ['UART4', 'UART5'];
const ADC_CH = { PA0: 0, PA1: 1, PA2: 2, PA3: 3, PA4: 4, PA5: 5, PA6: 6, PA7: 7, PB0: 8, PB1: 9, PC0: 10, PC1: 11, PC2: 12, PC3: 13, PC4: 14, PC5: 15 };
const APB2 = ['USART1', 'SPI1', 'TIM1', 'ADC1', 'ADC2'];

/* ---------- DMA1 请求表（RM0008 表 78，F101/F102/F103） ---------- */
const DMA1 = {
  1: ['ADC1', 'TIM2_CH3', 'TIM4_CH1'],
  2: ['SPI1_RX', 'USART3_TX', 'TIM1_CH1', 'TIM2_UP', 'TIM3_CH3'],
  3: ['SPI1_TX', 'USART3_RX', 'TIM1_CH2', 'TIM3_CH4', 'TIM3_UP'],
  4: ['SPI2_RX', 'USART1_TX', 'I2C2_TX', 'TIM1_CH4', 'TIM1_TRIG', 'TIM1_COM', 'TIM4_CH2'],
  5: ['SPI2_TX', 'USART1_RX', 'I2C2_RX', 'TIM1_UP', 'TIM2_CH1', 'TIM4_CH3'],
  6: ['USART2_RX', 'I2C1_TX', 'TIM1_CH3', 'TIM3_CH1', 'TIM3_TRIG'],
  7: ['USART2_TX', 'I2C1_RX', 'TIM2_CH2', 'TIM2_CH4', 'TIM4_UP'],
};
function dmaChannelOf(req) { for (const [ch, list] of Object.entries(DMA1)) if (list.includes(req)) return +ch; return null; }
/* 1.28.0：DMA2 请求表（RM0008 表 79，只在大容量 / 互联型产品上有）。UART5 没有 DMA 请求 */
const DMA2 = {
  1: ['SPI3_RX', 'TIM5_CH4', 'TIM5_TRIG', 'TIM8_CH3', 'TIM8_UP'],
  2: ['SPI3_TX', 'TIM5_CH3', 'TIM5_UP', 'TIM8_CH4', 'TIM8_TRIG', 'TIM8_COM'],
  3: ['UART4_RX', 'TIM6_UP', 'DAC_CH1', 'TIM8_CH1'],
  4: ['SDIO', 'TIM5_CH2', 'TIM7_UP', 'DAC_CH2'],
  5: ['ADC3', 'UART4_TX', 'TIM5_CH1', 'TIM8_CH2'],
};
function dma2ChannelOf(req) { for (const [ch, list] of Object.entries(DMA2)) if (list.includes(req)) return +ch; return null; }

const JTAG_ONLY = ['PA15', 'PB3', 'PB4'];   // 关闭 JTAG（保留 SWD）后才能用
const SWD = ['PA13', 'PA14'];

/**
 * plan: {
 *   mcu, clock: { hse_hz, pllmul, apb1_div, apb2_div, adc_div, ... }（缺省 8 MHz HSE ×9、APB1/2、ADC/6）,
 *   nvic_group: 0..4（缺省 4：4 位抢占优先级，0 位子优先级，HAL 默认）,
 *   peripherals: [
 *     { type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', baud: 115200, dma_rx?: true, dma_tx?: true, irq?: { pre: 5, sub: 0 } },
 *     { type: 'i2c', inst: 'I2C1', scl, sda, speed_hz: 100000 },
 *     { type: 'spi', inst: 'SPI1', sck, miso?, mosi, nss?, speed_hz, dma_rx?, dma_tx? },
 *     { type: 'pwm', timer: 'TIM3', channel: 1, pin: 'PA6', freq_hz: 20000 },
 *     { type: 'timer', timer: 'TIM2', freq_hz: 1000, irq?: {...} },
 *     { type: 'adc', inst: 'ADC1', pins: ['PA0','PA1'], dma?: true, sample_rate_hz? },
 *     { type: 'gpio', pin: 'PC13', mode: 'out'|'in'|'exti', label?, irq?: {...} },
 *     { type: 'can', tx, rx, bitrate },
 *   ],
 *   ram_buffers_bytes?: 2048, build?: { flash_used, ram_used }（来自编译结果，可选）
 * }
 */
/**
 * 1.28.0：GD32F10x / F30x 和 STM32F1 引脚兼容（引脚、复用、重映射组、DMA1 请求表相同），按 F1 的规则检查，
 * 但主频、总线上限和 ADC 时钟不同（GD32F10x 用户手册：108 MHz、APB1 54 MHz、ADC 14 MHz；GD32F30x：120 MHz、APB1 60 MHz、ADC 40 MHz）。
 */
function gdChipOf(mcu) {
  const m = String(mcu || '').toUpperCase().replace(/\s+/g, '').match(/^GD32F(10[13]|30[37])([TCRVZ])([468BCDEGK])/);
  if (!m) return null;
  const [, line, pkg, size] = m;
  const sz = { K: 'E', G: 'E' }[size] || size;   // GD32 的 G / K（1 MB 以上）按 F1 大容量的引脚和外设处理
  const base = chipOf(`F103${pkg}${sz}`);
  if (!base) return null;
  const f30 = /^30/.test(line);
  return { ...base, mcu: `GD32F${line}${pkg}${size}`, line: '103', vendor: 'GD', gdLine: f30 ? 'F30x' : 'F10x', limits: f30 ? { sys: 120, apb1: 60, apb2: 120, adc: 40 } : { sys: 108, apb1: 54, apb2: 108, adc: 14 } };
}
function gdClock(o, lim) {
  const M = 1e6;
  const src = o.pll_src || 'hse';
  const hse = (o.hse_hz || 8e6);
  const pre = o.pll_prediv || (lim.sys === 108 ? 2 : 1);
  const mul = o.pllmul || (lim.sys === 108 ? 27 : 15);
  const pllIn = src === 'hsi_div2' ? 4e6 : hse / pre;
  const sys = pllIn * mul;
  const ahb = o.ahb_div || 1, apb1 = o.apb1_div || 2, apb2 = o.apb2_div || 1, adcDiv = o.adc_div || (lim.adc === 14 ? 8 : 4);
  const errors = [], warnings = [];
  if (mul < 2 || mul > 32 || mul !== Math.round(mul)) errors.push('PLL 倍频（PLLMF）只能是 2~32 的整数');
  if (sys > lim.sys * M) errors.push(`系统时钟 ${sys / M} MHz 超过 ${lim.sys} MHz 上限`);
  const hclk = sys / ahb, p1 = hclk / apb1, p2 = hclk / apb2, adc = p2 / adcDiv;
  if (p1 > lim.apb1 * M) errors.push(`APB1 ${p1 / M} MHz 超过 ${lim.apb1} MHz 上限：把 APB1 分频改大`);
  if (p2 > lim.apb2 * M) errors.push(`APB2 ${p2 / M} MHz 超过 ${lim.apb2} MHz 上限`);
  if (adc > lim.adc * M) errors.push(`ADC 时钟 ${(adc / M).toFixed(2)} MHz 超过 ${lim.adc} MHz：ADC 分频改大`);
  const usbDiv = [1, 1.5, 2, 2.5].find((d) => Math.abs(sys / d - 48 * M) < 1);
  if (o.need_usb && !usbDiv) errors.push(`USB 需要 48 MHz，${sys / M} MHz 除以 1 / 1.5 / 2 / 2.5 都得不到（可以用 96 MHz 或 120 MHz）`);
  warnings.push('GD32 的 Flash 前 256 KB（或更多，看型号）零等待，不需要按 ST 的规则设等待周期；超出零等待区的代码执行会变慢');
  return { ok: !errors.length, errors, warnings, mhz: { sysclk: sys / M, hclk: hclk / M, pclk1: p1 / M, pclk2: p2 / M, tim_apb1: (apb1 === 1 ? p1 : p1 * 2) / M, tim_apb2: (apb2 === 1 ? p2 : p2 * 2) / M, adc: adc / M, usb: usbDiv ? 48 : sys / M / 1.5 }, flash_latency: null };
}

/** 资源检查入口：按芯片分到对应的规则（1.28.0 起覆盖 F1、GD32F10x/F30x、F4、G0、51、Arduino / ESP32） */
function check(plan) {
  const mcu = plan && plan.mcu;
  if (gdChipOf(mcu)) return checkF1(plan, gdChipOf(mcu));
  if (chipOf(mcu)) return checkF1(plan, null);
  const af = require('./resource-af').check(plan || {});
  if (af) return af;
  const other = require('./resource-other').check(plan || {});
  if (other) return other;
  return { ok: false, supported: false, errors: [{ code: 'CHIP', msg: `资源检查还不支持 ${mcu || '（没有填写主控）'}。目前支持：STM32F1、GD32F10x / F30x、STM32F401 / F411 / F407 / F429、STM32G0、51 单片机（STC89 / STC12 / STC15 / STC8 / AT89）、Arduino Uno / Nano / Mega、ESP32 / ESP32-S3 / ESP32-C3。其他芯片请按数据手册人工核对，并在回复里说明没有经过程序检查` }], warnings: [], notes: [] };
}

function checkF1(plan, gd) {
  const errors = [];
  const warnings = [];
  const notes = [];
  const chip = gd || chipOf(plan && plan.mcu);
  if (!chip) return { ok: false, supported: false, errors: [{ code: 'CHIP', msg: `资源求解目前只支持 STM32F101/F102/F103（${plan && plan.mcu ? '当前是 ' + plan.mcu : '没有填写主控'}）。其他芯片请按数据手册人工核对，并在回答里说明没有经过程序检查。` }], warnings, notes };
  const clk = gd ? gdClock({ ...(plan.clock || {}), need_usb: (plan.peripherals || []).some((q) => q.type === 'usb') }, gd.limits)
    : calc.stm32f1Clock({ sysclk_src: 'pll', pll_src: 'hse', hse_hz: 8000000, pllmul: 9, ahb_div: 1, apb1_div: 2, apb2_div: 1, adc_div: 6, usb_div: 1.5, ...(plan.clock || {}) });
  for (const e of clk.errors || []) errors.push({ code: 'CLOCK', msg: e });
  for (const w of clk.warnings || []) notes.push(w);
  const MHZ = clk.mhz || {};
  const busHz = (inst) => (APB2.includes(inst) ? MHZ.pclk2 : MHZ.pclk1) * 1e6;
  const timHz = (inst) => (/^TIM(1|8)$/.test(inst) ? MHZ.tim_apb2 : MHZ.tim_apb1) * 1e6;
  const used = {};          // pin → 用途
  const remaps = {};        // 外设 → 选中的重映射组
  const dma = [];           // { req, ch, who }
  const timers = {};        // TIMx → { freq, channels[], who[] }
  const derived = { clock_mhz: MHZ, flash_latency: clk.flash_latency, uart: {}, i2c: {}, spi: {}, timer: {}, adc: {}, dma: [], remap: [], jtag: null, irq: [] };
  const P = (plan.peripherals || []);
  const grp = plan.nvic_group == null ? 4 : plan.nvic_group;
  const preBits = grp, subBits = 4 - grp;

  const usePin = (pin, why) => {
    if (!pin) return;
    pin = String(pin).toUpperCase();
    if (!pinExists(chip, pin)) { errors.push({ code: 'PIN_MISSING', pin, msg: `${chip.mcu}（${chip.pins} 脚封装）上没有 ${pin}（${why}）` }); return; }
    if (SWD.includes(pin)) errors.push({ code: 'PIN_SWD', pin, msg: `${pin} 是 SWD 下载调试脚，用作 ${why} 后就不能再用调试器下载，除非你确定要这样做` });
    if (pin === 'PB2') warnings.push({ code: 'PIN_BOOT1', pin, msg: `PB2 是 BOOT1，用作 ${why} 时注意上电时的电平不要影响启动方式` });
    if (/^PC1[345]$/.test(pin)) warnings.push({ code: 'PIN_WEAK', pin, msg: `${pin} 由备份域供电，驱动能力只有 3 mA、速度不超过 2 MHz，同一时间只能有一个当输出；适合接 LED，不适合 PWM 和通信（${why}）` });
    if ((pin === 'PC14' || pin === 'PC15') && plan.lse) errors.push({ code: 'PIN_LSE', pin, msg: `${pin} 接了 32.768 kHz 晶振（LSE），不能再用作 ${why}` });
    if ((pin === 'PD0' || pin === 'PD1') && chip.pins <= 64) notes.push(`${pin} 在 ${chip.pins} 脚封装上和 OSC_IN/OSC_OUT 共用：用了外部晶振（HSE）就不能再当 IO`);
    if (JTAG_ONLY.includes(pin)) { derived.jtag = 'SWJ_NOJTAG'; warnings.push({ code: 'PIN_JTAG', pin, msg: `${pin} 上电默认是 JTAG 引脚，要先关闭 JTAG（__HAL_AFIO_REMAP_SWJ_NOJTAG()，保留 SWD）才能用作 ${why}；代码生成器会自动加上` }); }
    if (used[pin]) errors.push({ code: 'PIN_CONFLICT', pin, msg: `${pin} 同时被用作「${used[pin]}」和「${why}」` });
    else used[pin] = why;
  };
  const afGroup = (inst, want, who) => {
    const groups = AF[inst];
    if (!groups) { errors.push({ code: 'PERIPH', msg: `${who}：${chip.mcu} 没有 ${inst}，或资源求解还不支持它` }); return null; }
    if (chip.density === 'LD' && NOT_IN_LD.includes(inst)) { errors.push({ code: 'PERIPH_LD', msg: `${chip.mcu} 是小容量产品（${chip.flashKB} KB），没有 ${inst}` }); return null; }
    if (HD_ONLY.includes(inst) && chip.density !== 'HD') { errors.push({ code: 'PERIPH_HD', msg: `${inst} 只在大容量产品（256 KB 以上）上有，${chip.mcu} 没有` }); return null; }
    const sigs = Object.entries(want).filter(([, p]) => p);
    const ok = groups.filter((g) => sigs.every(([s, p]) => g.sig[s] === String(p).toUpperCase()));
    if (!ok.length) {
      const opts = groups.map((g) => sigs.map(([s]) => `${s}=${g.sig[s] || '无'}`).join(' ') + (g.remap ? `（重映射 ${g.remap.replace('__HAL_AFIO_REMAP_', '')}）` : '（默认）')).join('；');
      errors.push({ code: 'AF_MISMATCH', msg: `${who}：${sigs.map(([s, p]) => `${s}=${p}`).join(' ')} 不在 ${inst} 的同一组复用引脚里。可选：${opts}` });
      return null;
    }
    // 同一外设多次调用（例如定时器的几个通道）：候选组取交集，交集为空才是真的混用
    const prev = remaps[inst];
    const cand = prev ? prev.filter((g) => ok.includes(g)) : ok;
    if (!cand.length) { errors.push({ code: 'AF_REMAP_MIX', msg: `${inst} 的几个引脚分属不同的重映射组（${who}），F1 一个外设只能整体选一组。可选组：${groups.map((g) => Object.entries(g.sig).filter(([s]) => /^CH\d$|^TX$|^RX$|^SCL$|^SDA$|^SCK$|^MISO$|^MOSI$/.test(s)).map(([s, p]) => s + '=' + p).join(' ') + (g.remap ? '（' + g.remap.replace('__HAL_AFIO_REMAP_', '') + '）' : '（默认）')).join('；')}` }); return null; }
    remaps[inst] = cand;
    return cand[0];
  };
  const addDma = (req, who) => {
    let ch = dmaChannelOf(req), ctl = 'DMA1';
    if (!ch) {
      const c2 = dma2ChannelOf(req);
      if (c2 && chip.density === 'HD') { ch = c2; ctl = 'DMA2'; } else {
        errors.push({ code: 'DMA_NONE', msg: c2 ? `${who}：${req} 在 DMA2 上，DMA2 只有大容量产品（256 KB 以上）才有，${chip.mcu} 没有` : `${who}：${req} 没有 DMA 请求${req.startsWith('UART5') ? '（UART5 不支持 DMA）' : ''}` });
        return;
      }
    }
    const clash = dma.find((d) => d.ch === ch && d.ctl === ctl);
    if (clash) errors.push({ code: 'DMA_CONFLICT', msg: `${ctl} 通道 ${ch} 被 ${clash.req}（${clash.who}）和 ${req}（${who}）同时使用。F1 每个通道同一时间只能服务一个请求：其中一个改用中断，或换一个外设实例` });
    dma.push({ req, ch, ctl, who });
  };
  const addIrq = (name, irq, who) => {
    if (!irq) { derived.irq.push({ irq: name, who, pre: null, sub: null }); return; }
    const pre = irq.pre || 0, sub = irq.sub || 0;
    if (pre >= (1 << preBits) || sub >= (1 << subBits)) errors.push({ code: 'NVIC_RANGE', msg: `${who}：优先级分组 ${grp} 下抢占优先级只能是 0~${(1 << preBits) - 1}、子优先级 0~${Math.max(0, (1 << subBits) - 1)}，给的是 ${pre}/${sub}` });
    derived.irq.push({ irq: name, who, pre, sub });
  };

  for (const p of P) {
    const t = String(p.type || '').toLowerCase();
    if (t === 'uart') {
      const inst = String(p.inst || '').toUpperCase();
      const who = `${inst} 串口`;
      const g = afGroup(inst, { TX: p.tx, RX: p.rx }, who);
      usePin(p.tx, `${inst}_TX`); usePin(p.rx, `${inst}_RX`);
      if (g) {
        const b = calc.stm32Baud(busHz(inst), p.baud || 115200);
        derived.uart[inst] = { bus_hz: busHz(inst), baud: p.baud || 115200, brr: b.brr, actual: Math.round(b.actual), err_pct: +b.err.toFixed(3) };
        if (Math.abs(b.err) > 2.5) errors.push({ code: 'BAUD_ERR', msg: `${inst} ${p.baud} 波特率误差 ${b.err.toFixed(2)}%，超过 2.5%，通信会出错。换一个波特率或调整总线时钟` });
        else if (Math.abs(b.err) > 1) warnings.push({ code: 'BAUD_ERR', msg: `${inst} ${p.baud} 波特率误差 ${b.err.toFixed(2)}%，对端误差同向时可能出错` });
      }
      if (p.dma_rx) addDma(`${inst}_RX`, who);
      if (p.dma_tx) addDma(`${inst}_TX`, who);
      addIrq(`${inst}_IRQn`, p.irq, who);
    } else if (t === 'i2c') {
      const inst = String(p.inst || '').toUpperCase();
      const who = `${inst}`;
      afGroup(inst, { SCL: p.scl, SDA: p.sda }, who);
      usePin(p.scl, `${inst}_SCL`); usePin(p.sda, `${inst}_SDA`);
      const sp = p.speed_hz || 100000;
      const pclk1 = MHZ.pclk1;
      if (sp > 400000) errors.push({ code: 'I2C_SPEED', msg: `${inst} 速率 ${sp} Hz 超过 F1 的 400 kHz 上限` });
      if (sp <= 100000 && pclk1 < 2) errors.push({ code: 'I2C_PCLK', msg: `I2C 标准模式要求 PCLK1 ≥ 2 MHz，当前 ${pclk1} MHz` });
      if (sp > 100000 && pclk1 < 4) errors.push({ code: 'I2C_PCLK', msg: `I2C 快速模式要求 PCLK1 ≥ 4 MHz，当前 ${pclk1} MHz` });
      if (inst === 'I2C1' && used.PB5 && /SPI1/.test(used.PB5) && remaps.SPI1 && remaps.SPI1.remap) warnings.push({ code: 'ERRATA_I2C1_SPI1', msg: 'F1 勘误：SPI1 重映射（使用 PB5 MOSI）时 I2C1 可能工作异常（ES096 2.8.7），建议避免同时使用' });
      derived.i2c[inst] = { speed_hz: sp };
      if (p.dma_tx) addDma(`${inst}_TX`, who);
      if (p.dma_rx) addDma(`${inst}_RX`, who);
      notes.push(`${inst} 的 SCL/SDA 需要外接上拉电阻（常用 4.7 kΩ，到 3.3 V）`);
    } else if (t === 'spi') {
      const inst = String(p.inst || '').toUpperCase();
      afGroup(inst, { SCK: p.sck, MISO: p.miso, MOSI: p.mosi, NSS: p.nss_hw ? p.nss : null }, inst);
      usePin(p.sck, `${inst}_SCK`); usePin(p.miso, `${inst}_MISO`); usePin(p.mosi, `${inst}_MOSI`);
      if (p.nss) usePin(p.nss, p.nss_hw ? `${inst}_NSS` : `${inst} 片选（软件控制）`);
      const bus = busHz(inst);
      const want = p.speed_hz || 1000000;
      let div = 2;
      while (div < 256 && bus / div > want) div *= 2;
      const act = bus / div;
      const spiMax = gd ? (gd.gdLine === 'F30x' ? 60e6 : 54e6) / 2 : 18e6;
      if (act > spiMax) errors.push({ code: 'SPI_SPEED', msg: `${inst} 时钟 ${act / 1e6} MHz 超过 ${gd ? 'GD32' : 'F1'} 的 ${spiMax / 1e6} MHz 上限` });
      if (act > want * 1.0001) warnings.push({ code: 'SPI_SPEED', msg: `${inst} 无法降到 ${want} Hz 以下，最低 ${act} Hz` });
      derived.spi[inst] = { bus_hz: bus, prescaler: div, actual_hz: act };
      if (p.dma_rx) addDma(`${inst}_RX`, inst);
      if (p.dma_tx) addDma(`${inst}_TX`, inst);
    } else if (t === 'pwm' || t === 'timer') {
      const inst = String(p.timer || p.inst || '').toUpperCase();
      const who = t === 'pwm' ? `${inst} 通道 ${p.channel} PWM` : `${inst} 定时中断`;
      if (!/^TIM[1-8]$/.test(inst)) { errors.push({ code: 'PERIPH', msg: `${who}：不认识的定时器 ${inst}` }); continue; }
      if (/^TIM[5-8]$/.test(inst) && chip.density !== 'HD') { errors.push({ code: 'PERIPH_HD', msg: `${inst} 只在大容量产品上有` }); continue; }
      if (inst === 'TIM4' && chip.density === 'LD') { errors.push({ code: 'PERIPH_LD', msg: `${chip.mcu} 没有 TIM4` }); continue; }
      if (/^TIM[67]$/.test(inst) && t === 'pwm') { errors.push({ code: 'TIM_BASIC', msg: `${inst} 是基本定时器，没有输出通道，不能输出 PWM` }); continue; }
      if (t === 'pwm') {
        if (!(p.channel >= 1 && p.channel <= 4)) { errors.push({ code: 'TIM_CH', msg: `${who}：通道号只能是 1~4` }); continue; }
        const g = afGroup(inst, { ['CH' + p.channel]: p.pin }, who);
        usePin(p.pin, `${inst}_CH${p.channel}`);
        if (!g && !AF[inst]) continue;
      }
      const f = p.freq_hz || (t === 'pwm' ? 1000 : 1000);
      const T = timers[inst] || (timers[inst] = { freq: f, who: [] });
      if (Math.abs(T.freq - f) > 1e-9) errors.push({ code: 'TIM_FREQ', msg: `${inst} 被「${T.who.join('、')}」用作 ${T.freq} Hz，「${who}」又要 ${f} Hz。同一个定时器的所有通道共用一个计数周期，频率必须相同；换一个定时器` });
      T.who.push(who);
      if (t === 'pwm') (T.channels = T.channels || []).push(p.channel);
      if (t === 'timer') addIrq(`${inst === 'TIM1' ? 'TIM1_UP' : inst}_IRQn`, p.irq, who);
    } else if (t === 'adc') {
      const inst = String(p.inst || 'ADC1').toUpperCase();
      const chs = [];
      for (const pin of p.pins || []) {
        const P2 = String(pin).toUpperCase();
        if (!(P2 in ADC_CH)) { errors.push({ code: 'ADC_PIN', msg: `${P2} 没有 ADC 通道（F1 的 ADC12 通道在 PA0~PA7、PB0~PB1、PC0~PC5）` }); continue; }
        usePin(P2, `${inst}_IN${ADC_CH[P2]}`);
        chs.push(ADC_CH[P2]);
      }
      if (!gd && MHZ.adc > 14) errors.push({ code: 'ADC_CLK', msg: `ADC 时钟 ${MHZ.adc} MHz 超过 14 MHz 上限，把 ADC 分频改大（72 MHz 时用 /6 → 12 MHz）` });
      if (chs.length > 1 && !p.dma && inst === 'ADC1') warnings.push({ code: 'ADC_SCAN', msg: `${inst} 扫描 ${chs.length} 个通道时建议用 DMA，否则每次转换都要及时读走数据，容易丢` });
      if (p.dma) { if (inst !== 'ADC1') errors.push({ code: 'DMA_NONE', msg: 'F1 只有 ADC1 能用 DMA（ADC2 没有 DMA 请求）' }); else addDma('ADC1', inst); }
      // 采样时间：239.5 周期 + 12.5 转换
      const conv = (239.5 + 12.5) / (MHZ.adc * 1e6);
      derived.adc[inst] = { channels: chs, adc_clock_mhz: MHZ.adc, max_rate_hz_per_ch_at_239_5: Math.floor(1 / (conv * Math.max(1, chs.length))) };
      if (p.sample_rate_hz && p.sample_rate_hz > derived.adc[inst].max_rate_hz_per_ch_at_239_5) warnings.push({ code: 'ADC_RATE', msg: `采样时间 239.5 周期时每个通道最多约 ${derived.adc[inst].max_rate_hz_per_ch_at_239_5} 次/秒，要 ${p.sample_rate_hz} 次/秒需要缩短采样时间（信号源阻抗要小）` });
    } else if (t === 'gpio') {
      usePin(p.pin, p.label || (p.mode === 'out' ? '输出' : p.mode === 'exti' ? '外部中断' : '输入'));
      if (p.mode === 'exti') {
        const n = +String(p.pin).slice(2);
        const other = P.find((q) => q !== p && q.type === 'gpio' && q.mode === 'exti' && +String(q.pin).slice(2) === n);
        if (other) errors.push({ code: 'EXTI_LINE', msg: `${p.pin} 和 ${other.pin} 都要用外部中断线 EXTI${n}。F1 每条中断线同一时间只能连一个端口的同号引脚` });
        addIrq(n <= 4 ? `EXTI${n}_IRQn` : n <= 9 ? 'EXTI9_5_IRQn' : 'EXTI15_10_IRQn', p.irq, `${p.pin} 外部中断`);
      }
    } else if (t === 'can') {
      if (chip.line !== '103') { errors.push({ code: 'PERIPH', msg: `${chip.mcu} 没有 CAN（只有 F103 有）` }); continue; }
      afGroup('CAN', { TX: p.tx, RX: p.rx }, 'CAN');
      usePin(p.tx, 'CAN_TX'); usePin(p.rx, 'CAN_RX');
      if (P.some((q) => q.type === 'usb')) errors.push({ code: 'CAN_USB', msg: 'F103 的 CAN 和 USB 共用 512 字节 SRAM，不能同时使用' });
    } else if (t === 'usb') {
      usePin('PA11', 'USB_DM'); usePin('PA12', 'USB_DP');
      if (!gd && Math.abs((MHZ.usb || 0) - 48) > 0.01) errors.push({ code: 'USB_CLK', msg: `USB 需要正好 48 MHz，当前 ${MHZ.usb} MHz（72 MHz 系统时钟用 1.5 分频）` });
    } else errors.push({ code: 'TYPE', msg: `不认识的资源类型 ${p.type}` });
  }

  // 定时器 PSC / ARR
  for (const [inst, T] of Object.entries(timers)) {
    const clkHz = timHz(inst);
    const c = calc.timer(clkHz, T.freq)[0];
    if (!c) { errors.push({ code: 'TIM_RANGE', msg: `${inst} 无法产生 ${T.freq} Hz（定时器时钟 ${clkHz / 1e6} MHz，16 位 PSC/ARR）` }); continue; }
    derived.timer[inst] = { clock_hz: clkHz, freq_hz: T.freq, psc: c.psc, arr: c.arr, actual_hz: +c.freq.toFixed(4), err_pct: +c.err.toFixed(4), pwm_steps: c.resolution, users: T.who };
    if (T.channels && c.resolution < 100) warnings.push({ code: 'PWM_RES', msg: `${inst} ${T.freq} Hz 时占空比只有 ${c.resolution} 级，调节会比较粗` });
  }
  for (const [inst, cand] of Object.entries(remaps)) { const g = cand[0]; if (g.remap && !derived.remap.includes(g.remap)) derived.remap.push(g.remap); derived.af = derived.af || {}; derived.af[inst] = g.remap || 'default'; }
  derived.dma = dma.map((d) => ({ request: d.req, dma: d.ctl, channel: d.ch, irq: d.ctl === 'DMA1' ? `DMA1_Channel${d.ch}_IRQn` : (d.ch >= 4 ? 'DMA2_Channel4_5_IRQn' : `DMA2_Channel${d.ch}_IRQn`), who: d.who }));
  // 中断优先级：同优先级提示
  const prs = derived.irq.filter((x) => x.pre != null);
  const sameTop = prs.filter((x) => x.pre === 0);
  if (sameTop.length > 1) notes.push(`${sameTop.map((x) => x.irq).join('、')} 都是最高抢占优先级 0，互相不能打断；耗时的中断不要放在最高级`);
  if (derived.irq.some((x) => x.pre === 0) && grp === 4) notes.push('HAL 默认 SysTick 优先级为 15（最低）：在高优先级中断里调用 HAL_Delay 会卡死');

  // Flash / RAM
  const mem = { flash_kb: chip.flashKB, ram_kb: chip.ramKB };
  if (plan.build && plan.build.flash_used != null) {
    mem.flash_used_kb = +(plan.build.flash_used / 1024).toFixed(1);
    mem.flash_pct = +(plan.build.flash_used / (chip.flashKB * 1024) * 100).toFixed(1);
    if (mem.flash_pct > 100) errors.push({ code: 'FLASH', msg: `程序 ${mem.flash_used_kb} KB 超过 Flash ${chip.flashKB} KB` });
    else if (mem.flash_pct > 85) warnings.push({ code: 'FLASH', msg: `Flash 已用 ${mem.flash_pct}%，余量不多` });
  }
  const ramUsed = (plan.build && plan.build.ram_used != null ? plan.build.ram_used : 0) + (plan.ram_buffers_bytes || 0);
  if (ramUsed) {
    mem.ram_used_kb = +(ramUsed / 1024).toFixed(1);
    mem.ram_pct = +(ramUsed / (chip.ramKB * 1024) * 100).toFixed(1);
    if (mem.ram_pct > 100) errors.push({ code: 'RAM', msg: `RAM 需要 ${mem.ram_used_kb} KB（含计划的缓冲区），超过 ${chip.ramKB} KB` });
    else if (mem.ram_pct > 80) warnings.push({ code: 'RAM', msg: `RAM 预计用到 ${mem.ram_pct}%，还要给栈留空间（默认 1 KB）` });
  }
  derived.memory = mem;
  derived.pins = Object.entries(used).map(([pin, use]) => ({ pin, use })).sort((a, b) => a.pin.localeCompare(b.pin, 'en', { numeric: true }));
  if (gd) notes.push(`${chip.mcu} 按 STM32F103 兼容的引脚、复用和 DMA 表检查；时钟按 GD32${gd.gdLine} 用户手册（最高 ${gd.limits.sys} MHz）。GD32 的库函数和 ST 不同（gpio_init、usart_baudrate_set 等），用 GD32 固件库时不要套用 HAL 代码`);
  return { ok: !errors.length, supported: true, chip, errors, warnings, notes: [...new Set(notes)], derived, source: gd ? `GD32${gd.gdLine} 用户手册（时钟、总线上限）；引脚、复用重映射、DMA1 请求表与 STM32F103 兼容（RM0008）` : 'RM0008（STM32F101/102/103 参考手册）：时钟第 7 章、复用重映射 9.3 节、DMA 请求表 13.3.7、NVIC 第 10 章；勘误 ES096' };
}

module.exports = { check, checkF1, gdChipOf, gdClock, chipOf, pinExists, AF, DMA1, DMA2, dmaChannelOf, dma2ChannelOf, ADC_CH };
