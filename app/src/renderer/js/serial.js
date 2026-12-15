/* ================= 串口助手 ================= */
'use strict';

Z.Serial = {
  el: null,
  status: { open: false },
  view: 'text',          // text | plot
  lines: [],             // 显示用：{t, dir:'rx'|'tx'|'sys', bytes:[]}
  partial: [],
  rxBytes: 0,
  txBytes: 0,
  autoScroll: true,
  paused: false,
  timer: null,
  plot: { data: [], max: 600, paused: false },
  COLORS: ['#2f6bff', '#e5484d', '#16a34a', '#f5a524', '#7c3aed', '#0ea5e9', '#db2777', '#64748b'],
  BAUDS: [1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 74880, 115200, 230400, 256000, 460800, 921600, 1000000, 1500000, 2000000],

  mount(container) {
    const s = Z.App.settings.serial;
    this.el = Z.html(`<div class="page"><div class="serial-page">
      <div class="serial-toolbar">
        <select class="input sm" data-port style="min-width:240px"></select>
        <button class="btn sm icon" data-refresh title="刷新串口列表">${Z.icon('refresh')}</button>
        <select class="input sm" data-baud>${this.BAUDS.map((b) => `<option>${b}</option>`).join('')}<option value="custom">自定义…</option></select>
        <button class="btn sm" data-more>${Z.icon('settings')}更多参数</button>
        <button class="btn sm primary" data-open style="min-width:92px"></button>
        <span class="grow"></span>
        <div class="seg" data-view><button data-v="text" class="on">${Z.icon('list')}数据</button><button data-v="plot">${Z.icon('wave')}波形</button></div>
      </div>
      <div data-anom></div>
      <div class="serial-main">
        <div class="serial-center">
          <div class="rx-head">
            <label class="check"><input type="checkbox" data-o="hexView">HEX 显示</label>
            <label class="check"><input type="checkbox" data-o="timestamp">时间戳</label>
            <label class="check"><input type="checkbox" data-o="showTx" checked>显示发送</label>
            <label class="check"><input type="checkbox" data-auto checked>自动滚动</label>
            <span class="grow"></span>
            <button class="btn sm" data-pause>${Z.icon('stop')}暂停显示</button>
            <button class="btn sm" data-clear>${Z.icon('eraser')}清空</button>
            <button class="btn sm" data-save>${Z.icon('save')}保存日志</button>
            <button class="btn sm primary" data-ai>${Z.icon('sparkles')}发给 AI 分析</button>
          </div>
          <div class="rx" data-rx></div>
          <div class="plot-wrap hidden" data-plot><canvas></canvas><div class="plot-legend" data-legend></div></div>
          <div class="tx-area">
            <textarea class="input" data-tx placeholder="输入要发送的内容，Ctrl+Enter 发送"></textarea>
            <div class="tx-opts">
              <label class="check"><input type="checkbox" data-o="hexSend">HEX 发送</label>
              <select class="input sm" data-le style="width:120px"><option value="">不加换行</option><option value="\\r\\n">加 \\r\\n</option><option value="\\n">加 \\n</option></select>
              <div class="row"><label class="check"><input type="checkbox" data-loop>定时</label><input class="input sm" data-ms value="1000" style="width:64px"><span class="small muted">ms</span></div>
            </div>
            <button class="btn primary" data-send style="height:64px;width:84px">${Z.icon('send')}发送</button>
          </div>
        </div>
        <aside class="quick">
          <h4>快捷指令<span class="grow"></span><button class="btn ghost sm icon" data-qadd title="添加">${Z.icon('plus')}</button></h4>
          <div class="quick-list" data-qlist></div>
          <div class="small muted" style="padding:10px 14px">提示：单片机按 <span class="mono i18n">数值1,数值2\\n</span> 的格式打印，切到「波形」即可看到实时曲线。</div>
        </aside>
      </div>
      <div class="statusbar"><span data-st><span class="dot"></span>未连接</span><span data-cnt>RX 0 · TX 0</span><span class="grow"></span><span data-devhint></span></div>
    </div></div>`);
    container.appendChild(this.el);
    const q = (x) => Z.$(x, this.el);

    q('[data-baud]').value = String(s.baud);
    if (!this.BAUDS.includes(Number(s.baud))) {
      q('[data-baud]').insertAdjacentHTML('afterbegin', `<option>${s.baud}</option>`);
      q('[data-baud]').value = String(s.baud);
    }
    q('[data-baud]').onchange = async (e) => {
      if (e.target.value === 'custom') {
        const v = await Z.prompt('自定义波特率', '', '例如 250000');
        if (v && /^\d+$/.test(v)) { e.target.insertAdjacentHTML('afterbegin', `<option>${v}</option>`); e.target.value = v; } else e.target.value = String(Z.App.settings.serial.baud);
      }
      Z.App.saveSettings({ serial: { baud: Number(e.target.value) } });
    };
    Z.$$('[data-o]', this.el).forEach((c) => {
      const k = c.dataset.o;
      if (s[k] !== undefined) c.checked = !!s[k];
      c.onchange = () => { Z.App.saveSettings({ serial: { [k]: c.checked } }); if (k !== 'hexSend') this.redraw(); };
    });
    q('[data-le]').value = s.lineEnding || '';
    q('[data-le]').onchange = (e) => Z.App.saveSettings({ serial: { lineEnding: e.target.value } });
    q('[data-auto]').onchange = (e) => { this.autoScroll = e.target.checked; };
    q('[data-refresh]').onclick = () => this.refreshPorts(true);
    q('[data-open]').onclick = () => this.toggle();
    q('[data-more]').onclick = () => this.moreOptions();
    q('[data-clear]').onclick = () => { this.lines = []; this.plot.data = []; this.rxBytes = 0; this.txBytes = 0; Z.call('serial:clear'); this.redraw(); this.updateStatus(); };
    q('[data-pause]').onclick = (e) => { this.paused = !this.paused; e.currentTarget.innerHTML = this.paused ? Z.icon('play') + '继续显示' : Z.icon('stop') + '暂停显示'; if (!this.paused) this.redraw(); };
    q('[data-save]').onclick = () => this.saveLog();
    q('[data-ai]').onclick = () => this.sendToAi();
    q('[data-send]').onclick = () => this.sendTx();
    q('[data-tx]').onkeydown = (e) => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); this.sendTx(); } };
    q('[data-loop]').onchange = (e) => this.setLoop(e.target.checked);
    Z.$$('[data-view] button', this.el).forEach((b) => { b.onclick = () => this.setView(b.dataset.v); });
    q('[data-qadd]').onclick = () => this.editQuick();
    q('[data-port]').onchange = () => this.showPortHint();
    this.renderQuick();
    this.refreshPorts();
    Z.call('serial:status').then((st) => { this.status = st; this.updateStatus(); });
    this.redraw();
    new ResizeObserver(() => this.view === 'plot' && this.drawPlot()).observe(q('[data-plot]'));
  },

  async refreshPorts(manual) {
    const sel = Z.$('[data-port]', this.el);
    const prev = sel.value || Z.App.settings.serial.lastPort;
    const ports = await Z.call('serial:list').catch(() => []);
    this.ports = ports;
    sel.innerHTML = ports.length
      ? ports.map((p) => `<option value="${Z.esc(p.path)}">${Z.esc(p.path)}${p.chip ? ' · ' + Z.esc(p.chip) : p.friendly ? ' · ' + Z.esc(p.friendly.replace(/\s*\(COM\d+\)/, '')) : ''}</option>`).join('')
      : '<option value="">未检测到串口</option>';
    if (ports.find((p) => p.path === prev)) sel.value = prev;
    this.showPortHint();
    if (manual) Z.toast(ports.length ? `检测到 ${ports.length} 个串口` : '没有检测到串口，请检查数据线和驱动', ports.length ? 'ok' : 'warn');
  },

  showPortHint() {
    const p = (this.ports || []).find((x) => x.path === Z.$('[data-port]', this.el).value);
    Z.$('[data-devhint]', this.el).textContent = p && p.hint ? '设备识别：' + p.hint : '';
  },

  moreOptions() {
    const s = Z.App.settings.serial;
    const m = Z.modal({
      title: '串口参数', cls: 'narrow',
      body: `<div class="form-grid">
        <label class="field">数据位<select class="input" data-k="dataBits">${[8, 7, 6, 5].map((x) => `<option ${s.dataBits == x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
        <label class="field">停止位<select class="input" data-k="stopBits">${[1, 1.5, 2].map((x) => `<option ${s.stopBits == x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
        <label class="field">校验位<select class="input" data-k="parity">${[['none', '无'], ['even', '偶校验'], ['odd', '奇校验']].map(([v, n]) => `<option value="${v}" ${s.parity === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="field">流控<select class="input" data-k="rtscts"><option value="">无</option><option value="1" ${s.rtscts ? 'selected' : ''}>RTS/CTS</option></select></label>
        <label class="check full"><input type="checkbox" data-k="dtr" ${s.dtr ? 'checked' : ''}>打开时拉高 DTR</label>
        <label class="check full"><input type="checkbox" data-k="rts" ${s.rts ? 'checked' : ''}>打开时拉高 RTS</label>
        <div class="full small muted">Arduino、ESP32 等开发板会因 DTR/RTS 变化而复位，一般保持不勾选。修改后重新打开串口生效。</div></div>`,
      foot: '<button class="btn primary" data-ok>保存</button>',
    });
    Z.$('[data-ok]', m.el).onclick = () => {
      const patch = {};
      Z.$$('[data-k]', m.el).forEach((i) => {
        const k = i.dataset.k;
        patch[k] = i.type === 'checkbox' ? i.checked : k === 'rtscts' ? !!i.value : k === 'parity' ? i.value : Number(i.value);
      });
      Z.App.saveSettings({ serial: patch });
      m.close();
      Z.toast('已保存，重新打开串口后生效');
    };
  },

  async toggle() {
    const btn = Z.$('[data-open]', this.el);
    btn.disabled = true;
    try {
      if (this.status.open) {
        this.setLoop(false);
        Z.$('[data-loop]', this.el).checked = false;
        await Z.call('serial:close');
      } else {
        const path = Z.$('[data-port]', this.el).value;
        if (!path) { Z.toast('请先选择串口', 'warn'); return; }
        const s = Z.App.settings.serial;
        const baud = Number(Z.$('[data-baud]', this.el).value);
        await Z.call('serial:open', { path, baud, dataBits: s.dataBits, stopBits: s.stopBits, parity: s.parity, rtscts: s.rtscts, dtr: s.dtr, rts: s.rts });
        Z.App.saveSettings({ serial: { lastPort: path, baud } });
        this.sys(`已打开 ${path} @ ${baud}`);
      }
    } catch (e) {
      Z.toast(/Access denied|拒绝访问|busy/i.test(e.message) ? '串口被占用：请关闭其它串口助手或 Keil 的串口窗口后再试' : e.message, 'bad', 4000);
    } finally {
      btn.disabled = false;
    }
  },

  /** 串口异常监测提示（总指令 6.9）：规则判断，给出可能原因，不下结论 */
  onAnomaly(a) {
    const box = this.el && Z.$('[data-anom]', this.el);
    if (!box) return;
    const lv = a.level === 'error' ? 'error' : 'warning';
    const el = Z.html(`<div class="serial-anom ${lv}">${Z.icon(a.level === 'info' ? 'info' : 'alert')}<div class="grow"><b>${Z.esc(a.title)}</b><div class="small muted">${Z.esc(a.detail)}</div></div>
      <button class="btn sm" data-ai2>${Z.icon('sparkles')}让 AI 分析</button><button class="btn sm ghost" data-diag>去诊断</button><button class="btn ghost sm icon" data-x title="关闭">${Z.icon('x')}</button></div>`);
    Z.$('[data-x]', el).onclick = () => el.remove();
    Z.$('[data-diag]', el).onclick = () => Z.App.go('diag');
    Z.$('[data-ai2]', el).onclick = () => { const b = Z.$('[data-ai]', this.el); if (b) b.click(); };
    box.innerHTML = '';
    box.appendChild(el);
  },

  onStatus(st) {
    const wasOpen = this.status.open;
    this.status = st;
    if (wasOpen && !st.open) this.sys('串口已关闭');
    this.updateStatus();
  },

  updateStatus() {
    if (!this.el) return;
    const st = this.status;
    Z.$('[data-open]', this.el).innerHTML = st.open ? `${Z.icon('x')}关闭串口` : `${Z.icon('play')}打开串口`;
    Z.$('[data-open]', this.el).classList.toggle('primary', !st.open);
    Z.$('[data-st]', this.el).innerHTML = `<span class="dot ${st.open ? 'on' : ''}"></span>${st.open ? (st.info.kind === 'rtt' ? `${Z.esc(st.info.label || 'RTT（调试器）')}` : `${Z.esc(st.info.path)} · ${st.info.baud} · ${st.info.dataBits}${(st.info.parity || 'n')[0].toUpperCase()}${st.info.stopBits}`) : '未连接'}`;
    Z.$('[data-cnt]', this.el).textContent = `RX ${this.rxBytes} · TX ${this.txBytes}`;
    Z.$('[data-port]', this.el).disabled = !!st.open;
    Z.$('[data-baud]', this.el).disabled = !!st.open;
  },

  /* ---------------- 数据接收与显示 ---------------- */
  onData(d, dir) {
    const bytes = d.data;
    if (dir === 'rx') this.rxBytes += bytes.length; else this.txBytes += bytes.length;
    if (dir === 'rx') {
      // 按行切分（文本模式）+ 波形数据解析
      const all = this.partial.concat(bytes);
      let start = 0;
      for (let i = 0; i < all.length; i++) {
        if (all[i] === 10) {
          const line = all.slice(start, i + 1);
          this.pushLine({ t: d.t, dir, bytes: line });
          this.parsePlot(line);
          start = i + 1;
        }
      }
      this.partial = all.slice(start);
      if (this.partial.length > 2048) { this.pushLine({ t: d.t, dir, bytes: this.partial }); this.partial = []; }
      clearTimeout(this.flushT);
      this.flushT = setTimeout(() => { if (this.partial.length) { this.pushLine({ t: Date.now(), dir: 'rx', bytes: this.partial }); this.partial = []; this.scheduleDraw(); } }, 120);
    } else {
      this.pushLine({ t: d.t, dir, bytes });
    }
    this.scheduleDraw();
  },

  pushLine(l) {
    this.lines.push(l);
    if (this.lines.length > 5000) this.lines.splice(0, this.lines.length - 5000);
  },

  sys(text) {
    this.lines.push({ t: Date.now(), dir: 'sys', text });
    this.scheduleDraw();
  },

  scheduleDraw() {
    if (this.drawPending || !this.el) return;
    this.drawPending = true;
    requestAnimationFrame(() => {
      this.drawPending = false;
      Z.$('[data-cnt]', this.el).textContent = `RX ${this.rxBytes} · TX ${this.txBytes}`;
      if (this.paused) return;
      if (this.view === 'text') this.redraw(); else this.drawPlot();
    });
  },

  decode(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes)); } catch { /* 不是合法 UTF-8 时按 GBK 解码（很多 51 例程用 GBK） */ }
    try { return new TextDecoder('gbk').decode(new Uint8Array(bytes)); } catch { return String.fromCharCode(...bytes); }
  },

  fmtLine(l) {
    const s = Z.App.settings.serial;
    const d = new Date(l.t);
    const ts = s.timestamp ? `<span class="ts">[${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, '0')}] </span>` : '';
    if (l.dir === 'sys') return `<div class="sys">${ts}— ${Z.esc(l.text)} —</div>`;
    if (l.dir === 'tx' && !s.showTx) return '';
    const body = s.hexView ? l.bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ') : Z.esc(this.decode(l.bytes).replace(/\r?\n$/, ''));
    return `<div class="${l.dir === 'tx' ? 'txl' : ''}">${ts}${l.dir === 'tx' ? '→ ' : ''}${body}</div>`;
  },

  redraw() {
    if (!this.el) return;
    const rx = Z.$('[data-rx]', this.el);
    const show = this.lines.slice(-1500);
    rx.innerHTML = show.length ? show.map((l) => this.fmtLine(l)).join('') : '<div class="sys">打开串口后，接收到的数据会显示在这里</div>';
    if (this.autoScroll) rx.scrollTop = rx.scrollHeight;
  },

  /* ---------------- 发送 ---------------- */
  async sendTx(text) {
    if (!this.status.open) { Z.toast('请先打开串口', 'warn'); return false; }
    const s = Z.App.settings.serial;
    const raw = text != null ? text : Z.$('[data-tx]', this.el).value;
    if (!raw) return false;
    try {
      await Z.call('serial:write', s.hexSend ? raw : raw + (s.lineEnding || '').replace(/\\r/g, '\r').replace(/\\n/g, '\n'), !!s.hexSend);
      return true;
    } catch (e) {
      Z.toast(e.message, 'bad');
      this.setLoop(false);
      Z.$('[data-loop]', this.el).checked = false;
      return false;
    }
  },

  setLoop(on) {
    clearInterval(this.timer);
    this.timer = null;
    if (on) {
      const ms = Math.max(10, Number(Z.$('[data-ms]', this.el).value) || 1000);
      this.timer = setInterval(() => this.sendTx(), ms);
    }
  },

  /* ---------------- 快捷指令 ---------------- */
  renderQuick() {
    const list = Z.$('[data-qlist]', this.el);
    const q = Z.App.settings.serial.quick && Z.App.settings.serial.quick.length ? Z.App.settings.serial.quick : [
      { name: 'AT 测试', data: 'AT', hex: false, le: '\\r\\n' },
      { name: '查询版本', data: 'AT+GMR', hex: false, le: '\\r\\n' },
      { name: 'Modbus 读寄存器', data: '01 03 00 00 00 0A C5 CD', hex: true, le: '' },
    ];
    list.innerHTML = '';
    q.forEach((it, i) => {
      const row = Z.html(`<div class="quick-item"><button class="btn sm" title="${Z.esc(it.data)}">${Z.icon(it.hex ? 'list' : 'send')}<span class="ellipsis">${Z.esc(it.name)}</span></button><button class="btn ghost sm icon" data-e>${Z.icon('more')}</button></div>`);
      Z.$('button', row).onclick = async () => {
        if (!this.status.open) return Z.toast('请先打开串口', 'warn');
        await Z.call('serial:write', it.hex ? it.data : it.data + String(it.le || '').replace(/\\r/g, '\r').replace(/\\n/g, '\n'), !!it.hex).catch((e) => Z.toast(e.message, 'bad'));
      };
      Z.$('[data-e]', row).onclick = (e) => Z.menu(e.currentTarget, [
        { label: '编辑', icon: 'edit', run: () => this.editQuick(i, q) },
        { label: '删除', icon: 'trash', danger: true, run: () => { q.splice(i, 1); Z.App.saveSettings({ serial: { quick: q } }); this.renderQuick(); } },
      ]);
      list.appendChild(row);
    });
  },

  editQuick(idx, list) {
    const q = list || (Z.App.settings.serial.quick && Z.App.settings.serial.quick.length ? Z.App.settings.serial.quick : []);
    const it = idx != null ? q[idx] : { name: '', data: '', hex: false, le: '\\r\\n' };
    const m = Z.modal({
      title: idx != null ? '编辑快捷指令' : '添加快捷指令', cls: 'narrow',
      body: `<div class="col">
        <label class="field">名称<input class="input" data-n value="${Z.esc(it.name)}" placeholder="例如：开灯"></label>
        <label class="field">内容<input class="input mono" data-d value="${Z.esc(it.data)}" placeholder="例如：LED=1 或 HEX：A5 01 02"></label>
        <div class="row"><label class="check"><input type="checkbox" data-h ${it.hex ? 'checked' : ''}>HEX 格式</label><span class="grow"></span>
        <select class="input sm" data-l style="width:120px"><option value="">不加换行</option><option value="\\r\\n">加 \\r\\n</option><option value="\\n">加 \\n</option></select></div></div>`,
      foot: '<button class="btn primary" data-ok>保存</button>',
    });
    Z.$('[data-l]', m.el).value = it.le || '';
    Z.$('[data-ok]', m.el).onclick = () => {
      const n = { name: Z.$('[data-n]', m.el).value.trim(), data: Z.$('[data-d]', m.el).value, hex: Z.$('[data-h]', m.el).checked, le: Z.$('[data-l]', m.el).value };
      if (!n.name || !n.data) return Z.toast('请填写名称和内容', 'warn');
      if (idx != null) q[idx] = n; else q.push(n);
      Z.App.saveSettings({ serial: { quick: q } });
      this.renderQuick();
      m.close();
    };
  },

  /* ---------------- 日志保存 / 交给 AI ---------------- */
  plainLog() {
    return this.lines.map((l) => {
      const d = new Date(l.t);
      const ts = `[${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, '0')}] `;
      if (l.dir === 'sys') return ts + '— ' + l.text + ' —';
      return ts + (l.dir === 'tx' ? '→ ' : '') + (Z.App.settings.serial.hexView ? l.bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ') : this.decode(l.bytes).replace(/\r?\n$/, ''));
    }).join('\n');
  },

  async saveLog() {
    const name = `串口日志_${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.txt`;
    const f = await Z.call('dialog:saveText', { name, content: this.plainLog() });
    if (f) Z.toast('已保存到 ' + f);
  },

  sendToAi() {
    const log = this.plainLog().split('\n').slice(-150).join('\n');
    if (!log.trim()) return Z.toast('还没有收到任何数据', 'warn');
    const st = this.status.open ? (this.status.info.kind === 'rtt' ? '（RTT，经调试器）' : `（${this.status.info.path} @ ${this.status.info.baud}）`) : '';
    Z.Chat.sendFrom(`这是我的单片机串口输出${st}，请帮我分析是否正常，有问题的话指出原因和修改方法：\n\n\`\`\`\n${log}\n\`\`\``);
  },

  /* ---------------- 波形 ---------------- */
  setView(v) {
    this.view = v;
    Z.$$('[data-view] button', this.el).forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    Z.$('[data-rx]', this.el).classList.toggle('hidden', v !== 'text');
    Z.$('[data-plot]', this.el).classList.toggle('hidden', v !== 'plot');
    if (v === 'plot') this.drawPlot(); else this.redraw();
  },

  parsePlot(bytes) {
    const text = this.decode(bytes);
    const nums = text.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g);
    if (!nums || nums.length > 8) return;
    this.plot.data.push(nums.map(Number));
    if (this.plot.data.length > this.plot.max) this.plot.data.shift();
  },

  drawPlot() {
    const wrap = Z.$('[data-plot]', this.el);
    if (!wrap || wrap.classList.contains('hidden')) return;
    const cv = Z.$('canvas', wrap);
    const dpr = window.devicePixelRatio || 1;
    const W = wrap.clientWidth;
    const H = wrap.clientHeight;
    cv.width = W * dpr;
    cv.height = H * dpr;
    const g = cv.getContext('2d');
    g.scale(dpr, dpr);
    const css = getComputedStyle(document.documentElement);
    const lineC = css.getPropertyValue('--line').trim();
    const mutedC = css.getPropertyValue('--muted').trim();
    const data = this.plot.data;
    const legend = Z.$('[data-legend]', wrap);
    if (!data.length) {
      g.fillStyle = mutedC;
      g.font = '13px ' + css.getPropertyValue('--font');
      g.textAlign = 'center';
      g.fillText('等待数值数据……单片机按 "数值1,数值2" 每行打印即可显示曲线', W / 2, H / 2);
      legend.classList.add('hidden');
      return;
    }
    const nch = Math.max(...data.map((r) => r.length));
    let min = Infinity;
    let max = -Infinity;
    for (const r of data) for (const v of r) { if (v < min) min = v; if (v > max) max = v; }
    if (min === max) { min -= 1; max += 1; }
    const pad = (max - min) * 0.08;
    min -= pad; max += pad;
    const L = 56; const R = 14; const T = 14; const B = 24;
    const pw = W - L - R; const ph = H - T - B;
    g.strokeStyle = lineC; g.fillStyle = mutedC; g.lineWidth = 1;
    g.font = '11px ' + css.getPropertyValue('--mono');
    g.textAlign = 'right';
    for (let i = 0; i <= 5; i++) {
      const y = T + ph * i / 5;
      g.beginPath(); g.moveTo(L, y); g.lineTo(W - R, y); g.stroke();
      const v = max - (max - min) * i / 5;
      g.fillText(Math.abs(v) >= 1000 ? v.toFixed(0) : v.toFixed(2), L - 6, y + 4);
    }
    g.textAlign = 'center';
    g.fillText(`最近 ${data.length} 个点`, L + pw / 2, H - 6);
    const n = Math.max(data.length, 2);
    for (let c = 0; c < nch; c++) {
      g.strokeStyle = this.COLORS[c % this.COLORS.length];
      g.lineWidth = 1.8;
      g.beginPath();
      let started = false;
      data.forEach((r, i) => {
        if (r.length <= c) return;
        const x = L + pw * (i + n - data.length) / (n - 1);
        const y = T + ph * (max - r[c]) / (max - min);
        if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y);
      });
      g.stroke();
    }
    legend.classList.remove('hidden');
    const last = data[data.length - 1];
    legend.innerHTML = Array.from({ length: nch }, (_, c) => `<span><i style="background:${this.COLORS[c % this.COLORS.length]}"></i>通道${c + 1}${last[c] !== undefined ? '：' + last[c] : ''}</span>`).join('');
  },
};
