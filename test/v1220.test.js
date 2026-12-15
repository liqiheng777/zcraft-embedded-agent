'use strict';
// 1.22.0：资源求解、代码生成（真编译）、主机测试、静态分析、需求工程、硬件研究、架构设计
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const M = (n) => require(path.join(__dirname, '..', 'app', 'src', 'main', n));
const R = M('resource');
const C = M('codegen');
const H = M('hosttest');
const S = M('statictool');
const E = M('reqeng');
const HW = M('hwresearch');
const A = M('archplan');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc1220-'));
const has = (cmd) => { try { execFileSync(cmd, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } };
const GCC = has('arm-none-eabi-gcc') ? 'arm-none-eabi-gcc' : null;
const HOSTCC = has('gcc') || has('clang');
const TIDY = has('clang-tidy');

/* ---------------- 资源求解 ---------------- */
test('资源：引脚冲突、SWD 引脚、封装上没有的引脚、小容量没有的外设', () => {
  const r = R.check({ mcu: 'STM32F103C8T6', peripherals: [
    { type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }, { type: 'gpio', pin: 'PA9', mode: 'out' },
    { type: 'gpio', pin: 'PA13', mode: 'out' }, { type: 'gpio', pin: 'PC0', mode: 'out' }] });
  const codes = r.errors.map((e) => e.code);
  assert.ok(codes.includes('PIN_CONFLICT') && codes.includes('PIN_SWD') && codes.includes('PIN_MISSING'), codes.join(','));
  assert.ok(!R.check({ mcu: 'STM32F103C6T6', peripherals: [{ type: 'uart', inst: 'USART3', tx: 'PB10', rx: 'PB11' }] }).ok, '小容量没有 USART3');
  assert.ok(R.check({ mcu: 'STM32F103RCT6', peripherals: [{ type: 'gpio', pin: 'PC0', mode: 'out' }] }).ok, '64 脚有 PC0');
  assert.strictEqual(R.check({ mcu: 'nRF52840', peripherals: [] }).supported, false);   // 1.28.0 起 F4 已支持，改用表外芯片
});

test('资源：重映射组（同一外设必须整体选一组）、JTAG 引脚自动关闭 JTAG', () => {
  const ok = R.check({ mcu: 'STM32F103C8T6', peripherals: [{ type: 'pwm', timer: 'TIM2', channel: 3, pin: 'PA2', freq_hz: 1000 }, { type: 'pwm', timer: 'TIM2', channel: 1, pin: 'PA15', freq_hz: 1000 }] });
  assert.ok(ok.ok, JSON.stringify(ok.errors));
  assert.deepStrictEqual(ok.derived.remap, ['__HAL_AFIO_REMAP_TIM2_PARTIAL_1']);
  assert.strictEqual(ok.derived.jtag, 'SWJ_NOJTAG');
  const mix = R.check({ mcu: 'STM32F103C8T6', peripherals: [{ type: 'pwm', timer: 'TIM3', channel: 1, pin: 'PB4', freq_hz: 20000 }, { type: 'pwm', timer: 'TIM3', channel: 2, pin: 'PA7', freq_hz: 20000 }] });
  assert.ok(mix.errors.some((e) => e.code === 'AF_REMAP_MIX'));
  const bad = R.check({ mcu: 'STM32F103C8T6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PB6', rx: 'PA10' }] });
  assert.ok(bad.errors.some((e) => e.code === 'AF_MISMATCH' && /PB6/.test(e.msg)));
});

