'use strict';
// 1.11.0：51 单片机（STC）——Keil C51 写法转换为 SDCC、真实 SDCC 编译（有适配包时）、stcgal 下载参数与结果解析（模拟）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const C = require('../app/src/main/c51build');

const SDCC = process.env.ZC_SDCC || '/tmp/tc/x/sdcc-linux/sdcc';
const INC = path.join(__dirname, '..', 'app', 'src', 'packs', 'c51-include');
const HAVE = fs.existsSync(path.join(SDCC, 'bin', 'sdcc'));
const proj = (files) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-c51-')); for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); } return d; };

test('Keil 写法转换：sfr / sbit / bit / 存储类型 / interrupt / using / #pragma asm，行数不变', () => {
  const src = [
    '#include <REG52.H>',
    'sfr AUXR = 0x8E;',
    'sbit LED = P1^0;',
    'sbit KEY = 0xB2;',
    'bit flag;',
    'unsigned char code table[] = {1, 2, 3}; // code 表',
    'unsigned char xdata buf[16];',
    'void t0_isr(void) interrupt 1 using 1 { flag = 1; }',
    'char *s = "data bit code";',
    '#pragma asm',
    '  NOP',
    '#pragma endasm',
    '#pragma OT(9, SPEED)',
  ].join('\n');
  const r = C.convert(src);
  const L = r.text.split('\n');
  assert.strictEqual(L.length, 13);
  assert.strictEqual(L[1], '__sfr __at(0x8E) AUXR;');
  assert.strictEqual(L[2], '__sbit __at(0x90) LED;');
  assert.strictEqual(L[3], '__sbit __at(0xB2) KEY;');
  assert.strictEqual(L[4], '__bit flag;');
  assert.match(L[5], /^unsigned char __code table\[\] = \{1, 2, 3\}; \/\/ code 表$/);
  assert.match(L[6], /__xdata buf/);
  assert.strictEqual(L[7], 'void t0_isr(void) __interrupt(1) __using(1) { flag = 1; }');
  assert.strictEqual(L[8], 'char *s = "data bit code";', '字符串里的关键字不改');
  assert.deepStrictEqual([L[9], L[11]], ['__asm', '__endasm;']);
  assert.match(L[12], /^\/\/ #pragma OT/);
  assert.deepStrictEqual(r.isrs, ['void t0_isr(void) __interrupt(1) __using(1);']);
  const bad = C.convert('sbit X = TMOD^1;');
  assert.match(bad.errors[0].message, /不能按位寻址/);
  assert.match(C.convert('sbit Y = FOO^1;').errors[0].message, /不认识/);
  assert.strictEqual(C.convert('sfr16 T2 = 0xCC;').text, '__sfr16 __at(0xCDCC) T2;');
});

test('芯片表：STC 系列对应 stcgal 协议；AT89 说明需要编程器', () => {
  assert.strictEqual(C.chipInfo('STC89C52RC').proto, 'stc89');
  assert.strictEqual(C.chipInfo('STC12C5A60S2').proto, 'stc12');
  assert.strictEqual(C.chipInfo('STC15F2K60S2').proto, 'stc15');
  assert.strictEqual(C.chipInfo('STC8H8K64U').xram, 8192);
  assert.strictEqual(C.chipInfo('AT89S52').proto, null);
});

test('没有适配包：返回 need_pack', async () => {
  const r = await C.build({ root: proj({ 'main.c': 'void main(void){}' }), mcu: 'STC89C52RC', sdccDir: '', incDir: INC });
  assert.strictEqual(r.need_pack, 'c51');
});

const KEIL_PROJ = {
  'User/main.c': `#include <REG52.H>
#include <intrins.h>
#include "uart.h"
sbit LED = P1^0;
bit tick;
unsigned char code msg[] = "hello";
void delay(unsigned int n) { while (n--) _nop_(); }
void main(void)
{
    uart_init();
    TMOD |= 0x01; TH0 = 0xFC; TL0 = 0x66; ET0 = 1; TR0 = 1; EA = 1;
    while (1) {
        if (tick) { tick = 0; LED = !LED; uart_send(msg[0]); }
        delay(100);
        P2 = _crol_(P2, 1);
    }
}
`,
  'User/timer.c': `#include <reg52.h>
extern bit tick;
static unsigned int cnt;
void timer0_isr(void) interrupt 1
{
    TH0 = 0xFC; TL0 = 0x66;
    if (++cnt >= 500) { cnt = 0; tick = 1; }
}
`,
  'User/uart.h': 'void uart_init(void);\nvoid uart_send(unsigned char c);\n',
  'User/uart.c': `#include <reg52.h>
#include "uart.h"
void uart_init(void) { SCON = 0x50; TMOD |= 0x20; TH1 = 0xFD; TL1 = 0xFD; TR1 = 1; }
void uart_send(unsigned char c) { SBUF = c; while (!TI); TI = 0; }
`,
};

test('真实编译：Keil 写法的 STC89C52 工程（多文件、定时器中断在另一个文件、串口）', { skip: !HAVE }, async () => {
  const d = proj(KEIL_PROJ);
  const r = await C.build({ root: d, mcu: 'STC89C52RC', sdccDir: SDCC, incDir: INC });
  assert.ok(r.ok, JSON.stringify(r.diagnostics) + (r.raw_log || '') + r.message);
  assert.ok(r.size.flash > 50 && r.size.flash < 8192, JSON.stringify(r.size));
  const hex = fs.readFileSync(path.join(d, 'build/zcraft-c51/firmware.hex'), 'utf8');
  // 定时器 0 中断向量在 0x000B：应当是一条跳转指令（LJMP = 0x02）
  const rec = hex.split(/\r?\n/).find((l) => l.startsWith(':') && parseInt(l.slice(3, 7), 16) <= 0x0B && parseInt(l.slice(3, 7), 16) + parseInt(l.slice(1, 3), 16) > 0x0B);
  const off = 0x0B - parseInt(rec.slice(3, 7), 16);
  assert.strictEqual(rec.slice(9 + off * 2, 11 + off * 2), '02', '定时器 0 中断向量已生成');
  assert.strictEqual(fs.readFileSync(path.join(d, 'User/main.c'), 'utf8'), KEIL_PROJ['User/main.c'], '用户源文件没有被修改');
});

test('真实编译：错误能对回原文件和行号', { skip: !HAVE }, async () => {
  const d = proj({ 'main.c': '#include <reg52.h>\nsbit LED = P1^0;\nvoid main(void)\n{\n    LED = undefined_var;\n    while (1);\n}\n' });
  const r = await C.build({ root: d, mcu: 'STC89C52RC', sdccDir: SDCC, incDir: INC });
  assert.strictEqual(r.ok, false);
  const e = r.diagnostics.find((x) => x.severity === 'error');
  assert.deepStrictEqual([e.file, e.line], ['main.c', 5]);
  assert.match(e.message, /undefined_var/);
});

test('stcgal：参数、等待冷启动提示、成功 / 超时 / 串口占用的解析', async () => {
  assert.deepStrictEqual(C.stcgalArgs({ chip: C.chipInfo('STC15F2K60S2'), port: 'COM5', file: 'a.hex', baud: 115200 }), ['-m', 'stcgal', '-P', 'stc15', '-p', 'COM5', '-b', '115200', 'a.hex']);
  const d = proj({ 'build/zcraft-c51/firmware.hex': ':00000001FF\n' });
  const py = path.join(d, 'python'); fs.writeFileSync(py, '');
  const fake = (lines, code, delay = 5) => () => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => setTimeout(() => p.emit('close', null), 1);
    let t = 0; for (const l of lines) setTimeout(() => p.stdout.emit('data', l + '\n'), (t += delay));
    if (code !== 'hang') setTimeout(() => p.emit('close', code), t + delay);
    return p;
  };
  let waited = 0;
  const ok = await C.flash({ root: d, mcu: 'STC89C52RC', port: 'COM3', python: py, onWaitPower: () => waited++, spawnImpl: fake(['Waiting for MCU, please cycle power: done', 'Protocol detected: stc89', 'Target model:', 'Writing flash: 100%', 'Finished!'], 0) });
  assert.ok(ok.ok, ok.message); assert.strictEqual(waited, 1); assert.ok(ok.waited_power_cycle);
  const to = await C.flash({ root: d, mcu: 'STC89C52RC', port: 'COM3', python: py, timeoutMs: 80, spawnImpl: fake(['Waiting for MCU, please cycle power:'], 'hang') });
  assert.strictEqual(to.reason, 'no_response');
  const busy = await C.flash({ root: d, mcu: 'STC89C52RC', port: 'COM3', python: py, spawnImpl: fake(["serial.serialutil.SerialException: could not open port 'COM3': PermissionError(13, 'Access is denied.')"], 1) });
  assert.strictEqual(busy.reason, 'port');
  assert.strictEqual((await C.flash({ root: d, mcu: 'AT89S52', port: 'COM3', python: py })).reason, 'unsupported');
  assert.strictEqual((await C.flash({ root: d, mcu: 'STC89C52RC', python: py })).reason, 'need_port');
});
