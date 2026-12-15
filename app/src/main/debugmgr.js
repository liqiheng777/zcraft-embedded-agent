'use strict';
/**
 * 调试管理（1.13.0）：在线调试会话和 RTT 日志的统一入口。
 * 调试器同一时间只能被一个程序占用，所以全局只有一个调试会话 / 一个 RTT 服务器；AI 工具和界面共用。
 *
 * 选择调试服务器：
 *   项目调试器是 J-Link 且装了 SEGGER J-Link 软件 → JLinkGDBServerCL（RTT 走它的 RTT Telnet 端口）
 *   其他情况 → ZCraft 内置 OpenOCD（ST-Link / DAP-Link；J-Link 需要 WinUSB 驱动）
 *   ZCRAFT_DEBUG_REMOTE=host:port（只用于开发测试）→ 直接连已有的 GDB 服务器（例如 QEMU）
 */
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { DebugSession, openocdServerArgs, jlinkServerArgs, freePort } = require('./debugsession');
const R = require('./rtt');

class DebugManager extends EventEmitter {
  /**
   * chipPacks：ChipPacks（取 GDB 路径、芯片包目录）；locator：async () => ({ openocd, gcc })；serial：SerialManager；
   * send：(channel, payload) => 发给界面；findJLink：() => J-Link 安装信息
   */
  constructor({ chipPacks, locator, serial, send = () => {}, findJLink = () => require('./jlink').findJLink(), env = process.env }) {
    super();
    this.chipPacks = chipPacks;
    this.locator = locator;
    this.serial = serial;
    this.sendUi = send;
    this.findJLink = findJLink;
    this.env = env;
    this.session = null;     // DebugSession
    this.info = null;        // { projectId, projectName, chatId, startedAt, server, probe }
    this.rttServer = null;   // 只做 RTT 时启动的调试服务器（ChildProcess）
    this.rtt = null;         // { port, tclPort, server, active, message }
  }

  /** 芯片信息（OpenOCD 目标配置、RAM 大小） */
  chipOf(mcu) {
    const gb = require('./gccbuild');
    const A = require('./armchips');
    const c = gb.chipInfo(mcu);
    if (c) return { ...c, openocdTarget: 'target/stm32f1x.cfg', ramStart: 0x20000000, ramSize: (c.ramKB || 20) * 1024 };
    const fam = A.familyOf(mcu);
    if (!fam) return null;
    const F = A.FAMILIES[fam.id];
    const packDir = this.chipPacks ? this.chipPacks.armPackDir(F.pack) : '';
    let ci = null;
    try { ci = A.chipInfo(mcu, packDir); } catch { ci = null; }
    const info = ci || { name: mcu, openocdTarget: F.openocd, anyIdcode: F.vendor === 'gd', ramKB: 16 };
    return { ...info, ramStart: 0x20000000, ramSize: (info.ramKB || 16) * 1024 };
  }

  status() {
    return {
      debug: this.session && this.session.state !== 'ended' ? { ...this.session.view(), project: this.info && this.info.projectName, chatId: this.info && this.info.chatId } : null,
      rtt: this.rtt ? { ...this.rtt } : null,
    };
  }

  push() { this.sendUi('debug:status', this.status()); this.emit('status', this.status()); }

