/* ================= 应用入口：路由、登录状态、主题 ================= */
'use strict';

Z.App = {
  /** 基础编译环境状态横幅：准备中 / 失败可重试 / 完成提示一次 */
  onBaseStatus(st) {
    const old = Z.$('.base-banner');
    if (old) old.remove();
    if (!st || st.stage === 'ready') { if (this._baseWasInstalling) Z.toast('内置编译环境已就绪：不装 Keil 也能编译、烧录支持的 STM32 工程', 'ok', 5000); this._baseWasInstalling = false; return; }
    if (st.stage === 'installing') this._baseWasInstalling = true;
    const fail = st.stage === 'failed';
    // 1.9.1：说清楚具体哪个组件没装好、哪个已经能用（例如编译器好了、只差烧录工具），不笼统地说"编译环境没准备好"
    const items = st.items || [];
    const okNames = items.filter((x) => x.found).map((x) => x.id === 'arm-gcc' ? '编译器' : x.id === 'openocd' ? '烧录工具 OpenOCD' : x.name);
    const badNames = items.filter((x) => !x.found && x.supported !== false).map((x) => x.id === 'arm-gcc' ? '编译器 GCC' : x.id === 'openocd' ? '烧录工具 OpenOCD' : x.name);
    const failText = (badNames.length ? `${badNames.join('、')}没有装好` : '内置编译环境没有准备好') + (okNames.length ? `（${okNames.join('、')}已可用${badNames.includes('烧录工具 OpenOCD') ? '；烧录会先用电脑上已有的 pyOCD 或 Keil' : ''}）` : '') + '：' + (((st.errors || [])[0] || {}).error || st.error || '下载或安装失败');
    const b = Z.html(`<div class="upd-banner base-banner">${Z.icon(fail ? 'alert' : 'download')}<span class="grow">${fail ? Z.esc(failText) : '正在准备内置编译环境（编译器、烧录工具），完成前编译功能暂不可用…'}</span>${fail ? '<button class="btn sm primary" data-r>重试</button><button class="btn sm ghost" data-e>详情</button><button class="btn sm ghost" data-fb>反馈</button>' : ''}</div>`);
    document.body.appendChild(b);
    const r = Z.$('[data-r]', b); if (r) r.onclick = () => { b.remove(); Z.call('deps:ensureBase'); };
    const fbb = Z.$('[data-fb]', b); if (fbb) fbb.onclick = () => Z.Feedback.fromError(failText, { source: '内置编译环境' });
    const e = Z.$('[data-e]', b); if (e) e.onclick = () => Z.EnvCenter.open({ focus: 'arm-gcc|openocd', reason: '内置编译环境没有准备好。可以重试；如果网络无法访问下载地址，请联系管理员检查服务器上的组件文件。' });
  },

  user: null,
  config: null,
  settings: {},
  projects: [],
  page: 'chat',
  pages: {},

  // 1.21.0：最左栏只放主页、资料空间、插件、定时任务、资源中心（Codex 式）；
  // 串口 / 诊断 / 测试并入对话（AI 自动调用，串口实时面板在右侧工作区），仍可从对话顶栏"更多"打开完整页面；
  // 文档、模块库、芯片资料、Keil 芯片包、计算器收进资源中心
  NAV: [
    ['chat', 'chat', '主页', () => Z.Chat],
    ['space', 'folder', '资料空间', () => Z.Space],
    ['plugins', 'package', '插件', () => Z.Plugins],
    ['sched', 'refresh', '定时任务', () => Z.Sched],
    ['resources', 'book', '资源中心', () => Z.Resources],
  ],
  // 不在左栏、但仍可打开的完整页面
  HIDDEN: [
    ['serial', '串口监视', () => Z.Serial],
    ['diag', '诊断', () => Z.Diag],
    ['tests', '测试中心', () => Z.Tests],
  ],
  // 并入资源中心的旧页面：go('docs') 等跳到资源中心对应标签
  RES_TABS: ['docs', 'modules', 'chips', 'packs', 'tools'],

  async init() {
    this.settings = await Z.call('settings:get');
    this.applyTheme();
    document.documentElement.style.setProperty('--fs', (this.settings.fontSize || 15) + 'px');
    this.bindFontZoom();
    window.zc.on('theme:changed', () => this.applyTheme());
    window.zc.on('engine:event', (e) => Z.Chat.onEvent(e));
    window.zc.on('engine:inputs', (e) => Z.Chat.onInputs(e));
    // 1.14.0：点击无人值守的桌面通知 → 打开那个对话
    window.zc.on('chats:changed', () => { if (Z.Chat.el) Z.Chat.refreshList(); });
    window.zc.on('app:openChat', (e) => { if (e && e.chatId) { Z.App.go('chat'); Z.Chat.open(e.chatId); } });
    // 1.8.0：基础编译环境自动准备的状态（安装或升级后自动补齐，14 / 16-E）
    window.zc.on('deps:base', (st) => Z.App.onBaseStatus(st));
    window.zc.on('engine:perms', (e) => { if (Z.Chat.chat && Z.Chat.chat.id === e.chatId && Z.Chat.showHw && Z.Chat.sideTab === 'artifacts') Z.Chat.renderArtifacts(); });
    window.zc.on('serial:data', (d) => { if (Z.Serial.el) Z.Serial.onData(d, 'rx'); Z.SerialMini.onData(d, 'rx'); });
    window.zc.on('serial:tx', (d) => { if (Z.Serial.el) Z.Serial.onData(d, 'tx'); Z.SerialMini.onData(d, 'tx'); });
    window.zc.on('serial:anomaly', (a) => { if (Z.Serial.el) Z.Serial.onAnomaly(a); });
    window.zc.on('serial:status', (s) => { this.serialOpen = !!(s && s.open); if (Z.Serial.el) Z.Serial.onStatus(s); if (Z.Chat.showHw && Z.Chat.sideTab === 'serial' && Z.SerialMini.box && document.body.contains(Z.SerialMini.box)) Z.SerialMini.render(Z.SerialMini.box); });
    window.zc.on('serial:error', (m) => Z.toast('串口错误：' + m, 'bad', 4000));
    window.zc.on('download:progress', (p) => Z.Modules.onProgress(p));
    // 项目上下文被任意会话 / 工具更新后：刷新项目列表、项目记忆窗口、标题栏和硬件面板
    window.zc.on('context:changed', async (e) => {
      await this.reloadProjects();
      Z.Memory.onChanged(e);
      const cp = Z.Chat.el && Z.Chat.project();
      if (cp && cp.id === e.projectId) {
        Z.Chat.refreshMem();
        if (Z.Chat.showHw) Z.Chat.renderSide();
      }
    });

    const st = await Z.call('auth:state');
    // 1.9.2：上次的"恢复备份"结果
    Z.call('backup:result').then((r) => {
      if (!r) return;
      if (r.ok) Z.toast(`备份已恢复（来自 ${r.version || '未知版本'}）${r.projects && r.projects.length ? `，${r.projects.length} 个工程放到了新位置` : ''}。原来的数据保留在 ${r.kept}`, 'ok', 10000);
      else Z.toast('恢复备份没有成功，原来的数据没有改动：' + (r.error || ''), 'bad', 10000);
    }).catch(() => {});
    // 开源版没有登录：直接以本机身份启动；还没填 AI 接口时提示去设置
    this.user = st.user;
    this.config = st.config;
    this.aiConfigured = !!st.aiConfigured;
    this.start();
  },

  async start() {
    this.projects = await Z.call('projects:list');
    const root = Z.$('#root');
    root.innerHTML = '';
    const app = Z.html(`<div class="app"><nav class="rail" data-rail></nav><div class="page" data-pages style="position:relative"></div></div>`);
    root.appendChild(app);
    const rail = Z.$('[data-rail]', app);
    for (const [id, icon, name] of this.NAV) {
      const b = Z.html(`<button class="rail-btn" data-p="${id}" title="${name}">${Z.icon(icon)}<span>${name}</span></button>`);
      b.onclick = () => this.go(id);
      rail.appendChild(b);
    }
    rail.appendChild(Z.html('<div class="spacer"></div>'));
    const sb = Z.html(`<button class="rail-btn" data-p="settings" title="设置">${Z.icon('settings')}<span>设置</span></button>`);
    sb.onclick = () => this.go('settings');
    rail.appendChild(sb);
    this.pages = {};
    // 收进资源中心的旧页面：Z.App.pages.docs 等仍指向它们在资源中心里的容器（不可枚举，不参与页面切换）
    for (const k of this.RES_TABS) Object.defineProperty(this.pages, k, { enumerable: false, configurable: true, get: () => Z.Resources.hosts[k] });
    this.go('chat');
    if (!this.started) {
      this.started = true;
      Z.Palette.init();
      if (!this.settings.onboarded) setTimeout(() => this.onboarding(), 600);
      else if (!this.aiConfigured) setTimeout(() => this.askAiSetup(), 600);
    }
  },

  /** 首次使用引导（总指令 10.4）：可以跳过；不连硬件、不装 Keil 也能用 AI 咨询、资料和计算工具 */
  onboarding() {
    const m = Z.modal({
      title: '欢迎使用 ZCraft', cls: 'narrow',
      body: `<div class="onb"><img src="img/mark.png" alt=""><p>ZCraft 是专注于嵌入式开发的开源 AI 智能体</p>
        <div class="onb-steps">
          <button data-s="ai">${Z.icon('sparkles')}<span><b>填写 AI 接口</b>使用你自己的 DeepSeek / Kimi / GLM / Anthropic 接口</span></button>
          <button data-s="project">${Z.icon('cpu')}<span><b>新建项目</b>填写主控和接线，AI 会按你的硬件写代码</span></button>
          <button data-s="env">${Z.icon('shield')}<span><b>检查开发环境</b>看看 Keil、串口驱动、调试器是否就绪</span></button>
          <button data-s="chat">${Z.icon('chat')}<span><b>直接开始对话</b>随时可以在左侧新建项目</span></button>
        </div>
        <p class="small muted">小技巧：按 <span class="kbd">Ctrl</span>+<span class="kbd">K</span> 可以搜索项目、对话、芯片和所有功能。</p></div>`,
      foot: '<button class="btn ghost" data-skip>跳过</button>',
      onClose: () => { this.saveSettings({ onboarded: true }); if (!this.aiConfigured) setTimeout(() => this.askAiSetup(), 300); },
    });
    const done = (fn) => () => { m.close(); fn && fn(); };
    Z.$('[data-skip]', m.el).onclick = done();
    Z.$('[data-s=ai]', m.el).onclick = () => { this.aiConfigured = true; m.close(); this.openAiSettings(); };
    Z.$('[data-s=project]', m.el).onclick = done(() => Z.Project.open());
    Z.$('[data-s=env]', m.el).onclick = done(() => Z.EnvCheck.open());
    Z.$('[data-s=chat]', m.el).onclick = done(() => { const t = Z.$('[data-input]'); if (t) t.focus(); });
  },

  /** 页面只创建一次，之后切换显示，保证串口、对话状态不丢 */
  go(id) {
    // 1.23.0：故障诊断、测试中心在对话右侧的工作区里打开
    if (id === 'diag' || id === 'tests') { this.go('chat'); if (!Z.Chat.showHw) { Z.Chat.sideTab = id; Z.Chat.toggleSide(id); } else Z.Chat.pickSideTab(id); return; }
    if (this.RES_TABS.includes(id)) { Z.Resources.tab = id; this.go('resources'); if (Z.Resources.el) Z.Resources.show(id); return; }
    this.page = id;
    const hid = this.HIDDEN.find((n) => n[0] === id);
    Z.$$('[data-rail] .rail-btn').forEach((b) => b.classList.toggle('on', b.dataset.p === id));
    const host = Z.$('[data-pages]');
    for (const [k, el] of Object.entries(this.pages)) el.classList.toggle('hidden', k !== id);
    if (!this.pages[id]) {
      const wrap = Z.html('<div class="page"></div>');
      host.appendChild(wrap);
      this.pages[id] = wrap;
      const mod = id === 'settings' ? Z.Settings : hid ? hid[2]() : this.NAV.find((n) => n[0] === id)[3]();
      let target = wrap;
      if (hid) {
        // 有的页面挂载后会整体重绘自己的容器：返回按钮放在外层，页面挂在里层
        const back = Z.html(`<button class="btn sm ghost page-back" title="返回对话">${Z.icon('undo')}返回对话</button>`);
        back.onclick = () => this.go('chat');
        wrap.classList.add('has-back');
        target = Z.html('<div class="page"></div>');
        wrap.appendChild(target);
        wrap.appendChild(back);
      }
      mod.mount(target);
      if (id === 'serial') this.showRecentAnomaly();
    } else if (id === 'settings') {
      Z.Settings.render();
    } else if (id === 'space' && Z.Space.el) {
      Z.Space.render();
    } else if (id === 'sched' && Z.Sched.el) {
      Z.Sched.render();
    } else if (id === 'plugins' && Z.Plugins.el) {
      Z.Plugins.render();
    } else if (id === 'tests' && Z.Tests.el) {
      Z.Tests.render();
    } else if (id === 'diag' && Z.Diag.el) {
      Z.Diag.render();
    } else if (id === 'serial' && Z.Serial.el) {
      this.showRecentAnomaly();
      Z.Serial.refreshPorts();
      Z.Serial.redraw();
    }
  },

  /** 打开串口页时，补显示最近 2 分钟内发生的串口异常 */
  async showRecentAnomaly() {
    const list = await Z.call('serial:anomalies').catch(() => []);
    const a = list[list.length - 1];
    if (a && Date.now() - a.at < 120000 && Z.Serial.el && !Z.$('.serial-anom', Z.Serial.el)) Z.Serial.onAnomaly(a);
  },

  async reloadProjects() {
    this.projects = await Z.call('projects:list');
    if (Z.Chat.el) Z.Chat.renderProjectSwitch();
    // 在诊断 / 测试页面新建了项目：留在当前页面并刷新，而不是停在"需要先关联项目"的空状态
    const cur = Z.Chat.showHw ? { diag: Z.Diag, tests: Z.Tests }[Z.Chat.sideTab] : null;
    if (cur && cur.el && !(cur.project && cur.project())) { cur.projectId = null; cur.render(); }
  },

  /** 1.30.1：按住 Ctrl 滚鼠标滚轮调字体大小（和设置里的滑块同一个设置，13~19 px）；Ctrl + = / - / 0 也可以 */
  FONT_MIN: 13, FONT_MAX: 19, FONT_DEFAULT: 15,
  bindFontZoom() {
    let acc = 0, last = 0;
    window.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();   // 不让浏览器内核自己缩放整个页面
      // 鼠标滚轮一格 deltaY 约 100；触控板（含双指捏合）是很多个小值，攒够了才调一档，不会一下跳好几号
      if (Date.now() - last > 400) acc = 0;
      last = Date.now();
      acc += e.deltaY;
      if (Math.abs(acc) < 50) return;
      const step = acc < 0 ? 1 : -1;
      acc = 0;
      this.setFontSize((this.settings.fontSize || this.FONT_DEFAULT) + step);
    }, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey && e.key !== '+') return;
      if (e.key === '=' || e.key === '+') { e.preventDefault(); this.setFontSize((this.settings.fontSize || this.FONT_DEFAULT) + 1); }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); this.setFontSize((this.settings.fontSize || this.FONT_DEFAULT) - 1); }
      else if (e.key === '0') { e.preventDefault(); this.setFontSize(this.FONT_DEFAULT); }
    });
  },

  setFontSize(n) {
    const cur = this.settings.fontSize || this.FONT_DEFAULT;
    const v = Math.max(this.FONT_MIN, Math.min(this.FONT_MAX, Math.round(n)));
    if (v === cur) { this.fontTip(v >= this.FONT_MAX ? `字体已经是最大（${v}px）` : v <= this.FONT_MIN ? `字体已经是最小（${v}px）` : `字体大小 ${v}px`); return; }
    this.settings.fontSize = v;
    document.documentElement.style.setProperty('--fs', v + 'px');
    // 设置页开着时滑块跟着动
    const sl = document.querySelector('[data-fs]'); if (sl) sl.value = String(v);
    const sv = document.querySelector('[data-fsv]'); if (sv) sv.textContent = v + 'px';
    this.fontTip(`字体大小 ${v}px${v === this.FONT_DEFAULT ? '（默认）' : '　Ctrl + 0 恢复默认'}`);
    clearTimeout(this._fsSave);
    this._fsSave = setTimeout(() => this.saveSettings({ fontSize: v }), 300);   // 连续滚动时只存最后一次
  },

  /** 连续滚动时只显示一个提示，原地更新文字，不叠一串 */
  fontTip(msg) {
    let t = document.querySelector('#toasts .toast.fs-tip');
    if (!t) { t = Z.html(`<div class="toast ok fs-tip">${Z.icon('edit')}<span></span></div>`); Z.$('#toasts').appendChild(t); }
    t.querySelector('span').textContent = msg;
    t.style.opacity = '1';
    clearTimeout(this._fsTip);
    this._fsTip = setTimeout(() => { t.style.transition = 'opacity .3s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 300); }, 1200);
  },

  async saveSettings(patch) {
    this.settings = await Z.call('settings:set', patch);
    return this.settings;
  },

  async applyTheme() {
    const info = await Z.call('app:info');
    const t = this.settings.theme || 'system';
    const dark = t === 'dark' || (t === 'system' && info.dark);
    document.documentElement.classList.toggle('dark', dark);
    Z.$('#hl-theme').setAttribute('href', dark ? 'vendor/hl-dark.css' : 'vendor/hl-light.css');
    if (Z.Serial.el && Z.Serial.view === 'plot') Z.Serial.drawPlot();
  },

  /** 还没有填写 AI 接口时：提示去「设置 → AI 接口」 */
  askAiSetup() {
    const m = Z.modal({
      title: '先填写 AI 接口', cls: 'narrow',
      body: `<div class="small" style="line-height:1.8">ZCraft 不需要账号，使用你自己的 AI 接口（DeepSeek、Moonshot Kimi、智谱 GLM、Anthropic 等兼容 Anthropic Messages 格式的接口）。<br>填好接口地址、API Key 和模型名称后就可以开始。API Key 只加密保存在本机。</div>`,
      foot: '<button class="btn ghost" data-later>稍后</button><button class="btn primary" data-go>去填写</button>',
    });
    Z.$('[data-later]', m.el).onclick = () => m.close();
    Z.$('[data-go]', m.el).onclick = () => { m.close(); this.openAiSettings(); };
  },
  openAiSettings() {
    this.go('settings');
    setTimeout(() => { const a = Z.$('[data-nav="endpoint"]'); if (a) a.click(); const i = Z.$('[data-aikey]'); if (i) i.focus(); }, 300);
  },
};

window.addEventListener('DOMContentLoaded', () => Z.App.init());
