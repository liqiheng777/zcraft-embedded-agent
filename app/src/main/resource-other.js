'use strict';
/**
 * 1.28.0：资源检查——51 单片机、Arduino 板、ESP32 系列。
 *
 * 51（固定引脚，没有复用选择）：
 *   STC89C51/52、AT89S51/52（12T）；STC12C5A60S2；STC15F2K60S2 / STC15W4K32S4；STC8H / STC8G（可以 1T）。
 *   检查：引脚冲突、定时器被串口波特率占用、串口波特率的重装值和误差、定时器重装值、外部中断引脚、
 *   这颗芯片有没有 PWM / ADC / 第二串口。依据：STC89C52、STC12C5A60S2、STC15、STC8H 数据手册，8051 标准定时器 / 串口规则。
 * Arduino / ESP32（框架已封装初始化，不生成代码）：只检查引脚能力和冲突。
 *   Uno / Nano（ATmega328P）、Mega 2560：哪些脚能 PWM、模拟输入、外部中断，串口 / I2C / SPI 的固定引脚；
 *   ESP32：接 Flash 的 GPIO6~11 不能用、34~39 只能输入、启动配置脚（0 / 2 / 5 / 12 / 15）、ADC2 和 WiFi 不能同时用；
 *   ESP32-S3：GPIO26~32 接 Flash / PSRAM、33~37 在八线 PSRAM 型号上被占用、启动配置脚 0 / 3 / 45 / 46、USB 19 / 20；
 *   ESP32-C3：GPIO12~17 接 Flash、启动配置脚 2 / 8 / 9、USB 18 / 19、ADC2（GPIO5）不可靠。
 *   依据：Arduino 官方引脚图，ESP32 / ESP32-S3 / ESP32-C3 数据手册的"Strapping Pins"和"IO MUX"章节。
 */

/* ======================= 51 单片机 ======================= */
const C51 = {
  STC89: { name: 'STC89C5x / AT89S5x', t12only: true, t2: true, uart2: null, adc: null, pwm: null, irq: { INT0: 0, T0: 1, INT1: 2, T1: 3, UART1: 4, T2: 5 } },
  STC12: { name: 'STC12C5A60S2', t12only: false, t2: false, brt: true, uart2: { rx: 'P1.2', tx: 'P1.3' }, adc: ['P1.0', 'P1.1', 'P1.2', 'P1.3', 'P1.4', 'P1.5', 'P1.6', 'P1.7'], pwm: { CCP0: 'P1.3', CCP1: 'P1.4' }, irq: { INT0: 0, T0: 1, INT1: 2, T1: 3, UART1: 4, ADC: 5, PCA: 7, UART2: 8 } },
  STC15: { name: 'STC15F2K60S2 / STC15W4K32S4', t12only: false, t2: true, uart2: { rx: 'P1.0', tx: 'P1.1' }, uart1Alt: [['P3.6', 'P3.7'], ['P1.6', 'P1.7']], adc: ['P1.0', 'P1.1', 'P1.2', 'P1.3', 'P1.4', 'P1.5', 'P1.6', 'P1.7'], pwm: { CCP0: 'P1.1', CCP1: 'P1.0', CCP2: 'P3.7' }, irq: { INT0: 0, T0: 1, INT1: 2, T1: 3, UART1: 4, ADC: 5, PCA: 7, UART2: 8, T2: 12 } },
  STC8: { name: 'STC8H / STC8G', t12only: false, t2: true, uart2: { rx: 'P1.0', tx: 'P1.1' }, uart1Alt: [['P3.6', 'P3.7'], ['P1.6', 'P1.7'], ['P4.3', 'P4.4']], adc: ['P1.0', 'P1.1', 'P1.2', 'P1.3', 'P1.4', 'P1.5', 'P1.6', 'P1.7', 'P0.0', 'P0.1', 'P0.2', 'P0.3', 'P0.4', 'P0.5', 'P0.6'], pwm: 'enhanced', irq: { INT0: 0, T0: 1, INT1: 2, T1: 3, UART1: 4, ADC: 5, UART2: 8, T2: 12 } },
};
function c51Of(mcu) {
  const s = String(mcu || '').toUpperCase().replace(/\s+/g, '');
  if (/^(STC89|AT89|STC90|89C5)/.test(s)) return 'STC89';
  if (/^STC12/.test(s)) return 'STC12';
  if (/^(STC15|IAP15)/.test(s)) return 'STC15';
  if (/^STC8/.test(s)) return 'STC8';
  return null;
}
const pin51 = (p) => { const m = /^P([0-7])[._]?([0-7])$/.exec(String(p || '').toUpperCase()); return m ? `P${m[1]}.${m[2]}` : null; };

