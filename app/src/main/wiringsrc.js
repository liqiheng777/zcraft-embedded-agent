'use strict';
/**
 * 接线表的确定性来源（不靠识图）：
 *   1. EDA 网表：Altium / Protel 格式（嘉立创 EDA 和 AD 都能导出）、PADS ASCII、KiCad
 *   2. 工程：CubeMX .ioc、代码里的 GPIO 初始化（标准库 / HAL）、51 的 sbit 定义
 * 输出统一为接线表行：{ mcu_pin, device, device_pin, note, uncertain, source }
 */
const fs = require('fs');
const path = require('path');

/* ================================================================== */
/* 网表解析                                                            */
/* ================================================================== */

/**
 * Protel 1（Altium 默认 "Protel" 格式）与 Protel 2（嘉立创 EDA 专业版 "Protel2"、Altium "Protel2"）。
 * Protel 2 的元件块为 [DSCRP / DESIGNATOR / FOOTPRINT / PARTTYPE ... ] 键值对，
 * 网络块可能以 NET 关键字开头，引脚行后面可能带引脚名、电气类型等列。按宽松规则同时兼容。
 */
const P2_KEYS = new Set(['DSCRP', 'DESIGNATOR', 'FOOTPRINT', 'PARTTYPE', 'DESCRIPTION', 'VALUE', 'COMMENT', 'LIBRARYREF']);
function parseProtel(txt) {
  const comps = [];
  const nets = [];
  const v2 = /PROTEL\s+NETLIST\s+2/i.test(txt) || /\[\s*DSCRP/i.test(txt);
  const re = /\[([^\]]*)\]|\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g;
  let m;
  while ((m = re.exec(txt))) {
    if (m[1] !== undefined) {
      const L = m[1].split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (!L.length) continue;
      if (/^DSCRP\b/i.test(L[0]) || L.some((x) => /^DESIGNATOR$/i.test(x))) {
        const get = (k) => { const i = L.findIndex((x) => x.toUpperCase() === k); return i >= 0 && L[i + 1] && !P2_KEYS.has(L[i + 1].toUpperCase()) ? L[i + 1] : ''; };
        const ref = get('DESIGNATOR');
        if (ref) comps.push({ ref, footprint: get('FOOTPRINT'), value: get('PARTTYPE') || get('COMMENT') || get('VALUE') || get('DESCRIPTION') });
      } else {
        comps.push({ ref: L[0], footprint: L[1] || '', value: L.slice(2).join(' ') });
      }
    } else {
      let L = m[2].split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (!L.length) continue;
      if (/^(NET|NETNAME|NET_NAME|NETDEF)$/i.test(L[0])) L = L.slice(1);
      const first = L[0].match(/^(?:NET\s+)?"?([^"]+?)"?$/i);
      const name = first ? first[1] : L[0];
      const nodes = [];
      for (const s of L.slice(1)) {
        const toks = s.split(/\s+/);
        const t = toks[0];
        const k = t.lastIndexOf('-');
        if (k <= 0) continue;
        const node = { ref: t.slice(0, k), pin: t.slice(k + 1) };
        const pn = toks.slice(1).find((x) => /^P[A-K]\d{1,2}$/i.test(x) || /^P\d[._]\d$/i.test(x));
        if (pn) node.pinName = pn.toUpperCase();
        nodes.push(node);
      }
      nets.push({ name, nodes });
    }
  }
  return { format: v2 ? 'Protel 2' : 'Altium / Protel', comps, nets };
}

function parsePads(txt) {
  const comps = [];
  const nets = [];
  let sec = '';
  let cur = null;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const head = line.match(/^\*([A-Z]+)\*\s*(.*)$/);
    if (head) {
      if (head[1] === 'SIGNAL') {
        cur = { name: head[2].trim().split(/\s+/)[0], nodes: [] };
        nets.push(cur);
        sec = 'NET';
      } else {
        sec = head[1];
        cur = null;
      }
      continue;
    }
    if (sec === 'PART') {
      const [ref, rest = ''] = line.split(/\s+/);
      const [value, footprint = ''] = rest.split('@');
      comps.push({ ref, value, footprint });
    } else if (sec === 'NET' && cur) {
      for (const tok of line.split(/\s+/)) {
        const k = tok.lastIndexOf('.');
        if (k > 0) cur.nodes.push({ ref: tok.slice(0, k), pin: tok.slice(k + 1) });
      }
    }
  }
  return { format: 'PADS', comps, nets };
}

