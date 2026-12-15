'use strict';
/**
 * 在线调试会话（1.13.0，改造计划第 1 条）：GDB（MI 接口）+ 调试服务器。
 *
 * 调试服务器：
 *   openocd —— ZCraft 内置的 OpenOCD，支持 ST-Link / DAP-Link，也支持 J-Link（需要 WinUSB 驱动）
 *   jlink   —— 电脑上已安装的 SEGGER J-Link 软件里的 JLinkGDBServerCL（ZCraft 不分发 SEGGER 软件，只检测已安装的）
 *   remote  —— 已经在运行的 GDB 服务器（例如 QEMU 的 -gdb，用于测试）
 * 同一时间只有一个调试会话（调试器只有一个）。AI 工具和界面的调试面板共用这个会话。
 *
 * 能做什么：复位并暂停 / 附加到正在运行的程序、继续、暂停、单步（进入 / 跳过 / 跳出）、运行到某一行、
 * 断点（文件:行 / 函数名，可带条件）、调用栈、局部变量、表达式求值、读内存、崩溃（HardFault 等）分析到源码行。
 * 安全：调试会暂停芯片、可能复位芯片；开始调试需要用户授权（与烧录同属"操作硬件"）。只读源文件（项目文件夹内）显示代码上下文。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');
const EventEmitter = require('events');

/* ================================================================== */
/* GDB/MI 输出解析                                                     */
/* ================================================================== */

