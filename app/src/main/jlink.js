'use strict';
/**
 * J-Link 支持（1.13.0，改造计划第 8 条）
 *
 * J-Link 有两种用法：
 *   1. 电脑上装了 SEGGER J-Link 软件（J-Link Software and Documentation Pack）：用它自带的 JLink.exe 下载、
 *      JLinkGDBServerCL.exe 调试和 RTT。这是 J-Link 最常见、最稳的用法。ZCraft 只检测已安装的 SEGGER 软件，不分发、不自动下载
 *      （SEGGER 软件需要用户在官网同意它的许可协议后自行安装）。
 *   2. 没装 SEGGER 软件：用 ZCraft 内置的 OpenOCD（interface/jlink.cfg）。Windows 上 OpenOCD 需要 J-Link 使用 WinUSB 驱动
 *      （J-Link Configurator 里可以切换），否则会报驱动错误，ZCraft 会如实提示。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const EXE = process.platform === 'win32' ? { commander: 'JLink.exe', gdbserver: 'JLinkGDBServerCL.exe' } : { commander: 'JLinkExe', gdbserver: 'JLinkGDBServerCLExe' };

function verOf(dir) {
  // JLink_V794e → [7, 94, 'e']；目录名没有版本时排在最后
  const m = /V(\d+)(\d\d)([a-z]?)$/i.exec(path.basename(dir)) || /V?(\d+)\.(\d+)([a-z]?)$/i.exec(path.basename(dir));
  return m ? Number(m[1]) * 10000 + Number(m[2]) * 10 + (m[3] ? m[3].toLowerCase().charCodeAt(0) - 96 : 0) : 0;
}

/** 找已安装的 SEGGER J-Link 软件（多个版本时用最新的）。env / roots 可注入，便于测试 */
function findJLink({ env = process.env, roots = null, platform = process.platform } = {}) {
  const exe = platform === 'win32' ? { commander: 'JLink.exe', gdbserver: 'JLinkGDBServerCL.exe' } : EXE;
  const bases = roots || (platform === 'win32'
    ? [path.join(env.ProgramFiles || 'C:\\Program Files', 'SEGGER'), path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'SEGGER')]
    : ['/opt/SEGGER', '/Applications/SEGGER']);
  const cands = [];
  for (const b of bases) {
    let ents = [];
    try { ents = fs.readdirSync(b, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) if (e.isDirectory() && /^JLink/i.test(e.name)) cands.push(path.join(b, e.name));
  }
  // PATH 里的 J-Link（Linux / macOS 安装后通常有）
  const sep = platform === 'win32' ? ';' : ':';
  for (const d of String(env.PATH || env.Path || '').split(sep)) if (d && fs.existsSync(path.join(d, exe.gdbserver))) cands.push(d);
  const ok = cands.filter((d) => fs.existsSync(path.join(d, exe.gdbserver)) && fs.existsSync(path.join(d, exe.commander)));
  ok.sort((a, b) => verOf(b) - verOf(a));
  if (!ok.length) return null;
  const dir = ok[0];
  return { dir, commander: path.join(dir, exe.commander), gdbserver: path.join(dir, exe.gdbserver), version: (/V\d+[a-z]?$/i.exec(path.basename(dir)) || [''])[0] };
}

/** J-Link 的器件名：STM32 / GD32 去掉封装和温度后缀（STM32F103C8T6 → STM32F103C8）；其他型号原样 */
function jlinkDevice(mcu) {
  const m = String(mcu || '').toUpperCase().replace(/\s+/g, '');
  const st = /^((?:STM32|GD32)[A-Z]\d{3}[A-Z0-9]{2})/.exec(m);
  return st ? st[1] : (m || 'Cortex-M3');
}

/** J-Link Commander 的下载脚本（hex 文件；下载后复位运行） */
function commanderScript(hexFile) {
  return ['r', 'h', `loadfile "${String(hexFile).replace(/\\/g, '/')}"`, 'r', 'g', 'qc', ''].join('\n');
}

function commanderArgs({ device, scriptFile, speed = 4000 }) {
  return ['-device', device, '-if', 'SWD', '-speed', String(speed), '-autoconnect', '1', '-NoGui', '1', '-ExitOnError', '1', '-CommandFile', scriptFile];
}

/** 解读 J-Link Commander 的输出 */
function interpretCommander(text, code) {
  const t = String(text || '');
  if (/Connecting to J-Link via USB\.\.\.FAILED|Cannot connect to J-Link|Could not open J-Link|No J-Link found/i.test(t)) return { ok: false, reason: 'no_probe', message: '没有找到 J-Link：确认 J-Link 已插好、SEGGER 驱动正常，并且没有被其他软件（Keil 调试、J-Link 其他工具）占用。' };
  if (/Unknown device|Device ".*" selected\s*\.?\s*$|device .* is unknown/i.test(t) && /Unknown/i.test(t)) return { ok: false, reason: 'device', message: 'J-Link 不认识这个芯片型号，请确认项目里填写的芯片型号。' };
  if (/Cannot connect to target|Could not connect to target|Failed to attach|No target voltage|VTref.*0\.0+V/i.test(t)) return { ok: false, reason: 'connect', message: 'J-Link 正常，但连不上芯片：检查 SWDIO / SWCLK / GND / VTref（3.3V）接线和目标板供电；程序把 SWD 引脚改作普通 IO 时，按住复位键再下载。' };
  if (/(read.?out protect|RDP|is secured|protection)/i.test(t) && !/O\.K\./.test(t)) return { ok: false, reason: 'protected', message: '芯片处于读保护状态，不能下载。解除读保护会擦除芯片，ZCraft 不会自动执行。' };
  if (/Could not find file|File not found|Failed to open file/i.test(t)) return { ok: false, reason: 'file', message: '没有找到要下载的程序文件，请先编译。' };
  if (/Verify failed|Verification failed|Programming failed|Erase failed|failed to (program|erase)/i.test(t)) return { ok: false, reason: 'verify_failed', message: '写入或校验失败：Flash 可能写保护、程序和芯片容量不匹配，或连接不稳定。' };
  if (/Downloading file \[[^\]]+\]\.\.\.[\s\S]*?O\.K\./i.test(t) && code === 0) return { ok: true, verified: true, message: '下载完成（J-Link）。下载成功不等于程序运行正常，请读取串口 / RTT 输出或硬件状态验证。' };
  return { ok: false, reason: 'unknown', message: 'J-Link 下载失败，请查看输出。' };
}

function run(cmd, args, timeout = 90000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || (err && !stdout ? err.message : '')), timedOut: !!(err && err.killed) });
    });
  });
}

/** 用 J-Link Commander 下载 hex */
async function flash({ jlink, device, hexFile, runner = run }) {
  const script = path.join(os.tmpdir(), `zcraft-jlink-${process.pid}-${Date.now()}.jlink`);
  fs.writeFileSync(script, commanderScript(hexFile));
  try {
    const r = await runner(jlink.commander, commanderArgs({ device, scriptFile: script }), 120000);
    const out = (r.stdout || '') + '\n' + (r.stderr || '');
    if (r.timedOut) return { ok: false, reason: 'timeout', message: 'J-Link 下载超时（2 分钟）：检查连接，或在 J-Link Commander 里手动测试。', output: out.slice(-2000), exitCode: r.code };
    return { ...interpretCommander(out, r.code), output: out.slice(-2000), exitCode: r.code };
  } finally {
    try { fs.unlinkSync(script); } catch { /* ignore */ }
  }
}

module.exports = { findJLink, jlinkDevice, commanderScript, commanderArgs, interpretCommander, flash, verOf };
