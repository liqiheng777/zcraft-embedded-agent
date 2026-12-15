'use strict';
/**
 * 逻辑分析仪测试数据生成：按协议时序生成采样数据，保存成 sigrok 的 .sr（和 PulseView / sigrok-cli 相同的格式），
 * 也能生成 DSView 的 .dsl。只用于测试。
 */
const AdmZip = require('../app/node_modules/adm-zip');

class Sig {
  constructor(rate, nch) { this.rate = rate; this.nch = nch; this.cur = new Array(nch).fill(0); this.out = []; }
  set(ch, v) { this.cur[ch] = v ? 1 : 0; }
  hold(seconds) {
    const n = Math.max(1, Math.round(seconds * this.rate));
    const byte = this.cur.reduce((a, b, i) => a | (b << i), 0);
    for (let i = 0; i < n; i++) this.out.push(byte);
  }
  bytes() { return Buffer.from(this.out); }
}

function uart(sig, ch, bytes, baud, { parity = 'none', gap = 0 } = {}) {
  const T = 1 / baud;
  for (const b of bytes) {
    sig.set(ch, 0); sig.hold(T);
    let ones = 0;
    for (let k = 0; k < 8; k++) { const bit = (b >> k) & 1; ones += bit; sig.set(ch, bit); sig.hold(T); }
    if (parity !== 'none') { sig.set(ch, parity === 'even' ? ones & 1 : 1 - (ones & 1)); sig.hold(T); }
    sig.set(ch, 1); sig.hold(T + gap);
  }
}

function i2c(sig, scl, sda, addr, rw, data, { freq = 100000, nackAddr = false, nackLast = false } = {}) {
  const h = 1 / freq / 2;
  sig.set(scl, 1); sig.set(sda, 1); sig.hold(h);
  sig.set(sda, 0); sig.hold(h);            // START
  const byte = (v, ack) => {
    for (let k = 7; k >= 0; k--) { sig.set(scl, 0); sig.hold(h / 2); sig.set(sda, (v >> k) & 1); sig.hold(h / 2); sig.set(scl, 1); sig.hold(h); }
    sig.set(scl, 0); sig.hold(h / 2); sig.set(sda, ack ? 0 : 1); sig.hold(h / 2); sig.set(scl, 1); sig.hold(h);
  };
  byte((addr << 1) | (rw === 'R' ? 1 : 0), !nackAddr);
  if (!nackAddr) data.forEach((d, i) => byte(d, !(nackLast && i === data.length - 1)));
  sig.set(scl, 0); sig.hold(h / 2); sig.set(sda, 0); sig.hold(h / 2);
  sig.set(scl, 1); sig.hold(h / 2); sig.set(sda, 1); sig.hold(h * 2);   // STOP
}

function spi(sig, { sck, mosi, miso, cs }, tx, rx, { freq = 1000000, mode = 0 } = {}) {
  const h = 1 / freq / 2;
  const cpol = mode >> 1, cpha = mode & 1;
  sig.set(sck, cpol); sig.set(cs, 1); sig.hold(h * 2);
  sig.set(cs, 0); sig.hold(h);
  tx.forEach((b, i) => {
    const r = rx ? rx[i] : 0;
    for (let k = 7; k >= 0; k--) {
      if (!cpha) { sig.set(mosi, (b >> k) & 1); sig.set(miso, (r >> k) & 1); sig.hold(h); sig.set(sck, 1 - cpol); sig.hold(h); sig.set(sck, cpol); }
      else { sig.set(sck, 1 - cpol); sig.set(mosi, (b >> k) & 1); sig.set(miso, (r >> k) & 1); sig.hold(h); sig.set(sck, cpol); sig.hold(h); }
    }
  });
  sig.hold(h); sig.set(cs, 1); sig.hold(h * 4);
}

function canBits(id, data, { ext = false, rtr = false } = {}) {
  const L = require('../app/src/main/logic');
  const b = (v, n) => Array.from({ length: n }, (_, i) => (v >> (n - 1 - i)) & 1);
  let bits = [0];
  if (!ext) bits.push(...b(id, 11), rtr ? 1 : 0, 0, 0);
  else bits.push(...b(id >> 18, 11), 1, 1, ...b(id & 0x3ffff, 18), rtr ? 1 : 0, 0, 0);
  bits.push(...b(data.length, 4));
  if (!rtr) for (const d of data) bits.push(...b(d, 8));
  bits.push(...b(L.canCrc(bits), 15));
  // 位填充（SOF 到 CRC）
  const out = [];
  let run = 0, last = -1;
  for (const x of bits) { out.push(x); if (x === last) run++; else { run = 1; last = x; } if (run === 5) { out.push(1 - x); last = 1 - x; run = 1; } }
  return out;
}

function can(sig, ch, id, data, { bitrate = 500000, ext = false, ack = true } = {}) {
  const T = 1 / bitrate;
  for (const x of canBits(id, data, { ext })) { sig.set(ch, x); sig.hold(T); }
  sig.set(ch, 1); sig.hold(T);              // CRC 分隔
  sig.set(ch, ack ? 0 : 1); sig.hold(T);    // ACK
  sig.set(ch, 1); sig.hold(T * 10);         // ACK 分隔 + EOF + 帧间隔
}

function saveSr(sig, file, names) {
  const z = new AdmZip();
  z.addFile('version', Buffer.from('2'));
  const meta = ['[global]', 'sigrok version=0.5.2', '', '[device 1]', 'capturefile=logic-1', `total probes=${sig.nch}`, `samplerate=${sig.rate >= 1e6 ? sig.rate / 1e6 + ' MHz' : sig.rate / 1e3 + ' kHz'}`, 'total analog=0', ...names.map((n, i) => `probe${i + 1}=${n}`), 'unitsize=1', ''];
  z.addFile('metadata', Buffer.from(meta.join('\n')));
  const data = sig.bytes();
  for (let i = 0, k = 1; i < data.length; i += 4096, k++) z.addFile('logic-1-' + k, data.slice(i, i + 4096));
  z.writeZip(file);
}

function saveDsl(sig, file, names) {
  const z = new AdmZip();
  const data = sig.bytes();
  z.addFile('header', Buffer.from(['[version]', 'version=2', '[header]', 'driver=DSLogic', 'device mode=0', 'capturefile=data', `total samples=${data.length}`, `total probes=${sig.nch}`, `total blocks=1`, `samplerate=${sig.rate / 1e6} MHz`, ...names.map((n, i) => `probe${i}=${n}`), ''].join('\n')));
  for (let c = 0; c < sig.nch; c++) {
    const bits = Buffer.alloc(Math.ceil(data.length / 8));
    for (let i = 0; i < data.length; i++) if ((data[i] >> c) & 1) bits[i >> 3] |= 1 << (i & 7);
    z.addFile(`L-${c}/0`, bits);
  }
  z.writeZip(file);
}

module.exports = { Sig, uart, i2c, spi, can, canBits, saveSr, saveDsl };
