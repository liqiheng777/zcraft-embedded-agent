'use strict';
/**
 * 1.23.0：任务硬上限（总任务书第 4 章"预算按任务和阶段分配，可配置总 Token / 工具调用 / 耗时 / 修复轮次 / 重规划次数，设硬上限"）。
 *
 * 一个"任务"包括它的自动续做（步数用完、断流后自动从断点继续的那几轮），所以按 resume_of 链累计。
 * 由程序判定，不交给 AI：超过上限就停止本轮，如实交付已有成果和缺什么，不再自动续做。
 * 上限可以在设置里调整；0 或留空表示不限制这一项。
 */
// 12-10 定：上限是产品默认值，用户看不到也不用设置；Token 不设上限（0 = 不限制）
const DEFAULTS = {
  maxTokensK: 0,        // 输入 + 输出 Token（千），不设上限
  maxMinutes: 120,      // 实际耗时（分钟），等待用户回答 / 授权的时间不算
  maxToolCalls: 600,    // 工具调用次数
  maxRepairs: 8,        // 修复轮次：交付前自检、独立验收、无进展检测触发的修复
  maxReplans: 4,        // 重新规划次数：失败分流退回规划、方案修订
};
const LABELS = { maxTokensK: 'Token 用量', maxMinutes: '耗时', maxToolCalls: '工具调用次数', maxRepairs: '修复轮次', maxReplans: '重新规划次数' };

/** 界面上没有这项设置；settings.taskLimits 只给自动测试用（测试里把上限调小来验证停止逻辑） */
function config(settings = {}) {
  const s = (settings && settings.taskLimits) || {};
  const out = {};
  for (const k of Object.keys(DEFAULTS)) {
    const v = s[k];
    out[k] = v === 0 || v === '0' ? 0 : Number.isFinite(+v) && +v > 0 ? +v : DEFAULTS[k];
  }
  return out;
}

/** 新的计数器；prev 是上一轮（同一任务链）结束时的累计值 */
function counter(prev = null) {
  const p = prev || {};
  return { tokens: p.tokens || 0, ms: p.ms || 0, tools: p.tools || 0, repairs: p.repairs || 0, replans: p.replans || 0, rounds: (p.rounds || 0) + 1 };
}

/** 一条 assistant 消息的用量（同一请求的流式分片 SDK 会重复带 usage，调用方按 message.id 去重） */
function tokensOf(usage) {
  if (!usage) return 0;
  return (usage.input_tokens || 0) + (usage.output_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
}

/** 检查是否超限；返回第一个超出的项目，没有返回 null */
function exceeded(c, cfg) {
  if (cfg.maxTokensK && c.tokens > cfg.maxTokensK * 1000) return { key: 'maxTokensK', used: Math.round(c.tokens / 1000) + 'K', limit: cfg.maxTokensK + 'K' };
  if (cfg.maxMinutes && c.ms > cfg.maxMinutes * 60000) return { key: 'maxMinutes', used: Math.round(c.ms / 60000) + ' 分钟', limit: cfg.maxMinutes + ' 分钟' };
  if (cfg.maxToolCalls && c.tools > cfg.maxToolCalls) return { key: 'maxToolCalls', used: c.tools + ' 次', limit: cfg.maxToolCalls + ' 次' };
  if (cfg.maxRepairs && c.repairs > cfg.maxRepairs) return { key: 'maxRepairs', used: c.repairs + ' 轮', limit: cfg.maxRepairs + ' 轮' };
  if (cfg.maxReplans && c.replans > cfg.maxReplans) return { key: 'maxReplans', used: c.replans + ' 次', limit: cfg.maxReplans + ' 次' };
  return null;
}

/** 接近上限（80%）时提醒 AI 收尾：优先保证已完成部分可用、写清楚还缺什么 */
function nearing(c, cfg) {
  const r = [];
  if (cfg.maxTokensK && c.tokens > cfg.maxTokensK * 800) r.push('Token');
  if (cfg.maxMinutes && c.ms > cfg.maxMinutes * 48000) r.push('耗时');
  if (cfg.maxToolCalls && c.tools > cfg.maxToolCalls * 0.8) r.push('工具调用');
  return r;
}

function message(x) {
  return `已达到任务上限：${LABELS[x.key]} ${x.used}（上限 ${x.limit}）。ZCraft 已停止这个任务，下面是到目前为止的成果；需要继续的话，直接发消息让 AI 接着做。`;
}

module.exports = { DEFAULTS, LABELS, config, counter, tokensOf, exceeded, nearing, message };
