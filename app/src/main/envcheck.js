'use strict';
/**
 * 开发环境自检（总指令 8.7）
 * 每一项给出：状态（ok 正常 / warn 需要注意 / missing 缺失 / unknown 无法验证）、看到了什么、怎么解决、官方入口。
 * 非必要的工具缺失（Keil、调试器、pyOCD 等）不影响普通 AI 聊天，界面会明确说明。
 * 只在本机检测，结果不上传（统计只上报各项状态，不上报路径）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const LINKS = {
  keil: 'https://www.keil.arm.com/demo/eval/arm.htm',
  c51: 'https://www.keil.com/demo/eval/c51.htm',
  packs: 'https://www.keil.arm.com/packs/',
  ch340: 'https://www.wch.cn/downloads/CH341SER_EXE.html',
  cp210x: 'https://www.silabs.com/developers/usb-to-uart-bridge-vcp-drivers',
  stlink: 'https://www.st.com/en/development-tools/stsw-link009.html',
  pyocd: 'https://pyocd.io/docs/installing',
  openocd: 'https://openocd.org/pages/getting-openocd.html',
  jlink: 'https://www.segger.com/downloads/jlink/',
  powershell: 'https://learn.microsoft.com/powershell/scripting/windows-powershell/install/installing-windows-powershell',
};

/** ST-Link / CMSIS-DAP / J-Link 的 USB 标识（只代表插着这个调试器，不代表能连上目标芯片） */
const DEBUG_PROBES = [
  { re: /VID_0483&PID_(3744|3748|374B|374D|374E|374F|3752|3753|3754|3755|3757)/i, name: 'ST-Link' },
  { re: /VID_C251&PID_F001|CMSIS-DAP|DAPLink/i, name: 'CMSIS-DAP / DAP-Link' },
  { re: /VID_1366&PID_/i, name: 'SEGGER J-Link' },
  { re: /VID_0D28&PID_0204/i, name: 'DAPLink (mbed)' },
];

function run(cmd, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (err.code ?? 1) : 0, out: String(stdout || '').trim(), err: String(stderr || (err && err.message) || '').trim() });
    });
  });
}

async function which(name) {
  const r = process.platform === 'win32' ? await run('where', [name], 4000) : await run('which', [name], 4000);
  return r.ok && r.out ? r.out.split(/\r?\n/)[0].trim() : '';
}

function item(id, group, title, status, detail, fix = '', link = '', required = false) {
  return { id, group, title, status, detail, fix, link, required };
}

async function withTimeout(p, ms, fallback) {
  let t;
  const r = await Promise.race([p, new Promise((res) => { t = setTimeout(() => res(fallback), ms); })]);
  clearTimeout(t);
  return r;
}

/**
 * deps: { app, api, store, keil, serial, getConfig, testModel, project }
 * 返回 { at, items: [...], summary }
 */
