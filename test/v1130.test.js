/**
 * 1.13.0：在线调试（GDB / MI）、崩溃分析、RTT、J-Link
 * 运行：node --test test/v1130.test.js
 *
 * 真实环境部分：用 QEMU（netduinoplus2，STM32F405 / Cortex-M4）运行测试固件，用真实的 arm-none-eabi-gdb 15.2 连接它，
 * 验证断点、单步、变量、调用栈、表达式、三种 HardFault 的定位，以及 zc_rtt 写出的数据符合 SEGGER RTT 格式。
 * OpenOCD / J-Link 没有真实调试器可连：用测试替身（test/vboard/openocd-debug，转发 GDB 连接到 QEMU、模拟 TCL / RTT 端口）验证流程和参数。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, execFileSync } = require('child_process');
const Module = require('module');

const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ud-'));
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { app: { getPath: () => UD, getVersion: () => '1.13.0-test' }, safeStorage: { isEncryptionAvailable: () => false }, shell: {}, BrowserWindow: class {} };
  return origLoad.call(this, req, ...rest);
};

const DS = require('../app/src/main/debugsession');
const J = require('../app/src/main/jlink');
const R = require('../app/src/main/rtt');
const { DebugManager } = require('../app/src/main/debugmgr');
const { SerialManager } = require('../app/src/main/serial');

const GDB = ['/tmp/tc/devpacks/debug/bin/arm-none-eabi-gdb', '/tmp/tc/gdbx/linux/bin/arm-none-eabi-gdb'].find((f) => fs.existsSync(f)) || '';
const GCC = ['/tmp/gl/xpack-arm-none-eabi-gcc-14.2.1-1.1/bin/arm-none-eabi-gcc'].find((f) => fs.existsSync(f)) || '';
const QEMU = (() => { try { return execFileSync('which', ['qemu-system-arm']).toString().trim(); } catch { return ''; } })();
const REAL = !!(GDB && GCC && QEMU);
const FX = path.join(__dirname, 'fixtures', 'qemu-m4');
const ELF = path.join(os.tmpdir(), `zc-qemu-${process.pid}.elf`);
if (REAL) {
  execFileSync(GCC, ['-mcpu=cortex-m4', '-mthumb', '-g', '-O1', '-ffunction-sections', '-Wall', '-I' + path.join(__dirname, '..', 'app', 'src', 'drivers', 'rtt'), '-T', path.join(FX, 'link.ld'), '-nostartfiles', '--specs=nano.specs', '--specs=nosys.specs',
    path.join(FX, 'startup.c'), path.join(FX, 'main.c'), path.join(__dirname, '..', 'app', 'src', 'drivers', 'rtt', 'zc_rtt.c'), '-o', ELF, '-Wl,--gc-sections'], { stdio: 'pipe' });
}

async function qemu() {
  const port = await DS.freePort();
  const p = spawn(QEMU, ['-M', 'netduinoplus2', '-nographic', '-kernel', ELF, '-S', '-gdb', `tcp:127.0.0.1:${port}`, '-monitor', 'none', '-serial', 'none'], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { if (await new Promise((r) => { const c = net.connect(port, '127.0.0.1'); c.once('connect', () => { c.destroy(); r(true); }); c.once('error', () => r(false)); })) break; await new Promise((r) => setTimeout(r, 100)); }
  // 上面探测端口时连上又断开了一次：QEMU 会重新等待连接
  await new Promise((r) => setTimeout(r, 300));
  return { port, kill: () => { try { p.kill(); } catch { /* ignore */ } } };
}

