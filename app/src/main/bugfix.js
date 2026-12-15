'use strict';
/**
 * 1.26.0：修 bug 先复现，再动手（代码能力优化（二））。
 *
 * 流程：判断是不是"修 bug"任务 → 动代码前先跑一个能复现现象的检查，而且它确实失败（红）
 *      → 列 3 到 5 个可以验证真假的猜测（bug_repro hypotheses），一次只改一个地方
 *      → 修完用同一个检查确认通过（绿）→ 修好的问题留成回归检查。
 * 没法自动复现（要人眼看、要用户操作外部设备）时用 bug_repro cannot 说明原因，结论标"未经复现验证"。
 * 3 个猜测都被推翻 → 退回规划。
 *
 * 这里只放纯函数：识别、从本轮步骤记录里找复现检查和它的前后结果、提示文字。引擎负责拦截和记录。
 */

// 现象词：用户描述的是"出了问题"，不是"做个新功能"
const SYMPTOM = /不工作|不亮|不转|不动|没反应|没有反应|没输出|没有输出|收不到|发不出|读不到|读不出|读数不对|读数异常|数值不对|不准|乱码|卡死|卡住|死机|跑飞|重启|复位|hard ?fault|报错|出错|错误|失败|异常|不正常|不对劲|有问题|有 ?bug|\bbug\b|修复|修一下|修好|排查|定位问题|怎么回事|为什么.{0,12}(不|没)|偶尔|时好时坏|丢数据|丢包|溢出|闪退|超时|timeout|nack|crash|not working|doesn'?t work|broken|wrong value/i;
// 明确是新功能 / 讲解 / 一般性问题的说法（出现时不按修 bug 处理，除非同时在诊断模式）
const NOT_BUG = /^(怎么|如何|什么是|解释|讲讲|介绍|帮我写|写一个|做一个|实现一个|新建|生成)/;

/** 判断是不是修 bug 任务：诊断模式一律算；其他模式按用户描述里的现象词 */
function detect({ text = '', mode = '' } = {}) {
  const t = String(text).replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, ' ').trim();
  if (mode === 'diagnose') return { bug: true, reason: '诊断模式' };
  if (mode === 'consult' || mode === 'teach') return { bug: false, reason: '' };
  const m = t.match(SYMPTOM);
  if (!m) return { bug: false, reason: '' };
  if (NOT_BUG.test(t) && !/修|排查|bug|报错|不工作|不亮|没反应|乱码|卡死|死机/i.test(t)) return { bug: false, reason: '' };
  return { bug: true, reason: '用户描述了现象："' + m[0] + '"' };
}

/** 能当复现检查的工具：从一步记录里取出"是哪个检查"（签名）和结果（通过 / 失败） */
const SHELL_TEST = /\b(ctest|pytest|make\s+test|gradlew?\s+test|npm\s+test|cargo\s+test|unity|\.\/test\w*|run_tests?)\b/i;
function checkOf(step) {
  const tool = String(step.tool || '').replace(/^mcp__zcraft__/, '');
  const inp = step.input || {};
  const res = String(step.result || '');
  const at = step.ended_at || step.started_at || 0;
  const done = step.status === 'ok' || step.status === 'error';
  if (!done) return null;
  const ok = step.status === 'ok';
  const notRun = /未打开|未执行|not_run|没有关联项目|还没有工作目录|没有找到 C 编译器|need_pack|需要用户/.test(res) && !/"pass"\s*:\s*(true|false)/.test(res);
  if (notRun) return null;   // 没真正跑起来的不算（串口没开、缺编译器）
  switch (tool) {
    case 'serial_test':
      return { tool, at, sig: `serial_test|${inp.send || ''}|${inp.expect || ''}`, pass: ok && /"pass"\s*:\s*true/.test(res), label: `串口测试（${inp.send ? '发送 ' + inp.send + '，' : ''}期望 ${inp.expect || ''}）`, input: inp };
    case 'run_saved_tests': {
      const ids = (inp.ids || []).slice().sort().join(',');
      const failed = /"(?:result|status)"\s*:\s*"(?:fail|error)"/.test(res);
      return { tool, at, sig: `run_saved_tests|${ids}`, pass: ok && !failed && /pass/.test(res), label: `测试中心用例${ids ? '（' + ids + '）' : ''}`, input: inp };
    }
    case 'host_test': {
      const files = (inp.tests || []).slice().sort().join(',');
      return { tool, at, sig: `host_test|${files}`, pass: ok && /"ok"\s*:\s*true/.test(res), label: `主机测试（${files}）`, input: inp };
    }
    case 'register_snapshot': {
      const m = res.match(/"errors"\s*:\s*(\d+)/);
      if (!m) return null;
      return { tool, at, sig: 'register_snapshot', pass: ok && +m[1] === 0, label: '寄存器快照', input: inp };
    }
    case 'la_compare': {
      const m = res.match(/"pass"\s*:\s*(true|false)/);
      if (!m) return null;
      return { tool, at, sig: `la_compare|${inp.protocol || ''}|${JSON.stringify(inp.expected || '').slice(0, 200)}`, pass: ok && m[1] === 'true', label: `逻辑分析对比（${inp.protocol || ''}）`, input: inp };
    }
    case 'Bash': case 'PowerShell': {
      const cmd = String(inp.command || '');
      if (!SHELL_TEST.test(cmd)) return null;
      return { tool: 'shell', at, sig: 'shell|' + cmd.replace(/\s+/g, ' ').trim().slice(0, 200), pass: ok && !/exit code [1-9]|FAILED|\bFAIL\b|failures?: [1-9]/i.test(res), label: '测试命令：' + cmd.slice(0, 80), input: inp };
    }
    default: return null;
  }
}

