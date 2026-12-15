'use strict';
/**
 * 逻辑分析仪（1.15.0，改造计划第 6 条）：读取捕获文件、协议解码（UART / I2C / SPI / CAN）、和固件应发的内容对比。
 *
 * 数据来源：
 *  - 采集：电脑上装了 sigrok-cli（sigrok 官方命令行工具，支持常见的 24MHz 逻辑分析仪 fx2lafw 和 DSLogic）时，ZCraft 调用它采集，
 *    保存为 .sr 文件后由这里解码（见 logiccap.js）；
 *  - 导入：PulseView 保存的 .sr、DSView 保存的 .dsl、导出的 VCD、CSV（PulseView / DSView / Saleae Logic 2）。
 * 解码在 ZCraft 内部完成（不依赖 sigrok 的 Python 解码器），所有结果都基于实际采到的电平变化。
 *
 * 内部统一格式：{ samplerate, duration, channels: [{ name, init, edges: Float64Array（秒） }] }
 *   每个通道只保存初始电平和跳变时刻，和采样率无关；解码按时间取电平。
 */
const fs = require('fs');
const path = require('path');

/* ================================================================== */
/* 读取                                                                */
/* ================================================================== */

function parseRate(s) {
  const m = /^\s*([\d.]+)\s*([kKmMgG]?)\s*(?:Hz)?\s*$/.exec(String(s || ''));
  if (!m) return 0;
  return Number(m[1]) * ({ '': 1, k: 1e3, K: 1e3, m: 1e6, M: 1e6, g: 1e9, G: 1e9 }[m[2]]);
}

function ini(text) {
  const out = {};
  let sec = '';
  for (const raw of String(text).split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l.startsWith(';') || l.startsWith('#')) continue;
    const s = /^\[(.+)\]$/.exec(l);
    if (s) { sec = s[1]; out[sec] = out[sec] || {}; continue; }
    const i = l.indexOf('=');
    if (i > 0) (out[sec] = out[sec] || {})[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  }
  return out;
}

/** 按采样点存的数据（每个采样 unitsize 字节，第 n 位是第 n 个通道）→ 每个通道的跳变 */
function fromSamples(bytes, unitsize, nch, rate, names) {
  const n = Math.floor(bytes.length / unitsize);
  const chans = [];
  for (let c = 0; c < nch; c++) {
    const byte = c >> 3, bit = 1 << (c & 7);
    const edges = [];
    let prev = n ? (bytes[byte] & bit ? 1 : 0) : 0;
    const init = prev;
    for (let i = 1; i < n; i++) {
      const v = bytes[i * unitsize + byte] & bit ? 1 : 0;
      if (v !== prev) { edges.push(i / rate); prev = v; }
    }
    chans.push({ name: names[c] || 'D' + c, init, edges: Float64Array.from(edges) });
  }
  return { samplerate: rate, duration: n / rate, samples: n, channels: chans };
}

/** sigrok / PulseView 的 .sr（zip：metadata + logic-1-1、logic-1-2 …） */
function readSr(buf) {
  const AdmZip = require('adm-zip');
  const z = new AdmZip(buf);
  const meta = z.getEntry('metadata');
  if (!meta) throw new Error('不是 sigrok 的 .sr 文件（没有 metadata）');
  const m = ini(meta.getData().toString('utf8'));
  const dev = Object.keys(m).find((k) => /^device/.test(k));
  if (!dev) throw new Error('.sr 文件里没有设备信息');
  const d = m[dev];
  const rate = parseRate(d.samplerate);
  if (!rate) throw new Error('.sr 文件里没有采样率');
  const nch = Number(d['total probes'] || d['total channels'] || 0);
  const unitsize = Number(d.unitsize || Math.ceil(nch / 8) || 1);
  const names = [];
  for (let i = 1; i <= nch; i++) names.push(d['probe' + i] || 'D' + (i - 1));
  const base = d.capturefile || 'logic-1';
  const parts = z.getEntries().filter((e) => e.entryName === base || e.entryName.startsWith(base + '-'))
    .sort((a, b) => (Number(a.entryName.split('-').pop()) || 0) - (Number(b.entryName.split('-').pop()) || 0));
  if (!parts.length) throw new Error('.sr 文件里没有逻辑通道数据（只有模拟通道的捕获不支持）');
  const data = Buffer.concat(parts.map((e) => e.getData()));
  const cap = fromSamples(data, unitsize, nch, rate, names);
  // 只保留启用了的通道（metadata 里有名称的）
  cap.channels = cap.channels.filter((c, i) => d['probe' + (i + 1)]);
  return { format: 'sigrok .sr', ...cap };
}

/**
 * DSView 的 .dsl（zip：header + L-<通道>/<块号>，每个通道按位打包，低位在前）。
 * 依据 DSView 源码中的保存格式实现，未用 DSView 实际保存的文件验证。
 */
