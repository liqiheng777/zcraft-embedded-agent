'use strict';
/**
 * Keil 自动发现（1.8.0，任务 12）
 *
 * 快速检测（通常 1 秒内）：用户手动指定 → 仍有效的缓存 → 32/64 位注册表（HKLM / HKCU，MDK / C51 / C251 / C166）
 *   → 卸载信息（InstallLocation / DisplayIcon / UninstallString）→ 开始菜单和桌面快捷方式 → 各盘常见安装目录。
 * 扩展扫描（用户点"深度查找"才做）：在每个盘有限深度地找名字像 Keil 的目录，有总数和时间上限，可取消，有进度。
 *
 * 注册表里的 Path 可能是安装根目录（C:\Keil_v5）、子目录（C:\Keil_v5\ARM）、带尾斜杠或 REG_EXPAND_SZ（%ProgramFiles%\…），
 * 统一规范化后按"本目录 / 本目录\UV4 / 上一级\UV4"逐个验证，不盲目取父目录。
 * 只读：不安装、卸载或修改 Keil，不改 PATH。所有系统调用都可注入，方便在非 Windows 上用构造的数据测试。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const win = path.win32;
const PRODUCTS = ['MDK', 'C51', 'C251', 'C166', 'ARM'];
const ROOT_NAMES = ['Keil_v5', 'Keil_v4', 'Keil', 'KeilMDK', 'Keil5', 'MDK5', 'Keil_C51', 'C51'];
const PARENTS = ['', 'Program Files', 'Program Files (x86)', 'Software', 'Softwares', 'Tools', 'Program', 'Programs', 'Apps', 'Dev', '软件', '安装软件', '开发工具', '编程软件'];

function regExec(args) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve('');
    execFile('reg', args, { windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer' }, (err, out) => {
      if (!out) return resolve('');
      // reg.exe 输出用系统代码页（中文 Windows 是 GBK）；Electron 自带 TextDecoder 支持 gbk
      let t = '';
      try { t = new TextDecoder('utf-8', { fatal: true }).decode(out); } catch { try { t = new TextDecoder('gbk').decode(out); } catch { t = out.toString('latin1'); } }
      resolve(t);
    });
  });
}

/** 解析 reg query 输出：[{ key, name, type, data }] */
function parseReg(out) {
  const rows = [];
  let key = '';
  for (const raw of String(out || '').split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (/^HKEY_/i.test(line)) { key = line.trim(); continue; }
    const m = line.match(/^\s{2,}(.*?)\s{2,}(REG_SZ|REG_EXPAND_SZ|REG_MULTI_SZ|REG_DWORD)\s{2,}(.*)$/) || line.match(/^\s{2,}(.*?)\s{2,}(REG_SZ|REG_EXPAND_SZ)\s*$/);
    if (m) rows.push({ key, name: m[1].trim(), type: m[2], data: (m[3] || '').trim() });
  }
  return rows;
}

function expandEnv(s, env) {
  return String(s).replace(/%([^%]+)%/g, (all, k) => {
    const hit = Object.keys(env || {}).find((x) => x.toLowerCase() === k.toLowerCase());
    return hit ? env[hit] : all;
  });
}

/** 把用户粘贴 / 注册表 / 快捷方式里的各种写法清理成一个路径 */
function cleanPath(s, env) {
  let t = String(s || '').trim();
  if (!t) return '';
  // "C:\Keil_v5\UV4\UV4.exe" -x  或  C:\Keil_v5\UV4\UV4.exe,0（图标）
  const q = t.match(/^"([^"]+)"/);
  if (q) t = q[1];
  else {
    t = t.replace(/^'+|'+$/g, '');
    const exe = t.match(/^(.*?\.exe)(?=[\s,]|$)/i);
    if (exe) t = exe[1];
  }
  t = t.replace(/,\s*-?\d+$/, '');
  t = expandEnv(t, env).replace(/\//g, '\\');
  if (/^[A-Za-z]:\\?$/.test(t)) return t[0].toUpperCase() + ':\\';
  t = t.replace(/\\+$/, '');
  if (/^[a-z]:/.test(t)) t = t[0].toUpperCase() + t.slice(1);
  return t;
}

