'use strict';
/**
 * 逻辑分析仪采集（1.15.0，改造计划第 6 条）：调用 sigrok-cli（sigrok 官方命令行工具）。
 * sigrok 支持常见的 24MHz 8 通道逻辑分析仪（fx2lafw 驱动，即各种 Saleae Logic 兼容板）和 DreamSourceLab 的 DSLogic。
 * ZCraft 不内置 sigrok-cli：电脑上装了 sigrok-cli（sigrok 官网的 Windows 安装包）时自动找到；
 * 没装时可以在 PulseView / DSView 里采集后保存文件，再导入到 ZCraft 解码。
 * 采集结果保存为项目的 .zcraft/captures/la-<时间>.sr，由 logic.js 解码。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const DRIVERS = { fx2lafw: '24MHz 逻辑分析仪（fx2lafw / Saleae Logic 兼容）', 'dreamsourcelab-dslogic': 'DSLogic', demo: '演示设备（测试用）' };
const MAX_SAMPLES = 64 * 1024 * 1024;
const RATES = ['100k', '200k', '500k', '1M', '2M', '4M', '8M', '12M', '16M', '24M', '50M', '100M'];

function findSigrok(env = process.env) {
  if (env.ZCRAFT_SIGROK && fs.existsSync(env.ZCRAFT_SIGROK)) return env.ZCRAFT_SIGROK;
  const win = process.platform === 'win32';
  const exe = win ? 'sigrok-cli.exe' : 'sigrok-cli';
  for (const d of String(env.PATH || env.Path || '').split(path.delimiter)) {
    if (!d) continue;
    const f = path.join(d, exe);
    if (fs.existsSync(f)) return f;
  }
  if (win) {
    for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)']) {
      if (!base) continue;
      const f = path.join(base, 'sigrok', 'sigrok-cli', 'sigrok-cli.exe');
      if (fs.existsSync(f)) return f;
    }
  }
  return '';
}

const run = (bin, args, timeout) => new Promise((resolve) => {
  execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ code: err ? (err.code === undefined ? -1 : err.code) : 0, killed: !!(err && err.killed), stdout: String(stdout || ''), stderr: String(stderr || '') }));
});

/** sigrok-cli --scan 的输出 → 设备列表 */
function parseScan(text, { allowDemo = false } = {}) {
  const out = [];
  for (const l of String(text).split(/\r?\n/)) {
    const m = /^([a-z0-9-]+)(?::(conn=\S+))?\s+-\s+(.+?)(?:\s+with\s+(\d+)\s+channels?)?:\s*(.*)$/i.exec(l.trim());
    if (!m) continue;
    const [, driver, conn, desc, n, chans] = m;
    if (driver === 'demo' && !allowDemo) continue;
    out.push({ driver, conn: conn || '', name: desc.trim(), channels: chans.split(/\s+/).filter((c) => c && !/^A\d+$/.test(c)), kind: DRIVERS[driver] || driver, count: Number(n) || 0 });
  }
  return out;
}

class LogicCapture {
  constructor({ env = process.env } = {}) { this.env = env; this.busy = false; }

  bin() { return findSigrok(this.env); }

  async status() {
    const bin = this.bin();
    if (!bin) return { sigrok: false, message: '电脑上没有找到 sigrok-cli。要在 ZCraft 里直接采集，请安装 sigrok 官方的 sigrok-cli（Windows 安装包）；也可以用 PulseView / DSView 采集后保存为 .sr / .dsl / .vcd / .csv，再导入 ZCraft 解码。' };
    const v = await run(bin, ['--version'], 15000);
    const r = await run(bin, ['--scan'], 30000);
    const devices = parseScan(r.stdout, { allowDemo: !!this.env.ZCRAFT_SIGROK_DEMO });
    return { sigrok: true, version: (v.stdout.split(/\r?\n/)[0] || '').trim(), devices, message: devices.length ? '' : '没有找到逻辑分析仪：检查 USB 连接；Windows 上第一次使用需要用 Zadig 给逻辑分析仪装 WinUSB 驱动（sigrok 官方说明）。' };
  }

