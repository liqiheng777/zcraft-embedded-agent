process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
process.env.ZCRAFT_E2E = '1';
// 端到端（1.29.1）：设置页重新设计——分类导航、滚动高亮、搜索、开关保存、原有功能入口都还在
// 依赖：模拟大模型（test/mock-llm.js）
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true }));   // 设置页测试用真实默认值（提示把对话转为项目默认开启）
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${String(detail).slice(0, 300)}`); };
const LOG = '/tmp/mock-llm.log';
const logLines = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }); } catch { return []; } };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const shot = async (n) => { if (!process.env.ZC_SHOTS) return; await sleep(600); fs.writeFileSync(path.join(process.env.ZC_SHOTS, 's1291-' + n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const send = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
  const running = (id) => js(`!!(Z.Chat.live[${JSON.stringify(id)}] && Z.Chat.live[${JSON.stringify(id)}].running)`);
  const idle = async (id, ms = 90000) => { await sleep(800); for (let i = 0; i < ms / 200; i++) { if (!(await running(id))) return; const a = await js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=allow]'); if (b) { b.click(); return true; } return false; })()`); if (a) await sleep(300); await sleep(200); } };
  const store = require('../app/src/main/store.js');
  const lastAi = (id) => store.getChat(id).messages.filter((m) => m.role === 'assistant').pop();
  const textOf = (m) => (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const newChatIn = async (pid) => { await js(`Z.Chat.selectProject(${JSON.stringify(pid)}, true)`); await sleep(700); await js(`Z.Chat.setMode('develop')`); await sleep(200); return js(`Z.Chat.chat.id`); };
  const runScenario = async (pid, text, depth) => { const id = await newChatIn(pid); if (depth) await js(`Z.call('chats:update', ${JSON.stringify(id)}, { thinkDepth: ${JSON.stringify(depth)} }).then((c) => { Z.Chat.chat.thinkDepth = ${JSON.stringify(depth)}; return 1; })`); const n0 = logLines().length; await send(text); await idle(id); await sleep(800); return { id, logs: logLines().slice(n0) }; };
  try {
    await waitFor(`!!document.querySelector('[data-input]')`, 8000);
    await js(`(() => { document.querySelectorAll('.modal-mask [data-x], .modal-mask [data-later]').forEach((b) => b.click()); Z.App.go('chat'); return 1; })()`).catch(() => {});
    await waitFor(`!!(Z.Chat && Z.Chat.el && document.querySelector('[data-input]'))`);
    await sleep(1200);
    await js(`Z.App.go('settings')`); await sleep(1500);
    const navs = await js(`[...document.querySelectorAll('.set-nav a')].map((a) => a.textContent.trim()).join('|')`);
    check('左侧分类导航：AI 接口、外观与输入、AI 行为、开发环境、数据与备份、帮助与关于（不出现"数据与隐私"：1.8.0 任务 01 要求隐藏）', navs === 'AI 接口|外观与输入|AI 行为|开发环境|数据与备份|帮助与关于' && !/数据与隐私/.test(await js(`document.querySelector('.page').textContent`)), navs);
    // 原来的入口都还在（其他测试和页面依赖这些钩子）
    const hooks = ['data-theme', 'data-fs', 'data-enter', 'data-explain', 'data-rules', 'data-dcheck', 'data-tier', 'data-autowork', 'data-autoretry', 'data-pnudge', 'data-envc', 'data-env', 'data-ws', 'data-cprow', 'data-keilfind', 'data-keilin', 'data-keilok', 'data-keil', 'data-keildeep', 'data-keiltried', 'data-mystats', 'data-bk', 'data-rs', 'data-mg', 'data-data', 'data-fb', 'data-onb', 'data-res'];
    const miss = await js(`${JSON.stringify(hooks)}.filter((h) => !document.querySelector('.settings [' + h + ']'))`);
    check('原有的设置入口都还在（开源版去掉了账号、更新、体验计划）', miss.length === 0, miss.join(','));
    check('所有设置行都在卡片里（不再有漏在卡片外的行）', await js(`[...document.querySelectorAll('.settings .set-row')].every((r) => r.closest('.card'))`));
    check('默认开启的开关：提示把对话转为项目、平台规则、交付前自检、按复杂度安排流程、遇到障碍自己换方法、断线自动继续', await js(`['data-pnudge','data-rules','data-dcheck','data-tier','data-autowork','data-autoretry'].every((h) => document.querySelector('[' + h + ']').checked)`));
    check('开关统一成拨动开关', await js(`['data-rules','data-dcheck','data-tier','data-autowork','data-autoretry','data-pnudge'].every((h) => document.querySelector('[' + h + ']').closest('.switch'))`));
    await shot('01-top');
    // 点导航：滚到 AI 行为并高亮
    await js(`document.querySelector('[data-nav="ai"]').click()`); await sleep(900);
    check('点"AI 行为"：滚到这一节，导航高亮', await js(`(() => { const sc = document.querySelector('[data-scroll]'); const sec = document.querySelector('.set-sec[data-sec="ai"]'); const r = sec.getBoundingClientRect().top - sc.getBoundingClientRect().top; return r >= 0 && r < 40 && document.querySelector('[data-nav="ai"]').classList.contains('on'); })()`));
    // 改一个开关：保存并显示"已保存"，滚动位置不变
    const before = await js(`Z.App.settings.tierOff ? 1 : 0`);
    await js(`document.querySelector('[data-tier]').click()`); await sleep(400);
    check('拨动开关：设置保存，并显示"已保存"', (await js(`Z.App.settings.tierOff ? 1 : 0`)) !== before && await js(`!!document.querySelector('[data-tier]').closest('.set-row').querySelector('.saved-tip.on')`));
    await shot('02-ai');
    await js(`document.querySelector('[data-tier]').click()`); await sleep(300);
    // 分段按钮会重绘整页：滚动位置保持
    const pos = await js(`document.querySelector('[data-scroll]').scrollTop`);
    await js(`document.querySelector('[data-explain] [data-v="standard"]').click()`); await sleep(800);
    const pos2 = await js(`document.querySelector('[data-scroll]').scrollTop`);
    check('改讲解程度后整页重绘，滚动位置保持不跳回顶部', Math.abs(pos2 - pos) < 30 && await js(`Z.App.settings.explainLevel === 'standard'`), `${pos} → ${pos2}`);
    await js(`document.querySelector('[data-explain] [data-v="concise"]').click()`); await sleep(600);
    // 搜索
    await js(`(() => { const i = document.querySelector('[data-ssearch]'); i.value = 'keil'; i.dispatchEvent(new Event('input')); })()`); await sleep(300);
    const vis = await js(`[...document.querySelectorAll('.set-sec')].filter((s) => !s.classList.contains('hidden')).map((s) => s.dataset.sec).join(',')`);
    check('搜索"keil"：只剩开发环境（Keil 设置）和帮助与关于（资源中心里的 Keil 芯片包）', vis === 'dev,help', vis);
    await shot('03-search');
    await js(`(() => { const i = document.querySelector('[data-ssearch]'); i.value = '找不到的东西xyz'; i.dispatchEvent(new Event('input')); })()`); await sleep(200);
    check('搜不到时显示提示', await js(`!document.querySelector('[data-sempty]').classList.contains('hidden')`));
    await js(`(() => { const i = document.querySelector('[data-ssearch]'); i.value = ''; i.dispatchEvent(new Event('input')); })()`); await sleep(200);
    check('清空搜索恢复全部分类', await js(`document.querySelectorAll('.set-sec.hidden').length === 0`));
    // 深色主题
    await js(`document.querySelector('[data-theme] [data-v="dark"]').click()`); await sleep(800);
    await js(`document.querySelector('[data-nav="data"]').click()`); await sleep(900);
    await shot('04-dark-data');
    await js(`document.querySelector('[data-theme] [data-v="light"]').click()`); await sleep(500);
    // 开源版：AI 接口设置在第一栏，可以保存和测试
    await js(`document.querySelector('[data-nav="endpoint"]').click()`); await sleep(600);
    check('AI 接口：预设、地址、Key、模型和"保存并测试连接"都在', await js(`['data-aipreset','data-aibase','data-aikey','data-aimodel','data-aisave','data-aitest'].every((h) => document.querySelector('[' + h + ']'))`));
  } catch (e) {
    check('运行异常', false, e.stack);
  }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] 1.29.1 设置页：${results.length - fail}/${results.length} 通过`);
  app.exit(fail ? 1 : 0);
});
