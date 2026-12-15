'use strict';
/**
 * 案例中心：把本机的个人案例库接到引擎上（开源版：只在本机，不上传、不同步任何内容）。
 *
 * 任务开始 → recallFor()：按硬条件（芯片、外设、编译环境）筛选少量个人案例，写进本轮状态块，并告诉界面参考了哪几条；
 * 任务结束 → afterTask()：判断这个对话最近的问题是否"已解决"（编译 / 烧录 / 板上验证 / 用户确认分开记录），
 *   已解决且值得总结 → 提示用户保存到个人案例库（同一问题只提示一次，用户确认才保存）。
 */
const path = require('path');
const fs = require('fs');
const lib = require('./caselib');

function bundledGcc() {
  try { const b = require('./deps').BUILTIN_SOURCES || {}; const v = (b['arm-gcc'] && b['arm-gcc'].version) || '14.2.1'; return String(v).replace(/^(\d+\.\d+\.\d+).*/, '$1'); } catch { return '14.2.1'; }
}

function ideOf(project, deps) {
  if (!project) return null;
  const pf = require('./chippacks').packFor(project.mcu);
  const isKeil0 = /keil|mdk|c51/i.test(project.ide || '') || !!project.keilProject;
  if (pf.pack === 'c51') return isKeil0 && (deps && deps.keilC51) ? { name: 'Keil C51', version: '' } : { name: 'ZCraft 内置 SDCC', version: '' };
  if (pf.pack === 'arduino-avr' || pf.pack === 'esp32') return { name: 'Arduino CLI', version: '' };
  const backend = project.buildBackend || 'auto';
  const isKeil = /keil|mdk/i.test(project.ide || '') || !!project.keilProject;
  // 内置 GCC 的版本由 ZCraft 安装包固定（deps.js 的组件版本）；检测到实际版本时以检测为准
  if (backend === 'gcc' || (!isKeil && backend !== 'keil')) return { name: 'ZCraft 内置 GCC', version: (deps && deps.gccVersion) || bundledGcc() };
  return { name: 'Keil MDK', version: (deps && deps.keilVersion) || '' };
}

class CaseHub {
  constructor({ dir, store, tasks, version, deps = () => ({}) }) {
    this.dir = dir;
    this.store = store;
    this.tasks = tasks;
    this.version = version;
    this.deps = deps;
    this.lib = new lib.CaseLib(dir);
    this.usedFile = path.join(dir, 'case-used.json');
    this.onEvent = () => {};
  }

  start() {
    try { this.lib.archiveCold(); } catch { /* ignore */ }
  }
  stop() { /* 没有后台定时器 */ }

  ctxFor(project, text) {
    const hp = project || {};
    return {
      chip: hp.mcu || '',
      peripherals: lib.peripheralsIn([text, hp.description, hp.name].join(' ')),
      ide: ideOf(project, this.deps()),
    };
  }

  /** 任务开始：召回少量案例。返回 { prompt, cases }；cases 给界面显示"参考了哪几条" */
  recallFor({ project, text, chatId, taskId }) {
    let personal = [];
    try { personal = this.lib.all(); } catch { /* ignore */ }
    const ctx = this.ctxFor(project, text);
    const list = lib.recall({ personal, shared: [], ctx, text, projectId: project ? project.id : '', sharedLocal: {} });
    if (!list.length) return { prompt: '', cases: [] };
    try { this.lib.markRecalled(list.map((x) => x.id)); } catch { /* ignore */ }
    this.recordUsed(chatId, taskId, list);
    return {
      prompt: lib.recallPrompt(list),
      cases: list.map((c) => ({ source: c.source, id: c.id, rev: c.rev, title: c.title, match: c.match, level: (c.verification || {}).level, stale: false })),
    };
  }

  /** AI 调用 case_search 时：同样先过硬条件 */
  search(query, chip, project) {
    const ctx = this.ctxFor(project, query);
    if (chip) ctx.chip = chip;
    const list = lib.recall({ personal: this.lib.all(), shared: [], ctx, text: query, projectId: project ? project.id : '', sharedLocal: {} });
    return list.map((c) => ({ source: '我的案例（本机）', id: c.id, rev: c.rev, title: c.title, symptom: c.symptom, steps: c.steps, failed: c.failed, cause: c.cause, verification: lib.LEVEL_NAME[(c.verification || {}).level], match: c.match }));
  }

  recordUsed(chatId, taskId, list) {
    let u = {};
    try { u = JSON.parse(fs.readFileSync(this.usedFile, 'utf8')); } catch { /* ignore */ }
    const k = chatId || '';
    u[k] = [...(u[k] || []), ...list.map((c) => ({ source: c.source, id: c.id, rev: c.rev, task: taskId, at: Date.now() }))].slice(-20);
    const keys = Object.keys(u);
    if (keys.length > 200) for (const x of keys.slice(0, keys.length - 200)) delete u[x];
    fs.writeFileSync(this.usedFile, JSON.stringify(u));
  }
  usedIn(chatId) { try { return JSON.parse(fs.readFileSync(this.usedFile, 'utf8'))[chatId || ''] || []; } catch { return []; } }

  /** "这条不准"：个人案例在本机降权 */
  async notAccurate({ id, reason, note }) {
    return this.lib.notAccurate(id, reason, note);
  }

  /** 任务结束：判定 → 提示保存 → 自动贡献 */
  afterTask({ chatId, project, taskId }) {
    const out = { suggest: null };
    // 上一个已解决片段之后的任务才参与判断，新问题不会被旧问题挡住
    const cut = (this.lib.prompts()['done:' + chatId] || {}).v || 0;
    const tasks = this.tasks.list({ chatId, limit: 8 }).reverse().filter((t) => (t.created_at || 0) > cut);
    const chat = this.store.getChat(chatId);
    const ep = lib.analyzeEpisode(tasks, (chat && chat.messages) || []);
    if (!ep) return out;
    if (ep.resolved) {
      const last = tasks[tasks.length - 1];
      this.lib.setPrompt('done:' + chatId, (last && last.created_at) || Date.now());
      const used = this.usedIn(chatId);
      try { this.lib.markRecalled(used.filter((x) => x.source === 'personal').map((x) => x.id), true); } catch { /* ignore */ }
    }
    if (!ep.resolved || !ep.worth) return out;
    const draft = lib.draftFromEpisode(ep, { project, chatId, taskId, zcraftVersion: this.version });
    const prompts = this.lib.prompts();
    if (!prompts[ep.key]) {
      this.lib.setPrompt(ep.key, 'prompted');
      out.suggest = { key: ep.key, draft, similar: this.lib.similar(draft), evidence: draft.verification };
    }
    return out;
  }
}

module.exports = { CaseHub, ideOf };
