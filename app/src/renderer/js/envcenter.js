/* 开发环境中心（研发总指令 V2.1 第 5 节）：检测、按需安装、更新、卸载、指定已有路径、日志；以及当前项目芯片的能力 */
Z.EnvCenter = {
  VERIFY: { none: '未测试', simulated: '仅模拟测试', real: '真实环境验证' },
  STATUS: { implemented: '已实现', partial: '部分实现', unsupported: '不支持' },
  SOURCE: { managed: 'ZCraft 安装', system: '系统中已有', custom: '你指定的路径' },

  /** opts.focus：要突出显示的组件；opts.reason：为什么需要（显示在顶部） */
  async open(opts = {}) {
    if (this.m) this.m.close();
    const m = this.m = Z.modal({ title: '开发环境中心', cls: 'wide', body: '<div data-env><div class="live-status"><span class="spinner"></span>正在检测…</div></div>', foot: '<span class="small muted grow">编译器和烧录工具在安装 ZCraft 时自动安装；其他组件在你用到对应功能时安装。都装在 ZCraft 自己的目录，不修改系统 PATH。</span><button class="btn" data-c>关闭</button>', onClose: () => { this.m = null; if (this.off) this.off(); } });
    Z.$('[data-c]', m.foot).onclick = () => m.close();
    this.opts = opts;
    this.off = window.zc.on('deps:progress', (p) => this.onProgress(p));
    await this.render();
  },

  /** 1.8.0：基础编译 / 烧录环境与调试器驱动的真实状态，一键检查并修复（14 / 18） */
  baseHtml(base, drv) {
    if (!base) return '';
    const st = base.stage === 'installing' ? '<span class="tag warn">正在准备</span>' : base.ready ? '<span class="tag ok">可用</span>' : base.items && base.items.some((x) => x.supported) ? '<span class="tag warn">未完成</span>' : '<span class="tag">当前系统不需要</span>';
    const rows = (base.items || []).map((x) => `<div class="small">${x.found ? Z.icon('check') : Z.icon('alert')} ${Z.esc(x.name)}：${x.found ? '已安装' + (x.version ? ' ' + Z.esc(x.version) : '') + (x.source ? `（${this.SOURCE[x.source] || (x.source === 'installer' ? '安装程序安装' : x.source)}）` : '') : x.supported ? '未安装' : '不适用于当前系统'}</div>`).join('');
    const d = drv && drv.items ? drv.items : [];
    const drvRows = !drv ? '' : drv.platform !== 'win32' ? '<div class="small muted">调试器驱动检测只在 Windows 上进行</div>'
      : `<div class="small">${Z.icon(drv.package && drv.package.ready ? 'check' : 'alert')} ST-Link 驱动包：${Z.esc(drv.package ? drv.package.text : '未知')}</div>`
        + (d.length ? d.map((x) => `<div class="small">${Z.icon(x.backend_ok ? 'check' : 'alert')} ${Z.esc(x.name)}（${Z.esc(x.vidpid)}${x.mi ? ' 接口 ' + Z.esc(x.mi) : ''}）：${Z.esc(x.state_text)}</div>`).join('') : '<div class="small muted">没有检测到插着的 ST-Link（没插时属于正常，插上后再检查）</div>');
    return `<div class="env-base">
      <div class="row" style="gap:8px;align-items:center"><b>内置编译与烧录环境</b>${st}<span class="grow"></span><button class="btn sm primary" data-basefix>${Z.icon('wrench')}检查并修复</button></div>
      <div class="small muted" style="margin:4px 0 6px">不装 Keil 也能编译、烧录支持的 STM32F1 工程。安装 ZCraft 时已自动安装；缺失时点"检查并修复"会自动下载、校验并安装，不需要你找下载地址或填写路径。</div>
      ${rows}${drvRows}
      ${base.errors && base.errors.length ? `<div class="msg-error small" style="margin-top:6px">${base.errors.map((e) => Z.esc(e.name + '：' + e.error)).join('<br>')}</div>` : ''}
      <div class="env-prog hidden" data-baseprog><span class="spinner"></span><span class="small" data-basept>正在检查…</span></div></div>`;
  },

  async render() {
    if (!this.m) return;
    const box = Z.$('[data-env]', this.m.body);
    const [list, eco, base, drv] = await Promise.all([Z.call('deps:list'), this.ecoFor(), Z.call('deps:baseStatus').catch(() => null), Z.call('driver:status').catch(() => null)]);
    this.list = list;
    const tag = (d) => d.installing ? '<span class="tag warn">安装中</span>' : d.found ? `<span class="tag ok">已就绪${d.version ? ' · ' + Z.esc(d.version) : ''}</span>` : d.unknown ? '<span class="tag">无法检测</span>' : '<span class="tag">未安装</span>';
    box.innerHTML = `
      ${this.opts.reason ? `<div class="detect-box" style="margin-bottom:12px">${Z.icon('info')}<div class="small">${Z.esc(this.opts.reason)}</div></div>` : ''}
      ${this.baseHtml(base, drv)}
      ${eco ? this.ecoHtml(eco) : ''}
      <h3 style="margin:14px 0 8px">工具组件</h3>
      <div class="env-list">${list.map((d) => `
        <div class="env-item ${this.opts.focus && this.opts.focus.split('|').includes(d.id) ? 'focus' : ''}" data-id="${d.id}">
          <div class="grow">
            <div><b>${Z.esc(d.name)}</b> ${tag(d)}${d.found && d.source ? ` <span class="small muted">${this.SOURCE[d.source] || d.source}</span>` : ''}</div>
            <div class="small muted">${Z.esc(d.note || '')}</div>
            ${d.found && d.path ? `<div class="small mono muted ellipsis" title="${Z.esc(d.path)}">${Z.esc(d.path)}</div>` : ''}
            ${d.detail ? `<div class="small" style="color:var(--warn)">${Z.esc(d.detail)}</div>` : ''}
            <div class="small muted">许可：${Z.esc(d.license || '—')}${d.kind === 'managed' ? (d.registered ? ` · 可自动安装${d.size ? '（约 ' + (d.size / 1048576).toFixed(1) + ' MB）' : ''}` : ' · <span style="color:var(--warn)">后台尚未登记下载地址和校验值，暂不能自动安装</span>') : d.kind === 'pip' ? ' · 通过 pip 安装到 ZCraft 专用 Python' : ' · 需要从官网自行安装'}</div>
            <div class="env-prog hidden" data-prog><div class="ocr-prog"><i></i></div><span class="small" data-pt></span><button class="btn ghost sm" data-cancel>取消</button></div>
          </div>
          <div class="env-acts">
            ${d.kind !== 'detect_only' && !d.found ? `<button class="btn primary sm" data-act="install">安装</button>` : ''}
            ${d.kind !== 'detect_only' && d.found && d.source === 'managed' ? `<button class="btn sm" data-act="install">重新安装</button><button class="btn ghost sm" data-act="uninstall">卸载</button>` : ''}
            ${d.kind !== 'detect_only' ? `<button class="btn ghost sm" data-act="path" title="已经装过？指定它的位置">指定路径</button>` : ''}
            <button class="btn ghost sm" data-act="home">官方页面</button>
            ${d.log ? '<button class="btn ghost sm" data-act="log">日志</button>' : ''}
          </div>
        </div>`).join('')}</div>
      <div class="row" style="margin-top:10px"><button class="btn sm" data-re>${Z.icon('refresh')}重新检测</button><span class="small muted">兼容你已有的工具：检测顺序为"你指定的路径 → ZCraft 安装的 → 系统中已有的"。</span></div>`;
    Z.$('[data-re]', box).onclick = () => this.render();
    const bf = Z.$('[data-basefix]', box);
    if (bf) bf.onclick = async () => {
      bf.disabled = true;
      const pg = Z.$('[data-baseprog]', box); pg.classList.remove('hidden');
      const off = window.zc.on('deps:progress', (p) => { const t = Z.$('[data-basept]', box); if (t && p && p.stage) t.textContent = `${p.id || ''} ${p.stage === 'download' && p.total ? '下载 ' + Math.round(p.got * 100 / p.total) + '%' : p.stage === 'extract' ? '解压中' : p.stage === 'move' ? '安装中' : p.stage}`; });
      try {
        const r = await Z.call('deps:ensureBase');
        if (r && r.errors && r.errors.length) Z.toast('部分组件没有安装成功，详情见上方说明和日志', 'warn', 6000);
        // 18：驱动检查与安装（需要替换已有驱动时先征得你的同意；安装时会出现 Windows 管理员授权提示）
        let d = await Z.call('driver:repair').catch((e) => ({ result: 'error', message: e.message }));
        if (d && d.result === 'need_confirm' && await Z.confirm('更新 ST-Link 驱动', d.message + '\n\n接下来会出现 Windows 管理员授权提示。')) d = await Z.call('driver:repair', { confirmed: true }).catch((e) => ({ result: 'error', message: e.message }));
        if (d && d.result && !['not_needed', 'ready'].includes(d.result)) Z.toast(d.message || d.result, d.result === 'no_device' ? 'info' : 'warn', 8000);
        else if (d && d.result === 'ready') Z.toast(d.message, 'ok', 5000);
      } finally { off && off(); this.render(); }
    };
    Z.$$('[data-act]', box).forEach((b) => {
      b.onclick = () => this.action(b.closest('[data-id]').dataset.id, b.dataset.act);
    });
    Z.$$('[data-cancel]', box).forEach((b) => { b.onclick = () => Z.call('deps:cancel', b.closest('[data-id]').dataset.id); });
  },

  async ecoFor() {
    const p = (this.opts && this.opts.project) || (Z.Chat.project && Z.Chat.project());
    if (!p) return null;
    const e = await Z.call('eco:describe', p.mcu || '').catch(() => null);
    return e && { ...e, project: p.name };
  },

  ecoHtml(e) {
    const st = (c) => c.status === 'unsupported' ? '<span class="tag">不支持</span>' : `<span class="tag ${c.available ? 'ok' : 'warn'}">${this.STATUS[c.status]}${c.available ? '' : ' · 缺组件'}</span>`;
    return `<h3 style="margin:0 0 8px">当前项目「${Z.esc(e.project)}」：${Z.esc(e.mcu || '未填写芯片')} · ${Z.esc(e.name)}</h3>
      ${e.unknown ? '<div class="small muted" style="margin-bottom:6px">芯片未知或未适配：对话、写代码、项目记忆、文档、计算器、串口助手等通用功能照常可用。</div>' : ''}
      <div class="small muted" style="margin-bottom:6px">软件支持等级：${Object.entries(e.levels).map(([L, v]) => {
        if (!v.reached) return `${L} 不支持`;
        const lack = (v.caps || []).some((k) => e.caps[k] && e.caps[k].missing_deps && e.caps[k].missing_deps.length);
        return `${L} 已支持${v.missing.length ? `（不含${v.missing.join('、')}）` : ''}${lack ? '，缺组件' : ''}${v.real ? '' : '，未经真机验证'}`;
      }).join(' · ')}</div>
      <table class="md eco-table"><thead><tr><th>能力</th><th>状态</th><th>验证</th><th>说明</th></tr></thead><tbody>
      ${Object.values(e.caps).map((c) => `<tr><td>${Z.esc(c.name)}</td><td>${st(c)}</td><td class="small">${this.VERIFY[c.verified] || c.verified}</td><td class="small">${Z.esc(c.note)}${c.missing_deps && c.missing_deps.length ? `<br><span style="color:var(--warn)">需要：${c.missing_deps.map((x) => x.replace('|', ' 或 ')).join('、')}</span>` : ''}</td></tr>`).join('')}
      </tbody></table>`;
  },

  async action(id, act) {
    const d = this.list.find((x) => x.id === id);
    if (act === 'home') return Z.call('shell:open', d.homepage);
    if (act === 'log') {
      const t = await Z.call('deps:log', id);
      const m = Z.modal({ title: d.name + ' · 日志', cls: 'wide', body: `<pre class="mono small" style="max-height:60vh;overflow:auto;white-space:pre-wrap">${Z.esc(t || '（没有日志）')}</pre>`, foot: '<button class="btn" data-c>关闭</button>' });
      Z.$('[data-c]', m.foot).onclick = () => m.close();
      return;
    }
    if (act === 'path') {
      const f = await Z.call('dialog:pickFile', { title: '选择 ' + d.name + ' 的可执行文件', filters: [{ name: '程序', extensions: ['exe', '*'] }] });
      if (!f) return;
      const r = await Z.try('deps:setPath', id, f);
      Z.toast(r.found ? `已使用你指定的 ${d.name}` : '指定的文件无法运行，请检查', r.found ? 'ok' : 'warn');
      return this.render();
    }
    if (act === 'uninstall') {
      if (!(await Z.confirm(`卸载 ${d.name}？`, '只删除 ZCraft 安装的副本，不影响你自己安装的工具。需要时可以重新安装。'))) return;
      const r = await Z.try('deps:uninstall', id);
      Z.toast(r.ok ? '已卸载' : r.message, r.ok ? 'ok' : 'warn');
      return this.render();
    }
    if (act === 'install') {
      const plan = await Z.try('deps:plan', id);
      if (plan.nothing_to_do) { Z.toast('已经安装好了'); return this.render(); }
      const blocked = plan.steps.find((s) => !s.can_auto);
      const rows = plan.steps.map((s) => `<tr><td>${Z.esc(s.name)}</td><td>${s.version ? Z.esc(s.version) : '—'}</td><td>${s.size ? (s.size / 1048576).toFixed(1) + ' MB' : s.kind === 'pip' ? '从 pip 镜像下载' : '—'}</td><td class="small">${Z.esc(s.license || '')}</td><td class="small">${s.can_auto ? '可自动安装' : `<span style="color:var(--warn)">${Z.esc(s.why)}</span>`}</td></tr>`).join('');
      const ok = await new Promise((resolve) => {
        const m = Z.modal({ title: '安装 ' + d.name, cls: 'wide', body: `<div><p style="margin-top:0">将按顺序安装以下组件（装在 ZCraft 自己的目录，不修改系统 PATH）：</p><table class="md"><thead><tr><th>组件</th><th>版本</th><th>大小</th><th>许可</th><th>状态</th></tr></thead><tbody>${rows}</tbody></table>${blocked ? `<p style="color:var(--warn)">${Z.esc(blocked.name)} 无法自动安装：${Z.esc(blocked.why)}。可以打开官方页面自行安装后，用"指定路径"告诉 ZCraft。</p>` : '<p class="small muted">下载后会校验 SHA256；新版本验证通过才会启用，失败时保留原来的版本。</p>'}</div>`,
          foot: `<button class="btn" data-c>取消</button>${blocked ? `<button class="btn primary" data-home>打开官方页面</button>` : '<button class="btn primary" data-ok>确认安装</button>'}` });
        Z.$('[data-c]', m.foot).onclick = () => { m.close(); resolve(false); };
        if (blocked) Z.$('[data-home]', m.foot).onclick = () => { Z.call('shell:open', blocked.homepage); m.close(); resolve(false); };
        else Z.$('[data-ok]', m.foot).onclick = () => { m.close(); resolve(true); };
      });
      if (!ok) return;
      const item = Z.$(`[data-id="${id}"]`, this.m.body);
      if (item) { Z.$('[data-prog]', item).classList.remove('hidden'); Z.$$('[data-act]', item).forEach((b) => { b.disabled = true; }); }
      try {
        await Z.call('deps:install', id);
        Z.toast(`${d.name} 已安装并验证可用`);
      } catch (e) {
        Z.toast(e.code === 'cancelled' || /已取消/.test(e.message) ? '已取消安装，原来的状态保持不变' : '安装失败：' + e.message, 'bad', 7000);
      }
      if (this.opts.onReady) this.opts.onReady();
      return this.render();
    }
  },

  onProgress(p) {
    if (!this.m) return;
    const item = Z.$(`[data-id="${p.id}"]`, this.m.body);
    if (!item) return;
    const bar = Z.$('[data-prog]', item);
    bar.classList.remove('hidden');
    const t = Z.$('[data-pt]', item);
    const i = Z.$('.ocr-prog i', item);
    if (p.stage === 'download') { const pct = p.total ? Math.round(p.got / p.total * 100) : 0; i.style.width = pct + '%'; t.textContent = `下载 ${(p.got / 1048576).toFixed(1)}${p.total ? ' / ' + (p.total / 1048576).toFixed(1) : ''} MB`; }
    else if (p.stage === 'extract') { i.style.width = '100%'; t.textContent = '解压中…'; }
    else if (p.stage === 'move') { i.style.width = '100%'; t.textContent = '安装中（杀毒软件扫描新文件时可能要等一会儿）…'; }
    else if (p.stage === 'pip') { i.style.width = '60%'; t.textContent = '通过 pip 安装中（需要几分钟）…'; }
    else if (p.stage === 'failed') { t.textContent = '失败：' + p.error; }
    else if (p.stage === 'done') { i.style.width = '100%'; t.textContent = '完成'; }
  },
};