/** 8051 串口波特率：T1 方式 2（8 位自动重装）、T2 / BRT / STC 的 16 位自动重装 */
function baud51({ fosc, baud, gen = 'T1', t1x = 12, smod = 0 }) {
  if (gen === 'T1' || gen === 'BRT') {
    // T1 方式 2 和 STC12 的独立波特率发生器 BRT 都是 8 位自动重装：baud = 2^SMOD / 32 × fosc / (12 或 1) / (256 − TH1)
    const div = (32 / (smod ? 2 : 1)) * t1x;
    const n = Math.round(fosc / (div * baud));
    const reload = 256 - n;
    if (reload < 0 || reload > 255 || n < 1) return { ok: false };
    const actual = fosc / (div * n);
    return { ok: true, reload, reload_hex: '0x' + reload.toString(16).toUpperCase().padStart(2, '0'), actual, err: (actual - baud) / baud * 100, mode: `${gen === 'BRT' ? 'BRT 独立波特率发生器' : 'T1 方式 2'}，${t1x}T，SMOD=${smod}` };
  }
  // 16 位自动重装：1T 时 baud = fosc / 4 / (65536 − reload)；8052 的 T2：baud = fosc / 32 / (65536 − RCAP2)
  const div = gen === 'T2_8052' ? 32 : (t1x === 12 ? 48 : 4);
  const n = Math.round(fosc / (div * baud));
  const reload = 65536 - n;
  if (n < 1 || reload < 0) return { ok: false };
  const actual = fosc / (div * n);
  return { ok: true, reload, reload_hex: '0x' + reload.toString(16).toUpperCase().padStart(4, '0'), actual, err: (actual - baud) / baud * 100, mode: gen === 'T2_8052' ? 'T2 波特率发生器（8052）' : `${gen.replace('_16', '')} 16 位自动重装，${t1x}T` };
}
/** 8051 定时器周期：16 位，12T 或 1T */
function timer51({ fosc, freq_hz, tx = 12 }) {
  const n = Math.round(fosc / tx / freq_hz);
  if (n < 1 || n > 65536) return { ok: false, max_period_ms: +(65536 * tx / fosc * 1000).toFixed(3) };
  const reload = 65536 - n;
  const actual = fosc / tx / n;
  return { ok: true, reload, reload_hex: '0x' + reload.toString(16).toUpperCase().padStart(4, '0'), th: '0x' + (reload >> 8).toString(16).toUpperCase().padStart(2, '0'), tl: '0x' + (reload & 255).toString(16).toUpperCase().padStart(2, '0'), actual, err: (actual - freq_hz) / freq_hz * 100 };
}

