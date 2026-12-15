/* ================= 芯片适配包（1.11.0） =================
 * 设置页的"芯片适配包"卡片：查看每个包装了没有、电脑上已有的工具、提前安装 / 卸载（带进度）。
 * 项目切换到需要适配包的芯片时，在对话上方提示一次（不打断，用户可以点"安装"或忽略；AI 需要时也会申请）。
 */
'use strict';
Z.ChipPacks = {
  prog: {},
  hinted: new Set(),
  init() {
    if (this.inited) return;
    this.inited = true;
    window.zc.on('chippacks:progress', (p) => {
      this.prog[p.id] = p;
      if (p.stage === 'done') { Z.toast('适配包安装完成', 'ok'); delete this.prog[p.id]; }
      if (p.stage === 'failed') { Z.toast('适配包安装失败：' + (p.error || ''), 'bad', 6000); delete this.prog[p.id]; }
      if (this.box && document.body.contains(this.box)) this.paint(this.box);
      document.querySelectorAll('[data-cphint="' + p.id + '"] [data-cpbar]').forEach((el) => { el.textContent = this.progText(p); });
    });
  },
  mb(n) { return n ? (n < 1048576 ? '不到 1 MB' : `约 ${Math.round(n / 1048576)} MB`) : '大小待登记'; },
  progText(p) {
    if (!p) return '';
    if (p.stage === 'download') return p.total ? `下载中 ${Math.round(p.got * 100 / p.total)}%（${Math.round(p.got / 1048576)} / ${Math.round(p.total / 1048576)} MB）` : `下载中 ${Math.round((p.got || 0) / 1048576)} MB`;
    if (p.stage === 'extract') return '正在解压安装…';
    return '准备中…';
  },
  async paint(box) {
    this.init();
    this.box = box;
    const list = await Z.call('chippacks:list');
    box.innerHTML = `<div class="small muted" style="margin-bottom:8px">STM32F1 已经内置。开发其他芯片时，AI 会在需要编译或下载时申请安装对应的适配包；也可以在这里提前安装。适配包从 ZCraft 服务器下载，校验后装在 ZCraft 自己的目录，不修改系统环境。</div>` +
      list.map((p) => {
        const pr = this.prog[p.id];
        const st = p.installed ? `<span class="tag ok">已安装 ${Z.esc(p.installed.version)}</span>` : p.existing ? `<span class="tag">可用已有工具</span>` : '<span class="tag">未安装</span>';
        const btn = pr ? `<span class="small muted">${Z.esc(this.progText(pr))}</span><button class="btn ghost sm" data-cpc="${p.id}">取消</button>`
          : p.installed ? `<button class="btn ghost sm" data-cpu="${p.id}">卸载</button>`
            : p.can_install ? `<button class="btn sm primary" data-cpi="${p.id}">安装（${this.mb(p.size)}）</button>` : `<span class="small muted">${Z.esc(p.why_not)}</span>`;
        return `<div class="set-row"><div class="l">${Z.esc(p.name)} ${st}<small>${Z.esc(p.chips)}<br>${Z.esc(p.contents)}${p.existing ? '<br>电脑上已有：' + Z.esc(p.existing.detail) : ''}</small></div>${btn}</div>`;
      }).join('');
    Z.$$('[data-cpi]', box).forEach((b) => { b.onclick = () => this.install(b.dataset.cpi); });
    Z.$$('[data-cpc]', box).forEach((b) => { b.onclick = () => Z.call('chippacks:cancel', b.dataset.cpc); });
    Z.$$('[data-cpu]', box).forEach((b) => { b.onclick = async () => { if (await Z.confirm('卸载适配包', '卸载后这类芯片暂时不能编译和下载，需要时可以重新安装。', { ok: '卸载', danger: true })) { await Z.try('chippacks:uninstall', b.dataset.cpu); this.paint(box); } }; });
  },
  async install(id) {
    this.init();
    this.prog[id] = { id, stage: 'start' };
    if (this.box && document.body.contains(this.box)) this.paint(this.box);
    try { await Z.call('chippacks:install', id); } catch (e) { /* 进度事件里已经提示 */ }
    delete this.prog[id];
    if (this.box && document.body.contains(this.box)) this.paint(this.box);
  },
  /** 对话上方的一次性提示：项目芯片需要适配包且没装、电脑上也没有可用工具 */
  async hint(project, host) {
    this.init();
    if (!project || !project.mcu || !host) return;
    const key = project.id + ':' + project.mcu;
    if (this.hinted.has(key)) return;
    let st = null;
    try { st = await Z.call('chippacks:status', project.mcu); } catch { return; }
    if (!st || !st.pack || st.ready || !st.pack_info || !st.pack_info.can_install) return;
    this.hinted.add(key);
    const p = st.pack_info;
    const el = Z.html(`<div class="cp-hint" data-cphint="${p.id}">${Z.icon('package')}<span class="grow small">${Z.esc(project.mcu)} 需要"${Z.esc(p.name)}"才能编译和下载（${this.mb(p.size)}）${st.build_ready ? '；电脑上的 ' + Z.esc(p.existing.detail) + ' 可以编译' : ''}。也可以等 AI 需要时再装。<span data-cpbar class="muted"></span></span><button class="btn sm primary" data-go>安装</button><button class="btn ghost sm" data-x>以后再说</button></div>`);
    Z.$('[data-x]', el).onclick = () => el.remove();
    Z.$('[data-go]', el).onclick = async () => { Z.$('[data-go]', el).disabled = true; await this.install(p.id); el.remove(); };
    host.prepend(el);
  },
};
