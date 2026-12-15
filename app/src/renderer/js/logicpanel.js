'use strict';
/**
 * 1.15.0 逻辑分析面板（工作面板的"逻辑分析"标签）：
 *  采集（电脑上有 sigrok-cli 时）/ 导入 PulseView、DSView 等保存的文件 → 波形（滚轮缩放、拖动平移）→ 选协议和通道解码 → 解码结果标在波形上，点击结果跳到对应位置。
 * AI 用 la_capture / la_decode / la_compare 做的采集也会出现在这里的文件列表里。
 */
Z.LogicPanel = {
  file: '',
  data: null,
  dec: null,
  view: { t0: 0, t1: 0 },
  cfg: { protocol: 'uart', ch: {}, baud: '', bitrate: '', cpha: '0' },

  async render(panel, project) {
    this.panel = panel;
    this.project = project;
    if (!project) { panel.innerHTML = '<div class="hw-sec small muted">逻辑分析需要在项目里进行：先选择或新建一个项目。</div>'; return; }
    if (this.projectId !== project.id) { this.projectId = project.id; this.file = ''; this.data = null; this.dec = null; this.status = null; }
    this.list = await Z.call('la:list', project.path).catch(() => []);
    if (!this.file && this.list[0]) await this.open(this.list[0].file, true);
    this.paint();
    if (!this.status) Z.call('la:status').then((s) => { this.status = s; if (this.panel.isConnected) this.paintStatus(); }).catch(() => {});
  },

  async open(file, quiet) {
    try {
      this.file = file;
      this.data = await Z.call('la:load', this.project.path, file);
      this.dec = null;
      this.view = { t0: 0, t1: this.data.duration || 1e-3 };
      const names = this.data.channels.map((c) => c.name);
      // 通道默认按协议常见顺序填
      const pick = (re, i) => names.find((n) => re.test(n)) || names[i] || '';
      this.cfg.ch = { rx: pick(/rx|tx|uart/i, 0), scl: pick(/scl/i, 0), sda: pick(/sda/i, 1), sck: pick(/sck|clk/i, 0), mosi: pick(/mosi|sdo|din/i, 1), miso: pick(/miso|sdi|dout/i, 2), cs: pick(/cs|nss|ss/i, 3) };
    } catch (e) { if (!quiet) Z.toast(e.message, 'bad', 6000); this.data = null; }
    if (!quiet) this.paint();
  },

  paintStatus() {
    const el = this.panel && this.panel.querySelector('[data-la-st]');
    if (!el) return;
    const s = this.status;
    if (!s) { el.innerHTML = '<span class="muted">正在查找逻辑分析仪…</span>'; return; }
    if (!s.sigrok) { el.innerHTML = `<span class="muted">${Z.esc(s.message)}</span>`; return; }
    el.innerHTML = s.devices.length ? `${Z.icon('check')}${Z.esc(s.devices.map((d) => `${d.name}（${d.channels.length} 通道）`).join('、'))}` : `<span class="muted">${Z.esc(s.message)}</span>`;
    const cap = this.panel.querySelector('[data-la-cap]');
    if (cap) cap.disabled = !s.devices.length;
  },

  paint() {
    const p = this.panel;
    if (!p || !p.isConnected) return;
    const d = this.data;
    const chOpts = (sel) => (d ? d.channels.map((c) => `<option ${c.name === sel ? 'selected' : ''}>${Z.esc(c.name)}</option>`).join('') : '');
    const fields = { uart: [['rx', 'RX / TX 线']], i2c: [['scl', 'SCL'], ['sda', 'SDA']], spi: [['sck', 'SCK'], ['mosi', 'MOSI'], ['miso', 'MISO'], ['cs', 'CS']], can: [['rx', 'CAN RX']] }[this.cfg.protocol];
    p.innerHTML = `<div class="hw-sec la">
      <h4>${Z.icon('activity')}逻辑分析仪</h4>
      <div class="small" data-la-st></div>
      <div class="row" style="gap:6px;margin:8px 0;flex-wrap:wrap">
        <select class="input sm" data-la-rate title="采样率：至少是信号频率的 4 倍">${['500k', '1M', '2M', '4M', '8M', '12M', '24M'].map((r) => `<option ${r === (this.rate || '4M') ? 'selected' : ''}>${r}</option>`).join('')}</select>
        <select class="input sm" data-la-ms title="采集时长">${[100, 500, 1000, 2000, 5000].map((m) => `<option value="${m}" ${m === (this.ms || 1000) ? 'selected' : ''}>${m >= 1000 ? m / 1000 + ' 秒' : m + ' 毫秒'}</option>`).join('')}</select>
        <button class="btn sm" data-la-cap ${this.status && this.status.devices && this.status.devices.length ? '' : 'disabled'}>${Z.icon('play')}采集</button>
        <button class="btn sm" data-la-imp title="导入 PulseView / DSView 保存的 .sr、.dsl，或导出的 VCD、CSV">${Z.icon('upload')}导入文件</button>
      </div>
      ${this.list.length ? `<select class="input sm" data-la-file style="width:100%">${this.list.map((f) => `<option value="${Z.esc(f.file)}" ${f.file === this.file ? 'selected' : ''}>${Z.esc(f.file.replace('.zcraft/captures/', ''))}</option>`).join('')}</select>` : '<div class="small muted">还没有捕获文件。</div>'}
      ${d ? `<div class="small muted" style="margin:6px 0">${Z.esc(d.summary.format)} · ${Z.esc(d.summary.samplerate)} · ${Z.esc(d.summary.duration)}${d.channels.some((c) => c.total > c.edges.length) ? ' · 跳变太多，只显示前一部分' : ''}</div>
        <div class="la-wave" data-la-wave><canvas data-la-cv></canvas><div class="la-tip" data-la-tip></div></div>
        <div class="row small muted" style="gap:8px;justify-content:space-between"><span data-la-span></span><span><button class="btn ghost sm" data-la-fit>全部</button> 滚轮缩放，拖动平移</span></div>
        <div class="la-dec">
          <div class="row" style="gap:6px;flex-wrap:wrap;align-items:center">
            <select class="input sm" data-la-proto>${['uart', 'i2c', 'spi', 'can'].map((x) => `<option value="${x}" ${x === this.cfg.protocol ? 'selected' : ''}>${{ uart: '串口 UART', i2c: 'I2C', spi: 'SPI', can: 'CAN' }[x]}</option>`).join('')}</select>
            ${fields.map(([k, label]) => `<label class="small">${label} <select class="input sm" data-la-ch="${k}">${k === 'miso' || k === 'cs' ? '<option value="">无</option>' : ''}${chOpts(this.cfg.ch[k])}</select></label>`).join('')}
            ${this.cfg.protocol === 'uart' ? `<input class="input sm" data-la-baud placeholder="波特率（自动）" value="${Z.esc(this.cfg.baud)}" style="width:110px">` : ''}
            ${this.cfg.protocol === 'can' ? `<input class="input sm" data-la-bitrate placeholder="波特率（自动）" value="${Z.esc(this.cfg.bitrate)}" style="width:110px">` : ''}
            ${this.cfg.protocol === 'spi' ? `<select class="input sm" data-la-cpha title="时钟相位"><option value="0" ${this.cfg.cpha === '0' ? 'selected' : ''}>CPHA=0</option><option value="1" ${this.cfg.cpha === '1' ? 'selected' : ''}>CPHA=1</option></select>` : ''}
            <button class="btn sm primary" data-la-go>解码</button>
          </div>
          ${this.dec ? this.decHtml() : ''}
        </div>` : ''}
    </div>`;
    this.paintStatus();
    const $ = (q) => p.querySelector(q);
    $('[data-la-imp]').onclick = async () => { const f = await Z.try('la:import', this.project.path); if (f) { this.list = await Z.call('la:list', this.project.path); await this.open(f); } };
    const cap = $('[data-la-cap]');
    if (cap) cap.onclick = async () => {
      this.rate = $('[data-la-rate]').value; this.ms = Number($('[data-la-ms]').value);
      cap.disabled = true; cap.textContent = '正在采集…';
      const f = await Z.try('la:capture', this.project.path, { samplerate: this.rate, duration_ms: this.ms });
      if (f) { this.list = await Z.call('la:list', this.project.path); await this.open(f); } else this.paint();
    };
    const sel = $('[data-la-file]');
    if (sel) sel.onchange = () => this.open(sel.value);
    if (!d) return;
    $('[data-la-proto]').onchange = (e) => { this.cfg.protocol = e.target.value; this.dec = null; this.paint(); };
    p.querySelectorAll('[data-la-ch]').forEach((s) => { s.onchange = () => { this.cfg.ch[s.dataset.laCh] = s.value; }; });
    const baud = $('[data-la-baud]'); if (baud) baud.oninput = () => { this.cfg.baud = baud.value.trim(); };
    const br = $('[data-la-bitrate]'); if (br) br.oninput = () => { this.cfg.bitrate = br.value.trim(); };
    const cp = $('[data-la-cpha]'); if (cp) cp.onchange = () => { this.cfg.cpha = cp.value; };
    $('[data-la-go]').onclick = () => this.decode();
    $('[data-la-fit]').onclick = () => { this.view = { t0: 0, t1: d.duration }; this.draw(); };
    p.querySelectorAll('[data-la-item]').forEach((r) => { r.onclick = () => this.jump(Number(r.dataset.laItem)); });
    this.bindWave();
    this.draw();
  },

  decHtml() {
    const r = this.dec;
    if (r.ok === false) return `<div class="small msg-error" style="margin-top:8px">${Z.esc(r.message)}</div>`;
    const head = { uart: `${r.channel} · ${r.baud} 波特（${r.baud_source}）· ${r.count} 个字节${r.framing_errors ? ` · ${r.framing_errors} 个帧错误` : ''}`, i2c: `${r.count} 笔传输 · 地址 ${(r.addresses || []).join('、') || '无'}${r.nacks ? ` · ${r.nacks} 次 NACK` : ''}`, spi: `模式 ${r.mode} · ${r.count} 个片选周期`, can: `${r.bitrate} bit/s（${r.bitrate_source}）· ${r.count} 帧 · ID ${(r.ids || []).join('、')}` }[r.protocol] || '';
    return `<div class="small" style="margin:8px 0 4px">${Z.esc(head)}</div>
      ${r.text ? `<pre class="la-text">${Z.esc(r.text.slice(0, 4000))}</pre>` : ''}
      ${(r.warnings || []).map((w) => `<div class="small warn-text">${Z.icon('alert')}${Z.esc(w)}</div>`).join('')}
      <div class="la-items">${r.items.slice(0, 500).map((x, i) => `<div class="la-item ${x.bad ? 'bad' : ''}" data-la-item="${i}"><span class="muted">${this.fmtT(x.t)}</span> ${Z.esc(x.text)}</div>`).join('')}${r.total > 500 ? `<div class="small muted">共 ${r.total} 条，只列出前 500 条</div>` : ''}</div>`;
  },

  async decode() {
    const c = this.cfg;
    const opts = { ...Object.fromEntries(Object.entries(c.ch).filter(([k]) => ({ uart: ['rx'], i2c: ['scl', 'sda'], spi: ['sck', 'mosi', 'miso', 'cs'], can: ['rx'] }[c.protocol].includes(k)))) };
    if (c.protocol === 'uart' && c.baud) opts.baud = Number(c.baud);
    if (c.protocol === 'can' && c.bitrate) opts.bitrate = Number(c.bitrate);
    if (c.protocol === 'spi') opts.cpha = Number(c.cpha);
    const r = await Z.try('la:decode', this.project.path, this.file, c.protocol, opts);
    if (!r) return;
    this.dec = r;
    this.paint();
  },

  jump(i) {
    const x = this.dec && this.dec.items[i];
    if (!x) return;
    const w = Math.max((this.view.t1 - this.view.t0), 1e-6);
    const span = Math.min(w, Math.max(this.data.duration / 2000, 2e-4));
    this.view = { t0: Math.max(0, x.t - span * 0.1), t1: Math.max(0, x.t - span * 0.1) + span };
    this.draw();
  },

  fmtT(t) { return t >= 1 ? t.toFixed(4) + ' s' : t >= 1e-3 ? (t * 1e3).toFixed(3) + ' ms' : (t * 1e6).toFixed(2) + ' µs'; },

  bindWave() {
    const wrap = this.panel.querySelector('[data-la-wave]');
    const cv = this.panel.querySelector('[data-la-cv]');
    if (!wrap || !cv) return;
    wrap.onwheel = (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const fx = Math.min(1, Math.max(0, (e.clientX - r.left - 44) / (r.width - 44)));
      const { t0, t1 } = this.view;
      const tc = t0 + (t1 - t0) * fx;
      const k = e.deltaY > 0 ? 1.25 : 0.8;
      let w = Math.min(this.data.duration, Math.max(1e-7, (t1 - t0) * k));
      let n0 = tc - w * fx;
      n0 = Math.max(0, Math.min(this.data.duration - w, n0));
      this.view = { t0: n0, t1: n0 + w };
      this.draw();
    };
    wrap.onpointerdown = (e) => {
      const r = cv.getBoundingClientRect();
      const sx = e.clientX, v0 = { ...this.view };
      wrap.setPointerCapture(e.pointerId);
      wrap.onpointermove = (ev) => {
        const dt = (sx - ev.clientX) / (r.width - 44) * (v0.t1 - v0.t0);
        const w = v0.t1 - v0.t0;
        const n0 = Math.max(0, Math.min(this.data.duration - w, v0.t0 + dt));
        this.view = { t0: n0, t1: n0 + w };
        this.draw();
      };
      wrap.onpointerup = () => { wrap.onpointermove = null; };
    };
  },

  draw() {
    const cv = this.panel && this.panel.querySelector('[data-la-cv]');
    const d = this.data;
    if (!cv || !d) return;
    const W = cv.parentElement.clientWidth || 280;
    const rows = d.channels.length + (this.dec && this.dec.items && this.dec.items.length ? 1 : 0);
    const RH = 26, H = rows * RH + 18;
    const dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    const g = cv.getContext('2d');
    g.scale(dpr, dpr);
    const css = getComputedStyle(document.body);
    const fg = css.getPropertyValue('--text').trim() || '#222', mute = css.getPropertyValue('--muted').trim() || '#888', brand = css.getPropertyValue('--brand').trim() || '#d97757', line = css.getPropertyValue('--line').trim() || '#ddd';
    const L = 44, PW = W - L;
    const { t0, t1 } = this.view;
    const X = (t) => L + (t - t0) / (t1 - t0) * PW;
    g.font = '11px system-ui, sans-serif';
    g.textBaseline = 'middle';
    d.channels.forEach((c, i) => {
      const y0 = 4 + i * RH, hi = y0 + 4, lo = y0 + RH - 6;
      g.fillStyle = mute; g.fillText(c.name.slice(0, 6), 2, y0 + RH / 2);
      g.strokeStyle = line; g.beginPath(); g.moveTo(L, y0 + RH - 1); g.lineTo(W, y0 + RH - 1); g.stroke();
      g.strokeStyle = brand; g.lineWidth = 1.2; g.beginPath();
      // 二分找到可见范围内的第一个跳变
      const e = c.edges;
      let lo2 = 0, hi2 = e.length;
      while (lo2 < hi2) { const m = (lo2 + hi2) >> 1; if (e[m] < t0) lo2 = m + 1; else hi2 = m; }
      let v = lo2 % 2 ? 1 - c.init : c.init;
      let x = L;
      g.moveTo(x, v ? hi : lo);
      let lastPx = -1, dense = 0;
      for (let k = lo2; k < e.length && e[k] <= t1; k++) {
        const px = X(e[k]);
        if (px - lastPx < 0.5) { dense++; v = 1 - v; continue; }   // 太密时合并
        g.lineTo(px, v ? hi : lo); v = 1 - v; g.lineTo(px, v ? hi : lo); lastPx = px;
      }
      g.lineTo(W, v ? hi : lo);
      g.stroke();
    });
    // 解码结果
    if (this.dec && this.dec.items && this.dec.items.length) {
      const y0 = 4 + d.channels.length * RH;
      g.fillStyle = mute; g.fillText('解码', 2, y0 + RH / 2);
      let lastEnd = -1;
      for (const it of this.dec.items) {
        if (it.t < t0) continue;
        if (it.t > t1) break;
        const px = X(it.t);
        if (px < lastEnd) continue;
        const label = it.text.length > 24 ? it.text.slice(0, 24) + '…' : it.text;
        const w = g.measureText(label).width + 8;
        g.fillStyle = it.bad ? 'rgba(220,60,60,.18)' : 'rgba(120,120,120,.14)';
        g.fillRect(px, y0 + 3, w, RH - 8);
        g.fillStyle = it.bad ? '#c33' : fg;
        g.fillText(label, px + 4, y0 + RH / 2);
        lastEnd = px + w + 2;
      }
    }
    // 时间刻度
    g.fillStyle = mute;
    const yT = H - 7;
    for (let k = 0; k <= 4; k++) { const t = t0 + (t1 - t0) * k / 4; const px = L + PW * k / 4; g.fillText(this.fmtT(t), Math.min(px, W - 60), yT); }
    const span = this.panel.querySelector('[data-la-span]');
    if (span) span.textContent = `显示 ${this.fmtT(t1 - t0)}`;
  },
};
