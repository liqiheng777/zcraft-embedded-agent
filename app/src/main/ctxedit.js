'use strict';
/**
 * 1.31.0：清理较早的工具结果（参考 Claude 的上下文编辑 / microcompact）
 *
 * 模型接口不记得上一次请求，每一步都要把整段对话重新发一遍。几十步之前读过的大文件、长日志一直留在对话里，
 * 每一步都在重复计费。这里在本机中转（privacy.Relay）里改写发往 /v1/messages 的请求：
 *   - 估算的上下文超过 trigger（默认 10 万 token）时，把"最近 keepRecent（10）条以外、内容较长"的工具结果换成一行说明（工具名 + 参数 + 原长度），
 *     需要时 AI 可以重新调用工具读取；
 *   - 清理是"批量 + 粘性"的：一次清一批，记住清过哪些，之后每次请求按同样方式改写，
 *     所以只有清理发生的那一步前缀缓存失效，之后每一步照常命中缓存；
 *   - 不清理拿不回来的结果：用户的回答（接线、确认、动手操作的结果）、串口 / 逻辑分析 / 调试 / 寄存器快照这类当时的硬件观测；
 *   - 只改工具结果的内容，不动 AI 自己说的话、思考和工具调用本身，tool_use / tool_result 的配对保持不变；
 *   - 用户发的图片不清理（每张最多约 1k token，且基本命中缓存），只清理工具结果里的图片。
 */
const crypto = require('crypto');

const DEF = { trigger: 100000, keepRecent: 10, minChars: 1200 };
const KEEP_TOOL = /(^|__)(user_action_request|hardware_ask|wiring_ask|AskUserQuestion|memory_propose|requirements_confirm|serial_\w+|la_\w+|debug_\w+|rtt_log|register_snapshot|wave_stats|logic_\w+|unfreeze\w*|test_unfreeze|plan_confirm|task_split)$/;

const states = new Map();   // 会话 key → { cleared: Map<tool_use_id, text>, at }

function convKey(body) {
  const msgs = (body && body.messages) || [];
  const first = msgs.find((m) => m.role === 'user');
  const txt = !first ? '' : typeof first.content === 'string' ? first.content : (first.content || []).map((c) => c.text || (c.type === 'image' ? '[img]' : '')).join('\n');
  // 系统提示里的计费标记行每个版本不同，不参与区分会话
  const sys = typeof body.system === 'string' ? body.system : JSON.stringify((body.system || []).filter((b) => !/^x-anthropic-billing-header/.test(String((b && b.text) || ''))));
  return crypto.createHash('sha1').update(String(body.model || '') + '\n' + sys.slice(0, 4000) + '\n' + txt.slice(0, 4000)).digest('hex');
}

/** 粗略估算 token：中日韩字符约 1 字 1 token，其余约 3.5 字符 1 token（图片按 1000 计） */
function estimateTokens(body) {
  let cjk = 0, other = 0, imgs = 0;
  const walk = (v) => {
    if (v == null) return;
    if (typeof v === 'string') { const n = (v.match(/[　-鿿가-힯＀-￯]/g) || []).length; cjk += n; other += v.length - n; return; }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (typeof v === 'object') {
      if (v.type === 'image') { imgs++; return; }
      for (const k of Object.keys(v)) if (k !== 'signature') walk(v[k]);
    }
  };
  walk(body.system); walk(body.tools); walk(body.messages);
  return Math.round(cjk + other / 3.5 + imgs * 1000);
}

function resultText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => (x.type === 'text' ? x.text : x.type === 'image' ? '[图片]' : '')).join('\n');
  return '';
}

function shortInput(input) {
  const i = input || {};
  const v = i.command || i.file_path || i.path || i.pattern || i.query || i.url || i.name || i.chip || '';
  const s = v ? String(v) : JSON.stringify(i);
  return s.replace(/\s+/g, ' ').slice(0, 160);
}

/**
 * 改写请求体（原地修改并返回统计）。opts.trigger / keepRecent / minChars 可覆盖默认值。
 * 返回 { changed, clearedNow, clearedTotal, before, after }
 */
function apply(body, opts = {}) {
  const o = { ...DEF, ...opts };
  if (!body || !Array.isArray(body.messages)) return { changed: false };
  const key = convKey(body);
  let st = states.get(key);
  // 收集工具调用（id → 名称 / 参数）和工具结果（按出现顺序）
  const uses = new Map();
  const results = [];
  body.messages.forEach((m) => {
    if (!Array.isArray(m.content)) return;
    for (const c of m.content) {
      if (m.role === 'assistant' && c.type === 'tool_use') uses.set(c.id, c);
      if (m.role === 'user' && c.type === 'tool_result') results.push(c);
    }
  });
  if (!results.length) return { changed: false };
  const replace = (r, text) => { r.content = text; };
  let changed = false;
  // 1. 之前清理过的：按记住的说明原样改写（保证前缀和上一次请求一致）
  if (st) for (const r of results) { const t = st.cleared.get(r.tool_use_id); if (t != null) { replace(r, t); changed = true; } }
  const before = estimateTokens(body);
  let clearedNow = 0;
  // 2. 超过阈值：一次清理一批（最近 keepRecent 条以外、足够长、可以重新获取的）
  if (before > o.trigger) {
    if (!st) { st = { cleared: new Map(), at: Date.now() }; states.set(key, st); }
    const cand = results.slice(0, Math.max(0, results.length - o.keepRecent));
    for (const r of cand) {
      if (st.cleared.has(r.tool_use_id)) continue;
      const use = uses.get(r.tool_use_id);
      const name = use ? String(use.name || '') : '';
      if (!use || KEEP_TOOL.test(name)) continue;
      const txt = resultText(r.content);
      const hasImg = Array.isArray(r.content) && r.content.some((x) => x.type === 'image');
      if (txt.length < o.minChars && !hasImg) continue;
      const note = `[ZCraft 已清理这条较早的工具结果以节省上下文（原约 ${txt.length} 字${hasImg ? '，含图片' : ''}）。工具：${name.replace(/^mcp__zcraft__/, '')}；参数：${shortInput(use.input)}。需要其中的内容时重新调用工具读取，不要凭记忆猜测。]`;
      st.cleared.set(r.tool_use_id, note);
      replace(r, note);
      clearedNow++;
      changed = true;
    }
  }
  if (st) { st.at = Date.now(); trim(); }
  return { changed, clearedNow, clearedTotal: st ? st.cleared.size : 0, before, after: changed ? estimateTokens(body) : before };
}

function trim() {
  if (states.size <= 60) return;
  const old = [...states.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, states.size - 60);
  for (const [k] of old) states.delete(k);
}

function _reset() { states.clear(); }

module.exports = { apply, estimateTokens, convKey, DEF, KEEP_TOOL, _reset };
