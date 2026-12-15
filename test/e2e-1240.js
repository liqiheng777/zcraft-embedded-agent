process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
process.env.ZCRAFT_E2E = '1';
// 端到端（1.24.0）：侧栏不跳动（点项目不置顶、项目顺序固定、生成摘要不让对话跳到最上面）、
// 编辑项目"保存修改"有"保存中"状态、失败原因留在对话框里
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

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const shot = async (n) => { if (!process.env.ZC_SHOTS) return; await sleep(600); fs.writeFileSync(path.join(process.env.ZC_SHOTS, 's1240-' + n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const rows = () => js(`[...document.querySelectorAll('.proj-row .pr-name')].map((x) => x.textContent.trim())`);
  const recent = () => js(`(() => { const g = [...document.querySelectorAll('.chat-group')].find((x) => /^最近/.test(x.innerText.trim())); const out = []; let n = g && g.nextElementSibling; while (n && !n.classList.contains('chat-group')) { if (n.classList.contains('chat-item')) out.push(n.querySelector('.ci-title, .title, .ellipsis').textContent.trim()); n = n.nextElementSibling; } return out; })()`);
  const clickProj = (name) => js(`(() => { const r = [...document.querySelectorAll('.proj-row')].find((x) => x.querySelector('.pr-name').textContent.trim() === ${JSON.stringify(name)}); r.querySelector('[data-popen]').click(); })()`);
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1200);

    // 三个项目：甲最早建，丙最新
    const ids = {};
    for (const n of ['项目甲', '项目乙', '项目丙']) {
      const dir = path.join(ud, n);
      fs.mkdirSync(dir, { recursive: true });
      ids[n] = (await js(`Z.call('projects:save', { name: ${JSON.stringify(n)}, path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6' })`)).id;
      await sleep(30);
    }
    await js(`Z.App.reloadProjects().then(() => Z.Chat.refreshList())`);
    await sleep(600);
    const r0 = await rows();
    check('项目按新建顺序排列（新建的在最上面）', JSON.stringify(r0) === JSON.stringify(['项目丙', '项目乙', '项目甲']), JSON.stringify(r0));

    await clickProj('项目甲'); await sleep(900);
    check('点最下面的"项目甲"：项目不跳到最上面，顺序不变', JSON.stringify(await rows()) === JSON.stringify(r0), JSON.stringify(await rows()));
    await shot('01-click-project');
    await clickProj('项目乙'); await sleep(700);
    await clickProj('项目甲'); await sleep(700);
    check('来回点几个项目：顺序始终不变', JSON.stringify(await rows()) === JSON.stringify(r0), JSON.stringify(await rows()));

    // 最近：两个有消息的普通对话；离开对话时生成摘要（会保存对话），不应让它跳到最上面
    const mk = () => js(`Z.call('chats:new', null).then((c) => c.id)`);
    // 用主进程的 store 写入带时间的消息（模拟两次真实对话）
    const store = require('../app/src/main/store.js');
    const seed = (id, title, at) => { const c = store.getChat(id); c.title = title; c.preview = title + '的内容'; c.messages = [{ role: 'user', text: title, createdAt: at }, { role: 'assistant', text: '好的', createdAt: at + 1000 }]; store.saveChat(c); };
    const a = await mk(); const b = await mk();
    seed(a, '对话A', Date.now() - 600000); seed(b, '对话B', Date.now() - 60000);
    await js(`Z.Chat.refreshList()`); await sleep(500);
    const before = (await recent()).filter((x) => /对话[AB]/.test(x));
    check('最近：按最后一条消息的时间排（B 比 A 新）', JSON.stringify(before) === JSON.stringify(['对话B', '对话A']), JSON.stringify(before));
    // 模拟"离开对话 A 时生成摘要"：主进程保存了对话 A（以前会改更新时间，A 跳到最上面）
    const ca = store.getChat(a); ca.summary = '摘要'; ca.turnsSinceSummary = 0; store.saveChat(ca);
    await js(`Z.Chat.open(${JSON.stringify(a)})`); await sleep(500);
    await js(`Z.Chat.open(${JSON.stringify(b)})`); await sleep(500);
    await js(`Z.Chat.refreshList()`); await sleep(500);
    const after = (await recent()).filter((x) => /对话[AB]/.test(x));
    check('生成摘要、切换对话后：对话 A 不跳到最上面', JSON.stringify(after) === JSON.stringify(['对话B', '对话A']), JSON.stringify(after));
    check('对话列表带活动时间（最后一条消息的时间）', await js(`Z.Chat.chats.find((c) => c.id === ${JSON.stringify(a)}).activeAt`) === store.getChat(a).messages[1].createdAt);

    // 未读小圆点：回复在你没看的对话里完成 → 对话行有小圆点；打开后消失
    await js(`Z.Chat.open(${JSON.stringify(b)})`); await sleep(400);
    await js(`Z.Chat.onEvent({ chatId: ${JSON.stringify(a)}, type: 'done', status: 'done' })`); await sleep(900);
    const dotA = () => js(`(() => { const it = [...document.querySelectorAll('.chat-item')].find((x) => /对话A/.test(x.textContent)); return !!(it && it.querySelector('.unread-dot')); })()`);
    check('回复在没打开的对话里完成：对话行出现小圆点', await dotA());
    check('未读状态保存在对话里（重启后仍在）', store.getChat(a).unread === true);
    await shot('03-unread-dot');
    await js(`Z.Chat.open(${JSON.stringify(a)})`); await sleep(600);
    check('打开这个对话：小圆点消失，未读状态清除', !(await dotA()) && store.getChat(a).unread === false);
    // 收起的项目里有未读对话：项目行也有小圆点
    const pc = await js(`Z.call('chats:new', ${JSON.stringify(ids['项目丙'])}).then((c) => c.id)`);
    seed(pc, '丙里的对话', Date.now() - 1000);
    await js(`Z.App.saveSettings({ openProjects: [] }).then(() => Z.Chat.refreshList())`); await sleep(400);
    await js(`Z.Chat.onEvent({ chatId: ${JSON.stringify(pc)}, type: 'done', status: 'done' })`); await sleep(900);
    check('收起的项目里有未读对话：项目行显示小圆点', await js(`(() => { const r = [...document.querySelectorAll('.proj-row')].find((x) => /项目丙/.test(x.textContent)); return !!(r && r.querySelector('.unread-dot')); })()`));
    check('项目顺序仍然不变', JSON.stringify(await rows()) === JSON.stringify(r0), JSON.stringify(await rows()));

    // 长对话：只画最近 40 条，顶部按钮加载更早的
    const lc = await mk();
    { const c = store.getChat(lc); c.title = '长对话'; c.preview = '长'; c.messages = []; for (let i = 0; i < 100; i++) c.messages.push({ role: i % 2 ? 'assistant' : 'user', text: '第' + i + '条', blocks: i % 2 ? [{ type: 'text', text: '第' + i + '条' }] : undefined, createdAt: Date.now() - 100000 + i }); store.saveChat(c); }
    await js(`Z.Chat.refreshList().then(() => Z.Chat.open(${JSON.stringify(lc)}))`); await sleep(800);
    const cnt = () => js(`document.querySelectorAll('[data-inner] .msg').length`);
    const n40 = await cnt();
    check('打开 100 条消息的长对话：只显示最近的 40 条，顶部有"显示更早的消息"', n40 === 40 && /显示更早的 40 条消息（还有 60 条）/.test(await js(`(document.querySelector('[data-msgmore]') || {}).textContent || ''`)), n40);
    check('显示的是最新的消息（最后一条是第 99 条）', await js(`/第99条/.test([...document.querySelectorAll('[data-inner] .msg')].pop().textContent)`));
    await shot('04-long-chat');
    await js(`document.querySelector('[data-msgmore]').click()`); await sleep(500);
    check('点一次：再加载 40 条，停在原来的位置（不跳到底部）', (await cnt()) === 80 && await js(`(() => { const s = document.querySelector('[data-msgs]'); return s.scrollTop + s.clientHeight < s.scrollHeight - 50; })()`), await cnt());
    await js(`document.querySelector('[data-msgmore]').click()`); await sleep(500);
    check('全部加载完后按钮消失', (await cnt()) === 100 && !(await js(`!!document.querySelector('[data-msgmore]')`)));

    // 编辑项目 → 保存修改：失败时原因留在对话框里，按钮恢复可点
    await js(`Z.Project.open(Z.App.projects.find((p) => p.id === ${JSON.stringify(ids['项目乙'])}))`);
    await sleep(500);
    for (let i = 0; i < 2; i++) { await js(`document.querySelector('.modal-foot [data-n]').click()`); await sleep(500); }
    check('第 3 步有"保存修改"按钮', await js(`/保存修改/.test(document.querySelector('.modal-foot [data-ok]').textContent)`));
    await js(`(() => { window.__oc = Z.call; Z.call = (ch, ...a) => ch === 'projects:save' ? new Promise((_, rej) => setTimeout(() => rej(new Error('EPERM: operation not permitted, rename 测试')), 600)) : window.__oc(ch, ...a); })()`);
    await js(`document.querySelector('.modal-foot [data-ok]').click()`);
    await sleep(150);
    check('点"保存修改"后按钮显示"保存中…"并暂时不可点', await js(`(() => { const b = document.querySelector('.modal-foot [data-ok]'); return b.disabled && /保存中/.test(b.textContent); })()`));
    await sleep(900);
    check('保存失败：对话框不关，失败原因显示在按钮上方', await js(`!!document.querySelector('.modal-foot [data-saveerr]') && /保存失败：EPERM/.test(document.querySelector('.modal-foot').innerText) && !!document.querySelector('.modal-mask')`));
    await shot('02-save-error');
    check('失败后按钮恢复，可以再点', await js(`(() => { const b = document.querySelector('.modal-foot [data-ok]'); return !b.disabled && /保存修改/.test(b.textContent); })()`));
    await js(`(() => { Z.call = window.__oc; return 1; })()`);
    await js(`document.querySelector('.modal-foot [data-ok]').click()`);
    await sleep(1200);
    check('再次保存成功：对话框关闭，提示已更新', await js(`!document.querySelector('.modal-mask')`));
    check('保存后项目顺序仍然不变', JSON.stringify(await rows()) === JSON.stringify(r0), JSON.stringify(await rows()));

    // 任务进行中问进度：AI 正在跑一条要 20 秒的命令时，旁路先回复，主任务不中断
    const E = global.__zcraft.engine;
    E.sideReplyDelay = 2500;
    const LOG = '/tmp/mock-llm.log';
    const logN = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').length; } catch { return 0; } };
    const n0 = logN();
    await js(`Z.Chat.selectProject(${JSON.stringify(ids['项目乙'])}, true)`); await sleep(800);
    const sc = await js(`Z.Chat.chat.id`);
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = '旁路测试1240：帮我打包 APK'; document.querySelector('[data-send]').click(); })()`);
    // 等命令开始运行（有授权卡片就点允许）
    let started = false;
    for (let i = 0; i < 100 && !started; i++) {
      await js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=allow]'); if (b) b.click(); })()`);
      started = await js(`!!(Z.Chat.live[${JSON.stringify(sc)}] && Z.Chat.live[${JSON.stringify(sc)}].blocks.some((b) => b.type === 'tool' && b.status === 'running'))`);
      await sleep(200);
    }
    check('主任务开始执行一条长命令', started);
    const t0 = Date.now();
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = '不打断你工作，你回复我一下，你卡在哪里了？'; document.querySelector('[data-send]').click(); })()`);
    await sleep(600);
    // 运行中发的消息先排队；用户点"引导"送进当前任务（截图里的"你在任务进行中补充"）
    const qid = await js(`Z.call('engine:inputs', ${JSON.stringify(sc)}).then((v) => ((v.items || v.pending || []).find((x) => /卡在哪里/.test(x.text)) || {}).id).catch(() => null)`);
    if (qid) await js(`Z.call('engine:inputPromote', ${JSON.stringify(sc)}, ${JSON.stringify(qid)})`);
    const got = await waitFor(`!!document.querySelector('[data-live] .side-reply')`, 15000);
    const tReply = Date.now() - t0;
    check('命令还在跑时就收到旁路回复（不用等命令结束）', got && tReply < 15000, tReply + ' 毫秒');
    check('旁路回复说明了正在做什么（来自实时进度：正在跑的命令和时长）', await js(`/sleep 20/.test(document.querySelector('[data-live] .side-reply').innerText) && /已经运行/.test(document.querySelector('[data-live] .side-reply').innerText)`), await js(`(document.querySelector('[data-live] .side-reply') || {}).innerText || ''`));
    check('旁路回复标明"任务没有中断"', await js(`/任务没有中断/.test(document.querySelector('[data-live] .side-reply').innerText)`));
    const iso = fs.readFileSync(LOG, 'utf8').split('\n').slice(n0).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }).find((x) => x.isolated === 'side_reply');
    check('旁路回复在独立会话里：没有工具，看得到用户的问题和任务目标', !!iso && iso.tools === 0 && iso.hasQuestion && iso.hasGoal, JSON.stringify(iso));
    check('主任务没有被中断：命令仍在运行', await js(`!!(Z.Chat.live[${JSON.stringify(sc)}] && Z.Chat.live[${JSON.stringify(sc)}].running)`));
    await shot('05-side-reply');
    // 等主任务结束
    for (let i = 0; i < 200; i++) { if (!(await js(`!!(Z.Chat.live[${JSON.stringify(sc)}] && Z.Chat.live[${JSON.stringify(sc)}].running)`))) break; await sleep(300); }
    await sleep(800);
    const fin = store.getChat(sc);
    const am = fin.messages.filter((m) => m.role === 'assistant').pop();
    check('主任务照常完成，旁路回复保存在这一轮记录里（重新打开还能看到）', /旁路测试结束/.test(JSON.stringify(am.blocks)) && am.blocks.some((x) => x.type === 'side_reply') && await js(`!!document.querySelector('.msg .side-reply')`), JSON.stringify(am.blocks.map((x) => x.type)));

    // 丝滑：侧栏往下翻之后刷新，滚动位置不跳回顶部
    for (let i = 0; i < 45; i++) { const c = store.newChat(null); c.title = '滚动测试' + i; c.preview = 'x'; c.messages = [{ role: 'user', text: 'x', createdAt: Date.now() - 200000 - i * 1000 }]; store.saveChat(c); }
    await js(`Z.Chat.refreshList()`); await sleep(500);
    const scroller = `(() => { let e = document.querySelector('[data-list]'); while (e && !(e.scrollHeight > e.clientHeight + 5 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return e; })()`;
    const st0 = await js(`(() => { const e = ${scroller}; if (!e) return -1; e.scrollTop = 400; return e.scrollTop; })()`);
    await js(`Z.Chat.refreshList()`); await sleep(400);
    const st1 = await js(`(() => { const e = ${scroller}; return e ? e.scrollTop : -1; })()`);
    check('侧栏往下翻后刷新：滚动位置不跳回顶部', st0 > 100 && Math.abs(st1 - st0) < 2, st0 + ' → ' + st1);
    await js(`(() => { const e = ${scroller}; if (e) e.scrollTop = 0; })()`);
    // 展开箭头：点下去立刻在原来的行上转动（不等重画）
    const chev = await js(`(() => { const r = [...document.querySelectorAll('.proj-row')].find((x) => /项目甲/.test(x.textContent)); const was = r.classList.contains('open'); r.querySelector('[data-chev]').click(); return { was, now: r.classList.contains('open'), same: r.isConnected }; })()`);
    check('点展开箭头：箭头立刻在原来的行上转动（有过渡动画）', chev.now === !chev.was && chev.same, JSON.stringify(chev));
    await sleep(400);
    // 点对话：立刻高亮
    const hl = await js(`(() => { const it = [...document.querySelectorAll('.chat-item')].find((x) => /对话B/.test(x.textContent)); it.click(); return it.classList.contains('on'); })()`);
    check('点对话：这一行立刻高亮（不用等读取完）', hl);
    await sleep(600);
    check('切换对话时内容淡入（只用透明度动画）', await js(`document.querySelector('[data-inner]').classList.contains('swap') && getComputedStyle(document.querySelector('[data-inner]')).animationName === 'zc-fade'`));
    // 工作区：同一个标签重画时滚动位置不跳
    const pdir = path.join(ud, '项目乙');
    for (let i = 0; i < 80; i++) fs.writeFileSync(path.join(pdir, `file_${String(i).padStart(2, '0')}.c`), '// x\n');
    await js(`Z.Chat.open(${JSON.stringify(sc)})`); await sleep(500);
    await js(`(() => { Z.Chat.sideTab = 'files'; if (!Z.Chat.showHw) Z.Chat.toggleSide('files'); else Z.Chat.renderSide(); })()`); await sleep(1200);
    const ws0 = await js(`(() => { const e = document.querySelector('[data-hw] .ws-list'); e.scrollTop = 600; return e.scrollTop; })()`);
    // 模拟 AI 改了文件：工作区按文件变化重画
    fs.writeFileSync(path.join(pdir, 'file_new.c'), '// y\n');
    await js(`Z.Chat.renderSide()`); await sleep(900);
    const ws1 = await js(`document.querySelector('[data-hw] .ws-list').scrollTop`);
    check('工作区文件列表往下翻后重画：滚动位置不跳回顶部', ws0 > 100 && Math.abs(ws1 - ws0) < 2, ws0 + ' → ' + ws1);

    // 1.24.1："最近"只放不属于项目的普通对话；对话移进 / 转成项目后，从"最近"里消失
    await js(`Z.Chat.refreshList()`); await sleep(400);
    const rec1 = await recent();
    // "最近"只显示前 40 个，前面的步骤造了 45 个更新的对话，所以展开"显示更多"再看
    await js(`(() => { Z.Chat.recentMore = true; Z.Chat.renderList(); })()`); await sleep(300);
    const rec1b = await recent();
    check('"最近"里没有项目里的对话', rec1b.length > 40 && !rec1b.some((x) => /丙里的对话|旁路测试|新对话/.test(x)) && rec1b.includes('对话A'), JSON.stringify(rec1b.slice(0, 6)) + ' 共 ' + rec1b.length);
    await js(`Z.call('chats:update', ${JSON.stringify(a)}, { projectId: ${JSON.stringify(ids['项目甲'])} }).then(() => Z.Chat.refreshList())`); await sleep(500);
    const rec2 = await recent();
    await js(`(() => { const r = [...document.querySelectorAll('.proj-row')].find((x) => /项目甲/.test(x.textContent)); if (!r.classList.contains('open')) r.querySelector('[data-chev]').click(); })()`); await sleep(500);
    check('普通对话转进项目后，不再出现在"最近"里，出现在项目下面', !rec2.includes('对话A') && await js(`[...document.querySelectorAll('.chat-item.in-proj')].some((x) => /对话A/.test(x.textContent))`), JSON.stringify(rec2.slice(0, 6)));
    await js(`(() => { Z.Chat.recentMore = false; Z.Chat.renderList(); })()`);
    // 1.24.1：选中的项目行右边的"⋯"：和对话行一样的样式（无边框、透明底、24×24），选中时常显
    await js(`Z.Chat.selectProject(${JSON.stringify(ids['项目乙'])}, true)`); await sleep(800);
    const mo = await js(`(() => { const b = document.querySelector('.proj-row.on .more'); const c = getComputedStyle(b); return { w: c.width, h: c.height, border: c.borderTopStyle, bg: c.backgroundColor, op: c.opacity }; })()`);
    check('选中项目行的"⋯"：24×24、无边框、透明底、常显（以前是系统默认按钮样式）', mo.w === '24px' && mo.h === '24px' && mo.border === 'none' && /rgba\(0, 0, 0, 0\)|transparent/.test(mo.bg) && mo.op === '1', JSON.stringify(mo));
    await shot('06-project-more');
  } catch (e) {
    check('运行异常', false, e.stack);
  }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] ${results.length - fail}/${results.length} 通过`);
  app.exit(fail ? 1 : 0);
});
