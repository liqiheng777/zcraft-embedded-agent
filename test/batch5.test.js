// 第 5 批单元测试：测试中心、报告中心
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ProjectContextService } = require('../app/src/main/context');
const tc = require('../app/src/main/testcenter');
const reports = require('../app/src/main/reports');

/** context 的写操作返回 { ctx, result }，这里取出 result */
const R = (fn, self) => async (...a) => { const r = await fn.apply(self, a); return r && (r.result || r.requirement) ? r.result || r.requirement : r; };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc-b5-'));

/** 模拟串口：按发送内容返回固定回复 */
function fakeSerial(open = true, replies = {}) {
  return {
    status: () => ({ open, info: { path: 'COM3', baud: 115200 } }),
    async test({ send, expect, timeoutMs }) {
      const line = replies[send || ''];
      let re;
      try { re = new RegExp(expect, 'i'); } catch { re = null; }
      if (line instanceof Error) throw line;
      if (line && (re ? re.test(line) : line.includes(expect))) return { pass: true, matched: line, after_ms: 12, received: [line] };
      return { pass: false, received: line ? [line] : [], timeoutMs };
    },
  };
}

async function project() {
  const dir = tmp();
  const svc = new ProjectContextService();
  await svc.ensure({ id: 'p1', name: '温度计', mcu: 'STM32F103C8T6', path: dir });
  return { dir, svc };
}

test('测试中心：串口 / 数值范围 / 人工确认；区分通过、不通过、出错、未执行', async () => {
  const { dir, svc } = await project();
  const s = fakeSerial(true, { AT: 'OK', GET_TEMP: 'T=25.3C', BAD: new Error('串口已断开') });
  const a = await R(svc.addTestCase, svc)(dir, { title: 'AT 回复', kind: 'serial', send: 'AT', expect: 'OK' });
  const b = await R(svc.addTestCase, svc)(dir, { title: '温度范围', kind: 'range', send: 'GET_TEMP', range: { min: 10, max: 40, unit: '℃', extract: 'T=(\\d+\\.?\\d*)' } });
  const b2 = await R(svc.addTestCase, svc)(dir, { title: '温度超范围', kind: 'range', send: 'GET_TEMP', range: { min: 30, max: 40 } });
  const c = await R(svc.addTestCase, svc)(dir, { title: 'LED 闪烁', kind: 'manual', manual: true, instructions: 'LED 每秒闪一次' });
  const d = await R(svc.addTestCase, svc)(dir, { title: '出错', kind: 'serial', send: 'BAD', expect: 'OK' });
  const e = await R(svc.addTestCase, svc)(dir, { title: '没回复', kind: 'serial', send: 'X', expect: 'OK', timeout_ms: 500 });
  const r = await tc.runCases(s, svc, dir, [a, b, b2, c, d, e]);
  const by = Object.fromEntries(r.results.map((x) => [x.case_id, x]));
  assert.strictEqual(by[a.id].result, 'pass');
  assert.strictEqual(by[b.id].result, 'pass');
  assert.strictEqual(by[b.id].value, 25.3);
  assert.strictEqual(by[b2.id].result, 'fail');
  assert.match(by[b2.id].detail, /读数 25\.3/);
  assert.strictEqual(by[c.id].result, 'manual_pending');
  assert.strictEqual(by[d.id].result, 'error');
  assert.strictEqual(by[d.id].tool_ok, false);
  assert.strictEqual(by[e.id].result, 'fail');
  assert.deepStrictEqual(r.summary, { total: 6, pass: 2, fail: 2, error: 1, not_run: 0, manual_pending: 1 });
  const ctx = svc.load(dir);
  assert.strictEqual(ctx.tests.runs.length, 6);
  assert.ok(ctx.tests.runs.every((x) => x.batch === r.batch && x.context_rev));
  assert.strictEqual(ctx.tests.runs.find((x) => x.case_id === a.id).environment, 'real_hardware');
  // 串口没打开 → 未执行（不是不通过）
  const r2 = await tc.runCases(fakeSerial(false), svc, dir, [a]);
  assert.strictEqual(r2.results[0].result, 'not_run');
  assert.strictEqual(svc.load(dir).tests.runs.slice(-1)[0].environment, 'unknown');
});

