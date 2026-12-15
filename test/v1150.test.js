/**
 * 1.15.0：官方例程库、公共手册库、逻辑分析仪协议解码
 * 运行：node --test test/v1150.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { spawn, spawnSync, execFileSync } = require('child_process');

const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ud-'));
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { app: { getPath: () => UD, getVersion: () => '1.15.0-test' }, safeStorage: { isEncryptionAvailable: () => false }, shell: {}, BrowserWindow: class {} };
  return origLoad.call(this, req, ...rest);
};
const { ExampleLib, familyOf } = require('../app/src/main/examples');
const L = require('../app/src/main/logic');
const LC = require('../app/src/main/logiccap');
const { createTools, AUTO_ALLOW } = require('../app/src/main/tools');
const modes = require('../app/src/main/modes');
const perms = require('../app/src/main/permissions');
const { z } = require('../app/node_modules/zod');
const G = require('./la-gen');

const ROOT = path.join(__dirname, '..');
// 例程库适配包用 scripts/build-examples.py 生成，放在 ZCRAFT_PACKS_DIR（默认 dist-packs/）；没有时跳过这几项
const PACK = path.join(process.env.ZCRAFT_PACKS_DIR || path.join(ROOT, 'dist-packs'), 'zcraft-pack-examples-1.15.0.7z');
const HAS_PACK = fs.existsSync(PACK);
const HAS_7Z = spawnSync('7z', ['i']).status === 0;
const HAS_SIGROK = !!LC.findSigrok();
const GCC = ['/tmp/gl/xpack-arm-none-eabi-gcc-14.2.1-1.1/bin/arm-none-eabi-gcc', '/usr/bin/arm-none-eabi-gcc'].find((f) => fs.existsSync(f));

/* ---------------- 官方例程库 ---------------- */
let EXDIR = '';
test.before(() => {
  if (!HAS_7Z || !fs.existsSync(PACK)) return;
  EXDIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ex-'));
  execFileSync('7z', ['x', '-y', '-bd', '-o' + EXDIR, PACK], { stdio: 'ignore' });
});

test('例程库适配包：455 个 ST 官方例程，附带许可和来源版本；chippacks 登记的大小和 SHA256 与文件一致', { skip: !HAS_7Z || !HAS_PACK }, () => {
  const lib = new ExampleLib(EXDIR);
  assert.ok(lib.ok());
  const d = lib.load();
  assert.strictEqual(d.examples.length, 455);
  assert.deepStrictEqual(d.sources.map((s) => s.family), ['F0', 'F1', 'F4', 'G0']);
  assert.ok(d.sources.every((s) => /^\d+\.\d+\.\d+$/.test(s.version) && /^[0-9a-f]{40}$/.test(s.commit)));
  for (const f of ['F0', 'F1', 'F4', 'G0']) assert.match(fs.readFileSync(path.join(EXDIR, 'examples', f, 'LICENSE.md'), 'utf8'), /BSD-3-Clause/);
  const P = require('../app/src/main/chippacks').PACKS.examples;
  const buf = fs.readFileSync(PACK);
  assert.strictEqual(P.size, buf.length);
  assert.strictEqual(P.sha256, require('crypto').createHash('sha256').update(buf).digest('hex'));
});

