'use strict';
// 任务 12：Keil 自动发现。在 Linux 上用构造的注册表输出、快捷方式和 Windows 路径的虚拟文件系统测试，
// 只能算模拟；真实 Windows 上的发现结果另行记录（交付文档"待 Windows 验证"）。
const test = require('node:test');
const assert = require('node:assert');
const { KeilFinder, parseReg, cleanPath, uv4Candidates } = require('../app/src/main/keilfind');

/** 虚拟 Windows 文件系统：传入文件列表，自动生成所有上级目录；路径不区分大小写 */
function vfs(files, mtime = 1000) {
  const f = new Map(); const d = new Set();
  for (const [p, size] of Object.entries(files)) {
    f.set(p.toLowerCase(), size);
    let x = p; while (x.includes('\\')) { x = x.slice(0, x.lastIndexOf('\\')); d.add((x.length === 2 ? x + '\\' : x).toLowerCase()); }
  }
  const exists = (p) => f.has(p.toLowerCase()) || d.has(p.toLowerCase().replace(/\\$/, '')) || d.has(p.toLowerCase());
  const stat = (p) => ({ isFile: () => f.has(p.toLowerCase()), size: f.get(p.toLowerCase()), mtimeMs: mtime });
  const readdir = (dir) => {
    const base = dir.toLowerCase().replace(/\\$/, '') + '\\';
    const names = new Map();
    const orig = [...Object.keys(files)];
    for (const p of orig) {
      if (!p.toLowerCase().startsWith(base)) continue;
      const rest = p.slice(base.length); const i = rest.indexOf('\\');
      names.set(i < 0 ? rest : rest.slice(0, i), i >= 0);
    }
    if (!names.size && !exists(dir)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
    return [...names].map(([name, isDir]) => ({ name, isDirectory: () => isDir }));
  };
  return { exists, stat, readdir };
}
const MDK = (root, ver = '5.38') => ({ [`${root}\\UV4\\UV4.exe`]: 4000000 + ver.length, [`${root}\\ARM\\ARMCLANG\\bin\\armclang.exe`]: 1, [`${root}\\ARM\\ARMCC\\bin\\armcc.exe`]: 1 });
const C51 = (root) => ({ [`${root}\\UV4\\UV4.exe`]: 3000000, [`${root}\\C51\\BIN\\C51.exe`]: 1 });
const ENV = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramData: 'C:\\ProgramData', APPDATA: 'C:\\Users\\张三\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\张三', PUBLIC: 'C:\\Users\\Public' };

function finder({ files = {}, reg = {}, lnk = {}, drives = ['C:\\', 'D:\\', 'E:\\'], versions = {} } = {}) {
  const fsx = vfs(files);
  return new KeilFinder({
    ...fsx, env: ENV, drives: () => drives,
    reg: async (args) => {
      const key = args[1]; const view = args.find((a) => /^\/reg:/.test(a)) || '';
      const k = Object.keys(reg).find((x) => x.toLowerCase() === (key + (view ? ' ' + view : '')).toLowerCase()) || Object.keys(reg).find((x) => x.toLowerCase() === key.toLowerCase() && !args.includes('/f'));
      if (args.includes('/f')) { const term = args[args.indexOf('/f') + 1]; return Object.entries(reg).filter(([kk]) => kk.toLowerCase().startsWith(key.toLowerCase() + '\\')).map(([kk, v]) => v).filter((v) => v.toLowerCase().includes(term.toLowerCase())).join('\n'); }
      return k ? reg[k] : '';
    },
    resolveLnk: async (list) => Object.fromEntries(list.map((l) => [l, lnk[l] || ''])),
    fileVersion: async (p) => versions[p] || '',
  });
}
const regOut = (key, vals) => key + '\n' + Object.entries(vals).map(([n, [t, v]]) => `    ${n}    ${t}    ${v}`).join('\n') + '\n';

test('解析 reg 输出：REG_SZ / REG_EXPAND_SZ、中文和空格', () => {
  const rows = parseReg(regOut('HKEY_LOCAL_MACHINE\\SOFTWARE\\Keil\\Products\\MDK', { Path: ['REG_SZ', 'E:\\开发 工具\\Keil MDK\\ARM\\'], Version: ['REG_SZ', 'V5.38a'], P2: ['REG_EXPAND_SZ', '%ProgramFiles%\\Keil_v5'] }));
  assert.deepStrictEqual(rows.map((r) => [r.name, r.data]), [['Path', 'E:\\开发 工具\\Keil MDK\\ARM\\'], ['Version', 'V5.38a'], ['P2', '%ProgramFiles%\\Keil_v5']]);
});