function parseKicad(txt) {
  const comps = [];
  const nets = [];
  const field = (s, k) => { const m = s.match(new RegExp('\\(' + k + '\\s+(?:"((?:[^"\\\\]|\\\\.)*)"|([^\\s()]+))')); return m ? (m[1] !== undefined ? m[1] : m[2]) : ''; };
  // 逐个提取平衡括号块
  const blocks = (src, tag) => {
    const out = [];
    let i = 0;
    const key = '(' + tag + ' ';
    while ((i = src.indexOf(key, i)) >= 0) {
      let d = 0, j = i;
      for (; j < src.length; j++) {
        if (src[j] === '"') { j++; while (j < src.length && src[j] !== '"') { if (src[j] === '\\') j++; j++; } continue; }
        if (src[j] === '(') d++;
        else if (src[j] === ')' && --d === 0) break;
      }
      out.push(src.slice(i, j + 1));
      i = j + 1;
    }
    return out;
  };
  for (const c of blocks(txt, 'comp')) comps.push({ ref: field(c, 'ref'), value: field(c, 'value'), footprint: field(c, 'footprint') });
  for (const n of blocks(txt, 'net')) {
    if (!/\(code/.test(n)) continue;
    nets.push({ name: field(n, 'name').replace(/^\//, ''), nodes: blocks(n, 'node').map((x) => ({ ref: field(x, 'ref'), pin: field(x, 'pin'), pinName: field(x, 'pinfunction') })) });
  }
  return { format: 'KiCad', comps, nets };
}

function parseNetlist(txt, filename) {
  txt = String(txt || '').replace(/^\uFEFF/, '');
  if (/^\s*\(export\s/.test(txt) || /\(components\s/.test(txt) && /\(nets\s/.test(txt)) return parseKicad(txt);
  if (/^\s*!PADS-/m.test(txt) || /^\*PART\*/m.test(txt)) return parsePads(txt);
  if (/^\s*\[/m.test(txt) && /^\s*\(/m.test(txt)) return parseProtel(txt);
  if (/^\s*[{[]/.test(txt) && /"(version|nets?|components?)"/i.test(txt)) throw new Error('这是嘉立创 EDA 自己的网表格式（.enet），暂不支持。请在导出网表时把"网表类型"改选 PADS 或 Protel2');
  if (/^\$PACKAGES|^\$NETS/m.test(txt)) throw new Error('这是 Allegro 格式（.tel），暂不支持。请在导出网表时把"网表类型"改选 PADS 或 Protel2');
  throw new Error('无法识别的网表格式' + (filename ? `（${filename}）` : '') + '。嘉立创 EDA 请选 PADS 或 Protel2 格式，Altium Designer 请选 Protel 格式，KiCad 请选 KiCad 格式');
}

/* ================================================================== */
/* 网表 → 接线表                                                       */
/* ================================================================== */

const MCU_RE = /STM32|GD32|CH32|AT32|APM32|HC32|MM32|N32|STC|IAP15|AT89|8051|ESP32|ESP8266|ESP-?WROOM|RP2040|ATMEGA|MSP430|PIC1|PIC3|N76E|MS51|NRF5|CC2530|HK32|PY32|CW32|LPC\d|KINETIS|MKL|R7F|RL78/i;
const POWER_RE = /^(\+?\d+(\.\d+)?V\d*|\+?\d+V\d+|V(CC|DD|SS|EE|BAT|IN|USB|BUS|DDA|SSA|REF\+?|REF-?|DD_?\d*|SS_?\d*)\w*|A?GND\w*|D?GND\w*|PGND|EARTH|3V3\w*|5V\w*|12V\w*|POWER)$/i;
const PASSIVE_RE = /^(R|RN|C|L|FB|D|LED)\d/i;
const AUTO_NET_RE = /^(N\$\d+|Net[-_]?[A-Z]*\d*[-_]?(Pad|Pin)?\d*|\$\d+N\d+|\$[\w-]+|N\d+|unconnected-.*|NetU\w+|NetR\w+|NetC\w+|NetJ\w+|Net-\(.*)$/i;
const PORT_PIN_RE = /^P([A-K])(\d{1,2})$/i;
const P51_RE = /^P(\d)[._]?(\d)$/i;

/** 选出主控元件：优先与项目主控型号一致，其次按型号特征，再按连接的网络数 */
function pickMcu(parsed, mcu) {
  const used = {};
  for (const n of parsed.nets) for (const nd of n.nodes) used[nd.ref] = (used[nd.ref] || 0) + 1;
  const want = String(mcu || '').toUpperCase().replace(/\s+/g, '');
  const score = (c) => {
    const v = (c.value + ' ' + c.footprint).toUpperCase().replace(/\s+/g, '');
    let s = (used[c.ref] || 0);
    if (want && v.includes(want.slice(0, Math.min(want.length, 11)))) s += 10000;
    else if (want && want.length >= 8 && v.includes(want.slice(0, 8))) s += 5000;
    if (MCU_RE.test(v)) s += 1000;
    if (/^U\d/i.test(c.ref)) s += 50;
    return s;
  };
  const cands = parsed.comps.filter((c) => (used[c.ref] || 0) >= 8 || ((used[c.ref] || 0) >= 2 && (MCU_RE.test(c.value) || (want && String(c.value).toUpperCase().includes(want.slice(0, 8))))));
  cands.sort((a, b) => score(b) - score(a));
  return cands[0] || null;
}

/** 引脚号 → 引脚名：网表自带（KiCad）> CubeMX 数据库 > 内置 STM32F103C8T6 LQFP48 > 网络名本身就是引脚名 */
function pinNameOf(node, netName, pinMap) {
  if (node.pinName && (PORT_PIN_RE.test(node.pinName) || P51_RE.test(node.pinName) || /^(GPIO|IO)\d+$/i.test(node.pinName))) return node.pinName.toUpperCase();
  if (node.pinName && /^(NRST|RST|BOOT0|BOOT|OSC|PD0|PD1)/i.test(node.pinName)) return node.pinName.toUpperCase();
  if (pinMap && pinMap[node.pin]) return pinMap[node.pin];
  if (PORT_PIN_RE.test(node.pin) || P51_RE.test(node.pin)) return node.pin.toUpperCase();
  const nn = String(netName || '').replace(/^\//, '');
  if (PORT_PIN_RE.test(nn)) return nn.toUpperCase();
  const m = nn.match(/(?:^|[_\-/ ])(P[A-K]\d{1,2})(?:$|[_\-/ ])/i);
  if (m) return m[1].toUpperCase();
  if (node.pinName) return node.pinName.toUpperCase();
  return '';
}

function compLabel(c) {
  if (!c) return '';
  const v = String(c.value || '').trim();
  return v && v.toUpperCase() !== c.ref.toUpperCase() ? `${c.ref}（${v}）` : c.ref;
}

function fromNetlist(parsed, opts = {}) {
  const mcuComp = opts.mcuRef ? parsed.comps.find((c) => c.ref === opts.mcuRef) : pickMcu(parsed, opts.mcu);
  if (!mcuComp) throw new Error('网表里没有找到主控芯片：没有型号像单片机（STM32、GD32、STC 等）或连接 8 个以上网络的元件');
  const byRef = Object.fromEntries(parsed.comps.map((c) => [c.ref, c]));
  const netsOf = {};
  parsed.nets.forEach((n) => n.nodes.forEach((nd) => { (netsOf[nd.ref] = netsOf[nd.ref] || []).push({ net: n, node: nd }); }));
  const pinMap = opts.pinMap || null;
  const rows = [];
  let unresolved = 0;
  let powerPins = 0;
  for (const net of parsed.nets) {
    const mine = net.nodes.filter((nd) => nd.ref === mcuComp.ref);
    if (!mine.length) continue;
    const isPower = POWER_RE.test(String(net.name).replace(/^\//, ''));
    if (isPower) { powerPins += mine.length; continue; }
    const others = net.nodes.filter((nd) => nd.ref !== mcuComp.ref);
    if (!others.length) continue; // 只连了主控自己（测试点、悬空标号）
    const netName = String(net.name).replace(/^\//, '');
    const meaningful = netName && !AUTO_NET_RE.test(netName);
    // 经过电阻 / 电容等两脚无源器件时，顺着另一端找到真正的器件
    const real = [];
    const via = [];
    for (const nd of others) {
      const c = byRef[nd.ref];
      const pins = (netsOf[nd.ref] || []);
      if (PASSIVE_RE.test(nd.ref) && pins.length === 2) {
        const other = pins.find((x) => x.net !== net);
        if (other && !POWER_RE.test(String(other.net.name).replace(/^\//, ''))) {
          const far = other.net.nodes.filter((x) => x.ref !== nd.ref && x.ref !== mcuComp.ref);
          if (far.length) { via.push(compLabel(c)); far.forEach((f) => real.push({ nd: f, c: byRef[f.ref] })); continue; }
        }
        via.push(compLabel(c) + (other ? ' 接 ' + String(other.net.name).replace(/^\//, '') : ''));
        continue;
      }
      real.push({ nd, c });
    }
    for (const nd of mine) {
      const pin = pinNameOf(nd, netName, pinMap);
      if (!pin) unresolved++;
      const first = real[0];
      const device = meaningful ? netName : first ? compLabel(first.c) : via.join('、');
      const devPin = first ? `${first.nd.ref}.${first.nd.pin}${first.nd.pinName ? '（' + first.nd.pinName + '）' : ''}` : '';
      const noteParts = [];
      if (meaningful && first) noteParts.push('接 ' + real.map((r) => `${compLabel(r.c)} ${r.nd.pin} 脚`).slice(0, 3).join('、'));
      else if (real.length > 1) noteParts.push('同时接 ' + real.slice(1, 4).map((r) => compLabel(r.c)).join('、'));
      if (via.length) noteParts.push('经 ' + via.join('、'));
      if (!pin) noteParts.push(`主控第 ${nd.pin} 脚，未能对应引脚名，请填写`);
      rows.push({ mcu_pin: pin || '', device, device_pin: devPin, note: noteParts.join('；'), uncertain: !pin, source: 'netlist', _pinNo: nd.pin });
    }
  }
  const order = (r) => { const m = r.mcu_pin.match(PORT_PIN_RE); return m ? m[1].toUpperCase().charCodeAt(0) * 100 + +m[2] : 99999 + (+r._pinNo || 0); };
  rows.sort((a, b) => order(a) - order(b));
  rows.forEach((r) => delete r._pinNo);
  return {
    format: parsed.format, mcu: { ref: mcuComp.ref, value: mcuComp.value, footprint: mcuComp.footprint },
    rows, unresolved, power_pins: powerPins, components: parsed.comps.length, nets: parsed.nets.length,
    candidates: parsed.comps.filter((c) => MCU_RE.test(c.value)).map((c) => ({ ref: c.ref, value: c.value })),
  };
}

/* ================================================================== */
/* 引脚号表                                                            */
/* ================================================================== */

/** 内置表：目前只有 STM32F103C8T6 / CBT6（LQFP48 封装引脚相同） */
function builtinPinMap(mcu) {
  const u = String(mcu || '').toUpperCase();
  if (/^STM32F103C[468B]/.test(u) || /^GD32F103C[468B]/.test(u) || /^APM32F103C[468B]/.test(u) || /^CH32F103C[68]/.test(u)) {
    const t = require('../shared/pins-stm32f103c8.js');
    const m = {};
    t.pins.forEach((p) => { m[String(p.lqfp48)] = p.pin; });
    Object.assign(m, { 1: 'VBAT', 5: 'PD0', 6: 'PD1', 7: 'NRST', 8: 'VSSA', 9: 'VDDA', 23: 'VSS_1', 24: 'VDD_1', 35: 'VSS_2', 36: 'VDD_2', 44: 'BOOT0', 47: 'VSS_3', 48: 'VDD_3' });
    return { map: m, source: '内置 STM32F103C8T6 LQFP48 引脚表（转录自 ST DS5319，未经第二人核对）' };
  }
  return null;
}

/** 用户电脑上装了 STM32CubeMX 时，从它的芯片数据库读取引脚号 → 引脚名（官方数据，覆盖全部 STM32） */
function cubemxPinMap(mcu, roots) {
  const u = String(mcu || '').toUpperCase().replace(/\s+/g, '');
  if (!/^STM32/.test(u)) return null;
  const env = process.env;
  const bases = roots || [
    env.ProgramFiles && path.join(env.ProgramFiles, 'STMicroelectronics', 'STM32Cube', 'STM32CubeMX'),
    env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'STMicroelectronics', 'STM32Cube', 'STM32CubeMX'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'STM32CubeMX'),
    env.USERPROFILE && path.join(env.USERPROFILE, 'STM32CubeMX'),
    'C:\\ST\\STM32CubeMX',
    env.ProgramFiles && path.join(env.ProgramFiles, 'STMicroelectronics', 'STM32CubeIDE'),
  ].filter(Boolean);
  for (const b of bases) {
    const dir = path.join(b, 'db', 'mcu');
    let files;
    try { files = fs.readdirSync(dir).filter((f) => /^STM32.*\.xml$/i.test(f)); } catch { continue; }
    // 文件名如 STM32F103C(8-B)Tx.xml：括号内的 8-B 表示 8 或 B，x 表示任意
    const hit = files.find((f) => {
      const pat = f.replace(/\.xml$/i, '').toUpperCase().replace(/\(([^)]+)\)/g, (_, g) => '[' + g.replace(/-/g, '') + ']').replace(/X/g, '.');
      try { return new RegExp('^' + pat).test(u) || new RegExp('^' + pat).test(u + 'X'); } catch { return false; }
    });
    if (!hit) continue;
    try {
      const xml = fs.readFileSync(path.join(dir, hit), 'utf8');
      const m = {};
      const re = /<Pin\b[^>]*\bName="([^"]+)"[^>]*\bPosition="([^"]+)"/g;
      let x;
      while ((x = re.exec(xml))) m[x[2]] = x[1].replace(/[-/ ].*$/, '').toUpperCase();
      // Position 在 Name 之前的写法
      const re2 = /<Pin\b[^>]*\bPosition="([^"]+)"[^>]*\bName="([^"]+)"/g;
      while ((x = re2.exec(xml))) if (!m[x[1]]) m[x[1]] = x[2].replace(/[-/ ].*$/, '').toUpperCase();
      if (Object.keys(m).length) return { map: m, source: 'STM32CubeMX 芯片数据库（' + hit + '）' };
    } catch { /* 读取失败换下一个位置 */ }
  }
  return null;
}

function pinMapFor(mcu) {
  return cubemxPinMap(mcu) || builtinPinMap(mcu);
}

/* ================================================================== */
/* 工程 → 接线表                                                       */
/* ================================================================== */

function fromIoc(ioc) {
  const rows = [];
  for (const p of ioc.pins || []) {
    const sig = p.signal || '';
    if (/^SYS_JT(MS|CK)|^SYS_SW/.test(sig)) { rows.push({ mcu_pin: p.pin, device: '调试器', device_pin: /MS|DIO/.test(sig) ? 'SWDIO' : 'SWCLK', note: '来自 CubeMX', uncertain: false, source: 'ioc' }); continue; }
    if (/^RCC_OSC/.test(sig)) { rows.push({ mcu_pin: p.pin, device: /OSC32/.test(sig) ? '32.768kHz 晶振' : '外部晶振', device_pin: sig.replace('RCC_', ''), note: '来自 CubeMX', uncertain: false, source: 'ioc' }); continue; }
    const fn = sig.replace(/^GPIO_/, '');
    const mode = { Output: '输出', Input: '输入', EXTI: '外部中断', Analog: '模拟' }[fn] || '';
    rows.push({
      mcu_pin: p.pin,
      device: p.label || (mode ? '' : sig.split('_')[0]),
      device_pin: mode ? '' : sig.split('_').slice(1).join('_'),
      note: ['来自 CubeMX', mode && 'GPIO ' + mode, p.pull && /PULLUP/.test(p.pull) ? '上拉' : p.pull && /PULLDOWN/.test(p.pull) ? '下拉' : ''].filter(Boolean).join('，'),
      uncertain: !p.label && !!mode, // 普通 GPIO 没起标签：不知道接了什么
      source: 'ioc',
    });
  }
  return rows;
}

const SKIP_DIR = /^(\.git|\.zcraft|Objects|Listings|OBJ|output|build|Debug|Release|RTE|DebugConfig|CMSIS|STM32F10x_StdPeriph_Driver|STM32F4xx_StdPeriph_Driver|STM32[A-Z0-9]*xx_HAL_Driver|Drivers|Libraries|FWLIB|Middlewares|node_modules)$/i;

function listSources(dir, max = 400) {
  const out = [];
  const walk = (d, depth) => {
    if (depth > 6 || out.length >= max) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length >= max) return;
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIR.test(e.name)) walk(f, depth + 1); } else if (/\.(c|h)$/i.test(e.name)) {
        try { if (fs.statSync(f).size < 400 * 1024) out.push(f); } catch { /* 忽略 */ }
      }
    }
  };
  walk(dir, 0);
  return out;
}

/** 从源码里找出被初始化的 GPIO（标准库 GPIO_Init、HAL_GPIO_Init）和 51 的 sbit 定义 */
function fromCode(dir) {
  const files = listSources(dir);
  const texts = files.map((f) => { try { return { f, t: fs.readFileSync(f, 'latin1') }; } catch { return { f, t: '' }; } });
  const defs = {};
  for (const { t } of texts) {
    const re = /^[ \t]*#define[ \t]+(\w+)[ \t]+\(?[ \t]*([\w|() \t]+?)[ \t]*\)?[ \t]*(?:\/\/.*|\/\*.*)?$/gm;
    let m;
    while ((m = re.exec(t))) if (!defs[m[1]]) defs[m[1]] = m[2].trim();
  }
  const expand = (s, depth = 0) => String(s).split(/\s*\|\s*/).flatMap((tok) => {
    tok = tok.replace(/[()\s]/g, '');
    if (depth < 4 && defs[tok] && defs[tok] !== tok) return expand(defs[tok], depth + 1);
    return [tok];
  });
  const portOf = (s) => { const e = expand(s)[0] || ''; const m = e.match(/^GPIO([A-K])$/); return m ? m[1] : ''; };
  const labelOf = (tok) => { // LED_Pin / LED_PIN / KEY1_GPIO_PIN → LED / KEY1
    const m = String(tok).match(/^(\w+?)_?(GPIO_)?(PIN|Pin)$/);
    return m && !/^GPIO$/i.test(m[1]) ? m[1] : '';
  };
  const found = new Map();
  const add = (pin, row) => {
    const k = pin + '|' + (row.device || '');
    if (!found.has(k)) found.set(k, { mcu_pin: pin, device_pin: '', uncertain: !row.device, source: 'code', ...row });
  };
  for (const { f, t } of texts) {
    const rel = path.relative(dir, f).replace(/\\/g, '/');
    const base = path.basename(f).replace(/\.[ch]$/i, '');
    const fileDev = /^(main|gpio|bsp|board|sys|delay|usart|stm32\w*|system_\w*|misc|init|hal_\w*|config|common|it)$/i.test(base) ? '' : base.toUpperCase();
    const lineAt = (i) => t.slice(0, i).split('\n').length;
    // 标准库 / HAL：.GPIO_Pin = X; ... GPIO_Init(GPIOx, ...)
    const re = /(?:GPIO_Pin|\.Pin)\s*=\s*([^;]+);([\s\S]{0,700}?)\b(?:HAL_GPIO_Init|GPIO_Init)\s*\(\s*([\w]+)\s*,/g;
    let m;
    while ((m = re.exec(t))) {
      const port = portOf(m[3]);
      if (!port) continue;
      const mode = (m[2].match(/(?:GPIO_Mode|\.Mode)\s*=\s*(\w+)/) || [])[1] || '';
      const modeCn = /Out_PP|OUTPUT_PP/i.test(mode) ? '推挽输出' : /Out_OD|OUTPUT_OD/i.test(mode) ? '开漏输出' : /AF_PP|AF_OD|_AF_/i.test(mode) ? '复用功能' : /IPU|IPD|IN_FLOATING|INPUT|IT_/i.test(mode) ? '输入' : /AIN|ANALOG/i.test(mode) ? '模拟输入' : '';
      const raw = m[1].split('|').map((s) => s.trim());
      for (const r0 of raw) {
        const label = labelOf(r0);
        for (const tok of expand(r0)) {
          const n = tok.match(/^GPIO_(?:Pin|PIN)_(\d{1,2})$/);
          if (n) add('P' + port + n[1], { device: label || fileDev, mode: modeCn, at: `${rel}:${lineAt(m.index)}`, note: `代码 ${rel}:${lineAt(m.index)} 初始化${modeCn ? '为' + modeCn : ''}` });
          else if (/^GPIO_(Pin|PIN)_All$/.test(tok)) add('P' + port + '0~15', { device: label || fileDev, note: `代码 ${rel}:${lineAt(m.index)} 初始化整组引脚` });
        }
      }
    }
    // 51：sbit LED = P1^0;
    const r51 = /\bsbit\s+(\w+)\s*=\s*P([0-7])\s*\^\s*([0-7])\s*;/g;
    while ((m = r51.exec(t))) add(`P${m[2]}.${m[3]}`, { device: m[1], note: `代码 ${rel}:${lineAt(m.index)}（sbit ${m[1]}）` });
  }
  const rows = [...found.values()];
  rows.sort((a, b) => a.mcu_pin.localeCompare(b.mcu_pin, 'en', { numeric: true }));
  return { files: files.length, rows };
}

/* ================================================================== */
/* 合并                                                                */
/* ================================================================== */

/** 把新行并入已有接线表：完全相同的跳过；同一引脚不同器件的标为不确定并注明冲突 */
// 来源可信度：网表（原理图本身）> CubeMX > 用户填写 > 代码推断 > 开发板预设 > 识图
const RANK = { netlist: 6, ioc: 5, user: 4, user_confirmed: 4, code: 3, board: 2, vision: 1, ai_proposed: 1 };
const rankOf = (w) => RANK[w.source] || (w.uncertain ? 1 : 4);

function merge(existing, incoming) {
  const out = (existing || []).filter((w) => w.mcu_pin || w.device).map((w) => ({ ...w }));
  let added = 0, conflicts = 0, same = 0, covered = 0;
  const norm = (s) => String(s || '').toUpperCase().replace(/[\s（）()]/g, '');
  for (const r of incoming) {
    const pin = norm(r.mcu_pin);
    const hit = pin ? out.filter((w) => norm(w.mcu_pin) === pin) : [];
    if (hit.some((w) => !r.device || !w.device || norm(w.device).includes(norm(r.device)) || norm(r.device).includes(norm(w.device)))) {
      const w = hit.find((x) => !x.device && r.device);
      if (w) { Object.assign(w, { device: r.device, device_pin: w.device_pin || r.device_pin, note: w.note || r.note }); added++; } else same++;
      continue;
    }
    if (hit.length && hit.some((w) => rankOf(w) > rankOf(r))) { covered++; continue; } // 更可信的来源已经确定了这个引脚
    if (hit.length) {
      conflicts++;
      out.push({ ...r, uncertain: true, note: [r.note, `与已有的「${hit[0].device}」冲突，请确认`].filter(Boolean).join('；') });
    } else {
      out.push({ ...r });
      added++;
    }
  }
  return { wiring: out, added, conflicts, same: same + covered, covered };
}

module.exports = { parseNetlist, fromNetlist, builtinPinMap, cubemxPinMap, pinMapFor, fromIoc, fromCode, merge, pickMcu, pinNameOf };