  /** 组装调试服务器（不启动） */
  async serverFor(project, { rttPort = 0, gdb = true } = {}) {
    const remote = this.env.ZCRAFT_DEBUG_REMOTE;
    if (remote && gdb) {
      const [host, port] = remote.split(':');
      return { kind: 'remote', host, port: Number(port), probe: 'remote' };
    }
    const chip = this.chipOf(project.mcu);
    if (!chip) { const e = new Error(`在线调试支持 STM32F0 / F1 / F4 / G0 和 GD32F10x / F30x / F4xx，当前芯片是 ${project.mcu || '（未填写）'}。`); e.reason = 'unsupported'; throw e; }
    const probe = project.debugProbe || 'stlink';
    const jl = probe === 'jlink' ? this.findJLink() : null;
    const gdbPort = await freePort();
    if (jl) {
      return { kind: 'jlink', probe, path: jl.gdbserver, port: gdbPort, rttPort: rttPort || await freePort(), args: null, mcu: project.mcu, readyText: /Waiting for GDB connection|Listening on TCP\/IP port/i, jlink: jl };
    }
    const loc = this.locator ? await this.locator().catch(() => ({})) : {};
    if (!loc.openocd) { const e = new Error('没有找到 OpenOCD（ZCraft 内置的烧录 / 调试工具）。在「开发环境中心 → 内置编译与烧录环境」点"检查并修复"。'); e.reason = 'missing_openocd'; throw e; }
    const tclPort = await freePort();
    return { kind: 'openocd', probe, path: loc.openocd, port: gdbPort, tclPort, readyPort: tclPort, chip, anyIdcode: !!(chip.anyIdcode || project.flashCompat), rttPort: rttPort || await freePort(), loc };
  }

  /** RTT 控制块位置：ELF 里有 _SEGGER_RTT 时只搜它附近；否则搜整个 RAM */
  async rttRange(project, chip, elf) {
    const loc = this.locator ? await this.locator().catch(() => ({})) : {};
    const nm = loc.gcc ? path.join(path.dirname(loc.gcc), path.basename(loc.gcc).replace(/gcc(\.exe)?$/i, 'nm$1')) : '';
    const sym = elf && fs.existsSync(elf) && nm && fs.existsSync(nm) ? await R.rttSymbol(nm, elf) : null;
    if (sym) return { address: sym, size: 64, symbol: true };
    return { address: chip ? chip.ramStart : 0x20000000, size: chip ? chip.ramSize : 0x5000, symbol: false };
  }

