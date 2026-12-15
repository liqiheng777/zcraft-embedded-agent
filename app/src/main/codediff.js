'use strict';
/**
 * 1.25.0：按行比较两份文本（Myers 算法），给"改动范围""USER CODE 保护""调试残留""审查看改动差异"用。
 * 不依赖第三方库；文件太大时（超过 maxLines 行）只给粗略结果（整份算改动），避免卡住主进程。
 */

function splitLines(s) {
  const t = String(s == null ? '' : s).replace(/\r\n/g, '\n');
  if (t === '') return [];
  const a = t.split('\n');
  if (a[a.length - 1] === '') a.pop();
  return a;
}

/** 返回编辑脚本：[{ op: 'eq'|'del'|'add', a: 旧行号(0 起)|-1, b: 新行号|-1, text }] */
function diffLines(oldText, newText, { maxLines = 6000 } = {}) {
  const A = splitLines(oldText);
  const B = splitLines(newText);
  // 去掉相同的头尾，缩小比较范围
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const a = A.slice(pre, A.length - suf);
  const b = B.slice(pre, B.length - suf);
  const out = [];
  for (let i = 0; i < pre; i++) out.push({ op: 'eq', a: i, b: i, text: A[i] });
  if (a.length + b.length > maxLines) {
    a.forEach((t, i) => out.push({ op: 'del', a: pre + i, b: -1, text: t }));
    b.forEach((t, i) => out.push({ op: 'add', a: -1, b: pre + i, text: t }));
  } else {
    for (const e of myers(a, b)) out.push({ op: e.op, a: e.a < 0 ? -1 : pre + e.a, b: e.b < 0 ? -1 : pre + e.b, text: e.text });
  }
  for (let i = 0; i < suf; i++) out.push({ op: 'eq', a: A.length - suf + i, b: B.length - suf + i, text: A[A.length - suf + i] });
  return out;
}

function myers(a, b) {
  const n = a.length, m = b.length, max = n + m;
  if (!n) return b.map((t, j) => ({ op: 'add', a: -1, b: j, text: t }));
  if (!m) return a.map((t, i) => ({ op: 'del', a: i, b: -1, text: t }));
  const v = new Int32Array(2 * max + 2);
  const trace = [];
  const off = max + 1;
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { found = true; break; }
    }
  }
  // 回溯
  const ops = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vv = trace[d];
    const k = x - y;
    const prevK = (k === -d || (k !== d && vv[off + k - 1] < vv[off + k + 1])) ? k + 1 : k - 1;
    const px = vv[off + prevK];
    const py = px - prevK;
    while (x > px && y > py) { x--; y--; ops.push({ op: 'eq', a: x, b: y, text: a[x] }); }
    if (d > 0) {
      if (x === px) { y--; ops.push({ op: 'add', a: -1, b: y, text: b[y] }); }
      else { x--; ops.push({ op: 'del', a: x, b: -1, text: a[x] }); }
    }
  }
  return ops.reverse();
}

/** 新文件里被新增 / 改动的行号（1 起） */
function changedLinesInNew(oldText, newText) {
  return diffLines(oldText, newText).filter((e) => e.op === 'add').map((e) => e.b + 1);
}

/** 统一格式的差异（给审查会话看），context 行上下文，maxChars 截断 */
function unified(oldText, newText, { name = 'file', context = 3, maxChars = 12000 } = {}) {
  const ops = diffLines(oldText, newText);
  const changed = ops.map((e, i) => (e.op !== 'eq' ? i : -1)).filter((i) => i >= 0);
  if (!changed.length) return '';
  const hunks = [];
  let cur = null;
  for (const i of changed) {
    const s = Math.max(0, i - context), e = Math.min(ops.length - 1, i + context);
    if (cur && s <= cur.e + 1) cur.e = e; else { cur = { s, e }; hunks.push(cur); }
  }
  let out = `--- ${name}（修改前）\n+++ ${name}（修改后）\n`;
  for (const h of hunks) {
    const seg = ops.slice(h.s, h.e + 1);
    const a0 = (seg.find((x) => x.a >= 0) || { a: 0 }).a + 1;
    const b0 = (seg.find((x) => x.b >= 0) || { b: 0 }).b + 1;
    out += `@@ 修改前第 ${a0} 行 / 修改后第 ${b0} 行 @@\n`;
    for (const x of seg) out += (x.op === 'eq' ? ' ' : x.op === 'del' ? '-' : '+') + x.text + '\n';
    if (out.length > maxChars) { out = out.slice(0, maxChars) + '\n…（差异太长，后面省略）\n'; break; }
  }
  return out;
}

function stats(oldText, newText) {
  const ops = diffLines(oldText, newText);
  return { added: ops.filter((e) => e.op === 'add').length, removed: ops.filter((e) => e.op === 'del').length };
}

module.exports = { diffLines, changedLinesInNew, unified, stats, splitLines };
