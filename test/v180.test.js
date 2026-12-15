'use strict';
// 1.8.0 体验反馈：05 引导唯一消费、08 工作目录命令检查、18 驱动状态解析与安装返回码、14 OpenOCD 结果解读、13 无串口数据
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { InputQueue } = require('../app/src/main/inputs');
const S = require('../app/src/main/stlink');
const G = require('../app/src/main/gccbuild');
const { AutoFixGuard } = require('../app/src/main/autofix');

test('05 引导：排队消息转为当前任务指导是原子的，重复点击只算一次，转换后不再留在队列里', () => {
  const q = new InputQueue(fs.mkdtempSync(path.join(os.tmpdir(), 'zc-in-')));
  q.add('c1', { id: 'turn_aaaaaa', text: 'A', kind: 'turn' });
  q.add('c1', { id: 'queue_bbbbbb', text: 'B', kind: 'queue' });
  q.add('c1', { id: 'queue_cccccc', text: 'C', kind: 'queue' });
  const r = q.promote('c1', 'queue_cccccc');
  assert.strictEqual(r.duplicate, false);
  assert.strictEqual(r.item.status, 'injected');
  assert.strictEqual(q.promote('c1', 'queue_cccccc').duplicate, true, '连点第二次不会再注入');
  assert.deepStrictEqual(q.pending('c1').map((i) => i.id), ['queue_bbbbbb'], 'C 不再排队，B 仍排队');
  assert.strictEqual(q.markRead('c1', 'queue_cccccc').status, 'read');
  q.finishTurn('c1', { inputId: 'turn_aaaaaa', turnStatus: 'done', steerIds: ['queue_cccccc'] });
  assert.strictEqual(q.get('c1', 'queue_cccccc').status, 'done');
  assert.strictEqual(q.claimNext('c1').id, 'queue_bbbbbb', '任务结束后 B 执行一次');
  assert.strictEqual(q.claimNext('c1'), null);
  assert.throws(() => q.promote('c1', 'queue_bbbbbb'), /已经开始作为新任务执行/);
  // 撤回后不能再引导
  q.add('c1', { id: 'queue_dddddd', text: 'D', kind: 'queue' });
  q.remove('c1', 'queue_dddddd');
  assert.throws(() => q.promote('c1', 'queue_dddddd'), /已经结束或被撤回/);
  // 程序重启：已注入未结束的引导标为结果未知，不自动重放
  q.add('c1', { id: 'queue_eeeeee', text: 'E', kind: 'queue' });
  q.promote('c1', 'queue_eeeeee');
  assert.ok(q.recover().some((x) => x.id === 'queue_eeeeee'));
  assert.strictEqual(q.get('c1', 'queue_eeeeee').status, 'interrupted');
});

test('08 工作目录：本轮中途确认目录后，命令必须先 cd 到该目录', () => {
  const { startsWithCd } = require('../app/src/main/workdir.js');
  const d = path.join(os.tmpdir(), '我的 工程');
  assert.ok(startsWithCd(`cd "${d}" && make`, d));
  assert.ok(startsWithCd(`cd '${d}'; ls`, d));
  assert.ok(startsWithCd(`cd ${path.join(os.tmpdir(), 'abc')} && ls`, path.join(os.tmpdir(), 'abc')));
  assert.ok(!startsWithCd(`cd /tmp && make`, d));
  assert.ok(!startsWithCd(`make && cd "${d}"`, d));
  assert.ok(!startsWithCd(`cd "${d}"`, d), '只有 cd 没有后续命令不算');
});

test('18 设备解析：按 VID/PID 和接口号识别，只看复合设备的调试接口；按绑定服务判断状态', () => {
  const list = [
    { InstanceId: 'USB\\VID_0483&PID_374B\\0670FF', FriendlyName: 'USB Composite Device', Status: 'OK', Service: 'usbccgp' },
    { InstanceId: 'USB\\VID_0483&PID_374B&MI_00\\6&1', FriendlyName: 'STM32 STLink', Status: 'OK', Service: 'WinUSB', DriverVersion: '2.2.0.0' },
    { InstanceId: 'USB\\VID_0483&PID_374B&MI_02\\6&2', FriendlyName: 'STMicroelectronics STLink Virtual COM Port (COM5)', Status: 'OK', Service: 'usbser' },
    { InstanceId: 'USB\\VID_0483&PID_3748\\55FF', FriendlyName: 'STM32 STLink', Status: 'Error', Service: null },
    { InstanceId: 'USB\\VID_0483&PID_5740\\X', FriendlyName: 'STM32 Virtual COM', Status: 'OK', Service: 'usbser' },
  ];
  const r = S.parseDevices(JSON.stringify(list));
  assert.strictEqual(r.length, 2, '虚拟串口接口、复合设备父节点和非 ST-Link 设备都不处理');
  const v21 = r.find((x) => x.vidpid === '0483:374B');
  assert.strictEqual(v21.mi, '00');
  assert.strictEqual(v21.state, 'driver_bound');
  assert.strictEqual(r.find((x) => x.vidpid === '0483:3748').state, 'driver_missing');
  const inc = S.parseDevices(JSON.stringify({ InstanceId: 'USB\\VID_0483&PID_3748\\1', Status: 'OK', Service: 'STLinkUSB' }));
  assert.strictEqual(inc[0].state, 'driver_incompatible');
});

