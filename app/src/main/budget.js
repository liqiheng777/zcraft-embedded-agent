'use strict';
/** 1.20.0：思考深度与步数预算、隐藏的内置工具、对用户的报错文字（从 engine.js 拆出，便于单元测试） */
/** 1.20.0：ZCraft 不使用的 SDK 内置工具 */
const UNUSED_BUILTINS = ['ListAgents', 'ReadNotifications', 'ReportFindings', 'ScheduleWakeup', 'SendUserMessage', 'ShowOnboardingRolePicker', 'Skill', 'CronCreate', 'CronList', 'CronDelete', 'RemoteTrigger', 'PushNotification', 'Monitor'];

/**
 * 1.20.0：思考深度与步数预算。
 * depth：instant 即时 / light 轻度 / medium 中等 / deep 深度 / ultra；auto = 按任务分级自动选。
 * DeepSeek 兼容接口支持 thinking enabled/disabled 和 effort，不支持 budget_tokens。
 */
// 1.24.0：每轮步数上限翻三倍（用户反馈"用完了本轮的步数"出现太频繁：中等深度 80 步，实际任务常常要 100 步左右）。
// 整个任务仍有总上限（limits.js：工具调用 600 次、2 小时），所以单轮放宽不会让任务无限跑下去；上下文变长时 SDK 会自动压缩。
const DEPTHS = {
  instant: { thinking: { type: 'disabled' }, effort: 'low', maxTurns: 60, review: false },
  light: { thinking: { type: 'adaptive' }, effort: 'low', maxTurns: 120, review: false },
  medium: { thinking: { type: 'adaptive' }, effort: 'medium', maxTurns: 240, review: true },
  deep: { thinking: { type: 'adaptive' }, effort: 'high', maxTurns: 360, review: true },
  ultra: { thinking: { type: 'adaptive' }, effort: 'max', maxTurns: 600, review: true, reverse: true },
};
function budgetFor({ tier = 'standard', depth = 'auto' } = {}) {
  let d = DEPTHS[depth] ? depth : ({ fast: 'light', standard: 'medium', complex: 'deep' }[tier] || 'medium');
  const b = { depth: d, tier, ...DEPTHS[d] };
  b.reverse = !!(b.reverse || (b.review && tier === 'complex'));
  return b;
}

function friendlyError(msg) {
  const s = String(msg || '');
  if (/401|authentication|invalid.*key|unauthorized/i.test(s)) return 'AI 服务认证失败，请联系管理员检查服务配置。';
  if (/402|insufficient|balance|quota/i.test(s)) return '平台的 AI 服务账户余额不足（这不是对你的使用限制），请联系管理员处理。';
  if (/429|rate.?limit|overload/i.test(s)) return '当前使用人数较多，请稍等几秒再试。';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|fetch failed/i.test(s)) return '网络连接失败，请检查网络后重试。';
  if (/max.?turns|maximum number of turns|error_max_turns/i.test(s)) return '这个任务用完了本轮的步数，已保存进度；会自动从断点继续。';
  if (/shell_tool_missing|PowerShell/i.test(s)) return '无法启动命令行工具（PowerShell），请确认系统 PowerShell 可用。';
  // 1.20.0：对用户的报错里不出现底层引擎的名字
  const clean = s.replace(/Claude Code( returned an error result)?:?\s*/gi, '').replace(/\bClaude\b/gi, 'AI').replace(/Anthropic/gi, 'AI 服务');
  return '出错了：' + (clean.length > 200 ? clean.slice(0, 200) + '…' : clean || '未知错误');
}

module.exports = { UNUSED_BUILTINS, DEPTHS, budgetFor, friendlyError };
