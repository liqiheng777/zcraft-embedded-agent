'use strict';
/**
 * 1.25.0：测试不能"自己证明自己"（借鉴 mattpocock/skills 的 tdd 里"同义反复测试"一节）。
 *
 * AI 写测试时，常常用和实现同一个公式（或者干脆调用被测函数）去算期望值，这样的测试永远通过，等于没测。
 * 冻结测试（test_freeze）时程序做一遍简单检查，只提示、不拒绝冻结：
 *   same_call    断言两边调用了同一个函数，例如 ZC_CHECK_EQ(adc_to_mv(100), adc_to_mv(100))
 *   impl_both    断言两边都调用了实现里定义的函数（期望值是用被测代码算出来的）
 *   copied_expr  期望值是一段运算表达式，和实现代码里的某段表达式一模一样（照搬了公式）
 * 期望值应当来自独立来源：手册里的例子（附页码）、手算好的具体数字、需求原文。
 */
const fs = require('fs');
const path = require('path');

const ASSERTS = /\b(ZC_CHECK_EQ|ZC_CHECK_NEAR|ZC_CHECK_MEM|ZC_CHECK|TEST_ASSERT_EQUAL\w*|TEST_ASSERT_FLOAT_WITHIN|TEST_ASSERT\w*|EXPECT_EQ|ASSERT_EQ|EXPECT_NEAR|ASSERT_NEAR|assert)\s*\(/g;

/** 从 s[i] 的 '(' 开始，取出括号里的内容，按顶层逗号切成参数 */
function argsAt(s, i) {
  let depth = 0, cur = '', args = [], j = i;
  for (; j < s.length; j++) {
    const c = s[j];
    if (c === '(') { depth++; if (depth === 1) continue; }
    else if (c === ')') { depth--; if (depth === 0) break; }
    if (depth === 1 && c === ',') { args.push(cur); cur = ''; continue; }
    if (depth >= 1) cur += c;
  }
  args.push(cur);
  return { args: args.map((a) => a.trim()), end: j };
}

const norm = (e) => String(e || '').replace(/\s+/g, '').replace(/^\((.*)\)$/, '$1');
const calls = (e) => [...String(e || '').matchAll(/\b([A-Za-z_]\w*)\s*\(/g)].map((m) => m[1]).filter((n) => !/^(sizeof|if|for|while|return|abs|fabs|labs|ZC_\w+|TEST_\w+|uint\d+_t|int\d+_t|float|double)$/.test(n));
const isLiteral = (e) => /^[-+]?(\(?\s*[-+]?(0x[0-9a-f]+|\d+(\.\d+)?(e[-+]?\d+)?)[uUlLfF]*\s*\)?)$/i.test(String(e).trim()) || /^"[^"]*"$/.test(String(e).trim()) || /^'.'$/.test(String(e).trim());

/** 断言 → [{ line, text, pair: [左, 右] }] */
function assertions(src) {
  const DC = require('./deliverycheck');
  const code = DC.stripCode(src);
  const out = [];
  let m;
  ASSERTS.lastIndex = 0;
  while ((m = ASSERTS.exec(code))) {
    const open = m.index + m[0].length - 1;
    const { args, end } = argsAt(src, open);   // 用原文取参数（stripCode 会把字符串清空）
    const line = code.slice(0, m.index).split('\n').length;
    const text = src.slice(m.index, end + 1).replace(/\s+/g, ' ').slice(0, 140);
    let pair = null;
    if (/^(ZC_CHECK|assert|TEST_ASSERT|TEST_ASSERT_TRUE)$/.test(m[1])) {
      const cmp = /^(.*?)(==|!=|<=|>=)(.*)$/.exec(args[0] || '');
      if (cmp) pair = [cmp[1].trim(), cmp[3].trim()];
    } else if (/TEST_ASSERT_FLOAT_WITHIN/.test(m[1])) pair = [args[1], args[2]];
    else if (args.length >= 2) pair = [args[0], args[1]];
    if (pair) out.push({ line, text, pair });
    ASSERTS.lastIndex = end;
  }
  return out;
}

/** 实现代码（去掉测试文件本身）里定义的函数名和规范化后的代码 */
function implIndex(root, exclude = new Set()) {
  const DC = require('./deliverycheck');
  const names = new Set();
  const bodies = new Map();   // 函数名 → { params: [参数名], ret: 唯一 return 的表达式 }
  let code = '';
  let n = 0;
  const walk = (d, depth) => {
    if (depth > 6 || n > 300 || code.length > 2e6) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!e.name.startsWith('.') && !require('./walkskip').isHeavyDir(e.name) && !/^(Drivers|Middlewares|tests?|test_.*|unity|zc_tests?)$/i.test(e.name)) walk(p, depth + 1); continue; }
      if (!/\.(c|cpp|h|hpp|ino)$/i.test(e.name) || exclude.has(path.resolve(p)) || /^test_|_test\.c$/i.test(e.name)) continue;
      try {
        const s = DC.stripCode(fs.readFileSync(p, 'utf8'));
        for (const f of DC.functions(s)) {
          names.add(f.name);
          const body = s.slice(f.bodyStart, f.bodyEnd - 1);
          const rets = [...body.matchAll(/\breturn\b([^;]*);/g)];
          if (rets.length === 1) bodies.set(f.name, { params: String(f.params || '').split(',').map((p) => (p.trim().match(/([A-Za-z_]\w*)\s*(\[\s*\])?\s*$/) || [])[1]).filter(Boolean), ret: rets[0][1].trim() });
        }
        code += '\n' + s; n++;
      } catch { /* 忽略 */ }
    }
  };
  walk(root, 0);
  return { names, bodies, flat: norm(code) };
}