test('例程检索：中文需求 → 对应外设的例程；按项目主控的系列；不依赖 BSP 的排在前面；GD32 给出 STM32 例程并提示只参考流程', { skip: !HAS_7Z || !HAS_PACK }, () => {
  const lib = new ExampleLib(EXDIR);
  const a = lib.search('LED 闪烁', { mcu: 'STM32F103C8T6' });
  assert.strictEqual(a.family.family, 'F1');
  assert.ok(a.results.length && a.results.every((r) => r.id.startsWith('F1/')));
  assert.match(a.results[0].id, /GPIO/);
  assert.strictEqual(a.results[0].uses_board_bsp, false);
  const b = lib.search('PWM 呼吸灯', { mcu: 'STM32F411CEU6' });
  assert.ok(b.results.slice(0, 3).some((r) => /TIM_PWM/.test(r.id)));
  const c = lib.search('ADC DMA', { mcu: 'STM32G030F6P6' });
  assert.ok(c.results[0].id.startsWith('G0/') && /ADC/.test(c.results[0].id) && /DMA/.test(c.results[0].id));
  const g = lib.search('串口', { mcu: 'GD32F103C8T6' });
  assert.strictEqual(g.family.family, 'F1');
  assert.match(g.family.note, /只参考流程/);
  assert.strictEqual(familyOf('ATmega328P'), null);
  assert.strictEqual(familyOf('STM32F030F4P6').family, 'F0');
});

test('读例程：说明、文件列表、main.c（文件头版权声明压缩成一行）；读不存在的文件报错并列出文件', { skip: !HAS_7Z || !HAS_PACK }, () => {
  const lib = new ExampleLib(EXDIR);
  const r = lib.read('F1/LL/GPIO/GPIO_InfiniteLedToggling');
  assert.match(r.source, /STM32CubeF1 1\.8\.6/);
  assert.ok(r.files.includes('Src/main.c'));
  assert.match(r.content, /^\/\* \(C\) STMicroelectronics，BSD-3-Clause/);
  assert.match(r.content, /LL_GPIO_TogglePin/);
  assert.throws(() => lib.read('F1/LL/GPIO/GPIO_InfiniteLedToggling', 'Src/nope.c'), /文件列表/);
  assert.throws(() => lib.read('F9/X/Y/Z'), /没有这个例程/);
});

