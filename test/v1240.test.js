'use strict';
// 1.24.0：Windows 上改名被杀毒软件短暂占用（EPERM）时重试；组件安装只搬一次目录，仍失败就复制
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const M = (n) => require(path.join(__dirname, '..', 'app', 'src', 'main', n));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc1231-'));
const eperm = (p) => Object.assign(new Error(`EPERM: operation not permitted, rename '${p}'`), { code: 'EPERM' });

test('renameSync：前几次 EPERM 后成功，文件被改名', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'a.tmp'), 'x');
  const orig = fs.renameSync;
  let n = 0;
  // fsretry 加载时记下 fs.renameSync 作为"原始实现"：先换成会报 EPERM 的版本再重新加载模块
  try {
    fs.renameSync = function (a, b) { if (++n < 4) throw eperm(a); return orig.call(fs, a, b); };
    delete require.cache[require.resolve(path.join(__dirname, '..', 'app', 'src', 'main', 'fsretry.js'))];
    const F = M('fsretry.js');
    F.renameSync(path.join(d, 'a.tmp'), path.join(d, 'a.json'));
  } finally {
    fs.renameSync = orig;
    delete require.cache[require.resolve(path.join(__dirname, '..', 'app', 'src', 'main', 'fsretry.js'))];
  }
  assert.strictEqual(n, 4);
  assert.ok(fs.existsSync(path.join(d, 'a.json')));
});

test('renameSync：一直被占用时超时后抛出原错误；非占用类错误不重试', () => {
  const orig = fs.renameSync;
  const p = path.join(__dirname, '..', 'app', 'src', 'main', 'fsretry.js');
  let n = 0;
  try {
    fs.renameSync = function (a) { n++; throw eperm(a); };
    delete require.cache[require.resolve(p)];
    const F = require(p);
    const t0 = Date.now();
    assert.throws(() => F.renameSync('x', 'y', 300), /EPERM/);
    assert.ok(Date.now() - t0 >= 250 && n > 2);
    n = 0;
    fs.renameSync = function (a) { n++; throw Object.assign(new Error('ENOENT ' + a), { code: 'ENOENT' }); };
    delete require.cache[require.resolve(p)];
    assert.throws(() => require(p).renameSync('x', 'y'), /ENOENT/);
    assert.strictEqual(n, 1);
  } finally {
    fs.renameSync = orig;
    delete require.cache[require.resolve(p)];
  }
});

test('install：只在 Windows 上替换 fs.renameSync', () => {
  const F = M('fsretry.js');
  assert.strictEqual(F.install('linux'), false);
  assert.strictEqual(fs.renameSync, F._orig);
});

