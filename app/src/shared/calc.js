/**
 * 嵌入式常用计算（主进程工具与界面计算器共用）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZCalc = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** 定时器：给定定时器时钟和目标频率，找 PSC/ARR 组合（16 位） */
  function timer(clockHz, targetHz, opts) {
    opts = opts || {};
    var maxArr = opts.bits32 ? 4294967295 : 65535;
    var out = [];
    if (!(clockHz > 0 && targetHz > 0)) return out;
    var total = clockHz / targetHz;                 // (PSC+1)*(ARR+1)
    var seen = {};
    for (var psc = 0; psc <= 65535; psc++) {
      var arrF = total / (psc + 1) - 1;
      if (arrF > maxArr) continue;
      if (arrF < 1) break;
      [Math.floor(arrF), Math.ceil(arrF)].forEach(function (arr) {
        if (arr < 1 || arr > maxArr) return;
        var key = psc + '_' + arr;
        if (seen[key]) return;
        seen[key] = 1;
        var f = clockHz / ((psc + 1) * (arr + 1));
        out.push({ psc: psc, arr: arr, freq: f, err: (f - targetHz) / targetHz * 100, resolution: arr + 1 });
      });
      if (out.length > 4000) break;
    }
    // 优先：误差小、PWM 分辨率高、数字整齐
    out.sort(function (a, b) {
      var ea = Math.abs(a.err), eb = Math.abs(b.err);
      if (Math.abs(ea - eb) > 1e-9) return ea - eb;
      if (a.resolution !== b.resolution) return b.resolution - a.resolution;
      var na = (a.psc + 1) % 10 === 0 && (a.arr + 1) % 10 === 0 ? 0 : 1;
      var nb = (b.psc + 1) % 10 === 0 && (b.arr + 1) % 10 === 0 ? 0 : 1;
      return na - nb;
    });
    return out.slice(0, 8);
  }

  /** STM32 USART 波特率（16 倍过采样）：BRR = fck / baud */
  function stm32Baud(pclkHz, baud) {
    var div = pclkHz / baud;
    var mant = Math.floor(div / 16);
    var frac = Math.round((div / 16 - mant) * 16);
    if (frac === 16) { mant += 1; frac = 0; }
    var actual = pclkHz / (16 * (mant + frac / 16));
    return { brr: '0x' + ((mant << 4) | frac).toString(16).toUpperCase(), mantissa: mant, fraction: frac, actual: actual, err: (actual - baud) / baud * 100 };
  }

  /** 51 单片机定时器 1 方式 2 产生波特率；smod=1 波特率加倍；t1x12：1T 模式（STC 新系列） */
  function c51Baud(foscHz, baud, smod, t1x12) {
    var div = t1x12 ? 1 : 12;
    var k = smod ? 2 : 1;
    var th1 = 256 - (k * foscHz) / (32 * div * baud);
    var th1r = Math.round(th1);
    if (th1r < 0 || th1r > 255) return { ok: false };
    var actual = (k * foscHz) / (32 * div * (256 - th1r));
    return { ok: true, th1: '0x' + th1r.toString(16).toUpperCase().padStart(2, '0'), th1Dec: th1r, actual: actual, err: (actual - baud) / baud * 100 };
  }

  /** 51 定时器方式 1（16 位）定时初值 */
  function c51Timer(foscHz, us, t1x12) {
    var div = t1x12 ? 1 : 12;
    var counts = Math.round(us * foscHz / div / 1e6);
    if (counts > 65536 || counts < 1) return { ok: false, maxUs: 65536 * div / foscHz * 1e6 };
    var init = 65536 - counts;
    return { ok: true, th: '0x' + (init >> 8).toString(16).toUpperCase().padStart(2, '0'), tl: '0x' + (init & 0xFF).toString(16).toUpperCase().padStart(2, '0'), init: init, actualUs: counts * div / foscHz * 1e6 };
  }

  /** ADC 换算 */
  function adc(raw, bits, vref, divRatio) {
    var max = Math.pow(2, bits) - 1;
    var v = raw / max * vref;
    return { voltage: v, input: v * (divRatio || 1), lsb: vref / max };
  }

  /** 分压：Vout = Vin * R2/(R1+R2) */
  function divider(vin, r1, r2) {
    return vin * r2 / (r1 + r2);
  }

  /** LED 限流电阻 */
  function ledResistor(vcc, vf, ma) {
    var r = (vcc - vf) / (ma / 1000);
    var e24 = [10, 11, 12, 13, 15, 16, 18, 20, 22, 24, 27, 30, 33, 36, 39, 43, 47, 51, 56, 62, 68, 75, 82, 91];
    var exp = Math.pow(10, Math.floor(Math.log10(r)) - 1);
    var std = e24.map(function (x) { return x * exp; }).concat(e24.map(function (x) { return x * exp * 10; }));
    var pick = std.filter(function (x) { return x >= r; })[0] || r;
    return { exact: r, standard: pick, power_mw: (ma / 1000) * (ma / 1000) * pick * 1000 };
  }

  function parseBytes(s) {
    s = String(s).trim();
    var hex = s.replace(/0x/gi, '').replace(/[\s,]/g, '');
    if (/^[0-9a-fA-F]+$/.test(hex) && hex.length % 2 === 0 && /[\s,]|0x/i.test(s + ' ')) {
      var arr = [];
      for (var i = 0; i < hex.length; i += 2) arr.push(parseInt(hex.substr(i, 2), 16));
      return arr;
    }
    return Array.prototype.map.call(unescape(encodeURIComponent(s)), function (c) { return c.charCodeAt(0); });
  }

  function crc16Modbus(bytes) {
    var crc = 0xFFFF;
    bytes.forEach(function (b) {
      crc ^= b;
      for (var i = 0; i < 8; i++) crc = (crc & 1) ? ((crc >>> 1) ^ 0xA001) : (crc >>> 1);
    });
    return crc & 0xFFFF;
  }

  function crc16Ccitt(bytes) {   // CRC-16/CCITT-FALSE，初值 0xFFFF
    var crc = 0xFFFF;
    bytes.forEach(function (b) {
      crc ^= b << 8;
      for (var i = 0; i < 8; i++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
      crc &= 0xFFFF;
    });
    return crc;
  }

  function crc8(bytes) {         // CRC-8（多项式 0x07）
    var crc = 0;
    bytes.forEach(function (b) {
      crc ^= b;
      for (var i = 0; i < 8; i++) crc = (crc & 0x80) ? ((crc << 1) ^ 0x07) & 0xFF : (crc << 1) & 0xFF;
    });
    return crc;
  }

  function crc32(bytes) {
    var crc = 0xFFFFFFFF;
    bytes.forEach(function (b) {
      crc ^= b;
      for (var i = 0; i < 8; i++) crc = (crc & 1) ? ((crc >>> 1) ^ 0xEDB88320) : (crc >>> 1);
    });
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function checksums(input) {
    var b = parseBytes(input);
    var sum = b.reduce(function (a, x) { return a + x; }, 0);
    var xor = b.reduce(function (a, x) { return a ^ x; }, 0);
    var hex = function (n, w) { return '0x' + n.toString(16).toUpperCase().padStart(w, '0'); };
    var m = crc16Modbus(b);
    return {
      bytes: b.length,
      sum8: hex(sum & 0xFF, 2), xor8: hex(xor, 2),
      crc8: hex(crc8(b), 2),
      crc16_modbus: hex(m, 4) + '（发送顺序低字节在前：' + hex(m & 0xFF, 2).slice(2) + ' ' + hex(m >> 8, 2).slice(2) + '）',
      crc16_ccitt: hex(crc16Ccitt(b), 4),
      crc32: hex(crc32(b), 8),
    };
  }

  /**
   * STM32F1（F101/F102/F103，非互联型）时钟树计算。
   * 依据 RM0008 第 7 章：PLL 输入 HSI/2 或 HSE（可 /2），PLLMUL 2~16，SYSCLK ≤ 72 MHz，
   * APB1 ≤ 36 MHz，APB 分频不为 1 时定时器时钟 ×2，ADC ≤ 14 MHz，USB 需要 48 MHz。
   */
  function stm32f1Clock(o) {
    o = o || {};
    const M = 1e6;
    const src = o.sysclk_src || 'pll';            // hsi | hse | pll
    const pllSrc = o.pll_src || 'hse';             // hsi_div2 | hse | hse_div2
    const hse = +o.hse_hz || 8 * M;
    const mul = +o.pllmul || 9;
    const ahb = +o.ahb_div || 1, apb1 = +o.apb1_div || 2, apb2 = +o.apb2_div || 1, adcDiv = +o.adc_div || 6;
    const usbDiv = o.usb_div === undefined ? 1.5 : +o.usb_div;
    const errors = [], warnings = [];
    const okDiv = (v, list, name) => { if (list.indexOf(v) < 0) errors.push(name + ' 只能是 ' + list.join(' / ')); };
    okDiv(ahb, [1, 2, 4, 8, 16, 64, 128, 256, 512], 'AHB 分频');
    okDiv(apb1, [1, 2, 4, 8, 16], 'APB1 分频');
    okDiv(apb2, [1, 2, 4, 8, 16], 'APB2 分频');
    okDiv(adcDiv, [2, 4, 6, 8], 'ADC 分频');
    if (src !== 'hsi' && (hse < 4 * M || hse > 16 * M)) errors.push('HSE 晶振范围 4~16 MHz（当前 ' + hse / M + ' MHz）');
    if (mul < 2 || mul > 16 || mul !== Math.round(mul)) errors.push('PLLMUL 只能是 2~16 的整数');
    const pllIn = pllSrc === 'hsi_div2' ? 4 * M : pllSrc === 'hse_div2' ? hse / 2 : hse;
    const pll = pllIn * mul;
    const sys = src === 'hsi' ? 8 * M : src === 'hse' ? hse : pll;
    if (src === 'pll' && pll > 72 * M) errors.push('PLL 输出 ' + pll / M + ' MHz 超过 72 MHz 上限');
    if (src === 'pll' && pllSrc === 'hsi_div2' && pll > 64 * M) errors.push('PLL 用 HSI/2 作输入时最高 64 MHz');
    const hclk = sys / ahb, p1 = hclk / apb1, p2 = hclk / apb2;
    if (p1 > 36 * M) errors.push('APB1（PCLK1）' + p1 / M + ' MHz 超过 36 MHz 上限：把 APB1 分频改大');
    if (p2 > 72 * M) errors.push('APB2（PCLK2）超过 72 MHz');
    const tim1 = apb1 === 1 ? p1 : p1 * 2, tim2 = apb2 === 1 ? p2 : p2 * 2;
    const adc = p2 / adcDiv;
    if (adc > 14 * M) errors.push('ADC 时钟 ' + (adc / M).toFixed(2) + ' MHz 超过 14 MHz：ADC 分频改大');
    const usb = src === 'pll' ? pll / usbDiv : 0;
    const usbOk = Math.abs(usb - 48 * M) < 1;
    if (o.need_usb && !usbOk) errors.push('USB 需要 48 MHz，当前 PLL/' + usbDiv + ' = ' + (usb / M).toFixed(2) + ' MHz');
    const latency = hclk <= 24 * M ? 0 : hclk <= 48 * M ? 1 : 2;
    if (apb1 !== 1) warnings.push('APB1 分频不为 1，TIM2~TIM7 的时钟是 PCLK1 × 2 = ' + tim1 / M + ' MHz（算定时器 PSC/ARR 要用这个值，不是 ' + p1 / M + ' MHz）');
    if (src === 'pll' && pllSrc === 'hse' && hse !== 8 * M) warnings.push('HAL / 标准库默认按 HSE_VALUE = 8 MHz 计算，换了晶振要同步改 HSE_VALUE 宏，否则串口波特率会错');
    warnings.push('Flash 等待周期需要设为 ' + latency + '（FLASH_ACR.LATENCY）' + (latency ? '，否则超频运行会跑飞' : ''));
    const f = (v) => +(v / M).toFixed(3);
    return {
      ok: !errors.length, errors: errors, warnings: warnings,
      mhz: { sysclk: f(sys), hclk: f(hclk), pclk1: f(p1), pclk2: f(p2), tim_apb1: f(tim1), tim_apb2: f(tim2), adc: f(adc), usb: usb ? f(usb) : null },
      flash_latency: latency,
      note: '适用 STM32F101/102/103（非互联型 F105/F107），依据 RM0008 第 7 章；TIM2~7 挂 APB1，TIM1/TIM8 挂 APB2，USART1 挂 APB2，USART2/3 挂 APB1',
    };
  }

  return { stm32f1Clock: stm32f1Clock, timer: timer, stm32Baud: stm32Baud, c51Baud: c51Baud, c51Timer: c51Timer, adc: adc, divider: divider, ledResistor: ledResistor, checksums: checksums, parseBytes: parseBytes };
}));
