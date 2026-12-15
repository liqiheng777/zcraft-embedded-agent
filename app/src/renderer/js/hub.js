/* ================= 1.21.0：左侧新页面 —— 资料空间、插件、定时任务、资源中心 ================= */
'use strict';

const HUB_KIND = { toolchain: '工具链', chippack: '芯片适配包', library: '例程库', pack: 'Keil 芯片包' };

/* ---------------- 资料空间：项目文件夹和对话工作目录的文件管理 ---------------- */
Z.Space = {
  el: null,
  root: null,
  cwd: null,
  sel: null,

  mount(container) {
    this.el = Z.html(`<div class="page"><div class="vpage">
      <div class="page-head"><h1>资料空间</h1><span class="desc">所有项目文件夹和对话工作目录里的文件；删除会放进系统回收站</span><span class="grow"></span><button class="btn sm ghost" data-refresh>${Z.icon('refresh')}刷新</button></div>
      <div class="split" style="border-top:1px solid var(--line)">
        <div class="split-list" data-roots></div>
        <div class="split-body space-body"><div class="space-bar" data-bar></div><div class="space-files" data-files></div><div class="space-prev" data-prev></div></div>
      </div></div></div>`);
    container.appendChild(this.el);
    Z.$('[data-refresh]', this.el).onclick = () => this.render();
    this.render();
  },

  async render() {
    const roots = await Z.call('space:roots');
    const box = Z.$('[data-roots]', this.el);
    const KIND = { project: '项目', chat: '对话工作目录', workspace: '默认工作区' };
    box.innerHTML = roots.length ? '' : '<div class="empty small">还没有项目或工作目录</div>';
    let lastKind = '';
    for (const r of roots) {
      if (r.kind !== lastKind) { box.appendChild(Z.html(`<div class="chat-group">${KIND[r.kind]}</div>`)); lastKind = r.kind; }
      const it = Z.html(`<div class="chat-item ${this.root && this.root.path === r.path ? 'on' : ''}" title="${Z.esc(r.path)}">${Z.icon(r.kind === 'project' ? 'cpu' : 'folder')}<span class="grow ellipsis">${Z.esc(r.name)}</span></div>`);
      it.onclick = () => { this.root = r; this.cwd = r.path; this.sel = null; this.render(); };
      box.appendChild(it);
    }
    if (!this.root && roots[0]) { this.root = roots[0]; this.cwd = roots[0].path; return this.render(); }
    if (this.root && !roots.find((r) => r.path === this.root.path)) { this.root = null; this.cwd = null; }
    await this.renderFiles();
  },

  async renderFiles() {
    const files = Z.$('[data-files]', this.el);
    const bar = Z.$('[data-bar]', this.el);
    Z.$('[data-prev]', this.el).innerHTML = '';
    if (!this.cwd) { bar.innerHTML = ''; files.innerHTML = '<div class="empty">选择左侧的项目或工作目录</div>'; return; }
    const rel = this.cwd.slice(this.root.path.length).split(/[\\/]/).filter(Boolean);
    const crumbs = [`<button class="crumb" data-c="0">${Z.esc(this.root.name)}</button>`].concat(rel.map((n, i) => `<span class="muted">/</span><button class="crumb" data-c="${i + 1}">${Z.esc(n)}</button>`)).join('');
    bar.innerHTML = `<div class="crumbs grow">${crumbs}</div><div class="search sp-search">${Z.icon('search')}<input class="input sm" data-sq placeholder="在「${Z.esc(this.root.name)}」里搜索" value="${Z.esc(this.q || '')}" aria-label="搜索文件"></div><button class="btn sm ghost" data-mk>${Z.icon('plus')}新建文件夹</button><button class="btn sm ghost" data-rv>${Z.icon('external')}在资源管理器中打开</button>`;
    Z.$$('[data-c]', bar).forEach((b) => { b.onclick = () => { const k = +b.dataset.c; const sep = this.root.path.includes('\\') ? '\\' : '/'; this.cwd = k ? this.root.path + sep + rel.slice(0, k).join(sep) : this.root.path; this.renderFiles(); }; });
    Z.$('[data-mk]', bar).onclick = async () => { const n = await Z.prompt('新建文件夹', '', '文件夹名称'); if (!n) return; try { await Z.call('space:mkdir', this.cwd, n); this.renderFiles(); } catch (e) { Z.toast(e.message, 'bad'); } };
    Z.$('[data-rv]', bar).onclick = () => Z.call('shell:openPath', this.cwd);
    const sq = Z.$('[data-sq]', bar);
    sq.oninput = () => { clearTimeout(this.sqT); this.sqT = setTimeout(() => { this.q = sq.value.trim(); this.renderFiles().then(() => { const x = Z.$('[data-sq]', this.el); if (x) { x.focus(); x.setSelectionRange(x.value.length, x.value.length); } }); }, 250); };
    this.bindImport(files);
    let list = [];
    try { list = this.q ? await Z.call('space:search', this.root.path, this.q) : await Z.call('space:list', this.cwd); } catch (e) { files.innerHTML = `<div class="msg-error small">${Z.esc(e.message)}</div>`; return; }
    files.innerHTML = list.length ? '' : `<div class="empty small">${this.q ? '没有找到名字里含这个关键字的文件' : '这个文件夹是空的。可以把电脑上的文件直接拖进来'}</div>`;
    for (const f of list) {
      const it = Z.html(`<div class="file-row ${this.sel === f.path ? 'on' : ''}" tabindex="0" title="${Z.esc(f.path)}">${Z.icon(f.dir ? 'folder' : 'file')}<span class="grow ellipsis">${Z.esc(f.name)}${f.rel && f.rel !== f.name ? `<small class="muted fr-rel">${Z.esc(f.rel)}</small>` : ''}</span><span class="small muted">${f.dir ? '' : Z.fmtSize(f.size)}</span><span class="small muted fr-time">${f.mtime ? Z.relTime(f.mtime) : ''}</span><button class="more" data-more aria-label="文件操作">${Z.icon('more')}</button></div>`);
      it.onclick = (e) => { if (e.target.closest('[data-more]')) return; if (f.dir) { this.cwd = f.path; this.sel = null; this.q = ''; this.renderFiles(); } else { this.sel = f.path; Z.$$('.file-row', files).forEach((x) => x.classList.toggle('on', x === it)); this.preview(f); } };
      it.ondblclick = () => { if (!f.dir) Z.call('space:open', f.path); };
      it.onkeydown = (e) => { if (e.key === 'Enter') it.onclick(e); };
      const menu = (anchor) => this.menu(anchor, f);
      Z.$('[data-more]', it).onclick = (e) => { e.stopPropagation(); menu(e.currentTarget); };
      it.oncontextmenu = (e) => { e.preventDefault(); menu({ x: e.clientX, y: e.clientY }); };
      files.appendChild(it);
    }
  },

  /** 把电脑上的文件拖进当前文件夹 */
  bindImport(zone) {
    if (zone.dataset.dropBound) return;
    zone.dataset.dropBound = '1';
    zone.addEventListener('dragover', (e) => { if (![...(e.dataTransfer.types || [])].includes('Files')) return; e.preventDefault(); zone.classList.add('drop-on'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('drop-on'));
    zone.addEventListener('drop', async (e) => {
      if (![...(e.dataTransfer.types || [])].includes('Files')) return;
      e.preventDefault(); zone.classList.remove('drop-on');
      const paths = Array.from(e.dataTransfer.files || []).map((f) => window.zc.pathOf(f)).filter(Boolean);
      if (!paths.length || !this.cwd) return;
      try { const r = await Z.call('space:import', paths, this.cwd); Z.toast(`已复制 ${r.copied.length} 个到「${this.cwd.split(/[\\/]/).pop()}」`, 'ok'); this.q = ''; this.renderFiles(); } catch (err) { Z.toast(err.message, 'bad'); }
    });
  },

  menu(anchor, f) {
    Z.menu(anchor, [
      { label: f.dir ? '打开文件夹' : '用默认程序打开', icon: 'external', run: () => Z.call('space:open', f.path) },
      { label: '在资源管理器中显示', icon: 'folder', run: () => Z.call('space:reveal', f.path) },
      ...(f.dir ? [] : [{ label: '发送到对话', icon: 'chat', run: () => this.toChat(f) }]),
      { label: '重命名', icon: 'edit', run: async () => { const n = await Z.prompt('重命名', f.name, '新名称'); if (!n || n === f.name) return; try { await Z.call('space:rename', f.path, n); this.renderFiles(); } catch (e) { Z.toast(e.message, 'bad'); } } },
      { label: '移动到上一级', icon: 'undo', run: async () => { if (this.cwd === this.root.path) return Z.toast('已经在最上层'); const up = this.cwd.replace(/[\\/][^\\/]+$/, ''); try { await Z.call('space:move', f.path, up); this.renderFiles(); } catch (e) { Z.toast(e.message, 'bad'); } } },
      '-',
      { label: '删除（放进回收站）', icon: 'trash', danger: true, run: async () => { if (!await Z.confirm('删除', `把「${Z.esc(f.name)}」放进回收站？可以在系统回收站里还原。`, { ok: '删除', danger: true })) return; try { await Z.call('space:trash', f.path); Z.toast('已放进回收站'); this.renderFiles(); } catch (e) { Z.toast(e.message, 'bad'); } } },
    ]);
  },

  async preview(f) {
    const box = Z.$('[data-prev]', this.el);
    box.innerHTML = '<div class="live-status small"><span class="spinner"></span>正在读取…</div>';
    try {
      const p = await Z.call('space:preview', f.path);
      const head = `<div class="row" style="gap:6px;margin-bottom:6px"><b class="grow ellipsis">${Z.esc(f.name)}</b><button class="btn sm ghost" data-o>打开</button><button class="btn sm ghost" data-s>发送到对话</button></div>`;
      if (p.kind === 'image') box.innerHTML = head + `<img src="${p.dataUrl}" alt="${Z.esc(f.name)}" style="max-width:100%;border-radius:8px">`;
      else if (p.kind === 'text') box.innerHTML = head + `<pre class="space-pre">${Z.esc(p.text)}${p.truncated ? '\n…（只显示前 64 KB）' : ''}</pre>`;
      else box.innerHTML = head + `<div class="small muted">这个文件不能在这里预览（${Z.fmtSize(p.size)}），可以用默认程序打开。</div>`;
      Z.$('[data-o]', box).onclick = () => Z.call('space:open', f.path);
      Z.$('[data-s]', box).onclick = () => this.toChat(f);
    } catch (e) { box.innerHTML = `<div class="msg-error small">${Z.esc(e.message)}</div>`; }
  },

  /** 把文件路径带到当前对话的输入框里，由 AI 读取 */
  toChat(f) {
    Z.App.go('chat');
    const t = Z.$('[data-input]');
    if (t) { t.value = (t.value ? t.value + '\n' : '') + `请看这个文件：${f.path}`; t.dispatchEvent(new Event('input')); t.focus(); }
  },
};

/* ---------------- 插件：开发工具链、芯片适配包、例程库 / Keil 芯片包（AI 安装的也在这里） ---------------- */
Z.Plugins = {
  el: null,
  filter: 'all',
  mount(container) {
    this.el = Z.html(`<div class="page"><div class="vpage plug-page">
      <div class="page-head"><h1>插件</h1><span class="desc">开发工具和芯片支持。AI 按任务需要安装的也会出现在这里</span></div>
      <div class="plug-filter" role="tablist">${[['all', '全部'], ['installed', '已安装'], ['available', '可安装']].map(([k, n]) => `<button data-f="${k}" role="tab">${n}</button>`).join('')}</div>
      <div class="vbody plug-body" data-pb><div class="live-status small"><span class="spinner"></span>正在检测…</div></div></div></div>`);
    container.appendChild(this.el);
    Z.$$('[data-f]', this.el).forEach((b) => { b.onclick = () => { this.filter = b.dataset.f; this.render(); }; });
    window.zc.on('chippacks:progress', (pr) => { if (this.el && Z.App.page === 'plugins' && (pr.stage === 'done' || pr.stage === 'failed')) this.render(); });
    this.render();
  },
  /** 下载记录里最近一次成功安装的来源（AI / 手动） */
  originOf(log, kind, key) {
    const r = log.find((d) => d.kind === kind && d.status === 'ok' && (d.name === key));
    return r ? { by: r.by, at: r.at } : null;
  },
  card({ icon, name, desc, installed, busy, origin, version, actions, stText }) {
    return `<div class="plug-card ${installed ? 'is-on' : ''}">
      <div class="pc-top"><div class="pc-ic">${Z.icon(icon)}</div><div class="grow pc-main"><div class="pc-name">${Z.esc(name)}</div>
        <div class="pc-meta">${busy ? `<span class="pc-st busy"><span class="spinner"></span>${Z.esc(busy)}</span>` : stText ? `<span class="pc-st ${installed ? 'on' : ''}">${Z.esc(stText)}${version ? ' ' + Z.esc(version) : ''}</span>` : installed ? `<span class="pc-st on">已安装${version ? ' ' + Z.esc(version) : ''}</span>` : '<span class="pc-st">未安装</span>'}${origin ? `<span class="pc-by ${origin.by === 'ai' ? 'ai' : ''}">${origin.by === 'ai' ? Z.icon('sparkles') + 'AI 安装' : '手动安装'} · ${Z.esc(Z.relTime(origin.at))}</span>` : ''}</div></div></div>
      <div class="pc-desc">${Z.esc(desc || '')}</div>
      <div class="pc-act">${actions || ''}</div></div>`;
  },
  async render() {
    Z.$$('[data-f]', this.el).forEach((b) => b.classList.toggle('on', b.dataset.f === this.filter));
    const box = Z.$('[data-pb]', this.el);
    const [deps, packs, log] = await Promise.all([Z.call('deps:list').catch(() => []), Z.call('chippacks:list').catch(() => []), Z.call('hub:downloads').catch(() => [])]);
    const keep = (on) => this.filter === 'all' || (this.filter === 'installed' ? on : !on);
    const tc = deps.filter((d) => keep(!!d.found)).map((d) => {
      const zc = d.found && d.source === 'managed';   // ZCraft 按需装的：可以卸载（随安装包自带的基础组件不卸载）
      const cus = d.found && d.source === 'custom';                                   // 你指定的路径：可以取消指定
      const canAuto = d.auto != null ? !!d.auto : (d.registered || d.kind === 'pip'); // ZCraft 能一键装好（含依赖）：只显示"安装"
      const zcCan = d.kind === 'managed' || d.kind === 'pip';                          // ZCraft 负责安装的类型，只是暂时缺下载登记
      const where = d.found ? (zc ? 'ZCraft 安装' : d.source === 'installer' ? '随 ZCraft 自带（编译 / 下载必需，不能卸载）' : cus ? '你指定的位置' : '电脑上已有（在系统里卸载）') : '';
      const act = d.found
        ? (d.registered && d.reg_version && d.version && d.reg_version !== d.version ? `<button class="btn sm primary" data-up="${Z.esc(d.id)}">更新到 ${Z.esc(d.reg_version)}</button>` : '')
          + (zc ? `<button class="btn sm ghost" data-un="${Z.esc(d.id)}">卸载</button>` : '')
          + (cus ? `<button class="btn sm ghost" data-unpath="${Z.esc(d.id)}">取消指定</button>` : '')
          + (d.path ? `<button class="btn sm ghost icon" data-reveal="${Z.esc(d.path)}" title="打开所在文件夹" aria-label="打开所在文件夹">${Z.icon('folder')}</button>` : '')
        : (canAuto ? `<button class="btn sm primary" data-in="${Z.esc(d.id)}">安装${d.size ? ' · ' + Z.ChipPacks.mb(d.size) : ''}</button>`
          : zcCan ? `<button class="btn sm primary" data-in="${Z.esc(d.id)}" title="${Z.esc(d.why || '')}">安装</button>`
          : (d.homepage ? `<button class="btn sm primary" data-home="${Z.esc(d.homepage)}" title="商业软件 / 需要登录下载，ZCraft 不能代为安装">去官网安装</button>` : ''))
          + (canAuto ? '' : `<button class="btn sm ghost" data-setpath="${Z.esc(d.id)}" title="电脑上已经装了，告诉 ZCraft 在哪里">已安装，指定位置</button>`);
      return { d, html: this.card({
        icon: /python/i.test(d.id) ? 'file' : /keil|c51/i.test(d.id) ? 'hammer' : /stlink|driver|usb/i.test(d.id) ? 'usb' : /ocd|pyocd/i.test(d.id) ? 'zap' : 'wrench',
        name: d.name || d.id,
        desc: d.found ? `${where}：${d.path || ''}` : (canAuto ? 'ZCraft 一键下载安装，不用自己找安装包。' : '') + (d.note || (canAuto ? '' : '需要从官网安装')),
        installed: d.found, busy: d.installing ? '安装中' : '', version: d.version, origin: this.originOf(log, 'toolchain', d.id),
        actions: act + (d.found ? '' : '') + `<button class="btn sm ghost" data-env="${Z.esc(d.id)}">详情</button>`,
      }) };
    });
    const cp = packs.filter((p) => keep(!!p.installed)).map((p) => { const pr = Z.ChipPacks.prog[p.id]; return this.card({
      icon: 'cpu', name: p.name, desc: p.chips, installed: !!p.installed, version: p.installed && p.installed.version,
      busy: pr ? Z.ChipPacks.progText(pr) : '', origin: this.originOf(log, 'chippack', p.id),
      actions: pr ? `<button class="btn sm ghost" data-cpc="${p.id}">取消</button>` : p.installed ? `<button class="btn sm ghost" data-cpu="${p.id}">卸载</button>` : p.can_install ? `<button class="btn sm primary" data-cpi="${p.id}">安装 · ${Z.esc(Z.ChipPacks.mb(p.size))}</button>` : `<span class="small muted">${Z.esc(p.why_not || '')}</span>`,
    }); });
    // 例程库、Keil 芯片包没有单独的状态接口：按安装记录列出最近成功安装的
    const seen = new Set();
    const extra = this.filter === 'available' ? [] : log.filter((d) => (d.kind === 'library' || d.kind === 'pack') && d.status === 'ok' && !seen.has(d.kind + d.name) && seen.add(d.kind + d.name)).slice(0, 24).map((d) => this.card({
      icon: d.kind === 'pack' ? 'package' : 'box', name: d.name, desc: d.kind === 'pack' ? 'Keil 芯片包（装在 Keil 里）' : '例程 / 驱动库（复制进了项目）', installed: true, origin: { by: d.by, at: d.at },
    }));
    // 1.23.0：工程资产——本机沉淀的驱动、没通过的候选
    const al = this.filter === 'all' ? await Z.call('assets:list').catch(() => null) : null;
    const EVN = { hardware: '实机运行', tests: '实机测试', host_test: '电脑上测试', build: '编译通过' };
    const evTags = (e) => Object.keys(EVN).filter((k) => e && e[k]).map((k) => `<span class="tag ok">${EVN[k]}</span>`).join(' ');
    const ac = !al ? [] : [
      ...al.usable.filter((x) => x.trust === 'published').map((x) => this.card({ icon: 'box', name: x.name, desc: (x.desc || '') + (x.limits && x.limits.length ? '　限制：' + x.limits.join('；') : ''), installed: true, stText: '共享资产', version: 'v' + x.version, actions: `<span class="small">${evTags(x.evidence)} <span class="tag info">后台审核发布</span></span>` })),
      ...al.locals.map((x) => this.card({
        icon: 'box', name: x.name, installed: x.status === 'local_reviewed', stText: x.status === 'local_reviewed' ? '本机资产库' : '候选，未通过',
        desc: x.status === 'local_reviewed' ? `本机沉淀${x.project ? '，来自项目「' + x.project + '」' : ''}　${x.files.join('、')}` : '没有通过：' + (x.reasons || []).join('；'),
        actions: x.status === 'local_reviewed'
          ? `<span class="small">${evTags(x.evidence)}</span><span class="grow"></span>`
            + `<button class="btn sm ghost" data-arm="${Z.esc(x.id)}">删除</button>`
          : `<span class="tag warn">候选</span><span class="grow"></span><button class="btn sm ghost" data-arm="${Z.esc(x.id)}">删除记录</button>`,
      })),
    ];
    const sec = (title, sub, cards) => cards.length ? `<section class="plug-sec"><div class="plug-sec-h"><h3>${title}</h3><span>${sub}</span></div><div class="plug-grid">${cards.join('')}</div></section>` : '';
    box.innerHTML = sec('开发工具', '编译、烧录、调试用的工具', tc.map((x) => x.html)) + sec('芯片支持', 'STM32F1 已内置，其他芯片按需安装', cp)
      + (this.filter === 'all' ? `<section class="plug-sec"><div class="plug-sec-h"><h3>工程资产</h3><span>项目里跑通、经过程序检查和独立审查的驱动，只保存在本机；AI 写驱动前会先查这里</span></div>${ac.length ? `<div class="plug-grid">${ac.join('')}</div>` : '<div class="small muted" style="padding:4px 2px 10px">还没有资产。驱动在项目里跑通后，AI 会提议把它沉淀下来。</div>'}</section>` : '')
      + sec('库和芯片包', '按安装记录列出', extra)
      || `<div class="empty">${this.filter === 'installed' ? '还没有安装插件' : '没有可安装的插件'}</div>`;
    const on = (sel, fn) => Z.$$(sel, box).forEach((b) => { b.onclick = () => fn(b); });
    on('[data-in],[data-up]', async (b) => {
      b.disabled = true; b.innerHTML = '<span class="spinner"></span>安装中';
      try { await Z.call('deps:install', b.dataset.in || b.dataset.up); Z.toast('已装好', 'ok'); }
      catch (e) { const m = String(e.message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); Z.toast(/没有登记|缺少下载地址/.test(m) ? m + '。可以先自己安装，再点"已安装，指定位置"。' : m, 'bad', 9000); }
      this.render();
    });
    on('[data-un]', async (b) => { if (!await Z.confirm('卸载', '删除 ZCraft 安装的这个工具，需要时可以重新安装。你自己安装在电脑上的工具不会被删除。', { ok: '卸载', danger: true })) return; const r = await Z.call('deps:uninstall', b.dataset.un).catch((e) => ({ ok: false, message: e.message })); if (r && r.ok === false) Z.toast(r.message || '卸载失败', 'bad'); else Z.toast('已卸载', 'ok'); this.render(); });
    on('[data-unpath]', async (b) => { await Z.call('deps:setPath', b.dataset.unpath, ''); Z.toast('已取消指定的位置', 'ok'); this.render(); });
    on('[data-reveal]', (b) => Z.call('shell:showItem', b.dataset.reveal));
    on('[data-home]', (b) => Z.call('shell:open', b.dataset.home));
    on('[data-setpath]', async (b) => {
      const f = await Z.call('dialog:pickFile', { title: '选择这个工具的程序文件（例如 cppcheck.exe、clang.exe）', filters: [{ name: '程序', extensions: ['exe', 'bat', 'cmd', '*'] }] });
      if (!f) return;
      try { const r = await Z.call('deps:setPath', b.dataset.setpath, f); Z.toast(r && r.found ? `已找到 ${r.version || ''}` : '指定了，但这个文件不能正常运行，请确认选的是程序本身', r && r.found ? 'ok' : 'warn', 5000); } catch (e) { Z.toast(e.message, 'bad'); }
      this.render();
    });
    on('[data-env]', (b) => Z.EnvCenter.open({ focus: b.dataset.env }));
    on('[data-arm]', async (b) => { if (!await Z.confirm('删除', '从这台电脑的资产库删除。已经装进工程的文件不受影响；', { ok: '删除', danger: true })) return; await Z.call('assets:removeLocal', b.dataset.arm); this.render(); });
    on('[data-cpi]', async (b) => { b.disabled = true; const pr = Z.ChipPacks.install(b.dataset.cpi); this.render(); await pr; this.render(); });
    on('[data-cpc]', (b) => Z.call('chippacks:cancel', b.dataset.cpc));
    on('[data-cpu]', async (b) => { if (!await Z.confirm('卸载适配包', '卸载后这类芯片暂时不能编译和下载，需要时可以重新安装。', { ok: '卸载', danger: true })) return; await Z.call('chippacks:uninstall', b.dataset.cpu); this.render(); });
  },
};

/* ---------------- 定时任务 ---------------- */
Z.Sched = {
  el: null,
  W: ['日', '一', '二', '三', '四', '五', '六'],
  mount(container) {
    this.el = Z.html(`<div class="page"><div class="vpage"><div class="page-head"><h1>定时任务</h1><span class="desc">到点自动让 AI 做事，比如每天早上整理项目进度、定时跑一遍测试。需要 ZCraft 开着</span><span class="grow"></span><button class="btn sm primary" data-new>${Z.icon('plus')}新建定时任务</button></div>
      <div class="vbody" style="padding:16px 24px;overflow:auto" data-list></div></div></div>`);
    container.appendChild(this.el);
    Z.$('[data-new]', this.el).onclick = () => this.edit();
    window.zc.on('schedule:ran', () => { if (this.el) this.render(); Z.Chat.refreshList && Z.Chat.refreshList(); });
    this.render();
  },
  async render() {
    const list = await Z.call('sched:list');
    const box = Z.$('[data-list]', this.el);
    if (!list.length) { box.innerHTML = '<div class="empty">还没有定时任务。点右上角"新建定时任务"，写清楚要 AI 做什么、什么时候做。</div>'; return; }
    box.innerHTML = '';
    for (const t of list) {
      const last = (t.runs || [])[0];
      const lastTxt = last ? `${Z.fmtTime(last.at)} ${{ started: '已运行', failed: '失败', skipped: '错过已跳过' }[last.status] || ''}${last.reason === 'missed' && last.status !== 'skipped' ? '（补跑）' : ''}` : '还没运行过';
      const row = Z.html(`<div class="plug-row sched-row"><label class="switch" title="${t.enabled ? '停用' : '启用'}"><input type="checkbox" data-on ${t.enabled ? 'checked' : ''}><span></span></label>
        <div class="grow"><b>${Z.esc(t.name)}</b>${t.createdBy === 'ai' ? `<span class="pc-by ai" style="margin-left:8px">${Z.icon('sparkles')}AI 创建</span>` : ''}<div class="small muted">${Z.esc(t.desc)} · 下次 ${t.nextRun ? Z.fmtTime(t.nextRun) : '—'} · 上次 ${Z.esc(lastTxt)}</div></div>
        <button class="btn sm ghost" data-run>立即运行</button><button class="btn sm ghost" data-hist>记录</button><button class="btn sm ghost" data-ed>编辑</button><button class="btn sm ghost icon" data-del aria-label="删除">${Z.icon('trash')}</button></div>`);
      Z.$('[data-on]', row).onchange = async (e) => { await Z.call('sched:toggle', t.id, e.target.checked); this.render(); };
      Z.$('[data-run]', row).onclick = async () => { const r = await Z.call('sched:runNow', t.id); if (r.chatId) { Z.App.go('chat'); await Z.Chat.refreshList(); Z.Chat.open(r.chatId); } else Z.toast(r.error || '运行失败', 'bad'); };
      Z.$('[data-hist]', row).onclick = () => this.history(t);
      Z.$('[data-ed]', row).onclick = () => this.edit(t);
      Z.$('[data-del]', row).onclick = async () => { if (!await Z.confirm('删除定时任务', `删除「${Z.esc(t.name)}」？已经产生的对话会保留。`, { ok: '删除', danger: true })) return; await Z.call('sched:remove', t.id); this.render(); };
      box.appendChild(row);
    }
  },
  history(t) {
    const rows = (t.runs || []).map((r) => `<div class="plug-row"><span class="grow small">${Z.fmtTime(r.at)} · ${{ manual: '手动', schedule: '按时', missed: '错过后' }[r.reason] || ''} · ${{ started: '已运行', failed: '失败：' + Z.esc(r.error || ''), skipped: '已跳过' }[r.status] || ''}</span>${r.chatId ? `<button class="btn sm ghost" data-c="${Z.esc(r.chatId)}">打开对话</button>` : ''}</div>`).join('') || '<div class="empty small">还没有运行记录</div>';
    const m = Z.modal({ title: '运行记录：' + Z.esc(t.name), body: rows, foot: '<button class="btn" data-x>关闭</button>' });
    Z.$('[data-x]', m.foot).onclick = () => m.close();
    Z.$$('[data-c]', m.body).forEach((b) => { b.onclick = async () => { m.close(); Z.App.go('chat'); await Z.Chat.refreshList(); Z.Chat.open(b.dataset.c); }; });
  },
  edit(t) {
    const s = (t && t.schedule) || { type: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] };
    const pad = (n) => String(n).padStart(2, '0');
    const onceVal = s.at ? (() => { const d = new Date(s.at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; })() : '';
    const projOpts = ['<option value="">不属于项目（新对话）</option>'].concat((Z.App.projects || []).filter((p) => !p.archived).map((p) => `<option value="${Z.esc(p.id)}" ${t && t.projectId === p.id ? 'selected' : ''}>${Z.esc(p.name)}</option>`)).join('');
    const m = Z.modal({
      title: t ? '编辑定时任务' : '新建定时任务',
      body: `<div class="col" style="gap:10px">
        <label class="small">要 AI 做什么<textarea class="input" rows="4" data-p placeholder="例如：编译当前项目并跑一遍单元测试，把失败项整理成清单">${Z.esc((t && t.prompt) || '')}</textarea></label>
        <label class="small">名称（可不填）<input class="input" data-n value="${Z.esc((t && t.name) || '')}"></label>
        <div class="seg" data-type>${[['daily', '每天'], ['weekly', '每周'], ['interval', '间隔'], ['once', '一次']].map(([v, n]) => `<button data-v="${v}" class="${s.type === v ? 'on' : ''}">${n}</button>`).join('')}</div>
        <div data-f-time class="row" style="gap:8px"><span class="small">时间</span><input class="input" type="time" data-time value="${Z.esc(s.time || '09:00')}" style="width:150px"></div>
        <div data-f-days class="row" style="gap:4px">${this.W.map((w, i) => `<button class="chipbtn ${(s.days || []).includes(i) ? 'on' : ''}" data-d="${i}">周${w}</button>`).join('')}</div>
        <div data-f-int class="row" style="gap:8px"><span class="small">每</span><input class="input" type="number" min="15" step="5" data-int value="${s.everyMin || 60}" style="width:90px"><span class="small">分钟（最少 15 分钟）</span></div>
        <div data-f-once class="row" style="gap:8px"><span class="small">运行时间</span><input class="input" type="datetime-local" data-at value="${onceVal}"></div>
        <label class="small">放在哪个项目里<select class="input" data-proj>${projOpts}</select></label>
        <label class="row small" style="gap:6px"><input type="checkbox" data-same ${t && t.chatMode === 'same' ? 'checked' : ''}>每次在同一个对话里继续（不勾选则每次新开一个对话）</label>
        <label class="row small" style="gap:6px"><input type="checkbox" data-ap ${!t || t.autopilot !== false ? 'checked' : ''}>无人值守运行（不提问、自己验收；非危险操作自动允许，危险命令仍然拦截）</label>
        <label class="row small" style="gap:6px"><input type="checkbox" data-miss ${!t || t.missed !== 'skip' ? 'checked' : ''}>电脑关着错过了时间，下次打开 ZCraft 时补跑一次</label>
        <div class="msg-error small hidden" data-err></div></div>`,
      foot: '<button class="btn" data-x>取消</button><button class="btn primary" data-ok>保存</button>',
    });
    let type = s.type;
    const show = () => {
      Z.$('[data-f-time]', m.body).classList.toggle('hidden', !(type === 'daily' || type === 'weekly'));
      Z.$('[data-f-days]', m.body).classList.toggle('hidden', type !== 'weekly');
      Z.$('[data-f-int]', m.body).classList.toggle('hidden', type !== 'interval');
      Z.$('[data-f-once]', m.body).classList.toggle('hidden', type !== 'once');
      Z.$$('[data-type] button', m.body).forEach((b) => b.classList.toggle('on', b.dataset.v === type));
    };
    Z.$$('[data-type] button', m.body).forEach((b) => { b.onclick = () => { type = b.dataset.v; show(); }; });
    Z.$$('[data-d]', m.body).forEach((b) => { b.onclick = () => b.classList.toggle('on'); });
    show();
    Z.$('[data-x]', m.foot).onclick = () => m.close();
    Z.$('[data-ok]', m.foot).onclick = async () => {
      const err = Z.$('[data-err]', m.body);
      const sch = { type };
      if (type === 'daily' || type === 'weekly') sch.time = Z.$('[data-time]', m.body).value || '09:00';
      if (type === 'weekly') sch.days = Z.$$('[data-d].on', m.body).map((b) => +b.dataset.d);
      if (type === 'interval') sch.everyMin = Math.max(15, +Z.$('[data-int]', m.body).value || 60);
      if (type === 'once') sch.at = new Date(Z.$('[data-at]', m.body).value).getTime();
      try {
        await Z.call('sched:save', { id: t && t.id, prompt: Z.$('[data-p]', m.body).value, name: Z.$('[data-n]', m.body).value.trim(), schedule: sch, projectId: Z.$('[data-proj]', m.body).value || null, chatMode: Z.$('[data-same]', m.body).checked ? 'same' : 'new', autopilot: Z.$('[data-ap]', m.body).checked, missed: Z.$('[data-miss]', m.body).checked ? 'run' : 'skip', enabled: t ? t.enabled : true });
        m.close(); this.render(); Z.toast('已保存', 'ok');
      } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
    };
  },
};

/* ---------------- 资源中心：文档、模块库、芯片资料、Keil 芯片包、计算器、下载记录 ---------------- */
Z.Resources = {
  el: null,
  tab: 'docs',
  TABS: [
    ['docs', 'book', '文档', () => Z.Docs],
    ['modules', 'box', '模块库', () => Z.Modules],
    ['chips', 'cpu', '芯片资料', () => Z.Chips],
    ['packs', 'package', 'Keil 芯片包', () => Z.Packs],
    ['tools', 'calc', '计算器', () => Z.Tools],
    ['downloads', 'download', '下载记录', null],
  ],
  hosts: {},
  mount(container) {
    this.el = Z.html(`<div class="page res-page"><div class="res-tabs" role="tablist">${this.TABS.map(([id, ic, n]) => `<button role="tab" data-rt="${id}">${Z.icon(ic)}${n}</button>`).join('')}</div><div class="res-host" data-host style="position:relative;flex:1;min-height:0"></div></div>`);
    container.appendChild(this.el);
    Z.$$('[data-rt]', this.el).forEach((b) => { b.onclick = () => this.show(b.dataset.rt); });
    this.show(this.tab);
  },
  show(id) {
    this.tab = id;
    Z.$$('[data-rt]', this.el).forEach((b) => { b.classList.toggle('on', b.dataset.rt === id); b.setAttribute('aria-selected', b.dataset.rt === id); });
    for (const [k, h] of Object.entries(this.hosts)) h.classList.toggle('hidden', k !== id);
    if (id === 'downloads') return this.downloads();
    if (!this.hosts[id]) {
      const h = Z.html('<div class="page"></div>');
      Z.$('[data-host]', this.el).appendChild(h);
      this.hosts[id] = h;
      this.TABS.find((t) => t[0] === id)[3]().mount(h);
    } else if (id === 'docs' && Z.Docs.el) Z.Docs.render();
  },
  async downloads() {
    let h = this.hosts.downloads;
    if (!h) { h = this.hosts.downloads = Z.html('<div class="page"><div class="vbody" style="padding:16px 24px;overflow:auto" data-dl></div></div>'); Z.$('[data-host]', this.el).appendChild(h); }
    h.classList.remove('hidden');
    const list = await Z.call('hub:downloads');
    const box = Z.$('[data-dl]', h);
    box.innerHTML = `<div class="small muted" style="margin-bottom:10px">AI 和你安装过的工具链、芯片适配包、例程库、Keil 芯片包（最近 500 条）</div>` + (list.length ? list.map((d) => `<div class="plug-row"><span class="tag ${d.status === 'ok' ? 'ok' : d.status === 'failed' ? 'bad' : ''}">${{ ok: '成功', failed: '失败', cancelled: '已取消' }[d.status] || d.status}</span><div class="grow"><b>${Z.esc(d.name)}</b> <span class="small muted">${HUB_KIND[d.kind] || ''}</span>${d.error ? `<div class="small muted">${Z.esc(d.error)}</div>` : ''}</div><span class="small muted">${d.by === 'ai' ? 'AI 安装' : '手动安装'} · ${Z.fmtTime(d.at)}</span></div>`).join('') : '<div class="empty small">还没有下载记录</div>');
  },
  /** 从设置、命令面板等地方跳到资源中心的某个标签 */
  open(tab) { if (tab) this.tab = tab; Z.App.go('resources'); if (this.el) this.show(this.tab); },
};

/* ---------------- 工作区里的串口面板（1.21.0）：AI 用到串口或觉得你需要时自动打开，常用功能都在这里 ---------------- */
Z.SerialMini = {
  box: null,
  lines: [],        // { t, s, dir }
  raw: [],          // { t, bytes, dir }（HEX 视图用）
  partial: { rx: '', tx: '' },
  view: 'text',     // text | hex | plot
  ts: true,
  paused: false,
  filter: '',
  eol: '\r\n',
  hexSend: false,
  loaded: false,
  COLORS: ['#2563eb', '#16a34a', '#d97706', '#db2777'],

  async render(panel) {
    this.box = panel;
    const st = await Z.call('serial:status').catch(() => ({ open: false }));
    const ports = await Z.call('serial:list').catch(() => []);
    const last = Z.App.settings.serialLast || {};
    const open = !!st.open;
    const quick = Z.App.settings.serialQuick || [];
    panel.innerHTML = `<div class="smini">
      <div class="sm-row">
        <select class="input sm grow" data-port ${open ? 'disabled' : ''} aria-label="串口">${ports.length ? ports.map((p) => `<option value="${Z.esc(p.path)}" ${(open ? st.info && st.info.path : last.path) === p.path ? 'selected' : ''}>${Z.esc(p.path)}${p.chip ? ' · ' + Z.esc(p.chip) : ''}</option>`).join('') : '<option value="">没有检测到串口</option>'}</select>
        <select class="input sm" data-baud ${open ? 'disabled' : ''} aria-label="波特率">${[9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600].map((b) => `<option ${(open ? st.info && +st.info.baudRate : +(last.baud || 115200)) === b ? 'selected' : ''}>${b}</option>`).join('')}</select>
        <button class="btn sm ${open ? '' : 'primary'}" data-toggle ${!ports.length && !open ? 'disabled' : ''}>${open ? '关闭' : '打开'}</button>
        <button class="btn sm ghost icon" data-refresh title="刷新串口列表" aria-label="刷新串口列表">${Z.icon('refresh')}</button>
        <button class="btn sm ghost icon" data-expand title="展开完整串口页面（协议解析、触发条件），连接不断开" aria-label="展开完整串口页面">${Z.icon('external')}</button>
      </div>
      <div class="sm-row sm-tools">
        <div class="seg sm-seg" role="tablist">${[['text', '文本'], ['hex', 'HEX'], ['plot', '曲线']].map(([k, n]) => `<button data-v="${k}" class="${this.view === k ? 'on' : ''}">${n}</button>`).join('')}</div>
        <button class="chipbtn ${this.ts ? 'on' : ''}" data-ts title="显示时间戳">时间</button>
        <button class="chipbtn ${this.paused ? 'on' : ''}" data-pause title="暂停滚动（数据照常接收）">${this.paused ? '已暂停' : '暂停'}</button>
        <input class="input sm grow sm-filter" data-filter placeholder="过滤 / 高亮关键字" value="${Z.esc(this.filter)}" aria-label="过滤关键字">
        <button class="btn sm ghost icon" data-save title="保存日志" aria-label="保存日志">${Z.icon('save')}</button>
        <button class="btn sm ghost icon" data-clear title="清空" aria-label="清空">${Z.icon('eraser')}</button>
      </div>
      <div class="sm-view">
        <pre class="smini-log ${this.view === 'plot' ? 'hidden' : ''}" data-log aria-live="polite"></pre>
        <div class="sm-plot ${this.view === 'plot' ? '' : 'hidden'}" data-plotwrap><canvas data-plot></canvas><div class="sm-legend small" data-legend></div></div>
      </div>
      <div class="sm-row sm-stat small muted"><span>${open ? `已打开 ${Z.esc((st.info && st.info.path) || '')} · 接收 ${Z.fmtSize(st.rx || 0)} · 发送 ${Z.fmtSize(st.tx || 0)}` : '串口未打开。AI 需要看串口输出时也会自动打开这里'}</span><span class="grow"></span><button class="link small" data-ai>${Z.icon('sparkles')}让 AI 分析这段输出</button></div>
      <div class="sm-quick">${quick.map((q, i) => `<button class="chipbtn" data-q="${i}" title="${Z.esc(q.text)}（右键删除）" ${open ? '' : 'disabled'}>${Z.esc(q.label)}</button>`).join('')}<button class="chipbtn ghost" data-qadd title="添加常用指令">${Z.icon('plus')}常用指令</button></div>
      <div class="sm-row">
        <input class="input grow" data-tx placeholder="${open ? (this.hexSend ? '输入十六进制，例如 AA 55 01' : '输入要发送的内容，回车发送') : '先打开串口'}" ${open ? '' : 'disabled'}>
        <select class="input sm" data-eol title="行尾" aria-label="行尾" ${this.hexSend ? 'disabled' : ''}>${[['', '无'], ['\n', '\\n'], ['\r\n', '\\r\\n']].map(([v, n]) => `<option value="${Z.esc(v)}" ${this.eol === v ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <label class="chipbtn ${this.hexSend ? 'on' : ''}" title="按十六进制发送"><input type="checkbox" data-hexsend ${this.hexSend ? 'checked' : ''} hidden>HEX</label>
        <button class="btn sm primary" data-send ${open ? '' : 'disabled'}>发送</button>
      </div></div>`;
    if (!this.loaded) {
      const recent = await Z.call('serial:log', 300).catch(() => '');
      const today = new Date(); today.setHours(0, 0, 0, 0);
      for (const l of String(recent || '').split('\n').filter(Boolean)) {
        const m = /^\[(\d\d):(\d\d):(\d\d)\.(\d{3})\] ?(.*)$/.exec(l);
        this.lines.push({ t: m ? today.getTime() + ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4] : Date.now(), s: m ? m[5] : l, dir: 'rx' });
      }
      this.loaded = true;
    }
    const q = (k) => Z.$(k, panel);
    q('[data-refresh]').onclick = () => this.render(panel);
    q('[data-expand]').onclick = () => Z.App.go('serial');
    q('[data-clear]').onclick = async () => { await Z.call('serial:clear').catch(() => {}); this.lines = []; this.raw = []; this.paint(); };
    q('[data-save]').onclick = () => Z.call('dialog:saveText', { name: `串口日志-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.txt`, content: this.lines.map((l) => `${this.fmtT(l.t)} ${l.dir === 'tx' ? '→ ' : ''}${l.s}`).join('\n') }).then((f) => f && Z.toast('已保存', 'ok'));
    q('[data-ai]').onclick = () => { const ta = Z.$('[data-input]', Z.Chat.el); if (ta) { Z.Chat.setInput(ta, `请分析最近的串口输出${this.filter ? `（重点看含"${this.filter}"的行）` : ''}，看看有没有异常，并说明可能的原因。`); ta.focus(); } };
    Z.$$('.sm-seg [data-v]', panel).forEach((b) => { b.onclick = () => { this.view = b.dataset.v; this.render(panel); }; });
    q('[data-ts]').onclick = () => { this.ts = !this.ts; q('[data-ts]').classList.toggle('on', this.ts); this.paint(); };
    q('[data-pause]').onclick = () => { this.paused = !this.paused; const b = q('[data-pause]'); b.classList.toggle('on', this.paused); b.textContent = this.paused ? '已暂停' : '暂停'; if (!this.paused) this.paint(); };
    q('[data-filter]').oninput = (e) => { this.filter = e.target.value; this.paint(); };
    q('[data-toggle]').onclick = async () => {
      try {
        if (open) await Z.call('serial:close');
        else { const o = { path: q('[data-port]').value, baud: +q('[data-baud]').value }; await Z.call('serial:open', o); Z.App.saveSettings({ serialLast: o }); }
      } catch (e) { Z.toast('串口：' + e.message, 'bad', 5000); }
      this.render(panel);
    };
    q('[data-eol]').onchange = (e) => { this.eol = e.target.value; };
    q('[data-hexsend]').onchange = (e) => { this.hexSend = e.target.checked; this.render(panel); };
    const tx = q('[data-tx]');
    const doSend = async (text) => {
      const v = text != null ? text : tx.value;
      if (!v) return;
      try {
        if (this.hexSend && text == null) {
          const hex = v.replace(/0x/gi, '').replace(/[^0-9a-f]/gi, '');
          if (!hex || hex.length % 2) return Z.toast('十六进制格式不对：每个字节两位，例如 AA 55 01', 'warn');
          await Z.call('serial:write', hex, true);
        } else await Z.call('serial:write', v + (text != null ? '\r\n' : this.eol), false);
        if (text == null) tx.value = '';
      } catch (e) { Z.toast(e.message, 'bad'); }
    };
    q('[data-send]').onclick = () => doSend();
    tx.onkeydown = (e) => { if (e.key === 'Enter') doSend(); };
    Z.$$('[data-q]', panel).forEach((b) => {
      const it = quick[+b.dataset.q];
      b.onclick = () => doSend(it.text);
      b.oncontextmenu = async (e) => { e.preventDefault(); if (!await Z.confirm('删除常用指令', `删除「${Z.esc(it.label)}」？`, { ok: '删除', danger: true })) return; const list = (Z.App.settings.serialQuick || []).filter((_, i) => i !== +b.dataset.q); await Z.App.saveSettings({ serialQuick: list }); this.render(panel); };
    });
    q('[data-qadd]').onclick = async () => {
      const text = await Z.prompt('添加常用指令', tx.value || '', '要发送的内容，例如 AT+RST');
      if (!text) return;
      const label = (await Z.prompt('按钮名称', text.slice(0, 10), '显示在按钮上的名字')) || text.slice(0, 10);
      await Z.App.saveSettings({ serialQuick: (Z.App.settings.serialQuick || []).concat([{ label: label.slice(0, 16), text }]).slice(0, 12) });
      this.render(panel);
    };
    this.paint();
  },

  fmtT(t) { const d = new Date(t); return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0'); },

  /** 重画（节流到每帧一次） */
  paint() {
    if (this.paintReq) return;
    this.paintReq = requestAnimationFrame(() => { this.paintReq = null; this.doPaint(); });
  },
  doPaint() {
    const box = this.box && document.body.contains(this.box) ? this.box : null;
    if (!box) return;
    if (this.view === 'plot') return this.drawPlot();
    const log = Z.$('[data-log]', box);
    if (!log) return;
    const f = this.filter.trim().toLowerCase();
    let html;
    if (this.view === 'hex') {
      html = this.raw.slice(-400).map((c) => `<span class="${c.dir === 'tx' ? 'sm-tx' : ''}">${this.ts ? `<span class="sm-t">${this.fmtT(c.t)}</span>` : ''}${c.dir === 'tx' ? '→ ' : ''}${c.bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ')}</span>`).join('\n');
    } else {
      const src = (f ? this.lines.filter((l) => l.s.toLowerCase().includes(f)) : this.lines).slice(-800);
      const hl = (x) => { const e = Z.esc(x); if (!f) return e; const i = x.toLowerCase().indexOf(f); return i < 0 ? e : Z.esc(x.slice(0, i)) + `<mark>${Z.esc(x.slice(i, i + f.length))}</mark>` + Z.esc(x.slice(i + f.length)); };
      html = src.map((l) => `<span class="${l.dir === 'tx' ? 'sm-tx' : /error|fail|fault|错误|失败/i.test(l.s) ? 'sm-err' : ''}">${this.ts ? `<span class="sm-t">${this.fmtT(l.t)}</span>` : ''}${l.dir === 'tx' ? '→ ' : ''}${hl(l.s)}</span>`).join('\n');
      if (!src.length) html = `<span class="muted">${f ? '没有包含这个关键字的行' : '还没有数据'}</span>`;
    }
    log.innerHTML = html;
    if (!this.paused) log.scrollTop = log.scrollHeight;
  },

  /** 曲线：每行里的数字按位置当作一条曲线（最多 4 条、最近 300 个点） */
  drawPlot() {
    const box = this.box;
    const cv = Z.$('[data-plot]', box);
    if (!cv) return;
    const pts = [];
    for (const l of this.lines.slice(-600)) { if (l.dir !== 'rx') continue; const n = (l.s.match(/-?\d+(?:\.\d+)?/g) || []).slice(0, 4).map(Number); if (n.length) pts.push(n); }
    const data = pts.slice(-300);
    const w = cv.clientWidth || 260, h = cv.clientHeight || 180;
    const dpr = window.devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);
    const legend = Z.$('[data-legend]', box);
    if (!data.length) { g.fillStyle = '#94a3b8'; g.font = '12px sans-serif'; g.fillText('串口输出里没有数字可以画', 12, 24); legend.textContent = ''; return; }
    const series = Math.max(...data.map((d) => d.length));
    let min = Infinity, max = -Infinity;
    for (const d of data) for (const v of d) { if (v < min) min = v; if (v > max) max = v; }
    if (min === max) { min -= 1; max += 1; }
    const pad = 6;
    g.strokeStyle = 'rgba(148,163,184,.25)'; g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) { const y = pad + (h - 2 * pad) * i / 4; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    for (let k = 0; k < series; k++) {
      g.strokeStyle = this.COLORS[k]; g.lineWidth = 1.6; g.beginPath();
      let started = false;
      data.forEach((d, i) => { if (d[k] == null) return; const x = data.length < 2 ? w / 2 : i * w / (data.length - 1); const y = h - pad - (d[k] - min) * (h - 2 * pad) / (max - min); if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y); });
      g.stroke();
    }
    const lastV = data[data.length - 1];
    legend.innerHTML = Array.from({ length: series }, (_, k) => `<span><i style="background:${this.COLORS[k]}"></i>第 ${k + 1} 个数 ${lastV[k] != null ? lastV[k] : '—'}</span>`).join('') + `<span class="muted">范围 ${+min.toFixed(3)} ~ ${+max.toFixed(3)}</span>`;
  },

  /** 新数据：收进本地缓存，面板显示时刷新 */
  onData(d, dir = 'rx') {
    const bytes = Array.from(d.data || []);
    const t = d.t || Date.now();
    this.raw.push({ t, bytes, dir });
    if (this.raw.length > 2000) this.raw.splice(0, this.raw.length - 2000);
    const txt = this.partial[dir] + new TextDecoder().decode(new Uint8Array(bytes));
    const parts = txt.split(/\r?\n/);
    this.partial[dir] = parts.pop();
    for (const s of parts) this.lines.push({ t, s, dir });
    if (dir === 'tx' && this.partial.tx) { this.lines.push({ t, s: this.partial.tx, dir }); this.partial.tx = ''; }
    if (this.lines.length > 5000) this.lines.splice(0, this.lines.length - 5000);
    if (this.box && document.body.contains(this.box) && !this.paused) this.paint();
  },
};
