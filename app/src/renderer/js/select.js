/* ================= 芯片选型（总指令 7.6） ================= */
'use strict';
Z.Select = {
  q: { arch: '', need: [], min: {} },
  picked: [],

  async open() {
    if (!this.data) this.data = await Z.call('select:data');
    if (!this.names) { const ch = await Z.call('kb:chips').catch(() => []); this.names = Object.fromEntries(ch.map((c) => [c.id, c.name])); }
    const N = ZSelect.NEED;
    const archs = [...new Set(this.data.chips.map((c) => c.arch.replace(/\s*\(.*|单核|双核/g, '').trim()))];
    this.m = Z.modal({
      title: '芯片选型', cls: 'wide select-modal',
      body: `<div class="sel-grid"><div class="sel-f">
          <div class="small muted" style="margin-bottom:4px">需要的功能</div>
          <div class="chips">${Object.entries(N).map(([k, n]) => `<button class="chip ${this.q.need.includes(k) ? 'on' : ''}" data-need="${k}">${n}</button>`).join('')}</div>
          <label class="field">架构<select class="input sm" data-arch><option value="">不限</option>${archs.map((a) => `<option ${this.q.arch === a ? 'selected' : ''}>${Z.esc(a)}</option>`).join('')}</select></label>
          ${[['flash_kb', 'Flash 至少（KB）'], ['ram_kb', 'RAM 至少（KB）'], ['mhz', '主频至少（MHz）'], ['gpio', 'IO 至少'], ['uart', '串口至少'], ['i2c', 'I2C 至少'], ['spi', 'SPI 至少'], ['adc_ch', 'ADC 通道至少']].map(([k, n]) => `<label class="field sm">${n}<input class="input sm" type="number" min="0" data-min="${k}" value="${this.q.min[k] ?? ''}"></label>`).join('')}
          <button class="btn ghost sm" data-reset>清空条件</button>
        </div><div class="sel-r"><div class="row" style="margin-bottom:8px"><b data-count></b><span class="grow"></span><span class="small muted">勾选 2–3 款对比</span><button class="btn sm" data-cmp disabled>对比</button><button class="btn sm" data-ai>${Z.icon('sparkles')}问 AI 推荐</button></div>
          <div class="sel-list" data-list></div>
          <div class="small muted" style="margin-top:8px">${Z.esc(this.data.note)}</div></div></div>`,
      foot: null,
    });
    const el = this.m.el;
    Z.$$('[data-need]', el).forEach((b) => { b.onclick = () => { const k = b.dataset.need; this.q.need = this.q.need.includes(k) ? this.q.need.filter((x) => x !== k) : [...this.q.need, k]; b.classList.toggle('on'); this.list(); }; });
    Z.$('[data-arch]', el).onchange = (e) => { this.q.arch = e.target.value; this.list(); };
    Z.$$('[data-min]', el).forEach((i) => { i.oninput = Z.debounce(() => { this.q.min[i.dataset.min] = i.value; this.list(); }, 150); });
    Z.$('[data-reset]', el).onclick = () => { this.q = { arch: '', need: [], min: {} }; this.picked = []; this.m.close(); this.open(); };
    Z.$('[data-cmp]', el).onclick = () => this.compare();
    Z.$('[data-ai]', el).onclick = () => this.askAI();
    this.list();
  },

  list() {
    const el = this.m.el;
    const rows = ZSelect.filter(this.data.chips, this.q);
    const name = (id) => (Z.Palette.chipCache || []).find((c) => c.id === id);
    Z.$('[data-count]', el).textContent = `符合条件 ${rows.length} 款`;
    Z.$('[data-list]', el).innerHTML = rows.length ? `<table class="tbl small"><tr><th></th><th>芯片</th><th>架构</th><th>主频</th><th>Flash</th><th>RAM</th><th>IO</th><th>串口/I2C/SPI</th><th>ADC</th><th>特色</th></tr>${rows.map((c) => `<tr><td><input type="checkbox" data-pick="${c.id}" ${this.picked.includes(c.id) ? 'checked' : ''}></td><td><b>${Z.esc(this.label(c.id))}</b><div class="muted">${Z.esc(c.pkg)}</div></td><td>${Z.esc(c.arch)}</td><td>${c.mhz} MHz</td><td>${this.kb(c.flash_kb)}</td><td>${this.kb(c.ram_kb)}</td><td>${c.gpio}</td><td>${c.uart}/${c.i2c}/${c.spi}</td><td>${c.adc_ch ? `${c.adc_ch}×${c.adc_bits}位` : '无'}</td><td>${Object.keys(ZSelect.NEED).filter((k) => ZSelect.has(c, k)).map((k) => `<span class="tag">${ZSelect.NEED[k]}</span>`).join('')}</td></tr>`).join('')}</table>`
      : '<div class="empty small">没有符合全部条件的芯片，试着放宽一两个条件。</div>';
    void name;
    Z.$$('[data-pick]', el).forEach((c) => { c.onchange = () => { this.picked = c.checked ? [...this.picked, c.dataset.pick].slice(-3) : this.picked.filter((x) => x !== c.dataset.pick); this.list(); }; });
    Z.$('[data-cmp]', el).disabled = this.picked.length < 2;
  },

  label(id) {
    if (!this.names) this.names = {};
    return this.names[id] || id.toUpperCase();
  },

  kb(v) {
    return v >= 1024 ? (v / 1024) + ' MB' : v < 1 ? v * 1024 + ' B' : v + ' KB';
  },

  compare() {
    const cs = this.picked.map((id) => this.data.chips.find((c) => c.id === id));
    const rows = [['架构', 'arch'], ['主频', (c) => c.mhz + ' MHz'], ['Flash', (c) => this.kb(c.flash_kb)], ['RAM', (c) => this.kb(c.ram_kb)], ['封装', 'pkg'], ['IO', 'gpio'], ['串口', 'uart'], ['I2C', 'i2c'], ['SPI', 'spi'], ['CAN', 'can'], ['USB', 'usb'], ['ADC', (c) => c.adc_ch ? `${c.adc_ch} 通道 ${c.adc_bits} 位` : '无'], ['DAC', 'dac'], ['定时器', 'timers'], ['硬件浮点', (c) => c.fpu ? '有' : '无'], ['Wi-Fi', (c) => c.wifi ? '有' : '无'], ['蓝牙', (c) => c.ble ? '有' : '无'], ['5V 容忍 IO', (c) => c.v5 ? '有' : '无'], ['供电', 'vcc'], ['备注', 'note']];
    Z.modal({ title: '参数对比', cls: 'wide', foot: null, body: `<table class="tbl cmp"><tr><th></th>${cs.map((c) => `<th>${Z.esc(this.label(c.id))}</th>`).join('')}</tr>${rows.map(([n, k]) => `<tr><td class="muted">${n}</td>${cs.map((c) => `<td>${Z.esc(String(typeof k === 'function' ? k(c) : c[k]))}</td>`).join('')}</tr>`).join('')}</table><div class="small muted" style="margin-top:8px">${Z.esc(this.data.note)}</div>` });
  },

  async askAI() {
    const N = ZSelect.NEED;
    const cond = [...this.q.need.map((k) => '需要' + N[k]), ...Object.entries(this.q.min).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${{ flash_kb: 'Flash', ram_kb: 'RAM', mhz: '主频', gpio: 'IO', uart: '串口', i2c: 'I2C', spi: 'SPI', adc_ch: 'ADC 通道' }[k]} ≥ ${v}`), this.q.arch ? '架构 ' + this.q.arch : ''].filter(Boolean);
    this.m.close();
    Z.App.go('chat');
    await Z.Chat.newChat();
    const ta = Z.$('[data-input]', Z.Chat.el);
    ta.value = `帮我选单片机。${cond.length ? '条件：' + cond.join('，') + '。' : ''}${this.picked.length ? '我在考虑：' + this.picked.map((id) => this.label(id)).join('、') + '。' : ''}\n我的项目是：`;
    Z.Chat.setInput(ta, ta.value);
    ta.focus();
  },
};
