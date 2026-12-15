'use strict';
/**
 * ProjectContextService —— 统一项目上下文（任务书 V1.1 第三章）
 *
 * 唯一事实源：<项目文件夹>/.zcraft/context.json
 *   - 项目内所有聊天、AI 工具、诊断、测试、工具箱都通过本服务读写这一份数据
 *   - CLAUDE.md 中的 ZCRAFT 标记块、.zcraft/progress.md、.zcraft/chip.md 都是由它生成的"视图"，
 *     不是独立事实库；手改视图不会回写，以 context.json 为准
 *   - 客户端用户目录下的 projects.json 只是项目列表索引（名称、路径等缓存），不保存项目事实
 *
 * 并发：同一进程内按项目串行写入（写锁）；每次写入都从磁盘重新读取最新版本再修改；
 *       需求等记录带 version，编辑时必须携带 baseVersion，不一致则抛出 ConflictError（不静默覆盖）。
 * 不依赖 Electron，便于单元测试。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA_VERSION = 3;
const HISTORY_KEEP = 40;          // 保留最近多少个版本的完整备份（.zcraft/history），用于冲突对比和损坏恢复
const LOCK_STALE_MS = 30000;      // 跨进程锁超过这个时间没有更新视为残留（进程崩溃）
const BEGIN = '<!-- ZCRAFT:BEGIN 以下内容由 ZCraft 根据项目上下文（.zcraft/context.json）自动生成，请在 ZCraft「项目记忆」中修改 -->';
const END = '<!-- ZCRAFT:END -->';

/** 数据来源标签：区分用户填写、源码推断、真实设备测量、模拟结果、AI 假设 */
const SOURCES = ['user', 'user_confirmed', 'source_inferred', 'device_measured', 'tool_result', 'simulated', 'ai_proposed', 'ai_summary', 'migrated'];
const REQ_STATUS = ['draft', 'confirmed', 'archived'];
const PROGRESS_STATUS = ['todo', 'in_progress', 'to_verify', 'done', 'blocked'];
/** 诊断状态：故障现象 / 假设 / 已确认原因 / 已修复待验证 / 已验证解决 / 不处理 */
const DIAG_STATUS = ['open', 'hypothesis', 'confirmed', 'fix_unverified', 'resolved_verified', 'wont_fix'];
const EVIDENCE_TYPES = ['build_log', 'serial_log', 'register_snapshot', 'test_run', 'user_observation', 'source_code', 'health_check', 'map_analysis', 'simulated', 'ai_inference'];
const TEST_RESULT = ['pass', 'fail', 'error', 'not_run', 'manual_pending'];

class ConflictError extends Error {
  constructor(message, detail) {
    super(message);
    this.code = 'conflict';
    this.detail = detail;
  }
}

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.code = 'invalid';
  }
}

