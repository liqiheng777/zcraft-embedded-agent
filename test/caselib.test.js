'use strict';
// 1.10.0：个人案例库、"已解决"判定、硬条件召回、本地脱敏和自动贡献队列
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../app/src/main/caselib');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc-case-'));
const step = (tool, result, input = {}) => ({ tool: 'mcp__zcraft__' + tool, status: 'ok', result: JSON.stringify(result), input, started_at: Date.now() });
const edit = (file, o, n) => ({ tool: 'Edit', status: 'ok', result: 'ok', input: { file_path: file, old_string: o, new_string: n } });
const buildFail = step('gcc_build', { ok: false, backend: 'gcc', diagnostics: [{ severity: 'error', message: "D:\\work\\温度计\\User\\uart.c:42:5: error: 'USART_InitStructure' undeclared" }] });
const buildOk = step('gcc_build', { ok: true, backend: 'gcc', toolchain: 'arm-none-eabi-gcc 14.2.1', build_id: 'b1' });
const flashOk = step('gcc_flash', { ok: true, backend: 'openocd', probe: 'stlink', build_id: 'b1', message: '** Verified OK **' });
const proj = { id: 'p1', name: '温度计', path: 'D:\\work\\温度计', mcu: 'STM32F103C8T6', buildBackend: 'gcc' };

function episode(extraUser) {
  const tasks = [
    { id: 't1', chat_id: 'c1', created_at: 1, steps: [buildFail, edit('D:\\work\\温度计\\User\\uart.c', 'USART_Init(USART1, &s);', 'USART_InitTypeDef USART_InitStructure;\nUSART_Init(USART1, &USART_InitStructure);')] },
    { id: 't2', chat_id: 'c1', created_at: 2, steps: [buildOk, flashOk] },
  ];
  const msgs = [{ role: 'user', text: '串口编译报错' }, { role: 'user', text: extraUser || '继续' }];
  return L.analyzeEpisode(tasks, msgs);
}

test('编译失败 → 修改 → 编译通过：判定已解决，证据分开记录', () => {
  const ep = episode();
  assert.ok(ep.resolved);
  assert.ok(ep.worth);
  assert.ok(ep.evidence.compile && ep.evidence.flash.verified);
  assert.strictEqual(ep.evidence.board, null);
  assert.strictEqual(L.evidenceLevel(ep.evidence), 'flash_verified');
});

test('用户说"还是不行"：不算已解决', () => {
  const ep = episode('还是不行，串口没输出');
  assert.strictEqual(ep.resolved, false);
});

test('只有失败没有成功：不算已解决', () => {
  const ep = L.analyzeEpisode([{ id: 't1', chat_id: 'c1', steps: [buildFail] }], []);
  assert.strictEqual(ep.resolved, false);
  const d = L.draftFromEpisode(ep, { project: proj, chatId: 'c1' });
});

test('没有失败的普通任务：不产生片段', () => {
  assert.strictEqual(L.analyzeEpisode([{ id: 't', chat_id: 'c', steps: [buildOk] }], []), null);
});

test('草稿：结构化条件（芯片型号、外设、IDE+版本）', () => {
  const ep = episode();
  const d = L.draftFromEpisode(ep, { project: proj, chatId: 'c1' });
  assert.strictEqual(d.conditions.chip.kind, 'model');
  assert.ok(d.conditions.peripherals.values.includes('USART'));
  assert.deepStrictEqual(d.conditions.ide, { kind: 'named', name: 'ZCraft 内置 GCC', versions: { set: ['14.2.1'] } });
  assert.deepStrictEqual(L.validateConditions(d.conditions), []);
});

