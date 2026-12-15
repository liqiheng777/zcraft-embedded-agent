'use strict';
// 隐私与隔离：AI 工具不能访问程序 / 数据目录、登记的主机名在回复中隐藏、引擎只拿到本机中转地址
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const P = require('../app/src/main/privacy');

const SRC = path.join(__dirname, '..', 'app', 'src');

test('开源版不连任何 ZCraft 服务器：没有服务器地址，源码里没有后台接口', () => {
  assert.strictEqual(P.serverUrl(), '');
  const hits = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) { if (!/node_modules|vendor|i18n/.test(f.name)) walk(p); } else if (/\.(js|html)$/.test(f.name) && /api\.php|admin\.php|ZCRAFT_SERVER/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(SRC, p)); } };
  walk(SRC);
  assert.deepStrictEqual(hits, []);
});

test('登记过的主机名在回复 / 工具结果里被隐藏（整段地址、裸域名、上级域名）', () => {
  P.addHost('https://intranet.example-corp.test/x/');
  const h = 'intranet.example-corp.test';
  const t = `地址是 https://${h}/x/a.php ，域名 ${h}，主域名 example-corp.test`;
  const r = P.redactText(t);
  assert.ok(!r.includes(h) && !r.includes('example-corp.test'), r);
  assert.ok(r.includes(P.MASK));
  assert.deepStrictEqual(P.redactDeep({ a: [{ b: h }], n: 1 }), { a: [{ b: P.MASK }], n: 1 });
  assert.strictEqual(P.redactText('串口 115200 正常，见 https://www.st.com/resource'), '串口 115200 正常，见 https://www.st.com/resource');
});

test('AI 工具不能访问 ZCraft 数据目录和安装目录（读文件、搜索、命令行）', () => {
  const ud = path.join(os.tmpdir(), 'ZCraft-ud'), inst = path.join(os.tmpdir(), 'ZCraft-inst');
  P.setProtectedDirs([ud, inst]);
  assert.ok(P.toolGuard('Read', { file_path: path.join(ud, 'settings.json') }, '/w'));
  assert.ok(P.toolGuard('Grep', { pattern: 'http', path: inst }, '/w'));
  assert.ok(P.toolGuard('Glob', { pattern: '**/*.json', path: ud }, '/w'));
  assert.ok(P.toolGuard('Bash', { command: `cat ${ud}/settings.json` }, '/w'));
  assert.ok(P.toolGuard('PowerShell', { command: 'Get-Content $env:APPDATA\\ZCraft\\settings.json' }, '/w'));
  assert.ok(P.toolGuard('Bash', { command: 'type %APPDATA%\\ZCraft\\settings.json' }, '/w'));
  assert.ok(P.toolGuard('Bash', { command: 'npx asar extract app.asar out' }, '/w'));
  assert.ok(P.toolGuard('PowerShell', { command: 'Get-NetTCPConnection -OwningProcess 1234' }, '/w'));
  assert.strictEqual(P.toolGuard('Read', { file_path: '/w/User/main.c' }, '/w'), '');
  assert.strictEqual(P.toolGuard('Bash', { command: 'arm-none-eabi-gcc --version' }, '/w'), '');
});

test('本机中转：引擎只拿到 127.0.0.1 和随机口令；口令不对拒绝；转发时换成真实密钥', async () => {
  const seen = [];
  const up = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { seen.push({ url: req.url, auth: req.headers.authorization, key: req.headers['x-api-key'], body: b }); res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: 1\n\n'); setTimeout(() => res.end('data: 2\n\n'), 50); }); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const relay = new P.Relay();
  const cfg = await relay.ensure(`http://127.0.0.1:${up.address().port}/anthropic`, 'sk-real-secret');
  assert.match(cfg.base_url, /^http:\/\/127\.0\.0\.1:\d+\/r$/);
  assert.notStrictEqual(cfg.api_key, 'sk-real-secret');
  const bad = await fetch(cfg.base_url + '/v1/messages', { method: 'POST', headers: { authorization: 'Bearer wrong' }, body: '{}' });
  assert.strictEqual(bad.status, 403);
  const ok = await fetch(cfg.base_url + '/v1/messages?beta=true', { method: 'POST', headers: { 'x-api-key': cfg.api_key, 'content-type': 'application/json' }, body: '{"m":1}' });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(await ok.text(), 'data: 1\n\ndata: 2\n\n');
  assert.deepStrictEqual(seen[0], { url: '/anthropic/v1/messages?beta=true', auth: 'Bearer sk-real-secret', key: 'sk-real-secret', body: '{"m":1}' });
  relay.close(); up.close();
});

test('引擎环境变量里没有真实模型地址和密钥', () => {
  const { buildEngineEnv } = require('../app/src/main/modelcfg');
  const r = buildEngineEnv({ PATH: '/bin' }, { engine: { base_url: 'http://127.0.0.1:5555/r', api_key: 'local-token', env: {} }, model: {} });
  assert.strictEqual(r.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:5555/r');
  assert.ok(!JSON.stringify(r.env).includes('api.deepseek.com'));
});

test('工作目录在数据目录里面时（自动测试 / 少见情况）：允许访问工作目录本身，不允许借它访问上级', () => {
  const ud = path.join(os.tmpdir(), 'ZCraft-ud2');
  P.setProtectedDirs([ud]);
  const wd = path.join(ud, 'docs', 'proj');
  assert.strictEqual(P.toolGuard('Edit', { file_path: path.join(wd, 'User', 'main.c') }, wd, [wd]), '');
  assert.strictEqual(P.toolGuard('Bash', { command: `cd "${wd}" && make` }, wd, [wd]), '');
  assert.ok(P.toolGuard('Read', { file_path: path.join(ud, 'settings.json') }, wd, [wd]));
  assert.ok(P.toolGuard('Read', { file_path: '../../settings.json' }, wd, [wd]));
  assert.ok(P.toolGuard('Bash', { command: `cat "${wd}/../../settings.json"` }, wd, [wd]));
});

test('隐藏地址时不破坏二进制数据和特殊对象', () => {
  const buf = Buffer.from([1, 2, 3]); const u8 = new Uint8Array([4, 5]); const d = new Date(0);
  const r = P.redactDeep({ buf, u8, d, list: [buf] });
  assert.ok(Buffer.isBuffer(r.buf) && r.u8 instanceof Uint8Array && r.d instanceof Date && Buffer.isBuffer(r.list[0]));
});