test('18 后端访问：能打开探针 / 驱动不可用 / 被占用 / 探针正常但连不上芯片 分开判断', () => {
  assert.strictEqual(S.parseOpenocdProbe('Info : STLINK V2J37S7 (API v2) VID:PID 0483:3748\nInfo : [stm32f1x.cpu] Cortex-M3 r1p1').opened, true);
  const t = S.parseOpenocdProbe('Info : STLINK V2J37S7\nError: init mode failed (unable to connect to the target)');
  assert.strictEqual(t.opened, true); assert.strictEqual(t.target, false); assert.match(t.text, /接线/);
  assert.strictEqual(S.parseOpenocdProbe('Error: libusb_open() failed with LIBUSB_ERROR_NOT_SUPPORTED').reason, 'driver');
  assert.strictEqual(S.parseOpenocdProbe('LIBUSB_ERROR_BUSY').reason, 'busy');
  assert.strictEqual(S.parseOpenocdProbe('Error: open failed').reason, 'not_found');
});

test('18 安装返回码：pnputil 0 / 3010 / 259 / 1223，dpinst 位域', () => {
  assert.deepStrictEqual(S.interpretPnputil(0, ''), { ok: true, reboot: false });
  assert.strictEqual(S.interpretPnputil(3010, '').reboot, true);
  assert.strictEqual(S.interpretPnputil(259, '').ok, true);
  assert.strictEqual(S.interpretPnputil(1223, '').reason, 'uac_cancelled');
  assert.strictEqual(S.interpretPnputil(5, '').reason, 'access_denied');
  assert.strictEqual(S.interpretDpinst(0x00000101).installed, 1);
  assert.strictEqual(S.interpretDpinst(0x40000101).reboot, true);
  assert.strictEqual(S.interpretDpinst(0x80000100).ok, false);
});

test('18 修复流程（模拟 Windows 命令）：没插设备不算失败；驱动正常不重装；替换已有驱动先征得同意；安装后重新检测', async () => {
  const pkgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-drv-'));
  fs.writeFileSync(path.join(pkgDir, 'stlink_winusb.inf'), '');
  let devices = [];
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, args.join(' ')]);
    if (/Get-PnpDevice/.test(args.join(' '))) return { code: 0, out: JSON.stringify(devices), err: '' };
    if (/Start-Process/.test(args.join(' '))) { devices = devices.map((d) => ({ ...d, Service: 'WinUSB', Status: 'OK' })); return { code: 0, out: '', err: '' }; }
    return { code: 0, out: '', err: 'Info : STLINK V2J37S7 (API v2)\nInfo : [stm32f1x.cpu] Cortex-M3' };
  };
  const drv = new S.StlinkDriver({ platform: 'win32', run, findPackage: async () => pkgDir, openocd: async () => 'openocd.exe' });
  assert.strictEqual((await drv.repair()).result, 'no_device');
  devices = [{ InstanceId: 'USB\\VID_0483&PID_3748\\1', Status: 'OK', Service: 'WinUSB' }];
  const ok = await drv.repair();
  assert.strictEqual(ok.result, 'ready');
  assert.ok(!calls.some((c) => /Start-Process/.test(c[1])), '驱动正常时不安装');
  devices = [{ InstanceId: 'USB\\VID_0483&PID_3748\\1', Status: 'OK', Service: 'libusbK_custom', InfName: 'oem12.inf' }];
  const need = await drv.repair();
  assert.strictEqual(need.result, 'need_confirm');
  assert.match(need.message, /oem12\.inf/);
  const done = await drv.repair({ confirmed: true });
  assert.strictEqual(done.result, 'ready');
  assert.ok(calls.some((c) => /pnputil\.exe/.test(c[1]) && /add-driver/.test(c[1]) && /-Verb RunAs/.test(c[1])), '通过 UAC 调用 pnputil');
  const nopkg = new S.StlinkDriver({ platform: 'win32', run: async (c, a) => (/Get-PnpDevice/.test(a.join(' ')) ? { code: 0, out: JSON.stringify([{ InstanceId: 'USB\\VID_0483&PID_3748\\1', Status: 'Error' }]), err: '' } : { code: 0, out: '', err: '' }), findPackage: async () => null });
  assert.strictEqual((await nopkg.repair()).result, 'package_unavailable');
  assert.strictEqual((await new S.StlinkDriver({ platform: 'linux' }).repair()).result, 'not_needed');
});

