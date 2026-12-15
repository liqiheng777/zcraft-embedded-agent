/**
 * 1.14.0：AI 查原理图（网表 / Altium Smart PDF → schematic_query）、无人值守模式（边界由程序强制）
 * 运行：node --test test/v1140.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ud-'));
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { app: { getPath: () => UD, getVersion: () => '1.14.0-test' }, safeStorage: { isEncryptionAvailable: () => false }, shell: {}, BrowserWindow: class {} };
  return origLoad.call(this, req, ...rest);
};
const S = require('../app/src/main/schematic');
const U = require('../app/src/main/unattended');
const { InputQueue } = require('../app/src/main/inputs');
const { createTools, AUTO_ALLOW } = require('../app/src/main/tools');
const modes = require('../app/src/main/modes');
const { z } = require('../app/node_modules/zod');

const FX = path.join(__dirname, 'fixtures');
const silence = () => { const o = console.log; console.log = (...a) => { if (!/legacy/.test(String(a[0]))) o(...a); }; return () => { console.log = o; }; };

/* ---------------- 原理图 ---------------- */
test('Smart PDF 书签解析：Components / Nets / Pins；忽略 Assembly Drawings；U1 和 U10 这样的前缀不混淆', () => {
  const R = [
    ['Schematic("All",Physical)', 'MCU.SchDoc', 'Components', 'U1'], ['Schematic("All",Physical)', 'MCU.SchDoc', 'Components', 'U1', 'U1-5'],
    ['Schematic("All",Physical)', 'MCU.SchDoc', 'Components', 'U10'], ['Schematic("All",Physical)', 'MCU.SchDoc', 'Components', 'U10', 'U10-1'],
    ['Schematic("All",Physical)', 'MCU.SchDoc', 'Nets', 'SIG', 'Pins', 'U10-1'], ['Schematic("All",Physical)', 'MCU.SchDoc', 'Nets', 'SIG', 'Pins', 'U1-5'],
    ['Assembly Drawings', 'Components', 'U99'], ['Assembly Drawings', 'Components', 'U99', 'U99-1'],
  ];
  const r = S.parseOutlineRecords(R);
  assert.deepStrictEqual(r.comps.map((c) => c.ref).sort(), ['U1', 'U10']);
  assert.deepStrictEqual(r.nets[0].nodes.map((n) => `${n.ref}.${n.pin}`).sort(), ['U1.5', 'U10.1']);
});

test('Smart PDF：真实 PDF 文件（pdf.js 读书签）→ 网络和元件；普通 PDF、扫描件、非 PDF 明确拒绝', async () => {
  const restore = silence();
  try {
    const p = await S.parseFile(fs.readFileSync(path.join(FX, 'smartpdf', 'board.pdf')), 'board.pdf');
    assert.strictEqual(p.format, 'Altium Smart PDF');
    assert.strictEqual(p.comps.length, 7);
    assert.strictEqual(p.nets.length, 10);
    assert.ok(!p.comps.some((c) => c.ref === 'U99'));
    const led = p.nets.find((n) => n.name === 'LED_R');
    assert.deepStrictEqual(led.nodes.map((n) => `${n.ref}.${n.pin}`), ['U1.10', 'R5.1']);
    for (const f of ['sample-datasheet.pdf', 'scanned.pdf']) {
      await assert.rejects(S.parseFile(fs.readFileSync(path.join(FX, f)), f), (e) => e.code === 'not_smart_pdf' && /网表/.test(e.message));
    }
    await assert.rejects(S.parseSmartPdf(Buffer.from('hello')), /不是 PDF/);
  } finally { restore(); }
});

