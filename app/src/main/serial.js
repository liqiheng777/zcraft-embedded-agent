'use strict';
const net = require('net');
const { SerialWatch } = require('./serialwatch');
/**
 * 串口助手后端：枚举串口（含 USB 芯片识别）、打开/关闭、收发、日志缓存、波形数据缓存
 */
const { SerialPort } = require('serialport');

/** 常见 USB 串口 / 调试器 / 开发板的 VID:PID，用于"芯片识别" */
const USB_IDS = {
  '1A86:7523': { name: 'CH340 USB 转串口', hint: '常见于 Arduino Nano、ESP8266/ESP32 开发板、USB-TTL 模块' },
  '1A86:7522': { name: 'CH340K USB 转串口', hint: 'USB-TTL 模块 / 开发板' },
  '1A86:55D4': { name: 'CH9102 / CH343 USB 转串口', hint: '常见于新款 ESP32 开发板' },
  '1A86:55D3': { name: 'CH343 USB 转串口', hint: 'USB-TTL 模块 / 开发板' },
  '1A86:8010': { name: 'WCH-Link 调试器', hint: 'CH32V 系列下载调试器（MounRiver Studio）' },
  '10C4:EA60': { name: 'CP210x USB 转串口', hint: '常见于 ESP32 DevKit、NodeMCU' },
  '0403:6001': { name: 'FT232R USB 转串口', hint: 'USB-TTL 模块' },
  '0403:6010': { name: 'FT2232 双通道', hint: '常用于 JTAG 调试器 / 双串口' },
  '0403:6014': { name: 'FT232H', hint: 'USB 转串口 / JTAG' },
  '067B:2303': { name: 'PL2303 USB 转串口', hint: 'USB-TTL 模块（老款驱动在 Win10/11 上可能报错）' },
  '0483:374B': { name: 'ST-Link V2-1 虚拟串口', hint: 'STM32 Nucleo / Discovery 板载调试器' },
  '0483:374E': { name: 'ST-Link V3 虚拟串口', hint: 'STM32 Nucleo 板载调试器' },
  '0483:374F': { name: 'ST-Link V3 虚拟串口', hint: 'STM32 板载调试器' },
  '0483:3752': { name: 'ST-Link V2-1 虚拟串口', hint: 'STM32 板载调试器' },
  '0483:3753': { name: 'ST-Link V3 虚拟串口', hint: 'STM32 板载调试器' },
  '0483:5740': { name: 'STM32 USB 虚拟串口（CDC）', hint: 'STM32 程序里实现了 USB 虚拟串口' },
  '303A:1001': { name: 'ESP32-S3 / C3 原生 USB', hint: 'ESP32-S3 / ESP32-C3 内置 USB 串口 / JTAG' },
  '303A:0002': { name: 'ESP32-S2 原生 USB', hint: 'ESP32-S2' },
  '2E8A:0005': { name: '树莓派 Pico（MicroPython）', hint: 'RP2040' },
  '2E8A:000A': { name: '树莓派 Pico（Pico SDK USB 串口）', hint: 'RP2040' },
  '2341:0043': { name: 'Arduino Uno R3', hint: 'ATmega328P' },
  '2341:0001': { name: 'Arduino Uno', hint: 'ATmega328P' },
  '2341:0042': { name: 'Arduino Mega 2560 R3', hint: 'ATmega2560' },
  '2341:0010': { name: 'Arduino Mega 2560', hint: 'ATmega2560' },
  '0D28:0204': { name: 'DAPLink / CMSIS-DAP 虚拟串口', hint: '可在 Keil 中选 CMSIS-DAP 下载' },
};

function identify(vid, pid) {
  if (!vid) return null;
  const key = `${String(vid).toUpperCase().padStart(4, '0')}:${String(pid || '').toUpperCase().padStart(4, '0')}`;
  if (USB_IDS[key]) return USB_IDS[key];
  if (String(vid).toUpperCase() === '1366') return { name: 'SEGGER J-Link 虚拟串口', hint: 'J-Link 调试器' };
  return null;
}

class SerialManager {
  constructor(send) {
    this.send = send;            // (channel, payload) => 发给渲染进程
    this.port = null;
    this.info = null;
    this.lines = [];             // 最近的接收文本行（带时间戳），给 AI 分析用
    this.partial = '';
    this.samples = [];           // 波形数据：[{t, values:[...]}]
    this.rx = 0;
    this.tx = 0;
  }

  async list() {
    const ports = await SerialPort.list();
    return ports.map((p) => {
      const id = identify(p.vendorId, p.productId);
      return {
        path: p.path,
        manufacturer: p.manufacturer || '',
        vid: p.vendorId || '',
        pid: p.productId || '',
        serial: p.serialNumber || '',
        friendly: p.friendlyName || '',
        chip: id ? id.name : '',
        hint: id ? id.hint : '',
      };
    });
  }

