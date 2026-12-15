/**
 * 统一项目上下文自动测试（任务书 V1.1 第 3.5 节 A–H + 迁移）
 * 运行：node --test test/context.test.js
 * 说明：这里的"会话"用独立调用模拟；引擎层的跨会话注入另见 e2e 测试。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ProjectContextService, ConflictError, ValidationError } = require('../app/src/main/context');

function tmpProject(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ctx-'));
  return { id: 'p_' + name, name, path: dir };
}

test('A. 会话 1 录入硬件与验收条件，会话 2（新服务实例）能读到', async () => {
  const p = tmpProject('A');
  const s1 = new ProjectContextService();
  await s1.ensure(p);
  await s1.updateProfile(p.path, { mcu: 'STM32F103C8T6', wiring: [{ mcu_pin: 'PB6', device: 'OLED', device_pin: 'SCL' }, { mcu_pin: 'PB7', device: 'OLED', device_pin: 'SDA' }] });
  const { requirement } = await s1.addRequirement(p.path, { title: '采样频率', content: '温度采样 100Hz', acceptance: ['串口每秒输出 100 条数据'], status: 'confirmed' });
  // 会话 2：全新实例（相当于新会话 / 重启后）
  const s2 = new ProjectContextService();
  const ctx = s2.load(p.path);
  const prompt = s2.promptSummary(ctx);
  assert.match(prompt, /STM32F103C8T6/);
  assert.match(prompt, /PB6 → OLED\.SCL/);
  assert.match(prompt, /温度采样 100Hz/);
  assert.match(prompt, /串口每秒输出 100 条数据/);
  assert.match(prompt, new RegExp(requirement.id));
  // CLAUDE.md 视图同步更新
  const md = fs.readFileSync(path.join(p.path, 'CLAUDE.md'), 'utf8');
  assert.match(md, /温度采样 100Hz/);
  assert.match(md, /\| PB6 \| OLED \| SCL/);
});

test('B. 诊断记录（明确标注模拟）回到普通会话可见，且状态不被混淆', async () => {
  const p = tmpProject('B');
  const s = new ProjectContextService();
  await s.ensure(p);
  const { result: d } = await s.recordDiagnostic(p.path, {
    symptom: 'OLED 不显示', status: 'hypothesis', hypothesis: 'I2C 地址可能是 0x3D',
    evidence: [{ type: 'simulated', summary: '模拟：I2C 扫描无应答' }],
  }, { source: 'tool_result' });
  // 只有模拟证据时不能标记"已确认原因"
  await assert.rejects(s.recordDiagnostic(p.path, { id: d.id, status: 'confirmed' }, { source: 'tool_result' }), ValidationError);
  // 加入真实证据后可以确认
  await s.recordDiagnostic(p.path, { id: d.id, status: 'confirmed', evidence: [{ type: 'serial_log', summary: 'I2C scan: found 0x3D' }], conclusion: '模块地址为 0x3D', fix: 'OLED_ADDR 改为 0x3D' }, { source: 'tool_result' });
  const ctx = new ProjectContextService().load(p.path);
  const prompt = s.promptSummary(ctx);
  assert.match(prompt, /OLED 不显示/);
  assert.match(prompt, /confirmed/);
  assert.match(prompt, /0x3D/);
  const ev = ctx.diagnostics[0].evidence;
  assert.strictEqual(ev[0].source, 'simulated');
});

test('C. 代码修改后编译 / 烧录记录过期，不误认为新代码已烧录', async () => {
  const p = tmpProject('C');
  fs.writeFileSync(path.join(p.path, 'main.c'), 'int main(void){return 0;}\n');
  const s = new ProjectContextService();
  await s.ensure(p);
  await s.recordBuild(p.path, { ok: true, result: '成功' });
  await s.recordFlash(p.path, { ok: true, result: '下载完成' });
  let st = s.engineeringState(p.path);
  assert.strictEqual(st.build.stale, false);
  assert.strictEqual(st.flash.stale, false);
  // 另一个会话修改了外设配置
  await new Promise((r) => setTimeout(r, 20));
  fs.writeFileSync(path.join(p.path, 'main.c'), 'int main(void){ /* USART2 */ return 1;}\n');
  st = s.engineeringState(p.path);
  assert.strictEqual(st.build.stale, true);
  assert.strictEqual(st.flash.stale, true);
  const prompt = s.promptSummary(s.load(p.path), st);
  assert.match(prompt, /不能认为新代码已经烧录/);
});

