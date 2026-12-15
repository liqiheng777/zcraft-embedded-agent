/**
 * 研发总指令 V2.1 第 3.3 / 3.4 / 3.6 节：多聊天协作与一致性（服务层，不依赖 Electron）
 * 运行：node --test test/collab.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ProjectContextService, ConflictError } = require('../app/src/main/context');
const { LockManager, locksFor } = require('../app/src/main/locks');

function tmpProject(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-collab-'));
  fs.mkdirSync(path.join(dir, 'User'));
  fs.writeFileSync(path.join(dir, 'User', 'main.c'), 'int main(void){ while(1){} }\n');
  return { id: 'p_' + name, name, path: dir };
}

test('3.3 两个对话基于同一旧版本修改不同字段：自动合并，不覆盖对方', async () => {
  const p = tmpProject('merge');
  const s = new ProjectContextService();
  await s.ensure(p);
  await s.updateProfile(p.path, { mcu: 'STM32F103C8T6', board: '最小系统板', wiring: [] });
  const base = s.load(p.path).context_revision.rev;
  // 对话 A（基于 base）改接线
  await s.updateProfile(p.path, { mcu: 'STM32F103C8T6', board: '最小系统板', wiring: [{ mcu_pin: 'PB6', device: 'OLED', device_pin: 'SCL' }] }, { baseRev: base });
  // 对话 B（同样基于 base，打开时还没有接线）只改开发板，表单里带着旧的空接线
  await s.updateProfile(p.path, { mcu: 'STM32F103C8T6', board: '正点原子精英板', wiring: [] }, { baseRev: base });
  const hp = s.load(p.path).hardware_profile;
  assert.strictEqual(hp.board, '正点原子精英板');
  assert.strictEqual(hp.wiring.length, 1, 'B 没改接线，不能用旧的空接线覆盖 A 的修改');
  assert.strictEqual(hp.wiring[0].mcu_pin, 'PB6');
});

test('3.3 同一字段冲突：拒绝保存，返回旧值、当前值和修改来源，原数据不被破坏', async () => {
  const p = tmpProject('conflict');
  const s = new ProjectContextService();
  await s.ensure(p);
  await s.updateProfile(p.path, { mcu: 'STM32F103C8T6', wiring: [{ mcu_pin: 'PA1', device: 'DHT11', device_pin: 'DATA' }] });
  const base = s.load(p.path).context_revision.rev;
  await s.updateProfile(p.path, { wiring: [{ mcu_pin: 'PB0', device: 'DHT11', device_pin: 'DATA' }] }, { baseRev: base });
  const before = fs.readFileSync(s.file(p.path), 'utf8');
  await assert.rejects(
    s.updateProfile(p.path, { wiring: [{ mcu_pin: 'PA8', device: 'DHT11', device_pin: 'DATA' }] }, { baseRev: base }),
    (e) => {
      assert.ok(e instanceof ConflictError);
      const f = e.detail.fields.find((x) => x.field === 'hardware_profile.wiring');
      assert.ok(f, '冲突字段是接线表');
      assert.strictEqual(f.base[0].mcu_pin, 'PA1');      // 打开时的值
      assert.strictEqual(f.current[0].mcu_pin, 'PB0');   // 现在的值
      assert.ok(f.by.length >= 1 && f.by[0].reason);     // 谁改的
      return true;
    });
  assert.strictEqual(fs.readFileSync(s.file(p.path), 'utf8'), before, '冲突时文件不变');
});

test('3.3 变更日志记录改动字段；历史版本可读取', async () => {
  const p = tmpProject('log');
  const s = new ProjectContextService();
  await s.ensure(p);
  await s.addRequirement(p.path, { title: '刷新率', content: 'OLED 10Hz', status: 'confirmed' });
  await s.updateProfile(p.path, { mcu: 'STM32F103C8T6' });
  const ctx = s.load(p.path);
  const last = ctx.changelog[ctx.changelog.length - 1];
  assert.deepStrictEqual(last.fields, ['hardware_profile.mcu']);
  assert.ok(ctx.changelog.some((e) => (e.fields || []).some((f) => f.startsWith('requirements#'))));
  assert.strictEqual(s.loadRev(p.path, last.rev - 1).hardware_profile.mcu, '');
  assert.strictEqual(ctx.schema_version, 3);
});

test('3.3 并发写入：同一进程内 20 个并发修改全部生效、版本连续', async () => {
  const p = tmpProject('concurrent');
  const s1 = new ProjectContextService();
  const s2 = new ProjectContextService(); // 两个服务实例模拟两个窗口，靠文件锁协调
  await s1.ensure(p);
  const r0 = s1.load(p.path).context_revision.rev;
  await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? s1 : s2).addRequirement(p.path, { title: '需求' + i, content: 'x', status: 'confirmed' })));
  const ctx = s1.load(p.path);
  assert.strictEqual(ctx.requirements.length, 20);
  assert.strictEqual(ctx.context_revision.rev, r0 + 20);
  assert.ok(!fs.existsSync(path.join(p.path, '.zcraft', 'context.lock')), '锁已释放');
});

test('3.3 崩溃恢复：残留的锁文件过期后自动清除；context.json 损坏时从历史版本恢复', async () => {
  const p = tmpProject('crash');
  const s = new ProjectContextService();
  await s.ensure(p);
  await s.updateProfile(p.path, { mcu: 'STM32F103C8T6' });
  // 残留锁（模拟进程崩溃，35 秒前）
  const lock = path.join(p.path, '.zcraft', 'context.lock');
  fs.writeFileSync(lock, JSON.stringify({ owner: 'dead', at: 0 }));
  const old = new Date(Date.now() - 35000);
  fs.utimesSync(lock, old, old);
  await s.updateProfile(p.path, { board: 'Blue Pill' });
  assert.strictEqual(s.load(p.path).hardware_profile.board, 'Blue Pill');
  // 文件写坏
  fs.writeFileSync(s.file(p.path), '{ 写到一半');
  assert.throws(() => s.load(p.path), /损坏/);
  await s.updateProfile(p.path, { power: 'USB 5V' });
  const ctx = s.load(p.path);
  assert.strictEqual(ctx.hardware_profile.mcu, 'STM32F103C8T6');
  assert.strictEqual(ctx.hardware_profile.power, 'USB 5V');
  assert.ok(ctx.changelog.some((e) => e.source === 'recovery'));
  assert.ok(fs.readdirSync(path.join(p.path, '.zcraft')).some((f) => f.startsWith('context.json.corrupt-')), '损坏文件另存');
});

test('3.4 代码恢复后：测试结果和诊断证据标记过期、用例待复检，正式需求不变', async () => {
  const p = tmpProject('stale');
  const s = new ProjectContextService();
  await s.ensure(p);
  await s.addRequirement(p.path, { title: 'LED', content: '1Hz 闪烁', status: 'confirmed' });
  await s.recordTurnChanges(p.path, { turn_id: 't1', changes: { created: [], modified: ['User/main.c'], deleted: [] } });
  const { ctx: c1 } = await s.update(p.path, (c) => { c.tests.cases.push({ id: 'tc1', title: 'LED 闪烁', kind: 'manual' }); });
  assert.ok(c1);
  await s.recordTestRun(p.path, { case_id: 'tc1', title: 'LED 闪烁', result: 'pass', environment: 'simulated' });
  await s.recordDiagnostic(p.path, { title: '串口乱码', evidence: [{ type: 'serial_log', summary: '乱码' }] });
  // 撤销：代码变了
  fs.writeFileSync(path.join(p.path, 'User', 'main.c'), 'int main(void){ return 0; }\n// 旧版本\n');
  const st = await s.markStale(p.path, '撤销到旧代码');
  assert.deepStrictEqual([st.runs, st.evidence, st.cases], [1, 1, 1]);
  const ctx = s.load(p.path);
  assert.ok(ctx.tests.runs[0].stale && ctx.tests.cases[0].needs_retest);
  assert.strictEqual(ctx.requirements[0].content, '1Hz 闪烁');
  assert.strictEqual(ctx.requirements[0].status, 'confirmed');
});

test('3.6 项目隔离：A 项目的要求不会出现在 B 项目的状态块', async () => {
  const a = tmpProject('A'), b = tmpProject('B');
  const s = new ProjectContextService();
  await s.ensure(a); await s.ensure(b);
  await s.addRequirement(a.path, { title: 'A 专属', content: 'A 项目要求 XYZ', status: 'confirmed' });
  assert.doesNotMatch(s.promptSummary(s.load(b.path)), /XYZ/);
  assert.match(s.promptSummary(s.load(a.path)), /XYZ/);
});

test('3.3 资源锁：同项目写入排队、不同项目并行、硬件全局互斥、停止时取消等待、对话结束全部释放', async () => {
  const L = new LockManager();
  assert.deepStrictEqual(locksFor('Write', 'p1'), ['write:p1']);
  assert.deepStrictEqual(locksFor('mcp__zcraft__keil_flash', 'p1'), ['write:p1', 'hw']);
  assert.deepStrictEqual(locksFor('Read', 'p1'), []);
  assert.deepStrictEqual(locksFor('mcp__zcraft__serial_log', 'p1'), []);
  await L.acquire('write:p1', 'chatA', { label: 'A' });
  assert.deepStrictEqual(await L.acquire('write:p2', 'chatC', { label: 'C' }), { waited: false }); // 不同项目不互相等待
  let gotB = false;
  const waitB = L.acquire('write:p1', 'chatB', { label: 'B' }).then((r) => { gotB = r; });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(gotB, false, 'B 在排队');
  assert.strictEqual(L.status().find((x) => x.key === 'write:p1').waiting[0].owner, 'chatB');
  L.releaseOwner('chatA');
  await waitB;
  assert.strictEqual(gotB.waited, true);
  assert.strictEqual(gotB.holderBefore.label, 'A');
  assert.strictEqual(L.holder('write:p1').owner, 'chatB');
  // 停止等待
  const ac = new AbortController();
  const w = L.acquire('write:p1', 'chatD', { signal: ac.signal });
  ac.abort();
  await assert.rejects(w, (e) => e.code === 'aborted');
  assert.strictEqual(L.status().find((x) => x.key === 'write:p1').waiting.length, 0);
  L.releaseOwner('chatB');
  L.releaseOwner('chatC');
  assert.deepStrictEqual(L.status(), []);
});

test('重复调用防护：同一轮相同参数超过上限后拒绝并要求交还用户；参数不同不受影响', () => {
  const { RepeatGuard } = require('../app/src/main/guard');
  const g = new RepeatGuard({ default: 2 });
  assert.strictEqual(g.check('mcp__zcraft__serial_send', { data: 'AT' }), null);
  assert.strictEqual(g.check('mcp__zcraft__serial_send', { data: 'AT' }), null);
  assert.match(g.check('mcp__zcraft__serial_send', { data: 'AT' }), /由用户决定/);
  assert.strictEqual(g.check('mcp__zcraft__serial_send', { data: 'AT+1' }), null, '参数不同');
  assert.strictEqual(RepeatGuard.key('x', { b: 1, a: 2 }), RepeatGuard.key('x', { a: 2, b: 1 }), '参数顺序无关');
});