  status() {
    return { open: !!(this.port && this.port.isOpen), info: this.info, rx: this.rx, tx: this.tx };
  }

  async open(opts) {
    await this.close();
    const o = {
      path: opts.path,
      baudRate: Number(opts.baud) || 115200,
      dataBits: Number(opts.dataBits) || 8,
      stopBits: Number(opts.stopBits) || 1,
      parity: opts.parity || 'none',
      rtscts: !!opts.rtscts,
      autoOpen: false,
    };
    const port = new SerialPort(o);
    await new Promise((resolve, reject) => port.open((err) => (err ? reject(err) : resolve())));
    // 很多开发板（Arduino、ESP32）会因 DTR/RTS 复位，默认保持不复位
    try { await new Promise((r) => port.set({ dtr: !!opts.dtr, rts: !!opts.rts }, () => r())); } catch { /* ignore */ }
    this.port = port;
    this.info = { path: o.path, baud: o.baudRate, dataBits: o.dataBits, stopBits: o.stopBits, parity: o.parity };
    this.rx = 0;
    this.tx = 0;
    this.watch = this.watch || new SerialWatch();
    this.watch.reset({ baud: o.baudRate, path: o.path });
    clearInterval(this.watchTimer);
    this.watchTimer = setInterval(() => this.pushAnomalies(this.watch.tick(Date.now(), !!(this.port && this.port.isOpen))), 1000);
    port.on('data', (buf) => this.onData(buf));
    port.on('close', () => {
      this.port = null;
      this.send('serial:status', this.status());
    });
    port.on('error', (e) => this.send('serial:error', String(e.message || e)));
    this.send('serial:status', this.status());
    return this.status();
  }

  /**
   * 1.13.0：把 RTT（通过调试器读取的单片机输出）接进串口助手。之后的显示、筛选、波形、serial_log / serial_test 都和串口一样。
   * 写入的数据进入 RTT 下行通道（单片机用 zc_rtt_getc 读取）。filter：处理收到的数据（例如去掉 J-Link 的提示信息）。
   */
  async openRtt({ host = '127.0.0.1', port, label = 'RTT（调试器）', server = '', filter = null, onClose = null }) {
    await this.close();
    const sock = net.connect(port, host);
    await new Promise((resolve, reject) => { sock.once('connect', resolve); sock.once('error', reject); });
    const adapter = {
      isOpen: true, kind: 'rtt',
      write: (buf, cb) => sock.write(buf, cb),
      drain: (cb) => cb(),
      close: (cb) => { adapter.isOpen = false; sock.destroy(); if (cb) cb(); },
    };
    sock.on('data', (b) => { const d = filter ? filter(b) : b; if (d && d.length) this.onData(d); });
    sock.on('error', (e) => this.send('serial:error', 'RTT：' + String(e.message || e)));
    sock.on('close', () => {
      adapter.isOpen = false;
      if (this.port === adapter) { this.port = null; this.send('serial:status', this.status()); }
      if (onClose) onClose();
    });
    this.port = adapter;
    this.info = { path: 'RTT', label, kind: 'rtt', server, baud: 0, dataBits: 8, stopBits: 1, parity: 'none' };
    this.rx = 0;
    this.tx = 0;
    this.watch = this.watch || new SerialWatch();
    this.watch.reset({ baud: 0, path: 'RTT' });
    clearInterval(this.watchTimer);
    this.watchTimer = setInterval(() => this.pushAnomalies(this.watch.tick(Date.now(), !!(this.port && this.port.isOpen))), 1000);
    this.send('serial:status', this.status());
    return this.status();
  }

  pushAnomalies(list) {
    for (const a of list || []) this.send('serial:anomaly', a);
  }

  anomalies() {
    return this.watch ? this.watch.list.slice() : [];
  }

  async close() {
    clearInterval(this.watchTimer);
    if (this.port) {
      const p = this.port;
      this.port = null;
      if (p.isOpen) await new Promise((r) => p.close(() => r()));
    }
    this.send('serial:status', this.status());
  }

