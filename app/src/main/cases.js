'use strict';
/**
 * 故障案例库（总指令 7.7）
 * - 默认私有：保存在本机 %APPDATA%\ZCraft\cases.json
 * - 只有用户明确点"分享"并确认预览后，才把脱敏后的内容提交到服务器共享库，管理员审核通过后其他人才能检索
 * - AI 可以检索案例作为排查思路，但不能把相似案例直接当成当前故障的结论
 */
const fs = require('fs');
const crypto = require('crypto');

const DS_OK = ['confirmed', 'resolved_verified'];

class CaseStore {
  constructor(file) {
    this.file = file;
  }

  all() {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return []; }
  }

  save(list) {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(list, null, 1));
    fs.renameSync(this.file + '.tmp', this.file);
  }

  /** 从项目诊断记录生成案例：只有"已确认原因"或"已验证解决"的诊断才能保存 */
  fromDiagnostic(ctx, diagId) {
    const d = ctx.diagnostics.find((x) => x.id === diagId);
    if (!d) throw new Error('诊断记录不存在');
    if (!DS_OK.includes(d.status)) throw new Error('只有"已确认原因"或"已验证解决"的诊断才能保存为案例');
    const list = this.all();
    const ex = list.find((c) => c.diag_id === diagId && c.project_id === ctx.project.id);
    const hp = ctx.hardware_profile;
    const c = {
      id: ex ? ex.id : 'case_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex'),
      diag_id: diagId, project_id: ctx.project.id, project_name: ctx.project.name || '',
      chip: hp.mcu || '', env: [hp.board, hp.debugger].filter(Boolean).join(' / '),
      symptom: d.symptom || '', cause: d.conclusion || (d.hypotheses.slice(-1)[0] || {}).text || '', fix: d.fix || '',
      evidence: d.evidence.filter((e) => e.source !== 'simulated').map((e) => `[${e.type}] ${e.summary}`).join('\n'),
      verified: d.status === 'resolved_verified', scope: ex ? ex.scope : '',
      created_at: ex ? ex.created_at : Date.now(), updated_at: Date.now(), shared: ex ? ex.shared : null,
    };
    if (ex) Object.assign(ex, c); else list.push(c);
    this.save(list);
    return c;
  }

  update(id, patch) {
    const list = this.all();
    const c = list.find((x) => x.id === id);
    if (!c) throw new Error('案例不存在');
    for (const k of ['symptom', 'cause', 'fix', 'scope', 'env']) if (patch[k] !== undefined) c[k] = String(patch[k]).slice(0, 3000);
    c.updated_at = Date.now();
    this.save(list);
    return c;
  }

  remove(id) {
    this.save(this.all().filter((c) => c.id !== id));
  }

  search(q, chip) {
    const kws = String(q || '').toLowerCase().split(/[\s,，。；;]+/).filter(Boolean).slice(0, 6);
    return this.all().map((c) => {
      const txt = `${c.symptom} ${c.cause} ${c.fix} ${c.chip}`.toLowerCase();
      let score = kws.filter((k) => txt.includes(k)).length;
      if (chip && c.chip && c.chip.toLowerCase().includes(String(chip).toLowerCase())) score += 0.5;
      return { c, score };
    }).filter((x) => !kws.length || x.score >= 1).sort((a, b) => b.score - a.score || b.c.updated_at - a.c.updated_at).slice(0, 10).map((x) => x.c);
  }
}

/** 脱敏：去掉项目名、文件路径、账号、邮箱、手机号、IP */
function anonymize(c, extraNames = []) {
  const names = [c.project_name, ...extraNames].filter((n) => n && n.length >= 2);
  const clean = (s) => {
    let t = String(s || '');
    for (const n of names) t = t.split(n).join('［项目］');
    return t
      .replace(/[A-Za-z]:\\[^\s，。；;）)"'<>]+/g, '［路径］')
      .replace(/\/(?:home|Users|root|mnt|tmp)\/[^\s，。；;）)"'<>]+/g, '［路径］')
      .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '［邮箱］')
      .replace(/\b1[3-9]\d{9}\b/g, '［手机号］')
      .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '［IP］');
  };
  return { case_id: c.id, chip: c.chip, env: clean(c.env), symptom: clean(c.symptom), cause: clean(c.cause), fix: clean(c.fix), evidence: clean(c.evidence), scope: clean(c.scope), verified: !!c.verified };
}

module.exports = { CaseStore, anonymize, DS_OK };
