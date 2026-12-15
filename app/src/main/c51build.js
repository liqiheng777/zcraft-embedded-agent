'use strict';
/**
 * 1.11.0：51 单片机（STC / AT89）编译与下载
 *
 * 编译：
 *   - 装了 Keil C51 的电脑仍然用 Keil（keil_build），这里不处理；
 *   - 没有 Keil 时用 51 适配包里的 SDCC。用户的代码通常是 Keil C51 写法（sfr / sbit / bit / code / xdata / interrupt / using、
 *     <reg52.h> / <intrins.h>），编译前把工程复制到 build/zcraft-c51/src 并转换成 SDCC 写法，行号保持不变，报错能对回原文件；
 *     用户的源文件不改动。
 * 下载：STC 系列用 stcgal（串口 ISP，需要冷启动：提示用户给单片机断电再上电）。AT89S 系列需要 ISP 编程器，暂不支持。
 * 不依赖 Electron，便于单元测试。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

/* ------------------------------------------------------------------ */
/* 芯片                                                               */
/* ------------------------------------------------------------------ */
const CHIPS = [
  // re, 名称, Flash KB, 片内 RAM（含 XRAM 的扩展部分，字节）, stcgal 协议, 说明
  [/^STC89C5[1-8]|^STC89LE5|^STC89C52RC/i, 'STC89C52RC', 8, 256, 'stc89', 'STC89 系列：下载时需要冷启动'],
  [/^STC89C516|^STC89C58|^STC89C54/i, 'STC89C516RD', 62, 1024, 'stc89', 'STC89 系列：下载时需要冷启动'],
  [/^STC12C5A\d+S2/i, 'STC12C5A60S2', 60, 1024, 'stc12', 'STC12 系列'],
  [/^STC12C/i, 'STC12', 30, 512, 'stc12', 'STC12 系列'],
  [/^STC15W4K/i, 'STC15W4K32S4', 32, 3840, 'stc15', 'STC15W 系列'],
  [/^STC15F2K|^STC15L2K|^STC15W/i, 'STC15F2K60S2', 60, 1792, 'stc15', 'STC15 系列'],
  [/^IAP15|^STC15/i, 'STC15', 60, 1792, 'stc15', 'STC15 系列'],
  [/^STC8H8K/i, 'STC8H8K64U', 64, 8192, 'stc8', 'STC8H 系列'],
  [/^STC8H/i, 'STC8H1K08', 8, 1024, 'stc8', 'STC8H 系列'],
  [/^STC8G/i, 'STC8G1K08', 8, 1024, 'stc8', 'STC8G 系列'],
  [/^STC8A/i, 'STC8A8K64S4A12', 64, 8192, 'stc8', 'STC8A 系列'],
  [/^STC/i, 'STC', 8, 256, 'auto', 'STC 单片机'],
  [/^AT89S5[12]|^AT89C5[12]|^AT89/i, 'AT89S52', 8, 0, null, 'AT89 系列需要 ISP 编程器（USBasp 等）下载，ZCraft 暂不支持'],
  [/^(8051|8052|51|C51)$/i, '8052', 8, 0, null, '通用 8051'],
];
function chipInfo(mcu) {
  const m = String(mcu || '').toUpperCase().replace(/\s+/g, '');
  for (const [re, name, flashKB, xram, proto, note] of CHIPS) if (re.test(m)) return { name, part: m, flashKB, xram, proto, note };
  return null;
}

/* ------------------------------------------------------------------ */
/* Keil C51 → SDCC 转换（逐行，保持行号）                              */
/* ------------------------------------------------------------------ */
// 标准 8051 / 8052 SFR 地址（用于解析 sbit X = P1^0 这类写法）
const STD_SFR = { P0: 0x80, SP: 0x81, DPL: 0x82, DPH: 0x83, PCON: 0x87, TCON: 0x88, TMOD: 0x89, TL0: 0x8A, TL1: 0x8B, TH0: 0x8C, TH1: 0x8D, P1: 0x90, SCON: 0x98, SBUF: 0x99, P2: 0xA0, IE: 0xA8, P3: 0xB0, IP: 0xB8, T2CON: 0xC8, T2MOD: 0xC9, RCAP2L: 0xCA, RCAP2H: 0xCB, TL2: 0xCC, TH2: 0xCD, PSW: 0xD0, ACC: 0xE0, B: 0xF0 };
const KW = { data: '__data', idata: '__idata', xdata: '__xdata', pdata: '__pdata', code: '__code', bdata: '__data', bit: '__bit', reentrant: '__reentrant' };

