'use strict';
// 1.23.0：任务上限、失败分流、方案记录、冻结测试、任务图、按项目授权、工程资产中心（含服务器链路：提交 → 审核发布 → 增量清单 → 校验同步 → 安装锁定 → 撤回）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');

const M = (n) => require(path.join(__dirname, '..', 'app', 'src', 'main', n));
const LIM = M('limits');
const FR = M('failroute');
const PL = M('planlog');
const F = M('frozen');
const TG = M('taskgraph');
const AS = M('assets');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc1230-'));

/* ---------------- 任务上限 ---------------- */
test('任务上限默认值：Token 不设上限、耗时 120 分钟、工具调用 600 次、修复 8 轮、重新规划 4 次', () => {
  const d = LIM.config({});
  assert.deepStrictEqual([d.maxTokensK, d.maxMinutes, d.maxToolCalls, d.maxRepairs, d.maxReplans], [0, 120, 600, 8, 4]);
  const c = LIM.counter(); c.tokens = 50e6;
  assert.strictEqual(LIM.exceeded(c, d), null, 'Token 再多也不停');
  assert.deepStrictEqual(LIM.nearing(c, d), []);
  c.tools = 601;
  assert.strictEqual(LIM.exceeded(c, d).key, 'maxToolCalls');
  assert.doesNotMatch(LIM.message(LIM.exceeded(c, d)), /设置/, '不再让用户去设置里调');
});

test('任务上限：按任务链累计；超限返回第一个超出的项目；0 = 不限制；80% 提醒', () => {
  const cfg = LIM.config({ taskLimits: { maxTokensK: 100, maxMinutes: 0, maxToolCalls: '5' } });
  assert.deepStrictEqual([cfg.maxTokensK, cfg.maxMinutes, cfg.maxToolCalls, cfg.maxRepairs], [100, 0, 5, LIM.DEFAULTS.maxRepairs]);
  const c = LIM.counter({ tokens: 90000, tools: 2, rounds: 1 });
  assert.strictEqual(c.rounds, 2, '自动续做的一轮也算进同一个任务');
  assert.strictEqual(LIM.exceeded(c, cfg), null);
  assert.deepStrictEqual(LIM.nearing(c, cfg), ['Token']);
  c.tokens += LIM.tokensOf({ input_tokens: 9000, output_tokens: 2000, cache_read_input_tokens: 500 });
  assert.strictEqual(LIM.exceeded(c, cfg).key, 'maxTokensK');
  c.ms = 999 * 60000; c.tokens = 0;
  assert.strictEqual(LIM.exceeded(c, cfg), null, '耗时设为 0 不限制');
  c.tools = 6;
  assert.match(LIM.message(LIM.exceeded(c, cfg)), /工具调用次数 6 次（上限 5 次）/);
});

/* ---------------- 失败分流 ---------------- */
test('失败分流：按工具输出分类；同类第 3 次升级为退回规划；成功的输出不分流', () => {
  const cases = [
    ["main.c:12: error: implicit declaration of function 'HAL_UART_Transmit_DMA'", 'symbol'],
    ['#error "HAL_DMA_MODULE_ENABLED not defined" stm32f1xx_hal_conf.h', 'sdk_config'],
    ['{"ok":false,"errors":[{"code":"PIN_CONFLICT","msg":"PA9 already used"}]}', 'resource'],
    ['{"ok":false,"log":"I2C no ack from 0x3C"}', 'device'],
    ["region `FLASH' overflowed by 1240 bytes", 'memory'],
    ['ZC_TEST FAIL test_ring.c:30 expected 3 got 2', 'test'],
    ['arm-none-eabi-gcc: command not found', 'env'],
    ['{"ok":false,"note":"HardFault at 0x08001234, stack overflow in task"}', 'arch'],
  ];
  for (const [t, id] of cases) assert.strictEqual((FR.classify('x', t) || {}).id, id, t);
  assert.strictEqual(FR.classify('gcc_build', '{"ok":true,"size":"text 1200"}'), null);
  const r = new FR.Router();
  assert.match(r.feed('gcc_build', "error: 'foo' undeclared (first use in this function)").prompt, /查目标 SDK/);
  assert.strictEqual(r.feed('gcc_build', "error: 'bar' undeclared (first use in this function)"), null, '第 2 次不重复提醒');
  const third = r.feed('gcc_build', "error: 'baz' undeclared (first use in this function)");
  assert.ok(third.escalate && third.route === 'replan' && /plan_record/.test(third.prompt));
});

