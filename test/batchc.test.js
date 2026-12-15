/** V2.1 批次 C：快照历史与对比、软硬件一致性、证据中心。寄存器值为构造数据（模拟），不是真机读取 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('../app/src/main/snapshots');
const H = require('../app/src/main/hwcheck');
const E = require('../app/src/main/evidence');
const regs = require('../app/src/main/regs');

const hex = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.map(regs.h8)]));
function vals() {
  const cfgr = (2 << 2) | (1 << 16) | (7 << 18) | (4 << 8);
  return {
    DBGMCU_IDCODE: [0x20036410], RCC: [0x03035a83, cfgr, 0, 0, 0, 0x14, (1 << 2) | (1 << 3) | (1 << 14), 1 << 1],
    SCB_FAULT: [0, 0, 0, 0, 0], GPIOA: [0x44444444, 0x444444b4, 0, 0], GPIOB: [0x44444444, 0x44444444, 0, 0],
    USART1: [625, 0x200c, 0, 0], TIM3: [1, 0, 0, 0, 0], TIM3_C: [0x68, 0, 1, 0, 71, 999, 0, 250, 0, 0, 0, 0],
  };
}
const snapOf = (v, at) => { const r = regs.interpret(v, {}); return { at, tool: 'pyocd', mcu: 'STM32F103C8T6', source: 'device_measured', registers: hex(v), findings: r.findings, data: r.data }; };

test('快照历史：保存原始值 / 块状态 / 源码哈希；列表标出过期；只保留最近 50 份；ID 不能穿越目录', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-snap-'));
  const a = S.save(dir, snapOf(vals(), 1000), { sourceHash: 'h1', contextRev: 3 });
  assert.strictEqual(a.registers.USART1[0], '0x00000271');
  assert.ok(a.blocks.find((b) => b.name === 'TIM1').status === 'unreadable');
  const l = S.list(dir, { currentHash: 'h2' });
  assert.strictEqual(l.length, 1);
  assert.strictEqual(l[0].stale, true);
  assert.ok(l[0].unreadable.includes('TIM1'));
  for (let i = 0; i < 55; i++) S.save(dir, snapOf(vals(), 2000 + i), { sourceHash: 'h2' });
  assert.strictEqual(S.list(dir).length, 50);
  assert.strictEqual(S.load(dir, '../../etc/passwd'), null);
});

test('快照对比：时钟 / 引脚模式 / 波特率 / PWM 占空比 / 读取失败的块 / 修好与新出现的问题', () => {
  const va = vals();
  va.RCC[1] = 0;                                    // 之前还在 HSI
  const vb = vals();
  vb.GPIOB[0] = 0x44444443;                         // PB0 改为推挽输出
  vb.TIM3_C[7] = 500;                               // 占空比 25% → 50%
  delete vb.USART1;                                 // 这次没读到
  const d = S.diff({ id: 'a', ...snapOf(va, 1), source_hash: 'h1' }, { id: 'b', ...snapOf(vb, 2), source_hash: 'h2' });
  const w = d.changes.map((c) => `${c.area}|${c.what}|${c.before}|${c.after}`);
  assert.ok(w.some((x) => /^时钟\|系统时钟\|8 MHz.*\|72 MHz/.test(x)), w.join('\n'));
  assert.ok(w.some((x) => /^引脚模式\|PB0\|浮空输入\|推挽输出 50MHz/.test(x)));
  assert.ok(w.some((x) => /^定时器\|TIM3 CH1 占空比（推算）\|25%\|50%/.test(x)));
  assert.ok(w.some((x) => /^读取\|USART1 这次没有读到/.test(x)));
  assert.ok(d.fixed.some((t) => /HSI/.test(t)), '"还在用 HSI" 已修好');
  assert.strictEqual(d.same_code, false);
  assert.match(d.note, /不是测量值/);
});

test('软硬件一致性：接线 / CubeMX / 代码 / 快照交叉对比，每条结论注明依据', () => {
  const v = vals();
  v.GPIOA[1] = 0x44444434;                          // 芯片里 PA9 是推挽输出（不是复用）
  const snap = { at: 1, registers: hex(v), source_hash: 'h1' };
  const r = H.check({
    wiring: [
      { mcu_pin: 'PA9', device: 'USB-TTL', device_pin: 'RX', source: 'netlist' },
      { mcu_pin: 'PB6', device: 'OLED', device_pin: 'SCL', source: 'user' },
      { mcu_pin: 'PB6', device: 'MPU6050', device_pin: 'SCL', source: 'user' },
      { mcu_pin: 'PC13', device: 'LED', device_pin: 'LED', source: 'board' },
    ],
    ioc: { file: 'demo.ioc', pins: [{ pin: 'PC13', signal: 'GPIO_Input', label: 'LED' }] },
    code: { files: 3, rows: [
      { mcu_pin: 'PA9', device: 'USART', mode: '复用功能', at: 'usart.c:10' },
      { mcu_pin: 'PC13', device: 'LED', mode: '推挽输出', at: 'led.c:5' },
      { mcu_pin: 'PA13', device: 'KEY', mode: '输入', at: 'key.c:3' },
    ] },
    snapshot: snap, currentHash: 'h1',
  });
  const by = Object.fromEntries(r.rows.map((x) => [x.pin, x]));
  assert.strictEqual(by.PA9.status, 'conflict');
  assert.ok(by.PA9.issues.some((i) => i.level === 'error' && /代码初始化为复用功能，但芯片里读到的是「推挽输出/.test(i.msg) && i.basis.includes('寄存器快照')));
  assert.ok(by.PB6.issues.some((i) => /接了多个器件/.test(i.msg)));
  assert.ok(by.PC13.issues.some((i) => /代码是输出，CubeMX 是输入/.test(i.msg)));
  assert.ok(by.PC13.issues.some((i) => /CubeMX 里配置成了输入/.test(i.msg)));
  assert.ok(by.PA13.issues.some((i) => /SWD 调试脚/.test(i.msg)));
  assert.ok(by.PA13.issues.some((i) => /接线表里没有记录/.test(i.msg)));
  assert.match(r.sources.snapshot, /与当前代码一致/);
  // 快照过期：代码与快照的矛盾降为提示，不当作错误
  const r2 = H.check({ wiring: [{ mcu_pin: 'PA9', device: 'USB-TTL', device_pin: 'RX' }], code: { files: 1, rows: [{ mcu_pin: 'PA9', mode: '复用功能', at: 'x' }] }, snapshot: snap, currentHash: 'h9' });
  assert.strictEqual(r2.rows[0].status, 'note');
  assert.match(r2.rows[0].issues[0].msg, /快照是旧代码时读的/);
  // 没有任何来源时不做推断
  const r3 = H.check({});
  assert.strictEqual(r3.rows.length, 0);
  assert.match(r3.sources.snapshot, /没有寄存器快照/);
});

test('证据中心：可信度、过期、模拟 / AI 推断不计入有效证据', () => {
  const c = {
    diagnostics: [{ id: 'd1', title: '串口乱码', evidence: [
      { id: 'e1', type: 'serial_log', summary: '乱码', source: 'tool_result', at: 3, source_hash: 'h1' },
      { id: 'e2', type: 'ai_inference', summary: '可能是时钟', at: 4 },
      { id: 'e3', type: 'register_snapshot', summary: '72MHz', source: 'device_measured', at: 5, source_hash: 'h0', stale: true, stale_reason: '撤销修改' },
    ] }],
    tests: { runs: [{ id: 'r1', title: '回显', result: 'pass', environment: 'simulated', at: 6 }, { id: 'r2', title: '回显', result: 'pass', environment: 'real_hardware', at: 7, source_hash: 'h1' }] },
    engineering_profile: { last_build: { ok: true, at: 2, source_hash: 'h0', summary: '0 Error(s)' } },
  };
  const r = E.collect(c, { snapshots: [{ id: 's1', at: 8, tool: 'pyocd', summary: { errors: 0, warnings: 1 }, source_hash: 'h1' }], currentHash: 'h1' });
  assert.strictEqual(r.items[0].id, 's1', '按时间倒序');
  const by = Object.fromEntries(r.items.map((x) => [x.id, x]));
  assert.strictEqual(by.e2.trust, 'AI 推断');
  assert.strictEqual(by.e3.stale, true);
  assert.strictEqual(by.r1.trust, '模拟');
  assert.strictEqual(by.r2.trust, '真机实测');
  assert.strictEqual(by.build.stale, true, '编译后代码改过');
  assert.deepStrictEqual(r.counts, { total: 7, valid: 3, stale: 2, simulated: 1, ai: 1, real: 2 });
});
