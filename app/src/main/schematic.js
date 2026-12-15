'use strict';
/**
 * AI 查原理图（1.14.0，改造计划第 3 条）
 *
 * 原理图连接关系的来源（都是确定性解析，不靠识图，所以 DeepSeek 这种不能看图的模型也能用）：
 *   - EDA 网表：Altium / Protel、嘉立创 EDA（Protel2 / PADS）、PADS ASCII、KiCad（沿用 wiringsrc.js 的解析）
 *   - Altium 的 Smart PDF：读 PDF 书签里的 Components / Nets / Pins 结构（Altium 导出 Smart PDF 时勾选
 *     "Additional Bookmarks"会生成），不读图形；普通 PDF、扫描件明确拒绝。
 * 解析结果保存在项目的 .zcraft/schematic.json，AI 用 schematic_query 查询：
 *   "LED 接在哪个脚""R68 连到哪""PA9 接了什么"——找出相关的主控引脚，穿过串联电阻 / 电感 / 磁珠 / 0 欧 / 跳线追到真正的器件，
 *   标出上拉 / 下拉。只读，不改接线表（接线表仍然由用户确认）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WS = require('./wiringsrc');

const POWER_RE = /^(\+?\d+(\.\d+)?V\d*|\+?\d+V\d+|V(CC|DD|SS|EE|BAT|IN|USB|BUS|DDA|SSA|REF\+?|REF-?|DD_?\d*|SS_?\d*)\w*|A?GND\w*|D?GND\w*|PGND|EARTH|3V3\w*|5V\w*|12V\w*|POWER)$/i;
const GND_RE = /^(A?GND|D?GND|PGND|VSS\w*|EARTH|0V)\w*$/i;
/** 串联元件：两脚、不改变信号的——电阻、电感、磁珠、跳线 / 焊盘桥、0 欧 */
const SERIES_RE = /^(R|RN|L|FB|JP|SB|J0|ZR)\d/i;
const STORE = (root) => path.join(root, '.zcraft', 'schematic.json');