test('资源：DMA 通道冲突（RM0008 表 78）、定时器同组频率必须一致、PSC/ARR、波特率误差、I2C/SPI/ADC 限制、EXTI 线冲突', () => {
  const r = R.check({ mcu: 'STM32F103C8T6', clock: { apb1_div: 2 }, peripherals: [
    { type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', baud: 115200, dma_rx: true },
    { type: 'spi', inst: 'SPI2', sck: 'PB13', mosi: 'PB15', speed_hz: 40e6, dma_tx: true },
    { type: 'pwm', timer: 'TIM3', channel: 1, pin: 'PA6', freq_hz: 20000 }, { type: 'pwm', timer: 'TIM3', channel: 2, pin: 'PA7', freq_hz: 1000 },
    { type: 'i2c', inst: 'I2C1', scl: 'PB6', sda: 'PB7', speed_hz: 1e6 },
    { type: 'gpio', pin: 'PA1', mode: 'exti' }, { type: 'gpio', pin: 'PB1', mode: 'exti' },
  ] });
  const codes = r.errors.map((e) => e.code);
  for (const c of ['DMA_CONFLICT', 'TIM_FREQ', 'I2C_SPEED', 'EXTI_LINE']) assert.ok(codes.includes(c), c + ' / ' + codes.join(','));
  assert.ok(/通道 5/.test(r.errors.find((e) => e.code === 'DMA_CONFLICT').msg));
  assert.deepStrictEqual([r.derived.spi.SPI2.prescaler, r.derived.spi.SPI2.actual_hz], [2, 18e6], 'SPI2 在 APB1 36 MHz，最快 /2 = 18 MHz');
  const t = R.check({ mcu: 'STM32F103C8T6', peripherals: [{ type: 'pwm', timer: 'TIM3', channel: 1, pin: 'PA6', freq_hz: 20000 }] }).derived.timer.TIM3;
  assert.deepStrictEqual([t.clock_hz, t.psc, t.arr, t.actual_hz], [72e6, 0, 3599, 20000]);
  const u = R.check({ mcu: 'STM32F103C8T6', peripherals: [{ type: 'uart', inst: 'USART2', tx: 'PA2', rx: 'PA3', baud: 115200 }] }).derived.uart.USART2;
  assert.strictEqual(u.bus_hz, 36e6);
  assert.ok(Math.abs(u.err_pct) < 0.2, String(u.err_pct));
  const adc = R.check({ mcu: 'STM32F103C8T6', clock: { adc_div: 2 }, peripherals: [{ type: 'adc', inst: 'ADC1', pins: ['PA0', 'PB5'] }] });
  assert.ok(adc.errors.some((e) => e.code === 'ADC_CLK') && adc.errors.some((e) => e.code === 'ADC_PIN'));
  const mem = R.check({ mcu: 'STM32F103C8T6', peripherals: [{ type: 'gpio', pin: 'PC13', mode: 'out' }], build: { flash_used: 70000, ram_used: 18000 }, ram_buffers_bytes: 4096 });
  assert.ok(mem.errors.some((e) => e.code === 'FLASH') && mem.errors.some((e) => e.code === 'RAM'));
});

/* ---------------- 代码生成 ---------------- */
const SPEC = { mcu: 'STM32F103C8T6', peripherals: [
  { type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', baud: 115200 },
  { type: 'uart', inst: 'USART2', tx: 'PA2', rx: 'PA3', baud: 9600, dma_rx: true },
  { type: 'i2c', inst: 'I2C1', scl: 'PB8', sda: 'PB9', speed_hz: 400000 },
  { type: 'spi', inst: 'SPI2', sck: 'PB13', miso: 'PB14', mosi: 'PB15', nss: 'PB12', speed_hz: 4000000, mode: 3 },
  { type: 'pwm', timer: 'TIM3', channel: 1, pin: 'PB4', freq_hz: 20000, duty_permille: 250 },
  { type: 'pwm', timer: 'TIM3', channel: 2, pin: 'PB5', freq_hz: 20000 },
  { type: 'timer', timer: 'TIM2', freq_hz: 1000 },
  { type: 'adc', inst: 'ADC1', pins: ['PA0', 'PA1'], dma: true },
  { type: 'gpio', pin: 'PC13', mode: 'out', label: 'led', active_low: true },
  { type: 'gpio', pin: 'PB0', mode: 'exti', label: 'key', edge: 'falling' },
], modules: { debounce: { keys: 2 }, crc: { kinds: ['crc32', 'crc16_modbus', 'crc8', 'crc8_maxim', 'crc16_ccitt_false', 'crc16_xmodem'] }, fsm: [{ name: 'door', states: ['closed', 'opening', 'open'], events: ['btn', 'limit'], transitions: [{ from: 'closed', event: 'btn', to: 'opening', action: 'motor_on' }, { from: 'opening', event: 'limit', to: 'open', action: 'motor_off' }, { from: 'open', event: 'btn', to: 'closed' }] }] } };
const MAIN = `#include "zc_board.h"
#include "zc_debounce.h"
#include "zc_crc.h"
#include "zc_fsm_door.h"
void motor_on(void) {}
void motor_off(void) {}
static void SystemClock_Config(void) {
  RCC_OscInitTypeDef o = {0}; RCC_ClkInitTypeDef c = {0};
  o.OscillatorType = RCC_OSCILLATORTYPE_HSE; o.HSEState = RCC_HSE_ON; o.HSEPredivValue = RCC_HSE_PREDIV_DIV1;
  o.PLL.PLLState = RCC_PLL_ON; o.PLL.PLLSource = RCC_PLLSOURCE_HSE; o.PLL.PLLMUL = RCC_PLL_MUL9;
  HAL_RCC_OscConfig(&o);
  c.ClockType = RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_SYSCLK | RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;
  c.SYSCLKSource = RCC_SYSCLKSOURCE_PLLCLK; c.AHBCLKDivider = RCC_SYSCLK_DIV1; c.APB1CLKDivider = RCC_HCLK_DIV2; c.APB2CLKDivider = RCC_HCLK_DIV1;
  HAL_RCC_ClockConfig(&c, FLASH_LATENCY_2);
}
void SysTick_Handler(void) { HAL_IncTick(); }
int main(void) {
  uint8_t b; HAL_Init(); SystemClock_Config(); ZC_Board_Init(); door_fsm_init();
  for (;;) {
    if (zc_rb_get(&zc_usart1_rx, &b)) ZC_USART1_Write(&b, 1);
    if (zc_key_update(0, ZC_KEY_ACTIVE(), HAL_GetTick()) == ZC_KEY_PRESS) { ZC_LED_TOGGLE(); door_fsm_dispatch(DOOR_E_btn); }
    ZC_TIM3_SetDuty(1, (uint16_t)(ZC_ADC1_Read(0) * 1000u / 4095u));
    ZC_USART2_Poll();
    (void)zc_crc16_modbus(&b, 1);
  }
}
`;

test('代码生成：相同参数逐字节相同；资源计划有错误时拒绝生成；参数校验', () => {
  const a = C.generate(SPEC);
  const b = C.generate(JSON.parse(JSON.stringify(SPEC)));
  assert.ok(a.ok);
  assert.strictEqual(a.sha, b.sha);
  assert.deepStrictEqual(Object.keys(a.files).filter((f) => f.endsWith('.c')).length, 13);
  assert.ok(!/\d{4}-\d{2}-\d{2}|Date|time\(/.test(Object.values(a.files).join('')), '文件里不写时间');
  const bad = C.generate({ mcu: 'STM32F103C8T6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }, { type: 'gpio', pin: 'PA9', mode: 'out' }] });
  assert.ok(!bad.ok && /不能跳过/.test(bad.error));
  assert.throws(() => C.ringbuf({ size: 100 }), /2 的幂/);
  assert.throws(() => C.fsm({ name: 'x', states: ['a', 'b'], events: ['e'], transitions: [{ from: 'a', event: 'e', to: 'c' }] }), /不存在的状态/);
  assert.deepStrictEqual(C.fsm({ name: 'x', states: ['a', 'b', 'c'], events: ['e'], transitions: [{ from: 'a', event: 'e', to: 'b' }] }).warnings.length, 1, '提示进不去的状态');
});

test('代码生成：工程里已有同名中断函数时不重复定义，改为生成 ZC_xxx_IRQ()', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'stm32f1xx_it.c'), 'void USART1_IRQHandler(void)\n{\n  HAL_UART_IRQHandler(&huart1);\n}\n');
  const r = C.generate({ mcu: 'STM32F103C8T6', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10' }] }, { root });
  const src = r.files['zc_gen/zc_usart1.c'];
  assert.ok(!/void USART1_IRQHandler/.test(src) && /void ZC_USART1_IRQ\(void\)/.test(src));
  assert.ok(r.notes.some((n) => /ZC_USART1_IRQ/.test(n)));
});

test('代码生成：CRC 参考实现和标准校验值一致', () => {
  const s = Buffer.from('123456789');
  for (const [k, c] of Object.entries(C.CRC)) assert.strictEqual(C.crcRef(k, s), c.check >>> 0, k);
});

test('代码生成：全部外设 + 通用模块用内置 GCC + HAL 真编译通过，生成代码零警告', { skip: !GCC }, async () => {
  const root = tmp();
  C.write(root, C.generate(SPEC, { root }));
  fs.writeFileSync(path.join(root, 'main.c'), MAIN);
  const r = await M('gccbuild').build({ root, mcu: 'STM32F103C8T6', gcc: GCC, opt: 'O1' });
  assert.ok(r.ok, JSON.stringify((r.diagnostics || []).slice(0, 4)));
  assert.deepStrictEqual((r.diagnostics || []).filter((d) => String(d.file || '').startsWith('zc_gen')), []);
  assert.ok(fs.existsSync(path.join(root, 'build', 'zcraft-gcc', 'compile_commands.json')), '编译时写出编译数据库');
});

/* ---------------- 主机测试 ---------------- */
test('主机测试：生成的环形缓冲区 / 消抖（含 49.7 天回绕）/ CRC / 状态机在电脑上带检查器跑通', { skip: !HOSTCC }, async () => {
  const root = tmp();
  C.write(root, C.generate({ modules: { ...SPEC.modules, ringbuf: { size: 256 } } }));
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'hosttest', 'test_gen.c'), path.join(root, 'test_gen.c'));
  const r = await H.runTests({ root, sources: ['zc_gen/zc_ringbuf.c', 'zc_gen/zc_debounce.c', 'zc_gen/zc_crc.c', 'zc_gen/zc_fsm_door.c'], tests: ['test_gen.c'], includes: ['zc_gen'] });
  assert.ok(r.ok, JSON.stringify(r.failures || r.message || r.output));
  assert.strictEqual(r.total, 4);
  assert.match(r.caveat, /不代表芯片上/);
});

test('主机测试：数组越界被检查器发现；断言失败给出文件和行；直接操作外设的文件被拒绝', { skip: !HOSTCC }, async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'buf.c'), 'int sum4(const int *a) { int s = 0; for (int i = 0; i <= 4; i++) s += a[i]; return s; }\n');
  fs.writeFileSync(path.join(root, 't.c'), '#include "zc_test.h"\nint sum4(const int *a);\nZC_TEST(sum) { int *p = (int *)__builtin_malloc(4 * sizeof(int)); for (int i = 0; i < 4; i++) p[i] = 1; ZC_CHECK_EQ(sum4(p), 4); __builtin_free(p); }\nZC_TEST(fails) { ZC_CHECK_EQ(1 + 1, 3); }\n');
  const r = await H.runTests({ root, sources: ['buf.c'], tests: ['t.c'] });
  assert.ok(!r.ok);
  if (r.sanitizers.includes('address')) assert.ok(r.sanitizer_findings.some((x) => /AddressSanitizer|heap-buffer-overflow/.test(x)) || /heap-buffer-overflow/.test(r.output_tail), r.output_tail);
  fs.writeFileSync(path.join(root, 'ok.c'), 'int one(void){return 1;}\n');
  fs.writeFileSync(path.join(root, 't2.c'), '#include "zc_test.h"\nint one(void);\nZC_TEST(a) { ZC_CHECK_EQ(one(), 1); }\nZC_TEST(b) { ZC_CHECK_EQ(one() + 1, 3); }\n');
  const r2 = await H.runTests({ root, sources: ['ok.c'], tests: ['t2.c'] });
  assert.strictEqual(r2.passed, 1);
  assert.ok(r2.failures.some((f) => /t2\.c:4/.test(f) && /实际 2，期望 3/.test(f)), JSON.stringify(r2.failures));
  fs.writeFileSync(path.join(root, 'hw.c'), '#include "x.h"\nvoid f(void){ GPIOA->ODR = 1; }\n');
  assert.match((await H.runTests({ root, sources: ['hw.c'], tests: ['t2.c'] })).message, /不能在电脑上测试/);
});

