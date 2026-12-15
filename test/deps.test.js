/** 开发环境依赖管理器与安装器中立性（V2.1 第 5 节）。下载源为模拟（本地生成的 zip），标记为模拟测试 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { DepsManager, COMPONENTS } = require('../app/src/main/deps');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
function makeZip(files, topDir) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-zipsrc-'));
  const root = topDir ? path.join(d, topDir) : d;
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); }
  const out = path.join(os.tmpdir(), `zc-${Date.now()}-${Math.random().toString(36).slice(2)}.zip`);
  execFileSync('zip', ['-qr', out, '.'], { cwd: d });
  return fs.readFileSync(out);
}
/** 模拟 fetch：按 URL 返回指定内容；可设定失败的 URL */
function fakeFetch(map, { fail = [] } = {}) {
  return async (url, { signal } = {}) => {
    if (fail.includes(url)) return { ok: false, status: 503, headers: { get: () => null } };
    const buf = map[url];
    if (!buf) return { ok: false, status: 404, headers: { get: () => null } };
    return {
      ok: true, status: 200, headers: { get: (k) => (k === 'content-length' ? String(buf.length) : null) },
      body: (async function* () { for (let i = 0; i < buf.length; i += 4096) { if (signal && signal.aborted) throw new Error('aborted'); yield buf.subarray(i, i + 4096); } })(),
    };
  };
}
function mgr(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-deps-'));
  let settings = {};
  return new DepsManager({
    dir, platform: 'win32', arch: 'x64',
    getSettings: () => settings, saveSettings: (p) => { settings = { ...settings, ...p }; },
    run: async (cmd, args) => (/openocd/i.test(cmd) && args[0] === '--version' ? { ok: true, out: '', err: 'xPack Open On-Chip Debugger 0.12.0+dev' } : { ok: false, out: '', err: 'not found', code: 1 }),
    ...extra,
  });
}

test('组件清单：每个组件都有许可、官方页面和说明；Keil / ST-Link 驱动只检测不下载', () => {
  for (const [id, c] of Object.entries(COMPONENTS)) {
    assert.ok(c.license && c.homepage && c.note, id);
    assert.ok(['managed', 'pip', 'detect_only'].includes(c.kind), id);
  }
  assert.strictEqual(COMPONENTS['keil-mdk'].kind, 'detect_only');
  assert.strictEqual(COMPONENTS['stlink-driver'].kind, 'detect_only');
});

test('没有在后台登记地址和 SHA256、也没有内置来源的组件不会自动下载，给出官方页面', async () => {
  // 1.8.0：arm-gcc / openocd 有内置来源（见下一个测试），这里用没有内置来源的驱动包检查
  const m = mgr({ getManifest: async () => ({ components: { 'stlink-driver-pkg': { version: '2.0', url: 'https://x/d.zip', sha256: '' } } }) });
  const p = await m.plan('stlink-driver-pkg');
  assert.strictEqual(p.can_auto, false);
  assert.match(p.steps[0].why, /缺少下载地址或 SHA256/);
  await assert.rejects(m.install('stlink-driver-pkg'), (e) => e.code === 'not_auto' && /st\.com/.test(e.homepage));
  const none = await mgr().plan('stlink-driver-pkg');
  assert.match(none.steps[0].why, /还没有登记/);
  assert.strictEqual((await mgr().plan('keil-mdk')).steps[0].can_auto, false);
});

