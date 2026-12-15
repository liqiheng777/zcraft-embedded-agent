'use strict';
// 1.30.1：授权卡片的大白话说明（不把参数 JSON、代码摊开给用户看）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ud-'));
const stub = { app: { getPath: () => UD, getVersion: () => '1.30.1-test' }, safeStorage: { isEncryptionAvailable: () => false }, shell: { openPath: async () => '' } };
const orig = Module._load;
Module._load = function (req, ...rest) { return req === 'electron' ? stub : orig.call(this, req, ...rest); };
const M = (n) => require(path.join(__dirname, '..', 'app', 'src', 'main', n));
const E = M('permexplain');
const { AUTO_ALLOW, TOOL_LABELS } = M('tools');

const SAMPLE = {
  mcp__zcraft__keil_flash: {}, mcp__zcraft__gcc_flash: {}, mcp__zcraft__c51_flash: { port: 'COM3' }, mcp__zcraft__arduino_upload: {},
  mcp__zcraft__chip_pack_install: { pack: 'stm32g0' }, mcp__zcraft__serial_send: { data: 'LED ON' }, mcp__zcraft__serial_test: { send: 'VER?', expect: 'VER' },
  mcp__zcraft__driver_install: { id: 'ds18b20', dest: 'Drivers' }, mcp__zcraft__doc_export: { title: '说明书', content: 'x', format: 'pdf' },
  mcp__zcraft__example_start: { id: 'f1-uart' }, mcp__zcraft__code_generate: { peripherals: [{ type: 'uart', inst: 'USART1' }] },
  mcp__zcraft__debug_start: { mode: 'attach' }, mcp__zcraft__rtt_log: { action: 'start' }, mcp__zcraft__register_snapshot: { peripherals: ['RCC'] },
  mcp__zcraft__run_saved_tests: {},
  Write: { file_path: '/p/Src/main.c', content: 'int main(void) { return 0; }\n' },
  Edit: { file_path: '/p/Src/main.c', old_string: 'a', new_string: 'b' },
  MultiEdit: { file_path: '/p/Src/main.c', edits: [{ old_string: 'a', new_string: 'b' }] },
  Bash: { command: 'rm -rf build && make', description: 'Clean and rebuild' },
  PowerShell: { command: 'Remove-Item -Recurse build' },
  WebFetch: { url: 'https://example.com/ds.pdf' },
};

