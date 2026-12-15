'use strict';
// 任务书 002：GCC + pyOCD 独立编译 / 下载路线（STM32F1）。有 arm-none-eabi-gcc 时做真实编译链接；pyOCD 下载用模拟执行器
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const G = require('../app/src/main/gccbuild');

test('型号 → 容量 / 密度宏 / pyOCD 目标；非 STM32F1 返回 null', () => {
  assert.deepStrictEqual(['STM32F103C8T6', 'STM32F103RCT6', 'STM32F103ZET6', 'STM32F103C6T6'].map((m) => { const c = G.chipInfo(m); return [c.flashKB, c.ramKB, c.define, c.pyocdTarget]; }),
    [[64, 20, 'STM32F10X_MD', 'stm32f103c8'], [256, 48, 'STM32F10X_HD', 'stm32f103rc'], [512, 64, 'STM32F10X_HD', 'stm32f103ze'], [32, 10, 'STM32F10X_LD', 'stm32f103c6']]);
  assert.strictEqual(G.chipInfo('STM32F407VET6'), null);
  assert.strictEqual(G.chipInfo('GD32F103C8T6'), null);
  assert.strictEqual(G.chipInfo(''), null);
});

test('通用启动代码：MD 43 个、HD 60 个外设中断，名字与标准库一致；互联型 / 超值型不生成', () => {
  assert.strictEqual(G.IRQ_MD.length, 43);
  assert.strictEqual(G.IRQ_HD.length, 60);
  const md = G.startupSource(G.chipInfo('STM32F103C8T6'));
  for (const n of ['USART1_IRQHandler', 'TIM2_IRQHandler', 'EXTI15_10_IRQHandler', 'SysTick_Handler', 'HardFault_Handler']) assert.ok(md.includes(n), n);
  assert.ok(!md.includes('UART4_IRQHandler'));
  assert.ok(G.startupSource(G.chipInfo('STM32F103ZET6')).includes('UART4_IRQHandler'));
  assert.strictEqual(G.startupSource(G.chipInfo('STM32F105RCT6')), null);
  assert.strictEqual(G.startupSource(G.chipInfo('STM32F100C8T6')), null);
});

test('识别 Keil（armasm）启动文件并跳过；解析 GCC 报错和链接错误', () => {
  assert.ok(G.isArmasm('Stack_Size EQU 0x400\n  AREA STACK, NOINIT\n'));
  assert.ok(!G.isArmasm('.syntax unified\n.cpu cortex-m3\n'));
  const d = G.parseDiagnostics([
    '/p/User/main.c:12:5: error: \'LED\' undeclared (first use in this function)',
    '/p/User/main.c:12:5: error: \'LED\' undeclared (first use in this function)',
    'User/led.c:3:1: warning: no newline at end of file',
    '/usr/bin/ld: obj/main.o: in function `main\': main.c:(.text.main+0x8): undefined reference to `OLED_Init\'',
    "region `FLASH' overflowed by 1204 bytes",
  ].join('\n'), '/p');
  assert.strictEqual(d.filter((x) => x.severity === 'error').length, 3, '重复的报错只保留一次');
  assert.deepStrictEqual([d[0].file, d[0].line, d[0].column], ['User/main.c', 12, 5]);
  assert.ok(d.some((x) => x.symbol === 'OLED_Init'));
  assert.ok(d.some((x) => /超出芯片容量 1204/.test(x.message)));
});

