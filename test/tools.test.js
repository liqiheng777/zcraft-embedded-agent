/**
 * ZCraft MCP 工具逐个测试（参数与返回）
 * 运行：node --test test/tools.test.js
 * 说明：用假的 SDK 外壳收集工具定义，直接调用处理函数；Electron 用最小桩代替。
 *       串口使用真实的 SerialManager 逻辑 + 模拟端口（标记为模拟）；Keil 在 Linux 上不存在，验证"未安装"路径。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

// ---------- Electron 桩 ----------
const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ud-'));
const electronStub = {
  app: { getPath: (k) => (k === 'documents' ? path.join(UD, 'docs') : UD), getVersion: () => '1.0.0-test' },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openPath: async () => '' },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return electronStub;
  return origLoad.call(this, req, ...rest);
};

const { z } = require('../app/node_modules/zod');
const { createTools, AUTO_ALLOW, TOOL_LABELS } = require('../app/src/main/tools');
const { SerialManager } = require('../app/src/main/serial');
const { ProjectContextService } = require('../app/src/main/context');

// 假 SDK：记录工具定义
const defs = {};
const fakeSdk = {
  tool: (name, desc, schema, handler, extras) => { defs[name] = { desc, schema, handler, extras }; return { name }; },
  createSdkMcpServer: (o) => o,
};

const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-proj-'));
fs.writeFileSync(path.join(proj, 'main.c'), '#include "stm32f10x.h"\nunsigned char f;\nvoid USART1_IRQHandler(void){ f=1; HAL_Delay(1); }\nint main(void){ while(1){} }\n');
const svc = new ProjectContextService();
const sent = [];
const serial = new SerialManager(() => {});
// 模拟端口（明确为模拟，不代表真实硬件）
serial.port = {
  isOpen: true,
  write(buf, cb) { sent.push(buf.toString()); cb(); setTimeout(() => serial.onData(Buffer.from('VER v1.2\r\nOK\r\n')), 30); },
  drain(cb) { cb(); },
};
serial.info = { path: 'SIM0', baud: 115200, dataBits: 8, stopBits: 1, parity: 'none' };

const ctx = {
  cwd: proj, projectId: 'p_t', projectPath: proj, keilProject: '', serial, ctxSvc: svc, chatId: 'c1',
  hardwareStatus: async () => ({ project: { name: 't' }, keil: { installed: false }, usb_devices: [], serial_assistant: serial.status() }),
};
createTools(fakeSdk, ctx);

const call = async (name, args = {}) => {
  // 先按工具声明的参数结构校验，模拟 SDK 的参数检查
  const schema = z.object(defs[name].schema);
  const parsed = schema.parse(args);
  const r = await defs[name].handler(parsed, {});
  assert.ok(r && Array.isArray(r.content) && r.content[0].type === 'text', name + ' 返回格式不正确');
  const t = r.content[0].text;
  try { return { text: t, json: JSON.parse(t) }; } catch { return { text: t, json: null }; }
};

test.before(async () => {
  await svc.ensure({ id: 'p_t', name: '测试项目', path: proj });
  await svc.updateProfile(proj, { mcu: 'STM32F103C8T6', chip_id: 'stm32f103c8', wiring: [{ mcu_pin: 'PA9', device: 'HC-05', device_pin: 'TX' }] });
});

test('共注册 87 个工具（开源版去掉了公共手册库 3 个工具；1.29.0 新增 3 个；1.26.0 新增 bug_repro；1.23.0 新增 5 个；1.22.0 新增 9 个；1.21.0 新增打开工作区面板、定时任务；1.20.0 新增转成项目；1.13.0 新增在线调试 4 个、RTT 1 个；1.14.0 新增查原理图、无人值守报告；1.15.0 新增例程、手册、逻辑分析 10 个），全部设置 alwaysLoad，并且都在自动放行或需授权名单之一', () => {
  const names = Object.keys(defs);
  assert.strictEqual(names.length, 87);
  for (const n of names) {
    assert.strictEqual(defs[n].extras.alwaysLoad, true, n);
    const full = 'mcp__zcraft__' + n;
    assert.ok(AUTO_ALLOW.includes(full) || TOOL_LABELS[full], n + ' 没有归类');
  }
});

test('chip_info：已收录与未收录', async () => {
  assert.match((await call('chip_info', { chip: 'STM32F103C8T6' })).text, /USART1 \| TX PA9/);
  assert.match((await call('chip_info', { chip: 'XYZ9999' })).text, /没有 "XYZ9999" 的资料/);
});

test('module_info：模块资料 + 驱动提示', async () => {
  const r = await call('module_info', { module: 'DHT11' });
  assert.match(r.text, /DHT11/);
  assert.match(r.text, /内置驱动可用/);
});

test('keil_error_help 返回对照表', async () => {
  assert.match((await call('keil_error_help')).text, /L6218E/);
});

test('keil_build / keil_flash：Linux 上没有 Keil，返回"未找到"且不写入编译记录', async () => {
  const b = await call('keil_build', {});
  assert.strictEqual(b.json.ok, false);
  assert.match(b.json.message, /没有找到 Keil/);
  const f = await call('keil_flash', {});
  assert.strictEqual(f.json.ok, false);
  assert.strictEqual(svc.load(proj).engineering_profile.last_build, null);
});

test('serial_ports：返回列表结构；枚举失败时返回错误说明而不是抛异常', async () => {
  const r = await call('serial_ports');
  assert.ok(Array.isArray(r.json.ports));
  if (r.json.error) assert.match(r.json.error, /无法枚举串口/);
});

test('serial_send / serial_log / serial_test（模拟端口）', async () => {
  const s = await call('serial_send', { data: 'VER?', line_ending: 'crlf' });
  assert.match(s.text, /已发送 6 字节/);
  assert.strictEqual(sent[0], 'VER?\r\n');
  const l = await call('serial_log', { lines: 10 });
  assert.match(l.text, /VER v1\.2/);
  const t = await call('serial_test', { send: 'VER?', line_ending: 'crlf', expect: 'v\\d+\\.\\d+', timeout_ms: 1000, title: '版本号' });
  assert.strictEqual(t.json.pass, true);
  assert.ok(t.json.test_run_id);
  const f = await call('serial_test', { expect: 'NEVER', timeout_ms: 200 });
  assert.strictEqual(f.json.pass, false);
  const runs = svc.load(proj).tests.runs;
  assert.deepStrictEqual(runs.map((r) => r.result), ['pass', 'fail']);
});

test('wave_stats：数值统计', async () => {
  for (let i = 0; i < 50; i++) serial.onData(Buffer.from(`${(Math.sin(i / 3) * 10).toFixed(2)},5\n`));
  const r = await call('wave_stats', { seconds: 10 });
  assert.ok(r.json.channels.length >= 2);
  assert.strictEqual(r.json.channels[1].min, 5);
});

test('wiring_check：从项目上下文读取接线并检查', async () => {
  const r = await call('wiring_check');
  assert.strictEqual(r.json.chip, 'STM32F103C8T6');
  assert.ok(r.json.issues.some((i) => /交叉/.test(i.msg)));
});

test('hardware_status', async () => {
  const r = await call('hardware_status');
  assert.strictEqual(r.json.keil.installed, false);
});

test('driver_list / driver_install（含依赖，限制在工程目录内）', async () => {
  const l = await call('driver_list');
  assert.ok(l.json.drivers.length >= 14);
  assert.ok(l.json.drivers.every((d) => d.verify && d.verify.level), '每个驱动都带验证等级');
  assert.match(l.json.note, /主机语法检查/);
  const r = await call('driver_install', { id: 'oled', dest: 'Hardware' });
  assert.ok(r.json.copied.some((f) => /zc_port\.h/.test(f)));
  assert.ok(fs.existsSync(path.join(proj, 'Hardware', 'oled.c')));
  const bad = await call('driver_install', { id: 'oled', dest: '../../outside' });
  assert.match(bad.text, /必须在工程文件夹内/);
});

test('calc_timer / calc_baud 已知值', async () => {
  const t = await call('calc_timer', { timer_clock_hz: 72e6, target_hz: 1 });
  assert.strictEqual(Math.abs(t.json[0].err) < 1e-9, true);
  const b = await call('calc_baud', { mcu: 'stm32', clock_hz: 72e6, baud: 115200 });
  assert.strictEqual(b.json.brr, '0x271');
  const c = await call('calc_baud', { mcu: 'c51', clock_hz: 11059200, baud: 9600 });
  assert.strictEqual(c.json.th1, '0xFD');
});

test('code_check：检出中断延时与 volatile', async () => {
  const r = await call('code_check');
  const rules = r.json.issues.map((i) => i.rule);
  assert.ok(rules.includes('中断里延时'));
  assert.ok(rules.includes('缺少 volatile'));
});

test('pack_search：无网络时返回明确错误而不是假结果', async () => {
  const r = await call('pack_search', { keyword: 'STM32F1' });
  assert.ok(/无法获取 Keil Pack 索引|results/.test(r.text));
});

test('project_context / memory_propose / progress_update / diagnostic_record', async () => {
  const s = await call('project_context', {});
  assert.match(s.text, /STM32F103C8T6/);
  const p = await call('memory_propose', { kind: 'requirement', title: '刷新率', content: 'OLED 10Hz 刷新', reason: '用户说的' });
  assert.strictEqual(p.json.status, 'pending');
  assert.strictEqual(svc.load(proj).requirements.length, 0, '提议不能直接成为正式需求');
  const g = await call('progress_update', { title: 'OLED 驱动', status: 'to_verify', note: '代码已写未上板' });
  assert.strictEqual(g.json.item.status, 'to_verify');
  const d = await call('diagnostic_record', { symptom: '串口无输出', status: 'hypothesis', hypothesis: 'TX/RX 接反' });
  assert.strictEqual(d.json.ok, true);
  const bad = await call('diagnostic_record', { id: d.json.diagnostic.id, status: 'resolved_verified' });
  assert.strictEqual(bad.json.ok, false);
  const reqs = await call('project_context', { section: 'proposals' });
  assert.strictEqual(reqs.json.proposals.length, 1);
});

test('非项目会话：记忆工具明确拒绝，不泄露任何项目信息', async () => {
  for (const k of Object.keys(defs)) delete defs[k];
  createTools(fakeSdk, { ...ctx, projectId: null, projectPath: null, ctxSvc: null });
  const r = await call('project_context', {});
  assert.match(r.text, /没有关联项目/);
  assert.doesNotMatch(r.text, /STM32F103C8T6/);
});
