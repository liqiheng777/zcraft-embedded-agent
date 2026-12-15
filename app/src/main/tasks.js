'use strict';
/**
 * 持久化任务记录（总指令 4.4）
 *
 * 一次发送 = 一个任务。任务的步骤只由真实事件驱动：工具开始、工具返回、权限等待、权限拒绝、
 * 用户停止、出错、程序意外退出。模型自述"已完成"或 TodoWrite 计划不会把步骤标记为完成，
 * 计划单独保存在 plan 字段，界面上标注"AI 计划（不是完成证明）"。
 *
 * 状态：running / waiting_user（等待授权或人工操作）/ done / failed / cancelled / interrupted（程序退出时还没结束）
 * 有副作用的步骤（烧录、串口发送、命令行、写文件、复制驱动）记录 side_effect，
 * "从断点继续"时会明确告诉 AI 这些步骤已经执行过，不能自动重复。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SIDE_EFFECT = (name) => {
  if (/keil_flash|gcc_flash|c51_flash|arduino_upload|register_snapshot/.test(name)) return 'hardware';   // 1.24.1：补上 gcc / C51 / Arduino 的下载
  if (/serial_send|serial_test|run_saved_tests/.test(name)) return 'hardware';
  if (/^(Bash|PowerShell)$/.test(name)) return 'command';
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name) || /driver_install/.test(name)) return 'file';
  return null;
};

const LABEL = (name) => {
  const m = {
    Read: '读取文件', Write: '写入文件', Edit: '修改文件', MultiEdit: '修改文件', Glob: '查找文件', Grep: '搜索代码',
    Bash: '执行命令', PowerShell: '执行命令', WebSearch: '联网搜索', WebFetch: '读取网页', TodoWrite: '更新计划',
  };
  if (m[name]) return m[name];
  const n = String(name).replace(/^mcp__zcraft__/, '');
  return {
    chip_info: '查询芯片资料', module_info: '查询模块资料', keil_build: 'Keil 编译', keil_flash: '下载程序到芯片',
    serial_ports: '列出串口', serial_log: '读取串口数据', serial_send: '串口发送', serial_test: '串口自动测试',
    wiring_check: '检查接线', hardware_status: '读取硬件环境', code_check: '代码检测', driver_install: '复制驱动到工程',
    project_context: '读取项目上下文', memory_propose: '提交候选记忆', progress_update: '更新进度', diagnostic_record: '记录诊断',
    user_action_request: '请你动手操作', wiring_ask: '向你确认接线', doc_search: '查阅数据手册', doc_read: '阅读数据手册', ioc_info: '读取 CubeMX 配置', calc_clock: '计算时钟树', project_health: '工程体检', map_analyze: '内存占用分析', register_snapshot: '读取寄存器快照', run_saved_tests: '执行保存的测试用例', calc_timer: '定时器计算', calc_baud: '波特率计算', wave_stats: '波形统计',
  }[n] || n;
};

class TaskStore {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  file(id) {
    if (!/^task_[\w]+$/.test(id)) throw new Error('任务编号不正确');
    return path.join(this.dir, id + '.json');
  }

  /**
   * 1.24.1 性能：任务记录每走一步都要更新（开始、结果、授权…），以前每次都把整个任务（含全部步骤）重新读出、
   * 缩进格式化后写回磁盘，一轮 200 多步时这是几百次大文件读写，主进程跟着卡。
   * 现在运行中的任务留在内存里，写盘合并为最多每 400 毫秒一次；任务结束、程序退出时立即写盘。
   * get() 返回副本，外面改了不会影响缓存（和以前从磁盘读出来的效果一样）。
   */
  get(id) {
    const c = this.cache && this.cache.get(id);
    if (c) return structuredClone(c);
    try { return JSON.parse(fs.readFileSync(this.file(id), 'utf8')); } catch { return null; }
  }

  save(t) {
    t.updated_at = Date.now();
    this.cache = this.cache || new Map();
    this.timers = this.timers || new Map();
    this.cache.set(t.id, t);
    const running = t.status === 'running' || t.status === 'waiting_user';
    if (!running) { this.writeNow(t.id); return t; }
    if (!this.timers.has(t.id)) {
      const tm = setTimeout(() => this.writeNow(t.id), 400);
      if (tm.unref) tm.unref();
      this.timers.set(t.id, tm);
    }
    return t;
  }

  writeNow(id) {
    const tm = this.timers && this.timers.get(id);
    if (tm) { clearTimeout(tm); this.timers.delete(id); }
    const t = this.cache && this.cache.get(id);
    if (!t) return;
    const f = this.file(id);
    try {
      fs.writeFileSync(f + '.tmp', JSON.stringify(t));
      fs.renameSync(f + '.tmp', f);
    } catch (e) { console.error('[tasks] 写入失败', e.message); }
    // 结束了的任务不再留在内存里
    if (!(t.status === 'running' || t.status === 'waiting_user')) this.cache.delete(id);
  }

  /** 程序退出前把还没写盘的任务写下去 */
  flushAll() {
    for (const id of [...((this.timers && this.timers.keys()) || [])]) this.writeNow(id);
  }

  create({ chatId, projectId, turnId, title, mode, resumeOf, contextRev }) {
    return this.save({
      id: 'task_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
      chat_id: chatId,
      project_id: projectId || null,
      turn_id: turnId,
      title: String(title || '').slice(0, 120) || '（图片）',
      mode: mode || 'auto',
      resume_of: resumeOf || null,
      context_rev: contextRev || null,
      status: 'running',
      phase: 'running',
      events: [{ at: Date.now(), phase: 'running', note: '' }],
      waiting: null,
      steps: [],
      plan: null,
      checkpoint: null,
      changes: null,
      verification: null,
      error: null,
      created_at: Date.now(),
      finished_at: null,
    });
  }

  update(id, fn) {
    // 运行中的任务直接改内存里的那份（不用每步都复制一遍）
    const c = this.cache && this.cache.get(id);
    const t = c || this.get(id);
    if (!t) return null;
    fn(t);
    return this.save(t);
  }

  stepStart(id, { toolUseId, name, input }) {
    const ret = this.update(id, (t) => {
      if (t.steps.some((s) => s.tool_use_id === toolUseId)) return;
      t.steps.push({
        n: t.steps.length + 1,
        tool_use_id: toolUseId,
        tool: name,
        label: LABEL(name),
        side_effect: SIDE_EFFECT(name),
        input: input && JSON.stringify(input).length < 1500 ? input : { summary: JSON.stringify(input || {}).slice(0, 1500) },
        status: 'running',
        started_at: Date.now(),
        ended_at: null,
        result: null,
      });
      if (name === 'TodoWrite' && input && input.todos) t.plan = { source: 'ai_plan', items: input.todos, at: Date.now() };
      if (t.status === 'waiting_user' && !t.waiting?.manual) { t.status = 'running'; t.waiting = null; }
    });
    // 1.24.1：操作硬件的步骤（下载、串口发送、读寄存器）一开始就立即写盘：万一程序崩溃，重启后要知道它在进行中，
    // 不能自动重复下载；其他步骤合并写盘，崩溃时最多被标成"结果未知"，是安全的一边
    if (SIDE_EFFECT(name) === 'hardware') this.writeNow(id);
    return ret;
  }

  stepResult(id, { toolUseId, ok, result, cancelled }) {
    return this.update(id, (t) => {
      const s = t.steps.find((x) => x.tool_use_id === toolUseId);
      if (!s) return;
      if (s.status === 'denied' || s.status === 'cancelled') return;
      s.status = cancelled && !ok ? 'cancelled' : ok ? 'ok' : 'error';
      s.ended_at = Date.now();
      s.result = String(result || '').slice(0, 1500);
      if (/user_action_request/.test(s.tool) && ok) {
        t.waiting = { manual: true, action: (s.input && s.input.action) || '', expected: (s.input && s.input.expected) || '', at: Date.now() };
      }
    });
  }

  waitingPermission(id, { tool, label }) {
    return this.update(id, (t) => {
      t.status = 'waiting_user';
      t.waiting = { manual: false, permission: true, tool, label, at: Date.now() };
    });
  }

  permissionAnswered(id, { tool, decision, by }) {
    return this.update(id, (t) => {
      // 1.18.0：低风险操作自动放行时留痕（审计、统计弹窗次数用）
      if (by && /^auto_low_risk/.test(by)) { t.auto_allowed = (t.auto_allowed || []).concat([{ tool, reason: by.replace(/^auto_low_risk:?/, ''), at: Date.now() }]).slice(-50); return; }
      if (t.waiting && t.waiting.permission) { t.status = 'running'; t.waiting = null; }
      if (decision === 'cancel') {
        const s = [...t.steps].reverse().find((x) => x.tool === tool && x.status === 'running');
        if (s) { s.status = 'cancelled'; s.ended_at = Date.now(); }
      }
      if (decision === 'deny') {
        // 被拒绝的工具不会产生结果，记录为"已拒绝"
        const s = [...t.steps].reverse().find((x) => x.tool === tool && x.status === 'running');
        if (s) { s.status = 'denied'; s.ended_at = Date.now(); }
        else t.steps.push({ n: t.steps.length + 1, tool, label: LABEL(tool), side_effect: SIDE_EFFECT(tool), status: 'denied', started_at: Date.now(), ended_at: Date.now() });
      }
    });
  }

  /**
   * 1.19.0（P1-7）：任务阶段 + 事件记录。阶段只由真实事件推动：
   * queued → running → verifying（交付前自检）→ repairing（自检修复 / 换方法）→ completed / partial / failed / cancelled
   */
  phase(id, phase, note = '') {
    return this.update(id, (t) => {
      if (t.phase === phase && !note) return;
      t.phase = phase;
      t.events = (t.events || []).concat([{ at: Date.now(), phase, note: String(note || '').slice(0, 120) }]).slice(-100);
    });
  }

  event(id, kind, data = {}) {
    return this.update(id, (t) => { t.events = (t.events || []).concat([{ at: Date.now(), kind, ...data }]).slice(-100); });
  }

  finish(id, { status, error, changes, checkpoint }) {
    return this.update(id, (t) => {
      // 1.19.0：结局。自检仍有未解决的问题 → 部分完成（不能显示成"已完成"）
      t.outcome = status === 'done' ? (t.quality && t.quality.errors_final > 0 ? 'partial' : 'completed') : status === 'cancelled' ? 'cancelled' : status === 'waiting_user' ? 'waiting_user' : 'failed';
      t.phase = t.outcome;
      t.events = (t.events || []).concat([{ at: Date.now(), phase: t.outcome, note: error ? String(error).slice(0, 120) : '' }]).slice(-100);
      for (const s of t.steps) if (s.status === 'running') { s.status = status === 'cancelled' ? 'cancelled' : 'unknown'; s.ended_at = Date.now(); }
      if (status === 'done' && t.waiting && t.waiting.manual) t.status = 'waiting_user';
      else { t.status = status; if (status !== 'waiting_user') t.waiting = null; }
      t.error = error || null;
      t.changes = changes || null;
      t.checkpoint = checkpoint || null;
      t.finished_at = Date.now();
      // 复检判断：本轮改了代码或烧录了，但没有通过的真实串口测试 → 待复检
      const changed = changes && (changes.created.length + changes.modified.length + changes.deleted.length) > 0;
      const flashed = t.steps.some((s) => /keil_flash/.test(s.tool) && s.status === 'ok');
      const tested = t.steps.some((s) => /serial_test/.test(s.tool) && s.status === 'ok' && /"pass":\s*true/.test(s.result || ''));
      t.verification = (changed || flashed) ? (tested ? 'tested' : 'needs_recheck') : null;
    });
  }

  /** 程序启动时：上次没结束的任务标记为中断 */
  markInterrupted() {
    let n = 0;
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      const t = this.get(f.slice(0, -5));
      if (t && t.status === 'running') {
        t.status = 'interrupted';
        t.error = 'ZCraft 在任务进行中被关闭或意外退出';
        for (const s of t.steps) if (s.status === 'running') s.status = 'unknown';
        this.save(t);
        n++;
      }
    }
    return n;
  }

  list({ chatId, projectId, limit = 50 } = {}) {
    const out = [];
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      const t = this.get(f.slice(0, -5));
      if (!t) continue;
      if (chatId && t.chat_id !== chatId) continue;
      if (projectId && t.project_id !== projectId) continue;
      out.push(t);
    }
    return out.sort((a, b) => b.created_at - a.created_at).slice(0, limit);
  }

  removeForChat(chatId) {
    for (const t of this.list({ chatId, limit: 100000 })) {
      const tm = this.timers && this.timers.get(t.id);
      if (tm) { clearTimeout(tm); this.timers.delete(t.id); }
      if (this.cache) this.cache.delete(t.id);
      try { fs.unlinkSync(this.file(t.id)); } catch { /* ignore */ }
    }
  }

  /** "从断点继续"时附加给 AI 的说明 —— 完全来自记录的真实事件 */
  resumePrompt(t) {
    const st = { ok: '成功', error: '失败', denied: '被用户拒绝', unknown: '结果未知（中断时还在执行）', cancelled: '已取消', running: '执行中' };
    const lines = t.steps.filter((s) => s.tool !== 'TodoWrite').map((s) =>
      `${s.n}. ${s.label}（${s.tool.replace(/^mcp__zcraft__/, '')}）— ${st[s.status] || s.status}${s.side_effect ? `【有副作用：${{ hardware: '操作了硬件', command: '执行了命令', file: '改了文件' }[s.side_effect]}】` : ''}`);
    const ch = t.changes ? `本轮文件改动：新建 ${t.changes.created.length}、修改 ${t.changes.modified.length}、删除 ${t.changes.deleted.length}。` : '';
    return [
      `【ZCraft 任务恢复】上一个任务"${t.title}"的状态是：${{ failed: '失败', cancelled: '被用户停止', interrupted: '程序中断', waiting_user: '等待用户操作', done: '已结束' }[t.status] || t.status}${t.error ? '（' + t.error + '）' : ''}。`,
      '以下是 ZCraft 记录的真实执行步骤（不是你的计划）：',
      lines.join('\n') || '（还没有执行任何工具）',
      ch,
      '请从未完成的地方继续。规则：标记"有副作用"且成功或结果未知的步骤（尤其是烧录、串口发送、命令）不要自动重复执行；确实需要重复时先说明原因并征得用户同意。结果未知的步骤先检查实际状态（读取文件、读取串口）再决定。',
    ].filter(Boolean).join('\n');
  }
}

module.exports = { TaskStore, SIDE_EFFECT, LABEL };
