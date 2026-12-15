/* ================= 项目记忆（统一项目上下文的查看与管理） ================= */
'use strict';

Z.Memory = {
  modal: null,
  projectId: null,
  data: null,
  tab: 'requirements',

  TABS: [
    ['requirements', '开发要求'], ['proposals', '待确认'], ['hardware', '硬件档案'], ['decisions', '技术决策'],
    ['progress', '进度'], ['diagnostics', '诊断'], ['tests', '测试'], ['history', '变更记录'],
  ],
  SRC: { user: '用户填写', user_confirmed: '用户确认', source_inferred: '源码推断', device_measured: '设备实测', tool_result: '工具结果', simulated: '模拟', ai_proposed: 'AI 提议', ai_summary: 'AI 摘要', migrated: '旧版迁移', init: '初始化' },
  REQ: { draft: '草稿', confirmed: '已确认', archived: '已归档' },
  PG: { todo: '待开始', in_progress: '进行中', to_verify: '待验证', done: '已完成', blocked: '阻塞' },
  DG: { open: '故障现象', hypothesis: '假设', confirmed: '已确认原因', fix_unverified: '已修改待验证', resolved_verified: '已验证解决', wont_fix: '不处理' },
  TR: { pass: '通过', fail: '失败', error: '执行出错', not_run: '未执行', manual_pending: '待人工确认' },

  async open(projectId, tab) {
    this.projectId = projectId;
    if (tab) this.tab = tab;
    this.modal = Z.modal({
      title: '项目记忆', cls: 'wide', body: '<div data-mem></div>',
      foot: `<span class="small muted" data-rev></span><span class="grow"></span><button class="btn sm" data-exp="md">${Z.icon('download')}导出 Markdown</button><button class="btn sm" data-exp="json">导出 JSON</button>`,
      onClose: () => { this.modal = null; },
    });
    Z.$$('[data-exp]', this.modal.el).forEach((b) => {
      b.onclick = async () => { const f = await Z.try('context:export', projectId, b.dataset.exp); if (f) Z.toast('已导出到 ' + f); };
    });
    await this.reload();
  },

  async reload() {
    if (!this.modal) return;
    this.data = await Z.try('context:get', this.projectId);
    this.render();
  },

  /** 其它会话或 AI 写入后自动刷新 */
  onChanged(e) {
    if (this.modal && e.projectId === this.projectId) this.reload();
  },

  async op(name, args, okMsg) {
    try {
      this.data = await Z.call('context:op', this.projectId, name, args);
      if (okMsg) Z.toast(okMsg);
      this.render();
      return true;
    } catch (e) {
      Z.toast(e.message, e.code === 'conflict' ? 'warn' : 'bad', 5000);
      if (e.code === 'conflict') this.reload();
      return false;
    }
  },

  src(s) {
    const cls = { simulated: 'warn', ai_proposed: 'warn', ai_summary: '', device_measured: 'ok', tool_result: 'brand', user: '', user_confirmed: 'ok' }[s] || '';
    return `<span class="tag ${cls}">${Z.esc(this.SRC[s] || s)}</span>`;
  },

  render() {
    const c = this.data.ctx;
    const pending = c.proposals.filter((p) => p.status === 'pending').length;
    const host = Z.$('[data-mem]', this.modal.el);
    Z.$('.modal-head h2', this.modal.el).innerHTML = `项目记忆 · ${Z.esc(c.project.name)}`;
    Z.$('[data-rev]', this.modal.el).textContent = `上下文版本 r${c.context_revision.rev} · 更新于 ${Z.fmtTime(c.context_revision.updated_at)} · 本项目所有对话、工具和 AI 共用这一份记忆`;
    host.innerHTML = `<div class="seg" style="margin-bottom:14px;flex-wrap:wrap">${this.TABS.map(([k, n]) => `<button data-t="${k}" class="${k === this.tab ? 'on' : ''}">${n}${k === 'proposals' && pending ? ` <span class="tag warn" style="padding:0 6px">${pending}</span>` : ''}</button>`).join('')}</div><div data-body></div>`;
    Z.$$('[data-t]', host).forEach((b) => { b.onclick = () => { this.tab = b.dataset.t; this.render(); }; });
    const body = Z.$('[data-body]', host);
    this['r_' + this.tab](body, c);
  },

  /* ---------------- 开发要求 ---------------- */
  r_requirements(body, c) {
    const list = c.requirements.slice().sort((a, b) => ({ confirmed: 0, draft: 1, archived: 2 }[a.status] - { confirmed: 0, draft: 1, archived: 2 }[b.status]));
    body.innerHTML = `<div class="row" style="margin-bottom:10px"><div class="grow small muted">已确认的要求会在本项目的每次对话中自动提供给 AI；草稿和归档的不会。修改会生成新版本，旧版本保留可查。</div>
      <button class="btn sm primary" data-add>${Z.icon('plus')}新增要求</button></div><div data-list></div>`;
    const box = Z.$('[data-list]', body);
    if (!list.length) box.innerHTML = '<div class="empty">还没有开发要求。可以手动新增，或在对话中让 AI 整理后提交给你确认。</div>';
    for (const r of list) {
      const el = Z.html(`<div class="hw-sec" style="margin-bottom:10px">
        <div class="row"><b class="grow">${Z.esc(r.title)}</b><span class="tag ${r.status === 'confirmed' ? 'ok' : r.status === 'draft' ? 'warn' : ''}">${this.REQ[r.status]}</span><span class="tag">v${r.version}</span>${r.priority === 'high' ? '<span class="tag bad">高优先级</span>' : ''}${this.src(r.source)}</div>
        <div style="white-space:pre-wrap;margin:6px 0">${Z.esc(r.content)}</div>
        ${r.acceptance.length ? `<div class="small"><b>验收条件</b>${r.acceptance.map((a) => `<div>· ${Z.esc(a)}</div>`).join('')}</div>` : ''}
        <div class="row" style="margin-top:8px">
          <button class="btn sm" data-e>${Z.icon('edit')}编辑</button>
          ${r.status === 'draft' ? '<button class="btn sm primary" data-c>确认</button>' : ''}
          ${r.status !== 'archived' ? '<button class="btn sm" data-a>归档</button>' : '<button class="btn sm" data-r>恢复</button>'}
          ${r.history.length ? `<button class="btn sm ghost" data-h>历史版本（${r.history.length}）</button>` : ''}
          <span class="grow"></span><span class="small muted">更新于 ${Z.fmtTime(r.updated_at)}</span></div></div>`);
      Z.$('[data-e]', el).onclick = () => this.editReq(r);
      const st = (status, msg) => this.op('editRequirement', { id: r.id, patch: { status }, baseVersion: r.version }, msg);
      if (Z.$('[data-c]', el)) Z.$('[data-c]', el).onclick = () => st('confirmed', '已确认');
      if (Z.$('[data-a]', el)) Z.$('[data-a]', el).onclick = () => st('archived', '已归档');
      if (Z.$('[data-r]', el)) Z.$('[data-r]', el).onclick = () => st('confirmed', '已恢复');
      if (Z.$('[data-h]', el)) Z.$('[data-h]', el).onclick = () => Z.modal({ title: '历史版本：' + r.title, body: r.history.slice().reverse().map((h) => `<div class="hw-sec" style="margin-bottom:8px"><div class="row"><span class="tag">v${h.version}</span><span class="tag">${this.REQ[h.status] || h.status}</span>${this.src(h.source)}<span class="small muted">${Z.fmtTime(h.updated_at)}</span></div><div style="white-space:pre-wrap;margin-top:6px">${Z.esc(h.content)}</div>${(h.acceptance || []).map((a) => `<div class="small">· ${Z.esc(a)}</div>`).join('')}</div>`).join(''), foot: null });
      box.appendChild(el);
    }
    Z.$('[data-add]', body).onclick = () => this.editReq(null);
  },

  editReq(r) {
    const m = Z.modal({
      title: r ? `编辑要求（当前 v${r.version}）` : '新增开发要求', cls: '',
      body: `<div class="col">
        <label class="field">标题<input class="input" data-k="title" placeholder="例如：温度采样频率"></label>
        <label class="field">内容<textarea class="input" rows="3" data-k="content" placeholder="例如：每 10ms 采样一次 DHT22，串口输出平均值"></textarea></label>
        <label class="field">验收条件（每行一条）<textarea class="input" rows="3" data-k="acceptance" placeholder="例如：串口每秒输出 100 条数据，数值在 0–50 之间"></textarea></label>
        <div class="row"><label class="field grow">优先级<select class="input" data-k="priority"><option value="normal">普通</option><option value="high">高</option><option value="low">低</option></select></label>
        ${r ? '' : '<label class="field grow">状态<select class="input" data-k="status"><option value="confirmed">直接确认</option><option value="draft">先存为草稿</option></select></label>'}</div></div>`,
      foot: '<button class="btn primary" data-ok>保存</button>',
    });
    const f = (k) => Z.$(`[data-k=${k}]`, m.el);
    if (r) { f('title').value = r.title; f('content').value = r.content; f('acceptance').value = r.acceptance.join('\n'); f('priority').value = r.priority; }
    Z.$('[data-ok]', m.el).onclick = async () => {
      const v = { title: f('title').value.trim(), content: f('content').value.trim(), acceptance: f('acceptance').value, priority: f('priority').value };
      if (!v.title) return Z.toast('请填写标题', 'warn');
      const ok = r
        ? await this.op('editRequirement', { id: r.id, patch: v, baseVersion: r.version }, `已保存为 v${r.version + 1}`)
        : await this.op('addRequirement', { ...v, status: f('status').value }, '已新增');
      if (ok) m.close();
    };
  },

  /* ---------------- 待确认（AI 提议） ---------------- */
  r_proposals(body, c) {
    const list = c.proposals.filter((p) => p.status === 'pending');
    const KIND = { requirement: '需求', decision: '技术决策', hardware: '硬件 / 接线', progress: '进度项', test: '测试用例', diagnostic: '诊断记录' };
    body.innerHTML = `<div class="small muted" style="margin-bottom:10px">AI 在对话中发现的新信息会先放在这里，<b>你确认后</b>才会成为正式项目记忆，并在之后的所有对话中生效。</div><div data-list></div>`;
    const box = Z.$('[data-list]', body);
    if (!list.length) box.innerHTML = '<div class="empty">没有待确认的提议</div>';
    for (const p of list) {
      const el = Z.html(`<div class="hw-sec" style="margin-bottom:10px">
        <div class="row"><span class="tag brand">${KIND[p.kind]}</span><b class="grow">${Z.esc(p.title)}</b><span class="small muted">${Z.fmtTime(p.created_at)}</span></div>
        ${p.content ? `<div style="white-space:pre-wrap;margin:6px 0">${Z.esc(p.content)}</div>` : ''}
        ${(p.acceptance || []).map((a) => `<div class="small">· 验收：${Z.esc(a)}</div>`).join('')}
        ${p.payload ? `<pre class="mono small" style="white-space:pre-wrap;margin:6px 0">${Z.esc(JSON.stringify(p.payload, null, 2))}</pre>` : ''}
        ${p.reason ? `<div class="small muted">理由：${Z.esc(p.reason)}</div>` : ''}
        <div class="row" style="margin-top:8px"><button class="btn sm primary" data-y>${Z.icon('check')}确认</button><button class="btn sm danger" data-n>不采纳</button></div></div>`);
      Z.$('[data-y]', el).onclick = () => this.op('acceptProposal', { id: p.id }, '已加入项目记忆');
      Z.$('[data-n]', el).onclick = () => this.op('rejectProposal', { id: p.id }, '已忽略');
      box.appendChild(el);
    }
    const done = c.proposals.filter((p) => p.status !== 'pending').slice(-10).reverse();
    if (done.length) box.appendChild(Z.html(`<details style="margin-top:10px"><summary class="small muted" style="cursor:pointer">最近处理过的 ${done.length} 条</summary>${done.map((p) => `<div class="small" style="padding:4px 0">${p.status === 'accepted' ? '✅' : '✖'} ${Z.esc(p.title)}</div>`).join('')}</details>`));
  },

  /* ---------------- 硬件档案 ---------------- */
  r_hardware(body, c) {
    const hp = c.hardware_profile;
    const ep = c.engineering_profile;
    const eng = this.data.engineering;
    body.innerHTML = `<div class="grid-2col" style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      <div class="hw-sec"><h4>${Z.icon('cpu')}硬件</h4><div class="kv"><span>主控</span><span>${Z.esc(hp.mcu || '未填写')}</span><span>开发板</span><span>${Z.esc(hp.board || '—')}</span><span>调试器</span><span>${Z.esc(hp.debugger || '—')}</span><span>来源</span><span>${this.src(hp.source)}</span></div></div>
      <div class="hw-sec"><h4>${Z.icon('hammer')}工程状态（真实事件记录）</h4><div class="kv">
        <span>开发环境</span><span>${Z.esc(ep.ide || '—')}</span>
        <span>最近编译</span><span>${eng.build ? `${eng.build.ok ? '<span class="tag ok">成功</span>' : '<span class="tag bad">失败</span>'} ${Z.fmtTime(eng.build.at)} ${eng.build.stale ? '<span class="tag warn">源码已变，结果过期</span>' : ''}` : '还没有通过 ZCraft 编译'}</span>
        <span>最近烧录</span><span>${eng.flash ? `${eng.flash.ok ? '<span class="tag ok">成功</span>' : '<span class="tag bad">失败</span>'} ${Z.fmtTime(eng.flash.at)} ${eng.flash.stale ? '<span class="tag warn">芯片里不是最新代码</span>' : ''}` : '没有记录（用 Keil 手动烧录的不会记录）'}</span>
        <span>源码文件</span><span>${eng.source_files} 个</span></div></div></div>
      <div class="hw-sec" style="margin-top:12px"><h4>${Z.icon('link')}接线表（${hp.wiring.length} 条）<span class="grow"></span><button class="btn sm" data-plan>${Z.icon('cpu')}引脚规划</button><button class="btn sm" data-edit>${Z.icon('edit')}编辑硬件档案</button></h4>
      ${hp.wiring.length ? `<table class="list-table"><thead><tr><th>主控引脚</th><th>外设</th><th>外设引脚</th><th>说明</th><th>来源</th></tr></thead><tbody>${hp.wiring.map((w) => `<tr><td class="mono">${Z.esc(w.mcu_pin)}</td><td>${Z.esc(w.device)}</td><td>${Z.esc(w.device_pin)}</td><td>${Z.esc(w.note)}</td><td>${this.src(w.source)}</td></tr>`).join('')}</tbody></table>` : '<div class="small muted">还没有接线</div>'}
      ${hp.wiring_notes ? `<div class="small" style="margin-top:6px">补充说明：${Z.esc(hp.wiring_notes)}</div>` : ''}</div>`;
    Z.$('[data-plan]', body).onclick = () => { this.modal.close(); Z.PinPlan.open(); };
    Z.$('[data-edit]', body).onclick = () => {
      const p = Z.App.projects.find((x) => x.id === this.projectId);
      this.modal.close();
      Z.Project.open(p);
    };
  },

  /* ---------------- 决策 ---------------- */
  r_decisions(body, c) {
    body.innerHTML = `<div class="row" style="margin-bottom:10px"><div class="grow small muted">记录已经确定的技术方案（例如"使用软件 I2C"、"串口改用 USART2"），之后的对话都会遵守。</div><button class="btn sm primary" data-add>${Z.icon('plus')}记录决策</button></div><div data-list></div>`;
    const box = Z.$('[data-list]', body);
    if (!c.decisions.length) box.innerHTML = '<div class="empty">还没有技术决策</div>';
    for (const d of c.decisions.slice().reverse()) {
      const el = Z.html(`<div class="hw-sec" style="margin-bottom:8px;${d.status === 'superseded' ? 'opacity:.6' : ''}"><div class="row"><b class="grow">${Z.esc(d.title)}</b>${d.status === 'superseded' ? '<span class="tag">已被替代</span>' : '<span class="tag ok">生效中</span>'}${this.src(d.source)}<span class="small muted">${Z.fmtTime(d.created_at)}</span></div>
        ${d.content ? `<div style="margin-top:4px;white-space:pre-wrap">${Z.esc(d.content)}</div>` : ''}${d.reason ? `<div class="small muted">理由：${Z.esc(d.reason)}</div>` : ''}
        <div class="row" style="margin-top:6px">${d.status === 'active' ? '<button class="btn sm" data-s>用新决策替代</button>' : ''}<button class="btn sm ghost danger" data-del>删除</button></div></div>`);
      if (Z.$('[data-s]', el)) Z.$('[data-s]', el).onclick = () => this.editDecision(d.id);
      Z.$('[data-del]', el).onclick = async () => { if (await Z.confirm('删除决策', '确定删除这条决策？', { ok: '删除', danger: true })) this.op('removeItem', { section: 'decisions', id: d.id }); };
      box.appendChild(el);
    }
    Z.$('[data-add]', body).onclick = () => this.editDecision(null);
  },

  editDecision(supersedes) {
    const m = Z.modal({
      title: supersedes ? '用新决策替代' : '记录技术决策', cls: 'narrow',
      body: '<div class="col"><input class="input" data-k="title" placeholder="决策，例如：OLED 改用硬件 I2C1"><textarea class="input" rows="3" data-k="content" placeholder="具体内容"></textarea><input class="input" data-k="reason" placeholder="理由（选填）"></div>',
      foot: '<button class="btn primary" data-ok>保存</button>',
    });
    Z.$('[data-ok]', m.el).onclick = async () => {
      const v = { title: Z.$('[data-k=title]', m.el).value.trim(), content: Z.$('[data-k=content]', m.el).value.trim(), reason: Z.$('[data-k=reason]', m.el).value.trim(), supersedes };
      if (!v.title) return Z.toast('请填写决策', 'warn');
      if (await this.op('addDecision', v, '已记录')) m.close();
    };
  },

  /* ---------------- 进度 ---------------- */
  r_progress(body, c) {
    body.innerHTML = `<div class="row" style="margin-bottom:10px"><div class="grow small muted">"待验证"表示代码已写但还没有真实验证。编译通过不等于功能完成。</div><button class="btn sm primary" data-add>${Z.icon('plus')}新增进度项</button></div><div data-list></div>
      ${c.progress.summary_md ? `<div class="hw-sec" style="margin-top:12px"><h4>${Z.icon('sparkles')}进度摘要 ${this.src(c.progress.summary_source)} <span class="small muted">${c.progress.summary_at ? Z.fmtTime(c.progress.summary_at) : ''}</span></h4><div class="md small">${Z.md(c.progress.summary_md)}</div></div>` : ''}`;
    const box = Z.$('[data-list]', body);
    if (!c.progress.items.length) box.innerHTML = '<div class="empty">还没有进度项</div>';
    for (const p of c.progress.items) {
      const el = Z.html(`<div class="row hw-sec" style="margin-bottom:6px;padding:8px 12px"><b class="grow">${Z.esc(p.title)}</b><span class="small muted ellipsis" style="max-width:280px" title="${Z.esc(p.note)}">${Z.esc(p.note || '')}</span>${this.src(p.source)}
        <select class="input sm" style="width:110px">${Object.entries(this.PG).map(([k, n]) => `<option value="${k}" ${p.status === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <button class="btn ghost sm icon" data-del>${Z.icon('trash')}</button></div>`);
      Z.$('select', el).onchange = (e) => this.op('upsertProgress', { id: p.id, status: e.target.value });
      Z.$('[data-del]', el).onclick = () => this.op('removeItem', { section: 'progress', id: p.id });
      box.appendChild(el);
    }
    Z.$('[data-add]', body).onclick = async () => {
      const t = await Z.prompt('新增进度项', '', '例如：OLED 显示温度');
      if (t) this.op('upsertProgress', { title: t, status: 'todo' });
    };
  },

  /* ---------------- 诊断 ---------------- */
  r_diagnostics(body, c) {
    body.innerHTML = `<div class="small muted" style="margin-bottom:10px">诊断状态严格区分：故障现象 → 假设 → 已确认原因（需要真实证据）→ 已修改待验证 → 已验证解决（需要真实测试通过或你亲自确认）。模拟数据会单独标出。</div><div data-list></div>`;
    const box = Z.$('[data-list]', body);
    if (!c.diagnostics.length) box.innerHTML = '<div class="empty">还没有诊断记录</div>';
    for (const d of c.diagnostics.slice().reverse()) {
      const el = Z.html(`<div class="hw-sec" style="margin-bottom:10px">
        <div class="row"><b class="grow">${Z.esc(d.symptom)}</b><span class="tag ${d.status === 'resolved_verified' ? 'ok' : d.status === 'confirmed' ? 'bad' : 'warn'}">${this.DG[d.status]}</span><span class="small muted">${Z.fmtTime(d.updated_at)}</span></div>
        ${d.hypotheses.map((h) => { const st = { open: '待判断', supported: '有证据支持', ruled_out: '已排除', confirmed: '已确认', superseded: '已被取代' }[h.status || 'open']; const last = (h.revisions || []).slice(-1)[0];
          return `<div class="small hyp hyp-${h.status || 'open'}">💭 假设：<span class="hyp-text">${Z.esc(h.text)}</span> <span class="tag ${h.status === 'ruled_out' || h.status === 'superseded' ? '' : h.status === 'confirmed' ? 'bad' : 'warn'}">${st}</span>${last ? `<div class="muted" style="margin-left:18px">${Z.fmtTime(last.at)} ${Z.esc(last.reason)}${last.evidence_ids && last.evidence_ids.length ? `（依据 ${last.evidence_ids.length} 条证据）` : ''}</div>` : ''}</div>`; }).join('')}
        ${(d.history || []).filter((x) => x.kind === 'correction').length ? `<details class="small" style="margin-top:4px"><summary>修正历史（${(d.history || []).filter((x) => x.kind === 'correction').length} 次）</summary>${(d.history || []).filter((x) => x.kind === 'correction').map((x) => `<div>v${x.rev} ${Z.fmtTime(x.at)}：${Z.esc(x.reason)}${x.before && x.before.conclusion !== undefined ? `<div class="muted">原结论：${Z.esc(x.before.conclusion || '（无）')}</div>` : ''}${x.before && x.before.status ? `<div class="muted">原状态：${Z.esc(this.DG[x.before.status] || x.before.status)}</div>` : ''}</div>`).join('')}</details>` : ''}
        ${d.evidence.map((e) => `<div class="small">📎 [${Z.esc(e.type)}] ${this.src(e.source)} ${Z.esc(e.summary)}</div>`).join('')}
        ${d.conclusion ? `<div class="small"><b>结论：</b>${Z.esc(d.conclusion)}</div>` : ''}${d.fix ? `<div class="small"><b>修复：</b>${Z.esc(d.fix)}</div>` : ''}
        <div class="row" style="margin-top:8px"><span class="small muted">修改状态：</span><select class="input sm" style="width:140px">${Object.entries(this.DG).map(([k, n]) => `<option value="${k}" ${d.status === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <button class="btn sm" data-obs>添加我的观察</button>${['confirmed', 'resolved_verified'].includes(d.status) ? '<button class="btn sm" data-case>保存为案例</button>' : ''}<span class="grow"></span><button class="btn ghost sm danger" data-del>删除</button></div></div>`);
      const cb = Z.$('[data-case]', el);
      if (cb) cb.onclick = async () => { const r = await Z.try('cases:fromDiag', this.projectId, d.id); if (r) { const similar = await Z.call('cases:similar', r); Z.Cases.editor(r, { mode: 'new', key: 'diag:' + d.id, similar }); } };
      Z.$('select', el).onchange = async (e) => {
        const goingBack = ['confirmed', 'fix_unverified', 'resolved_verified'].includes(d.status) && Object.keys(this.DG).indexOf(e.target.value) < Object.keys(this.DG).indexOf(d.status);
        let reason;
        if (goingBack) { reason = await Z.prompt('把状态往回改需要写明原因（会保留在修正历史里）', ''); if (!reason) { this.render(); return; } }
        const ok = await this.op('recordDiagnostic', { id: d.id, status: e.target.value, correction_reason: reason }, '已更新');
        if (!ok) this.render();
      };
      Z.$('[data-obs]', el).onclick = async () => {
        const t = await Z.prompt('添加观察（真实看到的现象）', '', '例如：OLED 背光亮但没有字');
        if (t) this.op('recordDiagnostic', { id: d.id, evidence: [{ type: 'user_observation', summary: t }] }, '已添加');
      };
      Z.$('[data-del]', el).onclick = async () => { if (await Z.confirm('删除诊断', '确定删除这条诊断记录？', { ok: '删除', danger: true })) this.op('removeItem', { section: 'diagnostics', id: d.id }); };
      box.appendChild(el);
    }
  },

  /* ---------------- 测试 ---------------- */
  r_tests(body, c) {
    body.innerHTML = `<div class="row" style="margin-bottom:10px"><div class="grow small muted">测试用例保存在项目里，AI 可以用串口自动执行（serial_test）。"工具执行成功"不等于"测试通过"。</div><button class="btn sm primary" data-add>${Z.icon('plus')}新增测试用例</button></div><div data-list></div>
      <h4 style="margin:16px 0 6px;font-size:13px">最近执行记录</h4><div data-runs></div>`;
    const box = Z.$('[data-list]', body);
    if (!c.tests.cases.length) box.innerHTML = '<div class="empty">还没有测试用例</div>';
    for (const t of c.tests.cases) {
      const el = Z.html(`<div class="row hw-sec" style="margin-bottom:6px;padding:8px 12px"><div class="grow"><b>${Z.esc(t.title)}</b><div class="small muted mono">${t.send ? '发送 ' + Z.esc(t.send) + ' · ' : ''}${t.expect ? '期望 ' + Z.esc(t.expect) : t.manual ? '人工确认' : ''}</div></div>
        <span class="tag ${t.last_result === 'pass' ? 'ok' : t.last_result === 'fail' ? 'bad' : ''}">${this.TR[t.last_result]}</span>${t.needs_retest ? '<span class="tag warn">需求变化，需重测</span>' : ''}
        <button class="btn sm" data-m>记录人工结果</button><button class="btn ghost sm icon" data-del>${Z.icon('trash')}</button></div>`);
      Z.$('[data-m]', el).onclick = () => Z.menu(Z.$('[data-m]', el), [
        { label: '人工确认：通过', icon: 'check', run: () => this.op('recordTestRun', { case_id: t.id, title: t.title, result: 'pass', environment: 'real_hardware', detail: '用户人工确认' }, '已记录') },
        { label: '人工确认：失败', icon: 'x', run: () => this.op('recordTestRun', { case_id: t.id, title: t.title, result: 'fail', environment: 'real_hardware', detail: '用户人工确认' }, '已记录') },
      ]);
      Z.$('[data-del]', el).onclick = () => this.op('removeItem', { section: 'tests', id: t.id });
      box.appendChild(el);
    }
    const runs = c.tests.runs.slice(-15).reverse();
    Z.$('[data-runs]', body).innerHTML = runs.length ? `<table class="list-table"><thead><tr><th>时间</th><th>测试</th><th>结果</th><th>环境</th><th>来源</th></tr></thead><tbody>${runs.map((r) => `<tr><td>${Z.fmtTime(r.at)}</td><td>${Z.esc(r.title)}</td><td>${this.TR[r.result]}</td><td>${{ real_hardware: '真实硬件', simulated: '模拟', unknown: '未知' }[r.environment] || r.environment}</td><td>${this.src(r.source)}</td></tr>`).join('')}</tbody></table>` : '<div class="small muted">暂无执行记录</div>';
    Z.$('[data-add]', body).onclick = () => {
      const reqs = c.requirements.filter((r) => r.status === 'confirmed');
      const m = Z.modal({
        title: '新增测试用例', cls: 'narrow',
        body: `<div class="col"><input class="input" data-k="title" placeholder="名称，例如：开机打印版本号">
          <input class="input mono" data-k="send" placeholder="发送指令（选填），例如 VER?">
          <input class="input mono" data-k="expect" placeholder="期望回复（支持正则），例如 v\\d+\\.\\d+">
          <label class="check"><input type="checkbox" data-k="manual">需要人工确认（例如看 OLED 显示）</label>
          ${reqs.length ? `<label class="field">关联需求<select class="input" data-k="req"><option value="">不关联</option>${reqs.map((r) => `<option value="${r.id}">${Z.esc(r.title)}</option>`).join('')}</select></label>` : ''}</div>`,
        foot: '<button class="btn primary" data-ok>保存</button>',
      });
      Z.$('[data-ok]', m.el).onclick = async () => {
        const q = (k) => Z.$(`[data-k=${k}]`, m.el);
        const v = { title: q('title').value.trim(), send: q('send').value, expect: q('expect').value, manual: q('manual').checked, requirement_ids: q('req') && q('req').value ? [q('req').value] : [] };
        if (!v.title) return Z.toast('请填写名称', 'warn');
        if (await this.op('addTestCase', v, '已新增')) m.close();
      };
    };
  },

  /* ---------------- 变更记录 ---------------- */
  r_history(body, c) {
    const L = c.changelog.slice().reverse();
    body.innerHTML = `<table class="list-table"><thead><tr><th>版本</th><th>时间</th><th>来源</th><th>内容</th></tr></thead><tbody>${L.map((x) => `<tr><td class="mono">r${x.rev}</td><td>${Z.fmtTime(x.at)}</td><td>${this.src(x.source)}</td><td>${Z.esc(x.reason)}</td></tr>`).join('')}</tbody></table>`;
  },
};
