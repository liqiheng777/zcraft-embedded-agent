/* ================= 故障诊断工作台（总指令 6.5 – 6.8） ================= */
'use strict';
Z.Diag = {
  projectId: null,
  ev: {},          // 已收集的证据：health / map / serial / snapshot
  use: { health: true, map: true, serial: true, snapshot: true },
  symptom: '',

  SYMPTOMS: ['下载失败 / 连不上芯片', '串口没有输出', '串口乱码', '程序卡死 / HardFault', '外设不工作（OLED、传感器等）', '编译报错'],
  LV: { error: ['错误', 'bad', 'xc'], warning: ['警告', 'warn', 'alert'], info: ['建议', '', 'info'] },

  mount(el) {
    this.el = el;
    window.zc.on('serial:anomaly', (a) => {
      this.anomalies = (this.anomalies || []).concat([a]).slice(-30);
      if (this.el && document.body.contains(this.el) && this.project()) this.paintSerial();
    });
    this.render();
  },

  project() {
    return Z.App.projects.find((p) => p.id === this.projectId) || null;
  },

  async render() {
    if (!this.projectId || !this.project()) {
      const cur = Z.Chat.project && Z.Chat.project();
      this.projectId = cur ? cur.id : (Z.App.projects[0] || {}).id || null;
    }
    const p = this.project();
    this.el.innerHTML = `<div class="diag">
      <div class="page-head"><div class="grow"><h1>${Z.icon('activity')}故障诊断</h1><div class="muted small">先收集证据，再判断原因。每条结论都带着证据来源，模拟数据和真实测量分开标注。</div></div>
        ${Z.App.projects.length ? `<select class="input sm" data-proj style="width:220px">${Z.App.projects.filter((x) => !x.archived || x.id === this.projectId).map((x) => `<option value="${Z.esc(x.id)}" ${x.id === this.projectId ? 'selected' : ''}>${Z.esc(x.name)}${x.mcu ? ' · ' + Z.esc(x.mcu) : ''}</option>`).join('')}</select>` : ''}</div>
      ${p ? this.bodyHtml(p) : `<div class="empty-big">${Z.icon('cpu')}<h3>诊断需要先关联一个项目</h3><p class="muted">项目里记录了主控型号和接线，诊断时会用来核对引脚配置和时钟。</p><button class="btn primary" data-newp>${Z.icon('plus')}新建项目</button></div>`}
    </div>`;
    const sel = Z.$('[data-proj]', this.el);
    if (sel) sel.onchange = () => { this.projectId = sel.value; this.ev = {}; this.render(); };
    const np = Z.$('[data-newp]', this.el);
    if (np) np.onclick = () => Z.Project.open();
    if (!p) return;
    this.bind(p);
    // 打开时载入上次的体检 / 快照结果（标明时间）
    if (!this.ev.health && !this.loadedFor) {
      this.loadedFor = p.id;
      const last = await Z.call('diag:latest', p.id).catch(() => ({}));
      if (last.health && !this.ev.health) { this.ev.health = { ...last.health, previous: true }; this.paintHealth(); }
      if (last.snapshot && !this.ev.snapshot) { this.ev.snapshot = { ...last.snapshot, previous: true }; this.paintSnapshot(); }
    }
    this.paintSerial();
    this.paintRecords();
  },

  bodyHtml(p) {
    return `<div class="diag-grid"><div class="diag-main">
      <div class="card diag-card"><h3><span class="step">1</span>遇到了什么问题？</h3>
        <div class="chips">${this.SYMPTOMS.map((s) => `<button class="chip ${this.symptom.includes(s) ? 'on' : ''}" data-sym="${Z.esc(s)}">${Z.esc(s)}</button>`).join('')}</div>
        <textarea class="input" rows="3" data-symptom placeholder="描述现象：做了什么、期望看到什么、实际看到什么。例如：下载成功后 OLED 不亮，串口没有任何输出。">${Z.esc(this.symptom)}</textarea></div>
      <div class="card diag-card"><h3><span class="step">2</span>收集证据 <span class="muted small" style="font-weight:normal">勾选的证据会一起交给 AI</span></h3>
        <div class="ev-grid">
          ${this.evCard('health', 'shield', '工程体检', '检查工程配置、时钟、中断、代码常见坑和接线', '开始体检')}
          ${this.evCard('map', 'gauge', '内存占用', '读取 Keil 编译生成的 MAP 文件', '分析')}
          ${this.evCard('serial', 'serial', '串口异常', '串口助手打开时自动监测乱码、HardFault、反复复位', '打开串口助手')}
          ${this.evCard('snapshot', 'cpu', '寄存器快照', '通过调试器只读读取时钟、引脚、串口、定时器 / PWM、故障寄存器', '读取')}
        </div></div>
      <div class="diag-actions"><button class="btn primary lg" data-ai>${Z.icon('sparkles')}交给 AI 诊断</button>
        <button class="btn" data-rec>${Z.icon('save')}记录到项目诊断</button><button class="btn ghost" data-exp>${Z.icon('download')}导出诊断报告</button></div>
    </div>
    <aside class="diag-side card"><h3>${Z.icon('list')}诊断记录</h3><div data-records><div class="small muted">加载中…</div></div>
      <button class="btn sm" data-cases style="width:100%;justify-content:center;margin-top:6px">${Z.icon('book')}我的案例库</button>
      <button class="btn sm" data-hc style="width:100%;justify-content:center;margin-top:6px">${Z.icon('link')}软硬件一致性</button>
      <button class="btn sm" data-evc style="width:100%;justify-content:center;margin-top:6px">${Z.icon('shield')}证据中心</button></aside></div>`;
  },

  evCard(id, icon, title, desc, btn) {
    return `<div class="ev-card" data-ev="${id}"><div class="ev-h">${Z.icon(icon)}<b>${title}</b><span class="grow"></span>
      <label class="small muted ev-use"><input type="checkbox" data-use="${id}" ${this.use[id] ? 'checked' : ''}>附带</label></div>
      <div class="small muted ev-desc">${desc}</div><div class="ev-body" data-body="${id}"></div>
      <div class="ev-foot"><button class="btn sm" data-run="${id}">${btn}</button>${id === 'snapshot' ? '<button class="btn sm ghost" data-snaph>历史与对比</button>' : ''}</div></div>`;
  },

  bind(p) {
    const ta = Z.$('[data-symptom]', this.el);
    ta.oninput = () => { this.symptom = ta.value; };
    Z.$$('[data-sym]', this.el).forEach((b) => {
      b.onclick = () => {
        const s = b.dataset.sym;
        if (!ta.value.includes(s)) ta.value = (ta.value ? ta.value.replace(/\s+$/, '') + '；' : '') + s;
        this.symptom = ta.value;
        b.classList.add('on');
        ta.focus();
      };
    });
    Z.$$('[data-use]', this.el).forEach((c) => { c.onchange = () => { this.use[c.dataset.use] = c.checked; }; });
    Z.$('[data-run=health]', this.el).onclick = () => this.runHealth(p);
    Z.$('[data-run=map]', this.el).onclick = () => this.runMap(p);
    Z.$('[data-run=serial]', this.el).onclick = () => Z.App.go('serial');
    Z.$('[data-run=snapshot]', this.el).onclick = () => this.runSnapshot(p);
    Z.$('[data-ai]', this.el).onclick = () => this.toAI(p);
    Z.$('[data-rec]', this.el).onclick = () => this.record(p);
    Z.$('[data-exp]', this.el).onclick = () => this.exportReport(p);
    Z.$('[data-cases]', this.el).onclick = () => Z.Cases.open();
    Z.$('[data-hc]', this.el).onclick = () => Z.HwViews.consistency(p);
    Z.$('[data-evc]', this.el).onclick = () => Z.HwViews.evidence(p);
    Z.$('[data-snaph]', this.el).onclick = () => Z.HwViews.snapshots(p);
    if (this.ev.health) this.paintHealth();
    if (this.ev.map) this.paintMap();
    if (this.ev.snapshot) this.paintSnapshot();
  },

  busy(id, on, text) {
    const b = Z.$(`[data-run=${id}]`, this.el);
    if (b) { b.disabled = on; if (text) b.innerHTML = on ? `<span class="spinner"></span>${text}` : text; }
  },

  /* ---------- 工程体检 ---------- */
  async runHealth(p) {
    this.busy('health', true, '体检中…');
    try {
      this.ev.health = await Z.call('diag:health', p.id);
    } catch (e) {
      Z.toast('体检失败：' + e.message, 'bad');
    }
    this.busy('health', false, '重新体检');
    this.paintHealth();
    this.paintRecords();
  },

  itemsHtml(items, max = 6) {
    return items.slice(0, max).map((i) => {
      const [n, cls, ic] = this.LV[i.level];
      return `<div class="hc-item ${i.level}"><span class="lv ${cls}">${Z.icon(ic)}</span><div class="grow"><div class="t">${Z.esc(i.title)}</div>
        ${i.detail ? `<div class="small muted">${Z.esc(i.detail)}</div>` : ''}
        ${i.file ? `<button class="link small mono" data-open="${Z.esc(i.file)}">${Z.esc(i.file)}${i.line ? ':' + i.line : ''}</button>` : ''}${i.evidence ? `<span class="small muted mono"> ${Z.esc(String(i.evidence).slice(0, 80))}</span>` : ''}</div>
        <span class="tag ${cls}">${n}</span></div>`;
    }).join('');
  },

  bindOpen(root) {
    const p = this.project();
    Z.$$('[data-open]', root).forEach((b) => { b.onclick = () => Z.call('shell:openPath', p.path.replace(/[\\/]$/, '') + '/' + b.dataset.open.replace(/\\/g, '/')); });
  },

  paintHealth() {
    const body = Z.$('[data-body=health]', this.el);
    const r = this.ev.health;
    if (!body || !r) return;
    const s = r.summary;
    body.innerHTML = `<div class="ev-sum">${s.error ? `<span class="tag bad">${s.error} 个错误</span>` : ''}${s.warning ? `<span class="tag warn">${s.warning} 个警告</span>` : ''}<span class="tag">${s.info} 条建议</span>
        <span class="grow"></span><span class="small muted">${r.previous ? '上次 ' : ''}${Z.fmtTime(r.at)}</span></div>
      ${!s.error && !s.warning ? `<div class="small" style="margin:6px 0">${Z.icon('checkc')} 没有发现错误和警告（规则检查覆盖不了所有问题）。</div>` : ''}
      ${this.itemsHtml(r.items.filter((i) => i.level !== 'info'), 5)}
      ${r.items.length > 5 ? `<button class="btn ghost sm" data-allh>查看全部 ${r.items.length} 条</button>` : ''}
      ${r.resources && r.resources.used.length ? `<div class="small muted" style="margin-top:6px">代码用到：${Z.esc(r.resources.used.join('、'))}${r.resources.irqs.length ? ' · 开启中断：' + Z.esc(r.resources.irqs.join('、')) : ''}</div>` : ''}`;
    this.bindOpen(body);
    const all = Z.$('[data-allh]', body);
    if (all) all.onclick = () => {
      const m = Z.modal({ title: '工程体检报告', cls: 'wide', foot: null, body: `<div class="small muted" style="margin-bottom:8px">扫描了 ${r.scanned.userFiles} 个源文件${r.scanned.keil ? '，Keil 工程 ' + Z.esc(r.scanned.keil) : ''}。所有条目都来自规则检查，不是 AI 推测。</div>${[...new Set(r.items.map((i) => i.category))].map((c) => `<h4 class="sec-h">${Z.esc(c)}</h4>${this.itemsHtml(r.items.filter((i) => i.category === c), 200)}`).join('')}` });
      this.bindOpen(m.el);
    };
    Z.$('[data-run=health]', this.el).textContent = '重新体检';
  },

  /* ---------- MAP ---------- */
  async runMap(p) {
    this.busy('map', true, '分析中…');
    try {
      this.ev.map = await Z.call('diag:map', p.id);
    } catch (e) {
      this.ev.map = { ok: false, error: e.message };
    }
    this.busy('map', false, '重新分析');
    this.paintMap();
  },

  bar(label, used, max) {
    const pct = max ? Math.min(100, (100 * used) / max) : null;
    return `<div class="mem-bar"><div class="row small"><b>${label}</b><span class="grow"></span><span>${Z.fmtSize(used)}${max ? ' / ' + Z.fmtSize(max) + ` · ${pct.toFixed(1)}%` : ''}</span></div>
      <div class="dl-bar"><i style="width:${pct == null ? 0 : pct}%;${pct > 90 ? 'background:var(--bad)' : pct > 75 ? 'background:var(--warn)' : ''}"></i></div></div>`;
  },

  paintMap() {
    const body = Z.$('[data-body=map]', this.el);
    const r = this.ev.map;
    if (!body || !r) return;
    if (!r.ok) { body.innerHTML = `<div class="small muted" style="margin:6px 0">${Z.esc(r.error)}</div>`; return; }
    const s = r.summary;
    body.innerHTML = `${s.flash ? this.bar('Flash', s.flash.used, s.flash.max) : ''}${s.ram ? this.bar('RAM（含栈和堆）', s.ram.used, s.ram.max) : ''}
      <div class="small muted">${r.stack ? `栈 ${r.stack.size} 字节` : ''}${r.heap ? ` · 堆 ${r.heap.size} 字节` : ''} · <span class="mono">${Z.esc(r.file)}</span>${r.stale ? ' · <span class="tag warn">比源码旧，请重新编译</span>' : ''}</div>
      ${r.objects.length ? `<div class="small muted" style="margin-top:6px">占用最多：${r.objects.slice(0, 4).map((o) => `${Z.esc(o.name)} ${Z.fmtSize(o.flash)}`).join('、')}</div>` : ''}
      ${r.tips.map((t) => `<div class="small" style="margin-top:4px">${Z.icon(t.level === 'warning' ? 'alert' : 'bulb')} ${Z.esc(t.msg)}</div>`).join('')}`;
  },

  /* ---------- 串口异常 ---------- */
  async paintSerial() {
    const body = Z.$('[data-body=serial]', this.el);
    if (!body) return;
    if (!this.anomalies) this.anomalies = await Z.call('serial:anomalies').catch(() => []);
    const st = await Z.call('serial:status').catch(() => ({}));
    const list = (this.anomalies || []).slice(-4).reverse();
    this.ev.serial = { open: st.open, info: st.info, anomalies: this.anomalies || [] };
    body.innerHTML = `<div class="ev-sum">${st.open ? `<span class="tag ok">已打开 ${Z.esc(st.info.path)} @ ${st.info.baud}</span>` : '<span class="tag">串口未打开</span>'}<span class="grow"></span></div>
      ${list.length ? list.map((a) => `<div class="hc-item ${a.level}"><span class="lv ${this.LV[a.level][1]}">${Z.icon(this.LV[a.level][2])}</span><div class="grow"><div class="t">${Z.esc(a.title)}</div><div class="small muted">${Z.esc(a.detail)}</div>${a.sample ? `<div class="small mono muted">${Z.esc(a.sample)}</div>` : ''}</div><span class="small muted">${new Date(a.at).toTimeString().slice(0, 8)}</span></div>`).join('')
        : `<div class="small muted" style="margin:6px 0">${st.open ? '暂时没有发现异常。' : '在串口助手里打开串口后，这里会实时显示异常。'}</div>`}`;
    Z.$('[data-run=serial]', this.el).textContent = st.open ? '查看串口数据' : '打开串口助手';
  },

  /* ---------- 寄存器快照 ---------- */
  async runSnapshot(p) {
    // 先按芯片生态判断是否支持，再按需配置依赖（不默认推定 STM32）
    const need = await Z.call('deps:needed', p.mcu || '', 'probe_read').catch(() => null);
    if (need && !need.supported) {
      Z.toast(`${p.mcu || '当前芯片'}（${need.ecosystem}）暂不支持寄存器快照：${need.reason}`, 'warn', 7000);
      return;
    }
    if (need && need.missing && need.missing.length) {
      Z.EnvCenter.open({ project: p, focus: 'pyocd|openocd', reason: `读取寄存器快照需要 pyOCD 或 OpenOCD（二选一）。可以在下面按需安装到 ZCraft 自己的目录，或者指定你已经安装的位置。装好后会自动继续读取。`, onReady: () => { if (Z.EnvCenter.m) Z.EnvCenter.m.close(); this.runSnapshot(p); } });
      return;
    }
    const det = await Z.call('diag:probe').catch((e) => ({ tool: null, note: e.message }));
    if (!det.tool) {
      Z.EnvCenter.open({ focus: 'pyocd|openocd', reason: det.note });
      return;
    }
    const probes = det.probes;
    if (probes && !probes.length) { Z.toast('没有检测到调试器，请插好 ST-Link 并安装驱动', 'warn', 5000); return; }
    const baud = this.lastBaud || 115200;
    const ok = await Z.confirm('读取寄存器快照', `将通过 ${Z.esc(det.tool)}${probes && probes[0] ? '（' + Z.esc(probes[0].name) + '）' : ''} 以"附加"方式<b>只读</b>读取芯片寄存器：ZCraft 不发送复位、暂停或写入命令，只读取白名单内没有读取副作用的寄存器。<br>调试器连接本身是否会短暂影响正在运行的程序，还没有在真机上验证；请不要在关键运行场景中读取。读取前请退出 Keil 的调试模式。期望串口波特率按 ${baud} 检查。`, { ok: '开始读取' });
    if (!ok) return;
    this.busy('snapshot', true, '读取中…');
    try {
      this.ev.snapshot = await Z.call('diag:snapshot', p.id, { baud });
    } catch (e) {
      this.ev.snapshot = { error: e.message };
    }
    this.busy('snapshot', false, '重新读取');
    this.paintSnapshot();
  },

  paintSnapshot() {
    const body = Z.$('[data-body=snapshot]', this.el);
    const r = this.ev.snapshot;
    if (!body || !r) return;
    if (r.error) { body.innerHTML = `<div class="msg-error small" style="margin:6px 0">${Z.esc(r.error)}</div>`; return; }
    const d = r.data || {};
    body.innerHTML = `<div class="ev-sum"><span class="tag ok">真实测量</span><span class="small muted">${Z.esc(r.tool || '')} · ${Z.esc(r.mode || '')}</span><span class="grow"></span><span class="small muted">${r.previous ? '上次 ' : ''}${Z.fmtTime(r.at)}</span></div>
      ${d.idcode ? `<div class="small">芯片：${Z.esc(d.idcode.name)} <span class="mono muted">${Z.esc(d.idcode.raw)}</span></div>` : ''}
      ${this.itemsHtml(r.findings || [], 5)}
      ${d.gpio && d.gpio.length ? `<table class="tbl small" style="margin-top:6px"><tr><th>引脚</th><th>接到</th><th>实际模式</th><th>电平</th></tr>${d.gpio.map((g) => `<tr><td>${g.pin}</td><td>${Z.esc(g.device)}</td><td>${Z.esc(g.mode)}${g.clock === false ? ' <span class="tag bad">时钟未开</span>' : ''}</td><td>${g.level}</td></tr>`).join('')}</table>` : ''}
      ${d.timers && d.timers.length ? `<table class="tbl small" style="margin-top:6px"><tr><th>定时器</th><th>状态</th><th>推算频率</th><th>通道（推算占空比）</th></tr>${d.timers.map((t) => `<tr><td>${t.name}</td><td>${t.running ? '运行' : '<span class="tag warn">停止</span>'}${t.main_output === false ? ' <span class="tag bad">MOE 关</span>' : ''}</td><td>${t.pwm_freq_hz != null ? t.pwm_freq_hz + ' Hz' : '—'}</td><td>${t.channels.filter((c) => c.enabled).map((c) => `CH${c.ch} ${Z.esc(c.mode)}${c.duty_high_pct != null ? ' ' + c.duty_high_pct + '%' : ''}`).join('，') || '—'}</td></tr>`).join('')}</table><div class="small muted">定时器频率和占空比由寄存器推算，不是示波器测量值。</div>` : ''}
      ${d.not_read ? `<details class="small muted" style="margin-top:4px"><summary>为了不影响程序运行，这些寄存器没有读取</summary>${d.not_read.map((n) => `<div>${Z.esc(n.name)}：${Z.esc(n.reason)}</div>`).join('')}</details>` : ''}`;
    Z.$('[data-run=snapshot]', this.el).textContent = '重新读取';
  },

  /* ---------- 诊断记录 ---------- */
  async paintRecords() {
    const box = Z.$('[data-records]', this.el);
    const p = this.project();
    if (!box || !p) return;
    const ctx = await Z.call('context:get', p.id).then((r) => r.ctx).catch(() => null);
    const ds = ctx ? ctx.diagnostics.slice().reverse() : [];
    const DS = { open: ['待排查', 'warn'], hypothesis: ['假设', 'warn'], confirmed: ['已确认原因', 'bad'], fix_unverified: ['已修复待验证', 'warn'], resolved_verified: ['已验证解决', 'ok'], wont_fix: ['不处理', ''] };
    box.innerHTML = ds.length ? ds.slice(0, 12).map((d) => `<button class="rec" data-d="${Z.esc(d.id)}"><div class="row"><span class="tag ${(DS[d.status] || ['', ''])[1]}">${(DS[d.status] || [d.status])[0]}</span><span class="small muted grow" style="text-align:right">${Z.fmtTime(d.updated_at || d.created_at)}</span></div>
        <div class="t">${Z.esc(d.symptom || '（未填写现象）')}</div><div class="small muted">${d.evidence.length} 条证据${d.evidence.some((e) => e.source === 'simulated') ? ' · 含模拟' : ''}</div></button>`).join('')
      : '<div class="small muted">还没有诊断记录。收集证据后点"记录到项目诊断"，或者让 AI 在诊断模式里记录。所有对话都能看到这些记录。</div>';
    Z.$$('[data-d]', box).forEach((b) => { b.onclick = () => Z.Memory.open(p.id, 'diagnostics'); });
  },

  /* ---------- 汇总证据 ---------- */
  evidenceText() {
    const out = [];
    const h = this.ev.health;
    if (this.use.health && h) {
      out.push(`【工程体检（规则检查，${new Date(h.at).toLocaleString()}）】${h.summary.error} 个错误、${h.summary.warning} 个警告`);
      for (const i of h.items.filter((x) => x.level !== 'info').slice(0, 15)) out.push(`- [${this.LV[i.level][0]}] ${i.title}${i.file ? `（${i.file}${i.line ? ':' + i.line : ''}）` : ''}${i.evidence ? ' 证据：' + i.evidence : ''}`);
      if (h.resources) out.push(`- 代码用到的外设：${h.resources.used.join('、') || '无'}；已使能时钟：${h.resources.clocks.join('、') || '无'}；开启的中断：${h.resources.irqs.join('、') || '无'}`);
    }
    const m = this.ev.map;
    if (this.use.map && m && m.ok) {
      out.push(`【内存占用（MAP：${m.file}${m.stale ? '，比源码旧' : ''}）】Flash ${m.summary.flash ? m.summary.flash.used + '/' + (m.summary.flash.max || '?') : '?'} 字节，RAM ${m.summary.ram ? m.summary.ram.used + '/' + (m.summary.ram.max || '?') : '?'} 字节${m.stack ? `，栈 ${m.stack.size} 字节` : ''}`);
      for (const t of m.tips) out.push('- ' + t.msg);
    }
    const s = this.ev.serial;
    if (this.use.serial && s && s.anomalies && s.anomalies.length) {
      out.push(`【串口异常监测（规则判断）】${s.open ? `当前 ${s.info.path} @ ${s.info.baud}` : '串口未打开'}`);
      for (const a of s.anomalies.slice(-6)) out.push(`- ${new Date(a.at).toTimeString().slice(0, 8)} ${a.title}${a.sample ? '：' + a.sample : ''}`);
    }
    const r = this.ev.snapshot;
    if (this.use.snapshot && r && !r.error) {
      out.push(`【寄存器快照（真实测量，${r.tool}，${new Date(r.at).toLocaleString()}，附加读取不暂停）】`);
      if (r.data && r.data.idcode) out.push(`- 芯片 ID：${r.data.idcode.raw}（${r.data.idcode.name}）`);
      for (const f of r.findings || []) out.push(`- [${this.LV[f.level][0]}] ${f.title}：${f.detail}${f.evidence ? '（' + f.evidence + '）' : ''}`);
      for (const g of (r.data && r.data.gpio) || []) out.push(`- ${g.pin} → ${g.device}：${g.mode}，电平 ${g.level}${g.clock === false ? '，时钟未开' : ''}`);
    }
    return out.join('\n');
  },

  async toAI(p) {
    const sym = (Z.$('[data-symptom]', this.el).value || '').trim();
    if (!sym) { Z.toast('先描述一下遇到的问题', 'warn'); Z.$('[data-symptom]', this.el).focus(); return; }
    const ev = this.evidenceText();
    const msg = `【故障现象】${sym}\n\n${ev ? '以下是 ZCraft 收集到的证据：\n' + ev + '\n\n' : '（还没有收集证据，请先告诉我需要哪些信息。）\n\n'}请按诊断流程分析：先判断哪些证据能说明问题，列出可能原因并说明怎么逐个排除；需要我接线、测量或观察时直接告诉我。确认原因后用 diagnostic_record 记录。`;
    Z.App.go('chat');
    await Z.Chat.selectProject(p.id, true);
    await Z.Chat.newChat();
    await Z.Chat.setMode('diagnose');
    Z.Chat.send(msg);
  },

  async record(p) {
    const sym = (Z.$('[data-symptom]', this.el).value || '').trim();
    if (!sym) { Z.toast('先描述一下遇到的问题', 'warn'); return; }
    const evidence = [];
    const h = this.ev.health;
    if (this.use.health && h) evidence.push({ type: 'health_check', summary: `工程体检：${h.summary.error} 个错误、${h.summary.warning} 个警告。` + h.items.filter((i) => i.level !== 'info').slice(0, 8).map((i) => i.title).join('；'), source: 'tool_result' });
    const m = this.ev.map;
    if (this.use.map && m && m.ok) evidence.push({ type: 'map_analysis', summary: `Flash ${m.summary.flash ? m.summary.flash.pct + '%' : '?'}，RAM ${m.summary.ram ? m.summary.ram.pct + '%' : '?'}${m.stack ? '，栈 ' + m.stack.size + ' 字节' : ''}`, source: 'tool_result' });
    const s = this.ev.serial;
    if (this.use.serial && s && s.anomalies.length) evidence.push({ type: 'serial_log', summary: s.anomalies.slice(-5).map((a) => a.title + (a.sample ? '：' + a.sample : '')).join('；'), source: 'device_measured' });
    const r = this.ev.snapshot;
    if (this.use.snapshot && r && !r.error) evidence.push({ type: 'register_snapshot', summary: (r.findings || []).filter((f) => f.level !== 'info').map((f) => f.title + '（' + f.evidence + '）').join('；') || '寄存器快照未发现异常', ref: r.saved || '', source: 'device_measured' });
    await Z.try('diag:record', p.id, { symptom: sym, status: 'open', evidence });
    Z.toast(`已记录到项目诊断（${evidence.length} 条证据），所有对话都能看到`, 'ok');
    this.paintRecords();
  },

  exportReport(p) {
    const sym = (Z.$('[data-symptom]', this.el).value || '').trim();
    const md = [`# 诊断报告：${p.name}`, '', `- 主控：${p.mcu || '未填写'}`, `- 时间：${new Date().toLocaleString()}`, '', '## 故障现象', '', sym || '（未填写）', '', '## 证据', '', this.evidenceText().replace(/^【(.+?)】/gm, '### $1\n') || '（未收集）', '', '> 说明：工程体检和串口异常来自规则检查；寄存器快照为真实测量（附加读取，不暂停芯片）。结论需要结合实际测试确认。'].join('\n');
    Z.call('dialog:saveText', { name: `诊断报告-${p.name}.md`, content: md }).then((f) => f && Z.toast('已导出'));
  },
};
