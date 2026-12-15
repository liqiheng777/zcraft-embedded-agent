'use strict';
// 评测专用开关：正常使用时完全不生效；只有 ZCRAFT_EVAL_MODE=1 时消融和隔离才起作用
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const MOD = path.join(__dirname, '..', 'app', 'src', 'main', 'evalmode.js');
const AF = path.join(__dirname, '..', 'app', 'src', 'main', 'autofix.js');
const NAMES = ['chip_info', 'example_search', 'manual_read', 'gcc_build', 'serial_log', 'calc_timer', 'hardware_ask', 'progress_update', 'case_search'];

function probe(env) {
  const code = `const E=require(${JSON.stringify(MOD)});const {AutoFixGuard}=require(${JSON.stringify(AF)});
    const g=new AutoFixGuard(E.autofixOptions());const a=g.after({ok:false,message:'x'});
    console.log(JSON.stringify({d:E.describe(),kb:E.off('kb'),hid:E.hiddenTools(${JSON.stringify(NAMES)}),stop:a.stop,
      blk:E.blocked('WebFetch',{url:'https://github.com/Ecro/embedeval'}),blkRead:E.blocked('Read',{file_path:'/x/embedeval'})}))`;
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) if (k.startsWith('ZCRAFT_EVAL')) delete clean[k];
  return JSON.parse(execFileSync(process.execPath, ['-e', code], { env: { ...clean, ...env } }).toString());
}

test('没有评测环境变量时：不隐藏工具、自动修复照常 5 次、不拦截任何访问', () => {
  const r = probe({});
  assert.deepStrictEqual(r.d, { eval_mode: false, ablate: [], block: [] });
  assert.deepStrictEqual(r.hid, []);
  assert.strictEqual(r.kb, false);
  assert.strictEqual(r.stop, false);
  assert.strictEqual(r.blk, '');
});

test('只设消融开关、没有 ZCRAFT_EVAL_MODE=1 时同样不生效', () => {
  const r = probe({ ZCRAFT_EVAL_ABLATE: 'kb,autofix,embtools', ZCRAFT_EVAL_BLOCK: 'embedeval' });
  assert.deepStrictEqual(r.hid, []);
  assert.strictEqual(r.stop, false);
  assert.strictEqual(r.blk, '');
});

test('评测模式 + kb：隐藏知识类工具，保留编译和交互工具', () => {
  const r = probe({ ZCRAFT_EVAL_MODE: '1', ZCRAFT_EVAL_ABLATE: 'kb' });
  assert.strictEqual(r.kb, true);
  for (const n of ['case_search', 'chip_info', 'example_search', 'manual_read']) assert.ok(r.hid.includes(n), n);
  assert.ok(!r.hid.includes('gcc_build') && !r.hid.includes('hardware_ask'));
});

test('评测模式 + embtools：隐藏编译 / 串口 / 计算器，保留知识类和交互工具', () => {
  const r = probe({ ZCRAFT_EVAL_MODE: '1', ZCRAFT_EVAL_ABLATE: 'embtools' });
  assert.deepStrictEqual(r.hid.sort(), ['calc_timer', 'gcc_build', 'serial_log']);
});

test('评测模式 + autofix：编译失败 1 次即停止', () => {
  const r = probe({ ZCRAFT_EVAL_MODE: '1', ZCRAFT_EVAL_ABLATE: 'autofix' });
  assert.strictEqual(r.stop, true);
});

test('评测隔离：只拦截联网 / 命令行中的题库关键词', () => {
  const r = probe({ ZCRAFT_EVAL_MODE: '1', ZCRAFT_EVAL_BLOCK: 'embedeval' });
  assert.match(r.blk, /评测隔离/);
  assert.strictEqual(r.blkRead, '');
});
