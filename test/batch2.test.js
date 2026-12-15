// 第 2 批单元测试：工程检查点、任务记录、工作模式
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CheckpointService } = require('../app/src/main/checkpoint');
const { TaskStore } = require('../app/src/main/tasks');
const modes = require('../app/src/main/modes');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc-b2-'));
const w = (dir, rel, s) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), s); };

test('检查点：发现编辑、命令行式修改、新建、删除；排除编译输出', () => {
  const proj = tmp();
  const cps = new CheckpointService(tmp());
  w(proj, 'User/main.c', 'int main(){}\n');
  w(proj, 'User/led.c', 'void led(){}\n');
  w(proj, 'Objects/app.axf', 'binary');
  w(proj, 'proj.uvguix.stu', 'gui');
  const before = cps.create('p1', proj, { kind: 'before' });
  assert.ok(before.files['User/main.c']);
  assert.ok(!before.files['Objects/app.axf'], '编译输出不进检查点');
  assert.ok(!before.files['proj.uvguix.stu'], 'Keil 界面布局文件不进检查点');
  // 模拟"命令行"修改：直接改文件、删文件、新建文件
  w(proj, 'User/main.c', 'int main(){ while(1); }\n');
  fs.unlinkSync(path.join(proj, 'User/led.c'));
  w(proj, 'Hardware/oled.c', 'void oled(){}\n');
  w(proj, 'Objects/app.axf', 'binary2');
  const after = cps.create('p1', proj, { kind: 'after', pairOf: before.id });
  const d = cps.diff(before, after);
  assert.deepStrictEqual(d, { created: ['Hardware/oled.c'], modified: ['User/main.c'], deleted: ['User/led.c'] });
});

test('检查点恢复：展示差异；后续被修改的文件默认不覆盖；恢复前自动保存，可再撤回', () => {
  const proj = tmp();
  const cps = new CheckpointService(tmp());
  w(proj, 'a.c', 'A0'); w(proj, 'b.c', 'B0'); w(proj, 'del.c', 'D0');
  const before = cps.create('p', proj, { kind: 'before' });
  w(proj, 'a.c', 'A1'); w(proj, 'b.c', 'B1'); fs.unlinkSync(path.join(proj, 'del.c')); w(proj, 'new.c', 'N1');
  const after = cps.create('p', proj, { kind: 'after' });
  // 用户之后自己又改了 b.c
  w(proj, 'b.c', 'B2-student');
  const diff = cps.fileDiff('p', before.id, 'a.c');
  assert.strictEqual(diff.before, 'A0');
  assert.strictEqual(diff.after, 'A1');
  const plan = cps.planRestore('p', before.id, after.id);
  const st = Object.fromEntries(plan.map((p) => [p.rel, p.state]));
  assert.deepStrictEqual(st, { 'a.c': 'ok', 'b.c': 'conflict', 'del.c': 'ok', 'new.c': 'ok' });
  const r = cps.restore('p', before.id, after.id, plan.map((p) => p.rel), []);
  assert.deepStrictEqual(r.restored.sort(), ['a.c', 'del.c', 'new.c']);
  assert.strictEqual(r.skipped[0].rel, 'b.c');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.c'), 'utf8'), 'A0');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'del.c'), 'utf8'), 'D0');
  assert.ok(!fs.existsSync(path.join(proj, 'new.c')));
  assert.strictEqual(fs.readFileSync(path.join(proj, 'b.c'), 'utf8'), 'B2-student', '用户后来的修改没有被覆盖');
  // 明确勾选覆盖
  cps.restore('p', before.id, after.id, ['b.c'], ['b.c']);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'b.c'), 'utf8'), 'B0');
  // 恢复前的自动保存里有用户版本，可以再撤回
  const safety = cps.get('p', r.safetyCheckpoint);
  assert.ok(safety.files['b.c']);
  assert.strictEqual(cps.readObject('p', safety.files['new.c'].sha).toString(), 'N1');
});

test('检查点：路径不能逃出项目目录；超过 5MB 的文件明确列为未包含', () => {
  const proj = tmp();
  const cps = new CheckpointService(tmp());
  w(proj, 'a.c', 'x');
  fs.writeFileSync(path.join(proj, 'big.bin2'), Buffer.alloc(5 * 1024 * 1024 + 10));
  const cp = cps.create('p', proj);
  assert.ok(cp.skipped.some((s) => s.rel === 'big.bin2'));
  assert.throws(() => cps.fileDiff('p', cp.id, '../etc/passwd'), /不在项目目录内/);
});

test('检查点：相同内容只存一份；超过保留数量后清理', () => {
  const proj = tmp();
  const root = tmp();
  const cps = new CheckpointService(root);
  w(proj, 'a.c', 'same');
  for (let i = 0; i < 85; i++) cps.create('p', proj);
  assert.strictEqual(cps.list('p').length, 80);
  assert.strictEqual(fs.readdirSync(path.join(root, 'p', 'objects')).length, 1);
});