const norm = (s) => String(s || '').toUpperCase().replace(/[\s_\-./()（）]+/g, '');
const netNameOf = (n) => String(n.name || '').replace(/^\//, '');
/** 按词匹配：查询是一个词时，名称里有一个词等于它或以它开头（3 个字符以上）；查询是多个词时整体包含。避免 LED 匹配到 OLED */
function hit(name, term) {
  const qt = String(term || '').toUpperCase().split(/[^A-Z0-9\u4e00-\u9fa5]+/).filter(Boolean);
  if (!qt.length) return false;
  if (qt.length > 1) return norm(name).includes(norm(term));
  const q = qt[0];
  return String(name || '').toUpperCase().split(/[^A-Z0-9\u4e00-\u9fa5]+/).some((t) => t === q || (q.length >= 3 && t.startsWith(q)));
}

/* ================================================================== */
/* Altium Smart PDF（书签）                                            */
/* ================================================================== */

/** 解析书签记录（纯函数，便于测试）：records = [[路径数组], ...] → { comps, nets } */
function parseOutlineRecords(records) {
  let rows = records.filter((r) => r && r.length);
  // 只看 Schematic(...) 根下面的（Assembly Drawings 等 PCB 书签里也有 Components）
  const roots = new Set(rows.map((r) => r[0]).filter((t) => /^schematic\(/i.test(t)));
  if (roots.size) rows = rows.filter((r) => roots.has(r[0]));
  const after = (r, branch) => { const i = r.findIndex((t) => t.toLowerCase() === branch.toLowerCase()); return i < 0 ? null : r.slice(i + 1); };
  const comps = new Map();
  for (const r of rows) {
    const t = after(r, 'Components');
    if (!t || !t.length) continue;
    const ref = t[0];
    if (!comps.has(ref)) comps.set(ref, new Set());
    if (t.length > 1) {
      const pin = t[1].startsWith(ref) ? t[1].slice(ref.length).replace(/^[-. :/_]+/, '') : t[1];
      if (pin) comps.get(ref).add(pin);
    }
  }
  const refs = [...comps.keys()].sort((a, b) => b.length - a.length);
  const split = (label) => { for (const ref of refs) if (label.startsWith(ref)) { const pin = label.slice(ref.length).replace(/^[-. :/_]+/, ''); if (pin) return { ref, pin }; } return null; };
  const nets = new Map();
  for (const r of rows) {
    const t = after(r, 'Nets');
    if (!t || t.length < 3 || t[1].toLowerCase() !== 'pins') continue;
    const m = split(t[2]);
    if (!m) continue;
    if (!nets.has(t[0])) nets.set(t[0], new Map());
    nets.get(t[0]).set(m.ref + '\u0000' + m.pin, m);
  }
  return {
    format: 'Altium Smart PDF',
    comps: [...comps.keys()].map((ref) => ({ ref, value: '', footprint: '', pins: [...comps.get(ref)] })),
    nets: [...nets.entries()].map(([name, m]) => ({ name, nodes: [...m.values()].map((x) => ({ ref: x.ref, pin: x.pin, pinName: '' })) })),
  };
}

/** 读 PDF 书签（pdf.js，不执行 PDF 里的脚本） */
async function pdfOutline(buf) {
  const { pathToFileURL } = require('url');
  const dir = path.join(__dirname, '..', 'renderer', 'vendor', 'pdfjs');
  const pdfjs = await import(pathToFileURL(path.join(dir, 'pdf.min.mjs')).href);
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(dir, 'pdf.worker.min.mjs')).href;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  try {
    const ol = await doc.getOutline();
    const out = [];
    const walk = (items, prefix) => { for (const it of items || []) { const p = [...prefix, String(it.title || '').trim()]; out.push(p); walk(it.items, p); } };
    walk(ol || [], []);
    return { records: out, pages: doc.numPages };
  } finally { doc.destroy(); }
}

async function parseSmartPdf(buf) {
  if (!buf || buf.slice(0, 5).toString('latin1') !== '%PDF-') throw new Error('这不是 PDF 文件');
  const { records, pages } = await pdfOutline(buf);
  const r = parseOutlineRecords(records);
  if (!r.comps.length || !r.nets.length) {
    const e = new Error('这个 PDF 里没有原理图连接信息（不是 Altium 的 Smart PDF，或导出时没有勾选"Additional Bookmarks → Nets / Components / Pins"）。普通 PDF 和扫描件读不出连接关系：请导出网表（Altium 选 Protel 格式，嘉立创 EDA 选 PADS 或 Protel2，KiCad 选 KiCad 格式）。');
    e.code = 'not_smart_pdf';
    throw e;
  }
  r.pages = pages;
  return r;
}

/* ================================================================== */
/* 读取、保存                                                          */
/* ================================================================== */

/** 解析文件（网表文本或 Smart PDF） */
async function parseFile(buf, filename) {
  if (/\.pdf$/i.test(filename || '') || buf.slice(0, 5).toString('latin1') === '%PDF-') return parseSmartPdf(buf);
  const txt = decodeText(buf);
  return WS.parseNetlist(txt, filename);
}

function decodeText(buf) {
  const u = buf.toString('utf8');
  if (!/�/.test(u)) return u;
  try { return new TextDecoder('gbk').decode(buf); } catch { return buf.toString('latin1'); }
}

function save(root, parsed, { file = '', sha256 = '' } = {}) {
  const f = STORE(root);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const data = { version: 1, format: parsed.format, source: file, sha256, imported_at: Date.now(), comps: parsed.comps.map((c) => ({ ref: c.ref, value: c.value || '', footprint: c.footprint || '' })), nets: parsed.nets.map((n) => ({ name: netNameOf(n), nodes: n.nodes.map((x) => ({ ref: x.ref, pin: String(x.pin), pinName: x.pinName || '' })) })) };
  fs.writeFileSync(f, JSON.stringify(data));
  return data;
}

function load(root) {
  try { return JSON.parse(fs.readFileSync(STORE(root), 'utf8')); } catch { return null; }
}

/** 项目文件夹里可能是原理图来源的文件（网表、PDF），最多 20 个 */
function candidates(root) {
  const out = [];
  const walk = (d, depth) => {
    if (depth > 4 || out.length >= 40) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || /^(node_modules|build|Debug|Release|Objects|Listings|Drivers|Middlewares)$/i.test(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/\.(net|asc|xml|pdf)$/i.test(e.name)) {
        let kind = /\.pdf$/i.test(e.name) ? 'pdf' : 'netlist';
        if (/\.xml$/i.test(e.name)) { try { const head = fs.readFileSync(p, 'utf8').slice(0, 2000); if (!/<export|kicad/i.test(head)) continue; } catch { continue; } }
        out.push({ file: path.relative(root, p).split(path.sep).join('/'), kind, size: fs.statSync(p).size });
      }
    }
  };
  walk(root, 0);
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'netlist' ? -1 : 1)).slice(0, 20);
}

