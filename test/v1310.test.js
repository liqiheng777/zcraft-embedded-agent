'use strict';
// 1.31.0：防原地打转（升级式）、任务中随时发消息、图片直接交给模型、成本优化（固定前缀 / 清理旧工具结果 / 中途自动压缩 / 查资料子任务）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Module = require('module');

const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ud-'));
const stub = { app: { getPath: () => UD, getVersion: () => '1.31.0-test', isPackaged: false }, safeStorage: { isEncryptionAvailable: () => false }, shell: { openPath: async () => '' }, BrowserWindow: class {} };
const orig = Module._load;
Module._load = function (req, ...rest) { return req === 'electron' ? stub : orig.call(this, req, ...rest); };
const M = (n) => require(path.join(__dirname, '..', 'app', 'src', 'main', n));
const { LoopGuard, failSignature, workflowLimits, isSourcePath } = M('loopguard');
const CE = M('ctxedit');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'engine.js'), 'utf8');
const E = M('engine')._internal;

/* ------------------------------ 防原地打转 ------------------------------ */

const ASSERT_FAIL = (n) => `Exit code 134\nt: t.c:19: main: Assertion \`o.on&&!o.vent' failed.\n/bin/bash: line 1:   ${300 + n} Aborted                 (core dumped) ./t`;
const tweak = (n) => ({ command: `cd /tmp/ct && sed -i 's/now_ms=${60 + n * 10}/now_ms=${70 + n * 10}/' t.c && gcc t.c ../src/ctl.c -o t && ./t`, description: '改时间戳重跑' });

test('打转回放：只改时间戳重跑同一个自测，第 3 次提醒、第 5 次要求先写分析、第 8 次暂停同类命令', () => {
  const g = new LoopGuard({ unattended: true, userText: 'Treat this as one-shot code generation. Do not build a new local harness or spend time on repeated verification loops.' });
  const lv = [];
  let blockedAt = -1;
  for (let n = 1; n <= 30; n++) {
    let deny = g.check('Bash', tweak(n));
    if (deny && /先用文字写出分析/.test(deny)) { g.noteText('分析：断言期望在门重新关上时压缩机打开，但上一帧压力 65 已超过上限，期望本身和需求不一致。'); deny = g.check('Bash', tweak(n)); }
    if (deny) { if (/暂停/.test(deny) && blockedAt < 0) blockedAt = n; continue; }
    const r = g.feed('Bash', tweak(n), ASSERT_FAIL(n), { failed: true });
    if (r) lv.push([n, r.level, r.prompt]);
  }
  assert.deepStrictEqual(lv.map((x) => x.slice(0, 2)), [[3, 'nudge'], [5, 'analysis'], [8, 'block']]);
  assert.ok(blockedAt > 0 && blockedAt <= 9, '第 8 次之后同类命令被拒绝：' + blockedAt);
  assert.match(lv[0][2], /核对测试的预期/, '自测失败、被测代码没变：提示先核对测试预期');
  assert.match(lv[2][2], /无人值守/, '无人值守：整理交付并报告');
  assert.match(lv[0][2], /只做一次/, '带上用户的做法限制');
});

test('失败签名：断言行优先，数字 / 路径归一化；没有失败迹象返回空', () => {
  assert.strictEqual(failSignature(ASSERT_FAIL(1)), failSignature(ASSERT_FAIL(9)));
  assert.match(failSignature(ASSERT_FAIL(1)), /Assertion/);
  assert.strictEqual(failSignature('ALL OK\n12 tests passed'), '');
  assert.strictEqual(failSignature('src/a.c:12:3: error: x undeclared'), failSignature('src/a.c:40:9: error: x undeclared'));
  assert.notStrictEqual(failSignature('error: x undeclared'), failSignature('error: y undeclared'));
});

test('不误伤：正常改代码调试（错误各不相同）不触发', () => {
  const g = new LoopGuard({});
  const errs = ['error: GPIO_Pin_13 undeclared', 'error: conflicting types for led_init', 'undefined reference to `delay_ms`', 'warning only, build ok'];
  errs.forEach((e) => { assert.strictEqual(g.feed('mcp__zcraft__gcc_build', {}, e, {}), null); });
  assert.strictEqual(g.check('mcp__zcraft__gcc_build', {}), '');
});

test('不误伤：每次之间都改了被测源码，同一个错误也不会被暂停（只提醒和要求写分析），到 12 次才暂停', () => {
  let t = 0;
  const g = new LoopGuard({ changedSince: () => (t ? ['Core/Src/main.c'] : []) });
  const out = [];
  for (let n = 1; n <= 12; n++) {
    t = n;   // 每次之间工作目录里都有源码改动
    if (g.check('mcp__zcraft__gcc_build', {})) { g.noteText('分析写在这里，说明为什么换方法以及下一步要验证什么假设。'); }
    const r = g.feed('mcp__zcraft__gcc_build', {}, 'main.c:10: error: expected ; before }', {});
    if (r) out.push([n, r.level]);
  }
  assert.deepStrictEqual(out, [[3, 'nudge'], [5, 'analysis'], [12, 'block']]);
});