function readDsl(buf) {
  const AdmZip = require('adm-zip');
  const z = new AdmZip(buf);
  const he = z.getEntry('header');
  if (!he) throw new Error('不是 DSView 的 .dsl 文件（没有 header）');
  const h = ini(he.getData().toString('utf8')).header || {};
  const rate = parseRate(h.samplerate);
  const total = Number(h['total samples'] || 0);
  const nch = Number(h['total probes'] || 0);
  if (!rate || !total || !nch) throw new Error('.dsl 文件头不完整（采样率 / 采样数 / 通道数）');
  const chans = [];
  for (let c = 0; c < nch; c++) {
    const blocks = z.getEntries().filter((e) => e.entryName.startsWith(`L-${c}/`)).sort((a, b) => Number(a.entryName.split('/')[1]) - Number(b.entryName.split('/')[1]));
    if (!blocks.length) continue;
    const bits = Buffer.concat(blocks.map((e) => e.getData()));
    const edges = [];
    const n = Math.min(total, bits.length * 8);
    let prev = bits[0] & 1;
    const init = prev;
    for (let i = 1; i < n; i++) {
      const v = (bits[i >> 3] >> (i & 7)) & 1;
      if (v !== prev) { edges.push(i / rate); prev = v; }
    }
    chans.push({ name: h['probe' + c] || String(c), init, edges: Float64Array.from(edges) });
  }
  if (!chans.length) throw new Error('.dsl 文件里没有逻辑通道数据');
  return { format: 'DSView .dsl', samplerate: rate, duration: total / rate, samples: total, channels: chans };
}

/** VCD（PulseView / DSView / Saleae 都能导出） */
function readVcd(text) {
  const tsm = /\$timescale\s+(\d+)\s*(s|ms|us|ns|ps|fs)\s+\$end/.exec(text);
  const unit = tsm ? Number(tsm[1]) * { s: 1, ms: 1e-3, us: 1e-6, ns: 1e-9, ps: 1e-12, fs: 1e-15 }[tsm[2]] : 1e-9;
  const vars = [];
  const re = /\$var\s+\w+\s+1\s+(\S+)\s+(\S+)(?:\s+\[\d+\])?\s+\$end/g;
  let m;
  while ((m = re.exec(text))) vars.push({ id: m[1], name: m[2] });
  if (!vars.length) throw new Error('VCD 文件里没有 1 位的信号');
  const byId = Object.fromEntries(vars.map((v, i) => [v.id, i]));
  const state = vars.map(() => null), edges = vars.map(() => []);
  const body = text.slice(text.indexOf('$enddefinitions'));
  let t = 0, t0 = null, last = 0;
  for (const tok of body.split(/\s+/)) {
    if (!tok) continue;
    if (tok[0] === '#') { t = Number(tok.slice(1)) * unit; if (t0 === null) t0 = t; last = t; continue; }
    const v = tok[0];
    if (v !== '0' && v !== '1') continue;
    const i = byId[tok.slice(1)];
    if (i === undefined) continue;
    const b = v === '1' ? 1 : 0;
    if (state[i] === null) state[i] = { init: b, cur: b };
    else if (state[i].cur !== b) { edges[i].push(t - (t0 || 0)); state[i].cur = b; }
  }
  const chans = vars.map((v, i) => ({ name: v.name, init: state[i] ? state[i].init : 0, edges: Float64Array.from(edges[i]) }));
  const minGap = minEdgeGap(chans);
  return { format: 'VCD', samplerate: minGap ? Math.round(1 / unit) : 0, duration: last - (t0 || 0), channels: chans };
}

/**
 * CSV：
 *  - 第一列是时间（秒）、每行是一次跳变（Saleae Logic 2 "Time [s],Channel 0,…"）
 *  - 每行一个采样、没有时间列（PulseView：注释里有采样率，如 "; Samplerate: 1 MHz"）
 */
