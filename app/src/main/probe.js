'use strict';
/**
 * 调试器适配（总指令 6.2）：pyOCD 优先，OpenOCD 备选。
 * 只做"附加（attach）+ 读内存"：不复位、不暂停、不写入芯片。
 * ZCraft 不内置调试器驱动和这两个工具；没安装时如实提示。
 */
const { execFile } = require('child_process');
const regs = require('./regs');

function run(cmd, args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (err.code ?? 1) : 0, out: String(stdout || ''), err: String(stderr || (err && err.message) || ''), killed: !!(err && err.killed) });
    });
  });
}

async function which(name) {
  const r = process.platform === 'win32' ? await run('where', [name], 5000) : await run('which', [name], 5000);
  return r.ok && r.out.trim() ? r.out.trim().split(/\r?\n/)[0] : '';
}

/** 解析 pyOCD commander 的 read32 输出："08000000:  20005000 080001ed ..." */
function parseHexDump(text) {
  const out = new Map();
  for (const m of text.matchAll(/^[ \t]*(?:0x)?([0-9a-fA-F]{8}):?[ \t]+((?:[0-9a-fA-F]{8}(?:[ \t]+|$))+)/gm)) {
    const base = parseInt(m[1], 16);
    m[2].trim().split(/\s+/).forEach((w, i) => out.set(base + i * 4, parseInt(w, 16) >>> 0));
  }
  return out;
}

class Probe {
  constructor({ runner } = {}) {
    this.run = runner || run;
    this.tool = null;
  }

  async detect() {
    // 优先使用开发环境中心检测到的路径（ZCraft 安装的 / 用户指定的 / 系统中的），不依赖系统 PATH
    const loc = Probe.locator ? await Probe.locator().catch(() => ({})) : {};
    const py = loc.pyocd || await which('pyocd');
    if (py) {
      const r = await this.run(py, ['json', '--probes'], 15000);
      let probes = [];
      try { probes = JSON.parse(r.out).boards || []; } catch { /* ignore */ }
      this.tool = { name: 'pyocd', path: py };
      return { tool: 'pyOCD', path: py, probes: probes.map((b) => ({ id: b.unique_id, name: b.product_name || b.board_name || '调试器', vendor: b.vendor_name || '' })) };
    }
    const oc = loc.openocd || await which('openocd');
    if (oc) {
      this.tool = { name: 'openocd', path: oc };
      return { tool: 'OpenOCD', path: oc, probes: null, note: 'OpenOCD 无法列出调试器，读取时按 ST-Link 尝试连接' };
    }
    this.tool = null;
    return { tool: null, probes: [], missing_deps: ['pyocd|openocd'], note: '没有找到 pyOCD 或 OpenOCD。读取寄存器快照需要其中之一：可以在 ZCraft「设置 → 开发环境中心」按需安装，或指定你已安装的路径。' };
  }

  /** 读取一组地址块，返回 { name: [words] } */
  async readBlocks(blocks, { probeId, iface } = {}) {
    if (!this.tool) await this.detect();
    if (!this.tool) throw new Error('没有安装 pyOCD 或 OpenOCD');
    let r;
    if (this.tool.name === 'pyocd') {
      const args = ['commander', '-t', 'cortex_m', '-O', 'connect_mode=attach', '-O', 'resume_on_disconnect=true'];
      if (probeId) args.push('-u', probeId);
      for (const [, addr, n] of blocks) args.push('-c', `read32 0x${addr.toString(16)} ${n * 4}`);
      r = await this.run(this.tool.path, args, 30000);
    } else {
      // OpenOCD：接口按实际调试器选择（默认 ST-Link）；目标配置目前只有 STM32F1（与寄存器白名单一致）
      const ifaceCfg = { stlink: 'interface/stlink.cfg', cmsisdap: 'interface/cmsis-dap.cfg', jlink: 'interface/jlink.cfg' }[iface || 'stlink'] || 'interface/stlink.cfg';
      const args = ['-f', ifaceCfg, '-f', 'target/stm32f1x.cfg', '-c', 'reset_config none', '-c', 'init'];
      for (const [, addr, n] of blocks) args.push('-c', `mdw 0x${addr.toString(16)} ${n}`);
      args.push('-c', 'shutdown');
      r = await this.run(this.tool.path, args, 30000);
    }
    const text = r.out + '\n' + r.err;
    const dump = parseHexDump(text);
    if (!dump.size) {
      const hint = /No (connected )?(debug )?probe|no device found|open failed|LIBUSB_ERROR|unable to find|Error: open/i.test(text) ? '没有连接到调试器：检查 ST-Link 是否插好、驱动是否安装、是否被 Keil 调试占用（先退出 Keil 的调试模式）。'
        : /target not (halted|examined)|could not connect|Failed to connect|SWD|DAP/i.test(text) ? '调试器连上了，但连不上芯片：检查 SWDIO/SWCLK/GND 接线、芯片是否供电；如果程序把 PA13/PA14 改成了普通 IO，需要按住复位键再连接。'
          : '读取失败。';
      const e = new Error(hint);
      e.detail = text.slice(-1500);
      throw e;
    }
    const vals = {};
    for (const [name, addr, n] of blocks) {
      const words = [];
      for (let i = 0; i < n; i++) words.push(dump.has(addr + i * 4) ? dump.get(addr + i * 4) : null);
      if (words.every((w) => w !== null)) vals[name] = words;
    }
    return { vals, tool: this.tool.name, raw: text.slice(-4000) };
  }

  /** 完整快照：读取 → 解读 */
  async snapshot(project, expect = {}, opts = {}) {
    const t0 = Date.now();
    const { vals, tool, raw } = await this.readBlocks(regs.plan(project.mcu), opts);
    const r = regs.interpret(vals, project, expect);
    return { at: Date.now(), took_ms: Date.now() - t0, tool, mode: '附加读取（ZCraft 不发送复位 / 暂停 / 写入命令；是否完全不影响运行未经真机验证）', source: 'device_measured', mcu: project.mcu || '', ...r, registers: Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, v.map(regs.h8)])), raw };
  }
}

Probe.locator = null; // (async () => ({ pyocd, openocd }))，由主进程设置
module.exports = { Probe, parseHexDump };
