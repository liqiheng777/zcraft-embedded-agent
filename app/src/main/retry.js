'use strict';
/** 1.19.0：临时故障（可以自动重试）。认证、余额、步骤过多、工具缺失不算 */
function isTransient(msg) {
  const s = String(msg || '');
  if (!s) return false;
  if (/401|402|403|authentication|unauthorized|invalid.*key|insufficient|balance|max.?turns|shell_tool_missing|banned|封禁|额度/i.test(s)) return false;
  return /^stall$|ECONNRESET|ETIMEDOUT|ESOCKETTIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|socket hang up|network|fetch failed|terminated|premature|stream.*(error|closed|ended)|Connection error|timeout|timed out|\b5\d\d\b|overloaded|429|rate.?limit/i.test(s);
}

/** 1.20.0：用完本轮步数（可以从断点继续） */
function isMaxTurns(msg) { return /max.?turns|maximum number of turns|error_max_turns/i.test(String(msg || '')); }
module.exports = { isTransient, isMaxTurns };
