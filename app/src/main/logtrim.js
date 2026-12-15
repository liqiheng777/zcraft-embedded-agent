'use strict';
/**
 * 日志裁剪（1.12.0，改造计划第 9 条）：交给 AI 的编译输出和串口日志只保留有用的部分，减少上下文占用。
 *   - 连续重复的行合并为一行并注明重复次数；
 *   - 可按关键字 / 正则只保留相关的行（前后各带 1 行）；
 *   - 超过字数上限时保留最新的部分，并注明省略了多少行；
 *   - 编译结果：报错 / 警告列表最多保留前 30 条（错误优先），完整日志只保留报错附近的行。
 * 裁剪只影响交给 AI 的内容，界面和项目记录里的数据不变。
 */

/** 连续重复行合并 */
function collapseRepeats(lines) {
  const out = [];
  let prev = null, n = 0;
  const strip = (s) => String(s).replace(/^\[?\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\]?\s*/, '');   // 比较时忽略行首时间戳
  const flush = () => { if (prev != null) out.push(n > 1 ? `${prev}  （同样的内容连续重复 ${n} 次）` : prev); };
  for (const l of lines) {
    if (prev != null && strip(l) === strip(prev)) { n++; continue; }
    flush();
    prev = l; n = 1;
  }
  flush();
  return out;
}

function makeMatcher(filter) {
  if (!filter) return null;
  const f = String(filter).trim();
  if (!f) return null;
  const m = /^\/(.+)\/([a-z]*)$/.exec(f);
  if (m) { try { const re = new RegExp(m[1], m[2].replace(/[gy]/g, '')); return (s) => re.test(s); } catch { /* 当作普通关键字 */ } }
  const words = f.split(/[|,，]/).map((w) => w.trim().toLowerCase()).filter(Boolean);
  return (s) => { const t = String(s).toLowerCase(); return words.some((w) => t.includes(w)); };
}

/** 只保留匹配的行及前后 ctx 行 */
function keepMatching(lines, match, ctx = 1) {
  const keep = new Set();
  lines.forEach((l, i) => { if (match(l)) for (let k = Math.max(0, i - ctx); k <= Math.min(lines.length - 1, i + ctx); k++) keep.add(k); });
  const out = [];
  let last = -2;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i > last + 1 && out.length) out.push('…');
    out.push(lines[i]);
    last = i;
  }
  return { lines: out, matched: [...keep].length };
}

/**
 * 压缩一段日志文本
 * @returns {{ text, total, kept, omitted, matched }}
 */
function compactLog(text, { filter = '', maxChars = 8000, context = 1 } = {}) {
  let lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const total = lines.length;
  lines = collapseRepeats(lines);
  let matched = null;
  const m = makeMatcher(filter);
  if (m) { const r = keepMatching(lines, m, context); lines = r.lines; matched = r.matched; }
  let omitted = 0;
  let out = lines.join('\n');
  if (out.length > maxChars) {
    let size = 0, i = lines.length;
    while (i > 0 && size + lines[i - 1].length + 1 <= maxChars) { size += lines[i - 1].length + 1; i--; }
    omitted = i;
    out = `…（前面省略 ${omitted} 行，只保留最新的部分）\n` + lines.slice(i).join('\n');
  }
  return { text: out, total, kept: lines.length - omitted, omitted, matched };
}

const ERR_LINE = /\b(error|fatal|undefined reference|cannot|no such file|failed|错误)\b|: error|: warning|\bwarning\b|警告/i;

/**
 * 编译结果交给 AI 前的裁剪：不改变 ok / 文件 / 大小等字段，只压缩诊断列表和原始日志
 */
function trimBuild(r, { maxDiag = 30, maxLog = 3000 } = {}) {
  if (!r || typeof r !== 'object') return r;
  const out = { ...r };
  for (const key of ['diagnostics', 'messages']) {
    const d = out[key];
    if (Array.isArray(d) && d.length > maxDiag) {
      const errs = d.filter((x) => /error|fatal/i.test(String(x && x.severity)));
      const rest = d.filter((x) => !/error|fatal/i.test(String(x && x.severity)));
      const kept = [...errs, ...rest].slice(0, maxDiag);
      out[key] = kept;
      out[key + '_omitted'] = `共 ${d.length} 条，只列出前 ${kept.length} 条（错误优先）。先修正前面的错误，很多后续报错会随之消失。`;
    }
  }
  for (const key of ['log', 'output', 'stderr', 'stdout']) {
    if (typeof out[key] !== 'string' || !out[key]) continue;
    const s = out[key];
    if (out.ok && s.length > 600) { out[key] = '…' + s.slice(-600); continue; }
    if (s.length <= maxLog) continue;
    const r1 = compactLog(s, { filter: '', maxChars: Infinity });
    const lines = r1.text.split('\n');
    const k = keepMatching(lines, (l) => ERR_LINE.test(l), 1);
    const body = k.matched ? k.lines.join('\n') : r1.text;
    out[key] = body.length > maxLog ? '…' + body.slice(-maxLog) : body;
    out[key + '_note'] = `原始输出 ${s.length} 字，已只保留报错 / 警告附近的行`;
  }
  return out;
}

module.exports = { compactLog, trimBuild, collapseRepeats, makeMatcher };