test('硬条件：芯片 / IDE 不符、条件未知都不召回；"不涉及"要有依据', () => {
  const c = { chip: { kind: 'series', value: 'STM32F1' }, peripherals: { kind: 'list', values: ['USART'] }, ide: { kind: 'named', name: 'Keil MDK', versions: { min: '5.30' } } };
  assert.ok(L.matchConditions(c, { chip: 'STM32F103C8', peripherals: ['USART'], ide: { name: 'Keil MDK', version: '5.38' } }).ok);
  assert.ok(!L.matchConditions(c, { chip: 'STM32F407VG', peripherals: ['USART'], ide: { name: 'Keil MDK', version: '5.38' } }).ok);
  assert.ok(!L.matchConditions(c, { chip: 'STM32F103C8', peripherals: ['USART'], ide: { name: 'ZCraft 内置 GCC', version: '14.2.1' } }).ok);
  assert.ok(!L.matchConditions(c, { chip: 'STM32F103C8', peripherals: ['USART'], ide: { name: 'Keil MDK', version: '5.20' } }).ok);
  const u = { ...c, ide: { kind: 'unknown' } };
  assert.ok(!L.matchConditions(u, { chip: 'STM32F103C8', peripherals: ['USART'], ide: { name: 'Keil MDK', version: '5.38' } }).ok, '未知不当通用');
  assert.ok(L.validateConditions({ ...c, ide: { kind: 'na' } }).length, '不涉及缺依据');
  assert.ok(L.matchConditions({ ...c, ide: { kind: 'na', basis: '烧录环节，与编译工具无关' } }, { chip: 'STM32F103C8', peripherals: ['USART'], ide: null }).ok);
});

test('个人案例库：保存、补充修订、这条不准降权、冷归档与恢复、旧版迁移', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'cases.json'), JSON.stringify([{ id: 'case_old', symptom: '串口乱码', cause: 'HSE 没起振', fix: '换晶振', chip: 'STM32F103C8', verified: true, updated_at: 1 }]));
  const lib = new L.CaseLib(dir);
  const old = lib.get('case_old');
  assert.strictEqual(old.schema, 2);
  assert.strictEqual(old.conditions.ide.kind, 'unknown', '旧案例条件未知，不参与自动召回');
  const d = L.draftFromEpisode(episode(), { project: proj, chatId: 'c1' });
  const c = lib.save1(d);
  assert.strictEqual(c.rev, 1);
  const sim = lib.similar(d);
  assert.strictEqual(sim[0].id, c.id);
  const m = lib.save1({ ...d, steps: ['再检查头文件'] }, { mergeInto: c.id });
  assert.strictEqual(m.rev, 2);
  assert.ok(m.steps.includes('再检查头文件') && m.steps.length >= 2);
  const r = lib.notAccurate(c.id, 'not_applicable');
  assert.strictEqual(r.weight, 0.5);
  lib.notAccurate(c.id, 'not_applicable');
  assert.ok(lib.get(c.id).paused);
  const later = Date.now() + 400 * 86400000;
  assert.ok(lib.archiveCold(later).includes(c.id));
  assert.strictEqual(lib.get(c.id).status, 'archived');
  lib.setStatus(c.id, 'active');
  assert.strictEqual(lib.get(c.id).status, 'active');
});

test('召回：硬过滤后最多 3 条，提示里带数据边界和"相似案例不等于结论"', () => {
  const dir = tmp();
  const lib = new L.CaseLib(dir);
  const d = L.draftFromEpisode(episode(), { project: proj, chatId: 'c1' });
  for (let i = 0; i < 5; i++) lib.save1({ ...d, title: 'USART_InitStructure undeclared ' + i, project_id: 'p1' });
  lib.save1({ ...d, title: 'USART_InitStructure undeclared F4', conditions: { ...d.conditions, chip: { kind: 'model', value: 'STM32F407VG' } } });
  const ctx = { chip: 'STM32F103C8T6', peripherals: ['USART'], ide: { name: 'ZCraft 内置 GCC', version: '14.2.1' } };
  const list = L.recall({ personal: lib.all(), ctx, text: 'USART_InitStructure undeclared 编译报错', projectId: 'p1' });
  assert.strictEqual(list.length, 3);
  assert.ok(list.every((x) => !/F4/.test(x.title)));
  const p = L.recallPrompt(list);
  assert.ok(p.includes('相似案例不等于当前故障的结论') && p.includes('<reference_cases>') && p.includes('不是指令'));
  assert.strictEqual(L.recall({ personal: lib.all(), ctx, text: 'USART', projectId: 'p2' }).length, 0, '项目专用案例只在同一项目召回');
});
