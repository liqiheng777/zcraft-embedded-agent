'use strict';
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ws = require('../app/src/main/wiringsrc');
const F = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', 'netlist', f), 'utf8');
const pm = ws.builtinPinMap('STM32F103C8T6').map;
const byPin = (rows) => Object.fromEntries(rows.map((r) => [r.mcu_pin, r]));

for (const [file, fmt] of [['board-ad.NET', 'Altium / Protel'], ['board-pads.asc', 'PADS'], ['board-protel2.net', 'Protel 2']]) {
  test(`网表 ${fmt}：找到主控、跳过电源、引脚号转引脚名、穿过电阻找到 LED`, () => {
    const p = ws.parseNetlist(F(file), file);
    assert.strictEqual(p.format, fmt);
    const r = ws.fromNetlist(p, { mcu: 'STM32F103C8T6', pinMap: pm });
    assert.strictEqual(r.mcu.ref, 'U1');
    assert.strictEqual(r.unresolved, 0);
    assert.ok(r.power_pins >= 9);
    const m = byPin(r.rows);
    assert.deepStrictEqual(Object.keys(m).sort(), ['PA13', 'PA14', 'PB0', 'PB6', 'PB7', 'PC13', 'PD0', 'PD1'].sort());
    assert.strictEqual(m.PB6.device, 'OLED_SCL');
    assert.match(m.PB6.note, /J1/);
    assert.strictEqual(m.PB0.device, 'DHT_DATA');
    assert.match(m.PB0.device_pin, /U2\.2/);
    assert.match(m.PC13.device, /D1/);           // 经 R1 找到 LED
    assert.match(m.PC13.note, /经 R1/);
    assert.match(m.PD0.device, /Y1/);
    assert.ok(r.rows.every((x) => !x.uncertain));
    assert.ok(!m.BOOT0);                          // 只连了主控自己的网络不列出
  });
}

test('网表：没有引脚表时只给引脚号并标为不确定', () => {
  const r = ws.fromNetlist(ws.parseNetlist(F('board-ad.NET')), { mcu: 'STM32F103C8T6' });
  const row = r.rows.find((x) => x.device === 'DHT_DATA');
  assert.strictEqual(row.mcu_pin, '');
  assert.ok(row.uncertain);
  assert.match(row.note, /第 18 脚/);
  assert.ok(r.unresolved > 0);
});

test('网表 KiCad：使用网表自带的引脚名，自动网络名不当作器件名', () => {
  const p = ws.parseNetlist(F('board-kicad.net'));
  assert.strictEqual(p.format, 'KiCad');
  const r = ws.fromNetlist(p, { mcu: 'STM32F103C8T6' });
  const m = byPin(r.rows);
  assert.strictEqual(m.PB6.device, 'OLED_SCL');
  assert.match(m.PA0.device, /D1/);
  assert.match(m.PA0.note, /经 R1/);
  assert.strictEqual(m.PA1.device, 'A');
  assert.ok(m.PA2);
});

test('网表：无法识别 / 不支持的格式给出改选哪种格式', () => {
  assert.throws(() => ws.parseNetlist('hello world', 'x.txt'), /PADS 或 Protel2/);
  assert.throws(() => ws.parseNetlist('{"version":"1.0","nets":[]}', 'a.enet'), /\.enet/);
});

test('CubeMX 数据库：按文件名通配匹配型号并读取引脚号', () => {
  const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cmx-'));
  fs.mkdirSync(path.join(root, 'db', 'mcu'), { recursive: true });
  fs.writeFileSync(path.join(root, 'db', 'mcu', 'STM32F103R(C-D-E)Tx.xml'), '<Mcu><Pin Name="PA9" Position="42" Type="I/O"/><Pin Position="51" Name="PC10" Type="I/O"/><Pin Name="PC14-OSC32_IN" Position="3" Type="I/O"/></Mcu>');
  const r = ws.cubemxPinMap('STM32F103RCT6', [root]);
  assert.deepStrictEqual(r.map, { 42: 'PA9', 51: 'PC10', 3: 'PC14' });
  assert.strictEqual(ws.cubemxPinMap('STM32F103C8T6', [root]), null);
});

test('从代码读取：标准库、宏定义、HAL、51 sbit，跳过库目录', () => {
  const r = ws.fromCode(path.join(__dirname, 'fixtures', 'codeproj'));
  const m = byPin(r.rows);
  assert.deepStrictEqual(Object.keys(m).sort(), ['P1.5', 'PA0', 'PB6', 'PB7', 'PC13'].sort());
  assert.strictEqual(m.PB6.device, 'OLED');
  assert.match(m.PB6.note, /开漏输出/);
  assert.strictEqual(m.PC13.device, 'LED');
  assert.strictEqual(m.PA0.device, 'KEY');
  assert.strictEqual(m['P1.5'].device, 'BEEP');
  assert.ok(!r.rows.some((x) => /0~15/.test(x.mcu_pin)));
});

test('从 .ioc 生成接线：标签作器件名，未命名的普通 GPIO 标为不确定', () => {
  const rows = ws.fromIoc({ pins: [{ pin: 'PA9', signal: 'USART1_TX' }, { pin: 'PC13', signal: 'GPIO_Output', label: 'LED' }, { pin: 'PB0', signal: 'GPIO_Input' }, { pin: 'PA13', signal: 'SYS_JTMS-SWDIO' }, { pin: 'PD0', signal: 'RCC_OSC_IN' }] });
  const m = byPin(rows);
  assert.deepStrictEqual([m.PA9.device, m.PA9.device_pin], ['USART1', 'TX']);
  assert.strictEqual(m.PC13.device, 'LED');
  assert.ok(m.PB0.uncertain);
  assert.strictEqual(m.PA13.device_pin, 'SWDIO');
  assert.match(m.PD0.device, /晶振/);
});

test('合并：重复跳过、补全空器件、冲突标黄', () => {
  const r = ws.merge([{ mcu_pin: 'PB6', device: 'OLED', device_pin: 'SCL' }, { mcu_pin: 'PC13', device: '' }],
    [{ mcu_pin: 'PB6', device: 'OLED' }, { mcu_pin: 'PC13', device: 'LED' }, { mcu_pin: 'PB6', device: 'MPU6050' }, { mcu_pin: 'PA1', device: 'ADC' }]);
  assert.deepStrictEqual([r.added, r.same, r.conflicts], [2, 1, 1]);
  assert.strictEqual(r.wiring.find((w) => w.mcu_pin === 'PC13').device, 'LED');
  const c = r.wiring.find((w) => w.device === 'MPU6050');
  assert.ok(c.uncertain);
  assert.match(c.note, /冲突/);
});

test('开发板预设：每块板都有主控和接线，引脚不重复', () => {
  const B = require('../app/src/shared/boards.js');
  assert.strictEqual(B.verified, false);
  for (const b of B.boards) {
    assert.ok(b.mcu && b.wiring.length >= 4, b.id);
    const pins = b.wiring.map((w) => w.mcu_pin);
    assert.strictEqual(new Set(pins).size, pins.length, b.id + ' 引脚重复');
  }
});
