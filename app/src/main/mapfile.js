'use strict';
/**
 * Keil（armlink，AC5 / AC6）MAP 文件分析（总指令 5.5）
 * 读取：Flash / RAM 各区域的使用量和上限、各目标文件大小、最大的全局变量和函数、栈 / 堆大小。
 * 不支持 GCC（.map 格式不同），会明确提示。
 */
const fs = require('fs');
const path = require('path');

const SKIP_DIRS = new Set(['.git', 'node_modules', '.zcraft']);

/** 在工程目录里找最新的 .map 文件 */
function findMap(dir, depth = 4) {
  let best = null;
  const walk = (d, lv) => {
    if (lv > depth) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(p, lv + 1); continue; }
      if (!/\.map$/i.test(e.name)) continue;
      const st = fs.statSync(p);
      if (st.size < 200) continue;
      if (!best || st.mtimeMs > best.mtimeMs) best = { file: p, mtimeMs: st.mtimeMs, size: st.size };
    }
  };
  walk(dir, 0);
  return best;
}

const hex = (s) => parseInt(s, 16);

function parse(text) {
  if (!/ARM Linker|Image component sizes|Memory Map of the image/i.test(text)) {
    throw new Error(/Memory Configuration|\.text\s+0x/.test(text) ? '这是 GCC 生成的 MAP 文件，目前只支持 Keil（armlink）格式' : '无法识别的 MAP 文件格式');
  }
  const r = { linker: '', totals: {}, regions: [], objects: [], libraries: null, symbols: { data: [], code: [] }, stack: null, heap: null };
  const lk = text.match(/Product:\s*(.+)/) || text.match(/(ARM Linker[^\n]*)/);
  if (lk) r.linker = lk[1].trim();
  const tot = (re) => { const m = text.match(re); return m ? +m[1] : null; };
  r.totals = {
    ro: tot(/Total RO\s+Size \(Code \+ RO Data\)\s+(\d+)/),
    rw: tot(/Total RW\s+Size \(RW Data \+ ZI Data\)\s+(\d+)/),
    rom: tot(/Total ROM Size \(Code \+ RO Data \+ RW Data\)\s+(\d+)/),
  };
  // 加载区 / 执行区
  const regRe = /(Load|Execution) Region (\S+) \((?:Exec base|Base): (0x[0-9a-fA-F]+)(?:, Load base: 0x[0-9a-fA-F]+)?, Size: (0x[0-9a-fA-F]+), Max: (0x[0-9a-fA-F]+)/g;
  let m;
  while ((m = regRe.exec(text))) {
    const base = hex(m[3]);
    const kind = base >= 0x20000000 && base < 0x40000000 ? 'ram' : base < 0x20000000 ? 'flash' : 'other';
    r.regions.push({ type: m[1] === 'Load' ? 'load' : 'exec', name: m[2], base: m[3], size: hex(m[4]), max: hex(m[5]), kind, pct: hex(m[5]) ? +(100 * hex(m[4]) / hex(m[5])).toFixed(1) : null });
  }
  // 栈 / 堆（启动文件里的 STACK / HEAP 段）
  const sh = (name) => {
    const mm = text.match(new RegExp(`0x[0-9a-fA-F]{8}\\s+(?:(?:0x[0-9a-fA-F]{8}|-)\\s+)?(0x[0-9a-fA-F]+)\\s+Zero\\s+RW\\s+\\d+\\s+${name}\\s+(\\S+)`));
    return mm ? { size: hex(mm[1]), object: mm[2] } : null;
  };
  r.stack = sh('STACK');
  r.heap = sh('HEAP');
  // 目标文件大小表
  const comp = text.indexOf('Image component sizes');
  if (comp >= 0) {
    const sec = text.slice(comp);
    const rowRe = /^\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/gm;
    let inLib = false;
    for (const ln of sec.split('\n')) {
      if (/Library Member Name|Library Name/.test(ln)) inLib = true;
      if (/Grand Totals|ELF Image Totals/.test(ln)) break;
      const mm = /^\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(ln);
      if (!mm || /Totals|Padding|Object Name/.test(mm[7])) {
        const lt = /^\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+Library Totals/.exec(ln);
        if (lt) r.libraries = { code: +lt[1], ro: +lt[3], rw: +lt[4], zi: +lt[5] };
        continue;
      }
      if (!inLib) r.objects.push({ name: mm[7], code: +mm[1], ro: +mm[3], rw: +mm[4], zi: +mm[5], flash: +mm[1] + +mm[3] + +mm[4], ram: +mm[4] + +mm[5] });
    }
    void rowRe;
  }
  // 全局符号表：名字  地址  类型  大小  目标文件(段)
  const symStart = text.indexOf('Global Symbols');
  if (symStart >= 0) {
    const sec = text.slice(symStart, text.indexOf('Memory Map of the image') > symStart ? text.indexOf('Memory Map of the image') : undefined);
    const symRe = /^\s{4}(\S+)\s+(0x[0-9a-fA-F]{8})\s+(Data|Thumb Code|ARM Code)\s+(\d+)\s+(\S+)/gm;
    while ((m = symRe.exec(sec))) {
      const s = { name: m[1], addr: m[2], size: +m[4], object: m[5].replace(/\(.*/, '') };
      if (m[3] === 'Data' && hex(m[2]) >= 0x20000000) r.symbols.data.push(s);
      else if (m[3] !== 'Data') r.symbols.code.push(s);
    }
    r.symbols.data.sort((a, b) => b.size - a.size).splice(15);
    r.symbols.code.sort((a, b) => b.size - a.size).splice(15);
  }
  r.objects.sort((a, b) => b.flash - a.flash);
  // 汇总
  const flash = r.regions.find((x) => x.type === 'load' && x.kind === 'flash');
  const rams = r.regions.filter((x) => x.type === 'exec' && x.kind === 'ram');
  r.summary = {
    flash: flash ? { used: flash.size, max: flash.max, pct: flash.pct } : r.totals.rom != null ? { used: r.totals.rom, max: null, pct: null } : null,
    ram: rams.length ? { used: rams.reduce((a, x) => a + x.size, 0), max: rams.reduce((a, x) => a + x.max, 0) } : r.totals.rw != null ? { used: r.totals.rw, max: null } : null,
  };
  if (r.summary.ram && r.summary.ram.max) r.summary.ram.pct = +(100 * r.summary.ram.used / r.summary.ram.max).toFixed(1);
  // 提示
  const tips = [];
  if (r.summary.flash && r.summary.flash.pct > 90) tips.push({ level: 'warning', msg: `Flash 已用 ${r.summary.flash.pct}%，接近上限。可以关闭调试信息以外的未用代码、把大常量表改小，或换更大容量的芯片。` });
  if (r.summary.ram && r.summary.ram.pct > 85) tips.push({ level: 'warning', msg: `RAM 已用 ${r.summary.ram.pct}%（包含栈和堆）。剩余空间太少时容易栈溢出，表现为莫名其妙的 HardFault 或变量被改。` });
  if (r.stack && r.stack.size < 0x400) tips.push({ level: 'info', msg: `栈只有 ${r.stack.size} 字节。函数里有较大的局部数组、用了 printf / sprintf 浮点格式时建议调到 0x800 以上（启动文件里的 Stack_Size）。` });
  const bigLocal = r.symbols.data.find((s) => s.size >= 2048);
  if (bigLocal) tips.push({ level: 'info', msg: `最大的全局变量是 ${bigLocal.name}（${bigLocal.size} 字节，来自 ${bigLocal.object}）。` });
  const printfObj = r.objects.concat([]).find((o) => /printf/i.test(o.name));
  if (printfObj && printfObj.flash > 4000) tips.push({ level: 'info', msg: '工程里用了完整版 printf，比较占 Flash。可以在 Keil 里勾选 Use MicroLIB 减小体积。' });
  r.tips = tips;
  return r;
}

function analyze(projectDir, mapFile) {
  const f = mapFile ? { file: mapFile, mtimeMs: fs.statSync(mapFile).mtimeMs } : findMap(projectDir);
  if (!f) return { ok: false, error: '没有找到 .map 文件。请先用 Keil 编译一次（Keil 默认会在 Listings 或 Objects 目录生成 MAP 文件）。' };
  const res = parse(fs.readFileSync(f.file, 'latin1'));
  // 新旧判断：MAP 比源码旧 → 可能不是最新编译结果
  let newestSrc = 0;
  const walk = (d, lv) => {
    if (lv > 4) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !/^(Objects|Listings|OBJ|Output|build)$/i.test(e.name)) walk(p, lv + 1); }
      else if (/\.(c|h|cpp|s)$/i.test(e.name)) newestSrc = Math.max(newestSrc, fs.statSync(p).mtimeMs);
    }
  };
  walk(projectDir, 0);
  return { ok: true, file: path.relative(projectDir, f.file), mapTime: f.mtimeMs, stale: newestSrc > f.mtimeMs + 2000, ...res };
}

module.exports = { findMap, parse, analyze };