function check51(plan, key) {
  const M = C51[key];
  const errors = [], warnings = [], notes = [];
  const fosc = plan.fosc_hz || (plan.clock && plan.clock.fosc_hz) || 11059200;
  // STC89 / AT89 只有 12T；STC12 / STC15 / STC8 可以设成 1T（生成的代码会设置 AUXR），默认按 1T，指定 t1x: 12 时按 12T
  const tx = M.t12only || plan.t1x === 12 ? 12 : 1;
  const used = {};
  const timersUsed = {};
  const derived = { fosc_hz: fosc, t1x: tx, uart: {}, timer: {}, irq: [], pins: [] };
  const usePin = (p, why) => {
    const q = pin51(p);
    if (!q) { errors.push({ code: 'PIN_MISSING', pin: p, msg: `${p} 不是 51 的引脚写法（应写成 P1.0 这样）` }); return; }
    if (used[q]) errors.push({ code: 'PIN_CONFLICT', pin: q, msg: `${q} 同时被用作「${used[q]}」和「${why}」` }); else used[q] = why;
  };
  const useTimer = (t, why) => {
    if (timersUsed[t]) errors.push({ code: 'TIM_CONFLICT', msg: `定时器 ${t} 已经${timersUsed[t]}，不能再${why}。换一个定时器${key === 'STC89' ? '' : '（STC12 有独立波特率发生器 BRT，STC15 / STC8 可以用 T2 给串口做波特率）'}` });
    else timersUsed[t] = why;
  };
  for (const p of plan.peripherals || []) {
    const t = String(p.type || '').toLowerCase();
    if (t === 'uart') {
      const inst = String(p.inst || 'UART1').toUpperCase();
      let rx, tx2;
      if (inst === 'UART1') {
        rx = pin51(p.rx) || 'P3.0'; tx2 = pin51(p.tx) || 'P3.1';
        const okPins = [['P3.0', 'P3.1'], ...(M.uart1Alt || [])];
        if (!okPins.some(([a, b]) => a === rx && b === tx2)) { errors.push({ code: 'AF_MISMATCH', msg: `${M.name} 的串口 1 只能在：${okPins.map(([a, b]) => `RXD=${a} TXD=${b}`).join('；')}` }); continue; }
        if (rx !== 'P3.0') notes.push(`串口 1 切换到 ${rx} / ${tx2}：要设置 P_SW1（AUXR1）的 S1_S 位`);
      } else if (inst === 'UART2') {
        if (!M.uart2) { errors.push({ code: 'PERIPH', msg: `${M.name} 只有一个串口` }); continue; }
        rx = M.uart2.rx; tx2 = M.uart2.tx;
      } else { errors.push({ code: 'PERIPH', msg: `不认识的串口 ${inst}` }); continue; }
      usePin(rx, `${inst} RXD`); usePin(tx2, `${inst} TXD`);
      const baud = p.baud || 9600;
      // 默认：STC89 / STC12 的串口 1 用 T1 方式 2；STC15 / STC8 的串口 1 用 T1（16 位自动重装），串口 2 只能用 T2；STC12 的串口 2 用 BRT
      let gen = String(p.baud_timer || (inst === 'UART2' ? (key === 'STC12' ? 'BRT' : 'T2') : (key === 'STC15' || key === 'STC8' ? 'T1_16' : 'T1'))).toUpperCase();
      if (gen === 'T1' && (key === 'STC15' || key === 'STC8')) gen = 'T1_16';
      if (inst === 'UART2' && key !== 'STC12' && gen !== 'T2') { warnings.push({ code: 'BAUD_GEN', msg: `${M.name} 的串口 2 只能用 T2 做波特率发生器，已按 T2 计算` }); gen = 'T2'; }
      if (gen === 'T2' && key === 'STC89') gen = 'T2_8052';
      if (gen !== 'BRT') useTimer(gen === 'T2_8052' ? 'T2' : gen === 'T1_16' ? 'T1' : gen, `给 ${inst} 产生波特率`);
      let b = baud51({ fosc, baud, gen, t1x: tx, smod: p.smod ? 1 : 0 });
      if (b.ok && (gen === 'T1' || gen === 'BRT') && Math.abs(b.err) > 1 && !p.smod) { const b2 = baud51({ fosc, baud, gen, t1x: tx, smod: 1 }); if (b2.ok && Math.abs(b2.err) < Math.abs(b.err)) { b = b2; notes.push(`${inst} 打开 SMOD（波特率加倍）误差更小，已按 SMOD=1 计算`); } }
      if (!b.ok) { errors.push({ code: 'BAUD_ERR', msg: `${inst} 在 ${fosc / 1e6} MHz 下用 ${gen} 产生不了 ${baud} 波特` }); continue; }
      derived.uart[inst] = { rx, tx: tx2, baud, generator: gen, reload: b.reload_hex, actual: Math.round(b.actual), err_pct: +b.err.toFixed(3), mode: b.mode, irq: M.irq[inst] };
      if (Math.abs(b.err) > 2.5) errors.push({ code: 'BAUD_ERR', msg: `${inst} ${baud} 波特率误差 ${b.err.toFixed(2)}%（${b.mode}，重装值 ${b.reload_hex}），超过 2.5%，通信会出错。${fosc === 12e6 ? '12 MHz 晶振做 9600 以上的波特率误差大，换 11.0592 MHz 晶振' : '换晶振或换波特率'}` });
      else if (Math.abs(b.err) > 1) warnings.push({ code: 'BAUD_ERR', msg: `${inst} ${baud} 波特率误差 ${b.err.toFixed(2)}%，对端误差同向时可能出错` });
      derived.irq.push({ irq: inst, num: M.irq[inst] });
    } else if (t === 'timer') {
      const T = String(p.timer || p.inst || 'T0').toUpperCase().replace(/^TIM(ER)?/, 'T');
      if (!/^T[012]$/.test(T) || (T === 'T2' && !M.t2)) { errors.push({ code: 'PERIPH', msg: `${M.name} 没有定时器 ${T}` }); continue; }
      useTimer(T, '做定时中断');
      const r = timer51({ fosc, freq_hz: p.freq_hz || 1000, tx });
      if (!r.ok) { errors.push({ code: 'TIM_RANGE', msg: `${T} 16 位定时器在 ${fosc / 1e6} MHz、${tx}T 下最长 ${r.max_period_ms} ms，产生不了 ${p.freq_hz} Hz。在中断里计数（例如 1 ms 中断计 500 次 = 500 ms）` }); continue; }
      derived.timer[T] = { freq_hz: p.freq_hz || 1000, reload: r.reload_hex, th: r.th, tl: r.tl, actual_hz: +r.actual.toFixed(4), err_pct: +r.err.toFixed(4), irq: M.irq[T] };
      if (Math.abs(r.err) > 0.5) warnings.push({ code: 'TIM_ERR', msg: `${T} ${p.freq_hz} Hz 实际 ${r.actual.toFixed(3)} Hz，误差 ${r.err.toFixed(2)}%` });
      if (key === 'STC89' && T !== 'T2') notes.push(`${T} 在 STC89 上没有 16 位自动重装：中断里要重新装 TH${T[1]} = ${r.th}、TL${T[1]} = ${r.tl}（中断响应会让周期略长）`);
    } else if (t === 'gpio') {
      const q = pin51(p.pin);
      usePin(p.pin, p.label || (p.mode === 'exti' ? '外部中断' : p.mode === 'out' ? '输出' : '输入'));
      if (p.mode === 'exti') {
        const name = q === 'P3.2' ? 'INT0' : q === 'P3.3' ? 'INT1' : null;
        if (!name) errors.push({ code: 'EXTI_PIN', msg: `${q} 不是外部中断脚：51 的 INT0 是 P3.2，INT1 是 P3.3${key === 'STC15' || key === 'STC8' ? '（STC15 / STC8 另有 INT2~INT4：P3.6、P3.7、P3.0，只能下降沿）' : ''}` });
        else derived.irq.push({ irq: name, num: M.irq[name] });
      }
      if (q && /^P0\./.test(q) && key === 'STC89' && p.mode === 'out') warnings.push({ code: 'PIN_P0', msg: `${q}：STC89 / AT89 的 P0 口是开漏的，输出高电平要外接上拉电阻（10 kΩ 排阻）` });
    } else if (t === 'pwm') {
      if (!M.pwm) { errors.push({ code: 'PERIPH', msg: `${M.name} 没有硬件 PWM。可以用定时器中断软件模拟（频率不高、占 CPU）` }); continue; }
      if (M.pwm === 'enhanced') { usePin(p.pin, 'PWM'); notes.push('STC8H 的高级 PWM（PWMA / PWMB）引脚可以切换，请按数据手册的 PWMx_PS 寄存器核对选的引脚'); continue; }
      const ccp = Object.entries(M.pwm).find(([, pin]) => pin === pin51(p.pin));
      if (!ccp) { errors.push({ code: 'AF_MISMATCH', msg: `${M.name} 的 PCA PWM 只在：${Object.entries(M.pwm).map(([k, v]) => `${k}=${v}`).join('、')}` }); continue; }
      usePin(p.pin, `PCA ${ccp[0]} PWM`);
    } else if (t === 'adc') {
      if (!M.adc) { errors.push({ code: 'PERIPH', msg: `${M.name} 没有 ADC。要测电压请外接 ADC 芯片（例如 PCF8591、ADS1115）` }); continue; }
      for (const pin of p.pins || []) {
        const q = pin51(pin);
        if (!M.adc.includes(q)) errors.push({ code: 'ADC_PIN', msg: `${pin} 不是 ${M.name} 的 ADC 输入，可用：${M.adc.join('、')}` }); else usePin(q, 'ADC 输入');
      }
      notes.push('用作 ADC 的引脚要设成高阻输入（P1ASF / P1M0 / P1M1），否则读数不准');
    } else errors.push({ code: 'TYPE', msg: `51 单片机的资源检查不支持「${p.type}」` });
  }
  if (fosc === 12e6 && Object.values(derived.uart).some((u) => u.generator === 'T1' && u.baud > 4800)) notes.push('12 MHz 晶振配 T1 做串口，常用波特率都有误差；需要准确波特率请用 11.0592 MHz 晶振');
  derived.pins = Object.entries(used).map(([pin, use]) => ({ pin, use }));
  return { ok: !errors.length, supported: true, chip: { mcu: String(plan.mcu).toUpperCase(), family: '51', name: M.name, t: tx === 1 ? '1T' : '12T' }, errors, warnings, notes: [...new Set(notes)], derived, source: `${M.name} 数据手册；8051 定时器 / 串口方式 2 的标准公式` };
}

