process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.31.0）：任务中随时发消息（普通气泡、直接进当前任务）、图片直接交给模型（开始时 / 任务中）、
// 防原地打转（重复同样的失败被逐级拦下）、一轮中途自动压缩后重新交回状态、查资料子任务、系统提示前缀跨轮不变。
// 依赖：模拟大模型 8100（test/mock-llm.js 的 1310 场景）。全部是合成数据。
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
const SHOTS = process.env.ZC_SHOTS || '';
const LOG = '/tmp/mock-llm.log';
const logLines = (key) => fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }).filter((x) => key in x);

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const send = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); document.querySelector('[data-send]').click(); })()`);
  const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(SHOTS, name + '.png'), img.toPNG()); };
  const allowAll = () => js(`(() => { let n = 0; document.querySelectorAll('.perm:not(.done) [data-a=allow]').forEach((b) => { b.click(); n++; }); return n; })()`);
  const idle = async (ms = 60000) => { for (let i = 0; i < ms / 300; i++) { await allowAll(); const busy = await js(`!!(Z.Chat.chat && Z.Chat.live && Z.Chat.live[Z.Chat.chat.id])`); if (!busy) return true; await sleep(300); } return false; };
  const lastReply = () => js(`(() => { const m = Z.Chat.chat.messages.filter((x) => x.role === 'assistant').pop(); return m ? (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\\n') : ''; })()`);
  const addImage = () => js(`(async () => { const c = document.createElement('canvas'); c.width = 80; c.height = 50; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 80, 50); g.fillStyle = '#c00'; g.fillRect(10, 10, 60, 30); const b = await new Promise((r) => c.toBlob(r, 'image/png')); await Z.Chat.addImages([new File([b], 'wire.png', { type: 'image/png' })]); return Z.Chat.attachments.length; })()`);
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1200);
    const dir = path.join(ud, 'proj');
    fs.mkdirSync(path.join(dir, 'Src'), { recursive: true });
    const p = await js(`Z.call('projects:save', { name: '温控板', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '测试' })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`); await sleep(600);
    await js(`Z.Chat.setMode('develop')`); await sleep(200);
    fs.writeFileSync(LOG, '');

    // ---------- 1. 系统提示前缀跨轮不变（中间写一条计划记录：以前它在系统提示里，会让缓存失效） ----------
    await send('前缀测试1310 第1轮');
    await idle();
    try { require('../app/src/main/planlog').add(dir, { kind: 'decision', by: 'ai', text: '串口改用 USART2（PA2/PA3）', task_id: 't1' }); } catch (e) { console.log('planlog', e.message); }
    await send('前缀测试1310 第2轮');
    await idle();
    const pf = logLines('prefix1310');
    const t1 = pf.filter((x) => x.turn === '1'), t2 = pf.filter((x) => x.turn === '2');
    check('两轮之间写了计划记录，系统提示和工具说明完全不变（前缀缓存能命中）', t1.length && t2.length && t1[0].prefix1310 === t2[0].prefix1310 && t1[0].tools === t2[0].tools, JSON.stringify(pf));

    // ---------- 2. 开始时带图片：图片直接交给模型，不再先在服务器识别成文字 ----------
    const visBefore = logLines('vision').length;
    await addImage();
    await send('看图测试1310：看看这张接线图');
    await idle();
    const im1 = logLines('img1310').pop() || {};
    check('带图片的消息：模型直接收到图片块（1 张），没有调用服务器识图', im1.img1310 === 1 && logLines('vision').length === visBefore, JSON.stringify(im1));
    check('回复基于图片', /看到了 1 张图片/.test(await lastReply()), await lastReply());

    // ---------- 3. 任务进行中发消息（带图片）：普通气泡、不弹提示、下一步直接被当前任务看到 ----------
    await send('看图测试1310 慢：先等一下再看');
    await waitFor(`!!(Z.Chat.live && Z.Chat.live[Z.Chat.chat.id])`, 10000);
    await allowAll();
    await waitFor(`[...document.querySelectorAll('[data-live] .tool')].length > 0 || !!document.querySelector('[data-live] .proc')`, 15000);
    await addImage();
    await send('任务进行中补一张图：按这个接线改');
    const bubble = await waitFor(`!!document.querySelector('[data-live] .steer-msg .bubble') && !!document.querySelector('[data-live] .steer-msg .imgs img')`, 6000);
    const toasts = await js(`[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')`);
    await sleep(600);
    await js(`(() => { const e = document.querySelector('[data-live] .steer-msg'); if (e) e.scrollIntoView({ block: 'center' }); })()`); await sleep(300);
    await shot('s1310-01-任务中发消息');
    const chatId = await js(`Z.Chat.chat.id`);
    const q = await js(`Z.call('engine:inputs', ${JSON.stringify(chatId)})`);
    const it = q.items.find((x) => /任务进行中补一张图/.test(x.text)) || {};
    check('任务进行中发的消息：显示成和平时一样的气泡（带图片），没有"已排队 / 已送进"提示', bubble && !/已排队|已送进当前任务/.test(toasts), toasts);
    check('这条消息直接送进当前任务（不是排队）', it.kind === 'steer', JSON.stringify(it).slice(0, 160));
    await idle();
    const r3 = await lastReply();
    const im2 = logLines('img1310').pop() || {};
    check('当前任务在下一步看到了这条消息和图片（同一轮回复里处理）', /看到了 1 张图片（含任务进行中发来的）/.test(r3) && im2.steer, r3 + ' ' + JSON.stringify(im2));
    await shot('s1310-02-任务中消息已处理');
    const asmsgs = await js(`Z.Chat.chat.messages.filter((m) => m.role === 'user').map((m) => m.text)`);
    check('任务中发的消息没有再作为新一轮重复执行', !asmsgs.some((t) => /任务进行中补一张图/.test(t)), JSON.stringify(asmsgs));

    // ---------- 4. 当前任务已经在收尾时才会排队：排队的消息也显示成气泡 ----------
    await send('看图测试1310 慢：再等一下');
    await waitFor(`!!(Z.Chat.live && Z.Chat.live[Z.Chat.chat.id])`, 10000);
    await allowAll();
    await js(`Z.call('engine:submit', ${JSON.stringify(chatId)}, { id: 'in_q1310', text: '这条在任务结束后处理', mode: 'queue' })`);
    const qb = await waitFor(`!!document.querySelector('[data-queue] .queue-item.qbubble .bubble')`, 5000);
    const qnote = await js(`(document.querySelector('[data-queue] .qbubble small') || {}).textContent || ''`);
    await shot('s1310-03-排队气泡');
    check('排队的消息显示成气泡，下面一行小字说明"当前任务结束后处理"', qb && /当前任务结束后处理/.test(qnote), qnote);
    await idle(90000);

    // ---------- 5. 防原地打转：同样的失败反复出现 → 3 次提醒、5 次先写分析、8 次暂停同类命令 ----------
    fs.writeFileSync(LOG, '');
    await send('打转测试1310：把自测跑通');
    await idle(120000);
    const lp = logLines('loop1310');
    const maxN = Math.max(0, ...lp.map((x) => x.loop1310));
    const r5 = await lastReply();
    const ranCmds = await js(`(() => { const m = Z.Chat.chat.messages.filter((x) => x.role === 'assistant').pop(); return (m.blocks || []).filter((b) => b.type === 'tool' && b.status !== 'denied' && !/已暂停|先用文字/.test(b.result || '')).length; })()`);
    check('同样的失败重复：第 8 次之后同类命令被暂停，AI 停止重试并说明原因（没有跑到 20 次）', /已停止重试/.test(r5) && maxN <= 12, `maxN=${maxN} ran=${ranCmds} ${r5.slice(0, 60)}`);
    check('真正执行的重复命令不超过 8 次', ranCmds <= 8, String(ranCmds));
    const sideIn5 = await js(`(() => { const m = Z.Chat.chat.messages.filter((x) => x.role === 'assistant').pop(); return (m.blocks || []).filter((b) => b.type === 'side_reply').length; })()`);
    check('这一轮没有人发消息，不会出现旁路回复（之前一轮的计时器不会在这一轮误触发）', sideIn5 === 0, String(sideIn5));
    const ev = await js(`Z.call('tasks:list', { chatId: ${JSON.stringify(chatId)} }).then((l) => { const x = l.find((t) => /打转测试1310/.test(t.title || '')); return x && Z.call('tasks:get', x.id); }).then((t) => (t && t.events || []).filter((e) => e.kind === 'no_progress').map((e) => e.level))`).catch(() => null);
    if (ev) check('任务记录里依次有 提醒 → 要求写分析 → 暂停', JSON.stringify(ev) === JSON.stringify(['nudge', 'analysis', 'block']), JSON.stringify(ev));
    await shot('s1310-04-防打转');

    // ---------- 6. 一轮中途自动压缩：压缩后重新交回本轮状态和用户要求，任务继续 ----------
    fs.writeFileSync(LOG, '');
    await send('压缩测试1310：连续执行几步');
    await idle(90000);
    const cp = logLines('compact1310');
    const after = cp.find((x) => x.compact1310 === 'after') || {};
    check('上下文超过压缩窗口：中途自动压缩（发出了压缩请求）', cp.some((x) => x.compact1310 === 'summarize'), JSON.stringify(cp));
    check('压缩后重新交回本轮的 ZCraft 状态块和用户原始要求，任务继续完成', after.state && after.req && /压缩后继续完成/.test(await lastReply()), JSON.stringify(after));
    const note = await waitFor(`[...document.querySelectorAll('.msg.ai .ctx-reset')].some((e) => /已自动整理前面的过程/.test(e.textContent))`, 3000);
    check('回复里留一行"已自动整理"说明', note);
    await js(`(() => { const e = [...document.querySelectorAll('.msg.ai .ctx-reset')].pop(); if (e) e.scrollIntoView({ block: 'center' }); })()`); await sleep(300);
    await shot('s1310-05-自动压缩');

    // ---------- 7. 查资料子任务：只读工具，结论带回主任务 ----------
    fs.writeFileSync(LOG, '');
    await send('查资料测试1310：USART1 用哪两个脚');
    await idle(60000);
    const rs = logLines('research1310');
    const sub = rs.find((x) => x.research1310 === 'sub') || {};
    check('主任务能调用子任务工具', rs.some((x) => x.research1310 === 'main' && x.hasAgent), JSON.stringify(rs.filter((x) => x.research1310 === 'main')));
    check('子任务只有只读工具（没有命令行、写文件、烧录）', (sub.tools || []).includes('mcp__zcraft__chip_info') && !(sub.tools || []).some((t) => /^(Bash|PowerShell|Write|Edit|MultiEdit)$|flash|_build$/.test(t)), JSON.stringify(sub.tools || []));
    check('子任务的结论回到主任务', /主任务收到子任务结论：.*PA9/.test(await lastReply()), (await lastReply()).slice(0, 120));
  } catch (e) {
    check('运行异常', false, e.stack);
  }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] 结果：${results.length - fail}/${results.length} 通过`);
  app.exit(fail ? 1 : 0);
});