/** 检查一组测试文件，返回提示 [{ file, line, text, kind, why }] */
function check(root, testFiles) {
  const abs = testFiles.map((f) => path.resolve(root, f));
  const idx = implIndex(root, new Set(abs));
  const hints = [];
  for (const f of abs) {
    let src = '';
    try { src = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const rel = path.relative(root, f).split(path.sep).join('/');
    for (const a of assertions(src)) {
      const [x, y] = a.pair;
      const cx = calls(x), cy = calls(y);
      const ix = cx.filter((n) => idx.names.has(n)), iy = cy.filter((n) => idx.names.has(n));
      if (norm(x) && norm(x) === norm(y)) hints.push({ file: rel, line: a.line, text: a.text, kind: 'same_call', why: '断言两边完全一样，永远成立' });
      else if (ix.length && iy.length) hints.push({ file: rel, line: a.line, text: a.text, kind: 'impl_both', why: `期望值也是用被测代码（${[...new Set(ix.concat(iy))].join('、')}）算出来的` });
      else {
        // 一边是被测调用、另一边是一段运算表达式，而且和实现代码里的某段表达式一模一样
        for (const [act, exp] of [[x, y], [y, x]]) {
          const e = norm(exp);
          // 把实际调用的参数代进被测函数的 return 表达式，和期望值一模一样 → 期望值是照搬实现公式算的
          const cm = /^\s*([A-Za-z_]\w*)\s*\(/.exec(act);
          const fb = cm && idx.bodies.get(cm[1]);
          if (fb && !isLiteral(exp) && /[-+*/%<>&|^]/.test(e)) {
            const open = act.indexOf('(');
            const actArgs = argsAt(act, open).args;
            let sub = fb.ret;
            fb.params.forEach((p, i) => { if (actArgs[i] != null) sub = sub.replace(new RegExp('\\b' + p + '\\b', 'g'), actArgs[i]); });
            if (norm(sub) === e || norm(sub).replace(/[()]/g, '') === e.replace(/[()]/g, '')) { hints.push({ file: rel, line: a.line, text: a.text, kind: 'copied_expr', why: `期望值是把参数代进 ${cm[1]}() 里同一个公式算出来的，等于用实现证明实现` }); break; }
          }
          if (!calls(act).some((n) => idx.names.has(n)) || isLiteral(exp) || e.length < 8 || !/[-+*/%<>&|^]/.test(e) || !/[A-Za-z_]/.test(e)) continue;
          if (idx.flat.includes(e)) { hints.push({ file: rel, line: a.line, text: a.text, kind: 'copied_expr', why: `期望值「${exp.trim().slice(0, 60)}」和实现代码里的公式一模一样，等于用实现证明实现` }); break; }
        }
      }
    }
  }
  return hints.slice(0, 20);
}

function hintText(hints) {
  if (!hints.length) return '';
  return '这些断言的期望值像是用被测代码自己算出来的（测试永远会通过，等于没测）：\n'
    + hints.map((h) => `- ${h.file} 第 ${h.line} 行：${h.text}（${h.why}）`).join('\n')
    + '\n期望值应当来自独立来源：手册里的例子（注明页码）、手算好的具体数字、需求原文。请改成具体的数值，并在旁边用注释写明来源，然后重新冻结。';
}

module.exports = { check, hintText, assertions, argsAt, implIndex };