/* ---------------- 方案记录 ---------------- */
test('方案记录：追加、假设确认 / 推翻、给 AI 的提示只含放弃的方案和没确认的假设', () => {
  const root = tmp();
  PL.add(root, { kind: 'decision', text: '用 DMA + 空闲中断收串口', by: 'ai' });
  const ab = PL.add(root, { kind: 'abandon', text: '轮询收串口：115200 下丢字节', evidence: '串口测试 3 次都丢第 17 字节' });
  const as1 = PL.add(root, { kind: 'assumption', text: 'OLED 地址是 0x3C' });
  const as2 = PL.add(root, { kind: 'assumption', text: '传感器上电 10 ms 后可读' });
  assert.ok(ab && as1.status === 'open');
  PL.settle(root, as1.id, 'confirmed', '手册第 19 页');
  PL.settle(root, as2.id, 'refuted', '实测要 750 ms');
  const b = PL.brief(root);
  assert.match(b, /轮询收串口/);
  assert.match(b, /已推翻.*750|上电 10 ms/);
  assert.doesNotMatch(b, /0x3C/, '已确认的假设不再提示');
  assert.doesNotMatch(b, /DMA \+ 空闲中断/, '普通决策不放进提示');
  assert.strictEqual(PL.load(root).entries.length, 4);
});

/* ---------------- 冻结测试 ---------------- */
test('冻结测试：拒绝修改、命令行写操作拦截、被改动后核对并从原件恢复、解冻后可改', () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'tests'));
  fs.writeFileSync(path.join(root, 'tests', 'test_ring.c'), 'ZC_TEST(a){ ZC_CHECK_EQ(1,1); }\n');
  fs.writeFileSync(path.join(root, 'main.c'), 'int main(){}\n');
  const r = F.freeze(root, ['tests/test_ring.c', '../outside.c', 'nope.c'], { reason: '环形缓冲区边界' });
  assert.deepStrictEqual(r.frozen, ['tests/test_ring.c']);
  assert.strictEqual(r.skipped.length, 2);
  assert.ok(F.isFrozen(root, path.join(root, 'tests', 'test_ring.c')));
  assert.ok(!F.isFrozen(root, path.join(root, 'main.c')));
  assert.ok(F.shellTouches(root, "sed -i 's/1,1/1,2/' tests/test_ring.c"));
  assert.ok(F.shellTouches(root, 'echo x > tests/test_ring.c'));
  assert.ok(!F.shellTouches(root, 'cat tests/test_ring.c'), '只读命令不拦');
  fs.writeFileSync(path.join(root, 'tests', 'test_ring.c'), 'ZC_TEST(a){ }\n');
  const bad = F.verify(root, { restore: true });
  assert.deepStrictEqual(bad.map((b) => [b.rel, b.state, b.restored]), [['tests/test_ring.c', 'modified', true]]);
  assert.match(fs.readFileSync(path.join(root, 'tests', 'test_ring.c'), 'utf8'), /ZC_CHECK_EQ/);
  assert.deepStrictEqual(F.verify(root), []);
  const acc = F.freezeAcceptance(root, 'task_x1', { criteria: [{ id: 'C1', item: '每秒上报一次' }], contract: [] });
  assert.ok(F.isFrozen(root, path.join(root, acc)).by === 'review');
  assert.strictEqual(F.unfreeze(root, ['tests/test_ring.c']), 1);
  assert.ok(!F.isFrozen(root, path.join(root, 'tests', 'test_ring.c')));
});

