/* ================= GPIO 引脚规划（总指令 5.3） ================= */
'use strict';
Z.PinPlan = {
  need: { usart: 1, i2c: 0, spi: 0, pwm: 0, adc: 0, out: 0, in: 0, can: false, usb: false, lse: false },
  FIELDS: [['usart', '串口'], ['i2c', 'I2C'], ['spi', 'SPI'], ['pwm', 'PWM 输出'], ['adc', 'ADC 输入'], ['out', '普通输出（LED、继电器…）'], ['in', '普通输入（按键…）']],

  async open() {
    const p = Z.Chat.project && Z.Chat.project();
    let wiring = [];
    if (p) { const r = await Z.call('context:get', p.id).catch(() => null); wiring = r ? r.ctx.hardware_profile.wiring : []; }
    const mcu = p ? p.mcu || '' : '';
    const D = ZPinPlan.DATA;
    const supported = !mcu || /STM32F103C8|F103C8|C8T6|F103CB/i.test(mcu);
    this.p = p;
    this.wiring = wiring;
    this.m = Z.modal({
      title: '引脚规划（STM32F103C8T6）', cls: 'wide select-modal',
      body: `${!supported ? `<div class="issue warning">${Z.icon('alert')}<span>当前项目的主控是 ${Z.esc(mcu)}。引脚规划目前只收录了 STM32F103C8T6（LQFP48），其他芯片请查数据手册。</span></div>` : ''}
        <div class="sel-grid"><div class="sel-f">
          <div class="small muted">需要哪些资源</div>
          ${this.FIELDS.map(([k, n]) => `<label class="field">${n}<input class="input sm" type="number" min="0" max="16" data-n="${k}" value="${this.need[k] || 0}"></label>`).join('')}
          <label class="check"><input type="checkbox" data-b="can" ${this.need.can ? 'checked' : ''}>CAN</label>
          <label class="check"><input type="checkbox" data-b="usb" ${this.need.usb ? 'checked' : ''}>USB</label>
          <label class="check"><input type="checkbox" data-b="lse" ${this.need.lse ? 'checked' : ''}>接了 32.768kHz 晶振（RTC）</label>
          ${wiring.length ? `<div class="small muted" style="margin-top:6px">已避开接线表里的 ${wiring.length} 个引脚</div>` : ''}
        </div><div class="sel-r" data-res></div></div>
        <div class="small muted" style="margin-top:10px">引脚数据来源：${Z.esc(D.source)}，由 ZCraft 开发者转录，<b>尚未经第二人逐项核对</b>。接线前请对照数据手册确认。</div>`,
      foot: null,
    });
    Z.$$('[data-n]', this.m.el).forEach((i) => { i.oninput = () => { this.need[i.dataset.n] = Math.max(0, +i.value || 0); this.run(); }; });
    Z.$$('[data-b]', this.m.el).forEach((i) => { i.onchange = () => { this.need[i.dataset.b] = i.checked; this.run(); }; });
    this.run();
  },

  run() {
    const used = this.wiring.map((w) => ({ pin: w.mcu_pin, what: w.device }));
    const r = ZPinPlan.plan(this.need, used);
    this.result = r;
    const box = Z.$('[data-res]', this.m.el);
    box.innerHTML = `
      ${r.errors.map((e) => `<div class="issue error">${Z.icon('xc')}<span>${Z.esc(e)}</span></div>`).join('')}
      ${r.assignments.length ? `<div class="sel-list"><table class="tbl small"><tr><th>引脚</th><th>脚位</th><th>功能</th><th>用途</th><th>模式</th><th>5V 容忍</th><th>说明</th></tr>${r.assignments.map((a) => `<tr><td><b>${a.pin}</b></td><td>${a.lqfp48 || ''}</td><td class="mono">${Z.esc(a.func)}${a.remap ? ' <span class="tag warn">重映射</span>' : ''}</td><td>${Z.esc(a.role)}</td><td>${Z.esc(a.mode_cn)}</td><td>${a.ft ? '是' : '<span class="muted">否</span>'}</td><td class="muted">${Z.esc(a.note)}</td></tr>`).join('')}</table></div>` : '<div class="empty small">左边填写需要的资源，这里会给出引脚分配。</div>'}
      ${r.notes.map((n) => `<div class="small" style="margin-top:6px">${Z.icon('bulb')} ${Z.esc(n)}</div>`).join('')}
      ${r.assignments.length ? `<details style="margin-top:8px"><summary class="small">初始化代码（标准库）</summary><pre class="code-pre"><code>${Z.esc(r.code)}</code></pre></details>
        <div class="row" style="margin-top:10px;gap:8px"><button class="btn sm" data-cp>${Z.icon('copy')}复制代码</button>${this.p ? `<button class="btn primary sm" data-apply>${Z.icon('plus')}写入「${Z.esc(this.p.name)}」的接线表</button>` : ''}<button class="btn sm" data-ai>${Z.icon('sparkles')}让 AI 按这个方案写代码</button></div>` : ''}`;
    const q = (s) => Z.$(s, box);
    if (q('[data-cp]')) q('[data-cp]').onclick = () => Z.copy(r.code, '已复制初始化代码');
    if (q('[data-apply]')) q('[data-apply]').onclick = async () => {
      const rows = r.assignments.map((a) => ({ mcu_pin: a.pin, device: a.role.replace(/（.*）/, ''), device_pin: a.func, note: 'ZCraft 引脚规划' + (a.remap ? '（重映射）' : '') }));
      const x = await Z.try('pins:apply', this.p.id, rows);
      if (x) { Z.toast(`已写入 ${x.added} 行接线${x.skipped ? `，${x.skipped} 个引脚已存在未覆盖` : ''}。外设名称可以在项目记忆里改成具体模块`, 'ok', 5000); this.m.close(); }
    };
    if (q('[data-ai]')) q('[data-ai]').onclick = async () => {
      const t = r.assignments.map((a) => `${a.pin} → ${a.func}（${a.role}，${a.mode_cn}）`).join('\n');
      this.m.close();
      Z.App.go('chat');
      await Z.Chat.newChat();
      const ta = Z.$('[data-input]', Z.Chat.el);
      ta.value = `请按下面的引脚分配（ZCraft 引脚规划，STM32F103C8T6）写初始化代码：\n${t}\n${r.notes.join('\n')}\n\n要实现的功能：`;
      Z.Chat.setInput(ta, ta.value);
      ta.focus();
    };
  },
};