/* ---------------- 静态分析 ---------------- */
test('静态分析：解析 clang-tidy / Cppcheck 输出，厂商库跳过，分 problem 和 hint', () => {
  const t = S.parseTidy('/p/User/main.c:12:9: warning: Dereference of null pointer (loaded from variable \'p\') [clang-analyzer-core.NullDereference]\n/p/Drivers/HAL/x.c:3:1: warning: x [clang-analyzer-core.NullDereference]\n/p/User/a.c:5:3: warning: Value stored to \'x\' is never read [clang-analyzer-deadcode.DeadStores]\n', '/p');
  assert.deepStrictEqual(t.map((x) => [x.file, x.level]), [[path.join('User', 'main.c'), 'problem'], [path.join('User', 'a.c'), 'hint']]);
  const c = S.parseCppcheck('/p/User/main.c|20|error|arrayIndexOutOfBounds|Array \'a[4]\' accessed at index 4, which is out of bounds.\n/p/User/main.c|30|style|variableScope|The scope can be reduced\n/p/User/x.c|1|information|missingInclude|x\n', '/p');
  assert.deepStrictEqual(c.map((x) => x.level), ['problem', 'hint']);
});

test('静态分析：用编译数据库跑 clang-tidy，找到工程代码里的缺陷，不报生成的代码和 HAL', { skip: !GCC || !TIDY }, async () => {
  const root = tmp();
  C.write(root, C.generate(SPEC, { root }));
  fs.writeFileSync(path.join(root, 'main.c'), MAIN + '\nint zc_bug(int *p, int n) { if (n > 3) p = 0; return *p; }\n');
  assert.ok((await M('gccbuild').build({ root, mcu: 'STM32F103C8T6', gcc: GCC, opt: 'O1' })).ok);
  const r = await S.analyze({ root, tools: { gcc: GCC } });
  assert.ok(r.ok, r.message);
  assert.ok(r.findings.some((f) => f.level === 'problem' && f.file === 'main.c' && /null/i.test(f.message)), JSON.stringify(r.findings));
  assert.ok(!r.findings.some((f) => /^zc_gen|Drivers|packs/.test(f.file)), JSON.stringify(r.findings));
  assert.match((await S.analyze({ root: tmp() })).message, /先用内置 GCC 编译/);
});

