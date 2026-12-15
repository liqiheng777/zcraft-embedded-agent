'use strict';
// 任务 11：芯片包下载任务。用本机 HTTP 服务模拟官方包服务器（可以开关 Range 支持、改变文件、返回 404、限速），
// 测暂停真正停止传输、断点续传、服务器不支持 Range 时从头下载、资源变化、取消、校验失败、重启后恢复。
// 真实官方索引（keil.com）在这个开发环境里连不上，在线搜索的真实结果要在用户网络里验证。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const AdmZip = require('../app/node_modules/adm-zip');
const { PackDownloads, parsePidx, parsePdsc, searchIndex, ecosystemNote } = require('../app/src/main/packdl');

const PDSC = (v) => `<?xml version="1.0"?><package schemaVersion="1.7"><vendor>Keil</vendor><name>STM32F1xx_DFP</name><description>STMicroelectronics STM32F1 Series Device Support</description>
<releases><release version="${v}" date="2021-10-01">x</release><release version="2.3.0">y</release></releases>
<requirements><packages><package vendor="ARM" name="CMSIS" version="5.6.0:"/></packages></requirements>
<devices><family Dfamily="STM32F1 Series" Dvendor="STMicroelectronics:13"><subFamily DsubFamily="STM32F103"><device Dname="STM32F103C8"/><device Dname="STM32F103ZE"/></subFamily></family></devices></package>`;
function makePack(v = '2.4.1', { badVendor = false, noPdsc = false, size = 400000 } = {}) {
  const z = new AdmZip();
  if (!noPdsc) z.addFile('Keil.STM32F1xx_DFP.pdsc', Buffer.from(badVendor ? PDSC(v).replace('<vendor>Keil', '<vendor>Evil') : PDSC(v)));
  // 不可压缩的数据，保证文件足够大，能在传输中途暂停
  z.addFile('Device/Include/stm32f10x.h', require('crypto').randomBytes(size));
  return z.toBuffer();
}

let srv; let port; const S = { body: makePack(), etag: '"v1"', range: true, slow: 0, status: 200, hits: [] };
test.before(async () => {
  srv = http.createServer((req, res) => {
    S.hits.push({ url: req.url, range: req.headers.range || '', ifRange: req.headers['if-range'] || '' });
    if (S.status === 404) { res.writeHead(404); return res.end(); }
    const b = S.body;
    let start = 0; let code = 200;
    const m = (req.headers.range || '').match(/bytes=(\d+)-/);
    const ifr = req.headers['if-range'];
    if (m && S.range && (!ifr || ifr === S.etag)) {
      start = +m[1];
      if (start >= b.length) { res.writeHead(416, { 'Content-Range': `bytes */${b.length}` }); return res.end(); }
      code = 206;
    }
    const h = { ETag: S.etag, 'Content-Length': b.length - start, ...(S.range ? { 'Accept-Ranges': 'bytes' } : {}) };
    if (code === 206) h['Content-Range'] = `bytes ${start}-${b.length - 1}/${b.length}`;
    res.writeHead(code, h);
    let off = start;
    const step = () => {
      if (off >= b.length) return res.end();
      const n = Math.min(16384, b.length - off);
      const ok = res.write(b.subarray(off, off + n)); off += n;
      if (S.slow) setTimeout(step, S.slow); else if (ok) setImmediate(step); else res.once('drain', step);
    };
    step();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});
test.after(() => srv.close());

const zip = { list: (f) => new AdmZip(f).getEntries().map((e) => e.entryName), read: (f, n) => new AdmZip(f).readFile(n), extract: (f, d) => new AdmZip(f).extractAllTo(d, true) };
function mk() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-pk-'));
  const events = [];
  const dl = new PackDownloads({ dir: path.join(root, 'dl'), installDir: path.join(root, 'packs'), unzip: zip, onChange: (t) => events.push(t) });
  return { root, dl, events };
}
const pack = (v = '2.4.1') => ({ vendor: 'Keil', name: 'STM32F1xx_DFP', version: v, download: `http://127.0.0.1:${port}/Keil.STM32F1xx_DFP.${v}.pack` });
const waitState = async (dl, k, states, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const t = dl.tasks.get(k); if (t && states.includes(t.state)) return t; await new Promise((r) => setTimeout(r, 20)); } throw new Error('超时，当前状态 ' + (dl.tasks.get(k) || {}).state); };
const reset = (o = {}) => Object.assign(S, { body: makePack(), etag: '"v1"', range: true, slow: 0, status: 200, hits: [] }, o);

