'use strict';
/**
 * 会话授权（1.7.0，任务书 008）
 *
 * "本对话中都允许此类操作"按【操作类别 + 范围】记录，而不是按单个工具名：
 *   file_edit   修改文件（Edit / Write / MultiEdit / NotebookEdit / doc_export 生成文档）    范围：授权时的工程文件夹（越界的路径仍然询问）
 *   shell       执行命令（Bash / PowerShell）                           范围：本对话 + 工程文件夹；危险命令永远拦截
 *   build       编译（keil_build）                                       范围：工程
 *   flash       下载到芯片（keil_flash）                                 范围：工程 + Keil 工程文件 + Target（换目标要重新询问）
 *   serial_send 串口发送                                                范围：串口号（换端口要重新询问）
 *   tool:<名称> 其他需要授权的工具                                       范围：本对话
 * 规则：
 *   1. 模式限制（如咨询模式）和危险命令拦截优先于任何授权；
 *   2. 授权保存在聊天记录里：同一聊天的后续轮次、运行中指导、任务续接、程序重启后都有效，直到撤销；
 *      聊天切换项目时全部清除；
 *   3. 撤销后立即作用于下一次工具调用（每次调用都重新读取）；
 *   4. 1.6.0 按工具名保存的 alwaysAllow 自动迁移为对应类别（范围取聊天当前项目）。
 *   5. 烧录（flash）不提供"本对话一直允许"，改为按次数授权：用户一次允许 N 次，每次烧录扣 1 次，
 *      用完自动失效、再烧录要重新申请（AI 自主改错 → 重新烧录的闭环不用每次都问，但总次数由用户决定）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EDIT = /^(Edit|Write|MultiEdit|NotebookEdit)$/;
const SHELL = /^(Bash|PowerShell)$/;

const CAT_NAMES = { file_edit: '修改文件', shell: '执行命令', build: '编译', flash: '下载到芯片', serial_send: '串口发送' };

function categoryOf(tool) {
  if (EDIT.test(tool) || tool === 'mcp__zcraft__doc_export' || tool === 'mcp__zcraft__example_start' || tool === 'mcp__zcraft__code_generate') return 'file_edit';
  if (SHELL.test(tool)) return 'shell';
  if (/^mcp__zcraft__(keil_build|gcc_build|c51_build|arduino_build)$/.test(tool)) return 'build';
  if (/^mcp__zcraft__(keil_flash|gcc_flash|c51_flash|arduino_upload)$/.test(tool)) return 'flash';
  if (tool === 'mcp__zcraft__serial_send') return 'serial_send';
  return 'tool:' + tool;
}

function realish(p) {
  // 解析符号链接（文件可能还不存在：解析最近的已存在的上级目录）
  let cur = path.resolve(p);
  const rest = [];
  for (let i = 0; i < 64; i++) {
    try { return path.join(fs.realpathSync.native(cur), ...rest.reverse()); } catch { /* 不存在 */ }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    rest.push(path.basename(cur));
    cur = parent;
  }
  return path.resolve(p);
}
function inside(root, p) {
  const r = realish(root), f = realish(p);
  const rel = path.relative(r, f);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 这次调用在该类别下的范围（用于匹配和显示） */
function scopeOf(tool, input, { project, cwd }) {
  const cat = categoryOf(tool);
  const root = project && project.path ? project.path : cwd;
  if (cat === 'file_edit') {
    let fp = input && (input.file_path || input.notebook_path);
    if (tool === 'mcp__zcraft__example_start') fp = path.join(root || cwd || '', 'Src', 'main.c');
    if (tool === 'mcp__zcraft__code_generate') fp = path.join(root || cwd || '', input && input.bootloader ? 'zc_boot' : 'zc_gen', input && input.bootloader ? 'README.txt' : 'zc_board.c');
    if (tool === 'mcp__zcraft__doc_export') fp = path.join(root || cwd || '', (input && input.file_path) || path.join('docs', String((input && input.title) || '文档').replace(/[\\/:*?"<>|\r\n\t]/g, '_')));
    const abs = fp ? (path.isAbsolute(fp) ? fp : path.join(cwd, fp)) : '';
    return { root, path: abs, label: `修改「${project ? project.name : path.basename(root)}」文件夹内的文件` };
  }
  if (cat === 'shell') return { root, label: `在「${project ? project.name : path.basename(root)}」里执行命令（危险命令仍会被拦截）` };
  if (cat === 'build') return { project_id: project && project.id, label: '编译这个项目' };
  if (cat === 'flash') return { project_id: project && project.id, keil_project: (input && input.project) || '', target: (input && input.target) || '', label: `下载到芯片（这个项目${input && input.target ? '、Target ' + input.target : ''}）` };
  if (cat === 'serial_send') return { port: (input && input.port) || '', label: `向串口 ${(input && input.port) || '（当前已打开的端口）'} 发送数据` };
  return { label: '使用「' + tool.replace(/^mcp__zcraft__/, '') + '」' };
}

class Permissions {
  constructor(store) { this.store = store; }

  grants(chatId) {
    const c = this.store.getChat(chatId);
    if (!c) return [];
    if (Array.isArray(c.alwaysAllow) && c.alwaysAllow.length && !c.grantsMigrated) {
      // 迁移 1.6.0 的 alwaysAllow（按工具名）→ 类别授权，范围取聊天当前项目
      const project = c.projectId ? this.store.getProject(c.projectId) : null;
      const cats = new Map();
      for (const t of c.alwaysAllow) cats.set(categoryOf(t), t);
      c.grants = (c.grants || []).concat([...cats].map(([cat, t]) => ({
        id: 'g_' + crypto.randomBytes(6).toString('hex'), category: cat, tools: [t], source: 'migrated_1.6',
        scope: { ...scopeOf(t, {}, { project, cwd: project ? project.path : '' }), path: undefined }, created: Date.now(),
      })));
      c.grantsMigrated = true;
      c.alwaysAllow = [];
      this.store.saveChat(c);
    }
    return c.grants || [];
  }

  /**
   * 1.23.0：按项目长期授权——存在项目记录里，这个项目下的所有对话（包括以后新建的）都适用。
   * 烧录不能按项目长期授权（只能按次数、按对话），危险命令和模式限制照样生效。
   */
  projectGrants(projectId) {
    const p = projectId ? this.store.getProject(projectId) : null;
    return (p && Array.isArray(p.grants)) ? p.grants : [];
  }

  grantProject(projectId, tool, input, ctx, { source = 'user_project', turnId = '' } = {}) {
    const p = projectId ? this.store.getProject(projectId) : null;
    if (!p) throw new Error('项目不存在');
    const cat = categoryOf(tool);
    if (cat === 'flash') throw new Error('烧录不能按项目长期允许，只能按次数允许');
    const scope = { ...scopeOf(tool, input, { ...ctx, project: p }) };
    delete scope.path;
    if (cat === 'file_edit' || cat === 'shell') scope.root = p.path;
    const g = { id: 'pg_' + crypto.randomBytes(6).toString('hex'), category: cat, tools: [tool], scope, source, turn_id: turnId, created: Date.now(), project_id: p.id };
    const grants = this.projectGrants(p.id).filter((x) => !(x.category === g.category && JSON.stringify(x.scope) === JSON.stringify(g.scope))).concat([g]);
    this.store.upsertProject({ id: p.id, grants });
    return g;
  }

  revokeProject(projectId, grantId) {
    const before = this.projectGrants(projectId);
    const after = before.filter((g) => g.id !== grantId);
    if (after.length !== before.length) this.store.upsertProject({ id: projectId, grants: after });
    return after.length !== before.length;
  }

  viewProject(projectId) {
    return this.projectGrants(projectId).map((g) => ({ id: g.id, category: g.category, name: CAT_NAMES[g.category] || g.category.replace(/^tool:mcp__zcraft__/, ''), label: g.scope.label, source: g.source, created: g.created, scope_kind: 'project', project_id: projectId }));
  }

  /** 查找能覆盖这次调用的授权；没有返回 null */
  match(chatId, tool, input, ctx) {
    const cat = categoryOf(tool);
    const sc = scopeOf(tool, input, ctx);
    const ch = this.store.getChat(chatId);
    const pgs = cat === 'flash' ? [] : this.projectGrants(ch && ch.projectId);
    for (const g of this.grants(chatId).concat(pgs)) {
      if (g.category !== cat) continue;
      if (cat === 'file_edit') { if (sc.path && g.scope.root && inside(g.scope.root, sc.path)) return g; continue; }
      if (cat === 'shell') { if (g.scope.root && sc.root && realish(g.scope.root) === realish(sc.root)) return g; continue; }
      if (cat === 'build') { if (g.scope.project_id === sc.project_id) return g; continue; }
      if (cat === 'flash') { if (g.scope.project_id === sc.project_id && g.scope.keil_project === sc.keil_project && g.scope.target === sc.target && (g.remaining == null || g.remaining > 0)) return g; continue; }
      if (cat === 'serial_send') { if (g.scope.port === sc.port) return g; continue; }
      return g;
    }
    return null;
  }

  grant(chatId, tool, input, ctx, { source = 'user_always', turnId = '', count = null } = {}) {
    const c = this.store.getChat(chatId);
    if (!c) throw new Error('对话不存在');
    this.grants(chatId);
    const cat = categoryOf(tool);
    const sc = scopeOf(tool, input, ctx);
    const scope = { ...sc };
    delete scope.path;
    const g = { id: 'g_' + crypto.randomBytes(6).toString('hex'), category: cat, tools: [tool], scope, source, turn_id: turnId, created: Date.now() };
    if (cat === 'flash') {
      // 烧录只能按次数授权（1–20 次），不允许无限次
      const n = Math.max(1, Math.min(20, parseInt(count, 10) || 0));
      if (!count) throw new Error('烧录需要指定允许的次数');
      g.granted = n; g.remaining = n; g.used = 0;
    }
    if (cat === 'flash') { const cc = this.store.getChat(chatId); delete cc.flashUsedUp; this.store.saveChat(cc); }
    const c2 = this.store.getChat(chatId);
    c2.grants = (c2.grants || []).filter((x) => !(x.category === g.category && JSON.stringify(x.scope) === JSON.stringify(g.scope))).concat([g]);
    this.store.saveChat(c2);
    return g;
  }

  /** 使用一次按次数的授权（烧录）；用完后删除。返回剩余次数 */
  consume(chatId, grantId) {
    this.grants(chatId);
    const c = this.store.getChat(chatId);
    const g = (c.grants || []).find((x) => x.id === grantId);
    if (!g || g.remaining == null) return null;
    g.remaining = Math.max(0, g.remaining - 1);
    g.used = (g.used || 0) + 1;
    if (g.remaining === 0) { c.grants = c.grants.filter((x) => x.id !== grantId); c.flashUsedUp = { granted: g.granted, at: Date.now() }; }
    this.store.saveChat(c);
    return g.remaining;
  }

  /** 上一次按次数的烧录授权已经用完（用于提示"之前允许的 N 次已用完"） */
  flashUsedUp(chatId) { const c = this.store.getChat(chatId); return c && c.flashUsedUp ? c.flashUsedUp : null; }

  /** 当前还剩几次烧录授权（这个项目） */
  flashLeft(chatId, projectId) {
    return this.grants(chatId).filter((g) => g.category === 'flash' && g.scope.project_id === projectId && g.remaining > 0).reduce((n, g) => n + g.remaining, 0);
  }

  revoke(chatId, grantId) {
    const c = this.store.getChat(chatId);
    if (!c) throw new Error('对话不存在');
    this.grants(chatId);
    const c2 = this.store.getChat(chatId);
    const before = (c2.grants || []).length;
    c2.grants = (c2.grants || []).filter((g) => g.id !== grantId);
    this.store.saveChat(c2);
    return before !== c2.grants.length;
  }

  clear(chatId) {
    const c = this.store.getChat(chatId);
    if (!c) return;
    c.grants = []; c.alwaysAllow = []; c.grantsMigrated = true;
    this.store.saveChat(c);
  }

  view(chatId) {
    return this.grants(chatId).map((g) => ({ id: g.id, category: g.category, name: CAT_NAMES[g.category] || g.category.replace(/^tool:mcp__zcraft__/, ''), label: g.scope.label + (g.remaining != null ? `（还剩 ${g.remaining} 次，共 ${g.granted} 次）` : ''), remaining: g.remaining, granted: g.granted, source: g.source, created: g.created }));
  }
}

module.exports = { Permissions, categoryOf, scopeOf, inside, CAT_NAMES };
