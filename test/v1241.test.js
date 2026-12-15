'use strict';
// 1.24.1：性能（长字符串隐藏、检查点、快照、任务记录合并写盘）与本机卡顿记录
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');




// ---------------- 1.24.1 卡顿排查 ----------------
const Module = require('module');
function withElectron(dir, fn) {
  const orig = Module._load;
  Module._load = function (req, ...rest) {
    if (req === 'electron') return { app: { getPath: () => dir, getVersion: () => '1.24.1-test', isPackaged: false }, safeStorage: { isEncryptionAvailable: () => false }, shell: {}, BrowserWindow: class {} };
    return orig.call(this, req, ...rest);
  };
  try { return fn(); } finally { Module._load = orig; }
}
const MP = (n) => path.join(__dirname, '..', 'app', 'src', 'main', n);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc1241p-'));

test('隐藏服务器地址：很长的字母数字串不再卡住（以前耗时随长度平方增长）；地址仍然全部隐藏', () => {
  const P = withElectron(tmp(), () => require(MP('privacy.js')));
  P.addHost('https://zc.example-server.com/app/');
  const long = 'A1b2C3'.repeat(20000);   // 12 万个字母数字，没有分隔符
  let t = Date.now();
  assert.strictEqual(P.redactText(long), long);
  const withHost = long + ' 地址 https://zc.example-server.com:8443/app/api.php?a=1 结束 ' + long + 'zc.example-server.com';
  const r = P.redactText(withHost);
  assert.ok(Date.now() - t < 500, '应当在 0.5 秒内完成，实际 ' + (Date.now() - t) + ' 毫秒');
  assert.doesNotMatch(r, /example-server/i);
  assert.match(r, / 地址 （已隐藏） 结束 /);
  assert.strictEqual(P.redactText('连接 http://ZC.EXAMPLE-SERVER.COM/x 失败'), '连接 （已隐藏） 失败');
  assert.strictEqual(P.redactText('子域名 api.zc.example-server.com 也隐藏'), '子域名 （已隐藏） 也隐藏');
  // 整个对话对象：300 条消息、带长代码和图片数据，也很快
  const chat = { messages: [] };
  for (let i = 0; i < 300; i++) chat.messages.push({ text: long.slice(0, 5000), blocks: [{ type: 'tool', result: long.slice(0, 3000) }] });
  t = Date.now(); P.redactDeep(chat); assert.ok(Date.now() - t < 1000, '对话对象 ' + (Date.now() - t) + ' 毫秒');
});

test('工程检查点：跳过 Android / Gradle 缓存目录和二进制文件；异步版和同步版结果一致', async () => {
  const { CheckpointService } = require(MP('checkpoint.js'));
  const root = tmp();
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'main.c'), 'int main(){}\n');
  fs.writeFileSync(path.join(root, 'src', 'logo.png'), Buffer.alloc(100, 1));
  fs.mkdirSync(path.join(root, '.gradle', 'caches'), { recursive: true });
  fs.writeFileSync(path.join(root, '.gradle', 'caches', 'x.bin'), 'x');
  fs.mkdirSync(path.join(root, 'app', 'build', 'intermediates'), { recursive: true });
  fs.writeFileSync(path.join(root, 'app', 'build', 'intermediates', 'A.class'), 'x');
  fs.mkdirSync(path.join(root, 'sdk', 'platforms'), { recursive: true });
  fs.writeFileSync(path.join(root, 'sdk', 'platforms', 'android.jar'), Buffer.alloc(2000, 2));
  fs.writeFileSync(path.join(root, 'sdk', 'platforms', 'hal.c'), 'void f(){}\n');
  const cps = new CheckpointService(tmp());
  const a = cps.scan('p1', root);
  const b = await cps.scanAsync('p1', root);
  assert.deepStrictEqual(Object.keys(a.files).sort(), ['sdk/platforms/hal.c', 'src/main.c'], '只收源码，跳过图片、jar、.gradle、build');
  assert.deepStrictEqual(Object.keys(b.files).sort(), Object.keys(a.files).sort());
  const cp = await cps.createAsync('p1', root, { kind: 'before' });
  assert.ok(cp.id && cp.files['src/main.c']);
});

