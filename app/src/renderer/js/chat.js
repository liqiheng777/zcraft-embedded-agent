/* ================= 对话页 ================= */
'use strict';

/** 长路径只显示开头的盘符 / 根和最后两级，完整路径放在提示里 */
function shortPath(p) {
  const parts = String(p).split(/[\\/]/).filter(Boolean);
  if (String(p).length <= 44 || parts.length <= 3) return p;
  const sep = String(p).includes('\\') ? '\\' : '/';
  const head = /^[A-Za-z]:$/.test(parts[0]) ? parts[0] : (String(p).startsWith('/') ? '' : parts[0]);
  return `${head}${sep}…${sep}${parts.slice(-2).join(sep)}`;
}

Z.Chat = {
  el: null,
  chats: [],
  currentId: null,
  chat: null,
  projectId: null,          // 侧边栏当前选择的项目（null = 全部）
  live: {},                 // chatId -> 正在生成的状态
  attachments: [],
  showHw: false,
  sideTab: null,
  search: '',

  STAGES: [
    ['analyze', '分析'], ['code', '写代码'], ['build', '编译'], ['flash', '烧录'], ['test', '测试'], ['done', '完成'],
  ],

  mount(container) {
    // 1.21.0：工作区默认收起，按需展开（AI 用到串口 / 调试时自动打开，或点右上角"工作区"）
    this.showHw = !!Z.App.settings.wsOpen;
    this.sideTab = Z.App.settings.sideTab || 'artifacts';
    this.el = Z.html(`<div class="page">
      <aside class="chat-side">
        <div class="top">
          <div class="row new-row" style="gap:4px;align-items:center"><button class="side-row grow" data-new>${Z.icon('edit')}<span class="grow ellipsis" data-newlabel>新建对话</span><span class="kbd-hint">Ctrl N</span></button><button class="btn ghost sm icon hidden" data-newplain title="新建不属于任何项目的普通对话" aria-label="新建普通对话">${Z.icon('chat')}</button></div>
          <div class="search">${Z.icon('search')}<input class="input" placeholder="搜索对话" data-search aria-label="搜索对话"></div>
        </div>
        <div class="chat-list" data-list></div>
      </aside>
      <section class="chat-main" data-main></section>
    </div>`);
    container.appendChild(this.el);
    this.bindDrop(Z.$('[data-main]', this.el));
    this.projectId = Z.App.settings.lastProjectId || null;
    if (this.projectId && !Z.App.projects.find((p) => p.id === this.projectId)) this.projectId = null;
    // 1.23.0：左侧栏和 Codex 一样，项目和普通对话放在同一列；"新建对话"是普通对话，项目里的对话从项目右边的 + 新建
    // 12-10：正在某个项目里聊天时，"新建对话"直接建在这个项目下；旁边的小按钮新建普通对话
    Z.$('[data-new]', this.el).onclick = () => this.newChat();
    Z.$('[data-newplain]', this.el).onclick = () => this.newChat(null);
    document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n' && Z.App.page === 'chat' && !document.querySelector('.modal-mask')) { e.preventDefault(); this.newChat(); } });
    Z.$('[data-search]', this.el).oninput = (e) => { this.search = e.target.value.trim().toLowerCase(); this.renderList(); };
    this.renderProjectSwitch();
    this.refreshList().then(() => {
      const first = this.filtered()[0];
      if (first) this.open(first.id); else this.renderMain();
    });
  },

  project() {
    return Z.App.projects.find((p) => p.id === (this.chat ? this.chat.projectId : this.projectId)) || null;
  },

  /* ---------------- 项目切换 ---------------- */
  renderProjectSwitch() {
    // 1.23.0：顶部的项目切换卡片去掉了（项目直接列在左侧栏里），保留这个函数给旧的调用方
    if (this.el && Z.$('[data-list]', this.el) && this.chats) this.renderList();
  },

  /**
   * 1.17.0 项目选择面板（替代原来的下拉菜单）：
   * 项目多时可以滚动、搜索；每个项目右侧"⋯"（或右键）可以编辑、看项目记忆、打开文件夹、归档、从列表移除；
   * 已归档的项目收在底部"已归档"里；最近用过的项目排在前面；键盘上下键选择、回车进入、Esc 关闭。
   */
  projectMenu(anchor) {
    Z.$$('.menu, .proj-pop').forEach((m) => m.remove());
    const pop = Z.html(`<div class="proj-pop" role="dialog" aria-label="选择项目">
      <div class="pp-head"><input class="input sm grow" data-pp-q placeholder="搜索项目（名称、芯片）" ${Z.App.projects.length > 6 ? '' : 'style="display:none"'}><button class="btn sm primary" data-pp-new>${Z.icon('plus')}新建项目</button></div>
      <div class="pp-list" data-pp-list></div></div>`);
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 388)) + 'px';
    pop.style.top = (r.bottom + 4) + 'px';
    pop.style.maxHeight = Math.max(240, window.innerHeight - r.bottom - 16) + 'px';
    const listEl = Z.$('[data-pp-list]', pop);
    const q = Z.$('[data-pp-q]', pop);
    let showArch = !!(this.project() && this.project().archived);
    let sel = -1;
    const close = () => { pop.remove(); document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', keys, true); };
    const outside = (e) => { if (!pop.contains(e.target) && !e.target.closest('.menu') && !e.target.closest('.modal-mask, .modal')) close(); };
    // 最近用过的排前面（按项目里对话的最后更新时间）
    const lastUsed = {};
    for (const c of this.chats) if (c.projectId) lastUsed[c.projectId] = Math.max(lastUsed[c.projectId] || 0, Z.chatTime(c));
    const order = (a, b) => (lastUsed[b.id] || b.createdAt || 0) - (lastUsed[a.id] || a.createdAt || 0);
    const row = (p, cls = '') => `<div class="pp-item ${cls} ${p && p.id === this.projectId ? 'on' : ''}" data-pp-id="${p ? Z.esc(p.id) : ''}" tabindex="-1">
        <span class="pp-ic">${Z.icon(p ? (p.id === this.projectId ? 'check' : 'cpu') : (this.projectId ? 'list' : 'check'))}</span>
        <span class="grow ellipsis"><span class="pp-name">${Z.esc(p ? p.name : '全部对话')}</span>${p ? `<span class="pp-sub">${Z.esc(p.mcu || '未填写主控')}${p.archived ? ' · 已归档' : ''}</span>` : '<span class="pp-sub">不分项目，显示所有对话</span>'}</span>
        ${p ? `<button class="pp-more" data-pp-more title="编辑、归档、移除">${Z.icon('more')}</button>` : ''}</div>`;
    const paint = () => {
      const kw = (q.value || '').trim().toLowerCase();
      const hit = (p) => !kw || (p.name + ' ' + (p.mcu || '')).toLowerCase().includes(kw);
      const act = Z.App.projects.filter((p) => !p.archived && hit(p)).sort(order);
      const arch = Z.App.projects.filter((p) => p.archived && hit(p)).sort(order);
      let html = kw ? '' : row(null, 'pp-all');
      html += act.map((p) => row(p)).join('');
      if (!act.length && kw) html += '<div class="pp-empty small muted">没有找到匹配的项目</div>';
      if (!Z.App.projects.length) html += '<div class="pp-empty small muted">还没有项目。项目会记住芯片、接线和开发进度，AI 能直接编译、烧录、调试。</div>';
      if (arch.length) {
        html += `<button class="pp-arch-t" data-pp-arch>${Z.icon(showArch || kw ? 'down' : 'right')}已归档（${arch.length}）</button>`;
        if (showArch || kw) html += arch.map((p) => row(p, 'archived')).join('');
      }
      listEl.innerHTML = html;
      sel = -1;
      Z.$$('.pp-item', listEl).forEach((el) => {
        const id = el.dataset.ppId;
        const p = Z.App.projects.find((x) => x.id === id);
        el.onclick = (e) => { if (e.target.closest('[data-pp-more]')) return; close(); this.selectProject(id || null); };
        el.oncontextmenu = (e) => { if (!p) return; e.preventDefault(); this.projectItemMenu({ x: e.clientX, y: e.clientY }, p, () => { paint(); }); };
        const mb = Z.$('[data-pp-more]', el);
        if (mb) mb.onclick = (e) => { e.stopPropagation(); this.projectItemMenu(mb, p, () => { paint(); }); };
      });
      const at = Z.$('[data-pp-arch]', listEl);
      if (at) at.onclick = () => { showArch = !showArch; paint(); };
    };
    const keys = (e) => {
      if (!pop.isConnected) return;
      const items = Z.$$('.pp-item', listEl);
      if (e.key === 'Escape') { if (Z.$('.menu')) return; e.preventDefault(); close(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        sel = Math.max(0, Math.min(items.length - 1, sel + (e.key === 'ArrowDown' ? 1 : -1)));
        items.forEach((x, i) => x.classList.toggle('kb', i === sel));
        if (items[sel]) items[sel].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && sel >= 0 && items[sel]) { e.preventDefault(); items[sel].click(); }
    };
    q.oninput = paint;
    Z.$('[data-pp-new]', pop).onclick = () => { close(); Z.Project.open(); };
    paint();
    const on = Z.$('.pp-item.on', listEl);
    if (on) on.scrollIntoView({ block: 'nearest' });
    setTimeout(() => { document.addEventListener('mousedown', outside, true); document.addEventListener('keydown', keys, true); if (q.style.display !== 'none') q.focus(); }, 0);
    this.projectPop = { close, paint };
  },

  /** 单个项目的操作：编辑、项目记忆、打开文件夹、归档 / 取消归档、从列表移除 */
  projectItemMenu(anchor, p, after) {
    const refresh = async () => { await Z.App.reloadProjects(); this.renderProjectSwitch(); await this.refreshList(); if (after) after(); };
    Z.menu(anchor, [
      { label: '编辑项目档案 / 接线表', icon: 'edit', run: () => { if (this.projectPop) this.projectPop.close(); Z.Project.open(p); } },
      { label: '项目记忆', icon: 'book', run: () => { if (this.projectPop) this.projectPop.close(); Z.Memory.open(p.id); } },
      { label: '打开项目文件夹', icon: 'folder', run: () => Z.call('shell:openPath', p.path) },
      '-',
      p.archived
        ? { label: '取消归档', icon: 'box', run: async () => { await Z.call('projects:archive', p.id, false); Z.toast(`「${p.name}」已取消归档`, 'ok'); await refresh(); } }
        : { label: '归档（开发完了，收起来）', icon: 'box', run: async () => {
          await Z.call('projects:archive', p.id, true);
          if (this.projectId === p.id) this.selectProject(null);
          Z.toast(`「${p.name}」已归档：项目列表和"全部对话"里不再显示，可以在项目列表底部"已归档"里找到`, 'ok', 6000);
          await refresh();
        } },
      { label: '从列表移除', icon: 'trash', danger: true, run: async () => {
        if (!await Z.confirm('从列表移除项目', `只从 ZCraft 的项目列表中移除「${Z.esc(p.name)}」，<b>不会删除电脑上的任何文件</b>（工程代码和项目记忆都还在项目文件夹里，以后可以重新导入）。这个项目的对话会变成不属于任何项目的对话。<br><br>只是开发完了、暂时不用，建议用"归档"。`, { ok: '移除', danger: true })) return;
        await Z.call('projects:remove', p.id);
        if (this.projectId === p.id) this.selectProject(null);
        Z.toast(`已从列表移除「${p.name}」`, 'ok');
        await refresh();
      } },
    ]);
  },

  async selectProject(id, startNew = false) {
    this.projectId = id;
    Z.App.saveSettings({ lastProjectId: id });
    if (id) { const set = new Set(Z.App.settings.openProjects || []); if (!set.has(id)) { set.add(id); Z.App.saveSettings({ openProjects: [...set] }); } }
    this.renderProjectSwitch();
    await this.refreshList();
    // 1.11.0：项目的芯片需要适配包时提示一次
    const proj = id && (Z.App.projects || []).find((p) => p.id === id);
    if (proj && Z.ChipPacks) setTimeout(() => { const host = Z.$('[data-msgs]', this.el); if (host) Z.ChipPacks.hint(proj, host.parentElement); }, 400);
    if (startNew) return this.newChat();
    // 1.23.0：不选项目 = 回到普通对话：打开最近的普通对话，没有就开一个新的普通对话
    const first = id ? this.filtered()[0] : this.chats.filter((c) => !c.projectId && !c.archived).sort((a, b) => Z.chatTime(b) - Z.chatTime(a))[0];
    if (!id && !first) return this.newChat(null);
    if (first) this.open(first.id);
    else { this.currentId = null; this.chat = null; this.renderMain(); }
  },

  /* ---------------- 对话列表 ---------------- */
  // 1.24.0 性能：同时来的多次刷新合并成一次（正在刷新时再要求刷新，只在结束后补一次）
  refreshList() {
    if (this.listBusy) { this.listAgain = true; return this.listBusy; }
    this.listBusy = (async () => {
      try {
        do { this.listAgain = false; this.chats = await Z.call('chats:list'); this.renderList(); } while (this.listAgain);
      } finally { this.listBusy = null; }
    })();
    return this.listBusy;
  },

  /** 1.17.0：对话本身归档了，或者在"全部对话"里属于已归档的项目，都算归档 */
  isArch(c) {
    if (c.archived) return true;
    if (this.projectId || !c.projectId) return false;
    const p = (Z.App.projects || []).find((x) => x.id === c.projectId);
    return !!(p && p.archived);
  },

  filtered() {
    return this.chats.filter((c) => (!this.projectId || c.projectId === this.projectId) && (!this.search || (c.title + ' ' + c.preview).toLowerCase().includes(this.search)) && (this.search || !this.isArch(c) || this.showArchived));
  },

  /** 顶部"新建对话"：在项目里时写明会建在哪个项目下 */
  paintNewRow() {
    const lb = this.el && Z.$('[data-newlabel]', this.el);
    if (!lb) return;
    const p = this.projectId ? (Z.App.projects || []).find((x) => x.id === this.projectId) : null;
    lb.textContent = p ? `新建对话 · ${p.name}` : '新建对话';
    Z.$('[data-new]', this.el).title = p ? `在项目「${p.name}」里新建对话` : '新建普通对话（不属于任何项目）';
    Z.$('[data-newplain]', this.el).classList.toggle('hidden', !p);
  },

  // 1.24.0 丝滑：侧栏重画时保留滚动位置（以前往下翻了之后，任何刷新都会跳回顶部）
  renderList() {
    if (!this.el) return;   // 对话页还没打开（例如正在显示更新提示）时不画
    const list = Z.$('[data-list]', this.el);
    if (!list) return;
    const top = list.scrollTop;
    const box = list.parentElement;
    const top2 = box ? box.scrollTop : 0;
    try { this.renderListNow(); } finally { list.scrollTop = top; if (box) box.scrollTop = top2; this.justOpened = null; }
  },

  renderListNow() {
    const list = Z.$('[data-list]', this.el);
    if (!list) return;
    this.paintNewRow();
    // 有搜索词：平铺显示匹配的对话（对话标题、内容摘要、所属项目名都能搜）
    if (this.search) {
      const pn = (c) => { const p = c.projectId && (Z.App.projects || []).find((x) => x.id === c.projectId); return p ? p.name + ' ' + (p.mcu || '') : ''; };
      const hits = this.chats.filter((c) => (c.title + ' ' + c.preview + ' ' + pn(c)).toLowerCase().includes(this.search)).sort((a, b) => Z.chatTime(b) - Z.chatTime(a));
      list.innerHTML = hits.length ? '<div class="chat-group">搜索结果</div>' : '<div class="empty small">没有找到相关对话</div>';
      for (const c of hits) list.appendChild(this.chatItemEl(c, false, true));
      return;
    }
    return this.renderTree(list);
  },

  chatItemEl(c, indent, showProject) {
    const running = this.live[c.id] && this.live[c.id].running;
    const p = showProject && c.projectId ? (Z.App.projects || []).find((x) => x.id === c.projectId) : null;
    const it = Z.html(`<div class="chat-item ${indent ? 'in-proj' : ''} ${c.id === this.currentId ? 'on' : ''}" title="${Z.esc(c.title + (p ? '　（项目：' + p.name + '）' : ''))}">
      ${running ? '<span class="running"></span>' : c.unread && c.id !== this.currentId ? '<span class="unread-dot" title="有新回复" aria-label="有新回复"></span>' : c.pinned ? Z.icon('pin', 'pin') : ''}
      <span class="grow ellipsis">${Z.esc(c.title)}</span>
      ${p ? `<span class="ci-proj small muted ellipsis">${Z.esc(p.name)}</span>` : ''}
      <span class="ci-time small muted">${Z.relTime ? Z.relTime(Z.chatTime(c)) : ''}</span>
      <button class="more" data-more aria-label="更多操作">${Z.icon('more')}</button></div>`);
    it.onclick = (e) => {
      if (e.target.closest('[data-more]')) return;
      // 1.24.0 丝滑：先把点到的这一行高亮（读取对话要几十毫秒，以前要等读完才有反应）
      const list = it.closest('[data-list]');
      if (list) list.querySelectorAll('.chat-item.on, .proj-row.on').forEach((x) => x.classList.remove('on'));
      it.classList.add('on');
      this.open(c.id);
    };
    Z.$('[data-more]', it).onclick = (e) => { e.stopPropagation(); this.chatMenu(e.currentTarget, c); };
    it.oncontextmenu = (e) => { e.preventDefault(); this.chatMenu({ x: e.clientX, y: e.clientY }, c); };
    return it;
  },

  /**
   * 1.23.0：和 Codex 一样的一列式左侧栏：
   *   置顶（只放不属于项目的置顶对话）→ 项目（每个项目可展开，下面是它的对话，置顶的排前面）→ 最近（所有对话按时间，项目里的对话也在这里）
   * 项目里的对话只出现在"项目"和"最近"里；普通对话出现在"最近"（置顶的在"置顶"）。已归档的收在最下面。
   */
  renderTree(list) {
    list.innerHTML = '';
    const open = new Set(Z.App.settings.openProjects || []);
    if (this.chat && this.chat.projectId) open.add(this.chat.projectId);
    if (this.projectId) open.add(this.projectId);
    const projects = Z.App.projects || [];
    const archivedProj = new Set(projects.filter((p) => p.archived).map((p) => p.id));
    const isArch = (c) => c.archived || (c.projectId && archivedProj.has(c.projectId));
    // 还没发过消息的空白新对话不占列表（当前打开的除外），和 Codex 的"暂无聊天"一样
    const live = this.chats.filter((c) => !isArch(c) && (c.id === this.currentId || c.preview || c.title !== '新对话'));
    const byTime = (a, b) => Z.chatTime(b) - Z.chatTime(a);
    // 当前选中的项目已归档：提示条 + 仍然显示这个项目
    const cur = this.projectId ? projects.find((p) => p.id === this.projectId) : null;
    if (cur && cur.archived) {
      const b = Z.html(`<div class="proj-arch-bar small">${Z.icon('box')}<span class="grow">「${Z.esc(cur.name)}」已归档</span><button class="btn ghost sm" data-unarch>取消归档</button></div>`);
      Z.$('[data-unarch]', b).onclick = async () => { await Z.call('projects:archive', cur.id, false); await Z.App.reloadProjects(); this.renderList(); Z.toast('已取消归档', 'ok'); };
      list.appendChild(b);
    }
    // 置顶：只放不属于项目的置顶对话
    const pinned = live.filter((c) => c.pinned && !c.projectId).sort(byTime);
    if (pinned.length) {
      list.appendChild(Z.html('<div class="chat-group">置顶</div>'));
      for (const c of pinned) list.appendChild(this.chatItemEl(c, false));
    }
    // 项目
    // 1.24.0：项目顺序固定（新建的在最上面），点项目、在项目里聊天都不会改变顺序，侧栏不再跳动（参考 Codex / Claude）
    const shown = projects.filter((p) => !p.archived || p.id === this.projectId).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const head = Z.html(`<div class="chat-group row" style="justify-content:space-between;align-items:center"><span>项目</span><span class="row" style="gap:2px">
      <button class="btn ghost sm icon" data-proj title="所有项目（搜索、归档、移除）" aria-label="所有项目">${Z.icon('list')}</button>
      <button class="btn ghost sm icon" data-newproj title="新建项目" aria-label="新建项目">${Z.icon('plus')}</button></span></div>`);
    Z.$('[data-newproj]', head).onclick = () => Z.Project.open();
    Z.$('[data-proj]', head).onclick = (e) => this.projectMenu(e.currentTarget);
    list.appendChild(head);
    if (!shown.length) list.appendChild(Z.html('<div class="small muted" style="padding:4px 12px 8px">还没有项目。点上面的 + 新建，或在对话里说"转成项目"。</div>'));
    const blankHere = (p) => this.chat && this.chat.projectId === p.id && !(this.chat.messages || []).length;
    for (const p of shown) {
      const isOpen = open.has(p.id);
      const chats = live.filter((c) => c.projectId === p.id).concat(p.archived ? this.chats.filter((c) => c.projectId === p.id && !c.archived) : []).sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || byTime(a, b));
      const ph = Z.html(`<div class="proj-row ${isOpen ? 'open' : ''} ${blankHere(p) ? 'on' : ''}" title="${Z.esc((p.mcu || '未填写主控') + '　' + (p.path || ''))}">
        <button class="pr-chev" data-chev aria-expanded="${isOpen}" aria-label="${isOpen ? '收起' : '展开'}">${Z.icon('right')}</button>
        <span class="pr-main" data-popen role="button" tabindex="0">${Z.icon(isOpen ? 'folderopen' : 'folder')}<span class="grow ellipsis pr-name">${Z.esc(p.name)}</span>${!isOpen && chats.some((c) => c.unread && c.id !== this.currentId) ? '<span class="unread-dot" title="项目里有新回复" aria-label="项目里有新回复"></span>' : ''}${p.archived ? '<span class="tag">已归档</span>' : ''}</span>
        <button class="btn ghost sm icon pr-new" data-pnew title="在这个项目里新建对话" aria-label="在这个项目里新建对话">${Z.icon('plus')}</button>
        <button class="more" data-pmore aria-label="项目操作">${Z.icon('more')}</button></div>`);
      const setOpen = (on) => {
        const set = new Set(Z.App.settings.openProjects || []);
        if (on) set.add(p.id); else set.delete(p.id);
        return Z.App.saveSettings({ openProjects: [...set] });
      };
      Z.$('[data-chev]', ph).onclick = (e) => {
        e.stopPropagation();
        if (isOpen && (this.projectId === p.id)) this.projectId = null;
        // 1.24.0 丝滑：箭头先在原来的行上转过去（CSS 过渡），再重画列表；刚展开的项目，下面的对话淡入
        ph.classList.toggle('open', !isOpen);
        Z.$('[data-chev]', ph).setAttribute('aria-expanded', String(!isOpen));
        if (!isOpen) this.justOpened = p.id;
        Promise.all([setOpen(!isOpen), new Promise((r) => setTimeout(r, 140))]).then(() => { if (!isOpen) this.justOpened = p.id; this.renderList(); });
      };
      // 点项目名：进入这个项目（新对话开场页："准备好继续「项目」了吗？"），同时展开
      const enter = () => this.selectProject(p.id, true);
      Z.$('[data-popen]', ph).onclick = enter;
      Z.$('[data-popen]', ph).onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); enter(); } };
      Z.$('[data-pnew]', ph).onclick = (e) => { e.stopPropagation(); this.selectProject(p.id, true); };
      Z.$('[data-pmore]', ph).onclick = (e) => { e.stopPropagation(); this.projectRowMenu(e.currentTarget, p); };
      ph.oncontextmenu = (e) => { e.preventDefault(); this.projectRowMenu({ x: e.clientX, y: e.clientY }, p); };
      list.appendChild(ph);
      if (isOpen) {
        if (!chats.length) list.appendChild(Z.html('<div class="small muted in-proj pr-empty">暂无对话</div>'));
        const enter = this.justOpened === p.id;
        chats.slice(0, 50).forEach((c, i) => { const it = this.chatItemEl(c, true); if (enter) { it.classList.add('enter'); it.style.animationDelay = Math.min(i, 8) * 18 + 'ms'; } list.appendChild(it); });
      }
    }
    // 最近：只放不属于任何项目的普通对话（1.24.1 按用户要求：项目里的对话、转成项目的对话只在项目下面出现）；置顶的普通对话已经在上面
    const recent = live.filter((c) => !c.projectId && !c.pinned).sort(byTime);
    list.appendChild(Z.html('<div class="chat-group">最近</div>'));
    if (!recent.length) list.appendChild(Z.html('<div class="small muted" style="padding:4px 12px 8px">还没有普通对话</div>'));
    for (const c of recent.slice(0, this.recentMore ? 500 : 40)) list.appendChild(this.chatItemEl(c, false, true));
    if (recent.length > 40) {
      const m = Z.html(`<button class="btn ghost sm arch-toggle">${this.recentMore ? '收起' : `显示更多（共 ${recent.length} 个）`}</button>`);
      m.onclick = () => { this.recentMore = !this.recentMore; this.renderList(); };
      list.appendChild(m);
    }
    // 当前打开的已归档项目，它的（没单独归档的）对话已经显示在项目行下面，不重复放进"已归档"
    const arch = this.chats.filter((c) => isArch(c) && !(!c.archived && c.projectId && c.projectId === this.projectId));
    if (arch.length) {
      const t = Z.html(`<button class="btn ghost sm arch-toggle">${Z.icon('box')}${this.showArchived ? '隐藏' : '显示'}已归档的对话（${arch.length}）</button>`);
      t.onclick = () => { this.showArchived = !this.showArchived; this.renderList(); };
      list.appendChild(t);
      if (this.showArchived) for (const c of arch.sort(byTime)) list.appendChild(this.chatItemEl(c, false, true));
    }
  },

  projectRowMenu(anchor, p) {
    const refresh = async () => { await Z.App.reloadProjects(); await this.refreshList(); };
    Z.menu(anchor, [
      { label: '在这个项目里新建对话', icon: 'plus', run: () => this.selectProject(p.id, true) },
      { label: '项目设置（档案 / 接线表）', icon: 'settings', run: () => Z.Project.open(p) },
      { label: '长期授权…', icon: 'shield', run: () => this.projectGrantsDialog(p) },
      { label: '项目记忆', icon: 'book', run: () => Z.Memory.open(p.id) },
      { label: '打开项目文件夹', icon: 'folder', run: () => Z.call('shell:openPath', p.path) },
      '-',
      p.archived
        ? { label: '取消归档', icon: 'box', run: async () => { await Z.call('projects:archive', p.id, false); Z.toast(`「${p.name}」已取消归档`, 'ok'); await refresh(); } }
        : { label: '归档（开发完了，收起来）', icon: 'box', run: async () => { await Z.call('projects:archive', p.id, true); if (this.projectId === p.id) this.projectId = null; Z.toast(`「${p.name}」已归档：可以在"所有项目"底部的"已归档"里找到`, 'ok', 6000); await refresh(); } },
      { label: '从列表移除', icon: 'trash', danger: true, run: async () => {
        if (!await Z.confirm('从列表移除项目', `只从 ZCraft 的项目列表中移除「${Z.esc(p.name)}」，<b>不会删除电脑上的任何文件</b>（工程代码和项目记忆都还在项目文件夹里，以后可以重新导入）。这个项目的对话会变成不属于任何项目的对话。<br><br>只是开发完了、暂时不用，建议用"归档"。`, { ok: '移除', danger: true })) return;
        await Z.call('projects:remove', p.id);
        if (this.projectId === p.id) this.projectId = null;
        Z.toast(`已从列表移除「${p.name}」`, 'ok');
        await refresh();
      } },
    ]);
  },

  chatMenu(anchor, c) {
    Z.menu(anchor, [
      { label: c.pinned ? '取消置顶' : '置顶', icon: 'pin', run: async () => { await Z.call('chats:update', c.id, { pinned: !c.pinned }); this.refreshList(); } },
      { label: '重命名', icon: 'edit', run: () => this.rename(c.id, c.title) },
      { label: '移动到项目…', icon: 'folder', run: () => this.moveChat(c) },
      { label: c.archived ? '取消归档' : '归档', icon: 'box', run: async () => { await Z.call('chats:update', c.id, { archived: !c.archived }); Z.toast(c.archived ? '已取消归档' : '已归档，可在列表底部"显示已归档的对话"中找到'); this.refreshList(); } },
      '-',
      { label: '删除对话', icon: 'trash', danger: true, run: async () => {
        if (!await Z.confirm('删除对话', `确定删除「${Z.esc(c.title)}」？删除后无法恢复（不会影响项目文件）。`, { ok: '删除', danger: true })) return;
        await Z.call('chats:delete', c.id);
        if (c.id === this.currentId) { this.currentId = null; this.chat = null; }
        await this.refreshList();
        const f = this.filtered()[0];
        if (!this.currentId && f) this.open(f.id); else this.renderMain();
      } },
    ]);
  },

  /** 1.12.0 把对话移动到某个项目（或移出项目） */
  async moveChat(c) {
    const cur = c.projectId || '';
    const projects = (Z.App.projects || []).filter((p) => !p.archived || p.id === cur);
    const opts = [...(cur ? [] : [{ id: '__new', name: '新建项目并移入', sub: 'AI 根据对话内容起名，项目文件夹用这个对话的工作目录' }]), { id: '', name: '不属于任何项目', sub: '普通对话，没有项目记忆' }, ...projects.map((p) => ({ id: p.id, name: p.name, sub: [p.mcu, p.path].filter(Boolean).join(' · ') }))];
    const m = Z.modal({
      title: '移动对话到项目', cls: 'narrow',
      body: `<div class="small muted" style="margin-bottom:10px">「${Z.esc(c.title)}」移动后，AI 会使用目标项目的芯片、接线、要求和项目记忆；对话记录完整保留，下一条消息在新的会话中继续，并带上之前的对话节选。这个对话之前的授权（"本次会话都允许"、烧录次数）会清除。</div>
        <div class="move-list">${opts.map((o) => `<label class="move-opt ${o.id === cur ? 'cur' : ''}"><input type="radio" name="mv" value="${Z.esc(o.id)}" ${o.id === cur ? 'checked disabled' : ''}><span><b>${Z.esc(o.name)}</b>${o.id === cur ? ' <span class="tag">当前</span>' : ''}<span class="small muted" style="display:block">${Z.esc(o.sub)}</span></span></label>`).join('')}</div>
        `,
      foot: '<button class="btn" data-c>取消</button><button class="btn primary" data-ok>移动</button>',
    });
    Z.$('[data-c]', m.el).onclick = () => m.close();
    Z.$('[data-ok]', m.el).onclick = async () => {
      const sel = Z.$('input[name=mv]:checked:not(:disabled)', m.el);
      if (!sel) return Z.toast('请选择要移动到的项目', 'warn');
      if (sel.value === '__new') {
        const r2 = await Z.try('chats:toProject', c.id);
        if (!r2) return;
        m.close();
        Z.toast(`已新建项目「${r2.project.name}」并把对话移进去`, 'ok', 4000);
        await Z.App.reloadProjects();
        await this.refreshList();
        if (this.chat && this.chat.id === c.id) { this.chat = await Z.call('chats:get', c.id); this.renderMain(); }
        return;
      }
      const r = await Z.try('chats:move', c.id, sel.value || null);
      if (!r) return;
      m.close();
      Z.toast(`已移动到「${r.to}」`, 'ok', 3500);
      // 侧边栏正在按项目筛选时，切到目标项目并打开这个对话
      if (this.projectId !== (sel.value || null) && this.projectId) { this.projectId = sel.value || null; Z.App.saveSettings({ lastProjectId: this.projectId }); this.renderProjectSwitch(); }
      await this.refreshList();
      if (c.id === this.currentId || this.chat && this.chat.id === c.id) { this.chat = await Z.call('chats:get', c.id); this.renderMain(); }
    };
  },

  async rename(id, title) {
    const t = await Z.prompt('重命名对话', title);
    if (!t) return;
    await Z.call('chats:update', id, { title: t });
    if (this.chat && this.chat.id === id) { this.chat.title = t; this.renderHead(); }
    this.refreshList();
  },

  async newChat(projectId) {
    // 1.23.0：顶部"新建对话"传 null = 普通对话；不传 = 沿用当前项目（项目里的 +、selectProject 用）
    if (projectId !== undefined) { this.projectId = projectId; Z.App.saveSettings({ lastProjectId: projectId }); }
    // 已经是空白新对话时不重复创建
    if (this.chat && !this.chat.messages.length && !this.live[this.chat.id] && (this.chat.projectId || null) === (this.projectId || null)) {
      this.renderList();
      Z.$('textarea', this.el) && Z.$('textarea', this.el).focus();
      return;
    }
    const c = await Z.call('chats:new', this.projectId);
    await this.refreshList();
    await this.open(c.id);
  },

  async open(id) {
    if (this.chat && this.chat.id !== id && (this.chat.turnsSinceSummary || 0) > 0) Z.call('engine:summarize', this.chat.id).catch(() => {});
    this.currentId = id;
    this.chat = await Z.call('chats:get', id);
    if (this.chat && this.chat.unread) { this.chat.unread = false; Z.call('chats:update', id, { unread: false }).catch(() => {}); const li = (this.chats || []).find((x) => x.id === id); if (li) li.unread = false; }
    // 1.23.0：打开哪个对话，当前项目就跟着变（普通对话 = 不在项目里）
    if ((this.chat.projectId || null) !== (this.projectId || null)) { this.projectId = this.chat.projectId || null; Z.App.saveSettings({ lastProjectId: this.projectId }); }
    this.attachments = [];
    this.taskMap = {};   // 1.20.0：切换对话时清掉上一个对话的任务，避免右侧工作区显示旧内容
    this.renderList();
    this.renderMain();
    // 1.24.0 丝滑：切换对话时内容淡入（只在切换时，回复结束重画时不播放）
    const inner = Z.$('[data-inner]', this.el);
    if (inner) { inner.classList.remove('swap'); void inner.offsetWidth; inner.classList.add('swap'); }
  },

  /* ---------------- 主区域 ---------------- */
  /** 读取当前项目待确认的 AI 提议数量（显示在标题栏按钮上） */
  async refreshMem() {
    const p = this.project();
    this.pendingMem = 0;
    if (p) {
      try {
        const d = await Z.call('context:get', p.id);
        this.pendingMem = d.ctx.proposals.filter((x) => x.status === 'pending').length;
      } catch { /* 项目文件夹不存在等情况 */ }
    }
    this.renderHead();
  },

  renderMain() {
    const main = Z.$('[data-main]', this.el);
    main.innerHTML = `
      <div class="chat-head" data-head></div>
      <div class="chat-body">
        <div class="grow" style="display:flex;flex-direction:column;min-width:0">
          <div class="messages" data-msgs><div class="messages-inner" data-inner></div></div>
          <div class="composer-wrap" data-composer></div>
        </div>
        <div class="side-split ${this.showHw ? '' : 'hidden'}" data-split role="separator" aria-orientation="vertical" tabindex="0" title="拖动调整宽度，双击恢复默认"></div>
        <aside class="hw-panel side-panel ${this.showHw ? '' : 'hidden'}" data-side style="width:${this.sideWidth()}px">
          <div class="side-tabs" data-stabs></div>
          <div class="side-body" data-hw></div>
        </aside>
      </div>`;
    this.renderHead();
    this.renderMessages();
    this.renderComposer();
    this.bindSide();
    if (this.showHw) this.renderSide();
    this.refreshMem();
  },

  /* ---------------- 右侧工作面板：成果 / 硬件（总指令 4.6） ---------------- */
  /* 1.15.0：工作面板和聊天区之间的分隔条可以左右拖动调整宽度（参考 Claude）：
     拖动时实时变化；宽度记住；双击恢复默认；键盘左右键微调；聊天区和面板各有最小宽度，窗口变窄时自动收缩 */
  SIDE_DEFAULT: 300, SIDE_MIN: 260, CHAT_MIN: 380,
  sideWidth() {
    const w = Number(Z.App.settings.sidePanelWidth) || this.SIDE_DEFAULT;
    return this.clampSide(w);
  },
  clampSide(w) {
    const body = this.el && Z.$('.chat-body', this.el);
    const total = body && body.clientWidth ? body.clientWidth : (window.innerWidth - 272);
    const max = Math.max(this.SIDE_MIN, total - this.CHAT_MIN);
    return Math.round(Math.min(max, Math.max(this.SIDE_MIN, w)));
  },
  setSideWidth(w, save) {
    const side = Z.$('[data-side]', this.el);
    if (!side) return;
    const v = this.clampSide(w);
    side.style.width = v + 'px';
    if (save) Z.App.saveSettings({ sidePanelWidth: v });
    return v;
  },
  bindSplit() {
    const split = Z.$('[data-split]', this.el);
    const side = Z.$('[data-side]', this.el);
    if (!split || !side) return;
    split.onpointerdown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      split.setPointerCapture(e.pointerId);
      const startX = e.clientX, startW = side.getBoundingClientRect().width;
      document.body.classList.add('resizing-x');
      split.classList.add('drag');
      const move = (ev) => this.setSideWidth(startW + (startX - ev.clientX), false);
      const up = (ev) => {
        split.releasePointerCapture(ev.pointerId);
        split.removeEventListener('pointermove', move);
        split.removeEventListener('pointerup', up);
        split.removeEventListener('pointercancel', up);
        document.body.classList.remove('resizing-x');
        split.classList.remove('drag');
        this.setSideWidth(side.getBoundingClientRect().width, true);
      };
      split.addEventListener('pointermove', move);
      split.addEventListener('pointerup', up);
      split.addEventListener('pointercancel', up);
    };
    split.ondblclick = () => this.setSideWidth(this.SIDE_DEFAULT, true);
    split.onkeydown = (e) => {
      const step = e.shiftKey ? 64 : 16;
      if (e.key === 'ArrowLeft') { e.preventDefault(); this.setSideWidth(side.getBoundingClientRect().width + step, true); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); this.setSideWidth(side.getBoundingClientRect().width - step, true); }
    };
    if (!this.splitResizeBound) {
      this.splitResizeBound = true;
      window.addEventListener('resize', () => { if (this.showHw && Z.$('[data-side]', this.el)) this.setSideWidth(Number(Z.App.settings.sidePanelWidth) || this.SIDE_DEFAULT, false); });
    }
  },

  /** 1.21.0：工作区标签。前两个固定显示，当前选中的其他标签排第三，其余收进"更多"，标签行不会被挤压 */
  SIDE_TABS: [['artifacts', 'file', '工作成果'], ['files', 'folder', '文件'], ['serial', 'serial', '串口'], ['hardware', 'usb', '硬件'], ['debug', 'cpu', '调试'], ['logic', 'wave', '逻辑分析'], ['diag', 'activity', '故障诊断'], ['tests', 'check', '测试中心']],
  /** 1.21.0：工作区像浏览器标签页——打开的面板才有标签，每个标签都能关掉；"+" 打开其他面板；全部关掉就收起工作区 */
  openTabs: {},
  tabsOf(chatId) {
    const k = chatId || 'new';
    if (!this.openTabs[k]) this.openTabs[k] = ['artifacts'];
    return this.openTabs[k];
  },
  paintSideTabs() {
    const bar = Z.$('[data-stabs]', this.el);
    if (!bar) return;
    const cid = this.chat ? this.chat.id : null;
    const tabs = this.tabsOf(cid);
    const cur = this.sideTab || 'artifacts';
    if (!tabs.includes(cur)) tabs.push(cur);
    const shown = tabs.map((id) => this.SIDE_TABS.find((t) => t[0] === id)).filter(Boolean);
    const rest = this.SIDE_TABS.filter((t) => !tabs.includes(t[0]));
    bar.innerHTML = `<div class="stab-list" role="tablist">${shown.map(([id, ic, n]) => `<div class="stab ${id === cur ? 'on' : ''}" role="tab" aria-selected="${id === cur}"><button class="stab-b ${id === cur ? 'on' : ''}" data-st="${id}">${Z.icon(ic)}<span>${n}</span></button><button class="stab-x" data-stx="${id}" title="关闭${n}" aria-label="关闭${n}">${Z.icon('x')}</button></div>`).join('')}</div>`
      + `${rest.length ? `<button class="side-more" data-smore title="打开面板：${rest.map((t) => t[2]).join('、')}" aria-label="打开面板">${Z.icon('plus')}</button>` : ''}<span class="grow"></span><button class="btn ghost sm icon" data-sclose title="收起工作区" aria-label="收起工作区">${Z.icon('panel')}</button>`;
    Z.$$('[data-st]', bar).forEach((b) => { b.onclick = () => this.pickSideTab(b.dataset.st); });
    Z.$$('[data-stx]', bar).forEach((b) => { b.onclick = (e) => { e.stopPropagation(); this.closeSideTab(b.dataset.stx); }; });
    const more = Z.$('[data-smore]', bar);
    if (more) more.onclick = (e) => Z.menu(e.currentTarget, rest.map(([id, ic, n]) => ({ label: '打开' + n, icon: ic, run: () => this.pickSideTab(id) })));
    Z.$('[data-sclose]', bar).onclick = () => this.toggleSide(false);
  },
  closeSideTab(id) {
    const tabs = this.tabsOf(this.chat ? this.chat.id : null);
    const i = tabs.indexOf(id);
    if (i >= 0) tabs.splice(i, 1);
    if (!tabs.length) { tabs.push('artifacts'); this.sideTab = 'artifacts'; this.toggleSide(false); return; }
    if (this.sideTab === id) this.sideTab = tabs[Math.min(i, tabs.length - 1)];
    this.renderSide();
  },
  markUsedTab(chatId, tab) { const t = this.tabsOf(chatId); if (!t.includes(tab)) t.push(tab); },
  pickSideTab(id) {
    if (this.chat) this.markUsedTab(this.chat.id, id);
    this.sideTab = id;
    Z.App.saveSettings({ sideTab: id });
    this.renderSide();
  },
  bindSide() {
    const side = Z.$('[data-side]', this.el);
    if (!side) return;
    this.bindSplit();
    this.paintSideTabs();
  },
  /** AI 用到串口、调试等工具时自动打开对应面板（同一轮只自动打开一次，用户关掉后这一轮不再打开） */
  autoOpenSide(tab, chatId) {
    if (!this.chat || this.chat.id !== chatId) return;
    const key = chatId + ':' + ((this.live[chatId] && this.live[chatId].startedAt) || '');
    if (this.autoOpened === key) return;
    this.autoOpened = key;
    this.markUsedTab(chatId, tab);
    if (this.showHw && this.sideTab === tab) return;
    this.sideTab = tab;
    if (!this.showHw) this.toggleSide(tab); else this.renderSide();
  },

  toggleSide(tab) {
    if (tab === false) this.showHw = false;
    else if (typeof tab === 'string') { this.showHw = !(this.showHw && this.sideTab === tab); this.sideTab = tab; if (this.chat) this.markUsedTab(this.chat.id, tab); }
    else this.showHw = !this.showHw;
    Z.App.saveSettings({ wsOpen: this.showHw, sideTab: this.sideTab });
    const side = Z.$('[data-side]', this.el);
    if (side) side.classList.toggle('hidden', !this.showHw);
    const split = Z.$('[data-split]', this.el);
    if (split) split.classList.toggle('hidden', !this.showHw);
    if (this.showHw) this.setSideWidth(Number(Z.App.settings.sidePanelWidth) || this.SIDE_DEFAULT, false);
    this.renderHead();
    if (this.showHw) this.renderSide();
  },

  renderSide() {
    if (!this.showHw) return;
    this.sideTab = this.sideTab || Z.App.settings.sideTab || 'artifacts';
    // 1.24.0 丝滑：同一个标签重画（AI 工作时文件变化会频繁触发）时撑住高度，滚动位置不跳回顶部；换标签时从顶部开始
    const sideKey = this.sideTab + '|' + (this.chat && this.chat.id);
    if (this.lastSideKey === sideKey) Z.holdHeight(Z.$('[data-hw]', this.el));
    this.lastSideKey = sideKey;
    const sideEl = Z.$('[data-side]', this.el);
    if (sideEl) sideEl.classList.toggle('fill', this.sideTab === 'serial');
    this.paintSideTabs();
    if (this.sideTab === 'serial') {
      // 串口面板控件多：宽度不够时临时加宽到 420（不改你保存的宽度）
      const side = Z.$('[data-side]', this.el);
      if (side && side.getBoundingClientRect().width < 420) this.setSideWidth(420, false);
      const panel = Z.$('[data-hw]', this.el); if (panel) Z.SerialMini.render(panel);
    } else if (this.sideTab === 'diag' || this.sideTab === 'tests') {
      // 1.23.0：故障诊断、测试中心并进工作区（以前是单独的页面）。宽度不够时临时加宽到 520
      const side = Z.$('[data-side]', this.el);
      if (side && side.getBoundingClientRect().width < 520) this.setSideWidth(520, false);
      this.renderEmbed(this.sideTab);
    } else if (this.sideTab === 'hardware') this.renderHw(); else if (this.sideTab === 'files') this.renderFiles(); else if (this.sideTab === 'debug') { const panel = Z.$('[data-hw]', this.el); if (panel) Z.DebugPanel.render(panel, this.project()); } else if (this.sideTab === 'logic') { const panel = Z.$('[data-hw]', this.el); if (panel) Z.LogicPanel.render(panel, this.project()); } else this.renderArtifacts();
  },

  /** 1.23.0：把诊断 / 测试中心挂进工作区。模块只挂载一次（保留已收集的证据），之后切换时移动同一个节点 */
  embedHosts: {},
  renderEmbed(id) {
    const panel = Z.$('[data-hw]', this.el);
    if (!panel) return;
    const Mod = id === 'diag' ? Z.Diag : Z.Tests;
    const p = this.project();
    if (p) Mod.projectId = p.id;
    let host = this.embedHosts[id];
    panel.innerHTML = '';
    if (!host) {
      host = this.embedHosts[id] = Z.html('<div class="ws-embed"></div>');
      panel.appendChild(host);
      Mod.mount(host);
    } else {
      panel.appendChild(host);
      Mod.render();
    }
  },

  /* ---------- 文件：这个对话真实工作目录的文件树和预览（任务书 004） ---------- */
  async renderFiles(rel) {
    const panel = Z.$('[data-hw]', this.el);
    if (!panel || !this.chat) { if (panel) panel.innerHTML = '<div class="hw-sec small muted">发送第一条消息后，这里会显示 AI 实际工作的文件夹。</div>'; return; }
    const chatId = this.chat.id;
    this.fileRel = rel !== undefined ? rel : (this.fileRelBy && this.fileRelBy[chatId]) || '';
    this.fileRelBy = { ...(this.fileRelBy || {}), [chatId]: this.fileRel };
    if (!this.fileLoadedOnce) panel.innerHTML = '<div class="hw-sec small muted">正在读取工作目录…</div>';
    const info = await Z.call('ws:info', chatId).catch((e) => ({ error: e.message }));
    if (!this.chat || this.chat.id !== chatId || this.sideTab !== 'files') return;   // 已经切换了聊天或标签
    if (!info.cwd) { this.renderNoWorkDir(panel, chatId, info.error); return; }
    const list = await Z.call('ws:list', chatId, this.fileRel).catch((e) => ({ error: e.message, entries: [] }));
    if (!this.chat || this.chat.id !== chatId || this.sideTab !== 'files') return;
    this.fileLoadedOnce = true;
    const live = new Set((this.liveFiles && this.liveFiles[chatId] || info.live || []).map((f) => f.rel));
    const crumbs = [''].concat(this.fileRel ? this.fileRel.split('/') : []);
    const rootName = info.project ? info.project.name : (info.cwd.split(/[\\/]/).filter(Boolean).pop() || info.cwd);
    // 1.24.0 丝滑：AI 改文件时文件列表会频繁重画，同一个目录重画时保留列表的滚动位置
    const listKey = chatId + '|' + this.fileRel;
    const oldList = Z.$('.ws-list', panel);
    const keepTop = oldList && this.fileListKey === listKey ? oldList.scrollTop : 0;
    this.fileListKey = listKey;
    panel.innerHTML = `<div class="hw-sec ws-head">
        <div class="ws-title"><span class="ws-label">工作目录</span><span class="tag ${info.project ? '' : 'info'}">${info.project ? '工程' : '本对话'}</span><span class="grow"></span>
          <button class="btn ghost sm icon" data-wsloc title="在文件夹中打开">${Z.icon('folder')}</button><button class="btn ghost sm icon" data-wscopy title="复制路径">${Z.icon('copy')}</button><button class="btn ghost sm icon" data-wsref title="刷新">${Z.icon('refresh')}</button>
          ${info.project ? '' : `<button class="btn ghost sm" data-wschange title="更换这个对话的工作目录">更换</button>`}</div>
        <div class="mono small ws-cwd" title="${Z.esc(info.cwd)}">${Z.esc(shortPath(info.cwd))}</div></div>
      <div class="hw-sec ws-body"><div class="ws-crumbs">${crumbs.map((c, i) => `<button class="ws-crumb ${i === crumbs.length - 1 ? 'cur' : ''}" data-crumb="${Z.esc(crumbs.slice(1, i + 1).join('/'))}" title="${Z.esc(i === 0 ? info.cwd : crumbs.slice(1, i + 1).join('/'))}">${i === 0 ? Z.icon('folder') : ''}<span>${Z.esc(i === 0 ? rootName : c)}</span></button>`).join('<span class="ws-sep">›</span>')}</div>
        ${list.error ? `<div class="msg-error small">读取失败：${Z.esc(list.error)}</div>` : ''}
        <div class="ws-list">${this.fileRel ? `<button class="ws-it up" data-wsup>${Z.icon('undo')}<span class="grow">上一级</span></button>` : ''}${list.entries.map((e) => { const r = (this.fileRel ? this.fileRel + '/' : '') + e.name; const hot = [...live].some((x) => x === r || x.startsWith(r + '/'));
          return `<button class="ws-it ${e.dir ? 'dir' : ''} ${hot ? 'hot' : ''} ${this.filePreview === r ? 'on' : ''}" data-wsr="${Z.esc(r)}" data-dir="${e.dir ? 1 : ''}" title="${Z.esc(e.name)}">${Z.icon(e.dir ? 'folder' : 'file')}<span class="grow ellipsis">${Z.esc(e.name)}</span>${hot ? '<span class="tag warn" title="本轮任务进行中改动过">改动中</span>' : ''}${e.dir ? '' : `<span class="ws-size">${e.size < 1024 ? e.size + ' B' : (e.size / 1024).toFixed(1) + ' KB'}</span>`}</button>`; }).join('') || (list.error ? '' : '<div class="ws-empty small muted">这个文件夹是空的</div>')}</div>
        ${list.truncated ? '<div class="small muted">只显示前 500 项</div>' : ''}${list.hidden ? `<div class="small muted">已隐藏 ${list.hidden} 个编译输出 / 版本库文件夹</div>` : ''}</div>
      <div class="hw-sec ws-preview" data-wsprev></div>`;
    const up = Z.$('[data-wsup]', panel);
    if (up) up.onclick = () => { this.filePreview = null; this.renderFiles(this.fileRel.includes('/') ? this.fileRel.slice(0, this.fileRel.lastIndexOf('/')) : ''); };
    const chg = Z.$('[data-wschange]', panel);
    if (chg) chg.onclick = () => this.pickWorkDir(chatId);
    Z.$('[data-wsloc]', panel).onclick = () => Z.call('ws:open', chatId, this.fileRel || '.', 'loc');
    Z.$('[data-wscopy]', panel).onclick = () => Z.copy(info.cwd, '已复制路径');
    Z.$('[data-wsref]', panel).onclick = () => this.renderFiles(this.fileRel);
    Z.$$('[data-crumb]', panel).forEach((b) => { b.onclick = () => { this.filePreview = null; this.renderFiles(b.dataset.crumb); }; });
    Z.$$('[data-wsr]', panel).forEach((b) => { b.onclick = () => (b.dataset.dir ? (this.filePreview = null, this.renderFiles(b.dataset.wsr)) : this.previewFile(b.dataset.wsr)); });
    if (keepTop) { const nl = Z.$('.ws-list', panel); if (nl) nl.scrollTop = keepTop; }
    if (this.filePreview) this.previewFile(this.filePreview);
  },

  /** 08：这个对话还没有工作目录 */
  renderNoWorkDir(panel, chatId, err) {
    panel.innerHTML = `<div class="hw-sec ws-head"><div class="ws-title"><span class="ws-label">工作目录</span><span class="tag warn">未选择</span></div>
      <div class="small muted" style="margin:6px 0 8px">这个对话还没有关联工程，也没有选择工作目录。需要生成或修改文件时，ZCraft 会先请你选择；也可以现在选好。</div>
      <button class="btn sm primary" data-wspick>${Z.icon('folder')}选择工作目录</button>${err ? `<div class="msg-error small" style="margin-top:6px">${Z.esc(err)}</div>` : ''}</div>`;
    Z.$('[data-wspick]', panel).onclick = () => this.pickWorkDir(chatId);
  },

  /** 选择 / 输入工作目录（标题栏、文件页、AI 提问卡片共用一套校验，校验在主进程完成） */
  async pickWorkDir(chatId, { suggested = '' } = {}) {
    const d = await Z.call('dialog:pickFolder', '选择这个对话的工作目录（工程文件夹）');
    if (!d) return null;
    const r = await Z.try('engine:setWorkDir', chatId, d, { create: false });
    if (r && r.ok) { Z.toast('工作目录：' + r.dir, 'ok', 3000); this.fileRel = ''; this.filePreview = null; this.renderSide(); this.renderHeaderWorkDir && this.renderHeaderWorkDir(); }
    return r && r.ok ? r.dir : null;
  },

  async previewFile(rel) {
    const box = Z.$('[data-wsprev]', this.el);
    if (!box || !this.chat) return;
    this.filePreview = rel;
    Z.$$('[data-wsr]', this.el).forEach((b) => b.classList.toggle('on', b.dataset.wsr === rel));
    const chatId = this.chat.id;
    const r = await Z.call('ws:read', chatId, rel).catch((e) => ({ error: e.message }));
    if (!this.chat || this.chat.id !== chatId) return;
    // 本对话里这个文件的最近一次改动（有就能看差异）
    let lastChange = null;
    for (const m of this.chat.messages) if (m.role === 'assistant' && m.files) for (const f of m.files) if ((f.rel || '') === rel) lastChange = { ...f, turnId: m.turnId, cp: !!m.checkpoint };
    box.innerHTML = r.error ? `<div class="msg-error small">${Z.esc(r.error)}</div>` : `<div class="row" style="gap:4px"><b class="grow ellipsis mono small" title="${Z.esc(r.abs)}">${Z.esc(rel)}</b>
        ${lastChange ? `<button class="btn ghost sm" data-pdiff>${Z.icon('list')}本对话的改动</button>` : ''}<button class="btn ghost sm icon" data-popen title="用默认程序打开">${Z.icon('external')}</button><button class="btn ghost sm icon" data-ploc title="在文件夹中显示">${Z.icon('folder')}</button><button class="btn ghost sm icon" data-pcopy title="复制路径">${Z.icon('copy')}</button></div>
      <div class="small muted">${(r.size / 1024).toFixed(1)} KB · 修改于 ${Z.fmtTime(r.mtime)}${r.truncated ? ' · 只预览前 256 KB' : ''}</div>
      ${r.binary ? '<div class="small muted" style="margin-top:6px">二进制文件，不能预览。</div>' : `<pre class="ws-code mono">${Z.esc(r.text).split('\n').map((l, i) => `<span class="ln">${i + 1}</span>${l}`).join('\n')}</pre>`}`;
    if (r.error) return;
    Z.$('[data-popen]', box).onclick = () => Z.call('ws:open', chatId, rel);
    Z.$('[data-ploc]', box).onclick = () => Z.call('ws:open', chatId, rel, 'loc');
    Z.$('[data-pcopy]', box).onclick = () => Z.copy(r.abs, '已复制路径');
    const pd = Z.$('[data-pdiff]', box);
    if (pd) pd.onclick = async () => {
      const d = lastChange.cp ? await Z.try('checkpoint:diff', chatId, lastChange.turnId, lastChange.rel) : await Z.try('engine:diff', chatId, lastChange.turnId, lastChange.path);
      if (d) Z.modal({ title: rel + '：改动前 → 现在', cls: 'wide', foot: null, body: d.binary ? '<div class="empty small">二进制文件</div>' : Z.diffHtml(d.before, d.after, 4) });
    };
  },

  /** 右侧"进行中"的耗时，每秒刷新（只改文字，不重绘） */
  /** 1.21.0：预计剩余时间 —— 按这个对话最近几轮的实际用时（中位数）估算；没有历史时按当前思考深度给一个保守值。只是估算 */
  etaBase() {
    const ms = ((this.chat && this.chat.messages) || []).filter((m) => m.role === 'assistant' && m.usage && m.usage.ms > 3000).slice(-8).map((m) => m.usage.ms).sort((a, b) => a - b);
    if (ms.length >= 2) return ms[Math.floor(ms.length / 2)];
    const d = (this.chat && this.chat.thinkDepth) || Z.App.settings.thinkDepth || 'auto';
    return { instant: 15000, light: 45000, medium: 120000, deep: 300000, ultra: 600000 }[d] || 120000;
  },
  etaText(elapsed) {
    if (elapsed < 8000) return '';
    const left = this.etaBase() - elapsed;
    if (left > 90000) return ` · 预计还需约 ${Math.round(left / 60000)} 分钟`;
    if (left > 15000) return ' · 预计还需不到 2 分钟';
    if (left > 0) return ' · 预计很快完成';
    return ' · 比平时久，仍在进行';
  },

  tickElapsed() {
    clearInterval(this.elT);
    const fmt = (ms) => { const s = Math.floor(ms / 1000); return s < 60 ? s + ' 秒' : Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒'; };
    const tick = () => {
      const els = Z.$$('[data-elapsed]', this.el || document);
      if (!els.length) { clearInterval(this.elT); return; }
      els.forEach((e) => { e.textContent = fmt(Date.now() - +e.dataset.elapsed); });
      Z.$$('[data-eta]', this.el || document).forEach((e) => { e.textContent = this.etaText(Date.now() - +e.dataset.eta); });
    };
    tick();
    this.elT = setInterval(tick, 1000);
  },

  async renderArtifacts() {
    const panel = Z.$('[data-hw]', this.el);
    if (!panel) return;
    const chat = this.chat;
    const p = this.project();
    // 本对话改动过的文件：同一个文件只显示最后一次改动
    const files = new Map();
    for (const m of (chat ? chat.messages : [])) {
      if (m.role !== 'assistant' || !m.files) continue;
      for (const f of m.files) files.set(f.rel || f.path, { ...f, turnId: m.turnId, at: m.createdAt, undone: m.undone, cp: !!m.checkpoint });
    }
    const tasks = Object.values(this.taskMap || {}).sort((a, b) => b.created_at - a.created_at);
    let ctx = null;
    if (p) ctx = await Z.call('context:get', p.id).then((r) => r.ctx).catch(() => null);
    if (!this.showHw || this.sideTab !== 'artifacts' || this.chat !== chat) return;   // 等待期间切换了对话：丢弃旧结果
    const ICON = { modified: 'edit', created: 'plus', deleted: 'trash' };
    const fileRows = [...files.values()].reverse().slice(0, 60).map((f, i) => `<div class="art-row" data-f="${i}">${Z.icon(ICON[f.change] || (f.created ? 'plus' : 'edit'))}
        <span class="grow ellipsis mono small" title="${Z.esc(f.path)}">${Z.esc(f.rel || f.path.split(/[\\/]/).pop())}</span>${f.undone ? '<span class="tag">已撤销</span>' : ''}
        <button class="btn ghost sm icon" data-a="diff" title="查看差异">${Z.icon('list')}</button>${f.change !== 'deleted' ? `<button class="btn ghost sm icon" data-a="open" title="打开">${Z.icon('external')}</button><button class="btn ghost sm icon" data-a="loc" title="在文件夹中显示">${Z.icon('folder')}</button>` : ''}<button class="btn ghost sm icon" data-a="copy" title="复制路径">${Z.icon('copy')}</button></div>`).join('');
    const fileList = [...files.values()].reverse().slice(0, 60);
    const hp = ctx && ctx.hardware_profile;
    const runs = ctx ? ctx.tests.runs.slice(-5).reverse() : [];
    const diags = ctx ? ctx.diagnostics.filter((d) => !d.archived).slice(-5).reverse() : [];
    const DS = { open: '待排查', hypothesis: '假设', confirmed: '已确认原因', fix_unverified: '已修复待验证', resolved_verified: '已验证解决', wont_fix: '不处理' };
    const live = this.chat && this.live[this.chat.id];
    const liveFiles = (this.chat && this.liveFiles && this.liveFiles[this.chat.id]) || [];
    const runningTools = live ? live.blocks.filter((b) => b.type === 'tool' && (b.status || 'running') === 'running') : [];
    const grants = this.chat ? await Z.call('perm:list', this.chat.id).catch(() => []) : [];
    const plog = this.chat ? await Z.call('planlog:list', this.chat.id).catch(() => ({ entries: [], frozen: [] })) : { entries: [], frozen: [] };
    if (this.chat !== chat) return;
    if (!this.showHw || this.sideTab !== 'artifacts') return;
    // 1.21.0：什么都还没有时只显示一句说明，不堆一排空分组
    if (!live && !files.size && !tasks.length && !p && !grants.length && !plog.entries.length) {
      panel.innerHTML = `<div class="ws-empty">${Z.icon('file')}<b>这里会出现工作成果</b><span>AI 做出的文件、改动的代码、任务进度都会显示在这里。现在还没有内容。</span></div>`;
      return;
    }
    panel.innerHTML = `
      ${live ? `<div class="hw-sec live-sec"><h4>${Z.icon('loader')}进行中 <span class="muted small" data-elapsed="${live.startedAt || Date.now()}"></span></h4>
        <div class="small">${Z.esc(live.status || '')}</div>
        ${live.task && live.task.waiting ? `<div class="small"><span class="tag warn">等待</span> ${Z.esc(live.task.waiting.manual ? '你的操作：' + live.task.waiting.action : live.task.waiting.label || '你的确认')}</div>` : ''}
        ${runningTools.map((b) => `<div class="art-line"><span class="tag">${Z.esc((this.TOOL_NAMES[b.name] || [b.name])[0])}</span><span class="grow ellipsis small mono">${Z.esc(String((b.input && (b.input.command || b.input.file_path || b.input.description)) || '').slice(0, 80))}</span><span class="small muted" data-elapsed="${b.startedAt || Date.now()}"></span></div>`).join('')}
        ${liveFiles.length ? `<div class="small muted" style="margin-top:6px">本轮已经改动（任务结束后可以查看差异和撤销）：</div>${liveFiles.slice(-12).reverse().map((f) => `<button class="art-line link" data-livef="${Z.esc(f.rel)}">${Z.icon('edit')}<span class="grow ellipsis mono small">${Z.esc(f.rel)}</span></button>`).join('')}` : ''}
        <div class="row" style="margin-top:6px"><button class="btn sm" data-lstop>${Z.icon('stop')}停止当前任务</button></div></div>` : ''}
      <div class="hw-sec"><h4>${Z.icon('file')}本对话改动的文件 <span class="muted small">${files.size}</span></h4>
        ${fileRows || '<div class="small muted">还没有改动文件。AI 修改、新建、删除的文件（包括通过命令行改的）都会出现在这里。</div>'}</div>
      ${plog.entries.length || plog.frozen.length ? `<div class="hw-sec"><h4>${Z.icon('route')}方案记录 <span class="muted small">${plog.entries.length}</span></h4>
        ${plog.frozen.length ? `<div class="small muted" style="margin-bottom:4px">${Z.icon('shield')}冻结的测试 / 验收清单 ${plog.frozen.length} 个（AI 不能修改）</div>` : ''}
        ${plog.entries.slice(-8).reverse().map((e) => `<div class="art-line plog"><span class="tag ${e.kind === 'abandon' || e.kind === 'replan' || e.kind === 'limit' ? 'warn' : e.kind === 'route' ? '' : 'info'}">${Z.esc(({ decision: '决策', abandon: '放弃', assumption: e.status === 'refuted' ? '假设·推翻' : e.status === 'confirmed' ? '假设·确认' : '假设', verify: '需重验', route: '分流', replan: '重新规划', limit: '上限', note: '记录' })[e.kind] || e.kind)}</span><span class="grow small" title="${Z.esc(e.text + (e.evidence ? '\n依据：' + e.evidence : ''))}">${Z.esc(e.text)}</span><span class="small muted">${Z.esc(Z.relTime(e.at))}</span></div>`).join('')}</div>` : ''}
      <div class="hw-sec"><h4>${Z.icon('list')}任务 <span class="muted small">${tasks.length}</span></h4>
        ${tasks.length ? tasks.slice(0, 8).map((t) => { const [n, c] = Z.Tasks.STATUS[t.status] || [t.status, '']; return `<button class="art-task" data-t="${Z.esc(t.id)}"><span class="grow ellipsis">${Z.esc(t.title)}</span><span class="tag ${c}">${n}</span>${t.verification === 'needs_recheck' ? '<span class="tag warn">待复检</span>' : ''}</button>`; }).join('') : '<div class="small muted">发送消息后，每一轮的执行步骤会记录在这里。</div>'}</div>
      ${p ? `<div class="hw-sec"><h4>${Z.icon('cpu')}项目成果 <span class="muted small">上下文 r${ctx ? ctx.context_revision.rev : '?'}</span></h4>
        <div class="art-kv"><span>接线表</span><span>${hp ? hp.wiring.length : 0} 条</span>${hp && hp.wiring.length ? '<button class="btn ghost sm" data-wcopy>复制为表格</button>' : '<span></span>'}
          <span>开发要求</span><span>${ctx ? ctx.requirements.filter((r) => r.status === 'confirmed').length : 0} 条已确认</span><button class="btn ghost sm" data-mem2>查看</button>
          <span>测试记录</span><span>${ctx ? ctx.tests.runs.length : 0} 次</span><span></span>
          <span>诊断记录</span><span>${ctx ? ctx.diagnostics.length : 0} 条</span><span></span></div>
        ${runs.length ? `<div class="small muted" style="margin:8px 0 4px">最近测试</div>${runs.map((r) => `<div class="art-line"><span class="tag ${r.result === 'pass' ? 'ok' : r.result === 'fail' ? 'bad' : ''}">${{ pass: '通过', fail: '失败', not_run: '未执行', blocked: '受阻' }[r.result] || r.result}</span><span class="grow ellipsis small">${Z.esc(r.title || r.case_id || '')}</span><span class="tag">${r.environment === 'real_hardware' ? '真机' : r.environment === 'simulated' ? '模拟' : Z.esc(r.environment || '')}</span></div>`).join('')}` : ''}
        ${diags.length ? `<div class="small muted" style="margin:8px 0 4px">诊断</div>${diags.map((d) => `<div class="art-line"><span class="tag ${d.status === 'resolved_verified' ? 'ok' : d.status === 'confirmed' ? 'bad' : 'warn'}">${DS[d.status] || d.status}</span><span class="grow ellipsis small">${Z.esc(d.symptom || '')}</span></div>`).join('')}` : ''}
      </div>` : ''}
      <div class="hw-sec"><h4>${Z.icon('shield')}授权 <span class="muted small">${grants.length}</span></h4>
        ${grants.length ? grants.map((g) => `<div class="art-line"><span class="tag ${g.scope_kind === 'project' ? 'info' : 'ok'}">${g.scope_kind === 'project' ? '项目' : '本对话'}·${Z.esc(g.name)}</span><span class="grow small" title="${Z.esc(g.label)}">${Z.esc(g.label)}<span class="muted">${g.source === 'migrated_1.6' ? '（旧版本迁移）' : g.source === 'user_pregrant' ? '（预先授予）' : ''}</span></span><button class="btn ghost sm" data-revoke="${Z.esc(g.id)}">撤销</button></div>`).join('') : '<div class="small muted">没有长期授权：每次修改文件、执行命令、烧录都会询问。</div>'}
        ${p && this.chat ? `<div style="display:flex;flex-direction:column;gap:4px;margin-top:6px">${grants.some((g) => g.category === 'file_edit') ? '' : '<div class="row" style="gap:6px;align-items:center;justify-content:space-between"><span class="small" style="white-space:nowrap">修改工程文件</span><button class="btn ghost sm" data-pregrant="file_edit">本次会话都允许</button></div>'}${grants.some((g) => g.category === 'build') ? '' : '<div class="row" style="gap:6px;align-items:center;justify-content:space-between"><span class="small" style="white-space:nowrap">编译</span><button class="btn ghost sm" data-pregrant="build">本次会话都允许</button></div>'}</div>
        <div class="small muted">授权只在这个对话、这个项目文件夹内有效；危险命令和咨询模式的限制不受影响。命令行和烧录需要在弹窗里单独允许。</div>` : ''}</div>
      <div class="hw-sec"><button class="btn sm" data-export ${files.size || tasks.length ? '' : 'disabled'}>${Z.icon('download')}导出成果清单（Markdown）</button></div>`;
    Z.$$('[data-revoke]', panel).forEach((b) => { b.onclick = async () => { await Z.try('perm:revoke', this.chat.id, b.dataset.revoke); Z.toast('已撤销，下一次操作会重新询问', 'ok'); this.renderArtifacts(); }; });
    Z.$$('[data-pregrant]', panel).forEach((b) => { b.onclick = async () => { if (await Z.try('perm:grant', this.chat.id, b.dataset.pregrant)) this.renderArtifacts(); }; });
    Z.$$('[data-livef]', panel).forEach((b) => { b.onclick = () => { this.sideTab = 'files'; Z.App.saveSettings({ sideTab: 'files' }); const r = b.dataset.livef; this.filePreview = r; this.renderSide(); this.renderFiles(r.includes('/') ? r.slice(0, r.lastIndexOf('/')) : ''); }; });
    const ls = Z.$('[data-lstop]', panel);
    if (ls) ls.onclick = () => Z.call('engine:stop', this.chat.id);
    this.tickElapsed();
    const q = (x) => Z.$(x, panel);
    Z.$$('[data-f]', panel).forEach((row) => {
      const f = fileList[+row.dataset.f];
      Z.$$('[data-a]', row).forEach((b) => {
        b.onclick = async () => {
          const a = b.dataset.a;
          if (a === 'open') Z.call('shell:openPath', f.path);
          else if (a === 'loc') Z.call('shell:showItem', f.path);
          else if (a === 'copy') Z.copy(f.path, '已复制路径');
          else if (a === 'diff') {
            const d = f.cp ? await Z.try('checkpoint:diff', chat.id, f.turnId, f.rel) : await Z.try('engine:diff', chat.id, f.turnId, f.path);
            if (d) Z.modal({ title: (f.rel || f.path) + '：改动前 → 现在', cls: 'wide', foot: null, body: d.binary ? '<div class="empty small">二进制文件</div>' : Z.diffHtml(d.before, d.after, 4) });
          }
        };
      });
    });
    Z.$$('[data-t]', panel).forEach((b) => { b.onclick = () => Z.Tasks.open(this.taskMap[b.dataset.t]); });
    if (q('[data-mem2]')) q('[data-mem2]').onclick = () => Z.Memory.open(p.id, 'requirements');
    if (q('[data-wcopy]')) q('[data-wcopy]').onclick = () => Z.copy('| 主控引脚 | 外设 | 外设引脚 | 说明 |\n|---|---|---|---|\n' + hp.wiring.map((w) => `| ${w.mcu_pin} | ${w.device} | ${w.device_pin} | ${w.note || ''} |`).join('\n'), '已复制接线表');
    q('[data-export]').onclick = () => {
      const lines = [`# 工作成果清单：${chat ? chat.title : ''}`, '', `- 导出时间：${new Date().toLocaleString()}`, p ? `- 项目：${p.name}（${p.mcu || '未填写主控'}），项目上下文版本 r${ctx ? ctx.context_revision.rev : '?'}` : '- 未关联项目', '', '## 改动的文件', ''];
      for (const f of fileList) lines.push(`- ${{ modified: '修改', created: '新建', deleted: '删除' }[f.change] || '修改'}：\`${f.rel || f.path}\`${f.undone ? '（已撤销）' : ''}`);
      lines.push('', '## 任务', '');
      for (const t of tasks) lines.push(`- ${new Date(t.created_at).toLocaleString()} ${t.title} —— ${(Z.Tasks.STATUS[t.status] || [t.status])[0]}${t.verification === 'needs_recheck' ? '（待复检：没有通过的真实测试）' : t.verification === 'tested' ? '（有通过的串口测试）' : ''}`);
      if (runs.length) { lines.push('', '## 最近测试', ''); for (const r of runs) lines.push(`- ${r.result} · ${r.title || r.case_id || ''} · ${r.environment}`); }
      lines.push('', '> 本清单由 ZCraft 根据实际记录生成；"待复检"表示还没有真实硬件测试证据。');
      Z.call('dialog:saveText', { name: `成果清单-${(chat ? chat.title : 'zcraft').slice(0, 20)}.md`, content: lines.join('\n') }).then((f) => f && Z.toast('已导出'));
    };
  },

  renderHead() {
    const head = Z.$('[data-head]', this.el);
    if (!head) return;
    const p = this.project();
    const live = this.chat && this.live[this.chat.id];
    head.innerHTML = `
      <span class="title ellipsis" data-title title="点击重命名">${Z.esc(this.chat ? this.chat.title : 'ZCraft 智能助手')}</span>
      ${p ? `<span class="head-where small muted ellipsis" title="${Z.esc(p.path || '')}">${Z.icon('folder')}${Z.esc(p.name)}</span>` : this.chat && this.chat.workDir ? `<span class="head-where small muted ellipsis" title="${Z.esc(this.chat.workDir)}">${Z.icon('folder')}${Z.esc(this.chat.workDir.split(/[\\/]/).filter(Boolean).pop() || '')}</span>` : ''}
      ${p ? `<span class="tag brand">${Z.icon('cpu')}${Z.esc(p.mcu || p.name)}</span>` : ''}
      ${p && p.trusted ? `<button class="tag ok trust-tag" data-trust title="工程文件夹内的文件修改自动允许，每轮修改前都有检查点，可以撤销。执行命令、烧录、串口发送仍会询问。点击可以取消信任">${Z.icon('shield')}已信任</button>` : ''}
      <div class="stepper" data-stepper>${live && live.running ? this.stepperHtml(live) : ''}</div>
      ${live && live.running ? '' : '<span class="grow"></span>'}
      ${this.ctxPillHtml()}
      ${this.uaPillHtml(p)}
      ${p ? `<button class="btn ghost sm head-ic" data-mem title="项目记忆：本项目所有对话共享的要求、硬件、决策、进度、诊断和测试" aria-label="项目记忆">${Z.icon('book')}${this.pendingMem ? `<span class="dot-badge">${this.pendingMem}</span>` : ''}</button>` : ''}
      <button class="btn ghost sm head-ic" data-hmore title="更多：导出、串口、诊断、测试…" aria-label="更多">${Z.icon('more')}</button>
      <button class="btn ghost sm head-ic ${this.showHw ? 'on' : ''}" data-hwbtn title="${this.showHw ? '收起工作区' : '打开工作区：工作成果、文件、串口等'}" aria-label="工作区" aria-pressed="${this.showHw}">${Z.icon('panel')}</button>`;
    const t = Z.$('[data-title]', head);
    if (this.chat) t.onclick = () => this.rename(this.chat.id, this.chat.title);
    const mb = Z.$('[data-mem]', head);
    if (mb) mb.onclick = () => Z.Memory.open(p.id, this.pendingMem ? 'proposals' : 'requirements');
    Z.$('[data-hmore]', head).onclick = (e) => this.headMenu(e.currentTarget, p);
    Z.$('[data-hwbtn]', head).onclick = () => this.toggleSide();
    const cx = Z.$('[data-ctx]', head);
    if (cx) cx.onclick = async () => {
      if (this.chat.freshNext) return Z.toast('下一条消息会在新的会话中继续');
      if (!(await Z.confirm('整理上下文？', '下一条消息会在新的会话中继续：AI 会带上最近几轮对话的节选，项目要求、接线、进度照常提供。对话记录不会删除。适合对话很长、AI 开始答非所问或重复犯错时使用。'))) return;
      await Z.try('engine:compact', this.chat.id);
      this.chat.freshNext = true;
      this.renderHead();
      Z.toast('好的，下一条消息会在新的会话中继续');
    };
    const ua = Z.$('[data-ua]', head);
    if (ua) ua.onclick = () => this.uaClick();
    const tr = Z.$('[data-trust]', head);
    if (tr) tr.onclick = async () => {
      if (!(await Z.confirm('取消信任这个项目？', '取消后，AI 每次修改文件都会先问你。'))) return;
      await this.setTrust(p, false);
    };
  },

  headMenu(anchor, p) {
    const c = this.chat;
    const dir = p ? p.path : c && c.workDir;
    Z.menu(anchor, [
      ...(c ? [{ label: '重命名对话', icon: 'edit', run: () => this.rename(c.id, c.title) }, { label: '导出对话（Markdown）', icon: 'download', run: () => this.exportChat() }] : []),
      ...(dir ? [{ label: '打开工作目录', icon: 'folder', run: () => Z.call('shell:openPath', dir) }] : []),
      ...(p && p.keilProject ? [{ label: '用 Keil 打开工程', icon: 'external', run: () => Z.try('projects:openKeil', p.id).then(() => Z.toast('已在 Keil 中打开')) }] : []),
      ...(p && !(c && c.unattended && c.unattended.status === 'running') ? [{ label: '按目标无人值守（设定验收条件和烧录上限）', icon: 'play', run: () => this.uaStart() }] : []),
      '-',
      { label: '串口（工作区）', icon: 'serial', run: () => this.toggleSide('serial') },
      { label: '串口监视（完整页面：绘图、协议解析）', icon: 'serial', run: () => Z.App.go('serial') },
      { label: '故障诊断', icon: 'activity', run: () => Z.App.go('diag') },
      { label: '测试中心', icon: 'checkc', run: () => Z.App.go('tests') },
    ]);
  },

  /** 1.21.0：把对话导出成 Markdown（只导出你和 AI 的文字，不含过程细节） */
  async exportChat() {
    const c = this.chat;
    if (!c) return;
    const lines = [`# ${c.title}`, ''];
    for (const m of c.messages) {
      if (m.role === 'user') lines.push(`**你**（${Z.fmtTime(m.createdAt)}）`, '', m.text || '', '');
      else { const t = (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n\n'); if (t) lines.push(`**ZCraft**（${Z.fmtTime(m.createdAt)}）`, '', t, ''); }
    }
    const r = await Z.call('dialog:saveText', { name: (c.title || '对话').replace(/[\\/:*?"<>|]/g, '_') + '.md', content: lines.join('\n') }).catch((e) => ({ error: e.message }));
    if (typeof r === 'string') Z.toast('已导出：' + r, 'ok', 4000); else if (r && r.error) Z.toast(r.error, 'bad');
  },

  /** 1.14.0 无人值守：进行中显示进度（点击停止），否则显示开启按钮（只在项目对话里） */
  uaPillHtml(p) {
    const u = this.chat && this.chat.unattended;
    if (u && u.status === 'running') {
      const left = Math.max(0, Math.round((u.deadline - Date.now()) / 60000));
      return `<button class="tag ua-pill running" data-ua title="目标：${Z.esc(u.goal)}\n验收条件：${Z.esc(u.criteria)}\n点击停止无人值守">${Z.icon('loader')}无人值守 · 第 ${u.rounds || 1} 轮 · 烧录 ${u.flashes}/${u.flashLimit} · 剩 ${left} 分钟</button>`;
    }
    // 1.21.0：开启入口只保留输入框上的"无人值守"开关；按目标的无人值守放进顶栏 ⋯
    return '';
  },

  async uaClick() {
    const c = this.chat;
    if (!c) return;
    const u = c.unattended;
    if (u && u.status === 'running') {
      if (!(await Z.confirm('停止无人值守？', '当前一轮会停止（正在烧录时会等这一步结束），然后生成结束报告。'))) return;
      await Z.try('unattended:stop', c.id);
      return;
    }
    this.uaStart();
  },

  uaStart() {
    const c = this.chat;
    const m = Z.modal({
      title: '无人值守', cls: 'narrow',
      body: `<div class="ua-form"><div class="small muted" style="margin-bottom:10px">你离开后，AI 自己"改代码 → 编译 → 烧录 → 读串口验证"，直到满足验收条件，或到达下面的上限；结束或需要你处理时发桌面通知。开始前请接好调试器、串口和板子电源。</div>
        <label class="field"><span>目标</span><textarea class="input" rows="3" data-goal maxlength="1500" placeholder="例如：让 DHT11 每 2 秒读一次温湿度并从串口 1 打印"></textarea></label>
        <label class="field"><span>验收条件</span><textarea class="input" rows="3" data-crit maxlength="1500" placeholder="例如：串口 115200 连续 5 行都输出"T=xx.x H=xx"，数值在合理范围，没有 ERROR"></textarea></label>
        <div class="row" style="gap:12px">
          <label class="field grow"><span>烧录次数上限（最多 10 次）</span><input class="input" type="number" min="1" max="10" value="5" data-flash></label>
          <label class="field grow"><span>时长上限</span><select class="input" data-min><option value="30">30 分钟</option><option value="60" selected>60 分钟</option><option value="90">90 分钟</option><option value="120">120 分钟</option></select></label>
        </div>
        <div class="small muted">烧录次数用完、到达时长或轮数上限、同样的错误反复出现、碰到硬件 / 连接问题时自动停止。AI 需要你确认的操作（执行命令等）会停下来等你，并发通知。</div></div>`,
      foot: '<button class="btn" data-c>取消</button><button class="btn primary" data-ok>开始</button>',
    });
    Z.$('[data-c]', m.el).onclick = () => m.close();
    Z.$('[data-ok]', m.el).onclick = async () => {
      const goal = Z.$('[data-goal]', m.el).value.trim();
      const criteria = Z.$('[data-crit]', m.el).value.trim();
      if (!goal) return Z.toast('请填写目标', 'warn');
      if (!criteria) return Z.toast('请填写验收条件：怎样算完成', 'warn');
      let flashLimit = Math.floor(Number(Z.$('[data-flash]', m.el).value));
      if (!(flashLimit >= 1)) flashLimit = 1;
      if (flashLimit > 10) { flashLimit = 10; Z.toast('烧录次数最多 10 次，已按 10 次设定', 'warn'); }
      const r = await Z.try('unattended:start', c.id, { goal, criteria, flashLimit, minutes: Number(Z.$('[data-min]', m.el).value) });
      if (!r) return;
      m.close();
      c.unattended = r;
      this.renderHead();
      Z.toast('无人值守已开始，结束时会发桌面通知', 'ok', 4000);
    };
    setTimeout(() => Z.$('[data-goal]', m.el).focus(), 50);
  },

  /** 1.12.0 上下文用量标签：偏长时提示整理，过长时下一轮自动整理 */
  ctxPillHtml() {
    const c = this.chat;
    if (!c) return '';
    if (c.freshNext) return `<button class="tag ctx-pill ctx-soft" data-ctx title="下一条消息会在新的会话中继续">${Z.icon('refresh')}下一条将整理上下文</button>`;
    const x = c.ctx;
    if (!x || !x.tokens) return '';
    const w = x.tokens >= 10000 ? (x.tokens / 10000).toFixed(x.tokens >= 100000 ? 0 : 1) + ' 万' : Math.round(x.tokens / 1000) + ' 千';
    const lvl = x.level || 'ok';
    const tip = lvl === 'hard' ? '对话上下文已经很长：下一条消息会自动整理，在新的会话中继续' : lvl === 'soft' ? '对话上下文偏长，AI 可能开始遗忘前面的细节，费用也更高。点击整理：下一条消息在新的会话中继续' : '当前对话的上下文长度。点击可以整理：下一条消息在新的会话中继续';
    return `<button class="tag ctx-pill ctx-${lvl}" data-ctx title="${tip}">${Z.icon('gauge')}上下文 ${w}${lvl === 'soft' ? ' · 建议整理' : lvl === 'hard' ? ' · 将自动整理' : ''}</button>`;
  },

  /** 1.23.0：项目的长期授权管理（这个项目下所有对话都适用） */
  async projectGrantsDialog(p) {
    const m = Z.modal({ title: `长期授权 · ${Z.esc(p.name)}`, body: '<div data-pg class="small muted">读取中…</div>', foot: '<button class="btn" data-close>关闭</button>' });
    Z.$("[data-close]", m.foot).onclick = () => m.close();
    const paint = async () => {
      const list = await Z.call('projperm:list', p.id).catch(() => []);
      const box = Z.$('[data-pg]', m.el);
      box.className = '';
      box.innerHTML = `<div class="small muted" style="margin-bottom:10px">这里的授权对项目下所有对话都有效（包括以后新建的）。危险命令、烧录、模式限制不受影响，仍会询问。在授权卡片上点"这个项目一直允许"可以添加。</div>`
        + (list.length ? list.map((g) => `<div class="art-line"><span class="tag info">${Z.esc(g.name)}</span><span class="grow small">${Z.esc(g.label)}<span class="muted"> · ${Z.esc(Z.relTime(g.created))}</span></span><button class="btn ghost sm" data-rv="${Z.esc(g.id)}">撤销</button></div>`).join('') : '<div class="small muted">还没有长期授权。</div>');
      Z.$$('[data-rv]', box).forEach((b) => { b.onclick = async () => { await Z.call('projperm:revoke', p.id, b.dataset.rv); Z.toast('已撤销', 'ok'); paint(); }; });
    };
    paint();
  },

  async setTrust(p, on) {
    await Z.try('projects:trust', p.id, on);
    await Z.App.reloadProjects();
    this.renderHead();
    Z.toast(on ? `已信任「${p.name}」：工程文件夹内的文件修改会自动允许，可随时在顶部「已信任」处取消` : `已取消信任「${p.name}」`);
  },

  stepperHtml(live) {
    const idx = this.STAGES.findIndex((s) => s[0] === live.stage);
    return this.STAGES.filter((s) => s[0] === 'analyze' || s[0] === 'done' || live.visited.has(s[0]) || s[0] === live.stage)
      .map((s, i, arr) => {
        const cls = s[0] === live.stage ? 'on' : (live.visited.has(s[0]) && this.STAGES.findIndex((x) => x[0] === s[0]) < idx) ? 'done' : '';
        return `<span class="step ${cls}"><span class="dot"></span>${s[1]}</span>${i < arr.length - 1 ? '<span class="step-sep"></span>' : ''}`;
      }).join('');
  },

  /* ---------------- 消息渲染 ---------------- */
  MSG_WINDOW: 40,

  renderMessages({ keepScroll = false } = {}) {
    const inner = Z.$('[data-inner]', this.el);
    if (!inner) return;
    const all = this.chat ? this.chat.messages : [];
    // 1.24.0 性能：长对话只画最近的消息，更早的点按钮再加载（以前每次打开、每次回复结束都把全部历史重画一遍）
    if (this.msgWinChat !== (this.chat && this.chat.id)) { this.msgWinChat = this.chat && this.chat.id; this.msgWin = Z.Chat.MSG_WINDOW; }
    const hidden = Math.max(0, all.length - this.msgWin);
    const msgs = hidden ? all.slice(hidden) : all;
    const live = this.chat && this.live[this.chat.id];
    if (!msgs.length && !(live && live.running)) {
      inner.innerHTML = this.welcomeHtml();
      this.bindSug(inner);
      this.fillWelcome(inner);
      return;
    }
    const scroller = inner.parentElement;
    const keep = keepScroll && scroller ? { h: scroller.scrollHeight, t: scroller.scrollTop } : null;
    inner.innerHTML = '';
    if (hidden) {
      const more = Z.html(`<div class="msg-more"><button class="btn ghost sm" data-msgmore>${Z.icon('up')}显示更早的 ${Math.min(hidden, Z.Chat.MSG_WINDOW)} 条消息（还有 ${hidden} 条）</button></div>`);
      Z.$('[data-msgmore]', more).onclick = () => { this.msgWin += Z.Chat.MSG_WINDOW; this.renderMessages({ keepScroll: true }); };
      inner.appendChild(more);
    }
    const nudge = this.chat && !this.chat.projectId && this.chat.projectNudge && this.chat.projectNudge.status === 'shown' ? this.chat.projectNudge : null;
    for (const m of msgs) {
      inner.appendChild(this.msgEl(m));
      if (nudge && m.role === 'assistant' && m.turnId === nudge.turnId) inner.appendChild(this.nudgeEl(nudge));
    }
    if (live && live.running) {
      if (live.userMsg && !msgs.find((x) => x.turnId === live.userMsg.turnId && x.role === 'user')) inner.appendChild(this.msgEl(live.userMsg));
      inner.appendChild(this.liveEl(live));
    }
    if (keep) { scroller.scrollTop = scroller.scrollHeight - keep.h + keep.t; return; }
    this.scrollBottom(true);
    this.loadTasks();
  },

  /* 1.16.0：对话开始做硬件开发时提示"转为项目"（每个对话一次） */
  nudgeEl(n) {
    const el = document.createElement('div');
    el.className = 'nudge-card';
    el.dataset.nudge = '1';
    el.innerHTML = `<div class="nudge-ic">${Z.icon('folder')}</div>
      <div class="grow">
        <div class="nudge-t">这个对话在${Z.esc(n.reason || '开发具体的硬件')}，建议建成项目</div>
        <div class="small muted">建成项目后，AI 会记住芯片${n.mcu ? '（' + Z.esc(n.mcu) + '）' : ''}、接线和开发进度，换个对话也不用重新说明，还能直接编译、烧录、调试。这个对话会一起移进项目。</div>
        <div class="row" style="gap:8px;margin-top:8px;align-items:center">
          <button class="btn sm primary" data-nz-go>${Z.icon('plus')}一键转为项目</button>
          <button class="btn sm ghost" data-nz-later>以后再说</button>
          <span class="grow"></span>
          <a class="small muted nudge-off" data-nz-off href="#">不再提示</a>
        </div>
      </div>`;
    const chatId = this.chat.id;
    Z.$('[data-nz-go]', el).onclick = async (e) => {
      const b = e.currentTarget;
      b.disabled = true; b.innerHTML = `${Z.icon('loader')}正在建立项目…`;
      Z.$$('button, a', el).forEach((x) => { x.disabled = true; x.style.pointerEvents = 'none'; });
      const r = await Z.try('chats:toProject', chatId);
      if (!r) { this.renderMessages(); return; }
      await Z.App.reloadProjects();
      if (this.chat && this.chat.id === chatId) this.chat = r.chat;
      await this.selectProject(r.project.id).catch(() => {});
      await this.open(chatId).catch(() => {});
      Z.toast(`已建成项目「${r.project.name}」${r.reusedWorkDir ? '（用的是这个对话原来的工作文件夹）' : ''}。名字可以在项目设置里修改。`, 'ok', 7000);
    };
    const dismiss = async (forever) => {
      await Z.try('chats:nudgeDismiss', chatId, forever);
      if (this.chat && this.chat.id === chatId) this.chat.projectNudge = { ...(this.chat.projectNudge || {}), status: 'dismissed' };
      if (forever) { Z.App.settings.projectNudgeOff = true; Z.toast('以后不再提示。可以在「设置 → AI 行为」里重新打开', 'ok', 5000); }
      el.remove();
    };
    Z.$('[data-nz-later]', el).onclick = () => dismiss(false);
    Z.$('[data-nz-off]', el).onclick = (e) => { e.preventDefault(); dismiss(true); };
    return el;
  },

  bindSug(root) {
    Z.$$('[data-sug]', root).forEach((b) => {
      b.onclick = () => {
        if (b.dataset.sug === '__project') return Z.Project.open();
        const ta = Z.$('[data-input]', this.el);
        this.setInput(ta, b.dataset.sug);
        ta.focus();
      };
    });
  },

  /** 1.21.0：开场页——带身份的问候、硬件状态条、"接着做"卡片、按情况变化的建议、轮换小提示 */
  welcomeHtml() {
    const p = this.project();
    const h = new Date().getHours();
    const hello = h < 6 ? '夜深了' : h < 11 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好';
    const title = p ? Z.Welcome.pick({ project: p, pending: this.pendingMem, hardwareReady: !!(Z.App.serialOpen && p), seed: new Date().getDate() }) : `${hello}，我是 ZCraft`;
    const sub = p ? `${Z.esc(p.mcu || '未填写主控')} · ${p.wiring && p.wiring.length ? p.wiring.length + ' 条接线' : '未登记接线'}` : '你的嵌入式开发助手：写代码、查报错、编译烧录、读串口，直接说你想做什么';
    return `<div class="welcome">
      <div class="wel-glow" aria-hidden="true"></div>
      <img class="mark" src="img/mark.png" alt="">
      <h2>${p ? '' : `<span class="wel-hello">${hello}，</span>`}${Z.esc(p ? title : '我是 ZCraft')}</h2>
      <p class="wel-sub">${sub}</p>
      <div class="wel-hw hidden" data-wel-hw></div>
      <div class="suggest" data-wel-sug>${this.sugHtml(p, false)}</div>
      <div class="wel-cont hidden" data-wel-cont><div class="wel-sec">接着做</div><div class="wel-cards" data-wel-cards></div></div>
      ${p ? '' : `<button class="wel-link" data-sug="__project">${Z.icon('cpu')}做具体项目？新建项目并填写主控和接线，AI 会更懂你的硬件</button>`}
    </div>`;
  },

  sugHtml(p, board) {
    const sug = p ? (board ? [
      ['serial', '看看串口输出', '帮我看看单片机串口打印的内容是否正常，有异常就分析原因。'],
      ['zap', '烧录并验证', '帮我编译、烧录到板子，读取串口输出看运行结果；有问题就找到原因、修改代码、重新烧录，直到结果正常。'],
      ['hammer', '编译并修复错误', '帮我编译一下当前工程，如果有错误请分析原因并修复。'],
      ['bulb', '下一步做什么', `我的项目是「${p.name}」${p.goal ? '：' + p.goal : ''}。看看现在的进度，建议下一步做什么。`],
    ] : [
      ['bulb', '规划开发步骤', `我的项目是「${p.name}」${p.goal ? '：' + p.goal : ''}。请帮我拆分开发步骤，先从最简单的功能开始。`],
      ['hammer', '编译并修复错误', '帮我编译一下当前工程，如果有错误请分析原因并修复。'],
      ['cpu', '检查接线和引脚', '帮我检查一下这个项目的接线和引脚分配有没有冲突或不合理的地方。'],
      ['book', '解释现有代码', '帮我梳理一下这个工程现有代码的结构和各个模块的作用。'],
    ]) : [
      ['bulb', '点亮 LED', '用 STM32F103C8T6 让 PC13 上的 LED 每秒闪烁一次，标准库写法，并解释每一步。'],
      ['wave', '读温湿度', 'STM32 读取 DHT11 温湿度，每秒通过串口 1 打印一次，接线是 PA0 接 DATA。'],
      ['alert', '查编译报错', 'Keil 编译报错 L6218E: Undefined symbol，是什么原因，怎么解决？'],
      ['calc', '算 PWM 参数', '72MHz 的 STM32 要输出 20kHz 的 PWM 控制电机，PSC 和 ARR 怎么设置？'],
    ];
    return sug.map(([i, t, x]) => `<button data-sug="${Z.esc(x)}" title="${Z.esc(x)}">${Z.icon(i)}<span>${t}</span></button>`).join('');
  },

  async fillWelcome(inner) {
    const wel = Z.$('.welcome', inner);
    if (!wel) return;
    const chatKey = this.chat ? this.chat.id : null;
    const stale = () => !document.body.contains(wel) || (this.chat ? this.chat.id : null) !== chatKey;
    const p = this.project();
    // 硬件状态：只在检测到设备时显示
    const [ports, st] = await Promise.all([Z.call('serial:list').catch(() => []), Z.call('serial:status').catch(() => ({}))]);
    if (stale()) return;
    if (ports.length) {
      const hw = Z.$('[data-wel-hw]', wel);
      const items = ports.slice(0, 3).map((x) => `${Z.esc(x.path.replace(/^\/dev\//, ''))}${x.chip ? ' · ' + Z.esc(x.chip) : ''}`);
      hw.innerHTML = `<span class="dot ${st.open ? 'on' : ''}"></span>${st.open ? '串口已打开' : '检测到设备'}：${items.join('，')}${ports.length > 3 ? ` 等 ${ports.length} 个` : ''}<span class="wel-hw-go">打开串口面板 ${Z.icon('right')}</span>`;
      hw.classList.remove('hidden');
      hw.onclick = () => this.toggleSide('serial');
      if (p) { Z.$('[data-wel-sug]', wel).innerHTML = this.sugHtml(p, true); this.bindSug(wel); }
    }
    // 接着做：没做完的任务、待确认的记忆、最近的项目（最多 3 张）
    const cards = [];
    const tasks = await Z.call('tasks:list', { limit: 30 }).catch(() => []);
    if (stale()) return;
    const weekAgo = Date.now() - 7 * 86400000;
    const chatIds = new Set((this.chats || []).map((c) => c.id));
    const undone = tasks.find((t) => ['failed', 'cancelled', 'interrupted', 'waiting_user'].includes(t.status) && (t.created_at || 0) > weekAgo && chatIds.has(t.chat_id) && (!p || t.project_id === p.id));
    if (undone) cards.push({ icon: 'refresh', t: '上次没做完', s: undone.title || '未命名任务', run: () => this.open(undone.chat_id) });
    if (p && this.pendingMem) cards.push({ icon: 'book', t: `${this.pendingMem} 条记忆待确认`, s: '确认后 AI 会按它们来做', run: () => Z.Memory.open(p.id, 'proposals') });
    if (!p) {
      const last = {};
      for (const c of this.chats || []) if (c.projectId) last[c.projectId] = Math.max(last[c.projectId] || 0, Z.chatTime(c));
      const recent = (Z.App.projects || []).filter((x) => !x.archived).sort((a, b) => (last[b.id] || b.createdAt || 0) - (last[a.id] || a.createdAt || 0));
      for (const x of recent) { if (cards.length >= 3) break; cards.push({ icon: 'cpu', t: x.name, s: `${x.mcu || '未填写主控'}${last[x.id] ? ' · ' + Z.relTime(last[x.id]) : ''}`, run: () => this.selectProject(x.id, true) }); }
    }
    if (!cards.length) return;
    const box = Z.$('[data-wel-cards]', wel);
    box.innerHTML = '';
    for (const c of cards.slice(0, 3)) {
      const el = Z.html(`<button class="wel-card">${Z.icon(c.icon)}<span class="grow"><b>${Z.esc(c.t)}</b><small>${Z.esc(c.s)}</small></span>${Z.icon('right')}</button>`);
      el.onclick = c.run;
      box.appendChild(el);
    }
    Z.$('[data-wel-cont]', wel).classList.remove('hidden');
  },



  msgEl(m) {
    if (m.role === 'user') {
      const uel = Z.html(`<div class="msg user"><div>
        ${m.images && m.images.length ? `<div class="imgs">${m.images.map((s) => `<img src="${s}">`).join('')}</div>` : ''}
        ${m.files && m.files.length ? `<div class="ufiles">${m.files.map((f) => `<button class="ufile" data-upath="${Z.esc(f.path)}" title="${Z.esc(f.path)}">${Z.icon(f.kind === 'archive' ? 'box' : f.kind === 'audio' ? 'wave' : 'file')}<span class="ellipsis">${Z.esc(f.name)}</span>${f.size ? `<span class="muted">${Z.fmtSize(f.size)}</span>` : ''}</button>`).join('')}</div>` : ''}
        ${m.text ? `<div class="bubble ${m.text.length > 600 ? 'clamp' : ''}">${Z.esc(m.text)}</div>${m.text.length > 600 ? '<button class="link small bubble-more" data-more-txt>展开全部</button>' : ''}` : ''}
        ${m.contextReset ? `<div class="ctx-reset small muted">${Z.icon('refresh')}${{ auto: '对话较长，ZCraft 已自动整理上下文，从这里起在新的会话中继续', manual: '已按你的要求整理上下文，从这里起在新的会话中继续', plan: '分步任务：这一步在新的会话中进行', moved: '对话已移动到新的项目，从这里起在新的会话中继续', unattended: '无人值守：新的一轮在新的会话中进行' }[m.contextReset] || '从这里起在新的会话中继续'}</div>` : ''}
        ${(m.mode && m.mode !== 'auto') || m.resumeOf ? `<div class="umeta">${m.mode && m.mode !== 'auto' ? `<span class="tag">${Z.esc((this.MODES[m.mode] || {}).name || m.mode)}模式</span>` : ''}${m.resumeOf ? '<span class="tag">从断点继续</span>' : ''}</div>` : ''}</div></div>`);
      Z.$$('[data-upath]', uel).forEach((b) => { b.onclick = () => Z.call('shell:openPath', b.dataset.upath); b.oncontextmenu = (e) => { e.preventDefault(); Z.menu({ x: e.clientX, y: e.clientY }, [{ label: '打开', icon: 'external', run: () => Z.call('shell:openPath', b.dataset.upath) }, { label: '在资源管理器中显示', icon: 'folder', run: () => Z.call('shell:showItem', b.dataset.upath) }]); }; });
      const more = Z.$('[data-more-txt]', uel);
      if (more) more.onclick = () => { const bb = Z.$('.bubble', uel); const open = bb.classList.toggle('clamp'); more.textContent = open ? '展开全部' : '收起'; };
      return uel;
    }
    const el = Z.html(`<div class="msg ai"><div class="ava"><img src="img/mark.png" alt=""></div><div class="content"></div></div>`);
    const c = Z.$('.content', el);
    this.appendBlocks(c, m.blocks || [], { ms: m.usage && m.usage.ms });
    if (m.error) {
      const eb = Z.html(`<div class="msg-error">${Z.esc(m.error)} <button class="btn ghost sm" data-fberr>反馈这个问题</button></div>`);
      Z.$('[data-fberr]', eb).onclick = () => Z.Feedback.fromError(m.error, { source: '对话出错', chatId: this.chat && this.chat.id, turnId: m.turnId });
      c.appendChild(eb);
    }
    if (m.status === 'stopped') c.appendChild(Z.html(`<div class="msg-foot">${Z.icon('stop')}已停止生成</div>`));
    // 1.25.0：程序核对结论、独立审查指出的需求以外的改动（AI 被要求更正 / 说明后仍然存在时才有）
    // 1.26.0：修 bug 任务的复现结果
    if (m.reproNote && m.reproNote.status === 'verified') c.appendChild(Z.html(`<div class="verify-note ok"><div class="vn-h">${Z.icon('check')}<b>已复现并确认修好</b></div><div class="vn-i">改动前用「${Z.esc(m.reproNote.check)}」复现出问题，改完后同一个检查通过。</div>${m.reproNote.regression ? `<div class="small muted">${Z.esc(m.reproNote.regression)}</div>` : ''}</div>`));
    else if (m.reproNote && m.reproNote.status === 'unverified') c.appendChild(Z.html(`<div class="verify-note warn"><div class="vn-h">${Z.icon('alert')}<b>未经复现验证</b></div><div class="vn-i">${Z.esc(m.reproNote.reason || '')}</div><div class="small muted">这次修改没有用程序复现过问题，是否修好需要你实际确认。</div></div>`));
    if (m.claimNotes && m.claimNotes.length) c.appendChild(Z.html(`<div class="verify-note warn"><div class="vn-h">${Z.icon('alert')}<b>程序核对：这几句结论在本轮的记录里找不到依据</b></div>${m.claimNotes.map((x) => `<div class="vn-i">「${Z.esc(x.sentence)}」<span class="muted">—— ${Z.esc(x.why)}</span></div>`).join('')}<div class="small muted">记录指本轮的编译、测试、下载和串口输出。实际情况请以你自己的验证为准。</div></div>`));
    if (m.outOfScope && m.outOfScope.length) c.appendChild(Z.html(`<details class="verify-note"><summary class="vn-h">${Z.icon('route')}<b>独立审查：${m.outOfScope.length} 处改动在需求清单里找不到依据</b><span class="muted small">（点开看；AI 已被要求撤回或说明理由）</span></summary>${m.outOfScope.map((x) => `<div class="vn-i">${x.file ? `<span class="mono">${Z.esc(x.file)}</span>：` : ''}${Z.esc(x.what)}${x.why ? `<span class="muted"> —— ${Z.esc(x.why)}</span>` : ''}</div>`).join('')}</details>`));
    if (m.artifacts && m.artifacts.length) c.appendChild(this.artifactCards(m.artifacts));
    if (m.files && m.files.length) c.appendChild(this.filesEl(m));
    if (m.taskId) c.appendChild(Z.html(`<div data-taskchip="${Z.esc(m.taskId)}"></div>`));
    if (m.refCases && m.refCases.length && Z.Cases) c.appendChild(Z.Cases.refEl(m.refCases));
    if (m.caseSuggest && Z.Cases) { const sg = Z.html('<div></div>'); c.appendChild(sg); Z.Cases.suggestEl(sg, m.caseSuggest); }
    const text = (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');
    const isLast = this.chat && this.chat.messages && this.chat.messages[this.chat.messages.length - 1] === m;
    const foot = Z.html(`<div class="msg-foot">
      ${text ? `<button class="btn ghost sm icon" data-cp title="复制" aria-label="复制">${Z.icon('copy')}</button>` : ''}
      <button class="btn ghost sm icon rate ${m.rating === 1 ? 'on' : ''}" data-rate="1" title="有帮助" aria-label="有帮助">👍</button>
      <button class="btn ghost sm icon rate ${m.rating === -1 ? 'on' : ''}" data-rate="-1" title="没帮助" aria-label="没帮助">👎</button>
      ${isLast ? `<button class="btn ghost sm icon" data-regen title="重新生成：把上一条消息再发一次" aria-label="重新生成">${Z.icon('refresh')}</button>` : ''}
      <button class="btn ghost sm" data-fbm title="就这条回复反馈问题（可以选择附带这一轮的记录）">${Z.icon('chat')}反馈</button>
      <span class="grow"></span>
      <span>${Z.fmtTime(m.createdAt)}</span>
      ${m.usage && m.usage.ms ? `<span>· 用时 ${(m.usage.ms / 1000).toFixed(1)} 秒</span>` : ''}</div>`);
    const cp = Z.$('[data-cp]', foot);
    if (cp) cp.onclick = () => Z.copy(text);
    Z.$$('[data-rate]', foot).forEach((b) => { b.onclick = async () => {
      const v = +b.dataset.rate;
      m.rating = m.rating === v ? 0 : v;
      Z.$$('[data-rate]', foot).forEach((x) => x.classList.toggle('on', +x.dataset.rate === m.rating));
      await Z.call('chats:rate', this.chat.id, m.turnId || m.createdAt, m.rating).catch(() => {});
      if (m.rating === -1) Z.toast('收到。想说说哪里不好，可以点"反馈"', '', 3000);
    }; });
    const rg = Z.$('[data-regen]', foot);
    if (rg) rg.onclick = () => this.regenerate();
    Z.$('[data-fbm]', foot).onclick = () => Z.Feedback.open('bug', { from: 'message', chatId: this.chat && this.chat.id, turnId: m.turnId, taskId: m.taskId });
    c.appendChild(foot);
    return el;
  },

  /** 1.21.0：重新生成 —— 把最后一条用户消息再发一次（附件不再重复上传） */
  regenerate() {
    if (!this.chat) return;
    if (this.live[this.chat.id] && this.live[this.chat.id].running) return Z.toast('正在回复中，稍后再试');
    const u = [...this.chat.messages].reverse().find((x) => x.role === 'user' && x.text);
    if (!u) return Z.toast('没有可以重新发送的消息');
    this.send(u.text, {}, u.mode || 'auto');
  },

  /**
   * 渲染块（1.20.0 起）：过程默认收起。
   * - 思考内容不显示；
   * - 所有工具调用和工具之间的过程性文字收进一行"用时 / 做了什么 ⌄"，点开才看细节；
   * - 最后一次工具调用之后的文字（结论）和你中途的补充照常显示。
   */
  appendBlocks(container, blocks, o = {}) {
    // 1.31.0：任务进行中发来的消息（steer）像普通消息一样显示成你的气泡，AI 的后续过程接在它下面
    if (blocks.some((b) => b.type === 'steer')) {
      let seg = [];
      const flush = (last) => { if (seg.length) this.appendBlocks(container, seg, { ...o, live: last ? o.live : false, ms: last ? o.ms : undefined }); seg = []; };
      blocks.forEach((b) => {
        if (b.type !== 'steer') { seg.push(b); return; }
        flush(false);
        container.appendChild(this.steerBubble(b));
      });
      flush(true);
      return;
    }
    let lastTool = -1;
    blocks.forEach((b, i) => { if (b.type === 'tool') lastTool = i; });
    const textEl = (b, muted) => { const d = document.createElement('div'); d.className = 'md' + (muted ? ' proc-text' : ''); d.innerHTML = Z.md(b.text); return d; };
    // 1.24.0：任务进行中的旁路回复（主任务没停，另开一个不带工具的会话根据实时进度回答）
    const compactEl = () => Z.html(`<div class="ctx-reset small muted">${Z.icon('refresh')}上下文较长，已自动整理前面的过程，任务继续</div>`);
    const sideEl = (b) => Z.html(`<div class="side-reply"><div class="sr-h small muted">${Z.icon('route')}<span>任务没有中断，先根据当前进度回复你</span></div><div class="sr-t">${Z.esc(b.text)}</div></div>`);
    if (lastTool >= 0) {
      const proc = Z.html(`<details class="proc"><summary>${Z.icon('right')}<span data-procsum>${Z.esc(this.procSummary(blocks, o))}</span></summary><div class="proc-body"></div></details>`);
      const body = Z.$('.proc-body', proc);
      let group = null;
      blocks.slice(0, lastTool + 1).forEach((b) => {
        if (b.type === 'tool') {
          if (!group) { group = Z.html('<div class="tool-group"></div>'); body.appendChild(group); }
          group.appendChild(this.toolEl(b));
          return;
        }
        group = null;
        if (b.type === 'text' && String(b.text || '').trim()) body.appendChild(textEl(b, true));
        else if (b.type === 'compact') body.appendChild(compactEl(b));
      });
      if (o.live) {
        if (this.liveProcOpen) proc.open = true;
        proc.addEventListener('toggle', () => { this.liveProcOpen = proc.open; });
      }
      container.appendChild(proc);
      blocks.slice(0, lastTool + 1).filter((b) => b.type === 'side_reply').forEach((b) => container.appendChild(sideEl(b)));
    }
    for (const b of blocks.slice(lastTool + 1)) {
      if (b.type === 'side_reply') container.appendChild(sideEl(b));
      else if (b.type === 'compact') container.appendChild(compactEl(b));
      else if (b.type === 'text') container.appendChild(textEl(b, false));
    }
  },

  /** 任务进行中发的消息：和普通消息一样的气泡（在 AI 回复的流里，右对齐） */
  steerBubble(b) {
    const el = Z.html(`<div class="msg user steer-msg" data-steer="${Z.esc(b.id || '')}"><div>
      ${(b.images || []).length ? `<div class="imgs">${b.images.map((t) => `<img src="${t}" alt="">`).join('')}</div>` : ''}
      ${b.text ? `<div class="bubble">${Z.esc(b.text)}</div>` : ''}</div></div>`);
    return el;
  },

  /** 过程摘要："用时 57 秒 · 运行了 3 条命令、改了 2 个文件" */
  procSummary(blocks, o = {}) {
    const tools = blocks.filter((b) => b.type === 'tool');
    const n = { cmd: 0, edit: 0, read: 0, other: 0 };
    for (const b of tools) {
      if (/^(Bash|PowerShell)$/.test(b.name)) n.cmd++;
      else if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(b.name)) n.edit++;
      else if (/^(Read|Glob|Grep|WebSearch|WebFetch)$/.test(b.name) || /doc_|chip_info|module_info|search|_read/.test(b.name)) n.read++;
      else n.other++;
    }
    const parts = [n.cmd && `运行了 ${n.cmd} 条命令`, n.edit && `改了 ${n.edit} 处文件`, n.read && `查阅 ${n.read} 次`, n.other && `用了 ${n.other} 个工具`].filter(Boolean).join('、');
    if (o.live) {
      const cur = tools.filter((b) => (b.status || 'running') === 'running').pop();
      return (cur ? '正在' + this.toolTitle(cur).name : '处理中') + (parts ? ' · 已' + parts : '');
    }
    const fail = tools.filter((b) => b.status === 'error').length;
    return (o.ms ? `用时 ${Math.round(o.ms / 1000)} 秒 · ` : '') + (parts || '已完成') + (fail ? `（${fail} 步失败）` : '');
  },

  TOOL_NAMES: {
    Read: ['读取文件', 'file'], Write: ['写入文件', 'edit'], Edit: ['修改文件', 'edit'], MultiEdit: ['修改文件', 'edit'],
    Glob: ['查找文件', 'search'], Grep: ['搜索代码', 'search'], Bash: ['执行命令', 'serial'], PowerShell: ['执行命令', 'serial'],
    WebSearch: ['联网搜索', 'search'], WebFetch: ['读取网页', 'link'], TodoWrite: ['更新任务清单', 'list'], Task: ['子任务', 'sparkles'], Agent: ['子任务', 'sparkles'],
    mcp__zcraft__chip_info: ['查询芯片资料', 'cpu'], mcp__zcraft__module_info: ['查询模块资料', 'box'], mcp__zcraft__keil_error_help: ['查询 Keil 报错', 'book'],
    mcp__zcraft__keil_build: ['Keil 编译', 'hammer'], mcp__zcraft__keil_flash: ['下载到芯片', 'zap'], mcp__zcraft__serial_ports: ['识别 USB 设备', 'usb'],
    mcp__zcraft__serial_log: ['读取串口数据', 'serial'], mcp__zcraft__serial_send: ['串口发送', 'serial'], mcp__zcraft__serial_test: ['串口自动测试', 'checkc'],
    mcp__zcraft__wave_stats: ['波形分析', 'wave'], mcp__zcraft__driver_list: ['查看驱动库', 'box'], mcp__zcraft__driver_install: ['添加驱动到工程', 'download'], mcp__zcraft__doc_export: ['生成 Word / PDF 文档', 'file'], mcp__zcraft__task_split: ['分步计划', 'list'],
    mcp__zcraft__calc_timer: ['计算定时器参数', 'calc'], mcp__zcraft__calc_baud: ['计算波特率', 'calc'], mcp__zcraft__code_check: ['代码检测', 'shield'],
    mcp__zcraft__pack_search: ['搜索芯片包', 'package'], mcp__zcraft__wiring_check: ['检查接线', 'shield'], mcp__zcraft__hardware_status: ['读取硬件状态', 'usb'],
    mcp__zcraft__project_context: ['读取项目上下文', 'book'], mcp__zcraft__memory_propose: ['提交候选记忆', 'save'], mcp__zcraft__progress_update: ['更新进度', 'list'],
    mcp__zcraft__diagnostic_record: ['记录诊断', 'shield'], mcp__zcraft__user_action_request: ['请你动手操作', 'wrench'], mcp__zcraft__wiring_ask: ['向你确认接线', 'link'], mcp__zcraft__doc_search: ['查阅数据手册', 'book'], mcp__zcraft__doc_read: ['阅读数据手册', 'book'], mcp__zcraft__ioc_info: ['读取 CubeMX 配置', 'cpu'], mcp__zcraft__calc_clock: ['计算时钟树', 'calc'],
    mcp__zcraft__project_health: ['工程体检', 'shield'], mcp__zcraft__map_analyze: ['内存占用分析', 'gauge'], mcp__zcraft__register_snapshot: ['读取寄存器快照', 'cpu'], mcp__zcraft__bug_repro: ['记录排查思路', 'list'], mcp__zcraft__run_saved_tests: ['执行保存的测试用例', 'check'], mcp__zcraft__calc_checksum: ['计算校验值', 'calc'], mcp__zcraft__calc_adc: ['ADC 换算', 'calc'],
    mcp__zcraft__req_analyze: ['分析需求', 'list'], mcp__zcraft__req_confirm: ['和你确认需求', 'list'], mcp__zcraft__resource_check: ['检查引脚和外设资源', 'shield'], mcp__zcraft__code_generate: ['生成初始化代码', 'edit'],
    mcp__zcraft__host_test: ['电脑上跑单元测试', 'check'], mcp__zcraft__static_check: ['静态检查', 'shield'], mcp__zcraft__hw_research: ['研究硬件资料', 'book'], mcp__zcraft__arch_plan: ['设计软件架构', 'sparkles'],
    mcp__zcraft__bom_budget: ['列物料清单和预算', 'calc'],
    mcp__zcraft__plan_record: ['记录方案决策', 'route'], mcp__zcraft__test_freeze: ['冻结验收测试', 'shield'], mcp__zcraft__test_unfreeze: ['申请修改冻结的测试', 'shield'],
    mcp__zcraft__asset_propose: ['沉淀驱动资产', 'box'], mcp__zcraft__asset_status: ['检查工程用到的资产', 'box'], mcp__zcraft__panel_open: ['打开面板', 'grid'], mcp__zcraft__schedule_task: ['创建定时任务', 'clock'],
  },

  toolTitle(b) {
    const [name, icon] = this.TOOL_NAMES[b.name] || [b.name.replace(/^mcp__\w+__/, ''), 'wrench'];
    const i = b.input || {};
    const arg = i.file || i.command || i.pattern || i.query || i.chip || i.module || i.url || i.keyword || i.expect || i.action || i.title || i.symptom || '';
    return { name, icon, arg: String(arg).split('\n')[0].slice(0, 90) };
  },

  toolEl(b) {
    const t = this.toolTitle(b);
    const st = b.status || 'running';
    const el = Z.html(`<details class="tool" data-tool="${Z.esc(b.id)}"><summary>${Z.icon(t.icon)}<span class="tname">${Z.esc(t.name)}</span><span class="targ ellipsis">${Z.esc(t.arg)}</span>
      <span class="st ${st}" title="${{ cancelled: '已取消', unknown: '结果未知', error: '失败' }[st] || ''}">${Z.icon(st === 'running' ? 'loader' : st === 'ok' ? 'check' : st === 'cancelled' || st === 'unknown' ? 'stop' : 'xc')}</span></summary><div class="tbody"></div></details>`);
    el.addEventListener('toggle', () => {
      if (!el.open) return;
      const body = Z.$('.tbody', el);
      const i = b.input || {};
      let html = '';
      if (i.old !== undefined || i.new !== undefined) html += Z.diffHtml(i.old, i.new);
      else if (i.edits) html += i.edits.map((e) => Z.diffHtml(e.old, e.new)).join('');
      else if (i.content !== undefined) html += Z.diffHtml('', i.content);
      else if (i.command) html += `<pre>${Z.esc(i.command)}</pre>`;
      else if (i.todos) html += i.todos.map((x) => `<div>${x.status === 'completed' ? '✅' : x.status === 'in_progress' ? '▶️' : '⬜'} ${Z.esc(x.content)}</div>`).join('');
      else if (Object.keys(i).length) html += `<div class="perm-kv">${Z.esc(Object.entries(i).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}：${typeof v === 'string' ? v : JSON.stringify(v)}`.slice(0, 400)).join('\n'))}</div>`;   // 参数逐项列出，不显示整段 JSON
      if (b.result) html += `<div class="small muted" style="margin:8px 0 4px">结果</div><pre>${Z.esc(b.result)}</pre>`;
      if (['error', 'unknown', 'cancelled'].includes(b.status)) html += `<div style="margin-top:6px"><button class="btn ghost sm" data-fbt>${Z.icon('chat')}反馈这个步骤的问题</button></div>`;
      body.innerHTML = html || '<span class="muted small">无详细信息</span>';
      const fbt = Z.$('[data-fbt]', body);
      if (fbt) fbt.onclick = (e) => { e.preventDefault(); const msg = el.closest('[data-turn]'); Z.Feedback.open('bug', { from: 'tool', chatId: this.chat && this.chat.id, toolId: b.id, turnId: b.turnId || (msg && msg.dataset.turn) || this.turnOfTool(b.id) }); };
    });
    return el;
  },

  /** 1.20.0：成果文件卡片。点击直接打开；⋯ 菜单：打开 / 在资源管理器中显示 / 复制路径 */
  artifactCards(list) {
    const kind = (n) => {
      const e = (n.split('.').pop() || '').toLowerCase();
      if (e === 'pdf') return ['pdf', 'PDF'];
      if (/^docx?$/.test(e)) return ['doc', 'Word'];
      if (/^(xlsx?|csv)$/.test(e)) return ['xls', '表格'];
      if (/^pptx?$/.test(e)) return ['ppt', '演示'];
      if (/^(zip|7z|rar|tar|gz)$/.test(e)) return ['zip', '压缩包'];
      if (/^(png|jpe?g|gif|svg|webp|bmp)$/.test(e)) return ['img', '图片'];
      if (/^(mp3|wav|flac|ogg|mp4|mov)$/.test(e)) return ['media', '音视频'];
      if (/^(hex|bin|elf|axf|uf2|apk|exe|msi)$/.test(e)) return ['bin', '程序'];
      return ['file', e.toUpperCase() || '文件'];
    };
    const size = (b) => b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b >= 1024 ? (b / 1024).toFixed(1) + ' KB' : b + ' B';
    const SHOW = 4;
    const box = Z.html('<div class="art-cards"></div>');
    const render = (all) => {
      box.innerHTML = '';
      (all ? list : list.slice(0, SHOW)).forEach((a) => {
        const [k, label] = kind(a.name);
        const card = Z.html(`<div class="art-card" role="button" tabindex="0" title="${Z.esc(a.path)}"><span class="ac-ico ac-${k}">${Z.icon(k === 'img' ? 'image' : k === 'zip' ? 'package' : 'file')}</span>
          <span class="ac-txt"><span class="ac-name ellipsis">${Z.esc(a.name)}</span><span class="ac-meta">${label} · ${size(a.size || 0)}</span></span>
          <button class="btn ghost sm ac-more" aria-label="更多操作">⋯</button></div>`);
        const open = async () => { const err = await Z.call('shell:openPath', a.path); if (err) Z.toast('打不开这个文件：' + err, 'warn'); };
        card.onclick = (e) => { if (e.target.closest('.ac-more')) return; open(); };
        card.onkeydown = (e) => { if (e.key === 'Enter') open(); };
        Z.$('.ac-more', card).onclick = (e) => {
          e.stopPropagation();
          Z.menu(e.currentTarget, [
            { label: '打开', icon: 'file', run: open },
            { label: '在资源管理器中显示', icon: 'folder', run: () => Z.call('shell:showItem', a.path) },
            { label: '复制路径', icon: 'copy', run: () => { Z.copy(a.path); Z.toast('已复制路径'); } },
          ]);
        };
        box.appendChild(card);
      });
      if (!all && list.length > SHOW) {
        const more = Z.html(`<button class="btn ghost sm ac-all">查看所有产物（${list.length}）${Z.icon('right')}</button>`);
        more.onclick = () => render(true);
        box.appendChild(more);
      }
    };
    render(false);
    return box;
  },

  /** 根据工具 ID 找到它所在的那一轮 */
  turnOfTool(id) {
    for (const m of (this.chat ? this.chat.messages : [])) if (m.role === 'assistant' && (m.blocks || []).some((b) => b.id === id)) return m.turnId;
    return '';
  },

  filesEl(m) {
    if (m.checkpoint) return this.cpFilesEl(m);
    const el = Z.html(`<div class="files-box"><div class="fh">${Z.icon('file')}<span class="grow">本轮修改了 ${m.files.length} 个文件${m.undone ? '（已撤销）' : ''}</span>
      ${m.undone ? '' : `<button class="btn sm" data-undo>${Z.icon('undo')}撤销本轮修改</button>`}</div><div class="fl"></div></div>`);
    const fl = Z.$('.fl', el);
    for (const f of m.files) {
      const it = Z.html(`<div class="f">${Z.icon(f.created ? 'plus' : 'edit')}<span class="grow ellipsis">${Z.esc(f.path)}</span><span class="small muted">查看差异</span></div>`);
      it.onclick = async () => {
        const d = await Z.try('engine:diff', this.chat.id, m.turnId, f.path);
        if (!d) return;
        Z.modal({ title: f.path.split(/[\\/]/).pop() + (d.created ? '（新建）' : ''), cls: 'wide', body: Z.diffHtml(d.before, d.after, 4), foot: null });
      };
      fl.appendChild(it);
    }
    const u = Z.$('[data-undo]', el);
    if (u) {
      u.onclick = async () => {
        if (!await Z.confirm('撤销本轮修改', '会把这一轮 AI 修改过的文件恢复到修改前的样子（通过命令行产生的修改无法撤销）。确定吗？', { ok: '撤销' })) return;
        const r = await Z.try('engine:undo', this.chat.id, m.turnId);
        Z.toast(`已恢复 ${r.length} 个文件`);
        this.chat = await Z.call('chats:get', this.chat.id);
        this.renderMessages();
      };
    }
    return el;
  },

  /** 基于工程检查点的改动列表：包括命令行修改、新建、删除 */
  cpFilesEl(m) {
    const n = { modified: 0, created: 0, deleted: 0 };
    for (const f of m.files) n[f.change]++;
    const sum = [n.modified && `修改 ${n.modified}`, n.created && `新建 ${n.created}`, n.deleted && `删除 ${n.deleted}`].filter(Boolean).join(' · ');
    const el = Z.html(`<div class="files-box"><div class="fh">${Z.icon('file')}<span class="grow">本轮工程改动：${sum}${m.undone ? '（已撤销）' : ''}</span>
      <button class="btn sm" data-undo>${Z.icon('undo')}${m.undone ? '查看 / 再次恢复' : '撤销本轮修改'}</button></div><div class="fl"></div></div>`);
    const fl = Z.$('.fl', el);
    const ICON = { modified: 'edit', created: 'plus', deleted: 'trash' };
    const NAME = { modified: '修改', created: '新建', deleted: '删除' };
    for (const f of m.files.slice(0, 30)) {
      const it = Z.html(`<div class="f">${Z.icon(ICON[f.change])}<span class="grow ellipsis mono small">${Z.esc(f.rel)}</span><span class="small muted">${NAME[f.change]} · 查看差异</span></div>`);
      it.onclick = async () => {
        const d = await Z.try('checkpoint:diff', this.chat.id, m.turnId, f.rel);
        if (!d) return;
        Z.modal({ title: `${f.rel}：本轮开始前 → 现在`, cls: 'wide', foot: null, body: d.binary ? '<div class="empty small">二进制文件，无法显示文字差异。</div>' : Z.diffHtml(d.before, d.after, 4) });
      };
      fl.appendChild(it);
    }
    if (m.files.length > 30) fl.appendChild(Z.html(`<div class="small muted" style="padding:4px 8px">还有 ${m.files.length - 30} 个文件，点"撤销本轮修改"查看全部</div>`));
    Z.$('[data-undo]', el).onclick = () => Z.Tasks.restore(this.chat.id, m, async () => {
      this.chat = await Z.call('chats:get', this.chat.id);
      this.renderMessages();
    });
    return el;
  },

  /** 读取本对话的任务记录，填充任务状态，并在末尾显示"从断点继续" */
  async loadTasks() {
    if (!this.chat) return;
    const chatId = this.chat.id;
    const list = await Z.call('tasks:list', { chatId }).catch(() => []);
    if (!this.chat || this.chat.id !== chatId) return;
    this.taskMap = Object.fromEntries(list.map((t) => [t.id, t]));
    this.paintTasks();
    if (this.showHw && this.sideTab === 'artifacts') this.renderArtifacts();
  },

  paintTasks() {
    if (!this.chat || !this.el) return;
    const map = this.taskMap || {};
    Z.$$('[data-taskchip]', this.el).forEach((d) => {
      const t = map[d.dataset.taskchip];
      if (!t) return;
      // 1.20.0：顺利完成的任务不再在每条回复下面显示任务条（减少无关信息）；失败、部分完成、等你处理时才显示
      if (t.status === 'done' && t.outcome !== 'partial' && t.verification !== 'needs_recheck') { d.innerHTML = ''; return; }
      d.innerHTML = Z.Tasks.chipHtml(t);
      Z.$('[data-open-task]', d).onclick = () => Z.Tasks.open(t);
    });
    const old = Z.$('[data-taskbar]', this.el);
    if (old) old.remove();
    if (this.live[this.chat.id]) return;
    const latest = Object.values(map).sort((a, b) => b.created_at - a.created_at)[0];
    if (!latest || !Z.Tasks.canResume(latest)) return;
    const inner = Z.$('[data-inner]', this.el);
    if (!inner) return;
    const wrap = Z.html('<div data-taskbar></div>');
    wrap.appendChild(Z.Tasks.barEl(latest, this.chat));
    inner.appendChild(wrap);
  },

  liveEl(live) {
    const el = Z.html(`<div class="msg ai" data-live><div class="ava"><img src="img/mark.png" alt=""></div><div class="content"></div></div>`);
    const c = Z.$('.content', el);
    this.appendBlocks(c, live.blocks, { live: true });
    if (live.text) {
      const d = Z.html('<div class="md" data-ltext></div>');
      d.innerHTML = Z.md(live.text);
      c.appendChild(d);
    }
    for (const p of live.perms) c.appendChild(p.kind === 'wiring' || p.kind === 'info' || p.kind === 'workdir' || p.kind === 'plan' || p.kind === 'reqs' || p.kind === 'unfreeze' || p.kind === 'asset_share' ? this.askEl(p) : this.permEl(p));
    if (!live.perms.some((p) => !p.answered)) {
      const t0 = live.startedAt || Date.now();
      c.appendChild(Z.html(`<div class="live-status"><span class="spinner"></span><span data-lstatus>${Z.esc(live.status || '正在思考…')}</span><span class="muted small live-time">进行中 <span data-elapsed="${t0}"></span><span data-eta="${t0}" title="按这个对话最近几轮的用时估算，仅供参考"></span></span></div>`));
      setTimeout(() => this.tickElapsed(), 0);
    }
    return el;
  },

  /** 老记录或没有说明的请求：从已有字段拼一句话，原始参数只放进折叠区（逐项列出，不显示 JSON） */
  permFallback(p) {
    const i = p.input || {};
    const details = [];
    if (i.old !== undefined || i.new !== undefined) details.push({ label: '查看改动', kind: 'diff', old: i.old, new: i.new });
    else if (i.edits) i.edits.forEach((e, n) => details.push({ label: `查看第 ${n + 1} 处改动`, kind: 'diff', old: e.old, new: e.new }));
    else if (i.content !== undefined) details.push({ label: '查看要写入的内容', kind: 'diff', old: '', new: i.content });
    else if (i.command && !i.description) details.push({ label: '查看要执行的命令', kind: 'code', text: i.command });
    else if (i.command) details.push({ label: '查看具体操作', kind: 'text', text: i.command });
    else {
      const rows = Object.entries(i).filter(([k, v]) => v !== undefined && v !== '' && k !== 'preview').map(([k, v]) => `${k}：${typeof v === 'string' ? v : JSON.stringify(v)}`.slice(0, 300));
      if (rows.length) details.push({ label: '查看参数', kind: 'text', text: rows.join('\n') });
    }
    const what = i.description || (i.file ? `AI 要${/^(Write)$/.test(p.tool) ? '写入' : '修改'}文件 ${i.file}。` : `AI 要执行「${p.label}」。`);
    return { title: p.label, what, impact: '', risk: 'normal', details };
  },

  permEl(p) {
    const i = p.input || {};
    // 1.30.1：先用大白话说清楚要做什么、有什么影响；命令、代码改动、参数放进默认折叠的"查看具体内容"，不直接摊开给用户看
    const ex = p.explain || this.permFallback(p);
    const more = (ex.details || []).map((d) => {
      const body = d.kind === 'diff' ? Z.diffHtml(d.old || '', d.new || '') : d.kind === 'code' ? `<pre>${Z.esc(d.text || '')}</pre>` : `<div class="perm-kv">${Z.esc(d.text || '')}</div>`;
      return `<details class="perm-more"><summary class="small">${Z.esc(d.label || '查看具体内容')}</summary>${body}</details>`;
    }).join('') + (i.preview ? `<details class="perm-more"><summary class="small">内容预览</summary><pre>${Z.esc(i.preview)}</pre></details>` : '');
    const risk = ex.risk === 'high' ? 'high' : ex.risk === 'low' ? 'low' : 'normal';
    const el = Z.html(`<div class="perm risk-${risk} ${p.answered ? 'done' : ''}">
      <div class="ph">${Z.icon('shield')}AI 请求：${Z.esc(ex.title || p.label)}${risk === 'high' && !p.answered ? '<span class="perm-badge">请留意</span>' : ''}</div>
      ${p.answered ? '' : `<div class="pb perm-body">
        <div class="perm-what">${Z.esc(ex.what || '')}</div>
        ${ex.impact ? `<div class="perm-impact small">${Z.esc(ex.impact)}</div>` : ''}
        ${more}
      </div>`}
      ${p.flash_quota && !p.answered ? `<div class="small muted" style="padding:0 12px 6px">${p.flash_used_up ? `之前允许的 ${p.flash_used_up.granted} 次烧录已经用完，需要重新允许。` : ''}AI 自主改错时可能需要多次重新烧录：允许多次后，次数内不再逐次询问，用完会再问你。</div>` : ''}
      ${p.answered ? `<div class="pf small muted">${p.answered === 'deny' ? '已拒绝' : p.answered === 'project_always' ? `已允许：项目「${Z.esc(p.project_name)}」以后都不再询问这类操作` : p.answered === 'quota' ? `已允许本任务烧录 ${p.quotaN} 次（这次用掉 1 次）` : '已允许'}</div>` : p.flash_quota ? `<div class="pf">
        <button class="btn primary sm" data-a="allow">${Z.icon('check')}只允许这一次</button>
        <span class="row" style="gap:4px;align-items:center"><button class="btn sm" data-quota>本任务允许烧录</button><select class="input sm" data-qn style="width:64px">${[3, 5, 10].map((n) => `<option value="${n}" ${n === 5 ? 'selected' : ''}>${n}</option>`).join('')}</select><span class="small">次</span></span>
        <span class="grow"></span>
        <button class="btn sm danger" data-a="deny">${Z.icon('x')}拒绝</button></div>` : `${p.always_scope ? `<div class="small muted perm-scope">"本次会话都允许"的范围：${Z.esc(p.always_scope)}</div>` : ''}<div class="pf">
        <button class="btn primary sm" data-a="allow">${Z.icon('check')}允许</button>
        <button class="btn sm" data-a="always" title="${Z.esc('允许范围：' + (p.always_scope || '同类操作') + '。范围之外的操作、危险命令和模式限制不受影响；可以在右侧授权面板随时撤销')}">本次会话都允许</button>
        ${p.project_name ? `<button class="btn sm" data-a="project_always" title="${Z.esc('项目「' + p.project_name + '」下的所有对话（包括以后新建的）都不再询问这类操作。危险命令和烧录仍会询问；可以在右侧授权面板或项目设置里撤销')}">这个项目一直允许</button>` : ''}
        ${/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(p.tool) && this.project() && !this.project().trusted ? `<button class="btn sm" data-trustp title="以后这个项目工程文件夹内的文件修改都自动允许（每轮都有检查点，可以撤销）；执行命令、烧录、串口发送仍会询问">${Z.icon('shield')}信任这个项目</button>` : ''}
        <span class="grow"></span>
        <button class="btn sm danger" data-a="deny">${Z.icon('x')}拒绝</button></div>`}</div>`);
    Z.$$('[data-a]', el).forEach((b) => {
      b.onclick = async () => {
        p.answered = b.dataset.a;
        await Z.call('engine:permission', p.reqId, b.dataset.a);
        this.rerenderLive();
      };
    });
    const qb = Z.$('[data-quota]', el);
    if (qb) qb.onclick = async () => {
      const n = parseInt(Z.$('[data-qn]', el).value, 10) || 5;
      p.answered = 'quota'; p.quotaN = n;
      await Z.call('engine:permission', p.reqId, 'quota', { count: n });
      this.rerenderLive();
    };
    const tp = Z.$('[data-trustp]', el);
    if (tp) tp.onclick = async () => {
      const proj = this.project();
      if (!(await Z.confirm(`信任「${proj.name}」？`, '以后 AI 修改这个项目文件夹里的文件时不再逐次询问。每轮修改前都会自动保存检查点，可以一键撤销。执行命令、烧录程序、串口发送、安装驱动仍然每次询问。'))) return;
      await this.setTrust(proj, true);
      p.answered = 'allow';
      await Z.call('engine:permission', p.reqId, 'allow');
      this.rerenderLive();
    };
    return el;
  },

  /** AI 向用户确认接线：一个具体问题，答案直接记入接线表 */
  /** hardware_ask：一项硬件信息（主控型号、模块型号、波特率等） */
  /** 1.22.0：需求确认卡片——明确需求、隐含需求、待确认问题（带推荐值）、冲突提示，一次确认 */
  reqsAskEl(p) {
    if (p.answered) {
      const a = p.answered;
      const n = Object.keys((a.answers || {})).length;
      const u = (a.unsure || []).length;
      return Z.html(`<div class="perm ask done"><div class="ph">${Z.icon('list')}确认需求：${Z.esc(String(p.goal || '').slice(0, 40))}</div><div class="pf small muted">${Z.icon('check')}已确认${n ? `，改了 ${n} 项推荐值` : '，其余按推荐值'}${u ? `；${u} 项想多了解，AI 会解释后再问` : ''}${a.note ? '；补充：' + Z.esc(a.note) : ''}</div></div>`);
    }
    const q = (p.to_confirm || []);
    const pq = (p.profile_q || []);
    const row = (it, prefix, rec) => {
      const recs = it.multi && rec ? String(rec).split(/[、,，]/).map((x) => x.trim()) : [rec];
      const isRec = (o) => rec && recs.includes(o);
      return `<div class="rq-item ${it.multi ? 'multi' : ''}" data-k="${Z.esc(prefix + it.key)}">
        <div class="rq-q">${Z.esc(it.question || it.q)}${it.multi ? '<span class="tag" style="margin-left:6px">可多选</span>' : ''}${it.why ? `<span class="rq-why">${Z.esc(it.why)}</span>` : ''}${it.explain ? `<div class="rq-explain">${Z.esc(it.explain)}</div>` : ''}</div>
        <div class="rq-opts">${(it.options || it.opts || []).map((o) => `<button class="chip-btn ${isRec(o) ? 'on rec' : ''}" data-o="${Z.esc(o)}">${Z.esc(o)}${isRec(o) ? '<small>推荐</small>' : ''}</button>`).join('')}
          <input class="input sm rq-other" placeholder="其他，直接填" maxlength="80" value="${rec && !it.multi && !(it.options || it.opts || []).includes(rec) ? Z.esc(rec) : ''}">
          ${prefix === 'q:' ? '<button class="chip-btn rq-unsure" data-unsure title="AI 会先解释各个选项的区别，再问你">不确定，想多了解</button>' : ''}</div></div>`;
    };
    const el = Z.html(`<div class="perm ask rq-card">
      <div class="ph">${Z.icon('list')}<b>${(p.round || 1) > 1 ? `再确认几个问题（第 ${p.round} 轮）` : '开始之前，确认一下需求'}</b></div>
      <div class="pb">
        <div class="small muted" style="margin-bottom:10px">${Z.esc(p.goal || '')}</div>
        ${(p.conflicts || []).length ? `<div class="rq-conf">${Z.icon('alert')}<div>${p.conflicts.map((c) => `<div><b>${Z.esc(c.message)}</b><div class="small">可以：${c.options.map(Z.esc).join(' / ')}</div></div>`).join('')}</div></div>` : ''}
        ${pq.length ? `<div class="rq-sec">关于你（只问一次，以后按这个推荐）</div>${pq.map((it) => row(it, 'p:', null)).join('')}` : ''}
        ${q.length ? `<div class="rq-sec">需要你拍板的（已选好推荐值，不同意就改）</div>${q.map((it) => row(it, 'q:', it.recommend)).join('')}` : ''}
        <details class="rq-more"><summary>AI 整理的需求（${(p.explicit || []).length} 条你说过的、${(p.implicit || []).length} 条必须有的）</summary>
          ${(p.explicit || []).map((r) => `<div class="rq-li"><span class="tag">你说的</span><b>${Z.esc(r.title)}</b><div class="small muted">验收：${Z.esc(r.acceptance)}</div></div>`).join('')}
          ${(p.implicit || []).map((r) => `<div class="rq-li"><span class="tag warn">隐含</span><b>${Z.esc(r.title)}</b><div class="small muted">验收：${Z.esc(r.acceptance)}</div></div>`).join('')}
        </details>
        <input class="input" data-note placeholder="还有什么要补充或不同意的？（可选）" maxlength="300" style="margin-top:10px"></div>
      <div class="pf"><button class="btn primary sm" data-ok>${Z.icon('check')}确认，开始做</button><span class="grow"></span><button class="btn sm" data-cancel>先不做</button></div></div>`);
    Z.$$('.rq-item', el).forEach((it) => {
      const multi = it.classList.contains('multi');
      const uns = Z.$('[data-unsure]', it);
      Z.$$('[data-o]', it).forEach((b) => { b.onclick = () => {
        if (multi) b.classList.toggle('on'); else { Z.$$('[data-o]', it).forEach((x) => x.classList.toggle('on', x === b)); Z.$('.rq-other', it).value = ''; }
        if (uns) uns.classList.remove('on');
      }; });
      Z.$('.rq-other', it).oninput = (e) => { if (e.target.value && !multi) Z.$$('[data-o]', it).forEach((x) => x.classList.remove('on')); if (uns) uns.classList.remove('on'); };
      if (uns) uns.onclick = () => { const on = !uns.classList.contains('on'); uns.classList.toggle('on', on); if (on) { Z.$$('[data-o]', it).forEach((x) => x.classList.remove('on')); Z.$('.rq-other', it).value = ''; } };
    });
    const send = async (answer) => { p.answered = answer; await Z.call('engine:ask', p.reqId, answer); this.rerenderLive(); };
    Z.$('[data-ok]', el).onclick = () => {
      const answers = {}; const profile = {}; const unsure = [];
      let missing = false;
      for (const it of Z.$$('.rq-item', el)) {
        const k = it.dataset.k;
        if (Z.$('[data-unsure].on', it)) { unsure.push(k.slice(2)); continue; }
        const ons = Z.$$('[data-o].on', it).map((x) => x.dataset.o);
        const other = (Z.$('.rq-other', it).value || '').trim();
        const v = it.classList.contains('multi') ? [...ons, ...(other ? [other] : [])].join('、') : other || ons[0] || '';
        if (k.startsWith('p:')) { if (!v) missing = true; else profile[k.slice(2)] = v; } else {
          const def = (q.find((x) => 'q:' + x.key === k) || {}).recommend || '';
          if (v && v !== def) answers[k.slice(2)] = v;
        }
      }
      if (missing) return Z.toast('"关于你"的两个问题请选一下，以后就不再问了', 'warn');
      send({ answers, unsure, profile: Object.keys(profile).length ? profile : undefined, note: Z.$('[data-note]', el).value.trim() });
    };
    Z.$('[data-cancel]', el).onclick = () => Z.call('engine:ask', p.reqId, null).then(() => { p.answered = { cancelled: true, answers: {} }; this.rerenderLive(); });
    return el;
  },

  infoAskEl(p) {
    if (p.answered) {
      const a = p.answered;
      const txt = a.choice === 'unknown' ? '我不知道' : a.choice === 'recommend' ? '请 AI 推荐（推荐值需要你确认后才记为事实）' : `${a.value}，已记入项目档案`;
      return Z.html(`<div class="perm ask done"><div class="ph">${Z.icon('cpu')}${Z.esc(p.question)}</div><div class="pf small muted">${Z.icon('check')}${Z.esc(txt)}</div></div>`);
    }
    const el = Z.html(`<div class="perm ask">
      <div class="ph">${Z.icon('cpu')}<b>${Z.esc(p.question)}</b></div>
      <div class="pb">${p.why ? `<div class="small muted" style="margin-bottom:8px">${Z.esc(p.why)}</div>` : ''}
        ${(p.options || []).length ? `<div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">${p.options.map((o) => `<button class="chip-btn" data-opt="${Z.esc(o)}">${Z.esc(o)}</button>`).join('')}</div>` : ''}
        <div class="row" style="gap:8px"><input class="input grow" data-v placeholder="直接填写，例如 STM32F103C8T6" maxlength="120"><button class="btn primary sm" data-ok>${Z.icon('check')}确定</button></div>
        <div class="small muted" style="margin-top:8px">回答会记入项目档案，以后所有对话都能用到；之后发现填错了可以在项目设置里修改。</div></div>
      <div class="pf"><button class="btn sm" data-c="recommend">帮我推荐</button><button class="btn sm" data-c="unknown">我不知道</button></div></div>`);
    const inp = Z.$('[data-v]', el);
    const send = async (answer) => { p.answered = answer; await Z.call('engine:ask', p.reqId, answer); this.rerenderLive(); };
    const ok = () => { const v = inp.value.trim(); if (!v) { inp.focus(); return; } send({ value: v }); };
    Z.$('[data-ok]', el).onclick = ok;
    inp.onkeydown = (e) => { if (e.key === 'Enter') ok(); };
    Z.$$('[data-opt]', el).forEach((b) => { b.onclick = () => send({ value: b.dataset.opt }); });
    Z.$$('[data-c]', el).forEach((b) => { b.onclick = () => send({ choice: b.dataset.c }); });
    setTimeout(() => inp.focus(), 50);
    return el;
  },

  /** 1.23.0：AI 申请修改冻结的测试 / 验收清单——需要用户同意 */
  unfreezeAskEl(p) {
    if (p.answered) return Z.html(`<div class="perm ask done"><div class="ph">${Z.icon('shield')}修改冻结的测试</div><div class="pf small muted">${p.answered.ok ? Z.icon('check') + '已同意修改' : '没有同意：AI 会保持测试不变，继续修实现'}</div></div>`);
    const el = Z.html(`<div class="perm ask">
      <div class="ph">${Z.icon('shield')}<b>AI 申请修改冻结的${(p.frozen_by || []).includes('review') ? '验收清单' : '测试'}</b></div>
      <div class="pb"><div class="small muted" style="margin-bottom:6px">冻结的测试用来防止"实现写不对时去改测试"。只有需求变了、或测试本身写错了，才应该同意。</div>
        <div class="small" style="margin-bottom:6px">文件：${(p.files || []).map((f) => `<span class="mono">${Z.esc(f)}</span>`).join('、')}</div>
        <div class="small"><b>理由：</b>${Z.esc(p.reason || '')}</div>
        <input class="input" data-note placeholder="（可选）补充说明，例如：期望值以手册第 12 页为准" maxlength="200" style="margin-top:8px;width:100%"></div>
      <div class="pf"><button class="btn primary sm" data-ok>${Z.icon('check')}同意修改</button><span class="grow"></span><button class="btn sm" data-no>不同意，继续修实现</button></div></div>`);
    const send = async (ok) => { p.answered = { ok, note: Z.$('[data-note]', el).value.trim() }; await Z.call('engine:ask', p.reqId, p.answered); this.rerenderLive(); };
    Z.$('[data-ok]', el).onclick = () => send(true);
    Z.$('[data-no]', el).onclick = () => send(false);
    return el;
  },

  /** 08：AI 需要写文件但这个对话还没有工作目录 */
  workdirAskEl(p) {
    if (p.answered) {
      const a = p.answered;
      return Z.html(`<div class="perm ask done"><div class="ph">${Z.icon('folder')}选择工作目录</div><div class="pf small muted">${a.dir ? Z.icon('check') + '工作目录：' + Z.esc(a.dir) : '已取消：AI 会等待你选择后再写文件'}</div></div>`);
    }
    const chatId = this.chat && this.chat.id;
    const el = Z.html(`<div class="perm ask">
      <div class="ph">${Z.icon('folder')}<b>这个任务需要一个工作目录</b></div>
      <div class="pb">${p.why ? `<div class="small" style="margin-bottom:6px">${Z.esc(p.why)}</div>` : ''}
        <div class="small muted" style="margin-bottom:8px">选择你的工程文件夹，或输入一个新文件夹的完整路径。确定之前，AI 不会在任何地方创建或修改文件。</div>
        <div class="row" style="gap:8px"><input class="input grow mono" data-wd placeholder="例如 D:\\work\\${Z.esc(p.suggested || 'my-project')}"><button class="btn sm" data-wdpick>${Z.icon('folder')}选择文件夹</button></div>
        <label class="small row" style="gap:6px;margin-top:6px"><input type="checkbox" data-wdnew>文件夹不存在时新建</label>
        <div class="msg-error small hidden" data-wderr style="margin-top:6px"></div></div>
      <div class="pf"><button class="btn primary sm" data-ok>${Z.icon('check')}确定</button><span class="grow"></span><button class="btn sm" data-cancel>暂不选择</button></div></div>`);
    const inp = Z.$('[data-wd]', el);
    const err = Z.$('[data-wderr]', el);
    const done = async (answer) => { p.answered = answer; await Z.call('engine:ask', p.reqId, answer); this.rerenderLive(); this.renderSide(); };
    const ok = async () => {
      const v = inp.value.trim();
      if (!v) { inp.focus(); return; }
      try {
        const r = await Z.call('engine:setWorkDir', chatId, v, { create: Z.$('[data-wdnew]', el).checked });
        done({ dir: r.dir });
      } catch (e) { err.textContent = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); err.classList.remove('hidden'); }
    };
    Z.$('[data-wdpick]', el).onclick = async () => { const d = await Z.call('dialog:pickFolder', '选择工作目录'); if (d) { inp.value = d; ok(); } };
    Z.$('[data-ok]', el).onclick = ok;
    inp.onkeydown = (e) => { if (e.key === 'Enter') ok(); };
    Z.$('[data-cancel]', el).onclick = () => done({ cancel: true });
    setTimeout(() => inp.focus(), 50);
    return el;
  },

  /** 1.12.0 分步计划确认卡片：按计划逐步执行 / 不拆分直接做；可以删掉不需要的步骤、补充说明 */
  planAskEl(p) {
    if (p.answered) {
      const a = p.answered;
      return Z.html(`<div class="perm ask done"><div class="ph">${Z.icon('list')}分步计划</div><div class="pf small muted">${Z.icon('check')}${a.choice === 'run' ? `已确认，分 ${(a.steps || p.steps).length} 步执行，每一步在新的会话里进行` : '不拆分，按原方式继续'}</div></div>`);
    }
    const keep = p.steps.map(() => true);
    const el = Z.html(`<div class="perm ask plan-ask">
      <div class="ph">${Z.icon('list')}<b>AI 建议把这个需求分 ${p.steps.length} 步完成</b></div>
      <div class="pb">
        <div class="small" style="margin-bottom:8px">${Z.esc(p.goal)}</div>
        <ol class="plan-steps">${p.steps.map((st, i) => `<li data-i="${i}"><label class="row" style="gap:8px;align-items:flex-start"><input type="checkbox" checked data-keep="${i}" style="margin-top:3px"><span><b>${Z.esc(st.title)}</b><span class="small muted" style="display:block">${Z.esc(st.detail)}</span>${st.acceptance ? `<span class="small" style="display:block">完成标准：${Z.esc(st.acceptance)}</span>` : ''}</span></label></li>`).join('')}</ol>
        <input class="input" data-note placeholder="补充说明（选填），例如：第 2 步先用模拟数据" maxlength="300" style="width:100%;margin-top:6px">
        <div class="small muted" style="margin-top:8px">确认后按顺序执行，每一步在新的会话里进行（上下文更短，AI 更专注），项目要求、接线和前面步骤的结果会自动带过去。某一步出错或被停止时会暂停，等你确认后再继续；排队里可以撤回还没开始的步骤。修改文件、烧录等操作仍然逐项请你确认。</div>
      </div>
      <div class="pf">
        <button class="btn primary sm" data-run>${Z.icon('check')}按计划逐步执行</button>
        <button class="btn sm" data-norun>不拆分，直接做</button>
      </div></div>`);
    Z.$$('[data-keep]', el).forEach((cb) => { cb.onchange = () => { keep[+cb.dataset.keep] = cb.checked; }; });
    const send = async (answer) => {
      p.answered = answer;
      await Z.call('engine:ask', p.reqId, answer);
      this.rerenderLive();
    };
    Z.$('[data-run]', el).onclick = () => {
      const steps = p.steps.filter((_, i) => keep[i]);
      if (!steps.length) return Z.toast('至少保留一个步骤', 'warn');
      send({ choice: 'run', steps, note: Z.$('[data-note]', el).value.trim() });
    };
    Z.$('[data-norun]', el).onclick = () => send({ choice: 'no', note: Z.$('[data-note]', el).value.trim() });
    return el;
  },

  askEl(p) {
    if (p.kind === 'plan') return this.planAskEl(p);
    if (p.kind === 'unfreeze') return this.unfreezeAskEl(p);
    if (p.kind === 'reqs') return this.reqsAskEl(p);
    if (p.kind === 'info') return this.infoAskEl(p);
    if (p.kind === 'workdir') return this.workdirAskEl(p);
    if (p.answered) {
      const a = p.answered;
      const txt = a.choice === 'pick' ? '还没接，请 AI 推荐引脚' : a.choice === 'unknown' ? '不确定接在哪' : `${a.pin}${a.note ? '（' + a.note + '）' : ''}，已记入接线表`;
      return Z.html(`<div class="perm ask done"><div class="ph">${Z.icon('link')}${Z.esc(p.device)} 的 ${Z.esc(p.device_pin)} 接在哪个引脚？</div><div class="pf small muted">${Z.icon('check')}${Z.esc(txt)}</div></div>`);
    }
    const chips = (p.suggest || []).map((x) => `<button class="chip-btn${x.used ? ' used' : ''}" data-pin="${Z.esc(x.pin)}" title="${x.used ? '接线表里这个引脚已经接了别的器件' : 'AI 推荐'}">${Z.esc(x.pin)}${x.used ? ' · 已占用' : ''}</button>`).join('');
    const el = Z.html(`<div class="perm ask">
      <div class="ph">${Z.icon('link')}<b>${Z.esc(p.device)}</b>&nbsp;的&nbsp;<b>${Z.esc(p.device_pin)}</b>&nbsp;接在&nbsp;${Z.esc(p.mcu || '主控')}&nbsp;的哪个引脚？</div>
      <div class="pb">
        ${p.why ? `<div class="small muted" style="margin-bottom:8px">${Z.esc(p.why)}</div>` : ''}
        <div class="row" style="gap:8px;align-items:center">
          <input class="input mono" data-pin placeholder="如 PB6" style="width:120px" maxlength="16">
          <input class="input grow" data-note placeholder="补充说明（选填），如：经 10k 上拉到 3.3V" maxlength="80">
          <button class="btn primary sm" data-ok>${Z.icon('check')}确定</button>
        </div>
        ${(p.maybe || []).length ? `<div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap"><span class="small muted">接线表里可能就是它：</span>${p.maybe.map((x) => `<button class="chip-btn maybe" data-pin="${Z.esc(x.pin)}" title="接线表里的「${Z.esc(x.label)}」">${Z.esc(x.pin)} · ${Z.esc(x.label)}</button>`).join('')}</div>` : ''}
        ${chips ? `<div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap"><span class="small muted">AI 推荐：</span>${chips}</div>` : ''}
        <div class="small muted" style="margin-top:8px">回答会自动记入项目接线表，以后所有对话都能用到；可以在项目设置里修改。</div>
      </div>
      <div class="pf">
        <button class="btn sm" data-c="pick">还没接，帮我选一个</button>
        <button class="btn sm" data-c="unknown">我不确定</button>
      </div></div>`);
    const inp = Z.$('[data-pin]', el);
    const send = async (answer) => {
      p.answered = answer;
      await Z.call('engine:ask', p.reqId, answer);
      this.rerenderLive();
    };
    const ok = () => {
      const v = inp.value.trim().toUpperCase().replace(/^P([A-K])\s*(\d)/, 'P$1$2');
      if (!/^(P[A-K]\d{1,2}|P\d[._]\d|GPIO\d{1,2}|IO\d{1,2}|D\d{1,2}|A\d{1,2}|\d{1,2})$/.test(v)) { inp.focus(); return Z.toast('请填写引脚名，如 PB6、P1.0、GPIO4', 'warn'); }
      send({ pin: v, note: Z.$('[data-note]', el).value.trim() });
    };
    Z.$('[data-ok]', el).onclick = ok;
    inp.onkeydown = (e) => { if (e.key === 'Enter') ok(); };
    Z.$$('[data-pin]', el).forEach((b) => { if (b.tagName === 'BUTTON') b.onclick = () => { inp.value = b.dataset.pin; inp.focus(); }; });
    Z.$$('[data-c]', el).forEach((b) => { b.onclick = () => send({ choice: b.dataset.c }); });
    setTimeout(() => inp.focus(), 50);
    return el;
  },

  rerenderLive() {
    if (!this.chat) return;
    const live = this.live[this.chat.id];
    const old = Z.$('[data-live]', this.el);
    if (!live || !live.running) { if (old) old.remove(); return; }
    const nu = this.liveEl(live);
    if (old) old.replaceWith(nu); else Z.$('[data-inner]', this.el).appendChild(nu);
    this.scrollBottom();
  },

  scrollBottom(force) {
    const box = Z.$('[data-msgs]', this.el);
    if (!box) return;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
    if (force || near) box.scrollTop = box.scrollHeight;
  },

  /* ---------------- 引擎事件 ---------------- */
  onEvent(ev) {
    const id = ev.chatId;
    let live = this.live[id];
    const isCur = this.chat && this.chat.id === id;
    switch (ev.type) {
      case 'start':
        this.liveProcOpen = false;
        live = this.live[id] = { running: true, blocks: [], text: '', thinking: '', perms: [], stage: 'analyze', visited: new Set(['analyze']), status: '正在连接…', userMsg: ev.user, startedAt: Date.now() };
        this.liveFiles = { ...(this.liveFiles || {}), [id]: [] };
        if (isCur) { this.renderMessages(); this.renderHead(); this.renderComposer(); }
        this.renderList();
        break;
      case 'autopilot':
        if (isCur) { this.chat.autopilot = ev.on; this.renderComposer(); }
        break;
      case 'project_converted':
        Z.App.reloadProjects().then(() => this.refreshList()).then(async () => { if (isCur) { this.chat = await Z.call('chats:get', id); this.renderMain(); } });
        break;
      case 'notice':
        Z.toast(ev.text, ev.level === 'warn' ? 'warn' : 'ok', ev.level === 'warn' ? 12000 : 4000);
        break;
      case 'stage':
        if (!live) return;
        if (ev.stage !== 'prepare' && ev.stage !== 'vision' && ev.stage !== 'run') { live.stage = ev.stage; live.visited.add(ev.stage); }
        live.status = ev.text;
        if (isCur) {
          const s = Z.$('[data-lstatus]', this.el);
          if (s) s.textContent = ev.text;
          const st = Z.$('[data-stepper]', this.el);
          if (st) st.innerHTML = this.stepperHtml(live);
        }
        break;
      case 'live_reset':
        if (!live) return;
        live.text = '';
        live.thinking = '';
        break;
      case 'delta':
        if (!live) return;
        if (ev.kind === 'text') live.text += ev.text; else live.thinking += ev.text;
        if (isCur) this.throttledLive();
        break;
      case 'panel':
        // 1.21.0：AI 用 panel_open 主动打开工作区面板
        if (isCur && ev.panel) {
          this.markUsedTab(id, ev.panel);
          this.sideTab = ev.panel;
          if (!this.showHw) this.toggleSide(ev.panel); else this.renderSide();
          if (ev.reason) Z.toast(ev.reason, '', 3000);
        }
        break;
      case 'ws_change':
        this.liveFiles = { ...(this.liveFiles || {}), [id]: ev.files };
        if (isCur && this.showHw && (this.sideTab === 'artifacts' || this.sideTab === 'files')) { clearTimeout(this.wsT); this.wsT = setTimeout(() => this.renderSide(), 600); }
        break;
      case 'blocks':
        if (!live) return;
        for (const b of ev.blocks) if (b.type === 'tool' && !b.startedAt) b.startedAt = Date.now();
        live.blocks.push(...ev.blocks);
        // 1.21.0：AI 用到串口 / 调试 / 逻辑分析工具时，自动展开工作区对应面板
        if (isCur) {
          const tn = ev.blocks.filter((b) => b.type === 'tool').map((b) => String(b.name || '').replace(/^mcp__zcraft__/, ''));
          const want = tn.some((n) => /^(serial_|wave_stats)/.test(n)) ? 'serial' : tn.some((n) => /^(debug_|rtt_)/.test(n)) ? 'debug' : tn.some((n) => /^la_/.test(n)) ? 'logic' : null;
          if (want && Z.App.settings.wsAutoOpen !== false) this.autoOpenSide(want, id);
        }
        if (isCur && this.showHw && this.sideTab === 'artifacts' && ev.blocks.some((b) => b.type === 'tool')) { clearTimeout(this.wsT); this.wsT = setTimeout(() => this.renderSide(), 300); }
        // 1.24.0：只是插入"补充的消息 / 旁路回复"时，不清掉正在流式显示的文字
        if (ev.blocks.some((b) => b.type !== 'steer' && b.type !== 'side_reply' && b.type !== 'compact')) { live.text = ''; live.thinking = ''; }
        if (isCur) this.rerenderLive();
        break;
      case 'tool_result':
        if (!live) return;
        for (const b of live.blocks) if (b.id === ev.id) { b.status = ev.status; b.result = ev.result; }
        if (isCur) {
          const t = Z.$(`[data-tool="${CSS.escape(ev.id)}"] .st`, this.el);
          if (t) { t.className = 'st ' + ev.status; t.innerHTML = Z.icon(ev.status === 'ok' ? 'check' : 'xc'); }
          const ps = Z.$('[data-live] [data-procsum]', this.el);
          if (ps) ps.textContent = this.procSummary(live.blocks, { live: true });
        }
        break;
      case 'task':
        this.taskMap = this.taskMap || {};
        if (isCur) { this.taskMap[ev.task.id] = ev.task; }
        if (live) {
          live.task = ev.task;
          if (isCur && ev.task.waiting && ev.task.waiting.manual) {
            const s = Z.$('[data-lstatus]', this.el);
            if (s) s.textContent = '等待你操作：' + ev.task.waiting.action;
          }
        }
        if (isCur && this.showHw && this.sideTab === 'artifacts' && /^(done|failed|cancelled|waiting_user)$/.test(ev.task.status)) this.renderArtifacts();
        break;
      case 'context_usage':
        if (this.chats) { const cc = this.chats.find((x) => x.id === id); if (cc) cc.ctx = ev.ctx; }
        if (isCur && this.chat) { this.chat.ctx = ev.ctx; this.chat.freshNext = false; this.renderHead(); }
        break;
      case 'context_reset':
        if (isCur && this.chat) { this.chat.ctx = null; this.chat.freshNext = false; this.renderHead(); }
        if (live && live.userMsg && live.userMsg.turnId === ev.turnId) live.userMsg.contextReset = ev.reason;
        break;
      case 'plan':
        if (isCur && this.chat) this.chat.plan = ev.plan;
        break;
      case 'project_nudge':
        if (isCur && this.chat) { this.chat.projectNudge = ev.nudge; if (!(live && live.running)) this.renderMessages(); }
        break;
      case 'unattended':
        if (isCur && this.chat) { this.chat.unattended = ev.ua; this.renderHead(); }
        break;
      case 'unattended_report':
        if (isCur && this.chat) { this.chat.unattended = ev.ua; if (!this.chat.messages.some((m) => m.turnId === ev.message.turnId)) this.chat.messages.push(ev.message); if (!(live && live.running)) this.renderMessages(); this.renderHead(); }
        Z.toast(`无人值守结束：${ev.ua.statusText}`, ev.ua.status === 'passed' ? 'ok' : 'warn', 8000);
        break;
      case 'external_changes':
        if (isCur) Z.toast(`检测到你在 ZCraft 之外改动了 ${ev.count} 个文件，已告诉 AI 先读取最新内容`, 'ok', 4500);
        break;
      case 'ask':
        if (!live) return;
        live.perms.push({ ...ev, kind: ev.kind || 'wiring' });
        if (isCur) this.rerenderLive();
        else Z.toast(ev.kind === 'workdir' ? '有一个对话在请你选择工作目录' : ev.kind === 'info' ? '有一个对话在问你硬件信息' : ev.kind === 'plan' ? '有一个对话在请你确认分步计划' : ev.kind === 'reqs' ? '有一个对话在请你确认需求' : ev.kind === 'unfreeze' ? '有一个对话在申请修改冻结的测试' : ev.kind === 'asset_share' ? '有一个对话在问你是否共享驱动' : '有一个对话在问你接线问题', 'warn', 4000);
        break;
      case 'workdir':
        if (isCur) { this.fileRel = ''; this.filePreview = null; if (this.sideTab === 'files') this.renderFiles(''); }
        break;
      case 'permission':
        if (!live) return;
        live.perms.push({ reqId: ev.reqId, label: ev.label, tool: ev.tool, input: ev.input, explain: ev.explain || null, always_scope: ev.always_scope, project_name: ev.project_name || '', flash_quota: !!ev.flash_quota, flash_used_up: ev.flash_used_up || null });
        if (isCur) this.rerenderLive();
        else Z.toast('有一个对话正在等待你确认操作', 'warn', 4000);
        break;
      case 'done':
      case 'fatal':
        delete this.live[id];
        if (isCur) {
          Z.call('chats:get', id).then((c) => {
            this.chat = c;
            if (ev.type === 'fatal' && ev.error) c.messages.push({ role: 'assistant', blocks: [], error: ev.error, createdAt: Date.now() });
            this.renderMessages();
            this.renderHead();
            this.renderComposer();
            if (this.showHw) this.renderSide();
          });
        }
        // 1.24.0：回复在你没看的对话里完成 → 标未读（侧栏小圆点），打开对话时清掉
        if (!isCur) Z.call('chats:update', id, { unread: true }).catch(() => {}).then(() => this.refreshList());
        else this.refreshList();
        if (ev.type === 'done' && ev.status === 'done' && !document.hasFocus()) {
          try { new Notification('ZCraft', { body: '回复已完成' }); } catch { /* ignore */ }
        }
        break;
      default:
    }
  },

  throttledLive: (() => {
    let pending = false;
    return function () {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        const live = Z.Chat.chat && Z.Chat.live[Z.Chat.chat.id];
        if (!live) return;
        const t = Z.$('[data-ltext]', Z.Chat.el);
        if (live.text && !t) return Z.Chat.rerenderLive();
        // 1.24.0 性能：每帧都要把整段回复重新排版；回复很长时改成最多每 120 毫秒一次，剩下的在下一次补上
        if (t && live.text.length > 6000 && Date.now() - (live.mdAt || 0) < 120) { if (!live.mdTimer) live.mdTimer = setTimeout(() => { live.mdTimer = null; Z.Chat.throttledLive(); }, 120); return; }
        if (t) { t.innerHTML = Z.md(live.text); live.mdAt = Date.now(); }
        // 1.20.0：思考内容不显示，只在状态行里提示"正在思考"
        if (live.thinking && !live.text) { const st = Z.$('[data-lstatus]', Z.Chat.el); if (st && !/正在/.test(st.textContent)) st.textContent = '正在思考…'; }
        Z.Chat.scrollBottom();
      });
    };
  })(),

  /* ---------------- 输入框 ---------------- */
  renderComposer() {
    if (!this.el) return;
    const box = Z.$('[data-composer]', this.el);
    if (!box) return;
    const running = this.chat && this.live[this.chat.id] && this.live[this.chat.id].running;
    // 每个对话各自保存草稿：切换对话时恢复那个对话的草稿；同一对话重绘时保留当前内容
    this.drafts = this.drafts || {};
    const key = this.chat ? this.chat.id : 'new';
    const prevText = this._composerKey === key ? (Z.$('[data-input]', box) ? Z.$('[data-input]', box).value : '') : (this.drafts[key] || '');
    this._composerKey = key;
    box.innerHTML = `<div class="composer" data-drop>
      <div class="attach-list ${this.attachments.length ? '' : 'hidden'}" data-att></div>
      <div class="queue-box" data-queue></div>
      <textarea data-input rows="1" placeholder="${running ? 'AI 正在处理，可以继续发消息，它在下一步就能看到…' : '描述你想实现的功能、遇到的报错，或粘贴截图…'}"></textarea>
      <div class="bar">
        <button class="btn ghost sm icon" data-img title="添加图片或文件（PDF、Word、Excel、压缩包、音频…）" aria-label="添加图片或文件">${Z.icon('plus')}</button>
        <input type="file" accept="image/*" multiple class="hidden" data-file>
        <input type="file" multiple class="hidden" data-docfile>
        <button class="btn ghost sm mode-chip" data-mode title="工作模式">${Z.icon(this.MODE_ICON[this.curMode()])}${Z.esc(this.MODES[this.curMode()].name)}${Z.icon('down')}</button>
        <button class="btn ghost sm mode-chip ap-chip ${this.curAutopilot() ? 'on' : ''}" data-autopilot aria-pressed="${this.curAutopilot()}" title="无人值守：AI 自动许可非危险操作、自己验收，只在缺关键信息时问你；随时可以开关，危险命令仍拦截，烧录每轮最多自动许可 5 次">${Z.icon('zap')}无人值守${this.curAutopilot() ? '：开' : ''}</button>
        <button class="btn ghost sm mode-chip" data-depth title="思考深度：越深越慢、越仔细（只对这个对话生效）">${Z.icon('bulb')}思考 ${Z.esc(this.DEPTHS[this.curDepth()].name)}${Z.icon('down')}</button>
        <button class="btn ghost sm mode-chip ${this.curAccess() === 'full' ? 'warn-chip' : 'icon-chip'}" data-access title="访问权限（${this.curAccess() === 'full' ? '完全访问：除危险命令外都不再询问' : '默认：工作目录内的常规操作自动允许，删除、联网、安装、烧录前询问'}）" aria-label="访问权限">${Z.icon('shield')}${this.curAccess() === 'full' ? '完全访问' : ''}</button>
        <button class="btn ghost sm mode-chip" data-explainchip title="讲解程度（只对这个对话生效）：${Z.esc(this.EXPLAIN[this.curExplain()].desc)}">${Z.icon('book')}${Z.esc(this.EXPLAIN[this.curExplain()].name)}${Z.icon('down')}</button>
        <span class="grow"></span>
        <button class="send" data-send title="${running ? '发送（当前任务运行中，AI 会在下一步看到这条消息）' : (Z.App.settings.sendWithEnter ? '发送（Enter 发送，Shift+Enter 换行）' : '发送（Ctrl+Enter 发送）')}">${Z.icon('send')}</button>
        ${running ? `<button class="send stop" data-stop title="停止当前任务（排队消息保留）">${Z.icon('stop')}</button>` : ''}
      </div></div>`;
    const ta = Z.$('[data-input]', box);
    ta.value = prevText;
    this.autosize(ta);
    ta.oninput = () => { this.drafts[this.chat ? this.chat.id : 'new'] = ta.value; this.autosize(ta); };
    ta.onkeydown = (e) => {
      if (e.isComposing) return;
      const enterSend = Z.App.settings.sendWithEnter;
      if (e.key === 'Enter' && ((enterSend && !e.shiftKey && !e.ctrlKey) || (!enterSend && e.ctrlKey))) {
        e.preventDefault();
        this.send();
      }
    };
    ta.onpaste = (e) => {
      const files = Array.from(e.clipboardData.files || []).filter((f) => f.type.startsWith('image/'));
      if (files.length) { e.preventDefault(); this.addImages(files); }
    };
    // 1.12.0：拖放图片改为整个对话区域都能接收（见 bindDrop），这里不再单独处理，避免同一次拖放添加两遍
    const file = Z.$('[data-file]', box);
    const docf = Z.$('[data-docfile]', box);
    Z.$('[data-img]', box).onclick = (e) => Z.menu(e.currentTarget, [
      { label: '添加图片（电路图、报错截图、实物照片）', icon: 'image', run: () => file.click() },
      { label: '添加文件（PDF、Word、Excel、压缩包、音频…）', icon: 'file', run: () => docf.click() },
      { label: '填写硬件信息（主控、接线、外设、调试器）', icon: 'cpu', run: () => this.hwForm() },
    ]);
    file.onchange = () => { this.addImages(Array.from(file.files)); file.value = ''; };
    docf.onchange = () => { this.addFiles(Array.from(docf.files)); docf.value = ''; };
    Z.$('[data-depth]', box).onclick = (e) => this.pickDepth(e.currentTarget);
    Z.$('[data-access]', box).onclick = (e) => this.pickAccess(e.currentTarget);
    Z.$('[data-mode]', box).onclick = (e) => this.pickMode(e.currentTarget);
    Z.$('[data-explainchip]', box).onclick = (e) => this.pickExplain(e.currentTarget);
    Z.$('[data-autopilot]', box).onclick = () => this.toggleAutopilot();
    const s = Z.$('[data-send]', box);
    if (s) s.onclick = () => this.send();
    const st = Z.$('[data-stop]', box);
    if (st) st.onclick = () => {
      const q = (this.inputs && this.inputs[this.chat.id]) || { items: [] };
      const n = q.items.filter((i) => i.status === 'pending').length;
      if (!n) { Z.call('engine:stop', this.chat.id); return; }
      Z.menu(st, [
        { label: `只停止当前任务（保留 ${n} 条排队消息）`, icon: 'stop', run: () => Z.call('engine:stop', this.chat.id) },
        { label: `停止并清空 ${n} 条排队消息`, icon: 'trash', run: () => Z.call('engine:stop', this.chat.id, { clearQueue: true }) },
      ]);
    };
    this.renderQueue();
    this.renderAttachments();
    if (!running) setTimeout(() => ta.focus(), 30);
  },

  MODES: {
    auto: { name: '自动', desc: '根据问题自动选择做法' },
    consult: { name: '咨询', desc: '只回答和建议，不改文件、不执行命令、不操作硬件' },
    develop: { name: '开发', desc: '写代码、编译、烧录，每一步修改仍需你确认' },
    diagnose: { name: '诊断', desc: '先收集证据再下结论，排查故障' },
    teach: { name: '教学', desc: '讲原理、引导你自己动手' },
  },
  MODE_ICON: { auto: 'sparkles', consult: 'chat', develop: 'hammer', diagnose: 'shield', teach: 'book' },

  // 1.19.0：讲解程度按对话选择；没选过的对话用设置里的默认值（默认"简洁"）
  EXPLAIN: {
    concise: { name: '简洁', desc: '只给结论、代码和验证状态' },
    standard: { name: '标准', desc: '结论加几句关键说明' },
    teaching: { name: '教学', desc: '面向初学者，补充原理和调试思路' },
  },

  curAutopilot() { return !!(this.chat ? this.chat.autopilot : this.pendingAutopilot); },

  async toggleAutopilot() {
    const on = !this.curAutopilot();
    if (this.chat) { const r = await Z.try('chats:autopilot', this.chat.id, on); if (!r) return; this.chat.autopilot = r.on; }
    else this.pendingAutopilot = on;
    this.renderComposer();
    Z.toast(on ? '无人值守已开启：AI 会自动许可非危险操作并自己验收' : '无人值守已关闭', 'ok');
  },

  curExplain() {
    const v = (this.chat ? this.chat.explainLevel : this.pendingExplain) || (Z.App.settings && Z.App.settings.explainLevel) || 'concise';
    return this.EXPLAIN[v] ? v : 'concise';
  },

  async setExplain(v) {
    if (!this.EXPLAIN[v]) return;
    if (this.chat) this.chat = await Z.call('chats:update', this.chat.id, { explainLevel: v });
    else this.pendingExplain = v;
    this.renderComposer();
    Z.toast(`这个对话的讲解程度改为「${this.EXPLAIN[v].name}」，下一条消息起生效`);
  },

  pickExplain(anchor) {
    const cur = this.curExplain();
    Z.menu(anchor, Object.entries(this.EXPLAIN).map(([id, m]) => ({
      label: `${m.name} — ${m.desc}`,
      icon: id === cur ? 'check' : 'book',
      run: () => this.setExplain(id),
    })));
  },

  curMode() {
    return (this.chat ? this.chat.mode : this.pendingMode) || 'auto';
  },

  async setMode(id) {
    const m = this.MODES[id];
    if (!m) return;
    if (this.chat) this.chat = await Z.call('chats:update', this.chat.id, { mode: id });
    else this.pendingMode = id;
    this.renderComposer();
    Z.toast(`已切换到「${m.name}」模式${id === 'consult' ? '：AI 不会修改文件或操作硬件' : ''}`);
  },

  pickMode(anchor) {
    const cur = this.curMode();
    Z.menu(anchor, Object.entries(this.MODES).map(([id, m]) => ({
      label: `${m.name} — ${m.desc}`,
      icon: id === cur ? 'check' : this.MODE_ICON[id],
      run: () => this.setMode(id),
    })));
  },

  /**
   * 1.10.0：输入框按内容伸缩（最小 52、最大 260，超过后在框内滚动）。
   * 原来的问题：发送成功后用代码清空 value 不会触发 input 事件，autosize 没有再算，框体保持发送前的高度。
   * 现在所有改动输入内容的地方都走 setInput()；内容为空时去掉内联高度，交给样式里的最小高度。
   */
  autosize(ta) {
    if (!ta) return;
    if (!ta.value) { ta.style.height = ''; ta.style.overflowY = ''; ta.scrollTop = 0; return; }
    ta.style.height = 'auto';
    const h = Math.min(260, ta.scrollHeight);
    ta.style.height = h + 'px';
    ta.style.overflowY = ta.scrollHeight > 260 ? 'auto' : 'hidden';
  },

  /**
   * 1.12.0 拖放图片：把图片文件拖到对话区域任意位置（消息列表或输入框）都能添加，拖入时显示提示层。
   * 只接收图片（按类型或扩展名判断，资源管理器拖来的文件有时没有类型）；拖入其他文件时说明只支持图片。
   */
  bindDrop(main) {
    if (!main || main.dataset.dropBound) return;
    main.dataset.dropBound = '1';
    const IMG = /\.(png|jpe?g|gif|webp|bmp)$/i;
    const isImg = (f) => (f.type && f.type.startsWith('image/')) || IMG.test(f.name || '');
    const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
    let depth = 0;
    const overlay = () => {
      let o = Z.$('[data-dropmask]', main);
      if (!o) { o = Z.html(`<div class="drop-mask hidden" data-dropmask><div>${Z.icon('image')}<b>松开鼠标，添加文件</b><span class="small">图片（每条最多 4 张）、PDF、Word、Excel、压缩包、音频</span></div></div>`); main.appendChild(o); }
      return o;
    };
    const hide = () => { depth = 0; const o = Z.$('[data-dropmask]', main); if (o) o.classList.add('hidden'); };
    main.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      overlay().classList.remove('hidden');
    });
    main.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    main.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) hide();
    });
    main.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      hide();
      const all = Array.from(e.dataTransfer.files || []);
      const files = all.filter(isImg);
      const others = all.filter((f) => !isImg(f));
      if (!Z.$('[data-input]', main)) return Z.toast('请先打开或新建一个对话', 'warn');
      if (!all.length) return Z.toast('没有读到文件，请从文件夹拖入，或复制图片后用 Ctrl+V 粘贴', 'warn', 5000);
      if (files.length) this.addImages(files);
      if (others.length) this.addFiles(others);
      const ta = Z.$('[data-input]', main);
      if (ta) ta.focus();
    });
  },

  /** 1.21.0：上传文档 / 压缩包 / 音频：先在本机处理（提取文字、解压、分析），发送时把路径和概要带给 AI */
  async addFiles(files) {
    this.fileAtts = this.fileAtts || [];
    const paths = files.map((f) => (typeof f === 'string' ? f : window.zc.pathOf ? window.zc.pathOf(f) : '')).filter(Boolean);
    if (!paths.length) return Z.toast('没有读到文件路径，请从文件夹拖入，或点 + 选择文件', 'warn', 5000);
    const pend = paths.map((p) => ({ name: p.split(/[\\/]/).pop(), busy: true }));
    this.fileAtts.push(...pend);
    this.renderAttachments();
    let r = null;
    try { r = await Z.call('upload:ingest', this.chat ? this.chat.id : null, paths); } catch (e) { Z.toast(e.message, 'bad', 5000); }
    this.fileAtts = this.fileAtts.filter((x) => !pend.includes(x));
    for (const x of (r && r.results) || []) {
      if (!x.ok) { Z.toast(`${x.name}：${x.error}`, 'bad', 6000); continue; }
      this.fileAtts.push({ ...x, note: require_note(x) });
      if (x.warn) Z.toast(`${x.name}：${x.warn}`, 'warn', 6000);
    }
    this.renderAttachments();
    function require_note(x) {
      // 每个文件单独一段说明（与后台 noteFor 的格式一致，发送时合并）
      let l = `[上传的文件] ${x.name}：${x.saved}`;
      if (x.kind === 'document') l += `；已提取文字到 ${x.text}（${x.chars} 字${x.meta && x.meta.pages ? `，${x.meta.pages} 页` : ''}${x.meta && x.meta.sheets ? `，${x.meta.sheets} 个工作表` : ''}${x.meta && (x.meta.images || x.meta.imgPages) ? '，原文件里有图片，需要时请从原文件提取' : ''}）`;
      if (x.kind === 'archive' && x.folder) l += `；已解压到 ${x.folder}（${x.files} 个文件）`;
      if (x.kind === 'audio' && x.audio) l += `；${x.audio.channels} 声道 ${x.audio.rate} Hz${x.audio.seconds ? `，时长 ${x.audio.seconds.toFixed(1)} 秒` : ''}${x.audio.peakPct != null ? `，峰值 ${x.audio.peakPct}%${x.audio.clippedSamples ? `，有 ${x.audio.clippedSamples} 个削波采样` : ''}，每 0.05 秒的峰值（%）：${(x.audio.envelope || []).slice(0, 200).join(',')}` : ''}`;
      if (x.warn) l += `（注意：${x.warn}）`;
      return l;
    }
  },

  DEPTHS: {
    auto: { name: '自动', desc: '按问题难度自动选择' },
    instant: { name: '即时', desc: '不深想，最快给答案' },
    light: { name: '轻度', desc: '简单问题、小改动' },
    medium: { name: '中等', desc: '一般开发任务' },
    deep: { name: '深度', desc: '复杂功能、多文件、疑难故障；会独立验收' },
    ultra: { name: 'Ultra', desc: '最仔细：更多轮次、两轮独立验收和反向审查，耗时和用量明显增加' },
  },
  curDepth() { const d = (this.chat ? this.chat.thinkDepth : this.pendingDepth) || Z.App.settings.thinkDepth || 'auto'; return this.DEPTHS[d] ? d : 'auto'; },
  /** 思考深度：类似 GPT 的滑块（自动 / 即时 / 轻度 / 中等 / 深度 / Ultra） */
  pickDepth(anchor) {
    document.querySelectorAll('.depth-pop').forEach((x) => x.remove());
    const keys = Object.keys(this.DEPTHS);
    let cur = keys.indexOf(this.curDepth());
    const pop = Z.html(`<div class="depth-pop" role="dialog" aria-label="思考深度">
      <div class="dp-head"><span class="dp-title">思考深度</span><span class="dp-val" data-dname></span></div>
      <div class="dp-track" data-track role="slider" tabindex="0" aria-valuemin="0" aria-valuemax="${keys.length - 1}">
        <div class="dp-rail"><div class="dp-fill" data-fill></div></div>
        ${keys.map((k, i) => `<button class="dp-stop" data-i="${i}" style="left:${i * 100 / (keys.length - 1)}%" aria-label="${this.DEPTHS[k].name}"></button>`).join('')}
        <div class="dp-knob" data-knob></div>
      </div>
      <div class="dp-labels">${keys.map((k, i) => `<button data-i="${i}">${this.DEPTHS[k].name}</button>`).join('')}</div>
      <div class="dp-desc" data-ddesc></div></div>`);
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(window.innerWidth - 348, r.left - 8)) + 'px';
    pop.style.bottom = (window.innerHeight - r.top + 8) + 'px';
    const track = Z.$('[data-track]', pop);
    const paint = () => {
      const k = keys[cur];
      const pct = cur * 100 / (keys.length - 1);
      Z.$('[data-fill]', pop).style.width = pct + '%';
      Z.$('[data-knob]', pop).style.left = pct + '%';
      Z.$('[data-dname]', pop).textContent = this.DEPTHS[k].name;
      Z.$('[data-ddesc]', pop).textContent = this.DEPTHS[k].desc;
      track.setAttribute('aria-valuenow', cur);
      track.setAttribute('aria-valuetext', this.DEPTHS[k].name);
      Z.$$('.dp-stop', pop).forEach((b) => b.classList.toggle('on', +b.dataset.i <= cur));
      Z.$$('.dp-labels button', pop).forEach((b) => b.classList.toggle('on', +b.dataset.i === cur));
    };
    let saveT = null;
    const commit = () => { clearTimeout(saveT); saveT = setTimeout(async () => {
      const k = keys[cur];
      if (this.chat) { const c = await Z.try('chats:update', this.chat.id, { thinkDepth: k }); if (c) this.chat.thinkDepth = c.thinkDepth; } else this.pendingDepth = k;
      const chip = Z.$('[data-depth]', this.el);
      if (chip) chip.innerHTML = `${Z.icon('bulb')}思考 ${Z.esc(this.DEPTHS[k].name)}${Z.icon('down')}`;
    }, 150); };
    const set = (i) => { cur = Math.max(0, Math.min(keys.length - 1, i)); paint(); commit(); };
    const fromX = (x) => { const b = track.getBoundingClientRect(); return Math.round(((x - b.left) / b.width) * (keys.length - 1)); };
    track.onpointerdown = (e) => {
      track.setPointerCapture(e.pointerId); set(fromX(e.clientX));
      track.onpointermove = (ev) => set(fromX(ev.clientX));
      track.onpointerup = () => { track.onpointermove = null; };
    };
    track.onkeydown = (e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); set(cur + 1); } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); set(cur - 1); } else if (e.key === 'Enter') close(); };
    Z.$$('.dp-labels button', pop).forEach((b) => { b.onclick = () => set(+b.dataset.i); });
    paint();
    setTimeout(() => track.focus(), 20);
    const close = (e) => { if (e && e.target && (pop.contains(e.target) || anchor.contains(e.target))) return; pop.remove(); document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
    const esc = (e) => { if (e.key === 'Escape') close(); };
    setTimeout(() => { document.addEventListener('mousedown', close); document.addEventListener('keydown', esc); }, 0);
  },

  curAccess() { return (this.chat ? this.chat.access : this.pendingAccess) === 'full' ? 'full' : 'default'; },
  pickAccess(anchor) {
    const set = async (v) => {
      if (v === 'full' && !(await Z.confirm('切换到完全访问？', '这个对话里，除了危险命令（格式化、删除系统文件等）以外，修改文件、执行命令、删除、联网、安装、烧录都不再询问。随时可以切回默认。', { ok: '切换' }))) return;
      if (this.chat) { const c = await Z.try('chats:update', this.chat.id, { access: v }); if (c) this.chat.access = c.access; } else this.pendingAccess = v;
      this.renderComposer();
    };
    Z.menu(anchor, [
      { label: `默认权限${this.curAccess() === 'default' ? '（当前）' : ''}：工作目录内常规操作自动允许，删除、联网、安装、烧录前询问`, icon: 'shield', run: () => set('default') },
      { label: `完全访问${this.curAccess() === 'full' ? '（当前）' : ''}：除危险命令外都不再询问`, icon: 'zap', run: () => set('full') },
    ]);
  },

  /** 一张表填完硬件信息：主控、开发板、调试器、接线、外设，填完作为一条消息发给 AI（项目对话里同时写进项目记忆由 AI 确认） */
  hwForm() {
    const p = this.project();
    const m = Z.modal({
      title: '硬件信息', cls: 'wide',
      body: `<div class="col" style="gap:10px">
        <div class="small muted">只填知道的部分，不确定的空着，AI 会在需要时再问。</div>
        <div class="row" style="gap:8px"><label class="small grow">主控芯片<input class="input" data-k="mcu" value="${Z.esc((p && p.mcu) || '')}" placeholder="例如 STM32F103C8T6、ESP32-S3"></label><label class="small grow">开发板<input class="input" data-k="board" placeholder="例如 蓝色小板、正点原子精英板"></label></div>
        <div class="row" style="gap:8px"><label class="small grow">调试 / 下载器<input class="input" data-k="probe" placeholder="例如 ST-Link V2、CMSIS-DAP、USB 转串口"></label><label class="small grow">供电<input class="input" data-k="power" placeholder="例如 USB 5V、3.3V 外部电源"></label></div>
        <label class="small">外设和模块<input class="input" data-k="periph" placeholder="例如 OLED SSD1306(I2C)、DHT11、MPU6050"></label>
        <label class="small">接线（每行一条：引脚 → 连接到）<textarea class="input" rows="5" data-k="wiring" placeholder="PA9 → USB 转串口 RX&#10;PB6 → OLED SCL&#10;PB7 → OLED SDA"></textarea></label>
        <label class="small">其他说明<textarea class="input" rows="2" data-k="note" placeholder="晶振频率、已知问题等"></textarea></label></div>`,
      foot: '<button class="btn" data-x>取消</button><button class="btn primary" data-ok>发给 AI</button>',
    });
    Z.$('[data-x]', m.foot).onclick = () => m.close();
    Z.$('[data-ok]', m.foot).onclick = () => {
      const v = (k) => Z.$(`[data-k=${k}]`, m.body).value.trim();
      const L = [['mcu', '主控'], ['board', '开发板'], ['probe', '调试 / 下载器'], ['power', '供电'], ['periph', '外设和模块']].filter(([k]) => v(k)).map(([k, n]) => `- ${n}：${v(k)}`);
      if (v('wiring')) L.push('- 接线：\n' + v('wiring').split(/\n+/).map((x) => '  - ' + x.trim()).join('\n'));
      if (v('note')) L.push('- 其他：' + v('note'));
      if (!L.length) return Z.toast('还什么都没填', 'warn');
      m.close();
      const ta = Z.$('[data-input]', this.el);
      this.setInput(ta, `我的硬件信息如下${p ? '，请核对后记进项目' : ''}：\n` + L.join('\n') + (ta.value ? '\n\n' + ta.value : ''));
      ta.focus();
    };
  },

  async addImages(files) {
    for (const f of files.slice(0, 4 - this.attachments.length)) {
      try { this.attachments.push(await Z.loadImage(f)); } catch (e) { Z.toast(e.message, 'bad'); }
    }
    if (files.length + this.attachments.length > 4) Z.toast('每条消息最多 4 张图片', 'warn');
    this.renderAttachments();
  },

  renderAttachments() {
    const box = Z.$('[data-att]', this.el);
    if (!box) return;
    const fa = this.fileAtts || [];
    box.classList.toggle('hidden', !this.attachments.length && !fa.length);
    box.innerHTML = '';
    this.attachments.forEach((a, i) => {
      const it = Z.html(`<div class="attach"><img src="${a.thumb}"><button title="移除" aria-label="移除">×</button></div>`);
      Z.$('button', it).onclick = () => { this.attachments.splice(i, 1); this.renderAttachments(); };
      box.appendChild(it);
    });
    fa.forEach((f) => {
      const sub = f.busy ? '正在处理…' : f.kind === 'document' ? `已提取 ${f.chars} 字` : f.kind === 'archive' ? (f.folder ? `已解压 ${f.files} 个文件` : '未解压') : f.kind === 'audio' ? (f.audio && f.audio.seconds ? `${f.audio.seconds.toFixed(1)} 秒` : '音频') : Z.fmtSize(f.size || 0);
      const it = Z.html(`<div class="attach file" title="${Z.esc(f.saved || f.name)}">${f.busy ? '<span class="spinner"></span>' : Z.icon(f.kind === 'archive' ? 'box' : f.kind === 'audio' ? 'wave' : 'file')}<div class="af-t"><span class="ellipsis">${Z.esc(f.name)}</span><small class="muted">${Z.esc(sub)}</small></div>${f.busy ? '' : '<button title="移除" aria-label="移除">×</button>'}</div>`);
      const b = Z.$('button', it);
      if (b) b.onclick = () => { this.fileAtts = this.fileAtts.filter((x) => x !== f); this.renderAttachments(); };
      box.appendChild(it);
    });
  },

  /** 排队 / 中断 / 暂停的消息列表（在输入框上方） */
  async renderQueue(view) {
    const box = this.el && Z.$('[data-queue]', this.el);
    if (!box || !this.chat) return;
    this.inputs = this.inputs || {};
    if (view) this.inputs[this.chat.id] = view;
    else this.inputs[this.chat.id] = await Z.call('engine:inputs', this.chat.id).catch(() => ({ items: [] }));
    const q = this.inputs[this.chat.id];
    const items = q.items.filter((i) => i.status === 'pending' || i.status === 'interrupted' || (i.kind === 'steer' && (i.status === 'injected' || i.status === 'read') && i.promoted_at));
    if (!items.length && !q.paused) { box.innerHTML = ''; return; }
    // 1.31.0：排队的消息（任务收尾时才会出现）和普通消息一样显示成气泡，下面一行小字说明何时处理
    box.innerHTML = `${q.paused && items.length ? `<div class="queue-paused">${Z.icon('stop')}<span class="grow">${Z.esc(q.pause_reason || '队列已暂停')}</span><button class="btn sm" data-qresume>继续执行</button><button class="btn sm ghost" data-qclear>清空排队</button></div>` : ''}
      ${items.map((i) => {
        const note = i.status === 'interrupted' ? (i.interrupt_reason || '执行结果未知，不会自动重新执行') : i.status === 'pending' ? (q.paused ? '已暂停，点"继续执行"后处理' : '当前任务结束后处理') : i.status === 'read' ? 'AI 已看到' : '下一步交给 AI';
        return `<div class="queue-item qbubble ${i.status}" data-qid="${Z.esc(i.id)}"><div class="qb-body">
        ${(i.thumbs || []).length ? `<span class="qimgs" title="${i.images} 张图片">${i.thumbs.map((t) => `<img src="${t}" alt="">`).join('')}</span>` : i.images ? `<span class="tag">${Z.icon('image')}${i.images} 张图片</span>` : ''}
        ${i.text ? `<div class="bubble">${Z.esc(i.text.slice(0, 600))}</div>` : ''}
        <div class="qb-foot"><small class="muted">${Z.esc(note)}</small>
        ${i.status === 'pending' ? '<button class="btn ghost sm icon" data-qedit title="修改">' + Z.icon('edit') + '</button>' : ''}
        ${i.status === 'pending' || i.status === 'interrupted' ? `<button class="btn ghost sm icon" data-qdel title="${i.status === 'interrupted' ? '移除（不会重新执行）' : '撤回'}">${Z.icon('x')}</button>` : ''}</div></div></div>`;
      }).join('')}`;
    const r = Z.$('[data-qresume]', box);
    if (r) r.onclick = () => Z.try('engine:queueResume', this.chat.id);
    const c = Z.$('[data-qclear]', box);
    if (c) c.onclick = () => Z.try('engine:queueClear', this.chat.id);
    Z.$$('[data-qid]', box).forEach((row) => {
      const id = row.dataset.qid;
      const ed = Z.$('[data-qedit]', row);
      if (ed) ed.onclick = async () => {
        const it = items.find((x) => x.id === id);
        const t = await Z.prompt('修改排队消息', it.text);
        if (t != null && t.trim()) Z.try('engine:inputEdit', this.chat.id, id, t.trim());
      };
      const del = Z.$('[data-qdel]', row);
      if (del) del.onclick = () => Z.try('engine:inputRemove', this.chat.id, id);
      const gd = Z.$('[data-qguide]', row);
      if (gd) gd.onclick = async () => {
        gd.disabled = true;   // 防止连点；主进程也保证只转换一次
        const r = await Z.try('engine:inputPromote', this.chat.id, id);
        if (r && r.ok === false) Z.toast(r.reason, 'warn', 5000);
      };
    });
  },

  onInputs(ev) {
    this.inputs = this.inputs || {};
    this.inputs[ev.chatId] = ev;
    if (this.chat && this.chat.id === ev.chatId) this.renderQueue(ev);
  },

  /** 设置输入框内容并立即重算高度（发送成功清空、恢复草稿、填入建议都用它） */
  setInput(ta, text) {
    if (!ta) return;
    ta.value = text || '';
    this.drafts = this.drafts || {};
    this.drafts[this.chat ? this.chat.id : 'new'] = ta.value;
    this.autosize(ta);
  },

  /** mode：auto（空闲直接发送，运行中排队）/ queue / steer */
  async send(textOverride, opts, mode = 'auto') {
    if (this.sending) return;   // 防双击
    const ta = Z.$('[data-input]', this.el);
    const text = (textOverride != null ? textOverride : ta.value).trim();
    if ((this.fileAtts || []).some((f) => f.busy)) return Z.toast('文件还在处理中，稍等一下再发送', 'warn');
    if (!text && !this.attachments.length && !(this.fileAtts || []).length) return;
    if (!this.chat) {
      let c = await Z.call('chats:new', this.projectId);
      if (this.pendingMode && this.pendingMode !== 'auto') c = await Z.call('chats:update', c.id, { mode: this.pendingMode });
      if (this.pendingExplain) { c = await Z.call('chats:update', c.id, { explainLevel: this.pendingExplain }); this.pendingExplain = null; }
      if (this.pendingAutopilot) { await Z.call('chats:autopilot', c.id, true); c.autopilot = true; this.pendingAutopilot = false; }
      if (this.pendingDepth) { c = await Z.call('chats:update', c.id, { thinkDepth: this.pendingDepth }); this.pendingDepth = null; }
      if (this.pendingAccess) { c = await Z.call('chats:update', c.id, { access: this.pendingAccess }); this.pendingAccess = null; }
      await this.refreshList();
      this.currentId = c.id;
      this.chat = c;
      this.renderMain();
    }
    const images = this.attachments;
    // 每条输入一个唯一 ID：重复点击、网络重试都只执行一次
    const id = 'in_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    this.sending = true;
    try {
      const fa = (this.fileAtts || []).filter((f) => f.ok);
      const o2 = { ...(opts || {}) };
      if (fa.length && textOverride == null) { o2.files = fa.map((f) => ({ name: f.name, kind: f.kind, saved: f.saved, size: f.size })); o2.fileNote = fa.map((f) => f.note).join('\n'); }
      const r = await Z.try('engine:submit', this.chat.id, { id, text: text || (fa.length ? '请看我上传的文件' : ''), images, opts: o2, mode });
      if (fa.length && textOverride == null) this.fileAtts = [];
      this.attachments = [];
      this.renderAttachments();
      if (textOverride == null) {
        // 新对话的第一条消息会重新渲染界面，输入框已换成新元素：清空当前这个（只在内容还是刚发出的文字时清空，避免吞掉之后输入的内容）
        if (ta.value.trim() === text) this.setInput(ta, '');
        const cur = Z.$('[data-input]', this.el);
        if (cur && cur !== ta && cur.value.trim() === text) this.setInput(cur, '');
      }
      // 1.31.0：和 Claude 一样，消息直接出现在对话里，不再弹"已排队 / 已送进当前任务"提示；只有当前模型不能直接看图时才说明
      if (r && r.delivered === 'queued_fallback' && r.reason) Z.toast(r.reason, 'warn', 4500);
    } finally { this.sending = false; }
  },

  /** 从其它页面发起一次对话（例如串口助手的"发给 AI 分析"） */
  async sendFrom(text) {
    Z.App.go('chat');
    if (!this.chat || this.chat.messages.length) {
      const c = await Z.call('chats:new', this.projectId);
      await this.refreshList();
      await this.open(c.id);
    }
    this.send(text);
  },

  /* ---------------- 硬件面板 ---------------- */
  async renderHw() {
    const panel = Z.$('[data-hw]', this.el);
    if (!panel) return;
    const p = this.project();
    panel.innerHTML = `<div class="live-status"><span class="spinner"></span>正在读取硬件状态…</div>`;
    const hw = await Z.call('engine:hardware', p ? p.id : null).catch(() => null);
    const chk = p ? await Z.call('projects:wiringCheck', p).catch(() => null) : null;
    if (!hw) { panel.innerHTML = '<div class="empty small">读取失败</div>'; return; }
    const devs = hw.usb_devices || [];
    const ser = hw.serial_assistant || {};
    panel.innerHTML = `
      <div class="hw-sec"><h4>${Z.icon('cpu')}目标硬件</h4>${p ? `<div class="kv">
        <span>项目</span><span class="ellipsis">${Z.esc(p.name)}</span>
        <span>主控</span><span>${Z.esc(p.mcu || '未填写')}</span>
        <span>环境</span><span class="ellipsis">${Z.esc(p.ide || '未填写')}</span>
        <span>接线</span><span>${(p.wiring || []).length} 条</span></div>
        <div class="row" style="margin-top:10px"><button class="btn sm" data-edit>${Z.icon('edit')}编辑档案</button><button class="btn sm" data-memo>${Z.icon('book')}项目记忆</button></div>`
        : `<div class="small muted">当前对话未关联项目。<a data-newp>新建项目</a>后 AI 能读取你的芯片和接线。</div>`}</div>
      ${chk && chk.issues.some((i) => i.level !== 'info') ? `<div class="hw-sec"><h4>${Z.icon('shield')}接线检查</h4>${chk.issues.filter((i) => i.level !== 'info').map((i) => `<div class="issue ${i.level}">${Z.icon(i.level === 'error' ? 'xc' : 'alert')}<span>${Z.esc(i.msg)}</span></div>`).join('')}</div>` : ''}
      <div class="hw-sec"><h4>${Z.icon('hammer')}Keil</h4>
        <div class="small">${hw.keil.installed ? `<span class="tag ok">已安装</span>` : `<span class="tag warn">未找到 Keil</span><div class="muted" style="margin-top:4px">可在「设置」中手动指定 UV4.exe</div>`}</div>
        ${p && p.keilProject ? `<div class="small muted ellipsis" style="margin-top:6px" title="${Z.esc(p.keilProject)}">${Z.esc(p.keilProject.split(/[\\/]/).pop())}</div>` : ''}
        ${hw.last_build ? `<div class="small" style="margin-top:6px">最近编译：${hw.last_build.ok ? '<span class="tag ok">成功</span>' : '<span class="tag bad">失败</span>'} <span class="muted">${Z.esc(hw.last_build.summary || '')}</span></div>` : ''}
        ${p ? `<div class="row" style="margin-top:10px"><button class="btn sm" data-build ${hw.keil.installed && p.keilProject ? '' : 'disabled'}>${Z.icon('hammer')}编译</button><button class="btn sm" data-lint>${Z.icon('shield')}代码检测</button></div>` : ''}
      </div>
      <div class="hw-sec"><h4>${Z.icon('usb')}已连接设备 <span class="grow"></span><button class="btn ghost sm icon" data-rf title="刷新">${Z.icon('refresh')}</button></h4>
        ${devs.length ? devs.map((d) => `<div class="dev"><span class="d"></span><div class="grow"><b>${Z.esc(d.path)}</b> ${d.chip ? `<span class="tag brand">${Z.esc(d.chip)}</span>` : ''}<div class="small muted">${Z.esc(d.hint || d.friendly || d.manufacturer || '未识别的串口设备')}</div></div></div>`).join('') : '<div class="small muted">没有检测到 USB 串口设备。请检查数据线（有些只能充电）和驱动（CH340 / CP2102）。</div>'}
      </div>
      <div class="hw-sec"><h4>${Z.icon('serial')}串口助手</h4><div class="small">${ser.open ? `<span class="tag ok">已打开</span> ${Z.esc(ser.info.path)} @ ${ser.info.baud}<div class="muted">接收 ${Z.fmtNum(ser.rx)} 字节 · AI 可以读取串口数据</div>` : `<span class="tag">未打开</span> <a data-goser>去打开串口</a>`}</div></div>`;
    const q = (s) => Z.$(s, panel);
    if (q('[data-edit]')) q('[data-edit]').onclick = () => Z.Project.open(p);
    if (q('[data-memo]')) q('[data-memo]').onclick = () => Z.Memory.open(p.id);
    if (q('[data-newp]')) q('[data-newp]').onclick = () => Z.Project.open();
    if (q('[data-rf]')) q('[data-rf]').onclick = () => this.renderHw();
    if (q('[data-goser]')) q('[data-goser]').onclick = () => Z.App.go('serial');
    if (q('[data-build]')) {
      q('[data-build]').onclick = async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        b.innerHTML = `<span class="spinner" style="width:12px;height:12px;border-width:2px"></span>编译中`;
        try {
          const r = await Z.call('projects:build', p.id);
          this.showBuild(r);
        } catch (err) { Z.toast(err.message, 'bad'); }
        this.renderHw();
      };
    }
    if (q('[data-lint]')) {
      q('[data-lint]').onclick = async () => {
        const r = await Z.try('projects:lint', p.id);
        const body = r.issues.length
          ? r.issues.map((i) => `<div class="issue ${i.level}">${Z.icon(i.level === 'error' ? 'xc' : 'alert')}<div><b>${Z.esc(i.rule)}</b> <span class="mono small muted">${Z.esc(i.file)}${i.line ? ':' + i.line : ''}</span><div>${Z.esc(i.msg)}</div></div></div>`).join('')
          : `<div class="issue info">${Z.icon('checkc')}<span>扫描了 ${r.scanned} 个文件，没有发现常见问题。</span></div>`;
        const m = Z.modal({ title: `代码检测结果（${r.issues.length} 项）`, body: `<div class="small muted" style="margin-bottom:8px">共扫描 ${r.scanned} 个源文件</div>${body}`, foot: r.issues.length ? `<button class="btn" data-c>关闭</button><button class="btn primary" data-fix>${Z.icon('sparkles')}让 AI 帮我修复</button>` : '<button class="btn" data-c>关闭</button>' });
        Z.$('[data-c]', m.el).onclick = () => m.close();
        const fx = Z.$('[data-fix]', m.el);
        if (fx) fx.onclick = () => { m.close(); this.sendFrom('请用 code_check 工具检测工程代码，并逐条修复发现的问题。修复前先说明原因。'); };
      };
    }
  },

  showBuild(r) {
    if (r.message) return Z.toast(r.message, 'warn', 5000);
    const errs = (r.errors || []).concat(r.warnings || []);
    const m = Z.modal({
      title: r.ok ? '编译成功' : '编译失败',
      body: `<div class="row" style="margin-bottom:10px">${r.ok ? '<span class="tag ok">成功</span>' : '<span class="tag bad">失败</span>'}<span class="small">${Z.esc(r.result || '')}</span></div>
        ${r.size ? `<div class="mono small muted">${Z.esc(r.size)}</div>` : ''}
        ${errs.length ? errs.map((i) => `<div class="issue ${i.level === 'warning' ? 'warning' : 'error'}">${Z.icon(i.level === 'warning' ? 'alert' : 'xc')}<div><span class="mono small muted">${Z.esc(i.file)}${i.line ? ':' + i.line : ''}</span><div>${Z.esc(i.msg)}</div></div></div>`).join('') : ''}
        <details style="margin-top:10px"><summary class="small muted" style="cursor:pointer">完整编译日志</summary><pre class="mono small" style="white-space:pre-wrap;max-height:300px;overflow:auto">${Z.esc(r.log || '')}</pre></details>`,
      foot: r.ok ? '<button class="btn" data-c>关闭</button>' : `<button class="btn" data-c>关闭</button><button class="btn primary" data-fix>${Z.icon('sparkles')}让 AI 修复报错</button>`,
    });
    Z.$('[data-c]', m.el).onclick = () => m.close();
    const fx = Z.$('[data-fix]', m.el);
    if (fx) fx.onclick = () => { m.close(); this.sendFrom('Keil 编译失败了，请调用 keil_build 查看报错，分析原因并修复，修复后重新编译确认。'); };
  },
};