/* ======================= Arduino 板 ======================= */
const BOARDS = {
  uno: { name: 'Arduino Uno / Nano（ATmega328P）', digital: 14, analog: ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'], analogOnly: [], pwm: [3, 5, 6, 9, 10, 11], ints: [2, 3], serial: { Serial: [0, 1] }, i2c: ['A4', 'A5'], spi: [10, 11, 12, 13], led: 13 },
  nano: { name: 'Arduino Nano（ATmega328P）', digital: 14, analog: ['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'], analogOnly: ['A6', 'A7'], pwm: [3, 5, 6, 9, 10, 11], ints: [2, 3], serial: { Serial: [0, 1] }, i2c: ['A4', 'A5'], spi: [10, 11, 12, 13], led: 13 },
  mega: { name: 'Arduino Mega 2560', digital: 54, analog: Array.from({ length: 16 }, (_, i) => 'A' + i), analogOnly: [], pwm: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 44, 45, 46], ints: [2, 3, 18, 19, 20, 21], serial: { Serial: [0, 1], Serial1: [19, 18], Serial2: [17, 16], Serial3: [15, 14] }, i2c: [20, 21], spi: [50, 51, 52, 53], led: 13 },
};
function boardOf(mcu) {
  const s = String(mcu || '').toUpperCase().replace(/[\s_-]+/g, '');
  if (/^ESP32S3/.test(s)) return 'esp32s3';
  if (/^ESP32C3/.test(s)) return 'esp32c3';
  if (/^ESP32(WROOM|WROVER|DEVKIT|D0WD|PICO)?/.test(s) && !/^ESP32[SCH]\d/.test(s)) return 'esp32';
  if (/MEGA2560|ARDUINOMEGA|^MEGA$/.test(s)) return 'mega';
  if (/NANO/.test(s)) return 'nano';
  if (/UNO|ATMEGA328|ARDUINO/.test(s)) return 'uno';
  return null;
}
function checkArduino(plan, key) {
  const B = BOARDS[key];
  const errors = [], warnings = [], notes = [];
  const used = {};
  const norm = (p) => { const s = String(p).toUpperCase().replace(/^D/, ''); return /^A\d+$/.test(s) ? s : /^\d+$/.test(s) ? +s : null; };
  const exists = (p) => (typeof p === 'number' ? p >= 0 && p < B.digital : B.analog.includes(p));
  const use = (p0, why, cap) => {
    const p = norm(p0);
    if (p === null || !exists(p)) { errors.push({ code: 'PIN_MISSING', pin: p0, msg: `${B.name} 上没有引脚 ${p0}` }); return null; }
    if (cap === 'pwm' && !B.pwm.includes(p)) errors.push({ code: 'PIN_CAP', pin: p0, msg: `${p0} 不能输出 PWM（analogWrite）。${B.name} 的 PWM 脚：${B.pwm.join('、')}` });
    if (cap === 'analog' && !B.analog.includes(p)) errors.push({ code: 'PIN_CAP', pin: p0, msg: `${p0} 不是模拟输入。${B.name} 的模拟输入：${B.analog.join('、')}` });
    if (cap === 'int' && !B.ints.includes(p)) errors.push({ code: 'PIN_CAP', pin: p0, msg: `${p0} 不支持 attachInterrupt。${B.name} 的外部中断脚：${B.ints.join('、')}` });
    if ((cap === 'out' || cap === 'pwm' || cap === 'int') && B.analogOnly.includes(p)) errors.push({ code: 'PIN_CAP', pin: p0, msg: `${p0} 只能做模拟输入，不能当数字脚` });
    if ((p === 0 || p === 1) && !/Serial\b|串口/.test(why)) warnings.push({ code: 'PIN_SERIAL', pin: p0, msg: `D${p} 是 USB 串口（Serial）的${p === 0 ? 'RX' : 'TX'}，接了别的器件会影响上传程序和串口打印（${why}）` });
    if (used[p]) errors.push({ code: 'PIN_CONFLICT', pin: p0, msg: `${p0} 同时被用作「${used[p]}」和「${why}」` }); else used[p] = why;
    return p;
  };
  for (const q of plan.peripherals || []) {
    const t = String(q.type || '').toLowerCase();
    if (t === 'pwm') use(q.pin, 'PWM', 'pwm');
    else if (t === 'adc') for (const p of q.pins || []) use(p, '模拟输入', 'analog');
    else if (t === 'gpio') use(q.pin, q.label || (q.mode === 'exti' ? '外部中断' : q.mode === 'out' ? '输出' : '输入'), q.mode === 'exti' ? 'int' : q.mode === 'out' ? 'out' : 'in');
    else if (t === 'i2c') { use(B.i2c[0], 'I2C SDA'); use(B.i2c[1], 'I2C SCL'); if (q.sda || q.scl) notes.push(`${B.name} 的硬件 I2C 固定在 SDA=${B.i2c[0]}、SCL=${B.i2c[1]}`); }
    else if (t === 'spi') { const [ss, mosi, miso, sck] = B.spi; use(mosi, 'SPI MOSI'); use(miso, 'SPI MISO'); use(sck, 'SPI SCK'); if (q.cs) use(q.cs, 'SPI 片选'); else notes.push(`SPI 的 SS（${ss}）即使不用作片选也要设成输出，否则主机模式会失效`); }
    else if (t === 'uart') {
      const inst = q.inst || 'Serial';
      const pins = B.serial[inst];
      if (!pins) { errors.push({ code: 'PERIPH', msg: `${B.name} 没有 ${inst}${key !== 'mega' ? '；要第二个串口用 SoftwareSerial（波特率建议不超过 57600）' : ''}` }); continue; }
      use(pins[0], `${inst} RX（串口）`); use(pins[1], `${inst} TX（串口）`);
    } else errors.push({ code: 'TYPE', msg: `Arduino 的资源检查不支持「${q.type}」` });
  }
  if (used[B.led] !== undefined) notes.push(`D${B.led} 板上接了 LED，当输入用时读数会受影响`);
  return { ok: !errors.length, supported: true, chip: { mcu: String(plan.mcu), family: 'arduino', name: B.name }, errors, warnings, notes, derived: { pins: Object.entries(used).map(([pin, use]) => ({ pin: /^\d+$/.test(pin) ? 'D' + pin : pin, use })) }, source: 'Arduino 官方引脚图（Uno Rev3、Nano、Mega 2560 Rev3）' };
}

