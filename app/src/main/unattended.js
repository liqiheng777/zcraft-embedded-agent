'use strict';
/**
 * 无人值守模式（1.14.0，改造计划第 10 条）
 *
 * 用户给出目标和验收条件，设定烧录次数上限（用户自定义，最多 10 次），然后离开；AI 自己"改代码 → 编译 → 烧录 → 读串口验证"，
 * 直到验收通过或碰到上限，最后写一份结束报告，并发桌面通知。
 *
 * 程序强制的边界（不依赖模型自觉）：
 *  - 烧录次数：用户设定，1–10 次，整个无人值守任务累计（不是每轮）；用完后烧录直接拒绝；
 *  - 总时长：程序内部上限（默认 60 分钟，最长 120 分钟），到时停止当前一轮；
 *  - 轮数：程序内部上限 MAX_ROUNDS 轮（每轮是一次完整的 AI 任务，结束后程序决定是否继续）；
 *  - 自动修复边界（autofix.js）照常生效：同样的错误连续出现、硬件 / 连接问题等，立即停止并报告；
 *  - 需要用户操作（权限确认、接线、按复位、换板子）时停下来通知用户，不自己猜；
 *  - 费用上限暂不设（还没有用户额度 / 会员功能），以后加上额度后再做用量限制。
 * "验收通过"由 AI 用 unattended_report 报告，必须附上证据（串口输出、测试结果）；报告里如实写明证据，用户回来后自己判断。
 */
const crypto = require('crypto');

const MAX_FLASH = 10;
const MAX_ROUNDS = 8;
const DEFAULT_MINUTES = 60;
const MAX_MINUTES = 120;
const MIN_MINUTES = 5;

const STATUS_TEXT = {
  running: '进行中',
  passed: '验收通过',
  failed: '没有达到验收条件',
  need_user: '需要你处理',
  limit_flash: '烧录次数用完',
  limit_time: '到达时长上限',
  limit_rounds: '到达轮数上限',
  stopped: '你停止了无人值守',
  error: '出错停止',
};

function normalize({ goal, criteria, flashLimit, minutes } = {}) {
  const g = String(goal || '').trim();
  const c = String(criteria || '').trim();
  if (!g) throw new Error('请填写目标：要 AI 完成什么');
  if (!c) throw new Error('请填写验收条件：怎样算完成（例如串口输出什么、LED 怎么闪）');
  let f = Math.floor(Number(flashLimit));
  if (!Number.isFinite(f) || f < 1) f = 5;
  if (f > MAX_FLASH) f = MAX_FLASH;
  let m = Math.floor(Number(minutes));
  if (!Number.isFinite(m) || m <= 0) m = DEFAULT_MINUTES;
  m = Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, m));
  return { goal: g.slice(0, 1500), criteria: c.slice(0, 1500), flashLimit: f, minutes: m };
}

function create(cfg, now = Date.now()) {
  const n = normalize(cfg);
  return { id: 'ua-' + now.toString(36) + crypto.randomBytes(2).toString('hex'), ...n, maxRounds: MAX_ROUNDS, rounds: 0, flashes: 0, startedAt: now, deadline: now + n.minutes * 60000, status: 'running', reports: [], log: [] };
}

const active = (st) => !!st && st.status === 'running';
const remainingMs = (st, now = Date.now()) => Math.max(0, st.deadline - now);

/** 烧录前调用：没超上限时计一次并允许 */
function takeFlash(st) {
  if (!active(st)) return { ok: false, message: '无人值守已经结束，不能再烧录' };
  if (st.flashes >= st.flashLimit) return { ok: false, limit: true, message: `无人值守的烧录次数已经用完（用户设定 ${st.flashLimit} 次）。不要再烧录，用 unattended_report 报告当前结果（status 选 failed，写明进展和卡在哪里）。` };
  st.flashes++;
  return { ok: true, used: st.flashes, left: st.flashLimit - st.flashes };
}

function addReport(st, r) {
  const status = ['passed', 'failed', 'need_user'].includes(r && r.status) ? r.status : null;
  if (!status) throw new Error('status 只能是 passed / failed / need_user');
  const summary = String(r.summary || '').trim().slice(0, 3000);
  const evidence = String(r.evidence || '').trim().slice(0, 3000);
  if (!summary) throw new Error('请写 summary：做了什么、结果如何');
  if (status === 'passed' && evidence.length < 4) throw new Error('报告验收通过时必须附上证据（串口输出、测试结果原文）；没有证据不能算通过');
  const rep = { status, summary, evidence, round: st.rounds, at: Date.now() };
  st.reports.push(rep);
  return rep;
}

/** 每轮开始时调用（计轮数） */
function beginRound(st) { st.rounds++; return st.rounds; }

/**
 * 每轮结束后调用：决定继续还是结束。
 * finalStatus: 本轮的结束状态（done / stopped / error）；report: 本轮 AI 的报告（可能没有）；timedOut: 本轮因时长上限被停止
 */
