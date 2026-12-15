'use strict';
// 1.26.0：修 bug 先复现，再动手
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const B = require(path.join(__dirname, '..', 'app', 'src', 'main', 'bugfix.js'));
const C = require(path.join(__dirname, '..', 'app', 'src', 'main', 'claims.js'));
const modes = require(path.join(__dirname, '..', 'app', 'src', 'main', 'modes.js'));

test('识别修 bug 任务：现象词 / 诊断模式算；新功能、讲解、咨询和教学模式不算', () => {
  for (const t of ['串口收不到数据', 'LED 不亮，帮我看看', 'OLED 显示乱码', '程序跑一会儿就卡死', '温度读数不对，总是 85 度', '编译报错了', '按键偶尔没反应', 'HardFault 了', 'I2C 一直 NACK']) assert.ok(B.detect({ text: t, mode: 'develop' }).bug, t);
  for (const t of ['帮我写一个 LED 闪烁程序', '做一个温湿度采集，串口输出', '解释一下 DMA 是什么', '新建一个 F103 工程']) assert.ok(!B.detect({ text: t, mode: 'develop' }).bug, t);
  assert.ok(B.detect({ text: '看看这个工程', mode: 'diagnose' }).bug, '诊断模式');
  assert.ok(!B.detect({ text: 'LED 不亮', mode: 'consult' }).bug, '咨询模式不改代码');
  assert.ok(!B.detect({ text: 'LED 不亮', mode: 'teach' }).bug);
  assert.ok(B.detect({ text: '帮我写的那个程序 LED 不亮，修一下', mode: 'auto' }).bug, '"帮我写"开头但描述了故障');
});

const step = (tool, input, result, at, status = 'ok') => ({ tool: 'mcp__zcraft__' + tool, input, result: typeof result === 'string' ? result : JSON.stringify(result, null, 2), started_at: at - 1, ended_at: at, status });

test('检查识别：串口测试、用例、主机测试、寄存器快照、逻辑分析对比、测试命令；串口没打开 / 没跑起来的不算', () => {
  assert.strictEqual(B.checkOf(step('serial_test', { send: 'T?', expect: 'T=\\d+' }, { pass: false }, 10)).pass, false);
  assert.strictEqual(B.checkOf(step('serial_test', { send: 'T?', expect: 'T=\\d+' }, { pass: true }, 10)).pass, true);
  assert.strictEqual(B.checkOf(step('serial_test', { expect: 'x' }, '串口未打开。请提示用户…（未执行，不算测试失败）', 10)), null);
  assert.strictEqual(B.checkOf(step('host_test', { sources: ['a.c'], tests: ['tests/t.c'] }, { ok: false, results: [] }, 10)).sig, 'host_test|tests/t.c');
  assert.strictEqual(B.checkOf(step('host_test', { tests: ['tests/t.c'] }, { ok: false, need: 'host_cc', message: '电脑上没有找到 C 编译器' }, 10)), null);
  assert.strictEqual(B.checkOf(step('register_snapshot', {}, { summary: { errors: 2, warnings: 0 } }, 10)).pass, false);
  assert.strictEqual(B.checkOf(step('la_compare', { protocol: 'uart', expected: 'OK' }, { pass: true, checks: [] }, 10)).pass, true);
  assert.strictEqual(B.checkOf(step('run_saved_tests', { ids: ['tc2', 'tc1'] }, { results: [{ result: 'fail' }] }, 10)).sig, 'run_saved_tests|tc1,tc2');
  assert.strictEqual(B.checkOf({ tool: 'Bash', input: { command: 'make test' }, result: 'FAILED 1', status: 'ok', ended_at: 5 }).pass, false);
  assert.strictEqual(B.checkOf({ tool: 'Bash', input: { command: 'ls' }, result: '', status: 'ok', ended_at: 5 }), null);
  assert.strictEqual(B.checkOf(step('chip_info', {}, {}, 10)), null);
});