/* ======================= ESP32 系列 ======================= */
const ESP = {
  esp32: {
    name: 'ESP32（ESP32-WROOM / DevKit）', gpios: [0, 1, 2, 3, 4, 5, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33, 34, 35, 36, 37, 38, 39, 6, 7, 8, 9, 10, 11],
    flash: [6, 7, 8, 9, 10, 11], inputOnly: [34, 35, 36, 37, 38, 39], strap: { 0: '上电时低电平进入下载模式', 2: '下载模式时必须为低或悬空', 5: '影响 SDIO 时序', 12: '上电时高电平会把 Flash 电压设成 1.8 V，3.3 V Flash 的模块会起不来', 15: '上电时低电平会关闭启动日志' },
    adc1: [32, 33, 34, 35, 36, 37, 38, 39], adc2: [0, 2, 4, 12, 13, 14, 15, 25, 26, 27], console: [1, 3], usb: [], psram: [16, 17], dac: [25, 26],
    src: 'ESP32 数据手册第 2.4 节（Strapping Pins）、技术参考手册 IO MUX 章节',
  },
  esp32s3: {
    name: 'ESP32-S3', gpios: [...Array.from({ length: 22 }, (_, i) => i), ...Array.from({ length: 23 }, (_, i) => 26 + i)],
    flash: [26, 27, 28, 29, 30, 31, 32], octalPsram: [33, 34, 35, 36, 37], inputOnly: [], strap: { 0: '上电时低电平进入下载模式', 3: 'JTAG 信号源选择', 45: '上电时决定 Flash / PSRAM 电压（VDD_SPI）', 46: '下载模式时必须为低' },
    adc1: Array.from({ length: 10 }, (_, i) => i + 1), adc2: Array.from({ length: 10 }, (_, i) => i + 11), console: [43, 44], usb: [19, 20],
    src: 'ESP32-S3 数据手册第 2.6 节（Strapping Pins）、技术参考手册 IO MUX 章节',
  },
  esp32c3: {
    name: 'ESP32-C3', gpios: Array.from({ length: 22 }, (_, i) => i),
    flash: [12, 13, 14, 15, 16, 17], inputOnly: [], strap: { 2: '上电时必须为高', 8: '下载模式时必须为高', 9: '上电时低电平进入下载模式（板上 BOOT 键）' },
    adc1: [0, 1, 2, 3, 4], adc2: [5], console: [20, 21], usb: [18, 19],
    src: 'ESP32-C3 数据手册第 2.4 节（Strapping Pins）',
  },
};
function checkEsp(plan, key) {
  const E = ESP[key];
  const errors = [], warnings = [], notes = [];
  const used = {};
  const wifi = plan.wifi !== false && plan.wireless !== false;
  const num = (p) => { const m = /^(?:GPIO|IO|D)?(\d{1,2})$/i.exec(String(p).trim()); return m ? +m[1] : null; };
  const use = (p0, why, cap) => {
    const p = num(p0);
    if (p === null || !E.gpios.includes(p)) { errors.push({ code: 'PIN_MISSING', pin: p0, msg: `${E.name} 没有 GPIO${p0}` }); return null; }
    if (E.flash.includes(p)) errors.push({ code: 'PIN_FLASH', pin: p0, msg: `GPIO${p} 接着模组里的 Flash${key === 'esp32s3' ? ' / PSRAM' : ''}，用了会死机或无法启动（${why}）` });
    if (E.octalPsram && E.octalPsram.includes(p)) warnings.push({ code: 'PIN_PSRAM', pin: p0, msg: `GPIO${p} 在带八线 PSRAM 的型号（例如 N8R8、N16R8）上被 PSRAM 占用，不能用；四线 PSRAM 和无 PSRAM 的型号可以用（${why}）` });
    if (E.psram && E.psram.includes(p)) warnings.push({ code: 'PIN_PSRAM', pin: p0, msg: `GPIO${p} 在 WROVER（带 PSRAM）模组上被 PSRAM 占用（${why}）` });
    if (cap !== 'in' && cap !== 'analog' && E.inputOnly.includes(p)) errors.push({ code: 'PIN_INPUT_ONLY', pin: p0, msg: `GPIO${p} 只能输入（34~39 没有输出驱动，也没有内部上下拉），不能用作 ${why}` });
    if (cap === 'in' && E.inputOnly.includes(p) && /上拉|按键|按钮/.test(why)) warnings.push({ code: 'PIN_NO_PULL', pin: p0, msg: `GPIO${p} 没有内部上下拉，接按键要外接上拉电阻` });
    if (E.strap[p] !== undefined) (p === 12 && key === 'esp32' ? errors : warnings).push({ code: 'PIN_STRAP', pin: p0, msg: `GPIO${p} 是启动配置脚（${E.strap[p]}）。外接电路不要在上电瞬间改变它的电平（${why}）${p === 12 && key === 'esp32' ? '；确实要用的话，先用 espefuse 把 Flash 电压固定成 3.3 V' : ''}` });
    if (cap === 'analog') {
      if (E.adc2.includes(p) && wifi) errors.push({ code: 'ADC2_WIFI', pin: p0, msg: `GPIO${p} 属于 ADC2，打开 WiFi 后 ADC2 不能用（读数失败）。换 ADC1 的引脚：${E.adc1.join('、')}` });
      else if (!E.adc1.includes(p) && !E.adc2.includes(p)) errors.push({ code: 'ADC_PIN', pin: p0, msg: `GPIO${p} 不能做模拟输入。ADC1：${E.adc1.join('、')}` });
      if (key === 'esp32c3' && p === 5) warnings.push({ code: 'ADC2', pin: p0, msg: 'ESP32-C3 的 ADC2（GPIO5）官方说明不可靠，建议用 ADC1（GPIO0~4）' });
    }
    if (cap === 'dac' && !(E.dac || []).includes(p)) errors.push({ code: 'PIN_CAP', pin: p0, msg: `GPIO${p} 没有 DAC。${E.dac ? 'DAC 只在 GPIO25、26' : `${E.name} 没有 DAC`}` });
    if (E.console.includes(p) && !/串口0|UART0|Serial\b/.test(why)) warnings.push({ code: 'PIN_CONSOLE', pin: p0, msg: `GPIO${p} 是默认串口（UART0）的${p === E.console[0] ? ' TX' : ' RX'}，用于下载和打印日志，接了别的器件会互相干扰（${why}）` });
    if (E.usb.includes(p)) warnings.push({ code: 'PIN_USB', pin: p0, msg: `GPIO${p} 是 USB 的 D${p === E.usb[0] ? '−' : '+'}；用了它，板子上的 USB 口就不能下载和打印日志（${why}）` });
    if (used[p]) errors.push({ code: 'PIN_CONFLICT', pin: p0, msg: `GPIO${p} 同时被用作「${used[p]}」和「${why}」` }); else used[p] = why;
    return p;
  };
  for (const q of plan.peripherals || []) {
    const t = String(q.type || '').toLowerCase();
    if (t === 'pwm') use(q.pin, 'PWM（LEDC）', 'out');
    else if (t === 'adc') for (const p of q.pins || []) use(p, '模拟输入', 'analog');
    else if (t === 'dac') use(q.pin, 'DAC', 'dac');
    else if (t === 'gpio') use(q.pin, q.label || (q.mode === 'exti' ? '外部中断' : q.mode === 'out' ? '输出' : '输入'), q.mode === 'out' ? 'out' : 'in');
    else if (t === 'i2c') { use(q.sda || (key === 'esp32' ? 21 : key === 'esp32s3' ? 8 : 8), 'I2C SDA', 'out'); use(q.scl || (key === 'esp32' ? 22 : key === 'esp32s3' ? 9 : 9), 'I2C SCL', 'out'); }
    else if (t === 'spi') { use(q.sck, 'SPI SCK', 'out'); use(q.mosi, 'SPI MOSI', 'out'); if (q.miso) use(q.miso, 'SPI MISO', 'in'); if (q.cs) use(q.cs, 'SPI 片选', 'out'); }
    else if (t === 'uart') { const inst = String(q.inst || 'UART1').toUpperCase(); use(q.tx, `${inst} TX`, 'out'); use(q.rx, `${inst} RX`, 'in'); if (inst === 'UART0') notes.push('UART0 用于下载和打印日志，一般不要给外设用'); }
    else if (t === 'can') { use(q.tx, 'TWAI（CAN）TX', 'out'); use(q.rx, 'TWAI（CAN）RX', 'in'); notes.push('ESP32 的 CAN 控制器（TWAI）需要外接 CAN 收发器（例如 SN65HVD230）'); }
    else errors.push({ code: 'TYPE', msg: `${E.name} 的资源检查不支持「${q.type}」` });
  }
  notes.push(`${E.name} 的外设（UART / I2C / SPI / PWM）可以通过 GPIO 矩阵接到大部分引脚上，这里只检查引脚本身的限制`);
  return { ok: !errors.length, supported: true, chip: { mcu: String(plan.mcu), family: 'esp32', name: E.name, wifi }, errors, warnings, notes, derived: { pins: Object.entries(used).map(([pin, use]) => ({ pin: 'GPIO' + pin, use })) }, source: E.src };
}

function check(plan) {
  const mcu = plan && plan.mcu;
  const k51 = c51Of(mcu);
  if (k51) return check51(plan, k51);
  const b = boardOf(mcu);
  if (b && BOARDS[b]) return checkArduino(plan, b);
  if (b && ESP[b]) return checkEsp(plan, b);
  return null;
}

module.exports = { check, check51, checkArduino, checkEsp, c51Of, boardOf, baud51, timer51, C51, BOARDS, ESP };