test('D. 修改正式需求：新版本生效，旧版本保留在历史，关联测试标记需重测', async () => {
  const p = tmpProject('D');
  const s = new ProjectContextService();
  await s.ensure(p);
  const { requirement: r } = await s.addRequirement(p.path, { title: '波特率', content: '115200', status: 'confirmed' });
  const { result: tc } = await s.addTestCase(p.path, { title: '串口握手', expect: 'OK', requirement_ids: [r.id] });
  const { result: run } = await s.recordTestRun(p.path, { case_id: tc.id, result: 'pass', environment: 'simulated' });
  assert.ok(run.id);
  const out = await s.editRequirement(p.path, r.id, { content: '9600' }, 1);
  assert.strictEqual(out.requirement.version, 2);
  assert.strictEqual(out.requirement.history[0].content, '115200');
  assert.ok(out.affected.includes(tc.id));
  const ctx = s.load(p.path);
  assert.strictEqual(ctx.tests.cases[0].needs_retest, true);
  assert.match(s.promptSummary(ctx), /9600/);
  assert.doesNotMatch(s.promptSummary(ctx), /115200/);
});

test('E. 重启后数据仍在；提示词每轮从上下文重新生成，不依赖会话历史', async () => {
  const p = tmpProject('E');
  const s = new ProjectContextService();
  await s.ensure(p);
  await s.addRequirement(p.path, { title: '低功耗', content: '待机电流小于 1mA', status: 'confirmed' });
  await s.addDecision(p.path, { title: '使用 STOP 模式', content: 'RTC 唤醒' });
  const s2 = new ProjectContextService();
  const ctx = s2.load(p.path);
  assert.strictEqual(ctx.requirements.length, 1);
  assert.match(s2.promptSummary(ctx), /待机电流小于 1mA/);
  assert.match(s2.promptSummary(ctx), /使用 STOP 模式/);
  assert.ok(ctx.context_revision.rev >= 3);
});

test('F. 项目隔离：项目 B 不包含项目 A 的私有事实', async () => {
  const a = tmpProject('A2');
  const b = tmpProject('B2');
  const s = new ProjectContextService();
  await s.ensure(a);
  await s.ensure(b);
  await s.addRequirement(a.path, { title: 'A 的私有要求', content: '电机 PWM 20kHz', status: 'confirmed' });
  await s.updateProfile(a.path, { mcu: 'STM32F407', wiring: [{ mcu_pin: 'PA8', device: '电机驱动', device_pin: 'PWM' }] });
  const pb = s.promptSummary(s.load(b.path));
  assert.doesNotMatch(pb, /电机 PWM 20kHz/);
  assert.doesNotMatch(pb, /STM32F407/);
  assert.doesNotMatch(pb, /PA8/);
  assert.notStrictEqual(s.file(a.path), s.file(b.path));
});

test('G. 并发：两个会话基于同一版本编辑同一需求，第二个被拒绝，不静默覆盖；不同记录并发写入都保留', async () => {
  const p = tmpProject('G');
  const s1 = new ProjectContextService();
  await s1.ensure(p);
  const { requirement: r } = await s1.addRequirement(p.path, { title: '显示刷新', content: '10Hz', status: 'confirmed' });
  const results = await Promise.allSettled([
    s1.editRequirement(p.path, r.id, { content: '20Hz' }, r.version),
    s1.editRequirement(p.path, r.id, { content: '5Hz' }, r.version),
  ]);
  const ok = results.filter((x) => x.status === 'fulfilled');
  const bad = results.filter((x) => x.status === 'rejected');
  assert.strictEqual(ok.length, 1);
  assert.strictEqual(bad.length, 1);
  assert.ok(bad[0].reason instanceof ConflictError);
  // 不同记录并发
  await Promise.all([
    s1.upsertProgress(p.path, { title: '驱动 OLED', status: 'done' }),
    s1.upsertProgress(p.path, { title: '读取 DHT11', status: 'in_progress' }),
    s1.addDecision(p.path, { title: '使用软件 I2C' }),
  ]);
  const ctx = s1.load(p.path);
  assert.strictEqual(ctx.progress.items.length, 2);
  assert.strictEqual(ctx.decisions.length, 1);
  // 两个独立服务实例（模拟两个窗口）按整体版本乐观锁写入
  const s2 = new ProjectContextService();
  const rev = s2.load(p.path).context_revision.rev;
  await s1.addDecision(p.path, { title: '另一会话先写入' });
  await assert.rejects(s2.update(p.path, (c) => { c.hardware_profile.board = 'X'; }, { expectedRev: rev }), ConflictError);
});