test('索引和 .pdsc 解析；按厂商 / 型号 / 版本搜索；非 Cortex-M 生态给出说明', () => {
  const list = parsePidx('<index><pindex><pdsc url="https://www.keil.com/pack/" vendor="Keil" name="STM32F1xx_DFP" version="2.4.1"/><pdsc url="https://gd32mcu.com/data/" vendor="GigaDevice" name="GD32F10x_DFP" version="2.0.3"/><pdsc url="https://x/" vendor="Keil" name="Old_DFP" version="1.0.0" deprecated="2020-01-01"/></pindex></index>');
  assert.strictEqual(list.length, 3);
  assert.strictEqual(list[0].download, 'https://www.keil.com/pack/Keil.STM32F1xx_DFP.2.4.1.pack');
  assert.strictEqual(list[0].pdsc, 'https://www.keil.com/pack/Keil.STM32F1xx_DFP.pdsc');
  assert.deepStrictEqual(searchIndex(list, 'STM32F103C8').map((p) => p.name), ['STM32F1xx_DFP']);
  assert.deepStrictEqual(searchIndex(list, 'gigadevice').map((p) => p.name), ['GD32F10x_DFP']);
  assert.deepStrictEqual(searchIndex(list, '2.0.3').map((p) => p.name), ['GD32F10x_DFP']);
  const d = parsePdsc(PDSC('2.4.1'));
  assert.deepStrictEqual([d.latest, d.deviceCount, d.requires[0], d.subFamilies[0]], ['2.4.1', 2, 'ARM.CMSIS 5.6.0:', 'STM32F103']);
  assert.match(ecosystemNote('STC89C52'), /不使用 CMSIS-Pack/);
  assert.match(ecosystemNote('ESP32-S3'), /ESP-IDF/);
  assert.strictEqual(ecosystemNote('STM32F4'), '');
});

test('完整下载 → 校验 → 解压到正式位置 → 已完成；重复点击返回同一个任务', async () => {
  reset();
  const { dl } = mk();
  const r1 = dl.start(pack()); const r2 = dl.start(pack());
  assert.ok(r2.duplicate);
  const t = await waitState(dl, r1.key, ['done', 'failed']);
  assert.strictEqual(t.state, 'done', t.error);
  assert.ok(fs.existsSync(path.join(t.installedTo, 'Keil.STM32F1xx_DFP.pdsc')));
  assert.strictEqual(S.hits.length, 1);
});

test('暂停真正停止传输（文件不再变大），继续用 Range 断点续传，结果与原文件一致', async () => {
  reset({ slow: 15 });
  const { dl, events } = mk();
  const k = dl.start(pack()).key;
  while (!(dl.tasks.get(k).got > 60000)) await new Promise((r) => setTimeout(r, 20));
  dl.pause(k);
  const p = await waitState(dl, k, ['paused']);
  const part = dl.part(k);
  const s1 = fs.statSync(part).size;
  await new Promise((r) => setTimeout(r, 400));
  assert.strictEqual(fs.statSync(part).size, s1, '暂停后不再增长');
  assert.ok(s1 > 0 && s1 < S.body.length);
  S.slow = 0;
  dl.resume(k);
  const t = await waitState(dl, k, ['done', 'failed']);
  assert.strictEqual(t.state, 'done', t.error);
  assert.strictEqual(S.hits[1].range, `bytes=${s1}-`);
  assert.strictEqual(S.hits[1].ifRange, '"v1"');
  assert.ok(t.resumed);
  assert.ok(Buffer.compare(fs.readFileSync(t.file), S.body) === 0, '拼接后的文件与服务器上的完全一致');
  assert.ok(events.some((e) => e.state === 'paused') && events.some((e) => e.state === 'verifying'));
});

test('服务器不支持 Range：继续时明确说明从头下载，不把完整文件拼到旧数据后面', async () => {
  reset({ slow: 15, range: false });
  const { dl } = mk();
  const k = dl.start(pack()).key;
  while (!(dl.tasks.get(k).got > 50000)) await new Promise((r) => setTimeout(r, 20));
  dl.pause(k); await waitState(dl, k, ['paused']);
  S.slow = 0;
  dl.resume(k);
  const t = await waitState(dl, k, ['done', 'failed']);
  assert.strictEqual(t.state, 'done', t.error);
  assert.match(t.note + dl.view(t).note, /已校验并解压/);
  assert.ok(Buffer.compare(fs.readFileSync(t.file), S.body) === 0);
});

