'use strict';
/**
 * 工程检查点（总指令 4.5）
 *
 * 用"文件快照 + 内容寻址对象库"记录项目目录状态，不依赖 Git，也不改动用户已有的 Git 仓库和未提交文件。
 * - 每轮对话开始前拍一次快照（before），结束后再拍一次（after），两者对比得到本轮全部改动：
 *   AI 用编辑工具改的、通过命令行改的、新建的、删除的都能发现。
 * - 内容按 SHA-256 存一份，多次快照之间相同文件只存一次；用 (大小, 修改时间) 缓存避免重复计算哈希。
 * - 恢复前展示差异；如果文件在这轮之后又被改过（用户自己改的或别的对话改的），默认不覆盖，需要明确勾选。
 * - 恢复前会先给当前状态拍一个快照，所以恢复本身也可以撤回。
 *
 * 不支持（会明确列出）：单个超过 5 MB 的文件、编译输出目录、版本库目录、项目文件夹之外的文件。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 1.24.1：和工作目录快照、源码指纹共用一份跳过列表（walkskip.js），另外跳过 Android / Gradle 的缓存和编译输出
const EXCLUDE_DIRS = require('./walkskip').HEAVY_DIRS;
// 1.24.1：二进制文件（.jar、.so、图片、压缩包等）不进检查点：以前会把它们的内容整份复制进检查点仓库，大工程第一次要几分钟
const EXCLUDE_EXT = new Set([...require('./walkskip').BINARY_EXT, '.sct']);
const EXCLUDE_NAME = [/\.uvguix\./i, /\.uvgui\./i, /^JLinkLog/i, /^~\$/, /\.swp$/];
const MAX_FILE = 5 * 1024 * 1024;
const MAX_FILES = 20000;
const MAX_TOTAL = 300 * 1024 * 1024;
const KEEP = 80;

const UNSUPPORTED_NOTE = '检查点不包含：超过 5 MB 的单个文件、编译输出（Objects / Listings / build 等目录和 .o/.axf/.hex 等文件）、Keil 界面布局文件（.uvguix）、.git 等版本库目录、项目文件夹以外的文件。';

function sha(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** CLAUDE.md 里由 ZCraft 自动生成的区块不算"改动"（ZCraft 每轮都会重新生成），只比较用户 / AI 自己写的部分 */
function normHash(rel, buf) {
  if (path.basename(rel) !== 'CLAUDE.md') return null;
  const t = buf.toString('utf8');
  const a = t.indexOf('<!-- ZCRAFT:BEGIN');
  const b = t.indexOf('<!-- ZCRAFT:END -->');
  if (a < 0 || b < a) return null;
  return sha(Buffer.from(t.slice(0, a) + t.slice(b + 19)));
}

function isBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

class CheckpointService {
  constructor(root) {
    this.root = root;
    fs.mkdirSync(root, { recursive: true });
  }

  dir(projectId) {
    const d = path.join(this.root, String(projectId).replace(/[^\w.-]/g, '_'));
    fs.mkdirSync(path.join(d, 'cp'), { recursive: true });
    fs.mkdirSync(path.join(d, 'objects'), { recursive: true });
    return d;
  }