test('测试中心：只有用户能改用例；改了验收条件 → 需要重测；AI 不能直接加用例', async () => {
  const { dir, svc } = await project();
  const a = await R(svc.addTestCase, svc)(dir, { title: 'AT', kind: 'serial', send: 'AT', expect: 'OK' });
  await tc.runCases(fakeSerial(true, { AT: 'OK' }), svc, dir, [a]);
  assert.strictEqual(svc.load(dir).tests.cases[0].last_result, 'pass');
  await assert.rejects(svc.editTestCase(dir, a.id, { expect: 'READY' }, { source: 'ai_proposed' }), /只有用户/);
  await svc.editTestCase(dir, a.id, { title: 'AT 指令' });
  assert.strictEqual(svc.load(dir).tests.cases[0].needs_retest, false, '只改名字不需要重测');
  await svc.editTestCase(dir, a.id, { expect: 'READY' });
  const c = svc.load(dir).tests.cases[0];
  assert.strictEqual(c.needs_retest, true);
  assert.strictEqual(c.last_result, 'not_run');
  assert.strictEqual(c.version, 3);
  await assert.rejects(svc.addTestCase(dir, { title: 'x' }, { source: 'ai_proposed' }), /AI 不能直接添加/);
});

test('报告：根据真实记录生成，列出未验证项；交付清单判断能否交付', async () => {
  const { dir, svc } = await project();
  const req = await R(svc.addRequirement, svc)(dir, { title: '串口上报', content: '每秒上报温度', acceptance: '串口每秒一行 T=', status: 'confirmed' });
  const req2 = await R(svc.addRequirement, svc)(dir, { title: 'OLED 显示', content: '显示温湿度', status: 'confirmed' });
  await svc.updateProfile(dir, { wiring: [{ mcu_pin: 'PA9', device: 'USB-TTL', device_pin: 'RX' }] });
  const a = await R(svc.addTestCase, svc)(dir, { title: '温度上报', kind: 'serial', send: '', expect: 'T=', requirement_ids: [req.id] });
  let ctx = svc.load(dir);
  let eng = svc.engineeringState(dir, ctx);
  let md = reports.generate('delivery', ctx, eng, {});
  assert.match(md, /暂不满足交付条件/);
  assert.match(md, /要求「OLED 显示」没有关联测试用例/);
  assert.match(md, /测试「温度上报」还没有执行/);
  assert.match(md, /没有通过 ZCraft 编译的记录/);
  await tc.runCases(fakeSerial(true, { '': 'T=25' }), svc, dir, [a]);
  ctx = svc.load(dir);
  md = reports.generate('delivery', ctx, svc.engineeringState(dir, ctx), {});
  assert.match(md, /\[x\] 串口上报.*真机测试通过/);
  assert.match(md, /\[ \] OLED 显示/);
  for (const t of Object.keys(reports.TYPES)) {
    const out = reports.generate(t, ctx, svc.engineeringState(dir, ctx), { projectPath: dir });
    assert.match(out, /由 ZCraft 根据项目记录生成/, t);
    if (t !== 'wiring') assert.match(out, /## 未验证项/, t);
  }
  assert.match(reports.generate('wiring', ctx, null, {}), /\| PA9 \| USB-TTL \| RX \|/);
  assert.match(reports.generate('test', ctx, null, {}), /✅ 通过/);
  void req2;
});

test('计算器：CRC 标准测试向量（"123456789"）与 ADC 换算；界面和 AI 工具共用这一套代码', () => {
  const calc = require('../app/src/shared/calc');
  const r = calc.checksums('123456789');
  assert.strictEqual(r.crc8, '0xF4');                  // CRC-8 poly 0x07
  assert.match(r.crc16_modbus, /^0x4B37/);             // CRC-16/MODBUS
  assert.match(r.crc16_modbus, /37 4B/);               // 低字节先发
  assert.strictEqual(r.crc16_ccitt, '0x29B1');         // CRC-16/CCITT-FALSE
  assert.strictEqual(r.crc32, '0xCBF43926');           // CRC-32
  const h = calc.checksums('01 03 00 00 00 0A');
  assert.match(h.crc16_modbus, /^0xCDC5/);             // Modbus 读 10 个寄存器的经典报文 CRC = C5 CD
  const a = calc.adc(2048, 12, 3.3, 2);
  assert.ok(Math.abs(a.voltage - 1.65) < 0.001);
  assert.ok(Math.abs(a.input - 3.3) < 0.002);
});

test('引脚规划：默认复用优先、避开 SWD / 晶振 / 已用引脚、资源冲突如实报错、生成初始化代码', () => {
  const pp = require('../app/src/shared/pinplan');
  const r = pp.plan({ usart: 2, i2c: 1, spi: 1, pwm: 2, adc: 2, out: 3, in: 1 });
  const by = Object.fromEntries(r.assignments.map((a) => [a.func, a]));
  assert.strictEqual(by.USART1_TX.pin, 'PA9');
  assert.strictEqual(by.USART1_RX.mode, 'in_float');
  assert.strictEqual(by.I2C1_SCL.pin, 'PB6');
  assert.strictEqual(by.I2C1_SDA.mode, 'af_od');
  assert.strictEqual(by.SPI1_SCK.pin, 'PA5');
  assert.ok(!r.assignments.some((a) => ['PA13', 'PA14', 'PD0', 'PD1', 'PB2'].includes(a.pin)), '不占用 SWD / 晶振 / BOOT1');
  assert.strictEqual(new Set(r.assignments.map((a) => a.pin)).size, r.assignments.length, '没有重复引脚');
  assert.deepStrictEqual(r.errors, []);
  assert.match(r.code, /RCC_APB2PeriphClockCmd\(RCC_APB2Periph_GPIOA \| RCC_APB2Periph_GPIOB, ENABLE\)/);
  assert.match(r.code, /GPIO_Mode_AF_OD/);
  // 接线表里 PB6 已被占用 → I2C1 改用 I2C2（PB10/PB11）
  const r2 = pp.plan({ i2c: 1 }, [{ pin: 'PB6', what: 'LED' }]);
  assert.deepStrictEqual(r2.assignments.map((a) => a.pin), ['PB10', 'PB11']);
  // USART3 与 I2C2 共用 PB10/PB11 → 3 路串口 + 2 路 I2C 必然有冲突
  const r3 = pp.plan({ usart: 3, i2c: 2 });
  assert.ok(r3.errors.length > 0);
  // 用到 PB3/PB4 → 提示关闭 JTAG
  const r4 = pp.plan({ out: 28 });
  assert.ok(r4.notes.some((n) => /GPIO_Remap_SWJ_JTAGDisable/.test(n)));
  assert.strictEqual(pp.lookup('pa9').ft, true);
  assert.strictEqual(pp.lookup('PA0').ft, false);
});

test('案例库：只有已确认的诊断能保存；分享前脱敏（项目名、路径、邮箱、手机号）；本地检索', async () => {
  const { CaseStore, anonymize } = require('../app/src/main/cases');
  const { dir, svc } = await project();
  await svc.recordDiagnostic(dir, { symptom: '串口乱码', status: 'open', evidence: [{ type: 'serial_log', summary: '收到乱码，日志在 C:\\Users\\张三\\Desktop\\log.txt' }] });
  let ctx = svc.load(dir);
  const store = new CaseStore(path.join(tmp(), 'cases.json'));
  assert.throws(() => store.fromDiagnostic(ctx, ctx.diagnostics[0].id), /只有"已确认原因"/);
  await svc.recordDiagnostic(dir, { id: ctx.diagnostics[0].id, status: 'confirmed', conclusion: '温度计 工程里 HSE_VALUE 写成 25MHz，板子是 8MHz 晶振', fix: '改成 8000000，联系 zs@example.com 或 13812345678' });
  ctx = svc.load(dir);
  const c = store.fromDiagnostic(ctx, ctx.diagnostics[0].id);
  assert.strictEqual(c.project_name, '温度计');
  const a = anonymize(c);
  assert.ok(!/温度计/.test(a.cause), '项目名已去掉');
  assert.ok(!/张三|C:\\\\/.test(a.evidence), '路径已去掉');
  assert.ok(/［邮箱］/.test(a.fix) && /［手机号］/.test(a.fix));
  assert.strictEqual(store.search('乱码 HSE').length, 1);
  assert.strictEqual(store.search('电机').length, 0);
  // 同一条诊断再次保存是更新，不是新增
  store.fromDiagnostic(ctx, ctx.diagnostics[0].id);
  assert.strictEqual(store.all().length, 1);
});