test('已登记组件：下载 → 校验 SHA256 → 解压到独立目录（去掉顶层文件夹）→ 验证 → 记录；主地址失败自动换镜像', async () => {
  const zip = makeZip({ 'bin/openocd.exe': 'fake-exe', 'scripts/target/stm32f1x.cfg': '#' }, 'xpack-openocd-0.12.0');
  const reg = { version: '0.12.0', url: 'https://main/o.zip', mirrors: ['https://mirror/o.zip'], sha256: sha(zip), size: zip.length };
  const prog = [];
  const m = mgr({ getManifest: async () => ({ components: { openocd: reg } }), fetchImpl: fakeFetch({ 'https://mirror/o.zip': zip }, { fail: ['https://main/o.zip'] }) });
  m.onProgress = (p) => prog.push(p.stage);
  const r = await m.install('openocd');
  assert.ok(r.ok);
  assert.strictEqual(r.detected.source, 'managed');
  assert.ok(r.detected.path.endsWith(path.join('openocd', '0.12.0', 'bin', 'openocd.exe')));
  assert.ok(prog.includes('download') && prog.includes('extract') && prog.includes('done'));
  assert.ok(!fs.readdirSync(path.join(m.dir, 'tmp')).length, '临时文件已清理');
  assert.match(fs.readFileSync(m.logFile('openocd'), 'utf8'), /失败：HTTP 503[\s\S]*安装完成/);
  // 卸载只删 ZCraft 管理的
  assert.ok((await m.uninstall('openocd')).ok);
  assert.strictEqual((await m.detect('openocd')).found, false);
  assert.strictEqual((await m.uninstall('openocd')).ok, false);
});

test('SHA256 不一致 / 压缩包内容不对 / 取消：安装失败且不留下半成品，原状态不变', async () => {
  const zip = makeZip({ 'bin/openocd.exe': 'x' });
  const bad = mgr({ getManifest: async () => ({ components: { openocd: { version: '1', url: 'https://a/o.zip', sha256: 'f'.repeat(64), size: zip.length } } }), fetchImpl: fakeFetch({ 'https://a/o.zip': zip }) });
  await assert.rejects(bad.install('openocd'), /校验失败/);
  assert.deepStrictEqual(bad.state(), {});
  assert.ok(!fs.existsSync(path.join(bad.dir, 'openocd')));

  const wrong = makeZip({ 'readme.txt': 'not openocd' });
  const w = mgr({ getManifest: async () => ({ components: { openocd: { version: '1', url: 'https://a/o.zip', sha256: sha(wrong), size: wrong.length } } }), fetchImpl: fakeFetch({ 'https://a/o.zip': wrong }) });
  await assert.rejects(w.install('openocd'), /找不到 bin\/openocd\.exe/);
  assert.ok(!fs.existsSync(path.join(w.dir, 'openocd', '1')));

  const big = Buffer.alloc(2 * 1024 * 1024, 1);
  const c = mgr({ getManifest: async () => ({ components: { openocd: { version: '1', url: 'https://a/o.zip', sha256: sha(big), size: big.length } } }),
    fetchImpl: async (url, { signal }) => ({ ok: true, headers: { get: () => String(big.length) }, body: (async function* () { for (let i = 0; i < 512; i++) { await new Promise((r) => setTimeout(r, 5)); if (signal.aborted) throw new Error('aborted'); yield big.subarray(i * 4096, i * 4096 + 4096); } })() }) });
  const p = c.install('openocd');
  setTimeout(() => c.cancel('openocd'), 50);
  await assert.rejects(p, (e) => e.code === 'cancelled');
  assert.deepStrictEqual(c.state(), {});
  assert.ok(!c.jobs.has('openocd'), '取消后可以重试');
});

test('磁盘空间不足时不下载', async () => {
  const m = mgr({ getManifest: async () => ({ components: { openocd: { version: '1', url: 'https://a/o.zip', sha256: 'a'.repeat(64), size: 1e15 } } }), fetchImpl: fakeFetch({}) });
  await assert.rejects(m.install('openocd'), (e) => e.code === 'disk_full');
});

test('嵌入式 Python 安装后打开 site；pyOCD 依赖 Python 且只装进 ZCraft 专用 Python', async () => {
  const zip = makeZip({ 'python.exe': 'py', 'python312._pth': 'python312.zip\n.\n#import site\n' });
  const m = mgr({ getManifest: async () => ({ components: { python: { version: '3.12.8', url: 'https://p/py.zip', sha256: sha(zip), size: zip.length } } }), fetchImpl: fakeFetch({ 'https://p/py.zip': zip }) });
  const plan = await m.plan('pyocd');
  assert.deepStrictEqual(plan.steps.map((s) => s.id), ['python', 'pyocd'], '先装 Python 再装 pyOCD');
  await m.installOne('python', new AbortController().signal);
  const pth = fs.readFileSync(path.join(m.dir, 'python', '3.12.8', 'python312._pth'), 'utf8');
  assert.match(pth, /^import site/m);
  assert.match(pth, /Lib\\site-packages/);
  // 系统里的 Python 不会被 pip 安装使用
  const sys = mgr({ getSettings: () => ({ depsPaths: { python: __filename } }) });
  await assert.rejects(sys.pipInstall('pyocd', new AbortController().signal), /ZCraft 专用的 Python/);
});

