'use strict';
/**
 * 单任务重复调用防护（V2.1 第六节 P0）：同一轮里用完全相同的参数反复调用同一个工具，
 * 通常说明 AI 陷入了"修复 → 失败 → 再修复"的循环。超过上限后拒绝，并要求 AI 把情况交还给用户决定。
 * 这是单个任务的程序保护，不是对用户用量的限制。
 */
const LIMITS = { default: 4, keil_build: 6, Read: 8, Grep: 8, Glob: 8 };

class RepeatGuard {
  constructor(limits = LIMITS) { this.limits = limits; this.counts = new Map(); }
  static key(tool, input) {
    let s;
    try { s = JSON.stringify(input, Object.keys(input || {}).sort()); } catch { s = String(input); }
    return tool + '|' + s;
  }
  /** 返回 null 表示允许；否则返回拒绝说明 */
  check(tool, input) {
    const short = String(tool).replace(/^mcp__zcraft__/, '');
    const k = RepeatGuard.key(short, input);
    const n = (this.counts.get(k) || 0) + 1;
    this.counts.set(k, n);
    const lim = this.limits[short] || this.limits.default;
    if (n <= lim) return null;
    return `这一轮已经用完全相同的参数调用 ${short} ${n - 1} 次了，继续重复不会得到新结果。请停止重试，向用户说明：已经尝试了什么、每次的结果、你认为卡在哪里，以及接下来可选的做法，由用户决定是否继续。`;
  }
}

module.exports = { RepeatGuard, LIMITS };