function readCsv(text, { samplerate } = {}) {
  const lines = String(text).split(/\r?\n/);
  let rate = samplerate || 0;
  const head = [];
  for (const l of lines.slice(0, 30)) {
    const r = /samplerate[^0-9]*([\d.]+\s*[kMG]?\s*Hz)/i.exec(l);
    if (r) rate = parseRate(r[1]);
  }
  const rows = [];
  let header = null;
  for (const l of lines) {
    const s = l.trim();
    if (!s || s.startsWith(';') || s.startsWith('#')) { if (s.startsWith(';')) head.push(s); continue; }
    const cells = s.split(/[,;\t]/).map((x) => x.trim().replace(/^"|"$/g, ''));
    if (!header && cells.some((c) => /[A-Za-z]/.test(c) && !/^[01]$/.test(c) && isNaN(Number(c)))) { header = cells; continue; }
    rows.push(cells);
  }
  if (!rows.length) throw new Error('CSV 里没有数据行');
  const timeCol = header ? header.findIndex((h) => /time|时间/i.test(h)) : -1;
  const hasTime = timeCol >= 0 || (!rate && rows[0].length > 1 && /\./.test(rows[1] ? rows[1][0] : ''));
  const tc = hasTime ? Math.max(0, timeCol) : -1;
  const cols = rows[0].map((_, i) => i).filter((i) => i !== tc);
  const chLine = head.map((h) => /Channels\s*\(\d+\/\d+\)\s*:\s*(.+)$/i.exec(h)).find(Boolean);
  const named = chLine ? chLine[1].split(',').map((x) => x.trim()) : null;
  const names = cols.map((i, k) => (named && named[k]) || (header && header[i] && header[i] !== 'logic' ? header[i] : 'D' + k));
  const chans = cols.map((i, k) => ({ name: names[k], init: Number(rows[0][i]) ? 1 : 0, edges: [] }));
  if (hasTime) {
    const t0 = Number(rows[0][tc]);
    const cur = chans.map((c) => c.init);
    for (const r of rows.slice(1)) {
      const t = Number(r[tc]) - t0;
      cols.forEach((i, k) => { const v = Number(r[i]) ? 1 : 0; if (v !== cur[k]) { chans[k].edges.push(t); cur[k] = v; } });
    }
    const dur = Number(rows[rows.length - 1][tc]) - t0;
    return { format: 'CSV（跳变 + 时间）', samplerate: 0, duration: dur, channels: chans.map((c) => ({ ...c, edges: Float64Array.from(c.edges) })) };
  }
  if (!rate) throw new Error('CSV 没有时间列，也没有写采样率：请在 PulseView 导出时保留注释（含采样率），或告诉我采样率');
  const cur = chans.map((c) => c.init);
  rows.forEach((r, n) => { if (!n) return; cols.forEach((i, k) => { const v = Number(r[i]) ? 1 : 0; if (v !== cur[k]) { chans[k].edges.push(n / rate); cur[k] = v; } }); });
  return { format: 'CSV（采样）', samplerate: rate, duration: rows.length / rate, samples: rows.length, channels: chans.map((c) => ({ ...c, edges: Float64Array.from(c.edges) })) };
}

function readCapture(file, opts = {}) {
  const buf = fs.readFileSync(file);
  if (buf.length > 512 * 1024 * 1024) throw new Error('捕获文件太大（超过 512 MB），请缩短采集时间或降低采样率');
  const ext = path.extname(file).toLowerCase();
  let cap;
  if (ext === '.sr') cap = readSr(buf);
  else if (ext === '.dsl') cap = readDsl(buf);
  else if (ext === '.vcd') cap = readVcd(buf.toString('utf8'));
  else if (ext === '.csv' || ext === '.txt') cap = readCsv(buf.toString('utf8'), opts);
  else if (buf.slice(0, 2).toString('latin1') === 'PK') { try { cap = readSr(buf); } catch { cap = readDsl(buf); } }
  else throw new Error('不支持的捕获文件格式：' + ext + '（支持 .sr / .dsl / .vcd / .csv）');
  cap.file = file;
  return cap;
}

/* ================================================================== */
/* 通道工具                                                            */
/* ================================================================== */

function minEdgeGap(chans) {
  let g = Infinity;
  for (const c of chans) for (let i = 1; i < c.edges.length; i++) { const d = c.edges[i] - c.edges[i - 1]; if (d > 0 && d < g) g = d; }
  return g === Infinity ? 0 : g;
}

/** 按名称或序号找通道：D0 / 0 / "SDA"（不分大小写） */
function channel(cap, key) {
  if (key === undefined || key === null || key === '') return null;
  const k = String(key).trim();
  let c = cap.channels.find((x) => x.name.toLowerCase() === k.toLowerCase());
  if (!c && /^\d+$/.test(k)) c = cap.channels[Number(k)];
  if (!c && /^(D|CH|Channel\s*)(\d+)$/i.test(k)) { const n = Number(/(\d+)$/.exec(k)[1]); c = cap.channels.find((x) => new RegExp('^(D|CH|Channel\\s*)?' + n + '$', 'i').test(x.name)) || cap.channels[n]; }
  if (!c) throw new Error(`没有通道 ${k}（捕获里的通道：${cap.channels.map((x) => x.name).join('、')}）`);
  return c;
}

/** 某时刻的电平（二分查找跳变） */
function levelAt(c, t) {
  const e = c.edges;
  let lo = 0, hi = e.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (e[mid] <= t) lo = mid + 1; else hi = mid; }
  return lo % 2 ? 1 - c.init : c.init;
}

/** t 之后第一个跳变的序号 */
function nextEdgeIndex(c, t) {
  const e = c.edges;
  let lo = 0, hi = e.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (e[mid] <= t) lo = mid + 1; else hi = mid; }
  return lo;
}

