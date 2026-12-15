/* ================= 常用计算器 ================= */
'use strict';

Z.Tools = {
  el: null,
  tab: null,
  TABS: [['timer', '定时器 / PWM'], ['clock', 'STM32 时钟树'], ['baud', '串口波特率'], ['adc', 'ADC 换算'], ['res', '电阻计算'], ['base', '进制转换'], ['crc', '校验计算']],

  mount(container) {
    this.tab = this.tab || (this.TABS.some((t) => t[0] === Z.App.settings.toolsTab) ? Z.App.settings.toolsTab : 'timer');
    this.el = Z.html(`<div class="page"><div class="vpage">
      <div class="page-head"><h1>计算器</h1><span class="desc">嵌入式开发常用参数，结果点击即可复制</span><span class="grow"></span>
        <div class="seg" data-tabs>${this.orderedTabs().map(([k, n]) => `<button data-t="${k}" class="${k === this.tab ? 'on' : ''}">${this.favs().includes(k) ? '★ ' : ''}${n}</button>`).join('')}</div></div>
      <div class="page-body" data-body></div></div></div>`);
    container.appendChild(this.el);
    Z.$$('[data-tabs] button', this.el).forEach((b) => { b.onclick = () => { this.tab = b.dataset.t; Z.$$('[data-tabs] button', this.el).forEach((x) => x.classList.toggle('on', x === b)); this.render(); }; });
    this.el.addEventListener('click', (e) => { const c = e.target.closest('.copyable'); if (c) Z.copy(c.dataset.v || c.textContent.trim()); });
    this.render();
  },

  favs() { return (Z.App.settings.toolFavs || []).filter((k) => this.TABS.some((t) => t[0] === k)); },
  recent() { return (Z.App.settings.toolRecent || []).filter((k) => this.TABS.some((t) => t[0] === k)); },
  /** 收藏的在前，其余按原顺序 */
  orderedTabs() { const f = this.favs(); return [...this.TABS.filter((t) => f.includes(t[0])), ...this.TABS.filter((t) => !f.includes(t[0]))]; },
  remount() { const parent = this.el.parentNode; this.el.remove(); this.mount(parent); },

  layout(form, out) {
    const body = Z.$('[data-body]', this.el);
    body.innerHTML = `<div class="calc-grid"><div class="card calc-form">${form}</div><div class="card calc-out" data-out>${out || ''}</div></div>`;
    return body;
  },

  num(body, name) {
    const v = Z.$(`[name=${name}]`, body).value.trim().replace(/,/g, '');
    let n = parseFloat(v);
    if (/k$/i.test(v)) n *= 1e3;
    if (/m$/i.test(v) && !/mhz/i.test(v)) n *= 1e6;
    if (/mhz$/i.test(v)) n = parseFloat(v) * 1e6;
    return n;
  },

  render() {
    this[this.tab]();
    Z.App.saveSettings({ toolsTab: this.tab, toolRecent: [this.tab, ...this.recent().filter((k) => k !== this.tab)].slice(0, 5) });
    // 结果区通用操作：复制全部结果 / 交给 AI 解释（与 AI 工具使用同一套计算代码）
    const grid = Z.$('.calc-grid', this.el);
    if (grid && !Z.$('.calc-actions', this.el)) {
      const fav = this.favs().includes(this.tab);
      const bar = Z.html(`<div class="calc-actions"><button class="btn sm" data-cpall>${Z.icon('copy')}复制全部结果</button><button class="btn sm" data-askai>${Z.icon('sparkles')}交给 AI 解释</button><button class="btn sm" data-toproj>${Z.icon('save')}记入项目决策</button><button class="btn sm ghost" data-fav>${fav ? '★ 取消收藏' : '☆ 收藏'}</button><span class="small muted">点击单个数值可以只复制它</span></div>`);
      grid.after(bar);
      const summary = () => {
        const form = [...this.el.querySelectorAll('.calc-form label.field')].map((l) => { const i = l.querySelector('input,select'); return i && i.value ? `${l.childNodes[0].textContent.trim()}：${i.value}` : ''; }).filter(Boolean).join('\n');
        const out = (Z.$('[data-out]', this.el).innerText || '').replace(/\n{2,}/g, '\n').trim();
        return `【${this.TABS.find((t) => t[0] === this.tab)[1]}】\n输入：\n${form}\n\n结果：\n${out}`;
      };
      Z.$('[data-cpall]', bar).onclick = () => Z.copy(summary(), '已复制');
      Z.$('[data-fav]', bar).onclick = async () => {
        const f = this.favs();
        await Z.App.saveSettings({ toolFavs: f.includes(this.tab) ? f.filter((k) => k !== this.tab) : [...f, this.tab] });
        this.remount();
      };
      Z.$('[data-toproj]', bar).onclick = async () => {
        const p = Z.Chat.project && Z.Chat.project();
        if (!p) { Z.toast('先在对话页选择一个项目', 'warn'); return; }
        const name = this.TABS.find((t) => t[0] === this.tab)[1];
        const r = await Z.try('context:op', p.id, 'addDecision', { title: `${name}参数`, content: summary(), reason: '来自 ZCraft 计算器，用户手动记入' }).catch(() => null);
        if (r) Z.toast(`已记入「${p.name}」的项目决策，所有对话都能看到`, 'ok');
      };
      Z.$('[data-askai]', bar).onclick = async () => {
        const txt = summary();
        Z.App.go('chat');
        await Z.Chat.newChat();
        const ta = Z.$('[data-input]', Z.Chat.el);
        ta.value = `下面是 ZCraft 计算器的结果，请解释这些参数怎么用到代码里，并检查有没有不合理的地方：\n\n${txt}`;
        Z.Chat.setInput(ta, ta.value);
        ta.focus();
      };
    }
  },

  timer() {
    const body = this.layout(`
      <label class="field">定时器时钟 <span class="hint">STM32F103 一般为 72 MHz；F407 的 APB1 定时器为 84 MHz、APB2 为 168 MHz</span><input class="input mono" name="clk" value="72000000"></label>
      <label class="field">目标频率（Hz）<span class="hint">定时中断：1 Hz = 每秒 1 次；舵机 50 Hz；电机 PWM 常用 10k~20k Hz</span><input class="input mono" name="f" value="1000"></label>
      <label class="field">或者输入目标周期（ms，填了会覆盖频率）<input class="input mono" name="ms" placeholder="例如 500"></label>
      <label class="field">占空比（%，PWM 用）<input class="input mono" name="duty" value="50"></label>
      <div class="small muted">公式：频率 = 时钟 ÷ ((PSC + 1) × (ARR + 1))；比较值 CCR = (ARR + 1) × 占空比</div>`);
    const calc = () => {
      const clk = this.num(body, 'clk');
      let f = this.num(body, 'f');
      const ms = this.num(body, 'ms');
      if (ms > 0) f = 1000 / ms;
      const duty = this.num(body, 'duty') || 0;
      const r = ZCalc.timer(clk, f);
      const out = Z.$('[data-out]', body);
      if (!r.length) { out.innerHTML = '<div class="empty">参数无法实现，请检查时钟和频率</div>'; return; }
      const b = r[0];
      const ccr = Math.round((b.arr + 1) * duty / 100);
      out.innerHTML = `<div class="small muted">推荐参数</div>
        <div class="row" style="gap:28px;margin:6px 0 14px"><div><div class="small muted">PSC 预分频</div><div class="big-num copyable">${b.psc}</div></div><div><div class="small muted">ARR 自动重装</div><div class="big-num copyable">${b.arr}</div></div><div><div class="small muted">CCR（${duty}%）</div><div class="big-num copyable">${ccr}</div></div></div>
        <div class="result-line"><span>实际频率</span><b>${b.freq.toFixed(4)} Hz（误差 ${b.err.toFixed(4)}%）</b></div>
        <div class="result-line"><span>计数分辨率</span><b>${b.resolution} 级（占空比最小步进 ${(100 / b.resolution).toFixed(3)}%）</b></div>
        <div class="result-line"><span>HAL 代码</span><b class="copyable" data-v="htim.Init.Prescaler = ${b.psc};\nhtim.Init.Period = ${b.arr};">Prescaler = ${b.psc}; Period = ${b.arr};</b></div>
        <div class="result-line"><span>标准库代码</span><b class="copyable" data-v="TIM_TimeBaseStructure.TIM_Prescaler = ${b.psc};\nTIM_TimeBaseStructure.TIM_Period = ${b.arr};">TIM_Prescaler = ${b.psc}; TIM_Period = ${b.arr};</b></div>
        <div class="small muted" style="margin:16px 0 6px">其它可选组合</div>
        <table><tr><th>PSC</th><th>ARR</th><th>实际频率</th><th>误差</th></tr>${r.slice(1, 7).map((x) => `<tr><td class="mono copyable">${x.psc}</td><td class="mono copyable">${x.arr}</td><td class="mono">${x.freq.toFixed(3)} Hz</td><td class="mono">${x.err.toFixed(4)}%</td></tr>`).join('')}</table>`;
    };
    body.oninput = Z.debounce(calc, 150);
    calc();
  },

  baud() {
    const body = this.layout(`
      <div class="seg" data-m><button data-v="stm32" class="on">STM32</button><button data-v="c51">51 单片机</button></div>
      <label class="field" data-l1>串口时钟 PCLK（Hz）<span class="hint">F103：USART1 在 APB2 = 72 MHz，USART2/3 在 APB1 = 36 MHz</span><input class="input mono" name="clk" value="72000000"></label>
      <label class="field">波特率<select class="input" name="baud">${[2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600].map((b) => `<option ${b === 115200 ? 'selected' : ''}>${b}</option>`).join('')}</select></label>
      <div class="hidden col" data-c51opt><label class="check"><input type="checkbox" name="smod">SMOD = 1（波特率加倍）</label><label class="check"><input type="checkbox" name="t1">1T 模式（STC8 / STC15 等新系列）</label>
        <div class="small muted">传统 51 推荐晶振 11.0592 MHz，才能得到零误差的标准波特率</div></div>`);
    let mode = 'stm32';
    Z.$$('[data-m] button', body).forEach((b) => {
      b.onclick = () => {
        mode = b.dataset.v;
        Z.$$('[data-m] button', body).forEach((x) => x.classList.toggle('on', x === b));
        Z.$('[data-c51opt]', body).classList.toggle('hidden', mode !== 'c51');
        Z.$('[name=clk]', body).value = mode === 'c51' ? '11059200' : '72000000';
        Z.$('[name=baud]', body).value = mode === 'c51' ? '9600' : '115200';
        Z.$('[data-l1]', body).firstChild.textContent = mode === 'c51' ? '晶振频率（Hz）' : '串口时钟 PCLK（Hz）';
        calc();
      };
    });
    const calc = () => {
      const clk = this.num(body, 'clk');
      const baud = Number(Z.$('[name=baud]', body).value);
      const out = Z.$('[data-out]', body);
      const bad = (e) => (Math.abs(e) > 2.5 ? '<span class="tag bad">误差过大，通信会出错</span>' : Math.abs(e) > 1 ? '<span class="tag warn">误差偏大</span>' : '<span class="tag ok">可以正常通信</span>');
      if (mode === 'stm32') {
        const r = ZCalc.stm32Baud(clk, baud);
        out.innerHTML = `<div class="small muted">USART_BRR</div><div class="big-num copyable">${r.brr}</div>
          <div class="result-line"><span>整数部分 / 小数部分</span><b>${r.mantissa} / ${r.fraction}</b></div>
          <div class="result-line"><span>实际波特率</span><b>${r.actual.toFixed(1)}</b></div>
          <div class="result-line"><span>误差</span><b>${r.err.toFixed(3)}% ${bad(r.err)}</b></div>
          <p class="small muted">使用标准库或 HAL 时直接写波特率即可，库函数会自动计算 BRR；这里用于检查时钟配置错误导致的乱码。</p>`;
      } else {
        const r = ZCalc.c51Baud(clk, baud, Z.$('[name=smod]', body).checked, Z.$('[name=t1]', body).checked);
        if (!r.ok) { out.innerHTML = '<div class="empty">该晶振下无法用定时器 1 方式 2 产生这个波特率</div>'; return; }
        out.innerHTML = `<div class="small muted">TH1 = TL1 =</div><div class="big-num copyable">${r.th1}</div>
          <div class="result-line"><span>实际波特率</span><b>${r.actual.toFixed(1)}</b></div>
          <div class="result-line"><span>误差</span><b>${r.err.toFixed(3)}% ${bad(r.err)}</b></div>
          <div class="result-line"><span>初始化代码</span><b class="copyable" data-v="SCON = 0x50;\nTMOD &= 0x0F; TMOD |= 0x20;\nTH1 = ${r.th1}; TL1 = ${r.th1};\n${Z.$('[name=smod]', body).checked ? 'PCON |= 0x80;\n' : ''}TR1 = 1;">点击复制</b></div>`;
      }
    };
    body.oninput = Z.debounce(calc, 150);
    body.onchange = calc;
    calc();
  },

  clock() {
    const body = this.layout(`
      <div class="small muted">STM32F101 / F102 / F103（不含 F105 / F107），依据参考手册 RM0008 第 7 章</div>
      <div class="row"><label class="field grow">系统时钟来源<select class="input" name="src"><option value="pll" selected>PLL</option><option value="hse">HSE 直接</option><option value="hsi">HSI 8 MHz</option></select></label>
      <label class="field grow">PLL 输入<select class="input" name="psrc"><option value="hse" selected>HSE</option><option value="hse_div2">HSE / 2</option><option value="hsi_div2">HSI / 2（4 MHz）</option></select></label></div>
      <div class="row"><label class="field grow">HSE 晶振（MHz）<input class="input mono" name="hse" value="8"></label>
      <label class="field grow">PLL 倍频<select class="input" name="mul"><option value="2">× 2</option><option value="3">× 3</option><option value="4">× 4</option><option value="5">× 5</option><option value="6">× 6</option><option value="7">× 7</option><option value="8">× 8</option><option value="9" selected>× 9</option><option value="10">× 10</option><option value="11">× 11</option><option value="12">× 12</option><option value="13">× 13</option><option value="14">× 14</option><option value="15">× 15</option><option value="16">× 16</option></select></label></div>
      <div class="row"><label class="field grow">AHB 分频<select class="input" name="ahb"><option value="1" selected>/ 1</option><option value="2">/ 2</option><option value="4">/ 4</option><option value="8">/ 8</option><option value="16">/ 16</option><option value="64">/ 64</option><option value="128">/ 128</option><option value="256">/ 256</option><option value="512">/ 512</option></select></label>
      <label class="field grow">APB1 分频<select class="input" name="apb1"><option value="1">/ 1</option><option value="2" selected>/ 2</option><option value="4">/ 4</option><option value="8">/ 8</option><option value="16">/ 16</option></select></label>
      <label class="field grow">APB2 分频<select class="input" name="apb2"><option value="1" selected>/ 1</option><option value="2">/ 2</option><option value="4">/ 4</option><option value="8">/ 8</option><option value="16">/ 16</option></select></label></div>
      <div class="row"><label class="field grow">ADC 分频<select class="input" name="adc"><option value="2">/ 2</option><option value="4">/ 4</option><option value="6" selected>/ 6</option><option value="8">/ 8</option></select></label>
      <label class="field grow">USB 分频<select class="input" name="usb"><option value="1.5" selected>/ 1.5</option><option value="1">/ 1</option></select></label></div>
      <label class="check"><input type="checkbox" name="needusb"> 要用 USB（需要 48 MHz）</label>`);
    const v = (n) => Z.$(`[name=${n}]`, body).value;
    const calc = () => {
      const r = ZCalc.stm32f1Clock({ sysclk_src: v('src'), pll_src: v('psrc'), hse_hz: this.num(body, 'hse') * 1e6, pllmul: +v('mul'), ahb_div: +v('ahb'), apb1_div: +v('apb1'), apb2_div: +v('apb2'), adc_div: +v('adc'), usb_div: +v('usb'), need_usb: Z.$('[name=needusb]', body).checked });
      const m = r.mhz;
      const line = (k, val, tip) => `<div class="result-line"><span>${k}${tip ? ` <span class="hint">${tip}</span>` : ''}</span><b class="copyable" data-v="${val * 1e6}">${val} MHz</b></div>`;
      Z.$('[data-out]', body).innerHTML = `<div class="small muted">SYSCLK 系统时钟</div><div class="big-num copyable">${m.sysclk} MHz</div>
        ${r.errors.map((e) => `<div class="calc-msg bad">${Z.icon('alert')}${Z.esc(e)}</div>`).join('')}
        ${line('HCLK（AHB）', m.hclk)}${line('PCLK1（APB1）', m.pclk1, 'USART2/3、I2C、SPI2')}${line('PCLK2（APB2）', m.pclk2, 'USART1、SPI1、GPIO、ADC')}
        ${line('TIM2~TIM7 时钟', m.tim_apb1, '算 PSC/ARR 用这个')}${line('TIM1 / TIM8 时钟', m.tim_apb2)}${line('ADC 时钟', m.adc, '≤ 14 MHz')}
        ${m.usb != null ? line('USB 时钟', m.usb, '需要 48 MHz') : ''}
        <div class="result-line"><span>Flash 等待周期</span><b>${r.flash_latency}</b></div>
        ${r.warnings.map((w) => `<div class="calc-msg">${Z.icon('info')}${Z.esc(w)}</div>`).join('')}`;
    };
    body.oninput = Z.debounce(calc, 120);
    body.onchange = calc;
    calc();
  },

  adc() {
    const body = this.layout(`
      <label class="field">ADC 读数<input class="input mono" name="raw" value="2048"></label>
      <label class="field">分辨率<select class="input" name="bits"><option value="12">12 位（STM32 / ESP32）</option><option value="10">10 位（Arduino / STC8）</option><option value="8">8 位</option><option value="16">16 位</option></select></label>
      <label class="field">参考电压（V）<input class="input mono" name="vref" value="3.3"></label>
      <label class="field">外部分压比 <span class="hint">例如用 10k + 10k 分压测 6.6V，填 2；没有分压填 1</span><input class="input mono" name="div" value="1"></label>`);
    const calc = () => {
      const r = ZCalc.adc(this.num(body, 'raw'), Number(Z.$('[name=bits]', body).value), this.num(body, 'vref'), this.num(body, 'div') || 1);
      Z.$('[data-out]', body).innerHTML = `<div class="small muted">被测电压</div><div class="big-num copyable">${r.input.toFixed(4)} V</div>
        <div class="result-line"><span>ADC 引脚电压</span><b>${r.voltage.toFixed(4)} V</b></div>
        <div class="result-line"><span>每一个数字代表</span><b>${(r.lsb * 1000).toFixed(3)} mV</b></div>
        <div class="result-line"><span>换算公式</span><b class="copyable">V = raw × ${Z.$('[name=vref]', body).value} / ${Math.pow(2, Number(Z.$('[name=bits]', body).value)) - 1}${(this.num(body, 'div') || 1) !== 1 ? ' × ' + this.num(body, 'div') : ''}</b></div>`;
    };
    body.oninput = Z.debounce(calc, 120);
    body.onchange = calc;
    calc();
  },

  res() {
    const body = this.layout(`
      <div class="small" style="font-weight:600">LED 限流电阻</div>
      <div class="row"><label class="field grow">电源电压 V<input class="input mono" name="vcc" value="3.3"></label><label class="field grow">LED 压降 V<input class="input mono" name="vf" value="2.0"></label><label class="field grow">电流 mA<input class="input mono" name="ma" value="5"></label></div>
      <div class="small muted">压降参考：红 / 黄 约 2.0 V，绿约 2.2 V（高亮绿 3.0 V），蓝 / 白约 3.0 V</div>
      <div class="small" style="font-weight:600;margin-top:10px">电阻分压</div>
      <div class="row"><label class="field grow">输入电压 V<input class="input mono" name="vin" value="5"></label><label class="field grow">R1（上）Ω<input class="input mono" name="r1" value="1000"></label><label class="field grow">R2（下）Ω<input class="input mono" name="r2" value="2000"></label></div>`);
    const calc = () => {
      const l = ZCalc.ledResistor(this.num(body, 'vcc'), this.num(body, 'vf'), this.num(body, 'ma'));
      const vout = ZCalc.divider(this.num(body, 'vin'), this.num(body, 'r1'), this.num(body, 'r2'));
      const fmtR = (r) => (r >= 1e3 ? (r / 1e3).toFixed(r >= 1e4 ? 0 : 1) + ' kΩ' : r.toFixed(0) + ' Ω');
      Z.$('[data-out]', body).innerHTML = `<div class="small muted">LED 限流电阻（取标准值）</div><div class="big-num copyable">${isFinite(l.standard) && l.standard > 0 ? fmtR(l.standard) : '—'}</div>
        <div class="result-line"><span>计算值</span><b>${isFinite(l.exact) ? l.exact.toFixed(1) + ' Ω' : '—'}</b></div>
        <div class="result-line"><span>电阻功耗</span><b>${isFinite(l.power_mw) ? l.power_mw.toFixed(2) + ' mW' : '—'}</b></div>
        <div class="small muted" style="margin:18px 0 0">分压输出</div><div class="big-num copyable">${isFinite(vout) ? vout.toFixed(3) + ' V' : '—'}</div>
        <div class="result-line"><span>公式</span><b>Vout = Vin × R2 / (R1 + R2)</b></div>
        <p class="small muted">5 V 信号接 3.3 V 单片机：R1 = 1 kΩ、R2 = 2 kΩ 得到约 3.33 V。</p>`;
    };
    body.oninput = Z.debounce(calc, 120);
    calc();
  },

  base() {
    const body = this.layout(`
      <label class="field">十进制<input class="input mono" data-b="10" value="255"></label>
      <label class="field">十六进制<input class="input mono" data-b="16"></label>
      <label class="field">二进制<input class="input mono" data-b="2"></label>
      <label class="field">八进制<input class="input mono" data-b="8"></label>
      <div class="small muted">输入任意一栏，其它自动换算；支持负数显示为 32 位补码</div>`,
    '<div data-bits></div>');
    const ins = Z.$$('[data-b]', body);
    const upd = (src) => {
      const b = Number(src.dataset.b);
      const v = src.value.trim().replace(/^0x|^0b/i, '').replace(/[\s_]/g, '');
      let n = parseInt(v, b);
      if (!v || isNaN(n)) return;
      if (b === 10 && n < 0) n = n >>> 0;
      for (const i of ins) {
        if (i === src) continue;
        const ib = Number(i.dataset.b);
        let s = n.toString(ib).toUpperCase();
        if (ib === 2) s = s.padStart(Math.ceil(s.length / 8) * 8, '0').replace(/(.{4})(?=.)/g, '$1 ');
        i.value = ib === 16 ? '0x' + s : s;
      }
      const bits = n.toString(2).padStart(n > 0xFFFF ? 32 : n > 0xFF ? 16 : 8, '0');
      Z.$('[data-bits]', body).innerHTML = `<div class="small muted" style="margin-bottom:10px">每一位（高位在左，便于对照寄存器）</div>
        <div style="display:grid;grid-template-columns:repeat(${Math.min(16, bits.length)},1fr);gap:4px">${bits.split('').map((c, i) => `<div style="text-align:center;border:1px solid var(--line);border-radius:6px;padding:4px 0;${c === '1' ? 'background:var(--brand-soft);color:var(--brand);font-weight:700' : ''}"><div class="mono">${c}</div><div style="font-size:10px" class="muted">${bits.length - 1 - i}</div></div>`).join('')}</div>`;
    };
    ins.forEach((i) => { i.oninput = () => upd(i); });
    upd(ins[0]);
  },

  crc() {
    const body = this.layout(`
      <label class="field">数据 <span class="hint">HEX 用空格分隔（如 01 03 00 00 00 0A），否则按文本计算</span><textarea class="input mono" name="d" rows="5">01 03 00 00 00 0A</textarea></label>
      <div class="small muted">Modbus RTU 帧尾的 CRC 是低字节在前</div>`);
    const calc = () => {
      const r = ZCalc.checksums(Z.$('[name=d]', body).value);
      Z.$('[data-out]', body).innerHTML = `<div class="small muted">共 ${r.bytes} 字节</div>
        ${[['累加和（8 位）', r.sum8], ['异或校验', r.xor8], ['CRC-8', r.crc8], ['CRC-16/MODBUS', r.crc16_modbus], ['CRC-16/CCITT-FALSE', r.crc16_ccitt], ['CRC-32', r.crc32]]
          .map(([k, v]) => `<div class="result-line"><span>${k}</span><b class="copyable" data-v="${v.split('（')[0]}">${v}</b></div>`).join('')}`;
    };
    body.oninput = Z.debounce(calc, 150);
    calc();
  },
};