test('例程作为起点：复制到空工程（带来源和许可说明）；已有 C 文件的工程拒绝；用了 BSP 的例程拒绝并给出替代', { skip: !HAS_7Z || !HAS_PACK }, () => {
  const lib = new ExampleLib(EXDIR);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-exp-'));
  const r = lib.copyInto('F1/LL/GPIO/GPIO_InfiniteLedToggling', dir);
  assert.ok(r.files.includes('Src/main.c'));
  assert.match(fs.readFileSync(path.join(dir, 'EXAMPLE_SOURCE.txt'), 'utf8'), /BSD-3-Clause/);
  // ST 文件头保留原样
  assert.match(fs.readFileSync(path.join(dir, 'Src', 'main.c'), 'utf8'), /Copyright \(c\) \d{4} STMicroelectronics/);
  assert.throws(() => lib.copyInto('F1/LL/GPIO/GPIO_InfiniteLedToggling', dir), (e) => e.code === 'not_empty');
  const bsp = lib.load().examples.find((e) => e.family === 'F1' && e.bsp);
  assert.throws(() => lib.copyInto(bsp.id, fs.mkdtempSync(path.join(os.tmpdir(), 'zc-exp-'))), (e) => e.code === 'needs_bsp' && /F1\//.test(e.message));
});

test('真实编译：复制的 LL 例程用内置 GCC 编译通过（自动定义 USE_FULL_LL_DRIVER）', { skip: !HAS_7Z || !GCC || !HAS_PACK }, async () => {
  const lib = new ExampleLib(EXDIR);
  const gb = require('../app/src/main/gccbuild');
  for (const id of ['F1/LL/USART/USART_Communication_Rx_IT_Init', 'F1/LL/TIM/TIM_PWMOutput_Init']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-exb-'));
    lib.copyInto(id, dir);
    const r = await gb.build({ root: dir, mcu: 'STM32F103RBT6', gcc: GCC, opt: 'O1' });
    assert.ok(r.ok, id + ' ' + JSON.stringify(r.diagnostics && r.diagnostics.slice(0, 2)));
    assert.ok(r.defines.includes('USE_FULL_LL_DRIVER'));
  }
});

/* ---------------- 逻辑分析仪 ---------------- */
const CAPS = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-la-'));
function gen() {
  let s = new G.Sig(2e6, 1); s.set(0, 1); s.hold(1e-4); G.uart(s, 0, Buffer.from('Hello ZCraft\r\nT=25.3\r\n'), 115200); s.hold(1e-4); G.saveSr(s, path.join(CAPS, 'uart.sr'), ['TX']);
  s = new G.Sig(2e6, 1); s.set(0, 1); s.hold(1e-4); G.uart(s, 0, Buffer.from([0x55, 0x00, 0xFF]), 9600, { parity: 'even' }); s.hold(1e-3); G.saveSr(s, path.join(CAPS, 'uart-even.sr'), ['D0']);
  s = new G.Sig(4e6, 2); s.set(0, 1); s.set(1, 1); s.hold(5e-5); G.i2c(s, 0, 1, 0x3C, 'W', [0x00, 0xAE, 0xD5]); s.hold(2e-5); G.i2c(s, 0, 1, 0x68, 'W', [0x75]); G.i2c(s, 0, 1, 0x68, 'R', [0x68], { nackLast: true }); G.i2c(s, 0, 1, 0x50, 'W', [1], { nackAddr: true }); s.hold(5e-5);
  G.saveSr(s, path.join(CAPS, 'i2c.sr'), ['SCL', 'SDA']); G.saveDsl(s, path.join(CAPS, 'i2c.dsl'), ['SCL', 'SDA']);
  s = new G.Sig(8e6, 4); G.spi(s, { sck: 0, mosi: 1, miso: 2, cs: 3 }, [0x9F, 0, 0, 0], [0xFF, 0xEF, 0x40, 0x18]); G.spi(s, { sck: 0, mosi: 1, miso: 2, cs: 3 }, [0x03, 0x00, 0x10, 0x00], [0, 0, 0, 0]); G.saveSr(s, path.join(CAPS, 'spi.sr'), ['SCK', 'MOSI', 'MISO', 'CS']);
  s = new G.Sig(8e6, 4); G.spi(s, { sck: 0, mosi: 1, miso: 2, cs: 3 }, [0xA5, 0x3C], [0x5A, 0xC3], { mode: 3 }); G.saveSr(s, path.join(CAPS, 'spi3.sr'), ['SCK', 'MOSI', 'MISO', 'CS']);
  s = new G.Sig(8e6, 1); s.set(0, 1); s.hold(5e-5); G.can(s, 0, 0x123, [1, 2, 3, 4]); G.can(s, 0, 0x18FF50E5, [0xAA, 0x55], { ext: true }); G.can(s, 0, 0x7FF, [], { ack: false }); G.saveSr(s, path.join(CAPS, 'can.sr'), ['CANRX']);
}
gen();

test('UART：自动判断 115200，解出文本；偶校验；指定错的波特率时报帧错误', () => {
  const r = L.decode(L.readCapture(path.join(CAPS, 'uart.sr')), 'uart', { rx: 'TX' });
  assert.strictEqual(r.baud, 115200);
  assert.strictEqual(r.text, 'Hello ZCraft\r\nT=25.3\r\n');
  assert.strictEqual(r.framing_errors, 0);
  const e = L.decode(L.readCapture(path.join(CAPS, 'uart-even.sr')), 'uart', { rx: 'D0', parity: 'even' });
  assert.deepStrictEqual(e.items.map((x) => x.v), [0x55, 0x00, 0xFF]);
  assert.strictEqual(e.parity_errors, 0);
  assert.strictEqual(e.baud, 9600);
  const w = L.decode(L.readCapture(path.join(CAPS, 'uart.sr')), 'uart', { rx: 'TX', baud: 57600 });
  assert.ok(w.framing_errors > 0 && /帧错误比例高/.test(w.warnings.join()));
});

test('I2C：地址、读写、数据、ACK / NACK；.sr 和 DSView .dsl 结果相同', () => {
  for (const f of ['i2c.sr', 'i2c.dsl']) {
    const r = L.decode(L.readCapture(path.join(CAPS, f)), 'i2c', { scl: 'SCL', sda: 'SDA' });
    assert.deepStrictEqual(r.items.map((x) => x.text), ['S 0x3C W : 00 AE D5 P', 'S 0x68 W : 75 P', 'S 0x68 R : 68(N) P', 'S 0x50 W NACK P'], f);
    assert.strictEqual(r.nacks, 1);
    assert.deepStrictEqual(r.addresses, ['0x3C', '0x68', '0x50']);
  }
});

test('SPI：模式 0 和模式 3，MOSI / MISO 按片选分段', () => {
  const r = L.decode(L.readCapture(path.join(CAPS, 'spi.sr')), 'spi', { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'CS' });
  assert.strictEqual(r.mode, 0);
  assert.deepStrictEqual(r.items.map((x) => x.text), ['MOSI 9F 00 00 00 | MISO FF EF 40 18', 'MOSI 03 00 10 00 | MISO 00 00 00 00']);
  const m3 = L.decode(L.readCapture(path.join(CAPS, 'spi3.sr')), 'spi', { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'CS', cpha: 1 });
  assert.strictEqual(m3.mode, 3);
  assert.deepStrictEqual(m3.items[0].mosi, [0xA5, 0x3C]);
  assert.deepStrictEqual(m3.items[0].miso, [0x5A, 0xC3]);
});

test('CAN：自动判断 500k；标准帧 / 扩展帧 / 无应答；CRC 校验；和 CRC-15 标准值一致', () => {
  const r = L.decode(L.readCapture(path.join(CAPS, 'can.sr')), 'can', { rx: 'CANRX' });
  assert.strictEqual(r.bitrate, 500000);
  assert.deepStrictEqual(r.items.map((x) => x.text), ['STD 0x123 [4] 01 02 03 04', 'EXT 0x18FF50E5 [2] AA 55', 'STD 0x7FF [0]  无应答']);
  assert.ok(r.items.every((x) => x.crc_ok));
  assert.match(r.warnings.join(), /没有应答/);
});

test('和 sigrok 官方解码器交叉核对（同一份 .sr）', { skip: !HAS_SIGROK }, () => {
  const sg = (f, args) => execFileSync('sigrok-cli', ['-i', path.join(CAPS, f), ...args]).toString();
  const u = sg('uart.sr', ['-P', 'uart:rx=TX:baudrate=115200', '-A', 'uart=rx-data']).match(/uart-1: ([0-9A-F]{2})/g).map((x) => parseInt(x.slice(-2), 16));
  assert.deepStrictEqual(L.decode(L.readCapture(path.join(CAPS, 'uart.sr')), 'uart', { rx: 'TX' }).items.map((x) => x.v), u);
  const i = sg('i2c.sr', ['-P', 'i2c:scl=SCL:sda=SDA', '-A', 'i2c=data-write:data-read']).match(/: ([0-9A-F]{2})$/gm).map((x) => parseInt(x.slice(-2), 16));
  assert.deepStrictEqual(L.decode(L.readCapture(path.join(CAPS, 'i2c.sr')), 'i2c', { scl: 'SCL', sda: 'SDA' }).items.flatMap((x) => x.data), i);
  const c = sg('can.sr', ['-P', 'can:can_rx=CANRX:nominal_bitrate=500000']);
  assert.match(c, /Full Identifier: 419385573 \(0x18ff50e5\)/);
  assert.match(c, /CRC-15 sequence: 0x5fdb/);
  assert.strictEqual(L.canCrc([0, ...'00100100011'.split('').map(Number), 0, 0, 0, 0, 1, 0, 0, ...[1, 2, 3, 4].flatMap((b) => b.toString(2).padStart(8, '0').split('').map(Number))]), 0x5fdb);
});

test('读取 sigrok 实际采集的文件，以及它导出的 VCD / CSV', { skip: !HAS_SIGROK }, async () => {
  const cap = new LC.LogicCapture({ env: { ...process.env, ZCRAFT_SIGROK_DEMO: '1' } });
  const st = await cap.status();
  assert.ok(st.sigrok && st.devices.some((d) => d.driver === 'demo'));
  const r = await cap.capture({ dir: CAPS, driver: 'demo', samplerate: '1M', duration_ms: 10, channels: ['D0', 'D1'] });
  const a = L.readCapture(r.file);
  assert.deepStrictEqual(a.channels.map((c) => c.name), ['D0', 'D1']);
  assert.strictEqual(a.samplerate, 1e6);
  execFileSync('sigrok-cli', ['-i', r.file, '-O', 'vcd', '-o', path.join(CAPS, 'demo.vcd')]);
  execFileSync('sigrok-cli', ['-i', r.file, '-O', 'csv', '-o', path.join(CAPS, 'demo.csv')]);
  const v = L.readCapture(path.join(CAPS, 'demo.vcd'));
  const c = L.readCapture(path.join(CAPS, 'demo.csv'));
  for (const x of [v, c]) {
    assert.deepStrictEqual(x.channels.map((ch) => ch.name), ['D0', 'D1']);
    assert.strictEqual(x.channels[0].edges.length, a.channels[0].edges.length);
    assert.ok(Math.abs(x.channels[1].edges[10] - a.channels[1].edges[10]) < 1e-9);
  }
  // 串口 .sr 转 VCD 后解码结果一样
  execFileSync('sigrok-cli', ['-i', path.join(CAPS, 'uart.sr'), '-O', 'vcd', '-o', path.join(CAPS, 'uart.vcd')]);
  assert.strictEqual(L.decode(L.readCapture(path.join(CAPS, 'uart.vcd')), 'uart', { rx: 'TX' }).text, 'Hello ZCraft\r\nT=25.3\r\n');
});

test('对比：UART 文本、I2C 命令序列、SPI、CAN；不一致时说明实际是什么', () => {
  const u = L.decode(L.readCapture(path.join(CAPS, 'uart.sr')), 'uart', { rx: 'TX' });
  assert.strictEqual(L.compare(u, { text: 'T=25.3\\r\\n' }).pass, true);
  const bad = L.compare(u, { text: 'T=99' });
  assert.strictEqual(bad.pass, false);
  assert.match(bad.checks[0].detail, /Hello ZCraft/);
  const i = L.decode(L.readCapture(path.join(CAPS, 'i2c.sr')), 'i2c', { scl: 'SCL', sda: 'SDA' });
  const ic = L.compare(i, [{ addr: '0x3C', write: '00 AE' }, { addr: 0x68, read: 1 }, { addr: '0x50', write: '01' }]);
  assert.deepStrictEqual(ic.checks.map((x) => x.ok), [true, true, false]);
  assert.match(ic.checks[2].detail, /NACK/);
  const s = L.decode(L.readCapture(path.join(CAPS, 'spi.sr')), 'spi', { sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'CS' });
  assert.strictEqual(L.compare(s, [{ mosi: '9F', miso: 'FF EF 40 18' }, { mosi: '03 00 10 00' }]).pass, true);
  const c = L.decode(L.readCapture(path.join(CAPS, 'can.sr')), 'can', { rx: 'CANRX' });
  const cc = L.compare(c, [{ id: '0x123', data: '01 02 03 04' }, { id: '0x456' }]);
  assert.deepStrictEqual(cc.checks.map((x) => x.ok), [true, false]);
  assert.match(cc.checks[1].detail, /0x123/);
});

test('sigrok-cli 扫描输出解析；采集参数检查；只能读项目里的捕获文件', async () => {
  const d = LC.parseScan('The following devices were found:\nfx2lafw:conn=1.6 - Saleae Logic with 8 channels: D0 D1 D2 D3 D4 D5 D6 D7\ndreamsourcelab-dslogic:conn=2.3 - DreamSourceLab DSLogic Plus with 16 channels: 0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15\ndemo - Demo device with 13 channels: D0 D1 D2 D3 D4 D5 D6 D7 A0 A1 A2 A3 A4');
  assert.deepStrictEqual(d.map((x) => [x.driver, x.conn, x.channels.length]), [['fx2lafw', 'conn=1.6', 8], ['dreamsourcelab-dslogic', 'conn=2.3', 16]]);
  const none = new LC.LogicCapture({ env: { PATH: '/nonexistent' } });
  assert.strictEqual((await none.status()).sigrok, false);
  await assert.rejects(none.capture({ dir: CAPS }), (e) => e.code === 'no_sigrok');
  const fake = new LC.LogicCapture({ env: { ZCRAFT_SIGROK: process.execPath } });
  await assert.rejects(fake.capture({ dir: CAPS, driver: 'fx2lafw', samplerate: '24M', duration_ms: 60000 }), /采样点太多/);
  await assert.rejects(fake.capture({ dir: CAPS, driver: 'fx2lafw', samplerate: 'abc' }), /采样率写法/);
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-lp-'));
  assert.throws(() => LC.resolveCapture(proj, 'last'), /还没有捕获文件/);
  assert.throws(() => LC.resolveCapture(proj, '../../etc/passwd'), /只能读取项目/);
});

/* ---------------- 公共手册库：客户端缓存 ---------------- */
test('新工具：例程 / 手册 / 逻辑分析只读工具自动允许、各模式可用；example_start 按修改文件授权，咨询模式不可用', () => {
  for (const t of ['example_search', 'example_read', 'la_status', 'la_capture', 'la_decode', 'la_compare']) {
    assert.ok(AUTO_ALLOW.includes('mcp__zcraft__' + t), t);
    assert.strictEqual(modes.modeDenies('consult', 'mcp__zcraft__' + t), null, t);
  }
  assert.strictEqual(perms.categoryOf('mcp__zcraft__example_start'), 'file_edit');
  assert.notStrictEqual(modes.modeDenies('consult', 'mcp__zcraft__example_start'), null);
  assert.strictEqual(modes.modeDenies('develop', 'mcp__zcraft__example_start'), null);
  assert.ok(require('../app/src/main/ecosystems').hiddenTools('ATmega328P').includes('example_start'));
});

test('工具：la_decode / la_compare 读项目里最近的捕获；example_search 没装例程库时提示安装', async () => {
  const defs = {};
  const sdk = { tool: (name, desc, schema, handler) => { defs[name] = { schema, handler }; return { name }; }, createSdkMcpServer: (o) => o };
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-tp-'));
  fs.mkdirSync(path.join(proj, '.zcraft', 'captures'), { recursive: true });
  fs.copyFileSync(path.join(CAPS, 'i2c.sr'), path.join(proj, '.zcraft', 'captures', 'la-1.sr'));
  createTools(sdk, { cwd: proj, projectPath: proj, projectId: 'p', chatId: 'c', mcu: () => 'STM32F103C8T6', serial: { status: () => ({}) }, chipPacks: { installedDir: () => null }, manuals: { register: async () => ({ ok: true, registers: [], manuals: [] }) } });
  const call = async (n, a) => JSON.parse((await defs[n].handler(z.object(defs[n].schema).parse(a))).content[0].text);
  const d = await call('la_decode', { protocol: 'i2c', channels: { scl: 'SCL', sda: 'SDA' } });
  assert.strictEqual(d.file, '.zcraft/captures/la-1.sr');
  assert.strictEqual(d.count, 4);
  const c = await call('la_compare', { protocol: 'i2c', channels: { scl: 'SCL', sda: 'SDA' }, expected: [{ addr: '0x3C', write: '00 AE D5' }] });
  assert.strictEqual(c.pass, true);
  const e = await call('example_search', { query: 'LED' });
  assert.strictEqual(e.need_pack, 'examples');
});