function afterTurn(st, { finalStatus, report, timedOut, userStopped, now = Date.now() } = {}) {
  if (!active(st)) return { action: 'finish', status: st.status };
  let status = null;
  if (userStopped) status = 'stopped';
  else if (timedOut) status = 'limit_time';
  else if (report) status = report.status;
  else if (finalStatus === 'error') status = 'error';
  else if (finalStatus === 'stopped') status = 'stopped';
  else if (now >= st.deadline) status = 'limit_time';
  else if (st.flashes >= st.flashLimit) status = 'limit_flash';
  else if (st.rounds >= st.maxRounds) status = 'limit_rounds';
  st.log.push({ round: st.rounds, finalStatus, report: report ? report.status : '', at: now });
  if (!status) return { action: 'continue' };
  st.status = status;
  st.endedAt = now;
  return { action: 'finish', status };
}

function stop(st, now = Date.now()) {
  if (!active(st)) return false;
  st.status = 'stopped';
  st.endedAt = now;
  return true;
}

/** 附在每轮消息前面的说明 */
function roundPrompt(st, now = Date.now()) {
  const left = Math.round(remainingMs(st, now) / 60000);
  const prev = st.log.length ? `\n前面各轮：${st.log.map((l) => `第 ${l.round} 轮${l.finalStatus === 'done' ? '结束' : l.finalStatus}`).join('，')}。接着上一轮的进展做，不要从头再来；先看看工程文件和上一轮的结果。` : '';
  return `<unattended-mode>
现在是【无人值守模式】：用户已经离开，不能回答问题，也不能确认操作。你要自己完成"改代码 → 编译 → 烧录 → 读串口 / 测试验证"，直到满足验收条件。
目标：${st.goal}
验收条件：${st.criteria}
程序设定的边界（到了会被程序强制停止）：
- 烧录次数：整个任务最多 ${st.flashLimit} 次，已用 ${st.flashes} 次，还剩 ${st.flashLimit - st.flashes} 次。每次烧录前先编译通过、确认改动有把握，不要拿烧录试错。
- 时间：还剩约 ${left} 分钟；这是第 ${st.rounds} 轮（最多 ${st.maxRounds} 轮）。
规则：
1. 不要问用户问题（hardware_ask、workdir_ask 等不会有人回答）；需要用户动手的事（接线、按复位、上电、换板子、装驱动、确认权限）直接用 unattended_report 报告 need_user，写清要用户做什么。
2. 验证必须有证据：用 serial_log / serial_test / rtt_log / 调试工具读到的实际输出和验收条件对照；下载成功不等于功能正常。
3. 满足验收条件时调用 unattended_report（status: passed，evidence 贴上原始输出）；确定做不到（芯片 / 硬件限制、试了几种方法都不行）时报告 failed，写明试过什么、卡在哪里、建议下一步。
4. 本轮做不完也没关系：在回复里写清当前进度和下一步打算，程序会开新的一轮继续（新一轮在新的会话里进行，只能看到你写的进度）。
5. 不改动与目标无关的文件；不关掉功能、删代码来"让编译通过"；不修改验收条件。${prev}
</unattended-mode>

`;
}

function fmtDuration(ms) {
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时 ${m % 60} 分钟`;
}

/** 结束报告（Markdown） */
function finalReport(st) {
  const last = st.reports[st.reports.length - 1];
  const lines = [
    `## 无人值守结束：${STATUS_TEXT[st.status] || st.status}`,
    '',
    `- 目标：${st.goal.replace(/\s+/g, ' ')}`,
    `- 验收条件：${st.criteria.replace(/\s+/g, ' ')}`,
    `- 用时 ${fmtDuration((st.endedAt || Date.now()) - st.startedAt)}，共 ${st.rounds} 轮，烧录 ${st.flashes} / ${st.flashLimit} 次`,
  ];
  if (last) {
    lines.push('', `### AI 的报告（第 ${last.round} 轮）`, '', last.summary);
    if (last.evidence) lines.push('', '证据：', '', '```', last.evidence, '```');
  } else {
    const why = { limit_flash: '烧录次数用完，AI 没有给出最终报告。', limit_time: '到达时长上限，当前一轮被停止。', limit_rounds: '到达轮数上限，AI 没有给出最终报告。', stopped: '你停止了无人值守。', error: '上一轮出错停止。' }[st.status] || '';
    if (why) lines.push('', why + '最后的进度见上面最近一轮的回复。');
  }
  if (st.status === 'passed') lines.push('', '> 结论来自 AI 读到的输出；请回来后在板子上实际看一下是否符合预期。');
  if (st.status === 'need_user') lines.push('', '> 处理完后，可以再次开启无人值守继续，或直接在对话里告诉 AI。');
  return lines.join('\n');
}

/** 桌面通知的文字 */
function notifyText(st) {
  const last = st.reports[st.reports.length - 1];
  const body = last ? last.summary.replace(/\s+/g, ' ').slice(0, 120) : `共 ${st.rounds} 轮，烧录 ${st.flashes} 次`;
  return { title: `无人值守：${STATUS_TEXT[st.status] || st.status}`, body };
}

function view(st) {
  if (!st) return null;
  const { id, goal, criteria, flashLimit, minutes, maxRounds, rounds, flashes, startedAt, deadline, status, endedAt } = st;
  return { id, goal, criteria, flashLimit, minutes, maxRounds, rounds, flashes, startedAt, deadline, status, endedAt, statusText: STATUS_TEXT[status] || status };
}

module.exports = { MAX_FLASH, MAX_ROUNDS, MAX_MINUTES, DEFAULT_MINUTES, STATUS_TEXT, normalize, create, active, remainingMs, takeFlash, addReport, beginRound, afterTurn, stop, roundPrompt, finalReport, notifyText, view };