  /**
   * 采集：samplerate 如 "4M"、"24MHz"；duration_ms 时长；channels 只采这些通道；trigger 如 "D0=f"（下降沿触发）
   */
  async capture({ dir, driver, conn, samplerate = '4M', duration_ms = 1000, channels, trigger, trigger_timeout_ms = 10000 } = {}) {
    const bin = this.bin();
    if (!bin) throw Object.assign(new Error('电脑上没有找到 sigrok-cli'), { code: 'no_sigrok' });
    if (this.busy) throw new Error('逻辑分析仪正在采集，请等这次结束');
    const rate = require('./logic').parseRate(String(samplerate).replace(/hz$/i, ''));
    if (!rate) throw new Error('采样率写法不对，例如 4M、24MHz、500k');
    const ms = Math.max(1, Math.min(60000, Number(duration_ms) || 1000));
    const samples = Math.round(rate * ms / 1000);
    if (samples > MAX_SAMPLES) throw new Error(`采样点太多（${samples}），请降低采样率或缩短时长（采样率 × 时长 ≤ 6400 万点）`);
    let dev = driver;
    if (!dev) {
      const st = await this.status();
      const d = st.devices[0];
      if (!d) throw Object.assign(new Error(st.message || '没有找到逻辑分析仪'), { code: 'no_device' });
      dev = d.driver; conn = d.conn ? d.conn.replace(/^conn=/, '') : conn;
    }
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
    const file = path.join(dir, `la-${stamp}.sr`);
    const args = ['-d', dev + (conn ? ':conn=' + conn : ''), '--config', `samplerate=${rate}`, '--samples', String(samples), '-o', file];
    if (channels && channels.length) args.push('--channels', channels.join(','));
    if (trigger) args.push('--triggers', String(trigger), '--wait-trigger');
    this.busy = true;
    try {
      const r = await run(bin, args, ms + (trigger ? trigger_timeout_ms : 0) + 20000);
      if (r.killed) throw new Error(trigger ? `等待触发超时（${trigger}）：信号没有出现，或触发条件不对` : '采集超时');
      if (r.code !== 0 || !fs.existsSync(file)) throw new Error('采集失败：' + (r.stderr.trim().split(/\r?\n/).slice(-3).join(' ') || '退出码 ' + r.code));
      return { file, driver: dev, samplerate: rate, samples, duration_ms: ms };
    } finally { this.busy = false; }
  }
}

/** 项目里的捕获文件（.zcraft/captures 下，以及项目里其他 .sr / .dsl / .vcd） */
function listCaptures(root) {
  const out = [];
  const dir = path.join(root, '.zcraft', 'captures');
  try {
    for (const f of fs.readdirSync(dir)) if (/\.(sr|dsl|vcd|csv)$/i.test(f)) { const st = fs.statSync(path.join(dir, f)); out.push({ file: '.zcraft/captures/' + f, size: st.size, mtime: st.mtimeMs }); }
  } catch { /* 还没有 */ }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** 项目内的相对路径 → 绝对路径（只允许项目内；"last" 表示最近一次） */
function resolveCapture(root, file) {
  if (!file || file === 'last') {
    const l = listCaptures(root)[0];
    if (!l) throw new Error('项目里还没有捕获文件：先用 la_capture 采集，或请用户导入 PulseView / DSView 保存的文件');
    return path.join(root, l.file);
  }
  const abs = path.resolve(root, file);
  const rel = path.relative(path.resolve(root), abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('只能读取项目文件夹里的捕获文件');
  if (!fs.existsSync(abs)) throw new Error('没有找到文件：' + file);
  return abs;
}

module.exports = { LogicCapture, findSigrok, parseScan, listCaptures, resolveCapture, RATES, DRIVERS };
