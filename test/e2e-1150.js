process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.15.0）：
//  1. 工作面板和聊天区之间拖动调整宽度（记住宽度、双击恢复、窗口变窄时收缩、键盘微调）
//  2. 逻辑分析面板：导入的捕获文件 → 波形 → 解码串口 → 结果标在波形上
//  3. 官方例程起步：AI 安装例程库（从适配包来源文件夹安装、校验 SHA256）→ 检索 → 复制不依赖 BSP 的例程到空工程 → 真实 GCC 编译通过
//  5. 逻辑分析仪：AI 查状态 → 采集（sigrok-cli 替身）→ 解码对比固件应发的内容
// 依赖：模拟大模型 8100、arm-none-eabi-gcc；例程库 .7z 放在 ZCRAFT_PACK_SOURCE（默认 dist-packs，用 scripts/build-packs.js 生成）
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
// sigrok-cli 替身
const LA_SRC = path.join(ud, 'la-src.sr');
const shim = path.join(ud, 'sigrok-cli');
fs.writeFileSync(shim, `#!/bin/sh\nexec node "${path.join(__dirname, 'vboard', 'sigrok-cli-mock.js')}" "$@"\n`);
fs.chmodSync(shim, 0o755);
process.env.ZCRAFT_SIGROK = shim;
process.env.ZC_LA_SOURCE = LA_SRC;
process.env.ZC_LA_LOG = path.join(ud, 'la.log');
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true, packSource: process.env.ZCRAFT_PACK_SOURCE || path.join(__dirname, '..', 'dist-packs') }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${String(detail).slice(0, 300)}`); };

// 测试数据：串口捕获（"Hello ZCraft\r\nT=25.3\r\n"，115200）
{
  const G = require('./la-gen');
  const s = new G.Sig(2e6, 1); s.set(0, 1); s.hold(1e-4); G.uart(s, 0, Buffer.from('Hello ZCraft\r\nT=25.3\r\n'), 115200); s.hold(1e-4); G.saveSr(s, LA_SRC, ['TX']);
}
app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1400, 880);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  win.webContents.on('console-message', (e, l, m) => { if (l >= 3) console.log('[console]', m); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const chatOf = (id) => js(`Z.call('chats:get', ${JSON.stringify(id)})`);
  const send = async (text) => { await js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`); };
  const waitIdle = async (id, ms = 120000, onCard) => {
    const end = Date.now() + ms;
    await sleep(800);
    while (Date.now() < end) {
      if (onCard && await js(`!!document.querySelector('.perm:not(.done)')`)) await onCard();
      if (await js(`!Z.Chat.live[${JSON.stringify(id)}] || !Z.Chat.live[${JSON.stringify(id)}].running`)) return true;
      await sleep(300);
    }
    return false;
  };
  const lastAssistant = async (id) => (await chatOf(id)).messages.filter((x) => x.role === 'assistant').pop() || {};
  const textOf = (m) => (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const toolsOf = (m) => (m.blocks || []).filter((b) => b.type === 'tool').map((b) => b.name.replace('mcp__zcraft__', ''));
  try {
    await waitFor(`!!Z.Chat.el && !!document.querySelector('[data-input]')`);
    await sleep(800);

    // ---------- 项目：空文件夹，STM32F103，GCC，已信任 ----------
    const dir = path.join(ud, 'blink');
    fs.mkdirSync(dir);
    let pr = await js(`Z.call('projects:save', { name: '例程起步', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '点灯', buildBackend: 'gcc' })`);
    await js(`Z.call('projects:trust', ${JSON.stringify(pr.id)}, true)`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(pr.id)}, true)`);
    await sleep(500);
    await js(`Z.Chat.newChat()`); await sleep(500); await js(`Z.Chat.setMode('develop')`); await sleep(200);

    // ---------- 1. 拖动调整工作面板宽度 ----------
    await js(`Z.Chat.toggleSide('artifacts')`);
    await sleep(400);
    const w0 = await js(`document.querySelector('[data-side]').getBoundingClientRect().width`);
    const sp = await js(`(() => { const r = document.querySelector('[data-split]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 200 }; })()`);
    check('工作面板和聊天区之间有分隔条（鼠标是左右拖动的样式）', await js(`getComputedStyle(document.querySelector('[data-split]')).cursor === 'col-resize'`));
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(sp.x), y: Math.round(sp.y) });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(sp.x), y: Math.round(sp.y), button: 'left', clickCount: 1 });
    for (let k = 1; k <= 10; k++) { win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(sp.x - k * 25), y: Math.round(sp.y), modifiers: ['leftButtonDown'] }); await sleep(30); }
    const mid = await js(`document.body.classList.contains('resizing-x')`);
    win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(sp.x - 250), y: Math.round(sp.y), button: 'left', clickCount: 1 });
    await sleep(500);
    const w1 = await js(`document.querySelector('[data-side]').getBoundingClientRect().width`);
    const saved = (await js(`Z.call('settings:get')`).catch(() => null)) || (await js(`Z.App.settings`));
    check('向左拖动 250 像素：面板变宽 250，拖动中禁止选中文字，松开后记住宽度', Math.abs(w1 - w0 - 250) <= 2 && mid && Number(saved.sidePanelWidth) === Math.round(w1), JSON.stringify({ w0, w1, mid, saved: saved.sidePanelWidth }));
    // 拖得太宽：聊天区至少留 380 像素
    const sp2 = await js(`(() => { const r = document.querySelector('[data-split]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 200 }; })()`);
    win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(sp2.x), y: Math.round(sp2.y), button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 20, y: Math.round(sp2.y), modifiers: ['leftButtonDown'] });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: 20, y: Math.round(sp2.y), button: 'left', clickCount: 1 });
    await sleep(400);
    const chatW = await js(`document.querySelector('.chat-body > .grow').getBoundingClientRect().width`);
    check('拖到最左：聊天区保留最小宽度 380 像素', Math.abs(chatW - 380) <= 3, String(chatW));
    // 键盘微调
    await js(`document.querySelector('[data-split]').focus()`);
    const wk0 = await js(`document.querySelector('[data-side]').getBoundingClientRect().width`);
    await js(`document.querySelector('[data-split]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
    const wk1 = await js(`document.querySelector('[data-side]').getBoundingClientRect().width`);
    check('键盘：分隔条获得焦点后按右方向键，面板变窄 16 像素', Math.abs(wk0 - wk1 - 16) <= 1, `${wk0} → ${wk1}`);
    // 双击恢复默认
    await js(`document.querySelector('[data-split]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await sleep(300);
    const wd = await js(`document.querySelector('[data-side]').getBoundingClientRect().width`);
    check('双击分隔条恢复默认宽度 300', Math.abs(wd - 300) <= 1, String(wd));
    // 记住的宽度：重新打开面板 / 切换对话后保持
    await js(`Z.Chat.setSideWidth(520, true)`);
    await js(`Z.Chat.toggleSide(false)`); await sleep(200);
    check('收起面板时分隔条也隐藏', await js(`document.querySelector('[data-split]').classList.contains('hidden')`));
    await js(`Z.Chat.toggleSide('artifacts')`); await sleep(300);
    await js(`Z.Chat.renderMain()`); await sleep(300);
    check('重新打开、重新渲染后保持上次的宽度 520', Math.abs(await js(`document.querySelector('[data-side]').getBoundingClientRect().width`) - 520) <= 1);
    // 窗口变窄
    win.setSize(1000, 880); await sleep(600);
    const ws = await js(`[document.querySelector('[data-side]').getBoundingClientRect().width, document.querySelector('.chat-body > .grow').getBoundingClientRect().width]`);
    check('窗口变窄：面板自动收缩，聊天区不小于 380', ws[1] >= 379 && ws[0] < 520, JSON.stringify(ws));
    win.setSize(1400, 880); await sleep(600);
    check('窗口恢复：面板回到记住的 520', Math.abs(await js(`document.querySelector('[data-side]').getBoundingClientRect().width`) - 520) <= 1);

    // ---------- 2. 逻辑分析面板 ----------
    fs.mkdirSync(path.join(dir, '.zcraft', 'captures'), { recursive: true });
    fs.copyFileSync(LA_SRC, path.join(dir, '.zcraft', 'captures', '串口-导入.sr'));
    await js(`Z.Chat.toggleSide('logic')`); await sleep(300);
    if (!(await js(`Z.Chat.showHw && Z.Chat.sideTab === 'logic'`))) { await js(`Z.Chat.toggleSide('logic')`); await sleep(300); }
    await waitFor(`!!document.querySelector('[data-la-cv]')`, 10000);
    check('工作面板有"逻辑分析"标签，打开后显示捕获文件和波形', await js(`!!document.querySelector('[data-st="logic"].on') && !!document.querySelector('[data-la-file]') && document.querySelector('[data-la-cv]').height > 0`));
    await waitFor(`/Saleae Logic/.test(document.querySelector('[data-la-st]').textContent)`, 10000);
    check('找到逻辑分析仪（sigrok-cli），"采集"按钮可用', await js(`!document.querySelector('[data-la-cap]').disabled`));
    await js(`document.querySelector('[data-la-go]').click()`);
    await waitFor(`!!document.querySelector('.la-item')`, 10000);
    const dec = await js(`[document.querySelector('.la-text') ? document.querySelector('.la-text').textContent : '', document.querySelectorAll('.la-item').length, document.querySelector('.la-dec').innerText]`);
    check('选"串口 UART"解码：自动判断 115200，解出 "Hello ZCraft"，22 个字节逐条列出', /Hello ZCraft/.test(dec[0]) && dec[1] === 22 && /115200/.test(dec[2]), JSON.stringify(dec).slice(0, 200));
    const v0 = await js(`Z.LogicPanel.view.t1 - Z.LogicPanel.view.t0`);
    await js(`document.querySelectorAll('.la-item')[14].click()`);
    const v1 = await js(`[Z.LogicPanel.view.t0, Z.LogicPanel.view.t1 - Z.LogicPanel.view.t0, Z.LogicPanel.dec.items[14].t]`);
    check('点击解码结果：波形放大并跳到这个字节的位置', v1[1] < v0 && v1[0] <= v1[2] && v1[2] <= v1[0] + v1[1], JSON.stringify({ v0, v1 }));
    await js(`document.querySelector('[data-la-wave]').dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 200, clientY: 50, bubbles: true, cancelable: true }))`);
    check('滚轮缩放波形', await js(`Z.LogicPanel.view.t1 - Z.LogicPanel.view.t0`) < v1[1]);

    // ---------- 3. 官方例程起步 ----------
    let chat = await js(`Z.Chat.chat.id`);
    await send('合成例程起步：做一个点灯程序');
    let cards = [];
    await waitIdle(chat, 180000, async () => {
      const t = await js(`document.querySelector('.perm:not(.done)').innerText.replace(/\\s+/g, ' ')`);
      cards.push(t);
      await js(`(document.querySelector('.perm:not(.done) [data-allow]') || [...document.querySelectorAll('.perm:not(.done) button')].find((b) => /允许|同意|确认/.test(b.textContent))).click(); 1`);
      await sleep(500);
    });
    let m = await lastAssistant(chat);
    // 1.29.0：全量回归里偶尔卡在这一步（单独运行从没复现）。超时时把当时的状态打出来，下次回归直接看原因
    if (await js(`!!(Z.Chat.live[${JSON.stringify(chat)}] && Z.Chat.live[${JSON.stringify(chat)}].running)`).catch(() => false)) {
      try {
        const eng = global.__zcraft && global.__zcraft.engine;
        const tk = eng ? eng.tasks.list ? eng.tasks.list().filter((t) => t.chat_id === chat).pop() : null : null;
        console.log('[e2e] DIAG 例程起步超时：阶段', tk && tk.phase, '步骤', JSON.stringify((tk && tk.steps || []).map((x) => [x.tool, x.status, String(x.result || '').slice(0, 120)])));
        console.log('[e2e] DIAG 卡片', await js(`[...document.querySelectorAll('.perm:not(.done)')].map((e) => e.innerText.replace(/\\s+/g, ' ').slice(0, 200)).join(' ‖ ')`).catch((e) => e.message));
        console.log('[e2e] DIAG 状态行', await js(`(document.querySelector('.stage, [data-stage]') || {}).innerText || ''`).catch(() => ''));
      } catch (e) { console.log('[e2e] DIAG 失败', e.message); }
    }
    check('例程库没装时提示安装：授权卡片写明"官方例程库"、内容和大小', cards.some((c) => /官方例程库/.test(c) && /455/.test(c) && /MB/.test(c)), cards.join(' ‖ ').slice(0, 200));
    check('AI 检索例程 → 复制不依赖 BSP 的点灯例程到空工程 → 编译', JSON.stringify(toolsOf(m)) === JSON.stringify(['example_search', 'chip_pack_install', 'example_search', 'example_start', 'gcc_build']), toolsOf(m).join(','));
    check('项目已信任：复制例程（修改文件）不再单独弹确认，只有安装例程库要确认', cards.length === 1, String(cards.length));
    check('例程文件和来源说明写进了工程', fs.existsSync(path.join(dir, 'Src', 'main.c')) && /BSD-3-Clause/.test(fs.readFileSync(path.join(dir, 'EXAMPLE_SOURCE.txt'), 'utf8')));
    check('用内置 GCC 真实编译通过', /编译成功/.test(textOf(m)), textOf(m).slice(0, 200));

    // ---------- 5. 逻辑分析仪（AI） ----------
    await js(`Z.Chat.newChat()`); await sleep(400); await js(`Z.Chat.setMode('develop')`);
    chat = await js(`Z.Chat.chat.id`);
    await send('合成逻辑分析：看看串口实际发了什么');
    let laCards = 0;
    await waitIdle(chat, 60000, async () => { laCards++; await js(`document.querySelector('.perm:not(.done) [data-deny], .perm:not(.done) button').click(); 1`); });
    m = await lastAssistant(chat);
    check('AI：查状态 → 采集 → 和固件应发的内容对比，结果一致；全程不弹授权（只读）', JSON.stringify(toolsOf(m)) === JSON.stringify(['la_status', 'la_capture', 'la_compare']) && /逻辑分析对比：一致/.test(textOf(m)) && laCards === 0, textOf(m).slice(0, 200));
    const laLog = fs.readFileSync(process.env.ZC_LA_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).pop();
    check('采集命令：fx2lafw，采样率 2M，200 毫秒 = 40 万点，保存到项目的 .zcraft/captures', laLog.includes('fx2lafw:conn=1.6') && laLog.includes('samplerate=2000000') && laLog.includes('400000') && /\.zcraft[\\/]captures[\\/]la-.+\.sr$/.test(laLog[laLog.indexOf('-o') + 1]), JSON.stringify(laLog));
    await js(`Z.Chat.toggleSide('logic')`); await sleep(200);
    if (!(await js(`Z.Chat.sideTab === 'logic' && Z.Chat.showHw`))) await js(`Z.Chat.toggleSide('logic')`);
    await sleep(800);
    check('AI 的采集也出现在逻辑分析面板的文件列表里', await js(`[...document.querySelectorAll('[data-la-file] option')].some((o) => /^la-/.test(o.textContent))`));
  } catch (e) {
    console.log('[e2e] ERROR', e.stack);
    check('没有异常', false, e.message);
  } finally {
    const fail = results.filter((r) => !r.ok).length;
    console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
    app.exit(fail ? 1 : 0);
  }
});
