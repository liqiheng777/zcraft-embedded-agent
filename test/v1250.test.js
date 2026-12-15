'use strict';
// 1.25.0：代码能力优化（一）——说"已完成"之前必须有证据、审查查"多做了什么"、测试不能自己证明自己、
// 只改该改的地方（USER CODE 保护、改动范围）、调试代码用完要清掉
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const M = (n) => require(path.join(__dirname, '..', 'app', 'src', 'main', n));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc1250-'));

// ---------------- 行差异 ----------------
test('行差异：编辑脚本能精确重建新旧文本（随机 500 组）；统一格式差异', () => {
  const D = M('codediff.js');
  for (let t = 0; t < 500; t++) {
    const r = () => Array.from({ length: Math.floor(Math.random() * 15) }, () => 'l' + Math.floor(Math.random() * 6)).join('\n');
    const x = r(), y = r();
    const ops = D.diffLines(x, y);
    assert.strictEqual(ops.filter((e) => e.op !== 'del').map((e) => e.text).join('\n'), D.splitLines(y).join('\n'));
    assert.strictEqual(ops.filter((e) => e.op !== 'add').map((e) => e.text).join('\n'), D.splitLines(x).join('\n'));
  }
  assert.deepStrictEqual(D.changedLinesInNew('a\nb\nc\n', 'a\nB\nc\nd\n'), [2, 4]);
  const u = D.unified('a\nb\nc\n', 'a\nB\nc\n', { name: 'x.c', context: 1 });
  assert.match(u, /--- x\.c（修改前）/);
  assert.match(u, /^-b$/m);
  assert.match(u, /^\+B$/m);
  assert.strictEqual(D.unified('same\n', 'same\n'), '');
  // CRLF 和 LF 视为相同
  assert.deepStrictEqual(D.stats('a\r\nb\r\n', 'a\nb\n'), { added: 0, removed: 0 });
});

// ---------------- USER CODE 保护 ----------------
const MAIN = '#include "main.h"\n/* USER CODE BEGIN Includes */\n/* USER CODE END Includes */\nint main(void)\n{\n  HAL_Init();\n  /* USER CODE BEGIN 2 */\n  /* USER CODE END 2 */\n  while (1)\n  {\n    /* USER CODE BEGIN 3 */\n    /* USER CODE END 3 */\n  }\n}\n';
test('USER CODE 保护：区域内的改动放行；区域外新增 / 删除 / 改标记都打回；没有 .ioc、新建文件、不知道原内容时不查', () => {
  const S = M('scopecheck.js');
  const inside = MAIN.replace('/* USER CODE BEGIN 2 */\n', '/* USER CODE BEGIN 2 */\n  led_init();\n').replace('/* USER CODE BEGIN Includes */\n', '/* USER CODE BEGIN Includes */\n#include "led.h"\n');
  assert.deepStrictEqual(S.userCode([{ rel: 'Core/Src/main.c', before: MAIN, after: inside }], { hasIoc: true }), []);
  const outside = MAIN.replace('  HAL_Init();\n', '  HAL_Init();\n  led_init();\n');
  const r = S.userCode([{ rel: 'Core/Src/main.c', before: MAIN, after: outside }], { hasIoc: true });
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].rule, 'USER-CODE');
  assert.strictEqual(r[0].level, 'error');
  assert.strictEqual(r[0].line, 7);
  assert.match(r[0].msg, /重新生成代码时，区域以外的内容会被覆盖/);
  // 删掉区域外的代码也算
  assert.strictEqual(S.userCode([{ rel: 'm.c', before: MAIN, after: MAIN.replace('  HAL_Init();\n', '') }], { hasIoc: true }).length, 1);
  // 改了标记本身
  assert.strictEqual(S.userCode([{ rel: 'm.c', before: MAIN, after: MAIN.replace('USER CODE BEGIN 3', 'USER CODE BEGIN 33') }], { hasIoc: true }).length, 1);
  // 只多了空行不算
  assert.deepStrictEqual(S.userCode([{ rel: 'm.c', before: MAIN, after: MAIN.replace('int main(void)\n', 'int main(void)\n\n') }], { hasIoc: true }), []);
  // 不查的情况
  assert.deepStrictEqual(S.userCode([{ rel: 'm.c', before: MAIN, after: outside }], { hasIoc: false }), [], '没有 .ioc');
  assert.deepStrictEqual(S.userCode([{ rel: 'm.c', before: '', after: outside }], { hasIoc: true }), [], '本轮新建');
  assert.deepStrictEqual(S.userCode([{ rel: 'm.c', before: null, after: outside }], { hasIoc: true }), [], '不知道原内容');
  assert.deepStrictEqual(S.userCode([{ rel: 'User/led.c', before: 'void a(void){}\n', after: 'void a(void){ b(); }\n' }], { hasIoc: true }), [], '用户自己的文件（没有标记）');
});

