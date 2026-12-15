/* ================= 环境自检 / 意见反馈 / 客户端更新 / 全局搜索（Ctrl+K）/ 欢迎语 ================= */
'use strict';

/* ---------------- 环境自检（总指令 8.7） ---------------- */
Z.EnvCheck = {
  ST: { ok: ['正常', 'ok', 'checkc'], warn: ['需要注意', 'warn', 'alert'], missing: ['缺失', 'bad', 'xc'], unknown: ['无法验证', '', 'info'] },
  last: null,

  async open({ model = true } = {}) {
    const m = Z.modal({
      title: '开发环境自检', cls: 'wide',
      body: `<div class="env-body"><div class="live-status"><span class="spinner"></span>正在检测系统、Keil、串口、调试器和 AI 接口…${model ? '（会向 AI 发一条很短的测试消息）' : ''}</div></div>`,
      foot: '<button class="btn" data-c>关闭</button><button class="btn" data-copy disabled>复制结果</button><button class="btn" data-envc>开发环境中心</button><button class="btn primary" data-re disabled>重新检测</button>',
    });
    const body = Z.$('.env-body', m.el);
    Z.$('[data-c]', m.el).onclick = () => m.close();
    const run = async () => {
      Z.$('[data-re]', m.el).disabled = true;
      Z.$('[data-copy]', m.el).disabled = true;
      body.innerHTML = '<div class="live-status"><span class="spinner"></span>正在检测…</div>';
      const p = Z.Chat.project && Z.Chat.project();
      let r;
      try {
        r = await Z.call('env:check', { projectId: p ? p.id : null, model });
      } catch (e) {
        body.innerHTML = `<div class="msg-error">自检出错：${Z.esc(e.message)}</div>`;
        Z.$('[data-re]', m.el).disabled = false;
        return;
      }
      this.last = r;
      const s = r.summary;
      const groups = [...new Set(r.items.map((i) => i.group))];
      body.innerHTML = `<div class="env-sum">
          <span class="tag ok">${s.ok} 项正常</span>${s.warn ? `<span class="tag warn">${s.warn} 项需要注意</span>` : ''}${s.missing ? `<span class="tag bad">${s.missing} 项缺失</span>` : ''}${s.unknown ? `<span class="tag">${s.unknown} 项无法验证</span>` : ''}
          <span class="grow"></span><span class="small muted">${Z.fmtTime(r.at)}</span></div>
        <div class="${s.blocking.length ? 'issue error' : 'issue info'}" style="margin-bottom:12px">${Z.icon(s.blocking.length ? 'xc' : 'checkc')}<span>${s.blocking.length ? `以下问题会影响 AI 聊天：${Z.esc(s.blocking.join('、'))}` : 'AI 聊天所需的环境正常。Keil、调试器等缺失只影响编译 / 烧录 / 硬件功能。'}</span></div>
        ${groups.map((g) => `<h4 class="sec-h">${Z.esc(g)}</h4>${r.items.filter((i) => i.group === g).map((i) => {
          const [n, cls, ic] = this.ST[i.status] || [i.status, '', 'info'];
          return `<div class="env-item ${i.status}"><span class="ei ${cls}">${Z.icon(ic)}</span><div class="grow"><div class="row"><b>${Z.esc(i.title)}</b><span class="tag ${cls}">${n}</span>${i.required ? '' : ''}</div>
            <div class="small" style="white-space:pre-wrap">${Z.esc(i.detail)}</div>
            ${i.fix ? `<div class="small muted" style="margin-top:3px">${Z.icon('bulb')} ${Z.esc(i.fix)}</div>` : ''}</div>
            ${i.link ? `<button class="btn ghost sm" data-link="${Z.esc(i.link)}">${Z.icon('external')}官方入口</button>` : ''}</div>`;
        }).join('')}`).join('')}`;
      Z.$$('[data-link]', body).forEach((b) => { b.onclick = () => Z.call('shell:open', b.dataset.link); });
      Z.$('[data-re]', m.el).disabled = false;
      Z.$('[data-copy]', m.el).disabled = false;
    };
    Z.$('[data-re]', m.el).onclick = run;
    Z.$('[data-envc]', m.el).onclick = () => { m.close(); Z.EnvCenter.open(); };
    Z.$('[data-copy]', m.el).onclick = () => Z.copy(this.toText(this.last));
    run();
  },

  toText(r) {
    if (!r) return '';
    const n = { ok: '正常', warn: '注意', missing: '缺失', unknown: '无法验证' };
    return `ZCraft 环境自检 ${new Date(r.at).toLocaleString()}\n` + r.items.map((i) => `[${n[i.status]}] ${i.group} / ${i.title}：${i.detail.replace(/\n/g, '；')}${i.fix ? '（建议：' + i.fix + '）' : ''}`).join('\n');
  },

};