/* ---------------- MI 解析 ---------------- */
test('MI 解析：停止记录、断点、调用栈列表、八进制转义的中文、控制台输出', () => {
  const a = DS.parseLine('*stopped,reason="breakpoint-hit",disp="keep",bkptno="1",frame={addr="0x08000134",func="add_scaled",args=[{name="a",value="<optimized out>"}],file="main.c",fullname="/p/main.c",line="9",arch="armv7e-m"},thread-id="1"');
  assert.strictEqual(a.type, 'exec');
  assert.strictEqual(a.cls, 'stopped');
  assert.strictEqual(a.results.frame.func, 'add_scaled');
  assert.strictEqual(a.results.frame.args[0].value, '<optimized out>');
  const b = DS.parseLine('5^done,stack=[frame={level="0",addr="0x1",func="f"},frame={level="1",addr="0x2",func="main",file="main.c",line="31"}]');
  assert.strictEqual(b.token, 5);
  assert.strictEqual(b.results.stack.length, 2);
  assert.strictEqual(b.results.stack[1].frame.func, 'main');
  const c = DS.parseLine('7^error,msg="No symbol \\"x\\" in current context."');
  assert.strictEqual(c.cls, 'error');
  assert.strictEqual(c.results.msg, 'No symbol "x" in current context.');
  const d = DS.parseLine('~"\\344\\270\\255\\346\\226\\207 ok\\n"');
  assert.strictEqual(d.type, 'console');
  assert.strictEqual(d.text, '中文 ok\n');
  assert.strictEqual(DS.parseLine('(gdb) ').type, 'prompt');
  const e = DS.parseLine('=breakpoint-created,bkpt={number="2",type="breakpoint",disp="keep",enabled="y",addr="0x08000100",func="main",file="main.c",line="30",times="0",original-location="main"}');
  assert.strictEqual(e.results.bkpt.number, '2');
});

test('调试服务器参数：OpenOCD（ST-Link / DAP-Link / J-Link、GD32 放宽 IDCODE、RTT 登记、只做 RTT 时不开 GDB 端口）与 J-Link GDB Server', () => {
  const chip = { openocdTarget: 'target/stm32f4x.cfg' };
  const a = DS.openocdServerArgs({ chip, probe: 'stlink', gdbPort: 3333, tclPort: 6666, rtt: { address: 0x20000058, size: 64, port: 19021 } }).join(' ');
  assert.match(a, /-f interface\/stlink\.cfg -f target\/stm32f4x\.cfg -c gdb_port 3333 -c tcl_port 6666 -c telnet_port disabled -c init -c rtt setup 0x20000058 64 "SEGGER RTT" -c rtt server start 19021 0/);
  assert.doesNotMatch(a, /rtt start(?! )|program/);
  const b = DS.openocdServerArgs({ chip, probe: 'jlink', anyIdcode: true, gdbPort: 'disabled', tclPort: 7 }).join(' ');
  assert.match(b, /interface\/jlink\.cfg -c transport select swd -c set CPUTAPID 0/);
  assert.match(b, /gdb_port disabled/);
  assert.match(DS.openocdServerArgs({ chip, probe: 'cmsis-dap', gdbPort: 1, tclPort: 2 }).join(' '), /interface\/cmsis-dap\.cfg/);
  const j = DS.jlinkServerArgs({ mcu: 'STM32F103C8T6', gdbPort: 2331, rttPort: 19021, halt: false }).join(' ');
  assert.match(j, /-device STM32F103C8 -if SWD -speed 4000 -port 2331 .*-RTTTelnetPort 19021 .*-singlerun -nohalt/);
  assert.doesNotMatch(DS.jlinkServerArgs({ mcu: 'STM32F103C8T6', gdbPort: 2331 }).join(' '), /-nohalt/);
});

test('调试服务器报错解读：没有调试器 / 连不上芯片 / 被占用 / IDCODE / J-Link 驱动', () => {
  assert.strictEqual(DS.interpretServer('Error: open failed', 'openocd').reason, 'no_probe');
  assert.strictEqual(DS.interpretServer('Error: init mode failed (unable to connect to the target)', 'openocd').reason, 'connect');
  assert.strictEqual(DS.interpretServer('LIBUSB_ERROR_BUSY', 'openocd').reason, 'busy');
  assert.strictEqual(DS.interpretServer('Warn : UNEXPECTED idcode: 0x2ba01477', 'openocd').reason, 'wrong_target');
  assert.match(DS.interpretServer('LIBUSB_ERROR_NOT_SUPPORTED', 'jlink-openocd').message, /SEGGER J-Link 软件|WinUSB/);
  assert.strictEqual(DS.interpretServer('Connecting to J-Link failed. Connected correctly?', 'jlink').reason, 'no_probe');
  assert.strictEqual(DS.interpretServer('Could not connect to target.', 'jlink').reason, 'connect');
  assert.strictEqual(DS.interpretServer('all fine', 'openocd'), null);
});

