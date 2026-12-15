process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 第 5 批补充：芯片选型、驱动 / 芯片资料验证等级、计算器"交给 AI"
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots8';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1440, 900);
  const js = (code) => win.webContents.executeJavaScript(code);
  win.webContents.on('console-message', (e, level, msg) => { if (level >= 2) console.log('[e2e] CONSOLE', msg.slice(0, 300)); });
  const shot = async (name) => { await sleep(300); const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG()); };
  try {
    await sleep(600);
    await sleep(2200);
    // 芯片选型
    await js(`Z.App.go('chips')`);
    await sleep(1000);
    check('芯片资料标注"资料未逐项核对"', await js(`Z.$('[data-id]', Z.App.pages.chips).click(), new Promise(r => setTimeout(() => r(/资料未逐项核对/.test(Z.App.pages.chips.textContent)), 600))`));
    await js(`Z.$('[data-selbtn]', Z.App.pages.chips).click()`);
    await sleep(800);
    await js(`[...document.querySelectorAll('.modal [data-need]')].filter(b => ['wifi', 'ble'].includes(b.dataset.need)).forEach(b => b.click())`);
    await sleep(300);
    const cnt = await js(`document.querySelector('.modal [data-count]').textContent`);
    check('选型：需要 Wi-Fi + 蓝牙 → 3 款 ESP32', /3 款/.test(cnt), cnt);
    await js(`[...document.querySelectorAll('.modal [data-pick]')].slice(0, 2).forEach(c => { c.checked = true; c.dispatchEvent(new Event('change')); })`);
    await sleep(300);
    await shot('01-select');
    await js(`document.querySelector('.modal [data-cmp]').click()`);
    await sleep(500);
    check('选型：两款芯片参数对比', await js(`[...document.querySelectorAll('.modal .cmp th')].length === 3 && /硬件浮点/.test([...document.querySelectorAll('.modal')].pop().textContent)`));
    await shot('02-compare');
    await js(`[...document.querySelectorAll('.modal-mask')].forEach(m => m.remove())`);
    // 驱动验证等级
    await js(`Z.App.go('modules')`);
    await sleep(1000);
    await js(`document.querySelector('[data-tabs] [data-t=builtin]').click()`);   // 1.8.0：模块库默认"全部模块"，验证等级在"内置驱动"页
    await sleep(800);
    check('模块库显示验证等级"主机语法检查"', await js(`/主机语法检查/.test(Z.App.pages.modules.textContent) && /真机验证通过/.test(Z.App.pages.modules.textContent)`));
    await shot('03-modules-verify');
    // 计算器
    await js(`Z.App.go('tools')`);
    await sleep(800);
    await js(`[...Z.App.pages.tools.querySelectorAll('[data-tabs] button')].find(b => b.dataset.t === 'crc').click()`);
    await sleep(500);
    check('计算器结果区有"复制全部结果 / 交给 AI 解释"', await js(`!!Z.App.pages.tools.querySelector('[data-askai]')`));
    await shot('04-calc');
    await js(`Z.App.pages.tools.querySelector('[data-askai]').click()`);
    await sleep(1200);
    const ta = await js(`Z.$('[data-input]', Z.Chat.el).value`);
    check('交给 AI：输入框带上计算器名称、输入和结果', /校验计算/.test(ta) && /结果/.test(ta), ta.slice(0, 80));
    // 引脚规划
    const dir = path.join(ud, 'projG');
    fs.mkdirSync(dir);
    const p = await js(`Z.call('projects:save', { name: '小车', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '循迹小车', wiring: [{ mcu_pin: 'PB6', device: 'LED', device_pin: '+' }] })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`);
    await sleep(600);
    await js(`Z.PinPlan.need = { usart: 1, i2c: 1, spi: 0, pwm: 2, adc: 1, out: 2, in: 1 }; Z.PinPlan.open()`);
    await sleep(900);
    const pins = await js(`Z.PinPlan.result.assignments.map(a => a.pin + ':' + a.func)`);
    check('引脚规划：避开接线表已用的 PB6，I2C 改用 I2C2', pins.includes('PB10:I2C2_SCL') && !pins.some((x) => x.startsWith('PB6:')), pins.join(','));
    await shot('05-pinplan');
    await js(`[...document.querySelectorAll('.modal [data-apply]')].pop().click()`);
    await sleep(900);
    const w = await js(`Z.call('context:get', ${JSON.stringify(p.id)}).then(r => r.ctx.hardware_profile.wiring.length)`);
    check('引脚规划写入项目接线表（保留原有接线）', w === 1 + pins.length, String(w));
    // 案例库：保存 → 分享（预览脱敏）→ 管理员通过 → 共享检索
    await js(`Z.call('diag:record', ${JSON.stringify(p.id)}, { symptom: '串口乱码，接收到的全是问号', status: 'open', evidence: [{ type: 'serial_log', summary: '波特率 115200 下收到乱码' }] })`);
    const did = await js(`Z.call('context:get', ${JSON.stringify(p.id)}).then(r => r.ctx.diagnostics[0].id)`);
    await js(`Z.call('context:op', ${JSON.stringify(p.id)}, 'recordDiagnostic', { id: ${JSON.stringify(did)}, status: 'confirmed', conclusion: 'HSE_VALUE 写成了 25MHz，板子是 8MHz 晶振', fix: '把 HSE_VALUE 改成 8000000 后重新编译' })`);
    await js(`Z.Memory.open(${JSON.stringify(p.id)}, 'diagnostics')`);
    await sleep(800);
    await js(`document.querySelector('.modal [data-case]').click()`);
    await sleep(800);
    // 1.10.0：诊断记录 → 保存预览（可编辑）→ 确认后才写入本机案例库；不再有手动分享和共享检索入口
    check('从诊断保存为案例：先打开可编辑的预览', await js(`(() => { const m = [...document.querySelectorAll('.modal')].pop(); return !!m.querySelector('[data-f="steps"]') && /HSE_VALUE/.test(m.querySelector('[data-f="cause"]').value + m.querySelector('[data-f="steps"]').value); })()`));
    await js(`[...document.querySelectorAll('.modal')].pop().querySelector('[data-ok]').click()`);
    await sleep(600);
    if (await js(`(() => { const m = [...document.querySelectorAll('.modal')].pop(); const e = m && m.querySelector('[data-err]'); return !!(e && !e.classList.contains('hidden') && m.querySelector('[data-ok]')); })()`)) { await js(`[...document.querySelectorAll('.modal')].pop().querySelector('[data-ok]').click()`); await sleep(600); }
    await js(`[...document.querySelectorAll('.modal-mask')].forEach(m => m.remove())`);
    await js(`Z.Cases.open('active')`);
    await sleep(800);
    check('保存为"我的案例"（仅本机）', await js(`/HSE_VALUE/.test(document.querySelector('.modal').textContent) && /只保存在这台电脑/.test(document.querySelector('.modal').textContent)`));
    check('案例库没有分享按钮和共享案例搜索入口', await js(`!document.querySelector('.modal [data-sh]') && !document.querySelector('.modal [data-q]')`));
    await shot('06-cases-mine');
    await js(`[...document.querySelectorAll('.modal-mask')].forEach(m => m.remove())`);
    check('计算器记住上次用的页签', (await js(`Z.App.settings.toolsTab`)) === 'crc');
  } catch (e) {
    console.log('[e2e] ERROR', e.stack || e);
    results.push({ name: '脚本异常', ok: false, detail: String(e) });
  }
  console.log(`[e2e] 合计 ${results.filter((r) => r.ok).length}/${results.length} 通过`);
  app.exit(0);
});