/* ---------------- 需求工程 ---------------- */
test('需求工程：鱼缸远程监控 → 远程监控 + 水相关模板，待确认项带推荐值，隐含需求有验收标准', () => {
  const r = E.analyze({ goal: '我想做一个能远程监控鱼缸的设备', profile: { experience: '做过几个小项目', budget: '100 元以内' } });
  assert.deepStrictEqual(r.domains, ['远程监控 / 物联网设备', '水相关（鱼缸 / 水箱 / 浇花 / 水质）']);
  assert.ok(!r.need_profile);
  const net = r.to_confirm.find((x) => x.key === 'net');
  assert.ok(net.recommend && net.options.includes(net.recommend));
  assert.strictEqual(r.to_confirm.find((x) => x.key === 'offline').recommend, '丢掉，恢复后接着报', '低预算推荐简单方案');
  assert.ok(r.implicit.some((x) => /防水/.test(x.title)) && r.implicit.every((x) => x.acceptance.length > 6));
  assert.ok(E.analyze({ goal: '把这份真题 PDF 整理成 Word' }).implicit.some((x) => /图片/.test(x.title)), '非嵌入式任务也补隐含要求');
  assert.ok(E.analyze({ goal: '做个温度计' }).need_profile);
});

test('需求工程：冲突检测、最终清单编号和来源、缺验收标准被拒绝、强电控制自动加安全需求', () => {
  const c = E.conflictsOf({ battery: '18650 锂电池（可充电）', report_s: '每 1 秒', net: 'WiFi（家里有路由器）' });
  assert.ok(c.some((x) => x.id === 'battery_fast_wifi' && x.options.length >= 2));
  assert.deepStrictEqual(E.conflictsOf({ net: 'WiFi（家里有路由器）', report_s: '每 1 分钟' }), []);
  assert.deepStrictEqual(E.validateItems([{ title: '能显示温度', acceptance: '' }], '明确需求').length, 1);
  const a = E.analyze({ goal: '鱼缸温度监控，要能控制加热棒' });
  const f = E.finalize({ goal: '鱼缸温度监控，要能控制加热棒', explicit: [{ title: '显示水温', acceptance: '屏幕每秒刷新一次水温，精度 0.1 ℃' }], implicit: a.implicit.slice(0, 1), to_confirm: a.to_confirm, answers: { actuate: '控制加热棒' }, profile: { experience: '刚入门（第一次做）' } });
  assert.deepStrictEqual(f.requirements.map((x) => x.id).slice(0, 3), ['R1', 'R2', 'R3']);
  assert.strictEqual(f.requirements[0].source, 'user_said');
  assert.ok(f.requirements.some((x) => x.source === 'user_confirmed' && /加热棒/.test(x.title)));
  assert.ok(f.requirements.some((x) => x.source === 'recommended_default'));
  assert.ok(f.requirements.some((x) => /强电控制必须安全隔离/.test(x.title) && x.priority === 'high'));
  assert.ok(f.conflicts.some((x) => x.id === 'beginner_mains'));
});

