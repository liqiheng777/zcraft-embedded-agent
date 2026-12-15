'use strict';
// 1.11.0：STM32F0 / F4 / G0、GD32F10x / F30x / F4xx 的内置 GCC 路线。
// 芯片包用 scripts/build-packs.js 生成的真实包（环境变量 ZC_PACKS 指向输出目录），用真实 arm-none-eabi-gcc 编译链接；
// 没有芯片包或编译器时跳过。烧录用模拟执行器检查 OpenOCD 参数和结果解析。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('../app/src/main/armchips');
const G = require('../app/src/main/gccbuild');

const PACKS = process.env.ZC_PACKS || '/tmp/tc/packs';
const GCC = ['/tmp/gl/xpack-arm-none-eabi-gcc-14.2.1-1.1/bin/arm-none-eabi-gcc', '/usr/bin/arm-none-eabi-gcc'].find((f) => fs.existsSync(f));
const have = (p) => fs.existsSync(path.join(PACKS, p, 'pack.json'));

function proj(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-arm-'));
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); }
  return d;
}

test('型号解析：芯片族、内核、容量、启动文件和型号宏', () => {
  const c = A.chipInfo('STM32F407VET6', path.join(PACKS, 'stm32f4'));
  assert.deepStrictEqual([c.family, c.cpu, c.fpu, c.flashKB, c.ramKB, c.openocdTarget], ['stm32f4', 'cortex-m4', 'fpv4-sp-d16', 512, 128, 'target/stm32f4x.cfg']);
  if (have('stm32f4')) assert.deepStrictEqual([c.startup, c.define], ['startup_stm32f407xx.s', 'STM32F407xx']);
  assert.strictEqual(A.chipInfo('STM32F030F4P6').flashKB, 16);
  assert.strictEqual(A.chipInfo('STM32G030F6P6').cpu, 'cortex-m0plus');
  const g = A.chipInfo('GD32F303RCT6');
  assert.deepStrictEqual([g.define, g.startup, g.anyIdcode], ['GD32F30X_HD', 'startup_gd32f30x_hd.S', true]);
  assert.strictEqual(A.chipInfo('STM32F103C8T6'), null, 'F1 仍走原来的路线');
  assert.strictEqual(A.familyOf('ESP32'), null);
});