/** 通道概况：跳变数、估计频率、最短脉宽 */
function summary(cap) {
  return {
    format: cap.format, samplerate: cap.samplerate ? fmtHz(cap.samplerate) : '（按时间记录）', duration: fmtTime(cap.duration),
    channels: cap.channels.map((c) => {
      const n = c.edges.length;
      let minW = Infinity;
      for (let i = 1; i < n; i++) minW = Math.min(minW, c.edges[i] - c.edges[i - 1]);
      const freq = n > 2 ? (n / 2) / (c.edges[n - 1] - c.edges[0] || 1) : 0;
      return { name: c.name, edges: n, idle: c.init ? '高' : '低', activity: n ? `约 ${fmtHz(freq)} 跳变频率，最短脉宽 ${minW === Infinity ? '-' : fmtTime(minW)}` : '没有跳变' };
    }),
  };
}

const fmtHz = (f) => (f >= 1e6 ? +(f / 1e6).toFixed(3) + ' MHz' : f >= 1e3 ? +(f / 1e3).toFixed(3) + ' kHz' : +f.toFixed(1) + ' Hz');
const fmtTime = (t) => (t >= 1 ? +t.toFixed(4) + ' s' : t >= 1e-3 ? +(t * 1e3).toFixed(3) + ' ms' : t >= 1e-6 ? +(t * 1e6).toFixed(3) + ' µs' : +(t * 1e9).toFixed(1) + ' ns');
const hex = (b) => b.toString(16).toUpperCase().padStart(2, '0');

/* ================================================================== */
/* UART                                                                */
/* ================================================================== */

const BAUDS = [300, 600, 1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 74880, 115200, 128000, 230400, 250000, 256000, 460800, 500000, 576000, 921600, 1000000, 1500000, 2000000, 3000000];

/** 自动波特率：最短的几个脉宽（去掉偶然的毛刺）对应一个位宽 */
function guessBaud(c) {
  const w = [];
  for (let i = 1; i < c.edges.length && w.length < 4000; i++) w.push(c.edges[i] - c.edges[i - 1]);
  if (w.length < 4) return 0;
  w.sort((a, b) => a - b);
  const bit = w[Math.min(w.length - 1, Math.floor(w.length * 0.03))];
  const raw = 1 / bit;
  const best = BAUDS.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a));
  return Math.abs(best - raw) / best < 0.06 ? best : Math.round(raw);
}

function decodeUart(cap, { rx, baud, bits = 8, parity = 'none', stop = 1, invert = false, limit = 20000 } = {}) {
  const c = channel(cap, rx);
  const b = Number(baud) || guessBaud(c);
  if (!b) return { ok: false, message: `通道 ${c.name} 上几乎没有跳变，看不出串口数据` };
  const T = 1 / b;
  const idle = invert ? 0 : 1;
  const lv = (t) => (invert ? 1 - levelAt(c, t) : levelAt(c, t));
  const frames = [];
  let ferr = 0, perr = 0;
  let i = 0;
  const e = c.edges;
  while (i < e.length && frames.length < limit) {
    const t = e[i];
    // 起始位：空闲 → 有效
    if (lv(t) === idle) { i++; continue; }   // 只认 空闲 → 有效 的跳变
    if (lv(t + T * 0.5) === idle) { i++; continue; }   // 毛刺
    let v = 0, ones = 0;
    for (let k = 0; k < bits; k++) { const bit = lv(t + T * (1.5 + k)); v |= bit << k; ones += bit; }
    let pe = false;
    let pos = 1.5 + bits;
    if (parity !== 'none') { const p = lv(t + T * pos); pe = parity === 'even' ? (ones + p) % 2 !== 0 : (ones + p) % 2 !== 1; pos++; }
    const fe = lv(t + T * pos) !== idle;
    if (fe) ferr++;
    if (pe) perr++;
    frames.push({ t, v, fe, pe });
    // 从停止位的中点之后找下一个起始位（发送方的波特率可能比标称值略快，不能等到停止位结束）
    i = nextEdgeIndex(c, t + T * pos);
  }
  const bytes = frames.map((f) => f.v);
  const text = bytes.map((v) => (v === 10 ? '\n' : v === 13 ? '\r' : v >= 32 && v < 127 ? String.fromCharCode(v) : v === 9 ? '\t' : `\\x${hex(v)}`)).join('');
  const printable = bytes.length ? bytes.filter((v) => (v >= 32 && v < 127) || v === 10 || v === 13 || v === 9).length / bytes.length : 0;
  return {
    ok: true, protocol: 'uart', channel: c.name, baud: b, baud_source: baud ? '指定' : '按最短脉宽自动判断', format: `${bits}${parity[0].toUpperCase()}${stop}`,
    count: frames.length, framing_errors: ferr, parity_errors: perr,
    text: printable > 0.8 ? text : undefined, hex: bytes.slice(0, 512).map(hex).join(' '),
    items: frames, warnings: [ferr > frames.length * 0.1 && frames.length > 3 ? `帧错误比例高（${ferr}/${frames.length}）：波特率、数据位、停止位或电平极性可能不对` : '', !baud && b !== BAUDS.find((x) => x === b) ? `推测的波特率 ${b} 不是常用值，信号可能不是串口或采样率不够` : ''].filter(Boolean),
  };
}

