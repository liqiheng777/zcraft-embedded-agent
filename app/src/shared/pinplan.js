/* GPIO 引脚规划（总指令 5.3）：按需求分配 STM32F103C8T6 引脚，界面和 AI 工具共用 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./pins-stm32f103c8'));
  else root.ZPinPlan = factory(root.ZPinsF103C8);
}(this, function (DATA) {
  'use strict';
  var JTAG = ['PA15', 'PB3', 'PB4'];
  var OPTIONS = {
    usb: [{ name: 'USB', pins: [['PA11', 'USB_DM', 'af_pp'], ['PA12', 'USB_DP', 'af_pp']] }],
    can: [{ name: 'CAN', pins: [['PA11', 'CAN_RX', 'ipu'], ['PA12', 'CAN_TX', 'af_pp']] }, { name: 'CAN', remap: 'GPIO_Remap1_CAN1', pins: [['PB8', 'CAN_RX', 'ipu'], ['PB9', 'CAN_TX', 'af_pp']] }],
    usart: [{ name: 'USART1', pins: [['PA9', 'USART1_TX', 'af_pp'], ['PA10', 'USART1_RX', 'in_float']] }, { name: 'USART2', pins: [['PA2', 'USART2_TX', 'af_pp'], ['PA3', 'USART2_RX', 'in_float']] }, { name: 'USART3', pins: [['PB10', 'USART3_TX', 'af_pp'], ['PB11', 'USART3_RX', 'in_float']] }, { name: 'USART1', remap: 'GPIO_Remap_USART1', pins: [['PB6', 'USART1_TX', 'af_pp'], ['PB7', 'USART1_RX', 'in_float']] }],
    i2c: [{ name: 'I2C1', pins: [['PB6', 'I2C1_SCL', 'af_od'], ['PB7', 'I2C1_SDA', 'af_od']] }, { name: 'I2C2', pins: [['PB10', 'I2C2_SCL', 'af_od'], ['PB11', 'I2C2_SDA', 'af_od']] }, { name: 'I2C1', remap: 'GPIO_Remap_I2C1', pins: [['PB8', 'I2C1_SCL', 'af_od'], ['PB9', 'I2C1_SDA', 'af_od']] }],
    spi: [{ name: 'SPI1', pins: [['PA5', 'SPI1_SCK', 'af_pp'], ['PA6', 'SPI1_MISO', 'in_float'], ['PA7', 'SPI1_MOSI', 'af_pp']] }, { name: 'SPI2', pins: [['PB13', 'SPI2_SCK', 'af_pp'], ['PB14', 'SPI2_MISO', 'in_float'], ['PB15', 'SPI2_MOSI', 'af_pp']] }, { name: 'SPI1', remap: 'GPIO_Remap_SPI1', pins: [['PB3', 'SPI1_SCK', 'af_pp'], ['PB4', 'SPI1_MISO', 'in_float'], ['PB5', 'SPI1_MOSI', 'af_pp']] }],
  };
  var PWM = [['PA0', 'TIM2_CH1'], ['PA1', 'TIM2_CH2'], ['PA2', 'TIM2_CH3'], ['PA3', 'TIM2_CH4'], ['PA6', 'TIM3_CH1'], ['PA7', 'TIM3_CH2'], ['PB0', 'TIM3_CH3'], ['PB1', 'TIM3_CH4'], ['PB6', 'TIM4_CH1'], ['PB7', 'TIM4_CH2'], ['PB8', 'TIM4_CH3'], ['PB9', 'TIM4_CH4'], ['PA8', 'TIM1_CH1'], ['PA9', 'TIM1_CH2'], ['PA10', 'TIM1_CH3'], ['PA11', 'TIM1_CH4']];
  var ADC = [['PA0', 'ADC_IN0'], ['PA1', 'ADC_IN1'], ['PA4', 'ADC_IN4'], ['PA5', 'ADC_IN5'], ['PA6', 'ADC_IN6'], ['PA7', 'ADC_IN7'], ['PB0', 'ADC_IN8'], ['PB1', 'ADC_IN9'], ['PA2', 'ADC_IN2'], ['PA3', 'ADC_IN3']];
  var GPIO_PREF = ['PB12', 'PB13', 'PB14', 'PB15', 'PA8', 'PB5', 'PB8', 'PB9', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PA0', 'PA1', 'PA11', 'PA12', 'PB10', 'PB11', 'PB6', 'PB7', 'PA2', 'PA3', 'PA9', 'PA10', 'PA15', 'PB3', 'PB4', 'PC13', 'PC14', 'PC15'];
  var MODE = { af_pp: 'GPIO_Mode_AF_PP', af_od: 'GPIO_Mode_AF_OD', in_float: 'GPIO_Mode_IN_FLOATING', ipu: 'GPIO_Mode_IPU', ain: 'GPIO_Mode_AIN', out_pp: 'GPIO_Mode_Out_PP' };
  var MODE_CN = { af_pp: '复用推挽输出', af_od: '复用开漏输出', in_float: '浮空输入', ipu: '上拉输入', ain: '模拟输入', out_pp: '推挽输出' };

  /** need: { usart, i2c, spi, pwm, adc, out, in, can, usb, lse }；used: 已被占用的引脚（接线表里已有的） */
  function plan(need, used) {
    need = need || {};
    var taken = {};
    var res = [];
    var notes = [];
    var errors = [];
    var remaps = {};
    var info = function (pin) { return DATA.pins.filter(function (p) { return p.pin === pin; })[0]; };
    var reserve = function (pin, why) { taken[pin] = why; };
    reserve('PA13', 'SWD 调试（SWDIO）'); reserve('PA14', 'SWD 调试（SWCLK）');
    reserve('PD0', '外部晶振'); reserve('PD1', '外部晶振'); reserve('PB2', 'BOOT1');
    if (need.lse) { reserve('PC14', '32.768kHz 晶振'); reserve('PC15', '32.768kHz 晶振'); }
    (used || []).forEach(function (u) { if (u && u.pin) taken[u.pin.toUpperCase()] = '接线表已使用：' + (u.what || ''); });
    var free = function (pin) { return !taken[pin]; };
    var take = function (pin, func, role, mode, extra) {
      taken[pin] = func;
      var i = info(pin) || {};
      res.push({ pin: pin, func: func, role: role, mode: mode, mode_cn: MODE_CN[mode], ft: !!i.ft, lqfp48: i.lqfp48, remap: extra && extra.remap || null, note: i.note || '' });
      if (JTAG.indexOf(pin) >= 0) remaps.GPIO_Remap_SWJ_JTAGDisable = true;
      if (extra && extra.remap) remaps[extra.remap] = true;
    };
    var periph = function (kind, count, label) {
      var used2 = {};
      for (var n = 0; n < (count || 0); n++) {
        var ok = false;
        var opts = OPTIONS[kind];
        for (var k = 0; k < opts.length && !ok; k++) {
          var o = opts[k];
          if (used2[o.name]) continue;
          if (o.pins.every(function (x) { return free(x[0]); })) {
            o.pins.forEach(function (x) { take(x[0], x[1], label + '（' + o.name + '）', x[2], { remap: o.remap }); });
            used2[o.name] = true;
            ok = true;
          }
        }
        if (!ok) errors.push(label + ' 第 ' + (n + 1) + ' 路没有可用引脚（资源已被占用或超出芯片数量）');
      }
    };
    if (need.usb) periph('usb', 1, 'USB');
    if (need.can) { if (need.usb) notes.push('STM32F103 的 USB 和 CAN 共用 SRAM，不能同时使用'); periph('can', 1, 'CAN'); }
    periph('spi', Math.min(need.spi || 0, 2), 'SPI');
    periph('i2c', Math.min(need.i2c || 0, 2), 'I2C');
    periph('usart', Math.min(need.usart || 0, 3), '串口');
    if ((need.spi || 0) > 2) errors.push('STM32F103C8 只有 2 路 SPI');
    if ((need.i2c || 0) > 2) errors.push('STM32F103C8 只有 2 路 I2C');
    if ((need.usart || 0) > 3) errors.push('STM32F103C8 只有 3 路串口');
    var pick = function (list, count, role, mode) {
      var got = 0;
      for (var i = 0; i < list.length && got < count; i++) if (free(list[i][0])) { take(list[i][0], list[i][1], role, mode); got++; }
      if (got < count) errors.push(role + '：需要 ' + count + ' 个，只找到 ' + got + ' 个可用引脚');
    };
    pick(PWM, need.pwm || 0, 'PWM 输出', 'af_pp');
    pick(ADC, need.adc || 0, 'ADC 输入', 'ain');
    var gp = GPIO_PREF.filter(function (p) { return !(need.lse && /PC1[45]/.test(p)); }).map(function (p) { return [p, 'GPIO']; });
    pick(gp, need.out || 0, '普通输出', 'out_pp');
    pick(gp, need.in || 0, '普通输入', 'ipu');
    if (res.some(function (r) { return r.pin === 'PC13' && r.mode === 'out_pp'; })) notes.push('PC13 驱动能力很弱，只适合接 LED 这类小电流负载');
    if (remaps.GPIO_Remap_SWJ_JTAGDisable) notes.push('用到了 PA15 / PB3 / PB4，需要关闭 JTAG（保留 SWD）：GPIO_PinRemapConfig(GPIO_Remap_SWJ_JTAGDisable, ENABLE)');
    Object.keys(remaps).filter(function (r) { return r !== 'GPIO_Remap_SWJ_JTAGDisable'; }).forEach(function (r) { notes.push('用到了重映射引脚，需要 GPIO_PinRemapConfig(' + r + ', ENABLE)'); });
    if (res.some(function (r) { return r.mode === 'af_od'; })) notes.push('I2C 引脚需要外接 4.7k 上拉电阻（很多模块板上已经带了）');
    res.sort(function (a, b) { return a.pin.localeCompare(b.pin, 'en', { numeric: true }); });
    return { chip: DATA.chip, source: DATA.source, verified: DATA.verified, assignments: res, reserved: Object.keys(taken).filter(function (p) { return !res.some(function (r) { return r.pin === p; }); }).map(function (p) { return { pin: p, why: taken[p] }; }), notes: notes, errors: errors, code: code(res, remaps) };
  }

  /** 标准库初始化代码 */
  function code(res, remaps) {
    if (!res.length) return '';
    var ports = {};
    res.forEach(function (r) { ports[r.pin[1]] = true; });
    var apb2 = Object.keys(ports).map(function (p) { return 'RCC_APB2Periph_GPIO' + p; });
    if (Object.keys(remaps).length) apb2.push('RCC_APB2Periph_AFIO');
    var L = ['/* 由 ZCraft 引脚规划生成（标准库）。外设本身的时钟（USART2、I2C1 等）请在各自的初始化函数里打开。 */', 'void Pins_Init(void)', '{', '    GPIO_InitTypeDef g;', '    RCC_APB2PeriphClockCmd(' + apb2.join(' | ') + ', ENABLE);'];
    Object.keys(remaps).forEach(function (r) { L.push('    GPIO_PinRemapConfig(' + r + ', ENABLE);'); });
    var groups = {};
    res.forEach(function (r) { var k = r.pin[1] + '|' + r.mode; (groups[k] = groups[k] || []).push(r); });
    Object.keys(groups).sort().forEach(function (k) {
      var port = k.split('|')[0];
      var mode = k.split('|')[1];
      var list = groups[k];
      L.push('', '    /* ' + list.map(function (r) { return r.pin + ' ' + r.func; }).join('，') + ' */');
      L.push('    g.GPIO_Pin = ' + list.map(function (r) { return 'GPIO_Pin_' + r.pin.slice(2); }).join(' | ') + ';');
      L.push('    g.GPIO_Mode = ' + MODE[mode] + ';');
      L.push('    g.GPIO_Speed = GPIO_Speed_50MHz;');
      L.push('    GPIO_Init(GPIO' + port + ', &g);');
    });
    L.push('}');
    return L.join('\n');
  }

  /** 查一个引脚的功能 */
  function lookup(pin) {
    return DATA.pins.filter(function (p) { return p.pin === String(pin).toUpperCase(); })[0] || null;
  }

  return { plan: plan, lookup: lookup, DATA: DATA, MODE_CN: MODE_CN };
}));