/* ---------------- 硬件研究 ---------------- */
const DS = '## 第 1 页\nSSD1306 128x64 Dot Matrix OLED driver\n## 第 2 页\nThe slave address is 0111100 (0x3C) when SA0 is LOW.\nVDD operating voltage 1.65V to 3.3V.\n## 第 3 页\nAfter VDD becomes stable, wait at least 100 ms then send display ON command (AFh).\n';
test('硬件研究：按页拆分；原文对不上的规格降为"未核实"；影响地址 / 电压的分歧标为阻塞', async () => {
  assert.deepStrictEqual(HW.splitPages(DS).map((p) => p.page), [1, 2, 3]);
  const calls = [];
  const ask = async (prompt, system, valid) => {
    calls.push(system);
    if (/研究员/.test(system)) return { json: { specs: [
      { item: 'I2C 地址', value: '0x3C', page: 2, quote: 'The slave address is 0111100 (0x3C) when SA0 is LOW.', status: 'known' },
      { item: 'VDD 工作电压', value: '5V', page: 2, quote: 'VDD operating voltage 1.65V to 5.5V', status: 'known' },
      { item: '上电等待', value: '100 ms', page: 3, quote: 'wait at least 100 ms', status: 'known' },
      { item: '刷新率', value: '', page: 0, quote: '', status: 'unknown' },
    ] }, usage: {} };
    return { json: { reviews: [{ n: 1, verdict: 'agree' }, { n: 2, verdict: 'disagree', correct_value: '1.65~3.3V', reason: '原文是 3.3V' }, { n: 3, verdict: 'agree' }, { n: 4, verdict: 'unclear' }], missing: ['SA0 接高电平时的地址'] }, usage: {} };
  };
  const r = await HW.research({ ask, text: DS, subject: 'SSD1306', question: 'I2C 地址 电压 上电时序' });
  assert.strictEqual(calls.length, 2, '提取和复核是两个独立会话');
  assert.notStrictEqual(calls[0], calls[1]);
  const by = Object.fromEntries(r.specs.map((s) => [s.item, s]));
  assert.strictEqual(by['I2C 地址'].status, 'known');
  assert.strictEqual(by['VDD 工作电压'].status, 'disputed');
  assert.ok(by['VDD 工作电压'].checks.some((c) => /找不到/.test(c)), '编造的原文被程序发现');
  assert.ok(r.blocking && r.disputes[0].major);
  assert.ok(r.not_covered.includes('SA0 接高电平时的地址'));
  const none = await HW.research({ ask, text: '## 第 1 页\n \n', subject: 'x', question: 'y' });
  assert.ok(none.need_source);
});