test('查询：穿过串联电阻追到 LED；LED 不会匹配到 OLED；引脚名 / 引脚号 / 位号都能查；电源网络不逐个列出', async () => {
  const p = await S.parseFile(fs.readFileSync(path.join(FX, 'netlist', 'board-ad.NET')), 'board-ad.NET');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-sch-'));
  const m = new S.Model(S.save(dir, p, { file: 'board-ad.NET' }), { mcu: 'STM32F103C8T6' });
  assert.strictEqual(m.mcu.ref, 'U1');
  const led = m.query('LED');
  assert.strictEqual(led.pins.length, 1);
  assert.match(S.fmtPin(led.pins[0]), /^PC13（第 2 脚）.*D1（LED-RED）\.2（经 R1（1k）/);
  assert.deepStrictEqual(m.query('OLED').pins.map((x) => x.name).sort(), ['PB6', 'PB7']);
  assert.deepStrictEqual(m.query('PC13').pins.map((x) => x.pin), ['2']);
  assert.deepStrictEqual(m.query('2').pins.map((x) => x.name), ['PC13']);
  assert.deepStrictEqual(m.query('R1').pins.map((x) => x.name), ['PC13']);
  const both = m.query('SCL, LED');
  assert.deepStrictEqual(both.pins.map((x) => x.name).sort(), ['PB6', 'PC13']);
  assert.deepStrictEqual(m.query('XYZ123').other, [{ term: 'XYZ123', none: true }]);
  const all = m.mcuPins();
  assert.ok(all.some((x) => x.power && x.endpoints.length === 0));
});

test('查询：上拉 / 下拉电阻标出来，不当作信号去向；Smart PDF 没有型号时按连接数推断主控', () => {
  const data = {
    comps: [{ ref: 'U1', value: 'STM32F103C8T6' }, { ref: 'R10', value: '10k' }, { ref: 'R11', value: '4.7k' }, { ref: 'U2', value: 'AHT20' }, { ref: 'R12', value: '1k' }],
    nets: [
      { name: 'I2C_SCL', nodes: [{ ref: 'U1', pin: '42' }, { ref: 'R10', pin: '1' }, { ref: 'U2', pin: '3' }] },
      { name: 'VCC_3V3', nodes: [{ ref: 'R10', pin: '2' }, { ref: 'U1', pin: '24' }, { ref: 'U2', pin: '1' }] },
      { name: 'KEY', nodes: [{ ref: 'U1', pin: '10' }, { ref: 'R11', pin: '1' }, { ref: 'R12', pin: '1' }] },
      { name: 'GND', nodes: [{ ref: 'R11', pin: '2' }, { ref: 'U1', pin: '23' }, { ref: 'U2', pin: '2' }] },
      { name: 'NetR12_2', nodes: [{ ref: 'R12', pin: '2' }] },
    ],
  };
  const m = new S.Model(data, { mcu: 'STM32F103C8T6' });
  const scl = m.query('SCL').pins[0];
  assert.deepStrictEqual(scl.endpoints.map((e) => e.ref), ['U2']);
  assert.deepStrictEqual(scl.pulls, ['上拉：经 R10（10k） 接 VCC_3V3']);
  const key = m.query('PA0').pins[0];
  assert.deepStrictEqual(key.pulls, ['下拉：经 R11（4.7k） 接 GND']);
  // 没有型号（Smart PDF）：取连接网络最多的 U 元件
  const noVal = { comps: data.comps.map((c) => ({ ref: c.ref, value: '' })), nets: data.nets };
  const m2 = new S.Model(noVal, { mcu: '' });
  assert.strictEqual(m2.mcu.ref, 'U1');
  assert.strictEqual(m2.mcuGuessed, true);
  const m3 = new S.Model(noVal, { mcuRef: 'U2' });
  assert.strictEqual(m3.mcu.ref, 'U2');
});

test('导入：保存到 .zcraft/schematic.json；只能读项目里的文件；候选文件列表（网表优先，跳过无关 XML）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-sch-'));
  fs.mkdirSync(path.join(dir, 'hw'));
  fs.copyFileSync(path.join(FX, 'netlist', 'board-kicad.net'), path.join(dir, 'hw', 'board.net'));
  fs.copyFileSync(path.join(FX, 'smartpdf', 'board.pdf'), path.join(dir, 'hw', '原理图.pdf'));
  fs.writeFileSync(path.join(dir, 'other.xml'), '<config><a/></config>');
  const c = S.candidates(dir);
  assert.deepStrictEqual(c.map((x) => [x.file, x.kind]), [['hw/board.net', 'netlist'], ['hw/原理图.pdf', 'pdf']]);
  await assert.rejects(S.importFile(dir, '../../etc/passwd'), /只能读取项目文件夹/);
  const d = await S.importFile(dir, 'hw/board.net');
  assert.strictEqual(d.source, 'hw/board.net');
  assert.match(d.sha256, /^[0-9a-f]{64}$/);
  assert.deepStrictEqual(S.load(dir).comps.length, d.comps.length);
  assert.ok(fs.existsSync(path.join(dir, '.zcraft', 'schematic.json')));
});