/* ---------------- 任务图 ---------------- */
test('任务图：默认依赖上一步；按证据判定完成；没通过的步骤让依赖它的（含间接）受阻，不相关的照常', () => {
  const steps = TG.normalize([
    { title: '串口驱动', detail: 'a', verify: ['build', 'host_test'] },
    { title: 'OLED 显示', detail: 'b', depends_on: [], verify: ['build'] },
    { title: '上报协议', detail: 'c', depends_on: [1] },
    { title: '整合', detail: 'd', depends_on: [2, 3] },
  ]);
  assert.deepStrictEqual(steps.map((s) => s.depends_on), [[], [], [0], [1, 2]]);
  const task = { verification_detail: { build: 'pass（交付前自动编译）', static: 'pass', independent_review: 'not_run', hardware: 'not_run' },
    steps: [{ tool: 'mcp__zcraft__host_test', status: 'ok', result: '{"ok":true,"passed":4}' }, { tool: 'mcp__zcraft__host_test', status: 'ok', result: '{"ok":false,"failed":1}' }] };
  const ev = TG.evidenceOf(task);
  assert.deepStrictEqual([ev.build, ev.host_test, ev.static], [true, false, true], '主机测试以最后一次为准');
  assert.deepStrictEqual(TG.missing(steps[0], ev), ['host_test']);
  const plan = { steps };
  steps[0].status = 'unverified';
  const blocked = TG.blockDependents(plan, 0);
  assert.deepStrictEqual(blocked, [2, 3]);
  assert.strictEqual(steps[1].status, 'pending', '不依赖第 1 步的照常执行');
  assert.deepStrictEqual(TG.unmetDeps(plan, 3), [2, 3]);
});

/* ---------------- 按项目长期授权 ---------------- */
test('按项目长期授权：项目下所有对话都生效；烧录不能按项目授权；撤销', () => {
  const { Permissions } = M('permissions');
  const projects = [{ id: 'p1', name: '鱼缸', path: '/w/fish' }];
  const chats = { c1: { id: 'c1', projectId: 'p1' }, c2: { id: 'c2', projectId: 'p1' }, c3: { id: 'c3', projectId: null } };
  const store = {
    getChat: (id) => chats[id], saveChat: (c) => { chats[c.id] = c; },
    getProject: (id) => projects.find((p) => p.id === id), upsertProject: (p) => { const x = projects.find((y) => y.id === p.id); Object.assign(x, p); return x; },
  };
  const P = new Permissions(store);
  const ctx = { project: projects[0], cwd: '/w/fish' };
  const g = P.grantProject('p1', 'Bash', { command: 'make' }, ctx);
  assert.ok(g.id.startsWith('pg_'));
  assert.ok(P.match('c2', 'Bash', { command: 'make clean' }, ctx), '同项目的另一个对话也生效');
  assert.ok(!P.match('c3', 'Bash', { command: 'make' }, { cwd: '/w/fish' }), '不属于项目的对话不受影响');
  assert.throws(() => P.grantProject('p1', 'mcp__zcraft__gcc_flash', {}, ctx), /烧录/);
  assert.strictEqual(P.viewProject('p1')[0].scope_kind, 'project');
  assert.ok(P.revokeProject('p1', g.id));
  assert.ok(!P.match('c1', 'Bash', { command: 'make' }, ctx));
});

/* ---------------- 工程资产：客户端 ---------------- */
function fakeProject() {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'Hardware'));
  fs.writeFileSync(path.join(root, 'Hardware', 'ds18b20.h'), '#ifndef DS18B20_H\n#define DS18B20_H\n#include "stm32f1xx_hal.h"\ntypedef struct { GPIO_TypeDef *port; uint16_t pin; } ds18b20_t;\nint ds18b20_read(ds18b20_t *d, float *t);\n#endif\n');
  fs.writeFileSync(path.join(root, 'Hardware', 'ds18b20.c'), '#include "ds18b20.h"\nint ds18b20_read(ds18b20_t *d, float *t){ if(!d||!t) return -1; *t = 25.0f; return 0; }\n');
  fs.writeFileSync(path.join(root, 'Hardware', 'bad.c'), '#include "main.h"\n#include "app_config.h"\nvoid f(void){ HAL_GPIO_WritePin(GPIOA, GPIO_PIN_5, 1); }\n// wifi password = "secret123"\n');
  return root;
}
function fakeCtx(root, { built = true, flashed = false } = {}) {
  const hash = 'h-' + Date.now();
  return { computeSourceHash: () => ({ hash }), load: () => ({ engineering_profile: { last_build: built ? { ok: true, at: 1, source_hash: hash } : null, last_flash: flashed ? { ok: true, at: 2, source_hash: hash } : null }, tests: { runs: [] } }) };
}

