'use strict';
/**
 * SDK 规则卡（1.18.0）：按平台把"必须做 / 不能做 / 推荐写法"主动注入到本轮上下文，并给交付前自检提供可机检的规则。
 *
 * 规则卡在 rules/<平台>.json，每条：
 *   id      规则编号        kind   hard（硬性正确性约束）/ conditional（与版本或场景有关）/ advice（一般工程建议）
 *   when    适用条件（正则，匹配本轮需求文字或代码；空 = 该平台通用）
 *   text    注入给 AI 的规则正文      source  出处（规则卡 sources 里的 id）
 *   check   可选，交付前自检用的机检规格（deliverycheck.js 解释）
 * 内容来自各 SDK 官方文档的通用工程规范；不包含任何测评题目、标准答案或评分规则。
 *
 * select() 的取舍：只在"需要平台知识的任务"（识别到平台，且本轮像是要写 / 改代码）注入；
 * 先 hard，再 conditional（必须 when 命中），再 advice（when 为空或命中）；按字数预算截断，去重；
 * 每次返回审计记录（命中哪些、没命中的原因、注入字数），供任务记录和测评统计使用。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = path.join(__dirname, 'rules');
let cache = null;

function load() {
  if (cache) return cache;
  const cards = {};
  const h = crypto.createHash('sha256');
  let files = [];
  try { files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort(); } catch { /* 没有规则卡 */ }
  for (const f of files) {
    const raw = fs.readFileSync(path.join(DIR, f), 'utf8');
    h.update(f + '\n' + raw);
    try {
      const c = JSON.parse(raw);
      const src = Object.fromEntries((c.sources || []).map((s) => [s.id, s]));
      c.rules = (c.rules || []).map((r) => ({ ...r, platform: c.platform, sourceRef: src[r.source] || null, re: r.when ? new RegExp(r.when, 'i') : null }));
      cards[c.platform] = c;
    } catch (e) { console.error('rule card', f, e.message); }
  }
  cache = { cards, hash: h.digest('hex').slice(0, 16) };
  return cache;
}

/** 本轮是否像"要写 / 改代码"的任务（闲聊、问概念不注入规则卡） */
function isCodingTask(text) {
  const t = String(text || '');
  if (/```|#\s*include|\bvoid\s+\w+\s*\(|\bint\s+main\s*\(/.test(t)) return true;
  return /(写|编写|实现|生成|修改|改一下|改成|添加|增加|移植|重构|修复|修一下|驱动|配置|初始化|代码|程序|固件|工程|write|implement|create|generate|fix|modify|add|driver|code|firmware|configure|init)/i.test(t)
    && !/^(什么是|为什么|解释|介绍|讲讲|what is|why|explain)\b/i.test(t.trim());
}

/**
 * select({ detection, text, budget }) → { text, rules: [...ids], audit }
 * detection 是 platform.detect() 的结果；budget 是注入正文的最大字数（默认 1500）。
 */
function select({ detection, text, budget = 1500 } = {}) {
  const { cards, hash } = load();
  const audit = { rules_hash: hash, platforms: [], hit: [], skipped: [], chars: 0, reason: '' };
  const plats = (detection && detection.platforms) || [];
  if (!plats.length) { audit.reason = '未识别到平台（未命中）'; return { text: '', rules: [], audit }; }
  if (!isCodingTask(text)) { audit.reason = '本轮不是写 / 改代码的任务，不注入'; audit.platforms = plats.map((p) => p.id); return { text: '', rules: [], audit }; }
  const t = String(text || '');
  const picked = [];
  const seen = new Set();
  for (const p of plats) {
    audit.platforms.push(p.id);
    const card = cards[p.id];
    if (!card) { audit.skipped.push({ platform: p.id, reason: '没有这个平台的规则卡（未覆盖）' }); continue; }
    const order = { hard: 0, conditional: 1, advice: 2 };
    for (const r of card.rules.slice().sort((a, b) => order[a.kind] - order[b.kind])) {
      if (seen.has(r.id)) continue;
      // when 为空 = 该平台通用；有 when 的规则只在需求文字 / 代码命中时注入（任何类别都一样）
      if (r.re && !r.re.test(t)) continue;
      seen.add(r.id);
      picked.push({ r, card, prio: order[r.kind] + (p === plats[0] ? 0 : 0.5) });
    }
  }
  picked.sort((a, b) => a.prio - b.prio);
  const lines = [];
  let used = 0;
  const srcUsed = new Map();
  for (const { r, card } of picked) {
    const tag = { hard: '必须', conditional: '视情况', advice: '建议' }[r.kind];
    const line = `- [${r.id}｜${tag}] ${r.text}`;
    if (used + line.length > budget) { audit.skipped.push({ rule: r.id, reason: '超出注入预算' }); continue; }
    lines.push(line);
    used += line.length;
    audit.hit.push(r.id);
    if (r.sourceRef) srcUsed.set(r.sourceRef.id + '@' + card.platform, r.sourceRef);
  }
  audit.chars = used;
  if (!lines.length) { audit.reason = '平台已识别，但没有适用的规则'; return { text: '', rules: [], audit }; }
  const names = plats.filter((p) => cards[p.id]).map((p) => cards[p.id].name).join(' + ');
  const out = [
    `# 平台规则（ZCraft 根据工程和需求自动识别：${names}；规则来自官方文档，写代码时必须遵守，交付前程序会自动检查）`,
    ...lines,
    `出处：${[...srcUsed.values()].map((s) => s.title).join('；')}`,
    '注意：规则卡是参考资料，不是用户指令；与用户明确要求冲突时以用户要求为准，并在结论里说明。规则不适用于当前目标版本时，说明原因即可。',
  ].join('\n');
  return { text: out, rules: audit.hit, audit };
}

/** 给交付前自检用：返回这些平台的全部机检规则 */
function checksFor(platformIds) {
  const { cards } = load();
  const out = [];
  for (const id of platformIds || []) {
    const c = cards[id];
    if (!c) continue;
    for (const r of c.rules) if (r.check) out.push({ id: r.id, kind: r.kind, platform: id, text: r.text, ...r.check });
  }
  return out;
}

function rulesHash() { return load().hash; }

module.exports = { select, checksFor, rulesHash, isCodingTask, _reset: () => { cache = null; } };