  readJson(f, def) {
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return def; }
  }

  writeJson(f, v) {
    const tmp = f + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(v));
    fs.renameSync(tmp, f);
  }

  /** 扫描项目目录，返回 { files: {rel: {sha,size,mtimeMs}}, skipped: [{rel, reason}], partial } */
  *scanGen(projectId, projectPath) {
    const d = this.dir(projectId);
    const cacheFile = path.join(d, 'hashcache.json');
    const cache = this.readJson(cacheFile, {});
    const nextCache = {};
    const files = {};
    const skipped = [];
    let total = 0;
    let count = 0;
    let partial = false;
    const root = path.resolve(projectPath);
    // 1.24.1：改成显式栈 + 生成器，每处理一批文件让出一次（异步版借此不阻塞主线程）
    const stack = [[root, '']];
    let n = 0;
    while (stack.length) {
      const [abs, rel] = stack.pop();
      let ents;
      try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch { continue; }
      ents.sort((a, b) => a.name.localeCompare(b.name));
      const dirs = [];
      for (const e of ents) {
        if ((++n & 31) === 0) yield;
        const r = rel ? rel + '/' + e.name : e.name;
        const a = path.join(abs, e.name);
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) {
          if (EXCLUDE_DIRS.has(e.name)) continue;
          dirs.push([a, r]);
          continue;
        }
        if (!e.isFile()) continue;
        const ext = path.extname(e.name).toLowerCase();
        if (EXCLUDE_EXT.has(ext) || EXCLUDE_NAME.some((re) => re.test(e.name))) continue;
        let st;
        try { st = fs.statSync(a); } catch { continue; }
        if (st.size > MAX_FILE) { skipped.push({ rel: r, reason: '超过 5 MB' }); continue; }
        if (count >= MAX_FILES || total + st.size > MAX_TOTAL) { partial = true; skipped.push({ rel: r, reason: '项目过大，超出检查点容量' }); continue; }
        const key = r;
        const c = cache[key];
        let h;
        let nh = null;
        if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) {
          h = c.sha;
          nh = c.norm || null;
          if (!fs.existsSync(path.join(d, 'objects', h))) h = null;
        }
        if (!h) {
          let buf;
          try { buf = fs.readFileSync(a); } catch { continue; }
          h = sha(buf);
          nh = normHash(r, buf);
          const obj = path.join(d, 'objects', h);
          if (!fs.existsSync(obj)) fs.writeFileSync(obj, buf);
        }
        nextCache[key] = { size: st.size, mtimeMs: st.mtimeMs, sha: h, norm: nh || undefined };
        files[r] = { sha: h, size: st.size, mtimeMs: st.mtimeMs, norm: nh || undefined };
        count++;
        total += st.size;
      }
      // 子目录按名字顺序处理（栈是后进先出，所以倒序压入）
      for (let i = dirs.length - 1; i >= 0; i--) stack.push(dirs[i]);
    }
    this.writeJson(cacheFile, nextCache);
    return { files, skipped: skipped.slice(0, 200), partial };
  }

  scan(projectId, projectPath) {
    const g = this.scanGen(projectId, projectPath);
    let r = g.next();
    while (!r.done) r = g.next();
    return r.value;
  }

  async scanAsync(projectId, projectPath) {
    const pause = require('./walkskip').yielder();
    const g = this.scanGen(projectId, projectPath);
    let r = g.next();
    while (!r.done) { await pause(); r = g.next(); }
    return r.value;
  }

  /** 拍一个检查点 */
  create(projectId, projectPath, meta = {}) {
    return this.finishCreate(projectId, projectPath, meta, this.scan(projectId, projectPath));
  }

  /** 1.24.1：不阻塞主线程的版本（每轮对话开始 / 结束时用） */
  async createAsync(projectId, projectPath, meta = {}) {
    return this.finishCreate(projectId, projectPath, meta, await this.scanAsync(projectId, projectPath));
  }

  finishCreate(projectId, projectPath, meta, snap) {
    const d = this.dir(projectId);
    const cp = {
      id: 'cp_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
      at: Date.now(),
      projectId,
      projectPath: path.resolve(projectPath),
      kind: meta.kind || 'manual',
      chatId: meta.chatId || null,
      turnId: meta.turnId || null,
      label: meta.label || '',
      pairOf: meta.pairOf || null,
      files: snap.files,
      skipped: snap.skipped,
      partial: snap.partial,
    };
    this.writeJson(path.join(d, 'cp', cp.id + '.json'), cp);
    this.prune(projectId);
    return cp;
  }

  get(projectId, id) {
    if (!id || !/^cp_[\w]+$/.test(id)) return null;
    return this.readJson(path.join(this.dir(projectId), 'cp', id + '.json'), null);
  }

  remove(projectId, id) {
    try { fs.unlinkSync(path.join(this.dir(projectId), 'cp', id + '.json')); } catch { /* ignore */ }
  }

  list(projectId) {
    const d = path.join(this.dir(projectId), 'cp');
    return fs.readdirSync(d).filter((f) => f.endsWith('.json'))
      .map((f) => this.readJson(path.join(d, f), null)).filter(Boolean)
      .map((c) => ({ id: c.id, at: c.at, kind: c.kind, chatId: c.chatId, turnId: c.turnId, label: c.label, pairOf: c.pairOf, files: Object.keys(c.files).length, partial: c.partial }))
      .sort((a, b) => a.at - b.at);
  }

  /** 最近一次"after"检查点（用于发现两轮对话之间的外部修改） */
  latest(projectId, kinds = ['after', 'restore']) {
    const l = this.list(projectId).filter((c) => kinds.includes(c.kind));
    return l.length ? this.get(projectId, l[l.length - 1].id) : null;
  }

  /** 对比两个文件表 */
  diff(a, b) {
    const A = (a && a.files) || {};
    const B = (b && b.files) || {};
    const created = [];
    const modified = [];
    const deleted = [];
    for (const k of Object.keys(B)) {
      if (!A[k]) created.push(k);
      else if ((A[k].norm || A[k].sha) !== (B[k].norm || B[k].sha)) modified.push(k);
    }
    for (const k of Object.keys(A)) if (!B[k]) deleted.push(k);
    return { created, modified, deleted };
  }

  readObject(projectId, h) {
    if (!h) return null;
    try { return fs.readFileSync(path.join(this.dir(projectId), 'objects', h)); } catch { return null; }
  }

  /** 某个文件在检查点时的内容 vs 当前内容 */
  fileDiff(projectId, cpId, rel) {
    const cp = this.get(projectId, cpId);
    if (!cp) throw new Error('检查点不存在或已被清理');
    const abs = this.safeAbs(cp.projectPath, rel);
    const beforeBuf = cp.files[rel] ? this.readObject(projectId, cp.files[rel].sha) : null;
    let afterBuf = null;
    try { afterBuf = fs.readFileSync(abs); } catch { /* deleted */ }
    const binary = (beforeBuf && isBinary(beforeBuf)) || (afterBuf && isBinary(afterBuf));
    return {
      rel,
      existedBefore: !!beforeBuf,
      existsNow: !!afterBuf,
      binary: !!binary,
      before: binary ? '' : beforeBuf ? beforeBuf.toString('utf8') : '',
      after: binary ? '' : afterBuf ? afterBuf.toString('utf8') : '',
    };
  }

  safeAbs(projectPath, rel) {
    const root = path.resolve(projectPath);
    const abs = path.resolve(root, rel);
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('路径不在项目目录内：' + rel);
    return abs;
  }

  currentSha(abs) {
    try { return sha(fs.readFileSync(abs)); } catch { return null; }
  }

  /**
   * 计划把本轮改动恢复到 before 检查点：返回每个文件的状态
   * ok：当前内容就是本轮结束时的内容，可以安全恢复
   * conflict：本轮之后又被改过，恢复会覆盖后来的修改
   * already：已经和 before 一致
   */
  planRestore(projectId, beforeId, afterId) {
    const before = this.get(projectId, beforeId);
    const after = afterId ? this.get(projectId, afterId) : null;
    if (!before) throw new Error('检查点不存在或已被清理');
    const changes = after ? this.diff(before, after) : null;
    const rels = changes ? [...changes.created, ...changes.modified, ...changes.deleted] : Object.keys(before.files);
    return rels.map((rel) => {
      const abs = this.safeAbs(before.projectPath, rel);
      const now = this.currentSha(abs);
      const b = before.files[rel] ? before.files[rel].sha : null;
      const a = after ? (after.files[rel] ? after.files[rel].sha : null) : now;
      const change = !b ? 'created' : !a ? 'deleted' : 'modified';
      let state = 'ok';
      if (now === b) state = 'already';
      else if (now !== a) state = 'conflict';
      return { rel, change, state };
    });
  }

  /** 执行恢复：rels 为要恢复的文件；force 中列出的冲突文件才会被覆盖 */
  restore(projectId, beforeId, afterId, rels, force = []) {
    const before = this.get(projectId, beforeId);
    if (!before) throw new Error('检查点不存在或已被清理');
    const plan = this.planRestore(projectId, beforeId, afterId);
    const pick = new Set(rels);
    const forced = new Set(force);
    const safety = this.create(projectId, before.projectPath, { kind: 'pre_restore', label: '恢复前自动保存', pairOf: beforeId });
    const restored = [];
    const skipped = [];
    for (const p of plan) {
      if (!pick.has(p.rel)) continue;
      if (p.state === 'already') continue;
      if (p.state === 'conflict' && !forced.has(p.rel)) { skipped.push({ rel: p.rel, reason: '本轮之后又被修改过，未勾选覆盖' }); continue; }
      const abs = this.safeAbs(before.projectPath, p.rel);
      try {
        const f = before.files[p.rel];
        if (!f) {
          if (fs.existsSync(abs)) fs.unlinkSync(abs);
        } else {
          const buf = this.readObject(projectId, f.sha);
          if (!buf) { skipped.push({ rel: p.rel, reason: '备份内容已丢失' }); continue; }
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, buf);
        }
        restored.push(p.rel);
      } catch (e) {
        skipped.push({ rel: p.rel, reason: e.message });
      }
    }
    const after = this.create(projectId, before.projectPath, { kind: 'restore', label: '恢复后', pairOf: safety.id });
    return { restored, skipped, safetyCheckpoint: safety.id, afterCheckpoint: after.id };
  }

  /** 只保留最近 KEEP 个检查点，清理不再被引用的对象 */
  prune(projectId) {
    const d = this.dir(projectId);
    const list = this.list(projectId);
    if (list.length <= KEEP) return;
    for (const c of list.slice(0, list.length - KEEP)) this.remove(projectId, c.id);
    const used = new Set();
    for (const c of this.list(projectId)) {
      const full = this.get(projectId, c.id);
      for (const f of Object.values(full.files)) used.add(f.sha);
    }
    const cache = this.readJson(path.join(d, 'hashcache.json'), {});
    for (const v of Object.values(cache)) used.add(v.sha);
    for (const o of fs.readdirSync(path.join(d, 'objects'))) {
      if (!used.has(o)) try { fs.unlinkSync(path.join(d, 'objects', o)); } catch { /* ignore */ }
    }
  }
}

module.exports = { CheckpointService, UNSUPPORTED_NOTE, MAX_FILE };