/** 导入：项目内的文件 → 解析 → 保存 */
async function importFile(root, rel) {
  const abs = path.resolve(root, rel);
  const r = path.relative(path.resolve(root), abs);
  if (!r || r.startsWith('..') || path.isAbsolute(r)) throw new Error('只能读取项目文件夹里的原理图文件');
  if (!fs.existsSync(abs)) throw new Error('没有找到文件：' + rel);
  const buf = fs.readFileSync(abs);
  if (buf.length > 60 * 1024 * 1024) throw new Error('文件太大（超过 60 MB）');
  const parsed = await parseFile(buf, abs);
  return save(root, parsed, { file: r.split(path.sep).join('/'), sha256: crypto.createHash('sha256').update(buf).digest('hex') });
}

/* ================================================================== */
/* 查询                                                                */
/* ================================================================== */

class Model {
  constructor(data, { mcu = '', mcuRef = '' } = {}) {
    this.data = data;
    this.byRef = Object.fromEntries(data.comps.map((c) => [c.ref, c]));
    this.netsOf = {};
    for (const n of data.nets) for (const nd of n.nodes) (this.netsOf[nd.ref] = this.netsOf[nd.ref] || []).push({ net: n, node: nd });
    const parsedLike = { comps: data.comps, nets: data.nets };
    this.mcu = mcuRef ? data.comps.find((c) => c.ref === mcuRef) || null : WS.pickMcu(parsedLike, mcu);
    if (!this.mcu) {
      // Smart PDF 没有元件型号：取连接网络最多的 U 开头的元件（至少 3 个网络）
      const cnt = (ref) => (this.netsOf[ref] || []).length;
      const us = data.comps.filter((c) => /^U\d/i.test(c.ref) && cnt(c.ref) >= 3).sort((a, b) => cnt(b.ref) - cnt(a.ref));
      this.mcu = us[0] || null;
      this.mcuGuessed = !!this.mcu;
    }
    const pm = (this.mcu && (WS.pinMapFor(mcu || this.mcu.value) || WS.pinMapFor(this.mcu.value))) || null;
    this.pinMap = pm ? pm.map : null;
    this.pinMapSource = pm ? pm.source : '';
  }

  label(ref) {
    const c = this.byRef[ref];
    const v = c && String(c.value || '').trim();
    return v && v.toUpperCase() !== ref.toUpperCase() ? `${ref}（${v}）` : ref;
  }

  pinName(node, net) {
    try { return WS.pinNameOf(node, netNameOf(net), this.pinMap) || ''; } catch { return ''; }
  }

  /** 两脚串联元件的另一端网络 */
  otherSide(ref, fromNet) {
    const ps = this.netsOf[ref] || [];
    if (ps.length !== 2) return null;
    const o = ps.find((x) => x.net !== fromNet);
    return o ? o.net : null;
  }

  /**
   * 从一个网络出发，列出连接的器件；串联元件穿过去（最多 3 级），接到电源 / 地的串联电阻标成上拉 / 下拉。
   * 返回 { direct: [...], endpoints: [...], pulls: [...] }
   */
  trace(net, exceptRef) {
    const endpoints = [], pulls = [], direct = [];
    const seen = new Set([net]);
    const walk = (n, via, depth, fromRef) => {
      for (const nd of n.nodes) {
        if (nd.ref === exceptRef || nd.ref === fromRef) continue;
        if (depth === 0) direct.push(`${this.label(nd.ref)}.${nd.pin}${nd.pinName ? '（' + nd.pinName + '）' : ''}`);
        if (SERIES_RE.test(nd.ref)) {
          const o = this.otherSide(nd.ref, n);
          if (o && POWER_RE.test(netNameOf(o))) { pulls.push(`${GND_RE.test(netNameOf(o)) ? '下拉' : '上拉'}：经 ${this.label(nd.ref)} 接 ${netNameOf(o)}`); continue; }
          if (o && !seen.has(o) && depth < 3) { seen.add(o); walk(o, [...via, this.label(nd.ref)], depth + 1, nd.ref); continue; }
        }
        endpoints.push({ ref: nd.ref, pin: nd.pin, pinName: nd.pinName || '', label: this.label(nd.ref), via: via.slice(), net: netNameOf(n) });
      }
    };
    if (POWER_RE.test(netNameOf(net))) return { direct: [], endpoints: [], pulls: [] };   // 电源 / 地网络连着很多器件，不逐个列出
    walk(net, [], 0, null);
    return { direct, endpoints, pulls };
  }