test('每个会弹授权的工具都有大白话说明：标题 + 一句话，看得见的部分没有 JSON、没有代码', () => {
  const need = Object.keys(TOOL_LABELS).filter((t) => !AUTO_ALLOW.includes(t.replace('mcp__zcraft__', '')) && !AUTO_ALLOW.includes(t)).concat(['Write', 'Edit', 'MultiEdit', 'Bash', 'PowerShell', 'WebFetch']);
  assert.ok(need.length >= 20, String(need.length));
  const { _internal } = M('engine');
  for (const t of need) {
    assert.ok(SAMPLE[t], `${t} 没有测试样例：新加的授权工具要在 permexplain.js 里写说明，并在这里加样例`);
    const label = TOOL_LABELS[t] || '';
    const sum = _internal.summarizeInput ? _internal.summarizeInput(t, SAMPLE[t], '/p') : {};
    const ex = E.explain(t, SAMPLE[t], { cwd: '/p', sum, label });
    assert.ok(ex.title && /[一-鿿]/.test(ex.title), `${t}：标题要是中文 ${ex.title}`);
    assert.ok(ex.what && /[一-鿿]/.test(ex.what), `${t}：要有中文说明`);
    const visible = [ex.title, ex.what, ex.impact].join(' ');
    assert.ok(!/[{}[\]"]/.test(visible.replace(/“[^”]*”/g, '')), `${t}：看得见的部分不能有 JSON：${visible}`);
    assert.ok(!/mcp__|_[a-z]+\(|=>|;\s*$/.test(visible), `${t}：不能出现工具名或代码：${visible}`);
    assert.ok(['low', 'normal', 'high'].includes(ex.risk));
    for (const d of ex.details || []) assert.ok(d.label && /查看|预览|说明/.test(d.label), `${t}：折叠区要有"查看…"标签`);
  }
});

test('命令翻成大白话：每一步都看，风险最高的一步当标题（不能把删除藏在后面）', () => {
  const D = E.describeCommand;
  assert.deepStrictEqual([D('ls && rm -rf build').title, D('ls && rm -rf build').risk], ['删除文件夹', 'high']);
  assert.strictEqual(D('cd /p && make -j4').title, '编译程序');
  assert.strictEqual(D('git reset --hard HEAD~1').risk, 'high');
  assert.strictEqual(D('git status').risk, 'low');
  assert.strictEqual(D('make && openocd -f a.cfg -c "program a.elf"').title, '下载程序到芯片');
  assert.match(D('make && openocd -f a.cfg').what, /另外还会：编译程序/);
  assert.strictEqual(D('pip install pyserial').what, '安装软件包：pyserial');
  assert.strictEqual(D('python tools/gen.py').what, '运行脚本 gen.py');
  assert.strictEqual(D('Remove-Item -Recurse old').title, '删除文件夹');
  const b = E.explain('Bash', { command: 'rm -rf build && make', description: 'Clean and rebuild' }, { cwd: '/p' });
  assert.strictEqual(b.title, '执行命令：删除文件夹');
  assert.ok(!/Clean and rebuild/.test(b.what), 'AI 的英文说明不放在正文，放进折叠区');
  assert.ok(b.details.some((d) => d.kind === 'code' && /rm -rf build/.test(d.text)), '原命令在折叠区');
  const c = E.explain('Bash', { command: 'make', description: '编译固件，看看有没有警告' }, { cwd: '/p' });
  assert.match(c.what, /AI 的说明：编译固件/);
});

test('文件修改：写明哪个文件、改了几行、可以撤销；代码改动只在折叠区', () => {
  const e = E.explain('Edit', { file_path: '/p/Src/main.c', old_string: 'a\nb', new_string: 'a\nc\nd' }, { cwd: '/p' });
  assert.strictEqual(e.title, '修改文件 main.c');
  assert.match(e.what, /Src\/main\.c.*新增 2 行、删掉 1 行/);
  assert.match(e.impact, /撤销/);
  assert.strictEqual(e.details[0].kind, 'diff');
  const w = E.explain('Write', { file_path: '/p/a.c', content: 'x\ny\n' }, { cwd: '/p' });
  assert.match(w.what, /（2 行）/, '末尾换行不算一行');
  const s = E.explain('mcp__zcraft__serial_send', { data: '01 03 00 00', hex: true });
  assert.match(s.what, /4 字节的十六进制数据/);
  const f = E.explain('mcp__zcraft__gcc_flash', {}, { label: '下载程序到芯片（内置烧录工具）' });
  assert.strictEqual(f.risk, 'high');
  assert.match(f.impact, /擦掉芯片里原来的程序/);
});

test('界面：授权卡片先显示说明，具体内容默认折叠，不再把参数 JSON 摊开', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'renderer', 'js', 'chat.js'), 'utf8');
  const fn = src.slice(src.indexOf('  permEl(p) {'), src.indexOf('  permEl(p) {') + 2500);
  assert.match(fn, /perm-what/);
  assert.match(fn, /<details class="perm-more">/);
  assert.ok(!/JSON\.stringify\(i, null, 2\)/.test(src), '不能再把参数 JSON 直接显示出来');
  const fb = src.slice(src.indexOf('  permFallback(p) {'), src.indexOf('  permEl(p) {'));
  assert.ok(/查看参数/.test(fb), '老记录没有说明时，参数逐项列在折叠区');
});

test('提示词：调用命令时 description 要写中文大白话（显示在授权卡片上）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'engine.js'), 'utf8');
  assert.match(src, /description 参数用一句中文大白话写清楚这条命令要做什么、为什么要做/);
});
