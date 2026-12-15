/* 快照历史与对比、软硬件一致性、证据中心（V2.1 批次 C） */
(function () {
  const lvTag = { error: 'bad', warning: 'warn', info: '' };
  const SRC = { netlist: '原理图网表', ioc: 'CubeMX', user: '用户填写', user_confirmed: '用户确认', code: '代码推断', board: '开发板预设', vision: '识图', ai_proposed: 'AI 建议' };
  const stTag = { conflict: ['矛盾', 'bad'], warning: ['需注意', 'warn'], note: ['提示', ''], consistent: ['一致', 'ok'] };

  Z.HwViews = {
    /* ---------- 快照历史 ---------- */
    async snapshots(p) {
      const m = Z.modal({ title: '寄存器快照历史 · ' + p.name, cls: 'wide', body: '<div data-sh><div class="live-status"><span class="spinner"></span>加载中…</div></div>', foot: '<span class="small muted grow">勾选两份快照对比。频率、占空比、波特率都是由寄存器推算的配置值，不是测量值。</span><button class="btn" data-cmp disabled>对比所选</button><button class="btn" data-c>关闭</button>' });
      Z.$('[data-c]', m.foot).onclick = () => m.close();
      const list = await Z.call('snap:list', p.id).catch((e) => { Z.toast(e.message, 'error'); return []; });
      const box = Z.$('[data-sh]', m.body);
      if (!list.length) { box.innerHTML = '<div class="empty-small muted">还没有寄存器快照。在故障诊断页点"读取"寄存器快照，或者让 AI 在诊断时读取。</div>'; return; }
      box.innerHTML = `<table class="tbl small snap-table"><tr><th></th><th>时间</th><th>芯片</th><th>工具</th><th>问题</th><th>状态</th></tr>${list.map((s) => `<tr>
        <td><input type="checkbox" data-pick="${Z.esc(s.id)}"></td><td>${Z.fmtTime(s.at)}</td><td>${Z.esc(s.mcu || '—')}</td><td>${Z.esc(s.tool || '')}${s.trigger === 'ai' ? ' <span class="tag">AI 读取</span>' : ''}</td>
        <td>${s.summary.errors ? `<span class="tag bad">${s.summary.errors} 个问题</span>` : '<span class="tag ok">无问题</span>'}${s.summary.warnings ? ` <span class="tag warn">${s.summary.warnings} 个提醒</span>` : ''}</td>
        <td>${s.stale ? '<span class="tag warn" title="快照之后代码改过">代码已改动</span>' : '<span class="tag ok">当前代码</span>'}${s.unreadable.length ? ` <span class="small muted" title="${Z.esc(s.unreadable.join('、'))}">${s.unreadable.length} 块未读到</span>` : ''}</td></tr>`).join('')}</table><div data-diff></div>`;
      const picks = () => Z.$$('[data-pick]:checked', box).map((x) => x.dataset.pick);
      const btn = Z.$('[data-cmp]', m.foot);
      Z.$$('[data-pick]', box).forEach((c) => { c.onchange = () => { if (picks().length > 2) c.checked = false; btn.disabled = picks().length !== 2; }; });
      // 默认勾选最近两份
      Z.$$('[data-pick]', box).slice(0, 2).forEach((c) => { c.checked = true; });
      btn.disabled = list.length < 2;
      btn.onclick = async () => {
        const [a, b] = picks();
        const d = await Z.try('snap:diff', p.id, a, b).catch(() => null);
        if (d) Z.$('[data-diff]', box).innerHTML = this.diffHtml(d);
      };
      if (list.length >= 2) btn.onclick();
    },

    diffHtml(d) {
      const ch = d.changes;
      return `<div class="snap-diff"><h4>${Z.fmtTime(d.a.at)} → ${Z.fmtTime(d.b.at)} <span class="tag ${d.same_code ? 'ok' : 'warn'}">${d.same_code ? '代码相同' : '中间改过代码'}</span></h4>
        ${d.fixed.length ? `<div class="small"><span class="tag ok">已消失的问题</span> ${d.fixed.map(Z.esc).join('；')}</div>` : ''}
        ${d.added.length ? `<div class="small"><span class="tag bad">新出现的问题</span> ${d.added.map(Z.esc).join('；')}</div>` : ''}
        ${ch.length ? `<table class="tbl small"><tr><th>类别</th><th>项目</th><th>之前</th><th>之后</th><th>依据</th></tr>${ch.map((c) => `<tr><td>${Z.esc(c.area)}</td><td>${Z.esc(c.what)}</td><td>${Z.esc(String(c.before ?? '—'))}</td><td><b>${Z.esc(String(c.after ?? '—'))}</b></td><td class="mono muted">${Z.esc(c.evidence || '')}</td></tr>`).join('')}</table>` : '<div class="small muted">两次读取的寄存器配置没有差别。</div>'}
        <div class="small muted" style="margin-top:6px">${Z.esc(d.note)}</div></div>`;
    },

    /* ---------- 软硬件一致性 ---------- */
    async consistency(p) {
      const m = Z.modal({ title: '软硬件一致性 · ' + p.name, cls: 'wide', body: '<div data-hc><div class="live-status"><span class="spinner"></span>正在对比接线表、CubeMX、源码和寄存器快照…</div></div>', foot: '<button class="btn" data-ask>让 AI 解释并修复</button><button class="btn" data-c>关闭</button>' });
      Z.$('[data-c]', m.foot).onclick = () => m.close();
      const r = await Z.call('hw:check', p.id).catch((e) => { Z.$('[data-hc]', m.body).innerHTML = `<div class="msg-error">${Z.esc(e.message)}</div>`; return null; });
      if (!r) return;
      const box = Z.$('[data-hc]', m.body);
      box.innerHTML = `<div class="hc-src">${Object.entries({ wiring: '接线表', ioc: 'CubeMX', code: '源码', snapshot: '寄存器快照' }).map(([k, n]) => `<div><b>${n}</b><span class="small muted">${Z.esc(r.sources[k])}</span></div>`).join('')}</div>
        <div class="row small" style="gap:8px;margin:8px 0">${r.counts.pins} 个引脚：<span class="tag bad">${r.counts.conflict} 个矛盾</span><span class="tag warn">${r.counts.warning} 个需注意</span><span class="tag ok">${r.counts.consistent} 个一致</span></div>
        ${r.rows.length ? `<table class="tbl small hc-table"><tr><th>引脚</th><th>接线表</th><th>CubeMX</th><th>源码</th><th>芯片里</th><th>结论</th></tr>${r.rows.map((x) => `<tr class="hc-${x.status}">
          <td class="mono"><b>${x.pin}</b></td>
          <td>${x.wiring.map((w) => `${Z.esc(w.device)}${w.device_pin ? '.' + Z.esc(w.device_pin) : ''}<span class="muted"> ${Z.esc(SRC[w.source] || w.source)}</span>`).join('<br>') || '<span class="muted">—</span>'}</td>
          <td>${x.ioc ? Z.esc(x.ioc.label || x.ioc.signal) + (x.ioc.mode ? `<span class="muted"> ${Z.esc(x.ioc.mode)}</span>` : '') : '<span class="muted">—</span>'}</td>
          <td>${x.code.map((c) => `${Z.esc(c.mode || '已初始化')}<span class="muted mono"> ${Z.esc(c.at)}</span>`).join('<br>') || '<span class="muted">—</span>'}</td>
          <td>${x.snapshot ? Z.esc(x.snapshot.mode) : '<span class="muted">—</span>'}</td>
          <td><span class="tag ${stTag[x.status][1]}">${stTag[x.status][0]}</span>${x.issues.map((i) => `<div class="small"><span class="tag ${lvTag[i.level]}">${{ error: '错误', warning: '注意', info: '提示' }[i.level]}</span> ${Z.esc(i.msg)} <span class="muted">依据：${i.basis.join(' + ')}</span></div>`).join('')}</td></tr>`).join('')}</table>`
        : '<div class="empty-small muted">没有可对比的数据。先在项目里导入原理图网表或填写接线，或者打开含 GPIO 初始化代码的工程。</div>'}
        <div class="small muted" style="margin-top:6px">${Z.esc(r.note)}${r.snapshot_stale ? ' 最近的寄存器快照是在代码改动之前读的，代码与芯片的对比只作提示。' : ''}</div>`;
      Z.$('[data-ask]', m.foot).onclick = async () => {
        m.close();
        Z.App.go('chat');
        await Z.Chat.selectProject(p.id, true);
        await Z.Chat.newChat();
        await Z.Chat.setMode('diagnose');
        Z.Chat.send('请用 hw_consistency 检查这个项目的软硬件一致性，逐条解释矛盾和需注意的引脚，先说明依据哪些来源，再给出修改建议（改代码前先告诉我改哪些文件）。');
      };
    },

    /* ---------- 证据中心 ---------- */
    async evidence(p) {
      const m = Z.modal({ title: '证据中心 · ' + p.name, cls: 'wide', body: '<div data-evc><div class="live-status"><span class="spinner"></span>加载中…</div></div>', foot: '<button class="btn" data-c>关闭</button>' });
      Z.$('[data-c]', m.foot).onclick = () => m.close();
      const r = await Z.call('evidence:list', p.id).catch((e) => { Z.toast(e.message, 'error'); return null; });
      if (!r) return;
      const box = Z.$('[data-evc]', m.body);
      let filter = 'all';
      const paint = () => {
        const f = { all: () => true, valid: (x) => !x.stale && !['模拟', 'AI 推断'].includes(x.trust), stale: (x) => x.stale, real: (x) => x.trust === '真机实测', weak: (x) => ['模拟', 'AI 推断'].includes(x.trust) }[filter];
        const items = r.items.filter(f);
        box.innerHTML = `<div class="chips evc-filter">${[['all', '全部', r.counts.total], ['valid', '当前有效', r.counts.valid], ['real', '真机实测', r.items.filter((x) => x.trust === '真机实测').length], ['stale', '已过期', r.counts.stale], ['weak', '模拟 / AI 推断', r.counts.simulated + r.counts.ai]].map(([k, n, c]) => `<button class="chip ${filter === k ? 'on' : ''}" data-f="${k}">${n} ${c}</button>`).join('')}</div>
          ${items.length ? `<table class="tbl small evc-table"><tr><th>时间</th><th>类型</th><th>内容</th><th>可信度</th><th>状态</th></tr>${items.map((x) => `<tr class="${x.stale ? 'evc-stale' : ''}"><td>${Z.fmtTime(x.at)}</td><td>${Z.esc(x.kind_cn)}</td>
            <td>${Z.esc(String(x.summary || '').slice(0, 160))}${x.link && x.link.title ? `<div class="muted">诊断：${Z.esc(x.link.title)}</div>` : ''}</td>
            <td><span class="tag ${x.trust === '真机实测' ? 'ok' : ['模拟', 'AI 推断'].includes(x.trust) ? 'warn' : ''}">${Z.esc(x.trust)}</span></td>
            <td>${x.stale ? `<span class="tag warn" title="${Z.esc(x.stale_reason || '证据之后代码改过')}">已过期</span>` : '<span class="tag ok">有效</span>'}${x.context_rev ? `<div class="muted">记忆 v${x.context_rev}</div>` : ''}</td></tr>`).join('')}</table>` : '<div class="empty-small muted">这一类还没有证据。</div>'}
          <div class="small muted" style="margin-top:6px">${Z.esc(r.note)}</div>`;
        Z.$$('[data-f]', box).forEach((b) => { b.onclick = () => { filter = b.dataset.f; paint(); }; });
      };
      paint();
    },
  };
})();