test('路径规范化：引号、参数、图标序号、尾斜杠、环境变量、正斜杠', () => {
  assert.strictEqual(cleanPath('"D:\\Keil_v5\\UV4\\UV4.exe" -j0', ENV), 'D:\\Keil_v5\\UV4\\UV4.exe');
  assert.strictEqual(cleanPath('D:\\Keil_v5\\UV4\\UV4.exe,0', ENV), 'D:\\Keil_v5\\UV4\\UV4.exe');
  assert.strictEqual(cleanPath('  d:/Keil_v5/  ', ENV), 'D:\\Keil_v5');
  assert.strictEqual(cleanPath('%ProgramFiles%\\Keil_v5\\ARM\\', ENV), 'C:\\Program Files\\Keil_v5\\ARM');
  assert.strictEqual(cleanPath('E:\\开发 工具\\Keil MDK\\uninstall.exe /S', ENV), 'E:\\开发 工具\\Keil MDK\\uninstall.exe');
  assert.deepStrictEqual(uv4Candidates('C:\\Keil_v5\\ARM'), ['C:\\Keil_v5\\ARM\\UV4.exe', 'C:\\Keil_v5\\ARM\\UV4\\UV4.exe', 'C:\\Keil_v5\\UV4\\UV4.exe']);
});

test('标准安装：注册表 32 位视图 MDK\\Path = C:\\Keil_v5\\ARM', async () => {
  const f = finder({ files: MDK('C:\\Keil_v5'), reg: { 'HKLM\\SOFTWARE\\Keil\\Products /reg:32': regOut('HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Keil\\Products\\MDK', { Path: ['REG_SZ', 'C:\\Keil_v5\\ARM'] }) } });
  const r = await f.discover();
  assert.strictEqual(r.path, 'C:\\Keil_v5\\UV4\\UV4.exe');
  assert.match(r.info.source, /注册表 HKLM\\SOFTWARE\\WOW6432Node\\Keil\\Products\\MDK\\Path/);
  assert.strictEqual(r.info.kind, 'MDK');
  assert.ok(r.cacheUpdate && r.cacheUpdate.path === r.path, '保存可校验的缓存（路径、大小、修改时间）');
});

test('自定义非 C 盘、中文和空格、尾斜杠（不在常见目录里，只能靠注册表）', async () => {
  const root = 'E:\\开发 工具\\Keil MDK 5.38';
  const f = finder({ files: MDK(root), reg: { 'HKCU\\SOFTWARE\\Keil\\Products /reg:64': regOut('HKEY_CURRENT_USER\\SOFTWARE\\Keil\\Products\\MDK', { Path: ['REG_SZ', root + '\\ARM\\'] }) } });
  assert.strictEqual((await f.discover()).path, root + '\\UV4\\UV4.exe');
});

test('REG_EXPAND_SZ 路径（%ProgramFiles%）；C51 单独安装', async () => {
  const f = finder({ files: C51('C:\\Program Files\\Keil_v5'), reg: { 'HKLM\\SOFTWARE\\Keil\\Products /reg:64': regOut('HKEY_LOCAL_MACHINE\\SOFTWARE\\Keil\\Products\\C51', { Path: ['REG_EXPAND_SZ', '%ProgramFiles%\\Keil_v5\\C51'] }) } });
  const r = await f.discover();
  assert.strictEqual(r.path, 'C:\\Program Files\\Keil_v5\\UV4\\UV4.exe');
  assert.strictEqual(r.info.kind, 'C51');
});

test('只有卸载信息（DisplayIcon 带 ,0）', async () => {
  const key = 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Keil µVision4';
  const out = regOut('HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Keil µVision4', { DisplayName: ['REG_SZ', 'Keil µVision4'], DisplayIcon: ['REG_SZ', 'D:\\Keil\\UV4\\Uv4.exe,0'] });
  const f = finder({ files: MDK('D:\\Keil'), drives: ['C:\\'], reg: { [key]: out } });
  const r = await f.discover();
  assert.strictEqual(r.path.toLowerCase(), 'd:\\keil\\uv4\\uv4.exe');
  assert.match(r.info.source, /卸载信息/);
});