/* ---------------- schematic_query 工具 ---------------- */
const defs = {};
const fakeSdk = { tool: (name, desc, schema, handler) => { defs[name] = { desc, schema, handler }; return { name }; }, createSdkMcpServer: (o) => o };
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-proj-'));
let uaReport = null;
createTools(fakeSdk, { cwd: proj, projectPath: proj, projectId: 'p1', chatId: 'c1', mcu: () => 'STM32F103C8T6', serial: { status: () => ({ open: false }), recentLog: () => '' }, unattendedReport: (a) => { uaReport = a; return { ok: true, status: a.status }; } });
const call = async (name, args = {}) => {
  const r = await defs[name].handler(z.object(defs[name].schema).parse(args));
  const t = r.content[0].text;
  try { return JSON.parse(t); } catch { return t; }
};

test('schematic_query：未导入时列出候选文件；用 file 导入后查询；只读（自动允许，咨询模式也能用）', async () => {
  const restore = silence();
  try {
    const a = await call('schematic_query', { query: 'LED' });
    assert.strictEqual(a.ok, false);
    assert.strictEqual(a.reason, 'no_schematic');
    fs.copyFileSync(path.join(FX, 'smartpdf', 'board.pdf'), path.join(proj, 'sch.pdf'));
    const b = await call('schematic_query', {});
    assert.deepStrictEqual(b.candidates.map((x) => x.file), ['sch.pdf']);
    const c = await call('schematic_query', { file: 'sch.pdf', query: 'LED, R6' });
    assert.strictEqual(c.ok, true);
    assert.strictEqual(c.format, 'Altium Smart PDF');
    assert.match(c.mcu, /U1.*按连接数推断/);
    assert.strictEqual(c.matches.length, 2);
    assert.match(c.matches[0], /PA0（第 10 脚）网络 LED_R：→ D1\.1（经 R5/);
    assert.match(c.matches[1], /PA9（第 30 脚）网络 UART1_TX：→ J2\.2（经 R6/);
    const d = await call('schematic_query', {});
    assert.ok(d.connections.length >= 5 && d.power_pins >= 1);
    const e = await call('schematic_query', { file: 'nope.pdf' });
    assert.strictEqual(e.ok, false);
    assert.ok(AUTO_ALLOW.includes('mcp__zcraft__schematic_query'));
    assert.strictEqual(modes.modeDenies('consult', 'mcp__zcraft__schematic_query'), null);
  } finally { restore(); }
});

/* ---------------- 无人值守 ---------------- */
test('无人值守参数：烧录次数用户自定义但最多 10 次；时长 5–120 分钟；目标和验收条件必填', () => {
  assert.strictEqual(U.normalize({ goal: 'a', criteria: 'b', flashLimit: 50 }).flashLimit, 10);
  assert.strictEqual(U.normalize({ goal: 'a', criteria: 'b', flashLimit: 3 }).flashLimit, 3);
  assert.strictEqual(U.normalize({ goal: 'a', criteria: 'b', flashLimit: 0 }).flashLimit, 5);
  assert.strictEqual(U.normalize({ goal: 'a', criteria: 'b', minutes: 999 }).minutes, 120);
  assert.strictEqual(U.normalize({ goal: 'a', criteria: 'b', minutes: 1 }).minutes, 5);
  assert.throws(() => U.normalize({ goal: '', criteria: 'b' }), /目标/);
  assert.throws(() => U.normalize({ goal: 'a', criteria: ' ' }), /验收条件/);
});

test('无人值守烧录：累计计数（跨轮），用完后拒绝；结束后也拒绝', () => {
  const st = U.create({ goal: 'g', criteria: 'c', flashLimit: 2 });
  assert.deepStrictEqual(U.takeFlash(st), { ok: true, used: 1, left: 1 });
  U.beginRound(st);
  assert.deepStrictEqual(U.takeFlash(st), { ok: true, used: 2, left: 0 });
  const r = U.takeFlash(st);
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /用完.*2 次/);
  U.stop(st);
  assert.match(U.takeFlash(st).message, /已经结束/);
});

