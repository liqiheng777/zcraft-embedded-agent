/* 任务状态、从断点继续、工程检查点恢复（总指令 4.4 / 4.5） */
Z.Tasks = {
  STATUS: {
    running: ['进行中', 'brand'], waiting_user: ['等待你操作', 'warn'], done: ['已完成', 'ok'], failed: ['失败', 'bad'],
    cancelled: ['已停止', ''], interrupted: ['已中断', 'bad'],
  },
  STEP: { ok: ['成功', 'ok'], error: ['失败', 'bad'], denied: ['已拒绝', 'warn'], running: ['执行中', 'brand'], unknown: ['结果未知', 'warn'], cancelled: ['已取消', ''] },
  SIDE: { hardware: '操作硬件', command: '执行命令', file: '修改文件' },

  counts(t) {
    const steps = t.steps.filter((s) => s.tool !== 'TodoWrite');
    return { total: steps.length, ok: steps.filter((s) => s.status === 'ok').length, bad: steps.filter((s) => s.status === 'error' || s.status === 'denied').length };
  },

  chipHtml(t) {
    const [name, cls] = this.STATUS[t.status] || [t.status, ''];
    const c = this.counts(t);
    const ver = t.verification === 'needs_recheck' ? '<span class="tag warn">待复检</span>' : t.verification === 'tested' ? '<span class="tag ok">串口测试通过</span>' : '';
    return `<button class="task-chip" data-open-task="${Z.esc(t.id)}">${Z.icon('list')}<span>任务</span><span class="tag ${cls}">${name}</span>
      <span class="muted">${c.total ? `${c.ok}/${c.total} 步成功${c.bad ? ` · ${c.bad} 步失败或被拒绝` : ''}` : '没有执行工具'}</span>${ver}<span class="grow"></span>${Z.icon('right')}</button>`;
  },

  canResume(t) {
    return ['failed', 'cancelled', 'interrupted'].includes(t.status) || (t.status === 'waiting_user' && t.waiting && t.waiting.manual);
  },

  /** 对话末尾的操作条：任务中断 / 失败 / 等待人工 */
  barEl(t, chat) {
    const w = t.waiting || {};
    let msg;
    if (t.status === 'waiting_user' && w.manual) msg = `${Z.icon('wrench')}<div class="grow"><b>等待你操作：</b>${Z.esc(w.action)}${w.expected ? `<div class="small muted">完成后告诉 AI：${Z.esc(w.expected)}</div>` : ''}</div>`;
    else {
      const c = this.counts(t);
      msg = `${Z.icon('alert')}<div class="grow"><b>上一个任务${this.STATUS[t.status][0]}</b>${t.error ? `：${Z.esc(t.error)}` : ''}<div class="small muted">已记录 ${c.total} 个真实执行步骤，其中 ${c.ok} 步成功。继续时 AI 会看到这些记录，烧录等操作不会自动重复。</div></div>`;
    }
    const el = Z.html(`<div class="task-bar">${msg}
      <button class="btn sm" data-d>查看步骤</button>
      ${t.status === 'waiting_user' ? `<button class="btn primary sm" data-done>${Z.icon('check')}我已完成，填写结果</button>` : `<button class="btn primary sm" data-r>${Z.icon('play')}从断点继续</button>`}</div>`);
    Z.$('[data-d]', el).onclick = () => this.open(t);
    const r = Z.$('[data-r]', el);
    if (r) r.onclick = () => Z.Chat.send('继续上次没完成的任务', { resumeTaskId: t.id });
    const d = Z.$('[data-done]', el);
    if (d) d.onclick = () => {
      const ta = Z.$('[data-input]', Z.Chat.el);
      ta.value = `我已经完成了「${w.action}」。结果：`;
      ta.focus();
      Z.Chat.setInput(ta, ta.value);
    };
    return el;
  },

  open(t) {
    const steps = t.steps.filter((s) => s.tool !== 'TodoWrite');
    const fmt = (ms) => (ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' 秒');
    const stepHtml = steps.map((s) => {
      const [n, cls] = this.STEP[s.status] || [s.status, ''];
      return `<details class="task-step"><summary><span class="n">${s.n}</span><span class="grow">${Z.esc(s.label)} <span class="mono small muted">${Z.esc(s.tool.replace(/^mcp__zcraft__/, ''))}</span></span>
        ${s.side_effect ? `<span class="tag">${this.SIDE[s.side_effect]}</span>` : ''}<span class="tag ${cls}">${n}</span>${s.ended_at ? `<span class="small muted">${fmt(s.ended_at - s.started_at)}</span>` : ''}</summary>
        <div class="small muted" style="margin:6px 0 2px">参数</div><pre>${Z.esc(JSON.stringify(s.input || {}, null, 2))}</pre>
        ${s.result ? `<div class="small muted" style="margin:6px 0 2px">结果</div><pre>${Z.esc(s.result)}</pre>` : ''}</details>`;
    }).join('') || '<div class="empty small">这个任务没有调用任何工具。</div>';
    const plan = t.plan ? `<h4 class="sec-h">AI 计划 <span class="small muted">（AI 自己写的计划，不能作为完成证明）</span></h4>${t.plan.items.map((x) => `<div class="small">${x.status === 'completed' ? '☑' : '☐'} ${Z.esc(x.content)}</div>`).join('')}` : '';
    const ch = t.changes ? `<div class="small">文件改动：修改 ${t.changes.modified.length} · 新建 ${t.changes.created.length} · 删除 ${t.changes.deleted.length}</div>` : '';
    const [sn, scls] = this.STATUS[t.status] || [t.status, ''];
    const m = Z.modal({
      title: '任务详情',
      cls: 'wide',
      body: `<div class="row" style="margin-bottom:6px"><span class="tag ${scls}">${sn}</span>
          ${t.verification === 'needs_recheck' ? '<span class="tag warn">待复检：改了代码或烧录了，但还没有通过的真实测试</span>' : t.verification === 'tested' ? '<span class="tag ok">有通过的串口测试</span>' : ''}
          <span class="grow"></span><span class="small muted">${Z.fmtTime(t.created_at)}${t.context_rev ? ` · 项目上下文 r${t.context_rev}` : ''}</span></div>
        <div style="margin-bottom:10px"><b>${Z.esc(t.title)}</b></div>
        ${t.error ? `<div class="msg-error" style="margin-bottom:10px">${Z.esc(t.error)}</div>` : ''}
        ${t.waiting && t.waiting.manual ? `<div class="issue warning">${Z.icon('wrench')}<span>等待你操作：${Z.esc(t.waiting.action)}</span></div>` : ''}
        ${ch}
        <h4 class="sec-h">实际执行步骤 <span class="small muted">（由 ZCraft 根据真实工具调用记录）</span></h4>${stepHtml}${plan}`,
      foot: `<button class="btn" data-c>关闭</button>${this.canResume(t) && Z.Chat.chat && Z.Chat.chat.id === t.chat_id && !Z.Chat.live[t.chat_id] ? `<button class="btn primary" data-r>${Z.icon('play')}从断点继续</button>` : ''}`,
    });
    Z.$('[data-c]', m.el).onclick = () => m.close();
    const r = Z.$('[data-r]', m.el);
    if (r) r.onclick = () => { m.close(); Z.Chat.send('继续上次没完成的任务', { resumeTaskId: t.id }); };
  },

  /* ---------------- 工程检查点恢复 ---------------- */
  CHANGE: { created: ['新建', 'plus'], modified: ['修改', 'edit'], deleted: ['删除', 'trash'] },
  STATE: { ok: ['可以恢复', 'ok'], conflict: ['之后又被改过', 'warn'], already: ['已经是原样', ''] },

  async restore(chatId, m, onDone) {
    const p = await Z.try('checkpoint:plan', chatId, m.turnId);
    if (!p) return;
    const rows = p.plan.map((f, i) => {
      const [cn, ci] = this.CHANGE[f.change];
      const [sn, scls] = this.STATE[f.state];
      return `<label class="rs-row"><input type="checkbox" data-i="${i}" ${f.state === 'ok' ? 'checked' : ''} ${f.state === 'already' ? 'disabled' : ''}>
        ${Z.icon(ci)}<span class="small muted" style="width:32px">${cn}</span><span class="grow mono small ellipsis">${Z.esc(f.rel)}</span>
        <span class="tag ${scls}">${sn}</span><button class="btn ghost sm" data-v="${i}">差异</button></label>`;
    }).join('');
    const conflicts = p.plan.filter((f) => f.state === 'conflict').length;
    const mm = Z.modal({
      title: '撤销本轮修改',
      cls: 'wide',
      body: `<div class="small muted" style="margin-bottom:10px">勾选要恢复到"本轮开始前"的文件。恢复前 ZCraft 会先给当前工程拍一个检查点，所以这次恢复本身也可以撤回。</div>
        ${conflicts ? `<div class="issue warning">${Z.icon('alert')}<span>有 ${conflicts} 个文件在这一轮之后又被修改过（可能是你自己改的，或其他对话改的）。默认不勾选，勾选后会覆盖那些后来的修改。</span></div>` : ''}
        ${p.concurrent ? `<div class="issue warning">${Z.icon('alert')}<span>这一轮进行时，同一项目的另一个对话也在运行，下面的改动可能包含那个对话的修改。</span></div>` : ''}
        ${p.partial ? `<div class="issue warning">${Z.icon('alert')}<span>项目过大，检查点只覆盖了部分文件。</span></div>` : ''}
        <div class="rs-list">${rows}</div>
        <div class="small muted" style="margin-top:10px">${Z.esc(p.note)}</div>`,
      foot: `<button class="btn" data-c>取消</button><button class="btn primary" data-ok>${Z.icon('undo')}恢复选中的文件</button>`,
    });
    Z.$$('[data-v]', mm.el).forEach((b) => {
      b.onclick = async (e) => {
        e.preventDefault();
        const f = p.plan[+b.dataset.v];
        const d = await Z.try('checkpoint:diff', chatId, m.turnId, f.rel);
        if (!d) return;
        Z.modal({
          title: `${f.rel}：本轮开始前 → 现在`, cls: 'wide', foot: null,
          body: d.binary ? '<div class="empty small">二进制文件，无法显示文字差异。</div>' : Z.diffHtml(d.before, d.after, 4),
        });
      };
    });
    Z.$('[data-c]', mm.el).onclick = () => mm.close();
    Z.$('[data-ok]', mm.el).onclick = async () => {
      const pick = Z.$$('input[data-i]:checked', mm.el).map((x) => p.plan[+x.dataset.i]);
      if (!pick.length) return Z.toast('没有选择文件', 'warn');
      const force = pick.filter((f) => f.state === 'conflict').map((f) => f.rel);
      if (force.length && !await Z.confirm('覆盖后来的修改', `下面 ${force.length} 个文件在这一轮之后又被改过，恢复会覆盖那些修改（已自动备份，可以再撤回）：${force.join('、')}`, { ok: '仍然恢复', danger: true })) return;
      const r = await Z.try('checkpoint:restore', chatId, m.turnId, pick.map((f) => f.rel), force);
      if (!r) return;
      mm.close();
      const st = r.stale && (r.stale.runs || r.stale.evidence) ? `；${r.stale.runs} 条测试结果、${r.stale.evidence} 条诊断证据已标记为过期，${r.stale.cases} 个用例待复检` : '';
      Z.toast(`已恢复 ${r.restored.length} 个文件${r.skipped.length ? `，${r.skipped.length} 个未恢复` : ''}${st}。项目要求保持不变；芯片里的固件不会跟着回滚，需要重新编译烧录`, r.skipped.length ? 'warn' : 'ok', 7000);
      if (onDone) onDone();
    };
  },
};