/**
 * 从本轮步骤里算复现状态。
 * firstEditAt：第一次改代码（不含测试文件）的时间；lastEditAt：最后一次改代码的时间。
 * 复现检查 = 第一次改代码之前最近一次失败的检查（还没改代码时 = 目前最近一次失败的检查）。
 */
function state(steps, { firstEditAt = 0, lastEditAt = 0 } = {}) {
  const checks = (steps || []).map(checkOf).filter(Boolean).sort((a, b) => a.at - b.at);
  const before = checks.filter((c) => !firstEditAt || c.at <= firstEditAt);
  const repro = before.filter((c) => !c.pass).pop() || null;
  if (!repro) return { repro: null, green: null, checks: checks.length };
  const same = checks.filter((c) => c.sig === repro.sig && c.at > repro.at);
  const after = same.filter((c) => !lastEditAt || c.at >= lastEditAt);
  const last = after[after.length - 1] || null;
  return { repro, green: last && last.pass ? last : null, lastAfter: last, checks: checks.length };
}

/** 写测试 / 复现用的文件不算"改代码"（复现时常常要先写一个测试） */
function isTestPath(rel) {
  return /(^|[\\/])(tests?|test_?\w*|unit_?tests?|spec)([\\/]|$)|(^|[\\/])test_[^\\/]*$|_test\.\w+$|\.test\.\w+$/i.test(String(rel));
}
const CODE_EXT = /\.(c|h|cpp|cc|cxx|hpp|hh|ino|s|asm|a51|py|rs|go|java|kt|js|ts)$/i;
function isCodePath(rel) { return CODE_EXT.test(String(rel)) && !isTestPath(rel); }

/** 每轮状态块里的规则（只在修 bug 任务里加） */
function rules(reason) {
  return [
    '# 本轮是修 bug 任务（' + reason + '）',
    '按"先复现，再动手"做：',
    '1. 动代码之前，先跑一个能复现现象的检查，并且它确实失败：串口测试（serial_test）、测试中心用例（run_saved_tests）、主机测试（host_test，可以先在 tests/ 里写一个复现用的测试）、寄存器快照（register_snapshot）或逻辑分析对比（la_compare）。',
    '2. 用 bug_repro（action=hypotheses）列 3 到 5 个可以验证真假的猜测，每个写清"如果是它，改了什么现象会消失"；一次只改一个地方，被推翻的用 bug_repro（action=refute）标记。',
    '3. 修完用同一个检查（同样的参数）再跑一次，确认通过，才能说"已修复"。',
    '4. 实在没法自动复现（要靠人眼看灯、要用户操作外部设备、没有硬件），用 bug_repro（action=cannot）说明原因，结论里写明"未经复现验证"，请用户确认。',
  ].join('\n');
}

/** 改代码前还没复现时退回的提示 */
function editDeniedText() {
  return 'ZCraft 修 bug 规则：还没有复现问题，先不要改代码。请先跑一个能复现现象的检查，并确认它失败（串口测试、测试中心用例、主机测试、寄存器快照或逻辑分析对比；也可以先在 tests/ 里写一个复现用的主机测试）。'
    + '复现之后再改。如果确实没法自动复现（要靠人眼看、要用户操作外部设备、手边没有硬件），先用 bug_repro（action=cannot）说明原因，然后可以直接改，结论会标"未经复现验证"。';
}

