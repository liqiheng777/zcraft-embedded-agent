/* ================= 测试中心与报告中心（总指令 6.10 / 7.8） ================= */
'use strict';
Z.Tests = {
  projectId: null,
  tab: 'cases',
  data: null,
  running: {},
  reportType: 'readme',

  KIND: { serial: ['串口指令', 'serial'], range: ['数值范围', 'gauge'], manual: ['人工确认', 'check'] },
  RES: { pass: ['通过', 'ok'], fail: ['不通过', 'bad'], error: ['执行出错', 'warn'], not_run: ['未执行', ''], manual_pending: ['待确认', 'warn'] },
  LE: [['\r\n', '\\r\\n（回车换行）'], ['\n', '\\n'], ['\r', '\\r'], ['', '不加']],

  mount(el) {
    this.el = el;
    window.zc.on('tests:progress', (e) => {
      if (e.projectId !== this.projectId) return;
      this.running[e.case_id] = e.state === 'running';
      const row = this.el && Z.$(`[data-case="${e.case_id}"] .tc-res`, this.el);
      if (row && e.state === 'running') row.innerHTML = '<span class="spinner"></span><span class="small muted">执行中</span>';
    });
    this.render();
  },

  project() {
    return Z.App.projects.find((p) => p.id === this.projectId) || null;
  },

  async render() {
    if (!this.projectId || !this.project()) {
      const cur = Z.Chat.project && Z.Chat.project();
      this.projectId = cur ? cur.id : (Z.App.projects[0] || {}).id || null;
    }
    const p = this.project();
    this.el.innerHTML = `<div class="diag tests">
      <div class="page-head"><div class="grow"><h1>${Z.icon('checkc')}测试与报告</h1><div class="muted small">把验收条件变成可以重复执行的测试；报告完全根据真实记录生成，并列出所有未验证项。</div></div>
        ${Z.App.projects.length ? `<select class="input sm" data-proj style="width:220px">${Z.App.projects.filter((x) => !x.archived || x.id === this.projectId).map((x) => `<option value="${Z.esc(x.id)}" ${x.id === this.projectId ? 'selected' : ''}>${Z.esc(x.name)}${x.mcu ? ' · ' + Z.esc(x.mcu) : ''}</option>`).join('')}</select>` : ''}</div>
      ${p ? `<div class="tabs-line"><button data-tab="cases" class="${this.tab === 'cases' ? 'on' : ''}">${Z.icon('list')}测试用例</button><button data-tab="reports" class="${this.tab === 'reports' ? 'on' : ''}">${Z.icon('file')}报告与交付</button></div><div class="tests-body" data-tb></div>`
        : `<div class="empty-big">${Z.icon('cpu')}<h3>测试需要先关联一个项目</h3><p class="muted">测试用例和测试记录保存在项目里，所有对话都能看到。</p><button class="btn primary" data-newp>${Z.icon('plus')}新建项目</button></div>`}
    </div>`;
    const sel = Z.$('[data-proj]', this.el);
    if (sel) sel.onchange = () => { this.projectId = sel.value; this.render(); };
    const np = Z.$('[data-newp]', this.el);
    if (np) np.onclick = () => Z.Project.open();
    Z.$$('[data-tab]', this.el).forEach((b) => { b.onclick = () => { this.tab = b.dataset.tab; this.render(); }; });
    if (!p) return;
    if (this.tab === 'cases') await this.renderCases(p); else await this.renderReports(p);
  },

  /* ---------------- 测试用例 ---------------- */
  async renderCases(p) {
    const body = Z.$('[data-tb]', this.el);
    this.data = await Z.call('tests:get', p.id);
    const st = await Z.call('serial:status').catch(() => ({}));
    const { cases, runs, engineering: eng } = this.data;
    const lastRun = (id) => [...runs].reverse().find((r) => r.case_id === id);
    // 烧录后复检提示：最近一次烧录比复检用例的最近执行更新
    const flashAt = eng && eng.flash && eng.flash.ok ? eng.flash.at : 0;
    const recheck = cases.filter((c) => c.recheck !== false && c.kind !== 'manual');
    const needRecheck = flashAt && recheck.some((c) => !c.last_run_at || c.last_run_at < flashAt);
    const retest = cases.filter((c) => c.needs_retest);
    body.innerHTML = `
      ${needRecheck ? `<div class="task-bar" style="margin:0 0 12px">${Z.icon('refresh')}<div class="grow"><b>程序在 ${Z.fmtTime(flashAt)} 重新烧录过</b><div class="small muted">有 ${recheck.length} 个复检用例需要重新跑一遍，确认新程序没有把原来的功能弄坏。</div></div><button class="btn primary sm" data-recheck>${Z.icon('play')}一键复检</button></div>` : ''}
      ${retest.length ? `<div class="issue warning" style="margin-bottom:12px">${Z.icon('alert')}<span>${retest.length} 个用例的验收条件改过，需要重新测试：${retest.map((c) => Z.esc(c.title)).join('、')}</span></div>` : ''}
      <div class="tc-bar"><button class="btn primary sm" data-new>${Z.icon('plus')}新建用例</button>
        <button class="btn sm" data-runall ${cases.length ? '' : 'disabled'}>${Z.icon('play')}全部执行</button>
        <span class="grow"></span>
        <span class="small ${st.open ? '' : 'muted'}">${st.open ? `${Z.icon('serial')} 串口 ${Z.esc(st.info.path)} @ ${st.info.baud}` : `${Z.icon('serial')} 串口未打开，串口类用例会记为"未执行"`}</span>
        ${st.open ? '' : '<button class="btn ghost sm" data-goser>打开串口</button>'}</div>
      ${cases.length ? `<div class="card tc-list">${cases.map((c) => {
        const r = lastRun(c.id);
        const [kn, ki] = this.KIND[c.kind] || this.KIND.serial;
        const [rn, rc] = c.needs_retest ? ['需重测', 'warn'] : this.RES[c.last_result] || [c.last_result, ''];
        const crit = c.kind === 'manual' ? Z.esc(c.instructions || c.description || '人工观察确认') : c.kind === 'range'
          ? `${c.send ? `发送 <code>${Z.esc(c.send)}</code> → ` : ''}读数在 <b>${c.range && c.range.min != null ? c.range.min : '-∞'} ~ ${c.range && c.range.max != null ? c.range.max : '+∞'}${Z.esc((c.range && c.range.unit) || '')}</b>`
          : `${c.send ? `发送 <code>${Z.esc(c.send)}</code> → ` : '等待 '}收到 <code>${Z.esc(c.expect)}</code>（${c.timeout_ms} ms 内）`;
        const reqs = (c.requirement_ids || []).map((id) => this.data.requirements.find((x) => x.id === id)).filter(Boolean);
        return `<div class="tc-row" data-case="${Z.esc(c.id)}">
          <div class="tc-main"><div class="row"><b>${Z.esc(c.title)}</b><span class="tag">${Z.icon(ki)}${kn}</span>${c.recheck !== false && c.kind !== 'manual' ? '<span class="tag">复检</span>' : ''}${c.source === 'user_confirmed' ? '<span class="tag" title="由 AI 提议、你确认后加入">AI 提议</span>' : ''}</div>
            <div class="small tc-crit">${crit}</div>
            ${reqs.length ? `<div class="small muted">验证要求：${reqs.map((x) => Z.esc(x.title)).join('、')}</div>` : ''}
            ${r ? `<div class="small muted tc-detail">${Z.fmtTime(r.at)} · ${r.environment === 'real_hardware' ? '真机' : r.environment === 'simulated' ? '模拟' : '未知环境'} · ${Z.esc(String(r.detail || '').slice(0, 140))}</div>` : ''}</div>
          <div class="tc-res">${c.last_result === 'manual_pending' && !c.needs_retest ? `<button class="btn sm" data-mp="pass">${Z.icon('check')}通过</button><button class="btn sm" data-mp="fail">${Z.icon('x')}不通过</button>` : `<span class="tag ${rc}">${rn}</span>`}</div>
          <div class="tc-act"><button class="btn ghost sm icon" data-run title="执行">${Z.icon('play')}</button><button class="btn ghost sm icon" data-edit title="编辑">${Z.icon('edit')}</button><button class="btn ghost sm icon" data-del title="删除">${Z.icon('trash')}</button></div>
        </div>`;
      }).join('')}</div>`
        : `<div class="empty-big" style="padding:48px 20px">${Z.icon('checkc')}<h3>还没有测试用例</h3><p class="muted">例如：发送 <code>AT</code>，期望 1 秒内收到 <code>OK</code>；或者读取温度，要求在 10 ~ 40 ℃ 之间；或者人工确认"LED 每秒闪一次"。</p>
          <button class="btn primary" data-new2>${Z.icon('plus')}添加第一个测试</button></div>`}
      <div class="small muted" style="margin-top:12px">结果说明：<b>通过 / 不通过</b>是测试结论；<b>执行出错</b>（串口异常等）和<b>未执行</b>（串口没打开）不代表程序有问题。只有"真机 + 通过"才会被当作验收证据。AI 可以提议新用例，但需要你确认才会加入。</div>`;
    const q = (s) => Z.$(s, body);
    const newBtn = () => this.editCase(p);
    if (q('[data-new]')) q('[data-new]').onclick = newBtn;
    if (q('[data-new2]')) q('[data-new2]').onclick = newBtn;
    if (q('[data-goser]')) q('[data-goser]').onclick = () => Z.App.go('serial');
    if (q('[data-runall]')) q('[data-runall]').onclick = () => this.run(p, cases);
    if (q('[data-recheck]')) q('[data-recheck]').onclick = () => this.run(p, recheck);
    Z.$$('[data-case]', body).forEach((row) => {
      const c = cases.find((x) => x.id === row.dataset.case);
      Z.$('[data-run]', row).onclick = () => this.run(p, [c]);
      Z.$('[data-edit]', row).onclick = () => this.editCase(p, c);
      Z.$('[data-del]', row).onclick = async () => {
        if (!await Z.confirm('删除测试用例', `删除「${Z.esc(c.title)}」？已有的执行记录会保留。`, { ok: '删除', danger: true })) return;
        await Z.try('tests:remove', p.id, c.id);
        this.renderCases(p);
      };
      Z.$$('[data-mp]', row).forEach((b) => {
        b.onclick = async () => {
          const note = b.dataset.mp === 'fail' ? await Z.prompt('不通过的原因（可选）', '', '例如：LED 常亮不闪') : '';
          if (note === null) return;
          await Z.try('tests:manual', p.id, c.id, b.dataset.mp, note);
          this.renderCases(p);
        };
      });
    });
  },

  /** 执行前确认会发送的串口指令（有副作用，不自动执行） */
  async run(p, cases) {
    const sends = cases.filter((c) => c.kind !== 'manual' && c.send);
    if (sends.length && !await Z.confirm('执行测试', `将通过串口依次发送以下指令：<br>${sends.map((c) => `<code>${Z.esc(c.send)}</code>（${Z.esc(c.title)}）`).join('<br>')}<br>确认这些指令不会让设备做危险动作（例如电机全速转动）。`, { ok: '开始执行' })) return;
    const manual = cases.filter((c) => c.kind === 'manual');
    const r = await Z.try('tests:run', p.id, cases.map((c) => c.id));
    if (r) {
      const s = r.summary;
      Z.toast(`执行完成：通过 ${s.pass}，不通过 ${s.fail}${s.error ? `，出错 ${s.error}` : ''}${s.not_run ? `，未执行 ${s.not_run}` : ''}${manual.length ? `，${manual.length} 个等你确认` : ''}`, s.fail || s.error ? 'warn' : 'ok', 5000);
    }
    this.renderCases(p);
  },

  editCase(p, c = null) {
    const v = c ? JSON.parse(JSON.stringify(c)) : { kind: 'serial', timeout_ms: 2000, line_ending: '\r\n', recheck: true, requirement_ids: [] };
    const reqs = this.data ? this.data.requirements : [];
    const m = Z.modal({
      title: c ? '编辑测试用例' : '新建测试用例', cls: 'narrow',
      body: `<div class="form">
        <label>名称<input class="input" data-f="title" value="${Z.esc(v.title || '')}" placeholder="例如：串口回显、温度读数正常"></label>
        <div class="seg" data-kind>${Object.entries(this.KIND).map(([k, [n, i]]) => `<button data-v="${k}" class="${v.kind === k ? 'on' : ''}">${Z.icon(i)}${n}</button>`).join('')}</div>
        <div data-k="serial range"><label>发送的指令（可留空，表示只等待设备输出）<input class="input mono" data-f="send" value="${Z.esc(v.send || '')}" placeholder="例如 AT 或 GET_TEMP"></label>
          <label>结尾<select class="input" data-f="line_ending">${this.LE.map(([x, n]) => `<option value="${Z.esc(JSON.stringify(x))}" ${v.line_ending === x ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
        <div data-k="serial"><label>期望收到（文字或正则表达式）<input class="input mono" data-f="expect" value="${Z.esc(v.expect || '')}" placeholder="例如 OK 或 T=\\d+"></label></div>
        <div data-k="range"><label>匹配哪一行（文字或正则，留空表示第一行带数字的）<input class="input mono" data-r="match" value="${Z.esc((v.range && v.range.match) || '')}" placeholder="例如 T="></label>
          <div class="row" style="gap:8px"><label class="grow">最小值<input class="input" type="number" step="any" data-r="min" value="${v.range && v.range.min != null ? v.range.min : ''}"></label><label class="grow">最大值<input class="input" type="number" step="any" data-r="max" value="${v.range && v.range.max != null ? v.range.max : ''}"></label><label style="width:80px">单位<input class="input" data-r="unit" value="${Z.esc((v.range && v.range.unit) || '')}" placeholder="℃"></label></div>
          <label>取数值的正则（可选，第一个括号里的数）<input class="input mono" data-r="extract" value="${Z.esc((v.range && v.range.extract) || '')}" placeholder="例如 T=(\\d+\\.?\\d*)"></label></div>
        <div data-k="serial range"><label>超时（毫秒）<input class="input" type="number" data-f="timeout_ms" value="${v.timeout_ms || 2000}" min="200" max="60000"></label>
          <label class="check"><input type="checkbox" data-f="recheck" ${v.recheck !== false ? 'checked' : ''}>烧录后复检时执行这个用例</label></div>
        <div data-k="manual"><label>要观察 / 确认什么<textarea class="input" rows="3" data-f="instructions" placeholder="例如：上电后 LED 每秒闪烁一次">${Z.esc(v.instructions || '')}</textarea></label></div>
        ${reqs.length ? `<div><div class="small muted" style="margin:6px 0 4px">这个测试验证哪些开发要求（用于报告里的验收状态）</div>${reqs.map((r) => `<label class="check"><input type="checkbox" data-req="${Z.esc(r.id)}" ${(v.requirement_ids || []).includes(r.id) ? 'checked' : ''}>${Z.esc(r.title)}</label>`).join('')}</div>` : ''}
        ${c ? '<div class="small muted">修改发送内容、期望或范围后，这个用例会标记为"需重测"。</div>' : ''}
      </div>`,
      foot: '<button class="btn" data-c>取消</button><button class="btn primary" data-ok>保存</button>',
    });
    const show = () => Z.$$('[data-k]', m.el).forEach((d) => d.classList.toggle('hidden', !d.dataset.k.split(' ').includes(v.kind)));
    Z.$$('[data-kind] button', m.el).forEach((b) => { b.onclick = () => { v.kind = b.dataset.v; Z.$$('[data-kind] button', m.el).forEach((x) => x.classList.toggle('on', x === b)); show(); }; });
    show();
    Z.$('[data-c]', m.el).onclick = () => m.close();
    Z.$('[data-ok]', m.el).onclick = async () => {
      const f = (k) => Z.$(`[data-f=${k}]`, m.el);
      const r = (k) => Z.$(`[data-r=${k}]`, m.el).value;
      const tc = {
        id: c ? c.id : undefined, kind: v.kind, title: f('title').value.trim(), send: f('send').value, expect: f('expect').value,
        line_ending: JSON.parse(f('line_ending').value), timeout_ms: +f('timeout_ms').value, recheck: f('recheck').checked, instructions: f('instructions').value,
        range: { match: r('match'), min: r('min'), max: r('max'), unit: r('unit'), extract: r('extract') },
        requirement_ids: Z.$$('[data-req]:checked', m.el).map((x) => x.dataset.req),
      };
      if (await Z.try('tests:save', p.id, tc)) { m.close(); Z.toast('已保存'); this.renderCases(p); }
    };
    setTimeout(() => f0(), 30);
    function f0() { const t = Z.$('[data-f=title]', m.el); if (t) t.focus(); }
  },

  /* ---------------- 报告与交付 ---------------- */
  async renderReports(p) {
    const body = Z.$('[data-tb]', this.el);
    const types = await Z.call('reports:types');
    const DESC = { readme: '项目简介、硬件、接线、功能要求、编译下载方法', dev: '要求、决策、进度、编译烧录、测试、遇到的问题', wiring: '可以直接打印的接线表', test: '用例、最近结果和执行记录', diag: '诊断记录、工程体检、寄存器快照', delivery: '验收状态逐条核对，判断能否交付' };
    body.innerHTML = `<div class="rep-grid"><div class="rep-list card">${Object.entries(types).map(([k, n]) => `<button class="rep-it ${k === this.reportType ? 'on' : ''}" data-rt="${k}"><b>${Z.esc(n)}</b><span class="small muted">${DESC[k] || ''}</span></button>`).join('')}
        <div class="small muted" style="padding:10px 12px">报告只使用项目里的真实记录生成，不由 AI 编写；没有证据的内容会列在"未验证项"里。</div></div>
      <div class="rep-view card"><div class="rep-bar"><b data-rtitle></b><span class="grow"></span>
        <button class="btn sm" data-copy>${Z.icon('copy')}复制</button><button class="btn sm" data-md>${Z.icon('download')}导出 Markdown</button><button class="btn sm" data-txt>导出 TXT</button><button class="btn sm" data-docx>${Z.icon('file')}导出 Word</button><button class="btn sm" data-pdf>${Z.icon('file')}导出 PDF</button><button class="btn primary sm" data-save>${Z.icon('folder')}保存到项目文件夹</button></div>
        <div class="md rep-md" data-prev><div class="live-status"><span class="spinner"></span>正在生成…</div></div></div></div>`;
    Z.$$('[data-rt]', body).forEach((b) => { b.onclick = () => { this.reportType = b.dataset.rt; Z.$$('[data-rt]', body).forEach((x) => x.classList.toggle('on', x === b)); this.loadReport(p, types); }; });
    this.loadReport(p, types);
  },

  async loadReport(p, types) {
    const body = Z.$('[data-tb]', this.el);
    const md = await Z.try('reports:generate', p.id, this.reportType);
    if (md == null) return;
    this.reportMd = md;
    Z.$('[data-rtitle]', body).textContent = types[this.reportType];
    Z.$('[data-prev]', body).innerHTML = Z.md(md);
    const name = { readme: 'README', dev: '开发报告', wiring: '接线表', test: '测试报告', diag: '诊断报告', delivery: '交付清单' }[this.reportType];
    Z.$('[data-copy]', body).onclick = () => Z.copy(md, '已复制');
    Z.$('[data-md]', body).onclick = () => Z.call('dialog:saveText', { name: `${p.name}-${name}.md`, content: md }).then((f) => f && Z.toast('已导出'));
    Z.$('[data-txt]', body).onclick = () => Z.call('dialog:saveText', { name: `${p.name}-${name}.txt`, content: md.replace(/\*\*/g, '').replace(/^#+ /gm, '').replace(/`/g, '') }).then((f) => f && Z.toast('已导出'));
    Z.$('[data-pdf]', body).onclick = async () => {
      const b = Z.$('[data-pdf]', body);
      b.disabled = true;
      const r = await Z.try('reports:pdf', p.id, this.reportType, Z.md(md), { name }).catch(() => null);
      b.disabled = false;
      if (r) Z.toast(`已导出 PDF（${Math.max(1, Math.round(r.bytes / 1024))} KB）`, 'ok');
    };
    Z.$('[data-docx]', body).onclick = async () => {
      const b = Z.$('[data-docx]', body);
      b.disabled = true;
      const r = await Z.try('reports:docx', p.id, this.reportType, md, { name }).catch(() => null);
      b.disabled = false;
      if (r) Z.toast(`已导出 Word（${Math.max(1, Math.round(r.bytes / 1024))} KB）`, 'ok');
    };
    Z.$('[data-save]', body).onclick = async () => {
      const r = await Z.try('reports:saveToProject', p.id, this.reportType, md);
      if (r) Z.toast(r.renamed ? '项目里已有你自己写的 README，没有覆盖，另存为 README.zcraft.md' : '已保存到项目：' + r.file.split(/[\\/]/).slice(-2).join('/'), 'ok', 5000);
    };
  },
};
