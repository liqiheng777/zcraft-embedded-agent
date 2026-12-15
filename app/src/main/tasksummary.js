'use strict';
/**
 * 1.27.0：任务结果摘要（从真实失败里学习的闭环）。
 *
 * 每个任务结束时生成一条摘要，只含枚举值和数字，不含代码、文件名、报错原文、对话内容。
 *   - 本机：所有用户都有，用于设置里的"我的开发统计"（最近 30 天），只在本机；
 *   - 上传：同时满足三条才上传——加入了用户体验改进计划、同意的是包含"任务结果摘要"的新版说明、
 *     后台开启了"接收任务结果摘要"（默认关闭）。上传前按白名单逐项检查，任何一项不合格整条不上传；服务器再检查一次。
 * 同一条摘要之后补上 👍 / 👎、"24 小时内同一问题又开了修 bug 任务"时，用同一个 sid 重新上传，服务器覆盖旧的。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** 包含"任务结果摘要"的计划说明版本；同意的说明早于这一版的用户不上传摘要 */
const SUMMARY_TEXT_VERSION = '2026-12-11.1';

const FAIL_CLASSES = ['symbol', 'sdk_config', 'resource', 'device', 'memory', 'test', 'env', 'arch'];
const ENUMS = {
  mode: ['auto', 'consult', 'develop', 'diagnose', 'teach'],
  tier: ['fast', 'light', 'standard', 'complex', 'unknown'],
  outcome: ['completed', 'partial', 'failed', 'cancelled', 'waiting_user', 'limit', 'unknown'],
  review: ['pass', 'fail', 'not_run', 'error', 'unknown'],
  verif: ['pass', 'fail', 'not_run', 'not_supported', 'skipped', 'unknown'],
  rating: ['up', 'down', 'none'],
  repro: ['verified', 'unverified', 'none'],
};
const VERIF_KEYS = ['static', 'sdk_symbols', 'build', 'independent_review', 'simulation', 'hardware'];
const CHECK_KEYS = ['claims', 'scope', 'usercode', 'debug', 'noprog', 'stall'];
const FIELDS = ['sid', 'v', 'day', 'mode', 'tier', 'family', 'eco', 'outcome', 'fc', 'fd', 'rr', 'rp', 'fail', 'review', 'verif', 'rating', 'reopened', 'dur_s', 'tokens', 'tools', 'checks', 'bug', 'repro'];

/** 芯片只到系列：STM32F103C8T6 → STM32F1；ESP32-S3 → ESP32-S3；STC89C52RC → STC89 */
function chipFamily(mcu) {
  const s = String(mcu || '').toUpperCase().replace(/\s+/g, '');
  if (!s) return '';
  const m = s.match(/^(STM32[A-Z]\d|GD32[A-Z]\d{1,2}|ESP32(?:-[SCH]\d)?|ESP8266|STC\d{2}|IAP15|AT89|CH32V\d|N32G\d|HC32[A-Z]\d|MM32[A-Z]|APM32[A-Z]\d|ATMEGA\d+|ATTINY\d+|RP2040|NRF5\d|MSP430|PIC\d+|AT32[A-Z]\d)/);
  return m ? m[1] : 'OTHER';
}

const clampInt = (v, max) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : 0; };
const tri = (v) => (v === true ? 1 : v === false ? 0 : -1);

/** 从任务记录生成摘要（只取枚举和数字） */
function build(t, { version = '', mcu = '', eco = '', rating = 0, now = Date.now() } = {}) {
  const evs = t.events || [];
  const count = (k) => evs.filter((e) => e.kind === k).length;
  const fail = {};
  for (const e of evs) if (e.kind === 'fail_route' && FAIL_CLASSES.includes(e.cls)) fail[e.cls] = Math.min(50, (fail[e.cls] || 0) + 1);
  const q = t.quality || {};
  const vd = t.verification_detail || {};
  const verif = {};
  for (const k of VERIF_KEYS) verif[k] = ENUMS.verif.includes(vd[k]) ? vd[k] : 'unknown';
  const lim = t.limits || {};
  let outcome = ENUMS.outcome.includes(t.outcome) ? t.outcome : 'unknown';
  if (count('limit_stop')) outcome = 'limit';
  const bugRes = evs.filter((e) => e.kind === 'bugfix_result').pop();
  const tier = t.tier && t.tier.tier;
  return {
    sid: 'ts_' + crypto.createHash('sha256').update(String(t.id || '') + ':' + String(t.created_at || '')).digest('hex').slice(0, 20),
    v: /^\d+\.\d+\.\d+$/.test(version) ? version : '0.0.0',
    day: new Date(t.created_at || now).toISOString().slice(0, 10),
    mode: ENUMS.mode.includes(t.mode) ? t.mode : 'auto',
    tier: ENUMS.tier.includes(tier) ? tier : 'unknown',
    family: chipFamily(mcu),
    eco: /^[a-z0-9_]{1,24}$/.test(eco) ? eco : '',
    outcome,
    fc: tri(q.first_candidate_pass), fd: tri(q.first_delivery_pass),
    rr: clampInt(q.repair_rounds, 50), rp: clampInt(lim.replans, 20),
    fail,
    review: t.review && ENUMS.review.includes(t.review.verdict) ? t.review.verdict : (vd.independent_review === 'not_run' ? 'not_run' : 'unknown'),
    verif,
    rating: rating === 1 ? 'up' : rating === -1 ? 'down' : 'none',
    reopened: 0,
    dur_s: clampInt(((t.finished_at || now) - (t.created_at || now)) / 1000, 86400),
    tokens: clampInt(lim.tokens, 50000000), tools: clampInt(lim.tools != null ? lim.tools : (t.steps || []).length, 5000),
    checks: { claims: Math.min(20, count('claims_unverified')), scope: Math.min(20, count('out_of_scope')), usercode: Math.min(20, evs.filter((e) => e.kind === 'scope_check' && (e.rules || []).some((r) => /^USER-CODE@/.test(r))).length), debug: Math.min(20, evs.filter((e) => e.kind === 'scope_check' && (e.rules || []).some((r) => /^DEBUG-LEFT@/.test(r))).length), noprog: Math.min(20, count('no_progress')), stall: Math.min(20, count('stall_abort')) },
    bug: count('bugfix_task') ? 1 : 0,
    repro: bugRes && ENUMS.repro.includes(bugRes.status) ? bugRes.status : 'none',
  };
}

