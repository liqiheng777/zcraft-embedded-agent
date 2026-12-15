'use strict';
/**
 * 运行中输入队列（1.7.0，任务书 003；设计借鉴 DeepSeek Harness 的 next-turn / next-step 收件箱，代码为 ZCraft 自写）
 *
 * 每条输入：唯一 id（由界面生成，重复提交同一 id 只算一次）、按聊天递增的 seq、kind、status、时间戳。
 *   kind：turn（直接开始的一轮）/ queue（排队，当前任务结束后按顺序作为新的一轮）/ steer（立即指导，送进正在运行的任务的下一步）
 *   status：pending（排队中）→ claimed（已开始执行）→ done / stopped / error；
 *           injected（指导已交给引擎，在下一个步骤边界被读取）→ done；
 *           discarded（用户删除 / 清空，记录原因）；interrupted（程序退出时正在执行，结果未知，不自动重放）
 * 持久化：<userData>/inputs/<chatId>.json，原子写；与聊天记录分开，避免并发写同一个文件。
 */
const fs = require('fs');
const path = require('path');

const TERMINAL = new Set(['done', 'stopped', 'error', 'discarded', 'interrupted']);

class InputQueue {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.cache = new Map();
  }

  file(chatId) {
    if (!/^[\w-]{1,80}$/.test(String(chatId))) throw new Error('聊天 ID 不合法');
    return path.join(this.dir, chatId + '.json');
  }

  load(chatId) {
    if (this.cache.has(chatId)) return this.cache.get(chatId);
    let s = { seq: 0, paused: false, pause_reason: '', items: [] };
    try { s = { ...s, ...JSON.parse(fs.readFileSync(this.file(chatId), 'utf8')) }; } catch { /* 新聊天 */ }
    this.cache.set(chatId, s);
    return s;
  }

  save(chatId) {
    const s = this.load(chatId);
    // 只保留最近 200 条已结束的记录；未结束的永远保留
    const live = s.items.filter((i) => !TERMINAL.has(i.status));
    const ended = s.items.filter((i) => TERMINAL.has(i.status)).slice(-200);
    s.items = [...ended, ...live].sort((a, b) => a.seq - b.seq);
    const f = this.file(chatId);
    const tmp = f + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s));
    fs.renameSync(tmp, f);
  }

  get(chatId, id) { return this.load(chatId).items.find((i) => i.id === id) || null; }

  /** 新增；同一个 id 已存在时返回已有记录（防双击 / 重连重复提交） */
  add(chatId, { id, text, kind, images = [], opts = {}, front = false }) {
    if (!/^[\w-]{6,80}$/.test(String(id || ''))) throw new Error('输入 ID 不合法');
    const s = this.load(chatId);
    const old = s.items.find((i) => i.id === id);
    if (old) return { item: old, duplicate: true };
    const item = { id, seq: ++s.seq, kind, text: String(text || ''), images: images.length, opts, status: kind === 'queue' ? 'pending' : kind === 'steer' ? 'injected' : 'claimed', created: Date.now() };
    if (item.status === 'claimed') item.claimed_at = item.created;
    // 1.14.0：排到所有排队消息前面（无人值守的下一轮）
    if (front && kind === 'queue') { const p = s.items.filter((i) => i.status === 'pending'); if (p.length) item.seq = Math.min(...p.map((i) => i.seq)) - 0.5; }
    // 1.12.0：排队消息的图片单独存一个文件（不进队列 JSON），领取执行时读回来；缩略图留在条目里给界面显示
    if (kind === 'queue' && images.length) {
      this.saveImages(chatId, id, images);
      item.thumbs = images.map((x) => x && x.thumb).filter(Boolean).slice(0, 4);
    }
    s.items.push(item);
    this.save(chatId);
    return { item, duplicate: false, imagesData: images };
  }

  imagesFile(chatId, id) {
    if (!/^[\w-]{1,80}$/.test(String(chatId)) || !/^[\w-]{6,80}$/.test(String(id))) throw new Error('ID 不合法');
    return path.join(this.dir, 'images', `${chatId}--${id}.json`);
  }

  saveImages(chatId, id, images) {
    const f = this.imagesFile(chatId, id);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const data = images.slice(0, 4).map((x) => ({ dataUrl: String((x && x.dataUrl) || ''), thumb: String((x && x.thumb) || ''), name: (x && x.name) || '' })).filter((x) => /^data:image\//.test(x.dataUrl));
    const tmp = f + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, f);
  }

  /** 读取排队消息的图片（读不到返回空数组） */
  loadImages(chatId, id) {
    try { const a = JSON.parse(fs.readFileSync(this.imagesFile(chatId, id), 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; }
  }

  dropImages(chatId, id) {
    try { fs.unlinkSync(this.imagesFile(chatId, id)); } catch { /* 没有图片 */ }
  }

  set(chatId, id, patch) {
    const it = this.get(chatId, id);
    if (!it) return null;
    Object.assign(it, patch);
    this.save(chatId);
    return it;
  }

  pending(chatId) { return this.load(chatId).items.filter((i) => i.status === 'pending').sort((a, b) => a.seq - b.seq); }

  /** 领取下一条排队消息（按顺序，恰好一次） */
  claimNext(chatId) {
    const s = this.load(chatId);
    if (s.paused) return null;
    const next = this.pending(chatId)[0];
    if (!next) return null;
    next.status = 'claimed';
    next.claimed_at = Date.now();
    this.save(chatId);
    return next;
  }

  /**
   * 1.8.0 "引导"：把一条排队消息转为当前任务的指导。只有 pending 状态能转，转换是原子的（同一进程内同步完成），
   * 因此同一条消息不会既被注入当前任务、又留在队列里等下一轮执行。
   */
  promote(chatId, id, extra = {}) {
    const it = this.get(chatId, id);
    if (!it) throw new Error('这条消息不存在');
    if (it.kind === 'steer' && (it.status === 'injected' || it.status === 'read')) return { item: it, duplicate: true };
    if (it.status !== 'pending') throw new Error(it.status === 'claimed' ? '这条消息已经开始作为新任务执行，不能再引导' : '这条消息已经结束或被撤回，不能引导');
    if (it.images) throw new Error('带图片的消息不能作为引导送进当前任务（图片需要先识别），它会在当前任务结束后按顺序发送');
    Object.assign(it, { kind: 'steer', status: 'injected', promoted_at: Date.now(), was_queue_seq: it.seq }, extra);
    this.save(chatId);
    return { item: it, duplicate: false };
  }

  /** 引导消息已被 AI 读取（之后的回复是在读到它之后生成的） */
  markRead(chatId, id) {
    const it = this.get(chatId, id);
    if (!it || it.status !== 'injected') return null;
    it.status = 'read'; it.read_at = Date.now(); delete it.wait_reason;
    this.save(chatId);
    return it;
  }

  edit(chatId, id, text) {
    const it = this.get(chatId, id);
    if (!it) throw new Error('这条消息不存在');
    if (it.status !== 'pending') throw new Error('只能修改还没开始执行的排队消息');
    it.text = String(text || '');
    it.edited_at = Date.now();
    this.save(chatId);
    return it;
  }

  remove(chatId, id, reason = 'user_removed') {
    const it = this.get(chatId, id);
    if (!it) throw new Error('这条消息不存在');
    if (it.status !== 'pending' && it.status !== 'interrupted') throw new Error('只能删除还没开始执行的排队消息');
    it.status = 'discarded';
    it.discard_reason = reason;
    it.ended_at = Date.now();
    this.save(chatId);
    if (it.images) this.dropImages(chatId, id);
    return it;
  }

  clear(chatId) {
    const n = this.pending(chatId).length;
    for (const it of this.pending(chatId)) { it.status = 'discarded'; it.discard_reason = 'user_cleared'; it.ended_at = Date.now(); if (it.images) this.dropImages(chatId, it.id); }
    this.save(chatId);
    return n;
  }

  pause(chatId, reason) { const s = this.load(chatId); s.paused = true; s.pause_reason = reason || ''; this.save(chatId); }
  resume(chatId) { const s = this.load(chatId); s.paused = false; s.pause_reason = ''; this.save(chatId); }

  /** 本轮结束：本轮领取的输入和期间注入的指导都标为结束 */
  finishTurn(chatId, { inputId, turnStatus, steerIds = [] }) {
    const s = this.load(chatId);
    const st = turnStatus === 'done' ? 'done' : turnStatus === 'stopped' ? 'stopped' : 'error';
    for (const it of s.items) {
      if ((it.id === inputId && it.status === 'claimed') || (steerIds.includes(it.id) && (it.status === 'injected' || it.status === 'read'))) { it.status = st; it.ended_at = Date.now(); }
    }
    this.save(chatId);
  }

  /** 程序启动：上次退出时正在执行 / 已注入但没有结束的输入标为 interrupted（结果未知，不自动重放），该聊天队列暂停 */
  recover() {
    const out = [];
    for (const f of fs.readdirSync(this.dir).filter((x) => x.endsWith('.json'))) {
      const chatId = f.replace(/\.json$/, '');
      const s = this.load(chatId);
      let changed = false;
      for (const it of s.items) {
        if (it.status === 'claimed' || it.status === 'injected' || it.status === 'read') { it.status = 'interrupted'; it.ended_at = Date.now(); it.interrupt_reason = '程序退出时这条消息正在执行，结果未知；不会自动重新执行，请核对现场后决定'; changed = true; out.push({ chatId, id: it.id }); }
      }
      if (changed) { s.paused = true; s.pause_reason = '上次退出时有任务没有执行完'; this.save(chatId); }
      else if (this.pending(chatId).length && !s.paused) { s.paused = true; s.pause_reason = '程序重新启动，排队消息等待你确认后继续'; this.save(chatId); }
    }
    return out;
  }

  view(chatId) {
    const s = this.load(chatId);
    return { paused: s.paused, pause_reason: s.pause_reason, items: s.items.filter((i) => !TERMINAL.has(i.status) || i.status === 'interrupted' || Date.now() - (i.ended_at || 0) < 10 * 60e3).map((i) => ({ ...i })) };
  }
}

module.exports = { InputQueue, TERMINAL };
