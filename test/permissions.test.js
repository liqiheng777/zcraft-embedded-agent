/** 会话授权（任务书 008）：同类工具归并、范围（工程文件夹 / 串口 / 烧录目标）、越界重新询问、撤销立即生效、1.6.0 迁移 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Permissions, categoryOf } = require('../app/src/main/permissions');

function fakeStore() {
  const chats = new Map(); const projects = new Map();
  return {
    getChat: (id) => (chats.has(id) ? JSON.parse(JSON.stringify(chats.get(id))) : null),
    saveChat: (c) => { chats.set(c.id, JSON.parse(JSON.stringify(c))); return c; },
    getProject: (id) => projects.get(id) || null,
    _p: projects, _c: chats,
  };
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-perm-'));
const proj = { id: 'p1', name: '点灯', path: path.join(root, 'proj') };
const other = path.join(root, 'other');
fs.mkdirSync(path.join(proj.path, 'User'), { recursive: true });
fs.mkdirSync(other, { recursive: true });
fs.symlinkSync(other, path.join(proj.path, 'link-out'));
const ctx = { project: proj, cwd: proj.path };

test('同类文件修改工具归为一类：允许过 Edit 后 Write / MultiEdit / NotebookEdit 在同一工程内不再询问', () => {
  const st = fakeStore(); st.saveChat({ id: 'c1' });
  const P = new Permissions(st);
  assert.deepStrictEqual(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].map(categoryOf), ['file_edit', 'file_edit', 'file_edit', 'file_edit']);
  assert.strictEqual(P.match('c1', 'Write', { file_path: path.join(proj.path, 'User', 'a.c') }, ctx), null);
  P.grant('c1', 'Edit', { file_path: path.join(proj.path, 'User', 'main.c') }, ctx);
  for (const t of ['Edit', 'Write', 'MultiEdit']) assert.ok(P.match('c1', t, { file_path: path.join(proj.path, 'User', 'new.c') }, ctx), t);
  assert.ok(P.match('c1', 'NotebookEdit', { notebook_path: 'User/x.ipynb' }, ctx), '相对路径按工程目录解析');
  assert.strictEqual(categoryOf('PowerShell'), categoryOf('Bash'));
});

test('越界：工程文件夹外的路径、..、指向外部的符号链接仍然询问', () => {
  const st = fakeStore(); st.saveChat({ id: 'c1' });
  const P = new Permissions(st);
  P.grant('c1', 'Edit', { file_path: path.join(proj.path, 'main.c') }, ctx);
  assert.strictEqual(P.match('c1', 'Write', { file_path: path.join(other, 'x.c') }, ctx), null);
  assert.strictEqual(P.match('c1', 'Write', { file_path: path.join(proj.path, '..', 'other', 'x.c') }, ctx), null);
  assert.strictEqual(P.match('c1', 'Write', { file_path: path.join(proj.path, 'link-out', 'x.c') }, ctx), null, '符号链接指向工程外');
});

test('硬件目标变化重新询问：串口换端口、烧录换 Target 或工程文件', () => {
  const st = fakeStore(); st.saveChat({ id: 'c1' });
  const P = new Permissions(st);
  P.grant('c1', 'mcp__zcraft__serial_send', { port: 'COM3', data: 'AT' }, ctx);
  assert.ok(P.match('c1', 'mcp__zcraft__serial_send', { port: 'COM3', data: 'AT+RST' }, ctx));
  assert.strictEqual(P.match('c1', 'mcp__zcraft__serial_send', { port: 'COM5', data: 'AT' }, ctx), null);
  P.grant('c1', 'mcp__zcraft__keil_flash', { project: 'demo.uvprojx', target: 'Debug' }, ctx, { count: 5 });   // 1.7.0：烧录按次数授权
  assert.ok(P.match('c1', 'mcp__zcraft__keil_flash', { project: 'demo.uvprojx', target: 'Debug' }, ctx));
  assert.strictEqual(P.match('c1', 'mcp__zcraft__keil_flash', { project: 'demo.uvprojx', target: 'Release' }, ctx), null);
  assert.strictEqual(P.match('c1', 'mcp__zcraft__keil_flash', { project: 'other.uvprojx', target: 'Debug' }, { project: { ...proj, id: 'p2' }, cwd: proj.path }), null);
});

test('跨聊天不共享；撤销后下一次调用立即重新询问；持久化在聊天里（重启后仍有效）', () => {
  const st = fakeStore(); st.saveChat({ id: 'c1' }); st.saveChat({ id: 'c2' });
  const P = new Permissions(st);
  const g = P.grant('c1', 'Bash', { command: 'make' }, ctx);
  assert.ok(P.match('c1', 'Bash', { command: 'ls' }, ctx));
  assert.strictEqual(P.match('c2', 'Bash', { command: 'ls' }, ctx), null, '另一个聊天不受影响');
  const P2 = new Permissions(st);   // 模拟重启：新实例从聊天记录读取
  assert.ok(P2.match('c1', 'Bash', { command: 'ls' }, ctx));
  assert.strictEqual(P2.view('c1')[0].name, '执行命令');
  assert.match(P2.view('c1')[0].label, /危险命令仍会被拦截/);
  assert.ok(P2.revoke('c1', g.id));
  assert.strictEqual(P2.match('c1', 'Bash', { command: 'ls' }, ctx), null);
});

test('同一类别同一范围重复授权只保留一条', () => {
  const st = fakeStore(); st.saveChat({ id: 'c1' });
  const P = new Permissions(st);
  P.grant('c1', 'Edit', { file_path: path.join(proj.path, 'a.c') }, ctx);
  P.grant('c1', 'Write', { file_path: path.join(proj.path, 'b.c') }, ctx);
  assert.strictEqual(P.view('c1').length, 1);
});

test('1.6.0 按工具名保存的 alwaysAllow 自动迁移为类别授权（范围取聊天的项目）', () => {
  const st = fakeStore(); st._p.set('p1', proj);
  st.saveChat({ id: 'c1', projectId: 'p1', alwaysAllow: ['Write', 'Edit', 'mcp__zcraft__keil_build'] });
  const P = new Permissions(st);
  const v = P.view('c1');
  assert.deepStrictEqual(v.map((x) => x.category).sort(), ['build', 'file_edit']);
  assert.ok(v.every((x) => x.source === 'migrated_1.6'));
  assert.deepStrictEqual(st.getChat('c1').alwaysAllow, []);
  assert.ok(P.match('c1', 'MultiEdit', { file_path: path.join(proj.path, 'x.c') }, ctx));
  assert.strictEqual(P.match('c1', 'Write', { file_path: path.join(other, 'x.c') }, ctx), null, '迁移后同样受范围限制');
});

test('引擎源码：危险命令检查在授权之前；模式限制在授权之前；不再使用按工具名的 alwaysAllow', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'engine.js'), 'utf8');
  const i = s.indexOf('const canUseTool = async');
  const body = s.slice(i, i + 6000);
  assert.ok(body.indexOf('modes.modeDenies') < body.indexOf('this.perms.match'), '模式限制优先');
  assert.ok(body.indexOf('DANGEROUS.some') < body.indexOf('this.perms.match'), '危险命令拦截优先');
  assert.doesNotMatch(s, /alwaysAllow\.has\(/);
});

test('烧录按次数授权：允许 N 次，每次烧录扣 1 次，用完失效并提示重新申请；不能无限次', () => {
  const st = fakeStore(); st.saveChat({ id: 'cq' });
  const P = new Permissions(st);
  assert.throws(() => P.grant('cq', 'mcp__zcraft__gcc_flash', {}, ctx), /次数/, '烧录不能"一直允许"');
  const g = P.grant('cq', 'mcp__zcraft__gcc_flash', {}, ctx, { count: 3, source: 'user_quota' });
  assert.strictEqual(g.remaining, 3);
  assert.strictEqual(P.consume('cq', g.id), 2, '授权时的这一次烧录用掉 1 次');
  assert.ok(P.match('cq', 'mcp__zcraft__keil_flash', {}, ctx), 'Keil / GCC 下载属于同一类，同一项目共用次数');
  assert.strictEqual(P.flashLeft('cq', 'p1'), 2);
  assert.strictEqual(P.consume('cq', g.id), 1);
  assert.strictEqual(P.consume('cq', g.id), 0);
  assert.strictEqual(P.match('cq', 'mcp__zcraft__gcc_flash', {}, ctx), null, '用完后再烧录要重新申请');
  assert.deepStrictEqual(P.flashUsedUp('cq').granted, 3);
  assert.strictEqual(P.view('cq').length, 0);
  assert.strictEqual(P.grant('cq', 'mcp__zcraft__gcc_flash', {}, ctx, { count: 99 }).remaining, 20, '一次最多 20 次');
  assert.strictEqual(P.flashUsedUp('cq'), null, '重新授权后清除"已用完"提示');
  assert.match(P.view('cq')[0].label, /还剩 20 次/);
  assert.strictEqual(P.match('cq', 'mcp__zcraft__gcc_flash', {}, { project: { ...proj, id: 'p2' }, cwd: proj.path }), null, '别的项目不能用');
});