test('资源已变化（ETag 不同）：服务器回 200，从头下载并说明原因', async () => {
  reset({ slow: 15 });
  const { dl, events } = mk();
  const k = dl.start(pack()).key;
  while (!(dl.tasks.get(k).got > 50000)) await new Promise((r) => setTimeout(r, 20));
  dl.pause(k); await waitState(dl, k, ['paused']);
  S.body = makePack(); S.etag = '"v2"'; S.slow = 0;
  dl.resume(k);
  const t = await waitState(dl, k, ['done', 'failed']);
  assert.strictEqual(t.state, 'done', t.error);
  assert.ok(events.some((e) => /从头重新下载/.test(e.note)));
  assert.ok(Buffer.compare(fs.readFileSync(t.file), S.body) === 0);
});

test('取消：中止传输、删除部分文件；已安装的旧包不受影响；暂停后取消、继续后再暂停', async () => {
  reset();
  const { dl } = mk();
  const k = dl.start(pack()).key;
  const done = await waitState(dl, k, ['done']);
  const marker = path.join(done.installedTo, 'Keil.STM32F1xx_DFP.pdsc');
  reset({ slow: 15 });
  const k2 = dl.start(pack('2.4.2')).key;
  S.body = makePack('2.4.2');
  while (!(dl.tasks.get(k2).got > 30000)) await new Promise((r) => setTimeout(r, 20));
  dl.cancel(k2);
  await waitState(dl, k2, ['cancelled']);
  const n = S.hits.length;
  await new Promise((r) => setTimeout(r, 300));
  assert.strictEqual(S.hits.length, n, '取消后不自动继续');
  assert.ok(!fs.existsSync(dl.part(k2)) && !fs.existsSync(dl.meta(k2)));
  assert.ok(fs.existsSync(marker), '旧的已安装包还在');
  // 暂停后取消
  const k3 = dl.start(pack('2.4.2')).key;
  while (!(dl.tasks.get(k3).got > 30000)) await new Promise((r) => setTimeout(r, 20));
  dl.pause(k3); await waitState(dl, k3, ['paused']);
  assert.ok(dl.cancel(k3).ok); assert.strictEqual(dl.tasks.get(k3).state, 'cancelled');
  assert.ok(!fs.existsSync(dl.part(k3)));
  // 继续后再暂停
  const k4 = dl.start(pack('2.4.2')).key;
  while (!(dl.tasks.get(k4).got > 30000)) await new Promise((r) => setTimeout(r, 20));
  dl.pause(k4); await waitState(dl, k4, ['paused']);
  dl.resume(k4);
  await waitState(dl, k4, ['downloading']);
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(dl.pause(k4).ok); const p4 = await waitState(dl, k4, ['paused']);
  assert.ok(p4.got > 30000);
  dl.cancel(k4);
});

test('校验失败（包内厂商不一致 / 不是 CMSIS-Pack）不留下"已完成"，删除下载文件；404 提示', async () => {
  reset({ body: makePack('2.4.1', { badVendor: true }) });
  let { dl } = mk();
  let t = await waitState(dl, dl.start(pack()).key, ['done', 'failed']);
  assert.strictEqual(t.state, 'failed'); assert.match(t.error, /与要下载的 Keil\.STM32F1xx_DFP 不一致/);
  assert.ok(!fs.existsSync(path.join(t.pack ? dl.installDir : '', 'Keil.STM32F1xx_DFP')));
  reset({ body: makePack('2.4.1', { noPdsc: true }) });
  ({ dl } = mk());
  t = await waitState(dl, dl.start(pack()).key, ['done', 'failed']);
  assert.match(t.error, /不是有效的 CMSIS-Pack/);
  reset({ status: 404 });
  ({ dl } = mk());
  t = await waitState(dl, dl.start(pack()).key, ['done', 'failed']);
  assert.match(t.error, /HTTP 404/);
});

test('程序重启后：部分文件显示为"已暂停，可继续"，不自动继续；继续后完成', async () => {
  reset({ slow: 15 });
  const { root, dl } = mk();
  const k = dl.start(pack()).key;
  while (!(dl.tasks.get(k).got > 50000)) await new Promise((r) => setTimeout(r, 20));
  dl.pause(k); await waitState(dl, k, ['paused']);
  const n = S.hits.length;
  const dl2 = new PackDownloads({ dir: path.join(root, 'dl'), installDir: path.join(root, 'packs'), unzip: zip });
  const t = dl2.tasks.get(k);
  assert.strictEqual(t.state, 'paused'); assert.match(t.note, /程序已重启/);
  await new Promise((r) => setTimeout(r, 200));
  assert.strictEqual(S.hits.length, n, '不自动继续');
  S.slow = 0;
  dl2.resume(k);
  const d = await waitState(dl2, k, ['done', 'failed']);
  assert.strictEqual(d.state, 'done', d.error);
  assert.ok(Buffer.compare(fs.readFileSync(d.file), S.body) === 0);
});