test('资产程序检查：只收源文件、自包含、敏感内容拦截；写死的引脚和 main.h 只提示', () => {
  const root = fakeProject();
  const ok = AS.programCheck(root, ['Hardware/ds18b20.c', 'Hardware/ds18b20.h']);
  assert.ok(ok.ok, JSON.stringify(ok.blocking));
  const bad = AS.programCheck(root, ['Hardware/bad.c', '../x.c', 'Hardware/ds18b20.h']);
  assert.ok(!bad.ok);
  assert.ok(bad.blocking.some((b) => /app_config\.h/.test(b)), '依赖资产以外的头文件');
  assert.ok(bad.blocking.some((b) => /wifi_password/.test(b)));
  assert.ok(bad.blocking.some((b) => /不在工程文件夹内/.test(b)));
  assert.ok(bad.hints.some((h) => /main\.h/.test(h)) && bad.hints.some((h) => /GPIOA/.test(h)));
});

test('资产沉淀：没有和当前源码对应的证据不能沉淀；独立审查不通过只是候选；通过的进本机库并可安装、锁版本、查状态', async () => {
  const root = fakeProject();
  const dir = tmp();
  const A = new AS.AssetStore(dir);
  const meta = { name: 'DS18B20 驱动', module: 'DS18B20', platforms: ['HAL'], chips: ['STM32F103C8T6'], license: 'user_own' };
  const files = ['Hardware/ds18b20.c', 'Hardware/ds18b20.h'];
  const reviewCalls = [];
  const pass = async (prompt, sys, valid) => { reviewCalls.push({ prompt, sys }); return { json: { verdict: 'pass', reusable: true, issues: [], limits: ['只支持单个器件'], summary: '可以复用' } }; };
  const r0 = await A.propose({ root, files, meta, ctxSvc: fakeCtx(root, { built: false }), review: pass });
  assert.strictEqual(r0.status, 'candidate');
  assert.ok(r0.reasons.some((x) => /证据/.test(x)));
  assert.strictEqual(reviewCalls.length, 0, '程序检查没过就不跑独立审查');
  const r1 = await A.propose({ root, files, meta, ctxSvc: fakeCtx(root), review: async () => ({ json: { verdict: 'fix', issues: [{ level: 'blocking', file: 'ds18b20.c', text: '没有 CRC 校验' }] } }) });
  assert.strictEqual(r1.status, 'candidate');
  assert.ok(r1.reasons.some((x) => /CRC/.test(x)));
  const r2 = await A.propose({ root, files, meta, ctxSvc: fakeCtx(root, { flashed: true }), review: pass, projectName: '鱼缸' });
  assert.strictEqual(r2.status, 'local_reviewed');
  assert.ok(r2.evidence.build && r2.evidence.hardware);
  assert.match(reviewCalls[0].sys, /看不到开发过程/);
  assert.doesNotMatch(reviewCalls[0].prompt, /鱼缸/, '审查看不到项目信息');
  assert.deepStrictEqual(r2.meta.limits, ['只支持单个器件']);
  const usable = A.list();
  assert.deepStrictEqual(usable.map((x) => [x.trust, x.name]), [['local_reviewed', 'DS18B20 驱动']]);
  // 安装到另一个工程：锁版本；已有不同内容的同名文件不覆盖
  const p2 = tmp();
  fs.mkdirSync(path.join(p2, 'Drivers'));
  fs.writeFileSync(path.join(p2, 'Drivers', 'ds18b20.h'), '// 用户自己的版本\n');
  const ins = A.install(p2, r2.id, { dest: 'Drivers' });
  assert.deepStrictEqual(ins.written, ['Drivers/ds18b20.c']);
  assert.deepStrictEqual(ins.kept, [path.join('Drivers', 'ds18b20.h')]);
  const st = A.status(p2);
  assert.deepStrictEqual(st[0].modified, ['ds18b20.h'], '工程里的副本和资产不同：如实报告');
});