/* ---------------- 架构设计 ---------------- */
test('架构设计：有阻塞问题时按反向审查修订一次；方案带版本号，推翻时记录原因', async () => {
  const sys = [];
  let n = 0;
  const ask = async (prompt, system) => {
    sys.push(system);
    if (!/反向审查/.test(system)) { n++; return { json: { summary: n === 1 ? '主循环轮询' : '中断 + 环形缓冲区', modules: [{ name: 'uart' }], key_choices: [{ topic: '接收', candidates: [{ option: '轮询' }, { option: '中断' }], choice: n === 1 ? '轮询' : '中断', reason: 'x' }] }, usage: {} }; }
    return { json: n === 1 ? { verdict: 'revise', issues: [{ severity: 'blocking', about: '接收', problem: '115200 下轮询会丢字节' }] } : { verdict: 'ok', issues: [] }, usage: {} };
  };
  const r = await A.plan({ ask, task: '串口收命令控制 LED' });
  assert.ok(r.revised && r.plan.summary === '中断 + 环形缓冲区' && !r.unresolved_blocking.length);
  assert.strictEqual(sys.filter((s) => /反向审查/.test(s)).length, 2);
  const root = tmp();
  assert.strictEqual(A.save(root, r, { task: 't' }).version, 1);
  const v2 = A.save(root, r, { task: 't', supersedeReason: '换成 DMA' });
  assert.deepStrictEqual([v2.version, v2.supersedes.version, v2.supersedes.reason], [2, 1, '换成 DMA']);
  assert.strictEqual(A.latest(root).version, 2);
});