test('调试残留：ZCDBG 标记的行打回；放进 #ifdef ZC_DEBUG 的放行；本轮新加的调试打印只提醒；正式功能的打印不提醒', () => {
  const S = M('scopecheck.js');
  const before = 'int f(int x) {\n  return x;\n}\n';
  const marked = 'int f(int x) {\n  printf("x=%d\\n", x); // ZCDBG\n  return x;\n}\n';
  const r1 = S.debugResidue([{ rel: 'f.c', before, after: marked }]);
  assert.deepStrictEqual(r1.map((i) => [i.rule, i.level, i.line]), [['DEBUG-LEFT', 'error', 2]]);
  const sw = 'int f(int x) {\n#ifdef ZC_DEBUG\n  printf("x=%d\\n", x); // ZCDBG\n#endif\n  return x;\n}\n';
  assert.deepStrictEqual(S.debugResidue([{ rel: 'f.c', before, after: sw }]), []);
  const hint = 'int f(int x) {\n  printf("debug: here x=%d\\n", x);\n  return x;\n}\n';
  assert.deepStrictEqual(S.debugResidue([{ rel: 'f.c', before, after: hint }]).map((i) => [i.rule, i.level]), [['DEBUG-HINT', 'warning']]);
  const real = 'int f(int x) {\n  printf("Temp=%d C\\r\\n", x);\n  return x;\n}\n';
  assert.deepStrictEqual(S.debugResidue([{ rel: 'f.c', before, after: real }]), [], '正式功能的输出不提醒');
  // 以前就有的调试打印（不是本轮加的）不提醒
  assert.deepStrictEqual(S.debugResidue([{ rel: 'f.c', before: hint, after: hint }]), []);
});

test('改动范围：每个文件增删行数、动到的函数；大面积改动标出来交给审查', () => {
  const S = M('scopecheck.js');
  const before = Array.from({ length: 50 }, (_, i) => `int f${i}(void) { return ${i}; }`).join('\n') + '\n';
  const small = before.replace('return 3;', 'return 33;');
  const big = before.replace(/return (\d+);/g, 'return $1 + 1;');
  const sc = S.scope([{ rel: 'a.c', before, after: small }, { rel: 'b.c', before, after: big }, { rel: 'c.c', before: '', after: 'x\ny\n' }, { rel: 'd.c', before: 'x', after: null }]);
  const a = sc.find((x) => x.file === 'a.c');
  assert.deepStrictEqual([a.added, a.removed, a.functions], [1, 1, ['f3']]);
  assert.ok(!a.large_rewrite);
  assert.ok(sc.find((x) => x.file === 'b.c').large_rewrite);
  assert.ok(sc.find((x) => x.file === 'c.c').created);
  assert.ok(sc.find((x) => x.file === 'd.c').deleted);
  const t = S.scopeText(sc);
  assert.match(t, /a\.c：\+1 \/ -1 行（原 50 行），动到的函数：f3/);
  assert.match(t, /b\.c.*疑似整文件重写/);
});

// ---------------- 结论和证据核对 ----------------
test('结论核对：找出"编译通过""测试通过""已修复""实机正常"；自己说明没验证的句子不算', () => {
  const C = M('claims.js');
  const k = (t) => C.extract(t).map((c) => c.kind);
  assert.deepStrictEqual(k('改好了。编译通过，0 错误。'), ['build']);
  assert.deepStrictEqual(k('单元测试全部通过。'), ['test']);
  assert.deepStrictEqual(k('串口乱码的问题已修复。'), ['fixed']);
  assert.deepStrictEqual(k('烧录成功，板子上运行正常。'), ['hardware']);
  assert.deepStrictEqual(k('已修改，未编译。还没有在开发板上验证。如果编译通过，再烧录。需要你在板子上测一下串口是否正常。'), []);
  assert.deepStrictEqual(k('```c\n// 编译通过\n```\n代码如上。'), [], '代码块里的不算');
});