/** 白名单检查：字段、类型、枚举、范围；任何一项不合格整条不合格 */
function validate(s) {
  const errs = [];
  if (!s || typeof s !== 'object' || Array.isArray(s)) return { ok: false, errors: ['不是对象'] };
  for (const k of Object.keys(s)) if (!FIELDS.includes(k)) errs.push('多余字段 ' + k);
  const int = (k, max, min = 0) => { if (!Number.isInteger(s[k]) || s[k] < min || s[k] > max) errs.push(k + ' 不是范围内的整数'); };
  const en = (k, list) => { if (!list.includes(s[k])) errs.push(k + ' 不是允许的值'); };
  if (!/^ts_[0-9a-f]{20}$/.test(s.sid || '')) errs.push('sid 格式不对');
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(s.v || '')) errs.push('v 格式不对');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.day || '')) errs.push('day 格式不对');
  en('mode', ENUMS.mode); en('tier', ENUMS.tier); en('outcome', ENUMS.outcome); en('review', ENUMS.review); en('rating', ENUMS.rating); en('repro', ENUMS.repro);
  if (!/^[A-Z0-9-]{0,12}$/.test(s.family == null ? 'x' : s.family)) errs.push('family 格式不对');
  if (!/^[a-z0-9_]{0,24}$/.test(s.eco == null ? '!' : s.eco)) errs.push('eco 格式不对');
  int('fc', 1, -1); int('fd', 1, -1); int('rr', 50); int('rp', 20); int('reopened', 1); int('dur_s', 86400); int('tokens', 50000000); int('tools', 5000); int('bug', 1);
  const map = (k, keys, check) => {
    const o = s[k];
    if (!o || typeof o !== 'object' || Array.isArray(o)) { errs.push(k + ' 不是对象'); return; }
    for (const [kk, vv] of Object.entries(o)) { if (!keys.includes(kk)) errs.push(`${k}.${kk} 不是允许的键`); else if (!check(vv)) errs.push(`${k}.${kk} 的值不合格`); }
  };
  map('fail', FAIL_CLASSES, (v) => Number.isInteger(v) && v >= 0 && v <= 50);
  map('verif', VERIF_KEYS, (v) => ENUMS.verif.includes(v));
  map('checks', CHECK_KEYS, (v) => Number.isInteger(v) && v >= 0 && v <= 20);
  return { ok: !errs.length, errors: errs };
}