test('任务：步骤只由真实事件推进；计划单独保存；中断后标记 interrupted', () => {
  const dir = tmp();
  const ts = new TaskStore(dir);
  const t = ts.create({ chatId: 'c1', projectId: 'p1', turnId: 't1', title: '点亮 LED' });
  ts.stepStart(t.id, { toolUseId: 'u1', name: 'TodoWrite', input: { todos: [{ content: '写代码', status: 'completed' }] } });
  ts.stepStart(t.id, { toolUseId: 'u2', name: 'mcp__zcraft__keil_flash', input: {} });
  let g = ts.get(t.id);
  assert.strictEqual(g.plan.source, 'ai_plan', 'AI 计划单独保存');
  assert.strictEqual(g.steps[1].status, 'running', '烧录步骤还没有结果，不算完成');
  assert.strictEqual(g.steps[1].side_effect, 'hardware');
  // 模拟程序被关闭
  const ts2 = new TaskStore(dir);
  assert.strictEqual(ts2.markInterrupted(), 1);
  g = ts2.get(t.id);
  assert.strictEqual(g.status, 'interrupted');
  assert.strictEqual(g.steps[1].status, 'unknown');
  const p = ts2.resumePrompt(g);
  assert.match(p, /下载程序到芯片.*结果未知.*有副作用：操作了硬件/);
  assert.match(p, /不要自动重复执行/);
});

test('任务：权限等待、拒绝、人工操作等待、待复检', () => {
  const ts = new TaskStore(tmp());
  const t = ts.create({ chatId: 'c', turnId: 't', title: 'x' });
  ts.stepStart(t.id, { toolUseId: 'u1', name: 'Edit', input: { file_path: 'a.c' } });
  ts.waitingPermission(t.id, { tool: 'Edit', label: '修改文件' });
  assert.strictEqual(ts.get(t.id).status, 'waiting_user');
  ts.permissionAnswered(t.id, { tool: 'Edit', decision: 'deny' });
  let g = ts.get(t.id);
  assert.strictEqual(g.status, 'running');
  assert.strictEqual(g.steps[0].status, 'denied');
  ts.stepResult(t.id, { toolUseId: 'u1', ok: false, result: 'denied' });
  assert.strictEqual(ts.get(t.id).steps[0].status, 'denied', '拒绝不会被工具结果覆盖');
  ts.stepStart(t.id, { toolUseId: 'u2', name: 'mcp__zcraft__user_action_request', input: { action: '按下复位键', expected: 'LED 闪烁' } });
  ts.stepResult(t.id, { toolUseId: 'u2', ok: true, result: 'ok' });
  ts.finish(t.id, { status: 'done', changes: { created: [], modified: ['a.c'], deleted: [] } });
  g = ts.get(t.id);
  assert.strictEqual(g.status, 'waiting_user', '请用户动手后，任务停在等待人工操作');
  assert.strictEqual(g.waiting.action, '按下复位键');
  assert.strictEqual(g.verification, 'needs_recheck', '改了代码但没有通过的串口测试 → 待复检');
});

test('任务：串口测试真实通过才算已测试；停止 = cancelled', () => {
  const ts = new TaskStore(tmp());
  const t = ts.create({ chatId: 'c', turnId: 't', title: 'x' });
  ts.stepStart(t.id, { toolUseId: 'u', name: 'mcp__zcraft__serial_test', input: {} });
  ts.stepResult(t.id, { toolUseId: 'u', ok: true, result: '{\n  "pass": true,\n  "matched": "OK"\n}' });
  ts.finish(t.id, { status: 'done', changes: { created: [], modified: ['a.c'], deleted: [] } });
  assert.strictEqual(ts.get(t.id).verification, 'tested');
  const t2 = ts.create({ chatId: 'c', turnId: 't2', title: 'y' });
  ts.stepStart(t2.id, { toolUseId: 'v', name: 'Bash', input: {} });
  ts.finish(t2.id, { status: 'cancelled' });
  assert.strictEqual(ts.get(t2.id).status, 'cancelled');
  assert.strictEqual(ts.get(t2.id).steps[0].status, 'cancelled');
  assert.strictEqual(ts.list({ chatId: 'c' }).length, 2);
});

test('模式：咨询模式拒绝改文件 / 命令 / 硬件；其他模式不放宽授权', () => {
  for (const tname of ['Edit', 'Write', 'PowerShell', 'Bash', 'mcp__zcraft__keil_flash', 'mcp__zcraft__serial_send', 'mcp__zcraft__driver_install']) {
    assert.ok(modes.modeDenies('consult', tname), tname);
  }
  assert.strictEqual(modes.modeDenies('consult', 'Read'), null);
  assert.strictEqual(modes.modeDenies('consult', 'mcp__zcraft__chip_info'), null);
  for (const m of ['auto', 'develop', 'diagnose', 'teach']) assert.strictEqual(modes.modeDenies(m, 'Edit'), null, '其他模式走正常授权流程');
  assert.strictEqual(modes.normalize('hack'), 'auto');
  assert.deepStrictEqual(Object.keys(modes.MODES), ['auto', 'consult', 'develop', 'diagnose', 'teach']);
});

test('检查点：CLAUDE.md 中 ZCraft 自动生成的区块变化不算改动，用户自己写的部分变化算', () => {
  const proj = tmp();
  const cps = new CheckpointService(tmp());
  const md = (mine, gen) => `# 我的笔记\n${mine}\n<!-- ZCRAFT:BEGIN 自动生成 -->\n${gen}\n<!-- ZCRAFT:END -->\n`;
  w(proj, 'CLAUDE.md', md('A', 'rev1'));
  const a = cps.create('p', proj);
  w(proj, 'CLAUDE.md', md('A', 'rev2-longer'));
  const b = cps.create('p', proj);
  assert.deepStrictEqual(cps.diff(a, b).modified, []);
  w(proj, 'CLAUDE.md', md('B', 'rev2-longer'));
  const c = cps.create('p', proj);
  assert.deepStrictEqual(cps.diff(b, c).modified, ['CLAUDE.md']);
});
