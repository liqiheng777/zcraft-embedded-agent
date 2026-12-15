/* 工程模板中心（V2.1 第六节第 2 条） */
(function () {
  const LV = { candidate: ['候选 · 未经 Keil 编译验证', 'warn'], verified: ['已验证', 'ok'], user: ['我的模板', ''] };

  Z.Templates = {
    async open({ onCreated } = {}) {
      const m = this.m = Z.modal({ title: '工程模板', cls: 'wide', body: '<div class="tpl-wrap"><div class="tpl-list" data-tl><div class="live-status"><span class="spinner"></span>加载中…</div></div><div class="tpl-view" data-tv></div></div>', foot: '<span class="small muted grow">模板不会覆盖已有文件：只能创建到新的或空的文件夹。启动文件和标准库来自你自己安装的 Keil 芯片包。</span><button class="btn" data-c>关闭</button>', onClose: () => { this.m = null; } });
      Z.$('[data-c]', m.foot).onclick = () => m.close();
      this.onCreated = onCreated;
      await this.renderList();
    },

    async renderList(selectId) {
      const list = await Z.call('tpl:list').catch((e) => { Z.toast(e.message, 'bad'); return []; });
      const box = Z.$('[data-tl]', this.m.body);
      const lvOf = (t) => (t.local_verified ? ['本机已编译通过', 'ok'] : LV[(t.verify || {}).level] || ['未知', '']);
      box.innerHTML = list.map((t) => `<button class="tpl-it" data-id="${Z.esc(t.id)}"><b>${Z.esc(t.name)}</b>
        <span class="small muted">${Z.esc(t.library || '')}</span><span class="tag ${lvOf(t)[1]}">${lvOf(t)[0]}</span></button>`).join('')
        + '<div class="small muted" style="padding:8px 10px">想把自己的工程做成模板？按 Ctrl+K 打开命令面板，选"把当前项目保存为模板"。</div>';
      Z.$$('[data-id]', box).forEach((b) => { b.onclick = () => { Z.$$('[data-id]', box).forEach((x) => x.classList.toggle('on', x === b)); this.show(b.dataset.id, list.find((x) => x.id === b.dataset.id)); }; });
      const first = Z.$(`[data-id="${selectId || (list[0] || {}).id}"]`, box);
      if (first) first.click();
    },

    async show(id, meta) {
      const v = Z.$('[data-tv]', this.m.body);
      v.innerHTML = '<div class="live-status"><span class="spinner"></span>加载中…</div>';
      const [t, deps] = await Promise.all([Z.call('tpl:preview', id), Z.call('tpl:deps', id).catch(() => [])]);
      const lv = meta && meta.local_verified ? ['本机已编译通过（' + Z.fmtTime(meta.local_verified.at) + '）', 'ok'] : LV[(t.verify || {}).level] || ['未知', ''];
      v.innerHTML = `<div class="tpl-head"><h3>${Z.esc(t.name)}</h3><span class="tag ${lv[1]}">${Z.esc(lv[0])}</span></div>
        <p class="small">${Z.esc(t.desc || '')}</p>
        <table class="tbl small tpl-meta">
          <tr><th>适用芯片</th><td>${Z.esc((t.chips || []).join('、') || '—')}</td></tr>
          <tr><th>工具链</th><td>${Z.esc(t.toolchain || '—')}</td></tr>
          <tr><th>库</th><td>${Z.esc(t.library || '—')}</td></tr>
          ${t.rte && t.rte.length ? `<tr><th>芯片包组件</th><td class="mono">${t.rte.map(Z.esc).join('<br>')}</td></tr>` : ''}
          ${t.drivers && t.drivers.length ? `<tr><th>ZCraft 驱动</th><td>${t.drivers.map(Z.esc).join('、')}</td></tr>` : ''}
          <tr><th>来源 / 许可</th><td>${Z.esc(t.license || '—')}</td></tr>
          <tr><th>验证情况</th><td>${Z.esc((t.verify || {}).note || '')}</td></tr>
          ${t.wiring && t.wiring.length ? `<tr><th>接线</th><td>${t.wiring.map((w) => `${Z.esc(w.mcu_pin)} → ${Z.esc(w.device)}${w.device_pin && w.device_pin !== w.device ? ' ' + Z.esc(w.device_pin) : ''}${w.note ? `<span class="muted">（${Z.esc(w.note)}）</span>` : ''}`).join('<br>')}</td></tr>` : ''}
          ${deps.length ? `<tr><th>本机环境</th><td>${deps.map((d) => `<div><span class="tag ${d.found ? 'ok' : 'warn'}">${d.found ? '已找到' : '未找到'}</span> ${Z.esc(d.name)}${d.note ? `<span class="muted"> ${Z.esc(d.note)}</span>` : ''}</div>`).join('')}</td></tr>` : ''}
        </table>
        <div class="tpl-code"><div class="small muted mono">${Z.esc(t.main_file || '')}</div><pre class="mono small">${Z.esc(t.main_code || '')}</pre></div>
        <div class="tpl-form"><label class="field">工程名称<input class="input" data-name value="${Z.esc((t.id || '').replace(/^f103-/, 'stm32-'))}"></label>
          <label class="field grow">位置<div class="row"><input class="input" data-dir readonly placeholder="选择一个空文件夹，或新建文件夹"><button class="btn" data-pick>${Z.icon('folder')}选择</button></div></label></div>
        <div class="row" style="gap:8px;justify-content:flex-end"><label class="small muted row" style="gap:4px"><input type="checkbox" data-asproj checked>同时创建 ZCraft 项目（带上模板接线）</label>
          ${t.kind === 'custom' ? '<button class="btn danger" data-del>删除模板</button>' : ''}
          ${t.kind === 'builtin' ? '<button class="btn" data-mark title="在本机 Keil 编译通过后点这里，只在本机标记">本机已编译通过</button>' : ''}
          <button class="btn primary" data-create>${Z.icon('plus')}创建工程</button></div>`;
      Z.$('[data-pick]', v).onclick = async () => {
        const d = await Z.call('dialog:pickFolder', '选择工程位置（空文件夹）');
        if (d) Z.$('[data-dir]', v).value = d;
      };
      const del = Z.$('[data-del]', v);
      if (del) del.onclick = async () => { if (await Z.confirm('删除这个模板？', '已经用它创建的工程不受影响。', { danger: true, ok: '删除' })) { await Z.try('tpl:remove', id); this.renderList(); } };
      const mark = Z.$('[data-mark]', v);
      if (mark) mark.onclick = async () => {
        if (!(await Z.confirm('标记为本机已编译通过？', '请确认用这个模板创建的工程已在本机 Keil 中编译通过（0 Error）。这只是本机记录，不会改变模板的发布验证等级。'))) return;
        await Z.try('tpl:markVerified', id, { by: 'user' });
        Z.toast('已记录本机编译通过', 'ok');
        this.renderList(id);
      };
      Z.$('[data-create]', v).onclick = async () => {
        const name = Z.$('[data-name]', v).value.trim();
        let dir = Z.$('[data-dir]', v).value.trim();
        if (!dir) { Z.toast('先选择工程位置', 'warn'); return; }
        // 选的是非空文件夹时，在里面建一个以工程名命名的子文件夹
        const r = await Z.call('tpl:create', id, { dir, name }).catch(async (e) => {
          if (e.code === 'not_empty' || /不是空的/.test(e.message)) {
            dir = dir.replace(/[\\/]+$/, '') + (dir.includes('\\') ? '\\' : '/') + (name || 'zcraft-project');
            return Z.call('tpl:create', id, { dir, name }).catch((e2) => { Z.toast(e2.message, 'bad', 6000); return null; });
          }
          Z.toast(e.message, 'bad', 6000);
          return null;
        });
        if (!r) return;
        let proj = null;
        if (Z.$('[data-asproj]', v).checked) {
          proj = await Z.try('projects:save', { name: r.name, path: r.dir, mcu: (t.device || '') + (t.device && /C8$/.test(t.device) ? 'T6' : ''), ide: 'keil', wiring: (r.wiring || []).map((w) => ({ ...w, source: 'user' })), goal: '' }).catch(() => null);
          if (proj) await Z.App.reloadProjects();
        }
        Z.toast(`已创建 ${r.files.length} 个文件：${r.dir}`, 'ok', 6000);
        this.m.close();
        if (this.onCreated) this.onCreated(r, proj);
      };
    },

    async saveCurrent(p) {
      if (!p) { Z.toast('先选择一个项目', 'warn'); return; }
      const name = await Z.prompt('模板名称', p.name + ' 模板');
      if (!name) return;
      const r = await Z.try('tpl:saveCustom', p.id, { name, chips: p.mcu ? [p.mcu] : [] }).catch(() => null);
      if (r) Z.toast(`已保存为模板（${r.files} 个文件，不含编译输出）`, 'ok');
    },
  };
})();
