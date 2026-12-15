/* 芯片选型筛选（总指令 7.6）：界面和 AI 工具共用 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZSelect = factory();
}(this, function () {
  'use strict';
  var NEED = { wifi: 'Wi-Fi', ble: '蓝牙', fpu: '硬件浮点', v5: '5V 容忍 IO', can: 'CAN', usb: 'USB', dac: 'DAC' };
  function has(c, k) {
    if (k === 'usb') return c.usb && c.usb !== '无';
    if (k === 'can' || k === 'dac') return (c[k] || 0) > 0;
    return !!c[k];
  }
  /** q: { arch, need: [wifi, ble, ...], min: { flash_kb, ram_kb, mhz, uart, i2c, spi, adc_ch, gpio } } */
  function filter(chips, q) {
    q = q || {};
    var need = q.need || [];
    var min = q.min || {};
    return chips.filter(function (c) {
      if (q.arch && String(c.arch).toLowerCase().indexOf(String(q.arch).toLowerCase()) < 0) return false;
      for (var i = 0; i < need.length; i++) if (!has(c, need[i])) return false;
      for (var k in min) if (min[k] !== '' && min[k] != null && !(Number(c[k]) >= Number(min[k]))) return false;
      return true;
    }).sort(function (a, b) { return a.flash_kb - b.flash_kb || a.mhz - b.mhz; });
  }
  return { filter: filter, NEED: NEED, has: has };
}));
