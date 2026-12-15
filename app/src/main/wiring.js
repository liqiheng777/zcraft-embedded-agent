'use strict';
/**
 * 接线表检查：按芯片规则找出引脚冲突、下载口占用、启动脚、只能输入的引脚、串口未交叉等问题
 */
function normPin(p) {
  let s = String(p || '').trim().toUpperCase().replace(/\s+/g, '');
  s = s.replace(/^GPIO_?/, 'GPIO').replace(/^IO(\d+)$/, 'GPIO$1').replace(/^P(\d)\.(\d)$/, 'P$1.$2');
  return s;
}

const POWER = /^(GND|VCC|VDD|VSS|3V3|3\.3V|5V|VIN|VBAT|AGND|地|电源)$/;
const OUTPUT_DEV = /(LED|灯|电机|MOTOR|继电器|RELAY|蜂鸣器|BUZZER|TRIG|PWM|舵机|SERVO|IN\d|AIN|BIN|STBY|CS|RES|DC|EN)/i;

function gpioNum(pin) {
  const m = pin.match(/^(?:GPIO|GP|D)?(\d+)$/);
  return m ? +m[1] : null;
}

function check(project) {
  const rows = project.wiring || [];
  const chip = (project.chipId || '').toLowerCase();
  const issues = [];
  const add = (level, pin, msg) => issues.push({ level, pin, msg });
  const used = new Map();

  for (const r of rows) {
    const pin = normPin(r.mcu_pin);
    if (!pin || POWER.test(pin)) continue;
    const dev = `${r.device || ''}${r.device_pin ? '.' + r.device_pin : ''}`;
    const bus = /^(SCL|SDA|SCK|MOSI|MISO|DIN|DOUT)$/i.test(String(r.device_pin || '').trim()) ? String(r.device_pin).trim().toUpperCase() : '';
    if (used.has(pin)) {
      const prev = used.get(pin);
      if (!(bus && prev.bus === bus)) add('error', pin, `引脚 ${pin} 同时接了 ${prev.dev} 和 ${dev}，请确认是否接错`);
    } else {
      used.set(pin, { dev, bus });
    }

    const dpin = String(r.device_pin || '').toUpperCase();
    const isOut = OUTPUT_DEV.test(`${r.device} ${r.device_pin}`);

    /* ---------- STM32 / GD32 / CH32V203 ---------- */
    if (/^(stm32|gd32|ch32v203)/.test(chip)) {
      if (pin === 'PA13' || pin === 'PA14') add('warning', pin, `${pin} 是 SWD 下载调试口，当普通 IO 用以后 ST-Link 可能连不上（恢复方法：按住复位键再点下载）`);
      if (['PA15', 'PB3', 'PB4'].includes(pin) && /stm32f1|gd32|ch32/.test(chip)) add('warning', pin, `${pin} 上电默认是 JTAG 引脚，当普通 IO 用必须先关闭 JTAG（保留 SWD）`);
      if (['PC13', 'PC14', 'PC15'].includes(pin) && /stm32f1|gd32/.test(chip) && isOut) add('info', pin, `${pin} 驱动能力弱（约 3 mA），只适合点 LED 等小电流、低速用途`);
      if (/stm32f103/.test(chip) && /^PA[0-7]$|^PB[01]$/.test(pin) && /(ECHO|5V)/i.test(`${r.device_pin} ${r.note}`)) add('warning', pin, `${pin} 不耐 5 V，接 5 V 信号（如 HC-SR04 的 Echo）要加分压，或换到其它 FT 引脚`);
      const usartTx = { PA9: 1, PA2: 2, PB10: 3, PB6: 1 };
      const usartRx = { PA10: 1, PA3: 2, PB11: 3, PB7: 1 };
      if (/^(TX|TXD)$/.test(dpin) && usartTx[pin]) add('error', pin, `${pin} 是单片机的 TX，应该接模块的 RX；现在接的是模块的 TX，串口需要交叉连接`);
      if (/^(RX|RXD)$/.test(dpin) && usartRx[pin]) add('error', pin, `${pin} 是单片机的 RX，应该接模块的 TX；现在接的是模块的 RX，串口需要交叉连接`);
    }

    /* ---------- ESP32 系列 ---------- */
    if (chip === 'esp32') {
      const n = gpioNum(pin);
      if (n !== null) {
        if (n >= 6 && n <= 11) add('error', pin, `GPIO${n} 接了模组内部 Flash，不能使用`);
        if (n >= 34 && n <= 39 && isOut) add('error', pin, `GPIO${n} 只能做输入，不能驱动 ${r.device}`);
        if (n >= 34 && n <= 39 && !isOut) add('info', pin, `GPIO${n} 没有内部上下拉，按键等需要外接上拉电阻`);
        if ([0, 2, 5, 12, 15].includes(n)) add('warning', pin, `GPIO${n} 是启动相关引脚，上电时外部电路不能把它拉到错误电平（GPIO12 上电为高会导致无法启动）`);
        if ([0, 2, 4, 12, 13, 14, 15, 25, 26, 27].includes(n) && /ADC|模拟|电位器|光敏|电压/i.test(`${r.device} ${r.note}`)) add('warning', pin, `GPIO${n} 属于 ADC2，开 Wi-Fi 后无法读取，建议改用 GPIO32–39（ADC1）`);
      }
    }
    if (chip === 'esp32s3') {
      const n = gpioNum(pin);
      if (n !== null) {
        if (n >= 26 && n <= 32) add('error', pin, `GPIO${n} 用于内部 Flash，不能使用`);
        if (n >= 35 && n <= 37) add('warning', pin, `GPIO${n} 在带八线 PSRAM 的模组（如 N8R8）上被占用`);
        if ([0, 3, 45, 46].includes(n)) add('warning', pin, `GPIO${n} 是启动相关引脚`);
        if (n === 19 || n === 20) add('warning', pin, `GPIO${n} 是原生 USB 引脚，占用后无法通过 USB 口下载 / 打印`);
      }
    }
    if (chip === 'esp32c3') {
      const n = gpioNum(pin);
      if (n !== null) {
        if (n >= 12 && n <= 17) add('error', pin, `GPIO${n} 通常接 SPI Flash，不能使用`);
        if ([2, 8, 9].includes(n)) add('warning', pin, `GPIO${n} 是启动相关引脚`);
        if (n === 18 || n === 19) add('warning', pin, `GPIO${n} 是原生 USB 引脚`);
      }
    }
    if (chip === 'esp8266') {
      const map = { D0: 16, D1: 5, D2: 4, D3: 0, D4: 2, D5: 14, D6: 12, D7: 13, D8: 15 };
      const n = map[pin] !== undefined ? map[pin] : gpioNum(pin);
      if (n !== null) {
        if (n >= 6 && n <= 11) add('error', pin, `GPIO${n} 接了 Flash，不能使用`);
        if ([0, 2, 15].includes(n)) add('warning', pin, `GPIO${n} 是启动引脚，上电时电平有要求（GPIO15 必须为低，GPIO0/2 不能被拉低）`);
        if (n === 16 && /中断|INT|PWM/i.test(`${r.device_pin} ${r.note}`)) add('warning', pin, 'GPIO16（D0）不支持中断和 PWM');
      }
    }

    /* ---------- 51 ---------- */
    if (/^stc|8051/.test(chip)) {
      if (/^P0\.\d$/.test(pin) && chip === 'stc89c52') add('warning', pin, `${pin} 属于 P0 口（开漏），作为输出需要外接 10 kΩ 上拉电阻`);
      if (pin === 'P3.0' || pin === 'P3.1') add('warning', pin, `${pin} 是串口下载口，外接模块可能导致 STC-ISP 下载失败，下载时请断开`);
    }

    /* ---------- Arduino ---------- */
    if (chip === 'atmega328p' || chip === 'atmega2560') {
      if (pin === 'D0' || pin === 'D1') add('warning', pin, `${pin} 与 USB 下载共用，接了外设会导致上传失败，上传时要断开`);
    }
  }

  if (!rows.length) add('info', '', '还没有填写接线表。填写后 AI 写代码时会严格按照你的接线来。');
  return { ok: !issues.some((i) => i.level === 'error'), issues };
}

module.exports = { check, normPin };