/* ---------------- 问题报告（开源版：不联网，生成一段可以复制到 GitHub Issues 的说明） ---------------- */
Z.Feedback = {
  /** 打开问题报告：ctx 里可以带 error / source；内容只在本机生成，由用户自己复制或打开 Issues 页面提交 */
  async open(type = 'bug', ctx = {}) {
    const info = await Z.call('app:info').catch(() => ({}));
    const lines = [
      `ZCraft ${info.version || ''} · ${info.platform || navigator.platform}`,
      ctx.source ? `场景：${ctx.source}` : '',
      ctx.error ? `错误信息：\n${String(ctx.error).slice(0, 3000)}` : '',
      '',
      '问题描述：',
      '（请描述你做了什么、期望发生什么、实际发生了什么。提交前请删掉不想公开的内容，例如工程路径、API Key。）',
    ].filter((x, i) => x || i > 2);
    const m = Z.modal({
      title: '报告问题',
      body: `<div class="small muted" style="margin-bottom:8px">ZCraft 不会自动上传任何内容。复制下面的说明，到项目的 GitHub Issues 页面提交即可。</div>
        <textarea class="input mono" data-fbtext rows="12" style="width:100%">${Z.esc(lines.join('\n'))}</textarea>`,
      foot: `<button class="btn ghost" data-fbcopy>${Z.icon('copy')}复制</button>${info.issues ? `<button class="btn primary" data-fbopen>${Z.icon('external')}打开 GitHub Issues</button>` : ''}`,
    });
    Z.$('[data-fbcopy]', m.el).onclick = () => { navigator.clipboard.writeText(Z.$('[data-fbtext]', m.el).value).then(() => Z.toast('已复制', 'ok')); };
    const o = Z.$('[data-fbopen]', m.el);
    if (o) o.onclick = () => Z.call('shell:open', info.issues);
  },
  fromError(error, extra = {}) { return this.open('bug', { ...extra, error }); },
};


