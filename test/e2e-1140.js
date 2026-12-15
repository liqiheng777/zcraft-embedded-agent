process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.14.0）：
//  1. AI 查原理图：新建项目向导里导入 Altium Smart PDF（真实 PDF 文件，pdf.js 读书签）→ 接线表 + 项目里保存原理图模型 → 对话里 AI 用 schematic_query 查询（不弹授权）
//  2. 无人值守：界面开启（烧录次数填 50 → 按 10 次）、AI 提问被程序拦下 → 报告"需要你处理"、桌面通知
//  3. 无人值守闭环：两轮（第 2 轮在新会话里带上一轮节选）真实编译 → 烧录到 QEMU 虚拟板 → 串口验证失败 → 改代码 → 再烧录 → 验证通过 → 结束报告；全程不弹任何确认
//  4. 烧录上限：上限 1 次，第二次烧录被程序拒绝，到上限后结束
// 依赖：模拟大模型 8100、qemu-system-arm、arm-none-eabi-gcc
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFileSync } = require('child_process');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
const VB = fs.mkdtempSync(path.join(os.tmpdir(), 'vboard-'));
process.env.ZC_VBOARD_DIR = VB;
process.env.PATH = path.join(__dirname, 'vboard') + path.delimiter + process.env.PATH;
const NOTIFY = path.join(ud, 'notify.log');
process.env.ZCRAFT_NOTIFY_LOG = NOTIFY;
const board = spawn('python3', [path.join(__dirname, 'vboard', 'vboard.py'), '--dir', VB], { stdio: 'ignore' });
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${String(detail).slice(0, 300)}`); };
const boardStatus = () => JSON.parse(execFileSync('python3', ['-c', `import socket,sys;s=socket.socket(socket.AF_UNIX);s.connect(${JSON.stringify(path.join(VB, 'ctl.sock'))});s.sendall(b'{"op":"status"}\\n');print(s.makefile().readline())`]).toString());
const notes = () => { try { return fs.readFileSync(NOTIFY, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 880);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  win.webContents.on('console-message', (e, l, m) => { if (l >= 3) console.log('[console]', m); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const chatOf = (id) => js(`Z.call('chats:get', ${JSON.stringify(id)})`);
  // 等无人值守结束；期间记录是否出现过确认卡片
  const waitUa = async (id, ms = 240000) => {
    let cards = 0;
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await js(`!!document.querySelector('.perm:not(.done)')`)) cards++;
      const c = await chatOf(id);
      if (c.unattended && c.unattended.status !== 'running' && c.unattended.reported && !(await js(`!!Z.Chat.live[${JSON.stringify(id)}] && Z.Chat.live[${JSON.stringify(id)}].running`))) return { c, cards };
      await sleep(500);
    }
    return { c: await chatOf(id), cards, timeout: true };
  };
  const toolsOf = (m) => (m.blocks || []).filter((b) => b.type === 'tool').map((b) => ({ name: b.name.replace('mcp__zcraft__', ''), result: b.result || '' }));
  const textOf = (m) => (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const newChat = async () => { await js(`Z.Chat.newChat()`); await sleep(600); await js(`Z.Chat.setMode('develop')`); await sleep(200); return js(`Z.Chat.chat.id`); };
  try {
    await waitFor(`!!Z.Chat.el && !!document.querySelector('[data-input]')`);
    await sleep(800);
    for (let i = 0; i < 30 && !fs.existsSync(path.join(VB, 'ready')); i++) await sleep(200);
    const dir = path.join(ud, 'hwproj');
    fs.cpSync(path.join(__dirname, 'vboard', 'project-temp'), dir, { recursive: true });

    // ---------- 1. 新建项目向导：导入 Smart PDF ----------
    await js(`Z.Project.open()`);
    await sleep(600);
    await js(`(() => { const m = document.querySelector('.modal'); const set = (n, v) => { const i = m.querySelector('[name=' + n + ']') || m.querySelector('[data-k=' + n + ']'); if (i) { i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); } }; set('name', '无人值守测试'); set('mcu', 'STM32F100RBT6'); })()`);
    await js(`(() => { const oc = Z.call; Z.call = (ch, ...a) => ch === 'dialog:pickFolder' ? Promise.resolve(${JSON.stringify(dir)}) : oc(ch, ...a); window.__oc = oc; })()`);
    await js(`document.querySelector('.modal [data-pick]').click()`);
    await sleep(1200);
    await js(`void (Z.call = window.__oc)`);
    await js(`document.querySelector('.modal-foot [data-n], .modal [data-n]').click()`);
    await waitFor(`!!document.querySelector('[data-netfile]')`, 5000);
    check('接线来源的网表文件也接受 PDF', /\.pdf/.test(await js(`document.querySelector('[data-netfile]').accept`)));
    const b64 = fs.readFileSync(path.join(__dirname, 'fixtures', 'smartpdf', 'board.pdf')).toString('base64');
    await js(`(() => { const bin = atob(${JSON.stringify(b64)}); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); const inp = document.querySelector('[data-netfile]'); const dt = new DataTransfer(); dt.items.add(new File([u], '主板原理图.pdf', { type: 'application/pdf' })); inp.files = dt.files; inp.dispatchEvent(new Event('change')); })()`);
    await waitFor(`document.querySelectorAll('.wire-table tbody tr').length >= 4`, 15000);
    const sum = await js(`(document.querySelector('.detect-box') || {}).textContent || ''`);
    const rows = await js(`[...document.querySelectorAll('.wire-table tbody tr')].map(tr => [...tr.querySelectorAll('input')].slice(0, 2).map(i => i.value).join('=')).join(' | ')`);
    check('导入 Altium Smart PDF：识别格式和主控 U1，接线表有信号行（LED_R、UART1_TX 等）', /Smart PDF/.test(sum) && /U1/.test(sum) && /LED_R/.test(rows) && /UART1_TX/.test(rows), sum.slice(0, 120) + ' ‖ ' + rows.slice(0, 160));
    const sj = path.join(dir, '.zcraft', 'schematic.json');
    const saved = fs.existsSync(sj) ? JSON.parse(fs.readFileSync(sj, 'utf8')) : null;
    check('原理图模型保存到项目的 .zcraft/schematic.json（供 AI 查询）', !!saved && saved.format === 'Altium Smart PDF' && saved.nets.length === 10 && saved.source === '主板原理图.pdf', saved ? `${saved.format} ${saved.nets.length}` : '没有保存');
    // 普通 PDF：明确拒绝
    const plain = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-datasheet.pdf')).toString('base64');
    await js(`(() => { const bin = atob(${JSON.stringify(plain)}); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); const inp = document.querySelector('[data-netfile]'); const dt = new DataTransfer(); dt.items.add(new File([u], 'datasheet.pdf')); inp.files = dt.files; inp.dispatchEvent(new Event('change')); })()`);
    await sleep(2500);
    const err = await js(`[...document.querySelectorAll('.msg-error')].map(e => e.textContent).join(' ')`);
    check('普通 PDF 读不出连接关系：明确说明，并提示导出网表', /没有原理图连接信息/.test(err) && /网表/.test(err), err.slice(0, 120));
    await js(`document.querySelector('.modal-foot [data-n]').click()`);
    await sleep(800);
    await js(`(() => { const b = [...document.querySelectorAll('.modal-foot button')].find(x => /创建|保存|完成/.test(x.textContent)); if (b) b.click(); })()`);
    await sleep(1500);
    let pr = (await js(`Z.call('projects:list')`)).find((x) => x.name === '无人值守测试');
    if (!pr) throw new Error('项目没有创建');
    pr = await js(`Z.call('projects:save', { ...(${JSON.stringify(pr)}), buildBackend: 'gcc' })`);
    await js(`Z.call('projects:trust', ${JSON.stringify(pr.id)}, true)`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(pr.id)}, true)`);
    await sleep(600);
    await js(`Z.call('serial:open', { path: ${JSON.stringify(path.join(VB, 'ttyZC'))}, baud: 115200 })`);

    // ---------- 2. AI 查原理图 ----------
    const c0 = await newChat();
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = '合成查原理图'; document.querySelector('[data-send]').click(); })()`);
    let cards0 = 0;
    for (let i = 0; i < 100; i++) { if (await js(`!!document.querySelector('.perm:not(.done)')`)) cards0++; if (await js(`!Z.Chat.live[${JSON.stringify(c0)}] || !Z.Chat.live[${JSON.stringify(c0)}].running`) && i > 3) break; await sleep(300); }
    await sleep(500);
    const m0 = (await chatOf(c0)).messages.filter((x) => x.role === 'assistant').pop();
    check('AI 用 schematic_query 查到 LED 经 R5 接到 D1（穿过串联电阻），只读查询不弹授权', toolsOf(m0)[0] && toolsOf(m0)[0].name === 'schematic_query' && /D1\.1（经 R5/.test(textOf(m0)) && cards0 === 0, textOf(m0).slice(0, 160));

    // ---------- 3. 界面开启无人值守；AI 提问被拦下 → 需要你处理 ----------
    const c1 = await newChat();
    // 1.21.0：开启入口改到顶栏 ⋯ 里的"按目标无人值守"（输入框上另有无人值守开关）
    await js(`document.querySelector('[data-head] [data-hmore]').click()`); await sleep(200);
    check('项目对话顶栏 ⋯ 里有"按目标无人值守"', await js(`[...document.querySelectorAll('.menu button, .menu .mi, .menu > *')].some((x) => /按目标无人值守/.test(x.textContent))`));
    await js(`[...document.querySelectorAll('.menu button, .menu .mi, .menu > *')].find((x) => /按目标无人值守/.test(x.textContent)).click()`);
    await waitFor(`!!document.querySelector('.modal [data-goal]')`, 3000);
    await js(`(() => { const m = [...document.querySelectorAll('.modal')].pop(); m.querySelector('[data-goal]').value = '合成需要用户：读 DHT11'; m.querySelector('[data-crit]').value = '串口输出 T=xx.x'; m.querySelector('[data-flash]').value = '50'; m.querySelector('[data-min]').value = '30'; m.querySelector('[data-ok]').click(); })()`);
    const pill = await waitFor(`/无人值守 · 第 1 轮 · 烧录 0\\/10/.test((document.querySelector('[data-head] .ua-pill') || {}).textContent || '')`, 3000);
    await sleep(300);
    const toast = await js(`[...document.querySelectorAll('.toast')].map(t => t.textContent).join(' ')`);
    const ua1 = (await chatOf(c1)).unattended;
    check('烧录次数填 50：按最多 10 次设定并提示；时长 30 分钟', ua1 && ua1.flashLimit === 10 && ua1.minutes === 30 && /最多 10 次/.test(toast), JSON.stringify(ua1 && { f: ua1.flashLimit, m: ua1.minutes }));
    check('进行中：标题栏显示"无人值守 · 第 1 轮 · 烧录 0/10"', pill);
    const w1 = await waitUa(c1, 60000);
    const msgs1 = w1.c.messages;
    const rep1 = msgs1.filter((x) => x.unattendedReport).pop();
    check('AI 提问被程序拦下（没有弹提问卡片），报告"需要你处理"', w1.c.unattended.status === 'need_user' && w1.cards === 0 && /［提问被程序拦下］/.test(rep1 ? textOf(rep1) : ''), JSON.stringify({ st: w1.c.unattended.status, cards: w1.cards }));
    check('结束报告写进对话：状态、轮数、烧录次数、要用户做的事', !!rep1 && /## 无人值守结束：需要你处理/.test(textOf(rep1)) && /共 1 轮，烧录 0 \/ 10 次/.test(textOf(rep1)) && /DHT11 的 DATA 接到 PA1/.test(textOf(rep1)), rep1 ? textOf(rep1).slice(0, 200) : '');
    const n1 = notes().pop();
    check('发了桌面通知：无人值守：需要你处理', !!n1 && n1.title === '无人值守：需要你处理' && n1.chatId === c1, JSON.stringify(n1));
    await sleep(500);
    check('结束后界面显示结束报告，标题栏回到"无人值守"按钮', await js(`/无人值守结束：需要你处理/.test(document.querySelector('[data-msgs]').innerText) && !document.querySelector('[data-head] .ua-pill.running')`));

    // ---------- 4. 无人值守闭环：两轮，真实编译 / 烧录 / 串口验证 ----------
    const c2 = await newChat();
    const count0 = boardStatus().count || 0;
    const ua2 = await js(`Z.call('unattended:start', ${JSON.stringify(c2)}, { goal: '合成无人值守闭环：温度上报', criteria: '串口输出的温度在 20–30 ℃', flashLimit: 4, minutes: 30 })`);
    check('开启无人值守（烧录上限 4 次）', ua2 && ua2.status === 'running' && ua2.flashLimit === 4);
    const w2 = await waitUa(c2, 240000);
    const ams = w2.c.messages.filter((x) => x.role === 'assistant' && !x.unattendedReport);
    const r1 = ams[0] || {}, r2 = ams[1] || {};
    check('第 1 轮：编译 → 烧录 → 串口验证未通过，写下进度后结束（没有报告），程序自动开第 2 轮', JSON.stringify(toolsOf(r1).map((t) => t.name)) === JSON.stringify(['gcc_build', 'gcc_flash', 'serial_test']) && /验证未通过/.test(textOf(r1)), toolsOf(r1).map((t) => t.name).join(','));
    const u2 = w2.c.messages.filter((x) => x.role === 'user');
    check('第 2 轮在新的会话里，带上一轮的节选', u2.length === 2 && u2[1].contextReset === 'unattended' && /新会话带了上一轮节选/.test(textOf(r2)), JSON.stringify({ reset: u2[1] && u2[1].contextReset, t: textOf(r2).slice(0, 80) }));
    check('第 2 轮：改代码 → 编译 → 烧录 → 验证通过 → 报告通过', JSON.stringify(toolsOf(r2).map((t) => t.name)) === JSON.stringify(['Edit', 'gcc_build', 'gcc_flash', 'serial_test', 'unattended_report']), toolsOf(r2).map((t) => t.name).join(','));
    check('全程没有弹出任何确认（烧录在无人值守次数内自动允许，项目已信任）', w2.cards === 0, String(w2.cards));
    const st2 = w2.c.unattended;
    check('结束状态：验收通过，2 轮，烧录 2 / 4 次；虚拟板确实被烧录 2 次', st2.status === 'passed' && st2.rounds === 2 && st2.flashes === 2 && (boardStatus().count - count0) === 2, JSON.stringify({ st: st2.status, r: st2.rounds, f: st2.flashes, board: boardStatus().count - count0 }));
    const rep2 = w2.c.messages.filter((x) => x.unattendedReport).pop();
    check('结束报告附上证据（串口里真实的温度输出）并提醒到板子上实际看', !!rep2 && /验收通过/.test(textOf(rep2)) && /T=2\d\.\d/.test(textOf(rep2)) && /实际看一下/.test(textOf(rep2)), rep2 ? textOf(rep2).slice(0, 240) : '');
    check('代码修复写入了工程', /\(uint32_t\)raw \* 3300u \/ 4096u/.test(fs.readFileSync(path.join(dir, 'User', 'sensor.c'), 'utf8')));
    check('桌面通知：无人值守：验收通过', notes().some((n) => n.title === '无人值守：验收通过' && n.chatId === c2));

    // ---------- 5. 烧录上限 ----------
    const c3 = await newChat();
    const count1 = boardStatus().count || 0;
    await js(`Z.call('unattended:start', ${JSON.stringify(c3)}, { goal: '合成烧录上限', criteria: '输出正常', flashLimit: 1, minutes: 30 })`);
    const w3 = await waitUa(c3, 120000);
    const r3 = w3.c.messages.filter((x) => x.role === 'assistant' && !x.unattendedReport).pop() || {};
    const fl = toolsOf(r3).filter((t) => t.name === 'gcc_flash');
    check('上限 1 次：第二次烧录被程序拒绝（不弹确认），虚拟板只被烧录 1 次', fl.length === 2 && /第二次烧录被程序拒绝/.test(textOf(r3)) && w3.cards === 0 && boardStatus().count - count1 === 1, JSON.stringify({ text: textOf(r3).slice(0, 60), board: boardStatus().count - count1 }));
    check('烧录次数用完后结束：状态"烧录次数用完"，有结束报告和通知', w3.c.unattended.status === 'limit_flash' && w3.c.messages.some((x) => x.unattendedReport) && notes().some((n) => n.title === '无人值守：烧录次数用完'), w3.c.unattended.status);

    // ---------- 6. 不在项目里不能开启 ----------
    await js(`Z.Chat.selectProject(null, true)`).catch(() => {});
    const c4 = await js(`Z.call('chats:new', null).then((c) => c.id)`);
    const e4 = await js(`Z.call('unattended:start', ${JSON.stringify(c4)}, { goal: 'x', criteria: 'y' }).then(() => '', (e) => e.message)`);
    check('不属于项目的对话不能开启无人值守，并说明原因', /需要在项目里进行/.test(e4), e4);
  } catch (e) {
    console.log('[e2e] ERROR', e.stack);
    check('没有异常', false, e.message);
  } finally {
    const fail = results.filter((r) => !r.ok).length;
    console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
    try { await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(`Z.call('serial:close')`); } catch { /* */ }
    try { board.kill('SIGTERM'); } catch { /* */ }
    app.exit(fail ? 1 : 0);
  }
});