test('芯片包没装：返回 need_pack，提示申请安装', async () => {
  const d = proj({ 'main.c': 'int main(void){for(;;);}\n' });
  const r = await G.build({ root: d, mcu: 'STM32F401CCU6', gcc: GCC || '/x/gcc', packDir: '' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.need_pack, 'stm32f4');
  assert.match(r.message, /chip_pack_install/);
});

const HAL_MAIN = (pfx, port, pin) => `#include "${pfx}_hal.h"
int main(void)
{
    HAL_Init();
    __HAL_RCC_${port}_CLK_ENABLE();
    GPIO_InitTypeDef g = {0};
    g.Pin = GPIO_PIN_${pin}; g.Mode = GPIO_MODE_OUTPUT_PP; g.Pull = GPIO_NOPULL; g.Speed = GPIO_SPEED_FREQ_LOW;
    HAL_GPIO_Init(${port.replace('GPIO', 'GPIO')}, &g);
    for (;;) { HAL_GPIO_TogglePin(${port}, GPIO_PIN_${pin}); HAL_Delay(500); }
}
void SysTick_Handler(void) { HAL_IncTick(); }
`;
for (const [mcu, pack, pfx, port, pin] of [
  ['STM32F401CCU6', 'stm32f4', 'stm32f4xx', 'GPIOC', 13], ['STM32F407VET6', 'stm32f4', 'stm32f4xx', 'GPIOA', 6],
  ['STM32F030C8T6', 'stm32f0', 'stm32f0xx', 'GPIOA', 5], ['STM32G030F6P6', 'stm32g0', 'stm32g0xx', 'GPIOA', 5],
]) {
  test(`真实编译：${mcu} HAL 点灯（官方启动文件 + HAL + 生成的链接脚本）`, { skip: !GCC || !have(pack) }, async () => {
    const d = proj({ 'Core/Src/main.c': HAL_MAIN(pfx, port, pin) });
    const r = await G.build({ root: d, mcu, gcc: GCC, packDir: path.join(PACKS, pack), jobs: 8 });
    assert.ok(r.ok, JSON.stringify(r.diagnostics && r.diagnostics.slice(0, 5)) + (r.raw_log || r.message));
    assert.match(r.library, /HAL/);
    assert.strictEqual(r.startup, 'official');
    assert.ok(r.size.flash > 500 && r.size.flash_pct < 100, JSON.stringify(r.size));
    assert.ok(fs.existsSync(path.join(d, r.artifacts.hex)));
    // 向量表在 Flash 起始：第一个字是栈顶（RAM 末尾），第二个字是 Reset_Handler（Thumb 地址，在 Flash 内）
    const bin = fs.readFileSync(path.join(d, r.artifacts.bin));
    assert.strictEqual(bin.readUInt32LE(0), 0x20000000 + A.chipInfo(mcu).ramKB * 1024);
    assert.ok((bin.readUInt32LE(4) & 1) === 1 && bin.readUInt32LE(4) > 0x08000000 && bin.readUInt32LE(4) < 0x08000000 + A.chipInfo(mcu).flashKB * 1024);
  });
}

test('真实编译：STM32F411 寄存器写法（只用 CMSIS 头文件）', { skip: !GCC || !have('stm32f4') }, async () => {
  const d = proj({ 'main.c': '#include "stm32f4xx.h"\nint main(void){ RCC->AHB1ENR |= RCC_AHB1ENR_GPIOCEN; GPIOC->MODER |= GPIO_MODER_MODER13_0; for(;;){ GPIOC->ODR ^= (1u<<13); for (volatile int i=0;i<100000;i++); } }\n' });
  const r = await G.build({ root: d, mcu: 'STM32F411CEU6', gcc: GCC, packDir: path.join(PACKS, 'stm32f4') });
  assert.ok(r.ok, r.message + JSON.stringify(r.diagnostics.slice(0, 3)));
  assert.match(r.library, /CMSIS/);
  assert.ok(r.defines.includes('STM32F411xE'));
});

for (const [mcu, v, pin] of [['GD32F103C8T6', 'gd32f10x', 'GPIO_PIN_13'], ['GD32F303RCT6', 'gd32f30x', 'GPIO_PIN_13'], ['GD32F407VET6', 'gd32f4xx', 'GPIO_PIN_13']]) {
  test(`真实编译：${mcu} GD32 标准库点灯`, { skip: !GCC || !have('gd32') }, async () => {
    const isF4 = v === 'gd32f4xx';
    const body = isF4
      ? `rcu_periph_clock_enable(RCU_GPIOC); gpio_mode_set(GPIOC, GPIO_MODE_OUTPUT, GPIO_PUPD_NONE, ${pin}); gpio_output_options_set(GPIOC, GPIO_OTYPE_PP, GPIO_OSPEED_50MHZ, ${pin});`
      : `rcu_periph_clock_enable(RCU_GPIOC); gpio_init(GPIOC, GPIO_MODE_OUT_PP, GPIO_OSPEED_50MHZ, ${pin});`;
    const d = proj({ 'User/main.c': `#include "${v}.h"\nint main(void){ ${body} for(;;){ gpio_bit_write(GPIOC, ${pin}, (bit_status)(1 - gpio_input_bit_get(GPIOC, ${pin}))); for (volatile int i=0;i<200000;i++); } }\n` });
    const r = await G.build({ root: d, mcu, gcc: GCC, packDir: path.join(PACKS, 'gd32'), jobs: 8 });
    assert.ok(r.ok, r.message + JSON.stringify(r.diagnostics.slice(0, 4)) + (r.raw_log || ''));
    assert.match(r.library, /GD32 标准库/);
  });
}

test('烧录参数：F4 用 stm32f4x.cfg；GD32 自动放宽 IDCODE；结果按 OpenOCD 真实输出判断', async () => {
  const d = proj({ 'build/zcraft-gcc/firmware.elf': 'ELF' });
  let args = null;
  const runner = async (exe, a) => { args = a; return { code: 0, stdout: '', stderr: '** Programming Started **\n** Programming Finished **\n** Verify Started **\n** Verified OK **\n' }; };
  const r = await G.flash({ root: d, mcu: 'STM32F407VET6', openocd: '/x/openocd', run: runner });
  assert.ok(r.ok && r.verified);
  assert.ok(args.includes('target/stm32f4x.cfg') && !args.includes('set CPUTAPID 0'));
  const r2 = await G.flash({ root: d, mcu: 'GD32F303RCT6', openocd: '/x/openocd', run: runner });
  assert.ok(r2.ok);
  assert.ok(args.includes('set CPUTAPID 0') && args.includes('target/stm32f1x.cfg'));
  const r3 = await G.flash({ root: d, mcu: 'GD32F407VET6', openocd: '/x/openocd', run: async () => ({ code: 1, stdout: '', stderr: 'Error: unable to connect to the target' }) });
  assert.strictEqual(r3.ok, false);
  assert.match(r3.message, /试验性/);
});