test('兼容已有环境：用户指定路径优先；不存在的路径被拒绝', async () => {
  const m = mgr();
  const fake = path.join(m.dir, 'my-openocd.exe');
  fs.mkdirSync(m.dir, { recursive: true });
  fs.writeFileSync(fake, 'x');
  const d = await m.setCustomPath('openocd', fake);
  assert.strictEqual(d.found, true);
  assert.strictEqual(d.source, 'custom');
  await assert.rejects(m.setCustomPath('openocd', path.join(m.dir, 'nope.exe')), /不存在/);
});

test('按需依赖：按芯片生态的真实能力判断，不默认推定 STM32', async () => {
  const m = mgr({ findUV4: async () => '' });
  const f1 = await m.neededFor('STM32F103C8T6', 'probe_read');
  assert.ok(f1.supported);
  assert.deepStrictEqual(f1.missing, ['pyocd|openocd']);
  assert.strictEqual((await m.neededFor('ESP32-S3', 'probe_read')).supported, false);
  assert.strictEqual((await m.neededFor('', 'probe_read')).supported, false, '未知芯片不安装任何调试工具');
  assert.strictEqual((await m.neededFor('STM32F407VET6', 'probe_read')).supported, false);
  assert.deepStrictEqual((await m.neededFor('STC89C52RC', 'build')).missing, [], '1.11.0：51 用适配包里的 SDCC 或 Keil C51，由 chippacks.js 判断');
});

test('1.8.0 内置来源：编译器和 OpenOCD 版本固定、SHA256 为 64 位十六进制，只用 xPack 官方发布地址；没有登记也能自动安装', async () => {
  const { BUILTIN_SOURCES, BASE_COMPONENTS } = require('../app/src/main/deps');
  assert.deepStrictEqual(BASE_COMPONENTS, ['arm-gcc', 'openocd']);
  for (const id of BASE_COMPONENTS) {
    const b = BUILTIN_SOURCES[id];
    assert.ok(b.sources.length >= 1);
    for (const s of b.sources) assert.match(s.url, /^https:\/\/github\.com\/xpack-dev-tools\//);
    for (const s of b.sources) { assert.match(s.sha256, /^[0-9a-f]{64}$/); assert.ok(s.size > 1e6); }
  }
  const m = mgr({ platform: 'win32', arch: 'x64' });
  const reg = await m.registration('arm-gcc');
  assert.strictEqual(reg.version, '14.2.1-1.1');
  assert.strictEqual(reg.sources.length, 1);
  // 后台登记了不同版本时只用后台的
  const m2 = mgr({ platform: 'win32', arch: 'x64', getManifest: async () => ({ components: { 'arm-gcc': { version: '15.0', url: 'https://srv/g.7z', sha256: 'a'.repeat(64), size: 10 } } }) });
  const r2 = await m2.registration('arm-gcc');
  assert.deepStrictEqual(r2.sources.map((x) => x.url), ['https://srv/g.7z']);
});

test('已经装好的组件（含用户自己装在系统里的）不再安装，也不安装它的依赖', async () => {
  const m = mgr();
  fs.mkdirSync(m.dir, { recursive: true });
  const fake = path.join(m.dir, 'pyocd.exe');
  fs.writeFileSync(fake, 'x');
  await m.setCustomPath('pyocd', fake);
  const p = await m.plan('pyocd');
  assert.strictEqual(p.nothing_to_do, true);
  assert.deepStrictEqual(p.steps, []);
});