test('工作目录快照：异步版和同步版结果一致，异步版不长时间占住主线程', async () => {
  const W = require(MP('wssnap.js'));
  const root = tmp();
  for (let d = 0; d < 40; d++) { const p = path.join(root, 'lib', 'm' + d); fs.mkdirSync(p, { recursive: true }); for (let f = 0; f < 50; f++) fs.writeFileSync(path.join(p, `f${f}.c`), ''); }
  fs.mkdirSync(path.join(root, '.gradle'), { recursive: true }); fs.writeFileSync(path.join(root, '.gradle', 'x'), '');
  const s = W.snapshot(root);
  let maxGap = 0, last = Date.now();
  const iv = setInterval(() => { const n = Date.now(); maxGap = Math.max(maxGap, n - last); last = n; }, 1);
  const a = await W.snapshotAsync(root);
  clearInterval(iv);
  assert.strictEqual(a.files.size, 2000);
  assert.deepStrictEqual([...a.files.keys()].sort(), [...s.files.keys()].sort());
  assert.ok(![...a.files.keys()].some((k) => k.startsWith('.gradle')));
  assert.ok(maxGap < 60, '异步遍历期间计时器最长等待 ' + maxGap + ' 毫秒');
});

test('任务记录：运行中合并写盘（不再每一步都重写整个文件）；结束、退出时立即写；读到的是副本', () => {
  const { TaskStore } = require(MP('tasks.js'));
  const dir = tmp();
  const ts = new TaskStore(dir);
  const t = ts.create({ chatId: 'c1', turnId: 't1', title: '测试' });
  const f = path.join(dir, t.id + '.json');
  const origW = fs.writeFileSync;
  let writes = 0;
  fs.writeFileSync = function (p, ...a) { if (String(p).startsWith(f)) writes++; return origW.call(fs, p, ...a); };
  try {
    for (let i = 0; i < 200; i++) { ts.stepStart(t.id, { toolUseId: 'u' + i, name: 'Bash', input: { command: 'echo ' + i } }); ts.stepResult(t.id, { toolUseId: 'u' + i, ok: true, result: 'ok' }); }
  } finally { fs.writeFileSync = origW; }
  assert.ok(writes <= 1, '400 次更新只应写盘 0～1 次，实际 ' + writes);
  assert.strictEqual(ts.get(t.id).steps.length, 200, '读到的是内存里的最新状态');
  const copy = ts.get(t.id); copy.title = '外面改了'; assert.strictEqual(ts.get(t.id).title, '测试', 'get 返回副本');
  ts.flushAll();
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).steps.length, 200, '退出前写盘');
  ts.finish(t.id, { status: 'done' });
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).status, 'done', '结束时立即写盘');
  ts.removeForChat('c1');
  assert.ok(!fs.existsSync(f));
});

test('卡顿记录：记录主进程卡住、很慢的请求、界面长任务；汇总按累计时长排序；不收内容', async () => {
  const { LagMonitor } = require(MP('lagmon.js'));
  const file = path.join(tmp(), 'lag.json');
  let now = 1_700_000_000_000;
  const L = new LagMonitor(file, { now: () => now });
  const id = L.ipcStart('chats:get');
  L.setPhase('正在保存工程检查点…');
  L.add({ kind: 'main', ms: 1200, what: L.what() });
  now += 1500; L.ipcEnd(id);
  L.ui({ ms: 450, page: 'chat', side: 'files', msgs: 300, action: '你可不可也开发…' });
  L.ui({ ms: 'x' });
  const s = L.summary(7);
  assert.strictEqual(s.count, 3);
  assert.match(s.text, /主进程卡住 1 次，最长 1\.2 秒.*处理中的请求：chats:get；AI 阶段：正在保存工程检查点/);
  assert.match(s.text, /请求很慢 1 次，最长 1\.5 秒.*chats:get/);
  assert.match(s.text, /界面卡住 1 次.*页面 chat；工作区 files；当前对话 300 条消息/);
  L.saveNow();
  assert.strictEqual(new LagMonitor(file, { now: () => now }).items.length, 3, '保存在本机');
});