test('结论核对：按本轮记录判断（最后一次修改之后才算）；本轮没改代码时"已修复"不判断', () => {
  const C = M('claims.js');
  const cl = C.extract('编译通过。测试通过。已修复。烧录成功，板子上运行正常。');
  const kinds = (ev) => C.judge(cl, ev).map((b) => b.kind).sort();
  // 什么都没做
  assert.deepStrictEqual(kinds({ lastEditAt: 100 }), ['build', 'fixed', 'hardware', 'test']);
  // 编译在修改之前：不算
  assert.deepStrictEqual(kinds({ lastEditAt: 100, builds: [{ at: 50, ok: true }] }).includes('build'), true);
  // 修改之后编译成功、测试通过、下载后读到串口
  assert.deepStrictEqual(kinds({ lastEditAt: 100, builds: [{ at: 120, ok: true }], tests: [{ at: 130, ok: true, tool: 'host_test' }], flashes: [{ at: 140, ok: true }], serialSeen: [{ at: 150 }] }), []);
  // 最后一次测试没通过
  assert.ok(kinds({ lastEditAt: 100, tests: [{ at: 110, ok: true }, { at: 130, ok: false }] }).includes('test'));
  // 下载之后又改了代码
  const why = C.judge(C.extract('烧录成功。'), { lastEditAt: 200, flashes: [{ at: 150, ok: true }], serialSeen: [{ at: 160 }] })[0].why;
  assert.match(why, /下载之后又改了代码/);
  // 下载了但没看到输出
  assert.match(C.judge(C.extract('烧录成功。'), { lastEditAt: 100, flashes: [{ at: 150, ok: true }] })[0].why, /没有读到串口输出/);
  // 本轮没改代码：已修复不判断
  assert.deepStrictEqual(C.judge(C.extract('已修复。'), { lastEditAt: 0 }), []);
  assert.match(C.repairPrompt(C.judge(C.extract('编译通过。'), { lastEditAt: 1 })), /已修改，未编译/);
});

// ---------------- 测试期望值来源 ----------------
test('测试不能自己证明自己：两边一样、期望值调用被测函数、照搬被测公式都指出；手算数值不误报', () => {
  const T = M('tautology.js');
  const root = tmp();
  fs.mkdirSync(path.join(root, 'User')); fs.mkdirSync(path.join(root, 'tests'));
  fs.writeFileSync(path.join(root, 'User', 'sensor.c'), '#include <stdint.h>\nuint32_t adc_to_mv(uint32_t raw) { return (uint32_t)raw * 3300u / 4096u; }\nint temp_c10(int mv) { return (mv - 500) * 10 / 10; }\nint crc8(const uint8_t *p, int n) { int c = 0; for (int i = 0; i < n; i++) c ^= p[i]; return c; }\n');
  fs.writeFileSync(path.join(root, 'tests', 'test_sensor.c'), [
    '#include "zc_test.h"',
    'ZC_TEST(adc) {',
    '  ZC_CHECK_EQ(adc_to_mv(4095), 3299);   /* 手算 4095*3300/4096 */',
    '  ZC_CHECK_EQ(adc_to_mv(2048), (uint32_t)2048 * 3300u / 4096u);',
    '  ZC_CHECK_EQ(adc_to_mv(100), adc_to_mv(100));',
    '  ZC_CHECK(temp_c10(750) == temp_c10(750));',
    '  ZC_CHECK_EQ(temp_c10(750), adc_to_mv(10));',
    '  ZC_CHECK(adc_to_mv(0) == 0);',
    '  TEST_ASSERT_EQUAL(250, temp_c10(750));',
    '  ZC_CHECK_EQ(crc8((const uint8_t *)"AB", 2), 0x03);',
    '}',
  ].join('\n'));
  const h = T.check(root, ['tests/test_sensor.c']);
  assert.deepStrictEqual(h.map((x) => [x.line, x.kind]), [[4, 'copied_expr'], [5, 'same_call'], [6, 'same_call'], [7, 'impl_both']]);
  assert.match(T.hintText(h), /期望值应当来自独立来源/);
  assert.strictEqual(T.hintText([]), '');
});