/** 去掉字符串和注释后再做替换：把一行拆成 [代码, 非代码] 片段 */
function splitCode(line, state) {
  const parts = []; let i = 0; let cur = ''; let inCode = !state.inComment;
  const push = (code) => { if (cur) parts.push({ code, text: cur }); cur = ''; };
  while (i < line.length) {
    if (state.inComment) {
      const e = line.indexOf('*/', i);
      if (e < 0) { cur += line.slice(i); i = line.length; break; }
      cur += line.slice(i, e + 2); i = e + 2; state.inComment = false; push(false); continue;
    }
    const two = line.slice(i, i + 2);
    if (two === '/*') { push(true); state.inComment = true; cur = '/*'; i += 2; continue; }
    if (two === '//') { push(true); cur = line.slice(i); i = line.length; push(false); break; }
    const ch = line[i];
    if (ch === '"' || ch === "'") {
      push(true);
      let j = i + 1;
      while (j < line.length && line[j] !== ch) j += line[j] === '\\' ? 2 : 1;
      cur = line.slice(i, j + 1); i = j + 1; push(false); continue;
    }
    cur += ch; i++;
  }
  if (cur) parts.push({ code: !state.inComment, text: cur });
  void inCode;
  return parts;
}

function num(s) { const t = String(s).trim(); return /^0x/i.test(t) ? parseInt(t, 16) : /h$/i.test(t) ? parseInt(t.slice(0, -1), 16) : parseInt(t, 10); }

/**
 * 转换一份源码。sfrs：已知 SFR 名 → 地址（会把这里新看到的 sfr 加进去）。
 * 返回 { text, isrs: [原型], notes: [说明], errors: [{ line, message }] }
 */
function convert(src, sfrs = { ...STD_SFR }) {
  const lines = src.split(/\r?\n/);
  const out = []; const isrs = []; const notes = new Set(); const errors = [];
  const state = { inComment: false, inAsm: false };
  lines.forEach((raw, idx) => {
    const ln = idx + 1;
    // #pragma asm / endasm → __asm / __endasm;
    if (/^\s*#\s*pragma\s+asm\b/i.test(raw)) { state.inAsm = true; out.push('__asm'); return; }
    if (/^\s*#\s*pragma\s+endasm\b/i.test(raw)) { state.inAsm = false; out.push('__endasm;'); return; }
    if (state.inAsm) { out.push(raw); return; }
    if (/^\s*#\s*pragma\b/i.test(raw) && !state.inComment) { notes.add('已忽略 Keil 专用的 #pragma（如 SMALL / OT / NOAREGS），SDCC 用命令行参数控制'); out.push('// ' + raw.trim()); return; }
    let parts = splitCode(raw, state);
    let line = parts.map((p) => {
      if (!p.code) return p.text;
      let t = p.text;
      // sfr / sfr16
      t = t.replace(/\bsfr16\s+(\w+)\s*=\s*(0x[0-9a-f]+|\d+|[0-9a-f]+h)\s*;/gi, (m, n, a) => { const lo = num(a); sfrs[n] = lo; return `__sfr16 __at(0x${(((lo + 1) << 8) | lo).toString(16).toUpperCase()}) ${n};`; });
      t = t.replace(/\bsfr\s+(\w+)\s*=\s*(0x[0-9a-f]+|\d+|[0-9a-f]+h)\s*;/gi, (m, n, a) => { const v = num(a); sfrs[n] = v; return `__sfr __at(0x${v.toString(16).toUpperCase()}) ${n};`; });
      // sbit X = P1^0; / sbit X = 0x90^3; / sbit X = 0x93;
      t = t.replace(/\bsbit\s+(\w+)\s*=\s*([\w]+)\s*(?:\^\s*(\w+))?\s*;/g, (m, n, base, bitno) => {
        let addr = /^(0x[0-9a-f]+|\d+|[0-9a-f]+h)$/i.test(base) ? num(base) : sfrs[base];
        if (addr === undefined) { errors.push({ line: ln, message: `sbit ${n}：不认识的特殊功能寄存器 ${base}（请先用 sfr 定义它，或包含芯片头文件）` }); return m; }
        if (bitno !== undefined) {
          if (addr % 8 !== 0 && addr >= 0x80) { errors.push({ line: ln, message: `sbit ${n}：${base}（0x${addr.toString(16)}）不能按位寻址` }); return m; }
          addr += num(bitno);
        }
        sfrs[n] = addr;
        return `__sbit __at(0x${addr.toString(16).toUpperCase()}) ${n};`;
      });
      // 中断函数：void isr(void) interrupt 1 using 2
      t = t.replace(/\binterrupt\s+(\d+)(\s+using\s+(\d+))?/g, (m, v, u, r) => `__interrupt(${v})${u ? ` __using(${r})` : ''}`);
      t = t.replace(/\busing\s+(\d+)/g, '__using($1)');
      // 绝对地址变量：xdata unsigned char buf[4] _at_ 0x1000;
      t = t.replace(/^(\s*)(.*?)\s+_at_\s+(0x[0-9a-f]+|\d+)\s*;/i, (m, sp, decl, a) => `${sp}__at(${a}) ${decl};`);
      // 存储类型关键字
      t = t.replace(/(^|[^.\w>])(data|idata|xdata|pdata|code|bdata|bit|reentrant)\b(?!\s*[.(\[=])/g, (m, pre, kw) => pre + KW[kw]);
      t = t.replace(/\b(small|compact|large)\s*(?=[;{)]|$)/g, (m, kw) => { notes.add('已忽略函数的存储模式说明（small / large），整体使用 --model-small'); return ''; });
      // Keil 的 putchar 原型
      t = t.replace(/\bchar\s+putchar\s*\(\s*char\s+(\w+)\s*\)/g, 'int putchar(int $1)');
      return t;
    }).join('');
    const isr = line.match(/^\s*((?:static\s+)?void\s+\w+\s*\(\s*(?:void)?\s*\)\s*__interrupt\(\d+\)(?:\s*__using\(\d+\))?)/);
    if (isr) isrs.push(isr[1].replace(/^static\s+/, '') + ';');
    out.push(line);
  });
  return { text: out.join('\n'), isrs, notes: [...notes], errors };
}

/* ------------------------------------------------------------------ */
/* 编译                                                               */
/* ------------------------------------------------------------------ */
const SKIP = /^(\.git|\.zcraft|node_modules|build|Objects|Listings|out|dist)$/i;
function scan(root) {
  const c = []; const h = [];
  const walk = (d, depth) => {
    if (depth > 6) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP.test(e.name)) walk(p, depth + 1); }
      else if (/\.c$/i.test(e.name)) c.push(p);
      else if (/\.h$/i.test(e.name)) h.push(p);
    }
  };
  walk(root, 0);
  return { c: c.sort(), h: h.sort() };
}

function run(exe, args, { cwd, timeout = 120000, env } = {}) {
  return new Promise((resolve) => {
    execFile(exe, args, { cwd, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: env || process.env }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err && typeof err.code !== 'number' ? String(err.message || err) : '' });
    });
  });
}

