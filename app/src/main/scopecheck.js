'use strict';
/**
 * 1.25.0：只改该改的地方、调试代码用完要清掉（交付前自检的一部分，由程序判断，不靠 AI 自觉）。
 *
 *   userCode   有 .ioc 的 CubeMX 工程：CubeMX 生成的文件（带 USER CODE BEGIN / END 标记）里，
 *              本轮在 USER CODE 区域以外的改动 → 错误。CubeMX 重新生成代码时，区域以外的内容会被覆盖，
 *              改动会悄悄丢失。AI 新建的文件、用户自己写的文件不受这条限制。
 *   debug      带 ZCDBG 标记的临时调试代码还在（不在 #ifdef ZC_DEBUG 开关里）→ 错误；
 *              本轮新加、没带标记、看起来是调试用的打印 → 提示（只写进结论，不打回）。
 *   scope      本轮每个文件改了多少行、动了哪些函数；整文件大面积改动（疑似重排 / 重写）单独标出，交给独立审查判断
 *              是否在需求范围内（"有没有关系"以确认过的需求清单为准，不在这里判断）。
 *
 * 输入 files: [{ rel, abs, before, after }]：before 是本轮开始前的内容（null = 不知道，'' = 本轮新建）。
 */
const D = require('./codediff');

const BEGIN = /\/\*\s*USER CODE BEGIN\b([^*]*)\*\//;
const END = /\/\*\s*USER CODE END\b([^*]*)\*\//;

/** 每一行是否在 USER CODE 区域内（标记行本身算区域外：标记被改也会出问题） */
function insideMap(lines) {
  const inside = new Array(lines.length).fill(false);
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    if (END.test(lines[i])) { depth = Math.max(0, depth - 1); continue; }
    if (BEGIN.test(lines[i])) { depth++; continue; }
    inside[i] = depth > 0;
  }
  return inside;
}

const isGenerated = (src) => BEGIN.test(src || '') && END.test(src || '');

function userCode(files, { hasIoc = false } = {}) {
  const issues = [];
  if (!hasIoc) return issues;
  for (const f of files) {
    if (f.before == null || f.before === '' || f.after == null) continue;   // 不知道原来的内容 / 本轮新建的文件
    if (!/\.(c|h)$/i.test(f.rel) || !isGenerated(f.before)) continue;
    const A = D.splitLines(f.before), B = D.splitLines(f.after);
    const inA = insideMap(A), inB = insideMap(B);
    const bad = [];
    for (const e of D.diffLines(f.before, f.after)) {
      if (e.op === 'eq' || !e.text.trim()) continue;   // 只增删空行不算
      if (e.op === 'add' && !inB[e.b]) bad.push({ line: e.b + 1, text: e.text.trim(), kind: '新增' });
      if (e.op === 'del' && !inA[e.a]) bad.push({ line: e.a + 1, text: e.text.trim(), kind: '删除', old: true });
    }
    if (!bad.length) continue;
    const first = bad.find((b) => !b.old) || bad[0];
    issues.push({
      rule: 'USER-CODE', level: 'error', file: f.rel, line: first.line,
      msg: `这是 CubeMX 生成的文件，本轮有 ${bad.length} 行改动在 USER CODE 区域以外（例如${first.kind}「${first.text.slice(0, 60)}」${first.old ? '，原第 ' + first.line + ' 行' : ''}）。在 CubeMX 里重新生成代码时，区域以外的内容会被覆盖，这些改动会丢失。请把代码移到对应的 /* USER CODE BEGIN … */ 和 /* USER CODE END … */ 之间，或者放进你自己的文件；如果需要改外设配置，告诉用户在 CubeMX 里改了再重新生成，并恢复区域以外原来的内容。`,
      count: bad.length,
    });
  }
  return issues;
}

/** #if / #ifdef ZC_DEBUG … #endif 包着的行（受开关控制，算用户要求保留的调试输出） */
function debugSwitchMap(lines) {
  const on = new Array(lines.length).fill(false);
  const stack = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^#\s*if(def)?\b/.test(t) || /^#\s*if\s+defined/.test(t)) { stack.push(/ZC_DEBUG/.test(t)); on[i] = stack.some(Boolean); continue; }
    if (/^#\s*endif\b/.test(t)) { on[i] = stack.some(Boolean); stack.pop(); continue; }
    on[i] = stack.some(Boolean);
  }
  return on;
}

