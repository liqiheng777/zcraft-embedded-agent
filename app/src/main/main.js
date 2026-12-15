'use strict';
/**
 * ZCraft · 主进程（开源版：没有账号和服务器，AI 接口由用户在设置里自己填写）
 */
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, Menu } = require('electron');
// 版本号以程序自己的 package.json 为准：不经打包直接运行时，Electron 的 app.getVersion() 会返回 Electron 本身的版本（45.x），
// 导致更新检查认为已是最新、统计里的客户端版本也不对
{
  let v = '';
  try { v = require('../../package.json').version; } catch { /* 忽略 */ }
  if (v) app.getVersion = () => v;
}
const path = require('path');
const os = require('os');
const fs = require('fs');
// 1.24.0：Windows 上文件刚写好时被杀毒软件 / 索引短暂占用，改名会报 EPERM；所有改名都改成自动重试
require('./fsretry').install();
const crypto = require('crypto');

app.setAppUserModelId('org.zcraft.app');
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// 1.9.2：有"待恢复"的备份时，在读取任何数据之前执行（现有数据先整体移到 restore-before-<时间> 保留）
try { require('./backup').applyPending(app.getPath('userData')); } catch (e) { console.error('restore failed', e); }
const store = require('./store');
const api = require('./api');
const projectMod = require('./project');
const kb = require('./kb');
const keil = require('./keil');
const online = require('./online');
const wiring = require('./wiring');
const lint = require('./lint');
const { SerialManager } = require('./serial');
const { Engine } = require('./engine');

let win = null;
// 1.10.0：发给界面的所有内容先隐藏服务器地址（privacy.js）
const privacy = require('./privacy');
// AI 工具不能访问 ZCraft 的数据目录、安装目录（打包后）
privacy.setProtectedDirs([app.getPath('userData'), app.isPackaged ? path.dirname(process.execPath) : '', app.isPackaged ? process.resourcesPath : '']);
// 1.24.1：卡顿记录（只在本机，反馈时可以勾选附带）
const lagmon = new (require('./lagmon').LagMonitor)(path.join(store.P.root, 'logs', 'lag.json')).start();
const send = (ch, data) => {
  if (ch === 'engine:event' && data && data.type === 'stage' && data.text) lagmon.setPhase(data.text);
  if (win && !win.isDestroyed()) win.webContents.send(ch, privacy.redactDeep(data));
};
const serial = new SerialManager(send);
// 开源版不收集、不上传任何使用数据：没有统计上报、没有用量上报、没有任务摘要上传
const engine = new Engine({ send, serial, telemetry: null, meter: null });
// 任务结果统计：只在本机（设置 → 数据与备份 → 我的开发统计）
const TS = require('./tasksummary');
engine.taskStats = new TS.LocalStats(path.join(app.getPath('userData'), 'task-stats.json'));
engine.summaryEligible = () => ({ ok: false, why: 'local_only' });
// 1.15.0 公共手册库（服务器上预处理好的芯片手册；本机缓存）
engine.logicCap = new (require('./logiccap').LogicCapture)();
engine.manuals = null;   // 公共手册库是服务器功能，开源版没有；用户导入的手册用 doc_search / doc_read 查
// 1.14.0 无人值守：结束或需要用户处理时发桌面通知，点击通知打开这个对话
engine.desktopNotify = ({ title, body, chatId }) => {
  const { Notification } = require('electron');
  if (process.env.ZCRAFT_NOTIFY_LOG) { try { fs.appendFileSync(process.env.ZCRAFT_NOTIFY_LOG, JSON.stringify({ title, body, chatId }) + '\n'); } catch { /* 测试用 */ } }
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: false });
  n.on('click', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); send('app:openChat', { chatId }); } });
  n.show();
  if (win && !win.isFocused()) { try { win.flashFrame(true); } catch { /* 部分系统不支持 */ } }
};
/* ---------- 开发环境依赖管理（按需安装，首次安装不下载任何芯片专属组件） ---------- */
const { DepsManager } = require('./deps');
const deps = new DepsManager({
  dir: path.join(app.getPath('userData'), 'deps'),
  // 安装器把编译器 / 烧录工具装在程序目录的 tools 下（<安装目录>\\tools\\arm-gcc、openocd）
  toolsDir: path.join(path.dirname(process.execPath), 'tools'),
  getManifest: async () => ({}),   // 只用内置登记的官方下载地址（deps.js BUILTIN_SOURCES）
  getSettings: () => store.getSettings(),
  saveSettings: (patch) => store.setSettings(patch),
  findUV4: () => keil.findUV4(),
  probeUsb: async () => {
    if (process.platform !== 'win32') return null;
    const { execFile } = require('child_process');
    const out = await new Promise((r) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_PnPEntity | Where-Object { $_.DeviceID -match 'VID_0483&PID_(3744|3748|374B|374D|374E|374F|3752|3753|3754|3755|3757)' } | ForEach-Object { $_.Name + '|' + $_.Status }"], { timeout: 15000, windowsHide: true }, (e, o) => r(e ? null : String(o || ''))));
    if (out == null) return null;
    const rows = out.split(/\r?\n/).filter(Boolean);
    if (!rows.length) return { ok: false, detail: '没有检测到插着的 ST-Link（没插时属于正常）' };
    const bad = rows.filter((x) => !/\|OK$/i.test(x));
    return { ok: !bad.length, detail: bad.length ? 'ST-Link 已插入但驱动状态异常：' + bad.join('；') : '已插入 ' + rows.length + ' 个 ST-Link，驱动正常' };
  },
});
deps.onProgress = (p) => send('deps:progress', p);
/* ---------- 1.11.0 芯片适配包（按需安装） ---------- */
const { ChipPacks } = require('./chippacks');
const chipPacks = new ChipPacks({
  dir: path.join(app.getPath('userData'), 'packs'), deps, serverUrl: () => String(store.getSettings().packSource || ''),   // 芯片适配包下载地址（设置 → 开发环境；可以自建，见 docs）
  getManifest: () => deps.getManifest(),
  findKeilC51: async () => { const d = await deps.detect('keil-c51').catch(() => null); return d && d.found ? d.path : ''; },
});
chipPacks.onProgress = (p) => send('chippacks:progress', p);
engine.chipPacks = chipPacks;
let depsCache = null;
engine.depsStatus = async () => {
  // 1.24.1：检测要启动好几个外部进程（where、--version），Windows 上每个都慢；装 / 卸 / 改路径时会主动清缓存，所以缓存放宽到 10 分钟
  if (depsCache && Date.now() - depsCache.at < 600000) return depsCache.v;
  const v = await deps.detectAll(['pyocd', 'openocd', 'arm-gcc', 'keil-mdk', 'keil-c51', 'llvm-mingw', 'cppcheck']);
  depsCache = { at: Date.now(), v };
  return v;
};
require('./probe').Probe.locator = async () => {
  const st = await engine.depsStatus();
  return { pyocd: st.pyocd && st.pyocd.found ? st.pyocd.path : '', openocd: st.openocd && st.openocd.found ? st.openocd.path : '' };
};
require('./gccbuild').locator = async () => {
  const st = await engine.depsStatus();
  const llvm = st['llvm-mingw'] && st['llvm-mingw'].found ? st['llvm-mingw'].path : '';
  return { hostCc: llvm, clangTidy: llvm ? path.join(path.dirname(llvm), process.platform === 'win32' ? 'clang-tidy.exe' : 'clang-tidy') : '', cppcheck: st.cppcheck && st.cppcheck.found ? st.cppcheck.path : '', gcc: st['arm-gcc'] && st['arm-gcc'].found ? st['arm-gcc'].path : '', openocd: st.openocd && st.openocd.found ? st.openocd.path : '', pyocd: st.pyocd && st.pyocd.found ? st.pyocd.path : '' };
};
/* ---------- 1.13.0 在线调试（GDB）与 RTT ---------- */
const { DebugManager } = require('./debugmgr');
const debugMgr = new DebugManager({ chipPacks, locator: () => require('./gccbuild').locator(), serial, send });
engine.debugMgr = debugMgr;
app.on('before-quit', () => { debugMgr.stop('ZCraft 退出').catch(() => {}); debugMgr.stopRtt().catch(() => {}); });
// 1.24.1：任务记录和统计队列的写盘是合并延后的，退出前写下去
app.on('before-quit', () => { try { engine.tasks.flushAll(); } catch { /* 忽略 */ } try { lagmon.stop(); } catch { /* 忽略 */ } });
// 项目上下文写入后：刷新项目列表缓存，并通知界面
projectMod.ctxSvc.onChange = (projectId, ctx) => {
  try { projectMod.refreshIndex(projectId, ctx); } catch { /* ignore */ }
  send('context:changed', { projectId, rev: ctx.context_revision.rev });
};

/** 界面语言：设置里选的；auto 时跟随系统（中文 → 中文，德语 → Deutsch，其他 → English）。测试可用 ZCRAFT_LANG 指定 */
function uiLanguage() {
  const pick = process.env.ZCRAFT_LANG || store.getSettings().language || 'auto';
  if (['zh-CN', 'en', 'de'].includes(pick)) return pick;
  const loc = String(app.getLocale() || '').toLowerCase();
  return loc.startsWith('zh') ? 'zh-CN' : loc.startsWith('de') ? 'de' : 'en';
}
global.zcUiLanguage = uiLanguage;

function overlayColors() {
  const dark = nativeTheme.shouldUseDarkColors;
  return { color: dark ? '#14161c' : '#f6f7fb', symbolColor: dark ? '#d5d9e2' : '#3a4152', height: 40 };
}

function createWindow() {
  const s = store.getSettings();
  nativeTheme.themeSource = s.theme || 'system';
  const b = s.windowBounds || {};
  const { screen } = require('electron');
  const area = screen.getPrimaryDisplay().workArea;
  const fits = b.width && b.height && b.x !== undefined && screen.getAllDisplays().some((d) => b.x >= d.workArea.x - 50 && b.y >= d.workArea.y - 50 && b.x < d.workArea.x + d.workArea.width - 100 && b.y < d.workArea.y + d.workArea.height - 100);
  win = new BrowserWindow({
    width: Math.min(b.width || 1360, area.width),
    height: Math.min(b.height || 860, area.height),
    ...(fits ? { x: b.x, y: b.y } : {}),
    minWidth: 1000,
    minHeight: 640,
    title: 'ZCraft',
    icon: path.join(__dirname, '..', 'renderer', 'img', 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#14161c' : '#f6f7fb',
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'win32' ? overlayColors() : false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query: { lang: uiLanguage() } });
  win.once('ready-to-show', () => { if (b.maximized) win.maximize(); win.show(); });
  // 记住窗口大小和位置（总指令 8.3）
  const saveBounds = () => {
    if (!win || win.isDestroyed() || win.isMinimized()) return;
    const max = win.isMaximized();
    store.setSettings({ windowBounds: max ? { ...(store.getSettings().windowBounds || {}), maximized: true } : { ...win.getBounds(), maximized: false } });
  };
  let bt = null;
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) win.on(ev, () => { clearTimeout(bt); bt = setTimeout(saveBounds, 600); });
  win.on('close', saveBounds);
  // 外部链接用系统浏览器打开
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });
  nativeTheme.on('updated', () => {
    if (process.platform === 'win32' && win && !win.isDestroyed()) win.setTitleBarOverlay(overlayColors());
    send('theme:changed', nativeTheme.shouldUseDarkColors);
  });
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  serial.close().catch(() => {});
  app.quit();
});