const DIAG = /^(.*?):(\d+):\s*(?:(error|warning)\s*(\d+)?\s*:?\s*|syntax error:?\s*)(.*)$/i;
function parseDiag(text, mapFile) {
  const list = []; const seen = new Set();
  for (const l of String(text).split(/\r?\n/)) {
    const m = l.match(DIAG);
    if (!m) {
      if (/\?ASlink-Warning-Undefined Global '?(\w+)'?/.test(l)) list.push({ severity: 'error', file: '', line: null, kind: 'link', message: '链接错误：找不到 ' + l.match(/Undefined Global '?(\w+)'?/)[1].replace(/^_/, '') + ' 的定义' });
      else if (/(Insufficient|exceeds|overflow).*(space|memory|ROM|RAM|DSEG|ISEG|code)/i.test(l)) list.push({ severity: 'error', file: '', line: null, kind: 'link', message: '内存或程序空间不够：' + l.trim() });
      continue;
    }
    const sev = /warning/i.test(m[3] || '') ? 'warning' : 'error';
    const d = { severity: sev, file: mapFile(m[1]), line: +m[2], column: null, message: (m[5] || '').trim() };
    const k = [d.severity, d.file, d.line, d.message].join('|');
    if (!seen.has(k)) { seen.add(k); list.push(d); }
  }
  return list;
}

/**
 * 编译。sdccDir：适配包里的 sdcc 目录（含 bin/、include/、lib/）；incDir：ZCraft 提供的 Keil 兼容头文件（reg52.h、intrins.h 等）
 */