/* ---------------- J-Link ---------------- */
test('J-Link：器件名、找已安装的 SEGGER 软件（取最新版本）、下载脚本与参数、结果解读', async () => {
  assert.strictEqual(J.jlinkDevice('STM32F103C8T6'), 'STM32F103C8');
  assert.strictEqual(J.jlinkDevice('STM32F407VET6'), 'STM32F407VE');
  assert.strictEqual(J.jlinkDevice('GD32F303RCT6'), 'GD32F303RC');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-seg-'));
  for (const v of ['JLink_V680a', 'JLink_V794e', 'JLink_V792']) {
    fs.mkdirSync(path.join(root, v));
    for (const f of ['JLink.exe', 'JLinkGDBServerCL.exe']) fs.writeFileSync(path.join(root, v, f), '');
  }
  fs.mkdirSync(path.join(root, 'JLink_V800'));   // 不完整的安装（缺文件）不算
  const jl = J.findJLink({ roots: [root], platform: 'win32', env: {} });
  assert.strictEqual(path.basename(jl.dir), 'JLink_V794e');
  assert.strictEqual(jl.version, 'V794e');
  assert.strictEqual(J.findJLink({ roots: [path.join(root, 'none')], platform: 'win32', env: {} }), null);
  assert.strictEqual(J.commanderScript('C:\\p\\fw.hex'), 'r\nh\nloadfile "C:/p/fw.hex"\nr\ng\nqc\n');
  assert.deepStrictEqual(J.commanderArgs({ device: 'STM32F103C8', scriptFile: 's.jlink' }), ['-device', 'STM32F103C8', '-if', 'SWD', '-speed', '4000', '-autoconnect', '1', '-NoGui', '1', '-ExitOnError', '1', '-CommandFile', 's.jlink']);
  assert.strictEqual(J.interpretCommander('Downloading file [C:/p/fw.hex]...\nJ-Link: Flash download: Program & Verify\nO.K.\n', 0).ok, true);
  assert.strictEqual(J.interpretCommander('Connecting to J-Link via USB...FAILED: Cannot connect to J-Link.', 1).reason, 'no_probe');
  assert.strictEqual(J.interpretCommander('Connecting to target via SWD\nCannot connect to target.', 1).reason, 'connect');
  assert.strictEqual(J.interpretCommander('Downloading file...\nVerify failed', 1).reason, 'verify_failed');
  // flash()：脚本写到临时文件，执行后删除
  let seen = null;
  const r = await J.flash({ jlink: { commander: 'JLink.exe' }, device: 'STM32F103C8', hexFile: '/p/fw.hex', runner: async (cmd, args) => { seen = { cmd, args, script: fs.readFileSync(args[args.length - 1], 'utf8') }; return { code: 0, stdout: 'Downloading file [/p/fw.hex]...\nO.K.\n', stderr: '' }; } });
  assert.strictEqual(r.ok, true);
  assert.match(seen.script, /loadfile "\/p\/fw\.hex"/);
  assert.ok(!fs.existsSync(seen.args[seen.args.length - 1]), '脚本用完删除');
});