/* ---------------- 全局搜索与快捷命令（Ctrl+K，总指令 8.6） ---------------- */
Z.Palette = {
  init() {
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        // 输入框里的 Ctrl+K 也打开（ZCraft 没有其他地方占用这个快捷键）
        e.preventDefault();
        if (this.m) this.close(); else this.open();
      }
    });
  },

  commands() {
    const go = (p) => () => Z.App.go(p);
    const theme = (t) => async () => { await Z.App.saveSettings({ theme: t }); Z.App.applyTheme(); };
    return [
      { kind: '命令', icon: 'plus', title: '新建对话', keys: 'xinjian new chat', run: () => { Z.App.go('chat'); Z.Chat.newChat(); } },
      { kind: '命令', icon: 'cpu', title: '新建项目', keys: 'xiangmu project', run: () => Z.Project.open() },
      { kind: '命令', icon: 'serial', title: '打开串口助手', keys: 'chuankou serial uart', run: go('serial') },
      { kind: '命令', icon: 'shield', title: '开发环境自检', keys: 'zijian huanjing env check keil', run: () => Z.EnvCheck.open() },
      { kind: '命令', icon: 'file', title: '从模板新建工程（STM32F103 点灯 / 串口 / OLED）', keys: 'moban xinjian template new project gongcheng', run: () => Z.Templates.open() },
      { kind: '命令', icon: 'save', title: '把当前项目保存为模板', keys: 'baocun moban save template', run: () => Z.Templates.saveCurrent(Z.Chat.project && Z.Chat.project()) },
      { kind: '命令', icon: 'package', title: '开发环境中心（安装 pyOCD / OpenOCD，查看芯片支持情况）', keys: 'kaifa huanjing zhongxin pyocd openocd deps env center anzhuang', run: () => Z.EnvCenter.open() },
      { kind: '命令', icon: 'activity', title: '故障诊断工作台', keys: 'zhenduan guzhang diagnose debug hardfault', run: go('diag') },
      { kind: '命令', icon: 'shield', title: '工程体检（检查工程配置、时钟、中断）', keys: 'tijian health check zhongduan', run: () => { Z.App.go('diag'); setTimeout(() => { const b = document.querySelector('[data-run=health]'); if (b) b.click(); }, 300); } },
      { kind: '命令', icon: 'shield', title: '诊断模式：排查当前项目的故障', keys: 'zhenduan diagnose debug', run: () => { Z.App.go('chat'); Z.Chat.newChat().then(() => Z.Chat.setMode && Z.Chat.setMode('diagnose')); } },
      { kind: '命令', icon: 'book', title: '打开项目记忆', keys: 'jiyi memory xuqiu', run: () => { const p = Z.Chat.project(); if (p) Z.Memory.open(p.id); else Z.toast('当前没有关联项目', 'warn'); } },
      { kind: '命令', icon: 'panel', title: '显示 / 隐藏工作成果面板', keys: 'chengguo artifacts panel', run: () => { Z.App.go('chat'); Z.Chat.toggleSide && Z.Chat.toggleSide('artifacts'); } },
      { kind: '命令', icon: 'chat', title: '报告问题', keys: 'fankui feedback bug issue', run: () => Z.Feedback.open() },
      { kind: '命令', icon: 'sparkles', title: '切换到浅色主题', keys: 'zhuti theme light', run: theme('light') },
      { kind: '命令', icon: 'sparkles', title: '切换到深色主题', keys: 'zhuti theme dark', run: theme('dark') },
      { kind: '命令', icon: 'sparkles', title: '主题跟随系统', keys: 'zhuti theme system', run: theme('system') },
      { kind: '命令', icon: 'book', title: '我的案例库', keys: 'anli case guzhang wode', run: () => Z.Cases.open() },
      { kind: '命令', icon: 'cpu', title: '引脚规划（STM32F103C8T6）', keys: 'yinjiao gpio pin plan jiexian', run: () => Z.PinPlan.open() },
      { kind: '命令', icon: 'list', title: '芯片选型（按功能和资源筛选、对比）', keys: 'xuanxing select compare mcu', run: () => Z.Select.open() },
      { kind: '命令', icon: 'book', title: '打开 PDF 文档 / 数据手册', keys: 'pdf wendang datasheet shouce', run: () => { Z.App.go('docs'); setTimeout(() => Z.Docs.pick(), 200); } },
      { kind: '页面', icon: 'folder', title: '资料空间（项目和工作目录里的文件）', keys: 'ziliao kongjian files space wenjian', run: go('space') },
      { kind: '页面', icon: 'package', title: '插件（芯片适配包、工具链）', keys: 'chajian plugin shipeibao toolchain', run: go('plugins') },
      { kind: '页面', icon: 'refresh', title: '定时任务', keys: 'dingshi renwu schedule cron', run: go('sched') },
      { kind: '页面', icon: 'book', title: '资源中心', keys: 'ziyuan zhongxin resources', run: go('resources') },
      { kind: '页面', icon: 'checkc', title: '测试中心', keys: 'ceshi test', run: go('tests') },
      { kind: '页面', icon: 'download', title: '下载记录（AI 和你安装过的组件）', keys: 'xiazai jilu download log', run: () => Z.Resources.open('downloads') },
      { kind: '页面', icon: 'box', title: '模块库', keys: 'mokuai module driver', run: go('modules') },
      { kind: '页面', icon: 'cpu', title: '芯片资料', keys: 'xinpian chip', run: go('chips') },
      { kind: '页面', icon: 'package', title: '芯片包', keys: 'pack dfp', run: go('packs') },
      { kind: '页面', icon: 'calc', title: '计算器', keys: 'jisuan calc timer baud', run: go('tools') },
      ...Z.Tools.TABS.map(([k, n]) => ({ kind: (Z.App.settings.toolFavs || []).includes(k) ? '收藏的计算器' : (Z.App.settings.toolRecent || []).includes(k) ? '最近用过' : '计算器', icon: 'calc', title: n, keys: 'jisuan calc ' + k, run: () => { Z.Tools.tab = k; Z.App.go('tools'); if (Z.Tools.el && Z.Tools.el.isConnected) Z.Tools.remount(); } })),
      { kind: '页面', icon: 'settings', title: '设置', keys: 'shezhi settings', run: go('settings') },
    ];
  },

  async items(q) {
    const s = q.trim().toLowerCase();
    const match = (t, k = '') => !s || (t + ' ' + k).toLowerCase().includes(s);
    const out = this.commands().filter((c) => match(c.title, c.keys));
    for (const p of Z.App.projects) if (match(p.name, p.mcu)) out.push({ kind: '项目', icon: 'cpu', title: p.name, sub: p.mcu, run: () => { Z.App.go('chat'); Z.Chat.selectProject(p.id); } });
    for (const c of (Z.Chat.chats || []).filter((c) => match(c.title, c.preview)).slice(0, s ? 12 : 5)) out.push({ kind: '对话', icon: 'chat', title: c.title, sub: c.archived ? '已归档' : Z.fmtTime(c.updatedAt), run: () => { Z.App.go('chat'); Z.Chat.open(c.id); } });
    if (s) {
      if (!this.chipCache) this.chipCache = await Z.call('kb:chips').catch(() => []);
      for (const c of this.chipCache.filter((c) => match(c.name || c.id, (c.aliases || []).join(' ') + ' ' + (c.family || ''))).slice(0, 6)) {
        out.push({ kind: '芯片', icon: 'cpu', title: c.name || c.id, sub: c.family || '', run: () => { Z.App.go('chips'); setTimeout(() => Z.Chips.open && Z.Chips.open(c.id), 100); } });
      }
    }
    return out.slice(0, 40);
  },

  async open() {
    this.m = Z.modal({ title: '', cls: 'palette', body: `<div class="pal"><div class="pal-in">${Z.icon('search')}<input data-q placeholder="搜索项目、对话、芯片、工具和命令…"><span class="kbd">Esc</span></div><div class="pal-list" data-l></div><div class="pal-foot small muted"><span class="kbd">↑</span><span class="kbd">↓</span> 选择 · <span class="kbd">Enter</span> 打开 · <span class="kbd">Ctrl</span>+<span class="kbd">K</span> 关闭</div></div>`, foot: null, onClose: () => { this.m = null; } });
    const inp = Z.$('[data-q]', this.m.el);
    const list = Z.$('[data-l]', this.m.el);
    let items = [];
    let sel = 0;
    const draw = () => {
      if (!items.length) { list.innerHTML = '<div class="empty small">没有找到。可以试试芯片型号、项目名或"串口""自检""主题"。</div>'; return; }
      let last = '';
      list.innerHTML = items.map((it, i) => {
        const head = it.kind !== last ? `<div class="pal-g">${it.kind}</div>` : '';
        last = it.kind;
        return `${head}<button class="pal-it ${i === sel ? 'on' : ''}" data-i="${i}">${Z.icon(it.icon)}<span class="grow ellipsis">${Z.esc(it.title)}</span>${it.sub ? `<span class="small muted">${Z.esc(it.sub)}</span>` : ''}</button>`;
      }).join('');
      Z.$$('[data-i]', list).forEach((b) => { b.onclick = () => this.pick(items[+b.dataset.i]); b.onmousemove = () => { if (sel !== +b.dataset.i) { sel = +b.dataset.i; draw(); } }; });
      const on = Z.$('.pal-it.on', list);
      if (on) on.scrollIntoView({ block: 'nearest' });
    };
    const refresh = async () => { items = await this.items(inp.value); sel = 0; draw(); };
    inp.oninput = Z.debounce(refresh, 80);
    inp.onkeydown = (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
      else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (items[sel]) this.pick(items[sel]); }
    };
    await refresh();
    setTimeout(() => inp.focus(), 20);
  },

  pick(it) {
    this.close();
    try { it.run(); } catch (e) { Z.toast(e.message, 'bad'); }
  },

  close() {
    const m = this.m;
    this.m = null;
    if (m) m.close();
  },
};

/* ---------------- 新建对话欢迎语（本地规则，不请求模型；1.8.0 起不提供用户开关） ---------------- */
Z.Welcome = {
  pick(ctx) {
    const h = new Date().getHours();
    if (ctx.project && ctx.hardwareReady) return `硬件已就绪，继续做「${ctx.project.name}」吧`;
    if (ctx.project && ctx.pending) return `「${ctx.project.name}」有 ${ctx.pending} 条记忆等你确认`;
    if (ctx.project) return [`准备好继续「${ctx.project.name}」了吗？`, `继续做「${ctx.project.name}」`][ctx.seed % 2];
    if (ctx.firstTime) return '你好，我是 ZCraft 智能助手';
    if (h < 6) return '夜深了，还在调板子？';
    if (h < 11) return '早上好，今天想让什么硬件动起来？';
    if (h < 14) return '中午好，想做点什么？';
    if (h < 18) return '今天，想让什么硬件动起来？';
    return '晚上好，今天想做点什么？';
  },
};
