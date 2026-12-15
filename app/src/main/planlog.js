'use strict';
/**
 * 1.23.0：方案记录（总任务书第 4 章"记录 plan 版本、决策与证据、废弃方案、假设、影响范围、可复用成果、需重新执行的验证"）。
 *
 * 存在项目的 .zcraft/plan-log.json（没有项目时存在工作目录下），按时间追加，最多保留 300 条。
 * 记录来源分两种：
 *   AI 用 plan_record 主动记录（决策、放弃的方案、假设、需要重新验证的内容）；
 *   程序自动记录（失败分流、无进展、任务上限、架构方案版本）。
 * 用途：续做 / 新会话时提醒 AI 不要重走已经放弃的方案；用户在工作区里看得到决策过程。
 * 独立审查不读这份记录（它包含开发者的主观推理，审查只看原始需求和证据）。
 */
const fs = require('fs');
const path = require('path');

const KINDS = { decision: '决策', abandon: '放弃的方案', assumption: '假设', verify: '需要重新验证', route: '失败分流', replan: '重新规划', limit: '任务上限', note: '备注' };
const MAX = 300;

function file(root) { return path.join(root, '.zcraft', 'plan-log.json'); }

function load(root) {
  if (!root) return { entries: [] };
  try { const j = JSON.parse(fs.readFileSync(file(root), 'utf8')); return { entries: Array.isArray(j.entries) ? j.entries : [] }; } catch { return { entries: [] }; }
}

function add(root, e) {
  if (!root) return null;
  const kind = KINDS[e.kind] ? e.kind : 'note';
  const entry = {
    id: 'pl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    at: Date.now(), kind, by: e.by === 'program' ? 'program' : 'ai',
    text: String(e.text || '').slice(0, 600),
    evidence: e.evidence ? String(e.evidence).slice(0, 400) : undefined,
    scope: e.scope ? String(e.scope).slice(0, 200) : undefined,
    task_id: e.task_id || undefined,
    status: kind === 'assumption' ? (e.status || 'open') : undefined,
  };
  if (!entry.text) return null;
  const j = load(root);
  j.entries.push(entry);
  j.entries = j.entries.slice(-MAX);
  try {
    fs.mkdirSync(path.dirname(file(root)), { recursive: true });
    fs.writeFileSync(file(root) + '.tmp', JSON.stringify(j, null, 1));
    fs.renameSync(file(root) + '.tmp', file(root));
  } catch { return null; }
  return entry;
}

/** 把一条假设标成已确认 / 已推翻 */
function settle(root, id, status, evidence) {
  const j = load(root);
  const e = j.entries.find((x) => x.id === id);
  if (!e || e.kind !== 'assumption') return null;
  e.status = status === 'refuted' ? 'refuted' : 'confirmed';
  e.settled_at = Date.now();
  if (evidence) e.settle_evidence = String(evidence).slice(0, 400);
  fs.writeFileSync(file(root), JSON.stringify(j, null, 1));
  return e;
}

/** 给 AI 的简短提示：放弃过的方案、被推翻的假设、还没确认的假设（续做和新会话时带上） */
function brief(root, { limit = 12 } = {}) {
  const j = load(root);
  const pick = j.entries.filter((e) => e.kind === 'abandon' || (e.kind === 'assumption' && e.status !== 'confirmed') || e.kind === 'replan').slice(-limit);
  if (!pick.length) return '';
  return '<zcraft-plan-log>\n（ZCraft 方案记录：之前放弃的方案和没确认的假设，不要重走放弃过的路）\n'
    + pick.map((e) => `- [${KINDS[e.kind]}${e.kind === 'assumption' ? (e.status === 'refuted' ? '·已推翻' : '·未确认') : ''}] ${e.text}${e.evidence ? `（依据：${e.evidence}）` : ''}`).join('\n')
    + '\n</zcraft-plan-log>\n';
}

module.exports = { KINDS, load, add, settle, brief, file };