test('无人值守每轮结束的决定：报告 / 出错 / 停止 / 超时 / 烧录用完 / 轮数上限', () => {
  const mk = () => { const s = U.create({ goal: 'g', criteria: 'c', flashLimit: 3 }); U.beginRound(s); return s; };
  let s = mk();
  assert.deepStrictEqual(U.afterTurn(s, { finalStatus: 'done' }), { action: 'continue' });
  s = mk(); assert.strictEqual(U.afterTurn(s, { finalStatus: 'done', report: U.addReport(s, { status: 'passed', summary: 'ok', evidence: 'T=25.1 H=40' }) }).status, 'passed');
  s = mk(); assert.strictEqual(U.afterTurn(s, { finalStatus: 'error' }).status, 'error');
  s = mk(); assert.strictEqual(U.afterTurn(s, { finalStatus: 'stopped', userStopped: true }).status, 'stopped');
  s = mk(); assert.strictEqual(U.afterTurn(s, { finalStatus: 'stopped', timedOut: true }).status, 'limit_time');
  s = mk(); assert.strictEqual(U.afterTurn(s, { finalStatus: 'done', now: s.deadline + 1 }).status, 'limit_time');
  s = mk(); s.flashes = 3; assert.strictEqual(U.afterTurn(s, { finalStatus: 'done' }).status, 'limit_flash');
  s = mk(); s.rounds = U.MAX_ROUNDS; assert.strictEqual(U.afterTurn(s, { finalStatus: 'done' }).status, 'limit_rounds');
  // 结束后不再继续
  assert.strictEqual(U.afterTurn(s, { finalStatus: 'done' }).action, 'finish');
});

test('无人值守报告：通过必须附证据；结束报告写明用时、轮数、烧录次数和 AI 的证据', () => {
  const s = U.create({ goal: '读 DHT11', criteria: '串口输出 T=', flashLimit: 4 }, Date.now() - 125000);
  U.beginRound(s); s.flashes = 2;
  assert.throws(() => U.addReport(s, { status: 'passed', summary: '好了' }), /必须附上证据/);
  assert.throws(() => U.addReport(s, { status: 'maybe', summary: 'x' }), /status/);
  const rep = U.addReport(s, { status: 'passed', summary: '温湿度正常输出', evidence: 'T=25.3 H=41.0' });
  U.afterTurn(s, { finalStatus: 'done', report: rep });
  const md = U.finalReport(s);
  assert.match(md, /## 无人值守结束：验收通过/);
  assert.match(md, /共 1 轮，烧录 2 \/ 4 次/);
  assert.match(md, /T=25\.3 H=41\.0/);
  assert.match(md, /实际看一下/);
  assert.deepStrictEqual(U.notifyText(s), { title: '无人值守：验收通过', body: '温湿度正常输出' });
  const p = U.roundPrompt(s);
  assert.match(p, /最多 4 次，已用 2 次，还剩 2 次/);
  assert.match(p, /不要问用户问题/);
});

test('unattended_report 工具：转给引擎记录；不在无人值守时如实返回；只读不影响咨询模式', async () => {
  const r = await call('unattended_report', { status: 'need_user', summary: '请把 DHT11 的 DATA 接到 PA1' });
  assert.deepStrictEqual(r, { ok: true, status: 'need_user' });
  assert.strictEqual(uaReport.status, 'need_user');
  assert.ok(AUTO_ALLOW.includes('mcp__zcraft__unattended_report'));
});

test('排队：无人值守的下一轮排在用户排队消息前面', () => {
  const q = new InputQueue(fs.mkdtempSync(path.join(os.tmpdir(), 'zc-inq-')));
  q.add('chat1', { id: 'user-msg-1', text: '用户消息', kind: 'queue' });
  q.add('chat1', { id: 'ua-x-2', text: '第 2 轮', kind: 'queue', front: true });
  assert.deepStrictEqual(q.pending('chat1').map((i) => i.id), ['ua-x-2', 'user-msg-1']);
  assert.strictEqual(q.claimNext('chat1').id, 'ua-x-2');
});