const uid = (p) => `${p}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
const clip = (s, n) => (String(s || '').length > n ? String(s).slice(0, n) + '…' : String(s || ''));

function emptyContext(project, now) {
  return {
    schema_version: SCHEMA_VERSION,
    project: { id: project.id, name: project.name || '', path: project.path, created_at: now, updated_at: now },
    requirements: [],
    hardware_profile: {
      mcu: '', chip_id: '', package: '', board: '', modules: [], wiring: [], wiring_notes: '',
      power: '', debugger: '', serial: { port: '', baud: null }, tools: [], source: 'user', updated_at: now,
    },
    engineering_profile: {
      ide: '', keil_project: '', compiler: '', targets: [], libraries: [], clock: '',
      source_snapshot: null, last_build: null, last_flash: null, updated_at: now,
    },
    decisions: [],
    progress: { items: [], summary_md: '', summary_source: '', summary_at: null },
    diagnostics: [],
    tests: { cases: [], runs: [] },
    artifacts: [],
    knowledge_refs: [],
    proposals: [],
    context_revision: { rev: 0, updated_at: now, source: 'init' },
    changelog: [],
  };
}

class ProjectContextService {
  constructor({ now = () => Date.now(), onChange = null } = {}) {
    this.now = now;
    this.onChange = onChange;        // (projectId, ctx) 写入后通知界面刷新
    this.locks = new Map();          // projectPath -> Promise
  }

  file(projectPath) {
    return path.join(projectPath, '.zcraft', 'context.json');
  }

  exists(projectPath) {
    return fs.existsSync(this.file(projectPath));
  }

  /** 读取最新上下文（每次都从磁盘读，保证多会话看到同一版本） */
  load(projectPath) {
    try {
      const ctx = JSON.parse(fs.readFileSync(this.file(projectPath), 'utf8'));
      return this.migrateSchema(ctx);
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw new Error('项目上下文文件损坏：' + this.file(projectPath) + '（' + e.message + '）');
    }
  }

  migrateSchema(ctx) {
    if (!ctx.schema_version) ctx.schema_version = 1;
    if (!ctx.proposals) ctx.proposals = [];
    if (!ctx.changelog) ctx.changelog = [];
    if (ctx.schema_version < 2) {
      // v2：变更日志记录改动的字段；测试 / 证据可标记过期；未解决事项
      for (const e of ctx.changelog) if (!e.fields) e.fields = [];
      if (!ctx.open_issues) ctx.open_issues = [];
      ctx.schema_version = 2;
    }
    if (!ctx.open_issues) ctx.open_issues = [];
    if (ctx.schema_version < 3) {
      // v3（1.7.0）：诊断假设有 ID 和状态；诊断有修订号和修正历史（旧记录保留原文，状态视为"未判断"）
      for (const d of ctx.diagnostics || []) {
        d.revision = d.revision || 0;
        d.history = d.history || [];
        // 迁移出的 ID 必须稳定（读取时迁移、下次写入才保存；随机 ID 会让 AI 读到的 ID 和写入时不一致）
        (d.hypotheses || []).forEach((h, i) => { if (!h.id) h.id = `hyp_${d.id}_${i + 1}`; if (!h.status) h.status = 'open'; if (!h.revisions) h.revisions = []; });
      }
      ctx.schema_version = 3;
    }
    return ctx;
  }

  historyDir(projectPath) { return path.join(projectPath, '.zcraft', 'history'); }

  /** 读取某个历史版本（冲突对比、恢复用）；没有则返回 null */
  loadRev(projectPath, rev) {
    try { return this.migrateSchema(JSON.parse(fs.readFileSync(path.join(this.historyDir(projectPath), `rev-${rev}.json`), 'utf8'))); } catch { return null; }
  }

  /** context.json 损坏时：保留损坏文件，用最近的历史版本恢复 */
  recover(projectPath) {
    const dir = this.historyDir(projectPath);
    let revs = [];
    try { revs = fs.readdirSync(dir).map((f) => +((f.match(/^rev-(\d+)\.json$/) || [])[1] || -1)).filter((n) => n >= 0).sort((a, b) => b - a); } catch { /* 没有历史 */ }
    for (const r of revs) {
      const ctx = this.loadRev(projectPath, r);
      if (!ctx) continue;
      const f = this.file(projectPath);
      try { fs.copyFileSync(f, f + '.corrupt-' + Date.now()); } catch { /* 原文件可能不存在 */ }
      ctx.changelog.push({ rev: ctx.context_revision.rev, at: this.now(), source: 'recovery', reason: `context.json 损坏，已从历史版本 r${r} 恢复（损坏文件已另存）`, fields: [] });
      this.writeFileAtomic(projectPath, ctx);
      return ctx;
    }
    return null;
  }

  /** 比较修改前后，列出改动的字段（顶层分区；硬件 / 工程档案细到子字段；需求、决策等细到记录 id） */
  diffFields(before, after) {
    const out = [];
    const J = (x) => JSON.stringify(x === undefined ? null : x);
    const SKIP = new Set(['context_revision', 'changelog', 'project']);
    const keyed = new Set(['requirements', 'decisions', 'diagnostics', 'proposals', 'artifacts', 'knowledge_refs', 'open_issues']);
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (SKIP.has(k) || J(before[k]) === J(after[k])) continue;
      if ((k === 'hardware_profile' || k === 'engineering_profile') && before[k] && after[k]) {
        for (const sk of new Set([...Object.keys(before[k]), ...Object.keys(after[k])])) if (sk !== 'updated_at' && J(before[k][sk]) !== J(after[k][sk])) out.push(`${k}.${sk}`);
      } else if (keyed.has(k) && Array.isArray(before[k]) && Array.isArray(after[k])) {
        const m = new Map(before[k].map((x) => [x.id, J(x)]));
        const ids = new Set();
        for (const x of after[k]) if (m.get(x.id) !== J(x)) ids.add(x.id);
        for (const x of before[k]) if (!after[k].some((y) => y.id === x.id)) ids.add(x.id);
        for (const id of ids) out.push(`${k}#${id}`);
        if (!ids.size) out.push(k);
      } else if (k === 'tests' && before[k] && after[k]) {
        for (const sk of ['cases', 'runs']) if (J(before[k][sk]) !== J(after[k][sk])) out.push(`tests.${sk}`);
      } else out.push(k);
    }
    return out;
  }

  /** 取对象里某个字段路径的值（用于冲突展示） */
  fieldValue(ctx, field) {
    if (!ctx) return undefined;
    const m = field.match(/^(\w+)#(.+)$/);
    if (m) return (ctx[m[1]] || []).find((x) => x.id === m[2]);
    return field.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx);
  }

  /** 跨进程文件锁：同一台电脑上若有多个 ZCraft 进程，也不会同时写同一个项目 */
  async fileLock(projectPath) {
    const f = path.join(projectPath, '.zcraft', 'context.lock');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const me = `${process.pid}:${crypto.randomBytes(4).toString('hex')}`;
    for (let i = 0; i < 100; i++) {
      try {
        fs.writeFileSync(f, JSON.stringify({ owner: me, at: Date.now() }), { flag: 'wx' });
        return () => { try { if (JSON.parse(fs.readFileSync(f, 'utf8')).owner === me) fs.unlinkSync(f); } catch { /* 已释放 */ } };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        let stale = false;
        try { stale = Date.now() - fs.statSync(f).mtimeMs > LOCK_STALE_MS; } catch { /* 刚被释放 */ }
        if (stale) { try { fs.unlinkSync(f); } catch { /* 别人已处理 */ } continue; }
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    throw new Error('项目上下文被另一个 ZCraft 进程占用超过 5 秒，请稍后再试');
  }

  /**
   * 撤销到旧代码 / 源码变化后：把依赖旧代码的测试结果、诊断证据标记为过期，用例标记为待复检。
   * 正式需求和历史证据都保留（只加标记，不删除）。
   */
  async markStale(projectPath, reason, { source = 'tool_result' } = {}) {
    const cur = this.computeSourceHash(projectPath).hash;
    const { result } = await this.update(projectPath, (c, now) => {
      let runs = 0, ev = 0, cases = 0;
      for (const r of c.tests.runs) if (!r.stale && r.source_hash && r.source_hash !== cur) { r.stale = true; r.stale_reason = reason; r.stale_at = now; runs++; }
      const staleCase = new Set(c.tests.runs.filter((r) => r.stale).map((r) => r.case_id));
      for (const tc of c.tests.cases) if (staleCase.has(tc.id) && !tc.needs_retest) { tc.needs_retest = true; cases++; }
      for (const d of c.diagnostics) for (const e of d.evidence || []) if (!e.stale && e.source_hash && e.source_hash !== cur && ['register_snapshot', 'serial_log', 'test_run', 'build_log', 'map_analysis', 'health_check'].includes(e.type)) { e.stale = true; e.stale_reason = reason; e.stale_at = now; ev++; }
      return { runs, evidence: ev, cases, source_hash: cur };
    }, { source, reason: '标记过期：' + reason });
    return result;
  }

  writeFileAtomic(projectPath, ctx) {
    const f = this.file(projectPath);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = f + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(ctx, null, 2), 'utf8');
    fs.renameSync(tmp, f);
  }

  /**
   * 确保项目有上下文；没有时从旧数据迁移：
   *   - legacy：旧版 projects.json 里的 mcu / ide / board / goal / wiring / wiringNotes / keilProject / chipId
   *   - .zcraft/progress.md（旧版 AI 摘要）
   */
  async ensure(project, legacy = {}) {
    if (this.exists(project.path)) return this.load(project.path);
    return this.withLock(project.path, async () => {
      if (this.exists(project.path)) {
        try { return this.load(project.path); } catch (e) { const r = this.recover(project.path); if (r) return r; throw e; }
      }
      const now = this.now();
      const ctx = emptyContext(project, now);
      const L = { ...legacy, ...project };
      const hp = ctx.hardware_profile;
      hp.mcu = L.mcu || '';
      hp.chip_id = L.chipId || '';
      hp.board = L.board || '';
      hp.wiring = (L.wiring || []).map((w) => ({ id: uid('w'), mcu_pin: w.mcu_pin || '', device: w.device || '', device_pin: w.device_pin || '', note: w.note || '', source: w.uncertain ? 'ai_proposed' : 'user' }));
      hp.wiring_notes = L.wiringNotes || '';
      hp.source = L.mcu || (L.wiring && L.wiring.length) ? 'migrated' : 'user';
      ctx.engineering_profile.ide = L.ide || '';
      ctx.engineering_profile.keil_project = L.keilProject || '';
      if (L.goal) {
        ctx.requirements.push(this.newRequirement({ title: '项目目标', content: L.goal, kind: 'goal', status: 'confirmed', source: 'migrated' }, now));
      }
      const pf = path.join(project.path, '.zcraft', 'progress.md');
      try {
        const md = fs.readFileSync(pf, 'utf8');
        if (md && !md.includes('由 ZCraft 根据项目上下文自动生成') && !/^# 项目进度\n（ZCraft 会在每次对话后自动更新这里）\s*$/.test(md.trim() + '\n')) {
          ctx.progress.summary_md = md.replace(/^# 项目进度[^\n]*\n+/, '').trim();
          ctx.progress.summary_source = 'migrated';
          ctx.progress.summary_at = now;
        }
      } catch { /* 没有旧进度 */ }
      ctx.context_revision = { rev: 1, updated_at: now, source: legacy && Object.keys(legacy).length ? 'migrated' : 'init' };
      ctx.changelog.push({ rev: 1, at: now, source: ctx.context_revision.source, reason: '创建项目上下文' });
      this.writeFileAtomic(project.path, ctx);
      this.saveHistory(project.path, ctx);
      this.writeViews(project.path, ctx);
      return ctx;
    });
  }

  async withLock(key, fn) {
    const prev = this.locks.get(key) || Promise.resolve();
    let release;
    const cur = new Promise((r) => { release = r; });
    this.locks.set(key, prev.then(() => cur));
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(key) === cur) this.locks.delete(key);
    }
  }

  /**
   * 修改上下文：加锁 → 从磁盘读最新 → mutator 修改 → 版本号 +1 → 原子写入 → 重新生成视图
   * opts.expectedRev：整体乐观锁（可选）
   */
  async update(projectPath, mutator, { source = 'user', reason = '', expectedRev = null, baseRev = null, fields = null } = {}) {
    return this.withLock(projectPath, async () => {
      const unlock = await this.fileLock(projectPath);
      try {
        let ctx;
        try { ctx = this.load(projectPath); } catch (e) { ctx = this.recover(projectPath); if (!ctx) throw e; }
        if (!ctx) throw new Error('项目上下文不存在，请先创建项目');
        if (expectedRev != null && ctx.context_revision.rev !== expectedRev) {
          throw new ConflictError(`项目上下文已被其它会话更新（当前版本 ${ctx.context_revision.rev}，你基于版本 ${expectedRev}）。请刷新后再修改。`, { current: ctx.context_revision.rev });
        }
        // 字段级合并：基于旧版本 baseRev 的修改，只有和之后别人改过的字段重叠时才算冲突；不同字段直接合并
        if (baseRev != null && Array.isArray(fields) && ctx.context_revision.rev > baseRev) {
          const later = ctx.changelog.filter((e) => e.rev > baseRev);
          const touched = (f) => later.filter((e) => (e.fields || []).some((g) => g === f || g.startsWith(f + '.') || f.startsWith(g + '.') || f.startsWith(g + '#') || g.startsWith(f + '#')));
          const hits = fields.map((f) => ({ field: f, by: touched(f) })).filter((x) => x.by.length);
          if (hits.length) {
            const base = this.loadRev(projectPath, baseRev);
            throw new ConflictError(`你修改的内容在你打开之后已被${hits[0].by[0].source === 'user' ? '其它窗口' : '其它对话或工具'}修改（${hits[0].by[0].reason || '无说明'}）。请对比后再决定。`, {
              base_rev: baseRev, current_rev: ctx.context_revision.rev,
              fields: hits.map((h) => ({ field: h.field, base: base ? this.fieldValue(base, h.field) : undefined, current: this.fieldValue(ctx, h.field), by: h.by.map((e) => ({ rev: e.rev, source: e.source, reason: e.reason, at: e.at })) })),
            });
          }
        }
        const before = JSON.parse(JSON.stringify(ctx));
        const now = this.now();
        const result = await mutator(ctx, now);
        const changed = this.diffFields(before, ctx);
        ctx.context_revision = { rev: ctx.context_revision.rev + 1, updated_at: now, source };
        ctx.project.updated_at = now;
        ctx.changelog.push({ rev: ctx.context_revision.rev, at: now, source, reason: clip(reason, 200), fields: changed.slice(0, 40) });
        if (ctx.changelog.length > 300) ctx.changelog.splice(0, ctx.changelog.length - 300);
        this.writeFileAtomic(projectPath, ctx);
        this.saveHistory(projectPath, ctx);
        this.writeViews(projectPath, ctx);
        if (this.onChange) {
          try { this.onChange(ctx.project.id, ctx); } catch { /* ignore */ }
        }
        return { ctx, result };
      } finally {
        unlock();
      }
    });
  }

  saveHistory(projectPath, ctx) {
    try {
      const dir = this.historyDir(projectPath);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `rev-${ctx.context_revision.rev}.json`), JSON.stringify(ctx), 'utf8');
      const old = fs.readdirSync(dir).map((f) => +((f.match(/^rev-(\d+)\.json$/) || [])[1] || -1)).filter((n) => n >= 0 && n <= ctx.context_revision.rev - HISTORY_KEEP);
      for (const n of old) fs.unlinkSync(path.join(dir, `rev-${n}.json`));
    } catch { /* 备份失败不影响主写入 */ }
  }

  /* ======================= 需求 ======================= */
  newRequirement(r, now) {
    if (!r.title || !String(r.title).trim()) throw new ValidationError('需求标题不能为空');
    return {
      id: uid('req'),
      title: clip(String(r.title).trim(), 120),
      content: String(r.content || '').trim(),
      acceptance: Array.isArray(r.acceptance) ? r.acceptance.filter(Boolean).map(String) : String(r.acceptance || '').split('\n').map((s) => s.trim()).filter(Boolean),
      kind: r.kind || 'feature',            // goal / feature / constraint / acceptance
      priority: r.priority || 'normal',      // high / normal / low
      status: REQ_STATUS.includes(r.status) ? r.status : 'draft',
      source: SOURCES.includes(r.source) ? r.source : 'user',
      version: 1,
      created_at: now,
      updated_at: now,
      history: [],
    };
  }

  async addRequirement(projectPath, r, { source = 'user' } = {}) {
    if (source === 'ai_proposed') throw new ValidationError('AI 不能直接创建正式需求，请使用候选记忆（proposal）');
    const { ctx, result } = await this.update(projectPath, (c, now) => {
      const req = this.newRequirement({ ...r, source }, now);
      c.requirements.push(req);
      return req;
    }, { source, reason: '新增需求：' + r.title });
    return { ctx, requirement: result };
  }

  /** 编辑需求：必须携带 baseVersion，防止两个会话互相覆盖；旧版本保存在 history */
  async editRequirement(projectPath, id, patch, baseVersion, { source = 'user' } = {}) {
    if (source === 'ai_proposed') throw new ValidationError('AI 不能直接修改正式需求');
    const { ctx, result } = await this.update(projectPath, (c, now) => {
      const req = c.requirements.find((x) => x.id === id);
      if (!req) throw new ValidationError('需求不存在');
      if (baseVersion == null || req.version !== baseVersion) {
        throw new ConflictError(`需求「${req.title}」已被其它会话修改（当前 v${req.version}，你编辑的是 v${baseVersion}）。请查看最新内容后再修改。`, { current: req });
      }
      const snapshot = { version: req.version, title: req.title, content: req.content, acceptance: req.acceptance, status: req.status, priority: req.priority, updated_at: req.updated_at, source: req.source };
      req.history.push(snapshot);
      for (const k of ['title', 'content', 'priority', 'kind']) if (patch[k] !== undefined) req[k] = String(patch[k]);
      if (patch.acceptance !== undefined) req.acceptance = Array.isArray(patch.acceptance) ? patch.acceptance.filter(Boolean) : String(patch.acceptance).split('\n').map((s) => s.trim()).filter(Boolean);
      if (patch.status !== undefined) {
        if (!REQ_STATUS.includes(patch.status)) throw new ValidationError('需求状态无效');
        req.status = patch.status;
      }
      req.version += 1;
      req.updated_at = now;
      req.source = source;
      // 需求变化后，关联的测试与进度标记为需要重新验证
      const affected = [];
      for (const t of c.tests.cases) {
        if ((t.requirement_ids || []).includes(id) && t.last_result === 'pass') {
          t.needs_retest = true;
          t.retest_reason = `关联需求「${req.title}」已更新到 v${req.version}`;
          affected.push(t.id);
        }
      }
      for (const p of c.progress.items) {
        if ((p.requirement_ids || []).includes(id) && p.status === 'done') {
          p.status = 'to_verify';
          p.note = (p.note ? p.note + '；' : '') + `需求更新到 v${req.version}，需要重新验证`;
          affected.push(p.id);
        }
      }
      return { requirement: req, affected };
    }, { source, reason: `修改需求 ${id}` });
    return { ctx, ...result };
  }

  /* ======================= 候选记忆（AI 提议，需用户确认） ======================= */
  async propose(projectPath, p) {
    const kinds = ['requirement', 'decision', 'hardware', 'progress', 'test', 'diagnostic'];
    if (!kinds.includes(p.kind)) throw new ValidationError('候选记忆类型无效');
    if (!p.title) throw new ValidationError('候选记忆缺少标题');
    const { ctx, result } = await this.update(projectPath, (c, now) => {
      const item = {
        id: uid('prop'), kind: p.kind, title: clip(p.title, 120), content: String(p.content || ''),
        acceptance: p.acceptance || [], reason: String(p.reason || ''), payload: p.payload || null,
        status: 'pending', source: 'ai_proposed', session_ref: p.session_ref || '', created_at: now,
      };
      c.proposals.push(item);
      return item;
    }, { source: 'ai_proposed', reason: 'AI 提议：' + p.title });
    return { ctx, proposal: result };
  }

  /** 用户确认候选记忆 → 成为正式记录（来源记为 user_confirmed，并保留来自 AI 的标记） */
  async acceptProposal(projectPath, id, edits = {}) {
    const { ctx, result } = await this.update(projectPath, (c, now) => {
      const p = c.proposals.find((x) => x.id === id);
      if (!p) throw new ValidationError('候选记忆不存在');
      if (p.status !== 'pending') throw new ConflictError('这条候选记忆已经处理过了');
      const title = edits.title || p.title;
      const content = edits.content !== undefined ? edits.content : p.content;
      let created = null;
      if (p.kind === 'requirement') {
        created = this.newRequirement({ title, content, acceptance: edits.acceptance || p.acceptance, status: 'confirmed', source: 'user_confirmed' }, now);
        created.origin = 'ai_proposed';
        c.requirements.push(created);
      } else if (p.kind === 'decision') {
        created = { id: uid('dec'), title, content, reason: p.reason, status: 'active', source: 'user_confirmed', origin: 'ai_proposed', created_at: now, superseded_by: null };
        c.decisions.push(created);
      } else if (p.kind === 'progress') {
        created = { id: uid('pg'), title, status: (p.payload && p.payload.status) || 'todo', note: content, requirement_ids: [], source: 'user_confirmed', updated_at: now };
        c.progress.items.push(created);
      } else if (p.kind === 'test') {
        created = this.newTestCase({ title, ...(p.payload || {}), description: content }, now, 'user_confirmed');
        c.tests.cases.push(created);
      } else if (p.kind === 'hardware') {
        const pay = p.payload || {};
        if (Array.isArray(pay.wiring)) {
          for (const w of pay.wiring) c.hardware_profile.wiring.push({ id: uid('w'), mcu_pin: w.mcu_pin || '', device: w.device || '', device_pin: w.device_pin || '', note: w.note || '', source: 'user_confirmed' });
        }
        for (const k of ['mcu', 'board', 'package', 'debugger', 'power']) if (pay[k]) c.hardware_profile[k] = String(pay[k]);
        c.hardware_profile.updated_at = now;
        created = { kind: 'hardware' };
      } else if (p.kind === 'diagnostic') {
        created = this.newDiagnostic({ symptom: title, notes: content, ...(p.payload || {}) }, now, 'user_confirmed');
        c.diagnostics.push(created);
      }
      p.status = 'accepted';
      p.resolved_at = now;
      p.created_ref = created && created.id ? created.id : null;
      return created;
    }, { source: 'user_confirmed', reason: '确认 AI 提议' });
    return { ctx, created: result };
  }

  async rejectProposal(projectPath, id) {
    return this.update(projectPath, (c, now) => {
      const p = c.proposals.find((x) => x.id === id);
      if (!p) throw new ValidationError('候选记忆不存在');
      p.status = 'rejected';
      p.resolved_at = now;
    }, { source: 'user', reason: '拒绝 AI 提议' });
  }

  /* ======================= 决策 ======================= */
  async addDecision(projectPath, d, { source = 'user' } = {}) {
    if (source === 'ai_proposed') throw new ValidationError('AI 不能直接记录正式决策，请使用候选记忆');
    if (!d.title) throw new ValidationError('决策标题不能为空');
    return this.update(projectPath, (c, now) => {
      const dec = { id: uid('dec'), title: clip(d.title, 120), content: String(d.content || ''), reason: String(d.reason || ''), status: 'active', source, created_at: now, superseded_by: null };
      if (d.supersedes) {
        const old = c.decisions.find((x) => x.id === d.supersedes);
        if (old) { old.status = 'superseded'; old.superseded_by = dec.id; }
      }
      c.decisions.push(dec);
      return dec;
    }, { source, reason: '记录决策：' + d.title });
  }

  /* ======================= 进度 ======================= */
  async upsertProgress(projectPath, item, { source = 'user' } = {}) {
    if (item.status && !PROGRESS_STATUS.includes(item.status)) throw new ValidationError('进度状态无效：' + item.status);
    return this.update(projectPath, (c, now) => {
      let p = item.id ? c.progress.items.find((x) => x.id === item.id) : null;
      if (!p && item.title) p = c.progress.items.find((x) => x.title === item.title);
      if (!p) {
        if (!item.title) throw new ValidationError('进度项缺少标题');
        p = { id: uid('pg'), title: clip(item.title, 120), status: item.status || 'todo', note: '', requirement_ids: [], source, updated_at: now };
        c.progress.items.push(p);
      }
      // AI 不能把"待验证"直接改成"完成"之外的验证结论：完成必须有说明
      if (item.status) p.status = item.status;
      if (item.note !== undefined) p.note = String(item.note);
      if (Array.isArray(item.requirement_ids)) p.requirement_ids = item.requirement_ids;
      p.source = source;
      p.updated_at = now;
      return p;
    }, { source, reason: '更新进度：' + (item.title || item.id) });
  }

  /* ======================= 诊断 ======================= */
  newDiagnostic(d, now, source) {
    return {
      id: uid('diag'), symptom: clip(d.symptom || '未命名故障', 200), status: DIAG_STATUS.includes(d.status) ? d.status : 'open',
      requirement_ids: d.requirement_ids || [], evidence: [], hypotheses: [], conclusion: '', fix: '', notes: String(d.notes || ''),
      fix_build_ref: null, verification: null, source, created_at: now, updated_at: now,
      revision: 0, history: [],
    };
  }

  /**
   * 记录或更新诊断。规则（任务书 3.5-H、6.8）：
   *   - 证据必须带类型和来源（模拟数据必须标 simulated）
   *   - "已确认原因"至少需要一条非 AI 推断的证据
   *   - "已验证解决"必须有通过的测试记录（test_run 证据）或用户亲自确认（source=user）
   */
  async recordDiagnostic(projectPath, d, { source = 'user' } = {}) {
    if (d.status && !DIAG_STATUS.includes(d.status)) throw new ValidationError('诊断状态无效：' + d.status);
    return this.update(projectPath, (c, now) => {
      let x = d.id ? c.diagnostics.find((k) => k.id === d.id) : null;
      // 指定了 ID 却找不到：报错，不能悄悄新建一条无关联的记录来代替纠正（任务书 012）
      if (d.id && !x) throw new ValidationError(`诊断 ${d.id} 不存在。要修正已有诊断，请先用 project_context 查到正确的诊断 ID；不要新建另一条记录代替纠正`);
      const isNew = !x;
      if (!x) {
        x = this.newDiagnostic(d, now, source);
        c.diagnostics.push(x);
      }
      const before = { status: x.status, conclusion: x.conclusion, fix: x.fix };
      const newEv = [];
      for (const e of d.evidence || []) {
        if (!EVIDENCE_TYPES.includes(e.type)) throw new ValidationError('证据类型无效：' + e.type);
        const ev = { id: uid('ev'), type: e.type, summary: clip(e.summary, 2000), ref: e.ref || '', source: e.type === 'simulated' ? 'simulated' : (e.source || source), at: e.at || now, context_rev: c.context_revision.rev, source_hash: c.engineering_profile.source_snapshot ? c.engineering_profile.source_snapshot.hash : null };
        x.evidence.push(ev);
        newEv.push(ev);
      }
      let newHyp = null;
      if (d.hypothesis) { newHyp = { id: uid('hyp'), text: clip(d.hypothesis, 500), status: 'open', source, at: now, revisions: [] }; x.hypotheses.push(newHyp); }
      // 假设的排除 / 确认 / 取代：原记录保留，只改状态并记录原因和反证
      const hypChanges = [];
      for (const hu of d.hypothesis_updates || []) {
        const h = x.hypotheses.find((k) => k.id === hu.hypothesis_id);
        if (!h) throw new ValidationError(`假设 ${hu.hypothesis_id} 不在诊断 ${x.id} 里`);
        if (!['supported', 'ruled_out', 'confirmed', 'superseded', 'open'].includes(hu.status)) throw new ValidationError('假设状态无效：' + hu.status);
        if (!hu.reason || String(hu.reason).trim().length < 4) throw new ValidationError('修改假设状态必须写明原因');
        const evIds = (hu.evidence_ids || []).concat(newEv.map((e) => e.id));
        const evs = evIds.map((id) => x.evidence.find((e) => e.id === id)).filter(Boolean);
        if (['ruled_out', 'confirmed'].includes(hu.status) && !evs.length) throw new ValidationError(`把假设标为"${hu.status === 'ruled_out' ? '已排除' : '已确认'}"需要引用证据（本次新增的证据或已有证据的 ID）`);
        if (hu.status === 'confirmed' && !evs.some((e) => !['ai_inference', 'simulated'].includes(e.type))) throw new ValidationError('确认假设需要至少一条真实证据（不能只有 AI 推断或模拟数据）');
        const rv = { at: now, from: h.status, to: hu.status, reason: clip(hu.reason, 500), evidence_ids: evs.map((e) => e.id), source, replaced_by: hu.replaced_by || (hu.status === 'superseded' && newHyp ? newHyp.id : undefined) };
        h.revisions = h.revisions || [];
        h.revisions.push(rv);
        h.status = hu.status;
        hypChanges.push({ hypothesis_id: h.id, ...rv });
      }
      const correcting = !isNew && ((d.conclusion !== undefined && before.conclusion && d.conclusion !== before.conclusion) || (d.status && ['confirmed', 'fix_unverified', 'resolved_verified'].includes(before.status) && DIAG_STATUS.indexOf(d.status) < DIAG_STATUS.indexOf(before.status)));
      if (correcting && !(d.correction_reason && String(d.correction_reason).trim().length >= 4)) {
        throw new ValidationError('这是对已有结论的修正（改了结论，或者把状态往回改），必须在 correction_reason 写明为什么改、依据什么证据；原结论会保留在修正历史里');
      }
      if (d.conclusion !== undefined) x.conclusion = String(d.conclusion);
      if (d.fix !== undefined) x.fix = String(d.fix);
      if (d.notes !== undefined && d.id) x.notes = String(d.notes);
      if (d.status) {
        const real = x.evidence.filter((e) => !['ai_inference', 'simulated'].includes(e.type));
        if (d.status === 'confirmed' && !real.length) {
          throw new ValidationError('没有真实证据（编译日志、串口数据、寄存器快照、测试结果或用户观察），不能标记为"已确认原因"，请先标记为"假设"');
        }
        if (d.status === 'resolved_verified') {
          const passed = x.evidence.some((e) => {
            if (e.type !== 'test_run') return false;
            const run = c.tests.runs.find((r) => r.id === e.ref);
            return run && run.result === 'pass' && run.environment !== 'simulated';
          });
          if (source !== 'user' && !passed) {
            throw new ValidationError('只有引用一条通过的真实测试记录（test_run 证据的 ref 填测试执行 ID）或用户亲自确认，才能标记为"已验证解决"。代码已修改请标记为"已修复待验证"');
          }
        }
        x.status = d.status;
        if (d.status === 'fix_unverified' && c.engineering_profile.source_snapshot) x.fix_build_ref = c.engineering_profile.source_snapshot.hash;
      }
      // 修订历史：每次修改都记一条（原值保留），可以看到"假设 A → 被排除 → 结论 B"的完整过程
      x.revision = (x.revision || 0) + 1;
      x.history = x.history || [];
      const changed = Object.keys(before).filter((k) => before[k] !== x[k]);
      x.history.push({
        rev: x.revision, at: now, source, kind: isNew ? 'created' : correcting ? 'correction' : 'update',
        reason: d.correction_reason ? clip(d.correction_reason, 500) : '', before: correcting || changed.length ? Object.fromEntries(changed.map((k) => [k, before[k]])) : undefined,
        after: changed.length ? Object.fromEntries(changed.map((k) => [k, x[k]])) : undefined,
        hypotheses: hypChanges.length ? hypChanges.map((h) => `${h.hypothesis_id}:${h.from}→${h.to}`) : undefined,
        new_hypothesis: newHyp ? newHyp.id : undefined, evidence_added: newEv.map((e) => e.id),
      });
      if (x.history.length > 100) x.history = x.history.slice(-100);
      x.updated_at = now;
      return x;
    }, { source, reason: '诊断记录：' + (d.symptom || d.id) + (d.correction_reason ? '（修正）' : '') });
  }

  /* ======================= 测试 ======================= */
  newTestCase(t, now, source) {
    return {
      id: uid('tc'), title: clip(t.title || '未命名测试', 120), description: String(t.description || ''),
      requirement_ids: t.requirement_ids || [], send: t.send || '', expect: t.expect || '', timeout_ms: t.timeout_ms || 3000,
      range: t.range || null, manual: !!t.manual, source, created_at: now, last_result: 'not_run', last_run_at: null, needs_retest: false,
      kind: t.kind || (t.manual ? 'manual' : t.range ? 'range' : 'serial'), line_ending: t.line_ending ?? '\r\n', recheck: t.recheck !== false,
      instructions: String(t.instructions || ''), version: 1,
    };
  }

  async addTestCase(projectPath, t, { source = 'user' } = {}) {
    if (source === 'ai_proposed') throw new ValidationError('AI 不能直接添加正式测试用例，请使用候选记忆');
    return this.update(projectPath, (c, now) => {
      const tc = this.newTestCase(t, now, source);
      c.tests.cases.push(tc);
      return tc;
    }, { source, reason: '新增测试：' + t.title });
  }

  /** 修改测试用例（只有用户可以改；AI 只能通过候选记忆提议）。验收条件变化后标记需要重测 */
  async editTestCase(projectPath, id, patch, { source = 'user' } = {}) {
    if (source !== 'user') throw new ValidationError('只有用户可以修改正式测试用例');
    return this.update(projectPath, (c) => {
      const tc = c.tests.cases.find((x) => x.id === id);
      if (!tc) throw new ValidationError('测试用例不存在');
      const keys = ['title', 'description', 'kind', 'send', 'expect', 'timeout_ms', 'range', 'manual', 'line_ending', 'recheck', 'instructions', 'requirement_ids'];
      const crit = ['kind', 'send', 'expect', 'range', 'timeout_ms'];
      let changed = false;
      for (const k of keys) {
        if (patch[k] === undefined) continue;
        if (crit.includes(k) && JSON.stringify(tc[k]) !== JSON.stringify(patch[k])) changed = true;
        tc[k] = patch[k];
      }
      tc.manual = tc.kind === 'manual';
      tc.version = (tc.version || 1) + 1;
      if (changed) { tc.needs_retest = true; tc.last_result = 'not_run'; }
      return tc;
    }, { source, reason: '修改测试：' + (patch.title || id) });
  }

  /** 记录一次测试执行。environment：real_hardware / simulated / unknown */
  async recordTestRun(projectPath, run) {
    if (!TEST_RESULT.includes(run.result)) throw new ValidationError('测试结果无效：' + run.result);
    return this.update(projectPath, (c, now) => {
      const r = {
        id: uid('run'), case_id: run.case_id || null, title: clip(run.title || '', 120), result: run.result,
        case_version: run.case_version || null, context_rev: c.context_revision.rev, batch: run.batch || null, tool_ok: run.tool_ok !== false, duration_ms: run.duration_ms || null,
        environment: run.environment || 'unknown', detail: clip(run.detail, 4000), evidence_ref: run.evidence_ref || '',
        source_hash: c.engineering_profile.source_snapshot ? c.engineering_profile.source_snapshot.hash : null,
        flash_ref: c.engineering_profile.last_flash ? c.engineering_profile.last_flash.at : null,
        source: run.source || 'tool_result', at: now,
      };
      c.tests.runs.push(r);
      if (c.tests.runs.length > 500) c.tests.runs.splice(0, c.tests.runs.length - 500);
      const tc = r.case_id ? c.tests.cases.find((x) => x.id === r.case_id) : null;
      if (tc) {
        tc.last_result = r.result;
        tc.last_run_at = now;
        tc.needs_retest = false;
      }
      return r;
    }, { source: run.source || 'tool_result', reason: '测试执行：' + (run.title || run.case_id) });
  }

  /* ======================= 工程状态（源码快照 / 编译 / 烧录） ======================= */
  /** 计算工程源码指纹（文件路径 + 大小 + 修改时间），用于判断编译 / 烧录 / 诊断快照是否过期 */
  computeSourceHash(projectPath) {
    const h = crypto.createHash('sha1');
    const files = [];
    // 1.24.1：和检查点、工作目录快照共用跳过列表（Android SDK、Gradle 缓存等目录不进去）
    const heavy = require('./walkskip').HEAVY_DIRS;
    const skip = { test: (n) => /^(\.|third_party$)/i.test(n) || heavy.has(n) };
    let visited = 0;   // 1.24.1：最多看 30000 个目录项（大工程里一般是 SDK、依赖库），避免每次都把整个工程走一遍
    const walk = (d, depth) => {
      if (depth > 6 || files.length > 3000 || visited > 30000) return;
      let ents = [];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      visited += ents.length;
      for (const e of ents) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (!skip.test(e.name)) walk(p, depth + 1); }
        else if (/\.(c|h|cpp|hpp|s|asm|uvprojx|uvproj|ioc|ini|ld|sct)$/i.test(e.name)) files.push(p);
      }
    };
    walk(projectPath, 0);
    files.sort();
    for (const f of files) {
      try {
        const st = fs.statSync(f);
        h.update(path.relative(projectPath, f) + '|' + st.size + '|' + Math.floor(st.mtimeMs) + '\n');
      } catch { /* ignore */ }
    }
    return { hash: h.digest('hex').slice(0, 16), files: files.length };
  }

  /** 工程当前状态：源码是否在编译 / 烧录 / 诊断之后又发生变化 */
  engineeringState(projectPath, ctx) {
    ctx = ctx || this.load(projectPath);
    const cur = this.computeSourceHash(projectPath);
    const ep = ctx.engineering_profile;
    const lb = ep.last_build;
    const lf = ep.last_flash;
    return {
      current_hash: cur.hash,
      source_files: cur.files,
      build: lb ? { ...lb, stale: lb.source_hash !== cur.hash } : null,
      flash: lf ? { ...lf, stale: lf.source_hash !== cur.hash } : null,
      snapshot_changed: !!(ep.source_snapshot && ep.source_snapshot.hash !== cur.hash),
    };
  }

  async recordBuild(projectPath, b) {
    const snap = this.computeSourceHash(projectPath);
    return this.update(projectPath, (c, now) => {
      c.engineering_profile.last_build = { at: now, ok: !!b.ok, result: clip(b.result, 200), summary: clip(b.summary, 300), size: clip(b.size, 300), errors: (b.errors || []).length, warnings: (b.warnings || []).length, source_hash: snap.hash, source: 'tool_result', memory: b.memory && b.memory.flash != null ? { flash: b.memory.flash, ram: b.memory.ram } : undefined };
      c.engineering_profile.source_snapshot = { hash: snap.hash, at: now, files: snap.files };
      if (b.project) c.engineering_profile.keil_project = b.project;
      c.engineering_profile.updated_at = now;
      return c.engineering_profile.last_build;
    }, { source: 'tool_result', reason: b.ok ? '编译成功' : '编译失败' });
  }

  async recordFlash(projectPath, f) {
    return this.update(projectPath, (c, now) => {
      const lb = c.engineering_profile.last_build;
      c.engineering_profile.last_flash = { at: now, ok: !!f.ok, result: clip(f.result, 200), source_hash: lb ? lb.source_hash : null, build_at: lb ? lb.at : null, source: 'tool_result' };
      return c.engineering_profile.last_flash;
    }, { source: 'tool_result', reason: f.ok ? '烧录成功' : '烧录失败' });
  }

  /** 文件被 AI 修改后记录成果并刷新源码快照 */
  async recordFileChange(projectPath, { file, turn_id, chat_id, created }) {
    const snap = this.computeSourceHash(projectPath);
    return this.update(projectPath, (c, now) => {
      const rel = path.isAbsolute(file) ? path.relative(projectPath, file) : file;
      c.artifacts.push({ id: uid('art'), type: 'file_change', path: rel, created: !!created, turn_id: turn_id || '', chat_id: chat_id || '', at: now, source: 'tool_result' });
      if (c.artifacts.length > 1000) c.artifacts.splice(0, c.artifacts.length - 1000);
      c.engineering_profile.source_snapshot = { hash: snap.hash, at: now, files: snap.files };
      return null;
    }, { source: 'tool_result', reason: '文件修改：' + path.basename(file) });
  }

  /** 保存诊断报告（体检 / 寄存器快照 / MAP）到 .zcraft/reports，并在成果里登记 */
  async saveReport(projectPath, kind, report, { title = '', source = 'tool_result' } = {}) {
    const dir = path.join(projectPath, '.zcraft', 'reports');
    fs.mkdirSync(dir, { recursive: true });
    const name = `${kind}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
    fs.writeFileSync(path.join(dir, name), JSON.stringify(report, null, 1));
    fs.writeFileSync(path.join(dir, `${kind}-latest.json`), JSON.stringify(report, null, 1));
    // 只保留每类最近 20 份
    const old = fs.readdirSync(dir).filter((f) => f.startsWith(kind + '-') && !f.endsWith('-latest.json')).sort();
    for (const f of old.slice(0, Math.max(0, old.length - 20))) try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
    await this.update(projectPath, (c, now) => {
      c.artifacts.push({ id: uid('art'), type: kind, path: '.zcraft/reports/' + name, title, context_rev: c.context_revision.rev, at: now, source });
      if (c.artifacts.length > 1000) c.artifacts.splice(0, c.artifacts.length - 1000);
      return null;
    }, { source, reason: title || kind });
    return '.zcraft/reports/' + name;
  }

  latestReport(projectPath, kind) {
    try { return JSON.parse(fs.readFileSync(path.join(projectPath, '.zcraft', 'reports', `${kind}-latest.json`), 'utf8')); } catch { return null; }
  }

  /** 一轮对话结束时，用工程检查点的对比结果补全本轮改动（包括命令行造成的修改和删除），关联任务和需求版本 */
  async recordTurnChanges(projectPath, { turn_id, chat_id, task_id, changes }) {
    const all = [...changes.created.map((p) => [p, 'created']), ...changes.modified.map((p) => [p, 'modified']), ...changes.deleted.map((p) => [p, 'deleted'])];
    if (!all.length) return null;
    const snap = this.computeSourceHash(projectPath);
    return this.update(projectPath, (c, now) => {
      const rev = c.context_revision.rev;
      for (const [rel, change] of all) {
        const ex = c.artifacts.find((a) => a.turn_id === turn_id && a.path === rel);
        if (ex) { ex.change = change; ex.task_id = task_id; ex.context_rev = rev; continue; }
        c.artifacts.push({ id: uid('art'), type: 'file_change', path: rel, change, created: change === 'created', turn_id: turn_id || '', chat_id: chat_id || '', task_id: task_id || '', context_rev: rev, at: now, source: 'checkpoint' });
      }
      if (c.artifacts.length > 1000) c.artifacts.splice(0, c.artifacts.length - 1000);
      c.engineering_profile.source_snapshot = { hash: snap.hash, at: now, files: snap.files };
      return null;
    }, { source: 'tool_result', reason: `本轮工程改动 ${all.length} 个文件` });
  }

  /* ======================= 硬件档案 / 基本信息 ======================= */
  /** 记录一条接线（对话中向用户确认得到）：同一器件引脚已有记录时更新它，否则新增 */
  /**
   * 渐进收集的硬件信息（任务书 006）：主控型号、开发板、模块型号、串口波特率、接口等。
   * 每条记录来源（user_confirmed / user_unknown / ai_recommended / code_inferred / vision）；
   * 已有不同的已确认值时不覆盖，返回冲突让 AI 请用户选择（force=true 才替换，旧值保留在 previous 里）。
   */
  async setHardwareFact(projectPath, { key, value, label = '', note = '' }, { source = 'user_confirmed', force = false } = {}) {
    if (!/^[a-z][a-z0-9_.]{1,40}$/.test(String(key || ''))) throw new ValidationError('信息项名称不合法：' + key);
    return this.update(projectPath, (c, now) => {
      const hp = c.hardware_profile;
      hp.facts = hp.facts || [];
      const v = String(value == null ? '' : value).trim().slice(0, 200);
      const cur = key === 'mcu' ? (hp.mcu ? { key, value: hp.mcu, source: hp.mcu_source || 'user' } : null) : hp.facts.find((f) => f.key === key);
      const confirmedSources = ['user', 'user_confirmed'];
      if (cur && cur.value && v && cur.value !== v && confirmedSources.includes(cur.source) && source === 'user_confirmed' && !force) {
        return { conflict: true, key, existing: cur.value, existing_source: cur.source, offered: v };
      }
      if (cur && cur.value && confirmedSources.includes(cur.source) && !confirmedSources.includes(source)) {
        return { kept: true, key, existing: cur.value, note: '已有用户确认的值，推荐 / 推断值不覆盖' };
      }
      const row = { key, value: v, label: clip(label, 60), note: clip(note, 200), source, at: now, previous: cur && cur.value && cur.value !== v ? { value: cur.value, source: cur.source } : undefined };
      if (key === 'mcu') { if (source === 'user_confirmed') { hp.mcu = v; hp.mcu_source = 'user_confirmed'; } }
      hp.facts = hp.facts.filter((f) => f.key !== key).concat([row]);
      if (key === 'serial.baud' && source === 'user_confirmed' && /^\d+$/.test(v)) hp.serial = { ...(hp.serial || {}), baud: +v };
      hp.updated_at = now;
      return { saved: true, row };
    }, { source, reason: `硬件信息：${label || key}` });
  }

  async addWiring(projectPath, w, { source = 'user_confirmed' } = {}) {
    return this.update(projectPath, (c) => {
      const list = c.hardware_profile.wiring;
      const norm = (x) => String(x || '').toUpperCase().replace(/\s+/g, '');
      let row = list.find((x) => norm(x.device) === norm(w.device) && norm(x.device_pin) === norm(w.device_pin) && w.device_pin);
      if (row) {
        Object.assign(row, { mcu_pin: String(w.mcu_pin || ''), note: String(w.note || row.note || ''), source });
      } else {
        row = { id: uid('w'), mcu_pin: String(w.mcu_pin || ''), device: String(w.device || ''), device_pin: String(w.device_pin || ''), note: String(w.note || ''), source };
        list.push(row);
      }
      c.hardware_profile.updated_at = Date.now();
      return row;
    }, { source, reason: `记录接线：${w.device} ${w.device_pin || ''} → ${w.mcu_pin}` });
  }

  async updateProfile(projectPath, p, { source = 'user', baseRev = null } = {}) {
    // 基于旧版本编辑时，只把"相对旧版本真的改了"的字段作为本次修改的字段，用于字段级冲突判断
    let fields = null;
    if (baseRev != null) {
      const base = this.loadRev(projectPath, baseRev);
      if (base) {
        const J = (x) => JSON.stringify(x == null ? '' : x);
        const normW = (list) => (list || []).filter((w) => w.mcu_pin || w.device).map((w) => [w.mcu_pin || '', w.device || '', w.device_pin || '', w.note || '']);
        fields = [];
        for (const k of ['mcu', 'chip_id', 'package', 'board', 'power', 'debugger', 'wiring_notes']) if (p[k] !== undefined && J(p[k]) !== J(base.hardware_profile[k])) fields.push('hardware_profile.' + k);
        if (Array.isArray(p.wiring) && J(normW(p.wiring)) !== J(normW(base.hardware_profile.wiring))) fields.push('hardware_profile.wiring');
        for (const k of ['ide', 'keil_project']) if (p[k] !== undefined && J(p[k]) !== J(base.engineering_profile[k])) fields.push('engineering_profile.' + k);
        // 没改的字段不要用旧值覆盖别人刚改的新值
        const keep = new Set(fields.map((f) => f.split('.')[1]));
        p = { ...p };
        for (const k of ['mcu', 'chip_id', 'package', 'board', 'power', 'debugger', 'wiring_notes', 'wiring', 'ide', 'keil_project']) if (!keep.has(k)) delete p[k];
      }
    }
    return this.update(projectPath, (c, now) => {
      if (p.name) c.project.name = String(p.name);
      const hp = c.hardware_profile;
      for (const k of ['mcu', 'chip_id', 'package', 'board', 'power', 'debugger', 'wiring_notes']) if (p[k] !== undefined) hp[k] = String(p[k] || '');
      if (Array.isArray(p.wiring)) {
        hp.wiring = p.wiring.filter((w) => w.mcu_pin || w.device).map((w) => ({
          id: w.id || uid('w'), mcu_pin: String(w.mcu_pin || ''), device: String(w.device || ''), device_pin: String(w.device_pin || ''), note: String(w.note || ''),
          source: w.uncertain ? 'ai_proposed' : (w.source && w.source !== 'ai_proposed' ? w.source : source),
        }));
      }
      if (Array.isArray(p.modules)) hp.modules = p.modules;
      hp.updated_at = now;
      hp.source = source;
      const ep = c.engineering_profile;
      for (const k of ['ide', 'keil_project', 'compiler', 'clock']) if (p[k] !== undefined) ep[k] = String(p[k] || '');
      ep.updated_at = now;
      return null;
    }, { source, reason: '更新硬件档案', baseRev, fields });
  }

  async setProgressSummary(projectPath, md, source = 'ai_summary') {
    return this.update(projectPath, (c, now) => {
      c.progress.summary_md = String(md || '');
      c.progress.summary_source = source;
      c.progress.summary_at = now;
    }, { source, reason: '更新进度摘要' });
  }

  async removeItem(projectPath, section, id) {
    const map = { requirements: (c) => c.requirements, decisions: (c) => c.decisions, progress: (c) => c.progress.items, diagnostics: (c) => c.diagnostics, tests: (c) => c.tests.cases, proposals: (c) => c.proposals, artifacts: (c) => c.artifacts, wiring: (c) => c.hardware_profile.wiring };
    if (!map[section]) throw new ValidationError('无法删除该类记录');
    return this.update(projectPath, (c) => {
      const arr = map[section](c);
      const i = arr.findIndex((x) => x.id === id);
      if (i < 0) throw new ValidationError('记录不存在');
      arr.splice(i, 1);
    }, { source: 'user', reason: `删除 ${section} ${id}` });
  }

  /* ======================= 视图与提示词 ======================= */
  activeRequirements(ctx) {
    return ctx.requirements.filter((r) => r.status === 'confirmed');
  }

  /** 生成给 AI 的项目摘要（注入系统提示词；会话压缩后仍会在下一轮重新注入） */
  promptSummary(ctx, engState) {
    const hp = ctx.hardware_profile;
    const L = [];
    L.push(`# 项目上下文（项目 ID ${ctx.project.id}，上下文版本 r${ctx.context_revision.rev}）`);
    L.push(`项目：${ctx.project.name}；主控：${hp.mcu || '未填写'}${hp.board ? '；开发板：' + hp.board : ''}；开发环境：${ctx.engineering_profile.ide || '未填写'}`);
    // 渐进收集（任务书 006）：已确认的信息直接用；没有的信息在真正需要时再问，不要求用户一次填完
    const facts = (hp.facts || []).filter((f) => f.value);
    if (facts.length) L.push('已记录的硬件信息：' + facts.map((f) => `${f.label || f.key}=${f.value}${f.source === 'user_confirmed' ? '' : f.source === 'ai_recommended' ? '（推荐，未确认）' : '（' + f.source + '）'}`).join('；'));
    const unknown = (hp.facts || []).filter((f) => f.source === 'user_unknown').map((f) => f.label || f.key);
    if (unknown.length) L.push('用户表示不知道（不要再重复问，可以引导用户查找）：' + unknown.join('；'));
    if (!hp.mcu) L.push('主控型号还没有填写：读代码、整理文件不需要它；要写和引脚 / 时钟相关的代码、编译、烧录、读寄存器之前，先用 hardware_ask（key=mcu）问用户，或从工程文件里识别后请用户确认。');
    const reqs = this.activeRequirements(ctx);
    L.push('\n## 已确认的开发要求（必须遵守；有冲突时先问用户，不得擅自修改目标或验收标准）');
    if (!reqs.length) L.push('（暂无已确认的要求）');
    for (const r of reqs) {
      L.push(`- [${r.id} v${r.version}${r.priority === 'high' ? ' 高优先级' : ''}] ${r.title}：${clip(r.content, 400)}`);
      for (const a of r.acceptance || []) L.push(`  - 验收：${clip(a, 200)}`);
    }
    const drafts = ctx.requirements.filter((r) => r.status === 'draft');
    if (drafts.length) L.push(`（另有 ${drafts.length} 条草稿需求未确认，不作为正式目标）`);
    if (hp.wiring.length) {
      L.push('\n## 接线（来源：user=用户填写，user_confirmed=用户确认，ai_proposed=未确认）');
      for (const w of hp.wiring.slice(0, 40)) L.push(`- ${w.mcu_pin} → ${w.device}${w.device_pin ? '.' + w.device_pin : ''}${w.note ? '（' + w.note + '）' : ''} [${w.source}]`);
    }
    const decs = ctx.decisions.filter((d) => d.status === 'active');
    if (decs.length) {
      L.push('\n## 已确认的技术决策');
      for (const d of decs.slice(-20)) L.push(`- ${d.title}${d.content ? '：' + clip(d.content, 200) : ''}`);
    }
    const prog = ctx.progress.items.filter((p) => p.status !== 'done').slice(-15);
    const done = ctx.progress.items.filter((p) => p.status === 'done').slice(-10);
    if (prog.length || done.length) {
      L.push('\n## 进度');
      for (const p of done) L.push(`- ✅ ${p.title}`);
      for (const p of prog) L.push(`- ${{ todo: '⬜', in_progress: '▶', to_verify: '⏳待验证', blocked: '⛔阻塞' }[p.status] || ''} ${p.title}${p.note ? '：' + clip(p.note, 120) : ''}`);
    }
    const openDiag = ctx.diagnostics.filter((d) => !['resolved_verified', 'wont_fix'].includes(d.status));
    if (openDiag.length) {
      L.push('\n## 未关闭的诊断（状态：open 现象 / hypothesis 假设 / confirmed 已确认原因 / fix_unverified 已修改待验证）');
      for (const d of openDiag.slice(-10)) L.push(`- [${d.id} ${d.status}] ${d.symptom}${d.conclusion ? '；结论：' + clip(d.conclusion, 150) : ''}${d.fix ? '；修复：' + clip(d.fix, 150) : ''}`);
    }
    const tc = ctx.tests.cases;
    if (tc.length) {
      L.push('\n## 测试用例状态');
      for (const t of tc.slice(-15)) L.push(`- ${t.title}：${t.last_result}${t.needs_retest ? '（需求已变化，需要重测）' : ''}`);
    }
    if (engState) {
      L.push('\n## 工程状态（由 ZCraft 根据真实事件记录）');
      if (engState.build) L.push(`- 最近编译：${engState.build.ok ? '成功' : '失败'}（${new Date(engState.build.at).toLocaleString('zh-CN')}）${engState.build.stale ? '；之后源码已修改，结果已过期' : ''}`);
      else L.push('- 还没有通过 ZCraft 编译过');
      if (engState.flash) L.push(`- 最近烧录：${engState.flash.ok ? '成功' : '失败'}（${new Date(engState.flash.at).toLocaleString('zh-CN')}）${engState.flash.stale ? '；芯片里的固件早于当前源码，不能认为新代码已经烧录' : ''}`);
      else L.push('- 没有通过 ZCraft 烧录的记录（用户可能用 Keil 自行烧录，状态未知）');
    }
    if (ctx.progress.summary_md) L.push('\n## 历史进度摘要（AI 生成，仅供参考）\n' + clip(ctx.progress.summary_md, 1500));
    L.push('\n需要更多细节时调用 project_context 工具查询；发现新的需求、决策、接线信息时用 memory_propose 提交给用户确认，不要自行当作已确认事实。');
    return L.join('\n');
  }

  renderProgressMd(ctx) {
    const L = ['# 项目进度', '> 本文件由 ZCraft 根据项目上下文自动生成（.zcraft/context.json），请在 ZCraft「项目记忆」中修改。', ''];
    for (const p of ctx.progress.items) L.push(`- [${p.status}] ${p.title}${p.note ? '：' + p.note : ''}`);
    if (!ctx.progress.items.length) L.push('（暂无进度项）');
    if (ctx.progress.summary_md) L.push('', '## 进度摘要（' + (ctx.progress.summary_source === 'ai_summary' ? 'AI 生成' : ctx.progress.summary_source) + '）', ctx.progress.summary_md);
    return L.join('\n') + '\n';
  }

  /** 写入视图：CLAUDE.md 的 ZCRAFT 标记块（保留用户自己的内容）、progress.md */
  writeViews(projectPath, ctx) {
    const dir = path.join(projectPath, '.zcraft');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'progress.md'), this.renderProgressMd(ctx), 'utf8');
    const hp = ctx.hardware_profile;
    const reqs = this.activeRequirements(ctx);
    const block = [
      BEGIN,
      '# ZCraft 项目档案（视图）',
      `- 项目名称：${ctx.project.name}`,
      `- 主控芯片：${hp.mcu || '未填写'}`,
      `- 开发环境：${ctx.engineering_profile.ide || '未填写'}`,
      hp.board ? `- 开发板：${hp.board}` : '',
      ctx.engineering_profile.keil_project ? `- Keil 工程文件：${path.isAbsolute(ctx.engineering_profile.keil_project) ? path.relative(projectPath, ctx.engineering_profile.keil_project) : ctx.engineering_profile.keil_project}` : '',
      fs.existsSync(path.join(dir, 'chip.md')) ? '- 主控芯片资料：@.zcraft/chip.md' : '',
      '- 项目进度：@.zcraft/progress.md',
      `- 上下文版本：r${ctx.context_revision.rev}（权威数据：.zcraft/context.json）`,
      '',
      '## 已确认的开发要求',
      ...(reqs.length ? reqs.map((r) => `- ${r.title}（v${r.version}）：${r.content}${r.acceptance.length ? '\n' + r.acceptance.map((a) => `  - 验收：${a}`).join('\n') : ''}`) : ['（暂无）']),
      '',
      '## 接线表',
      hp.wiring.length ? ['| 主控引脚 | 外设 | 外设引脚 | 说明 | 来源 |', '|---|---|---|---|---|', ...hp.wiring.map((w) => `| ${w.mcu_pin} | ${w.device} | ${w.device_pin} | ${String(w.note).replace(/\|/g, '/')} | ${w.source} |`)].join('\n') : '（尚未填写）',
      hp.wiring_notes ? '\n补充说明：' + hp.wiring_notes : '',
      '',
      '修改代码时必须遵守上面的开发要求和接线表；引脚或目标有冲突时先向用户确认。',
      END,
    ].filter((x) => x !== '').join('\n');
    const file = path.join(projectPath, 'CLAUDE.md');
    let content = '';
    try { content = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
    const a = content.indexOf('<!-- ZCRAFT:BEGIN');
    const b = content.indexOf(END);
    if (a >= 0 && b > a) content = content.slice(0, a) + block + content.slice(b + END.length);
    else content = block + (content ? '\n\n' + content : '\n');
    fs.writeFileSync(file, content, 'utf8');
  }

  /** 导出：完整 JSON 或可读 Markdown */
  exportMarkdown(ctx) {
    const L = [`# ${ctx.project.name} · 项目记忆导出`, `上下文版本 r${ctx.context_revision.rev}，导出时间 ${new Date(this.now()).toLocaleString('zh-CN')}`, ''];
    L.push('## 开发要求');
    for (const r of ctx.requirements) {
      L.push(`### ${r.title}（${r.status}，v${r.version}，来源 ${r.source}）`, r.content);
      for (const a of r.acceptance) L.push(`- 验收：${a}`);
    }
    L.push('', '## 硬件档案', `主控：${ctx.hardware_profile.mcu}`, ...ctx.hardware_profile.wiring.map((w) => `- ${w.mcu_pin} → ${w.device}.${w.device_pin} ${w.note}（${w.source}）`));
    L.push('', '## 决策', ...ctx.decisions.map((d) => `- [${d.status}] ${d.title}：${d.content}`));
    L.push('', '## 进度', ...ctx.progress.items.map((p) => `- [${p.status}] ${p.title} ${p.note || ''}`));
    L.push('', '## 诊断');
    for (const d of ctx.diagnostics) {
      L.push(`### ${d.symptom}（${d.status}）`);
      for (const e of d.evidence) L.push(`- 证据[${e.type}/${e.source}] ${e.summary}`);
      if (d.conclusion) L.push(`- 结论：${d.conclusion}`);
      if (d.fix) L.push(`- 修复：${d.fix}`);
    }
    L.push('', '## 测试', ...ctx.tests.cases.map((t) => `- ${t.title}：${t.last_result}`));
    return L.join('\n') + '\n';
  }
}

module.exports = { ProjectContextService, ConflictError, ValidationError, SCHEMA_VERSION, SOURCES, DIAG_STATUS, EVIDENCE_TYPES, TEST_RESULT, PROGRESS_STATUS };
