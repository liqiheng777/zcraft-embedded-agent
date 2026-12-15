'use strict';
/**
 * 1.31.0：防原地打转（升级式）
 *
 * 1.20.0 的无进展检测只在 PostToolUse（成功路径）里数、只在第 3 次提醒一次；命令返回非零走的是
 * PostToolUseFailure，根本没被数到。结果是"改一下时间戳 → 重跑同一个测试 → 同样的断言失败"可以无限重复。
 *
 * 这里统一处理成功和失败两条路径：
 *   - 失败签名：从结果里取出第一条错误 / 断言 / 失败行，去掉数字、路径、十六进制后作为签名；
 *     结果不同（签名不同）不算重复，成功的结果会清掉之前同一条命令的失败计数。
 *   - 只看会产生结果的"动作"工具；读串口、看状态、读文件这类只观察的工具不计数。
 *   - total：同一签名出现的总次数；stale：两次出现之间没有改动任何被测源码（测试文件、工作目录外的临时文件不算）的连续次数。
 *   - 升级：total 3 次提醒换思路；5 次要求先用文字写出分析才能继续调用工具；
 *     stale 达到 8 次（或 total 达到 12 次）拦截同类命令：有人值守时请用户决定，无人值守时整理交付并报告。
 *   - 用户发来新消息时全部清零（用户可能给了新信息）。
 *
 * 不包含任何针对特定题目 / 评测的逻辑。
 */

const OBSERVE = /(^|__)(serial_read|serial_list|serial_status|serial_watch\w*|la_status|debug_status|rtt_log|project_context|requirements_\w*|chip_info|module_info|manual_search|manual_read|register_lookup|doc_search|doc_read|example_search|example_read|case_search|keil_error_help|calc_\w+|schematic_query|panel_open|hardware_ask|wiring_ask|user_action_request|memory_propose|plan_\w*)$/;
const READ_ONLY = /^(Read|Grep|Glob|LS|TodoWrite|WebSearch|WebFetch|Task|Agent|ToolSearch)$/;
const SRC_EXT = /\.(c|h|cc|cpp|cxx|hpp|hh|ino|s|S|asm|a51|ld|sct|py|rs|go|js|ts|java|cmake|mk)$|(^|\/)(CMakeLists\.txt|Makefile|platformio\.ini|sdkconfig)$/;
const TESTISH = /(^|[\\/])(tests?|test_?\w*|\w*_tests?|agent_tests|spec|__tests__)([\\/]|$)|(^|[\\/])(test_[^\\/]*|[^\\/]*_test\.[a-z]+|[^\\/]*\.test\.[a-z]+|t\.[a-z]+)$/i;
const ERR_LINE = /assert(ion)?\b.*fail|\bFAIL(ED)?\b|\berror\b|错误|失败|failed|fatal|undefined reference|not declared|no such file|exception|traceback|panic|segmentation fault|core dumped|timed? ?out/i;

