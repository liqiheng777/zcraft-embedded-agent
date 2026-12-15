'use strict';
/**
 * 模型用量计量账本（1.7.0，任务书 007-B）
 *
 * 1. 每次真实模型调用结束后，先把供应商原始 usage 写入本地（pending/<event_id>.json，原子写），再上报；
 * 2. 服务器返回 accepted 且 event_id 一致，才移到已确认（acked/年-月.jsonl）；服务器按 event_id 去重，重复补报不会多记；
 * 3. 断网、超时、退出、崩溃后，下次启动继续补报；重试间隔持久化在记录里；
 * 4. 没有确认的记录永不自动淘汰；数量过多时只提示，不丢弃；
 * 5. 服务器明确拒绝（格式错误等）的记录移到 rejected/ 保留原因，不删除；
 * 6. 用量状态区分 known（供应商返回完整）/ partial（中途中断，只有部分请求的用量）/ unknown（没有拿到），未知不写成 0。
 *
 * 计费口径：Agent SDK 每轮结果消息里的 usage 是"本轮所有请求的合计"，用它记账；
 * modelUsage 是整个会话的累计，不能用（续接会话时会重复计）；SDK 的 costUSD 是按 Claude 价格的估算，不使用。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const WARN_PENDING = 5000;
const BACKOFF = [10e3, 30e3, 120e3, 600e3, 1800e3, 3600e3];

class Meter {
  constructor({ dir, send, now = () => Date.now(), version = '' }) {
    this.dir = dir;
    this.send = send;        // async (body) => 服务器响应；网络错误时抛出 code=network
    this.now = now;
    this.version = version;
    for (const d of ['pending', 'acked', 'rejected']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    this.flushing = null;
    this.onChange = null;
  }

  static newId() { return 'mtr_' + Date.now().toString(36) + '_' + crypto.randomBytes(8).toString('hex'); }

  /** 从 SDK 流中的 assistant 消息收集逐请求用量（同一条消息的多个内容块共享 message.id，取最后一次） */
  static collector() {
    const byId = new Map();
    return {
      add(m) {
        const msg = m && m.message;
        if (!msg || !msg.id || !msg.usage) return;
        byId.set(msg.id, { id: msg.id, model: msg.model || '', usage: pick(msg.usage) });
      },
      list() { return [...byId.values()]; },
    };
  }

  /**
   * 写入一条计量记录。usage：供应商原始 usage（Anthropic 语义）；没有就传 null。
   * requests：逐请求记录（只用于核对，不参与计费汇总）。
   */
  record({ kind, model, api = 'anthropic', usage, requests = [], startedAt, endedAt, status, chat = {}, text = {} }) {
    const event_id = Meter.newId();
    let usageStatus = status;
    let raw = usage ? pick(usage) : null;
    if (!raw && requests.length) {
      // 本轮没有结果消息（中断 / 出错），只有部分请求的用量：合计已知部分，标为 partial
      raw = requests.reduce((a, r) => ({ input_tokens: a.input_tokens + (r.usage.input_tokens || 0), cache_read_input_tokens: a.cache_read_input_tokens + (r.usage.cache_read_input_tokens || 0), output_tokens: a.output_tokens + (r.usage.output_tokens || 0) }), { input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 });
      usageStatus = usageStatus || 'partial';
    }
    const rec = {
      event_id, created: this.now(), tries: 0, next_try: 0, last_error: '',
      body: {
        event_id, kind, model, api, client_version: this.version,
        raw_usage: raw, usage_status: usageStatus || (raw ? 'known' : 'unknown'),
        request_id: requests.map((r) => r.id).join(',').slice(0, 200), requests: requests.length,
        started_at: Math.floor((startedAt || this.now()) / 1000), ended_at: endedAt ? Math.floor(endedAt / 1000) : null,
        // 1.20.0：只上报用量，不上报聊天内容、对话标题和项目名
        chat_id: chat.id || '',
      },
    };
    // 旧服务器兼容：同时带上旧字段（未知时不带，避免写成 0）
    if (raw) Object.assign(rec.body, { input_tokens: raw.input_tokens || 0, output_tokens: raw.output_tokens || 0, cache_read_tokens: raw.cache_read_input_tokens || 0 });
    writeAtomic(path.join(this.dir, 'pending', event_id + '.json'), JSON.stringify(rec));
    this.changed();
    return rec;
  }

  pending() {
    return fs.readdirSync(path.join(this.dir, 'pending')).filter((f) => f.endsWith('.json')).map((f) => {
      try { return JSON.parse(fs.readFileSync(path.join(this.dir, 'pending', f), 'utf8')); } catch { return { event_id: f.replace(/\.json$/, ''), corrupt: true }; }
    }).sort((a, b) => (a.created || 0) - (b.created || 0));
  }

  status() {
    const p = this.pending();
    let acked = 0;
    for (const f of fs.readdirSync(path.join(this.dir, 'acked'))) acked += fs.readFileSync(path.join(this.dir, 'acked', f), 'utf8').split('\n').filter(Boolean).length;
    const rejected = fs.readdirSync(path.join(this.dir, 'rejected')).length;
    return { pending: p.length, acked, rejected, corrupt: p.filter((x) => x.corrupt).length, oldest_pending: p.length ? p[0].created : null, warn: p.length >= WARN_PENDING ? `有 ${p.length} 条用量记录还没有上报成功（不会丢弃），请检查网络或服务器` : '' };
  }

  /** 补报：按时间顺序，网络失败就停下等下一次；返回本次结果 */
  flush({ force = false } = {}) {
    // 补报进行中又有新记录：本次结束后立刻再补一次（不用等下一个定时周期）
    if (this.flushing) { this.again = true; return this.flushing.then(() => (this.flushing ? this.flushing : this.flush({ force }))); }
    this.again = false;
    this.flushing = (async () => {
      const res = { sent: 0, acked: 0, rejected: 0, failed: 0 };
      for (const rec of this.pending()) {
        if (rec.corrupt) continue;
        if (!force && rec.next_try > this.now()) continue;
        res.sent++;
        try {
          const r = await this.send(rec.body);
          if (r && r.accepted && r.event_id === rec.event_id) { this.ack(rec, r); res.acked++; }
          else this.retryLater(rec, '服务器没有确认接收' + (r && r.duplicate === undefined ? '' : ''));
        } catch (e) {
          if (e && (e.code === 'network' || e.code === 'bad_response' || e.status >= 500)) { this.retryLater(rec, e.message || e.code); res.failed++; break; }
          if (e && (e.code === 'unauthorized' || e.code === 'banned')) { this.retryLater(rec, '需要重新登录后补报'); res.failed++; break; }
          this.reject(rec, (e && (e.code + '：' + e.message)) || '服务器拒绝');
          res.rejected++;
        }
      }
      this.changed();
      return res;
    })().finally(() => { this.flushing = null; if (this.again) { this.again = false; this.flush().catch(() => {}); } });
    return this.flushing;
  }

  ack(rec, r) {
    const month = new Date(this.now()).toISOString().slice(0, 7);
    fs.appendFileSync(path.join(this.dir, 'acked', month + '.jsonl'), JSON.stringify({ event_id: rec.event_id, created: rec.created, acked_at: this.now(), kind: rec.body.kind, model: rec.body.model, usage: rec.body.raw_usage, usage_status: rec.body.usage_status, cost_status: r.cost_status || '', duplicate: !!r.duplicate }) + '\n');
    try { fs.unlinkSync(path.join(this.dir, 'pending', rec.event_id + '.json')); } catch { /* 已经不在 */ }
  }

  retryLater(rec, why) {
    rec.tries = (rec.tries || 0) + 1;
    rec.next_try = this.now() + BACKOFF[Math.min(rec.tries - 1, BACKOFF.length - 1)];
    rec.last_error = String(why).slice(0, 200);
    writeAtomic(path.join(this.dir, 'pending', rec.event_id + '.json'), JSON.stringify(rec));
  }

  reject(rec, why) {
    rec.rejected_at = this.now();
    rec.reject_reason = String(why).slice(0, 300);
    writeAtomic(path.join(this.dir, 'rejected', rec.event_id + '.json'), JSON.stringify(rec));
    try { fs.unlinkSync(path.join(this.dir, 'pending', rec.event_id + '.json')); } catch { /* ignore */ }
  }

  changed() { if (this.onChange) try { this.onChange(this.status()); } catch { /* ignore */ } }
}

function pick(u) {
  const out = {};
  for (const k of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'service_tier']) if (u[k] !== undefined && u[k] !== null) out[k] = u[k];
  if (u.output_tokens_details) out.output_tokens_details = u.output_tokens_details;
  return out;
}

function writeAtomic(file, data) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

module.exports = { Meter, WARN_PENDING };
