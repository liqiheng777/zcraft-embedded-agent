'use strict';
// 1.19.0：目标优先（自主换方法）、任务分级、临时故障判断、任务阶段
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const M = (n) => require(path.join(__dirname, '..', 'app', 'src', 'main', n));
const A = M('autonomy');
const T = M('tier');

test('autonomy：识别"把事情丢给用户手动做"的说法', () => {
  assert.ok(A.isHandoff('读不到文件，你可以手动创建这个文件后再试。').length);
  assert.ok(A.isHandoff('请在你的终端里运行 pip install pyserial').length);
  assert.ok(A.isHandoff('建议你自行把驱动复制到工程里').length);
  assert.strictEqual(A.isHandoff('已经创建好文件并编译通过。').length, 0);
});

test('autonomy：区分真失败和被拦截 / 被拒绝', () => {
  assert.strictEqual(A.classifyResult({ tool: 'Read', isError: true, text: 'File does not exist.' }), 'failure');
  assert.strictEqual(A.classifyResult({ tool: 'Bash', isError: true, text: '用户拒绝了这个操作。请询问原因或换一种方案' }), 'blocked');
  assert.strictEqual(A.classifyResult({ tool: 'Write', isError: true, text: '这个对话还没有确认工作目录。' }), 'blocked');
  assert.strictEqual(A.classifyResult({ tool: 'mcp__zcraft__gcc_build', isError: false, text: '{"ok": false, "summary": "error: x"}' }), 'failure');
  assert.strictEqual(A.classifyResult({ tool: 'Read', isError: false, text: 'int main(){}' }), null);
});

test('autonomy：有真失败 + 交给用户 → 要求先换方法；每轮只一次', () => {
  const t = new A.Tracker();
  t.record({ tool: 'Write', isError: true, text: 'EACCES: permission denied' });
  const info = t.shouldNudge('写不进去，你可以手动把下面的代码复制到 main.c。');
  assert.ok(info && info.failures.length === 1);
  const p = A.nudgePrompt(info);
  assert.match(p, /先自己换一种方法/);
  assert.match(p, /不要绕过用户拒绝的操作/);
  t.nudged++;
  assert.strictEqual(t.shouldNudge('你可以手动处理。'), null, '同一轮第二次不再拦截');
});

test('autonomy：没有失败、只有拦截、物理操作、自动修复已叫停 → 不拦截', () => {
  const ok = new A.Tracker();
  assert.strictEqual(ok.shouldNudge('你可以手动改一下引脚。'), null, '没有失败');
  const bl = new A.Tracker();
  bl.record({ tool: 'Bash', isError: true, text: '用户拒绝了这个操作。' });
  assert.strictEqual(bl.shouldNudge('你可以手动执行这个命令。'), null, '用户拒绝的不推动绕过');
  const ph = new A.Tracker();
  ph.record({ tool: 'mcp__zcraft__arduino_upload', isError: true, text: 'Failed to connect to ESP32' });
  assert.strictEqual(ph.shouldNudge('连接失败。请你自己按住 BOOT 键再重新上电。'), null, '需要用户动手');
  const sp = new A.Tracker();
  sp.record({ tool: 'mcp__zcraft__gcc_build', isError: true, text: 'error' });
  assert.strictEqual(sp.shouldNudge('你可以手动检查一下。', { stopped: true }), null, '程序已叫停自动修复');
});

test('autonomy：统计字段', () => {
  const t = new A.Tracker();
  t.record({ tool: 'Read', isError: true, text: 'no such file' });
  t.record({ tool: 'Write', isError: false, text: 'ok' });
  const s = t.stats();
  assert.strictEqual(s.tool_failures, 1);
  assert.strictEqual(s.recovered_after_failure, 1);
});

test('tier：简单 / 一般 / 复杂', () => {
  assert.strictEqual(T.classify({ text: '什么是看门狗？' }).tier, 'fast');
  assert.strictEqual(T.classify({ text: '波特率改成 9600' }).tier, 'fast');
  assert.strictEqual(T.classify({ text: '帮我写一个 STM32 的 LED 闪烁程序，PC13 每 500ms 翻转一次' }).tier, 'standard');
  assert.strictEqual(T.classify({ text: '从零开始做一个完整的温湿度项目' }).tier, 'complex');
  assert.strictEqual(T.classify({ text: '需求：\n1. OLED 显示温度\n2. 串口上报\n3. 按键切换页面\n4. 超温蜂鸣器报警' }).tier, 'complex');
  assert.strictEqual(T.classify({ text: '为什么 HAL_Delay 在中断里会卡死？' }).tier, 'fast');
  assert.strictEqual(T.classify({ text: '帮我写一个 ESP32 MQTT 上报温度的程序' }).tier, 'complex');
});

test('tier：每档的流程说明', () => {
  assert.match(T.rules('fast'), /不列计划/);
  assert.match(T.rules('standard'), /一次回复里把要问的项全部列出/);
  assert.match(T.rules('complex'), /验收条件/);
  assert.strictEqual(T.rules('x'), T.rules('standard'));
});

test('engine：临时故障判断（只对网络 / 超时 / 无响应自动重试）', () => {
  const { isTransient } = M('retry');
  for (const s of ['stall', 'read ECONNRESET', 'socket hang up', 'API Error: 529 overloaded', 'Request timed out', 'fetch failed', '503 Service Unavailable']) assert.ok(isTransient(s), s);
  for (const s of ['', '401 authentication failed', '402 insufficient balance', 'max turns reached', 'shell_tool_missing', '对话不存在']) assert.ok(!isTransient(s), s);
});

test('tasks：阶段与结局（部分完成不显示成已完成）', () => {
  const { TaskStore } = M('tasks');
  const ts = new TaskStore(fs.mkdtempSync(path.join(os.tmpdir(), 'zc1190-')));
  const t = ts.create({ chatId: 'c', turnId: 't', title: 'x' });
  assert.strictEqual(t.phase, 'running');
  ts.phase(t.id, 'verifying', '交付前自检');
  ts.phase(t.id, 'repairing', '第 1 次修复');
  ts.update(t.id, (x) => { x.quality = { errors_final: 1 }; });
  const f = ts.finish(t.id, { status: 'done' });
  assert.strictEqual(f.outcome, 'partial');
  assert.deepStrictEqual(f.events.map((e) => e.phase), ['running', 'verifying', 'repairing', 'partial']);
  const t2 = ts.create({ chatId: 'c', turnId: 't2', title: 'y' });
  assert.strictEqual(ts.finish(t2.id, { status: 'cancelled' }).outcome, 'cancelled');
  const t3 = ts.create({ chatId: 'c', turnId: 't3', title: 'z' });
  assert.strictEqual(ts.finish(t3.id, { status: 'done' }).outcome, 'completed');
});