test('只有桌面快捷方式', async () => {
  const lnk = 'C:\\Users\\张三\\Desktop\\Keil uVision5.lnk';
  const f = finder({ files: { ...MDK('F:\\tools\\keil5'), [lnk]: 1 }, drives: ['C:\\'], lnk: { [lnk]: 'F:\\tools\\keil5\\UV4\\UV4.exe' } });
  const r = await f.discover();
  assert.strictEqual(r.path, 'F:\\tools\\keil5\\UV4\\UV4.exe');
  assert.match(r.info.source, /快捷方式/);
});

test('多个版本：都列出来，优先带 ARM 编译器的 MDK、版本新的', async () => {
  const f = finder({ files: { ...C51('C:\\Keil'), ...MDK('C:\\Keil_v5'), ...MDK('D:\\Keil_v5') }, versions: { 'C:\\Keil_v5\\UV4\\UV4.exe': '5.29.0.0', 'D:\\Keil_v5\\UV4\\UV4.exe': '5.38.0.0' } });
  const r = await f.discover();
  assert.strictEqual(r.found.length, 3);
  assert.strictEqual(r.path, 'D:\\Keil_v5\\UV4\\UV4.exe');
});

test('旧缓存失效：文件不在了或文件变了 → 重新查找；缓存有效 → 直接用', async () => {
  const files = MDK('D:\\Keil_v5');
  const f = finder({ files });
  let r = await f.discover({ cache: { path: 'C:\\Keil_v5\\UV4\\UV4.exe', size: 1, mtimeMs: 1000 } });
  assert.strictEqual(r.path, 'D:\\Keil_v5\\UV4\\UV4.exe');
  assert.match(r.tried[0].result, /已经不存在/);
  const size = files['D:\\Keil_v5\\UV4\\UV4.exe'];
  r = await f.discover({ cache: { path: 'D:\\Keil_v5\\UV4\\UV4.exe', size: size + 5, mtimeMs: 1000 } });
  assert.match(r.tried[0].result, /文件已变化/);
  r = await f.discover({ cache: { path: 'D:\\Keil_v5\\UV4\\UV4.exe', size, mtimeMs: 1000 } });
  assert.strictEqual(r.tried.length, 1); assert.match(r.tried[0].result, /仍然有效/);
});

test('手动指定：带引号的 UV4.exe、安装目录、无效路径（无效时自动查找兜底）', async () => {
  const f = finder({ files: MDK('D:\\我的 软件\\Keil_v5') });
  let r = await f.discover({ manual: '"D:\\我的 软件\\Keil_v5\\UV4\\UV4.exe"' });
  assert.strictEqual(r.info.source, '手动指定');
  r = await f.discover({ manual: 'D:\\我的 软件\\Keil_v5\\' });
  assert.strictEqual(r.path, 'D:\\我的 软件\\Keil_v5\\UV4\\UV4.exe');
  r = await f.discover({ manual: 'Z:\\nothing' });
  assert.match(r.tried[0].result, /无效/);
  assert.strictEqual(r.path, '', '常见目录里也没有（安装在非常见目录）');
});

test('未安装：返回空路径，列出找过的位置和原因', async () => {
  const r = await finder().discover();
  assert.strictEqual(r.path, '');
  assert.ok(r.tried.length >= 8);
  assert.ok(r.tried.some((t) => /注册表/.test(t.where)) && r.tried.some((t) => /卸载信息/.test(t.where)) && r.tried.some((t) => /快捷方式/.test(t.where)) && r.tried.some((t) => /常见安装目录/.test(t.where)));
});

test('深度查找：找到非常见目录里的 Keil；有目录数上限；可以取消', async () => {
  const files = { ...MDK('G:\\a\\work\\嵌入式\\keil538') };
  for (let i = 0; i < 50; i++) files[`G:\\junk${i}\\x.txt`] = 1;
  const f = finder({ files, drives: ['G:\\'] });
  assert.strictEqual((await f.discover()).path, '', '快速检测找不到');
  const r = await f.discover({ deep: true });
  assert.strictEqual(r.path, 'G:\\a\\work\\嵌入式\\keil538\\UV4\\UV4.exe');
  const t = new KeilFinder({ ...vfs(files), env: ENV, drives: () => ['G:\\'], reg: async () => '', resolveLnk: async () => ({}) });
  const lim = await t.deepScan([], [], { maxDirs: 10 });
  assert.match(lim.stopped, /10 个目录上限/);
  const ac = new AbortController(); ac.abort();
  const c = await t.deepScan([], [], { signal: ac.signal });
  assert.strictEqual(c.stopped, '已取消');
});