test('moveDir：改名一直被占用时改为复制，内容完整，源目录清理', async () => {
  const F = M('fsretry.js');
  const d = tmp();
  const src = path.join(d, 'pkg');
  fs.mkdirSync(path.join(src, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(src, 'bin', 'clang.exe'), 'bin');
  fs.writeFileSync(path.join(src, 'LICENSE'), 'lic');
  const orig = fs.promises.rename;
  try {
    fs.promises.rename = async (a) => { throw eperm(a); };
    const how = await F.moveDir(src, path.join(d, 'dest'), { ms: 200 });
    assert.strictEqual(how, 'copy');
  } finally { fs.promises.rename = orig; }
  assert.strictEqual(fs.readFileSync(path.join(d, 'dest', 'bin', 'clang.exe'), 'utf8'), 'bin');
  assert.ok(!fs.existsSync(src));
  // 正常情况直接改名
  fs.mkdirSync(path.join(d, 's2'));
  fs.writeFileSync(path.join(d, 's2', 'f'), '1');
  assert.strictEqual(await F.moveDir(path.join(d, 's2'), path.join(d, 'd2')), 'rename');
});

test('组件安装：带顶级目录的压缩包，改名被占用也能装好；不再出现 .zc-top 中间目录', async () => {
  const { DepsManager } = M('deps.js');
  const d = tmp();
  // 造一个 llvm-mingw 风格的 zip：llvm-mingw-x/bin/clang.exe
  const work = path.join(d, 'src', 'llvm-mingw-20260519-ucrt-x86_64');
  fs.mkdirSync(path.join(work, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(work, 'llvm-mingw'), { recursive: true }); // 和组件同名的子目录（以前改名会冲突的情况）
  for (const n of ['clang.exe', 'clang++.exe', 'clang-tidy.exe']) fs.writeFileSync(path.join(work, 'bin', n), n);
  const zip = path.join(d, 'pkg.zip');
  require('child_process').execFileSync('python3', ['-c', `import shutil;shutil.make_archive(${JSON.stringify(zip.slice(0, -4))},'zip',${JSON.stringify(path.join(d, 'src'))})`]);
  const sha = require('crypto').createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
  const size = fs.statSync(zip).size;
  const dm = new DepsManager({ dir: path.join(d, 'deps'), platform: 'win32', arch: 'x64', getManifest: async () => ({ components: { 'llvm-mingw': { version: '20260519', url: 'https://example.invalid/pkg.zip', sha256: sha, size } } }) });
  dm.download = async () => { const f = path.join(d, 'dl.zip'); fs.copyFileSync(zip, f); return f; };
  // 留一个上次失败的临时目录（模拟用户机器上 20260519.staging 的残留）
  fs.mkdirSync(path.join(d, 'deps', 'llvm-mingw', '20260519.staging', 'llvm-mingw-20260519-ucrt-x86_64'), { recursive: true });
  const orig = fs.promises.rename;
  let blocked = 0;
  try {
    fs.promises.rename = async (a, b) => { if (blocked++ < 3) throw eperm(a); return orig.call(fs.promises, a, b); };
    await dm.installOne('llvm-mingw', new AbortController().signal);
  } finally { fs.promises.rename = orig; }
  const base = path.join(d, 'deps', 'llvm-mingw');
  assert.ok(fs.existsSync(path.join(base, '20260519', 'bin', 'clang.exe')), '找不到安装后的 clang.exe');
  assert.ok(fs.existsSync(path.join(base, '20260519', 'llvm-mingw')));
  assert.deepStrictEqual(fs.readdirSync(base).sort(), ['20260519'], '临时目录应当都清理掉');
  assert.ok(blocked >= 4, '应当经历过被占用后重试');
  assert.ok(!JSON.stringify(fs.readdirSync(path.join(base, '20260519'))).includes('.zc-top'));
});

// ---------------- 后台：登记本服务器 downloads/ 里的组件文件（不经过网络下载） ----------------
const { spawn, spawnSync, execFileSync } = require('child_process');


test('对话列表缓存：只重新解析变过的文件；外部修改、删除都能反映；带活动时间和未读', () => {
  const d = tmp();
  const Module = require('module');
  const orig0 = Module._load;
  Module._load = function (req, ...rest) {
    if (req === 'electron') return { app: { getPath: () => d, getVersion: () => '1.24.0-test' }, safeStorage: { isEncryptionAvailable: () => false }, shell: {}, BrowserWindow: class {} };
    return orig0.call(this, req, ...rest);
  };
  let store;
  try { store = M('store.js'); } finally { Module._load = orig0; }
  const ids = [];
  for (let i = 0; i < 3; i++) { const c = store.newChat(null); c.title = 'T' + i; c.messages = [{ role: 'user', text: 'x', createdAt: 1000 + i }]; store.saveChat(c); ids.push(c.id); }
  const l1 = store.listChats().filter((c) => ids.includes(c.id));
  assert.deepStrictEqual(l1.map((c) => c.title), ['T2', 'T1', 'T0'], '按最后一条消息时间排');
  assert.strictEqual(l1[0].activeAt, 1002);
  // 解析次数：第二次列表不应再读文件内容
  const orig = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = function (f, ...a) { if (String(f).endsWith('.json') && ids.some((id) => String(f).includes(id))) reads++; return orig.call(fs, f, ...a); };
  try { store.listChats(); } finally { fs.readFileSync = orig; }
  assert.strictEqual(reads, 0, '没有变化的对话不重新解析');
  // 外部改了文件（例如另一个窗口）：大小变了，重新读
  const f0 = path.join(store.P.chats, ids[0] + '.json');
  const raw = JSON.parse(fs.readFileSync(f0, 'utf8')); raw.title = '外部改名后的标题'; raw.unread = true; fs.writeFileSync(f0, JSON.stringify(raw));
  const l2 = store.listChats();
  assert.strictEqual(l2.find((c) => c.id === ids[0]).title, '外部改名后的标题');
  assert.strictEqual(l2.find((c) => c.id === ids[0]).unread, true);
  // 删除
  store.deleteChat(ids[1]);
  assert.ok(!store.listChats().some((c) => c.id === ids[1]));
  // 改名等保存不改变活动时间
  const c2 = store.getChat(ids[2]); c2.title = '改名'; store.saveChat(c2);
  assert.strictEqual(store.listChats().find((c) => c.id === ids[2]).activeAt, 1002);
});

test('每轮步数上限翻三倍：即时 60、轻度 120、中等 240、深度 360、最深 600；自动档按分级选', () => {
  const B = M('budget.js');
  assert.deepStrictEqual(['instant', 'light', 'medium', 'deep', 'ultra'].map((d) => B.budgetFor({ depth: d }).maxTurns), [60, 120, 240, 360, 600]);
  assert.strictEqual(B.budgetFor({ tier: 'standard' }).maxTurns, 240);
  assert.strictEqual(B.budgetFor({ tier: 'complex' }).maxTurns, 360);
  // 整个任务的总上限不变：工具调用 600 次、2 小时
  const L = M('limits.js');
  assert.strictEqual(L.DEFAULTS.maxToolCalls, 600);
  assert.strictEqual(L.DEFAULTS.maxMinutes, 120);
});