test('组件：主机编译器（LLVM-MinGW）和 Cppcheck 已登记；新工具有归类', () => {
  const D = M('deps');
  assert.ok(D.COMPONENTS['llvm-mingw'] && D.COMPONENTS.cppcheck.kind === 'detect_only');
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'tools.js'), 'utf8');
  const auto = src.slice(src.indexOf('const AUTO_ALLOW'), src.indexOf('].map', src.indexOf('const AUTO_ALLOW')));
  for (const n of ['resource_check', 'host_test', 'static_check', 'req_analyze', 'req_confirm', 'hw_research', 'arch_plan']) assert.ok(auto.includes(`'${n}'`), n);
  assert.ok(!auto.includes("'code_generate'"), '写文件的代码生成要走授权');
  assert.strictEqual(M('permissions').categoryOf('mcp__zcraft__code_generate'), 'file_edit');
});

/* ---------------- 12-10 修订：多轮需求、物料预算 ---------------- */
const B = M('bom');
test('物料预算：淘宝 / 拼多多搜索链接（中文关键词编码）、参考价区间、不认识的不编价格、和预算比较、CSV', () => {
  const r = B.estimate({ items: [{ name: 'STM32F103C8T6 最小系统板', qty: 1 }, { name: 'DS18B20 防水温度探头', qty: 2 }, { name: '0.96 寸 OLED', spec: 'I2C' }, { name: '某种没见过的传感器 XYZ-9' }], budget: '100 元以内' });
  assert.strictEqual(r.rows[1].subtotal, '10~24 元');
  assert.ok(r.rows[0].taobao.startsWith('https://s.taobao.com/search?q=') && r.rows[0].taobao.includes(encodeURIComponent('最小系统板')));
  assert.ok(r.rows[0].pdd.startsWith('https://mobile.yangkeduo.com/search_result.html?search_key='));
  assert.strictEqual(r.rows[3].unit_price, '未知，请看链接');
  assert.deepStrictEqual(r.unknown, ['某种没见过的传感器 XYZ-9']);
  assert.deepStrictEqual([r.total_lo, r.total_hi, r.budget_max, r.verdict], [28, 62, 100, 'ok']);
  assert.match(r.note, /不是实时价格/);
  assert.strictEqual(B.estimate({ items: [{ name: '4G 模块 Air780E' }, { name: 'pH 传感器' }], budget: 50 }).verdict, 'over');
  assert.ok(B.lookup('0.96寸OLED').ref_name.includes('OLED'), 'OLED 不被当成 LED');
  const csv = B.toCsv(r);
  assert.ok(csv.startsWith('﻿') && /淘宝搜索/.test(csv) && /s\.taobao\.com/.test(csv));
});