/** 上传条件：加入计划 + 同意的是新版说明 + 后台开启 */
function eligible(consent, serverEnabled) {
  if (!serverEnabled) return { ok: false, why: '后台没有开启接收任务结果摘要' };
  if (!consent || consent.state !== 'joined') return { ok: false, why: '没有加入用户体验改进计划' };
  if (String(consent.text_version || '') < SUMMARY_TEXT_VERSION) return { ok: false, why: '计划说明已更新（新增任务结果摘要），还没有同意新说明' };
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* 本机统计                                                            */
/* ------------------------------------------------------------------ */
class LocalStats {
  constructor(file, { now = () => Date.now() } = {}) { this.file = file; this.now = now; }
  load() { try { const a = JSON.parse(fs.readFileSync(this.file, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } }
  save(list) {
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file + '.tmp', JSON.stringify(list)); fs.renameSync(this.file + '.tmp', this.file); } catch { /* 统计失败不影响使用 */ }
  }
  /** 加一条（本机多记一个项目指纹和时间，用来判断"24 小时内同一问题再开"；这两项不上传） */
  add(summary, { projectRef = '', at = this.now() } = {}) {
    const cutoff = this.now() - 90 * 86400000;
    const list = this.load().filter((x) => x.at >= cutoff && x.s.sid !== summary.sid);
    list.push({ at, projectRef, s: summary });
    this.save(list.slice(-3000));
  }
  update(sid, patch) {
    const list = this.load();
    const it = list.find((x) => x.s.sid === sid);
    if (!it) return null;
    Object.assign(it.s, patch);
    this.save(list);
    return it.s;
  }
  /** 这个项目 24 小时内最近一条"完成"的任务（新的修 bug 任务开始时调用：说明上次其实没解决） */
  recentDone(projectRef, { at = this.now() } = {}) {
    if (!projectRef) return null;
    const list = this.load().filter((x) => x.projectRef === projectRef && at - x.at < 86400000 && at >= x.at && x.s.outcome === 'completed' && !x.s.reopened);
    return list.length ? list[list.length - 1].s : null;
  }
  clear() { this.save([]); }
  /** 最近 N 天的汇总（设置 → 我的开发统计） */
  aggregate(days = 30) {
    const cutoff = this.now() - days * 86400000;
    const list = this.load().filter((x) => x.at >= cutoff).map((x) => x.s);
    const n = list.length;
    const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
    const done = list.filter((s) => s.outcome === 'completed').length;
    const code = list.filter((s) => s.fc !== -1);
    const failTotals = {};
    for (const s of list) for (const [k, v] of Object.entries(s.fail || {})) failTotals[k] = (failTotals[k] || 0) + (v > 0 ? 1 : 0);
    const outcomes = {};
    for (const s of list) outcomes[s.outcome] = (outcomes[s.outcome] || 0) + 1;
    const bugs = list.filter((s) => s.bug);
    const sum = (k) => list.reduce((a, s) => a + (s.checks ? s.checks[k] || 0 : 0), 0);
    return {
      days, total: n,
      success_rate: pct(done, n),
      first_candidate_rate: pct(code.filter((s) => s.fc === 1).length, code.length),
      avg_repair_rounds: code.length ? Math.round((code.reduce((a, s) => a + s.rr, 0) / code.length) * 10) / 10 : null,
      outcomes,
      top_fail: Object.entries(failTotals).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([cls, tasks]) => ({ cls, tasks })),
      bug_tasks: bugs.length, bug_verified: bugs.filter((s) => s.repro === 'verified').length,
      thumbs_up: list.filter((s) => s.rating === 'up').length, thumbs_down: list.filter((s) => s.rating === 'down').length,
      reopened: list.filter((s) => s.reopened).length,
      checks: { claims: sum('claims'), scope: sum('scope'), usercode: sum('usercode'), debug: sum('debug') },
    };
  }
}

/* ------------------------------------------------------------------ */
/* 上传发件箱（按 sid 去重；同一 sid 再次放入 = 用新内容覆盖）          */
/* ------------------------------------------------------------------ */
class Outbox {
  constructor(file, post, { now = () => Date.now() } = {}) { this.file = file; this.post = post; this.now = now; this.sending = false; this.nextTry = 0; this.failures = 0; }
  load() { try { const a = JSON.parse(fs.readFileSync(this.file, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } }
  save(q) { try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file + '.tmp', JSON.stringify(q)); fs.renameSync(this.file + '.tmp', this.file); } catch { /* ignore */ } }
  put(summary) {
    if (!validate(summary).ok) return false;   // 不确定安全时不放行
    const q = this.load().filter((x) => x.sid !== summary.sid);
    q.push(summary);
    this.save(q.slice(-500));
    return true;
  }
  clear() { this.save([]); }
  pending() { return this.load().length; }
  async flush() {
    if (this.sending || this.now() < this.nextTry) return { sent: 0 };
    const q = this.load();
    if (!q.length) return { sent: 0 };
    this.sending = true;
    try {
      const batch = q.slice(0, 50).filter((s) => validate(s).ok);
      const r = await this.post(batch);
      if (r && r.disabled) { this.clear(); return { sent: 0, disabled: true }; }   // 后台关了：不再保留
      const done = new Set([...(r.accepted || []), ...(r.rejected || [])]);
      this.save(this.load().filter((x) => !done.has(x.sid)));
      this.failures = 0; this.nextTry = 0;
      return { sent: done.size };
    } catch {
      this.failures++;
      this.nextTry = this.now() + Math.min(3600000, 10000 * 2 ** Math.min(this.failures, 8));
      return { sent: 0, error: true };
    } finally { this.sending = false; }
  }
}

const FAIL_NAMES = { symbol: '符号 / 头文件 / 参数错误', sdk_config: 'SDK 配置', resource: '资源冲突', device: '器件行为和预期不符', memory: 'Flash / RAM 不够', test: '测试断言失败', env: '环境缺失', arch: '方案不可行' };

module.exports = { SUMMARY_TEXT_VERSION, FAIL_CLASSES, FAIL_NAMES, ENUMS, FIELDS, chipFamily, build, validate, eligible, LocalStats, Outbox };
