'use strict';
/**
 * 1.13.0 调试面板（工作面板的"调试"标签）：在线调试（GDB）和 RTT 日志。
 * 界面按钮和 AI 共用同一个调试会话：AI 设的断点、停下的位置都会显示在这里，你也可以自己点继续 / 单步。
 */
Z.DebugPanel = {
  st: null,
  extra: null,      // { kind: 'fault'|'locals'|'backtrace', data }
  busy: false,

  async render(panel, project) {
    this.panel = panel;
    this.project = project;
    if (!this.bound) {
      this.bound = true;
      window.zc.on('debug:status', (st) => { this.st = st; if (this.panel && this.panel.isConnected && Z.Chat && Z.Chat.showHw && Z.Chat.sideTab === 'debug') this.paint(); });
    }
    panel.dataset.dbg = '1';
    this.st = await Z.call('debug:status').catch(() => ({ debug: null, rtt: null }));
    this.paint();
  },

  async act(fn, label) {
    if (this.busy) return;
    this.busy = true;
    this.paint(label);
    try { await fn(); } catch (e) { Z.toast(e.message, 'bad', 6000); }
    this.busy = false;
    this.st = await Z.call('debug:status').catch(() => this.st);
    this.paint();
  },

  paint(working) {
    const panel = this.panel;
    if (!panel || !panel.isConnected) return;
    const p = this.project;
    const d = this.st && this.st.debug;
    const rtt = this.st && this.st.rtt;
    const supported = p && /^(STM32F[0-4]|STM32G0|GD32F[134])/i.test(p.mcu || '');
    if (!p) { panel.innerHTML = '<div class="hw-sec small muted">在线调试需要在项目里进行：先选择或新建一个 STM32 / GD32 项目。</div>'; return; }
    const stateTxt = !d ? '未开始' : { starting: '正在连接…', halted: '已暂停', running: '运行中', ended: '已结束' }[d.state] || d.state;
    const where = d && d.stop && d.stop.func ? `${Z.esc(d.stop.func)}()${d.stop.file ? ` · ${Z.esc(d.stop.file)}:${d.stop.line || '?'}` : ''}` : '';
    const reason = d && d.stop ? ({ 'breakpoint-hit': `停在断点 ${d.stop.bkptno}`, 'end-stepping-range': '单步结束', 'function-finished': '函数已返回', 'signal-received': '已暂停', 'location-reached': '到达目标位置' }[d.stop.reason] || '') : '';
    const probe = (p.debugProbe === 'jlink' ? 'J-Link' : p.debugProbe === 'cmsis-dap' ? 'DAP-Link' : 'ST-Link');
    const btn = (k, icon, label, title, dis) => `<button class="btn sm" data-dc="${k}" title="${Z.esc(title || label)}" ${dis || this.busy ? 'disabled' : ''}>${Z.icon(icon)}${label}</button>`;
    const halted = d && d.state === 'halted', running = d && d.state === 'running';
    let html = `<div class="hw-sec dbg">
      <h4>${Z.icon('cpu')}在线调试 <span class="tag ${d ? (halted ? 'warn' : running ? 'ok' : '') : ''}">${stateTxt}</span>${working ? ` <span class="small muted">${Z.esc(working)}…</span>` : ''}</h4>
      ${!supported ? `<div class="small muted">在线调试支持 STM32F0 / F1 / F4 / G0 和 GD32（用 GCC 编译的工程）。当前芯片：${Z.esc(p.mcu || '未填写')}</div>` : ''}
      ${supported && !d ? `<div class="small muted" style="margin-bottom:8px">调试器：${probe}（在项目设置里修改）。调试前请先编译并下载程序（GCC，建议优化等级 Og）。也可以直接让 AI "帮我调试一下"。</div>
        <div class="row" style="gap:6px;flex-wrap:wrap">${btn('start-reset', 'play', '开始调试', '复位芯片并暂停在程序开头')}${btn('start-attach', 'pause', '附加并暂停', '不复位，暂停在程序当前位置（看程序卡在哪 / 是否崩溃）')}</div>` : ''}
      ${d ? `<div class="small" style="margin:4px 0 8px">${where ? `${Z.icon('right')}${where}` : ''}${reason ? ` <span class="muted">（${reason}）</span>` : ''}${d.project ? `<div class="muted">项目：${Z.esc(d.project)} · ${Z.esc(d.elf || '')}</div>` : ''}</div>
        <div class="row dbg-ctl" style="gap:4px;flex-wrap:wrap">
          ${btn('continue', 'play', '继续', '继续运行（F5）', !halted)}${btn('halt', 'pause', '暂停', '暂停', !running)}
          ${btn('next', 'right', '跳过', '单步，跳过函数（F10）', !halted)}${btn('step', 'download', '进入', '单步，进入函数（F11）', !halted)}${btn('finish', 'upload', '跳出', '运行到当前函数返回', !halted)}
          ${btn('reset', 'refresh', '复位', '复位芯片并暂停')}${btn('fault', 'alert', '崩溃分析', '暂停并检查是否进入 HardFault，定位到出错的源码行')}
          ${btn('stop', 'stop', '结束调试', '结束调试，程序继续运行')}
        </div>
        ${d.code ? `<pre class="dbg-code">${Z.esc(d.code.text)}</pre>` : ''}
        <div class="row" style="gap:6px;margin-top:8px"><input class="input sm grow" data-bploc placeholder="添加断点：main.c:42 或函数名" ${halted ? '' : 'disabled'}><button class="btn sm" data-bpadd ${halted ? '' : 'disabled'}>${Z.icon('plus')}断点</button></div>
        ${d.breakpoints && d.breakpoints.length ? `<div class="dbg-bps">${d.breakpoints.map((b) => `<div class="row small" style="gap:6px"><span class="tag">${Z.esc(b.id)}</span><span class="grow ellipsis">${Z.esc(b.func || '')}${b.file ? ` · ${Z.esc(b.file)}:${b.line}` : ''}${b.cond ? ` <span class="muted">条件：${Z.esc(b.cond)}</span>` : ''}${b.hits ? ` <span class="muted">命中 ${b.hits} 次</span>` : ''}</span><button class="btn ghost sm icon" data-bpdel="${Z.esc(b.id)}" title="删除" ${halted ? '' : 'disabled'}>${Z.icon('x')}</button></div>`).join('')}</div>` : ''}
        <div class="row" style="gap:4px;margin-top:8px">${btn('bt', 'list', '调用栈', '', !halted)}${btn('locals', 'box', '局部变量', '', !halted)}</div>` : ''}
      ${this.extra ? this.extraHtml() : ''}
    </div>
    <div class="hw-sec">
      <h4>${Z.icon('serial')}RTT 日志 <span class="tag ${rtt ? 'ok' : ''}">${rtt ? '读取中' : '未开始'}</span></h4>
      <div class="small muted" style="margin-bottom:6px">通过调试器读取程序的打印（不用 USB 转串口），显示在串口助手里，AI 也能读取。程序里需要 RTT 代码：驱动库里的"RTT 调试日志"（zc_rtt_printf）。</div>
      ${supported ? (rtt ? `<button class="btn sm" data-rtt="stop">${Z.icon('stop')}停止 RTT</button> <button class="btn sm ghost" data-rtt="open">${Z.icon('serial')}打开串口助手</button>` : `<button class="btn sm" data-rtt="start" ${this.busy || (d && d.state === 'halted') ? 'disabled' : ''} title="${d && d.state === 'halted' ? '程序暂停时读不到 RTT，先点继续' : ''}">${Z.icon('play')}开始读取 RTT</button>`) : ''}
    </div>`;
    panel.innerHTML = html;
    const pid = p.id;
    Z.$$('[data-dc]', panel).forEach((b) => {
      b.onclick = () => {
        const k = b.dataset.dc;
        if (k === 'start-reset' || k === 'start-attach') return this.act(async () => { this.extra = null; const r = await Z.call('debug:start', pid, { mode: k === 'start-reset' ? 'reset' : 'attach' }); if (r && r.note) Z.toast(r.note, 'warn', 8000); }, '正在连接调试器');
        if (k === 'stop') return this.act(() => Z.call('debug:stop').then(() => { this.extra = null; }), '正在结束');
        if (k === 'fault') return this.act(async () => { this.extra = { kind: 'fault', data: await Z.call('debug:inspect', 'fault') }; }, '正在分析');
        if (k === 'bt') return this.act(async () => { this.extra = { kind: 'backtrace', data: await Z.call('debug:inspect', 'backtrace') }; }, '读取调用栈');
        if (k === 'locals') return this.act(async () => { this.extra = { kind: 'locals', data: await Z.call('debug:inspect', 'locals') }; }, '读取变量');
        return this.act(async () => { this.extra = null; const r = await Z.call('debug:control', k, { wait_ms: k === 'continue' ? 1500 : 5000 }); if (r && r.note) Z.toast(r.note, 'ok', 4000); }, '执行中');
      };
    });
    const add = Z.$('[data-bpadd]', panel);
    if (add) add.onclick = () => { const v = Z.$('[data-bploc]', panel).value.trim(); if (!v) return; this.act(() => Z.call('debug:break', 'add', v), '添加断点'); };
    Z.$$('[data-bpdel]', panel).forEach((b) => { b.onclick = () => this.act(() => Z.call('debug:break', 'del', b.dataset.bpdel), '删除断点'); });
    Z.$$('[data-rtt]', panel).forEach((b) => {
      b.onclick = () => {
        const k = b.dataset.rtt;
        if (k === 'open') return Z.App.go('serial');
        if (k === 'stop') return this.act(() => Z.call('rtt:stop'), '停止 RTT');
        return this.act(async () => { await Z.call('rtt:start', pid); Z.toast('RTT 已连接，输出显示在串口助手里', 'ok', 4000); }, '正在连接 RTT（等待程序初始化 RTT）');
      };
    });
  },

  extraHtml() {
    const { kind, data } = this.extra;
    if (kind === 'fault') {
      const f = data || {};
      return `<div class="dbg-extra"><b>${Z.icon(f.in_fault ? 'alert' : 'checkc')}崩溃分析</b><div class="small" style="margin:4px 0">${Z.esc(f.summary || '')}</div>
        ${f.registers ? `<div class="small mono muted">${Object.entries(f.registers).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('  ')}</div>` : ''}
        ${f.code ? `<pre class="dbg-code">${Z.esc(f.code.text)}</pre>` : ''}</div>`;
    }
    if (kind === 'backtrace') return `<div class="dbg-extra"><b>调用栈</b>${(data || []).map((f) => `<div class="small mono">#${f.level} ${Z.esc(f.func)}${f.file ? ` · ${Z.esc(f.file)}:${f.line}` : ''}</div>`).join('')}</div>`;
    if (kind === 'locals') return `<div class="dbg-extra"><b>局部变量</b>${(data || []).length ? data.map((v) => `<div class="small mono">${v.arg ? '<span class="muted">参数</span> ' : ''}${Z.esc(v.type)} ${Z.esc(v.name)} = ${Z.esc(String(v.value))}</div>`).join('') : '<div class="small muted">没有局部变量</div>'}</div>`;
    return '';
  },
};
