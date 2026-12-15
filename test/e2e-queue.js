process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 1.20.0 起工作目录内的常规命令默认不询问；这个测试要在等待授权时测排队，所以打开 strictPermissions   // 1.10.0：服务器地址不再放在 settings.json
// 端到端（任务书 003）：运行中输入。模型生成中 / 命令运行中 / 等待授权时都能输入；排队按顺序恰好执行一次；
// 1.8.0（任务 05）：只有一个发送按钮，运行中发送默认排队；点排队项上的"引导"后在当前任务的下一步被采纳（等待阅读 → 已阅读），原任务不被当成新任务；停止保留队列（暂停），清空队列单独操作；编辑 / 删除排队消息；重复提交只算一次。
// 依赖：模拟大模型 8100（test/mock-llm.js 的"分步任务"场景）
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots-queue';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true, strictPermissions: true }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); };
const mockLog = () => fs.readFileSync('/tmp/mock-llm.log', 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.stream && r.identity);

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 880);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  win.webContents.on('console-message', (e, l, m) => { if (l >= 3) console.log('[console]', m); });
  const shot = async (name) => { await win.webContents.insertCSS('.upd-banner{display:none!important}'); await sleep(300); fs.writeFileSync(path.join(OUT, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr)) return true; await sleep(200); } return false; };
  const allow = () => js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=allow]'); if (b) { b.click(); return true; } return false; })()`);
  const type = (t) => js(`(() => { const ta = document.querySelector('[data-input]'); ta.value = ${JSON.stringify(t)}; })()`);
  const inputs = (id) => js(`Z.call('engine:inputs', ${JSON.stringify(id)})`);
  const msgs = async (id) => (await js(`Z.call('chats:get', ${JSON.stringify(id)})`)).messages;
  try {
    await waitFor(`!!Z.Chat.el`);
    const dir = path.join(ud, 'qproj');
    fs.mkdirSync(dir, { recursive: true });
    const pr = await js(`Z.call('projects:save', { name: '队列测试', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6' })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(pr.id)}, true)`); await sleep(500);
    fs.writeFileSync('/tmp/mock-llm.log', '');

    // ---------- 1. 运行中：输入框可用，显示排队 / 立即指导 / 停止 ----------
    await type('分步任务：依次执行两步命令');
    await js(`document.querySelector('[data-send]').click()`);
    const chatId = await js(`Z.Chat.chat.id`);
    await waitFor(`!!document.querySelector('[data-stop]')`, 10000);
    const ui = await js(`({ ta: !document.querySelector('[data-input]').disabled, send: document.querySelectorAll('[data-send]').length, q: !!document.querySelector('[data-queue-send]'), s: !!document.querySelector('[data-steer]'), st: !!document.querySelector('[data-stop]') })`);
    check('运行中输入框可用：只有一个发送按钮和停止按钮（没有"排队发送""立即指导"两个按钮）', ui.ta && ui.send === 1 && !ui.q && !ui.s && ui.st, JSON.stringify(ui));

    // ---------- 2. 等待授权时发消息：1.31.0 起和 Claude 一样默认直接送进当前任务（普通气泡），在下一步被采纳 ----------
    await waitFor(`!!document.querySelector('.perm:not(.done) [data-a=allow]')`, 20000);
    await type('补充：第二步之前先打印一行 hello');
    await js(`document.querySelector('[data-send]').click()`);
    await sleep(500);
    let q = await inputs(chatId);
    const guideItem = q.items.find((i) => i.text === '补充：第二步之前先打印一行 hello');
    const bubble = await waitFor(`[...document.querySelectorAll('[data-live] .steer-msg .bubble')].some((e) => /第二步之前先打印/.test(e.textContent))`, 3000);
    check('运行中点发送：默认直接送进当前任务（等待阅读），显示成普通气泡，不打断当前任务', guideItem && guideItem.kind === 'steer' && guideItem.status === 'injected' && bubble, guideItem ? guideItem.kind + ':' + guideItem.status : '');
    await shot('01-任务中发消息-Linux');
    // 排队的消息（任务收尾时才会出现）仍然可以转成引导：只转换一次
    const pq = await js(`Z.call('engine:submit', ${JSON.stringify(chatId)}, { id: 'in_pq_' + Date.now(), text: '排队后引导：顺便打印版本号', mode: 'queue' })`);
    await js(`Z.call('engine:inputPromote', ${JSON.stringify(chatId)}, ${JSON.stringify(pq.item.id)})`);
    const again = await js(`Z.call('engine:inputPromote', ${JSON.stringify(chatId)}, ${JSON.stringify(pq.item.id)})`);
    await sleep(500);
    q = await inputs(chatId);
    const gi = q.items.find((i) => i.id === pq.item.id);
    check('排队消息转为当前任务的引导（等待阅读），重复转换不会重复', gi.kind === 'steer' && gi.status === 'injected' && again && (again.ok === false || again.duplicate === true) && q.items.filter((i) => i.text === gi.text).length === 1, `${gi.kind}:${gi.status}; again=${JSON.stringify(again)}`);
    await shot('02-引导后等待阅读-Linux');
    // 同时排队两条
    await js(`Z.call('engine:submit', ${JSON.stringify(chatId)}, { id: 'in_q1_' + Date.now(), text: '芯片资料：STM32F103C8T6', mode: 'queue' })`); await sleep(300);
    await js(`Z.call('engine:submit', ${JSON.stringify(chatId)}, { id: 'in_q2_' + Date.now(), text: '第二条排队：你好', mode: 'queue' })`); await sleep(300);
    // 双击：同一 ID 重复提交
    const dupId = 'in_dup_' + Date.now();
    const d1 = await js(`Z.call('engine:submit', ${JSON.stringify(chatId)}, { id: ${JSON.stringify(dupId)}, text: '重复提交测试', mode: 'queue' })`);
    const d2 = await js(`Z.call('engine:submit', ${JSON.stringify(chatId)}, { id: ${JSON.stringify(dupId)}, text: '重复提交测试', mode: 'queue' })`);
    check('同一输入 ID 重复提交只记一次', d1.ok && !d1.duplicate && d2.duplicate === true);
    // 编辑与删除排队消息
    q = await inputs(chatId);
    const dupItem = q.items.find((i) => i.id === dupId);
    await js(`Z.call('engine:inputRemove', ${JSON.stringify(chatId)}, ${JSON.stringify(dupId)})`);
    const second = q.items.find((i) => i.text === '第二条排队：你好');
    await js(`Z.call('engine:inputEdit', ${JSON.stringify(chatId)}, ${JSON.stringify(second.id)}, '第二条排队（已修改）：你好')`);
    q = await inputs(chatId);
    check('排队消息可以修改和删除（删除记为 discarded，保留原因）', q.items.find((i) => i.id === dupId).status === 'discarded' && q.items.find((i) => i.id === second.id).text.includes('已修改'), dupItem ? dupItem.status : '');
    await waitFor(`!!document.querySelector('[data-queue] .queue-item')`, 3000);
    await shot('03-排队列表-Linux');
    const queueRows = await js(`document.querySelectorAll('[data-queue] .queue-item.pending').length`);
    check('输入框上方显示排队的消息（2 条，气泡样式）', queueRows === 2, String(queueRows));

    // 放行授权，等第一轮结束、队列依次执行完
    for (let i = 0; i < 200; i++) {
      await allow();
      await sleep(300);
      q = await inputs(chatId);
      const busy = await js(`Z.call('engine:running', ${JSON.stringify(chatId)})`);
      if (!busy && !q.items.some((x) => x.status === 'pending' || x.status === 'claimed')) break;
    }
    const m = await msgs(chatId);
    const firstReply = m.filter((x) => x.role === 'assistant')[0];
    const replyText = (firstReply.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    const giAfter = (await inputs(chatId)).items.find((i) => i.id === guideItem.id);
    check('引导被 AI 在步骤边界读取后状态变为"已阅读"（之后随任务结束记为完成）', ['read', 'done'].includes(giAfter.status) && !!giAfter.read_at, giAfter.status);
    check('引导在原任务里被采纳（同一轮回复，原任务继续），不是新开一个任务', /已采纳补充指导：补充：第二步之前先打印一行 hello/.test(replyText) && (firstReply.blocks || []).some((b) => b.type === 'steer'), replyText.slice(0, 80));
    const users = m.filter((x) => x.role === 'user').map((x) => x.text);
    check('排队消息在当前任务结束后按顺序作为新的一轮执行，恰好一次', JSON.stringify(users) === JSON.stringify(['分步任务：依次执行两步命令', '芯片资料：STM32F103C8T6', '第二条排队（已修改）：你好']), JSON.stringify(users));
    q = await inputs(chatId);
    const all = (await js(`Z.call('engine:inputs', ${JSON.stringify(chatId)})`)).items;
    check('每条输入都有唯一 ID、递增序号和最终状态', all.every((i, k) => i.id && (k === 0 || i.seq > all[k - 1].seq)) && all.filter((i) => i.status === 'done').length >= 4, JSON.stringify(all.map((i) => `${i.seq}:${i.kind}:${i.status}`)));
    const tasks = await js(`Z.call('tasks:list', { chatId: ${JSON.stringify(chatId)} })`).catch(() => null);
    if (tasks) check('原任务没有因为插入指导被误标完成或拆成两个任务', tasks.filter((t) => /分步任务/.test(t.title)).length === 1 && tasks.find((t) => /分步任务/.test(t.title)).status === 'done', JSON.stringify(tasks.map((t) => t.title.slice(0, 10) + ':' + t.status)));

    // ---------- 3. 长命令运行中：停止保留队列（暂停），清空队列单独操作 ----------
    await type('慢任务：持续输出');
    await js(`document.querySelector('[data-send]').click()`);
    await waitFor(`!!document.querySelector('.perm:not(.done) [data-a=allow]')`, 20000);
    await allow();
    await sleep(1500);
    await js(`Z.call('engine:submit', ${JSON.stringify(chatId)}, { id: 'in_sq_' + Date.now(), text: '停止后的排队消息', mode: 'queue' })`); await sleep(400);
    await js(`Z.call('engine:stop', ${JSON.stringify(chatId)})`);
    await waitFor(`!Z.Chat.live[${JSON.stringify(chatId)}]`, 15000);
    await sleep(800);
    q = await inputs(chatId);
    check('停止当前任务：排队消息保留，队列暂停并说明原因', q.paused && q.items.some((i) => i.status === 'pending' && i.text === '停止后的排队消息'), q.pause_reason);
    await waitFor(`!!document.querySelector('[data-qresume]')`, 3000);
    await shot('04-停止后队列暂停-Linux');
    const before = (await msgs(chatId)).filter((x) => x.role === 'user').length;
    await sleep(1500);
    check('暂停时不会自动执行排队消息', (await msgs(chatId)).filter((x) => x.role === 'user').length === before);
    await js(`document.querySelector('[data-qclear]').click()`); await sleep(500);
    q = await inputs(chatId);
    check('清空排队是独立操作：排队消息记为 discarded（user_cleared）', q.items.some((i) => i.text === '停止后的排队消息' && i.status === 'discarded' && i.discard_reason === 'user_cleared'));

    // ---------- 4. 恢复：队列继续执行 ----------
    await type('继续前排队一条');
    await js(`Z.call('engine:submit', ${JSON.stringify(chatId)}, { id: 'in_resume_' + Date.now(), text: '恢复后执行：你好', mode: 'queue' })`);
    await sleep(500);
    await js(`Z.call('engine:queueResume', ${JSON.stringify(chatId)})`);
    await waitFor(`Z.call('chats:get', ${JSON.stringify(chatId)}).then((c) => c.messages.some((x) => x.text === '恢复后执行：你好'))`, 20000);
    await waitFor(`!Z.Chat.live[${JSON.stringify(chatId)}]`, 20000);
    check('点"继续执行"后排队消息开始执行', (await msgs(chatId)).some((x) => x.text === '恢复后执行：你好'));

    const errs = await js(`[...document.querySelectorAll('.msg-error')].map((e) => e.innerText)`);
    check('全程无错误提示', !errs.filter((e) => !/已停止/.test(e)).length, errs.join('|'));
  } catch (e) {
    check('脚本执行', false, e.stack || e.message);
  }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  app.exit(fail ? 1 : 0);
});