test('不误伤：I2C 扫描结果每次不同 / 成功，读串口这类观察工具不计数', () => {
  const g = new LoopGuard({});
  for (let i = 0; i < 10; i++) assert.strictEqual(g.feed('mcp__zcraft__serial_read', {}, 'error: no data yet', {}), null);
  for (let i = 0; i < 10; i++) assert.strictEqual(g.feed('Bash', { command: 'i2cdetect -y 1' }, `found 0x${(0x20 + i).toString(16)}`, {}), null);
  assert.strictEqual(g.check('mcp__zcraft__serial_read', {}), '');
});

test('不误伤：烧录失败两次、第三次成功，计数清零，之后再失败重新从 1 数', () => {
  const g = new LoopGuard({});
  g.feed('mcp__zcraft__gcc_flash', {}, 'Error: No ST-LINK detected', { failed: true });
  g.feed('mcp__zcraft__gcc_flash', {}, 'Error: No ST-LINK detected', { failed: true });
  assert.strictEqual(g.feed('mcp__zcraft__gcc_flash', {}, '{"ok": true, "verified": true}', {}), null);
  assert.strictEqual(g.sigs.size, 0);
  assert.strictEqual(g.feed('mcp__zcraft__gcc_flash', {}, 'Error: No ST-LINK detected', { failed: true }), null);
});

test('用户发来新消息：计数和拦截全部清零', () => {
  const g = new LoopGuard({});
  for (let n = 1; n <= 8; n++) { if (g.check('Bash', tweak(n))) g.noteText('x'.repeat(60)); g.feed('Bash', tweak(n), ASSERT_FAIL(n), { failed: true }); }
  assert.ok(g.check('Bash', tweak(9)));
  g.reset('user');
  assert.strictEqual(g.check('Bash', tweak(9)), '');
});

test('先写分析：没写之前拒绝动作工具（观察工具照常），连续拒绝 3 次后放行避免卡死', () => {
  const g = new LoopGuard({});
  for (let n = 1; n <= 5; n++) g.feed('Bash', { command: 'make test' }, 'FAIL: test_led expected 1 got 0', { failed: true });
  assert.ok(g.needAnalysis);
  assert.strictEqual(g.check('Read', { file_path: 'a.c' }), '');
  assert.match(g.check('Bash', { command: 'make' }), /先用文字写出分析/);
  g.noteText('短');
  assert.match(g.check('Bash', { command: 'make' }), /先用文字写出分析/);
  assert.match(g.check('Bash', { command: 'make' }), /先用文字写出分析/);
  assert.strictEqual(g.check('Bash', { command: 'make' }), '', '第 4 次放行');
});

test('用户的做法限制识别；源码 / 测试文件区分', () => {
  assert.deepStrictEqual(workflowLimits('帮我写个 LED 驱动'), []);
  assert.ok(workflowLimits('只提交一次，不要反复验证').length >= 2);
  assert.ok(isSourcePath('Core/Src/main.c'));
  assert.ok(!isSourcePath('agent_tests/test_led.c'));
  assert.ok(!isSourcePath('tests/t.c'));
  assert.ok(!isSourcePath('build/app.elf'));
});

test('引擎接入：成功 / 失败两条路径都喂给 loopguard，工具调用前检查，用户消息清零，旧的 n===3 逻辑已移除', () => {
  assert.match(SRC, /loopFeed\(tn, input && input\.tool_input, txt, false\)/);
  assert.match(SRC, /loopFeed\(input && input\.tool_name, input && input\.tool_input, txt, true\)/);
  assert.match(SRC, /repeatGuard\.check\(toolName, input\) \|\| loopGuard\.check\(toolName, input\)/);
  assert.match(SRC, /lgRun\.loopGuard\.reset\('user'\)/);
  assert.doesNotMatch(SRC, /if \(n === 3\) \{\s*limC\.repairs\+\+/);
  assert.match(SRC, /严格按限制做/);
});

/* ------------------------------ 任务中随时发消息 / 图片 ------------------------------ */

test('任务进行中发的消息默认送进当前任务（auto → steer），带图片的也一起送进去', () => {
  assert.match(SRC, /if \(running && mode === 'auto'\) mode = 'steer';/);
  assert.match(SRC, /ch\.push\(this\.steerMessage\(chatId, text, ch, images\)\)/);
  assert.match(SRC, /先判断这条消息和当前任务的关系再继续/);
  const chat = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'renderer', 'js', 'chat.js'), 'utf8');
  assert.doesNotMatch(chat, /已送进当前任务，会在下一步采纳/, '不再弹提示');
  assert.doesNotMatch(chat, /已排队：当前任务结束后执行/);
  assert.match(chat, /steerBubble\(b\)/, '显示成普通气泡');
});

