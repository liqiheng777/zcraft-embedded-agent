'use strict';
/**
 * 1.24.1 卡顿记录：在用户电脑上记下"什么时候、卡了多久、当时在做什么"，用来定位我们这边复现不出来的卡顿。
 *
 * 三种记录：
 *   main      主进程被占住（计时器每 100 毫秒一次，实际间隔超出 300 毫秒以上就记）。附带当时正在处理的界面请求和 AI 的当前阶段
 *   slow_ipc  界面的一次请求在主进程里花了 1 秒以上（例如打开很大的对话、读很大的目录）
 *   ui        界面进程的长任务（浏览器 longtask，超过 300 毫秒），附带当时所在的页面
 * 只记录时间、时长、请求名称和阶段文字，不含对话内容、文件内容、路径。保存在本机，最多 300 条；
 * 用户提交反馈时，可以勾选附带一份汇总。
 */
const fs = require('fs');
const path = require('path');

const MAX = 300;

class LagMonitor {
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.items = [];
    this.inflight = new Map();
    this.seq = 0;
    this.phase = '';
    this.phaseAt = 0;
    try { const a = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(a)) this.items = a.slice(-MAX); } catch { /* 第一次没有 */ }
  }

  start(intervalMs = 100, thresholdMs = 300) {
    let last = this.now();
    const t = setInterval(() => {
      const n = this.now();
      const lag = n - last - intervalMs;
      last = n;
      if (lag > thresholdMs) this.add({ kind: 'main', ms: Math.round(lag), what: this.what() });
    }, intervalMs);
    if (t.unref) t.unref();
    this.timer = t;
    return this;
  }

  stop() { if (this.timer) clearInterval(this.timer); this.saveNow(); }

  /** AI 的当前阶段（来自引擎的 stage 事件文字，例如"正在保存工程检查点…"） */
  setPhase(text) { this.phase = String(text || '').slice(0, 60); this.phaseAt = this.now(); }

  ipcStart(ch) { const id = ++this.seq; this.inflight.set(id, { ch, t: this.now() }); return id; }
  ipcEnd(id) {
    const x = this.inflight.get(id);
    this.inflight.delete(id);
    if (!x) return;
    const d = this.now() - x.t;
    if (d >= 1000) this.add({ kind: 'slow_ipc', ms: d, what: x.ch });
  }

  what() {
    const chans = [...this.inflight.values()].map((x) => x.ch);
    const parts = [];
    if (chans.length) parts.push('处理中的请求：' + [...new Set(chans)].slice(-4).join('、'));
    if (this.phase && this.now() - this.phaseAt < 120000) parts.push('AI 阶段：' + this.phase);
    return parts.join('；') || '（空闲）';
  }

  /** 界面进程报告的长任务；字段都做长度限制，只接受数字和短文字 */
  ui(r = {}) {
    const ms = Math.round(Number(r.ms) || 0);
    if (!(ms > 0 && ms < 600000)) return false;
    this.add({ kind: 'ui', ms, what: ['页面 ' + String(r.page || '').slice(0, 20), r.side ? '工作区 ' + String(r.side).slice(0, 20) : '', Number.isFinite(r.msgs) ? '当前对话 ' + r.msgs + ' 条消息' : '', r.action ? '刚才的操作：' + String(r.action).slice(0, 40) : ''].filter(Boolean).join('；') });
    return true;
  }

  add(e) {
    this.items.push({ at: this.now(), ...e });
    if (this.items.length > MAX) this.items = this.items.slice(-MAX);
    this.save();
  }

  save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.saveNow(), 2000);
    if (this.saveTimer.unref) this.saveTimer.unref();
  }

  saveNow() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.items)); } catch { /* 记录失败不影响使用 */ }
  }

  /** 最近 days 天的汇总文字（反馈附带用） */
  summary(days = 7) {
    const since = this.now() - days * 86400000;
    const xs = this.items.filter((x) => x.at >= since);
    if (!xs.length) return { count: 0, text: '最近 ' + days + ' 天没有记录到卡顿' };
    const groups = new Map();
    for (const x of xs) {
      const k = x.kind + '|' + (x.what || '');
      const g = groups.get(k) || { kind: x.kind, what: x.what, n: 0, max: 0, total: 0 };
      g.n++; g.max = Math.max(g.max, x.ms); g.total += x.ms;
      groups.set(k, g);
    }
    const KIND = { main: '主进程卡住', slow_ipc: '请求很慢', ui: '界面卡住' };
    const top = [...groups.values()].sort((a, b) => b.total - a.total).slice(0, 15);
    const lines = [`最近 ${days} 天记录到 ${xs.length} 次卡顿（超过 0.3 秒），按累计时长排序：`];
    for (const g of top) lines.push(`· ${KIND[g.kind] || g.kind} ${g.n} 次，最长 ${(g.max / 1000).toFixed(1)} 秒，累计 ${(g.total / 1000).toFixed(1)} 秒 —— ${g.what || ''}`);
    lines.push('最近 10 次：');
    for (const x of xs.slice(-10)) lines.push(`  ${new Date(x.at).toLocaleString('zh-CN', { hour12: false })}  ${KIND[x.kind] || x.kind} ${(x.ms / 1000).toFixed(1)} 秒  ${x.what || ''}`);
    return { count: xs.length, text: lines.join('\n') };
  }
}

module.exports = { LagMonitor };