test('下载：项目调试器是 J-Link 且装了 SEGGER 软件 → J-Link Commander 下载 hex；没装 → OpenOCD（jlink.cfg + SWD）', async () => {
  const gb = require('../app/src/main/gccbuild');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-jf-'));
  fs.mkdirSync(path.join(root, 'build', 'zcraft-gcc'), { recursive: true });
  fs.writeFileSync(path.join(root, 'build', 'zcraft-gcc', 'firmware.hex'), ':00000001FF\n');
  fs.writeFileSync(path.join(root, 'build', 'zcraft-gcc', 'firmware.elf'), 'ELF');
  const calls = [];
  const r = await gb.flash({ root, mcu: 'STM32F103C8T6', probe: 'jlink', jlink: { commander: '/opt/JLinkExe', version: 'V794e' }, openocd: '/x/openocd', run: async (cmd, args) => { calls.push({ cmd, args }); return { code: 0, stdout: 'Downloading file [x]...\nO.K.\n', stderr: '' }; } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.backend, 'jlink');
  assert.strictEqual(r.device, 'STM32F103C8');
  assert.strictEqual(r.file, 'build/zcraft-gcc/firmware.hex');
  assert.strictEqual(calls[0].cmd, '/opt/JLinkExe');
  const a = gb.openocdArgs({ chip: { openocdTarget: 'target/stm32f1x.cfg' }, file: '/p/f.elf', probe: 'jlink' }).join(' ');
  assert.match(a, /-f interface\/jlink\.cfg -c transport select swd -f target\/stm32f1x\.cfg/);
  const r2 = await gb.flash({ root, mcu: 'STM32F103C8T6', probe: 'jlink', jlink: null, openocd: '/x/openocd', run: async () => ({ code: 1, stdout: '', stderr: 'Error: No J-Link device found' }) });
  assert.strictEqual(r2.backend, 'openocd');
  assert.match(r2.message, /SEGGER J-Link 软件/);
});

/* ---------------- RTT ---------------- */
test('RTT：TCL 命令（0x1a 结尾）、反复 rtt start 直到找到控制块、找不到时说明原因', async () => {
  const srv = net.createServer((c) => { let b = ''; c.on('data', (d) => { b += d; if (b.includes('\x1a')) { c.write(`got:${b.replace('\x1a', '')}\x1a`); b = ''; } }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  assert.strictEqual(await R.tclCommand(srv.address().port, 'rtt channels'), 'got:rtt channels');
  srv.close();
  let n = 0;
  const ok = await R.startOpenocdRtt(1, { tries: 5, interval: 10, tcl: async (p, c) => (c === 'rtt start' ? (++n < 3 ? 'rtt: No control block found' : 'rtt: Control block found at 0x20000058') : '') });
  assert.deepStrictEqual(ok, { ok: true, address: '0x20000058' });
  const bad = await R.startOpenocdRtt(1, { tries: 3, interval: 5, tcl: async () => 'rtt: No control block found' });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.message, /zc_rtt/);
});

test('RTT：去掉 J-Link RTT Telnet 开头的提示信息，保留单片机的输出', () => {
  const f = R.makeJlinkBannerFilter();
  const a = f(Buffer.from('SEGGER J-Link V7.94e - Real time terminal output\r\nJ-Link V9 compiled Jan 1 2024\r\nProcess: JLinkGDBServerCL.exe\r\nhello'));
  const b = f(Buffer.from(' world\r\n'));
  assert.strictEqual(Buffer.concat([a, b]).toString(), 'hello world\r\n');
});

test('RTT 接入串口助手：数据走同一套日志（serial_log 能读到），写入进入下行通道', async () => {
  let sockRef = null;
  const got = [];
  const srv = net.createServer((c) => { sockRef = c; c.on('data', (d) => got.push(d.toString())); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const sent = [];
  const sm = new SerialManager((ch, p) => sent.push([ch, p]));
  const st = await sm.openRtt({ port: srv.address().port, server: 'openocd' });
  assert.strictEqual(st.open, true);
  assert.strictEqual(st.info.kind, 'rtt');
  await new Promise((r) => setTimeout(r, 50));
  sockRef.write('T=25.1\r\nT=25.2\r\n');
  await new Promise((r) => setTimeout(r, 100));
  assert.match(sm.recentLog(10), /T=25\.1[\s\S]*T=25\.2/);
  await sm.write('cmd\n');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepStrictEqual(got, ['cmd\n']);
  await sm.close();
  assert.strictEqual(sm.status().open, false);
  srv.close();
});

/* ---------------- 真实 GDB + QEMU ---------------- */
test('在线调试（真实 GDB + QEMU Cortex-M4）：复位暂停 → 断点 → 继续 → 调用栈 / 变量 / 表达式 → 单步 → 运行到某行 → 暂停 → 结束', { skip: !REAL && '需要 qemu-system-arm、arm-none-eabi-gdb 和 GCC' }, async () => {
  const q = await qemu();
  const s = new DS.DebugSession({ gdb: GDB, elf: ELF, root: FX, server: { kind: 'remote', port: q.port } });
  try {
    const v = await s.start({ mode: 'reset' });
    assert.strictEqual(v.state, 'halted');
    assert.strictEqual(v.stop.func, 'Reset_Handler');
    assert.match(v.code.text, /→\s+\d+\s/);
    const b = await s.breakAdd('add_scaled');
    assert.strictEqual(b.func, 'add_scaled');
    assert.strictEqual(b.file, 'main.c');
    const c = await s.run('continue', { wait_ms: 5000 });
    assert.strictEqual(c.stop.reason, 'breakpoint-hit');
    assert.strictEqual(c.stop.func, 'add_scaled');
    assert.match(c.code.text, /→\s+9\s+int r = a \* 3 \+ b;/);
    const bt = await s.backtrace();
    assert.deepStrictEqual(bt.map((f) => f.func), ['add_scaled', 'main']);
    const loc = await s.locals();
    assert.deepStrictEqual(loc.map((x) => x.name).sort(), ['a', 'b', 'r']);
    // -O1 下 add_scaled 内联，只在要打印时（counter 是 1000 的倍数）才计算，所以第一次命中时 counter = 1000
    assert.strictEqual(await s.evaluate('counter'), '1000');
    assert.strictEqual(await s.evaluate('counter * 2 + 1'), '2001');
    await s.breakDel('all');
    assert.strictEqual(s.view().breakpoints.length, 0);
    const n = await s.run('next');
    assert.strictEqual(n.stop.reason, 'end-stepping-range');
    const u = await s.run('until', { location: 'main.c:33' });
    assert.strictEqual(u.stop.line, 33);
    const m = await s.readMemory('&counter', 4);
    assert.strictEqual(Buffer.from(m.contents, 'hex').readUInt32LE(0), Number(await s.evaluate('counter')), '读内存和表达式结果一致');
    const run = await s.run('continue', { wait_ms: 300 });
    assert.strictEqual(run.state, 'running');
    assert.match(run.note, /仍在运行/);
    const h = await s.run('halt');
    assert.strictEqual(h.state, 'halted');
    assert.ok(Number(await s.evaluate('counter')) > 1000);
    const nf = await s.fault();
    assert.strictEqual(nf.in_fault, false);
    assert.match(nf.summary, /没有发生崩溃/);
    await assert.rejects(s.breakAdd(''), /需要断点位置/);
    await s.stop();
    assert.strictEqual(s.state, 'ended');
  } finally { await s.stop().catch(() => {}); q.kill(); }
});

for (const [mode, re, line, cause] of [[1, /PRECISERR[\s\S]*BFAR = 0x30000000/, 16, '总线错误'], [2, /DIVBYZERO/, 19, '除以 0'], [3, /UNDEFINSTR/, 22, '未定义指令']]) {
  test(`崩溃分析（真实 GDB + QEMU）：${cause} → 进入 HardFault，读出 CFSR / HFSR，定位到 main.c 第 ${line} 行和调用者`, { skip: !REAL && '需要 QEMU / GDB / GCC' }, async () => {
    const q = await qemu();
    const s = new DS.DebugSession({ gdb: GDB, elf: ELF, root: FX, server: { kind: 'remote', port: q.port } });
    try {
      await s.start({ mode: 'reset' });
      await s.run('until', { location: 'main' });
      await s.evaluate(`fault_mode=${mode}`);
      await s.run('continue', { wait_ms: 1500 });
      const f = await s.fault();
      assert.strictEqual(f.in_fault, true);
      assert.strictEqual(f.exception, 'HardFault');
      assert.match(f.causes.join('；'), re);
      assert.match(f.causes.join('；'), /FORCED/);
      assert.strictEqual(f.registers.HFSR, '0x40000000');
      assert.strictEqual(f.fault_location.file, 'main.c');
      assert.strictEqual(f.fault_location.line, line);
      assert.strictEqual(f.fault_location.func, 'do_fault');
      assert.strictEqual(f.called_from.func, 'main');
      assert.match(f.code.text, new RegExp(`→\\s+${line}\\s`));
      assert.match(f.summary, new RegExp(`do_fault\\(\\)，main\\.c 第 ${line} 行（由 main\\(\\) 在 main\\.c 第 33 行调用）`));
    } finally { await s.stop().catch(() => {}); q.kill(); }
  });
}

test('zc_rtt（QEMU 上运行）：控制块和缓冲区符合 SEGGER RTT 格式，按格式读出的内容是程序打印的 tick 行', { skip: !REAL && '需要 QEMU / GDB / GCC' }, async () => {
  const q = await qemu();
  const s = new DS.DebugSession({ gdb: GDB, elf: ELF, root: FX, server: { kind: 'remote', port: q.port } });
  try {
    await s.start({ mode: 'reset' });
    await s.breakAdd('main.c:33 if counter == 3500');
    await s.run('continue', { wait_ms: 20000 });
    // 按 SEGGER RTT 控制块布局读：acID[16]、MaxNumUp、MaxNumDown、aUp[0] = {sName, pBuffer, SizeOfBuffer, WrOff, RdOff, Flags}
    const cbAddr = Number(await s.evaluate('(unsigned)&_SEGGER_RTT'));
    const cb = Buffer.from((await s.readMemory('0x' + cbAddr.toString(16), 48)).contents, 'hex');
    assert.strictEqual(cb.slice(0, 10).toString(), 'SEGGER RTT');
    assert.strictEqual(cb.readInt32LE(16), 1);
    const pBuf = cb.readUInt32LE(28), size = cb.readUInt32LE(32), wr = cb.readUInt32LE(36), rd = cb.readUInt32LE(40);
    assert.strictEqual(size, 1024);
    assert.strictEqual(rd, 0);
    const data = Buffer.from((await s.readMemory('0x' + pBuf.toString(16), wr)).contents, 'hex').toString();
    assert.match(data, /^tick 1 v=3007\r\ntick 2 v=6007\r\ntick 3 v=9007\r\n$/);
  } finally { await s.stop().catch(() => {}); q.kill(); }
});

/* ---------------- 调试管理（OpenOCD 测试替身 → QEMU） ---------------- */
test('调试管理：OpenOCD 路线（测试替身转发到 QEMU）——参数带芯片目标 / TCL / RTT，monitor 命令，崩溃分析；RTT 在暂停时拒绝、运行时接入串口助手；结束后释放', { skip: !REAL && '需要 QEMU / GDB / GCC' }, async () => {
  const q = await qemu();
  const vb = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-vb-'));
  process.env.ZC_VBOARD_DIR = vb;
  process.env.ZC_QEMU_GDB = `127.0.0.1:${q.port}`;
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-dp-'));
  fs.mkdirSync(path.join(proj, 'build', 'zcraft-gcc'), { recursive: true });
  fs.copyFileSync(ELF, path.join(proj, 'build', 'zcraft-gcc', 'firmware.elf'));
  fs.writeFileSync(path.join(proj, 'build', 'zcraft-gcc', 'build-info.json'), JSON.stringify({ opt: 'O1' }));
  for (const f of ['main.c', 'startup.c']) fs.copyFileSync(path.join(FX, f), path.join(proj, f));
  const sent = [];
  const sm = new SerialManager(() => {});
  const mgr = new DebugManager({
    chipPacks: { gdbPath: async () => GDB, armPackDir: () => '' },
    locator: async () => ({ openocd: path.join(__dirname, 'vboard', 'openocd-debug'), gcc: GCC }),
    serial: sm, send: (ch, p) => sent.push(ch), findJLink: () => null, env: { ZCRAFT_RTT_TRIES: '5' },
  });
  const project = { id: 'p1', name: '调试测试', path: proj, mcu: 'STM32F405RGT6', debugProbe: 'stlink' };
  try {
    const v = await mgr.start({ project, mode: 'reset', chatId: 'c1' });
    assert.strictEqual(v.state, 'halted');
    assert.match(v.server_desc, /OpenOCD \+ ST-Link/);
    assert.match(v.note, /-O1 编译[\s\S]*Og/);
    const args = fs.readFileSync(path.join(vb, 'openocd-debug.args'), 'utf8');
    assert.match(args, /interface\/stlink\.cfg/);
    assert.match(args, /target\/stm32f4x\.cfg/);
    assert.match(args, /rtt setup 0x200000[0-9a-f]{2} 64 "SEGGER RTT"/, '从 ELF 读出 _SEGGER_RTT 地址，只搜 64 字节');
    // 同一个项目再开始 → 复用；别的项目 → 拒绝
    assert.strictEqual((await mgr.start({ project, mode: 'reset' })).reused, true);
    await assert.rejects(mgr.start({ project: { ...project, id: 'p2', name: '别的' } }), /正在被「调试测试」的调试会话使用/);
    const s = mgr.current('p1');
    await assert.rejects(mgr.startRtt({ project }), /暂停状态/);
    await s.run('until', { location: 'main' });
    await s.evaluate('fault_mode=2');
    await s.run('continue', { wait_ms: 300 });
    const r = await mgr.startRtt({ project });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.via, 'debug');
    await new Promise((res) => setTimeout(res, 700));
    assert.match(sm.recentLog(20), /RTT tick \d+ T=25\.\d/);
    assert.strictEqual(sm.status().info.kind, 'rtt');
    const f = await s.fault();
    assert.strictEqual(f.fault_location.line, 19);
    assert.ok(sent.includes('debug:status'));
    const released = await mgr.releaseForFlash();
    assert.strictEqual(released, true);
    assert.strictEqual(mgr.status().debug, null);
    assert.strictEqual(mgr.status().rtt, null);
    assert.strictEqual(sm.status().open, false, '结束调试时 RTT 一起断开');
    await assert.rejects(Promise.resolve().then(() => mgr.current()), /没有正在进行的调试会话/);
  } finally { await mgr.stop().catch(() => {}); q.kill(); delete process.env.ZC_QEMU_GDB; }
});

test('调试管理：只读 RTT（不开调试会话，不接 GDB）；找不到控制块时如实说明；没有调试器时说明', async () => {
  const vb = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-vb-'));
  process.env.ZC_VBOARD_DIR = vb;
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-dp-'));
  const sm = new SerialManager(() => {});
  const mgr = new DebugManager({ chipPacks: { gdbPath: async () => GDB, armPackDir: () => '' }, locator: async () => ({ openocd: path.join(__dirname, 'vboard', 'openocd-debug') }), serial: sm, findJLink: () => null, env: { ZCRAFT_RTT_TRIES: '4' } });
  const project = { id: 'p1', name: 'RTT 测试', path: proj, mcu: 'STM32F103C8T6', debugProbe: 'cmsis-dap' };
  try {
    const r = await mgr.startRtt({ project });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.via, 'rtt');
    const args = fs.readFileSync(path.join(vb, 'openocd-debug.args'), 'utf8');
    assert.match(args, /interface\/cmsis-dap\.cfg/);
    assert.match(args, /gdb_port disabled/);
    assert.match(args, /target\/stm32f1x\.cfg/);
    assert.match(args, /rtt setup 0x20000000 20480 "SEGGER RTT"/, '没有 ELF 时搜整个 RAM（F103C8 = 20 KB）');
    await new Promise((res) => setTimeout(res, 600));
    assert.match(sm.recentLog(10), /RTT tick/);
    await sm.write('led on\n');
    await new Promise((res) => setTimeout(res, 300));
    assert.match(sm.recentLog(20), /RTT echo: led on/);
    await mgr.stopRtt();
    assert.strictEqual(mgr.status().rtt, null);
    fs.writeFileSync(path.join(vb, 'rtt_never'), '');
    await assert.rejects(mgr.startRtt({ project }), /没有在芯片 RAM 里找到 RTT 控制块/);
    fs.unlinkSync(path.join(vb, 'rtt_never'));
    fs.writeFileSync(path.join(vb, 'no_probe'), '');
    await assert.rejects(mgr.startRtt({ project }), /没有找到调试器/);
  } finally { await mgr.stopRtt().catch(() => {}); }
});

test('调试管理：没装调试工具包 → need_pack；芯片不支持；没有 elf；项目外的 elf', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-dp-'));
  const mk = (gdb) => new DebugManager({ chipPacks: { gdbPath: async () => gdb, armPackDir: () => '' }, locator: async () => ({ openocd: '/x/openocd' }), serial: new SerialManager(() => {}), findJLink: () => null, env: {} });
  const project = { id: 'p1', name: 'x', path: proj, mcu: 'STM32F103C8T6' };
  await assert.rejects(mk('').start({ project }), (e) => e.reason === 'need_pack' && e.pack === 'debug');
  await assert.rejects(mk('/bin/true').start({ project }), (e) => e.reason === 'no_elf' && /optimize=Og/.test(e.message));
  await assert.rejects(mk('/bin/true').start({ project, elf: '../x.elf' }), /只能调试项目文件夹里的程序/);
  fs.mkdirSync(path.join(proj, 'build', 'zcraft-gcc'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'build', 'zcraft-gcc', 'firmware.elf'), 'x');
  await assert.rejects(mk('/bin/true').start({ project: { ...project, mcu: 'ESP32' } }), (e) => e.reason === 'unsupported');
});

/* ---------------- 适配包、生态、工具 ---------------- */
test('调试工具包：登记为 1.13.0 的 Windows 包；开发目录里的 GDB 能找到；电脑上已有 GDB 时直接用', async () => {
  const { ChipPacks, PACKS } = require('../app/src/main/chippacks');
  assert.strictEqual(PACKS.debug.ver, '1.13.0');
  assert.match(PACKS.debug.sha256, /^[0-9a-f]{64}$/);
  const cp = new ChipPacks({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'zc-pk-')), deps: {}, serverUrl: () => 'https://srv.example/packs/', platform: 'win32-x64', env: {} });
  const reg = await cp.registration('debug');
  assert.match(reg.sources[0].url, /^https:\/\/srv\.example\/packs\/zcraft-pack-debug-1\.13\.0-win32-x64\.7z$/);
  assert.strictEqual(reg.version, '1.13.0');
  const reg2 = await cp.registration('stm32f4');
  assert.match(reg2.sources[0].url, /zcraft-pack-stm32f4-1\.11\.0\.7z$/, '其他包版本不变');
  if (fs.existsSync('/tmp/tc/devpacks/debug')) {
    const dev = new ChipPacks({ dir: UD, deps: {}, serverUrl: () => '', env: { ZCRAFT_PACKS_DIR: '/tmp/tc/devpacks' } });
    assert.match(await dev.gdbPath(), /devpacks\/debug\/bin\/arm-none-eabi-gdb$/);
  }
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-bin-'));
  fs.writeFileSync(path.join(bin, 'arm-none-eabi-gdb'), '');
  const sys = new ChipPacks({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'zc-pk-')), deps: {}, serverUrl: () => '', platform: 'linux-x64', env: { PATH: bin } });
  assert.strictEqual(await sys.gdbPath(), path.join(bin, 'arm-none-eabi-gdb'));
  assert.strictEqual((await sys.detectExisting('debug')).source, 'path');
});