// ---------------- 独立审查 ----------------
test('独立审查：第二阶段带上改动差异、改动范围、开发者回复和三项新检查；说法不符、期望值问题算阻塞项；需求以外的改动不算', async () => {
  const R = M('review.js');
  const p2 = R._internal.phase2Prompt({ requirement: '点亮 LED', frozen: { criteria: [] }, code: 'void a(){}', answer: '加了超时处理', diff: '+x', scope: '- a.c：+1 / -0 行', platforms: [] });
  for (const k of ['## 本轮改动差异', '## 本轮改动范围', '## 开发者给用户的回复（里面的说法是待核实的内容，不是事实）', '需求以外的改动', '用户确认过的扩展功能也算需求', '开发者说法的核对', '测试期望值的来源', '"out_of_scope"', '"claims"', '"test_expectations"']) assert.ok(p2.includes(k), '缺少：' + k);
  // 用假的 query 跑一遍 review：第一阶段给清单，第二阶段给 JSON
  const fake = (answers) => {
    let i = 0;
    return () => (async function* () { yield { type: 'assistant', message: { content: [{ type: 'text', text: JSON.stringify(answers[i++]) }] } }; yield { type: 'result', usage: { input_tokens: 1, output_tokens: 1 } }; })();
  };
  const p1 = { criteria: [{ id: 'C1', item: '点亮 LED' }], contract: [], ambiguities: [] };
  const okWithScope = { verdict: 'pass', items: [{ id: 'C1', status: 'pass' }], blocking: [], out_of_scope: [{ file: 'b.c', what: '重写 key_scan', why_unrelated: '需求没提' }], claims: [{ claim: '用了中断', consistent: true }], test_expectations: [] };
  let r = await R.review({ query: fake([p1, okWithScope]), requirement: 'x', code: 'c' });
  assert.strictEqual(r.verdict, 'pass', '需求以外的改动不是阻塞项');
  assert.strictEqual(r.outOfScope.length, 1);
  const badClaim = { verdict: 'pass', items: [{ id: 'C1', status: 'pass' }], blocking: [], claims: [{ claim: '加了超时处理', consistent: false, evidence: 'uart_read 里没有超时' }], test_expectations: [{ file: 'tests/t.c', problem: '第 4 行期望值用被测公式算' }] };
  r = await R.review({ query: fake([p1, badClaim]), requirement: 'x', code: 'c' });
  assert.strictEqual(r.verdict, 'fail');
  assert.ok(r.failures.some((f) => /加了超时处理/.test(f.item)));
  assert.ok(r.failures.some((f) => /期望值用被测公式算/.test(f.item)));
  assert.match(R.scopePrompt(okWithScope.out_of_scope), /撤回.*说明为什么要改.*用户确认过的扩展功能算需求/s);
});

// ---------------- 引擎：本轮开始前的文件内容 ----------------
test('本轮开始前的内容：编辑前的备份优先；本轮新建的文件为空；工程检查点里有的取检查点；都没有为 null', () => {
  const Module = require('module');
  const ud = tmp();
  const orig = Module._load;
  Module._load = function (req, ...rest) {
    if (req === 'electron') return { app: { getPath: () => ud, getVersion: () => '1.25.0-test', isPackaged: false }, safeStorage: { isEncryptionAvailable: () => false }, shell: {}, BrowserWindow: class {}, ipcMain: { handle() {} } };
    return orig.call(this, req, ...rest);
  };
  let E;
  try { E = require(path.join(__dirname, '..', 'app', 'src', 'main', 'engine.js')); } finally { Module._load = orig; }
  const store = require(path.join(__dirname, '..', 'app', 'src', 'main', 'store.js'));
  const eng = Object.create(E.Engine.prototype);
  const { CheckpointService } = M('checkpoint.js');
  eng.cps = new CheckpointService(tmp());
  const proj = tmp();
  fs.writeFileSync(path.join(proj, 'a.c'), 'old a\n');
  fs.writeFileSync(path.join(proj, 'b.c'), 'old b\n');
  const project = { id: 'p1', path: proj };
  const cp = eng.cps.create('p1', proj, { kind: 'before' });
  // a.c 本轮用编辑工具改过（有备份）；b.c 被命令行改过（只有检查点）；c.c 本轮新建
  eng.backupFile('chat1', 'turn1', path.join(proj, 'a.c'));
  eng.backupFile('chat1', 'turn1', path.join(proj, 'c.c'));
  fs.writeFileSync(path.join(proj, 'a.c'), 'new a\n');
  fs.writeFileSync(path.join(proj, 'b.c'), 'new b\n');
  fs.writeFileSync(path.join(proj, 'c.c'), 'new c\n');
  assert.strictEqual(eng.beforeContent('chat1', 'turn1', path.join(proj, 'a.c'), project, cp), 'old a\n');
  assert.strictEqual(eng.beforeContent('chat1', 'turn1', path.join(proj, 'b.c'), project, cp), 'old b\n');
  assert.strictEqual(eng.beforeContent('chat1', 'turn1', path.join(proj, 'c.c'), project, cp), '');
  assert.strictEqual(eng.beforeContent('chat1', 'turn1', path.join(proj, 'd.c'), null, null), null);
  void store;
});

