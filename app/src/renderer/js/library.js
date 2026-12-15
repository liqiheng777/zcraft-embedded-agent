/* ================= 模块库 / 芯片包 / 芯片资料 ================= */
'use strict';

/** 验证等级标签（总指令 7.4）：不把没验证过的东西说成"已验证" */
Z.Verify = {
  L: { unverified: ['未验证', ''], host_syntax: ['主机语法检查', ''], host_logic: ['主机逻辑测试', ''], emulated: ['模拟器运行通过', 'brand'], target_build: ['目标编译通过', 'brand'], hardware: ['真机验证通过', 'ok'] },
  tag(v) {
    const [n, c] = this.L[(v && v.level) || 'unverified'] || this.L.unverified;
    return `<span class="tag ${c}" title="${Z.esc((v && v.note) || '尚未做任何验证')}">${n}</span>`;
  },
};

/* ---------------- 模块驱动库 ---------------- */
Z.Modules = {
  el: null,
  tab: 'catalog',
  cat: '全部',
  mcat: '全部',
  q: '',

  mount(container) {
    this.el = Z.html(`<div class="page"><div class="vpage">
      <div class="page-head"><h1>模块库</h1><span class="desc">常用模块的型号、接线和常见问题；有内置驱动的可以一键加入工程，也可以在官方开源库里搜索</span><span class="grow"></span>
        <div class="seg" data-tabs><button data-t="catalog" class="on">全部模块</button><button data-t="builtin">内置驱动</button><button data-t="online">在线搜索</button></div></div>
      <div class="page-body" data-body></div></div></div>`);
    container.appendChild(this.el);
    Z.$$('[data-tabs] button', this.el).forEach((b) => { b.onclick = () => { this.tab = b.dataset.t; Z.$$('[data-tabs] button', this.el).forEach((x) => x.classList.toggle('on', x === b)); this.render(); }; });
    this.render();
  },

  async render() {
    const body = Z.$('[data-body]', this.el);
    body.innerHTML = '';
    if (this.tab === 'online') return this.renderOnline(body);
    if (this.tab === 'catalog') return this.renderCatalog(body);
    const list = await Z.call('drivers:list');
    const cats = ['全部', ...new Set(list.map((d) => d.category))];
    const bar = Z.html(`<div class="filter-bar chips-filter">${cats.map((c) => `<button class="${c === this.cat ? 'on' : ''}">${c}</button>`).join('')}</div>`);
    Z.$$('button', bar).forEach((b) => { b.onclick = () => { this.cat = b.textContent; this.render(); }; });
    body.appendChild(bar);
    const grid = Z.html('<div class="grid-cards"></div>');
    for (const d of list.filter((x) => this.cat === '全部' || x.category === this.cat)) {
      const c = Z.html(`<div class="card dcard"><div class="t">${Z.icon('box')}${Z.esc(d.name)}</div><div class="d">${Z.esc(d.desc)}</div>
        <div class="row" style="flex-wrap:wrap;margin-top:auto">${d.platforms.map((p) => `<span class="tag">${{ HAL: 'STM32 HAL', STD: 'STM32 标准库', C51: '51 单片机' }[p] || p}</span>`).join('')}${Z.Verify.tag(d.verify)}</div></div>`);
      c.onclick = () => this.detail(d);
      grid.appendChild(c);
    }
    body.appendChild(grid);
    body.appendChild(Z.html(`<p class="small muted" style="margin-top:18px">验证等级：<b>未验证</b> → <b>主机语法检查</b>（只在电脑上检查过 C 语法）→ <b>目标编译通过</b> → <b>真机验证通过</b>。目前的驱动都还没有在真实芯片上验证过，接入后请自己测试。<br>所有驱动都基于同一个移植层 <span class="mono">zc_port</span>：在 Keil 的 C/C++ → Define 里写上 <span class="mono">ZC_PLATFORM_HAL</span>、<span class="mono">ZC_PLATFORM_STD</span> 或 <span class="mono">ZC_PLATFORM_C51</span>，再修改每个驱动 .h 文件顶部的"移植区"引脚即可。</p>`));
  },

  /** 1.8.0（任务 09）：全部模块资料，可搜索（中英文、型号、别名），按类别筛选；有驱动 / 只有资料分开标明 */
  async renderCatalog(body) {
    const all = await Z.call('modules:catalog', '');
    const cats = ['全部', ...new Set(all.map((m) => m.category))];
    const top = Z.html(`<div><div class="filter-bar"><div class="search grow" style="max-width:420px">${Z.icon('search')}<input class="input" data-mq placeholder="搜索型号或名称，例如 mpu6050、蓝牙、红外、人体感应、485" value="${Z.esc(this.q)}"></div></div>
      <div class="filter-bar chips-filter">${cats.map((c) => `<button class="${c === this.mcat ? 'on' : ''}">${c}</button>`).join('')}</div><div class="small muted" data-mcount style="margin:-4px 0 10px"></div><div class="grid-cards" data-mgrid></div></div>`);
    body.appendChild(top);
    const grid = Z.$('[data-mgrid]', top);
    const paint = async () => {
      const list = (this.q ? await Z.call('modules:catalog', this.q) : all).filter((m) => this.mcat === '全部' || m.category === this.mcat);
      Z.$('[data-mcount]', top).textContent = `共 ${all.length} 个模块，显示 ${list.length} 个（其中 ${list.filter((m) => m.driver).length} 个有内置驱动，其余只有资料）`;
      grid.innerHTML = '';
      for (const m of list) {
        const c = Z.html(`<div class="card dcard"><div class="t">${Z.icon('box')}${Z.esc(m.name)}</div><div class="d">${Z.esc(m.models)}<br><span class="muted">${Z.esc(m.interface)}</span></div>
          <div class="row" style="flex-wrap:wrap;margin-top:auto"><span class="tag">${Z.esc(m.category)}${m.sub ? ' · ' + Z.esc(m.sub) : ''}</span>${m.driver ? '<span class="tag brand">有内置驱动</span>' : '<span class="tag">只有资料</span>'}</div></div>`);
        c.onclick = () => this.modDetail(m);
        grid.appendChild(c);
      }
      if (!list.length) grid.innerHTML = '<div class="empty">没有找到。可以换个叫法（中文名 / 型号），或到"在线搜索"里找开源库。</div>';
    };
    const qi = Z.$('[data-mq]', top);
    let t = null;
    qi.oninput = () => { clearTimeout(t); t = setTimeout(() => { this.q = qi.value.trim(); paint(); }, 150); };
    Z.$$('.chips-filter button', top).forEach((b) => { b.onclick = () => { this.mcat = b.textContent; Z.$$('.chips-filter button', top).forEach((x) => x.classList.toggle('on', x === b)); paint(); }; });
    paint();
    body.appendChild(Z.html('<p class="small muted" style="margin-top:18px">参数整理自每个条目列出的原厂数据手册，ZCraft 没有对这些器件做真机测试；接线前请按你手上模块的丝印和手册核对。"只有资料"的模块可以让 AI 参考资料帮你写驱动，但没有经过验证。</p>'));
  },

  async modDetail(m) {
    const drv = m.driver ? (await Z.call('drivers:list')).find((d) => d.id === m.driver) : null;
    const md = Z.modal({
      title: m.name, cls: 'wide',
      body: `<div class="hw-sec"><div class="kv"><span>型号</span><span>${Z.esc(m.models)}</span><span>接口</span><span>${Z.esc(m.interface)}</span><span>供电</span><span>${Z.esc(m.supply)}</span><span>电平</span><span>${Z.esc(m.logic)}</span><span>接线</span><span>${Z.esc(m.wiring)}</span><span>适用平台</span><span>${Z.esc(m.platforms)}</span><span>内置驱动</span><span>${drv ? Z.esc(drv.name) + ' ' + Z.Verify.tag(drv.verify) : '没有，只有资料'}</span><span>资料来源</span><span>${Z.esc(m.source)}</span></div></div>
        ${(m.notes || []).length ? `<div class="hw-sec"><b>常见问题</b><ul>${m.notes.map((n) => `<li>${Z.esc(n)}</li>`).join('')}</ul></div>` : ''}
        <div class="small muted">检索词：${Z.esc((m.aliases || []).join('、'))}</div>`,
      foot: `<span class="grow"></span><button class="btn" data-ai>${Z.icon('sparkles')}让 AI 帮我用这个模块</button>${drv ? `<button class="btn primary" data-drv>${Z.icon('download')}查看驱动并加入工程</button>` : ''}`,
    });
    Z.$('[data-ai]', md.el).onclick = () => { md.close(); Z.App.go('chat'); setTimeout(() => { const ta = Z.$('[data-input]'); if (ta) { ta.value = `我要用 ${m.name}（${m.models}），接口 ${m.interface}。请先确认我的主控和接线，再帮我写驱动和测试代码。`; ta.focus(); ta.dispatchEvent(new Event('input')); } }, 200); };
    const b = Z.$('[data-drv]', md.el);
    if (b) b.onclick = () => { md.close(); this.detail(drv); };
  },

  async detail(d) {
    const files = await Z.call('drivers:files', d.id);
    let cur = 0;
    const m = Z.modal({
      title: d.name, cls: 'wide',
      body: `<div class="col">
        <div class="small">${Z.esc(d.desc)}</div>
        <div class="hw-sec"><div class="kv"><span>接线</span><span>${Z.esc(d.wiring)}</span><span>平台</span><span>${d.platforms.join(' / ')}</span><span>依赖</span><span>${d.deps.length ? d.deps.join('、') + '（会一起复制）' : '无'}</span><span>验证</span><span>${Z.Verify.tag(d.verify)} <span class="small muted">${Z.esc((d.verify && d.verify.note) || '尚未做任何验证')}</span></span></div></div>
        <div class="file-tabs" data-ft></div><div class="code-view"><pre><code class="hljs" data-code></code></pre></div></div>`,
      foot: `<button class="btn" data-cp>${Z.icon('copy')}复制当前文件</button><span class="grow"></span><button class="btn" data-ai>${Z.icon('sparkles')}让 AI 帮我接入工程</button><button class="btn primary" data-ins>${Z.icon('download')}复制到项目</button>`,
    });
    const show = () => {
      Z.$('[data-ft]', m.el).innerHTML = files.map((f, i) => `<button class="${i === cur ? 'on' : ''}" data-i="${i}">${Z.esc(f.name)}</button>`).join('');
      Z.$$('[data-ft] button', m.el).forEach((b) => { b.onclick = () => { cur = +b.dataset.i; show(); }; });
      Z.$('[data-code]', m.el).innerHTML = hljs.highlight(files[cur].content, { language: 'c' }).value;
    };
    show();
    Z.$('[data-cp]', m.el).onclick = () => Z.copy(files[cur].content);
    Z.$('[data-ins]', m.el).onclick = async () => {
      const proj = Z.Chat.project();
      let dir = await Z.call('dialog:pickFolder', '选择要放驱动文件的文件夹（建议工程里的 Hardware 文件夹）');
      if (!dir) return;
      const copied = await Z.try('drivers:install', d.id, dir);
      m.close();
      Z.modal({
        title: '已复制到工程', cls: 'narrow',
        body: `<div class="small">已复制 ${copied.length} 个文件：<div class="mono small muted" style="margin:6px 0 12px">${copied.map((f) => Z.esc(f.split(/[\\/]/).pop())).join('<br>')}</div>
          接下来在 Keil 中：<ol style="padding-left:18px;margin:6px 0">
          <li>在工程分组里添加这些 <b>.c</b> 文件</li><li>Options → C/C++ → Include Paths 添加该文件夹</li>
          <li>Options → C/C++ → Define 添加平台宏（如 <span class="mono">ZC_PLATFORM_STD</span>）</li><li>修改 .h 顶部"移植区"的引脚，main 开头调用 <span class="mono">zc_port_init()</span></li></ol>
          ${proj ? '' : '<span class="muted">也可以点击「让 AI 帮我接入工程」自动完成大部分步骤。</span>'}</div>`,
        foot: `<button class="btn" data-ok2>${Z.icon('folder')}打开文件夹</button>`,
      }).el.querySelector('[data-ok2]').onclick = () => Z.call('shell:openPath', dir);
    };
    Z.$('[data-ai]', m.el).onclick = () => {
      m.close();
      Z.Chat.sendFrom(`请把 ZCraft 内置驱动「${d.name}」（id: ${d.id}）接入到我当前的工程：用 driver_install 复制到 Hardware 目录，根据项目的芯片和接线表修改移植区引脚，并告诉我在 Keil 里还需要做哪些设置，最后写一段示例调用代码。`);
    };
  },

  renderOnline(body) {
    body.innerHTML = `
      <div class="filter-bar"><div class="search grow" style="max-width:560px">${Z.icon('search')}<input class="input" data-kw placeholder="输入模块名称，例如 MAX30102、ST7789、INA219、HX711"></div><button class="btn primary" data-go>搜索</button></div>
      <p class="small muted" style="margin:-4px 0 14px">只搜索官方开放的资源：<b>Arduino 官方库索引</b> 和 <b>GitHub 开源仓库</b>。下载后放在项目的 <span class="mono">third_party</span> 文件夹，使用前请注意开源协议；Arduino 库可以让 AI 帮你移植到 STM32 / 51。</p>
      <div data-res></div>`;
    const kw = Z.$('[data-kw]', body);
    const go = async () => {
      const k = kw.value.trim();
      if (!k) return;
      const res = Z.$('[data-res]', body);
      res.innerHTML = `<div class="live-status"><span class="spinner"></span>正在搜索…（第一次使用需要下载 Arduino 库索引，约 10~30 秒）</div>`;
      try {
        const r = await Z.call('online:libs', k);
        res.innerHTML = '';
        if (r.errors.length) res.appendChild(Z.html(`<div class="small muted" style="margin-bottom:8px">${r.errors.map(Z.esc).join('；')}</div>`));
        if (!r.items.length) { res.appendChild(Z.html('<div class="empty">没有找到相关资源，换个关键词试试（例如芯片型号）</div>')); return; }
        const card = Z.html('<div class="card"></div>');
        for (const it of r.items) {
          const row = Z.html(`<div class="lib-item"><div class="grow">
            <div class="t">${Z.esc(it.name)} <span class="tag ${it.source === 'GitHub' ? '' : 'brand'}">${Z.esc(it.source)}</span>${it.stars != null ? `<span class="tag">★ ${it.stars}</span>` : ''}<span class="tag">${Z.esc(it.license)}</span>${it.version && it.source !== 'GitHub' ? `<span class="small muted">v${Z.esc(it.version)}</span>` : ''}</div>
            <div class="d">${Z.esc(it.desc || '（无描述）')}</div>${it.author ? `<div class="small muted">作者：${Z.esc(it.author)}</div>` : ''}
            <div class="progress hidden"><div></div></div></div>
            <div class="col" style="flex:none"><button class="btn sm primary" data-dl>${Z.icon('download')}下载到项目</button>${it.website ? `<button class="btn sm" data-web>${Z.icon('external')}主页</button>` : ''}</div></div>`);
          const web = Z.$('[data-web]', row);
          if (web) web.onclick = () => Z.call('shell:open', it.website);
          Z.$('[data-dl]', row).onclick = async (e) => {
            const p = Z.Chat.project();
            const dir = p ? p.path : await Z.call('dialog:pickFolder', '选择项目文件夹');
            if (!dir) return;
            const btn = e.currentTarget;
            btn.disabled = true;
            const pg = Z.$('.progress', row);
            pg.classList.remove('hidden');
            this.progressKey = it.name;
            this.progressBar = Z.$('div', pg);
            try {
              const r2 = await Z.call('online:installLib', it, dir);
              Z.toast(`已解压到 ${r2.dir}`);
              btn.innerHTML = Z.icon('check') + '已下载';
            } catch (err) {
              Z.toast(err.message, 'bad');
              btn.disabled = false;
            }
          };
          card.appendChild(row);
        }
        res.appendChild(card);
      } catch (e) {
        res.innerHTML = `<div class="msg-error">${Z.esc(e.message)}</div>`;
      }
    };
    Z.$('[data-go]', body).onclick = go;
    kw.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    setTimeout(() => kw.focus(), 50);
  },

  onProgress(p) {
    const set = (bar) => { if (bar) bar.style.width = (p.total ? Math.round(p.got / p.total * 100) : 50) + '%'; };
    if (this.progressKey === p.key) set(this.progressBar);
    if (Z.Packs.progress[p.key]) set(Z.Packs.progress[p.key]);
  },
};