function norm(s) {
  return String(s || '')
    .replace(/[A-Za-z]:\\[^\s:'"`]+/g, 'P')
    .replace(/(\/[\w.@+-]+)+/g, 'P')
    .replace(/0x[0-9a-f]+/gi, 'N')
    .replace(/\d+(\.\d+)?/g, 'N')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 工具结果里的失败签名（没有失败迹象时返回 ''）。
 * failed=false（工具正常返回）时只认明确的失败标记，避免把 "0 Error(s)"、grep 出来的 error 字样、日志里的普通 error 单词当成失败。
 */
const SUCCESS = /\b0 Error\(s\)|"ok"\s*:\s*true|\bBUILD SUCCESS|编译成功|\bALL (TESTS )?(OK|PASS(ED)?)\b|\b0 (errors?|failures?|failed)\b/i;
const STRONG = /assert(ion)?\b.*fail|\bFAIL(ED)?\b[:\s]|expected\b.*\bgot\b|期望.*实际|\berror:|^error\b|undefined reference|\bfatal\b|traceback|\bpanic\b|segmentation fault|core dumped|失败[:：]|错误[:：]|"ok"\s*:\s*false/im;
function failSignature(text, failed = true) {
  const raw = String(text || '');
  const lines = raw.split(/\\n|\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!failed && SUCCESS.test(raw) && !/assert(ion)?\b.*fail|\bFAIL(ED)?\b[:\s]/i.test(raw)) return '';
  // 断言 / 测试失败行优先，其次是明确的错误行；工具报错（failed）时才接受一般的 error / failed / timeout 字样
  let pick = lines.find((l) => /assert(ion)?\b.*fail|\bFAIL(ED)?\b[:\s]|expected\b.*\bgot\b|期望.*实际/i.test(l))
    || lines.find((l) => STRONG.test(l) && !/^exit code \d+$/i.test(l) && !/^\/bin\/\w+: line \d+:\s+\d+ (Aborted|Segmentation)/i.test(l));
  if (!pick && failed) pick = lines.find((l) => ERR_LINE.test(l) && !/^exit code \d+$/i.test(l) && !/^\/bin\/\w+: line \d+:\s+\d+ (Aborted|Segmentation)/i.test(l));
  if (pick && /"ok"\s*:\s*false/.test(pick)) {
    // 工具的 JSON 结果：用 error / message / reason 字段作为签名
    const m = /"(error|message|reason)"\s*:\s*"([^"]{1,200})"/.exec(raw);
    if (m) pick = m[2];
  }
  return pick ? norm(pick).slice(0, 240) : '';
}

/** 命令的"同类"签名：数字、路径归一化后的命令（Bash）或 工具名 + 参数 */
function commandSignature(tool, input) {
  const t = String(tool || '');
  const i = input || {};
  if (/^(Bash|PowerShell)$/.test(t)) return t + '|' + norm(i.command).slice(0, 400);
  const keys = Object.keys(i).filter((k) => !/^(description|reason|summary|why)$/.test(k)).sort();
  return t + '|' + norm(JSON.stringify(keys.map((k) => [k, i[k]]))).slice(0, 400);
}

function isObserveTool(tool) { const t = String(tool || ''); return OBSERVE.test(t) || READ_ONLY.test(t); }
function isTestPath(p) { return TESTISH.test(String(p || '').replace(/\\/g, '/')); }
function isSourcePath(p) { const s = String(p || '').replace(/\\/g, '/'); return SRC_EXT.test(s) && !isTestPath(s); }
function looksLikeTest(cmd, text) { return /\bassert|\btest|ctest|pytest|unity|run_self_tests|期望/i.test(String(cmd || '') + '\n' + String(text || '').slice(0, 2000)); }
/** 用户明确限制了做法（只提交一次、不要反复验证、不要自己写测试等） */
function workflowLimits(text) {
  const s = String(text || '');
  const hits = [];
  if (/one[- ]shot|exactly one submission|only once|只(提交|运行|跑)一次|一次性/i.test(s)) hits.push('只做一次（不要反复提交 / 重跑）');
  if (/(do not|don't|no)\s+(build|write)\s+(a\s+)?(new\s+)?(local\s+)?(harness|tests?)|不要(自己)?(写|搭)(测试|测试框架)/i.test(s)) hits.push('不要自己搭测试框架');
  if (/(do not|don't|no)\s+(spend time on\s+)?repeated (verification|testing)|spend time on repeated (verification|testing)|不要反复(验证|测试)/i.test(s)) hits.push('不要反复验证');
  return hits;
}

class LoopGuard {
  /**
   * @param {object} o
   *   changedSince(ts) → 返回 ts 之后工作目录里改动过的相对路径数组（来自目录监视）
   *   unattended → 是否无人值守
   */
  constructor(o = {}) {
    this.changedSince = o.changedSince || (() => []);
    this.unattended = !!o.unattended;
    this.limits = o.userText ? workflowLimits(o.userText) : [];
    this.sigs = new Map();      // sig → { total, stale, lastAt, cmds:Set, test, level }
    this.blocked = new Map();   // cmdSig → sig
    this.needAnalysis = false;  // 第 5 次之后：下一次调用工具前必须先写文字分析
    this.sawText = false;
    this.events = [];
  }

  reset(reason = 'user') { this.sigs.clear(); this.blocked.clear(); this.needAnalysis = false; this.events.push({ kind: 'reset', reason }); }

  /** 源码改动（Edit / Write 工具改了文件） */
  noteEdit(file) { if (isSourcePath(file)) this._lastEditAt = Date.now(); }

  /** AI 输出了文字（用于"先写分析"） */
  noteText(text) {
    if (!this.needAnalysis) return;
    this._buf = (this._buf || '') + String(text || '');
    if (this._buf.trim().length >= 40) { this.needAnalysis = false; this._buf = ''; this._denies = 0; this.events.push({ kind: 'analysis_written' }); }
  }

  _sourceChanged(since) {
    if (this._lastEditAt && this._lastEditAt > since) return true;
    try { return (this.changedSince(since) || []).some((rel) => isSourcePath(rel)); } catch { return false; }
  }

  /**
   * 工具执行后（成功或失败都调用）。返回 { level, prompt } 或 null。
   * level：'nudge' | 'analysis' | 'block'
   */
  feed(tool, input, resultText, { failed = false } = {}) {
    if (isObserveTool(tool)) return null;
    const cmd = commandSignature(tool, input);
    const sig = failSignature(resultText, failed);
    if (!sig) {
      // 这条命令这次没有失败：它之前的失败计数清掉、解除拦截
      if (!failed) for (const [k, v] of this.sigs) if (v.cmds.has(cmd)) { this.sigs.delete(k); for (const [c, s] of this.blocked) if (s === k) this.blocked.delete(c); }
      return null;
    }
    const now = Date.now();
    let st = this.sigs.get(sig);
    if (!st) { st = { total: 0, stale: 0, lastAt: 0, cmds: new Set(), test: false, level: 0 }; this.sigs.set(sig, st); }
    const changed = st.lastAt ? this._sourceChanged(st.lastAt) : true;
    st.total++;
    st.stale = changed && st.total > 1 ? 1 : st.stale + 1;
    st.lastAt = now;
    st.cmds.add(cmd);
    if (looksLikeTest(input && input.command, resultText)) st.test = true;
    const limitNote = this.limits.length ? `\n用户对做法有明确限制：${this.limits.join('；')}。按用户的限制来，不要为了"再确认一次"违反它。` : '';

    if (st.stale >= 8 || st.total >= 12) {
      for (const c of st.cmds) this.blocked.set(c, sig);
      if (st.level < 3) {
        st.level = 3;
        this.events.push({ kind: 'block', sig, total: st.total, stale: st.stale });
        const next = this.unattended
          ? '现在是无人值守：不要再重试同类命令。把当前已经完成的结果整理成可交付的状态（按用户要求该提交的提交、该保存的保存），然后如实报告：卡在哪个失败、试过哪些方法、你判断的原因、需要人来确认什么。'
          : '不要再重试同类命令。用简短的中文告诉用户：卡在哪个失败、已经试过哪些方法、你判断的原因，以及接下来的选项（例如需要用户提供什么信息、确认需求、或者允许换一种做法），然后结束本轮等用户决定。';
        return { level: 'block', sig, prompt: `ZCraft 防原地打转：同样的失败已经出现 ${st.total} 次${st.stale >= 8 ? `（其中连续 ${st.stale} 次之间被测代码没有任何改动）` : ''}，同类命令已被暂停执行。${next}${limitNote}` };
      }
      return null;
    }
    if (st.total >= 5 && st.level < 2) {
      st.level = 2;
      this.needAnalysis = true; this._buf = ''; this._denies = 0;
      this.events.push({ kind: 'analysis', sig, total: st.total });
      return { level: 'analysis', sig, prompt: `ZCraft 防原地打转：同样的失败已经出现 ${st.total} 次。调用下一个工具之前，先用文字写出分析：失败的确切含义、哪些可能原因已经排除、哪个早先的假设可能是错的、下一步打算换成什么方法以及为什么它会带来新信息。没有写出分析之前，工具调用会被拒绝。${st.test && st.stale >= 3 ? selfTestHint() : ''}${limitNote}` };
    }
    if (st.total >= 3 && st.level < 1) {
      st.level = 1;
      this.events.push({ kind: 'nudge', sig, total: st.total });
      return { level: 'nudge', sig, prompt: `ZCraft 无进展检测：同样的失败已经出现 ${st.total} 次，继续用同一种方法大概率还是失败。停下来：先说明根因是什么、哪个早先的假设可能是错的，然后换一种方法（必要时推翻之前的设计），不要只改参数重跑。${st.test && st.stale >= 2 ? selfTestHint() : ''}${limitNote}` };
    }
    return null;
  }

  /** 工具调用前：返回拒绝原因或 '' */
  check(tool, input) {
    if (this.needAnalysis && !isObserveTool(tool)) {
      // 连续拒绝 3 次仍没有文字（模型不按要求输出）时放行，避免卡死；之后靠"暂停同类命令"兜底
      this._denies = (this._denies || 0) + 1;
      if (this._denies > 3) { this.needAnalysis = false; this._denies = 0; this.events.push({ kind: 'analysis_skipped' }); return ''; }
      return '先用文字写出分析（失败的确切含义、已排除的原因、下一步换什么方法和理由），再继续调用工具。';
    }
    const cmd = commandSignature(tool, input);
    if (this.blocked.has(cmd)) {
      return this.unattended
        ? '同样的失败已经重复多次，这类命令已暂停。请整理已完成的结果并报告卡在哪里，不要再重试。'
        : '同样的失败已经重复多次，这类命令已暂停。请向用户说明卡在哪里、试过什么，等用户决定。';
    }
    return '';
  }

  /** 给统计 / 交付报告用 */
  summary() {
    return [...this.sigs.entries()].filter(([, v]) => v.total >= 3).map(([sig, v]) => ({ sig: sig.slice(0, 160), total: v.total, stale: v.stale, level: v.level }));
  }
}

function selfTestHint() {
  return '\n这个失败来自你自己写的测试，而被测代码在这期间没有改动：先回头核对测试的预期本身——对照需求说明逐条检查这个断言的输入和期望值是否真的符合要求（例如前一步的状态、阈值的边界是否满足这个期望）。测试写错时，应该改测试的预期，而不是反复调整时间、参数去"凑"通过。';
}

module.exports = { LoopGuard, failSignature, commandSignature, isObserveTool, isSourcePath, isTestPath, workflowLimits, norm };