/** 解析 MI 的 c-string（从 s[i] 的引号开始），返回 [值, 结束位置] */
function parseCString(s, i) {
  let out = '';
  i++;   // 跳过开头的引号
  while (i < s.length) {
    const c = s[i];
    if (c === '"') return [out, i + 1];
    if (c === '\\') {
      const n = s[i + 1];
      if (n === 'n') out += '\n'; else if (n === 't') out += '\t'; else if (n === 'r') out += '\r';
      else if (/[0-7]/.test(n)) {
        // 八进制转义（GDB 用它输出非 ASCII 字节）：收集连续的字节再按 UTF-8 解码
        const bytes = [];
        while (s[i] === '\\' && /[0-7]/.test(s[i + 1])) { bytes.push(parseInt(s.substr(i + 1, 3), 8)); i += 4; }
        out += Buffer.from(bytes).toString('utf8');
        continue;
      } else out += n;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return [out, i];
}

/** 解析 MI 值：c-string / {tuple} / [list] */
function parseValue(s, i) {
  const c = s[i];
  if (c === '"') return parseCString(s, i);
  if (c === '{' || c === '[') {
    const close = c === '{' ? '}' : ']';
    i++;
    const isTuple = c === '{';
    const obj = isTuple ? {} : [];
    while (i < s.length && s[i] !== close) {
      // 列表里可以是 值 或 名字=值
      let key = null;
      if (s[i] !== '"' && s[i] !== '{' && s[i] !== '[') {
        const eq = s.indexOf('=', i);
        key = s.slice(i, eq);
        i = eq + 1;
      }
      const [v, j] = parseValue(s, i);
      i = j;
      if (isTuple) obj[key] = v;
      else obj.push(key != null ? { [key]: v } : v);
      if (s[i] === ',') i++;
    }
    return [obj, i + 1];
  }
  // 不规范的裸值：读到逗号为止
  let j = i;
  while (j < s.length && s[j] !== ',' && s[j] !== '}' && s[j] !== ']') j++;
  return [s.slice(i, j), j];
}

/** 解析 "a=..,b=.." 成对象 */
function parseResults(s) {
  const out = {};
  let i = 0;
  while (i < s.length) {
    const eq = s.indexOf('=', i);
    if (eq < 0) break;
    const key = s.slice(i, eq);
    const [v, j] = parseValue(s, eq + 1);
    // 重复的键（例如 bkpt）收集成数组
    if (key in out) out[key] = [].concat(out[key], v); else out[key] = v;
    i = s[j] === ',' ? j + 1 : j;
  }
  return out;
}

/** 解析一行 MI 输出 */
function parseLine(line) {
  const m = /^(\d*)([\^*+=~@&])(.*)$/.exec(line);
  if (!m) return line.trim() === '(gdb)' ? { type: 'prompt' } : { type: 'other', text: line };
  const [, token, sigil, rest] = m;
  if (sigil === '~' || sigil === '@' || sigil === '&') return { type: { '~': 'console', '@': 'target', '&': 'log' }[sigil], text: parseCString(rest, 0)[0] };
  const comma = rest.indexOf(',');
  const cls = comma < 0 ? rest : rest.slice(0, comma);
  const results = comma < 0 ? {} : parseResults(rest.slice(comma + 1));
  return { type: { '^': 'result', '*': 'exec', '+': 'status', '=': 'notify' }[sigil], token: token ? Number(token) : null, cls, results };
}

/** MI 命令参数里的字符串加引号 */
const q = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

/* ================================================================== */
/* 调试会话                                                            */
/* ================================================================== */

const FAULT_NAMES = { 2: 'NMI', 3: 'HardFault', 4: 'MemManage（内存管理错误）', 5: 'BusFault（总线错误）', 6: 'UsageFault（用法错误）' };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function waitPort(port, ms) {
  const end = Date.now() + ms;
  return new Promise((resolve) => {
    const tryOnce = () => {
      const c = net.connect(port, '127.0.0.1');
      c.once('connect', () => { c.destroy(); resolve(true); });
      c.once('error', () => { c.destroy(); if (Date.now() > end) resolve(false); else setTimeout(tryOnce, 150); });
    };
    tryOnce();
  });
}

const { jlinkDevice } = require('./jlink');

/**
 * OpenOCD 调试服务器参数：GDB 端口、TCL 端口（ZCraft 用它判断就绪、启动 RTT）用随机空闲端口；关闭 telnet 端口。
 * gdbPort = 'disabled' 时只用于 RTT（不接 GDB，不暂停芯片）。rtt：{ address, size, port } —— 先登记，程序运行起来后再 rtt start。
 */
function openocdServerArgs({ chip, probe = 'stlink', anyIdcode = false, gdbPort, tclPort, rtt = null }) {
  const iface = { 'cmsis-dap': 'interface/cmsis-dap.cfg', jlink: 'interface/jlink.cfg' }[probe] || 'interface/stlink.cfg';
  const a = ['-f', iface];
  if (probe === 'jlink') a.push('-c', 'transport select swd');
  if (anyIdcode) a.push('-c', 'set CPUTAPID 0');
  a.push('-f', (chip && chip.openocdTarget) || 'target/stm32f1x.cfg');
  a.push('-c', `gdb_port ${gdbPort}`, '-c', `tcl_port ${tclPort}`, '-c', 'telnet_port disabled');
  a.push('-c', 'init');
  if (rtt) a.push('-c', `rtt setup 0x${rtt.address.toString(16)} ${rtt.size} "SEGGER RTT"`, '-c', `rtt server start ${rtt.port} 0`);
  return a;
}

/** J-Link GDB 服务器参数（RTT 通过它的 RTT Telnet 端口读取） */
function jlinkServerArgs({ mcu, gdbPort, rttPort, speed = 4000, halt = true }) {
  const a = ['-device', jlinkDevice(mcu), '-if', 'SWD', '-speed', String(speed), '-port', String(gdbPort), '-swoport', String(gdbPort + 1), '-telnetport', String(gdbPort + 2), '-RTTTelnetPort', String(rttPort || 19021), '-noir', '-singlerun'];
  if (!halt) a.push('-nohalt');
  return a;
}

/** 调试服务器输出里常见的错误 → 中文说明 */
function interpretServer(text, kind) {
  const t = String(text || '');
  if (kind === 'jlink') {
    if (/Connecting to J-Link failed|No J-Link|could not connect to J-Link/i.test(t)) return { reason: 'no_probe', message: '没有找到 J-Link：确认 J-Link 已插好，SEGGER J-Link 驱动正常（可以用 J-Link Commander 测试）。' };
    if (/Could not connect to target|Failed to connect|No target found/i.test(t)) return { reason: 'connect', message: 'J-Link 正常，但连不上芯片：检查 SWDIO / SWCLK / GND / VTref 接线和目标板供电。' };
    if (/Unknown device|device .* not found/i.test(t)) return { reason: 'device', message: 'J-Link 不认识这个芯片型号，请确认项目里的芯片型号。' };
  }
  if (/LIBUSB_ERROR_ACCESS|LIBUSB_ERROR_BUSY|resource busy/i.test(t)) return { reason: 'busy', message: '调试器被其他软件占用（Keil 调试、STM32CubeProgrammer、J-Link 软件等），请关闭后再试。' };
  if (/LIBUSB_ERROR_NOT_SUPPORTED|LIBUSB_ERROR_NOT_FOUND/i.test(t)) return { reason: 'driver', message: kind === 'jlink-openocd' ? 'OpenOCD 不能使用 J-Link 当前的驱动：安装 SEGGER J-Link 软件后 ZCraft 会改用 J-Link 自己的调试服务器；或者用 J-Link Configurator 切换到 WinUSB 驱动。' : '调试器驱动不可用：在「开发环境中心」检查调试器驱动。' };
  if (/open failed|No ST-?LINK|unable to find a matching CMSIS-DAP|No CMSIS-DAP device found|No J-Link device found|jaylink.*not found/i.test(t)) return { reason: 'no_probe', message: '没有找到调试器：请确认调试器已插好；刚插上的话等几秒再试。' };
  if (/UNEXPECTED idcode|expected 1 of 1/i.test(t)) return { reason: 'wrong_target', message: '芯片 IDCODE 不对：可能是国产兼容芯片或芯片型号填错；确认后可在项目设置里开启"兼容国产 F103"。' };
  if (/(unable to connect to the target|init mode failed|Error connecting DP|target voltage may be too low|Target not examined)/i.test(t)) return { reason: 'connect', message: '调试器正常，但连不上芯片：检查 SWDIO / SWCLK / GND / 3.3V 接线和供电；程序把 SWD 引脚改作普通 IO 时，按住复位键再开始调试。' };
  if (/Address already in use|couldn't bind/i.test(t)) return { reason: 'port', message: '调试端口被占用，请稍后再试。' };
  return null;
}

class DebugSession extends EventEmitter {
  /**
   * @param {object} o
   *   gdb     GDB 路径（arm-none-eabi-gdb）
   *   elf     固件 ELF（带调试信息）
   *   root    项目文件夹（只读取这里面的源文件显示代码上下文）
   *   server  { kind: 'openocd'|'jlink'|'remote', path, args, port, host }
   *   mcu     芯片型号（显示用、J-Link 器件名）
   */
  constructor(o) {
    super();
    this.o = o;
    this.state = 'idle';       // idle / starting / halted / running / ended
    this.token = 0;
    this.pending = new Map();
    this.buf = '';
    this.serverLog = '';
    this.gdbLog = '';
    this.console = '';
    this.lastStop = null;
    this.breakpoints = new Map();
    this.startedAt = 0;
    this.stopWaiters = [];
  }

  /* ---------- 进程与 MI ---------- */
  async startServer() {
    const s = this.o.server;
    if (s.kind === 'remote') return { host: s.host || '127.0.0.1', port: s.port };
    this.server = spawn(s.path, s.args, { windowsHide: true, cwd: s.cwd || undefined });
    const onData = (d) => { this.serverLog = (this.serverLog + d.toString()).slice(-20000); };
    this.server.stdout.on('data', onData);
    this.server.stderr.on('data', onData);
    let exited = null;
    this.server.on('exit', (code) => { exited = code; if (this.state !== 'ended' && this.state !== 'idle') this.ended('调试服务器退出了' + (code != null ? `（退出码 ${code}）` : '')); });
    this.server.on('error', (e) => { exited = -1; this.serverLog += '\n' + e.message; });
    // 就绪判断：OpenOCD 探测它的 TCL 端口（探测 GDB 端口会让 OpenOCD 暂停芯片）；J-Link 看输出（它的 GDB 端口只接受一次连接）
    const ok = await new Promise((resolve) => {
      const end = Date.now() + (s.startTimeout || 15000);
      const tick = async () => {
        if (exited != null) return resolve(false);
        if (s.readyText && s.readyText.test(this.serverLog)) return resolve(true);
        if (s.readyPort && await waitPort(s.readyPort, 300)) return resolve(true);
        if (Date.now() > end) return resolve(false);
        setTimeout(tick, 200);
      };
      tick();
    });
    if (!ok) {
      const why = interpretServer(this.serverLog, s.kind === 'jlink' ? 'jlink' : s.probe === 'jlink' ? 'jlink-openocd' : 'openocd');
      this.killServer();
      const e = new Error(why ? why.message : '调试服务器没有启动成功。');
      e.reason = why ? why.reason : 'server';
      e.detail = this.serverLog.slice(-1500);
      throw e;
    }
    return { host: '127.0.0.1', port: s.port };
  }

  startGdb() {
    this.gdb = spawn(this.o.gdb, ['--interpreter=mi3', '-nx', '-q'], { windowsHide: true, cwd: this.o.root || undefined });
    this.gdb.stdout.on('data', (d) => this.onGdbData(d));
    this.gdb.stderr.on('data', (d) => { this.gdbLog = (this.gdbLog + d.toString()).slice(-8000); });
    this.gdb.on('exit', () => { for (const [, p] of this.pending) p.reject(new Error('GDB 已退出')); this.pending.clear(); if (this.state !== 'ended') this.ended('GDB 退出了'); });
    this.gdb.on('error', (e) => { this.gdbLog += '\n' + e.message; });
  }

  onGdbData(d) {
    this.buf += d.toString();
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      const r = parseLine(line);
      if (r.type === 'result' && r.token != null && this.pending.has(r.token)) {
        const p = this.pending.get(r.token);
        this.pending.delete(r.token);
        clearTimeout(p.timer);
        if (r.cls === 'error') { const e = new Error(r.results.msg || 'GDB 命令失败'); e.mi = r; p.reject(e); } else p.resolve(r);
        if (r.cls === 'running') this.setRunning();
      } else if (r.type === 'exec') {
        if (r.cls === 'running') this.setRunning();
        else if (r.cls === 'stopped') this.onStopped(r.results);
      } else if (r.type === 'console' || r.type === 'target') {
        this.console = (this.console + r.text).slice(-8000);
      } else if (r.type === 'notify' && /^breakpoint-(created|modified)$/.test(r.cls) && r.results.bkpt) {
        const b = Array.isArray(r.results.bkpt) ? r.results.bkpt[0] : r.results.bkpt;
        if (b && b.number) this.breakpoints.set(String(b.number), this.bp(b));
      } else if (r.type === 'notify' && r.cls === 'breakpoint-deleted') {
        this.breakpoints.delete(String(r.results.id));
      }
    }
  }

  cmd(c, timeout = 10000) {
    if (!this.gdb || this.gdb.exitCode != null) return Promise.reject(new Error('调试会话没有运行'));
    const t = ++this.token;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(t); reject(new Error(`GDB 命令超时：${c.slice(0, 60)}`)); }, timeout);
      this.pending.set(t, { resolve, reject, timer });
      this.gdb.stdin.write(`${t}${c}\n`);
    });
  }

  setRunning() {
    if (this.state === 'ended') return;
    this.state = 'running';
    this.emit('state', this.view());
  }

  onStopped(r) {
    const f = r.frame || {};
    this.lastStop = {
      reason: r.reason || (r['signal-name'] ? 'signal' : 'unknown'),
      signal: r['signal-name'] || '',
      bkptno: r.bkptno || '',
      frame: { func: f.func || '', file: this.relFile(f.file || ''), fullname: f.fullname || '', line: f.line ? Number(f.line) : null, addr: f.addr || '' },
      at: Date.now(),
    };
    this.state = 'halted';
    const w = this.stopWaiters;
    this.stopWaiters = [];
    for (const fn of w) fn(this.lastStop);
    this.emit('state', this.view());
  }

  waitStop(ms) {
    if (this.state === 'halted') return Promise.resolve(this.lastStop);
    return new Promise((resolve) => {
      const fn = (s) => { clearTimeout(t); resolve(s); };
      const t = setTimeout(() => { this.stopWaiters = this.stopWaiters.filter((x) => x !== fn); resolve(null); }, ms);
      this.stopWaiters.push(fn);
    });
  }

  ended(why) {
    if (this.state === 'ended') return;
    this.state = 'ended';
    this.endReason = why || '';
    for (const fn of this.stopWaiters) fn(null);
    this.stopWaiters = [];
    this.emit('state', this.view());
    this.emit('ended', why);
  }

  killServer() {
    if (this.server && this.server.exitCode == null) { try { this.server.kill(); } catch { /* 已退出 */ } }
  }

  /* ---------- 启动 / 结束 ---------- */
  /** mode：reset（复位并停在程序开头）/ attach（不复位，暂停在当前执行的位置） */
  async start({ mode = 'reset' } = {}) {
    if (!this.o.gdb || !fs.existsSync(this.o.gdb)) { const e = new Error('没有找到 GDB（arm-none-eabi-gdb）：需要先安装"调试工具包"。'); e.reason = 'need_pack'; throw e; }
    if (!this.o.elf || !fs.existsSync(this.o.elf)) { const e = new Error('没有找到带调试信息的固件（.elf）：请先用 GCC 编译。'); e.reason = 'no_elf'; throw e; }
    this.state = 'starting';
    this.startedAt = Date.now();
    this.mode = mode;
    const addr = await this.startServer();
    this.startGdb();
    try {
      await this.cmd('-gdb-set confirm off');
      await this.cmd('-gdb-set pagination off');
      await this.cmd('-gdb-set print pretty off');
      await this.cmd('-gdb-set mi-async on');   // 程序运行时 GDB 仍能接收命令（暂停、读状态）
      await this.cmd(`-file-exec-and-symbols ${q(this.o.elf.replace(/\\/g, '/'))}`, 30000);
      await this.cmd(`-target-select remote ${addr.host}:${addr.port}`, 20000);
    } catch (e) {
      const why = interpretServer(this.serverLog, this.o.server.kind);
      await this.stop().catch(() => {});
      const err = new Error((why ? why.message : 'GDB 连接调试服务器失败：') + (why ? '' : e.message));
      err.reason = why ? why.reason : 'connect';
      err.detail = (this.serverLog + '\n' + this.gdbLog).slice(-1500);
      throw err;
    }
    const kind = this.o.server.kind;
    if (mode === 'reset') {
      if (kind === 'openocd') await this.cmd('-interpreter-exec console "monitor reset halt"', 15000);
      else if (kind === 'jlink') { await this.cmd('-interpreter-exec console "monitor reset"', 15000); await this.cmd('-interpreter-exec console "monitor halt"', 15000).catch(() => {}); }
    } else if (kind === 'jlink' || kind === 'openocd') {
      await this.cmd('-interpreter-exec console "monitor halt"', 15000).catch(() => {});
    }
    // 读当前位置（连接后的停止事件不一定会发出）
    this.state = 'halted';
    await this.refreshFrame();
    this.emit('state', this.view());
    return this.view();
  }

  async refreshFrame() {
    try {
      const r = await this.cmd('-stack-info-frame', 5000);
      const f = r.results.frame || {};
      this.lastStop = { reason: this.lastStop ? this.lastStop.reason : 'connected', frame: { func: f.func || '', file: this.relFile(f.file || ''), fullname: f.fullname || '', line: f.line ? Number(f.line) : null, addr: f.addr || '' }, at: Date.now() };
    } catch { /* 没有栈帧（例如在没有调试信息的地方） */ }
  }

  async stop() {
    const g = this.gdb, s = this.server;
    if (g && g.exitCode == null) {
      // 结束前让程序继续运行，不把芯片留在暂停状态
      if (this.state === 'halted' && this.o.server.kind !== 'remote') {
        await this.cmd('-interpreter-exec console "monitor resume"', 3000).catch(() => {});
      }
      await this.cmd('-target-detach', 3000).catch(() => {});
      await this.cmd('-gdb-exit', 2000).catch(() => {});
      setTimeout(() => { try { if (g.exitCode == null) g.kill(); } catch { /* ignore */ } }, 1500);
    }
    if (s) { setTimeout(() => this.killServer(), 300); }
    this.ended('调试已结束');
  }

  /* ---------- 控制 ---------- */
  async run(action, { location = '', wait_ms = 3000 } = {}) {
    if (this.state === 'ended' || this.state === 'idle') throw new Error('没有正在进行的调试会话');
    const needHalted = ['step', 'next', 'finish', 'continue', 'until'];
    if (needHalted.includes(action) && this.state === 'running') throw new Error('程序正在运行：先暂停（halt）再单步 / 继续');
    switch (action) {
      case 'continue': await this.cmd('-exec-continue'); break;
      case 'halt': if (this.state === 'running') await this.cmd('-exec-interrupt'); break;
      case 'step': await this.cmd('-exec-step'); break;
      case 'next': await this.cmd('-exec-next'); break;
      case 'finish': await this.cmd('-exec-finish'); break;
      case 'until': {
        if (!location) throw new Error('运行到哪里？需要 location，例如 main.c:42 或函数名');
        await this.cmd(`-break-insert -t ${q(location)}`);
        await this.cmd('-exec-continue');
        break;
      }
      case 'reset': {
        if (this.o.server.kind === 'remote') throw new Error('这个调试服务器不支持复位');
        if (this.state === 'running') { await this.cmd('-exec-interrupt'); await this.waitStop(3000); }
        await this.cmd(`-interpreter-exec console "${this.o.server.kind === 'jlink' ? 'monitor reset' : 'monitor reset halt'}"`, 15000);
        this.state = 'halted';
        await this.refreshFrame();
        this.emit('state', this.view());
        return this.view();
      }
      default: throw new Error('未知操作：' + action);
    }
    // 等它停下来（断点 / 单步结束 / 暂停），超时就报告"仍在运行"
    const s = await this.waitStop(action === 'halt' ? 5000 : Math.max(100, Math.min(60000, Number(wait_ms) || 3000)));
    if (!s && this.state === 'running') return { ...this.view(), note: `等了 ${Math.round((Number(wait_ms) || 3000) / 1000 * 10) / 10} 秒程序仍在运行（没有停在断点）。可以再等、设断点，或用 halt 暂停查看位置。` };
    return this.view();
  }

  /** 显示用的文件名：项目里的文件用相对路径 */
  relFile(f) {
    if (!f || !this.o.root || !path.isAbsolute(f)) return f || '';
    const r = path.relative(path.resolve(this.o.root), path.resolve(f));
    return r.startsWith('..') || path.isAbsolute(r) ? f : r.split(path.sep).join('/');
  }

  bp(b) {
    return { id: String(b.number), type: b.type, enabled: b.enabled === 'y', func: b.func || '', file: this.relFile(b.file || ''), fullname: b.fullname || '', line: b.line ? Number(b.line) : null, addr: b.addr || '', cond: b.cond || '', hits: Number(b.times || 0), temporary: b.disp === 'del', location: b['original-location'] || '' };
  }

  async breakAdd(location, { condition = '' } = {}) {
    if (!location) throw new Error('需要断点位置，例如 main.c:42 或函数名 HAL_UART_RxCpltCallback');
    const m = /^(.*?)\s+if\s+(.+)$/.exec(String(location).trim());   // 也接受 GDB 的写法：main.c:33 if count == 10
    if (m && !condition) { location = m[1]; condition = m[2]; }
    if (this.state === 'running') throw new Error('程序正在运行：先暂停（halt）再设置断点');
    const r = await this.cmd(`-break-insert ${condition ? '-c ' + q(condition) + ' ' : ''}${q(location)}`);
    const b = Array.isArray(r.results.bkpt) ? r.results.bkpt[0] : r.results.bkpt;
    const v = this.bp(b);
    this.breakpoints.set(v.id, v);
    this.emit('state', this.view());
    return v;
  }

  async breakDel(id) {
    if (this.state === 'running') throw new Error('程序正在运行：先暂停（halt）再删除断点');
    if (id === 'all') { await this.cmd('-break-delete'); this.breakpoints.clear(); } else { await this.cmd(`-break-delete ${Number(id)}`); this.breakpoints.delete(String(id)); }
    this.emit('state', this.view());
  }

  /* ---------- 查看 ---------- */
  async backtrace(max = 12) {
    const r = await this.cmd(`-stack-list-frames 0 ${Math.max(0, max - 1)}`, 8000);
    const st = r.results.stack || [];
    return st.map((x) => x.frame || x).map((f) => ({ level: Number(f.level), func: f.func || '??', file: this.relFile(f.file || ''), fullname: f.fullname || '', line: f.line ? Number(f.line) : null, addr: f.addr || '' }));
  }

  async locals(frame = 0) {
    await this.cmd(`-stack-select-frame ${Number(frame) || 0}`, 5000);
    const r = await this.cmd('-stack-list-variables --simple-values', 8000);
    return (r.results.variables || []).map((v) => ({ name: v.name, type: v.type || '', value: v.value != null ? v.value : '（结构体 / 数组，用 eval 查看）', arg: v.arg === '1' }));
  }

  async evaluate(expr) {
    const r = await this.cmd(`-data-evaluate-expression ${q(expr)}`, 8000);
    return r.results.value;
  }

  async readMemory(addr, len) {
    const n = Math.max(1, Math.min(1024, Number(len) || 16));
    const r = await this.cmd(`-data-read-memory-bytes ${q(addr)} ${n}`, 8000);
    const m = (r.results.memory || [])[0] || {};
    return { begin: m.begin, contents: m.contents || '' };
  }

  async word(addr) {
    const m = await this.readMemory('0x' + addr.toString(16), 4);
    if (!m.contents || m.contents.length < 8) return null;
    return Buffer.from(m.contents, 'hex').readUInt32LE(0);
  }

  async reg(name) {
    try { const v = await this.evaluate('$' + name); const n = Number(BigInt.asUintN(32, BigInt(String(v).trim().split(/\s/)[0]))); return Number.isFinite(n) ? n >>> 0 : null; } catch { return null; }
  }

  /** 执行一条控制台命令并取回它的输出 */
  async consoleCmd(c, timeout = 5000) {
    const before = this.console.length;
    await this.cmd(`-interpreter-exec console ${q(c)}`, timeout);
    return this.console.length >= before ? this.console.slice(before) : this.console;
  }

  /** 地址 → 函数名、源文件、行号（"info line *地址"） */
  async lineOf(addr) {
    try {
      const t = await this.consoleCmd(`info line *0x${(addr >>> 0).toString(16)}`);
      const m = /Line (\d+) of "([^"]+)"[^<]*(?:<([A-Za-z_][\w.]*)(?:\+\d+)?>)?/.exec(t);
      if (!m) return null;
      const full = this.findSource(m[2]);
      return { file: this.relFile(full || m[2]), line: Number(m[1]), func: m[3] || '', fullname: full };
    } catch { return null; }
  }

  /** 调试信息里的源文件名 → 项目里的实际路径 */
  findSource(file) {
    if (!file) return '';
    if (path.isAbsolute(file) && fs.existsSync(file)) return file;
    const root = this.o.root;
    if (!root) return '';
    const direct = path.resolve(root, file);
    if (fs.existsSync(direct)) return direct;
    const base = path.basename(file);
    const walk = (d, depth) => {
      if (depth > 5) return '';
      let ents = [];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return ''; }
      for (const e of ents) if (e.isFile() && e.name === base) return path.join(d, e.name);
      for (const e of ents) if (e.isDirectory() && !/^(\.|node_modules$|build$)/.test(e.name)) { const r = walk(path.join(d, e.name), depth + 1); if (r) return r; }
      return '';
    };
    return walk(root, 0);
  }

  /** 读源文件（只读项目文件夹内的文件），返回 line 前后几行 */
  codeAround(fullname, line, span = 4) {
    if (!fullname || !line || !this.o.root) return null;
    const abs = path.resolve(fullname);
    const rel = path.relative(path.resolve(this.o.root), abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    try {
      const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
      const from = Math.max(1, line - span), to = Math.min(lines.length, line + span);
      return { file: rel.split(path.sep).join('/'), line, text: lines.slice(from - 1, to).map((t, i) => `${from + i === line ? '→' : ' '}${String(from + i).padStart(5)}  ${t}`).join('\n') };
    } catch { return null; }
  }

  /**
   * 崩溃分析：暂停 → 判断是否停在异常处理函数里 → 读故障状态寄存器（CFSR / HFSR / MMFAR / BFAR）→
   * 用 GDB 跨异常帧的调用栈找出出错时正在执行的函数和源码行，并读出压栈的 PC / LR。
   */
  async fault() {
    if (this.state === 'running') { await this.cmd('-exec-interrupt'); await this.waitStop(5000); }
    const xpsr = await this.reg('xpsr');
    const ipsr = xpsr == null ? null : (xpsr & 0x1ff);
    const pc = await this.reg('pc');
    const lr = await this.reg('lr');
    const out = { halted_at: this.lastStop ? this.lastStop.frame : null, ipsr, exception: ipsr ? (FAULT_NAMES[ipsr] || (ipsr >= 16 ? `外设中断 IRQ${ipsr - 16}` : `异常 ${ipsr}`)) : null };
    const inFault = ipsr != null && ipsr >= 2 && ipsr <= 6;
    if (!inFault) {
      out.in_fault = false;
      out.summary = ipsr ? `程序没有停在故障处理函数里（当前在 ${out.exception}）。` : '程序没有发生崩溃：当前在普通代码里执行（线程模式）。';
      const bt = await this.backtrace(8).catch(() => []);
      out.backtrace = bt;
      const top = bt[0];
      if (top) out.code = this.codeAround(top.fullname, top.line);
      return out;
    }
    out.in_fault = true;
    // 故障状态寄存器（Cortex-M3 / M4 / M7 / M33 有；M0 / M0+ 没有，读到的是 0 或读不到）
    const cfsr = await this.word(0xE000ED28).catch(() => null);
    const hfsr = await this.word(0xE000ED2C).catch(() => null);
    const mmfar = await this.word(0xE000ED34).catch(() => null);
    const bfar = await this.word(0xE000ED38).catch(() => null);
    const h8 = (n) => (n == null ? null : '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0'));
    out.registers = { CFSR: h8(cfsr), HFSR: h8(hfsr), MMFAR: h8(mmfar), BFAR: h8(bfar), PC: h8(pc), LR: h8(lr), xPSR: h8(xpsr) };
    out.causes = (cfsr != null || hfsr != null) ? require('./regs').decodeFault(cfsr || 0, hfsr || 0, mmfar || 0, bfar || 0) : [];
    if (cfsr == null && hfsr == null) out.causes.push('这颗芯片（Cortex-M0 / M0+）没有故障状态寄存器，只能根据出错位置判断');
    // 压栈的现场：EXC_RETURN（LR 高位全 1）时可以直接算；处理函数改过 LR / SP 时以 GDB 的调用栈为准
    if (lr != null && (lr >>> 0) >= 0xFFFFFFE0) {
      const useP = (lr & 4) !== 0;
      const sp = await this.reg(useP ? 'psp' : 'msp') ?? await this.reg('sp');
      if (sp != null) {
        const w = async (o) => this.word(sp + o).catch(() => null);
        const stacked = { R0: await w(0), R12: await w(16), LR: await w(20), PC: await w(24), xPSR: await w(28) };
        out.stacked = Object.fromEntries(Object.entries(stacked).map(([k, v]) => [k, h8(v)]));
        out.stack_used = useP ? 'PSP（任务栈）' : 'MSP（主栈）';
        if (stacked.PC != null) out.stacked_pc_line = await this.lineOf(stacked.PC);
        if (stacked.LR != null) out.caller_line = await this.lineOf((stacked.LR & ~1) >>> 0);
      }
    }
    const bt = await this.backtrace(12).catch(() => []);
    out.backtrace = bt;
    // 第一个不是故障处理函数、也不是 GDB 的"异常帧"标记的栈帧 = 出错时正在执行的代码
    const sigIdx = bt.findIndex((f) => /<signal handler called>/.test(f.func));
    const culprit = sigIdx >= 0 ? bt[sigIdx + 1] : bt.find((f, i) => i > 0 && !/Handler$/.test(f.func));
    if (culprit) {
      out.fault_location = { func: culprit.func, file: culprit.file, line: culprit.line, addr: culprit.addr };
      out.code = this.codeAround(culprit.fullname, culprit.line);
    } else if (out.stacked_pc_line) {
      const L = out.stacked_pc_line;
      out.fault_location = { func: L.func, file: L.file, line: L.line, addr: out.stacked && out.stacked.PC };
      out.code = this.codeAround(L.fullname, L.line);
      if (out.caller_line && out.caller_line.line) out.called_from = { func: out.caller_line.func, file: out.caller_line.file, line: out.caller_line.line };
    }
    out.summary = `程序进入了 ${out.exception}${out.fault_location ? `，出错位置在 ${out.fault_location.func ? out.fault_location.func + '()，' : ''}${out.fault_location.file || '?'} 第 ${out.fault_location.line || '?'} 行` : '，没能定位到源码行（可能没有调试信息或栈已损坏）'}${out.called_from ? `（由 ${out.called_from.func || '?'}() 在 ${out.called_from.file} 第 ${out.called_from.line} 行调用）` : ''}。${out.causes.length ? '原因：' + out.causes.join('；') : ''}`;
    return out;
  }

  view() {
    const s = this.lastStop;
    return {
      state: this.state,
      server: this.o.server.kind,
      probe: this.o.server.probe || '',
      mcu: this.o.mcu || '',
      elf: this.o.elf ? path.basename(this.o.elf) : '',
      started_at: this.startedAt,
      stop: s ? { reason: s.reason, signal: s.signal || '', bkptno: s.bkptno || '', func: s.frame.func, file: s.frame.file, line: s.frame.line, addr: s.frame.addr } : null,
      code: s && this.state === 'halted' ? this.codeAround(s.frame.fullname, s.frame.line) : null,
      breakpoints: [...this.breakpoints.values()],
      ended_reason: this.state === 'ended' ? this.endReason : undefined,
    };
  }
}

module.exports = { DebugSession, parseLine, parseResults, parseCString, openocdServerArgs, jlinkServerArgs, jlinkDevice, interpretServer, freePort };
