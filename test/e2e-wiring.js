process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端：新建项目时的接线来源（网表 / 工程 / 开发板），以及对话中 AI 向用户确认接线
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots-wiring';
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
  win.setSize(1360, 880);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error("JS 失败：" + code.slice(0, 160)); });
  win.webContents.on("console-message", (e, l, m) => { if (l >= 3) console.log("[console]", m); });
  const shot = async (name) => { await win.webContents.insertCSS('.upd-banner{display:none!important}'); await sleep(400); fs.writeFileSync(path.join(OUT, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr)) return true; await sleep(200); } return false; };
  try {
    const loggedIn = await waitFor(`!!Z.Chat.el`);
    if (!loggedIn) console.log('[e2e] 登录失败：', await js(`(document.querySelector('#lg-form .msg-error, .toast, [data-err]') || {}).textContent || document.body.innerText.slice(0, 200)`));
    await sleep(500);
    await js(`void window.addEventListener('unhandledrejection', (e) => console.error('STACK ' + (e.reason && e.reason.stack)))`);
    await js(`void window.addEventListener('error', (e) => console.error('STACK ' + (e.error && e.error.stack)))`);
    console.log('[e2e] 登录后 Chat.el', await js(`!!Z.Chat.el + ' page=' + Z.App.page + ' pages=' + Object.keys(Z.App.pages||{}).join(',')`));
    // 工程：带 .ioc 和代码
    const dir = path.join(ud, 'projW');
    fs.cpSync(path.join(__dirname, 'fixtures', 'codeproj'), dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'demo.ioc'), 'Mcu.UserName=STM32F103C8Tx\nPA9.Signal=USART1_TX\nPA10.Signal=USART1_RX\nPC13-TAMPER-RTC.Signal=GPIO_Output\nPC13-TAMPER-RTC.GPIO_Label=LED\n');

    // ---------- 新建项目向导第 2 步 ----------
    await js(`Z.Project.open()`);
    await sleep(600);
    await js(`(() => { const m = document.querySelector('.modal'); const set = (n, v) => { const i = m.querySelector('[name=' + n + ']') || m.querySelector('[data-k=' + n + ']'); if (i) { i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); } }; set('name', '接线测试'); set('mcu', 'STM32F103C8T6'); })()`);
    // 文件夹选择对话框无法自动化：只替换这一个调用，其余流程照常
    await js(`(() => { const oc = Z.call; Z.call = (ch, ...a) => ch === 'dialog:pickFolder' ? Promise.resolve(${JSON.stringify(dir)}) : oc(ch, ...a); window.__oc = oc; })()`);
    await js(`document.querySelector('.modal [data-pick]').click()`);
    await sleep(1200);
    await js(`void (Z.call = window.__oc)`);
    await js(`document.querySelector('.modal-foot [data-n], .modal [data-n]').click()`);
    const onStep2 = await waitFor(`!!document.querySelector('.wire-src-btns')`, 4000);
    check('向导第 2 步显示四种接线来源', onStep2);
    if (!onStep2) throw new Error('没有进入第 2 步：' + (await js(`(document.querySelector('.toast')||{}).textContent||''`)));
    await shot('01-接线来源');

    // 网表教程
    await js(`document.querySelector('[data-src=netlist]').click()`);
    await waitFor(`document.querySelectorAll('.modal [data-tabs] [data-t]').length === 4`);
    const tabs = await js(`[...document.querySelectorAll('.modal [data-tabs] [data-t]')].map(b => b.textContent).join('、')`);
    const pro = await js(`document.querySelector('.modal [data-g]').textContent`);
    check('网表教程有四个软件页签，默认嘉立创专业版并提示选 PADS / Protel2', /嘉立创 EDA 专业版/.test(tabs) && /Altium/.test(tabs) && /KiCad/.test(tabs) && /PADS/.test(pro) && /Protel2/.test(pro) && /\.enet/.test(pro), tabs);
    await shot('01b-网表教程-嘉立创');
    await js(`document.querySelector('.modal [data-t=ad]').click()`);
    const ad = await js(`document.querySelector('.modal [data-g]').textContent`);
    check('切到 Altium 页签：Design → Netlist For Project → Protel，说明输出位置', /Netlist For Project/.test(ad) && /Project Outputs for/.test(ad), '');
    await shot('01c-网表教程-AD');
    await js(`[...document.querySelectorAll('.modal')].pop().closest('.modal-mask').querySelector('[data-c]').click()`);
    await sleep(300);
    check('记住上次选的软件（下次打开默认 Altium）', (await js(`Z.App.settings.netlistEda`)) === 'ad');
    // 网表：模拟选择文件
    const net = fs.readFileSync(path.join(__dirname, 'fixtures', 'netlist', 'board-ad.NET'), 'utf8');
    await js(`(() => { const inp = document.querySelector('[data-netfile]'); const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(net)}], 'board-ad.NET')); inp.files = dt.files; inp.dispatchEvent(new Event('change')); })()`);
    await waitFor(`document.querySelectorAll('.wire-table tbody tr').length >= 8`);
    const t1 = await js(`[...document.querySelectorAll('.wire-table tbody tr')].map(tr => [...tr.querySelectorAll('input')].slice(0, 2).map(i => i.value).join('=')).join(' | ')`);
    check('导入 AD 网表后接线表有 8 行，PB6=OLED_SCL、PB0=DHT_DATA', /PB6=OLED_SCL/.test(t1) && /PB0=DHT_DATA/.test(t1), t1.slice(0, 160));
    const sum = await js(`document.querySelector('.detect-box').textContent`);
    check('提示读出主控 U1 并说明跳过了电源引脚、使用内置引脚表', /U1/.test(sum) && /电源/.test(sum) && /引脚表/.test(sum), sum.slice(0, 120));
    await shot('02-网表导入后');

    // 从工程读取：.ioc + 代码，与已有行合并
    await js(`document.querySelector('[data-src=project]').click()`);
    await sleep(1200);
    const sum2 = await js(`document.querySelector('.detect-box').textContent`);
    const t2 = await js(`[...document.querySelectorAll('.wire-table tbody tr')].map(tr => tr.querySelector('input').value + (tr.classList.contains('uncertain') ? '?' : ''))`);
    check('从工程读取：读到 demo.ioc，PA9 新增，PB6 重复项不再新增', /demo\.ioc/.test(sum2) && t2.includes('PA9') && t2.filter((x) => x.startsWith('PB6')).length === 1, sum2.slice(0, 120));

    // 开发板
    await js(`document.querySelector('[data-src=board]').click()`);
    await waitFor(`!!document.querySelector('[data-bsel]')`);
    const sel = await js(`document.querySelector('[data-bsel]').value`);
    check('选开发板时按主控型号默认选中 STM32F103C8T6 最小系统板', sel === 'f103c8-min', sel);
    await js(`document.querySelector('[data-bok]').click()`);
    await sleep(800);
    const sum3 = await js(`document.querySelector('.detect-box').textContent`);
    check('开发板预设导入后提示对照原理图确认，冲突行标黄', /原理图/.test(sum3) && (await js(`document.querySelectorAll('.wire-table tr.uncertain').length`)) > 0, sum3.slice(0, 100));
    await shot('03-三种来源合并后');

    // 完成创建
    await js(`document.querySelector('.modal-foot [data-n]').click()`);
    await sleep(800);
    await shot('04-确认页');
    const createBtn = await js(`(() => { const b = [...document.querySelectorAll('.modal-foot button')].find(x => /创建|保存|完成/.test(x.textContent)); if (b) { b.click(); return b.textContent.trim(); } return ''; })()`);
    await sleep(1500);
    const proj = (await js(`Z.call('projects:list')`)).find((x) => x.name === '接线测试');
    check('项目创建成功，接线写入项目档案', !!proj && proj.wiring.length >= 10, createBtn + ' / ' + (proj ? proj.wiring.length : 0) + ' 条');

    // ---------- 对话中 AI 向用户确认接线 ----------
    const selErr = await win.webContents.executeJavaScript(`(async () => { try { await Z.App.go('chat'); await Z.Chat.selectProject(${JSON.stringify(proj.id)}, true); return ''; } catch (e) { return String(e && e.stack || e); } })()`);
    if (selErr) console.log('[e2e] selectProject 错误', selErr.slice(0, 400));
    await sleep(800);
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = '写个温湿度驱动，用 DHT11'; document.querySelector('[data-send]').click(); })()`);
    const asked = await waitFor(`!!document.querySelector('.perm.ask:not(.done)')`, 30000);
    check('AI 在对话里弹出接线提问卡片', asked);
    const q = await js(`(document.querySelector('.perm.ask .ph')||{}).textContent || ''`);
    check('卡片问的是具体问题：DHT11 的 DATA 接哪个引脚，并给出推荐引脚', /DHT11/.test(q) && /DATA/.test(q) && (await js(`document.querySelectorAll('.perm.ask .chip-btn:not(.maybe)').length`)) === 1, q);
    const usedMark = await js(`(document.querySelector('.perm.ask .chip-btn.used')||{}).textContent || ''`);
    const maybe = await js(`(document.querySelector('.perm.ask .chip-btn.maybe')||{}).textContent || ''`);
    check('网表里的 DHT_DATA 作为"可能就是它"首选提示，而不是标成已占用', /PB0/.test(maybe) && /DHT_DATA/.test(maybe) && !usedMark, maybe);
    await shot('05-AI提问接线');
    await js(`document.querySelector('.perm.ask .chip-btn:not(.used)').click()`);
    await js(`(() => { const n = document.querySelector('.perm.ask [data-note]'); n.value = '模块自带上拉'; })()`);
    await js(`document.querySelector('.perm.ask [data-ok]').click()`);
    const done = await waitFor(`!(Z.Chat.chat && Z.Chat.live[Z.Chat.chat.id])`, 30000);
    await sleep(800);
    const ctx = await js(`Z.call('context:get', ${JSON.stringify(proj.id)})`).catch(() => null);
    const wl = ctx && ctx.hardware_profile ? ctx.hardware_profile.wiring : (ctx && ctx.ctx && ctx.ctx.hardware_profile) ? ctx.ctx.hardware_profile.wiring : (await js(`Z.call('projects:list')`)).find((x) => x.id === proj.id).wiring;
    const row = wl.find((w) => w.mcu_pin === 'PB0');
    check('选了"可能就是它"的 PB0：更新网表那一行（注明即 DHT11 的 DATA），不新增重复行', done && row && wl.filter((w) => w.mcu_pin === 'PB0').length === 1 && row.source === 'user_confirmed' && /即 DHT11 的 DATA/.test(row.note) && /上拉/.test(row.note), JSON.stringify(row || {}));
    // 1.20.0 起过程默认收起：展开后应能看到这一步
    const card = await js(`(() => { document.querySelectorAll('.msg.ai .proc').forEach((d) => { d.open = true; }); return (document.querySelector('.msg .tool, .tool-step, .tools') || document.body).innerText.includes('向你确认接线'); })()`);
    check('对话记录里显示"向你确认接线"步骤（展开过程后）', card);
    await shot('06-回答后');

    // 再问一次同一个引脚：工具直接从接线表返回，不再打扰用户
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = '写个温湿度驱动，再确认一次'; document.querySelector('[data-send]').click(); })()`);
    await sleep(2500);
    const again = await js(`!!document.querySelector('.perm.ask:not(.done)')`);
    await waitFor(`!(Z.Chat.chat && Z.Chat.live[Z.Chat.chat.id])`, 30000);
    check('接线表里已有的引脚不再重复询问', !again);

    // 停止：等待回答时点停止，任务记为已取消
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = '写个温湿度驱动，换个新项目问'; })()`);
    await js(`Z.call('context:op', ${JSON.stringify(proj.id)}, 'updateProfile', { wiring: [] }).catch(() => null)`);
  } catch (e) {
    console.log('[e2e] ERROR', e.stack || e);
    results.push({ name: '异常', ok: false });
    await shot('99-error');
  }
  console.log(`[e2e] 合计 ${results.filter((r) => r.ok).length}/${results.length} 通过`);
  app.quit();
});