test('原生识图：deepseek-flash 默认直接发图片；后台可关；其他模型走旧的识别成文字', () => {
  assert.strictEqual(E.nativeImages({ model: 'deepseek-flash', model_policy: 2 }), true);
  assert.strictEqual(E.nativeImages({}), true);
  assert.strictEqual(E.nativeImages({ model: 'deepseek-flash', model_policy: 2, native_images: false }), false);
  assert.strictEqual(E.nativeImages({ model: 'some-text-model', model_policy: 2 }), false);
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.deepStrictEqual(E.imageBlocks([{ dataUrl: png }, { dataUrl: 'data:text/plain;base64,aGk=' }, { dataUrl: 'data:image/jpg;base64,/9j/4A==' }]), [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/4A==' } },
  ]);
  assert.match(SRC, /content: imageParts\.length \? \[\{ type: 'text', text: prompt \}, \.\.\.imageParts\] : prompt/);
});

/* ------------------------------ 成本优化 ------------------------------ */

test('固定前缀：系统提示只有固定的身份说明，参考案例和计划记录放进本轮状态块', () => {
  assert.match(SRC, /systemPrompt: \{ type: 'preset', preset: 'claude_code', append: identityPrompt\(project\) \}/);
  assert.match(SRC, /String\(recalled\.prompt \|\| ''\)\.trim\(\), String\(planBrief \|\| ''\)\.trim\(\)/);
});

test('中途自动压缩：设置压缩窗口，压缩后重新交回本轮状态，回复里留一行说明', () => {
  assert.match(SRC, /CLAUDE_CODE_AUTO_COMPACT_WINDOW: String\(lim\.compactWindow\)/);
  assert.match(SRC, /input\.source !== 'compact'/);
  assert.match(SRC, /m\.subtype === 'compact_boundary'/);
});

test('查资料子任务：只读工具，按本轮可用的工具过滤', () => {
  const a = E.researchAgents(['doc_search', 'chip_info', 'gcc_build'])['zc-research'];
  assert.ok(a.tools.includes('Read') && a.tools.includes('mcp__zcraft__doc_search') && a.tools.includes('mcp__zcraft__chip_info'));
  assert.ok(!a.tools.includes('mcp__zcraft__example_search'), '本轮没有的工具不列');
  assert.ok(!a.tools.some((t) => /^(Bash|PowerShell|Edit|Write|MultiEdit)$|flash|build|serial_send/.test(t)), '不能改文件、执行命令、碰硬件');
  assert.match(a.prompt, /出处/);
});

function convo(nResults, size, extra = {}) {
  const messages = [{ role: 'user', content: '帮我把 USART1 调通' }];
  for (let i = 0; i < nResults; i++) {
    const name = extra.names ? extra.names[i % extra.names.length] : 'Read';
    messages.push({ role: 'assistant', content: [{ type: 'thinking', thinking: 'x', signature: 's' }, { type: 'tool_use', id: 'tu' + i, name, input: { file_path: `/p/f${i}.c` } }] });
    messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu' + i, content: `第 ${i} 个文件\n` + 'int x;\n'.repeat(size / 7) }] });
  }
  return { model: 'deepseek-flash', system: [{ type: 'text', text: 'sys' }], messages };
}

test('清理旧工具结果：没超过阈值不动；超过后清理最近 10 条以外的长结果，配对和思考块不变', () => {
  CE._reset();
  const small = convo(10, 1400);
  assert.strictEqual(CE.apply(small).changed, false);
  CE._reset();
  const big = convo(40, 14000);
  const before = JSON.stringify(big).length;
  const r = CE.apply(big);
  assert.ok(r.changed && r.clearedNow === 30, '清理 40-10=30 条：' + r.clearedNow);
  assert.ok(r.after < r.before / 3);
  assert.ok(JSON.stringify(big).length < before / 3);
  const res = big.messages.filter((m) => m.role === 'user' && Array.isArray(m.content)).map((m) => m.content[0]);
  assert.match(res[0].content, /已清理这条较早的工具结果.*工具：Read；参数：\/p\/f0\.c/);
  assert.match(res[39].content, /第 39 个文件/, '最近的保留');
  assert.ok(big.messages.every((m) => m.role !== 'assistant' || m.content[0].type === 'thinking'), 'AI 自己的内容不动');
});

