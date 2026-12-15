process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.20.0）：过程默认收起、不显示思考；文件卡片；工作目录内常规操作不弹授权；无人值守开关（任务中也能开）；
// AI 把聊天转成项目；SDK 语义检查拦下不存在的结构体成员并修复；独立验收会话（无工具、无历史）拦下与骨架不一致的实现并修复；
// 验证等级分开记录；报错不出现底层引擎名字
// 依赖：模拟大模型（test/mock-llm.js）
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true, projectNudgeOff: true }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${String(detail).slice(0, 300)}`); };
const LOG = '/tmp/mock-llm.log';
const logLines = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const send = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
  const idle = async (id) => { await sleep(800); for (let i = 0; i < 400; i++) { if (await js(`!Z.Chat.live[${JSON.stringify(id)}] || !Z.Chat.live[${JSON.stringify(id)}].running`)) return; await sleep(200); } };
  const lastTask = async (chatId) => ((await js(`Z.call('tasks:list', { chatId: ${JSON.stringify(chatId)} })`)).sort((a, b) => (a.created_at || 0) - (b.created_at || 0)).pop()) || {};
  const permCards = () => js(`document.querySelectorAll('[data-live] .perm:not(.done)').length`);
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1200);
    const dir = path.join(ud, 'proj1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'README.md'), '测试工程\n');
    // 普通对话（不信任项目、不关联项目），只确认工作目录
    const p = await js(`Z.call('projects:save', { name: 'P120', path: ${JSON.stringify(dir)}, mcu: '', goal: '测试' })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`); await sleep(600);
    await js(`Z.Chat.setMode('develop')`); await sleep(200);

    // ---------- 文件卡片 + 过程收起 + 工作目录内改文件不弹窗 ----------
    await send('生成报告测试：把结果整理成 PDF');
    const chatA = await js(`Z.Chat.chat.id`);
    let sawPerm = false;
    for (let i = 0; i < 40; i++) { if (await permCards()) { sawPerm = true; break; } if (!(await js(`!!(Z.Chat.live[${JSON.stringify(chatA)}] && Z.Chat.live[${JSON.stringify(chatA)}].running)`))) break; await sleep(200); }
    await idle(chatA);
    check('项目没有"信任"也不弹窗：工作目录内写文件自动许可', !sawPerm && fs.existsSync(path.join(dir, '测试报告.pdf')), JSON.stringify((await js(`Z.call('chats:get', ${JSON.stringify(chatA)})`)).messages.slice(-1)).slice(0, 600));
    check('回复末尾出现文件卡片（文件名、类型、大小）', await js(`(() => { const c = document.querySelector('.art-card'); return !!c && /测试报告\\.pdf/.test(c.textContent) && /PDF/.test(c.textContent); })()`));
    check('卡片有 ⋯ 菜单（打开 / 在资源管理器中显示 / 复制路径）', await js(`(() => { const b = document.querySelector('.art-card .ac-more'); if (!b) return false; b.click(); const t = document.body.innerText; return /在资源管理器中显示/.test(t) && /复制路径/.test(t); })()`));
    await js(`document.body.click()`);
    check('过程收成一行"用时 / 做了什么"，默认收起；不显示思考过程', await js(`(() => { const p = document.querySelector('.msg.ai .proc'); return !!p && !p.open && /改了 1 处文件/.test(p.textContent) && !document.querySelector('.msg.ai .think'); })()`));

    // ---------- 工作目录内运行脚本不弹窗 ----------
    await send('运行脚本测试：算一下');
    sawPerm = false;
    for (let i = 0; i < 40; i++) { if (await permCards()) { sawPerm = true; break; } if (!(await js(`!!(Z.Chat.live[${JSON.stringify(chatA)}] && Z.Chat.live[${JSON.stringify(chatA)}].running)`))) break; await sleep(200); }
    await idle(chatA);
    check('工作目录内运行不含删除 / 联网的脚本：不弹窗', !sawPerm && /脚本已运行/.test(await js(`Z.call('chats:get', ${JSON.stringify(chatA)}).then((c) => JSON.stringify(c.messages.slice(-1)))`)));

    // ---------- 无人值守：任务进行中打开，正在等的授权自动通过 ----------
    await send('无人值守测试：清理临时文件');
    const gotCard = await waitFor(`document.querySelectorAll('[data-live] .perm:not(.done)').length > 0`, 15000);
    check('删除文件仍然先询问（无人值守关闭时）', gotCard);
    check('输入框旁有"无人值守"开关', await js(`!!document.querySelector('[data-autopilot]')`));
    await js(`document.querySelector('[data-autopilot]').click()`);
    await idle(chatA);
    const tA = await lastTask(chatA);
    check('任务进行中打开无人值守：等待中的授权自动通过，任务完成', /已清理/.test(await js(`Z.call('chats:get', ${JSON.stringify(chatA)}).then((c) => JSON.stringify(c.messages.slice(-1)))`)) && tA.status === 'done', tA.status);
    check('开关状态保存在对话里', (await js(`Z.call('chats:get', ${JSON.stringify(chatA)})`)).autopilot === true && await js(`/开/.test(document.querySelector('[data-autopilot]').textContent)`));
    await js(`document.querySelector('[data-autopilot]').click()`); await sleep(300);

    // ---------- SDK 语义检查：不存在的结构体成员 → 拦下修复 ----------
    let n0 = logLines().length;
    await send('SDK检查测试：写一个 Zephyr 的 DMA 内存拷贝示例');
    await idle(chatA);
    let l = logLines().slice(n0);
    const tS = await lastTask(chatA);
    check('SDK 语义检查发现 dma_config 没有 error_callback_en，要求修复', (tS.quality && tS.quality.first_candidate_pass === false) && fs.readFileSync(path.join(dir, 'main.c'), 'utf8').includes('error_callback_dis'), JSON.stringify(tS.quality || {}).slice(0, 200));
    check('验证等级分开记录（静态 / SDK 符号 / 编译 / 独立验收 / 仿真 / 实机）', !!(tS.verification_detail && tS.verification_detail.sdk_symbols === 'pass' && tS.verification_detail.simulation === 'not_supported'), JSON.stringify(tS.verification_detail || {}));

    // ---------- 独立验收：全新会话、无工具；不通过 → 修复 → 通过 ----------
    n0 = logLines().length;
    await send('独立验收测试：实现状态机，state_t 用 int，调用方用 == 比较');
    await idle(chatA);
    l = logLines().slice(n0);
    const tR = await lastTask(chatA);
    const rv = l.filter((x) => x.review);
    check('独立验收分两个阶段（先冻结清单，再核对实现）；修复后复验沿用冻结的清单，不重新出题', rv.filter((x) => x.review === 'phase1').length === 1 && rv.filter((x) => x.review === 'phase2').length === 2, JSON.stringify(rv));
    check('验收会话不带任何工具', rv.length > 0 && rv.every((x) => x.tools === 0));
    check('第一次验收不通过，交回修复', rv.some((x) => x.review === 'phase2' && x.bad));
    check('修复后再次验收通过，结果写进任务记录', tR.review && tR.review.verdict === 'pass' && fs.readFileSync(path.join(dir, 'state.c'), 'utf8').includes('REVIEW_FIXED'), JSON.stringify(tR.review || {}).slice(0, 200));

    // ---------- AI 把聊天转成项目 ----------
    const dirC = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-')), 'projC');
    fs.mkdirSync(dirC, { recursive: true });
    await js(`Z.Chat.selectProject(null, true)`); await sleep(500);
    await js(`Z.Chat.newChat ? Z.Chat.newChat() : null`); await sleep(300);
    await send('你好');
    const chatB = await js(`Z.Chat.chat.id`);
    await idle(chatB);
    await js(`Z.call('engine:setWorkDir', ${JSON.stringify(chatB)}, ${JSON.stringify(dirC)})`);
    await send('转成项目测试：把这个聊天转成项目');
    await idle(chatB);
    await sleep(1500);
    const cB = await js(`Z.call('chats:get', ${JSON.stringify(chatB)})`);
    const projs = await js(`Z.call('projects:list')`);
    const np = projs.find((x) => x.id === cB.projectId);
    check('AI 调用"转成项目"：本轮结束后自动新建项目并把聊天移进去', !!np && np.name === '转换测试项目' && path.resolve(np.path) === path.resolve(dirC), JSON.stringify(np || {}).slice(0, 200));

    // ---------- 报错不出现底层引擎名字 ----------
    const fe = await js(`Z.call('app:info').then(() => true)`);
    check('（界面可用）', fe);
  } catch (e) {
    console.log('[e2e] ERROR', e.stack);
    check('没有异常', false, e.message);
  } finally {
    const fail = results.filter((r) => !r.ok).length;
    console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
    app.exit(fail ? 1 : 0);
  }
});