/* ================================================================== */
/* I2C                                                                 */
/* ================================================================== */

function decodeI2c(cap, { scl, sda, limit = 5000 } = {}) {
  const C = channel(cap, scl), D = channel(cap, sda);
  // 事件：SDA 跳变（SCL 高时是 START / STOP）和 SCL 上升沿（采样数据位）
  const ev = [];
  for (const t of D.edges) ev.push({ t, k: 'sda' });
  for (const t of C.edges) if (levelAt(C, t) === 1) ev.push({ t, k: 'scl' });
  ev.sort((a, b) => a.t - b.t || (a.k === 'sda' ? -1 : 1));
  const tx = [];
  let cur = null, bitsBuf = [], warnings = [];
  const finishByte = () => {
    if (!cur || bitsBuf.length < 9) return;
    const v = bitsBuf.slice(0, 8).reduce((a, b) => (a << 1) | b, 0);
    const ack = bitsBuf[8] === 0;
    if (cur.addr === null) { cur.addr = v >> 1; cur.rw = v & 1 ? 'R' : 'W'; cur.addr_ack = ack; }
    else { cur.data.push(v); cur.acks.push(ack); }
    bitsBuf = [];
  };
  for (const e of ev) {
    if (e.k === 'sda') {
      const sclHigh = levelAt(C, e.t) === 1 && levelAt(C, e.t - 1e-9) === 1;
      if (!sclHigh) continue;
      const fall = levelAt(D, e.t) === 0;
      if (fall) {   // START 或重复 START
        if (cur) { cur.end = e.t; cur.stop = false; tx.push(cur); }
        if (tx.length >= limit) break;
        cur = { t: e.t, addr: null, rw: null, addr_ack: null, data: [], acks: [], repeated: !!cur };
        bitsBuf = [];
      } else if (cur) {   // STOP
        if (bitsBuf.length > 1) warnings.push(`${fmtTime(e.t)} 处有不完整的字节（${bitsBuf.length - 1} 位）`);   // STOP 前的那个 SCL 上升沿不算数据位
        cur.end = e.t; cur.stop = true; tx.push(cur); cur = null; bitsBuf = [];
      }
      continue;
    }
    if (!cur) continue;
    bitsBuf.push(levelAt(D, e.t + 1e-9));
    if (bitsBuf.length === 9) finishByte();
  }
  if (cur) { cur.end = cap.duration; cur.stop = false; tx.push(cur); }
  const nack = tx.filter((x) => x.addr_ack === false).length;
  const items = tx.filter((x) => x.addr !== null).map((x) => ({
    t: x.t, addr: x.addr, rw: x.rw, addr_ack: x.addr_ack, data: x.data, acks: x.acks, stop: x.stop, repeated: x.repeated,
    text: `${x.repeated ? 'Sr' : 'S'} 0x${hex(x.addr)} ${x.rw}${x.addr_ack ? '' : ' NACK'}${x.data.length ? ' : ' + x.data.map((d, i) => hex(d) + (x.acks[i] ? '' : '(N)')).join(' ') : ''}${x.stop ? ' P' : ''}`,
  }));
  const addrs = [...new Set(items.map((x) => '0x' + hex(x.addr)))];
  if (!items.length) warnings.push('没有找到 I2C 起始条件：确认 SCL / SDA 通道没接反、上拉电阻存在、采样率至少是 SCL 频率的 4 倍');
  if (nack) warnings.push(`${nack} 次地址没有应答（NACK）：器件地址不对（注意 7 位 / 8 位写法）、器件没上电或接线断开`);
  return { ok: true, protocol: 'i2c', channels: { scl: C.name, sda: D.name }, count: items.length, addresses: addrs, nacks: nack, items, warnings };
}

/* ================================================================== */
/* SPI                                                                 */
/* ================================================================== */

