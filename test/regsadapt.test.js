'use strict';
// 任务书 014：寄存器快照按芯片适配——不存在的外设不读取；大容量芯片的 UART4 / TIM8 / GPIOF-G 能读取并解读
const test = require('node:test');
const assert = require('node:assert');
const R = require('../app/src/main/regs');
const names = (m) => R.plan(m).map((b) => b[0]);

test('C8T6（中容量 48 脚）：读 GPIOA–D、USART1–3、TIM1–4；不读 GPIOE / UART4 / TIM8', () => {
  const n = names('STM32F103C8T6');
  for (const x of ['GPIOA', 'GPIOD', 'USART3', 'I2C2', 'TIM4']) assert.ok(n.includes(x), x);
  for (const x of ['GPIOE', 'GPIOF', 'UART4', 'TIM5', 'TIM8']) assert.ok(!n.includes(x), x);
  const a = R.adaptation('STM32F103C8T6');
  assert.ok(a.skipped.some((s) => s.block === 'GPIOE' && /48 脚/.test(s.reason)));
  assert.strictEqual(a.expect_dev_id, 0x410);
  assert.strictEqual(a.verified, 'simulated');
});

test('C6T6（小容量）没有 USART3 / I2C2 / TIM4；F101 没有 TIM1', () => {
  const n = names('STM32F103C6T6');
  for (const x of ['USART3', 'I2C2', 'TIM4']) assert.ok(!n.includes(x), x);
  assert.ok(!names('STM32F101C8T6').includes('TIM1'));
});

test('ZET6（大容量 144 脚）：增加 GPIOF / G、UART4 / 5、TIM5 / 8；VET6 没有 GPIOF / G', () => {
  const n = names('STM32F103ZET6');
  for (const x of ['GPIOF', 'GPIOG', 'UART4', 'UART5', 'TIM5', 'TIM8']) assert.ok(n.includes(x), x);
  const v = names('STM32F103VET6');
  assert.ok(v.includes('GPIOE') && !v.includes('GPIOF'));
});

test('没有型号 / 非 STM32F1：保持 1.6 的默认读取集合', () => {
  assert.deepStrictEqual(names(''), names(undefined));
  assert.ok(names('').includes('GPIOE') && !names('').includes('UART4'));
  assert.strictEqual(R.adaptation('STM32F407VET6').supported, false);
});

test('ZET6 模拟快照：UART4 波特率、TIM8 未开 MOE、PF 引脚都能解读；结果附带适配声明', () => {
  // RCC：HSE + PLL x9 = 72 MHz，APB1 /2；打开 GPIOF、TIM8、UART4
  const rcc = [0x03035183, 0x001d040a, 0, 0, 0, 0x14, (1 << 7) | (1 << 13) | (1 << 0), (1 << 19)];
  const vals = {
    DBGMCU_IDCODE: [0x10036414], RCC: rcc,
    GPIOF: [0x44444443, 0x44444444, 0, 1],          // PF0 推挽输出 50MHz
    UART4: [0x138, (1 << 13) | (1 << 3) | (1 << 2), 0, 0], // 36MHz / 0x138 ≈ 115385
    TIM8: [1, 0, 0, 0, 0], TIM8_C: [0x68, 0, 1, 0, 71, 999, 0, 500, 0, 0, 0, 0],
  };
  const r = R.interpret(vals, { mcu: 'STM32F103ZET6', wiring: [{ mcu_pin: 'PF0', device: 'LED', device_pin: 'IN' }] });
  const u = r.data.usart.find((x) => x.name === 'UART4');
  assert.ok(u && Math.abs(u.baud - 115200) < 500, JSON.stringify(u));
  assert.ok(r.findings.some((f) => /TIM8 是高级定时器/.test(f.title)), JSON.stringify(r.findings.map((f) => f.title)));
  assert.ok(r.data.gpio.some((g) => g.pin === 'PF0' && g.clock === true));
  assert.strictEqual(r.data.adaptation.chip, 'STM32F103ZE');
  assert.ok(!r.data.blocks.some((b) => b.name === 'GPIOH'));
});