test('需求工程多轮：标"不确定"的问题留到下一轮，上一轮确认的保留，编号接着排，同一项后一轮的回答覆盖推荐值', () => {
  const a = E.analyze({ goal: '远程监控鱼缸' });
  const r1 = E.finalize({ goal: '远程监控鱼缸', explicit: [{ title: '看水温', acceptance: '手机每分钟刷新水温' }], implicit: [], to_confirm: a.to_confirm, answers: {}, unsure: ['net', 'report_s'] });
  assert.deepStrictEqual(r1.pending.map((x) => x.key), ['net', 'report_s']);
  assert.ok(!r1.requirements.some((x) => /联网/.test(x.title)));
  const n1 = r1.requirements.length;
  const q2 = a.to_confirm.filter((x) => ['net', 'report_s'].includes(x.key));
  const r2 = E.finalize({ goal: '远程监控鱼缸', explicit: [], implicit: [], to_confirm: q2, answers: { net: '4G（没有 WiFi 的地方）' }, previous: r1.requirements, prevAnswers: r1.answers });
  assert.deepStrictEqual(r2.pending, []);
  assert.strictEqual(r2.requirements.length, n1 + 2);
  assert.strictEqual(r2.requirements[n1].id, `R${n1 + 1}`);
  assert.ok(r2.requirements.some((x) => /4G/.test(x.title) && x.source === 'user_confirmed'));
  assert.strictEqual(r2.answers.offline, r1.answers.offline, '上一轮的答案保留');
});

test('一键安装：主机编译器、pip 内置了实际下载核对过的来源，后台没登记也能装；Python 仍要后台登记；Keil 等只能去官网', async () => {
  const { DepsManager } = M('deps');
  const os = require('os');
  const d = new DepsManager({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'zc-deps-')), platform: 'win32', arch: 'x64', run: async () => ({ ok: false, out: '', err: '' }) });
  d.detect = async (id) => ({ id, found: false });
  const r = await d.registration('llvm-mingw');
  assert.strictEqual(r.sha256, '72dbd6e64614e3b3401998992d1bd9c8ace29e74611d71c80309ea71c3fb26f9');
  assert.strictEqual(r.size, 187181771);
  assert.ok((await d.plan('llvm-mingw')).can_auto);
  const gp = await d.registration('get-pip');
  assert.strictEqual(gp.sources[0].format, 'whl');
  assert.strictEqual((await d.plan('python')).can_auto, false);
  const k = await d.plan('keil-mdk');
  assert.strictEqual(k.can_auto, false);
  assert.match(k.steps[0].why, /官网/);
});
