process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.16.0）：不属于项目的对话开始做硬件开发时提示"转为项目"
//  1. AI 调用编译 → 这一轮回复下面出现提示卡（原因、芯片）→ 重新渲染后仍在
//  2. 一键转为项目：AI 起名"温湿度监测器"、芯片取对话里的 STM32F103C8T6、项目目标、在默认位置新建文件夹 → 对话移进项目，切到这个项目
//  3. 对话已经确认过工作文件夹时，项目直接用这个文件夹；AI 起名失败时用对话标题兜底；项目名之后可以改
//  4. 以后再说：卡片消失，这个对话不再提示
//  5. 不再提示：全局关闭（设置里的开关同步），设置里重新打开后恢复
//  6. 纯问答不提示
// 依赖：模拟大模型 8100
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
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
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const chatOf = (id) => js(`Z.call('chats:get', ${JSON.stringify(id)})`);
  const send = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
  const idle = async (id) => { await sleep(600); for (let i = 0; i < 300; i++) { if (await js(`!Z.Chat.live[${JSON.stringify(id)}] || !Z.Chat.live[${JSON.stringify(id)}].running`)) return; await sleep(200); } };
  const newPlainChat = async () => { await js(`Z.Chat.selectProject(null, true)`); await sleep(500); return js(`Z.Chat.chat ? Z.Chat.chat.id : null`); };
  const ensureChat = async () => { let id = await newPlainChat(); if (!id) { await send('你好'); await sleep(1500); id = await js(`Z.Chat.chat.id`); } return id; };
  try {
    await waitFor(`!!Z.Chat.el && !!document.querySelector('[data-input]')`);
    await sleep(2000);
    // 新对话、不属于任何项目
    const plain = async () => { for (let i = 0; i < 20; i++) { try { await js(`Z.App.go("chat")`); await sleep(300); await js(`Z.Chat.selectProject(null, true)`); await sleep(400); return; } catch (e) { if (i === 19) throw e; await sleep(500); } } };
    const projBefore = (await js(`Z.call('projects:list')`)).length;

    // ---------- 6. 纯问答不提示 ----------
    await plain();
    await send('PWM 的 PSC 和 ARR 怎么算');
    await sleep(300);
    let id = await js(`Z.Chat.chat.id`);
    await idle(id);
    check('纯问答（没有编译、烧录、写代码）不出现提示', !(await js(`!!document.querySelector('.nudge-card')`)) && !(await chatOf(id)).projectNudge);

    // ---------- 1. 编译 → 提示卡 ----------
    await plain();
    await send('合成转项目：用 STM32F103C8T6 每 2 秒读 DHT11 温湿度，串口打印');
    await sleep(300);
    id = await js(`Z.Chat.chat.id`);
    await idle(id);
    await waitFor(`!!document.querySelector('.nudge-card')`, 5000);
    const card = await js(`(document.querySelector('.nudge-card') || {}).innerText || ''`);
    check('AI 调用编译后，回复下面出现"建议建成项目"提示（写明原因和芯片）', /这个对话在编译，建议建成项目/.test(card) && /STM32F103C8T6/.test(card) && /一键转为项目/.test(card) && /以后再说/.test(card) && /不再提示/.test(card), card.replace(/\s+/g, ' ').slice(0, 160));
    check('提示卡紧跟在触发它的那条回复后面', await js(`(() => { const c = document.querySelector('.nudge-card'); const p = c && c.previousElementSibling; return !!p && !c.nextElementSibling; })()`));
    await js(`Z.Chat.renderMain()`); await sleep(300);
    check('重新渲染（切换回来）后提示仍在', await js(`!!document.querySelector('.nudge-card')`));

    // ---------- 2. 一键转为项目 ----------
    await js(`document.querySelector('[data-nz-go]').click()`);
    await waitFor(`!document.querySelector('.nudge-card') && Z.Chat.chat && !!Z.Chat.chat.projectId`, 20000);
    await sleep(500);
    const plist = await js(`Z.call('projects:list')`);
    const p1 = plist.find((x) => x.name === '温湿度监测器');
    const c1 = await chatOf(id);
    check('建成项目：AI 起名"温湿度监测器"，芯片 STM32F103C8T6', !!p1 && p1.mcu === 'STM32F103C8T6' && plist.length === projBefore + 1, JSON.stringify(p1 && { name: p1.name, mcu: p1.mcu }));
    check('项目文件夹建在默认位置（文档/ZCraft/温湿度监测器）', !!p1 && path.resolve(p1.path) === path.join(ud, 'docs', 'ZCraft', '温湿度监测器') && fs.existsSync(p1.path), p1 && p1.path);
    const goal = p1 ? await js(`Z.call('context:get', ${JSON.stringify(p1.id)}).then((c) => (c.ctx.requirements || []).filter((r) => r.kind === 'goal').map((r) => r.content).join()).catch(() => '')`) : '';
    check('项目目标由 AI 概括写入', /温湿度/.test(goal), goal);
    check('对话移进了新项目，界面切到这个项目，提示卡不再显示', c1.projectId === p1.id && c1.projectNudge.status === 'converted' && await js(`Z.Chat.projectId === ${JSON.stringify(p1.id)} && Z.Chat.chat.id === ${JSON.stringify(id)}`));
    const toast = await js(`[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' ')`);
    check('提示：已建成项目，名字可以在项目设置里修改', /已建成项目「温湿度监测器」/.test(toast) && /项目设置里修改/.test(toast), toast);
    // 之后改名
    const renamed = await js(`Z.call('projects:save', { ...(${JSON.stringify(p1)}), name: '我的温湿度计' })`);
    check('项目名之后可以改', renamed.name === '我的温湿度计');
    // 在项目里继续对话：AI 下一轮看到的是项目上下文
    await send('合成转项目：再编译一次');
    await idle(id);
    check('移进项目后继续聊，不再提示', !(await js(`!!document.querySelector('.nudge-card')`)));

    // ---------- 3. 已有工作文件夹 + 起名失败 ----------
    const wd = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-mycode-'));
    fs.writeFileSync(path.join(wd, 'main.c'), 'int main(void){for(;;);}\n');
    await plain();
    await send('合成转项目：起名失败的情况，GD32F103C8T6 点灯');
    await sleep(300);
    const id3 = await js(`Z.Chat.chat.id`);
    await idle(id3);
    await js(`Z.call('engine:setWorkDir', ${JSON.stringify(id3)}, ${JSON.stringify(wd)})`);
    await js(`Z.Chat.open(${JSON.stringify(id3)})`); await sleep(400);
    await js(`document.querySelector('[data-nz-go]').click()`);
    await waitFor(`Z.Chat.chat && Z.Chat.chat.id === ${JSON.stringify(id3)} && !!Z.Chat.chat.projectId`, 20000);
    const c3 = await chatOf(id3);
    const p3 = (await js(`Z.call('projects:list')`)).find((x) => x.id === c3.projectId);
    check('对话已确认过工作文件夹：项目直接用这个文件夹（代码还在原处）', !!p3 && path.resolve(p3.path) === wd && fs.existsSync(path.join(wd, 'main.c')), p3 && p3.path);
    check('AI 起名失败时用对话标题兜底，芯片取 GD32F103C8T6', !!p3 && /起名失败的情况/.test(p3.name) && p3.mcu === 'GD32F103C8T6' && c3.projectNudge.namedBy === 'fallback', JSON.stringify(p3 && { n: p3.name, m: p3.mcu }));

    // ---------- 4. 以后再说 ----------
    await plain();
    await send('合成转项目：STM32F411CEU6 跑马灯');
    await sleep(300);
    const id4 = await js(`Z.Chat.chat.id`);
    await idle(id4);
    await waitFor(`!!document.querySelector('.nudge-card')`, 5000);
    await js(`document.querySelector('[data-nz-later]').click()`);
    await sleep(500);
    check('以后再说：卡片消失，记录为已关闭', !(await js(`!!document.querySelector('.nudge-card')`)) && (await chatOf(id4)).projectNudge.status === 'dismissed');
    await send('合成转项目：再编译一次');
    await idle(id4);
    await js(`Z.Chat.renderMain()`); await sleep(300);
    check('同一个对话之后不再提示', !(await js(`!!document.querySelector('.nudge-card')`)));

    // ---------- 5. 不再提示 ----------
    await plain();
    await send('合成转项目：STM32G030F6P6 按键');
    await sleep(300);
    const id5 = await js(`Z.Chat.chat.id`);
    await idle(id5);
    await waitFor(`!!document.querySelector('.nudge-card')`, 5000);
    await js(`document.querySelector('[data-nz-off]').click()`);
    await sleep(600);
    const st = await js(`Z.App.settings.projectNudgeOff`);
    check('不再提示：全局关闭，并告诉用户在设置里能重新打开', st === true && /设置 → AI 行为/.test(await js(`[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' ')`)));
    await plain();
    await send('合成转项目：STM32F030F4P6 串口');
    await sleep(300);
    const id6 = await js(`Z.Chat.chat.id`);
    await idle(id6);
    check('关闭后，新对话编译也不再提示', !(await js(`!!document.querySelector('.nudge-card')`)) && !(await chatOf(id6)).projectNudge);
    await js(`Z.App.go('settings')`); await sleep(800);
    check('设置 → 对话：开关显示为关闭', await js(`!!document.querySelector('[data-pnudge]') && !document.querySelector('[data-pnudge]').checked`));
    await js(`(() => { const c = document.querySelector('[data-pnudge]'); c.checked = true; c.dispatchEvent(new Event('change')); })()`);
    await sleep(400);
    check('设置里重新打开', (await js(`Z.App.settings.projectNudgeOff`)) === false);
    await js(`Z.App.go('chat')`); await sleep(500);
    await plain();
    await send('合成转项目：STM32F103RCT6 定时器');
    await sleep(300);
    const id7 = await js(`Z.Chat.chat.id`);
    await idle(id7);
    check('重新打开后，新对话又会提示', await waitFor(`!!document.querySelector('.nudge-card')`, 5000));
    void ensureChat;
  } catch (e) {
    console.log('[e2e] ERROR', e.stack);
    check('没有异常', false, e.message);
  } finally {
    const fail = results.filter((r) => !r.ok).length;
    console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
    app.exit(fail ? 1 : 0);
  }
});