test('从 Keil 工程读取宏定义和包含路径', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-gcc-k-'));
  fs.mkdirSync(path.join(dir, 'MDK'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Lib'), { recursive: true });
  const f = path.join(dir, 'MDK', 'demo.uvprojx');
  fs.writeFileSync(f, '<Project><Cads><VariousControls><MiscControls></MiscControls><Define>STM32F10X_MD,USE_STDPERIPH_DRIVER</Define><Undefine></Undefine><IncludePath>..\\Lib;..\\User</IncludePath></VariousControls></Cads></Project>');
  const k = G.keilSettings(f);
  assert.deepStrictEqual(k.defines, ['STM32F10X_MD', 'USE_STDPERIPH_DRIVER']);
  assert.deepStrictEqual(k.includes, [path.join(dir, 'Lib'), path.join(dir, 'User')]);
});

test('选择编译方式：自动时有 Keil 工程且装了 Keil 用 Keil，否则 STM32F1 用 GCC；指定方式时如实说明缺什么', () => {
  const p = { mcu: 'STM32F103C8T6', keilProject: 'a.uvprojx' };
  assert.strictEqual(G.resolveBackend(p, { uv4: true, gcc: true }).backend, 'keil');
  assert.strictEqual(G.resolveBackend(p, { uv4: false, gcc: true }).backend, 'gcc');
  assert.strictEqual(G.resolveBackend({ ...p, buildBackend: 'gcc' }, { uv4: true, gcc: true }).backend, 'gcc');
  const k = G.resolveBackend({ ...p, buildBackend: 'keil' }, { uv4: false, gcc: true });
  assert.strictEqual(k.backend, 'keil'); assert.strictEqual(k.ready, false); assert.match(k.reason, /没有检测到 Keil/);
  assert.strictEqual(G.resolveBackend({ mcu: 'STM32F407VET6', keilProject: '' }, { uv4: false, gcc: true }).backend, 'gcc', '1.11.0：F4 有 GCC 路线（芯片适配包按需安装）');
  assert.strictEqual(G.resolveBackend({ mcu: 'ESP32', keilProject: '' }, { uv4: false, gcc: true }).backend, 'none');
});

test('编译前置条件：没有主控 / 不支持的芯片 / 没有 GCC 时不编译并说明', async () => {
  assert.strictEqual((await G.build({ root: os.tmpdir(), mcu: '', gcc: '/x' })).need, 'mcu');
  assert.strictEqual((await G.build({ root: os.tmpdir(), mcu: 'STM32F407VET6', gcc: '/x' })).need_pack, 'stm32f4', '1.11.0：没装芯片适配包时提示安装');
  assert.strictEqual((await G.build({ root: os.tmpdir(), mcu: 'STM32H743VIT6', gcc: '/x' })).need, 'unsupported_chip');
  assert.deepStrictEqual((await G.build({ root: os.tmpdir(), mcu: 'STM32F103C8T6', gcc: '' })).missing_deps, ['arm-gcc']);
});

test('真实 GCC：编译链接 STM32F103C8 工程，跳过 Keil 启动文件，产出 hex / bin / map，向量表正确', async (t) => {
  const gcc = await G.findGcc();
  if (!gcc) return t.skip('本机没有 arm-none-eabi-gcc');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-gcc-'));
  fs.mkdirSync(path.join(dir, 'User')); fs.mkdirSync(path.join(dir, 'Startup')); fs.mkdirSync(path.join(dir, 'Objects'));
  fs.writeFileSync(path.join(dir, 'User', 'board.h'), '#define GPIOC_ODR (*(volatile unsigned int *)0x4001100C)\n');
  fs.writeFileSync(path.join(dir, 'User', 'main.c'), '#include "board.h"\nvolatile unsigned t;\nvoid SysTick_Handler(void){ t++; }\nint main(void){ for(;;){ GPIOC_ODR ^= 1u<<13; } }\n');
  fs.writeFileSync(path.join(dir, 'Startup', 'startup_stm32f10x_md.s'), '\tAREA RESET, DATA, READONLY\n\tEXPORT __Vectors\n\tEND\n');
  fs.writeFileSync(path.join(dir, 'Objects', 'junk.c'), 'this is not C');   // Keil 输出目录要跳过
  const r = await G.build({ root: dir, mcu: 'STM32F103C8T6', gcc });
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.startup, 'st-official', '1.8.0：使用内置 ST 官方 GCC 启动文件');
  assert.match(r.hashes.elf, /^[0-9a-f]{64}$/);
  assert.ok(fs.existsSync(path.join(dir, 'build', 'zcraft-gcc', 'build-info.json')));
  assert.deepStrictEqual(r.skipped_keil_startup, ['Startup/startup_stm32f10x_md.s']);
  for (const k of ['elf', 'hex', 'bin', 'map']) assert.ok(fs.existsSync(path.join(dir, r.artifacts[k])), k);
  assert.ok(r.size.flash > 200 && r.size.flash_pct < 5);
  const bin = fs.readFileSync(path.join(dir, r.artifacts.bin));
  assert.strictEqual(bin.readUInt32LE(0), 0x20005000, '初始栈指针 = RAM 末尾（20K）');
  assert.strictEqual(bin.readUInt32LE(4) & 1, 1, '复位向量是 Thumb 地址');
  assert.ok(bin.readUInt32LE(4) >= 0x08000000 && bin.readUInt32LE(4) < 0x08010000);
  // 编译错误：结构化到文件 / 行
  fs.writeFileSync(path.join(dir, 'User', 'main.c'), 'int main(void){ return LED; }\n');
  const e = await G.build({ root: dir, mcu: 'STM32F103C8T6', gcc });
  assert.strictEqual(e.ok, false);
  assert.ok(e.diagnostics.some((d) => d.severity === 'error' && d.file === 'User/main.c' && d.line === 1 && /LED/.test(d.message)), JSON.stringify(e.diagnostics));
});

test('pyOCD 下载：命令组装、只允许项目内文件、结果解读（模拟执行，不接真实调试器）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ocd-'));
  fs.mkdirSync(path.join(dir, 'build', 'zcraft-gcc'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'build', 'zcraft-gcc', 'firmware.hex'), ':00000001FF\n');
  assert.deepStrictEqual(G.flashArgs({ chip: G.chipInfo('STM32F103C8T6'), file: 'a.hex' }), ['flash', '-t', 'stm32f103c8', '--format', 'hex', 'a.hex']);
  assert.deepStrictEqual(G.flashArgs({ chip: G.chipInfo('STM32F103C8T6'), file: 'a.bin' }).slice(4), ['bin', '--base-address', '0x08000000', 'a.bin']);
  let called = null;
  const ok = await G.flash({ root: dir, mcu: 'STM32F103C8T6', pyocd: '/fake/pyocd', run: async (exe, args) => { called = args; return { code: 0, stdout: '[====] 100%\n', stderr: '' }; } });
  assert.ok(ok.ok && called.includes('stm32f103c8'));
  assert.match(ok.message, /不等于程序运行正常/);
  const np = await G.flash({ root: dir, mcu: 'STM32F103C8T6', pyocd: '/fake/pyocd', run: async () => ({ code: 1, stdout: '', stderr: 'No connected debug probes' }) });
  assert.strictEqual(np.reason, 'no_probe');
  const lk = await G.flash({ root: dir, mcu: 'STM32F103C8T6', pyocd: '/fake/pyocd', run: async () => ({ code: 1, stdout: '', stderr: 'target is locked (read out protection)' }) });
  assert.strictEqual(lk.reason, 'protected');
  assert.match(lk.message, /不会自动执行/);
  const out = await G.flash({ root: dir, mcu: 'STM32F103C8T6', pyocd: '/fake/pyocd', file: '../../etc/passwd', run: async () => { throw new Error('不应执行'); } });
  assert.strictEqual(out.ok, false);
  assert.deepStrictEqual((await G.flash({ root: dir, mcu: 'STM32F103C8T6', pyocd: '' })).missing_deps, ['openocd']);
});