/* ---------------- 芯片包（CMSIS-Pack，任务 11） ---------------- */
Z.Packs = {
  el: null,
  rows: {},      // key → 搜索结果行
  tasks: {},     // key → 下载任务状态

  mount(container) {
    this.el = Z.html(`<div class="page"><div class="vpage">
      <div class="page-head"><h1>芯片包</h1><span class="desc">在线搜索官方 CMSIS-Pack（Arm Cortex-M 芯片的器件支持包），下载可暂停、继续、取消</span></div>
      <div class="page-body">
        <div class="filter-bar"><div class="search grow" style="max-width:560px">${Z.icon('search')}<input class="input" data-kw placeholder="厂商、芯片型号、包名或版本，例如 STM32F103C8、GD32F10x、Keil STM32F4、2.4.1"></div><button class="btn primary" data-go>搜索</button></div>
        <div class="chip-suggest" style="margin:-4px 0 12px">${['STM32F1', 'STM32F4', 'STM32F0', 'STM32G0', 'STM32H7', 'GD32F10x', 'GD32F30x', 'nRF_DeviceFamilyPack', 'CMSIS'].map((k) => `<button data-k="${k}">${k}</button>`).join('')}</div>
        <div data-tasks></div>
        <div data-res><div class="empty">${Z.icon('package')}<br>数据来自 Keil / Arm 官方 CMSIS-Pack 索引。芯片包只适用于 Arm Cortex-M 单片机；STC / 8051 和 ESP32 用的是其他类型的资源，搜索时会说明。<br>下载完成后先校验再解压；装了 Keil 时可以一键交给 Keil Pack Installer。</div></div>
      </div></div></div>`);
    container.appendChild(this.el);
    const kw = Z.$('[data-kw]', this.el);
    const go = () => this.search(kw.value.trim());
    Z.$('[data-go]', this.el).onclick = go;
    kw.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    Z.$$('[data-k]', this.el).forEach((b) => { b.onclick = () => { kw.value = b.dataset.k; go(); }; });
    window.zc.on('packs:task', (t) => { this.tasks[t.key] = t; this.paintTasks(); this.paintRow(t.key); });
    Z.call('packs:tasks').then((l) => { for (const t of l || []) this.tasks[t.key] = t; this.paintTasks(); }).catch(() => {});
  },

  key(p) { return `${p.vendor}.${p.name}.${p.version}`; },

  actions(t) {
    if (!t) return '<button class="btn sm primary" data-a="start">' + Z.icon('download') + '下载</button>';
    switch (t.state) {
      case 'queued': return '<button class="btn sm" data-a="pause">暂停</button><button class="btn sm ghost" data-a="cancel">取消</button>';
      case 'downloading': return '<button class="btn sm" data-a="pause">暂停</button><button class="btn sm ghost" data-a="cancel">取消</button>';
      case 'paused': return '<button class="btn sm primary" data-a="resume">继续</button><button class="btn sm ghost" data-a="cancel">取消</button>';
      case 'failed': return '<button class="btn sm primary" data-a="resume">重试</button><button class="btn sm ghost" data-a="cancel">删除</button>';
      case 'cancelled': return '<button class="btn sm primary" data-a="start">重新下载</button>';
      case 'done': return '<button class="btn sm" data-a="keil">交给 Keil 安装</button><button class="btn sm ghost" data-a="reveal">打开文件夹</button>';
      default: return '';
    }
  },

  status(t) {
    if (!t) return '';
    const pct = t.total ? Math.floor((t.got / t.total) * 100) : 0;
    const bar = ['downloading', 'paused', 'queued'].includes(t.state) ? `<div class="dl-bar" style="margin-top:4px"><i style="width:${pct}%"></i></div>` : '';
    return `<span class="tag ${t.state === 'done' ? 'ok' : t.state === 'failed' ? 'bad' : t.state === 'paused' ? 'warn' : ''}">${Z.esc(t.label)}</span> <span class="small muted">${Z.fmtSize(t.got || 0)}${t.total ? ' / ' + Z.fmtSize(t.total) : ''}${t.note ? ' · ' + Z.esc(t.note) : ''}</span>${t.error ? `<div class="small" style="color:var(--bad)">${Z.esc(t.error)}</div>` : ''}${bar}`;
  },

  bind(box, p, key) {
    Z.$$('[data-a]', box).forEach((b) => {
      b.onclick = async () => {
        const a = b.dataset.a;
        b.disabled = true;
        try {
          const t = this.tasks[key];
          let r;
          if (a === 'start') r = await Z.call('packs:start', p);
          else if (a === 'pause') r = await Z.call('packs:pause', key);
          else if (a === 'resume') r = await Z.call('packs:resume', key);
          else if (a === 'cancel') r = await Z.call('packs:cancel', key);
          else if (a === 'keil') { r = await Z.call('packs:openKeil', t.installedTo ? t.file || '' : ''); Z.toast(r.message, r.opened ? 'ok' : 'warn', 6000); }
          else if (a === 'reveal') await Z.call('packs:reveal', t.installedTo);
          if (r && r.ok === false) Z.toast(r.message, 'warn');
          if (r && r.duplicate) Z.toast('这个包已经在下载了', 'info');
        } catch (e) { Z.toast(e.message, 'bad'); }
        b.disabled = false;
      };
    });
  },

  paintTasks() {
    const box = Z.$('[data-tasks]', this.el);
    if (!box) return;
    const list = Object.values(this.tasks);
    if (!list.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="card" style="margin-bottom:14px"><h3 style="margin:0 0 8px">下载任务</h3>${list.map((t) => `<div class="row" data-tk="${Z.esc(t.key)}" style="gap:10px;padding:6px 0;border-top:1px solid var(--line);align-items:flex-start"><div class="grow"><b>${Z.esc(t.pack.vendor)}.${Z.esc(t.pack.name)}</b> <span class="mono small">${Z.esc(t.pack.version)}</span><div>${this.status(t)}</div></div><div class="row" style="gap:6px">${this.actions(t)}</div></div>`).join('')}</div>`;
    for (const t of list) this.bind(Z.$(`[data-tk="${CSS.escape(t.key)}"]`, box), t.pack, t.key);
  },

  paintRow(key) {
    const tr = this.rows[key];
    if (!tr) return;
    const t = this.tasks[key];
    Z.$('[data-st]', tr).innerHTML = this.status(t);
    Z.$('[data-act]', tr).innerHTML = this.actions(t);
    this.bind(Z.$('[data-act]', tr), tr._pack, key);
  },

  async search(k) {
    const res = Z.$('[data-res]', this.el);
    res.innerHTML = '<div class="live-status"><span class="spinner"></span>正在读取官方索引…</div>';
    this.rows = {};
    try {
      const r = await Z.call('online:packs', k);
      const note = r.note ? `<div class="issue info" style="margin-bottom:10px">${Z.icon('info')}<span>${Z.esc(r.note)}</span></div>` : '';
      if (!r.items.length) { res.innerHTML = note + '<div class="empty">没有找到，换个关键词试试（例如只输入系列：STM32F1，或厂商名：GigaDevice）</div>'; return; }
      res.innerHTML = `${note}<div class="small muted" style="margin-bottom:6px">来源：${Z.esc(r.source)}（共 ${r.total} 个包），找到 ${r.items.length} 个。点"详情"查看适用芯片、依赖和大小。</div>
        <table class="list-table"><thead><tr><th>厂商</th><th>芯片包</th><th>版本</th><th>状态</th><th style="width:170px"></th></tr></thead><tbody></tbody></table>`;
      const tb = Z.$('tbody', res);
      for (const p of r.items) {
        const key = this.key(p);
        const tr = Z.html(`<tr><td>${Z.esc(p.vendor)}</td><td><b>${Z.esc(p.name)}</b>${/DFP$/.test(p.name) ? ' <span class="tag brand">器件支持包</span>' : ''}${p.deprecated ? ' <span class="tag warn">已停止维护</span>' : ''} <a href="#" class="small" data-det>详情</a><div class="small muted" data-detail></div></td><td class="mono">${Z.esc(p.version)}</td><td data-st></td><td data-act></td></tr>`);
        tr._pack = p;
        this.rows[key] = tr;
        Z.$('[data-det]', tr).onclick = async (e) => {
          e.preventDefault();
          const d = Z.$('[data-detail]', tr);
          d.textContent = '正在读取…';
          try {
            const x = await Z.call('packs:detail', p);
            d.innerHTML = `${Z.esc(x.description)}<br>适用：${Z.esc(x.subFamilies.slice(0, 12).join('、') || x.families.join('、') || '—')}（${x.deviceCount} 个型号）${x.requires.length ? '<br>依赖：' + Z.esc(x.requires.join('、')) : ''}<br>大小：${x.size ? Z.fmtSize(x.size) : '服务器没有提供'}${x.rangeSupported === false ? '（服务器未声明支持断点续传）' : ''}${x.date ? ' · 发布于 ' + Z.esc(x.date) : ''}`;
          } catch (err) { d.textContent = '读取详情失败：' + err.message; }
        };
        tb.appendChild(tr);
        this.paintRow(key);
      }
    } catch (e) {
      res.innerHTML = `<div class="msg-error">无法连接官方芯片包索引：${Z.esc(e.message)}。请检查网络，或稍后再试。</div>`;
    }
  },
};

/* ---------------- 芯片资料 ---------------- */
Z.Chips = {
  el: null,
  cur: null,

  async mount(container) {
    this.el = Z.html(`<div class="page"><div class="vpage">
      <div class="page-head"><h1>芯片资料</h1><span class="desc">常用单片机的引脚复用、时钟、下载方式和常见坑；AI 写代码时也会自动参考</span><span class="grow"></span><button class="btn sm" data-selbtn>${Z.icon('list')}芯片选型</button></div>
      <div class="split" style="border-top:1px solid var(--line)"><div class="split-list" data-list></div><div class="split-body" data-doc></div></div></div></div>`);
    container.appendChild(this.el);
    const chips = await Z.call('kb:chips');
    Z.$('[data-selbtn]', this.el).onclick = () => Z.Select.open();
    const list = Z.$('[data-list]', this.el);
    const groups = {};
    for (const c of chips) (groups[c.family] = groups[c.family] || []).push(c);
    for (const [g, arr] of Object.entries(groups)) {
      list.appendChild(Z.html(`<div class="grp">${Z.esc(g)}</div>`));
      for (const c of arr) {
        const it = Z.html(`<div class="it" data-id="${c.id}">${Z.esc(c.name)}<small>${Z.esc(c.core)} · ${Z.esc(c.ide)}</small></div>`);
        it.onclick = () => this.show(c.id);
        list.appendChild(it);
      }
    }
    list.appendChild(Z.html('<div class="grp">通用</div>'));
    for (const [f, n] of [['modules.md', '常用模块速查'], ['keil.md', 'Keil 报错对照表'], ['general.md', '调试排查方法']]) {
      const it = Z.html(`<div class="it" data-id="${f}">${n}</div>`);
      it.onclick = () => this.show(f);
      list.appendChild(it);
    }
    this.show(chips[0].id);
  },

  async show(id) {
    this.cur = id;
    Z.$$('[data-list] .it', this.el).forEach((x) => x.classList.toggle('on', x.dataset.id === id));
    const doc = Z.$('[data-doc]', this.el);
    if (id.endsWith('.md')) {
      doc.innerHTML = `<div class="md">${Z.md(await Z.call('kb:file', id))}</div>`;
    } else {
      const c = await Z.call('kb:chip', id);
      const cap = await Z.call('kb:chipCaps', id).catch(() => null);
      const st = (x, yes) => !x || x.status === 'unsupported' ? `<span class="tag" title="${Z.esc((x && x.note) || '')}">${yes}：不支持</span>` : `<span class="tag ${x.verified === 'real' ? 'ok' : 'warn'}" title="${Z.esc(x.note)}">${yes}：${/gcc|openocd|pyocd/.test(x.backend) ? '内置工具或 Keil' : 'Keil'}${x.verified === 'real' ? '' : '（未真机验证）'}</span>`;
      const capRow = cap ? `<div class="row" style="margin-bottom:10px;flex-wrap:wrap;gap:6px;max-width:900px"><span class="tag ok">有芯片资料</span>${cap.pack ? `<span class="tag">可下载芯片包：${Z.esc(cap.pack)}</span>` : '<span class="tag" title="不是 Arm Cortex-M，不使用 CMSIS-Pack">芯片包：不适用</span>'}${st(cap.build, '编译')}${st(cap.flash, '烧录')}${st(cap.probe_read, '寄存器快照')}<span class="small muted">（${Z.esc(cap.ecosystem)}）</span></div>` : '';
      doc.innerHTML = capRow + `<div class="row" style="margin-bottom:12px;max-width:900px"><span class="tag brand">${Z.esc(c.core)}</span><span class="tag">${Z.esc(c.ide)}</span>${c.pack ? `<span class="tag">Pack：${Z.esc(c.pack)}</span>` : ''}<span class="tag warn" title="${Z.esc((c.verify && c.verify.note) || '')}">资料未逐项核对</span><span class="grow"></span>
        <button class="btn sm" data-doc-link>${Z.icon('external')}官方资料</button><button class="btn sm primary" data-ask>${Z.icon('sparkles')}问 AI</button></div><div class="md">${Z.md(c.markdown)}</div>`;
      Z.$('[data-doc-link]', doc).onclick = () => Z.call('shell:open', c.doc);
      Z.$('[data-ask]', doc).onclick = async () => {
        const q = await Z.prompt(`关于 ${c.name} 想问什么？`, '', '例如：怎么配置 USART2 中断接收？');
        if (q) Z.Chat.sendFrom(`关于 ${c.name}：${q}`);
      };
    }
    doc.scrollTop = 0;
  },
};