  onData(buf) {
    this.rx += buf.length;
    this.send('serial:data', { data: Array.from(buf), t: Date.now() });
    if (this.watch) this.pushAnomalies(this.watch.feedBytes(buf, Date.now()));
    // 文本行缓存与数值解析
    this.partial += buf.toString('latin1');
    const parts = this.partial.split(/\r?\n/);
    this.partial = parts.pop();
    if (this.partial.length > 4096) {
      parts.push(this.partial);
      this.partial = '';
    }
    const now = Date.now();
    for (const raw of parts) {
      const line = Buffer.from(raw, 'latin1').toString('utf8');
      this.lines.push({ t: now, line });
      if (this.watch) this.pushAnomalies(this.watch.feedLine(line, now));
      const nums = line.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g);
      if (nums && nums.length <= 8) {
        this.samples.push({ t: now, values: nums.map(Number) });
      }
    }
    if (this.lines.length > 3000) this.lines.splice(0, this.lines.length - 3000);
    if (this.samples.length > 20000) this.samples.splice(0, this.samples.length - 20000);
  }

  async write(data, hex) {
    if (!this.port || !this.port.isOpen) throw new Error('串口未打开');
    let buf;
    if (hex) {
      const clean = String(data).replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, '');
      if (clean.length % 2) throw new Error('HEX 数据长度必须为偶数');
      buf = Buffer.from(clean, 'hex');
    } else {
      buf = Buffer.from(String(data), 'utf8');
    }
    await new Promise((resolve, reject) => this.port.write(buf, (err) => (err ? reject(err) : resolve())));
    await new Promise((r) => this.port.drain(() => r()));
    this.tx += buf.length;
    this.send('serial:tx', { data: Array.from(buf), t: Date.now() });
    return buf.length;
  }

  /** 在接收记录里插一条 ZCraft 标记（不发送到设备），例如"程序已下载"，便于区分新旧程序的输出 */
  mark(text) {
    const t = Date.now();
    this.lastMarkAt = t;
    this.lines.push({ t, line: text, marker: true });
    this.send('serial:mark', { text, t });
    return t;
  }

  recentLog(n = 200, { afterMark = false } = {}) {
    const src = afterMark && this.lastMarkAt ? this.lines.filter((l) => l.t >= this.lastMarkAt) : this.lines;
    let take = src.slice(-Math.min(Math.max(1, n), 3000));
    // 只看下载之后的输出时，始终把"程序已下载"标记放在第一行，并说明省略了多少行
    if (afterMark && this.lastMarkAt && src.length && src[0].marker && take[0] !== src[0]) {
      take = [src[0], { t: take[0].t, line: `（下载后共收到 ${src.length - 1} 行，以下是最后 ${take.length} 行）`, marker: true }, ...take];
    }
    return take.map((l) => {
      const d = new Date(l.t);
      const ts = d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
      return `[${ts}] ${l.line}`;
    }).join('\n');
  }

  /** 波形分析：对最近的数值做统计（最小/最大/均值/峰峰值/估算频率） */
  waveStats(seconds = 10) {
    const since = Date.now() - seconds * 1000;
    const s = this.samples.filter((x) => x.t >= since);
    if (s.length < 3) return { count: s.length, channels: [] };
    const nch = Math.max(...s.map((x) => x.values.length));
    const channels = [];
    for (let c = 0; c < nch; c++) {
      const pts = s.filter((x) => x.values.length > c).map((x) => ({ t: x.t, v: x.values[c] }));
      if (pts.length < 3) continue;
      const vs = pts.map((p) => p.v);
      const min = Math.min(...vs);
      const max = Math.max(...vs);
      const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
      const std = Math.sqrt(vs.reduce((a, b) => a + (b - mean) ** 2, 0) / vs.length);
      // 过均值的上升沿次数估算周期
      let rises = 0;
      for (let i = 1; i < vs.length; i++) if (vs[i - 1] < mean && vs[i] >= mean) rises++;
      const dur = (pts[pts.length - 1].t - pts[0].t) / 1000;
      channels.push({
        channel: c + 1, samples: pts.length, min, max, mean: +mean.toFixed(4), std: +std.toFixed(4),
        p2p: +(max - min).toFixed(4), est_freq_hz: dur > 0 ? +(rises / dur).toFixed(3) : null,
        sample_rate_hz: dur > 0 ? +(pts.length / dur).toFixed(1) : null,
      });
    }
    return { count: s.length, seconds, channels };
  }

  /** 自动测试：可选发送指令，然后在超时时间内等待匹配的回复 */
  async test({ send, hex, lineEnding, expect, timeoutMs }) {
    const start = Date.now();
    if (send) await this.write(hex ? send : send + (lineEnding || ''), !!hex);
    let re;
    try { re = new RegExp(expect, 'i'); } catch { re = null; }
    const match = (l) => (re ? re.test(l) : l.toLowerCase().includes(String(expect).toLowerCase()));
    const deadline = start + Math.min(Math.max(timeoutMs || 3000, 100), 60000);
    for (;;) {
      const got = this.lines.filter((l) => l.t >= start && !l.marker);
      const hit = got.find((l) => match(l.line));
      if (hit) return { pass: true, matched: hit.line, after_ms: hit.t - start, received: got.slice(-30).map((l) => l.line) };
      if (Date.now() > deadline) return { pass: false, reason: '超时未收到预期内容', received: got.slice(-30).map((l) => l.line) };
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  clear() {
    this.lines = [];
    this.samples = [];
    this.partial = '';
  }
}

module.exports = { SerialManager, identify };
