'use strict';
/**
 * Keil 编译 / 下载日志解析（纯函数，不依赖 Electron，便于单元测试）
 * 覆盖：ARMCC5、ARMCLANG（AC6）、C51 / A51、链接器（armlink L6xxx、BL51 L xx）、MDK-Lite 代码大小限制、
 *       返回码与日志矛盾、超时、工具启动失败、日志缺失或是旧日志。
 */

/** Keil 在中文 Windows 上按系统代码页（GBK）写日志；先按 UTF-8 严格解码，失败再按 GB18030 */
function decodeLog(buf) {
  if (!buf || !buf.length) return '';
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { /* 不是 UTF-8 */ }
  try { return new TextDecoder('gb18030').decode(buf); } catch { return Buffer.from(buf).toString('latin1'); }
}

function parseLog(log) {
  const items = [];
  const lines = String(log).split(/\r?\n/);
  let target = '';
  const targets = [];
  for (const line of lines) {
    let m;
    if ((m = line.match(/^Build target '([^']+)'/) || line.match(/^Rebuild target '([^']+)'/))) { target = m[1]; targets.push(target); continue; }
    const push = (o) => items.push({ ...o, target: target || undefined });
    // ARMCC5：file(12): error:  #20: xxx；AC6 也可能是 file(12): error: xxx
    if ((m = line.match(/^(.+?)\((\d+)\):\s*(error|warning|fatal error|note)\s*:?\s*(.*)$/i))) {
      if (/^note$/i.test(m[3])) continue;
      push({ file: m[1].trim(), line: +m[2], level: /^warn/i.test(m[3]) ? 'warning' : 'error', msg: m[4].trim() });
    } else if ((m = line.match(/^(.+?):(\d+):(\d+):\s*(error|warning|fatal error):\s*(.*)$/i))) {
      // AC6（clang 风格）：file:12:5: error: xxx
      push({ file: m[1].trim(), line: +m[2], col: +m[3], level: /^warn/i.test(m[4]) ? 'warning' : 'error', msg: m[5].trim() });
    } else if ((m = line.match(/\*\*\*\s*(ERROR|WARNING)\s+(C\d+|A\d+)\s+IN LINE\s+(\d+)\s+OF\s+(.+?):\s*(.*)$/i))) {
      // C51 / A51：*** ERROR C141 IN LINE 12 OF main.c: syntax error
      push({ file: m[4].trim(), line: +m[3], level: /^error$/i.test(m[1]) ? 'error' : 'warning', msg: `${m[2]} ${m[5]}`.trim() });
    } else if ((m = line.match(/(Error|Warning):\s*(L\d{4}[A-Z]?):\s*(.*)$/))) {
      // armlink：Error: L6218E: Undefined symbol xxx；L6050U：代码超过免费版限制
      push({ file: '(链接)', line: 0, level: m[1].toLowerCase(), msg: `${m[2]}: ${m[3]}`, code: m[2] });
    } else if ((m = line.match(/\*\*\*\s*(ERROR|WARNING)\s+(L\d+):\s*(.*)$/i))) {
      push({ file: '(链接)', line: 0, level: /^error$/i.test(m[1]) ? 'error' : 'warning', msg: `${m[2]}: ${m[3]}`, code: m[2] });
    }
  }
  const sums = [...String(log).matchAll(/"[^"]*"\s*-\s*(\d+)\s*Error\(s\),\s*(\d+)\s*Warning\(s\)\./g)];
  const summary = sums.length ? sums[sums.length - 1][0] : '';
  const errCount = sums.reduce((n, m) => n + +m[1], 0);
  const size = (String(log).match(/Program Size:.*$/m) || [])[0] || '';
  const limit = /L6050U|code size of this image .* exceeds the maximum allowed|\*\*\* (?:ERROR|FATAL ERROR) L250: CODE SIZE LIMIT IN RESTRICTED VERSION EXCEEDED/i.test(log);
  return { items, summary, errorCount: sums.length ? errCount : null, size, targets, sizeLimit: limit };
}

const EXIT = {
  0: '成功，无错误无警告', 1: '成功，有警告', 2: '有错误', 3: '致命错误',
  11: '无法打开工程文件', 12: '找不到对应的芯片（Device），请安装芯片包', 13: '写入工程文件失败', 15: '访问文件出错', 20: '未知错误',
};

/**
 * 综合返回码和日志判断编译结果。
 * run：{ code, timeout, error }；log：解码后的日志文本（可能为空）；logFresh：日志是否是本次生成的
 */
function interpret(run, log, { logFresh = true, kind = 'build' } = {}) {
  const parsed = parseLog(logFresh ? log : '');
  const errors = parsed.items.filter((i) => i.level !== 'warning');
  const warnings = parsed.items.filter((i) => i.level === 'warning');
  const notes = [];
  let ok;
  if (run.timeout) { ok = false; notes.push(`${kind === 'build' ? '编译' : '下载'}超时，已停止 Keil 进程`); }
  else if (run.code === -2) { ok = false; notes.push('无法启动 Keil：' + (run.error || '未知原因')); }
  else {
    const codeOk = run.code === 0 || run.code === 1;
    const logErr = errors.length > 0 || (parsed.errorCount != null && parsed.errorCount > 0);
    if (codeOk && logErr) { ok = false; notes.push('Keil 返回"成功"，但日志里有错误：以日志为准，判定为失败'); }
    else if (!codeOk && parsed.errorCount === 0 && !errors.length && kind === 'build' && logFresh && log) { ok = false; notes.push(`Keil 返回码 ${run.code}（${EXIT[run.code] || '未知'}），但日志显示 0 个错误：结果不确定，请在 Keil 中确认`); }
    else ok = codeOk;
  }
  if (!logFresh) notes.push('没有拿到本次的日志文件（只找到旧日志或没有日志），无法列出具体错误');
  if (parsed.sizeLimit) notes.push('代码大小超过了 Keil 免费版的限制（MDK-Lite 为 32 KB，C51 评估版为 2 KB）。可以：打开优化（-O1 以上）、去掉不用的库和字库、改用标准库或寄存器方式，或者使用正式授权的 Keil');
  if (parsed.targets.length > 1) notes.push(`本次编译了 ${parsed.targets.length} 个 Target：${parsed.targets.join('、')}`);
  return {
    ok,
    result: run.timeout ? '超时' : (EXIT[run.code] || run.error || ('退出码 ' + run.code)),
    errors: errors.slice(0, 50), warnings: warnings.slice(0, 30),
    summary: parsed.summary, size: parsed.size, targets: parsed.targets,
    size_limit: parsed.sizeLimit, notes,
  };
}

module.exports = { decodeLog, parseLog, interpret, EXIT };
