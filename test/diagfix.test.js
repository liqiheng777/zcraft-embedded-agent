/** 诊断纠正（任务书 012）：假设 A → 反证排除 A → 确认 B；同一诊断 ID 修订、原记录保留、失败明确、旧项目迁移、跨会话一致 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ProjectContextService } = require('../app/src/main/context');

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-diagfix-'));
  const svc = new ProjectContextService();
  await svc.ensure({ id: 'p_d', name: '诊断纠正', path: dir });
  return { dir, svc };
}

test('完整纠正链：假设 A（时钟）→ 新证据排除 A → 确认 B（接线），同一条诊断、原记录全部保留', async () => {
  const { dir, svc } = await setup();
  const { result: d0 } = await svc.recordDiagnostic(dir, { symptom: '串口乱码', status: 'hypothesis', hypothesis: 'A：系统时钟没切到 72MHz，波特率算错', evidence: [{ type: 'ai_inference', summary: '常见原因' }] }, { source: 'tool_result' });
  const hA = d0.hypotheses[0].id;
  // 新证据：寄存器快照显示 72MHz → 排除 A；同时提出 B
  const { result: d1 } = await svc.recordDiagnostic(dir, {
    id: d0.id, hypothesis: 'B：TX/RX 接反',
    evidence: [{ type: 'register_snapshot', summary: 'SYSCLK=72MHz，BRR=0x271，推算 115200' }],
    hypothesis_updates: [{ hypothesis_id: hA, status: 'ruled_out', reason: '快照显示时钟和 BRR 都正确' }],
  }, { source: 'tool_result' });
  assert.strictEqual(d1.id, d0.id, '同一条诊断，不是新建');
  const A = d1.hypotheses.find((h) => h.id === hA);
  assert.strictEqual(A.status, 'ruled_out');
  assert.strictEqual(A.text, 'A：系统时钟没切到 72MHz，波特率算错', '原文保留');
  assert.strictEqual(A.revisions[0].evidence_ids.length, 1, '自动关联本次新增的反证');
  const hB = d1.hypotheses.find((h) => h.status === 'open').id;
  const { result: d2 } = await svc.recordDiagnostic(dir, {
    id: d0.id, status: 'confirmed', conclusion: 'TX/RX 接反',
    evidence: [{ type: 'user_observation', summary: '用户对调 TX/RX 后串口正常' }],
    hypothesis_updates: [{ hypothesis_id: hB, status: 'confirmed', reason: '对调后现象消失' }],
  }, { source: 'tool_result' });
  assert.strictEqual(d2.status, 'confirmed');
  assert.deepStrictEqual(d2.history.map((h) => h.kind), ['created', 'update', 'update']);
  assert.strictEqual(d2.revision, 3);
  // 另一个会话 / 重新加载读到的是同一结果
  const fresh = new ProjectContextService().load(dir);
  const fd = fresh.diagnostics.find((x) => x.id === d0.id);
  assert.deepStrictEqual(fd.hypotheses.map((h) => h.status), ['ruled_out', 'confirmed']);
  assert.strictEqual(fresh.diagnostics.length, 1, '没有出现第二条诊断');
});

test('修正已有结论必须写原因；原结论保存在修正历史里', async () => {
  const { dir, svc } = await setup();
  const { result: d } = await svc.recordDiagnostic(dir, { symptom: 'LED 不亮', status: 'confirmed', conclusion: 'GPIO 时钟没开', evidence: [{ type: 'source_code', summary: '缺少 RCC_APB2PeriphClockCmd' }] }, { source: 'tool_result' });
  await assert.rejects(svc.recordDiagnostic(dir, { id: d.id, conclusion: 'LED 接反了' }, { source: 'tool_result' }), /correction_reason/);
  await assert.rejects(svc.recordDiagnostic(dir, { id: d.id, status: 'hypothesis' }, { source: 'tool_result' }), /correction_reason/, '状态往回改也算修正');
  const { result: d2 } = await svc.recordDiagnostic(dir, { id: d.id, status: 'hypothesis', conclusion: 'LED 接反了（待验证）', correction_reason: '代码里时钟已经开了，之前看错了文件' }, { source: 'tool_result' });
  const corr = d2.history.find((h) => h.kind === 'correction');
  assert.strictEqual(corr.before.conclusion, 'GPIO 时钟没开');
  assert.strictEqual(corr.before.status, 'confirmed');
  assert.strictEqual(d2.status, 'hypothesis');
});

test('失败路径：ID 不存在不新建；排除 / 确认假设必须有证据；确认不能只靠 AI 推断；失败时什么都不写入', async () => {
  const { dir, svc } = await setup();
  await assert.rejects(svc.recordDiagnostic(dir, { id: 'diag_nope', conclusion: 'x' }, { source: 'tool_result' }), /不存在/);
  assert.strictEqual(svc.load(dir).diagnostics.length, 0);
  const { result: d } = await svc.recordDiagnostic(dir, { symptom: 'I2C 无应答', hypothesis: '地址错了' }, { source: 'tool_result' });
  const h = d.hypotheses[0].id;
  const rev = svc.load(dir).context_revision.rev;
  await assert.rejects(svc.recordDiagnostic(dir, { id: d.id, hypothesis_updates: [{ hypothesis_id: h, status: 'ruled_out', reason: '我觉得不是' }] }, { source: 'tool_result' }), /需要引用证据/);
  await assert.rejects(svc.recordDiagnostic(dir, { id: d.id, evidence: [{ type: 'ai_inference', summary: '推断' }], hypothesis_updates: [{ hypothesis_id: h, status: 'confirmed', reason: '应该就是它' }] }, { source: 'tool_result' }), /真实证据/);
  await assert.rejects(svc.recordDiagnostic(dir, { id: d.id, hypothesis_updates: [{ hypothesis_id: 'hyp_x', status: 'ruled_out', reason: '...' }] }, { source: 'tool_result' }), /不在诊断/);
  assert.strictEqual(svc.load(dir).context_revision.rev, rev, '失败的修改没有写入任何东西（证据也没有留下）');
  assert.strictEqual(svc.load(dir).diagnostics[0].evidence.length, 0);
});

test('改了代码只能标"已修复待验证"；措辞修改不会让旧证据变成新的有效证据', async () => {
  const { dir, svc } = await setup();
  const { result: d } = await svc.recordDiagnostic(dir, { symptom: '按键无反应', status: 'confirmed', conclusion: '上拉没开', evidence: [{ type: 'register_snapshot', summary: 'CRL 显示浮空输入' }] }, { source: 'tool_result' });
  await assert.rejects(svc.recordDiagnostic(dir, { id: d.id, status: 'resolved_verified' }, { source: 'tool_result' }), /通过的真实测试/);
  const { result: d2 } = await svc.recordDiagnostic(dir, { id: d.id, status: 'fix_unverified', fix: '改成上拉输入' }, { source: 'tool_result' });
  assert.strictEqual(d2.status, 'fix_unverified');
  // 撤销代码后，快照证据标为过期（与 1.6.0 的过期规则联动）
  const c = svc.load(dir);
  c.engineering_profile.source_snapshot = { hash: 'new-hash' };
  fs.writeFileSync(path.join(dir, '.zcraft', 'context.json'), JSON.stringify(c));
  await svc.markStale(dir, '撤销代码');
  const ev = svc.load(dir).diagnostics[0].evidence[0];
  assert.ok(ev.stale || ev.source_hash === null, '源码哈希变化后旧证据不是"当前有效"');
});

test('旧项目（schema 2）迁移：假设补上 ID 和"待判断"状态，原文不变', async () => {
  const { dir, svc } = await setup();
  const f = path.join(dir, '.zcraft', 'context.json');
  const c = JSON.parse(fs.readFileSync(f, 'utf8'));
  c.schema_version = 2;
  c.diagnostics = [{ id: 'diag_old', symptom: '旧故障', status: 'hypothesis', evidence: [], hypotheses: [{ text: '旧假设', source: 'user', at: 1 }], conclusion: '', fix: '' }];
  fs.writeFileSync(f, JSON.stringify(c));
  const m = new ProjectContextService().load(dir);
  assert.strictEqual(m.schema_version, 3);
  const h = m.diagnostics[0].hypotheses[0];
  assert.ok(h.id && h.status === 'open' && h.text === '旧假设');
  const { result } = await svc.recordDiagnostic(dir, { id: 'diag_old', hypothesis_updates: [{ hypothesis_id: h.id, status: 'superseded', reason: '有了更准确的判断' }], hypothesis: '新假设' }, { source: 'tool_result' });
  assert.strictEqual(result.hypotheses[0].revisions[0].replaced_by, result.hypotheses[1].id);
});

test('报告显示被排除的假设（删除线）和修正历史', async () => {
  const { dir, svc } = await setup();
  const { result: d } = await svc.recordDiagnostic(dir, { symptom: '串口乱码', hypothesis: '时钟错', status: 'confirmed', conclusion: '时钟错', evidence: [{ type: 'serial_log', summary: '乱码' }] }, { source: 'tool_result' });
  await svc.recordDiagnostic(dir, { id: d.id, conclusion: '波特率设错', correction_reason: '快照显示时钟正确', evidence: [{ type: 'register_snapshot', summary: '72MHz' }], hypothesis_updates: [{ hypothesis_id: d.hypotheses[0].id, status: 'ruled_out', reason: '快照显示时钟正确' }] }, { source: 'tool_result' });
  const { generate } = require('../app/src/main/reports');
  const md = generate('diag', svc.load(dir), {});
  assert.match(md, /~~时钟错~~（已排除：快照显示时钟正确）/);
  assert.match(md, /修正历史：[\s\S]*原结论：时钟错/);
});
