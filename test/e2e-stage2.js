process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.7.0 第二阶段）：006 渐进建项目 + 硬件信息提问卡片、004 右侧工作区（文件 / 进行中 / 授权）、
// 008 本对话授权的预授权与撤销。
// 依赖：模拟大模型 8100（test/mock-llm.js 的"问主控"场景）
const { app, BrowserWindow, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const OUT = '/tmp/shots-stage2';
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
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${String(detail).slice(0, 300)}`); };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 880);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  win.webContents.on('console-message', (e, l, m) => { if (l >= 3) console.log('[console]', m); });
  const shot = async (name) => { await win.webContents.insertCSS('.upd-banner{display:none!important}'); await sleep(300); fs.writeFileSync(path.join(OUT, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr)) return true; await sleep(200); } return false; };
  try {
    await waitFor(`!!Z.Chat.el`);
    const dir = path.join(ud, 'quick-led');
    fs.mkdirSync(path.join(dir, 'User'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'User', 'main.c'), '#include "stm32f10x.h"\nint main(void)\n{\n    while (1) { }\n}\n');
    fs.writeFileSync(path.join(dir, 'User', 'gbk.txt'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]));   // "中文"（GB18030）
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });

    // ---------- 006 直接开始：只选文件夹 ----------
    await js(`Z.Project.open()`);
    await waitFor(`!!document.querySelector('.modal [data-pick]')`);
    await js(`document.querySelector('.modal [data-pick]').click()`);
    await waitFor(`document.querySelector('.modal [name=path]').value.length > 0`);
    await shot('01-新建项目-直接开始-Linux');
    check('006 新建项目窗口有"直接开始"，不要求先填主控', await js(`!!document.querySelector('.modal [data-quick]')`));
    await js(`document.querySelector('.modal [data-quick]').click()`);
    await waitFor(`!document.querySelector('.modal')`);
    const projs = await js(`Z.call('projects:list')`);
    const pr = projs.find((p) => p.path === dir);
    check('006 只用文件夹就创建了项目（名称取文件夹名，主控留空）', !!pr && pr.name === 'quick-led' && !pr.mcu, JSON.stringify(pr && { name: pr.name, mcu: pr.mcu }));
    await sleep(600);

    // ---------- 006 硬件信息提问卡片（回归：不能渲染成授权卡片） ----------
    await js(`Z.Chat.setMode('develop')`);
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = '问主控：帮我写个 LED 驱动'; document.querySelector('[data-send]').click(); })()`);
    const chatId = await js(`Z.Chat.chat.id`);
    await sleep(400);
    check('新对话发送第一条消息后输入框清空（回归）', await js(`document.querySelector('[data-input]').value === ''`), await js(`document.querySelector('[data-input]').value`));
    const got = await waitFor(`!!document.querySelector('.perm.ask:not(.done) [data-v]')`, 20000);
    const card = await js(`(() => { const a = document.querySelector('.perm.ask:not(.done)'); return a ? { q: a.innerText.slice(0, 80), allowBtn: !!a.querySelector('[data-a]'), opts: a.querySelectorAll('[data-opt]').length } : null; })()`);
    await shot('02-硬件信息提问卡片-Linux');
    check('006 hardware_ask 显示为提问卡片（有选项、输入框、"我不知道"），没有"允许 / 拒绝"按钮', got && card && !card.allowBtn && card.opts === 2, JSON.stringify(card));
    await js(`document.querySelector('.perm.ask:not(.done) [data-opt="STM32F103C8T6"]').click()`);
    await waitFor(`!Z.Chat.live[${JSON.stringify(chatId)}]`, 20000);
    const ctx = (await js(`Z.call('context:get', ${JSON.stringify(pr.id)})`)).ctx;
    const prAfter = (await js(`Z.call('projects:list')`)).find((p) => p.id === pr.id);
    const msgs = (await js(`Z.call('chats:get', ${JSON.stringify(chatId)})`)).messages;
    const tool = msgs.filter((m) => m.role === 'assistant').flatMap((m) => m.blocks || []).find((b) => b.type === 'tool' && /hardware_ask/.test(b.name));
    check('006 回答记入项目档案（来源：用户确认），项目主控同步更新', ctx.hardware_profile.mcu === 'STM32F103C8T6' && ctx.hardware_profile.facts.some((f) => f.key === 'mcu' && f.source === 'user_confirmed') && prAfter.mcu === 'STM32F103C8T6', JSON.stringify({ mcu: ctx.hardware_profile.mcu, facts: ctx.hardware_profile.facts, pmcu: prAfter.mcu }));
    check('006 工具结果是"已回答"而不是"已取消"', !!tool && !/cancelled/.test(String(tool.result)), String(tool && tool.result).slice(0, 160));

    // ---------- 004 右侧"文件"页 ----------
    await js(`Z.Chat.toggleSide('files')`);
    await waitFor(`!!document.querySelector('[data-wsr="User"]')`);
    await js(`document.querySelector('[data-wsr="User"]').click()`);
    await waitFor(`!!document.querySelector('[data-wsr="User/main.c"]')`);
    const hidden = await js(`!document.querySelector('[data-wsr=".zcraft"]')`);
    await js(`document.querySelector('[data-wsr="User/main.c"]').click()`);
    const pv = await waitFor(`/stm32f10x/.test(document.querySelector('[data-side]').innerText)`, 5000);
    await shot('03-右侧文件页-Linux');
    check('004 文件页：浏览项目目录、隐藏 .zcraft 等内部目录、预览源文件', pv && hidden);
    await js(`document.querySelector('[data-wsr="User/gbk.txt"]').click()`);
    check('004 文件预览能识别 GB18030 编码（Keil 工程常见）', await waitFor(`document.querySelector('[data-side]').innerText.includes('中文')`, 5000));
    const outside = await js(`Z.call('ws:read', ${JSON.stringify(chatId)}, '../../etc/passwd').then(() => 'read', (e) => 'blocked:' + e.message)`);
    check('004 文件页不能读取项目文件夹以外的路径', /^blocked/.test(outside), outside);

    // ---------- 008 预授权与撤销（成果页"本对话的授权"） ----------
    await js(`Z.Chat.toggleSide('artifacts')`);
    await waitFor(`!!document.querySelector('[data-pregrant="file_edit"]')`);
    await js(`document.querySelector('[data-pregrant="file_edit"]').click()`);
    await waitFor(`!!document.querySelector('[data-revoke]')`);
    let grants = await js(`Z.call('perm:list', ${JSON.stringify(chatId)})`);
    await shot('04-本对话的授权-Linux');
    check('008 可在右侧预先授权"修改工程文件"，范围限定在本项目文件夹', grants.length === 1 && grants[0].category === 'file_edit' && /quick-led/.test(grants[0].label), JSON.stringify(grants));
    const shellGrant = await js(`Z.call('perm:grant', ${JSON.stringify(chatId)}, 'shell').then(() => 'granted', (e) => 'refused')`);
    check('008 命令行 / 烧录不能预授权（只能在弹窗里逐次允许）', shellGrant === 'refused', shellGrant);
    await js(`document.querySelector('[data-revoke]').click()`);
    await sleep(600);
    grants = await js(`Z.call('perm:list', ${JSON.stringify(chatId)})`);
    check('008 撤销后授权清空', grants.length === 0, JSON.stringify(grants));

  } catch (e) {
    check('脚本执行', false, e.stack || e.message);
  }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  app.exit(fail ? 1 : 0);
});
