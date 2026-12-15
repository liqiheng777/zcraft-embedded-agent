/**
 * Keil 日志解析（V2.1 第 8 节第 1 条）
 * 说明：下列日志样本全部是【构造样本】——按 Keil 已知的输出格式手写，不是真实 Keil 的输出。
 *       拿到真实日志后放入 test/fixtures/keil-real/ 并在这里标记为真实样本。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const iconv = (s) => Buffer.from(new TextEncoder().encode(s));
const K = require('../app/src/main/keillog');

const AC5 = [
  "Build target 'Target 1'",
  'compiling main.c...',
  'User\\main.c(12): error:  #20: identifier "LED" is undefined',
  'User\\main.c(20): warning:  #177-D: variable "x" was declared but never referenced',
  'linking...',
  'Program Size: Code=1024 RO-data=320 RW-data=12 ZI-data=1024  ',
  '".\\Objects\\demo.axf" - 1 Error(s), 1 Warning(s).',
].join('\r\n');

test('【构造】ARMCC5：错误 / 警告带文件和行号，统计与程序大小', () => {
  const r = K.parseLog(AC5);
  assert.deepStrictEqual(r.items.map((i) => [i.file, i.line, i.level]), [['User\\main.c', 12, 'error'], ['User\\main.c', 20, 'warning']]);
  assert.strictEqual(r.errorCount, 1);
  assert.match(r.size, /Code=1024/);
  assert.deepStrictEqual(r.targets, ['Target 1']);
});

test('【构造】AC6（clang 风格）、C51、A51、armlink、BL51 链接错误', () => {
  const r = K.parseLog([
    '../Core/Src/main.c:45:9: error: use of undeclared identifier \'htim3\'',
    '../Core/Src/main.c:50:3: warning: implicit declaration of function \'delay_ms\' is invalid in C99',
    '*** ERROR C141 IN LINE 12 OF main.c: syntax error near \'}\'',
    '*** WARNING C280 IN LINE 3 OF key.c: \'i\': unreferenced local variable',
    '*** ERROR A9 IN LINE 7 OF STARTUP.A51: SYNTAX ERROR',
    '.\\Objects\\demo.axf: Error: L6218E: Undefined symbol OLED_Init (referred from main.o).',
    '*** WARNING L16: UNCALLED SEGMENT, IGNORED FOR OVERLAY PROCESS',
  ].join('\n'));
  const pick = (i) => [i.file, i.line, i.level];
  assert.deepStrictEqual(r.items.map(pick), [
    ['../Core/Src/main.c', 45, 'error'], ['../Core/Src/main.c', 50, 'warning'], ['main.c', 12, 'error'], ['key.c', 3, 'warning'],
    ['STARTUP.A51', 7, 'error'], ['(链接)', 0, 'error'], ['(链接)', 0, 'warning'],
  ]);
  assert.strictEqual(r.items[5].code, 'L6218E');
});

test('【构造】中文路径与空格；GBK 编码的日志能正确解码', () => {
  const text = 'D:\\我的 工程\\用户 代码\\main.c(8): error:  #5: cannot open source input file "oled.h": No such file or directory';
  const gbk = Buffer.from('443a5ced5ced6dc4bfb5c4b9a4b3cc5cd3c3bba720b4fac2eb5c6d61696e2e632838293a206572726f723a2023353a20636f6e6e6f74', 'hex');
  const dec = K.decodeLog(gbk);
  assert.match(dec, /main\.c\(8\): error/);
  assert.strictEqual(K.decodeLog(iconv(text)), text, 'UTF-8 原样保留');
  const r = K.parseLog(text);
  assert.strictEqual(r.items[0].file, 'D:\\我的 工程\\用户 代码\\main.c');
  assert.strictEqual(r.items[0].line, 8);
});

test('【构造】多个 Target：每条错误标出所属 Target，错误数累加', () => {
  const r = K.parseLog([
    "Build target 'Debug'", 'a.c(1): error:  #20: x', '"Debug.axf" - 1 Error(s), 0 Warning(s).',
    "Build target 'Release'", 'b.c(2): warning:  #177-D: y', '"Release.axf" - 0 Error(s), 1 Warning(s).',
  ].join('\n'));
  assert.deepStrictEqual(r.targets, ['Debug', 'Release']);
  assert.deepStrictEqual(r.items.map((i) => i.target), ['Debug', 'Release']);
  assert.strictEqual(r.errorCount, 1);
  assert.match(K.interpret({ code: 2 }, r.items.length ? 'x' : '', {}).result, /有错误/);
});

test('【构造】返回码与日志矛盾：以日志为准；返回码失败但日志 0 错误时判定为不确定', () => {
  const a = K.interpret({ code: 0 }, AC5);
  assert.strictEqual(a.ok, false);
  assert.match(a.notes.join(), /以日志为准/);
  const b = K.interpret({ code: 2 }, '".\\Objects\\demo.axf" - 0 Error(s), 0 Warning(s).');
  assert.strictEqual(b.ok, false);
  assert.match(b.notes.join(), /结果不确定/);
  const c = K.interpret({ code: 1 }, '".\\Objects\\demo.axf" - 0 Error(s), 3 Warning(s).');
  assert.strictEqual(c.ok, true);
});

test('【构造】超时、Keil 无法启动、日志缺失 / 旧日志', () => {
  const t = K.interpret({ code: -1, timeout: true }, '');
  assert.strictEqual(t.ok, false);
  assert.match(t.notes.join(), /超时/);
  const e = K.interpret({ code: -2, error: 'spawn UV4.exe ENOENT' }, '');
  assert.strictEqual(e.ok, false);
  assert.match(e.notes.join(), /无法启动 Keil/);
  const old = K.interpret({ code: 0 }, AC5, { logFresh: false });
  assert.strictEqual(old.errors.length, 0, '旧日志里的错误不能当作本次的错误');
  assert.match(old.notes.join(), /旧日志/);
});

test('【构造】免费版代码大小限制：识别并给出中文解释和解决办法', () => {
  const mdk = K.interpret({ code: 2 }, '.\\Objects\\demo.axf: error: L6050U: The code size of this image (40212 bytes) exceeds the maximum allowed for this version of the linker.\n"demo.axf" - 1 Error(s), 0 Warning(s).');
  assert.strictEqual(mdk.size_limit, true);
  assert.match(mdk.notes.join(), /32 KB/);
  const c51 = K.interpret({ code: 2 }, '*** FATAL ERROR L250: CODE SIZE LIMIT IN RESTRICTED VERSION EXCEEDED\n"demo" - 1 Error(s), 0 Warning(s).');
  assert.strictEqual(c51.size_limit, true);
  assert.match(c51.notes.join(), /2 KB/);
  assert.strictEqual(K.interpret({ code: 0 }, '"x" - 0 Error(s), 0 Warning(s).').size_limit, false);
});
