'use strict';
// 1.30.0：补齐 1.28 / 1.29 规划里漏做的生成器：
//   ST 标准库（F1 / F4）和 GD32 固件库（F10x / F30x）生成器、CAN 生成器（HAL / 标准库 / GD32）、
//   51 的 PCA PWM、STM32F1 / F4 最小 Bootloader（串口 YMODEM）。
// 能真编译的都真编译：ARM 代码用官方库 -Wall -Wextra -Werror 编译并和官方启动文件链接，
// 51 用 SDCC 编译链接，YMODEM 接收用 lrzsz 的 sz 当上位机在电脑上实测。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const M = (n) => require(path.join(__dirname, '..', 'app', 'src', 'main', n));
const G = M('codegen');
const B = M('codegen-boot');
const CAN = M('codegen-can');
const T = M('topics');
const S = require('./spl-compile');
const H2 = require('./hal2-compile');
const Y = require('./ymodem-host');

const FULL = (canInst) => [
  { type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', baud: 115200 },
  { type: 'gpio', pin: 'PC13', mode: 'out', label: 'led', active_low: true },
  { type: 'gpio', pin: 'PB1', mode: 'in', label: 'sw' },
  { type: 'gpio', pin: 'PA0', mode: 'exti', label: 'key' },
  { type: 'gpio', pin: 'PB5', mode: 'exti', label: 'irq', edge: 'both' },
  { type: 'pwm', timer: 'TIM3', channel: 1, pin: 'PA6', freq_hz: 1000, duty_permille: 250 },
  { type: 'timer', timer: 'TIM2', freq_hz: 1000 },
  { type: 'adc', pins: ['PA1', 'PA2'] },
  { type: 'i2c', inst: 'I2C1', scl: 'PB6', sda: 'PB7' },
  { type: 'spi', inst: 'SPI2', sck: 'PB13', miso: 'PB14', mosi: 'PB15', nss: 'PB12' },
  { type: 'can', ...(canInst ? { inst: canInst } : {}), tx: 'PB9', rx: 'PB8', bitrate: 500000 },
];

const libsOk = S.available() && fs.existsSync(process.env.ZC_STLIB || '/tmp/stlib');

// ---------- 标准库 / GD32 生成器：真编译 + 链接 ----------
const MATRIX = [
  { name: 'ST 标准库 F103C8（全外设）', lib: 'stf1', plan: { mcu: 'STM32F103C8T6', lib: 'spl', peripherals: FULL() } },
  { name: 'ST 标准库 F103RC（重映射、TIM1 高级定时器、关 JTAG、CAN 回环 + 过滤器）', lib: 'stf1', plan: { mcu: 'STM32F103RCT6', lib: 'spl', peripherals: [
    { type: 'uart', inst: 'USART1', tx: 'PB6', rx: 'PB7', baud: 9600 },
    { type: 'uart', inst: 'USART3', tx: 'PB10', rx: 'PB11', baud: 115200 },
    { type: 'pwm', timer: 'TIM1', channel: 1, pin: 'PA8', freq_hz: 20000, duty_permille: 500 },
    { type: 'timer', timer: 'TIM1', freq_hz: 20000 },
    { type: 'pwm', timer: 'TIM2', channel: 1, pin: 'PA15', freq_hz: 1000 },
    { type: 'gpio', pin: 'PB3', mode: 'out', label: 'buzz' },
    { type: 'gpio', pin: 'PC10', mode: 'exti', label: 'door', edge: 'rising' },
    { type: 'spi', inst: 'SPI1', sck: 'PA5', miso: 'PA6', mosi: 'PA7', mode: 3 },
    { type: 'can', tx: 'PA12', rx: 'PA11', bitrate: 250000, mode: 'loopback', filters: [{ id: 0x123 }, { id: 0x18FF0000, mask: 0x1FFF0000, ext: true }] },
  ] } },
  { name: 'ST 标准库 F407（全外设）', lib: 'stf4', plan: { mcu: 'STM32F407VGT6', lib: 'spl', peripherals: FULL('CAN1') } },
  { name: 'ST 标准库 F407（CAN1 + CAN2、USART6、TIM1 中断）', lib: 'stf4', plan: { mcu: 'STM32F407VGT6', lib: 'spl', peripherals: [
    { type: 'uart', inst: 'USART6', tx: 'PC6', rx: 'PC7' },
    { type: 'timer', timer: 'TIM1', freq_hz: 1000 },
    { type: 'can', inst: 'CAN1', tx: 'PD1', rx: 'PD0', bitrate: 500000 },
    { type: 'can', inst: 'CAN2', tx: 'PB13', rx: 'PB12', bitrate: 125000 },
  ] } },
  { name: 'ST 标准库 F401（84 MHz、调压 Scale2）', lib: 'stf4', plan: { mcu: 'STM32F401CCU6', lib: 'spl', peripherals: [{ type: 'uart', inst: 'USART2', tx: 'PA2', rx: 'PA3' }, { type: 'gpio', pin: 'PC13', mode: 'out' }, { type: 'adc', pins: ['PA0'] }] } },
  { name: 'ST 标准库 F429（180 MHz 过驱动）', lib: 'stf4', plan: { mcu: 'STM32F429ZIT6', lib: 'spl', clock: { pll_n: 360 }, peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }, { type: 'pwm', timer: 'TIM4', channel: 2, pin: 'PD13' }] } },
  { name: 'GD32F103C8（全外设）', lib: 'gd', plan: { mcu: 'GD32F103C8T6', peripherals: FULL() } },
  { name: 'GD32F103RC（重映射、TIMER0、关 JTAG）', lib: 'gd', plan: { mcu: 'GD32F103RCT6', peripherals: [
    { type: 'uart', inst: 'USART1', tx: 'PB6', rx: 'PB7' },
    { type: 'pwm', timer: 'TIM1', channel: 2, pin: 'PA9', freq_hz: 10000 },
    { type: 'timer', timer: 'TIM1', freq_hz: 10000 },
    { type: 'pwm', timer: 'TIM2', channel: 2, pin: 'PB3', freq_hz: 1000 },
    { type: 'gpio', pin: 'PA15', mode: 'out', label: 'led2' },
    { type: 'gpio', pin: 'PC12', mode: 'exti' },
    { type: 'can', tx: 'PB9', rx: 'PB8', bitrate: 125000 },
  ] } },
  { name: 'GD32F303CC（120 MHz 高驱动、全外设）', lib: 'gd', plan: { mcu: 'GD32F303CCT6', peripherals: FULL() } },
];