/* ================================================================== */
/* IPC                                                                 */
/* ================================================================== */
const handle = (ch, fn) => ipcMain.handle(ch, async (_e, ...args) => {
  const lagId = lagmon.ipcStart(ch);   // 1.24.1：记录很慢的请求，主进程卡住时也知道当时在处理什么
  try {
    return { ok: true, data: privacy.redactDeep(await fn(...args)) };
  } catch (e) {
    return { ok: false, error: privacy.redactText((e && e.message) || String(e)), code: e && e.code, detail: e && e.detail ? JSON.parse(JSON.stringify(e.detail)) : undefined };
  } finally { lagmon.ipcEnd(lagId); }
});
handle('perf:longtask', (r) => lagmon.ui(r || {}));
handle('perf:summary', () => lagmon.summary(7));

/* ---------- 应用 / 设置 ---------- */
handle('app:info', () => ({
  version: app.getVersion(),
  platform: process.platform,
  lang: uiLanguage(),
  dark: nativeTheme.shouldUseDarkColors,
  userData: app.getPath('userData'),
  // 项目主页 / Issues 地址来自 package.json 的 repository / bugs 字段
  homepage: (() => { try { return require('../../package.json').homepage || ''; } catch { return ''; } })(),
  issues: (() => { try { const b = require('../../package.json').bugs; return (b && (b.url || b)) || ''; } catch { return ''; } })(),
}));
handle('settings:get', () => store.getSettings());
handle('settings:set', (patch) => {
  const before = uiLanguage();
  const s = store.setSettings(patch || {});
  // 切换界面语言：重新载入界面（对话、任务都在主进程里，不受影响）
  if (patch && patch.language !== undefined && uiLanguage() !== before && win && !win.isDestroyed()) setTimeout(() => win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query: { lang: uiLanguage() } }), 150);
  if (patch && patch.theme) {
    nativeTheme.themeSource = patch.theme;
    if (process.platform === 'win32' && win) win.setTitleBarOverlay(overlayColors());
  }
  return s;
});
handle('shell:open', (url) => {
  if (/^https?:\/\//.test(url)) return shell.openExternal(url);
  throw new Error('不支持的链接');
});
handle('shell:openPath', (p) => shell.openPath(p));
handle('shell:showItem', (p) => shell.showItemInFolder(p));
handle('dialog:pickFolder', async (title) => {
  const r = await dialog.showOpenDialog(win, { title: title || '选择文件夹', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
handle('dialog:pickFile', async (opts) => {
  const r = await dialog.showOpenDialog(win, { title: (opts && opts.title) || '选择文件', properties: ['openFile'], filters: (opts && opts.filters) || [] });
  return r.canceled ? null : r.filePaths[0];
});
handle('dialog:saveText', async ({ name, content }) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: name });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, content, 'utf8');
  return r.filePath;
});

/* ---------- 本机身份与 AI 接口（开源版没有账号） ---------- */
const localcfg = require('./localcfg');
handle('auth:state', () => ({ user: store.LOCAL_USER, config: stripKey(localcfg.build()), aiConfigured: localcfg.publicView().hasKey }));
handle('auth:refresh', async () => stripKey(localcfg.build()));
handle('ai:get', () => localcfg.publicView());
handle('ai:save', (patch) => localcfg.save(patch || {}));
handle('ai:test', (patch) => localcfg.test(patch || null));
handle('env:check', async (opts) => {
  const envcheck = require('./envcheck');
  const cur = (opts && opts.projectId) ? store.getProject(opts.projectId) : null;
  return envcheck.runChecks({
    app, api, store, keil, serial, project: cur,
    testModel: async () => {
      try { await localcfg.test(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
    },
  }, { includeModel: !opts || opts.model !== false });
});

/* ---------- 诊断工作台 ---------- */
function projectFor(id) {
  const p = store.getProject(id);
  if (!p) throw new Error('项目不存在');
  const c = projectMod.ctxSvc.load(p.path);
  return { p, hp: c.hardware_profile };
}
handle('diag:health', async (projectId) => {
  const { p, hp } = projectFor(projectId);
  const r = require('./health').check({ path: p.path, mcu: hp.mcu, wiring: hp.wiring, chipId: hp.chip_id });
  r.saved = await projectMod.ctxSvc.saveReport(p.path, 'health', r, { title: `工程体检：${r.summary.error} 个错误、${r.summary.warning} 个警告`, source: 'user' });
  return r;
});
handle('diag:map', (projectId) => {
  const { p } = projectFor(projectId);
  return require('./mapfile').analyze(p.path);
});
handle('diag:probe', () => new (require('./probe').Probe)().detect());
handle('diag:snapshot', async (projectId, opts) => {
  const { p, hp } = projectFor(projectId);
  const { Probe } = require('./probe');
  const snap = await new Probe().snapshot({ mcu: hp.mcu, wiring: hp.wiring || [] }, { baud: opts && opts.baud ? +opts.baud : undefined });
  const c = projectMod.ctxSvc.load(p.path);
  const rec = require('./snapshots').save(p.path, snap, { sourceHash: projectMod.ctxSvc.computeSourceHash(p.path).hash, contextRev: c.context_revision.rev, trigger: 'user' });
  snap.snapshot_id = rec.id;
  delete snap.raw;
  snap.saved = await projectMod.ctxSvc.saveReport(p.path, 'snapshot', snap, { title: `寄存器快照：${snap.findings.filter((f) => f.level === 'error').length} 个问题`, source: 'device_measured' });
  return snap;
});
handle('snap:list', (projectId) => {
  const { p } = projectFor(projectId);
  return require('./snapshots').list(p.path, { currentHash: projectMod.ctxSvc.computeSourceHash(p.path).hash });
});
handle('snap:diff', (projectId, a, b) => {
  const { p, hp } = projectFor(projectId);
  const S = require('./snapshots');
  const ra = S.load(p.path, a), rb = S.load(p.path, b);
  if (!ra || !rb) throw new Error('快照不存在');
  const [x, y] = ra.at <= rb.at ? [ra, rb] : [rb, ra];
  return S.diff(x, y, { mcu: hp.mcu, wiring: hp.wiring || [] });
});
handle('hw:check', (projectId) => {
  const { p, hp } = projectFor(projectId);
  const S = require('./snapshots');
  const last = S.list(p.path)[0];
  let code = null;
  try { code = require('./wiringsrc').fromCode(p.path); } catch { /* ignore */ }
  const r = require('./hwcheck').check({ wiring: hp.wiring || [], ioc: require('./ioc').load(p.path), code, snapshot: last ? S.load(p.path, last.id) : null, currentHash: projectMod.ctxSvc.computeSourceHash(p.path).hash, mcu: hp.mcu });
  return r;
});
/* ---------- 工程模板中心 ---------- */
const tplMod = () => require('./templates');
handle('tpl:list', () => { const lv = tplMod().localVerified(app.getPath('userData')); return tplMod().list(app.getPath('userData')).map((t) => ({ ...t, local_verified: lv[t.id] || null })); });
handle('tpl:preview', (id) => tplMod().preview(app.getPath('userData'), id));
handle('tpl:deps', async (id) => {
  const t = tplMod().find(app.getPath('userData'), id);
  if (!t) throw new Error('模板不存在');
  return tplMod().checkDeps(t, { findUV4: require('./keil').findUV4 });
});
handle('tpl:create', async (id, opts) => {
  const r = tplMod().create(app.getPath('userData'), id, opts || {}, { kb: require('./kb') });
  return r;
});
handle('tpl:saveCustom', (projectId, meta) => { const { p } = projectFor(projectId); return tplMod().saveCustom(app.getPath('userData'), p.path, meta || {}); });
handle('tpl:remove', (id) => tplMod().removeCustom(app.getPath('userData'), id));
handle('tpl:markVerified', (id, info) => tplMod().markLocalVerified(app.getPath('userData'), id, info || {}));
handle('evidence:list', (projectId) => {
  const { p } = projectFor(projectId);
  const cur = projectMod.ctxSvc.computeSourceHash(p.path).hash;
  return require('./evidence').collect(projectMod.ctxSvc.load(p.path), { snapshots: require('./snapshots').list(p.path), currentHash: cur });
});
handle('diag:latest', (projectId) => {
  const { p } = projectFor(projectId);
  return { health: projectMod.ctxSvc.latestReport(p.path, 'health'), snapshot: projectMod.ctxSvc.latestReport(p.path, 'snapshot') };
});
handle('diag:record', async (projectId, d) => {
  const { p } = projectFor(projectId);
  await projectMod.ctxSvc.recordDiagnostic(p.path, { symptom: d.symptom, status: d.status || 'open', hypothesis: d.hypothesis, evidence: d.evidence || [], id: d.id }, { source: 'user' });
  return true;
});
handle('serial:anomalies', () => serial.anomalies());

/* ---------- 测试中心 / 报告中心 ---------- */
handle('tests:get', (projectId) => {
  const { p } = projectFor(projectId);
  const c = projectMod.ctxSvc.load(p.path);
  return { cases: c.tests.cases, runs: c.tests.runs.slice(-200), requirements: c.requirements.filter((r) => r.status === 'confirmed').map((r) => ({ id: r.id, title: r.title })), engineering: projectMod.ctxSvc.engineeringState(p.path, c), rev: c.context_revision.rev };
});
handle('tests:save', async (projectId, tc) => {
  const { p } = projectFor(projectId);
  const clean = {
    title: String(tc.title || '').slice(0, 120), description: String(tc.description || '').slice(0, 2000), kind: ['serial', 'range', 'manual'].includes(tc.kind) ? tc.kind : 'serial',
    send: String(tc.send || ''), expect: String(tc.expect || ''), timeout_ms: Math.min(Math.max(+tc.timeout_ms || 3000, 200), 60000),
    range: tc.kind === 'range' ? { min: tc.range && tc.range.min !== '' ? +tc.range.min : null, max: tc.range && tc.range.max !== '' ? +tc.range.max : null, unit: String((tc.range && tc.range.unit) || ''), match: String((tc.range && tc.range.match) || ''), extract: String((tc.range && tc.range.extract) || '') } : null,
    line_ending: ['', '\n', '\r\n', '\r'].includes(tc.line_ending) ? tc.line_ending : '\r\n', recheck: tc.recheck !== false, instructions: String(tc.instructions || ''),
    requirement_ids: Array.isArray(tc.requirement_ids) ? tc.requirement_ids.slice(0, 20) : [],
  };
  if (!clean.title) throw new Error('请填写测试名称');
  if (clean.kind !== 'manual' && !clean.expect && !(clean.range && clean.range.match)) throw new Error('请填写期望收到的内容');
  if (tc.id) await projectMod.ctxSvc.editTestCase(p.path, tc.id, clean, { source: 'user' });
  else await projectMod.ctxSvc.addTestCase(p.path, { ...clean, manual: clean.kind === 'manual' }, { source: 'user' });
  return true;
});
handle('tests:remove', async (projectId, id) => { const { p } = projectFor(projectId); await projectMod.ctxSvc.removeItem(p.path, 'tests', id); return true; });
handle('tests:run', async (projectId, ids) => {
  const { p } = projectFor(projectId);
  const c = projectMod.ctxSvc.load(p.path);
  const cases = c.tests.cases.filter((x) => ids.includes(x.id));
  const r = await require('./testcenter').runCases(serial, projectMod.ctxSvc, p.path, cases, { onProgress: (e) => send('tests:progress', { projectId, ...e }) });
  return r;
});
handle('tests:manual', async (projectId, caseId, result, note) => {
  const { p } = projectFor(projectId);
  const c = projectMod.ctxSvc.load(p.path);
  const tc = c.tests.cases.find((x) => x.id === caseId);
  if (!tc || !['pass', 'fail'].includes(result)) throw new Error('参数不正确');
  return projectMod.ctxSvc.recordTestRun(p.path, { case_id: caseId, case_version: tc.version || 1, title: tc.title, result, environment: 'real_hardware', detail: '人工确认' + (note ? '：' + String(note).slice(0, 500) : ''), source: 'user' });
});
handle('reports:types', () => require('./reports').TYPES);
handle('reports:generate', (projectId, type) => {
  const { p } = projectFor(projectId);
  const c = projectMod.ctxSvc.load(p.path);
  return require('./reports').generate(type, c, projectMod.ctxSvc.engineeringState(p.path, c), { projectPath: p.path, health: projectMod.ctxSvc.latestReport(p.path, 'health'), snapshot: projectMod.ctxSvc.latestReport(p.path, 'snapshot') });
});
// 报告导出为 Word（1.12.0）：在主进程用 Markdown 生成 .docx；页眉显示项目名和报告名，首段保留"由 ZCraft 根据项目记录生成"的说明
handle('reports:docx', async (projectId, type, md, { toProject = false, name = '' } = {}) => {
  const { p } = projectFor(projectId);
  const title = `${p.name} · ${name || type}`;
  const meta = `> 由 ZCraft 根据项目记录生成 · ${new Date().toLocaleString('zh-CN')} · 报告中标注"未验证""模拟"的内容不能作为验收证据\n\n`;
  const buf = require('./docxexport').toDocx({ title, markdown: meta + String(md || ''), headerText: title, baseDir: p.path });
  let file;
  if (toProject) {
    file = path.join(p.path, 'docs', `${name || type}.docx`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } else {
    const r = await dialog.showSaveDialog(win, { defaultPath: `${p.name}-${name || type}.docx`, filters: [{ name: 'Word 文档', extensions: ['docx'] }] });
    if (r.canceled || !r.filePath) return null;
    file = r.filePath;
  }
  fs.writeFileSync(file, buf);
  if (toProject) await projectMod.ctxSvc.saveReport(p.path, 'doc_' + type, { file: path.relative(p.path, file) }, { title: '导出 Word：' + path.basename(file), source: 'user' });
  return { file, bytes: buf.length };
});
// 报告导出为 PDF：html 由渲染进程用同一套 Markdown 渲染器生成；toProject=true 时保存到项目 docs/，否则弹出另存为
handle('reports:pdf', async (projectId, type, html, { toProject = false, name = '' } = {}) => {
  const { p } = projectFor(projectId);
  const title = `${p.name} · ${name || type}`;
  const meta = `由 ZCraft 根据项目记录生成 · ${new Date().toLocaleString('zh-CN')} · 报告中标注"未验证""模拟"的内容不能作为验收证据`;
  const buf = await require('./pdfexport').toPdf({ title, html: String(html || ''), meta });
  let file;
  if (toProject) {
    file = path.join(p.path, 'docs', `${name || type}.pdf`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } else {
    const r = await dialog.showSaveDialog(win, { defaultPath: `${p.name}-${name || type}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled || !r.filePath) return null;
    file = r.filePath;
  }
  fs.writeFileSync(file, buf);
  if (toProject) await projectMod.ctxSvc.saveReport(p.path, 'doc_' + type, { file: path.relative(p.path, file) }, { title: '导出 PDF：' + path.basename(file), source: 'user' });
  return { file, bytes: buf.length };
});
handle('reports:saveToProject', async (projectId, type, content) => {
  const { p } = projectFor(projectId);
  const names = { readme: 'README.md', dev: '开发报告.md', wiring: '接线表.md', test: '测试报告.md', diag: '诊断报告.md', delivery: '交付清单.md' };
  const name = names[type];
  if (!name) throw new Error('未知报告类型');
  const file = type === 'readme' ? path.join(p.path, name) : path.join(p.path, 'docs', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // README 已存在且不是 ZCraft 生成的，不直接覆盖
  if (fs.existsSync(file) && type === 'readme' && !/由 ZCraft 根据项目记录生成/.test(fs.readFileSync(file, 'utf8'))) {
    const alt = path.join(p.path, 'README.zcraft.md');
    fs.writeFileSync(alt, content);
    await projectMod.ctxSvc.saveReport(p.path, 'doc_' + type, { file: path.relative(p.path, alt) }, { title: '生成报告：' + name, source: 'user' });
    return { file: alt, renamed: true };
  }
  fs.writeFileSync(file, content);
  await projectMod.ctxSvc.saveReport(p.path, 'doc_' + type, { file: path.relative(p.path, file) }, { title: '生成报告：' + name, source: 'user' });
  return { file };
});

/* ---------- 文档阅读器（PDF） ---------- */
const PDF_VENDOR = path.join(__dirname, '..', 'renderer', 'vendor', 'pdfjs');
function rememberDoc(file) {
  const st = store.getSettings();
  const list = (st.recentDocs || []).filter((x) => x.path !== file);
  list.unshift({ path: file, name: path.basename(file), at: Date.now() });
  store.setSettings({ recentDocs: list.slice(0, 15) });
}
handle('docs:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: '打开 PDF 文档', filters: [{ name: 'PDF 文档', extensions: ['pdf'] }], properties: ['openFile'] });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});
handle('docs:read', (file) => {
  if (!/\.pdf$/i.test(file)) throw new Error('只支持 PDF 文档');
  const st = fs.statSync(file);
  if (st.size > 200 * 1024 * 1024) throw new Error('文件超过 200 MB');
  const buf = fs.readFileSync(file);
  rememberDoc(file);
  return { name: path.basename(file), size: st.size, mtime: st.mtimeMs, data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
});
// pdf.js 的字符映射表和标准字体：页面是 file:// 打开的，fetch 读不到本地文件，改由主进程读取
handle('docs:asset', (rel) => {
  const f = path.resolve(PDF_VENDOR, String(rel));
  if (!f.startsWith(PDF_VENDOR + path.sep) || !/^(cmaps|standard_fonts)[\\/][\w.\-]+$/.test(String(rel))) throw new Error('非法路径');
  const b = fs.readFileSync(f);
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
});
handle('docs:recent', () => (store.getSettings().recentDocs || []).filter((x) => fs.existsSync(x.path)));
handle('docs:addToProject', async (projectId, doc) => {
  const { p } = projectFor(projectId);
  await projectMod.ctxSvc.update(p.path, (c, now) => {
    const ex = c.artifacts.find((a) => a.type === 'document' && a.path === doc.path);
    if (ex) { Object.assign(ex, { title: doc.title, version: doc.version, pages: doc.pages, at: now }); return null; }
    c.artifacts.push({ id: 'doc_' + now.toString(36), type: 'document', path: doc.path, title: String(doc.title || '').slice(0, 200), version: String(doc.version || '').slice(0, 60), pages: doc.pages || null, scanned: !!doc.scanned, at: now, source: 'user' });
    return null;
  }, { source: 'user', reason: '添加参考文档：' + (doc.title || path.basename(doc.path)) });
  return true;
});
handle('docs:index', (projectId, doc, pages) => {
  const { p } = projectFor(projectId);
  return require('./docindex').save(p.path, doc, pages);
});
handle('docs:ocrPage', async (projectId, doc, n, total, dataUrl) => {
  const { p } = projectFor(projectId);
  const r = await api.vision(dataUrl, 'ocr', `${doc.title || ''} 第 ${n} 页`);
  const text = String(r.text || '').replace(/^```(?:markdown)?\s*|\s*```$/g, '');
  return require('./docindex').setPage(p.path, doc, n, text, total);
});
handle('docs:indexed', (projectId) => {
  const { p } = projectFor(projectId);
  return require('./docindex').list(p.path);
});
handle('docs:project', (projectId) => {
  const { p } = projectFor(projectId);
  return projectMod.ctxSvc.load(p.path).artifacts.filter((a) => a.type === 'document' && fs.existsSync(a.path));
});

/* ---------- 1.9.2 备份、恢复与迁移 ---------- */
const backupMod = require('./backup');
let restoreJob = null;
handle('backup:estimate', () => backupMod.estimate({ root: store.P.root, projects: store.listProjects() }));
handle('backup:create', async (opts) => {
  const o = opts || {};
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const name = `ZCraft-${o.includeProjects ? '迁移' : '备份'}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.zip`;
  const r = o.out ? { filePath: o.out } : await dialog.showSaveDialog(win, { title: o.includeProjects ? '保存迁移包' : '保存备份', defaultPath: path.join(app.getPath('documents'), name), filters: [{ name: 'ZCraft 备份', extensions: ['zip'] }] });
  if (!r.filePath) return { cancelled: true };
  return backupMod.createBackup({ root: store.P.root, out: r.filePath, version: app.getVersion(), projects: store.listProjects(), includeProjects: !!o.includeProjects, onProgress: (p) => send('backup:progress', p) });
});
handle('backup:inspect', async (file) => {
  let f = file;
  if (!f) {
    const r = await dialog.showOpenDialog(win, { title: '选择 ZCraft 备份文件', properties: ['openFile'], filters: [{ name: 'ZCraft 备份', extensions: ['zip'] }] });
    if (r.canceled || !r.filePaths[0]) return { cancelled: true };
    f = r.filePaths[0];
  }
  if (restoreJob) { try { fs.rmSync(restoreJob.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
  send('backup:progress', { stage: 'check', text: '正在检查备份文件…' });
  restoreJob = await backupMod.inspectBackup(f);
  return { file: f, ...restoreJob.summary, defaultTarget: path.join(app.getPath('documents'), 'ZCraft-恢复的工程') };
});
handle('backup:cancelRestore', () => { if (restoreJob) { try { fs.rmSync(restoreJob.dir, { recursive: true, force: true }); } catch { /* ignore */ } restoreJob = null; } return true; });
handle('backup:restore', async (opts) => {
  if (!restoreJob) throw new Error('请先选择备份文件');
  if (engine.running.size) throw new Error('有 AI 任务正在运行，请先停止或等它结束再恢复');
  if (engine.locks.holder('hw')) throw new Error('正在编译或烧录，请等它结束再恢复');
  backupMod.schedule(store.P.root, { dir: restoreJob.dir, projectsTarget: (opts && opts.projectsTarget) || '' });
  restoreJob = null;
  setTimeout(() => { app.relaunch(); app.exit(0); }, 300);
  return { restarting: true };
});
handle('backup:result', () => {
  const f = path.join(store.P.root, 'restore-result.json');
  try { const r = JSON.parse(fs.readFileSync(f, 'utf8')); fs.unlinkSync(f); return r; } catch { return null; }
});
/** 渲染进程拿不到 Key 和模型名称 */
function stripKey(cfg) {
  if (!cfg) return cfg;
  const c = { ...cfg };
  delete c.engine;
  delete c.model;
  return c;
}

/* ---------- 项目 ---------- */
handle('projects:list', () => store.listProjects());
handle('projects:save', (p) => projectMod.saveProject(p));
handle('projects:remove', (id) => store.removeProject(id));
// 1.17.0 项目归档：开发完的项目收起来（不改动任何文件，随时可以取消归档）
handle('projects:archive', (id, on) => {
  if (!store.getProject(id)) throw new Error('项目不存在');
  return store.upsertProject({ id, archived: !!on, archivedAt: on ? Date.now() : null });
});
handle('projects:trust', (id, on) => { const p = store.getProject(id); if (!p) throw new Error('项目不存在'); return store.upsertProject({ id, trusted: !!on, trustedAt: on ? Date.now() : null }); });
handle('projects:detect', (dir) => ({ ...projectMod.detectFolder(dir), project_evidence: require('./ecosystems').detectProject(dir) }));
handle('deps:list', async () => {
  depsCache = null;
  const { COMPONENTS } = require('./deps');
  const det = await deps.detectAll();
  const out = [];
  for (const id of Object.keys(COMPONENTS)) {
    const reg = COMPONENTS[id].kind === 'managed' ? await deps.registration(id).catch(() => null) : null;
    // auto：ZCraft 能不能一键装好（含依赖，例如 pyOCD 要先装 Python）；不能时 why 说明原因
    let auto = false, why = '';
    if (!det[id] || !det[id].found) { const pl = await deps.plan(id).catch(() => null); auto = !!(pl && pl.can_auto); const b = pl && pl.steps.find((x) => !x.can_auto); why = b ? `${b.name}：${b.why}` : ''; }
    out.push({ ...det[id], registered: !!(reg && !reg.incomplete), auto, why, reg_version: reg && reg.version, size: reg && reg.size, installing: deps.jobs.has(id), log: fs.existsSync(deps.logFile(id)) ? deps.logFile(id) : '' });
  }
  return out;
});
handle('deps:plan', (id) => deps.plan(id));
// 18：ST-Link 驱动
const stlinkDrv = new (require('./stlink').StlinkDriver)({
  findPackage: async () => { const d = await deps.detect('stlink-driver-pkg'); return d.found ? path.dirname(d.path) : null; },
  openocd: async () => { const st = await engine.depsStatus(); return st.openocd && st.openocd.found ? st.openocd.path : ''; },
  log: (l) => deps.log('stlink-driver', l),
});
handle('driver:status', () => stlinkDrv.status());
handle('driver:repair', async (opts) => {
  // 驱动包缺失但后台已登记时，先自动下载、校验（不需要管理员权限）
  const pkg = await deps.detect('stlink-driver-pkg');
  if (!pkg.found && process.platform === 'win32') { const reg = await deps.registration('stlink-driver-pkg').catch(() => null); if (reg && !reg.incomplete) await deps.install('stlink-driver-pkg').catch((e) => deps.log('stlink-driver', '驱动包下载失败：' + e.message)); }
  const r = await stlinkDrv.repair(opts || {});
  deps.log('stlink-driver', '检查并修复：' + r.result + ' ' + (r.message || ''));
  return r;
});
// 1.8.0 基础编译环境（14）：状态与手动重试
let baseState = null;
const runEnsureBase = () => deps.ensureBase({ onStatus: (st) => { baseState = { ...st, at: Date.now() }; depsCache = null; send('deps:base', baseState); } }).catch((e) => { baseState = { stage: 'failed', error: e.message, at: Date.now() }; send('deps:base', baseState); });
handle('deps:baseStatus', async () => baseState || { stage: 'checking', ...(await deps.baseStatus()) });
handle('deps:ensureBase', () => runEnsureBase());
// 启动后自动检查并补齐（安装器失败、或从没有内置编译器的旧版本自动更新上来）
setTimeout(() => { if (process.platform === 'win32' || process.env.ZC_FORCE_BASE) runEnsureBase(); }, 4000);
handle('deps:install', async (id) => {
  const t0 = Date.now();
  let status = 'error';
  try { const r = await deps.install(id); status = 'ok'; return r; } catch (e) { status = e.code === 'cancelled' ? 'cancelled' : 'error'; throw e; } finally { depsCache = null; }
});
handle('deps:cancel', (id) => deps.cancel(id));
handle('deps:uninstall', async (id) => { depsCache = null; return deps.uninstall(id); });
handle('deps:setPath', async (id, p) => { depsCache = null; return deps.setCustomPath(id, p); });
handle('deps:needed', (mcu, cap) => deps.neededFor(mcu, cap));
handle('deps:log', (id) => { try { return fs.readFileSync(deps.logFile(id), 'utf8').slice(-20000); } catch { return ''; } });
handle('eco:list', () => require('./ecosystems').ECOSYSTEMS.map((e) => ({ id: e.id, name: e.name, vendor: e.vendor })));
handle('eco:describe', async (mcu) => require('./ecosystems').describe(mcu, engine.depsStatus ? await engine.depsStatus().catch(() => ({})) : {}));
handle('projects:wiringCheck', (p) => wiring.check(p));
/* 接线表的确定性来源：网表 / 工程（.ioc + 代码）/ 开发板预设 */
// 1.14.0：也接受 Altium Smart PDF（text 为 { pdf: base64 }）；给了项目文件夹时把解析结果保存下来，供 AI 用 schematic_query 查询
handle('wiring:netlist', async (text, filename, mcu, projectPath) => {
  const ws = require('./wiringsrc');
  const S = require('./schematic');
  const isPdf = text && typeof text === 'object' && text.pdf;
  const buf = isPdf ? Buffer.from(text.pdf, 'base64') : null;
  const parsed = isPdf ? await S.parseSmartPdf(buf) : ws.parseNetlist(text, filename);
  if (projectPath && fs.existsSync(projectPath)) {
    try { S.save(projectPath, parsed, { file: filename || '', sha256: require('crypto').createHash('sha256').update(buf || Buffer.from(String(text))).digest('hex') }); } catch (e) { console.error('schematic save', e.message); }
  }
  // Smart PDF 没有元件型号、只列出接了线的引脚：主控按连接数推断
  const guess = isPdf ? new S.Model(parsed, { mcu }).mcu : null;
  const first = ws.fromNetlist(parsed, { mcu, mcuRef: guess ? guess.ref : undefined });
  const pm = ws.pinMapFor(mcu || first.mcu.value) || ws.pinMapFor(first.mcu.value);
  const r = pm ? ws.fromNetlist(parsed, { mcu, mcuRef: first.mcu.ref, pinMap: pm.map }) : first;
  return { ...r, pinmap_source: pm ? pm.source : '' };
});
handle('wiring:fromProject', (dir) => {
  const ws = require('./wiringsrc');
  const ioc = require('./ioc').load(dir);
  const code = ws.fromCode(dir);
  const rows = ioc ? ws.merge(ws.fromIoc(ioc), code.rows).wiring : code.rows;
  return { ioc: ioc ? { file: ioc.file, mcu: ioc.mcu } : null, files: code.files, rows };
});
handle('wiring:boards', () => require('../shared/boards.js'));
handle('wiring:merge', (existing, incoming) => require('./wiringsrc').merge(existing, incoming));
handle('projects:vision', async (dataUrl, context) => {
  const r = await api.vision(dataUrl, 'wiring', context || '');
  return { wiring: r.wiring, text: r.text, wiring_error: r.wiring_error || '' };
});
handle('projects:openKeil', async (id) => {
  const p = store.getProject(id);
  if (!p) throw new Error('项目不存在');
  const k = p.keilProject && fs.existsSync(p.keilProject) ? p.keilProject : projectMod.findKeilProjects(p.path)[0];
  if (!k) throw new Error('项目文件夹里没有 Keil 工程（.uvprojx / .uvproj）');
  const err = await shell.openPath(k);
  if (err) throw new Error(err);
  return k;
});
handle('projects:lint', (id) => {
  const p = store.getProject(id);
  if (!p) throw new Error('项目不存在');
  return lint.lint(p.path);
});
handle('projects:build', async (id) => {
  const p = store.getProject(id);
  if (!p) throw new Error('项目不存在');
  const r = await keil.build({ projectFile: p.keilProject, cwd: p.path });
  if (r.exitCode !== undefined) {
    await projectMod.openContext(p);
    await projectMod.ctxSvc.recordBuild(p.path, r);
  }
  return r;
});

/* ---------- 统一项目上下文 ---------- */
async function ctxOf(projectId) {
  const p = store.getProject(projectId);
  if (!p) throw new Error('项目不存在');
  await projectMod.openContext(p);
  return p;
}
handle('context:get', async (projectId) => {
  const p = await ctxOf(projectId);
  const ctx = projectMod.ctxSvc.load(p.path);
  return { ctx, engineering: projectMod.ctxSvc.engineeringState(p.path, ctx) };
});
const CTX_OPS = {
  addRequirement: (svc, dir, a) => svc.addRequirement(dir, a, { source: 'user' }),
  editRequirement: (svc, dir, a) => svc.editRequirement(dir, a.id, a.patch, a.baseVersion, { source: 'user' }),
  acceptProposal: (svc, dir, a) => svc.acceptProposal(dir, a.id, a.edits || {}),
  rejectProposal: (svc, dir, a) => svc.rejectProposal(dir, a.id),
  addDecision: (svc, dir, a) => svc.addDecision(dir, a, { source: 'user' }),
  upsertProgress: (svc, dir, a) => svc.upsertProgress(dir, a, { source: 'user' }),
  recordDiagnostic: (svc, dir, a) => svc.recordDiagnostic(dir, a, { source: 'user' }),
  addTestCase: (svc, dir, a) => svc.addTestCase(dir, a, { source: 'user' }),
  recordTestRun: (svc, dir, a) => svc.recordTestRun(dir, { ...a, source: 'user' }),
  removeItem: (svc, dir, a) => svc.removeItem(dir, a.section, a.id),
};
handle('context:op', async (projectId, op, args) => {
  if (!CTX_OPS[op]) throw new Error('不支持的操作');
  const p = await ctxOf(projectId);
  await CTX_OPS[op](projectMod.ctxSvc, p.path, args || {});
  const ctx = projectMod.ctxSvc.load(p.path);
  return { ctx, engineering: projectMod.ctxSvc.engineeringState(p.path, ctx) };
});
handle('context:export', async (projectId, format) => {
  const p = await ctxOf(projectId);
  const ctx = projectMod.ctxSvc.load(p.path);
  const content = format === 'json' ? JSON.stringify(ctx, null, 2) : projectMod.ctxSvc.exportMarkdown(ctx);
  const r = await dialog.showSaveDialog(win, { defaultPath: `${ctx.project.name}_项目记忆.${format === 'json' ? 'json' : 'md'}` });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, content, 'utf8');
  return r.filePath;
});
handle('projects:defaultDir', () => store.getSettings().workspaceDir);

/* ---------- 对话 ---------- */
handle('chats:list', () => store.listChats());
handle('chats:get', (id) => store.getChat(id));
handle('chats:new', (projectId) => store.newChat(projectId));
handle('chats:delete', (id) => { engine.stop(id); store.deleteChat(id); engine.tasks.removeForChat(id); });
handle('chats:update', (id, patch) => {
  const c = store.getChat(id);
  if (!c) throw new Error('对话不存在');
  const allowed = ['title', 'pinned', 'projectId', 'mode', 'archived', 'explainLevel', 'thinkDepth', 'access', 'unread'];
  if (patch.unread !== undefined) patch.unread = !!patch.unread; // 1.24.0：未读小圆点
  if (patch.explainLevel !== undefined && !['concise', 'standard', 'teaching'].includes(patch.explainLevel)) delete patch.explainLevel;
  if (patch.thinkDepth !== undefined && !['auto', 'instant', 'light', 'medium', 'deep', 'ultra'].includes(patch.thinkDepth)) delete patch.thinkDepth;
  if (patch.access !== undefined && !['default', 'full'].includes(patch.access)) delete patch.access;
  if (patch.mode !== undefined) patch.mode = require('./modes').normalize(patch.mode);
  for (const k of allowed) if (patch[k] !== undefined) c[k] = patch[k];
  if (patch.projectId !== undefined) { c.sessionId = null; c.grants = []; c.alwaysAllow = []; c.grantsMigrated = true; }   // 切换项目后开新会话，本对话的授权全部清除（范围属于原项目）
  return store.saveChat(c);
});

/* ---------- 引擎 ---------- */
// 兼容旧入口：等同于 submit(mode: auto)
handle('engine:send', (chatId, text, images, opts) => engine.submit(chatId, { id: 'in_' + Date.now().toString(36) + crypto.randomBytes(5).toString('hex'), text, images: images || [], opts: opts || {}, mode: 'auto' }));
// 统一发送：mode = auto / queue / steer；id 由界面生成，重复提交只算一次（任务书 003）
handle('engine:submit', (chatId, input) => engine.submit(chatId, input || {}));
handle('engine:inputs', (chatId) => engine.inputsView(chatId));
handle('engine:inputEdit', (chatId, id, text) => engine.editInput(chatId, id, text));
handle('engine:inputRemove', (chatId, id) => engine.removeInput(chatId, id));
handle('engine:inputPromote', (chatId, id) => engine.promote(chatId, id));
handle('engine:setWorkDir', (chatId, dir, opts) => engine.setWorkDir(chatId, dir, opts || {}));
handle('engine:workDir', (chatId) => { const c = engine.cwdOf(chatId); return { dir: c.cwd, confirmed: c.confirmed, project: c.project ? { id: c.project.id, name: c.project.name } : null }; });
handle('engine:queueClear', (chatId) => engine.clearQueue(chatId));
handle('engine:queueResume', (chatId) => engine.resumeQueue(chatId));
handle('engine:stop', (chatId, opts) => engine.stop(chatId, opts || {}));
handle('engine:compact', (chatId) => engine.compactContext(chatId));
handle('chats:toProject', (chatId) => engine.convertToProject(chatId));
handle('chats:nudgeDismiss', (chatId, forever) => engine.dismissProjectNudge(chatId, !!forever));
handle('unattended:start', (chatId, cfg) => engine.startUnattended(chatId, cfg));
handle('unattended:stop', (chatId) => engine.stopUnattended(chatId));
handle('unattended:get', (chatId) => { const c = store.getChat(chatId); return c && c.unattended ? require('./unattended').view(c.unattended) : null; });
// 1.21.0：上传文件（文档提取文字、压缩包解压、音频分析），放进这个对话工作目录的「附件」文件夹
handle('upload:ingest', async (chatId, paths) => {
  const chat = chatId ? store.getChat(chatId) : null;
  const project = chat && chat.projectId ? store.getProject(chat.projectId) : null;
  const wd = chat ? engine.workDirOf(chat, project) : null;
  const base = wd || path.join(store.getSettings().workspaceDir || app.getPath('documents'), '附件');
  const dest = wd ? path.join(wd, '附件') : path.join(base, (chatId || 'new').slice(0, 8));
  const list = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p && fs.existsSync(p)).slice(0, 20);
  if (!list.length) throw new Error('没有读到文件路径，请从文件夹拖入，或点 + 选择文件');
  return require('./upload').ingest(list, dest);
});
// 1.21.0：回复的 👍 / 👎 只保存在本机对话记录里（不上传聊天内容）
handle('chats:rate', (chatId, key, v) => {
  const c = store.getChat(chatId);
  if (!c) throw new Error('对话不存在');
  const m = c.messages.find((x) => x.role === 'assistant' && (x.turnId === key || x.createdAt === key));
  if (!m) throw new Error('找不到这条回复');
  m.rating = [1, -1].includes(v) ? v : 0;
  store.saveChat(c);
  try { engine.rateSummary(m.taskId, m.rating); } catch { /* 统计失败不影响评价 */ }
  return { ok: true };
});
handle('chats:autopilot', (chatId, on) => engine.setAutopilot(chatId, on));
handle('chats:move', (chatId, projectId) => engine.moveChat(chatId, projectId || null));
// 右侧工作区（任务书 004）：真实工作目录的文件树、预览；路径一律限制在该对话的工作目录内
function wsResolve(chatId, rel) {
  const { cwd, project } = engine.cwdOf(chatId);
  if (!cwd) throw new Error('这个对话还没有工作目录');
  const abs = path.resolve(cwd, String(rel || '.'));
  const r = path.relative(cwd, abs);
  if (r.startsWith('..') || path.isAbsolute(r)) throw new Error('路径不在这个对话的工作目录里');
  return { cwd, abs, rel: r.replace(/\\/g, '/'), project };
}
handle('ws:info', (chatId) => { const { cwd, project, confirmed } = engine.cwdOf(chatId); return { cwd, confirmed, project: project ? { id: project.id, name: project.name } : null, live: engine.liveFiles(chatId), running: engine.isRunning(chatId) }; });
handle('ws:list', (chatId, rel) => {
  const { abs, rel: r } = wsResolve(chatId, rel);
  const HIDE = /^(\.git|node_modules|\.zcraft|Objects|Listings|DebugConfig|\.vs|\.idea|__pycache__)$/;
  let ents = [];
  try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { throw new Error('无法读取文件夹：' + e.message); }
  const out = ents.filter((e) => !HIDE.test(e.name)).map((e) => {
    let st = null;
    try { st = fs.statSync(path.join(abs, e.name)); } catch { /* 断开的链接 */ }
    return { name: e.name, dir: e.isDirectory(), size: st ? st.size : 0, mtime: st ? st.mtimeMs : 0 };
  }).sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, 'zh'));
  return { rel: r === '' ? '' : r, entries: out.slice(0, 500), truncated: out.length > 500, hidden: ents.length - out.length };
});
handle('ws:read', (chatId, rel) => {
  const { abs, rel: r } = wsResolve(chatId, rel);
  const st = fs.statSync(abs);
  if (st.isDirectory()) throw new Error('这是文件夹');
  const LIMIT = 256 * 1024;
  const fd = fs.openSync(abs, 'r');
  const buf = Buffer.alloc(Math.min(st.size, LIMIT));
  fs.readSync(fd, buf, 0, buf.length, 0);
  fs.closeSync(fd);
  const binary = buf.includes(0);
  let text = '';
  if (!binary) { try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('gb18030').decode(buf); } }
  return { rel: r, abs, size: st.size, mtime: st.mtimeMs, binary, truncated: st.size > LIMIT, text };
});
handle('ws:open', (chatId, rel, how) => { const { abs } = wsResolve(chatId, rel); return how === 'loc' ? shell.showItemInFolder(abs) : shell.openPath(abs); });

// 会话授权：查看 / 撤销 / 主动授予（任务书 008）
// 1.23.0：授权列表包含本对话的授权和所属项目的长期授权
const permView = (chatId) => { const c = store.getChat(chatId); return engine.perms.view(chatId).concat(c && c.projectId ? engine.perms.viewProject(c.projectId) : []); };
handle('perm:list', (chatId) => permView(chatId));
handle('perm:revoke', (chatId, id) => {
  const c = store.getChat(chatId);
  const r = /^pg_/.test(id) && c && c.projectId ? engine.perms.revokeProject(c.projectId, id) : engine.perms.revoke(chatId, id);
  send('engine:perms', { chatId, grants: permView(chatId) });
  return r;
});
// 1.23.0：方案记录和冻结文件（工作区显示）
handle('planlog:list', (chatId) => {
  const c = store.getChat(chatId);
  if (!c) return { entries: [], frozen: [] };
  const p = c.projectId ? store.getProject(c.projectId) : null;
  const root = p ? p.path : engine.workDirOf(c, null);
  if (!root) return { entries: [], frozen: [] };
  return { entries: require('./planlog').load(root).entries.slice(-40), frozen: require('./frozen').load(root).items.map((x) => ({ rel: x.rel, by: x.by, at: x.at })) };
});
handle('projperm:list', (projectId) => engine.perms.viewProject(projectId));
handle('projperm:revoke', (projectId, id) => engine.perms.revokeProject(projectId, id));
handle('perm:grant', (chatId, category) => {
  const c = store.getChat(chatId);
  if (!c) throw new Error('对话不存在');
  if (!['file_edit', 'build'].includes(category)) throw new Error('只能预先授予"修改工程文件"和"编译"，命令行和硬件操作仍需逐次确认或在弹窗中授权');
  const project = c.projectId ? store.getProject(c.projectId) : null;
  const wd = engine.cwdOf(chatId).cwd;
  if (!project && !wd) throw new Error('这个对话还没有工作目录，无法确定授权范围');
  if (!project && category === 'build') throw new Error('编译授权需要关联工程');
  const tool = category === 'file_edit' ? 'Edit' : 'mcp__zcraft__keil_build';
  const root = project ? project.path : wd;
  const g = engine.perms.grant(chatId, tool, { file_path: path.join(root, '_') }, { project, cwd: root }, { source: 'user_pregrant' });
  send('engine:perms', { chatId, grants: engine.perms.view(chatId) });
  return g;
});
handle('engine:running', (chatId) => engine.isRunning(chatId));
handle('engine:permission', (reqId, decision, extra) => engine.answerPermission(reqId, decision, extra || {}));
handle('engine:ask', (reqId, answer) => engine.answerAsk(reqId, answer));
handle('engine:undo', (chatId, turnId) => engine.undoTurn(chatId, turnId));
handle('engine:diff', (chatId, turnId, file) => engine.diffFile(chatId, turnId, file));
handle('checkpoint:plan', (chatId, turnId) => engine.restorePlan(chatId, turnId));
handle('checkpoint:restore', (chatId, turnId, rels, force) => engine.restoreTurn(chatId, turnId, rels, force));
handle('checkpoint:diff', (chatId, turnId, rel) => engine.checkpointDiff(chatId, turnId, rel));
handle('tasks:list', (q) => engine.tasks.list(q || {}));
handle('tasks:get', (id) => engine.tasks.get(id));
handle('modes:list', () => Object.entries(require('./modes').MODES).map(([id, m]) => ({ id, name: m.name, desc: m.desc })));
handle('engine:summarize', (chatId) => engine.summarize(chatId));
handle('engine:hardware', async (projectId) => engine.hardwareStatus(projectId ? store.getProject(projectId) : null));

/* ---------- 串口 ---------- */
handle('serial:list', () => serial.list());
handle('serial:open', (o) => serial.open(o));
handle('serial:close', () => serial.close());
handle('serial:write', (data, hex) => serial.write(data, hex));
handle('serial:status', () => serial.status());
handle('serial:log', (n) => serial.recentLog(n));
handle('serial:clear', () => serial.clear());
handle('serial:signals', (s) => new Promise((resolve, reject) => {
  if (!serial.port) return reject(new Error('串口未打开'));
  serial.port.set(s, (err) => (err ? reject(err) : resolve(true)));
}));

/* ---------- 知识库 / 驱动 ---------- */
handle('kb:chips', () => kb.chips());
handle('pins:apply', async (projectId, rows) => {
  const { p, hp } = projectFor(projectId);
  const have = new Set((hp.wiring || []).map((w) => String(w.mcu_pin).toUpperCase()));
  const add = (rows || []).filter((r) => r && r.mcu_pin && !have.has(String(r.mcu_pin).toUpperCase())).map((r) => ({ mcu_pin: String(r.mcu_pin), device: String(r.device || '').slice(0, 60), device_pin: String(r.device_pin || '').slice(0, 30), note: String(r.note || '').slice(0, 120) }));
  await projectMod.ctxSvc.updateProfile(p.path, { wiring: [...(hp.wiring || []).map((w) => ({ mcu_pin: w.mcu_pin, device: w.device, device_pin: w.device_pin, note: w.note })), ...add] });
  return { added: add.length, skipped: (rows || []).length - add.length };
});
/* ---------- 个人案例库（只在本机） ---------- */
const { CaseHub } = require('./casehub');
const caseHub = new CaseHub({
  dir: app.getPath('userData'), store, tasks: engine.tasks, version: app.getVersion(),
  deps: () => {
    const v = depsCache && depsCache.v;
    return { gccVersion: v && v['arm-gcc'] && v['arm-gcc'].found ? String(v['arm-gcc'].version || '').replace(/^(\d+\.\d+\.\d+).*/, '$1') : '', keilVersion: v && v['keil-mdk'] && v['keil-mdk'].found ? String(v['keil-mdk'].version || '') : '' };
  },
});
engine.caseHub = caseHub;
caseHub.start();
/* ---------- 1.23.0 工程资产中心 ---------- */
const { AssetStore } = require('./assets');
const assets = new AssetStore(path.join(app.getPath('userData'), 'assets'), {});   // 只用本机资产（开源版没有共享资产库）
engine.assets = assets;
handle('assets:list', () => ({ usable: assets.list(), locals: assets.locals().items.map((x) => ({ id: x.id, name: x.name, status: x.status, reasons: x.reasons, review: x.review, evidence: { build: x.evidence.build, hardware: x.evidence.hardware, tests: x.evidence.tests, host_test: x.evidence.host_test }, shared: x.shared, project: x.project, created_at: x.created_at, files: x.files.map((f) => f.path) })), synced_at: assets.pub().synced_at }));
handle('assets:removeLocal', (id) => assets.removeLocal(id));
if (process.env.ZCRAFT_E2E === '1') global.__zcraft = { engine, caseHub, store };   // 只给自动测试用
const caselib = require('./caselib');
handle('cases:list', (filter) => {
  const all = caseHub.lib.all().filter((c) => !filter || !filter.status || c.status === filter.status);
  const projects = Object.fromEntries((store.listProjects ? store.listProjects() : []).map((p) => [p.id, p.name]));
  return all.map((c) => ({ ...c, project_name: projects[c.project_id] || '', level_name: caselib.LEVEL_NAME[(c.verification || {}).level] || '' })).sort((a, b) => b.updated_at - a.updated_at);
});
handle('cases:get', (id) => caseHub.lib.get(id));
handle('cases:similar', (draft) => caseHub.lib.similar(draft || {}));
handle('cases:validate', (cond) => caselib.validateConditions(cond));
handle('cases:save', (draft, opts) => caseHub.lib.save1(draft, opts || {}));
handle('cases:declineSave', (key) => { caseHub.lib.setPrompt(key, 'declined'); return true; });
handle('cases:promptState', (key) => ((caseHub.lib.prompts()[key] || {}).v) || '');
handle('cases:markSaved', (key) => { caseHub.lib.setPrompt(key, 'saved'); return true; });
handle('cases:update', (id, patch) => caseHub.lib.update(id, patch || {}));
handle('cases:setStatus', (id, status, reason) => caseHub.lib.setStatus(id, status, reason));
handle('cases:remove', (id) => caseHub.lib.setStatus(id, 'deleted'));
handle('cases:notAccurate', (x) => caseHub.notAccurate(x || {}));
handle('cases:fromDiag', (projectId, diagId) => {
  // 旧入口：项目记忆里"已确认原因 / 已验证解决"的诊断 → 生成草稿，交给保存预览（不再直接写入）
  const { p } = projectFor(projectId);
  const ctx = projectMod.ctxSvc.load(p.path);
  const d = ctx.diagnostics.find((x) => x.id === diagId);
  if (!d) throw new Error('诊断记录不存在');
  if (!['confirmed', 'resolved_verified'].includes(d.status)) throw new Error('只有"已确认原因"或"已验证解决"的诊断才能保存为案例');
  const hp = ctx.hardware_profile || {};
  const proj = store.getProject(projectId) || {};
  const per = caselib.peripheralsIn([d.symptom, d.fix, d.conclusion].join(' '));
  return {
    title: String(d.symptom || '').slice(0, 40), symptom: d.symptom || '', steps: d.fix ? [d.fix] : [], failed: [],
    cause: { text: d.conclusion || '', level: d.status === 'confirmed' || d.status === 'resolved_verified' ? 'confirmed' : 'hypothesis' },
    verification: { level: d.status === 'resolved_verified' ? (d.evidence.some((e) => e.type === 'serial' && e.source !== 'simulated') ? 'board_verified' : 'user_confirmed') : 'none', items: d.evidence.filter((e) => e.source !== 'simulated').map((e) => `[${e.type}] ${e.summary}`) },
    conditions: { chip: hp.mcu ? { kind: 'model', value: hp.mcu, basis: '项目档案' } : { kind: 'unknown' }, peripherals: per.length ? { kind: 'list', values: per } : { kind: 'unknown' }, ide: require('./casehub').ideOf(proj) ? { kind: 'named', name: require('./casehub').ideOf(proj).name, versions: null } : { kind: 'unknown' }, os: process.platform === 'win32' ? 'Windows' : process.platform, zcraft: app.getVersion() },
    scope: 'project', project_id: projectId, source: { diag_id: diagId }, category: 'diagnostic',
  };
});
// 我的开发统计（只在本机）
handle('stats:mine', (days) => ({ ...engine.taskStats.aggregate(Number(days) || 30), names: TS.FAIL_NAMES }));
handle('stats:clearLocal', () => { engine.taskStats.clear(); return { ok: true }; });
handle('chippacks:list', () => chipPacks.list());
// 1.13.0 调试面板（界面上的按钮和 AI 共用同一个调试会话）
handle('debug:status', () => debugMgr.status());

/* ---------------- 1.15.0 逻辑分析仪 ---------------- */
const laRoot = (projectPath) => { if (!projectPath || !fs.existsSync(projectPath)) throw new Error('逻辑分析需要在项目里进行'); return projectPath; };
handle('la:status', () => engine.logicCap.status());
handle('la:list', (projectPath) => require('./logiccap').listCaptures(laRoot(projectPath)));
handle('la:import', async (projectPath) => {
  const root = laRoot(projectPath);
  const r = await dialog.showOpenDialog(win, { title: '导入逻辑分析仪捕获文件', properties: ['openFile'], filters: [{ name: '捕获文件（PulseView / DSView / VCD / CSV）', extensions: ['sr', 'dsl', 'vcd', 'csv'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const src = r.filePaths[0];
  require('./logic').readCapture(src);   // 先确认能读
  const dir = path.join(root, '.zcraft', 'captures');
  fs.mkdirSync(dir, { recursive: true });
  let name = path.basename(src).replace(/[\\/:*?"<>|]/g, '_');
  while (fs.existsSync(path.join(dir, name))) name = name.replace(/(\.\w+)$/, '-1$1');
  fs.copyFileSync(src, path.join(dir, name));
  return '.zcraft/captures/' + name;
});
handle('la:capture', async (projectPath, opts) => {
  const root = laRoot(projectPath);
  const r = await engine.logicCap.capture({ dir: path.join(root, '.zcraft', 'captures'), ...(opts || {}) });
  return path.relative(root, r.file).split(path.sep).join('/');
});
handle('la:load', (projectPath, file) => {
  const root = laRoot(projectPath);
  const L = require('./logic');
  const cap = L.readCapture(require('./logiccap').resolveCapture(root, file));
  const MAX = 400000;
  return { summary: L.summary(cap), duration: cap.duration, samplerate: cap.samplerate, channels: cap.channels.map((c) => ({ name: c.name, init: c.init, total: c.edges.length, edges: Array.from(c.edges.length > MAX ? c.edges.subarray(0, MAX) : c.edges) })) };
});
handle('la:decode', (projectPath, file, protocol, opts) => {
  const root = laRoot(projectPath);
  const L = require('./logic');
  const r = L.decode(L.readCapture(require('./logiccap').resolveCapture(root, file)), protocol, opts || {});
  if (r.ok === false) return r;
  const items = (r.items || []).slice(0, 5000).map((x) => ({ t: x.t, text: x.text || (x.v >= 32 && x.v < 127 ? `${String.fromCharCode(x.v)}  0x${x.v.toString(16).toUpperCase().padStart(2, '0')}` : '0x' + x.v.toString(16).toUpperCase().padStart(2, '0')) + (x.fe ? ' 帧错误' : ''), bad: !!(x.fe || x.pe || x.addr_ack === false || x.crc_ok === false || x.acked === false) }));
  return { ...L.brief(r, 0), items, total: (r.items || []).length };
});
handle('debug:start', (projectId, opts) => { const p = store.getProject(projectId); if (!p) throw new Error('项目不存在'); return debugMgr.start({ project: p, mode: (opts && opts.mode) || 'reset', chatId: 'ui' }); });
handle('debug:control', (action, opts) => { const s = debugMgr.current(); return s.run(action, opts || {}); });
handle('debug:break', (op, arg) => { const s = debugMgr.current(); return op === 'add' ? s.breakAdd(arg) : s.breakDel(arg); });
handle('debug:inspect', async (what) => { const s = debugMgr.current(); if (what === 'fault') return s.fault(); if (s.state === 'running') await s.run('halt'); if (what === 'locals') return s.locals(0); return s.backtrace(16); });
handle('debug:stop', () => debugMgr.stop());
handle('rtt:start', (projectId) => { const p = store.getProject(projectId); if (!p) throw new Error('项目不存在'); return debugMgr.startRtt({ project: p }); });
handle('rtt:stop', () => debugMgr.stopRtt());
handle('chippacks:status', (mcu) => chipPacks.statusFor(mcu));
handle('chippacks:install', (id) => chipPacks.install(id));
handle('chippacks:cancel', (id) => chipPacks.cancel(id));
handle('chippacks:uninstall', (id) => chipPacks.uninstall(id));
/* ---------- 1.21.0：下载记录 / 资料空间 / 定时任务 ---------- */
const hub = require('./hubsvc');
const dlLog = new hub.DownloadLog(path.join(store.P.cache, 'downloads-log.json'));
// 所有安装入口都记一笔（AI 调用工具安装和用户在界面上安装走的是同一个实例）
const logged = (obj, method, kind, nameOf) => {
  const orig = obj[method].bind(obj);
  obj[method] = async (...a) => {
    const t0 = Date.now();
    const last = a[a.length - 1];
    const by = last && typeof last === 'object' && last.by === 'ai' ? 'ai' : 'user';
    try { const r = await orig(...a); if (!(r && r.already)) dlLog.record({ kind, name: nameOf(...a), status: 'ok', ms: Date.now() - t0, by }); return r; } catch (e) { dlLog.record({ kind, name: nameOf(...a), status: e.code === 'cancelled' ? 'cancelled' : 'failed', error: e.message, ms: Date.now() - t0, by }); throw e; }
  };
};
logged(deps, 'install', 'toolchain', (id) => id);
logged(chipPacks, 'install', 'chippack', (id) => id);
logged(online, 'installLibrary', 'library', (item) => (item && item.name) || '例程库');
logged(online, 'installPack', 'pack', (pack) => (pack && (pack.name || pack.file)) || '芯片包');
handle('hub:downloads', () => dlLog.list());
const space = new hub.Space({ store });
handle('space:roots', () => space.roots());
handle('space:list', (dir) => space.list(dir));
handle('space:preview', (f) => space.preview(f));
handle('space:rename', (f, n) => space.rename(f, n));
handle('space:mkdir', (d, n) => space.mkdir(d, n));
handle('space:move', (f, d) => space.move(f, d));
handle('space:search', (root, q) => space.search(root, q));
handle('space:import', (paths, dir) => space.importFiles(paths, dir));
handle('space:trash', async (f) => { await shell.trashItem(space.guard(f)); return { ok: true }; });
handle('space:reveal', (f) => shell.showItemInFolder(space.guard(f)));
handle('space:open', (f) => shell.openPath(space.guard(f)));
const scheduler = new hub.Scheduler({
  file: path.join(store.P.cache, 'schedules.json'),
  run: async (t) => {
    let chat = t.chatMode === 'same' && t.chatId ? store.getChat(t.chatId) : null;
    if (!chat) {
      chat = store.newChat(t.projectId && store.getProject(t.projectId) ? t.projectId : null);
      chat.title = '⏰ ' + t.name;
      chat.scheduleId = t.id;
      store.saveChat(chat);
    }
    if (t.autopilot) { try { engine.setAutopilot(chat.id, true); } catch { /* 忽略 */ } }
    engine.submit(chat.id, { id: 'in_' + Date.now().toString(36) + crypto.randomBytes(5).toString('hex'), text: t.prompt, images: [], opts: { scheduled: t.id }, mode: 'auto' });
    send('chats:changed', { chatId: chat.id });
    return { chatId: chat.id };
  },
  notify: (t, rec) => send('schedule:ran', { id: t.id, name: t.name, rec }),
});
engine.scheduler = scheduler;
handle('sched:list', () => scheduler.list());
handle('sched:save', (t) => scheduler.upsert(t));
handle('sched:remove', (id) => scheduler.remove(id));
handle('sched:toggle', (id, on) => scheduler.toggle(id, on));
handle('sched:runNow', (id) => scheduler.runNow(id, 'manual'));
app.whenReady().then(() => setTimeout(() => scheduler.start(), 8000));

handle('select:data', () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'kb', 'selection.json'), 'utf8')));
handle('kb:chip', (id) => kb.chipDoc(id));
// 1.8.0（任务 10）：芯片资料页把"有资料 / 芯片包 / 内置编译烧录 / 寄存器快照"分开显示，取自生态能力表
handle('kb:chipCaps', (id) => {
  const c = kb.chips().find((x) => x.id === id);
  if (!c) return null;
  const eco = require('./ecosystems').forMcu(c.name.split(/[ /（]/)[0]);
  const pick = (k) => { const x = eco.caps[k] || { status: 'unsupported', note: '' }; return { status: x.status, verified: x.verified, backend: x.backend || '', note: x.note || '' }; };
  return { ecosystem: eco.name, knowledge: true, pack: c.pack || '', build: pick('build'), flash: pick('flash'), probe_read: pick('probe_read') };
});
handle('kb:find', (q) => kb.findChip(q));
handle('kb:file', (name) => kb.readKbFile(name));
handle('drivers:list', () => kb.drivers().filter((d) => !d.hidden));
handle('modules:catalog', (q) => kb.searchModules(q || ''));
handle('drivers:files', (id) => kb.driverFiles(id));
handle('drivers:install', (id, dir) => kb.installDriver(id, dir));

/* ---------- 在线资源 ---------- */
handle('online:packs', (kw) => online.searchPacks(kw));
handle('online:installPack', (pack) => online.installPack(pack, (got, total) => send('download:progress', { key: pack.file, got, total })));
const packDl = () => online.packDownloads((t) => send('packs:task', t));
handle('packs:detail', (p) => online.packDetail(p));
handle('packs:tasks', () => packDl().list());
handle('packs:start', (p) => packDl().start(p));
handle('packs:pause', (k) => packDl().pause(k));
handle('packs:resume', (k) => packDl().resume(k));
handle('packs:cancel', (k) => packDl().cancel(k));
handle('packs:openKeil', (f) => online.openInKeil(f));
handle('packs:reveal', (d) => shell.openPath(d));
handle('online:libs', (kw) => online.searchLibraries(kw));
handle('online:installLib', (item, dir) => online.installLibrary(item, dir, (got, total) => send('download:progress', { key: item.name, got, total })));

/* ---------- Keil ---------- */
handle('keil:find', () => keil.findUV4());
handle('keil:discover', (o) => keil.discover({ deep: !!(o && o.deep), onProgress: (pr) => send('keil:progress', pr) }));
handle('keil:cancel', () => keil.cancelDiscover());
handle('keil:setManual', (text) => keil.setManual(text));