/** 由一个位置推出可能的 UV4.exe（不验证） */
function uv4Candidates(p) {
  if (!p) return [];
  if (/\.exe$/i.test(p)) {
    if (/^uv4\.exe$/i.test(win.basename(p))) return [p];
    p = win.dirname(p);   // 卸载程序、其他 exe：看它所在目录
  }
  const base = win.basename(p).toLowerCase();
  const out = [win.join(p, 'UV4.exe'), win.join(p, 'UV4', 'UV4.exe')];
  if (['arm', 'c51', 'c251', 'c166', 'uv4', 'bin', 'core'].includes(base)) out.push(win.join(win.dirname(p), 'UV4', 'UV4.exe'));
  if (base === 'bin') out.push(win.join(win.dirname(win.dirname(p)), 'UV4', 'UV4.exe'));
  return [...new Set(out)];
}

class KeilFinder {
  constructor({ reg = regExec, exists = fs.existsSync, stat = (f) => fs.statSync(f), readdir = (d) => fs.readdirSync(d, { withFileTypes: true }), env = process.env,
    drives = null, resolveLnk = null, fileVersion = null, now = () => Date.now() } = {}) {
    Object.assign(this, { reg, exists, stat, readdir, env, now });
    this.drivesImpl = drives;
    this.resolveLnkImpl = resolveLnk;
    this.fileVersionImpl = fileVersion;
  }

  drives() {
    if (this.drivesImpl) return this.drivesImpl();
    const out = [];
    for (let c = 67; c <= 90; c++) { const d = String.fromCharCode(c) + ':\\'; try { if (this.exists(d)) out.push(d); } catch { /* ignore */ } }
    return out;
  }

  /** 验证一个 UV4.exe：存在、是文件、识别 MDK / C51 组件和版本 */
  async verify(p, source) {
    try {
      if (!p || !this.exists(p)) return null;
      const st = this.stat(p);
      if (!st.isFile || (typeof st.isFile === 'function' && !st.isFile())) return null;
      const root = win.dirname(win.dirname(p));
      const tools = [];
      if (this.exists(win.join(root, 'ARM', 'ARMCLANG', 'bin', 'armclang.exe'))) tools.push('ARM Compiler 6');
      if (this.exists(win.join(root, 'ARM', 'ARMCC', 'bin', 'armcc.exe'))) tools.push('ARM Compiler 5');
      if (this.exists(win.join(root, 'C51', 'BIN', 'C51.exe')) || this.exists(win.join(root, 'C51', 'BIN', 'c51.exe'))) tools.push('C51');
      if (this.exists(win.join(root, 'C251', 'BIN', 'C251.exe'))) tools.push('C251');
      const kind = tools.some((t) => t.startsWith('ARM')) ? (tools.includes('C51') ? 'MDK + C51' : 'MDK') : tools.includes('C51') ? 'C51' : '未识别编译器';
      let version = '';
      if (this.fileVersionImpl) { try { version = await this.fileVersionImpl(p); } catch { /* ignore */ } }
      return { path: p, root, kind, tools, version, size: st.size, mtimeMs: Math.round(st.mtimeMs || 0), source };
    } catch { return null; }
  }

  /** 一个候选位置（目录、exe、注册表值）→ 验证 */
  async tryLoc(loc, source, tried, found) {
    const c = cleanPath(loc, this.env);
    if (!c) return;
    for (const p of uv4Candidates(c)) {
      if (found.some((f) => f.path.toLowerCase() === p.toLowerCase())) { tried.push({ where: source, path: p, result: '已找到（重复）' }); return; }
      const v = await this.verify(p, source);
      if (v) { found.push(v); tried.push({ where: source, path: p, result: '找到' }); return; }
    }
    tried.push({ where: source, path: c, result: '这里没有 UV4.exe' });
  }

  async fromRegistry(tried, found) {
    const hives = ['HKLM', 'HKCU'];
    for (const h of hives) for (const view of ['/reg:64', '/reg:32']) {
      const key = `${h}\\SOFTWARE\\Keil\\Products`;
      const out = await this.reg(['query', key, '/s', view]);
      const rows = parseReg(out).filter((r) => /^(Path|InstallPath|RootDir|Path1)$/i.test(r.name));
      if (!rows.length) { tried.push({ where: `注册表 ${key}（${view === '/reg:64' ? '64' : '32'} 位）`, result: out ? '没有路径值' : '没有这个键' }); continue; }
      for (const r of rows) await this.tryLoc(r.data, `注册表 ${r.key.replace(/^HKEY_LOCAL_MACHINE/, 'HKLM').replace(/^HKEY_CURRENT_USER/, 'HKCU')}\\${r.name}`, tried, found);
    }
    // 卸载信息
    for (const k of ['HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall']) {
      const out = await this.reg(['query', k, '/s', '/f', 'Keil', '/d']);
      const out2 = await this.reg(['query', k, '/s', '/f', 'uVision', '/d']);
      const rows = parseReg(out + '\n' + out2);
      const keys = [...new Set(rows.map((r) => r.key))];
      if (!keys.length) { tried.push({ where: '卸载信息 ' + k, result: '没有 Keil 条目' }); continue; }
      for (const key of keys) {
        const all = parseReg(await this.reg(['query', key]));
        const vals = (all.length ? all : rows.filter((r) => r.key === key));
        for (const name of ['InstallLocation', 'DisplayIcon', 'UninstallString']) {
          const v = vals.find((r) => r.name === name);
          if (v && v.data) await this.tryLoc(v.data, `卸载信息 ${win.basename(key)}\\${name}`, tried, found);
        }
      }
    }
  }