test('芯片生态：STM32 / GD32 有在线调试和 RTT；ESP32 / 51 隐藏调试工具；工具归类与模式可见性', () => {
  const E = require('../app/src/main/ecosystems');
  for (const m of ['STM32F103C8T6', 'STM32F407VET6', 'GD32F303RCT6']) {
    const d = E.describe(m);
    assert.strictEqual(d.caps.debug.status, 'partial', m);
    assert.strictEqual(d.caps.rtt.status, 'partial', m);
    assert.ok(!E.hiddenTools(m).includes('debug_start'), m);
  }
  for (const m of ['ESP32', 'STC89C52RC', 'ATmega328P']) {
    assert.strictEqual(E.describe(m).caps.debug.status, 'unsupported', m);
    assert.ok(E.hiddenTools(m).includes('debug_start') && E.hiddenTools(m).includes('rtt_log'), m);
  }
  const { AUTO_ALLOW } = require('../app/src/main/tools');
  for (const t of ['debug_control', 'debug_inspect', 'debug_stop']) assert.ok(AUTO_ALLOW.includes('mcp__zcraft__' + t), t + ' 在已授权的调试会话里不再逐项询问');
  for (const t of ['debug_start', 'rtt_log']) assert.ok(!AUTO_ALLOW.includes('mcp__zcraft__' + t), t + ' 需要授权');
  const M = require('../app/src/main/modes');
  assert.ok(M.modeDenies('consult', 'mcp__zcraft__debug_start'));
  assert.ok(M.toolsFor('diagnose').has('debug_inspect') && M.toolsFor('develop').has('rtt_log'));
  assert.ok(!M.toolsFor('consult').has('debug_start'));
  const { locksFor } = require('../app/src/main/locks');
  assert.deepStrictEqual(locksFor('mcp__zcraft__debug_control', 'p1'), ['hw'], '调试操作和烧录 / 串口共用硬件锁');
});

test('驱动库：rtt 驱动登记为"模拟器运行通过"，说明未在真机验证；用 Cortex-M3 编译无警告', () => {
  const idx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'drivers', 'index.json'), 'utf8')).drivers;
  const d = idx.find((x) => x.id === 'rtt');
  assert.strictEqual(d.verify.level, 'emulated');
  assert.match(d.verify.note, /尚未在真实芯片和调试器上验证/);
  if (GCC) execFileSync(GCC, ['-mcpu=cortex-m3', '-mthumb', '-std=c99', '-Wall', '-Wextra', '-Werror', '-O2', '-c', path.join(__dirname, '..', 'app', 'src', 'drivers', 'rtt', 'zc_rtt.c'), '-o', path.join(os.tmpdir(), 'zc_rtt.o')]);
});
