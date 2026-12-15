/* ================= 项目档案（新建 / 编辑） ================= */
'use strict';

Z.Project = {
  IDES: ['Keil MDK（STM32 / GD32）', 'Keil C51（51 单片机）', 'Arduino IDE', 'PlatformIO', 'ESP-IDF', 'MounRiver Studio（CH32）', 'STM32CubeIDE', '其他'],

  ideFor(chip) {
    if (!chip) return '';
    if (/C51/.test(chip.ide)) return 'Keil C51（51 单片机）';
    if (/Keil MDK/.test(chip.ide)) return 'Keil MDK（STM32 / GD32）';
    if (/MounRiver/.test(chip.ide)) return 'MounRiver Studio（CH32）';
    if (/Arduino/.test(chip.ide)) return 'Arduino IDE';
    return '其他';
  },

  /** 打开项目向导；existing 为编辑已有项目 */
  /** 各 EDA 软件导出网表的教程（新建项目第 2 步"导入原理图网表"时显示） */
  NETLIST_GUIDES: [
    { id: 'lceda-pro', name: '嘉立创 EDA 专业版', steps: [
      '打开工程的原理图。',
      '顶部菜单 <b>「文件」→「导出」→「网表」</b>（也可以直接点顶部菜单 <b>「导出」→「网表」</b>）。',
      '弹窗里 <b>网表类型选「PADS」</b>（推荐）或「Protel2」；范围选你的原理图（多张图纸的工程选整个工程）。',
      '点导出，保存得到 <code>.asc</code>（PADS）或 <code>.net</code>（Protel2）文件，回到 ZCraft 选择这个文件。',
    ], warn: '不要选「嘉立创EDA专业版（.enet）」或「Allegro（.tel）」，ZCraft 暂时读不了这两种。', src: '依据嘉立创 EDA 专业版官方文档' },
    { id: 'lceda-std', name: '嘉立创 EDA 标准版', steps: [
      '打开原理图，在顶部菜单「文件」或「导出」里找到 <b>「网表」</b>。',
      '格式选 <b>PADS</b>，或 <b>Altium Designer / Protel</b>。',
      '保存后回到 ZCraft 选择这个文件。',
      '如果你的版本里找不到导出网表：用 <b>嘉立创 EDA 专业版</b> 导入这个标准版工程，再按「专业版」页签的步骤导出。',
    ], warn: '标准版不同版本的菜单位置不完全一样，以上是大致位置；找不到时请用专业版导出。', src: '标准版没有找到官方的网表导出说明，菜单位置请以软件为准' },
    { id: 'ad', name: 'Altium Designer', steps: [
      '打开工程（<code>.PrjPcb</code>），再打开其中任意一张原理图。',
      '菜单 <b>「Design 设计」→「Netlist For Project 工程的网络表」→「Protel」</b>。',
      '生成的文件在工程文件夹下的 <b>「Project Outputs for 工程名」</b> 文件夹里，文件名是 <code>工程名.NET</code>；Projects 面板的 Generated → Netlist Files 下也能看到。',
      '回到 ZCraft 选择这个 <code>.NET</code> 文件。',
    ], warn: '多张图纸的工程请用「Netlist For Project」，不要用只导出当前图纸的「Netlist For Document」。中文界面的菜单名称可能略有不同。', src: '依据 Altium 官方文档' },
    { id: 'kicad', name: 'KiCad', steps: [
      '打开原理图编辑器。',
      '菜单 <b>「文件」→「导出」→「网表…」</b>，格式选 <b>KiCad</b>，导出 <code>.net</code> 文件。',
      '也可以用命令行：<code>kicad-cli sch export netlist 工程名.kicad_sch</code>。',
      '回到 ZCraft 选择这个 <code>.net</code> 文件。',
    ], warn: 'KiCad 网表自带引脚名（如 PA9），读出来最准。', src: '依据 KiCad 官方文档' },
  ],

  netlistGuide(onPick) {
    const G = this.NETLIST_GUIDES;
    const last = (Z.App.settings && Z.App.settings.netlistEda) || 'lceda-pro';
    const m = Z.modal({ title: '导入原理图网表', cls: 'wide', body: '<div></div>', foot: '<div></div>' });
    const body = Z.html(`<div>
      <p class="small muted" style="margin-top:0">网表是原理图里所有连线的文本清单，导出后 ZCraft 会读出主控每个引脚接了什么，<b>不用一根一根手打</b>，也不会认错。</p>
      <div class="seg" data-tabs style="margin-bottom:12px">${G.map((g) => `<button data-t="${g.id}">${g.name}</button>`).join('')}</div>
      <div data-g></div>
      <div class="hw-sec" style="margin-top:14px"><h4>${Z.icon('bulb')}导出前的小建议</h4>
        <div class="small muted" style="line-height:1.8">· 给重要的网络起名（如 OLED_SCL、KEY1），接线表会更好读；没起名的网络会显示成"接 J1（OLED）3 脚"。<br>· 元件要有位号（U1、R3 等），否则 EDA 可能导出失败。<br>· 引脚名优先用网表自带的；没有时用电脑上 STM32CubeMX 的芯片数据库，或内置的 STM32F103C8T6 引脚表；都没有时会只显示引脚号，请手动补上。</div></div>
    </div>`);
    m.body.firstChild.replaceWith(body);
    const show = (id) => {
      const g = G.find((x) => x.id === id) || G[0];
      Z.$$('[data-t]', body).forEach((b) => b.classList.toggle('on', b.dataset.t === g.id));
      Z.$('[data-g]', body).innerHTML = `<ol class="guide-steps">${g.steps.map((x) => `<li>${x}</li>`).join('')}</ol>
        ${g.warn ? `<div class="issue warning" style="margin-top:8px">${Z.icon('alert')}<span>${g.warn}</span></div>` : ''}
        <div class="small muted" style="margin-top:6px">${Z.esc(g.src)}</div>`;
      Z.App.saveSettings({ netlistEda: g.id });
    };
    Z.$$('[data-t]', body).forEach((b) => { b.onclick = () => show(b.dataset.t); });
    show(last);
    m.foot.innerHTML = `<span class="small muted grow">支持 PADS（.asc）、Protel / Protel2（.net / .NET）、KiCad（.net）</span><button class="btn" data-c>取消</button><button class="btn primary" data-ok>${Z.icon('file')}选择网表文件</button>`;
    Z.$('[data-c]', m.foot).onclick = () => m.close();
    Z.$('[data-ok]', m.foot).onclick = () => { m.close(); onPick(); };
  },

  async open(existing) {
    const chips = await Z.call('kb:chips');
    const p = existing ? JSON.parse(JSON.stringify(existing)) : { name: '', path: '', mcu: '', ide: '', board: '', goal: '', wiring: [], wiringNotes: '' };
    if (!p.wiring) p.wiring = [];
    let step = 1;
    const m = Z.modal({ title: existing ? '编辑项目档案' : '新建项目', cls: 'wide', body: '<div></div>', foot: '<div></div>' });
    const body = m.body;
    const foot = m.foot;

    const renderStep = () => {
      body.innerHTML = `<div class="steps">${[1, 2, 3].map((i) => `<div class="${i <= step ? 'on' : ''}"></div>`).join('')}</div>`;
      if (step === 1) step1();
      else if (step === 2) step2();
      else step3();
    };

    /* ---------- 第 1 步：基本信息 ---------- */
    const step1 = () => {
      const el = Z.html(`<div>
        <p class="muted small" style="margin:0 0 14px">告诉 ZCraft 你在做什么项目、用什么芯片，AI 写代码时就会按你的硬件来。所有资料只保存在你的电脑上。${existing ? '' : ' 还没有工程？<button class="link" data-tpl>从模板新建一个</button>'}</p>
        <div class="form-grid">
          <label class="field full">项目文件夹 <span class="hint">选择已有的 Keil 工程文件夹，或者新建一个空文件夹</span>
            <div class="row"><input class="input" name="path" placeholder="点击右侧按钮选择" readonly><button class="btn" data-pick>${Z.icon('folder')}选择文件夹</button></div>
          </label>
          <div class="detect-box full hidden" data-detect></div>
          <label class="field">项目名称<input class="input" name="name" placeholder="例如：智能避障小车"></label>
          <label class="field">主控芯片 / 开发板 <span class="muted small">（选填，不知道可以先空着，AI 用到时会问你）</span><input class="input" name="mcu" placeholder="例如：STM32F103C8T6" list="zc-chips">
            <datalist id="zc-chips">${chips.map((c) => `<option value="${Z.esc(c.name)}">`).join('')}</datalist>
          </label>
          <div class="full"><span class="small muted">常用：</span><span class="chip-suggest" style="display:inline-flex">${chips.slice(0, 12).map((c) => `<button data-chip="${c.id}">${Z.esc(c.name.split('（')[0])}</button>`).join('')}</span></div>
          <label class="field">开发环境<select class="input" name="ide"><option value="">请选择</option>${this.IDES.map((i) => `<option>${i}</option>`).join('')}</select></label>
          <label class="field">编译方式<select class="input" name="buildBackend" title="自动：有 Keil 工程且装了 Keil 时用 Keil，否则 STM32 / GD32 用内置 GCC（51 / Arduino / ESP32 有各自的编译工具）"><option value="auto">自动选择</option><option value="keil">Keil</option><option value="gcc">GCC（不需要 Keil：STM32F0 / F1 / F4 / G0、GD32）</option></select></label>
          <label class="field">Arduino / ESP32 板子（选填）<select class="input" name="arduinoFqbn" title="按主控自动判断；国产 CH340 版 Nano 上传失败时选“Nano（旧版 Bootloader）”"><option value="">按主控自动判断</option><option value="arduino:avr:uno">Arduino Uno</option><option value="arduino:avr:nano:cpu=atmega328">Arduino Nano</option><option value="arduino:avr:nano:cpu=atmega328old">Arduino Nano（旧版 Bootloader）</option><option value="arduino:avr:mega:cpu=atmega2560">Arduino Mega 2560</option><option value="arduino:avr:pro:cpu=16MHzatmega328">Arduino Pro Mini 5V</option><option value="esp32:esp32:esp32">ESP32</option><option value="esp32:esp32:esp32s3">ESP32-S3</option><option value="esp32:esp32:esp32c3">ESP32-C3</option></select></label>
          <label class="field">调试器<select class="input" name="debugProbe" title="下载程序和在线调试用的调试器"><option value="stlink">ST-Link</option><option value="cmsis-dap">DAP-Link（CMSIS-DAP）</option><option value="jlink">J-Link</option></select></label>
          <label class="field check-field" title="CKS32、APM32 等国产 F103 兼容芯片的 IDCODE 和 ST 不同，下载 / 调试报 IDCODE 不对时开启（GD32 会自动处理）"><span><input type="checkbox" name="flashCompat"> 兼容国产 F103 芯片（CKS32 / APM32 等）</span></label>
          <label class="field">开发板（选填）<input class="input" name="board" placeholder="例如：正点原子精英板 / 最小系统板"></label>
          <label class="field full">项目要实现的功能<textarea class="input" name="goal" rows="3" placeholder="例如：用超声波测距，距离小于 20cm 时小车停止并蜂鸣器报警，OLED 显示距离"></textarea></label>
        </div></div>`);
      body.appendChild(el);
      const f = (n) => Z.$(`[name=${n}]`, el);
      ['path', 'name', 'mcu', 'ide', 'board', 'goal'].forEach((k) => { f(k).value = p[k] || ''; });
      f('buildBackend').value = p.buildBackend || 'auto';
      f('arduinoFqbn').value = p.arduinoFqbn || '';
      f('debugProbe').value = p.debugProbe || 'stlink';
      f('flashCompat').checked = !!p.flashCompat;
      const sync = () => { ['name', 'mcu', 'ide', 'board', 'goal', 'buildBackend', 'arduinoFqbn', 'debugProbe'].forEach((k) => { p[k] = f(k).value.trim(); }); p.flashCompat = f('flashCompat').checked; };
      el.addEventListener('change', sync);
      el.addEventListener('input', sync);
      f('mcu').addEventListener('change', async () => {
        const c = await Z.call('kb:find', f('mcu').value);
        if (c && !f('ide').value) f('ide').value = this.ideFor(c);
        sync();
      });
      Z.$$('[data-chip]', el).forEach((b) => {
        b.onclick = () => {
          const c = chips.find((x) => x.id === b.dataset.chip);
          f('mcu').value = c.name.split('（')[0];
          f('ide').value = this.ideFor(c);
          sync();
        };
      });
      const tplBtn = Z.$('[data-tpl]', el);
      if (tplBtn) tplBtn.onclick = () => { m.close(); Z.Templates.open({ onCreated: (r, proj) => { if (proj && Z.Chat.selectProject) Z.Chat.selectProject(proj.id, true); } }); };
      Z.$('[data-pick]', el).onclick = async () => {
        const dir = await Z.call('dialog:pickFolder', '选择项目文件夹');
        if (!dir) return;
        p.path = dir;
        f('path').value = dir;
        if (!f('name').value) f('name').value = dir.split(/[\\/]/).pop();
        const d = await Z.call('projects:detect', dir);
        const box = Z.$('[data-detect]', el);
        const found = [];
        if (d.keil.length) { found.push(`Keil 工程：${d.keil[0].split(/[\\/]/).pop()}`); p.keilProject = d.keil[0]; }
        if (d.device) found.push(`芯片：${d.device}`);
        if (d.ide) found.push(`开发环境：${d.ide}`);
        found.push(...d.hints);
        if (found.length || (d.project_evidence && d.project_evidence.evidence.length)) {
          box.classList.remove('hidden');
          const pe = d.project_evidence || { evidence: [] };
          if (pe.mcu && !d.device) found.push(`芯片：${pe.mcu}`);
          if (pe.frameworks && pe.frameworks.length) found.push(`工程类型：${pe.frameworks.join('、')}`);
          box.innerHTML = `${Z.icon('sparkles')}<div class="grow small">已自动识别 —— ${found.map(Z.esc).join('；')}${pe.ecosystem ? `<br>芯片生态：<b>${Z.esc(pe.ecosystem.name)}</b>` : ''}${pe.needs_confirm && pe.reason ? `<br><span style="color:var(--warn)">${Z.esc(pe.reason)}</span>` : ''}</div>`;
          if (!f('mcu').value && (d.device || (!pe.needs_confirm && pe.mcu))) f('mcu').value = d.device || pe.mcu;
          else if (!f('mcu').value && pe.mcu) { f('mcu').placeholder = `可能是 ${pe.mcu}，请确认后填写`; }
          if (!f('ide').value) {
            if (d.ide === 'Keil') f('ide').value = /^(STC|AT89|8051)/i.test(d.device) ? 'Keil C51（51 单片机）' : 'Keil MDK（STM32 / GD32）';
            else if (d.ide === 'PlatformIO') f('ide').value = 'PlatformIO';
            else if (d.ide === 'Arduino') f('ide').value = 'Arduino IDE';
          }
        } else {
          box.classList.remove('hidden');
          box.innerHTML = `${Z.icon('info')}<div class="grow small muted">这是一个新文件夹。可以让 AI 帮你在这里创建工程，或者先用 Keil 建好工程再回来。</div>`;
        }
        sync();
      };
      // 渐进建项目（任务书 006）：只要选好文件夹就能开始；主控、接线等在任务需要时再问。想提前填完整档案的，继续"下一步"
      foot.innerHTML = `<button class="btn" data-c>取消</button><span class="grow"></span>${existing ? '' : '<button class="btn" data-quick title="只用文件夹创建项目，主控和接线以后在对话里需要时再补充">直接开始</button>'}<button class="btn primary" data-n>${existing ? '下一步：接线表' : '继续填写接线表（可选）'}</button>`;
      Z.$('[data-c]', foot).onclick = () => m.close();
      const need = () => {
        sync();
        if (!p.path) { Z.toast('请先选择项目文件夹', 'warn'); return false; }
        if (!p.name) p.name = p.path.split(/[\\/]/).filter(Boolean).pop() || '新项目';
        return true;
      };
      const q = Z.$('[data-quick]', foot);
      if (q) q.onclick = async () => {
        if (!need()) return;
        const saved = await Z.try('projects:save', p);
        if (!saved) return;
        m.close();
        Z.toast(p.mcu ? '项目已创建' : '项目已创建：主控型号和接线不用现在填，AI 需要时会在对话里问你', 'ok', 5000);
        await Z.App.reloadProjects();
        Z.Chat.selectProject(saved.id, true);
      };
      Z.$('[data-n]', foot).onclick = () => {
        if (!need()) return;
        step = 2;
        renderStep();
      };
    };

    /* ---------- 第 2 步：接线表 ---------- */
    const step2 = () => {
      const el = Z.html(`<div>
        <div class="wire-src">
          <div class="small muted" style="margin-bottom:8px">接线表告诉 AI "主控哪个引脚接了什么"。不用手打，选一种方式自动读取；<b>也可以先跳过</b>，AI 写代码需要某个引脚时会在对话里问你，回答后自动记进来。</div>
          <div class="wire-src-btns">
            <button class="btn" data-src="netlist" title="嘉立创 EDA / Altium Designer 导出的网表，最准确">${Z.icon('file')}<span><b>导入原理图网表</b><small>嘉立创 EDA / AD，最准确</small></span></button>
            <button class="btn" data-src="project" title="读取 CubeMX 的 .ioc 和代码里的 GPIO 初始化">${Z.icon('folder')}<span><b>从工程读取</b><small>CubeMX 配置 / 代码</small></span></button>
            <button class="btn" data-src="board" title="开发板上焊好的 LED、按键、串口等">${Z.icon('cpu')}<span><b>选开发板</b><small>板载 LED、按键、串口</small></span></button>
            <button class="btn" data-up title="识别电路图图片或接线照片，结果需要逐条核对">${Z.icon('image')}<span><b>识别图片</b><small>照片 / 截图，需核对</small></span></button>
          </div>
          <input type="file" accept=".net,.NET,.asc,.ASC,.txt,.xml,.cir,.pdf,.PDF" class="hidden" data-netfile>
          <input type="file" accept="image/*" class="hidden" data-file>
          <div data-boardpick></div>
        </div>
        <div data-vstate></div>
        <table class="wire-table"><thead><tr><th style="width:22%">主控引脚</th><th style="width:24%">外设 / 模块</th><th style="width:18%">外设引脚</th><th>说明</th><th style="width:36px"></th></tr></thead><tbody></tbody></table>
        <button class="btn sm" data-add style="margin-top:4px">${Z.icon('plus')}添加一行</button>
        <label class="field" style="margin-top:14px">补充说明（供电、电平、其它注意事项）<textarea class="input" rows="2" data-notes placeholder="例如：电机驱动单独 7.4V 锂电池供电，与单片机共地"></textarea></label>
        <div class="hw-sec" style="margin-top:12px"><h4>${Z.icon('shield')}接线检查</h4><div data-check class="small muted">填写后自动检查</div></div>
      </div>`);
      body.appendChild(el);
      const tbody = Z.$('tbody', el);
      const check = Z.debounce(async () => {
        const c = await Z.call('kb:find', p.mcu);
        const r = await Z.call('projects:wiringCheck', { ...p, chipId: c ? c.id : '' });
        Z.$('[data-check]', el).innerHTML = r.issues.length
          ? r.issues.map((i) => `<div class="issue ${i.level}">${Z.icon(i.level === 'error' ? 'xc' : i.level === 'warning' ? 'alert' : 'info')}<span>${Z.esc(i.msg)}</span></div>`).join('')
          : `<div class="issue info">${Z.icon('checkc')}<span>没有发现明显问题</span></div>`;
      }, 300);
      const rows = () => {
        tbody.innerHTML = '';
        if (!p.wiring.length) p.wiring.push({ mcu_pin: '', device: '', device_pin: '', note: '' });
        p.wiring.forEach((r, i) => {
          const tr = Z.html(`<tr class="${r.uncertain ? 'uncertain' : ''}" title="${r.uncertain ? '识别不确定，请核对' : ''}">
            <td><input class="input sm mono" data-k="mcu_pin" placeholder="PA5"></td>
            <td><input class="input sm" data-k="device" placeholder="LED1"></td>
            <td><input class="input sm" data-k="device_pin" placeholder="如 SCL / TX"></td>
            <td><input class="input sm" data-k="note" placeholder="选填，如 低电平点亮"></td>
            <td><button class="btn ghost sm icon" data-del>${Z.icon('x')}</button></td></tr>`);
          Z.$$('input', tr).forEach((inp) => {
            inp.value = r[inp.dataset.k] || '';
            inp.oninput = () => { r[inp.dataset.k] = inp.value.trim(); r.uncertain = false; tr.classList.remove('uncertain'); check(); };
          });
          Z.$('[data-del]', tr).onclick = () => { p.wiring.splice(i, 1); rows(); check(); };
          tbody.appendChild(tr);
        });
      };
      rows();
      check();
      Z.$('[data-add]', el).onclick = () => { p.wiring.push({ mcu_pin: '', device: '', device_pin: '', note: '' }); rows(); Z.$$('tbody tr:last-child input', el)[0].focus(); };
      const notes = Z.$('[data-notes]', el);
      notes.value = p.wiringNotes || '';
      notes.oninput = () => { p.wiringNotes = notes.value; };
      const vs0 = Z.$('[data-vstate]', el);
      const decode = (buf) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('gb18030').decode(buf); } };
      const apply = async (incoming, summary) => {
        const r = await Z.call('wiring:merge', p.wiring, incoming);
        p.wiring = r.wiring;
        const unsure = p.wiring.filter((w) => w.uncertain).length;
        vs0.innerHTML = `<div class="detect-box" style="margin-bottom:8px">${Z.icon('sparkles')}<div class="small">${summary}<br>新增 ${r.added} 条${r.same ? `，${r.same} 条已存在${r.covered ? `（其中 ${r.covered} 个引脚已由更可靠的来源确定，例如原理图网表）` : ''}` : ''}${r.conflicts ? `，<b style="color:var(--warn)">${r.conflicts} 条与已有接线冲突</b>` : ''}${unsure ? `。<b style="color:var(--warn)">标黄的 ${unsure} 行请核对</b>（改过后自动取消标黄）` : '。'}</div></div>`;
        rows();
        check();
      };
      const netfile = Z.$('[data-netfile]', el);
      netfile.onchange = async () => {
        const fl = netfile.files[0];
        netfile.value = '';
        if (!fl) return;
        try {
          const ab = await fl.arrayBuffer();
          // 1.14.0：Altium Smart PDF 按二进制交给主进程解析书签；网表按文本
          const isPdf = /\.pdf$/i.test(fl.name);
          const payload = isPdf ? { pdf: btoa(Array.from(new Uint8Array(ab), (b) => String.fromCharCode(b)).join('')) } : decode(ab);
          const r = await Z.call('wiring:netlist', payload, fl.name, p.mcu, p.path || '');
          if (!r.rows.length) { vs0.innerHTML = `<div class="msg-error">网表里主控 ${Z.esc(r.mcu.ref)}（${Z.esc(r.mcu.value)}）没有连接到电源以外的器件。</div>`; return; }
          const pm = r.pinmap_source ? `引脚号按${Z.esc(r.pinmap_source)}对应` : (r.unresolved ? '没有找到这款芯片的引脚表，部分引脚只有引脚号' : '');
          await apply(r.rows, `从 ${Z.esc(fl.name)}（${Z.esc(r.format)} 格式）读出主控 <b>${Z.esc(r.mcu.ref)} ${Z.esc(r.mcu.value)}</b> 的 ${r.rows.length} 条连接，已跳过 ${r.power_pins} 个电源 / 地引脚。${pm ? '<br>' + pm + '。' : ''}${r.unresolved ? `<br><b style="color:var(--warn)">${r.unresolved} 个引脚只知道引脚号</b>，请在"主控引脚"栏填写引脚名。` : ''}`);
          if (p.mcu && r.mcu.value && !r.mcu.value.toUpperCase().replace(/\s/g, '').includes(p.mcu.toUpperCase().slice(0, 9))) Z.toast(`网表里的主控是 ${r.mcu.value}，与项目填写的 ${p.mcu} 不一致，请确认`, 'warn', 6000);
        } catch (e) {
          vs0.innerHTML = `<div class="msg-error">${Z.esc(e.message)}</div>`;
        }
      };
      Z.$$('[data-src]', el).forEach((b) => {
        b.onclick = async () => {
          const k = b.dataset.src;
          if (k === 'netlist') {
            this.netlistGuide(() => netfile.click());
          } else if (k === 'project') {
            if (!p.path) return Z.toast('请先在上一步选择工程文件夹', 'warn');
            const r = await Z.try('wiring:fromProject', p.path);
            if (!r) return;
            if (!r.rows.length) { vs0.innerHTML = `<div class="msg-error">在工程里没有找到引脚配置（找了 ${r.files} 个 .c / .h 文件${r.ioc ? '和 ' + Z.esc(r.ioc.file) : '，没有 CubeMX 的 .ioc'}）。新工程可以先跳过，AI 写代码时会问你。</div>`; return; }
            await apply(r.rows, `${r.ioc ? `从 <b>${Z.esc(r.ioc.file)}</b> 和 ` : '从 '}${r.files} 个源文件里读出 ${r.rows.length} 个已使用的引脚。代码里只能看出"用了哪个引脚"，看不出接了什么器件的会标黄，请补上器件名。`);
          } else if (k === 'board') {
            const B = await Z.call('wiring:boards');
            const box = Z.$('[data-boardpick]', el);
            box.innerHTML = `<div class="row" style="gap:8px;margin-top:10px"><select class="input grow" data-bsel>${B.boards.map((x) => `<option value="${x.id}">${Z.esc(x.name)}</option>`).join('')}</select><button class="btn primary sm" data-bok>导入板载接线</button><button class="btn ghost sm" data-bx>${Z.icon('x')}</button></div>`;
            const guess = B.boards.find((x) => p.mcu && x.mcu.toUpperCase() === p.mcu.toUpperCase());
            if (guess) Z.$('[data-bsel]', box).value = guess.id;
            Z.$('[data-bx]', box).onclick = () => { box.innerHTML = ''; };
            Z.$('[data-bok]', box).onclick = async () => {
              const bd = B.boards.find((x) => x.id === Z.$('[data-bsel]', box).value);
              box.innerHTML = '';
              p.board = bd.name;
              if (bd.notes && !(p.wiringNotes || '').includes(bd.notes)) { p.wiringNotes = (p.wiringNotes ? p.wiringNotes + '\n' : '') + bd.notes; Z.$('[data-notes]', el).value = p.wiringNotes; }
              await apply(bd.wiring.map((w) => ({ ...w, uncertain: true, source: 'board', note: [w.note, '开发板预设，请对照原理图确认'].filter(Boolean).join('；') })), `已导入「${Z.esc(bd.name)}」的板载接线。不同批次的板子可能不同，<b>请对照你手上板子的原理图逐条确认</b>。外接模块可以在对话里让 AI 帮你分配引脚。`);
              if (p.mcu && bd.mcu.toUpperCase() !== p.mcu.toUpperCase()) Z.toast(`这块开发板的主控是 ${bd.mcu}，项目填写的是 ${p.mcu}`, 'warn', 6000);
            };
          }
        };
      });
      const file = Z.$('[data-file]', el);
      Z.$('[data-up]', el).onclick = () => file.click();
      file.onchange = async () => {
        const fl = file.files[0];
        file.value = '';
        if (!fl) return;
        const vs = Z.$('[data-vstate]', el);
        vs.innerHTML = `<div class="live-status" style="margin-bottom:8px"><span class="spinner"></span>正在识别电路图，大约需要 10~40 秒…</div>`;
        try {
          const img = await Z.loadImage(fl, 2000);
          const r = await Z.call('projects:vision', img.dataUrl, p.mcu ? `主控：${p.mcu}` : '主控型号未知，请从图中识别；看不清就留空');
          const w = r.wiring;
          if (!w || !Array.isArray(w.connections) || !w.connections.length) {
            vs.innerHTML = `<div class="msg-error">没有从图中识别出接线关系，请手动填写。${r.text ? '<br><span class="small">识别结果：' + Z.esc(r.text.slice(0, 300)) + '</span>' : ''}</div>`;
            return;
          }
          p.wiring = p.wiring.filter((x) => x.mcu_pin || x.device);
          // 识图结果一律是"待核对"：不确定的条目带上原因，不当成已确认事实
          for (const c of w.connections) p.wiring.push({ mcu_pin: c.mcu_pin || '', device: c.device || '', device_pin: c.device_pin || '', note: [c.note, c.uncertain && c.uncertain_reason ? '不确定：' + c.uncertain_reason : ''].filter(Boolean).join('；'), uncertain: !!c.uncertain, source: 'vision' });
          if (w.mcu && !p.mcu && !w.mcu_uncertain) p.mcu = w.mcu;
          else if (w.mcu && !p.mcu) Z.toast(`图中主控可能是 ${w.mcu}（不确定），请自己确认后填写`, 'warn', 6000);
          const extra = [w.power ? '供电：' + w.power : '', w.notes || ''].filter(Boolean).join('；');
          if (extra) { p.wiringNotes = (p.wiringNotes ? p.wiringNotes + '\n' : '') + extra; notes.value = p.wiringNotes; }
          const unsure = w.connections.filter((c) => c.uncertain).length;
          vs.innerHTML = `<div class="detect-box" style="margin-bottom:8px">${Z.icon('sparkles')}<div class="small">识别出 ${w.connections.length} 条连接${unsure ? `，其中 <b style="color:var(--warn)">${unsure} 条标黄的不确定</b>` : ''}。<b>请逐条核对</b>，确认无误后再进入下一步。</div></div>`;
          rows();
          check();
        } catch (e) {
          vs.innerHTML = `<div class="msg-error">${Z.esc(e.message)}</div>`;
        }
      };
      foot.innerHTML = `<button class="btn" data-b>上一步</button><span class="grow"></span><button class="btn" data-s>跳过接线表</button><button class="btn primary" data-n>下一步</button>`;
      Z.$('[data-b]', foot).onclick = () => { step = 1; renderStep(); };
      Z.$('[data-s]', foot).onclick = () => { p.wiring = p.wiring.filter((x) => x.mcu_pin || x.device); step = 3; renderStep(); };
      Z.$('[data-n]', foot).onclick = () => { p.wiring = p.wiring.filter((x) => x.mcu_pin || x.device); step = 3; renderStep(); };
    };

    /* ---------- 第 3 步：确认 ---------- */
    const step3 = async () => {
      const c = await Z.call('kb:find', p.mcu);
      p.chipId = c ? c.id : '';
      const chk = await Z.call('projects:wiringCheck', p);
      const el = Z.html(`<div>
        <div class="hw-sec"><div class="kv">
          <span>项目</span><span>${Z.esc(p.name)}</span>
          <span>文件夹</span><span class="mono small ellipsis" title="${Z.esc(p.path)}">${Z.esc(p.path)}</span>
          <span>主控</span><span>${Z.esc(p.mcu)} ${c ? `<span class="tag ok">已收录芯片资料</span>` : `<span class="tag warn">知识库未收录，AI 将以数据手册为准</span>`}</span>
          <span>开发环境</span><span>${Z.esc(p.ide || '未填写')}</span>
          <span>接线</span><span>${p.wiring.length} 条</span>
          <span>目标</span><span>${Z.esc(p.goal || '未填写')}</span>
        </div></div>
        ${chk.issues.filter((i) => i.level !== 'info').length ? `<div class="hw-sec" style="margin-top:12px"><h4>${Z.icon('alert')}接线检查提醒</h4>${chk.issues.filter((i) => i.level !== 'info').map((i) => `<div class="issue ${i.level}">${Z.icon(i.level === 'error' ? 'xc' : 'alert')}<span>${Z.esc(i.msg)}</span></div>`).join('')}</div>` : ''}
        <p class="small muted" style="margin:14px 0 0">保存后，ZCraft 会在项目文件夹里生成 <span class="mono">CLAUDE.md</span> 和 <span class="mono">.zcraft/</span>（项目档案、芯片资料、进度记录）。AI 每次对话都会自动读取，你自己写在 CLAUDE.md 里的内容不会被覆盖。</p>
      </div>`);
      body.appendChild(el);
      foot.innerHTML = `<button class="btn" data-b>上一步</button><span class="grow"></span><button class="btn primary" data-ok>${Z.icon('check')}${existing ? '保存修改' : '创建项目'}</button>`;
      Z.$('[data-b]', foot).onclick = () => { step = 2; renderStep(); };
      // 1.24.0：保存时按钮显示"保存中"，失败原因留在对话框里（以前只闪一下提示，看起来像按钮点不动）
      const okBtn = Z.$('[data-ok]', foot);
      okBtn.onclick = async () => {
        if (okBtn.disabled) return;
        const label = okBtn.innerHTML;
        okBtn.disabled = true;
        okBtn.textContent = '保存中…';
        Z.$('[data-saveerr]', foot)?.remove();
        let saved;
        try {
          saved = await Z.call('projects:save', p);
        } catch (e) {
          okBtn.disabled = false;
          okBtn.innerHTML = label;
          if (e.code === 'conflict' && e.detail && e.detail.fields) { Z.showConflict(e); return; }
          const err = Z.html(`<div data-saveerr class="small" style="color:var(--bad);flex-basis:100%;order:-1;margin-bottom:6px">保存失败：${Z.esc(e.message)}</div>`);
          foot.style.flexWrap = 'wrap';
          foot.prepend(err);
          return;
        }
        m.close();
        Z.toast(existing ? '项目档案已更新' : '项目已创建');
        try { await Z.App.reloadProjects(); Z.Chat.selectProject(saved.id, !existing); } catch (e) { Z.toast('项目已保存，但刷新列表失败：' + e.message, 'warn'); }
      };
    };

    renderStep();
  },
};