test('14 OpenOCD 下载：命令带校验和复位；产物对应构建编号和哈希；各种失败原因', async () => {
  const gcc = await G.findGcc();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-oo-'));
  fs.mkdirSync(path.join(dir, 'User'));
  fs.writeFileSync(path.join(dir, 'User', 'main.c'), 'int main(void){ for(;;){} }\n');
  let b = null;
  if (gcc) { b = await G.build({ root: dir, mcu: 'STM32F103C8T6', gcc }); assert.ok(b.ok, b.message); }
  else { fs.mkdirSync(path.join(dir, 'build', 'zcraft-gcc'), { recursive: true }); fs.writeFileSync(path.join(dir, 'build', 'zcraft-gcc', 'firmware.elf'), 'x'); }
  let args = null;
  const ok = await G.flash({ root: dir, mcu: 'STM32F103C8T6', openocd: '/x/openocd', run: async (e, a) => { args = a; return { code: 0, stdout: '', stderr: '** Programming Finished **\n** Verify Started **\n** Verified OK **\n** Resetting Target **' }; } });
  assert.ok(ok.ok && ok.verified);
  assert.ok(args.join(' ').includes('verify reset exit'));
  assert.ok(args.includes('target/stm32f1x.cfg'));
  if (b) assert.strictEqual(ok.build_id, b.build_id, '烧录结果对应本次构建');
  const compat = await G.flash({ root: dir, mcu: 'STM32F103C8T6', openocd: '/x', anyIdcode: true, run: async (e, a) => { args = a; return { code: 1, stdout: '', stderr: '' }; } });
  assert.ok(args.join(' ').includes('set CPUTAPID 0'));
  assert.strictEqual(compat.ok, false);
  for (const [err, reason] of [['Error: open failed', 'no_probe'], ['UNEXPECTED idcode: 0x2ba01477', 'wrong_target'], ['Info : STLINK V2\nError: init mode failed (unable to connect to the target)', 'connect'], ['** Verify Failed **', 'verify_failed'], ['LIBUSB_ERROR_NOT_SUPPORTED', 'driver']]) {
    const r = await G.flash({ root: dir, mcu: 'STM32F103C8T6', openocd: '/x', run: async () => ({ code: 1, stdout: '', stderr: err }) });
    assert.strictEqual(r.reason, reason, err);
    const g = new AutoFixGuard();
    assert.strictEqual(g.afterFlash(r).stop, true, reason + ' 应当立即停止，不能靠改代码解决');
  }
});

test('13 闭环：烧录后连续 2 次没有串口数据就停下来请用户检查连接', () => {
  const g = new AutoFixGuard();
  assert.strictEqual(g.afterVerify({ pass: false, received: [] }).stop, false);
  const l = g.afterVerify({ pass: false, received: [] });
  assert.strictEqual(l.stop, true);
  assert.match(l.reason, /没有收到任何数据/);
});

// 09 / 10：模块资料和芯片资料扩充后的检索
test('09 模块资料：mpu6050 / 蓝牙 / 红外 都能找到，红外遥控、避障、循迹、人体感应是不同条目；有驱动 / 只有资料分开', () => {
  const kb = require('../app/src/main/kb');
  const all = kb.modules();
  assert.ok(all.length >= 59);
  assert.strictEqual(new Set(all.map((m) => m.id)).size, all.length, '没有重复 ID');
  for (const m of all) for (const k of ['name', 'category', 'models', 'interface', 'supply', 'logic', 'wiring', 'source', 'platforms']) assert.ok(m[k], `${m.id}.${k}`);
  assert.strictEqual(kb.searchModules('mpu6050')[0].id, 'mpu6050');
  const bt = kb.searchModules('蓝牙').map((m) => m.id);
  assert.ok(['hc05', 'hm10', 'jdy31', 'esp32_ble'].every((x) => bt.includes(x)));
  const ir = kb.searchModules('红外').map((m) => m.id);
  assert.ok(['ir_rx_nec', 'ir_obstacle', 'tcrt5000', 'hcsr501', 'ir_tx'].every((x) => ir.includes(x)));
  const drv = new Set(kb.drivers().map((d) => d.id));
  for (const m of all) if (m.driver) assert.ok(drv.has(m.driver), `${m.id} 的驱动 ${m.driver} 存在`);
  assert.match(kb.moduleDoc('HM-10'), /内置驱动：没有，只有资料/);
});

test('10 芯片资料：STM32 / STC / ESP32 新型号各自独立条目，型号之间不串用', () => {
  const kb = require('../app/src/main/kb');
  const want = { STM32F401CCU6: 'stm32f401', STM32F411CEU6: 'stm32f411', STM32G030F6P6: 'stm32g030', STM32H743VIT6: 'stm32h743', STC89C52RC: 'stc89c52', STC12C5A60S2: 'stc12c5a60s2', STC15F2K60S2: 'stc15f2k60s2', STC8A8K64S4A12: 'stc8a8k64', STC8H1K08: 'stc8h', 'ESP32-S2': 'esp32s2', 'ESP32-C6': 'esp32c6', 'ESP32-CAM': 'esp32cam', 'ESP32-WROVER-E': 'esp32wrover', 'ESP32-C3': 'esp32c3' };
  for (const [q, id] of Object.entries(want)) assert.strictEqual((kb.findChip(q) || {}).id, id, q);
  for (const c of kb.chips()) { const d = kb.chipDoc(c.id); assert.match(d.markdown, /资料来源/); }
  assert.ok(!kb.chips().find((c) => c.id === 'stc8h').aliases.includes('stc15'), 'STC15 不再是 STC8H 的别名');
});
