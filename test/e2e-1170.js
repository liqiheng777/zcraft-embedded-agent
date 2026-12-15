process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.17.0）：项目多的时候的项目选择面板、编辑 / 移除、归档
// 依赖：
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
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  win.webContents.on('console-message', (e, l, m) => { if (l >= 3) console.log('[console]', m); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const openPop = async () => { await js(`document.querySelectorAll('.proj-pop').forEach((x) => x.remove()); document.querySelector('[data-proj]').click()`); await sleep(300); };
  const names = () => js(`[...document.querySelectorAll('.proj-pop .pp-item')].map((x) => x.querySelector('.pp-name').textContent)`);
  const key = (k) => js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true }))`);
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1500);
    await js(`Z.App.go('chat')`); await sleep(500);
    // 30 个项目，每个项目一个对话
    const ids = [];
    for (let i = 1; i <= 30; i++) {
      const dir = path.join(ud, 'p' + i);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'main.c'), 'int main(void){return 0;}\n');
      const p = await js(`Z.call('projects:save', { name: 'T${String(i).padStart(2, '0')}_R1', path: ${JSON.stringify(dir)}, mcu: '${i === 7 ? 'GD32F303RCT6' : 'STM32F103C8T6'}', goal: '测试' })`);
      ids.push(p.id);
      await js(`Z.call('chats:new', ${JSON.stringify(p.id)}).then((c) => Z.call('chats:update', c.id, { title: '对话-T${String(i).padStart(2, '0')}' }))`);
    }
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(null)`); await sleep(500);

    // ---------- 面板：能滚动、不超出窗口 ----------
    await openPop();
    const geo = await js(`(() => { const p = document.querySelector('.proj-pop'), l = p.querySelector('.pp-list'); const r = p.getBoundingClientRect(); return { bottom: r.bottom, h: window.innerHeight, sh: l.scrollHeight, ch: l.clientHeight, n: l.querySelectorAll('.pp-item').length }; })()`);
    check('30 个项目：面板不超出窗口，列表可以上下滚动', geo.bottom <= geo.h && geo.sh > geo.ch + 100 && geo.n === 31, JSON.stringify(geo));
    await js(`(() => { const l = document.querySelector('.pp-list'); l.scrollTop = l.scrollHeight; })()`);
    check('滚到底能看到最后一个项目', await js(`(() => { const l = document.querySelector('.pp-list'); const last = [...l.querySelectorAll('.pp-item')].pop(); const a = last.getBoundingClientRect(), b = l.getBoundingClientRect(); return a.bottom <= b.bottom + 1 && a.top >= b.top - 1; })()`));
    check('"新建项目"在面板顶部，一直可见', await js(`(() => { const b = document.querySelector('[data-pp-new]').getBoundingClientRect(); return b.top > 0 && b.bottom < window.innerHeight; })()`));
    // 搜索
    check('项目多时显示搜索框', await js(`document.querySelector('[data-pp-q]').style.display !== 'none' && document.activeElement === document.querySelector('[data-pp-q]')`));
    await js(`(() => { const q = document.querySelector('[data-pp-q]'); q.value = 'gd32'; q.dispatchEvent(new Event('input')); })()`);
    check('搜索芯片 GD32：只剩 T07_R1', JSON.stringify(await names()) === JSON.stringify(['T07_R1']));
    await js(`(() => { const q = document.querySelector('[data-pp-q]'); q.value = 'T1'; q.dispatchEvent(new Event('input')); })()`);
    const n1 = await names();
    check('搜索名称 T1：T10–T19', n1.length === 10 && n1.every((x) => /^T1\d_R1$/.test(x)), n1.join(','));
    // 键盘
    await key('ArrowDown'); await key('ArrowDown'); await key('Enter');
    await sleep(500);
    const picked = await js(`(Z.App.projects.find((p) => p.id === Z.Chat.projectId) || {}).name`);
    check('键盘上下选择、回车进入项目', picked === n1[1] && !(await js(`!!document.querySelector('.proj-pop')`)), picked);
    await openPop();
    await key('Escape');
    check('Esc 关闭面板', !(await js(`!!document.querySelector('.proj-pop')`)));
    // 最近用过排前面
    await js(`Z.Chat.selectProject(null)`); await sleep(300);
    const chats = await js(`Z.call('chats:list')`);
    const c25 = chats.find((c) => c.title === '对话-T25');
    // 1.24.0：只有发消息才算"用过"（改名、摘要等不算），这里模拟对话里来了一条新消息
    { const st = require('../app/src/main/store.js'); const c = st.getChat(c25.id); c.messages = [...(c.messages || []), { role: 'user', text: '继续', createdAt: Date.now() }]; st.saveChat(c); }
    await js(`Z.Chat.refreshList()`); await sleep(200);
    await openPop();
    const order = await names();
    check('最近用过的项目排在最前（"全部对话"之后）', order[0] === '全部对话' && order[1] === 'T25_R1', order.slice(0, 3).join(','));

    // ---------- 每个项目的操作菜单 ----------
    await js(`(() => { const it = [...document.querySelectorAll('.pp-item')].find((x) => x.querySelector('.pp-name').textContent === 'T03_R1'); it.scrollIntoView(); it.querySelector('[data-pp-more]').click(); })()`);
    await sleep(200);
    const menu = await js(`[...document.querySelectorAll('.menu button')].map((b) => b.textContent)`);
    check('任何一个项目（不必先选中）右侧"⋯"：编辑、项目记忆、打开文件夹、归档、从列表移除', ['编辑项目档案 / 接线表', '项目记忆', '打开项目文件夹', '归档（开发完了，收起来）', '从列表移除'].every((x) => menu.includes(x)), menu.join('|'));
    await js(`[...document.querySelectorAll('.menu button')].find((b) => /编辑项目档案/.test(b.textContent)).click()`);
    await sleep(600);
    check('编辑：打开 T03_R1 的项目档案', await js(`(() => { const m = [...document.querySelectorAll('.modal')].pop(); return !!m && [...m.querySelectorAll('input')].some((i) => i.value === 'T03_R1'); })()`) && !(await js(`!!document.querySelector('.proj-pop')`)));
    await js(`document.querySelectorAll('.modal-mask').forEach((m) => m.remove())`);

    // ---------- 归档 ----------
    await openPop();
    await js(`(() => { const it = [...document.querySelectorAll('.pp-item')].find((x) => x.querySelector('.pp-name').textContent === 'T05_R1'); it.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 })); })()`);
    await sleep(200);
    check('右键项目也能打开操作菜单', await js(`!!document.querySelector('.menu')`));
    await js(`[...document.querySelectorAll('.menu button')].find((b) => /归档/.test(b.textContent)).click()`);
    await sleep(600);
    const after = await names();
    check('归档后：项目列表里不再显示 T05_R1，底部出现"已归档（1）"（折叠）', !after.includes('T05_R1') && /已归档（1）/.test(await js(`document.querySelector('[data-pp-arch]').textContent`)), after.length);
    const arch = (await js(`Z.call('projects:list')`)).find((p) => p.name === 'T05_R1');
    check('归档只改标记，项目文件夹和文件都在', arch.archived === true && fs.existsSync(path.join(arch.path, 'main.c')));
    const toast = await js(`[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' ')`);
    check('提示归档后在哪里找', /已归档/.test(toast) && /项目列表底部/.test(toast), toast);
    await js(`document.querySelector('[data-pp-arch]').click()`); await sleep(200);
    check('展开"已归档"能看到 T05_R1', (await names()).includes('T05_R1'));
    await key('Escape');
    // 全部对话里不显示已归档项目的对话
    await js(`Z.Chat.selectProject(null)`); await sleep(400);
    // 1.21.0 起"全部对话"按项目分组，项目默认收起：先全部展开再看
    await js(`Z.App.saveSettings({ openProjects: Z.App.projects.map((p) => p.id) }).then(() => Z.Chat.renderList())`); await sleep(300);
    const listT = await js(`[...document.querySelectorAll('[data-list] .chat-item')].map((x) => x.textContent.trim())`);
    check('"全部对话"里不显示已归档项目的对话', !listT.some((t) => /对话-T05/.test(t)) && listT.some((t) => /对话-T06/.test(t)), listT.length);
    check('列表底部"显示已归档的对话"里能找到', /显示已归档的对话（1）/.test(await js(`(document.querySelector('.arch-toggle') || {}).textContent || ''`)));
    // 移动对话时不列出已归档的项目
    const someChat = (await js(`Z.call('chats:list')`)).find((c) => c.title === '对话-T06');
    await js(`Z.Chat.moveChat(${JSON.stringify(someChat)})`); await sleep(400);
    const mv = await js(`[...document.querySelectorAll('.move-opt b')].map((b) => b.textContent)`);
    check('移动对话到项目：不列出已归档的项目', !mv.includes('T05_R1') && mv.includes('T04_R1'), mv.length);
    await js(`document.querySelectorAll('.modal-mask').forEach((m) => m.remove())`);
    // 打开已归档项目：有提示条，可以取消归档
    await js(`Z.Chat.selectProject(${JSON.stringify(arch.id)})`); await sleep(500);
    check('打开已归档的项目：对话照常显示，顶部提示"这个项目已归档"，项目名下标"已归档"', await js(`!!document.querySelector('.proj-arch-bar') && [...document.querySelectorAll('[data-list] .chat-item')].some((x) => /对话-T05/.test(x.textContent)) && [...document.querySelectorAll('.proj-row')].some((x) => /T05_R1/.test(x.textContent) && /已归档/.test(x.textContent))`));
    await js(`document.querySelector('[data-unarch]').click()`); await sleep(600);
    check('取消归档：项目回到列表', (await js(`Z.call('projects:list')`)).find((p) => p.id === arch.id).archived === false && !(await js(`!!document.querySelector('.proj-arch-bar')`)));

    // ---------- 从列表移除 ----------
    await js(`Z.Chat.selectProject(${JSON.stringify(ids[8])})`); await sleep(300);
    await openPop();
    await js(`(() => { const it = [...document.querySelectorAll('.pp-item')].find((x) => x.querySelector('.pp-name').textContent === 'T09_R1'); it.scrollIntoView(); it.querySelector('[data-pp-more]').click(); })()`);
    await sleep(200);
    await js(`[...document.querySelectorAll('.menu button')].find((b) => /从列表移除/.test(b.textContent)).click()`);
    await sleep(400);
    const cf = await js(`[...document.querySelectorAll('.modal')].pop().innerText`);
    check('移除前确认：说明不会删除电脑上的文件，并建议开发完的用"归档"', /不会删除电脑上的任何文件/.test(cf) && /建议用"归档"/.test(cf));
    await js(`[...document.querySelectorAll('.modal')].pop().querySelector('[data-ok]').click()`);
    await sleep(800);
    const plist = await js(`Z.call('projects:list')`);
    check('移除后：列表里没有 T09_R1，文件还在；当前选中的就是它时切回"全部对话"', !plist.some((p) => p.name === 'T09_R1') && fs.existsSync(path.join(ud, 'p9', 'main.c')) && (await js(`Z.Chat.projectId`)) === null && plist.length === 29);
    check('移除后面板保持打开并刷新（可以接着整理）', await js(`!!document.querySelector('.proj-pop') && ![...document.querySelectorAll('.pp-name')].some((x) => x.textContent === 'T09_R1')`));
    // 小窗口
    await key('Escape');
    win.setSize(1100, 600); await sleep(500);
    await openPop();
    const g2 = await js(`(() => { const r = document.querySelector('.proj-pop').getBoundingClientRect(); return { b: r.bottom, h: window.innerHeight }; })()`);
    check('窗口很矮时面板也不超出窗口', g2.b <= g2.h, JSON.stringify(g2));
  } catch (e) {
    console.log('[e2e] ERROR', e.stack);
    check('没有异常', false, e.message);
  } finally {
    const fail = results.filter((r) => !r.ok).length;
    console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
    app.exit(fail ? 1 : 0);
  }
});
