'use strict';
// 任务书 010：自动修复边界由程序强制（不依赖模型自觉）
const test = require('node:test');
const assert = require('node:assert');
const { AutoFixGuard, needUser } = require('../app/src/main/autofix');
const fail = (msg, file = 'User/main.c', line = 3) => ({ ok: false, diagnostics: [{ severity: 'error', file, line, message: msg }] });

test('普通编译错误：可以继续修，成功后计数清零', () => {
  const g = new AutoFixGuard();
  let l = g.after(fail("'LED' undeclared"));
  assert.strictEqual(l.stop, false);
  assert.match(l.instruction, /还可以失败 4 次/);
  l = g.after(fail("expected ';' before '}' token", 'User/led.c', 9));
  assert.strictEqual(l.failed_in_a_row, 2);
  assert.strictEqual(g.after({ ok: true }).ok, true);
  assert.strictEqual(g.after(fail('x')).failed_in_a_row, 1);
  assert.ok(g.before().allowed);
});

test('同样的错误连续 3 次：停止，之后本轮拒绝再编译', () => {
  const g = new AutoFixGuard();
  g.after(fail("'LED' undeclared", 'User/main.c', 3));
  g.after(fail("'LED' undeclared", 'User/main.c', 4));   // 行号变化但错误相同（数字被归一化）
  const l = g.after(fail("'LED' undeclared", 'User/main.c', 5));
  assert.strictEqual(l.stop, true);
  assert.match(l.reason, /连续出现 3 次/);
  assert.match(l.instruction, /不要为了编译通过而删除功能/);
  const b = g.before();
  assert.strictEqual(b.allowed, false);
  assert.match(b.message, /等用户回复后再继续/);
});

test('不同错误累计失败 5 次：停止', () => {
  const g = new AutoFixGuard();
  for (let i = 1; i <= 4; i++) assert.strictEqual(g.after(fail('error ' + 'abcd'[i - 1])).stop, false);
  const l = g.after(fail('error e'));
  assert.strictEqual(l.stop, true);
  assert.match(l.reason, /连续编译失败 5 次/);
});

test('缺芯片库头文件 / 超出容量 / 缺工具：第一次就停下来问用户', () => {
  assert.match(needUser(fail('stm32f10x.h: No such file or directory')), /芯片厂商的库文件/);
  assert.match(needUser({ ok: false, diagnostics: [{ severity: 'error', message: '程序超出芯片容量 1204 字节' }] }), /超出芯片容量/);
  assert.match(needUser({ ok: false, message: '没有找到 arm-none-eabi-gcc', missing_deps: ['arm-gcc'] }), /缺少编译工具/);
  assert.strictEqual(needUser(fail("'LED' undeclared")), '');
  const g = new AutoFixGuard();
  const l = g.after(fail('stm32f10x.h: No such file or directory', 'User/main.c', 1));
  assert.strictEqual(l.stop, true);
  assert.strictEqual(g.before().allowed, false);
});

test('硬件闭环：硬件 / 连接问题第一次就停；下载成功后要求读串口验证；单轮下载有上限', () => {
  const g = new AutoFixGuard();
  let l = g.afterFlash({ ok: true });
  assert.strictEqual(l.stop, false);
  assert.match(l.instruction, /serial_log/);
  l = g.afterFlash({ ok: false, reason: 'no_probe' });
  assert.strictEqual(l.stop, true);
  assert.match(l.reason, /没有检测到调试器/);
  assert.strictEqual(g.beforeFlash().allowed, false);
  assert.strictEqual(g.before().allowed, false, '停止后本轮也不能再编译');

  const h = new AutoFixGuard();
  for (let i = 0; i < 6; i++) { assert.ok(h.beforeFlash().allowed); h.afterFlash({ ok: true }); }
  assert.strictEqual(h.beforeFlash().allowed, false, '单轮下载 6 次后停止');

  const u = new AutoFixGuard();
  assert.strictEqual(u.afterFlash({ ok: false, reason: 'unknown' }).stop, false);
  assert.strictEqual(u.afterFlash({ ok: false, reason: 'unknown' }).stop, true, '原因不明的下载失败连续 2 次停止');
});

test('硬件闭环：运行结果连续 3 次相同且不符合预期就停止；通过后计数清零', () => {
  const g = new AutoFixGuard();
  const bad = { pass: false, received: ['T=0.0', 'T=0.0'] };
  assert.strictEqual(g.afterVerify(bad).stop, false);
  assert.strictEqual(g.afterVerify({ pass: true }).verify_ok, true);
  assert.strictEqual(g.afterVerify(bad).stop, false);
  assert.strictEqual(g.afterVerify({ pass: false, received: ['T=1.0'] }).same_result_in_a_row, 1, '输出变化了（数字归一化后仍算同类）');
  g.afterVerify(bad); g.afterVerify(bad);
  const l = g.afterVerify(bad);
  assert.strictEqual(l.stop, true);
  assert.match(l.reason, /连续 3 次相同/);
});
