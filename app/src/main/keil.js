'use strict';
/**
 * Keil MDK / C51 命令行联动：查找 UV4.exe、编译、下载、解析报错
 * 用户日常仍在 Keil 里写代码，这里只负责让 AI 能自己编译、看报错、下载。
 */
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const store = require('./store');

const { KeilFinder, fileVersion } = require('./keilfind');

let finder = null;
let memo = null;   // { at, path }：同一分钟内的多次调用不重复查注册表
let deepCtrl = null;

function getFinder() { return finder || (finder = new KeilFinder({ fileVersion })); }

/**
 * 完整发现（设置页、环境检测用）：返回 { path, info, found, tried, ms }，并更新缓存。
 * deep=true 时做有界的深度查找，可用 cancelDiscover() 取消，onProgress 报告进度。
 */
async function discover({ deep = false, onProgress } = {}) {
  const st = store.getSettings();
  if (deep) { if (deepCtrl) deepCtrl.abort(); deepCtrl = new AbortController(); }
  try {
    const r = await getFinder().discover({ manual: st.keilPath || '', cache: st.keilCache || null, deep, signal: deep ? deepCtrl.signal : null, onProgress });
    if (r.cacheUpdate !== undefined) store.setSettings({ keilCache: r.cacheUpdate });
    memo = { at: Date.now(), path: r.path };
    return r;
  } finally { if (deep) deepCtrl = null; }
}
function cancelDiscover() { if (deepCtrl) { deepCtrl.abort(); return true; } return false; }

/** 校验用户粘贴 / 输入 / 选择的位置（可以带引号，可以是安装目录或 UV4.exe）；有效才保存 */
async function setManual(text) {
  const raw = String(text || '').trim();
  if (!raw) { store.setSettings({ keilPath: '' }); memo = null; return { ok: true, cleared: true }; }
  const r = await getFinder().discover({ manual: raw });
  const hit = r.found.find((f) => f.source === '手动指定');
  if (!hit) return { ok: false, message: `这里没有找到 UV4.exe：${r.tried[0] ? r.tried[0].path : raw}。请填写 Keil 安装目录（例如 D:\\Keil_v5）或其中的 UV4\\UV4.exe。`, tried: r.tried };
  store.setSettings({ keilPath: hit.path });
  memo = null;
  return { ok: true, info: hit };
}

/** 查找 UV4.exe（编译、烧录前调用）：手动指定 → 缓存 → 注册表 / 卸载信息 / 快捷方式 / 常见目录 */
async function findUV4() {
  if (memo && Date.now() - memo.at < 60000 && (!memo.path || fs.existsSync(memo.path))) return memo.path;
  try { return (await discover()).path; } catch { return ''; }
}

/** 解析编译日志，提取错误和警告 */
const { decodeLog, parseLog, interpret, EXIT } = require('./keillog');

function runUV4(uv4, args, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(uv4, args, { cwd, windowsHide: true });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve({ code: -1, timeout: true }); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -2, error: String(e.message || e) }); });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code }); });
  });
}

async function resolveProject(projectFile, cwd) {
  if (projectFile) {
    const p = path.isAbsolute(projectFile) ? projectFile : path.join(cwd || '', projectFile);
    if (fs.existsSync(p)) return p;
  }
  const { findKeilProjects } = require('./project');
  const found = cwd ? findKeilProjects(cwd) : [];
  return found[0] || '';
}

/** 编译（rebuild=true 为全部重新编译） */
async function build({ projectFile, cwd, rebuild = false, target }) {
  const uv4 = await findUV4();
  if (!uv4) return { ok: false, message: '没有找到 Keil（UV4.exe）。请安装 Keil MDK / C51，或在 ZCraft 设置里手动指定 UV4.exe 路径。' };
  const proj = await resolveProject(projectFile, cwd);
  if (!proj) return { ok: false, message: '当前项目文件夹里没有找到 Keil 工程文件（.uvprojx / .uvproj）。' };
  const dir = path.dirname(proj);
  const logFile = path.join(dir, 'zcraft_build.log');
  try { fs.unlinkSync(logFile); } catch { /* ignore */ }
  const args = [rebuild ? '-r' : '-b', proj, '-j0', '-o', logFile];
  if (target) args.push('-t', target);
  const started = Date.now();
  const r = await runUV4(uv4, args, dir, 5 * 60 * 1000);
  const { log, fresh } = readLog(logFile, started);
  const it = interpret(r, log, { logFresh: fresh, kind: 'build' });
  return {
    ...it,
    exitCode: r.code,
    project: proj,
    log: log.length > 6000 ? log.slice(-6000) : log,
  };
}

/** 读取本次生成的日志：修改时间早于本次开始的视为旧日志（删除失败时可能残留） */
function readLog(logFile, started) {
  try {
    const st = fs.statSync(logFile);
    const log = decodeLog(fs.readFileSync(logFile));
    return { log, fresh: st.mtimeMs >= started - 2000 };
  } catch { return { log: '', fresh: false }; }
}

/** 下载程序到芯片（使用 Keil 工程里配置好的调试器，例如 ST-Link） */
async function flash({ projectFile, cwd }) {
  const uv4 = await findUV4();
  if (!uv4) return { ok: false, message: '没有找到 Keil（UV4.exe）。' };
  const proj = await resolveProject(projectFile, cwd);
  if (!proj) return { ok: false, message: '没有找到 Keil 工程文件。' };
  const dir = path.dirname(proj);
  const logFile = path.join(dir, 'zcraft_flash.log');
  try { fs.unlinkSync(logFile); } catch { /* ignore */ }
  const started = Date.now();
  const r = await runUV4(uv4, ['-f', proj, '-j0', '-o', logFile], dir, 3 * 60 * 1000);
  const { log, fresh } = readLog(logFile, started);
  const text = fresh ? log : '';
  // 下载以日志中的明确成功标志为准；返回码 0 但日志没有成功标志时不算确认成功
  const flashOk = /Verify OK|Application running|Flash Load finished at/i.test(text);
  const flashErr = /Error: Flash Download failed|No ST-LINK detected|No target connected|Cannot access target|Error: .*not found/i.test(text);
  const ok = !r.timeout && !flashErr && flashOk;
  return {
    ok,
    exitCode: r.code,
    result: r.timeout ? '下载超时' : ok ? '下载完成' : flashErr ? '下载失败' : '没有确认下载成功',
    hint: ok ? '' : '请检查：调试器是否连接、Keil 的 Debug / Utilities 设置是否正确、芯片是否供电、BOOT0 是否为 0；也可以在 Keil 里手动下载一次看具体提示',
    log_fresh: fresh,
    log: text.slice(-4000),
  };
}

module.exports = { findUV4, discover, cancelDiscover, setManual, build, flash, parseLog, interpret };