test('H. 已确认故障 / 疑似原因 / 未验证修复 / 真机通过 状态不混淆', async () => {
  const p = tmpProject('H');
  const s = new ProjectContextService();
  await s.ensure(p);
  const { result: d } = await s.recordDiagnostic(p.path, { symptom: '串口乱码', status: 'open' }, { source: 'tool_result' });
  await s.recordDiagnostic(p.path, { id: d.id, status: 'hypothesis', hypothesis: 'HSE_VALUE 设置错误' }, { source: 'tool_result' });
  await s.recordDiagnostic(p.path, { id: d.id, status: 'confirmed', evidence: [{ type: 'source_code', summary: 'stm32f4xx.h HSE_VALUE=25000000，板子是 8MHz' }] }, { source: 'tool_result' });
  await s.recordDiagnostic(p.path, { id: d.id, status: 'fix_unverified', fix: 'HSE_VALUE 改为 8000000' }, { source: 'tool_result' });
  // AI 不能在没有测试通过的情况下标记已解决
  await assert.rejects(s.recordDiagnostic(p.path, { id: d.id, status: 'resolved_verified' }, { source: 'tool_result' }), ValidationError);
  // 模拟环境的测试通过也不行
  const { result: simRun } = await s.recordTestRun(p.path, { title: '串口输出', result: 'pass', environment: 'simulated' });
  await assert.rejects(s.recordDiagnostic(p.path, { id: d.id, status: 'resolved_verified', evidence: [{ type: 'test_run', ref: simRun.id, summary: 'pass(sim)' }] }, { source: 'tool_result' }), ValidationError);
  // 真机测试通过后才可以
  const { result: realRun } = await s.recordTestRun(p.path, { title: '串口输出', result: 'pass', environment: 'real_hardware' });
  await s.recordDiagnostic(p.path, { id: d.id, status: 'resolved_verified', evidence: [{ type: 'test_run', ref: realRun.id, summary: 'pass' }] }, { source: 'tool_result' });
  const ctx = s.load(p.path);
  assert.strictEqual(ctx.diagnostics[0].status, 'resolved_verified');
  assert.strictEqual(ctx.diagnostics[0].hypotheses.length, 1);
});

test('AI 提议必须经用户确认才成为正式需求', async () => {
  const p = tmpProject('P');
  const s = new ProjectContextService();
  await s.ensure(p);
  await assert.rejects(s.addRequirement(p.path, { title: 'AI 猜测的需求' }, { source: 'ai_proposed' }), ValidationError);
  const { proposal } = await s.propose(p.path, { kind: 'requirement', title: '报警阈值', content: '距离小于 20cm 报警', reason: '对话中提到' });
  let ctx = s.load(p.path);
  assert.strictEqual(ctx.requirements.length, 0);
  assert.doesNotMatch(s.promptSummary(ctx), /距离小于 20cm 报警/);
  await s.acceptProposal(p.path, proposal.id);
  ctx = s.load(p.path);
  assert.strictEqual(ctx.requirements.length, 1);
  assert.strictEqual(ctx.requirements[0].source, 'user_confirmed');
  assert.strictEqual(ctx.requirements[0].origin, 'ai_proposed');
  assert.match(s.promptSummary(ctx), /距离小于 20cm 报警/);
});

test('迁移：旧版项目档案 + progress.md 迁移到 context.json，用户自己写的 CLAUDE.md 内容保留', async () => {
  const p = tmpProject('M');
  fs.mkdirSync(path.join(p.path, '.zcraft'));
  fs.writeFileSync(path.join(p.path, '.zcraft', 'progress.md'), '# 项目进度（ZCraft 自动更新于 2026/11/28）\n\n- 已完成 OLED 驱动\n');
  fs.writeFileSync(path.join(p.path, 'CLAUDE.md'), '<!-- ZCRAFT:BEGIN 旧版 -->\n旧内容\n<!-- ZCRAFT:END -->\n\n# 我的笔记\n不要动这里\n');
  const s = new ProjectContextService();
  const ctx = await s.ensure(p, { mcu: 'STM32F103C8T6', goal: '智能小车', wiring: [{ mcu_pin: 'PA0', device: 'HC-SR04', device_pin: 'Echo', uncertain: true }], keilProject: 'x.uvprojx' });
  assert.strictEqual(ctx.hardware_profile.mcu, 'STM32F103C8T6');
  assert.strictEqual(ctx.requirements[0].content, '智能小车');
  assert.strictEqual(ctx.hardware_profile.wiring[0].source, 'ai_proposed');
  assert.match(ctx.progress.summary_md, /OLED 驱动/);
  assert.strictEqual(ctx.context_revision.source, 'migrated');
  const md = fs.readFileSync(path.join(p.path, 'CLAUDE.md'), 'utf8');
  assert.match(md, /# 我的笔记\n不要动这里/);
  assert.doesNotMatch(md, /旧内容/);
  // 再次 ensure 不会重复迁移
  const again = await s.ensure(p, { mcu: 'OTHER' });
  assert.strictEqual(again.hardware_profile.mcu, 'STM32F103C8T6');
});