const DEBUG_PRINT = /\b(printf|puts|Serial\.print(?:ln)?|ESP_LOG[DIVWE]|LOG_(?:INF|DBG|ERR|WRN)|printk|rt_kprintf|SEGGER_RTT_printf)\s*\(/;
const DEBUG_WORDS = /debug|dbg|调试|\btest\b|测试|here|trace|>>>|<<<|\bxxx\b|\?\?\?|check\s*point|到这里|进入|进来了/i;

function debugResidue(files) {
  const issues = [];
  for (const f of files) {
    if (f.after == null || !/\.(c|h|cpp|hpp|ino)$/i.test(f.rel)) continue;
    const B = D.splitLines(f.after);
    const sw = debugSwitchMap(B);
    const marked = [];
    B.forEach((l, i) => { if (/ZCDBG/.test(l) && !sw[i]) marked.push(i + 1); });
    if (marked.length) {
      issues.push({ rule: 'DEBUG-LEFT', level: 'error', file: f.rel, line: marked[0], msg: `还有 ${marked.length} 处带 ZCDBG 标记的临时调试代码（第 ${marked.slice(0, 6).join('、')} 行）。交付前请删掉；如果用户要求保留调试输出，改成放在 #ifdef ZC_DEBUG … #endif 里，由开关控制。` });
    }
    // 本轮新加、没带标记、看起来是调试用的打印：只提醒（正式功能里的打印很常见，不打回）
    if (f.before != null) {
      const added = new Set(D.changedLinesInNew(f.before, f.after));
      const hints = [];
      for (const n of added) {
        const l = B[n - 1] || '';
        if (sw[n - 1] || /ZCDBG/.test(l)) continue;
        if (DEBUG_PRINT.test(l) && DEBUG_WORDS.test(l)) hints.push(n);
      }
      if (hints.length) issues.push({ rule: 'DEBUG-HINT', level: 'warning', file: f.rel, line: hints[0], msg: `本轮新加的第 ${hints.slice(0, 6).join('、')} 行像是临时调试打印（没有 ZCDBG 标记）。如果只是排查时用的，交付前删掉；如果是功能需要的输出，可以忽略这条提醒。` });
    }
  }
  return issues;
}

/** 改动范围：每个文件增删多少行、动了哪些函数；整文件大面积改动单独标出 */
function scope(files) {
  const DC = require('./deliverycheck');
  const out = [];
  for (const f of files) {
    if (f.after == null) { out.push({ file: f.rel, deleted: true }); continue; }
    if (f.before == null) { out.push({ file: f.rel, unknown_before: true }); continue; }
    if (f.before === '') { out.push({ file: f.rel, created: true, lines: D.splitLines(f.after).length }); continue; }
    const st = D.stats(f.before, f.after);
    if (!st.added && !st.removed) continue;
    const total = Math.max(D.splitLines(f.before).length, 1);
    const rec = { file: f.rel, added: st.added, removed: st.removed, lines: total };
    if (/\.(c|h|cpp|hpp|ino)$/i.test(f.rel)) {
      try {
        const code = DC.stripCode(f.after);
        const lineAt = (idx) => code.slice(0, idx).split('\n').length;
        const changed = D.changedLinesInNew(f.before, f.after);
        rec.functions = DC.functions(code).filter((fn) => { const a = lineAt(fn.start), b = lineAt(fn.bodyEnd); return changed.some((n) => n >= a && n <= b); }).map((fn) => fn.name).slice(0, 20);
      } catch { /* 解析失败不影响 */ }
    }
    if (total >= 40 && st.removed / total > 0.6) rec.large_rewrite = true;
    out.push(rec);
  }
  return out;
}

function scopeText(sc) {
  if (!sc.length) return '';
  return sc.map((s) => `- ${s.file}：${s.deleted ? '删除' : s.created ? `新建（${s.lines} 行）` : s.unknown_before ? '修改（没有修改前的内容）' : `+${s.added} / -${s.removed} 行（原 ${s.lines} 行）${s.functions && s.functions.length ? '，动到的函数：' + s.functions.join('、') : ''}${s.large_rewrite ? '，**超过六成的原有行被改动，疑似整文件重写 / 重排**' : ''}`}`).join('\n');
}

module.exports = { userCode, debugResidue, scope, scopeText, insideMap, isGenerated, debugSwitchMap };