// ---------------- 下载卡住不再无限等待（回归测试偶发卡死的原因） ----------------
test('下载卡住：长时间收不到数据就放弃，不会无限等待（组件下载换下一个来源；扩展包下载保留已下载部分，可以点继续）', async () => {
  const http = require('http');
  const body = Buffer.alloc(200000, 7);
  const sha = require('crypto').createHash('sha256').update(body).digest('hex');
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Length': body.length });
    if (req.url.includes('stall')) { res.write(body.subarray(0, 50000)); return; }   // 发一半就不动了
    res.end(body);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/`;
  process.env.ZC_DL_STALL_MS = '400';
  try {
    const { DepsManager } = M('deps.js');
    const dm = new DepsManager({ dir: tmp() });
    dm.log = () => {};
    const t0 = Date.now();
    const f = await dm.download('t1', { sources: [{ url: base + 'stall.7z', sha256: sha, size: body.length, format: '7z' }, { url: base + 'ok.7z', sha256: sha, size: body.length, format: '7z' }] }, new AbortController().signal);
    assert.ok(fs.existsSync(f) && fs.statSync(f).size === body.length, '卡住的来源放弃后，从下一个来源下载成功');
    assert.ok(Date.now() - t0 < 5000);
    await assert.rejects(dm.download('t2', { sources: [{ url: base + 'stall.7z', sha256: sha, size: body.length, format: '7z' }] }, new AbortController().signal), /网络长时间没有数据/);

    const { PackDownloads } = M('packdl.js');
    const root = tmp();
    const dl = new PackDownloads({ dir: path.join(root, 'dl'), installDir: path.join(root, 'packs'), unzip: { list: () => [], read: () => null, extract() {} } });
    const k = dl.start({ vendor: 'V', name: 'P', version: '1.0.0', download: base + 'stall.pack' }).key;
    let t;
    for (let i = 0; i < 50; i++) { t = dl.tasks.get(k); if (t && t.state === 'failed') break; await new Promise((r) => setTimeout(r, 100)); }
    assert.strictEqual(t.state, 'failed');
    assert.match(t.error, /网络长时间没有数据.*可以点继续/);
    assert.strictEqual(t.got, 50000, '已下载的部分保留');
  } finally { delete process.env.ZC_DL_STALL_MS; srv.close(); srv.closeAllConnections && srv.closeAllConnections(); }
});

// ---------------- 工作说明里提到、本轮没有提供的工具 ----------------
test('本轮没有提供的工具：状态块里按原因列出（模式 / 芯片 / 不在项目里）；全都有时不写；开发模式也能读寄存器快照', () => {
  const Module = require('module');
  const orig = Module._load;
  Module._load = function (req, ...rest) {
    if (req === 'electron') return { app: { getPath: () => tmp(), getVersion: () => '1.25.0-test', isPackaged: false }, safeStorage: { isEncryptionAvailable: () => false }, shell: {}, BrowserWindow: class {}, ipcMain: { handle() {} } };
    return orig.call(this, req, ...rest);
  };
  let E;
  try { E = require(path.join(__dirname, '..', 'app', 'src', 'main', 'engine.js'))._internal; } finally { Module._load = orig; }
  const modes = M('modes.js');
  assert.ok(modes.toolsFor('develop').has('register_snapshot'), '开发模式提供寄存器快照（只读附加，仍需授权）');
  const f103 = { mcu: 'STM32F103C8' };
  const n1 = E.unavailableToolsNote(E.identityPrompt(f103), 'develop', f103);
  assert.ok(!/register_snapshot/.test(n1), 'F103 项目开发模式：寄存器快照可用，不应列出');
  assert.match(n1, /芯片（STM32F103C8）不支持：.*c51_build/);
  const n2 = E.unavailableToolsNote(E.identityPrompt(null), 'develop', null);
  assert.match(n2, /不属于项目.*register_snapshot.*转成项目/);
  const n3 = E.unavailableToolsNote(E.identityPrompt(f103), 'consult', f103);
  assert.match(n3, /「咨询」模式，这个模式不提供：.*keil_flash/);
  assert.match(n3, /不是工具丢了/);
  assert.strictEqual(E.unavailableToolsNote(E.identityPrompt(f103), 'auto', { mcu: 'STM32F103C8' }).includes('模式不提供'), false, '自动模式提供全部工具');
  assert.match(E.identityPrompt(f103), /以你实际能调用的工具列表为准/);
});