async function build({ root, mcu, sdccDir, incDir }) {
  const t0 = Date.now();
  const chip = chipInfo(mcu) || { name: mcu || '8052', flashKB: 8, xram: 0, proto: 'auto' };
  const exe = path.join(sdccDir || '', 'bin', process.platform === 'win32' ? 'sdcc.exe' : 'sdcc');
  if (!sdccDir || !fs.existsSync(exe)) return { ok: false, backend: 'sdcc', need_pack: 'c51', message: '编译 51 单片机需要先安装"51 单片机适配包"（SDCC 编译器和 STC 下载工具，约 20 MB）。请调用 chip_pack_install 申请安装；已经装了 Keil C51 的话，也可以用 keil_build 编译。' };
  const sc = scan(root);
  if (!sc.c.length) return { ok: false, backend: 'sdcc', message: '项目文件夹里没有找到 .c 源文件。' };
  const out = path.join(root, 'build', 'zcraft-c51');
  const srcOut = path.join(out, 'src'); const obj = path.join(out, 'obj');
  fs.rmSync(srcOut, { recursive: true, force: true }); fs.rmSync(obj, { recursive: true, force: true });
  fs.mkdirSync(obj, { recursive: true });
  // 先转换头文件（收集 sfr 定义），再转换 .c
  const sfrs = { ...STD_SFR };
  // ZCraft 提供的 Keil 兼容头文件（reg52.h、intrins.h、STC89C5xRC.H…）也是 Keil 写法：一起转换到 build/zcraft-c51/inc
  const incOut = path.join(out, 'inc');
  fs.rmSync(incOut, { recursive: true, force: true }); fs.mkdirSync(incOut, { recursive: true });
  for (const f of (incDir && fs.existsSync(incDir) ? fs.readdirSync(incDir) : []).filter((x) => /\.h$/i.test(x))) {
    try { fs.writeFileSync(path.join(incOut, f), convert(fs.readFileSync(path.join(incDir, f), 'latin1'), sfrs).text, 'latin1'); } catch { /* ignore */ }
  }
  const compat = fs.existsSync(incOut) ? fs.readdirSync(incOut) : [];
  const notes = new Set(); const convErrors = []; const isrs = [];
  const map = new Map();
  const conv = (f) => {
    const relp = path.relative(root, f);
    const dst = path.join(srcOut, relp);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const r = convert(fs.readFileSync(f, 'latin1'), sfrs);
    // Windows 上 Keil 工程常写 <REG52.H>：ZCraft 提供的兼容头文件按不区分大小写匹配
    r.text = r.text.replace(/^(\s*#\s*include\s*[<"])([^>"]+)([>"])/gm, (m, a1, name, a3) => { const hit = compat.find((c) => c.toLowerCase() === name.toLowerCase()); return hit ? a1 + hit + a3 : m; });
    r.notes.forEach((n) => notes.add(n));
    r.errors.forEach((e) => convErrors.push({ severity: 'error', file: relp.split(path.sep).join('/'), line: e.line, column: null, message: e.message }));
    isrs.push(...r.isrs);
    fs.writeFileSync(dst, r.text, 'latin1');
    map.set(path.resolve(dst), relp.split(path.sep).join('/'));
    return dst;
  };
  sc.h.forEach(conv);
  const cs = sc.c.map(conv);
  // SDCC 要求：中断函数的原型必须出现在 main() 所在的文件里（否则不会生成中断向量）
  const mainIdx = cs.findIndex((f) => /\b(void|int)\s+main\s*\(/.test(fs.readFileSync(f, 'latin1')));
  if (mainIdx < 0) return { ok: false, backend: 'sdcc', message: '没有找到 main() 函数。' };
  if (isrs.length) {
    // 追加在文件最后一行的末尾，不改变行号
    const t = fs.readFileSync(cs[mainIdx], 'latin1');
    const protos = [...new Set(isrs)];
    fs.writeFileSync(cs[mainIdx], t.replace(/\s*$/, '') + '\n/* ZCraft：SDCC 需要在 main() 所在文件里看到中断函数原型 */ ' + protos.join(' ') + '\n', 'latin1');
  }
  const mapFile = (p) => { const a = path.resolve(out, p); return map.get(a) || map.get(path.resolve(p)) || p; };
  if (convErrors.length) return { ok: false, backend: 'sdcc', exitCode: 1, errors: convErrors.length, warnings: 0, diagnostics: convErrors, message: `转换 Keil 写法时发现 ${convErrors.length} 个问题` };
  const incs = ['-I' + incOut, ...[...new Set(sc.h.map((h) => path.dirname(path.join(srcOut, path.relative(root, h)))))].map((d) => '-I' + d), '-I' + srcOut];
  const common = ['-mmcs51', '--model-small', '--std-sdcc11', '--opt-code-size', ...incs];
  const order = [cs[mainIdx], ...cs.filter((_, i) => i !== mainIdx)];
  const rels = []; const logs = []; let failed = 0;
  for (const f of order) {
    const o = path.join(obj, path.relative(srcOut, f).replace(/[\\/:]/g, '_').replace(/\.c$/i, '.rel'));
    const r = await run(exe, [...common, '-c', f, '-o', o], { cwd: path.dirname(f) });
    logs.push(r.stdout + r.stderr);
    if (r.code !== 0) failed++; else rels.push(o);
  }
  const ihx = path.join(out, 'firmware.ihx');
  let linkLog = '';
  if (!failed) {
    const r = await run(exe, ['-mmcs51', '--model-small', '--code-size', String(chip.flashKB * 1024), '--iram-size', '256', ...(chip.xram ? ['--xram-size', String(chip.xram)] : []), ...rels, '-o', ihx], { cwd: out });
    linkLog = r.stdout + r.stderr;
    if (r.code !== 0 || !fs.existsSync(ihx)) failed++;
  }
  const diags = parseDiag(logs.join('\n') + '\n' + linkLog, mapFile);
  const errors = diags.filter((d) => d.severity === 'error');
  const res = { ok: !failed, backend: 'sdcc', exitCode: failed ? 1 : 0, chip: chip.name, errors: errors.length || (failed ? 1 : 0), warnings: diags.filter((d) => d.severity === 'warning').length, diagnostics: diags.slice(0, 80), sources: cs.length, notes: [...notes] };
  if (failed && !errors.length) res.raw_log = (logs.join('\n') + linkLog).slice(-3000);
  if (res.ok) {
    const hex = path.join(out, 'firmware.hex');
    fs.copyFileSync(ihx, hex);
    const used = ihxSize(fs.readFileSync(ihx, 'utf8'));
    res.size = { flash: used, flash_pct: +(used * 100 / (chip.flashKB * 1024)).toFixed(1) };
    const memf = path.join(out, 'firmware.mem');
    if (fs.existsSync(memf)) { const m = fs.readFileSync(memf, 'utf8').match(/Stack starts at:\s*(0x[0-9a-f]+)/i); if (m) res.size.stack_at = m[1]; }
    const sha = crypto.createHash('sha256').update(fs.readFileSync(hex)).digest('hex');
    const ver = (await run(exe, ['--version'])).stdout.split('\n')[0].trim();
    res.build_id = 'b_' + Date.now().toString(36) + '_' + sha.slice(0, 8);
    res.hashes = { hex: sha };
    res.toolchain = ver;
    res.artifacts = { hex: 'build/zcraft-c51/firmware.hex' };
    fs.writeFileSync(path.join(out, 'build-info.json'), JSON.stringify({ build_id: res.build_id, at: new Date().toISOString(), chip: chip.name, toolchain: ver, hashes: res.hashes, size: res.size }, null, 1));
  }
  res.duration_ms = Date.now() - t0;
  res.message = res.ok ? `SDCC 编译成功（${chip.name}，${cs.length} 个文件，程序 ${res.size.flash} 字节 / ${res.size.flash_pct}%）` : `SDCC 编译失败：${res.errors} 个错误`;
  return res;
}

/** Intel HEX 里数据的最高地址（程序占用） */
function ihxSize(text) {
  let hi = 0; let base = 0;
  for (const l of text.split(/\r?\n/)) {
    if (!l.startsWith(':')) continue;
    const n = parseInt(l.slice(1, 3), 16); const a = parseInt(l.slice(3, 7), 16); const t = parseInt(l.slice(7, 9), 16);
    if (t === 0) hi = Math.max(hi, base + a + n);
    else if (t === 4) base = parseInt(l.slice(9, 13), 16) << 16;
  }
  return hi;
}

/* ------------------------------------------------------------------ */
/* 下载（stcgal）                                                     */
/* ------------------------------------------------------------------ */
function stcgalArgs({ chip, port, file, baud, autoReset }) {
  const a = ['-m', 'stcgal', '-P', (chip && chip.proto) || 'auto', '-p', port];
  if (baud) a.push('-b', String(baud));
  if (autoReset) a.push('-a');
  a.push(file);
  return a;
}

function interpretStcgal(out, { code = null, timedOut = false } = {}) {
  const t = String(out);
  if (code === 0 && !timedOut) return { ok: true, verified: true, message: '下载完成（stcgal，退出码 0）。下载成功不等于程序运行正常，请读取串口输出或观察现象验证。' };
  if (timedOut || (/Waiting for MCU/i.test(t) && !/Protocol detected|Target model|Target frequency/i.test(t))) return { ok: false, reason: 'no_response', message: '等待单片机响应超时：请确认①串口选对了；②USB 转串口的 TXD 接单片机 RXD（P3.0）、RXD 接 TXD（P3.1），GND 相连；③在提示出现后给单片机断电再上电（冷启动）。' };
  if (/Serial port error|could not open port|PermissionError|Access is denied|FileNotFoundError/i.test(t)) return { ok: false, reason: 'port', message: '打不开串口：可能被其他软件（串口助手、STC-ISP）占用，或串口号不对。' };
  if (/Protocol error|cannot detect protocol|checksum|framing/i.test(t)) return { ok: false, reason: 'protocol', message: '与单片机通信出错：可以把下载波特率降低（例如 9600）后重试，或在项目里指定芯片型号。' };
  if (/too large|truncated|overflows/i.test(t)) return { ok: false, reason: 'size', message: '程序超出芯片 Flash 容量。' };
  return { ok: false, reason: 'unknown', message: '下载失败，请查看输出。' };
}

/**
 * 下载。python：适配包里的 python；pylib：stcgal 所在目录；onWaitPower：stcgal 开始等待冷启动时回调（界面提示用户断电再上电）
 */
function flash({ root, mcu, file, port, python, pylib, baud, autoReset = false, timeoutMs = 60000, onWaitPower = () => {}, spawnImpl = spawn }) {
  return new Promise((resolve) => {
    const chip = chipInfo(mcu);
    if (chip && !chip.proto && chip.name !== 'STC') return resolve({ ok: false, reason: 'unsupported', message: chip.note });
    if (!python || !fs.existsSync(python)) return resolve({ ok: false, need_pack: 'c51', message: '下载 STC 单片机需要先安装"51 单片机适配包"（含 stcgal 下载工具）。请调用 chip_pack_install 申请安装。' });
    if (!port) return resolve({ ok: false, reason: 'need_port', message: '不知道用哪个串口下载：请用户在串口助手里选择连接单片机的串口（USB 转串口），或在调用时指定 port。' });
    const f = file || 'build/zcraft-c51/firmware.hex';
    const abs = path.resolve(root, f);
    if (!abs.startsWith(path.resolve(root) + path.sep)) return resolve({ ok: false, message: '只能下载工作目录里的程序文件。' });
    if (!fs.existsSync(abs)) return resolve({ ok: false, message: `没有找到 ${f}，请先编译成功（SDCC 输出 build/zcraft-c51/firmware.hex；Keil 需要在工程选项里勾选 Create HEX File）。` });
    const sha = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
    let info = null; try { info = JSON.parse(fs.readFileSync(path.join(path.dirname(abs), 'build-info.json'), 'utf8')); } catch { /* 用户自己的产物 */ }
    const args = stcgalArgs({ chip, port, file: abs, baud, autoReset });
    let outText = ''; let waited = false; let timedOut = false;
    const p = spawnImpl(python, args, { cwd: root, windowsHide: true, env: { ...process.env, PYTHONPATH: pylib || '', PYTHONNOUSERSITE: '1', PYTHONIOENCODING: 'utf-8' } });
    const timer = setTimeout(() => { timedOut = true; try { p.kill(); } catch { /* ignore */ } }, timeoutMs);
    const on = (d) => {
      outText += String(d);
      if (!waited && /Waiting for MCU|cycle power/i.test(outText)) { waited = true; try { onWaitPower(); } catch { /* ignore */ } }
    };
    p.stdout && p.stdout.on('data', on); p.stderr && p.stderr.on('data', on);
    p.on('error', (e) => { outText += '\n' + e.message; });
    p.on('close', (code) => {
      clearTimeout(timer);
      const i = interpretStcgal(outText, { code, timedOut });
      resolve({ ...i, backend: 'stcgal', exitCode: code, port, protocol: (chip && chip.proto) || 'auto', file: path.relative(root, abs).split(path.sep).join('/'), sha256: sha, build_id: info && info.hashes && info.hashes.hex === sha ? info.build_id : '', waited_power_cycle: waited, output: outText.slice(-3000) });
    });
  });
}

module.exports = { chipInfo, convert, build, flash, stcgalArgs, interpretStcgal, parseDiag, ihxSize, STD_SFR };