  /* ---------------- 在线调试 ---------------- */
  async start({ project, chatId = '', mode = 'reset', elf = '' }) {
    if (!project || !project.path) throw new Error('在线调试需要在项目里进行');
    if (this.session && this.session.state !== 'ended') {
      if (this.info && this.info.projectId === project.id) return { ...this.session.view(), reused: true };
      throw new Error(`调试器正在被「${this.info ? this.info.projectName : '另一个项目'}」的调试会话使用，先结束那个调试会话`);
    }
    await this.stopRtt();
    const gdb = this.chipPacks ? await this.chipPacks.gdbPath() : '';
    if (!gdb) { const e = new Error('在线调试需要先安装"调试工具包"（GDB，约 4 MB）。'); e.reason = 'need_pack'; e.pack = 'debug'; throw e; }
    const elfAbs = path.resolve(project.path, elf || 'build/zcraft-gcc/firmware.elf');
    const rel = path.relative(path.resolve(project.path), elfAbs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('只能调试项目文件夹里的程序');
    if (!fs.existsSync(elfAbs)) { const e = new Error(`没有找到 ${rel.split(path.sep).join('/')}：在线调试需要 GCC 编译出的 .elf（带调试信息）。请先用 gcc_build 编译（建议 optimize=Og，变量不会被优化掉）。`); e.reason = 'no_elf'; throw e; }
    const srv = await this.serverFor(project);
    const chip = srv.chip || null;
    if (srv.kind === 'openocd') {
      const rr = await this.rttRange(project, chip, elfAbs);
      srv.args = openocdServerArgs({ chip, probe: srv.probe, anyIdcode: srv.anyIdcode, gdbPort: srv.port, tclPort: srv.tclPort, rtt: { ...rr, port: srv.rttPort } });
      srv.rttRange = rr;
    } else if (srv.kind === 'jlink') {
      srv.args = jlinkServerArgs({ mcu: project.mcu, gdbPort: srv.port, rttPort: srv.rttPort, halt: true });
    }
    const s = new DebugSession({ gdb, elf: elfAbs, root: project.path, mcu: project.mcu, server: srv });
    s.on('state', () => this.push());
    s.on('ended', () => { if (this.rtt && this.rtt.via === 'debug') this.closeRttSocket('调试会话已结束'); this.push(); });
    this.session = s;
    this.info = { projectId: project.id, projectName: project.name, chatId, startedAt: Date.now(), server: srv.kind, probe: srv.probe };
    this.srv = srv;
    try {
      const v = await s.start({ mode });
      let note = '';
      try {
        const bi = JSON.parse(fs.readFileSync(path.join(path.dirname(elfAbs), 'build-info.json'), 'utf8'));
        if (bi.opt && !/^O[0g]$/i.test(bi.opt)) note = `这个固件用 -${bi.opt} 编译，部分变量会显示 <optimized out>、单步时行号会跳：需要细看变量时先用 gcc_build（optimize: "Og"）重新编译并下载，再开始调试。`;
      } catch { /* 没有构建记录 */ }
      this.push();
      return { ...v, note, server_desc: srv.kind === 'jlink' ? `J-Link（SEGGER ${srv.jlink.version || ''}）` : srv.kind === 'openocd' ? `OpenOCD + ${{ stlink: 'ST-Link', 'cmsis-dap': 'DAP-Link', jlink: 'J-Link' }[srv.probe] || srv.probe}` : '已有的 GDB 服务器' };
    } catch (e) {
      this.session = null;
      this.info = null;
      this.push();
      throw e;
    }
  }

  current(projectId) {
    const s = this.session;
    if (!s || s.state === 'ended') { const e = new Error('没有正在进行的调试会话：先调用 debug_start'); e.reason = 'no_session'; throw e; }
    if (projectId && this.info && this.info.projectId !== projectId) throw new Error(`调试会话属于项目「${this.info.projectName}」`);
    return s;
  }

  async stop(reason = '') {
    const s = this.session;
    if (s && s.state !== 'ended') await s.stop().catch(() => {});
    this.session = null;
    this.info = null;
    if (this.rtt && this.rtt.via === 'debug') this.closeRttSocket(reason || '调试会话已结束');
    this.push();
    return { ok: true, message: reason || '调试已结束，程序继续运行' };
  }

  /* ---------------- RTT ---------------- */
  closeRttSocket(why) {
    if (this.serial && this.serial.info && this.serial.info.kind === 'rtt') this.serial.close().catch(() => {});
    if (this.rtt) this.rtt = { ...this.rtt, active: false, message: why || 'RTT 已断开' };
    if (this.rtt && !this.rtt.active) this.rtt = null;
  }

  /**
   * 开始读取 RTT：调试会话进行中时复用它的调试服务器；否则单独启动一个（不接 GDB、不暂停芯片）。
   * 成功后数据进入串口助手。
   */
  async startRtt({ project }) {
    if (!project || !project.path) throw new Error('RTT 需要在项目里使用');
    if (this.rtt && this.rtt.active) return { ok: true, already: true, ...this.rtt };
    let via = 'rtt';
    let srv = null;
    if (this.session && this.session.state !== 'ended') {
      if (this.info.projectId !== project.id) throw new Error(`调试器正在被「${this.info.projectName}」的调试会话使用`);
      srv = this.srv;
      via = 'debug';
      if (srv.kind === 'remote') throw new Error('当前调试服务器不支持 RTT');
      if (this.session.state === 'halted') { const e = new Error('程序现在是暂停状态：RTT 要在程序运行时读取。先继续运行（debug_control continue），再开始 RTT。'); e.reason = 'halted'; throw e; }
    } else {
      srv = await this.serverFor(project, { gdb: false });
      if (srv.kind === 'openocd') {
        const elf = path.join(project.path, 'build', 'zcraft-gcc', 'firmware.elf');
        const rr = await this.rttRange(project, srv.chip, elf);
        srv.args = openocdServerArgs({ chip: srv.chip, probe: srv.probe, anyIdcode: srv.anyIdcode, gdbPort: 'disabled', tclPort: srv.tclPort, rtt: { ...rr, port: srv.rttPort } });
      } else {
        srv.args = jlinkServerArgs({ mcu: project.mcu, gdbPort: srv.port, rttPort: srv.rttPort, halt: false });
      }
      await this.spawnRttServer(srv);
    }
    if (srv.kind === 'openocd') {
      const st = await R.startOpenocdRtt(srv.tclPort, { tries: Number(this.env.ZCRAFT_RTT_TRIES) || 20 });
      if (!st.ok) { if (via === 'rtt') this.killRttServer(); const e = new Error(st.message); e.reason = 'no_control_block'; throw e; }
    }
    try {
      await this.serial.openRtt({ port: srv.rttPort, server: srv.kind, filter: srv.kind === 'jlink' ? R.makeJlinkBannerFilter() : null, onClose: () => { if (this.rtt && this.rtt.port === srv.rttPort) { this.rtt = null; this.push(); } } });
    } catch (e) {
      if (via === 'rtt') this.killRttServer();
      throw new Error('连接 RTT 数据端口失败：' + e.message);
    }
    this.rtt = { active: true, via, server: srv.kind, probe: srv.probe, port: srv.rttPort, projectId: project.id, projectName: project.name, since: Date.now() };
    this.push();
    return { ok: true, ...this.rtt };
  }

  spawnRttServer(srv) {
    const { spawn } = require('child_process');
    return new Promise((resolve, reject) => {
      const p = spawn(srv.path, srv.args, { windowsHide: true });
      let log = '';
      const on = (d) => { log = (log + d.toString()).slice(-8000); };
      p.stdout.on('data', on); p.stderr.on('data', on);
      let exited = false;
      p.on('exit', () => { exited = true; if (this.rttServer === p) { this.rttServer = null; this.closeRttSocket('RTT 服务器退出了'); this.push(); } });
      p.on('error', (e) => { log += e.message; });
      this.rttServer = p;
      const end = Date.now() + 15000;
      const net = require('net');
      const tick = () => {
        if (exited) { const why = require('./debugsession').interpretServer(log, srv.kind === 'jlink' ? 'jlink' : 'openocd'); return reject(Object.assign(new Error(why ? why.message : '调试服务器没有启动成功'), { detail: log.slice(-1500) })); }
        if (srv.readyText && srv.readyText.test(log)) return resolve();
        if (srv.readyPort) {
          const c = net.connect(srv.readyPort, '127.0.0.1');
          c.once('connect', () => { c.destroy(); resolve(); });
          c.once('error', () => { c.destroy(); if (Date.now() > end) { this.killRttServer(); reject(new Error('调试服务器没有启动成功')); } else setTimeout(tick, 200); });
          return;
        }
        if (Date.now() > end) { this.killRttServer(); return reject(new Error('调试服务器没有启动成功')); }
        setTimeout(tick, 200);
      };
      tick();
    });
  }

  killRttServer() {
    const p = this.rttServer;
    this.rttServer = null;
    if (p && p.exitCode == null) { try { p.kill(); } catch { /* ignore */ } }
  }

  async stopRtt() {
    if (this.serial && this.serial.info && this.serial.info.kind === 'rtt') await this.serial.close().catch(() => {});
    this.killRttServer();
    this.rtt = null;
    this.push();
    return { ok: true };
  }

  /** 烧录前：结束调试会话和 RTT（调试器要交给烧录工具） */
  async releaseForFlash() {
    const had = !!(this.session && this.session.state !== 'ended') || !!this.rttServer;
    if (this.session && this.session.state !== 'ended') await this.stop('为了下载程序，调试会话已结束');
    if (this.rttServer) await this.stopRtt();
    return had;
  }
}

module.exports = { DebugManager };
