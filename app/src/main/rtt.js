'use strict';
/**
 * RTT 日志（1.13.0，改造计划第 2 条）：通过调试器读取单片机的打印输出，不需要另接 USB 转串口。
 *
 * 读取方式：
 *   OpenOCD：启动时登记 RTT（rtt setup / rtt server start），程序运行起来、控制块初始化之后，通过 OpenOCD 的 TCL 端口执行 rtt start；
 *            之后 RTT 服务器端口上就是 0 号通道的数据（双向：写入的数据进下行通道）。
 *   J-Link：JLinkGDBServerCL 自带 RTT Telnet 端口（开头几行是 SEGGER 的提示信息，ZCraft 会去掉）。
 * 数据接入 ZCraft 的串口助手（显示为"RTT（调试器）"），和串口日志用同一套查看、筛选、波形和 AI 读取（serial_log / serial_test）。
 *
 * 单片机端需要 RTT 代码：ZCraft 驱动库里的 zc_rtt（与 SEGGER RTT 格式兼容），或 SEGGER 官方的 RTT 源码。
 */
const net = require('net');
const { execFile } = require('child_process');

/** OpenOCD TCL 端口：命令以 0x1a 结尾，回复也以 0x1a 结尾 */
function tclCommand(port, cmd, { host = '127.0.0.1', timeout = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const c = net.connect(port, host);
    let buf = '';
    const t = setTimeout(() => { c.destroy(); reject(new Error('OpenOCD 没有响应')); }, timeout);
    c.on('connect', () => c.write(cmd + '\x1a'));
    c.on('data', (d) => {
      buf += d.toString('utf8');
      const i = buf.indexOf('\x1a');
      if (i >= 0) { clearTimeout(t); c.end(); resolve(buf.slice(0, i)); }
    });
    c.on('error', (e) => { clearTimeout(t); reject(e); });
  });
}

/**
 * 反复执行 rtt start，直到找到控制块（程序要先运行到初始化 RTT 的代码）。
 * 返回 { ok, address?, message }
 */
async function startOpenocdRtt(tclPort, { tries = 30, interval = 1000, tcl = tclCommand } = {}) {
  let last = '';
  for (let i = 0; i < tries; i++) {
    try {
      last = await tcl(tclPort, 'rtt start');
      const m = /control block found at (0x[0-9a-f]+)/i.exec(last);
      if (m) return { ok: true, address: m[1] };
      // 有的版本 rtt start 成功时不输出：再用 rtt channels 确认
      const ch = await tcl(tclPort, 'rtt channels').catch(() => '');
      if (/Channels: up=\d+/i.test(ch) || /^\s*0: /m.test(ch)) return { ok: true, address: '' };
    } catch (e) { last = e.message; }
    await new Promise((r) => setTimeout(r, interval));
  }
  return { ok: false, message: /No control block found|control block not found/i.test(last) ? '没有在芯片 RAM 里找到 RTT 控制块：程序里需要有 RTT 代码（ZCraft 驱动库的 zc_rtt，或 SEGGER RTT），并且已经运行过初始化（zc_rtt_init）。' : '启动 RTT 失败：' + (last || '没有响应').slice(0, 200) };
}

/** J-Link RTT Telnet 开头的提示信息（不是单片机的输出） */
function makeJlinkBannerFilter() {
  let pending = '';
  let done = false;
  const started = Date.now();
  return (buf) => {
    if (done) return buf;
    pending += buf.toString('latin1');
    const lines = pending.split(/\r?\n/);
    const last = lines.pop();
    const keep = [];
    let stop = false;
    for (const l of lines) {
      if (!stop && /^(SEGGER J-Link|J-Link |Process: |Connected to |\s*$)/.test(l)) continue;
      stop = true;
      keep.push(l);
    }
    if (stop || Date.now() - started > 1500) {
      done = true;
      const rest = keep.join('\r\n') + (keep.length ? '\r\n' : '') + last;
      pending = '';
      return Buffer.from(rest, 'latin1');
    }
    pending = last;
    return Buffer.alloc(0);
  };
}

/** 从 ELF 里找 RTT 控制块地址（_SEGGER_RTT），找到时 OpenOCD 只需要搜索很小的范围 */
function rttSymbol(nm, elf) {
  return new Promise((resolve) => {
    if (!nm || !elf) return resolve(null);
    execFile(nm, ['-C', elf], { timeout: 10000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      const m = /^([0-9a-fA-F]{8})\s+[bBdD]\s+_SEGGER_RTT$/m.exec(String(stdout));
      resolve(m ? parseInt(m[1], 16) : null);
    });
  });
}

module.exports = { tclCommand, startOpenocdRtt, makeJlinkBannerFilter, rttSymbol };
