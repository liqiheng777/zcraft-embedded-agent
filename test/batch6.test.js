'use strict';
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const calc = require('../app/src/shared/calc');
const ioc = require('../app/src/main/ioc');
const di = require('../app/src/main/docindex');

test('时钟树：默认 72 MHz 配置，APB1 定时器 ×2', () => {
  const r = calc.stm32f1Clock({});
  assert.ok(r.ok);
  assert.deepStrictEqual([r.mhz.sysclk, r.mhz.pclk1, r.mhz.tim_apb1, r.mhz.adc, r.mhz.usb], [72, 36, 72, 12, 48]);
  assert.strictEqual(r.flash_latency, 2);
});
test('时钟树：超频、APB1 超限、ADC 超 14 MHz、USB 不是 48 MHz 都报错', () => {
  assert.ok(calc.stm32f1Clock({ pllmul: 16 }).errors.some((e) => /72 MHz/.test(e)));
  assert.ok(calc.stm32f1Clock({ apb1_div: 1 }).errors.some((e) => /APB1/.test(e)));
  assert.ok(calc.stm32f1Clock({ adc_div: 2 }).errors.some((e) => /ADC/.test(e)));
  assert.ok(calc.stm32f1Clock({ pllmul: 6, need_usb: true }).errors.some((e) => /USB/.test(e)));
  assert.ok(calc.stm32f1Clock({ pll_src: 'hsi_div2', pllmul: 16 }).ok);
  assert.strictEqual(calc.stm32f1Clock({ sysclk_src: 'hsi' }).mhz.sysclk, 8);
});
test('.ioc 解析：芯片、引脚、外设、时钟、中断，并与接线表比对', () => {
  const txt = [
    '#MicroXplorer Configuration settings - do not modify', 'Mcu.Family=STM32F1', 'Mcu.IP0=NVIC', 'Mcu.IP1=RCC', 'Mcu.IP2=SYS', 'Mcu.IP3=USART1', 'Mcu.IP4=I2C1',
    'Mcu.Name=STM32F103C(8-B)Tx', 'Mcu.Package=LQFP48', 'Mcu.UserName=STM32F103C8Tx', 'PA9.Signal=USART1_TX', 'PA10.Signal=USART1_RX', 'PC13-TAMPER-RTC.GPIO_Label=LED',
    'PC13-TAMPER-RTC.Signal=GPIO_Output', 'PB6.Signal=I2C1_SCL', 'PA13.Signal=SYS_JTMS-SWDIO', 'PA14.Signal=SYS_JTCK-SWCLK', 'RCC.SYSCLKFreq_VALUE=72000000', 'RCC.APB1Freq_Value=36000000',
    'RCC.APB1TimFreq_Value=72000000', 'RCC.HSE_VALUE=8000000', 'NVIC.USART1_IRQn=true\\:0\\:0\\:false\\:false\\:true\\:true\\:true', 'ProjectManager.TargetToolchain=MDK-ARM V5',
  ].join('\n');
  const r = ioc.parse(txt);
  assert.strictEqual(r.mcu, 'STM32F103C8Tx');
  assert.deepStrictEqual(r.ips, ['USART1', 'I2C1']);
  assert.deepStrictEqual(r.pins.map((p) => p.pin), ['PA9', 'PA10', 'PA13', 'PA14', 'PB6', 'PC13']);
  assert.strictEqual(r.pins.find((p) => p.pin === 'PC13').label, 'LED');
  assert.strictEqual(r.clocks.sysclk_mhz, 72);
  assert.strictEqual(r.clocks.apb1_tim_mhz, 72);
  assert.deepStrictEqual(r.nvic_enabled, ['USART1_IRQn']);
  assert.match(r.debug, /SWD 已/);
  const cmp = ioc.compareWiring(r, [{ mcu_pin: 'PB6', device: 'OLED' }, { mcu_pin: 'PB0', device: 'DHT11', device_pin: 'DATA' }]);
  assert.strictEqual(cmp.length, 1);
  assert.match(cmp[0].msg, /PB0/);
});
test('项目文档索引：保存、检索打分、按页读取并限制长度', () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'zcdoc-'));
  const doc = { path: path.join(proj, 'RM0008.pdf'), title: 'RM0008 参考手册', version: 'Rev 21' };
  const r = di.save(proj, doc, ['目录', 'USART 波特率由 USART_BRR 寄存器决定，BRR = fCK / (16 × USARTDIV)', '无关内容', 'I2C 时序 SCL 频率'.repeat(2000)]);
  assert.strictEqual(r.pages, 4);
  const hits = di.search(proj, 'usart brr');
  assert.strictEqual(hits[0].page, 2);
  assert.strictEqual(hits[0].doc, r.id);
  assert.match(hits[0].snippet, /USART_BRR/);
  assert.deepStrictEqual(di.search(proj, '不存在的词'), []);
  const rd = di.read(proj, r.id, 2, 4);
  assert.strictEqual(rd.from, 2);
  assert.ok(rd.text.length <= 12000);
  assert.ok(rd.text.includes('第 2 页'));
  assert.strictEqual(di.read(proj, 'dffffffffff', 1), null);
  assert.strictEqual(di.list(proj)[0].title, 'RM0008 参考手册');
});