async function runChecks(deps, { includeModel = true } = {}) {
  const { app, api, store, keil, serial, project } = deps;
  const isWin = process.platform === 'win32';
  const out = [];
  const add = (x) => { out.push(x); return x; };

  // ---------- 系统 ----------
  const rel = os.release();
  if (isWin) {
    const build = +(rel.split('.')[2] || 0);
    add(item('os', '系统', '操作系统', build >= 17763 ? 'ok' : 'warn',
      `Windows ${rel}（${os.arch()}）${build >= 22000 ? ' · Windows 11' : ' · Windows 10'}`,
      build >= 17763 ? '' : '系统版本较旧（早于 Windows 10 1809），自动更新所需的 tar 解压工具可能不可用，建议升级系统。', '', true));
  } else {
    add(item('os', '系统', '操作系统', 'unknown', `${os.type()} ${rel}（${os.arch()}）`, 'ZCraft 面向 Windows 10/11 x64，当前系统上的检测结果仅供参考。', '', true));
  }
  try {
    const st = fs.statfsSync ? fs.statfsSync(app.getPath('userData')) : null;
    if (st) {
      const free = st.bavail * st.bsize;
      add(item('disk', '系统', '磁盘空间', free > 2 * 1024 ** 3 ? 'ok' : 'warn', `数据目录所在磁盘剩余 ${(free / 1024 ** 3).toFixed(1)} GB`, free > 2 * 1024 ** 3 ? '' : '剩余空间不足 2 GB，工程检查点和芯片包下载可能失败。'));
    }
  } catch { /* ignore */ }
  const ws = store.getSettings().workspaceDir;
  try {
    fs.mkdirSync(ws, { recursive: true });
    fs.accessSync(ws, fs.constants.W_OK);
    add(item('workspace', '系统', '默认工程目录', 'ok', ws));
  } catch (e) {
    add(item('workspace', '系统', '默认工程目录', 'missing', `${ws} 无法写入：${e.message}`, '在「设置」里换一个有写入权限的目录（不要放在 C:\\Program Files 下）。'));
  }

  // ---------- ZCraft 组件 ----------
  add(item('app', 'ZCraft', '程序版本', 'ok', `ZCraft ${app.getVersion()} · 运行环境 Electron ${process.versions.electron}`, '', '', true));
  if (app.isPackaged) {
    const exe = path.join(process.resourcesPath, 'engine', isWin ? 'claude.exe' : 'claude');
    const okExe = fs.existsSync(exe);
    add(item('engine', 'ZCraft', 'AI 引擎', okExe ? 'ok' : 'missing', okExe ? `已安装（${(fs.statSync(exe).size / 1048576).toFixed(0)} MB）` : '没有找到 AI 引擎文件', okExe ? '' : '重新运行 ZCraft 安装器修复，安装器会自动下载 AI 引擎。', '', true));
  } else {
    add(item('engine', 'ZCraft', 'AI 引擎', 'unknown', '开发模式运行，使用 node_modules 中的引擎', '', '', true));
  }

  // ---------- AI 接口 ----------
  const cfg = require('./localcfg').build();
  const configured = !!(cfg.engine && cfg.engine.base_url && cfg.engine.api_key);
  add(item('account', '服务', 'AI 接口配置', configured ? 'ok' : 'missing',
    configured ? `已配置：${cfg.engine.base_url} · 模型 ${cfg.model}` : '还没有填写 AI 接口',
    configured ? '' : '在「设置 → AI 接口」里填写接口地址、API Key 和模型名称。', '', true));
  if (includeModel && deps.testModel && configured) {
    const m0 = Date.now();
    const r = await withTimeout(deps.testModel().catch((e) => ({ ok: false, error: e.message })), 25000, { ok: false, error: '超过 25 秒没有响应' });
    add(item('model', '服务', 'AI 模型连接', r.ok ? 'ok' : 'missing', r.ok ? `模型正常响应，用时 ${((Date.now() - m0) / 1000).toFixed(1)} 秒（本次检测消耗极少量 Token）` : `连接失败：${r.error || ''}`,
      r.ok ? '' : '检查接口地址、API Key、模型名称和网络；提示余额不足时请到服务商那里充值。', '', true));
  } else if (includeModel) {
    add(item('model', '服务', 'AI 模型连接', 'unknown', '需要先填写 AI 接口', '', '', true));
  }

  // ---------- 命令行 ----------
  if (isWin) {
    const ps = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()'], 10000);
    add(item('powershell', '命令行', 'PowerShell', ps.ok ? 'ok' : 'missing', ps.ok ? `Windows PowerShell ${ps.out}` : `无法启动：${ps.err.slice(0, 120)}`,
      ps.ok ? '' : 'AI 执行命令依赖 PowerShell。请确认系统没有禁用 PowerShell，或联系管理员。', LINKS.powershell, true));
    const tar = fs.existsSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'));
    add(item('tar', '命令行', '系统解压工具 tar', tar ? 'ok' : 'warn', tar ? '可用（用于解压工具包）' : '没有找到 System32\\tar.exe', tar ? '' : '自动更新需要它，请升级到 Windows 10 1809 及以上；也可以重新运行安装器手动更新。'));
  } else {
    add(item('powershell', '命令行', 'PowerShell', 'unknown', '非 Windows 系统，无法验证', '', '', true));
  }

  // ---------- Keil ----------
  const uv4 = await keil.findUV4().catch(() => '');
  if (uv4) {
    const root = path.dirname(path.dirname(uv4));
    const tools = [];
    if (fs.existsSync(path.join(root, 'ARM', 'ARMCLANG', 'bin', 'armclang.exe'))) tools.push('ARM Compiler 6 (armclang)');
    if (fs.existsSync(path.join(root, 'ARM', 'ARMCC', 'bin', 'armcc.exe'))) tools.push('ARM Compiler 5 (armcc)');
    if (fs.existsSync(path.join(root, 'C51', 'BIN', 'C51.exe'))) tools.push('C51');
    add(item('keil', 'Keil', 'Keil uVision', 'ok', `${uv4}${tools.length ? ' · 编译器：' + tools.join('、') : ' · 没有找到编译器目录'}`,
      tools.length ? '' : '能找到 UV4.exe，但没找到编译器。请确认 Keil 安装完整。'));
    if (!tools.some((t) => /armcc\)/.test(t)) && tools.some((t) => /armclang/.test(t))) {
      out[out.length - 1].detail += '\n提示：没有 ARM Compiler 5。很多旧例程需要 AC5，若编译报 "Missing: Compiler Version 5"，可在工程选项里切换到 AC6 或另行安装 AC5。';
    }
    // 芯片包
    const packDirs = [path.join(root, 'ARM', 'PACK'), path.join(process.env.LOCALAPPDATA || '', 'Arm', 'Packs')].filter((d) => d && fs.existsSync(d));
    const packs = [];
    for (const d of packDirs) {
      for (const vendor of safeReaddir(d)) {
        if (vendor.startsWith('.')) continue;
        for (const name of safeReaddir(path.join(d, vendor))) if (/_DFP$/i.test(name)) packs.push(`${vendor}.${name}`);
      }
    }
    const mcu = project && project.mcu ? project.mcu.toUpperCase() : '';
    let need = '';
    const m = mcu.match(/^STM32([A-Z])(\d)/);
    if (m) need = `STM32${m[1]}${m[2]}xx_DFP`;
    else if (/^GD32F(\d)/.test(mcu)) need = `GD32F${mcu.match(/^GD32F(\d)/)[1]}`;
    const has = need ? packs.some((p) => p.toUpperCase().includes(need.toUpperCase())) : null;
    add(item('packs', 'Keil', '芯片支持包（DFP）', !packs.length ? 'warn' : has === false ? 'missing' : 'ok',
      packs.length ? `已安装 ${packs.length} 个：${packs.slice(0, 8).join('、')}${packs.length > 8 ? ' 等' : ''}${need ? `\n当前项目主控 ${project.mcu} 需要：${need}${has ? '（已安装）' : '（未找到）'}` : ''}` : '没有找到已安装的芯片支持包',
      has === false || !packs.length ? '在 ZCraft 左侧「芯片包」页面搜索并安装，或在 Keil 的 Pack Installer 中安装。' : '', LINKS.packs));
  } else {
    add(item('keil', 'Keil', 'Keil uVision', isWin ? 'missing' : 'unknown', isWin ? '没有找到 Keil（UV4.exe）' : '非 Windows 系统，无法验证',
      isWin ? '不影响 AI 聊天、资料和计算工具。需要编译 / 烧录时请安装 Keil MDK（STM32）或 C51（51 单片机），装在非默认位置可在「设置」中指定 UV4.exe。' : '', LINKS.keil));
  }

  // ---------- 串口与调试器 ----------
  const ports = await withTimeout(serial.list().catch((e) => ({ error: e.message })), 8000, { error: '枚举超时' });
  if (Array.isArray(ports)) {
    const known = ports.filter((p) => p.chip);
    add(item('serial', '硬件', 'USB 串口', ports.length ? 'ok' : 'warn',
      ports.length ? ports.map((p) => `${p.path}${p.chip ? ' · ' + p.chip : ''}`).join('\n') : '没有检测到串口设备',
      ports.length ? (known.length < ports.length ? '有未识别的串口设备，可以在串口助手里试着打开。' : '') : '没有连接开发板时属于正常。插上后仍看不到：换一根能传数据的 USB 线，安装 CH340 或 CP2102 驱动。',
      ports.length ? '' : LINKS.ch340));
  } else {
    add(item('serial', '硬件', 'USB 串口', 'unknown', '无法枚举串口：' + ports.error, '如果是驱动问题，请重新安装串口驱动后重启 ZCraft。'));
  }
  let probes = [];
  if (isWin) {
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_PnPEntity | Where-Object { $_.DeviceID -match 'VID_(0483|C251|1366|0D28)' } | ForEach-Object { $_.DeviceID + '|' + $_.Name + '|' + $_.Status }"], 15000);
    if (r.ok) {
      for (const ln of r.out.split(/\r?\n/).filter(Boolean)) {
        const [id, name, status] = ln.split('|');
        const p = DEBUG_PROBES.find((x) => x.re.test(id) || x.re.test(name || ''));
        if (p) probes.push({ type: p.name, name: name || id, status });
      }
      // 同一个调试器会出现多个接口条目，按类型合并
      const seen = new Map();
      for (const p of probes) if (!seen.has(p.type) || p.status === 'Error') seen.set(p.type, p);
      probes = [...seen.values()];
      const bad = probes.filter((p) => p.status && p.status !== 'OK');
      add(item('probe', '硬件', '调试器（ST-Link 等）', probes.length ? (bad.length ? 'warn' : 'ok') : 'warn',
        probes.length ? probes.map((p) => `${p.type}：${p.name}${p.status && p.status !== 'OK' ? `（设备状态 ${p.status}，驱动可能未装好）` : ''}`).join('\n') + '\n（只表示电脑识别到了调试器，不代表已经连上目标芯片）' : '没有检测到调试器',
        bad.length ? '安装 ST-Link 驱动（STSW-LINK009）后重新插拔。' : probes.length ? '' : '没有连接调试器时属于正常。插上 ST-Link 仍看不到：安装驱动并换 USB 口。', LINKS.stlink));
    } else {
      add(item('probe', '硬件', '调试器（ST-Link 等）', 'unknown', '无法查询 USB 设备：' + r.err.slice(0, 120)));
    }
  } else {
    add(item('probe', '硬件', '调试器（ST-Link 等）', 'unknown', '非 Windows 系统，无法验证'));
  }

  // ---------- 可选外部工具 ----------
  for (const [id, name, args, link] of [['pyocd', 'pyOCD', ['--version'], LINKS.pyocd], ['openocd', 'OpenOCD', ['--version'], LINKS.openocd]]) {
    const p = await which(id);
    if (!p) { add(item(id, '可选工具', name, 'warn', '未安装（可选）', '目前不是必需的。后续的"寄存器快照 / 硬件诊断"功能会用到其中之一。', link)); continue; }
    const r = await run(p, args, 8000);
    const ver = (r.out || r.err).split(/\r?\n/)[0].slice(0, 120);
    add(item(id, '可选工具', name, 'ok', `${p}${ver ? ' · ' + ver : ''}`));
  }

  // 1.13.0：J-Link 软件（只在使用 J-Link 时需要；ZCraft 不分发 SEGGER 软件）
  const jl = require('./jlink').findJLink();
  add(item('jlink', '可选工具', 'SEGGER J-Link 软件', jl ? 'ok' : 'warn', jl ? `${jl.dir}${jl.version ? ' · ' + jl.version : ''}` : '未安装（只在使用 J-Link 调试器时需要）',
    jl ? '' : '用 J-Link 下载 / 调试时，建议从 SEGGER 官网安装 "J-Link Software and Documentation Pack"（需要同意 SEGGER 的许可协议）；ZCraft 会自动使用它。不装也可以用内置 OpenOCD，但 Windows 上需要把 J-Link 切换到 WinUSB 驱动。', LINKS.jlink));

  const summary = {
    ok: out.filter((x) => x.status === 'ok').length,
    warn: out.filter((x) => x.status === 'warn').length,
    missing: out.filter((x) => x.status === 'missing').length,
    unknown: out.filter((x) => x.status === 'unknown').length,
    blocking: out.filter((x) => x.required && x.status === 'missing').map((x) => x.title),
  };
  return { at: Date.now(), platform: process.platform, items: out, summary };
}

function safeReaddir(d) {
  try { return fs.readdirSync(d); } catch { return []; }
}

module.exports = { runChecks, LINKS, DEBUG_PROBES };