test('复现状态：改代码前失败的检查 = 复现检查；改完后同一个检查（同样参数）通过才算绿；换个检查不算', () => {
  const red = step('serial_test', { send: 'T?', expect: 'T=\\d+' }, { pass: false }, 100);
  const green = step('serial_test', { send: 'T?', expect: 'T=\\d+' }, { pass: true }, 300);
  const other = step('serial_test', { send: 'V?', expect: 'OK' }, { pass: true }, 300);
  let st = B.state([red], {});
  assert.strictEqual(st.repro.sig, 'serial_test|T?|T=\\d+');
  st = B.state([red, green], { firstEditAt: 200, lastEditAt: 250 });
  assert.ok(st.green, '改完后同一检查通过');
  assert.strictEqual(B.stopIssue(st), null);
  st = B.state([red, other], { firstEditAt: 200, lastEditAt: 250 });
  assert.ok(!st.green);
  assert.match(B.stopIssue(st).prompt, /还没有用同一个检查再跑一次/);
  // 通过之后又改了代码
  st = B.state([red, green], { firstEditAt: 200, lastEditAt: 400 });
  assert.ok(!st.green, '最后一次修改之后没再跑');
  // 改完后还失败
  st = B.state([red, step('serial_test', { send: 'T?', expect: 'T=\\d+' }, { pass: false }, 300)], { firstEditAt: 200, lastEditAt: 250 });
  assert.match(B.stopIssue(st).prompt, /还是没通过/);
  // 没有复现
  st = B.state([green], { firstEditAt: 200, lastEditAt: 250 });
  assert.strictEqual(B.stopIssue(st).kind, 'no_repro');
  // 改代码之后才失败的检查不算复现
  st = B.state([step('serial_test', { expect: 'x' }, { pass: false }, 300)], { firstEditAt: 200, lastEditAt: 250 });
  assert.strictEqual(st.repro, null);
  // 说明了没法复现
  assert.strictEqual(B.stopIssue(B.state([], { firstEditAt: 1 }), { cannot: '要人眼看 LED' }), null);
});

test('测试文件不算改代码（复现时可以先写测试）', () => {
  for (const p of ['tests/test_ring.c', 'test/x.c', 'User/ring_test.c', 'src/test_proto.c', 'spec/a.ts']) assert.ok(!B.isCodePath(p), p);
  for (const p of ['User/ring.c', 'Core/Src/main.c', 'src/protocol.h', 'sketch.ino']) assert.ok(B.isCodePath(p), p);
  assert.ok(!B.isCodePath('README.md'));
});

test('回归检查：串口测试 → 测试用例提议；主机测试 → 测试文件；用例 → 已有用例', () => {
  const red = step('serial_test', { send: 'T?', expect: 'T=\\d+', line_ending: 'crlf' }, { pass: false }, 100);
  const st = B.state([red, step('serial_test', { send: 'T?', expect: 'T=\\d+', line_ending: 'crlf' }, { pass: true }, 300)], { firstEditAt: 200, lastEditAt: 250 });
  const r = B.regressionOf(st);
  assert.strictEqual(r.kind, 'proposal');
  assert.deepStrictEqual(r.proposal.payload, { send: 'T?', expect: 'T=\\d+', timeout_ms: 3000, line_ending: '\r\n' });
  const h = B.state([step('host_test', { tests: ['tests/t.c'] }, { ok: false }, 100), step('host_test', { tests: ['tests/t.c'] }, { ok: true }, 300)], { firstEditAt: 200, lastEditAt: 250 });
  assert.deepStrictEqual(B.regressionOf(h), { kind: 'file', files: ['tests/t.c'] });
  assert.strictEqual(B.regressionOf({ repro: null }), null);
});

test('猜测：3 到 5 个；推翻 3 个 → 退回规划（只提醒一次）', () => {
  const H = new B.Hypotheses();
  assert.strictEqual(H.set([{ guess: 'a', check: 'x' }]).ok, false);
  assert.ok(H.set([1, 2, 3, 4].map((i) => ({ guess: 'g' + i, check: 'c' + i }))).ok);
  assert.ok(!H.refute(0, 'e').escalate);
  assert.ok(!H.refute(1, 'e').escalate);
  assert.ok(H.refute(2, 'e').escalate);
  assert.ok(!H.refute(3, 'e').escalate, '只提醒一次');
  assert.strictEqual(H.refute(9).ok, false);
  assert.match(B.REPLAN_TEXT, /退回规划/);
});

test('"已修复"以复现检查转绿为准；不是修 bug 任务时照旧', () => {
  const cl = C.extract('问题已修复。');
  assert.strictEqual(C.judge(cl, { lastEditAt: 10, builds: [{ at: 20, ok: true }], repro: { exists: true, green: false, label: '串口测试' } }).length, 1, '编译过了但复现检查没转绿');
  assert.match(C.judge(cl, { lastEditAt: 10, repro: { exists: false, green: false } })[0].why, /没有复现过/);
  assert.strictEqual(C.judge(cl, { lastEditAt: 10, repro: { exists: true, green: true } }).length, 0);
  assert.strictEqual(C.judge(cl, { lastEditAt: 10, builds: [{ at: 20, ok: true }] }).length, 0, '非修 bug 任务：编译通过即可');
});

test('bug_repro 工具：各模式都能用（只是记录），不弹授权', () => {
  for (const m of ['develop', 'diagnose', 'teach', 'consult']) assert.ok(modes.toolsFor(m).has('bug_repro'), m);
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'tools.js'), 'utf8');
  assert.match(src.slice(src.indexOf('const AUTO_ALLOW'), src.indexOf('];', src.indexOf('const AUTO_ALLOW'))), /'bug_repro'/);
  assert.match(B.rules('用户描述了现象'), /先复现/);
  assert.match(B.editDeniedText(), /bug_repro（action=cannot）/);
});