function decodeSpi(cap, { sck, mosi, miso, cs, cpol, cpha = 0, bits = 8, lsb_first = false, cs_active = 0, limit = 50000 } = {}) {
  const K = channel(cap, sck);
  const MO = mosi !== undefined && mosi !== '' ? channel(cap, mosi) : null;
  const MI = miso !== undefined && miso !== '' ? channel(cap, miso) : null;
  const S = cs !== undefined && cs !== '' ? channel(cap, cs) : null;
  if (!MO && !MI) throw new Error('SPI 至少要指定 MOSI 或 MISO 通道');
  const pol = cpol === undefined || cpol === null ? K.init : Number(cpol);
  // 采样沿：模式 0/3 在上升沿，模式 1/2 在下降沿
  const sampleRising = (pol === 0 && Number(cpha) === 0) || (pol === 1 && Number(cpha) === 1);
  const frames = [];
  let cur = null, bitn = 0, mo = 0, mi = 0;
  const flushWord = () => { if (!cur) return; if (bitn === bits) { cur.mosi.push(mo); cur.miso.push(mi); } else if (bitn) cur.partial = bitn; bitn = 0; mo = 0; mi = 0; };
  const csEdges = S ? Array.from(S.edges) : [];
  let ci = 0;
  const csActiveAt = (t) => (S ? levelAt(S, t) === Number(cs_active) : true);
  if (!S) cur = { t: K.edges[0] || 0, mosi: [], miso: [] };
  for (const t of K.edges) {
    // 处理这个时钟沿之前的片选变化
    while (S && ci < csEdges.length && csEdges[ci] <= t) {
      const ct = csEdges[ci++];
      if (csActiveAt(ct + 1e-12)) { cur = { t: ct, mosi: [], miso: [] }; bitn = 0; mo = 0; mi = 0; }
      else if (cur) { flushWord(); cur.end = ct; frames.push(cur); cur = null; if (frames.length >= limit) break; }
    }
    if (!cur || !csActiveAt(t)) continue;
    const rising = levelAt(K, t) === 1;
    if (rising !== sampleRising) continue;
    const a = MO ? levelAt(MO, t - 1e-12) : 0, b = MI ? levelAt(MI, t - 1e-12) : 0;
    if (lsb_first) { mo |= a << bitn; mi |= b << bitn; } else { mo = (mo << 1) | a; mi = (mi << 1) | b; }
    bitn++;
    if (bitn === bits) { cur.mosi.push(mo); cur.miso.push(mi); bitn = 0; mo = 0; mi = 0; }
  }
  if (cur) { flushWord(); cur.end = cap.duration; frames.push(cur); }
  const items = frames.filter((f) => f.mosi.length || f.partial).map((f) => ({ t: f.t, mosi: MO ? f.mosi : undefined, miso: MI ? f.miso : undefined, partial_bits: f.partial,
    text: `${MO ? 'MOSI ' + f.mosi.map(hex).join(' ') : ''}${MO && MI ? ' | ' : ''}${MI ? 'MISO ' + f.miso.map(hex).join(' ') : ''}${f.partial ? `（末尾多出 ${f.partial} 位）` : ''}` }));
  const warnings = [];
  if (items.some((x) => x.partial_bits)) warnings.push('有的片选周期里位数不是整字节：SPI 模式（CPOL / CPHA）、字长或片选通道可能不对');
  if (!S) warnings.push('没有指定片选（CS）通道：所有数据当作一段连续传输');
  return { ok: true, protocol: 'spi', mode: pol * 2 + Number(cpha), channels: { sck: K.name, mosi: MO && MO.name, miso: MI && MI.name, cs: S && S.name }, count: items.length, items, warnings };
}

/* ================================================================== */
/* CAN（经典 CAN 2.0A / 2.0B）                                         */
/* ================================================================== */

const CAN_RATES = [10000, 20000, 33333, 50000, 83333, 100000, 125000, 250000, 500000, 800000, 1000000];

function canCrc(bits) {
  let crc = 0;
  for (const b of bits) {
    const nxt = b ^ ((crc >> 14) & 1);
    crc = (crc << 1) & 0x7fff;
    if (nxt) crc ^= 0x4599;
  }
  return crc;
}