/** 交付前的检查：返回 null（通过）或 { kind, prompt } */
function stopIssue(st, { cannot } = {}) {
  if (cannot) return null;
  if (!st.repro) {
    return { kind: 'no_repro', prompt: 'ZCraft 修 bug 规则：本轮改了代码，但没有找到能复现问题的检查（改代码之前没有失败的串口测试、用例、主机测试、寄存器快照或逻辑分析对比）。请补上：先让检查复现出问题（必要时把改动临时撤回再跑），再用同一个检查确认修好；实在没法自动复现，用 bug_repro（action=cannot）说明原因，并在回复里写明"未经复现验证"。' };
  }
  if (!st.green) {
    const how = st.lastAfter ? `改完之后它还是没通过：${st.repro.label}` : `改完之后还没有用同一个检查再跑一次：${st.repro.label}`;
    return { kind: 'not_green', prompt: `ZCraft 修 bug 规则：问题是用「${st.repro.label}」复现的，${how}。请用同一个检查（同样的参数）确认修好；没通过就继续排查，不要说"已修复"。` };
  }
  return null;
}

/** 修好后留成回归检查：串口测试 → 测试用例提议（用户确认后进测试中心）；主机测试 → 测试文件已经在工程里 */
function regressionOf(st) {
  if (!st || !st.repro || !st.green) return null;
  const r = st.repro;
  if (r.tool === 'serial_test') {
    return { kind: 'proposal', proposal: { kind: 'test', title: '回归：' + String(r.input.title || r.input.expect || '串口测试').slice(0, 60), content: `修 bug 时用来复现问题的串口测试，修好后通过。保留它，以后改代码后重跑，防止问题复发。`, reason: '程序自动提议：这个检查改动前失败、改动后通过', payload: { send: r.input.send || '', expect: r.input.expect, timeout_ms: r.input.timeout_ms || 3000, line_ending: r.input.line_ending === 'crlf' ? '\r\n' : r.input.line_ending === 'lf' ? '\n' : '' } } };
  }
  if (r.tool === 'host_test') return { kind: 'file', files: r.input.tests || [] };
  if (r.tool === 'run_saved_tests') return { kind: 'case', ids: r.input.ids || [] };
  return { kind: 'none' };
}

/** 猜测记录（bug_repro hypotheses / refute）；3 个被推翻 → 退回规划 */
class Hypotheses {
  constructor() { this.list = []; this.cannot = null; this.escalated = false; }
  set(items) {
    const clean = (items || []).map((h) => ({ guess: String(h.guess || '').slice(0, 300), check: String(h.check || '').slice(0, 300), status: 'open', evidence: '' })).filter((h) => h.guess);
    if (clean.length < 3 || clean.length > 5) return { ok: false, error: '请列 3 到 5 个猜测，每个写清"如果是它，改了什么现象会消失"' };
    this.list = clean;
    return { ok: true, count: clean.length };
  }
  refute(i, evidence) {
    const h = this.list[i];
    if (!h) return { ok: false, error: '没有第 ' + (i + 1) + ' 个猜测' };
    h.status = 'refuted'; h.evidence = String(evidence || '').slice(0, 300);
    const n = this.list.filter((x) => x.status === 'refuted').length;
    const escalate = n >= 3 && !this.escalated;
    if (escalate) this.escalated = true;
    return { ok: true, refuted: n, escalate };
  }
  confirm(i, evidence) {
    const h = this.list[i];
    if (!h) return { ok: false, error: '没有第 ' + (i + 1) + ' 个猜测' };
    h.status = 'confirmed'; h.evidence = String(evidence || '').slice(0, 300);
    return { ok: true };
  }
}

const REPLAN_TEXT = '3 个猜测都被推翻了，说明对问题的理解可能有偏差。请退回规划：停止在原方向上继续改，用 plan_record 记录已排除的原因，重新收集证据（读手册、看寄存器快照、逻辑分析仪抓波形、核对接线），再列新的猜测；必要时请用户提供更多现象信息。';

module.exports = { detect, checkOf, state, isTestPath, isCodePath, rules, editDeniedText, stopIssue, regressionOf, Hypotheses, REPLAN_TEXT };
