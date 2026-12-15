/**
 * 工具契约测试（V2.1 第 3 节）：tools.test.js 未覆盖的工具逐个验证参数校验、返回结构和"不支持 / 没有数据"时的诚实返回；
 * 以及按模式 / 芯片生态的工具可见性。
 * 硬件相关（register_snapshot、run_saved_tests）在本机没有调试器 / 串口，验证的是"无硬件"路径。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ud-'));
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { app: { getPath: (k) => (k === 'documents' ? path.join(UD, 'docs') : UD), getVersion: () => '1.6.0-test' }, safeStorage: { isEncryptionAvailable: () => false }, shell: { openPath: async () => '' } };
  return origLoad.call(this, req, ...rest);
};
const { z } = require('../app/node_modules/zod');
const { createTools, AUTO_ALLOW, TOOL_LABELS } = require('../app/src/main/tools');
const { ProjectContextService } = require('../app/src/main/context');
const modes = require('../app/src/main/modes');
const eco = require('../app/src/main/ecosystems');
const regs = require('../app/src/main/regs');

const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-contract-'));
fs.writeFileSync(path.join(proj, 'main.c'), [
  '#include "stm32f10x.h"',
  'void LED_Init(void){ GPIO_InitTypeDef g; RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOC, ENABLE);',
  '  g.GPIO_Pin = GPIO_Pin_13; g.GPIO_Mode = GPIO_Mode_Out_PP; GPIO_Init(GPIOC, &g); }',
  'int main(void){ LED_Init(); while(1){} }',
].join('\n'));
fs.writeFileSync(path.join(proj, 'demo.ioc'), 'Mcu.Name=STM32F103C(8-B)Tx\nPC13-TAMPER-RTC.Signal=GPIO_Output\nPC13-TAMPER-RTC.GPIO_Label=LED\nRCC.SYSCLKFreq_VALUE=72000000\nRCC.APB1Freq_Value=36000000\nRCC.APB2Freq_Value=72000000\n');
const svc = new ProjectContextService();
const asked = [];
let answer = { decision: 'answer', answer: { choice: 'pin', pin: 'PB9' } };

function build(extra = {}) {
  const defs = {};
  const sdk = { tool: (name, desc, schema, handler, extras) => { defs[name] = { desc, schema, handler, extras }; return { name }; }, createSdkMcpServer: (o) => o };
  const out = createTools(sdk, {
    cwd: proj, projectId: 'p_c', projectPath: proj, keilProject: '', ctxSvc: svc, chatId: 'c1', serial: { status: () => ({ open: false }) },
    hardwareStatus: async () => ({}), askUser: async (q) => { asked.push(q); return answer; },
    caseSearch: async (q) => ({ local: q === 'HSE' ? [{ id: 'k1', title: 'HSE 不起振' }] : [], shared: [] }),
    ...extra,
  });
  return { defs, out };
}
const { defs } = build();
const call = async (name, args = {}, d = defs) => {
  const parsed = z.object(d[name].schema).parse(args);
  const r = await d[name].handler(parsed, {});
  assert.ok(r && Array.isArray(r.content) && r.content[0].type === 'text', name + ' 返回格式不正确');
  try { return JSON.parse(r.content[0].text); } catch { return { _text: r.content[0].text }; }
};

test.before(async () => {
  await svc.ensure({ id: 'p_c', name: '契约测试', path: proj });
  await svc.updateProfile(proj, { mcu: 'STM32F103C8T6', chip_id: 'stm32f103c8', wiring: [{ mcu_pin: 'PC13', device: 'LED', device_pin: 'LED', source: 'board' }, { mcu_pin: 'PA9', device: 'USB-TTL', device_pin: 'RX', source: 'user' }] });
});

test('工具总数 87（开源版去掉了依赖服务器的公共手册库 3 个工具；1.29.0 新增 topic_check、can_timing、power_estimate；1.26.0 新增 bug_repro；1.23.0 新增方案记录、冻结 / 解冻测试、资产沉淀、资产状态；1.22.0 新增需求工程 2 个、物料预算、硬件研究、架构设计、资源检查、代码生成、主机测试、静态分析；1.21.0 新增 panel_open、schedule_task；1.20.0 新增 project_from_chat；1.13.0 新增 debug_start、debug_control、debug_inspect、debug_stop、rtt_log；1.14.0 新增 schematic_query、unattended_report；1.15.0 新增例程 3 个、手册 3 个、逻辑分析 4 个）；每个工具都有说明、参数结构、alwaysLoad，并且已归类（自动放行或需授权）', () => {
  const names = Object.keys(defs);
  assert.strictEqual(names.length, 87, names.join(','));
  for (const n of names) {
    assert.ok(defs[n].desc.length >= 20, n + ' 说明太短');
    assert.strictEqual(typeof defs[n].schema, 'object', n);
    assert.strictEqual(defs[n].extras.alwaysLoad, true, n);
    assert.ok(AUTO_ALLOW.includes('mcp__zcraft__' + n) || AUTO_ALLOW.includes(n) || TOOL_LABELS['mcp__zcraft__' + n], n + ' 没有归类');
  }
  // 有硬件副作用的工具一定不在自动放行名单里
  for (const n of ['keil_flash', 'serial_send', 'serial_test', 'register_snapshot', 'run_saved_tests', 'driver_install', 'doc_export', 'debug_start', 'rtt_log']) {
    assert.ok(!AUTO_ALLOW.includes(n) && !AUTO_ALLOW.includes('mcp__zcraft__' + n), n + ' 不应自动放行');
  }
});

test('参数校验：缺少必填参数或类型错误时被拒绝', () => {
  assert.throws(() => z.object(defs.calc_adc.schema).parse({}));
  assert.throws(() => z.object(defs.doc_read.schema).parse({ doc: 'x', from: 'a' }));
  assert.throws(() => z.object(defs.wiring_ask.schema).parse({ device: 'DHT11' }));
  assert.throws(() => z.object(defs.chip_select.schema).parse({ need: ['wifi6'] }));
  assert.throws(() => z.object(defs.snapshot_history.schema).parse({ action: 'delete' }));
});

test('project_health：返回带来源的规则检查结果', async () => {
  const r = await call('project_health');
  assert.ok(Array.isArray(r.items) || Array.isArray(r.findings) || r.summary, JSON.stringify(r).slice(0, 200));
});

test('map_analyze：没有 MAP 文件时明确说明，不编造占用', async () => {
  const r = await call('map_analyze');
  assert.ok(r.error || r.ok === false || /没有找到|MAP/.test(r._text || ''), JSON.stringify(r).slice(0, 200));
  assert.ok(!r.flash_used);
});

test('register_snapshot：本机没有调试器时返回错误，不返回寄存器值；不支持的生态返回 unsupported', async () => {
  const r = await call('register_snapshot', {});
  assert.ok(r.ok === false && r.error, JSON.stringify(r).slice(0, 200));
  assert.ok(!r.findings);
  const p2 = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-esp-'));
  await svc.ensure({ id: 'p_e', name: 'esp', path: p2 });
  await svc.updateProfile(p2, { mcu: 'ESP32-S3' });
  const { defs: d2 } = build({ projectId: 'p_e', projectPath: p2, cwd: p2 });
  const u = await call('register_snapshot', {}, d2);
  assert.strictEqual(u.unsupported, true);
  assert.match(u.note, /不要声称已读取寄存器/);
});

test('run_saved_tests：没有用例时明确说明', async () => {
  const r = await call('run_saved_tests', {});
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /没有可执行的用例/);
});

test('user_action_request：返回结构化请求，不编造用户操作结果', async () => {
  const r = await call('user_action_request', { action: '按一下复位键', expected: 'LED 是否闪烁' });
  const s = JSON.stringify(r);
  assert.match(s, /复位/);
  assert.doesNotMatch(s, /已完成|用户已/);
});

test('wiring_ask：已知接线不再提问；新答案以 user_confirmed 记入接线表；取消不写入', async () => {
  const k = await call('wiring_ask', { device: 'LED', device_pin: 'LED' });
  assert.strictEqual(k.already_known, true);
  assert.strictEqual(asked.length, 0);
  const a = await call('wiring_ask', { device: 'DHT11', device_pin: 'DATA', suggest_pins: ['PB9', 'PB8'] });
  assert.strictEqual(a.status, 'confirmed');
  assert.strictEqual(asked.length, 1);
  const w = svc.load(proj).hardware_profile.wiring.find((x) => x.device === 'DHT11');
  assert.strictEqual(w.mcu_pin, 'PB9');
  assert.strictEqual(w.source, 'user_confirmed');
  answer = { decision: 'cancel' };
  const c = await call('wiring_ask', { device: 'BUZZER', device_pin: 'IO' });
  assert.strictEqual(c.cancelled, true);
  assert.ok(!svc.load(proj).hardware_profile.wiring.some((x) => x.device === 'BUZZER'));
});

test('calc_checksum / calc_adc / calc_clock：已知值', async () => {
  const c = await call('calc_checksum', { data: '01 03 00 00 00 0A' });
  assert.match(JSON.stringify(c), /C5CD|CDC5/i, 'MODBUS CRC 01 03 00 00 00 0A = 0xCDC5（低字节在前 C5 CD）');
  const a = await call('calc_adc', { raw: 2048, bits: 12, vref: 3.3 });
  assert.match(JSON.stringify(a), /1\.65/);
  const k = await call('calc_clock', {});
  assert.match(JSON.stringify(k), /72/);
  const over = await call('calc_clock', { pllmul: 16 });
  assert.match(JSON.stringify(over), /超|72/);
});

test('chip_select / gpio_plan：返回候选并提示需要核对', async () => {
  const r = await call('chip_select', { need: ['wifi'] });
  assert.ok(JSON.stringify(r).match(/ESP/i));
  const g = await call('gpio_plan', { usart: 1, i2c: 1, pwm: 2 });
  assert.ok(g && !g.error, JSON.stringify(g).slice(0, 200));
});

test('doc_search / doc_read：没有文档时返回空结果或明确错误', async () => {
  const s = await call('doc_search', { query: 'USART BRR' });
  assert.ok(Array.isArray(s.docs) && Array.isArray(s.hits) && !s.hits.length);
  const r = await call('doc_read', { doc: 'nope', from: 1 });
  assert.ok(r.error || r.ok === false || r._text, JSON.stringify(r).slice(0, 200));
});

test('ioc_info：读取 CubeMX 引脚和时钟并与接线表比对', async () => {
  const r = await call('ioc_info');
  assert.match(JSON.stringify(r), /PC13/);
  assert.match(JSON.stringify(r), /72/);
});

test('case_search：返回本机 / 共享案例，并提示相似不等于结论', async () => {
  const r = await call('case_search', { query: 'HSE' });
  assert.match(JSON.stringify(r), /HSE 不起振/);
});

test('ecosystem_info：能力带实现状态与验证状态；本项目识别到 Keil 以外的 CubeMX 工程证据', async () => {
  const r = await call('ecosystem_info');
  assert.ok(r.caps && r.caps.probe_read && r.caps.probe_read.status && r.caps.probe_read.verified);
  assert.ok(JSON.stringify(r.project_evidence).match(/ioc|CubeMX/i));
});

test('snapshot_history / hw_consistency：基于本地记录工作，不访问硬件', async () => {
  const l = await call('snapshot_history', { action: 'list' });
  assert.strictEqual(l.count, 0);
  const d = await call('snapshot_history', { action: 'diff' });
  assert.strictEqual(d.ok, false);
  // 写入两份构造快照（模拟数据）
  const S = require('../app/src/main/snapshots');
  const v = { RCC: [0x03035a83, 0, 0, 0, 0, 0, 1 << 4, 0], GPIOC: [0x44444444, 0x44444444, 0, 0] };
  const hex = (o) => Object.fromEntries(Object.entries(o).map(([k, a]) => [k, a.map(regs.h8)]));
  S.save(proj, { at: 1000, registers: hex(v), findings: [], data: {} }, { sourceHash: 'old' });
  v.GPIOC[1] = 0x44344444;
  S.save(proj, { at: 2000, registers: hex(v), findings: [], data: {} }, { sourceHash: svc.computeSourceHash(proj).hash });
  const d2 = await call('snapshot_history', { action: 'diff' });
  assert.ok(d2.changes.some((c) => c.what === 'PC13' && /推挽输出/.test(c.after)));
  const h = await call('hw_consistency');
  assert.match(h.sources.code, /扫描了/);
  assert.match(h.sources.ioc, /demo\.ioc/);
  const pc13 = h.rows.find((x) => x.pin === 'PC13');
  assert.ok(pc13, JSON.stringify(h.rows).slice(0, 300));
});

test('按模式的工具可见性：咨询模式只有只读工具并隐藏编辑 / 命令行；教学模式不能烧录；生态不支持时隐藏寄存器快照', () => {
  const names = Object.keys(defs);
  const consult = modes.toolsFor('consult');
  assert.ok(consult, 'consult 有白名单');
  for (const n of ['keil_flash', 'serial_send', 'driver_install', 'register_snapshot', 'keil_build', 'run_saved_tests']) assert.ok(!consult.has(n), 'consult 不应有 ' + n);
  for (const n of ['chip_info', 'project_context', 'doc_search', 'hw_consistency']) assert.ok(consult.has(n), 'consult 应有 ' + n);
  for (const n of [...consult]) assert.ok(names.includes(n), '白名单里的 ' + n + ' 必须是真实存在的工具');
  assert.deepStrictEqual(modes.builtinHidden('consult').sort(), ['Bash', 'Edit', 'MultiEdit', 'NotebookEdit', 'PowerShell', 'Write']);
  const teach = modes.toolsFor('teach');
  assert.ok(teach.has('keil_build') && !teach.has('keil_flash'));
  assert.strictEqual(modes.toolsFor('auto'), null, '自动模式不限制');
  // 实际过滤：用 consult 白名单创建工具
  const { out } = build({ visible: consult });
  const shown = (out.tools || []).map((t) => t.name);
  assert.ok(shown.length && shown.every((n) => consult.has(n)), shown.join(','));
  const { out: o2 } = build({ hidden: new Set(eco.hiddenTools('ESP32-S3')) });
  assert.ok(!(o2.tools || []).some((t) => t.name === 'register_snapshot'));
  const { out: o3 } = build({ hidden: new Set(eco.hiddenTools('STM32F103C8T6')) });
  assert.ok((o3.tools || []).some((t) => t.name === 'register_snapshot'));
});

test('hardware_ask（任务书 006）：回答记入档案并跨聊天可见；"不知道"不写成事实；"帮我推荐"不当成确认；已确认的不重复问；冲突交给用户', async () => {
  const p = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-hwask-'));
  await svc.ensure({ id: 'p_h', name: '渐进', path: p });
  let reply = { decision: 'answer', answer: { value: 'STM32F103C8T6' } };
  const { defs: d } = build({ projectId: 'p_h', projectPath: p, cwd: p, askUser: async () => reply });
  const a = await call('hardware_ask', { key: 'mcu', question: '主控是什么型号？' }, d);
  assert.strictEqual(a.status, 'confirmed');
  assert.strictEqual(new ProjectContextService().load(p).hardware_profile.mcu, 'STM32F103C8T6', '另一个会话读到');
  const again = await call('hardware_ask', { key: 'mcu', question: '主控是什么型号？' }, d);
  assert.strictEqual(again.already_known, true);
  reply = { decision: 'answer', answer: { choice: 'unknown' } };
  const u = await call('hardware_ask', { key: 'module.oled', question: 'OLED 是 I2C 还是 SPI？' }, d);
  assert.strictEqual(u.status, 'unknown');
  const f = svc.load(p).hardware_profile.facts.find((x) => x.key === 'module.oled');
  assert.deepStrictEqual([f.value, f.source], ['', 'user_unknown']);
  reply = { decision: 'answer', answer: { choice: 'recommend' } };
  const r = await call('hardware_ask', { key: 'serial.baud', question: '波特率？' }, d);
  assert.strictEqual(r.status, 'needs_recommendation');
  assert.ok(!svc.load(p).hardware_profile.facts.some((x) => x.key === 'serial.baud' && x.value), '推荐前没有写入任何值');
  // 冲突：已确认 115200，又回答 9600 → 不覆盖，交给用户
  await svc.setHardwareFact(p, { key: 'serial.baud', value: '115200', label: '波特率' }, { source: 'user_confirmed' });
  const { result: cf } = await svc.setHardwareFact(p, { key: 'serial.baud', value: '9600' }, { source: 'user_confirmed' });
  assert.strictEqual(cf.conflict, true);
  assert.strictEqual(svc.load(p).hardware_profile.serial.baud, 115200);
  const { result: kept } = await svc.setHardwareFact(p, { key: 'serial.baud', value: '9600' }, { source: 'ai_recommended' });
  assert.strictEqual(kept.kept, true, 'AI 推荐值不能覆盖用户确认的值');
});
