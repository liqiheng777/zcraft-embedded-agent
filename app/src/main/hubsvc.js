'use strict';
/**
 * 1.21.0：左侧新页面的后台服务。
 *   - 下载记录：AI 或用户安装 / 下载过的芯片包、工具链、驱动、例程库等（资源中心里显示）；
 *   - 资料空间：所有项目文件夹和对话工作目录的文件管理（只能在这些根目录之内操作，删除进回收站）；
 *   - 定时任务：按时间让 AI 在指定对话里做事，记录每次运行；电脑关着时错过的任务，开机后按设置补跑或跳过。
 */
const fs = require('fs');
const path = require('path');

/* ---------------- 下载记录 ---------------- */
class DownloadLog {
  constructor(file) { this.file = file; }
  list() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return []; } }
  record(e) {
    const list = this.list();
    list.unshift({ at: Date.now(), ...e });
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(list.slice(0, 500), null, 1)); } catch { /* 忽略 */ }
    return list[0];
  }
}

/* ---------------- 资料空间 ---------------- */
const norm = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
function insideAny(roots, p) {
  const a = norm(p);
  return roots.some((r) => { const rel = path.relative(norm(r), a); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); });
}

class Space {
  constructor({ store }) { this.store = store; }

  /** 根目录：项目文件夹 + 对话确认过的工作目录 + 默认工作区 */
  roots() {
    const out = [];
    const seen = new Set();
    const add = (p, kind, name, extra = {}) => {
      if (!p || !fs.existsSync(p)) return;
      const k = norm(p);
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ path: path.resolve(p), kind, name: name || path.basename(p), ...extra });
    };
    for (const p of this.store.listProjects()) add(p.path, 'project', p.name, { projectId: p.id, archived: !!p.archived });
    for (const c of this.store.listChats ? this.store.listChats() : []) if (c.workDir && !c.projectId) add(c.workDir, 'chat', path.basename(c.workDir), { chatTitle: c.title });
    const ws = (this.store.getSettings() || {}).workspaceDir;
    add(ws, 'workspace', '默认工作区');
    return out;
  }

  guard(p) {
    if (!p || !insideAny(this.roots().map((r) => r.path), p)) throw new Error('只能管理项目文件夹和对话工作目录里的文件');
    if (/[\\/]\.zcraft([\\/]|$)/.test(p)) throw new Error('这是 ZCraft 的内部数据，不能在这里修改');
    return path.resolve(p);
  }

  list(dir) {
    const d = this.guard(dir);
    // 隐藏文件和引擎内部使用的说明文件不列出
    const ents = fs.readdirSync(d, { withFileTypes: true }).filter((e) => !e.name.startsWith('.') && !/^CLAUDE\.md$/i.test(e.name));
    return ents.map((e) => {
      const full = path.join(d, e.name);
      let st = null;
      try { st = fs.statSync(full); } catch { /* 忽略 */ }
      return { name: e.name, path: full, dir: e.isDirectory(), size: st ? st.size : 0, mtime: st ? st.mtimeMs : 0 };
    }).sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, 'zh'));
  }

  preview(file) {
    const f = this.guard(file);
    const st = fs.statSync(f);
    if (/\.(png|jpe?g|gif|bmp|webp|svg)$/i.test(f) && st.size < 8 * 1048576) return { kind: 'image', dataUrl: 'data:image/' + (path.extname(f).slice(1).toLowerCase().replace('jpg', 'jpeg').replace('svg', 'svg+xml')) + ';base64,' + fs.readFileSync(f).toString('base64'), size: st.size };
    const buf = Buffer.alloc(Math.min(st.size, 65536));
    const fd = fs.openSync(f, 'r');
    fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    if (buf.includes(0)) return { kind: 'binary', size: st.size };
    return { kind: 'text', text: buf.toString('utf8'), truncated: st.size > buf.length, size: st.size };
  }

  rename(file, newName) {
    const f = this.guard(file);
    if (!newName || /[\\/:*?"<>|]/.test(newName)) throw new Error('名称不能包含 \\ / : * ? " < > |');
    const to = path.join(path.dirname(f), newName);
    this.guard(to);
    if (fs.existsSync(to)) throw new Error('已经有同名的文件或文件夹');
    fs.renameSync(f, to);
    return { path: to };
  }

  mkdir(dir, name) {
    const d = this.guard(dir);
    if (!name || /[\\/:*?"<>|]/.test(name)) throw new Error('名称不合法');
    const to = path.join(d, name);
    fs.mkdirSync(to, { recursive: false });
    return { path: to };
  }

  /** 在某个根目录下按名字搜索（最多 200 条，跳过隐藏文件夹和依赖目录） */
  search(root, q) {
    const r = this.guard(root);
    const key = String(q || '').trim().toLowerCase();
    if (!key) return [];
    const out = [];
    const walk = (d, depth) => {
      if (depth > 8 || out.length >= 200) return;
      let ents = [];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (out.length >= 200) return;
        if (e.name.startsWith('.') || /^(node_modules|__pycache__|CLAUDE\.md)$/i.test(e.name)) continue;
        const full = path.join(d, e.name);
        if (e.name.toLowerCase().includes(key)) { let st = null; try { st = fs.statSync(full); } catch { /* 忽略 */ } out.push({ name: e.name, path: full, dir: e.isDirectory(), size: st ? st.size : 0, mtime: st ? st.mtimeMs : 0, rel: path.relative(r, full) }); }
        if (e.isDirectory()) walk(full, depth + 1);
      }
    };
    walk(r, 0);
    return out;
  }

  /** 把电脑上的文件 / 文件夹复制进来（拖进资料空间），重名自动加序号 */
  importFiles(paths, toDir) {
    const d = this.guard(toDir);
    const done = [];
    for (const src of (paths || []).slice(0, 50)) {
      if (typeof src !== 'string' || !fs.existsSync(src)) continue;
      const base = path.basename(src);
      const ext = path.extname(base);
      let name = base;
      for (let i = 2; fs.existsSync(path.join(d, name)); i++) name = `${base.slice(0, base.length - ext.length)} (${i})${ext}`;
      const to = path.join(d, name);
      fs.cpSync(src, to, { recursive: true, errorOnExist: true });
      done.push(to);
    }
    return { copied: done };
  }

  move(file, toDir) {
    const f = this.guard(file);
    const d = this.guard(toDir);
    const to = path.join(d, path.basename(f));
    if (fs.existsSync(to)) throw new Error('目标文件夹里已经有同名文件');
    fs.renameSync(f, to);
    return { path: to };
  }
}

/* ---------------- 定时任务 ---------------- */
const pad = (n) => String(n).padStart(2, '0');

/** 计算下一次运行时间。schedule: { type: 'once'|'daily'|'weekly'|'interval', time: 'HH:MM', days: [0-6], everyMin, at: 毫秒 } */
function nextRun(sch, from = Date.now()) {
  if (!sch) return null;
  if (sch.type === 'once') return sch.at && sch.at > from ? sch.at : null;
  if (sch.type === 'interval') { const m = Math.max(15, Number(sch.everyMin) || 60); return from + m * 60000; }
  const [hh, mm] = String(sch.time || '09:00').split(':').map((x) => Number(x) || 0);
  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setHours(hh, mm);
  for (let i = 0; i < 8; i++) {
    const t = new Date(d.getTime() + i * 86400000);
    if (t.getTime() <= from) continue;
    if (sch.type === 'weekly' && !(sch.days || []).includes(t.getDay())) continue;
    return t.getTime();
  }
  return null;
}

function describe(sch) {
  if (!sch) return '';
  const W = ['日', '一', '二', '三', '四', '五', '六'];
  if (sch.type === 'once') { const d = new Date(sch.at); return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())} 一次`; }
  if (sch.type === 'interval') return `每 ${sch.everyMin} 分钟`;
  if (sch.type === 'weekly') return `每周${(sch.days || []).map((x) => W[x]).join('、')} ${sch.time}`;
  return `每天 ${sch.time}`;
}

class Scheduler {
  constructor({ file, run, notify }) {
    this.file = file;
    this.runFn = run;          // async (task) → { chatId }
    this.notify = notify || (() => {});
    this.timer = null;
  }
  load() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return []; } }
  save(list) { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(list, null, 1)); }
  list() { return this.load().map((t) => ({ ...t, desc: describe(t.schedule) })); }

  upsert(t) {
    if (!t || !String(t.prompt || '').trim()) throw new Error('请写清楚要 AI 做什么');
    if (!t.schedule || !/^(once|daily|weekly|interval)$/.test(t.schedule.type)) throw new Error('请选择运行时间');
    if (t.schedule.type === 'weekly' && !(t.schedule.days || []).length) throw new Error('请至少选一天');
    if (t.schedule.type === 'once' && !(t.schedule.at > Date.now())) throw new Error('一次性任务的时间要晚于现在');
    const list = this.load();
    const i = list.findIndex((x) => x.id === t.id);
    const base = i >= 0 ? list[i] : { id: 'sch_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), created: Date.now(), runs: [] };
    const merged = {
      ...base,
      name: String(t.name || t.prompt).slice(0, 40),
      prompt: String(t.prompt).slice(0, 4000),
      schedule: t.schedule,
      projectId: t.projectId || null,
      chatMode: t.chatMode === 'same' ? 'same' : 'new',   // same：每次在同一个对话里继续；new：每次新开对话
      missed: t.missed === 'skip' ? 'skip' : 'run',
      enabled: t.enabled !== false,
      autopilot: t.autopilot !== false,
      createdBy: t.createdBy === 'ai' ? 'ai' : (base.createdBy || 'user'),
    };
    if (t.chatId && merged.chatMode === 'same') merged.chatId = t.chatId;
    merged.nextRun = merged.enabled ? nextRun(merged.schedule) : null;
    if (i >= 0) list[i] = merged; else list.push(merged);
    this.save(list);
    return merged;
  }

  remove(id) { this.save(this.load().filter((x) => x.id !== id)); return { ok: true }; }

  toggle(id, on) {
    const list = this.load();
    const t = list.find((x) => x.id === id);
    if (!t) throw new Error('定时任务不存在');
    t.enabled = !!on;
    t.nextRun = on ? nextRun(t.schedule) : null;
    this.save(list);
    return t;
  }

  async runNow(id, reason = 'manual') {
    const list = this.load();
    const t = list.find((x) => x.id === id);
    if (!t) throw new Error('定时任务不存在');
    const rec = { at: Date.now(), reason, status: 'started' };
    try {
      const r = await this.runFn(t);
      rec.chatId = r && r.chatId;
      if (t.chatMode === 'same' && rec.chatId) t.chatId = rec.chatId;
    } catch (e) { rec.status = 'failed'; rec.error = e.message; }
    t.runs = [rec].concat(t.runs || []).slice(0, 30);
    t.lastRun = rec.at;
    t.nextRun = t.enabled ? nextRun(t.schedule, Date.now()) : null;
    if (t.schedule.type === 'once') t.enabled = false;
    this.save(list.map((x) => (x.id === t.id ? t : x)));
    this.notify(t, rec);
    return rec;
  }

  /** 启动时：错过的任务按设置补跑一次或跳过；之后每 30 秒检查一次 */
  start() {
    const now = Date.now();
    const list = this.load();
    const due = [];
    for (const t of list) {
      if (!t.enabled || !t.nextRun || t.nextRun > now) continue;
      if (t.missed === 'run') due.push(t.id);
      else { t.runs = [{ at: now, reason: 'missed', status: 'skipped' }].concat(t.runs || []).slice(0, 30); t.nextRun = nextRun(t.schedule, now); if (t.schedule.type === 'once') t.enabled = false; }
    }
    this.save(list);
    for (const id of due) this.runNow(id, 'missed').catch(() => {});
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 30000);
  }

  tick() {
    const now = Date.now();
    for (const t of this.load()) if (t.enabled && t.nextRun && t.nextRun <= now) this.runNow(t.id, 'schedule').catch(() => {});
  }
}

module.exports = { DownloadLog, Space, Scheduler, nextRun, describe, insideAny };