  /** 主控的每个引脚：引脚号、引脚名、网络、追到的器件 */
  mcuPins() {
    if (!this.mcu) return [];
    const out = [];
    for (const { net, node } of this.netsOf[this.mcu.ref] || []) {
      const t = this.trace(net, this.mcu.ref);
      out.push({ pin: node.pin, name: this.pinName(node, net), net: netNameOf(net), power: POWER_RE.test(netNameOf(net)), ...t });
    }
    const key = (p) => { const m = /^P([A-K])(\d{1,2})$/.exec(p.name); return m ? m[1].charCodeAt(0) * 100 + Number(m[2]) : 99999 + (Number(p.pin) || 0); };
    return out.sort((a, b) => key(a) - key(b));
  }

  /** 按关键词查：引脚号 / 引脚名 / 网络名 / 元件位号 / 元件型号（3 个字符以上） */
  query(q) {
    const terms = String(q || '').split(/[,，;；]+|\s{2,}/).map((s) => s.trim()).filter(Boolean);
    const pins = this.mcuPins();
    const hits = new Map();
    const unmatched = [];
    for (const term of terms) {
      const T = norm(term);
      const numeric = /^\d+$/.test(term);
      let found = 0;
      for (const p of pins) {
        const refs = [...p.endpoints.map((e) => e.ref), ...p.direct.map((d) => d.split(/[.（]/)[0])];
        const vals = p.endpoints.map((e) => this.byRef[e.ref] ? this.byRef[e.ref].value : '');
        const viaRefs = p.endpoints.flatMap((e) => e.via.map((v) => v.split('（')[0]));
        const pullRefs = p.pulls.map((x) => (/经 (\S+?)(（| 接)/.exec(x) || [])[1]).filter(Boolean);
        const ok = numeric ? p.pin === term
          : norm(p.name) === T || hit(p.net, term) || refs.some((r) => norm(r) === T) || viaRefs.some((r) => norm(r) === T) || pullRefs.some((r) => norm(r) === T)
            || (T.length >= 3 && vals.some((v) => hit(v, term))) || p.endpoints.some((e) => hit(e.net, term));
        if (ok) { hits.set(p.pin, p); found++; }
      }
      // 没连到主控的元件 / 网络也给出它自己的连接
      if (!found) {
        const comp = this.data.comps.find((c) => norm(c.ref) === T);
        if (comp) { unmatched.push({ term, component: this.label(comp.ref), nets: (this.netsOf[comp.ref] || []).map((x) => `${x.node.pin} 脚 → ${netNameOf(x.net)}`) }); continue; }
        const net = this.data.nets.find((n) => norm(netNameOf(n)) === T) || this.data.nets.find((n) => hit(netNameOf(n), term));
        if (net) { unmatched.push({ term, net: netNameOf(net), members: net.nodes.map((nd) => `${this.label(nd.ref)}.${nd.pin}`) }); continue; }
        unmatched.push({ term, none: true });
      }
    }
    return { pins: [...hits.values()], other: unmatched };
  }
}

function fmtPin(p) {
  const head = `${p.name || '引脚 ' + p.pin}（第 ${p.pin} 脚）网络 ${p.net || '（无名）'}`;
  if (p.power) return head + '：电源 / 地';
  const ends = p.endpoints.map((e) => `${e.label}.${e.pin}${e.pinName ? '（' + e.pinName + '）' : ''}${e.via.length ? `（经 ${e.via.join(' → ')}，网络 ${e.net}）` : ''}`);
  return head + '：' + (ends.length ? '→ ' + ends.join('；') : '没有接其他器件') + (p.pulls.length ? '；' + p.pulls.join('；') : '');
}

module.exports = { parseOutlineRecords, parseSmartPdf, parseFile, save, load, candidates, importFile, Model, fmtPin, STORE, SERIES_RE };
