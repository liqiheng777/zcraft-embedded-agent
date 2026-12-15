/* ================= 设置 / 关于 ================= */
'use strict';

Z.Settings = {
  async backupDialog(migrate) {
    const m = Z.modal({
      title: migrate ? '迁移到新电脑' : '备份全部本地数据', cls: 'wide',
      body: `<div data-bb><div class="live-status"><span class="spinner"></span>正在统计…</div></div>`,
      foot: '<span class="small muted grow" data-bs></span><button class="btn" data-x2>关闭</button><button class="btn primary" data-go disabled>开始</button>',
    });
    const off = window.zc.on('backup:progress', (p) => { const st = Z.$('[data-bs]', m.el); if (st) st.textContent = p.text || ''; });
    Z.$('[data-x2]', m.el).onclick = () => { off(); m.close(); };
    const est = await Z.call('backup:estimate').catch((e) => ({ error: e.message }));
    const bb = Z.$('[data-bb]', m.el);
    if (est.error) { bb.innerHTML = `<div class="msg-error">${Z.esc(est.error)}</div>`; return; }
    const projSize = est.projects.filter((p) => p.exists).reduce((n, p) => n + p.size, 0);
    bb.innerHTML = `${migrate ? `<ol class="small" style="margin:0 0 10px 18px;line-height:1.9"><li>在这台电脑上生成迁移包（下面勾选"包含工程文件夹"）。</li><li>把迁移包复制到新电脑（U 盘、网盘都可以）。</li><li>新电脑安装 ZCraft、登录后，在 设置 → 备份与迁移 → 恢复备份 里选择迁移包，并选择工程文件夹放在哪里。</li></ol>` : ''}
      <div class="small">本地数据：${est.chats} 个对话、${est.dataFiles} 个文件，约 ${Z.fmtSize(est.dataSize)}</div>
      <label class="small row" style="gap:6px;margin-top:10px"><input type="checkbox" data-inc ${migrate ? 'checked' : ''}> 包含工程文件夹（${est.projects.filter((p) => p.exists).length} 个，约 ${Z.fmtSize(projSize)}；不含 build、Objects、Listings、.git 等可以重新生成的目录和 50 MB 以上的单个文件）</label>
      ${est.projects.length ? `<div class="small muted" style="margin:6px 0 0 22px">${est.projects.map((p) => `${Z.esc(p.name)}：${p.exists ? Z.fmtSize(p.size) : '文件夹不存在，跳过'}`).join('；')}</div>` : ''}
      <div class="small muted" style="margin-top:10px">不包含：API Key（换电脑后在设置里重新填写）、编译器和烧录工具（新电脑上会自动安装）、缓存。备份文件里有你的对话内容，请妥善保管。</div>`;
    const go = Z.$('[data-go]', m.el);
    go.disabled = false;
    go.onclick = async () => {
      go.disabled = true;
      try {
        const r = await Z.call('backup:create', { includeProjects: Z.$('[data-inc]', m.el).checked });
        if (r.cancelled) { go.disabled = false; return; }
        bb.innerHTML = `<div class="issue info">${Z.icon('checkc')}<span>已保存：${Z.esc(r.file)}（${Z.fmtSize(r.size)}，${r.files} 个文件${r.projects ? `，含 ${r.projects} 个工程` : ''}）</span></div>${r.skipped.length ? `<details class="small" style="margin-top:8px"><summary>没有打包的文件（${r.skipped.length}）</summary>${r.skipped.slice(0, 80).map((x) => Z.esc(x)).join('<br>')}</details>` : ''}`;
        Z.$('[data-bs]', m.el).textContent = '';
        go.textContent = '完成'; go.onclick = () => { off(); m.close(); }; go.disabled = false;
      } catch (e) { Z.toast('备份失败：' + e.message, 'bad', 8000); go.disabled = false; }
    };
  },

  /** 1.9.2：恢复备份（先检查，再确认，最后重启 ZCraft 执行） */
  async restoreDialog() {
    let info;
    try { info = await Z.call('backup:inspect'); } catch (e) { Z.toast('不能用这个备份：' + e.message, 'bad', 8000); return; }
    if (info.cancelled) return;
    const m = Z.modal({
      title: '恢复备份', cls: 'wide',
      body: `<div class="small" style="line-height:1.9">备份文件：<span class="mono">${Z.esc(info.file)}</span><br>来自 ZCraft ${Z.esc(info.version)}，生成于 ${Z.esc(new Date(info.created_at).toLocaleString('zh-CN'))}<br>包含 ${info.chats} 个对话、${info.projects} 个项目${info.include_projects ? `，以及 ${info.project_folders.length} 个工程文件夹` : '（不含工程文件夹，项目会指向原来的路径）'}；${info.files} 个文件已全部校验通过。</div>
        ${info.include_projects ? `<div style="margin-top:10px"><div class="small">工程文件夹放到：</div><div class="row" style="gap:8px"><input class="input grow mono" data-tg value="${Z.esc(info.defaultTarget)}"><button class="btn sm" data-pick>${Z.icon('folder')}选择</button></div><div class="small muted">${info.project_folders.map((p) => Z.esc(p.name)).join('、')} 会放到这个文件夹里，项目路径会自动改成新位置。</div></div>` : ''}
        <div class="issue warning" style="margin-top:10px">${Z.icon('alert')}<span>恢复会用备份替换这台电脑上现在的对话、项目列表和设置。现有数据会先整体保留到数据目录里的 restore-before-时间 文件夹，不会删除。恢复时 ZCraft 会自动重启；登录状态保持不变。</span></div>`,
      foot: '<button class="btn" data-x2>取消</button><button class="btn primary" data-ok>恢复并重启</button>',
      onClose: () => Z.call('backup:cancelRestore'),
    });
    const pick = Z.$('[data-pick]', m.el);
    if (pick) pick.onclick = async () => { const d = await Z.call('dialog:pickFolder', '选择工程文件夹放在哪里'); if (d) Z.$('[data-tg]', m.el).value = d; };
    Z.$('[data-x2]', m.el).onclick = () => m.close();
    Z.$('[data-ok]', m.el).onclick = async () => {
      try {
        const tg = Z.$('[data-tg]', m.el);
        await Z.call('backup:restore', { projectsTarget: tg ? tg.value.trim() : '' });
        Z.$('.modal-body', m.el).innerHTML = '<div class="live-status"><span class="spinner"></span>正在重启并恢复…</div>';
      } catch (e) { Z.toast(e.message, 'bad', 6000); }
    };
  },

  /** 挂载设置页 */
  mount(container) {
    this.el = Z.html(`<div class="page"><div class="vpage">
      <div class="page-head"><h1>设置</h1></div>
      <div class="page-body" data-scroll><div class="settings" data-body></div></div></div></div>`);
    container.appendChild(this.el);
    this.render();
  },

  /** 1.29.1：设置页的分类（左侧导航 + 右侧连续滚动） */
  SECTIONS: [['endpoint', 'AI 接口', 'sparkles'], ['look', '外观与输入', 'sun'], ['ai', 'AI 行为', 'sparkles'], ['dev', '开发环境', 'cpu'], ['data', '数据与备份', 'shield'], ['help', '帮助与关于', 'help']],

  /** 改完一项设置，在这一行右侧短暂显示"已保存" */
  flashSaved(el) {
    const row = el && el.closest ? el.closest('.set-row') : null;
    if (!row) return;
    let tip = Z.$('.saved-tip', row);
    if (!tip) { tip = Z.html('<span class="saved-tip">已保存</span>'); row.appendChild(tip); }
    tip.classList.remove('on'); void tip.offsetWidth; tip.classList.add('on');
  },

  /** 左侧导航：点击滚到对应分类；滚动时高亮当前分类；搜索时只显示匹配的设置 */
  wireNav(body) {
    const scroller = Z.$('[data-scroll]', this.el);
    const links = Z.$$('[data-nav]', body);
    const secs = Z.$$('.set-sec', body);
    const setActive = (id) => links.forEach((a) => a.classList.toggle('on', a.dataset.nav === id));
    // 分类在滚动内容里的位置（offsetTop 的参照元素不一定是滚动容器，用实际位置算）
    const posOf = (el) => el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    links.forEach((a) => { a.onclick = () => { const sec = Z.$(`.set-sec[data-sec="${a.dataset.nav}"]`, body); if (!sec) return; this.lockSpy = Date.now(); setActive(a.dataset.nav); scroller.scrollTo({ top: Math.max(0, posOf(sec) - 12), behavior: 'smooth' }); }; });
    const spy = () => {
      if (this.lockSpy && Date.now() - this.lockSpy < 600) return;
      const top = scroller.scrollTop + 60;
      let cur = secs[0];
      for (const sec of secs) if (!sec.classList.contains('hidden') && posOf(sec) <= top) cur = sec;
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4) cur = secs.filter((x) => !x.classList.contains('hidden')).pop() || cur;
      if (cur) setActive(cur.dataset.sec);
      this.scrollPos = scroller.scrollTop;
    };
    scroller.onscroll = spy;
    const search = Z.$('[data-ssearch]', body);
    const empty = Z.$('[data-sempty]', body);
    search.oninput = () => {
      const q = search.value.trim().toLowerCase();
      let any = false;
      for (const sec of secs) {
        let hit = 0;
        for (const row of Z.$$('.set-row, .set-block', sec)) {
          const ok = !q || (row.textContent + ' ' + (row.dataset.k || '')).toLowerCase().includes(q);
          row.classList.toggle('hidden', !ok);
          if (ok) hit++;
        }
        // 卡片里的行全被筛掉时整张卡片也隐藏；第一行可见的去掉上边线
        for (const card of Z.$$('.set-card:not(.set-block)', sec)) {
          const rows = Z.$$(':scope > .set-row', card);
          const vis = rows.filter((r) => !r.classList.contains('hidden'));
          card.classList.toggle('hidden', !!q && rows.length > 0 && !vis.length && !Z.$('.set-profile', card));
          if (Z.$('.set-profile', card)) Z.$('.set-profile', card).classList.toggle('hidden', !!q && !vis.length);
          rows.forEach((r) => r.classList.toggle('first-vis', !!q && r === vis[0] && !(Z.$('.set-profile', card) && !Z.$('.set-profile', card).classList.contains('hidden'))));
        }
        sec.classList.toggle('hidden', !hit);
        if (hit) any = true;
      }
      empty.classList.toggle('hidden', any);
      links.forEach((a) => a.classList.toggle('dim', !!q && Z.$(`.set-sec[data-sec="${a.dataset.nav}"]`, body).classList.contains('hidden')));
      if (q) scroller.scrollTop = 0;
    };
    spy();
  },

  /** 1.27.0：我的开发统计（本机，最近 30 天）+ 任务结果摘要的上传状态 */
  async renderMyStats(host) {
    let d;
    try { d = await Z.call('stats:mine', 30); } catch (e) { host.innerHTML = `<span class="muted small">读取失败：${Z.esc(e.message)}</span>`; return; }
    const pct = (v) => (v === null || v === undefined ? '—' : v + '%');
    const tile = (n, v, sub = '') => `<div class="ms-tile"><div class="ms-v">${v}</div><div class="ms-n">${n}</div>${sub ? `<div class="ms-s">${sub}</div>` : ''}</div>`;
    const oc = d.outcomes || {};
    host.innerHTML = !d.total ? '<div class="muted small">最近 30 天还没有任务记录。和 AI 完成几次开发任务后，这里会显示成功率、修复轮次和常见的失败类别。</div>' : `
      <div class="ms-tiles">
        ${tile('任务数', d.total)}
        ${tile('完成率', pct(d.success_rate), `部分完成 ${oc.partial || 0} · 失败 ${oc.failed || 0} · 停止 ${(oc.cancelled || 0) + (oc.limit || 0)}`)}
        ${tile('第一次就通过', pct(d.first_candidate_rate), '交付前自检第一次就没有问题')}
        ${tile('平均修复轮次', d.avg_repair_rounds === null ? '—' : d.avg_repair_rounds)}
        ${tile('修 bug 任务', d.bug_tasks, d.bug_tasks ? `先复现并确认修好 ${d.bug_verified} 个` : '')}
        ${tile('评价', `👍 ${d.thumbs_up} · 👎 ${d.thumbs_down}`, d.reopened ? `${d.reopened} 个任务完成后 24 小时内又报了问题` : '')}
      </div>
      <div class="ms-fail"><b>最常见的失败类别</b>${d.top_fail.length ? d.top_fail.map((f) => `<div class="ms-row"><span>${Z.esc(d.names[f.cls] || f.cls)}</span><span class="muted">${f.tasks} 个任务</span></div>`).join('') : '<div class="muted small">最近 30 天没有记录到失败类别。</div>'}</div>
      <div class="small muted" style="margin-top:6px">程序检查拦下的次数：结论没有依据 ${d.checks.claims} · 需求以外的改动 ${d.checks.scope} · USER CODE 区域外改动 ${d.checks.usercode} · 调试代码残留 ${d.checks.debug}</div>`;
    const foot = Z.html(`<div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap;align-items:center">
      <span class="small muted grow">只在本机统计，不会上传。</span>
      <button class="btn sm ghost" data-ms-clear>清空本机统计</button></div>`);
    host.appendChild(foot);
    const b = (sel, fn) => { const el = Z.$(sel, foot); if (el) el.onclick = fn; };
    b('[data-ms-clear]', async () => { if (!(await Z.confirm('清空本机的任务统计？', '只影响这一页的数字，不影响对话和项目。'))) return; await Z.call('stats:clearLocal'); this.renderMyStats(host); });
  },

  async render() {
    const s = Z.App.settings;
    const ai = await Z.call('ai:get').catch(() => ({ presets: [] }));
    const uv4 = await Z.call('keil:find').catch(() => '');
    const info = await Z.call('app:info');
    const body = Z.$('[data-body]', this.el);
    const scroller = Z.$('[data-scroll]', this.el);
    const keepPos = scroller ? scroller.scrollTop : 0;   // 改一项设置后整页重绘，保持原来的滚动位置
    const sw = (attr, on, label) => `<label class="switch" title="${label || ''}"><input type="checkbox" ${attr} ${on ? 'checked' : ''}><span></span></label>`;
    const row = (title, desc, ctrl, k = '') => `<div class="set-row" data-k="${Z.esc(k)}"><div class="l">${title}${desc ? `<small>${desc}</small>` : ''}</div><div class="ctrl">${ctrl}</div></div>`;
    const sec = (id, title, inner, note = '') => `<section class="set-sec" data-sec="${id}"><h2 class="set-h">${title}</h2>${note ? `<div class="set-note">${note}</div>` : ''}${inner}</section>`;
    const seg = (attr, list, cur) => `<div class="seg" ${attr}>${list.map(([v, n]) => `<button data-v="${v}" class="${cur === v ? 'on' : ''}">${n}</button>`).join('')}</div>`;
    const keilText = uv4 ? uv4 + (s.keilPath ? '（手动指定）' : '（自动找到）') : '没有找到 Keil。不影响内置 GCC 编译烧录和 AI 功能';
    body.innerHTML = `<div class="set-layout">
      <nav class="set-nav">
        <div class="set-search"><input class="input" data-ssearch placeholder="搜索设置"></div>
        ${this.SECTIONS.map(([id, n, ic]) => `<a data-nav="${id}">${Z.icon(ic)}<span>${n}</span></a>`).join('')}
      </nav>
      <div class="set-main">
      <div class="set-empty hidden" data-sempty>没有找到相关的设置</div>

      ${sec('endpoint', 'AI 接口', `<div class="card set-card set-block" data-k="AI 接口 API Key 模型 DeepSeek Kimi GLM Anthropic endpoint">
        <div class="small muted" style="margin-bottom:10px">ZCraft 不需要账号。填写你自己的 AI 接口就能使用：任何兼容 Anthropic Messages 格式的接口都可以（DeepSeek、Moonshot Kimi、智谱 GLM、Anthropic 等）。API Key 用系统加密保存在本机，AI 和界面都看不到。</div>
        <div class="set-row"><div class="l">服务商<small>选一个会自动填好接口地址；模型名称以服务商文档为准</small></div><div class="ctrl"><select class="input" data-aipreset>${(ai.presets || []).map((x) => `<option value="${x.id}" ${x.baseUrl && x.baseUrl === ai.baseUrl ? 'selected' : ''}>${Z.esc(x.name)}</option>`).join('')}</select></div></div>
        <div class="set-row"><div class="l">接口地址<small>例如 https://api.deepseek.com/anthropic</small></div><div class="ctrl"><input class="input mono" data-aibase style="width:340px" value="${Z.esc(ai.baseUrl || '')}" placeholder="https://…"></div></div>
        <div class="set-row"><div class="l">API Key<small>${ai.hasKey ? '已保存：' + Z.esc(ai.keyHint) + '。留空表示不修改' : '还没有填写'}</small></div><div class="ctrl"><input class="input mono" type="password" data-aikey style="width:340px" placeholder="${ai.hasKey ? '（不修改）' : 'sk-…'}" autocomplete="off"></div></div>
        <div class="set-row"><div class="l">模型名称<small>例如 deepseek-flash</small></div><div class="ctrl"><input class="input mono" data-aimodel style="width:340px" value="${Z.esc(ai.model || '')}"></div></div>
        ${row('图片直接交给模型', '模型支持识图时开启（deepseek-flash 支持）；不支持的模型请关闭，发图片时会提示改用文字描述', sw('data-aiimg', ai.nativeImages !== false, '图片直接交给模型'), '图片 识图')}
        ${row('长任务自动清理较早的工具结果', '上下文超过约 10 万 token 时，把较早的大文件内容、长日志换成一行说明，需要时 AI 会重新读取，节省费用', sw('data-aictx', ai.ctxEdit !== false, '清理较早的工具结果'), '成本 token 上下文')}
        <div class="row" style="gap:8px;margin-top:10px;align-items:center"><button class="btn primary sm" data-aisave>保存</button><button class="btn sm" data-aitest>${Z.icon('shield')}保存并测试连接</button><span class="small muted" data-aist></span></div>
      </div>`)}

      ${sec('look', '外观与输入', `<div class="card set-card">
        ${row('语言 / Language / Sprache', '界面和 AI 回复使用的语言', seg('data-lang', [['auto', '跟随系统'], ['zh-CN', '中文'], ['en', 'English'], ['de', 'Deutsch']], s.language || 'auto'), '语言 language sprache 中文 English Deutsch')}
        ${row('主题', '', seg('data-theme', [['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']], s.theme), '深色 浅色 暗色 颜色')}
        ${row('字体大小', '对话和界面文字；也可以按住 Ctrl 滚动鼠标滚轮调整，Ctrl + 0 恢复默认', `<input type="range" min="13" max="19" step="1" value="${s.fontSize}" data-fs><span class="mono fsv" data-fsv>${s.fontSize}px</span>`, '字号 文字大小')}
        ${row('发送快捷键', '另一个组合键用来换行', seg('data-enter', [['1', 'Enter 发送'], ['0', 'Ctrl+Enter 发送']], s.sendWithEnter ? '1' : '0'), '回车 快捷键 换行')}
      </div>`)}

      ${sec('ai', 'AI 行为', `<div class="card set-card">
        ${row('新对话默认讲解程度', '简洁：只给结论、代码和验证状态；标准：再加几句关键说明；教学：面向初学者，补充原理和调试思路。每个对话也可以在输入框旁的「讲解」按钮单独切换', seg('data-explain', [['concise', '简洁'], ['standard', '标准'], ['teaching', '教学']], s.explainLevel || 'concise'), '讲解 教学 初学者')}
        ${row('平台规则', '写代码前，按工程和需求识别 STM32 HAL、ESP-IDF、FreeRTOS、Zephyr 等平台，把官方规范交给 AI 遵守', sw('data-rules', !s.rulesOff, '平台规则'), 'HAL FreeRTOS 规范')}
        ${row('交付前自检', '交付代码前，程序检查中断里的阻塞调用、初始化顺序、不存在的函数、FreeRTOS / 低功耗 / CAN / USB 的常见问题等，发现就先让 AI 修好', sw('data-dcheck', !s.deliveryCheckOff, '交付前自检'), '检查 自检 质量')}
        ${row('按复杂度安排流程', '简单问题直接回答、不列计划；复杂任务先列验收条件再分步做', sw('data-tier', !s.tierOff, '按复杂度安排流程'), '计划 复杂')}
        ${row('遇到障碍自己换方法', '操作失败时 AI 先自己换一种方法，而不是把"你可以手动……"丢给你；需要你动手、做决定或授权的事仍会交给你', sw('data-autowork', !s.autoWorkaroundOff, '遇到障碍自己换方法'), '失败 重试 换方法')}
        ${row('断线自动继续', '网络中断或 AI 长时间无响应时，从断点继续（最多 2 次）；中断时正在烧录等硬件操作则不自动继续', sw('data-autoretry', !s.autoRetryOff, '断线自动继续'), '网络 断线 重连')}
        ${row('提示把对话转为项目', '不属于项目的对话开始做硬件开发（编译、烧录、写工程代码）时，在回复下面提示一次"一键转为项目"', sw('data-pnudge', !s.projectNudgeOff, '提示把对话转为项目'), '项目 转换')}
      </div>`)}

      ${sec('dev', '开发环境', `<div class="card set-card">
        ${row('开发环境中心', '按需安装 / 指定 pyOCD、OpenOCD 等工具，查看当前芯片 ZCraft 支持哪些能力', `<button class="btn sm" data-envc>${Z.icon('package')}打开</button>`, '工具 安装 pyOCD OpenOCD 编译器')}
        ${row('开发环境自检', '检查编译器、芯片包、串口驱动、调试器和 AI 接口连接', `<button class="btn sm" data-env>${Z.icon('shield')}开始检测</button>`, '检测 驱动 调试器')}
        ${row('选择工作目录时的默认位置', `<span class="mono">${Z.esc(s.workspaceDir)}</span>`, `<button class="btn sm" data-ws>${Z.icon('folder')}更改</button>`, '工作目录 文件夹 路径')}
      </div>
      <div class="card set-card set-block" data-k="芯片适配包 芯片包 支持 来源"><h3>芯片适配包</h3>
        <div class="set-row"><div class="l">适配包来源<small>STM32F1 已内置。其他芯片的适配包可以用仓库里的 scripts/build-packs.js 从官方源码生成，把生成的 .7z 放在一个文件夹里，在这里填文件夹路径；也可以填你自己的下载地址</small></div>
          <div class="ctrl"><input class="input mono" data-packsrc style="width:300px" value="${Z.esc(s.packSource || '')}" placeholder="D:\\zcraft-packs 或 https://…"></div></div>
        <div data-cprow></div></div>
      <div class="card set-card set-block" data-k="Keil MDK UV4 编译 备用">
        <h3>Keil（备用编译路线，可不装）</h3>
        <div class="set-row"><div class="l">当前<small class="mono i18n" data-keilst>${Z.esc(keilText)}</small></div><div class="ctrl"><button class="btn sm" data-keilfind>${Z.icon('search')}重新查找</button></div></div>
        <details class="set-more"><summary>找不到 Keil？手动指定或深度查找</summary>
          <div class="set-row"><div class="l">手动指定位置<small>粘贴安装目录（如 D:\\Keil_v5）或 UV4.exe 路径，带引号也可以</small></div></div>
          <div class="row keil-in"><input class="input grow" data-keilin value="${Z.esc(s.keilPath || '')}" placeholder="D:\\Keil_v5\\UV4\\UV4.exe"><button class="btn sm" data-keilok>校验并保存</button><button class="btn sm" data-keil>${Z.icon('folder')}选择文件</button>${s.keilPath ? '<button class="btn sm ghost" data-keilr>恢复自动</button>' : ''}</div>
          <div class="row" style="gap:8px;margin-top:10px"><button class="btn sm" data-keildeep>深度查找</button><button class="btn sm ghost" data-keiltried>查看已找过的位置</button></div>
        </details>
      </div>`)}

      ${sec('data', '数据与备份', `<div class="card set-card set-block" data-mystats-card data-k="统计 成功率 失败 我的开发统计"><h3>我的开发统计</h3><div class="small muted" style="margin:-6px 0 10px">最近 30 天 AI 任务的结果，只在本机统计。可以看出自己的工程常卡在哪一步。</div><div data-mystats><span class="muted small">读取中…</span></div></div>
      <div class="card set-card">
        ${row('备份全部本地数据', '对话、项目列表、任务记录、撤销快照、设置等打包成一个文件（不含 API Key 和编译工具）', `<button class="btn sm" data-bk>${Z.icon('download')}备份</button>`, '备份 导出')}
        ${row('恢复备份', '用备份文件替换本机数据；现有数据会先保留一份，不会直接删除', '<button class="btn sm" data-rs>恢复</button>', '恢复 导入 还原')}
        ${row('迁移到新电脑', '连同工程文件夹一起打包，在新电脑上安装 ZCraft 后用"恢复备份"导入', '<button class="btn sm" data-mg>迁移</button>', '迁移 换电脑')}
        ${row('本地数据位置', `<span class="mono">${Z.esc(info.userData)}</span>`, `<button class="btn sm" data-data>${Z.icon('folder')}打开</button>`, '数据 目录 位置')}
      </div>`)}

      ${sec('help', '帮助与关于', `<div class="card set-card">
        ${row(`版本 ${Z.esc(info.version)}`, '开源项目，Apache License 2.0。新版本请到项目主页下载', info.homepage ? `<button class="btn sm" data-home>${Z.icon('external')}项目主页</button>` : '', '版本 更新 开源 许可')}
        ${row('报告问题', '生成一段问题说明，复制到项目的 GitHub Issues 提交（不会自动上传任何内容）', `<button class="btn sm" data-fb>${Z.icon('chat')}报告问题</button>`, '反馈 建议 问题 issue')}
        ${row('使用引导', '快捷键 Ctrl+K：搜索项目、对话、芯片和所有功能', '<button class="btn sm" data-onb>重新查看</button>', '引导 教程 快捷键')}
        ${row('资源中心', '文档、模块库、芯片资料、Keil 芯片包、计算器和下载记录（左侧栏也有入口）', `<div class="res-chips">${[['docs', '文档'], ['modules', '模块库'], ['chips', '芯片资料'], ['packs', 'Keil 芯片包'], ['tools', '计算器'], ['downloads', '下载记录']].map(([k, n]) => `<button class="btn sm" data-res="${k}">${n}</button>`).join('')}</div>`, '文档 模块 芯片资料 计算器 下载')}
      </div>
      <details class="card set-about set-block" data-k="关于 ZCraft 介绍">
        <summary><img src="img/mark.png" alt=""><div><b>关于 ZCraft</b><small>面向嵌入式开发的 AI 智能体 · 版本 ${Z.esc(info.version)}</small></div></summary>
        <div class="about-text">
          <p>ZCraft 是一款专为嵌入式开发打造的开源 AI 编程工具，致力于让嵌入式开发更加高效、简单和智能。</p>
          <p>你只需通过自然语言描述功能需求或开发过程中遇到的问题，ZCraft 即可结合本地工程、芯片技术资料及硬件接线信息，协助完成代码编写、故障排查、程序编译、固件烧录与功能验证。</p>
          <p>ZCraft 具备项目记忆能力，能够持续记录项目需求、开发进度及问题处理过程，让每一次开发都能延续此前的工作，无需重复描述项目背景。</p>
          <p>在受支持的芯片及调试器环境下，ZCraft 支持软硬件联动，实现 AI 自动化调试闭环。从代码生成、程序编译、固件烧录，到串口数据读取与运行结果分析，AI 能够自主定位问题、修正代码并重新烧录验证，持续迭代，直至达到预期功能或需要人工介入。</p>
          <p>当遇到硬件接线、供电异常或调试器连接等需要人工操作的问题时，ZCraft 会主动暂停并提供明确的排查指引。同时，所有自动烧录操作均在用户授权范围内执行，确保开发过程可控。</p>
          <div class="feature-list">
            <div><b>懂硬件</b>内置常用单片机与模块资料，按你的接线表写代码</div>
            <div><b>硬件闭环</b>编译、烧录、读串口验证，发现问题自己修改再烧录</div>
            <div><b>会教学</b>讲清楚每一步为什么这样做，而不只是给答案</div>
            <div><b>工具齐全</b>串口助手、波形、计算器、驱动库、芯片包</div>
            <div><b>安全可控</b>改文件、烧录、发指令按你的授权进行，改动可以撤销</div>
            <div><b>工程在本地</b>工程文件、项目记忆和 API Key 都保存在你自己的电脑上，不上传任何使用数据</div>
          </div>
          <p class="small muted">使用提示：AI 给出的代码和结论仍需要你结合数据手册和实际硬件判断；涉及电机、继电器、电源等大电流设备时，请注意用电安全，必要时请有经验的人协助。</p>
        </div>
      </details>`)}
      </div></div>`;

    const q = (x) => Z.$(x, body);
    Z.$$('[data-lang] button', body).forEach((b) => { b.onclick = () => { Z.App.saveSettings({ language: b.dataset.v }); }; });   // 主进程会按新语言重新载入界面
    Z.$$('[data-theme] button', body).forEach((b) => { b.onclick = () => { Z.App.saveSettings({ theme: b.dataset.v }); Z.App.applyTheme(); this.render(); }; });
    q('[data-env]').onclick = () => Z.EnvCheck.open();
    q('[data-envc]').onclick = () => Z.EnvCenter.open();
    if (q('[data-home]')) q('[data-home]').onclick = () => Z.call('shell:open', info.homepage);
    q('[data-packsrc]').onchange = async (e) => { await Z.App.saveSettings({ packSource: e.target.value.trim() }); this.flashSaved(e.target); };
    // AI 接口
    const aiPatch = () => {
      const p = { baseUrl: q('[data-aibase]').value.trim(), model: q('[data-aimodel]').value.trim(), nativeImages: q('[data-aiimg]').checked, ctxEdit: q('[data-aictx]').checked };
      const k = q('[data-aikey]').value.trim();
      if (k) p.apiKey = k;
      return p;
    };
    q('[data-aipreset]').onchange = (e) => {
      const pr = (ai.presets || []).find((x) => x.id === e.target.value);
      if (!pr) return;
      if (pr.baseUrl) q('[data-aibase]').value = pr.baseUrl;
      q('[data-aimodel]').value = pr.model || '';
      if (!pr.model) q('[data-aimodel]').focus();
    };
    const aiSt = q('[data-aist]');
    q('[data-aisave]').onclick = async () => {
      const v = await Z.try('ai:save', aiPatch());
      if (!v) return;
      Z.App.aiConfigured = v.hasKey;
      Z.toast('AI 接口已保存', 'ok');
      this.render();
    };
    q('[data-aitest]').onclick = async (ev) => {
      const b = ev.currentTarget;
      b.disabled = true; aiSt.textContent = '正在测试…';
      try {
        const r = await Z.call('ai:test', aiPatch());
        Z.App.aiConfigured = true;
        aiSt.textContent = `连接正常：${r.model} · ${(r.ms / 1000).toFixed(1)} 秒`;
        q('[data-aikey]').value = '';
      } catch (e) {
        aiSt.textContent = e.message;
      } finally { b.disabled = false; }
    };
    q('[data-pnudge]').onchange = (e) => Z.App.saveSettings({ projectNudgeOff: !e.target.checked });
    Z.$$('[data-explain] button', body).forEach((b) => { b.onclick = async () => { await Z.App.saveSettings({ explainLevel: b.dataset.v }); if (Z.Chat && Z.Chat.el) Z.Chat.renderComposer(); Z.toast('新对话默认讲解程度已改为「' + b.textContent + '」；已单独设置过的对话不受影响', 'ok'); this.render(); }; });
    q('[data-rules]').onchange = (e) => Z.App.saveSettings({ rulesOff: !e.target.checked });
    q('[data-dcheck]').onchange = (e) => Z.App.saveSettings({ deliveryCheckOff: !e.target.checked });
    q('[data-autowork]').onchange = (e) => Z.App.saveSettings({ autoWorkaroundOff: !e.target.checked });
    q('[data-autoretry]').onchange = (e) => Z.App.saveSettings({ autoRetryOff: !e.target.checked });
    q('[data-tier]').onchange = (e) => Z.App.saveSettings({ tierOff: !e.target.checked });
    q('[data-fb]').onclick = () => Z.Feedback.open();
    q('[data-onb]').onclick = () => Z.App.onboarding();
    q('[data-fs]').oninput = (e) => { q('[data-fsv]').textContent = e.target.value + 'px'; document.documentElement.style.setProperty('--fs', e.target.value + 'px'); };
    q('[data-fs]').onchange = (e) => Z.App.saveSettings({ fontSize: Number(e.target.value) });
    Z.$$('[data-enter] button', body).forEach((b) => { b.onclick = () => { Z.App.saveSettings({ sendWithEnter: b.dataset.v === '1' }); this.render(); Z.Chat.renderComposer(); }; });
    const keilSt = q('[data-keilst]');
    let lastKeil = null;
    const showKeil = (r) => {
      lastKeil = r;
      keilSt.textContent = r.path ? `${r.path}（${r.info ? r.info.kind + (r.info.version ? ' ' + r.info.version : '') + '，' + r.info.source : ''}）${r.found.length > 1 ? `，共找到 ${r.found.length} 个` : ''}` : `没有找到 Keil（找了 ${r.tried.length} 处，用时 ${(r.ms / 1000).toFixed(1)} 秒）。不影响内置 GCC 编译烧录和 AI 功能`;
    };
    const saveManual = async (text) => {
      const r = await Z.call('keil:setManual', text);
      if (r.ok) { Z.toast(r.cleared ? '已恢复自动查找' : `已保存：${r.info.path}（${r.info.kind}）`, 'ok'); this.render(); }
      else Z.toast(r.message, 'bad', 8000);
    };
    q('[data-keilok]').onclick = () => saveManual(q('[data-keilin]').value);
    q('[data-keilin]').onkeydown = (e) => { if (e.key === 'Enter') saveManual(e.target.value); };
    q('[data-keil]').onclick = async () => {
      const f = await Z.call('dialog:pickFile', { title: '选择 Keil 的 UV4.exe（通常在 Keil 安装目录的 UV4 文件夹里）', filters: [{ name: 'UV4', extensions: ['exe'] }] });
      if (f) saveManual(f);
    };
    if (q('[data-keilr]')) q('[data-keilr]').onclick = () => saveManual('');
    q('[data-keilfind]').onclick = async () => { keilSt.textContent = '正在查找…'; showKeil(await Z.call('keil:discover', {})); };
    q('[data-keildeep]').onclick = async (ev) => {
      const b = ev.currentTarget;
      if (b.dataset.running) { await Z.call('keil:cancel'); return; }
      b.dataset.running = '1'; b.textContent = '取消深度查找';
      const off = window.zc.on('keil:progress', (pr) => { keilSt.textContent = `深度查找中：已看 ${pr.scanned} 个目录… ${pr.dir}`; });
      try { showKeil(await Z.call('keil:discover', { deep: true })); } finally { if (typeof off === 'function') off(); delete b.dataset.running; b.textContent = '深度查找'; }
    };
    q('[data-keiltried]').onclick = async () => {
      const r = lastKeil || await Z.call('keil:discover', {});
      Z.modal({ title: '已找过的位置', body: `<table class="tbl small"><tr><th>位置</th><th>路径</th><th>结果</th></tr>${r.tried.map((t) => `<tr><td>${Z.esc(t.where)}</td><td class="mono">${Z.esc(t.path || '')}</td><td>${Z.esc(t.result)}</td></tr>`).join('')}</table>${r.found.length ? '<p class="small">找到：' + r.found.map((f) => Z.esc(`${f.path}（${f.kind}${f.version ? ' ' + f.version : ''}）`)).join('；') + '</p>' : ''}` });
    };
    q('[data-ws]').onclick = async () => {
      const d = await Z.call('dialog:pickFolder', '选择默认工作文件夹');
      if (d) { await Z.App.saveSettings({ workspaceDir: d }); this.render(); }
    };
    q('[data-data]').onclick = () => Z.call('shell:openPath', info.userData);
    q('[data-bk]').onclick = () => this.backupDialog(false);
    if (q('[data-mystats]')) this.renderMyStats(q('[data-mystats]'));
    if (q('[data-cprow]')) Z.ChipPacks.paint(q('[data-cprow]'));
    Z.$$('[data-res]', this.el).forEach((b) => { b.onclick = () => Z.Resources.open(b.dataset.res); });
    q('[data-mg]').onclick = () => this.backupDialog(true);
    q('[data-rs]').onclick = () => this.restoreDialog();
    this.wireNav(body);
    if (scroller) scroller.scrollTop = keepPos;
    // 开关和分段按钮改完都短暂显示"已保存"（重绘的那几项在重绘后显示）
    Z.$$('.switch input, [data-fs]', body).forEach((x) => x.addEventListener('change', () => this.flashSaved(x)));
    if (this.pendingFlash) { const el = Z.$(this.pendingFlash, body); if (el) this.flashSaved(el); this.pendingFlash = null; }
    Z.$$('[data-theme] button, [data-enter] button, [data-explain] button', body).forEach((b) => b.addEventListener('click', () => { this.pendingFlash = '[' + [...b.parentElement.attributes].find((a) => a.name.startsWith('data-')).name + ']'; }, true));
  },
};