test('清理是粘性的：下一步请求按同样方式改写，前缀和上一次完全一致（缓存能命中）', () => {
  CE._reset();
  const a = convo(40, 14000);
  CE.apply(a);
  const b = convo(41, 14000);    // 下一步：多了一个工具结果
  const r = CE.apply(b);
  assert.strictEqual(r.clearedNow, 0, '没有新超过阈值时不再清理');
  const pa = JSON.stringify(a.messages);
  const pb = JSON.stringify(b.messages.slice(0, a.messages.length));
  assert.strictEqual(pb, pa, '前缀一致');
});

test('不清理拿不回来的结果：用户回答、串口 / 调试等硬件观测；用户发的图片不动', () => {
  CE._reset();
  const c = convo(30, 14000, { names: ['mcp__zcraft__user_action_request', 'mcp__zcraft__serial_log', 'Read'] });
  c.messages[0] = { role: 'user', content: [{ type: 'text', text: '看这张接线图' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] };
  CE.apply(c);
  const res = c.messages.filter((m) => m.role === 'user' && Array.isArray(m.content) && m.content[0].type === 'tool_result').map((m) => m.content[0]);
  assert.match(res[0].content, /第 0 个文件/, 'user_action_request 保留');
  assert.match(res[1].content, /第 1 个文件/, 'serial_log 保留');
  assert.match(res[2].content, /已清理/, 'Read 清理');
  assert.strictEqual(c.messages[0].content[1].type, 'image');
});

test('本机中转：对话请求按规则改写后转发（content-length 正确）；count_tokens 和关闭时原样转发', async () => {
  CE._reset();
  const got = [];
  const up = http.createServer((req, res) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => { got.push({ url: req.url, len: Number(req.headers['content-length']), body: d }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const P = M('privacy');
  const relay = new P.Relay();
  const send = async (pathName, body) => {
    const x = await relay.ensure(`http://127.0.0.1:${up.address().port}/anthropic`, 'k');
    const data = Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const rq = http.request(x.base_url + pathName, { method: 'POST', headers: { authorization: 'Bearer ' + x.api_key, 'content-type': 'application/json', 'content-length': data.length } }, (rs) => { rs.resume(); rs.on('end', resolve); });
      rq.on('error', reject); rq.end(data);
    });
  };
  try {
    await send('/v1/messages?beta=true', convo(40, 14000));
    assert.strictEqual(got[0].url, '/anthropic/v1/messages?beta=true');
    assert.strictEqual(Buffer.byteLength(got[0].body), got[0].len);
    assert.match(got[0].body, /已清理这条较早的工具结果/);
    await send('/v1/messages/count_tokens', convo(40, 14000));
    assert.doesNotMatch(got[1].body, /已清理/);
    CE._reset();
    await relay.ensure(`http://127.0.0.1:${up.address().port}/anthropic`, 'k', { ctxEdit: false });
    relay.edit = null;
    const x = await new Promise((resolve) => { const b = convo(40, 14000); resolve(b); });
    const data = Buffer.from(JSON.stringify(x));
    await new Promise((resolve, reject) => { const rq = http.request(`http://127.0.0.1:${relay.port}/r/v1/messages`, { method: 'POST', headers: { authorization: 'Bearer ' + relay.token, 'content-length': data.length } }, (rs) => { rs.resume(); rs.on('end', resolve); }); rq.on('error', reject); rq.end(data); });
    assert.doesNotMatch(got[2].body, /已清理/, '后台关闭时不改写');
  } finally { relay.close(); up.close(); }
});

test('不误伤：编译成功的 "0 Error(s)"、grep 出来的 error 字样、成功结果里的普通 error 单词都不算失败', () => {
  const g = new LoopGuard({});
  for (let i = 0; i < 15; i++) assert.strictEqual(g.feed('mcp__zcraft__keil_build', {}, '"ok": true, "summary": "Build target \'App\' ... 0 Error(s), 0 Warning(s)."', {}), null);
  for (let i = 0; i < 15; i++) assert.strictEqual(g.feed('Bash', { command: 'grep -rn "error" Src' }, 'Src/uart.c:40: if (status != HAL_OK) error_handler();\nSrc/main.c:12: void error_handler(void)', {}), null);
  assert.strictEqual(g.sigs.size, 0);
  assert.strictEqual(g.check('mcp__zcraft__keil_build', {}), '');
  // 工具的 JSON 失败结果：同一个原因会被数到
  const h = new LoopGuard({});
  const out = [];
  for (let i = 1; i <= 3; i++) { const r = h.feed('mcp__zcraft__gcc_flash', {}, '{"ok": false, "reason": "no_probe", "message": "没有找到调试器（第 ' + i + ' 次）"}', {}); if (r) out.push(r.level); }
  assert.deepStrictEqual(out, ['nudge']);
});
