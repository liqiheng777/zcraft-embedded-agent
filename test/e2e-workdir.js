process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.8.0 任务 08）：没有工作目录时不写文件、不落到默认工作区；AI 通过卡片请用户选择 / 新建目录；
// 确认后文件写在用户的目录里；下一轮相对路径也落在这个目录；"暂不选择"时不写任何文件。
// 依赖：模拟大模型 8100（test/mock-llm.js 的"工作目录测试"场景）
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots-workdir';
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
const walk = (d) => { const o = []; try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) o.push(...walk(f)); else o.push(f); } } catch { /* none */ } return o; };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 880);
  const js = (code) => win.webContents.executeJavaScript(code);
  const shot = async (name) => { await win.webContents.insertCSS('.upd-banner{display:none!important}'); await sleep(300); fs.writeFileSync(path.join(OUT, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr)) return true; await sleep(200); } return false; };
  const type = (t) => js(`document.querySelector('[data-input]').value = ${JSON.stringify(t)}`);
  const allowAll = () => js(`(() => { const b = document.querySelector('.perm:not(.done):not(.ask) [data-a=allow]'); if (b) { b.click(); return true; } return false; })()`);
  const finish = async (id) => { for (let i = 0; i < 150; i++) { await allowAll(); if (!(await js(`!!Z.Chat.live[${JSON.stringify(id)}]`))) return; await sleep(300); } };
  try {
    await waitFor(`!!Z.Chat.el`); await sleep(800);
    const defWs = await js(`Z.App.settings.workspaceDir`);
    const before = walk(defWs).length;
    await js(`Z.Chat.newChat ? Z.Chat.newChat() : null`); await sleep(400);
    await js(`Z.Chat.setMode && Z.Chat.setMode('develop')`); await sleep(200);

    // ---------- A. 暂不选择：不写任何文件 ----------
    await type('工作目录测试：生成 led.c');
    await js(`document.querySelector('[data-send]').click()`);
    await waitFor(`!!document.querySelector('.perm.ask:not(.done) [data-wd]')`, 20000);
    await shot('01-选择工作目录卡片-Linux');
    const chatA = await js(`Z.Chat.chat.id`);
    await js(`document.querySelector('.perm.ask:not(.done) [data-cancel]').click()`);
    await finish(chatA);
    let m = (await js(`Z.call('chats:get', ${JSON.stringify(chatA)})`)).messages.filter((x) => x.role === 'assistant').slice(-1)[0];
    const tools = (m.blocks || []).filter((b) => b.type === 'tool');
    check('没有工作目录时写文件被程序拒绝（不是靠提示词）', tools[0] && /Write/.test(tools[0].name) && /还没有确认工作目录/.test(tools[0].result || ''), (tools[0] && tools[0].result || '').slice(0, 60));
    check('"暂不选择"：AI 等待，不写任何文件，默认工作区没有新文件', /等待/.test((m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('')) && walk(defWs).length === before && !walk(ud).some((f) => /led\.c$/.test(f)), String(walk(defWs).length - before));

    // ---------- B. 新建目录并确认：文件写在用户目录 ----------
    await js(`Z.Chat.newChat ? Z.Chat.newChat() : null`); await sleep(400);
    const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zc-wd-')), '我的 工程', 'led-demo');   // 在用户数据目录之外（数据目录会被拒绝，另测）
    await type('工作目录测试：生成 led.c（第二次）');
    await js(`document.querySelector('[data-send]').click()`);
    await waitFor(`!!document.querySelector('.perm.ask:not(.done) [data-wd]')`, 20000);
    const chatB = await js(`Z.Chat.chat.id`);
    await js(`(() => { const c = document.querySelector('.perm.ask:not(.done)'); c.querySelector('[data-wd]').value = ${JSON.stringify(target)}; c.querySelector('[data-ok]').click(); })()`);
    await sleep(600);
    const errNoCreate = await js(`(() => { const e = document.querySelector('.perm.ask:not(.done) [data-wderr]'); return e && !e.classList.contains('hidden') ? e.innerText : ''; })()`);
    check('目录不存在且没勾"新建"：卡片提示，不自动创建', /不存在/.test(errNoCreate) && !fs.existsSync(target), errNoCreate.slice(0, 60));
    const rej = await js(`Z.call('engine:setWorkDir', ${JSON.stringify(chatB)}, ${JSON.stringify(ud)}, { create: true })`).catch((e) => ({ ok: false, error: e.message }));
    check('ZCraft 自己的数据目录不能当工作目录', rej && rej.ok === false, JSON.stringify(rej).slice(0, 80));
    await js(`(() => { const c = document.querySelector('.perm.ask:not(.done)'); c.querySelector('[data-wdnew]').checked = true; c.querySelector('[data-ok]').click(); })()`);
    await finish(chatB);
    check('确认后文件写在用户选择的目录（绝对路径），默认工作区没有新文件', fs.existsSync(path.join(target, 'led.c')) && walk(defWs).length === before, walk(target).join(','));
    const c = await js(`Z.call('chats:get', ${JSON.stringify(chatB)})`);
    check('对话记住了工作目录', c.workDir === target, c.workDir);
    await shot('02-已确认工作目录-Linux');

    // ---------- C. 下一轮：相对路径落在工作目录 ----------
    await type('工作目录第二轮：写 main.c');
    await js(`document.querySelector('[data-send]').click()`);
    await sleep(800);
    await finish(chatB);
    check('下一轮引擎就在工作目录里运行：相对路径 main.c 写在工作目录', fs.existsSync(path.join(target, 'main.c')) && !walk(ud).some((f) => /no-workdir\/main\.c$/.test(f)), walk(target).map((f) => path.basename(f)).join(','));
  } catch (e) {
    check('脚本执行', false, e.stack || e.message);
  }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
  app.exit(fail ? 1 : 0);
});