function decodeCan(cap, { rx, bitrate, sample_point = 0.7, limit = 5000 } = {}) {
  const c = channel(cap, rx);
  let rate = Number(bitrate);
  if (!rate) {
    const w = [];
    for (let i = 1; i < c.edges.length && w.length < 4000; i++) w.push(c.edges[i] - c.edges[i - 1]);
    if (w.length < 8) return { ok: false, message: `通道 ${c.name} 上跳变太少，看不出 CAN 数据` };
    w.sort((a, b) => a - b);
    const raw = 1 / w[Math.floor(w.length * 0.03)];
    rate = CAN_RATES.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a));
  }
  const T = 1 / rate;
  const frames = [];
  const errors = [];
  let i = 0;
  const e = c.edges;
  while (i < e.length && frames.length < limit) {
    const sof = e[i];
    if (levelAt(c, sof) !== 0 || (sof > 11 * T && levelAt(c, sof - T * 0.5) !== 1)) { i++; continue; }
    // 逐位读取并去掉填充位
    const raw = [];
    let run = 0, last = -1, t = sof + T * sample_point, stuffErr = false, endT = t;
    const all = [];   // 去填充后的位（从 SOF 开始）
    const want = () => {
      if (all.length < 19) return 200;
      const ide = all[13];
      if (ide && all.length < 39) return 200;
      const dlcAt = ide ? 35 : 15;
      if (all.length < dlcAt + 4) return 200;
      const dlc = Math.min(8, parseInt(all.slice(dlcAt, dlcAt + 4).join(''), 2));
      const rtr = ide ? all[32] : all[12];
      return dlcAt + 4 + (rtr ? 0 : dlc * 8) + 15;   // 到 CRC 结束（含填充区域）
    };
    let k = 0;
    for (; k < 200; k++) {
      const b = levelAt(c, t);
      raw.push(b);
      if (run === 5) {   // 这一位是填充位
        if (b === last) { stuffErr = true; break; }
        run = 1; last = b; t += T; continue;
      }
      all.push(b);
      if (b === last) run++; else { run = 1; last = b; }
      t += T;
      if (all.length >= want()) break;
    }
    endT = t;
    if (stuffErr || all.length < 19) { errors.push({ t: sof, error: stuffErr ? '位填充错误' : '帧太短' }); i = nextEdgeIndex(c, sof + T * 2); continue; }
    const ide = all[13];
    let id, rtr, dlcAt;
    if (!ide) { id = parseInt(all.slice(1, 12).join(''), 2); rtr = all[12]; dlcAt = 15; }
    else { id = (parseInt(all.slice(1, 12).join(''), 2) << 18) | parseInt(all.slice(14, 32).join(''), 2); rtr = all[32]; dlcAt = 35; }
    const dlc = parseInt(all.slice(dlcAt, dlcAt + 4).join(''), 2);
    const n = rtr ? 0 : Math.min(8, dlc);
    const data = [];
    for (let j = 0; j < n; j++) data.push(parseInt(all.slice(dlcAt + 4 + j * 8, dlcAt + 12 + j * 8).join(''), 2));
    const crcAt = dlcAt + 4 + n * 8;
    const crc = parseInt(all.slice(crcAt, crcAt + 15).join(''), 2);
    const calc = canCrc(all.slice(0, crcAt));
    // CRC 分隔位之后是 ACK 位：有节点应答时为显性（0）
    const ackT = endT + T;
    const acked = levelAt(c, ackT) === 0;
    frames.push({ t: sof, id, ext: !!ide, rtr: !!rtr, dlc, data, crc_ok: crc === calc, acked,
      text: `${ide ? 'EXT' : 'STD'} 0x${id.toString(16).toUpperCase()}${rtr ? ' RTR' : ''} [${dlc}] ${data.map(hex).join(' ')}${crc === calc ? '' : ' CRC错误'}${acked ? '' : ' 无应答'}` });
    i = nextEdgeIndex(c, ackT + T * 9);
  }
  const warnings = [];
  const noAck = frames.filter((f) => !f.acked).length;
  if (noAck) warnings.push(`${noAck} 帧没有应答（ACK）：总线上没有其他节点、波特率不一致，或收发器 / 终端电阻有问题`);
  if (frames.some((f) => !f.crc_ok)) warnings.push('有 CRC 错误的帧：波特率或采样点可能不对，或信号受干扰');
  if (errors.length) warnings.push(`${errors.length} 处没法解析成完整的帧（位填充错误等）`);
  return { ok: true, protocol: 'can', channel: c.name, bitrate: rate, bitrate_source: bitrate ? '指定' : '按最短脉宽自动判断', count: frames.length, ids: [...new Set(frames.map((f) => '0x' + f.id.toString(16).toUpperCase()))], items: frames, errors: errors.slice(0, 20), warnings };
}

function decode(cap, protocol, opts) {
  const p = String(protocol || '').toLowerCase();
  if (p === 'uart') return decodeUart(cap, opts);
  if (p === 'i2c') return decodeI2c(cap, opts);
  if (p === 'spi') return decodeSpi(cap, opts);
  if (p === 'can') return decodeCan(cap, opts);
  throw new Error('不支持的协议：' + protocol + '（支持 uart / i2c / spi / can）');
}

/* ================================================================== */
/* 和固件应发的内容对比                                                 */
/* ================================================================== */

const parseBytes = (x) => (Array.isArray(x) ? x.map((v) => (typeof v === 'string' ? parseInt(v, 16) : Number(v))) : String(x || '').trim() ? String(x).trim().split(/[\s,]+/).map((v) => parseInt(v.replace(/^0x/i, ''), 16)) : []);
const eqBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * expected：
 *   uart: { text } 或 { hex: "48 65 6C" }（在解码结果里找这段内容）
 *   i2c:  [{ addr: "0x3C", write: "00 AE" }, { addr: 0x68, read: 6 }]（按顺序对照）
 *   spi:  [{ mosi: "9F" , miso_len: 3 }]（按片选周期顺序对照）
 *   can:  [{ id: "0x123", data: "01 02" }]（按 ID 找）
 */