for (const c of MATRIX) {
  test(`真编译 + 链接：${c.name}`, { skip: !libsOk && '没有 arm-none-eabi-gcc 或标准库（ZC_STDLIB），跳过' }, () => {
    const g = G.generate(c.plan);
    assert.ok(g.ok, `${c.plan.mcu}：${g.error} ${JSON.stringify(g.resource && g.resource.errors)}`);
    assert.strictEqual(g.lib, c.lib);
    assert.strictEqual(G.generate(c.plan).sha, g.sha, '同样输入同样输出');
    assert.ok(g.files['zc_gen/zc_clock.c'] && g.files['zc_gen/zc_board.c']);
    // 不能混进 HAL 的写法
    for (const [f, t] of Object.entries(g.files)) assert.ok(!/HAL_|stm32f[14]xx_hal\.h/.test(t), `${f} 里出现了 HAL`);
    const r = S.compile(g, { lib: c.lib, mcu: c.plan.mcu });
    assert.ok(r.ok, `${c.plan.mcu} 编译 / 链接失败：\n${r.out.slice(0, 3000)}\n没在向量表里的中断函数：${r.missingHandlers.join(', ')}`);
    assert.ok(r.size && r.size.text > 1000);
  });
}

test('标准库生成器：外设名、库常量、说明文字', () => {
  const gd = G.generate({ mcu: 'GD32F103C8T6', peripherals: FULL() });
  const all = Object.values(gd.files).join('\n');
  assert.match(all, /rcu_periph_clock_enable\(RCU_USART0\)/, 'GD 的 USART1 → USART0');
  assert.match(all, /TIMER2_IRQHandler|TIMER1_IRQHandler/);
  assert.match(all, /gpio_pin_remap_config\(GPIO_CAN_PARTIAL_REMAP, ENABLE\)/, 'CAN 重映射到 PB8 / PB9');
  assert.match(all, /EXTI5_9_IRQHandler/, 'GD 的 EXTI5~9 中断名和 ST 不同');
  assert.match(all, /no_auto_retrans = DISABLE/);
  assert.match(all, /rec_fifo_overwrite = DISABLE/, '固件库里 ENABLE 会锁定 FIFO');
  assert.ok(gd.notes.some((n) => /从 0 编号/.test(n)));
  assert.ok(gd.notes.some((n) => /GD32F10X_MD/.test(n)));
  const f30 = G.generate({ mcu: 'GD32F303CCT6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }] });
  assert.match(f30.files['zc_gen/zc_clock.c'], /pmu_highdriver_mode_enable/, '120 MHz 要开高驱动');
  assert.match(f30.files['zc_gen/zc_clock.c'], /RCU_PLL_MUL15/);
  const f1 = G.generate({ mcu: 'STM32F103C8T6', lib: 'spl', peripherals: FULL() });
  const a1 = Object.values(f1.files).join('\n');
  assert.match(a1, /RCC_PLLConfig\(RCC_PLLSource_HSE_Div1, RCC_PLLMul_9\)/);
  assert.match(a1, /GPIO_PinRemapConfig\(GPIO_Remap1_CAN1, ENABLE\)/);
  assert.match(a1, /USB_LP_CAN1_RX0_IRQHandler/);
  assert.match(a1, /typedef char zc_check_hse_value_is_8000000/, 'HSE_VALUE 编译期检查');
  const f4 = G.generate({ mcu: 'STM32F407VGT6', lib: 'spl', peripherals: FULL('CAN1') });
  const a4 = Object.values(f4.files).join('\n');
  assert.match(a4, /GPIO_PinAFConfig\(GPIOA, GPIO_PinSource9, 7\)/);
  assert.match(a4, /RCC_PLLConfig\(RCC_PLLSource_HSE, 8u, 336u, 2u, 7u\)/);
  assert.ok(f4.notes.some((n) => /HSE_VALUE=8000000/.test(n)), 'F4 标准库默认 25 MHz，要提醒');
  const f429 = G.generate({ mcu: 'STM32F429ZIT6', lib: 'spl', clock: { pll_n: 360 }, peripherals: [{ type: 'gpio', pin: 'PG13', mode: 'out' }] });
  assert.match(f429.files['zc_gen/zc_clock.c'], /PWR_OverDriveCmd\(ENABLE\)/);
});

test('选库：G0 没有标准库、GD32 没有 HAL、不认识的库名', () => {
  assert.match(G.generate({ mcu: 'STM32G071RBT6', lib: 'spl', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }] }).error, /G0 没有 ST 标准库/);
  assert.match(G.generate({ mcu: 'GD32F103C8T6', lib: 'hal', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }] }).error, /没有 ST 的 HAL/);
  assert.match(G.generate({ mcu: 'STM32F103C8T6', lib: 'll', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }] }).error, /lib 只能是/);
  assert.ok(G.generate({ mcu: 'STM32F103C8T6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }] }).files['zc_gen/zc_usart1.c'].includes('HAL_UART_Init'), '不写 lib 还是 HAL');
});

test('已有同名中断函数：生成 ZC_xxx_IRQ() 让用户在原来的中断里调用', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-1300-'));
  fs.writeFileSync(path.join(root, 'it.c'), 'void USART0_IRQHandler(void) { }\nvoid USBD_LP_CAN0_RX0_IRQHandler(void) { }\n');
  const g = G.generate({ mcu: 'GD32F103C8T6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }, { type: 'can', tx: 'PA12', rx: 'PA11' }] }, { root });
  assert.ok(g.ok);
  assert.ok(!/void USART0_IRQHandler/.test(g.files['zc_gen/zc_usart1.c']));
  assert.match(g.files['zc_gen/zc_usart1.c'], /void ZC_USART1_IRQ\(void\)/);
  assert.match(g.files['zc_gen/zc_can1.c'], /void ZC_CAN1_IRQ\(void\)/);
  assert.ok(g.notes.some((n) => /USART0_IRQHandler/.test(n)));
  fs.rmSync(root, { recursive: true, force: true });
});

// ---------- CAN ----------
test('CAN：过滤器寄存器值、位时序、算不出来时不生成', () => {
  assert.deepStrictEqual(CAN.filterRegs(null), { idH: 0, idL: 0, mH: 0, mL: 0, desc: '全接收' });
  const s = CAN.filterRegs({ id: 0x123 });
  assert.deepStrictEqual([s.idH, s.idL, s.mH, s.mL], [0x2460, 0, 0xFFE0, 0x0004], '标准帧：ID 左移 5 位，掩码带 IDE 位');
  const e = CAN.filterRegs({ id: 0x18FF0000, mask: 0x1FFF0000, ext: true });
  assert.deepStrictEqual([e.idH, e.idL, e.mH, e.mL], [0xC7F8, 0x0004, 0xFFF8, 0x0004], '扩展帧：ID 左移 3 位 + IDE');
  const g = G.generate({ mcu: 'STM32F103C8T6', peripherals: [{ type: 'can', tx: 'PB9', rx: 'PB8', bitrate: 500000 }] });
  assert.match(g.files['zc_gen/zc_can1.c'], /Prescaler = 9u[\s\S]*CAN_BS1_6TQ[\s\S]*CAN_BS2_1TQ/, '36 MHz / 9 / 8 = 500k，采样点 87.5%（和 1.29 的 can_timing 一致）');
  const bad = G.generate({ mcu: 'STM32F407VGT6', peripherals: [{ type: 'can', inst: 'CAN1', tx: 'PB9', rx: 'PB8', bitrate: 800000 }] });
  assert.ok(!bad.ok);
  assert.match(bad.error, /CAN 位时序/);
  const g0 = G.generate({ mcu: 'STM32G0B1RET6', peripherals: [{ type: 'can', inst: 'FDCAN1', tx: 'PA12', rx: 'PA11' }] });
  assert.ok(g0.ok && g0.warnings.some((w) => /FDCAN/.test(w)), 'G0 的 FDCAN 如实说明没有生成器');
});

test('CAN（HAL）：F103 / F407 双 CAN 真编译，生成的代码过 1.29 的 CAN 专项检查', { skip: !(H2.available() && fs.existsSync(path.join(process.env.ZC_STLIB || '/tmp/stlib', 'stm32f1xx_hal_driver'))) && '没有 HAL 库，跳过' }, () => {
  for (const p of [
    { mcu: 'STM32F103C8T6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }, { type: 'can', tx: 'PB9', rx: 'PB8', bitrate: 250000, filters: [{ id: 0x123 }, { id: 0x18FF0000, mask: 0x1FFF0000, ext: true }] }] },
    { mcu: 'STM32F103RCT6', peripherals: [{ type: 'can', tx: 'PA12', rx: 'PA11', bitrate: 1000000, mode: 'loopback' }] },
    { mcu: 'STM32F407VGT6', peripherals: [{ type: 'can', inst: 'CAN1', tx: 'PB9', rx: 'PB8', bitrate: 500000, mode: 'loopback' }, { type: 'can', inst: 'CAN2', tx: 'PB13', rx: 'PB12', bitrate: 125000 }] },
  ]) {
    const g = G.generate(p);
    assert.ok(g.ok, g.error);
    const r = H2.compile(g, p.mcu);
    assert.ok(r.ok, `${p.mcu}：\n${r.out.slice(0, 2000)}`);
    const all = Object.values(g.files).join('\n');
    assert.ok(!/HAL_CAN_RxFifo0MsgPendingCallback|HAL_CAN_IRQHandler/.test(all), '不定义 HAL 弱回调');
    const files = Object.entries(g.files).map(([file, src]) => ({ file, src }));
    const tc = T.check(null, { files, pclk1_hz: g.resource.derived.clock_mhz.pclk1 * 1e6 });
    assert.ok(tc.topics.includes('can'));
    const loop = p.peripherals.some((x) => x.mode === 'loopback');
    assert.deepStrictEqual(tc.issues.filter((i) => i.level !== 'note' && !(loop && i.rule === 'CAN-LOOPBACK')).map((i) => i.rule), [], JSON.stringify(tc.issues));
    if (loop) assert.ok(tc.issues.some((i) => i.rule === 'CAN-LOOPBACK'), '回环模式要提醒改回正常模式');
  }
  const two = G.generate({ mcu: 'STM32F407VGT6', peripherals: [{ type: 'can', inst: 'CAN2', tx: 'PB13', rx: 'PB12' }] });
  assert.match(two.files['zc_gen/zc_can2.c'], /__HAL_RCC_CAN1_CLK_ENABLE[\s\S]*FilterBank = 14u/, 'CAN2 要开 CAN1 时钟，过滤器从 14 开始');
});

// ---------- 51 PCA PWM ----------
test('51 PCA PWM：寄存器值、占空比边界、所有通道同频率、STC8H / STC89 如实说明', () => {
  const g = G.generate({ mcu: 'STC15W4K32S4', fosc_hz: 11059200, peripherals: [{ type: 'pwm', pin: 'P1.1', freq_hz: 20000, duty_permille: 250 }, { type: 'pwm', pin: 'P1.0', duty_permille: 0 }, { type: 'pwm', pin: 'P3.7', duty_permille: 1000 }] });
  assert.ok(g.ok, g.error);
  const c = g.files['zc_gen/zc_board.c'];
  assert.match(c, /CMOD = 0x02;/, '11.0592 MHz / 2 / 256 = 21.6 kHz 最接近 20 kHz');
  assert.match(c, /CCAP0L = 192u; CCAP0H = 192u;/, '25%：256 - 64');
  assert.match(c, /PCA_PWM1 = 0x03;[\s\S]*CCAP1L = 0u/, '0%：EPCnL = 1');
  assert.match(c, /PCA_PWM2 = 0x00;[\s\S]*CCAP2L = 0u/, '100%：CCAP = 0');
  assert.match(c, /ZC_SFR\(CCAPM2, 0xDC\)[\s\S]*ZC_SFR\(PCA_PWM2, 0xF4\)/);
  assert.ok(!g.warnings.some((w) => /共用一个频率/.test(w)), '只有第一路写了频率：不算冲突');
  const mixed = G.generate({ mcu: 'STC12C5A60S2', fosc_hz: 12000000, peripherals: [{ type: 'pwm', pin: 'P1.3', freq_hz: 4000 }, { type: 'pwm', pin: 'P1.4', freq_hz: 1000 }] });
  assert.ok(mixed.warnings.some((w) => /共用一个频率/.test(w)));
  const slow = G.generate({ mcu: 'STC12C5A60S2', fosc_hz: 12000000, peripherals: [{ type: 'pwm', pin: 'P1.3', freq_hz: 100 }] });
  assert.ok(slow.warnings.some((w) => /只能是 fosc/.test(w)), '100 Hz 做不到，要说明');
  const s8 = G.generate({ mcu: 'STC8H8K64U', fosc_hz: 24000000, peripherals: [{ type: 'pwm', pin: 'P1.0' }] });
  assert.ok(s8.warnings.some((w) => /STC8H 的高级 PWM/.test(w)));
  const s89 = G.generate({ mcu: 'STC89C52RC', fosc_hz: 11059200, peripherals: [{ type: 'pwm', pin: 'P1.0' }] });
  assert.ok(!s89.ok, 'STC89 没有硬件 PWM：资源检查报错');
});

test('51 PCA PWM：SDCC 编译 + 链接零警告（STC15 三路、STC12 两路，含 0% / 0.1% / 99.9% / 100%）', { skip: spawnSync('sdcc', ['-v']).status !== 0 && '没有 SDCC，跳过' }, () => {
  for (const p of [
    { mcu: 'STC15W4K32S4', fosc_hz: 11059200, peripherals: [{ type: 'uart', baud: 115200 }, { type: 'pwm', pin: 'P1.1', duty_permille: 1 }, { type: 'pwm', pin: 'P1.0', duty_permille: 0 }, { type: 'pwm', pin: 'P3.7', duty_permille: 999 }] },
    { mcu: 'STC12C5A60S2', fosc_hz: 12000000, peripherals: [{ type: 'pwm', pin: 'P1.3', duty_permille: 500 }, { type: 'pwm', pin: 'P1.4', duty_permille: 1000 }, { type: 'timer', timer: 'T0', freq_hz: 1000 }] },
  ]) {
    const g = G.generate(p);
    assert.ok(g.ok, g.error);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-c51-'));
    for (const [r, t] of Object.entries(g.files)) { fs.mkdirSync(path.join(dir, path.dirname(r)), { recursive: true }); fs.writeFileSync(path.join(dir, r), t); }
    const hooks = (g.files['zc_gen/zc_board.h'].match(/void (ZC_\w+_On(?:Tick|Edge))\(void\)/g) || []).map((x) => x + ' { }').join('\n');
    fs.writeFileSync(path.join(dir, 'zc_gen', 'main.c'), `#include "zc_board.h"\n${hooks}\nvoid main(void) { unsigned int d; ZC_Board_Init(); for (d = 0; d <= 1000u; d += 125u) ZC_PWM_SetDuty(0, d); for (;;) { } }\n`);
    for (const f of ['zc_board.c', 'main.c']) {
      const r = spawnSync('sdcc', ['-mmcs51', '--std-sdcc99', '-c', f], { cwd: path.join(dir, 'zc_gen'), encoding: 'utf8' });
      assert.ok(r.status === 0 && !/warning/i.test(r.stderr), `${p.mcu} ${f}：${r.stderr}`);
    }
    const l = spawnSync('sdcc', ['-mmcs51', 'main.rel', 'zc_board.rel', '-o', 'fw.ihx'], { cwd: path.join(dir, 'zc_gen'), encoding: 'utf8' });
    assert.strictEqual(l.status, 0, l.stderr);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- Bootloader ----------
const BOOTS = [
  { mcu: 'STM32F103C8T6', uart: { inst: 'USART1', tx: 'PA9', rx: 'PA10', baud: 115200 } },
  { mcu: 'STM32F103RCT6', uart: { inst: 'USART1', tx: 'PB6', rx: 'PB7' }, boot_kb: 16 },
  { mcu: 'STM32F407VGT6', uart: { inst: 'USART1', tx: 'PA9', rx: 'PA10' } },
  { mcu: 'STM32F411CEU6', uart: { inst: 'USART2', tx: 'PA2', rx: 'PA3' }, boot_kb: 16 },
];

test('Bootloader：布局、参数检查、App 侧文件、说明', () => {
  const g = B.generate(BOOTS[0]);
  assert.ok(g.ok, g.error);
  assert.deepStrictEqual(g.layout, { boot_addr: '0x08000000', boot_kb: 16, app_addr: '0x08004000', app_kb: 48, flag_addr: '0x20004FF0', ram_len_bytes: 20464 });
  assert.strictEqual(B.generate(BOOTS[0]).sha, g.sha);
  for (const f of ['zc_boot/boot/boot_main.c', 'zc_boot/boot/zc_ymodem.c', 'zc_boot/boot/zc_flash.c', 'zc_boot/boot/zc_boot_cfg.h', 'zc_boot/app/zc_app_boot.c', 'zc_boot/app_memory.ld', 'zc_boot/boot_memory.ld', 'zc_boot/README.txt']) assert.ok(g.files[f], f);
  assert.match(g.files['zc_boot/app_memory.ld'], /ORIGIN = 0x08004000, LENGTH = 48K/);
  assert.match(g.files['zc_boot/app_memory.ld'], /LENGTH = 20464/);
  assert.match(g.files['zc_boot/boot/zc_flash.c'], /FLASH_TYPEPROGRAM_HALFWORD/);
  assert.match(g.files['zc_boot/README.txt'], /IROM1 Start 0x08004000/);
  const f4 = B.generate(BOOTS[2]);
  assert.strictEqual(f4.layout.app_addr, '0x08008000');
  assert.match(f4.files['zc_boot/boot/zc_flash.c'], /FLASH_TYPEERASE_SECTORS[\s\S]*FLASH_VOLTAGE_RANGE_3/);
  assert.deepStrictEqual(B.f4Sectors(1024).map((s) => s.kb), [16, 16, 16, 16, 64, 128, 128, 128, 128, 128, 128, 128]);
  assert.strictEqual(B.f4Sectors(2048).length, 24);
  assert.match(B.generate({ ...BOOTS[2], boot_kb: 24 }).error, /扇区边界/);
  assert.match(B.generate({ ...BOOTS[1], boot_kb: 15 }).error, /页大小/);
  assert.match(B.generate({ ...BOOTS[0], uart: { ...BOOTS[0].uart, baud: 921600 } }).error, /误差/);
  assert.match(B.generate({ mcu: 'GD32F103C8T6', uart: { inst: 'USART1', tx: 'PA9', rx: 'PA10' } }).error, /GD32/);
  assert.match(B.generate({ mcu: 'STM32F103C8T6', uart: { inst: 'USART1', tx: 'PA9', rx: 'PB7' } }).error, /资源检查/);
  assert.match(B.generate({ mcu: 'STM32F103C8T6', uart: {} }).error, /引脚/);
});

test('Bootloader：1.29 的 Bootloader 专项检查（跳转顺序、栈顶检查、Flash 解锁 / 擦除 / 读回）全部通过', () => {
  for (const p of BOOTS) {
    const g = B.generate(p);
    const files = Object.entries(g.files).filter(([k]) => /\.(c|h)$/.test(k)).map(([file, src]) => ({ file, src }));
    const tc = T.check(null, { files });
    assert.ok(tc.topics.includes('boot'));
    assert.deepStrictEqual(tc.issues.filter((i) => i.level !== 'note').map((i) => `${i.rule}：${i.msg}`), [], p.mcu);
  }
});

for (const p of BOOTS) {
  test(`Bootloader 真编译 + 链接（-Os，放得进 Bootloader 区）：${p.mcu}；App 侧文件编译`, { skip: !(S.available() && fs.existsSync(path.join(process.env.ZC_STLIB || '/tmp/stlib', 'stm32f1xx_hal_driver'))) && '没有 HAL 库，跳过' }, () => {
    const g = B.generate(p);
    const boot = { files: Object.fromEntries(Object.entries(g.files).filter(([k]) => k.startsWith('zc_boot/boot/'))) };
    // 用生成的 boot_memory.ld 的 MEMORY 链接：放不下就链接失败
    const mem = g.files['zc_boot/boot_memory.ld'].match(/MEMORY\s*\{[\s\S]*?\}/)[0];
    const ld = S.ldScript('0x08000000', 1, 1).replace(/MEMORY\s*\{[\s\S]*?\}/, mem);
    const r = S.compile(boot, { lib: 'hal', mcu: p.mcu, main: false, opt: '-Os', ld });
    assert.ok(r.ok, `${p.mcu}：\n${r.out.slice(0, 3000)}\n${r.missingHandlers.join(',')}`);
    assert.ok(r.size.text + r.size.data <= g.layout.boot_kb * 1024, `Bootloader ${r.size.text + r.size.data} 字节放不进 ${g.layout.boot_kb} KB`);
    const app = { files: Object.fromEntries(Object.entries(g.files).filter(([k]) => k.startsWith('zc_boot/app/'))) };
    const amem = g.files['zc_boot/app_memory.ld'].match(/MEMORY\s*\{[\s\S]*?\}/)[0];
    const ra = S.compile(app, { lib: 'hal', mcu: p.mcu, main: '#include "zc_app_boot.h"\nint main(void) { ZC_App_Init(); ZC_App_EnterBootloader(); return 0; }\n', ld: S.ldScript('0x08000000', 1, 1).replace(/MEMORY\s*\{[\s\S]*?\}/, amem) });
    assert.ok(ra.ok, ra.out.slice(0, 2000));
  });
}

test('YMODEM 接收（电脑上实测，lrzsz 的 sz 当上位机）：正常、1K / 128 字节包、线路干扰、中途断开、文件太大、发成 hex', { skip: !Y.available() && '没有 sz（lrzsz）或 cc，跳过', timeout: 180000 }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ymf-'));
  for (const [p, unit, erase] of [[BOOTS[0], 2, 1024], [BOOTS[2], 4, 16384]]) {
    const g = B.generate(p);
    const b = Y.build(g, { unit, eraseUnit: erase });
    const appAddr = parseInt(g.layout.app_addr, 16);
    const top = 0x20000000 + g.layout.ram_len_bytes;
    const img = Y.fakeApp(path.join(d, 'app.bin'), 30001, { appAddr, ramTop: top });
    let r = await Y.run(b, path.join(d, 'app.bin'));
    assert.strictEqual(r.result, 0, r.stderr);
    assert.strictEqual(r.size, 30001);
    assert.strictEqual(r.bad, 0, '每个单元只写一次，写前都擦过');
    assert.ok(Buffer.compare(r.image, img) === 0, `${p.mcu}：写进 Flash 的内容和文件一致`);
    r = await Y.run(b, path.join(d, 'app.bin'), { noise: 0.0005 });
    assert.strictEqual(r.result, 0, '线路干扰：坏包 NAK 重发后仍然成功');
    assert.ok(Buffer.compare(r.image, img) === 0);
    r = await Y.run(b, path.join(d, 'app.bin'), { cutAfter: 12000, timeoutMs: 30000 });
    assert.strictEqual(r.result, -5, '中途断开：传输失败');
    assert.strictEqual(r.head, 'FFFFFFFF', '开头 8 字节没写：App 判定为无效，下次上电留在 Bootloader');
    Y.fakeApp(path.join(d, 'big.bin'), g.layout.app_kb * 1024 + 1, { appAddr, ramTop: top });
    assert.strictEqual((await Y.run(b, path.join(d, 'big.bin'))).result, -3, '比 App 区大');
    fs.writeFileSync(path.join(d, 'app.hex'), ':020000040800F2\n'.repeat(400));
    r = await Y.run(b, path.join(d, 'app.hex'));
    assert.strictEqual(r.result, -6, '发成 hex / 链接地址不对');
    assert.strictEqual(r.head, 'FFFFFFFF');
    Y.fakeApp(path.join(d, 'wrongaddr.bin'), 4096, { appAddr: 0x08000000, ramTop: top });
    assert.strictEqual((await Y.run(b, path.join(d, 'wrongaddr.bin'))).result, -6, '忘了改 App 的链接地址');
  }
  // 128 字节包（不加 -k）
  const g = B.generate(BOOTS[0]);
  const b = Y.build(g, { unit: 2, eraseUnit: 1024 });
  const img = Y.fakeApp(path.join(d, 'small.bin'), 1000, { appAddr: 0x08004000, ramTop: 0x20004FF0 });
  const r = await Y.run(b, path.join(d, 'small.bin'), { k128: true });
  assert.strictEqual(r.result, 0, r.stderr);
  assert.ok(Buffer.compare(r.image, img) === 0);
  fs.rmSync(d, { recursive: true, force: true });
});

// ---------- 内置 GCC 和 Bootloader 的配合 ----------
test('内置 GCC：不把 zc_boot/boot 编进 App；有 app_memory.ld 时 App 按 App 区链接', () => {
  const g = M('gccbuild');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-1300-'));
  for (const f of ['Src/main.c', 'zc_gen/zc_board.c', 'zc_boot/boot/boot_main.c', 'zc_boot/app/zc_app_boot.c']) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), ''); }
  const src = g.scan(root).sources.map((x) => path.relative(root, x).replace(/\\/g, '/'));
  assert.deepStrictEqual(src, ['Src/main.c', 'zc_boot/app/zc_app_boot.c', 'zc_gen/zc_board.c']);
  assert.strictEqual(g.appMemory(root), null);
  fs.writeFileSync(path.join(root, 'zc_boot', 'app_memory.ld'), B.generate(BOOTS[0]).files['zc_boot/app_memory.ld']);
  const m = g.appMemory(root);
  assert.deepStrictEqual(m, { flashOrigin: '0x08004000', flashLen: '48K', ramLen: '20464' });
  const ld = g.linkerScript({ name: 'STM32F103C8', flashKB: 64, ramKB: 20 }, m);
  assert.match(ld, /FLASH \(rx\)  : ORIGIN = 0x08004000, LENGTH = 48K/);
  assert.match(ld, /RAM   \(xrw\) : ORIGIN = 0x20000000, LENGTH = 20464/);
  assert.match(g.linkerScript({ name: 'STM32F103C8', flashKB: 64, ramKB: 20 }), /ORIGIN = 0x08000000, LENGTH = 64K/, '没有 Bootloader 时不变');
  fs.rmSync(root, { recursive: true, force: true });
});

// ---------- 工具接口 ----------
test('code_generate 工具：lib、bootloader 参数，说明和提示词', async () => {
  // Electron 用最小桩代替（和 tools.test.js 一样）
  const Module = require('module');
  const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ud-'));
  const stub = { app: { getPath: () => UD, getVersion: () => '1.30.0-test' }, safeStorage: { isEncryptionAvailable: () => false }, shell: { openPath: async () => '' } };
  const orig = Module._load;
  Module._load = function (req, ...rest) { return req === 'electron' ? stub : orig.call(this, req, ...rest); };
  const { createTools } = M('tools');
  const defs = {};
  const fakeSdk = { tool: (name, desc, schema, handler) => { defs[name] = { desc, schema, handler }; return { name }; }, createSdkMcpServer: (o) => o };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-1300-'));
  let mcu = 'GD32F103C8T6';
  createTools(fakeSdk, { cwd: root, projectId: 'p', projectPath: root, chatId: 'c', mcu: () => mcu });
  const d = defs.code_generate;
  assert.ok(d.schema.lib && d.schema.bootloader);
  assert.match(d.desc, /ST 标准库/);
  assert.match(d.desc, /Bootloader/);
  const call = async (a) => JSON.parse((await d.handler(a)).content[0].text);
  let r = await call({ peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(fs.readFileSync(path.join(root, 'zc_gen', 'zc_usart1.c'), 'utf8').includes('usart_baudrate_set'), 'GD32 自动用固件库');
  mcu = 'STM32F103C8T6';
  r = await call({ bootloader: { uart: { inst: 'USART1', tx: 'PA9', rx: 'PA10' } } });
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.layout.app_addr, '0x08004000');
  assert.ok(fs.existsSync(path.join(root, 'zc_boot', 'boot', 'boot_main.c')));
  assert.match(r.next, /真实板子/);
  r = await call({ bootloader: { uart: { inst: 'USART1', tx: 'PA9', rx: 'PA10' }, boot_kb: 4 } });
  assert.ok(!r.ok);
  assert.match(r.error, /至少要 8 KB/);
  const engineSrc = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'engine.js'), 'utf8');
  assert.match(engineSrc, /lib: "spl"/);
  assert.match(engineSrc, /YMODEM Bootloader/);
  const P = M('permissions');
  assert.match(P.scopeOf('mcp__zcraft__code_generate', { bootloader: {} }, { project: { path: root, name: 'x' }, cwd: root }).path, /zc_boot/);
  Module._load = orig;
  fs.rmSync(root, { recursive: true, force: true });
});

// ---------- 产品里的真实路径：内置 GCC + 芯片包 ----------
const PACKS = process.env.ZC_PACKS || '/tmp/tc/packs';
const XGCC = ['/tmp/gl/xpack-arm-none-eabi-gcc-14.2.1-1.1/bin/arm-none-eabi-gcc', '/usr/bin/arm-none-eabi-gcc'].find((f) => fs.existsSync(f));

test('内置 GCC + GD32 芯片包：编译生成的 GD32 固件库代码（零警告），F103C8 / F303RC', { skip: !(XGCC && fs.existsSync(path.join(PACKS, 'gd32', 'pack.json'))) && '没有 GD32 芯片包（ZC_PACKS），跳过', timeout: 300000 }, async () => {
  const GB = M('gccbuild');
  for (const mcu of ['GD32F103C8T6', 'GD32F303RCT6']) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-1300-'));
    const r = G.generate({ mcu, peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }, { type: 'gpio', pin: 'PC13', mode: 'out', label: 'led' }, { type: 'pwm', timer: 'TIM3', channel: 1, pin: 'PA6' }, { type: 'timer', timer: 'TIM2', freq_hz: 1000 }, { type: 'can', tx: 'PB9', rx: 'PB8' }, { type: 'i2c', inst: 'I2C1', scl: 'PB6', sda: 'PB7' }, { type: 'adc', pins: ['PA1'] }] }, { root: d });
    G.write(d, r);
    fs.writeFileSync(path.join(d, 'main.c'), '#include "zc_board.h"\nint main(void)\n{\n  if (ZC_SystemClock_Config() != 0) { for (;;) { } }\n  (void)ZC_Board_Init();\n  for (;;) { ZC_LED_TOGGLE(); }\n}\n');
    const b = await GB.build({ root: d, mcu, gcc: XGCC, packDir: path.join(PACKS, 'gd32'), jobs: 4 });
    assert.ok(b.ok, `${mcu}：${b.message}\n${JSON.stringify(b.diagnostics || '').slice(0, 1500)}`);
    assert.match(b.library, /GD32 标准库/);
    assert.deepStrictEqual((b.diagnostics || []).filter((x) => x.level === 'warning' && /zc_gen|main\.c/.test(x.file || '')).map((x) => x.message), []);
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('内置 GCC：App 和 Bootloader 在同一个工程里时，App 按 0x08004000 链接、栈顶让出升级标志、不带 Bootloader 的 main', { skip: !XGCC && '没有 arm-none-eabi-gcc，跳过', timeout: 300000 }, async () => {
  const GB = M('gccbuild');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-1300-'));
  G.write(d, G.generate({ mcu: 'STM32F103C8T6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }, { type: 'gpio', pin: 'PC13', mode: 'out', label: 'led' }] }, { root: d }));
  G.write(d, B.generate(BOOTS[0]));
  fs.writeFileSync(path.join(d, 'main.c'), '#include "stm32f1xx_hal.h"\n#include "zc_board.h"\n#include "zc_app_boot.h"\nvoid SysTick_Handler(void) { HAL_IncTick(); }\nint main(void)\n{\n  ZC_App_Init();\n  HAL_Init();\n  (void)ZC_Board_Init();\n  for (;;) { ZC_LED_TOGGLE(); HAL_Delay(500); if (zc_rb_count(&zc_usart1_rx) > 0u) ZC_App_EnterBootloader(); }\n}\n');
  const b = await GB.build({ root: d, mcu: 'STM32F103C8T6', gcc: XGCC, jobs: 4 });
  if (!b.ok && /芯片包|pack/.test(b.message || '')) return;   // 没有内置 F1 包的环境
  assert.ok(b.ok, b.message);
  const elf = path.join(d, b.elf || (b.artifacts && b.artifacts.elf));
  const tool = (t) => XGCC.replace(/gcc$/, t);
  const h = spawnSync(tool('objdump'), ['-h', elf], { encoding: 'utf8' }).stdout;
  assert.match(h, /\.isr_vector\s+\w+\s+08004000/, '向量表在 App 区开头');
  const nm = spawnSync(tool('nm'), [elf], { encoding: 'utf8' }).stdout;
  assert.match(nm, /20004ff0 \w _estack/, '栈顶 = RAM 末尾 - 16 字节');
  assert.ok(!/zc_ymodem_receive/.test(nm), 'Bootloader 的代码没编进 App');
  fs.rmSync(d, { recursive: true, force: true });
});