  async fromShortcuts(tried, found) {
    const e = this.env;
    const dirs = [
      e.ProgramData && win.join(e.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      e.APPDATA && win.join(e.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      e.PUBLIC && win.join(e.PUBLIC, 'Desktop'),
      e.USERPROFILE && win.join(e.USERPROFILE, 'Desktop'),
      e.OneDrive && win.join(e.OneDrive, 'Desktop'),
      e.USERPROFILE && win.join(e.USERPROFILE, 'OneDrive', '桌面'),
    ].filter(Boolean);
    const lnks = [];
    for (const d of dirs) {
      const walk = (dir, depth) => {
        let ents = [];
        try { ents = this.readdir(dir); } catch { return; }
        for (const en of ents) {
          const full = win.join(dir, en.name);
          if (en.isDirectory() && depth < 2) walk(full, depth + 1);
          else if (/\.lnk$/i.test(en.name) && /keil|uvision|μvision|mdk/i.test(full)) lnks.push(full);
        }
      };
      walk(d, 0);
    }
    if (!lnks.length) { tried.push({ where: '开始菜单和桌面快捷方式', result: '没有 Keil 快捷方式' }); return; }
    const targets = this.resolveLnkImpl ? await this.resolveLnkImpl(lnks).catch(() => ({})) : await resolveLnks(lnks);
    for (const l of lnks) {
      if (targets[l]) await this.tryLoc(targets[l], '快捷方式 ' + win.basename(l), tried, found);
      else tried.push({ where: '快捷方式 ' + win.basename(l), result: '读不出目标' });
    }
  }

  async fromCommonDirs(tried, found) {
    let n = 0;
    for (const d of this.drives()) for (const parent of PARENTS) for (const name of ROOT_NAMES) {
      const root = win.join(d, parent, name);
      n++;
      if (!this.exists(root)) continue;
      await this.tryLoc(root, '常见安装目录', tried, found);
    }
    if (!found.some((f) => f.source === '常见安装目录')) tried.push({ where: `各盘常见安装目录（${this.drives().join(' ')}，共 ${n} 个位置）`, result: '没有找到' });
  }

  /**
   * 扩展扫描：每个盘最多 4 层，只进入名字像软件 / 开发目录的文件夹，最多看 maxDirs 个目录、maxMs 毫秒；
   * signal 可取消；onProgress({ dir, scanned })。
   */
  async deepScan(tried, found, { signal = null, onProgress = () => {}, maxDirs = 30000, maxMs = 30000 } = {}) {
    const t0 = this.now();
    let scanned = 0;
    const skip = /^(windows|\$recycle\.bin|system volume information|programdata\\microsoft|recovery|perflogs|msocache|node_modules|\.git|appdata\\local\\temp|winsxs|config\.msi)$/i;
    const queue = this.drives().map((d) => ({ dir: d, depth: 0 }));
    let stop = '';
    while (queue.length) {
      if (signal && signal.aborted) { stop = '已取消'; break; }
      if (scanned >= maxDirs) { stop = `已达到 ${maxDirs} 个目录上限`; break; }
      if (this.now() - t0 > maxMs) { stop = `已达到 ${Math.round(maxMs / 1000)} 秒上限`; break; }
      const { dir, depth } = queue.shift();
      scanned++;
      if (scanned % 200 === 0) { onProgress({ dir, scanned }); await new Promise((r) => setImmediate(r)); }
      let ents = [];
      try { ents = this.readdir(dir); } catch { continue; }
      if (ents.some((e) => !e.isDirectory() && /^uv4\.exe$/i.test(e.name))) await this.tryLoc(win.join(dir, 'UV4.exe'), '深度查找', tried, found);
      else if (ents.some((e) => e.isDirectory() && /^uv4$/i.test(e.name)) && this.exists(win.join(dir, 'UV4', 'UV4.exe'))) { await this.tryLoc(win.join(dir, 'UV4', 'UV4.exe'), '深度查找', tried, found); continue; }
      if (depth >= 4) continue;
      for (const e of ents) {
        if (!e.isDirectory() || skip.test(e.name) || e.name.startsWith('.')) continue;
        queue.push({ dir: win.join(dir, e.name), depth: depth + 1 });
      }
    }
    tried.push({ where: '深度查找', result: `看了 ${scanned} 个目录，用时 ${((this.now() - t0) / 1000).toFixed(1)} 秒${stop ? '，' + stop : '，已全部看完'}` });
    return { scanned, stopped: stop };
  }

  /**
   * 主入口。返回 { path, found, tried, ms, cacheUpdate }：
   *   path 是要使用的 UV4.exe（手动指定优先；其次 MDK 带编译器、版本新的）；cacheUpdate 不为 undefined 时调用方保存到设置。
   */
  async discover({ manual = '', cache = null, deep = false, signal = null, onProgress } = {}) {
    const t0 = this.now();
    const tried = [];
    const found = [];
    let manualHit = null;
    if (manual) {
      const c = cleanPath(manual, this.env);
      for (const p of uv4Candidates(c)) { manualHit = await this.verify(p, '手动指定'); if (manualHit) break; }
      tried.push({ where: '手动指定', path: c, result: manualHit ? '有效' : '无效：这里没有 UV4.exe，改用自动查找' });
      if (manualHit) found.push(manualHit);
    }
    if (!manualHit && cache && cache.path) {
      const v = await this.verify(cache.path, '上次找到的位置');
      const valid = v && v.size === cache.size && Math.abs(v.mtimeMs - (cache.mtimeMs || 0)) < 2000;
      tried.push({ where: '上次找到的位置', path: cache.path, result: valid ? '仍然有效' : v ? '文件已变化（可能升级了 Keil），重新查找' : '已经不存在，重新查找' });
      if (valid && !deep) return { path: v.path, found: [v], tried, ms: this.now() - t0, cacheUpdate: undefined, info: v };
    }
    if (process.platform === 'win32' || this.reg !== regExec) {
      await this.fromRegistry(tried, found);
      await this.fromShortcuts(tried, found);
      await this.fromCommonDirs(tried, found);
      if (deep) await this.deepScan(tried, found, { signal, onProgress });
    } else {
      tried.push({ where: '自动查找', result: '不是 Windows 系统，Keil 只能在 Windows 上使用' });
    }
    const pick = manualHit || [...found].sort((a, b) => score(b) - score(a))[0] || null;
    const cacheUpdate = pick && !manualHit ? { path: pick.path, size: pick.size, mtimeMs: pick.mtimeMs, version: pick.version, at: this.now() } : (cache && !pick ? null : undefined);
    return { path: pick ? pick.path : '', info: pick, found: dedupe(found), tried, ms: this.now() - t0, cacheUpdate };
  }
}

function score(f) {
  let s = 0;
  if (f.tools.some((t) => t.startsWith('ARM'))) s += 100;
  if (f.tools.includes('C51')) s += 10;
  const v = String(f.version || '').split('.').map((x) => parseInt(x, 10) || 0);
  s += (v[0] || 0) * 1 + (v[1] || 0) * 0.01;
  return s;
}
function dedupe(list) {
  const seen = new Set();
  return list.filter((f) => { const k = f.path.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Windows：一次 PowerShell 调用读出全部快捷方式目标 */
function resolveLnks(lnks) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32' || !lnks.length) return resolve({});
    const list = lnks.map((l) => "'" + l.replace(/'/g, "''") + "'").join(',');
    const cmd = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $s=New-Object -ComObject WScript.Shell; foreach($l in @(${list})){ try { $t=$s.CreateShortcut($l).TargetPath } catch { $t='' }; Write-Output ($l + '|' + $t) }`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 10000 }, (err, out) => {
      const r = {};
      for (const line of String(out || '').split(/\r?\n/)) { const i = line.lastIndexOf('|'); if (i > 0) r[line.slice(0, i)] = line.slice(i + 1).trim(); }
      resolve(r);
    });
  });
}

/** Windows：读取 UV4.exe 文件版本 */
function fileVersion(p) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve('');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Item -LiteralPath '${p.replace(/'/g, "''")}').VersionInfo.ProductVersion`], { windowsHide: true, timeout: 6000 }, (err, out) => resolve(String(out || '').trim()));
  });
}

module.exports = { KeilFinder, parseReg, cleanPath, uv4Candidates, expandEnv, fileVersion, resolveLnks };