function compare(result, expected) {
  const out = { protocol: result.protocol, checks: [], pass: true };
  const add = (ok, what, detail) => { out.checks.push({ ok, what, detail }); if (!ok) out.pass = false; };
  if (result.protocol === 'uart') {
    const want = expected.text !== undefined ? Buffer.from(String(expected.text).replace(/\\r/g, '\r').replace(/\\n/g, '\n'), 'utf8') : Buffer.from(parseBytes(expected.hex));
    const got = Buffer.from(result.items.map((f) => f.v));
    const at = got.indexOf(want);
    add(at >= 0, `串口里出现 ${expected.text !== undefined ? JSON.stringify(expected.text) : expected.hex}`, at >= 0 ? `在第 ${at + 1} 个字节处找到（${fmtTime(result.items[at].t)}）` : `没有找到。实际收到 ${got.length} 个字节：${result.text !== undefined ? JSON.stringify(result.text.slice(0, 200)) : result.hex.slice(0, 200)}`);
    if (result.framing_errors) add(false, '没有帧错误', `${result.framing_errors} 个帧错误`);
    if (expected.baud && Number(expected.baud) !== result.baud) add(false, `波特率 ${expected.baud}`, `实际按 ${result.baud} 解码${result.baud_source === '指定' ? '' : '（自动判断）'}`);
    return out;
  }
  const list = Array.isArray(expected) ? expected : [expected];
  if (result.protocol === 'i2c') {
    let k = 0;
    list.forEach((w, n) => {
      const addr = typeof w.addr === 'string' ? parseInt(w.addr, 16) : Number(w.addr);
      const isRead = w.read !== undefined;
      while (k < result.items.length && !(result.items[k].addr === addr && result.items[k].rw === (isRead ? 'R' : 'W'))) k++;
      const it = result.items[k];
      if (!it) { add(false, `第 ${n + 1} 笔：${isRead ? '读' : '写'} 0x${hex(addr)}`, `没有找到。实际的传输：${result.items.slice(0, 8).map((x) => x.text).join('；') || '无'}`); return; }
      if (!it.addr_ack) { add(false, `第 ${n + 1} 笔：0x${hex(addr)} 应答`, `地址 NACK（${fmtTime(it.t)}）`); k++; return; }
      if (isRead) add(it.data.length >= Number(w.read), `第 ${n + 1} 笔：从 0x${hex(addr)} 读 ${w.read} 字节`, `读到 ${it.data.length} 字节：${it.data.map(hex).join(' ')}`);
      else {
        const want = parseBytes(w.write);
        add(eqBytes(it.data.slice(0, want.length), want) && it.acks.slice(0, want.length).every(Boolean), `第 ${n + 1} 笔：向 0x${hex(addr)} 写 ${want.map(hex).join(' ')}`, `实际：${it.text}`);
      }
      k++;
    });
    return out;
  }
  if (result.protocol === 'spi') {
    list.forEach((w, n) => {
      const it = result.items[n];
      const want = parseBytes(w.mosi);
      if (!it) { add(false, `第 ${n + 1} 个片选周期`, `实际只有 ${result.items.length} 个`); return; }
      if (want.length) add(eqBytes((it.mosi || []).slice(0, want.length), want), `第 ${n + 1} 个周期 MOSI ${want.map(hex).join(' ')}`, `实际：${it.text}`);
      if (w.miso !== undefined) { const m = parseBytes(w.miso); add(eqBytes((it.miso || []).slice(0, m.length), m), `第 ${n + 1} 个周期 MISO ${m.map(hex).join(' ')}`, `实际：${it.text}`); }
    });
    return out;
  }
  if (result.protocol === 'can') {
    list.forEach((w) => {
      const id = typeof w.id === 'string' ? parseInt(w.id, 16) : Number(w.id);
      const hits = result.items.filter((f) => f.id === id);
      if (!hits.length) { add(false, `ID 0x${id.toString(16).toUpperCase()} 的帧`, `没有找到。实际的 ID：${result.ids.join('、') || '无'}`); return; }
      if (w.data !== undefined) { const want = parseBytes(w.data); const ok = hits.some((f) => eqBytes(f.data, want)); add(ok, `ID 0x${id.toString(16).toUpperCase()} 数据 ${want.map(hex).join(' ')}`, ok ? `找到 ${hits.length} 帧` : `实际：${hits.slice(0, 3).map((f) => f.text).join('；')}`); }
      if (hits.some((f) => !f.acked)) add(false, `ID 0x${id.toString(16).toUpperCase()} 有应答`, '帧没有 ACK');
    });
    return out;
  }
  throw new Error('不支持的协议');
}

/** 给 AI 的精简结果（不把几万个字节全部塞回去） */
function brief(r, max = 60) {
  const o = { ...r };
  if (o.items) { o.shown = Math.min(max, o.items.length); o.items = o.items.slice(0, max).map((x) => ({ t: fmtTime(x.t), ...(x.text ? { text: x.text } : { byte: hex(x.v), ...(x.fe ? { framing_error: true } : {}) }) })); }
  if (r.protocol === 'uart') { delete o.items; o.first_bytes_at = r.items.length ? fmtTime(r.items[0].t) : undefined; if (o.text && o.text.length > 3000) o.text = o.text.slice(0, 3000) + '……'; }
  return o;
}

module.exports = { readCapture, readSr, readDsl, readVcd, readCsv, summary, decode, decodeUart, decodeI2c, decodeSpi, decodeCan, compare, brief, channel, levelAt, guessBaud, canCrc, fmtTime, fmtHz, parseRate, BAUDS };
