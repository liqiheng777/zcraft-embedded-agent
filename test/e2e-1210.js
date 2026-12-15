process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.21.0）：最左栏（主页 / 资料空间 / 插件 / 定时任务 / 资源中心）、项目可展开的对话列表、资源中心标签、资料空间文件操作、
// 插件页、定时任务（新建、立即运行、运行记录）、工作区默认收起 + AI 用串口时自动打开串口面板、标签溢出进"更多"、
// 回复操作栏（复制 / 👍👎 / 重新生成 / 用量）、预计剩余时间、思考深度滑块、访问权限、上传文档并提取文字、硬件信息表单、导出
// 依赖：模拟大模型（test/mock-llm.js）
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true, projectNudgeOff: true, sidePanel: true }));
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
  const send = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
  const idle = async (id) => { await sleep(800); for (let i = 0; i < 400; i++) { if (await js(`!Z.Chat.live[${JSON.stringify(id)}] || !Z.Chat.live[${JSON.stringify(id)}].running`)) return; await sleep(200); } };
  const lastMsg = async (id) => JSON.stringify((await js(`Z.call('chats:get', ${JSON.stringify(id)})`)).messages.slice(-1));
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1200);

    // ---------- 1. 最左栏 ----------
    const rail = await js(`[...document.querySelectorAll('[data-rail] .rail-btn')].map((b) => b.textContent.trim())`);
    check('最左栏：主页、资料空间、插件、定时任务、资源中心 + 设置（开源版没有反馈后台）', ['主页', '资料空间', '插件', '定时任务', '资源中心', '设置'].every((n) => rail.includes(n)), rail.join(','));
    check('串口 / 诊断 / 测试 / 文档 / 模块库 / 芯片资料 / 芯片包 / 计算器已从左栏移走', !['串口', '诊断', '测试', '文档', '模块库', '芯片资料', '芯片包', '计算器'].some((n) => rail.includes(n)));
    check('工作区默认收起（旧版本保存的"展开"不再沿用）', await js(`!Z.Chat.showHw && document.querySelector('[data-side]').classList.contains('hidden')`));

    // ---------- 1b. 开场页 ----------
    check('开场页：带身份的问候、副标题、四个建议，没有额外的小提示', await waitFor(`(() => { const w = document.querySelector('.welcome'); return !!w && /我是 ZCraft/.test(w.querySelector('h2').textContent) && w.querySelectorAll('.suggest [data-sug]').length === 4 && !w.querySelector('[data-wel-tip]'); })()`, 5000));
    await js(`Z.Chat.toggleSide('artifacts')`); await sleep(500);
    check('工作成果为空时只显示一句说明', await js(`!!document.querySelector('[data-hw] .ws-empty')`));
    await js(`Z.Chat.toggleSide(false)`); await sleep(200);

    // ---------- 2. 项目可展开的对话列表 ----------
    const dir = path.join(ud, 'proj1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'README.md'), '测试工程\n');
    const p = await js(`Z.call('projects:save', { name: 'P121', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '测试' })`);
    await js(`Z.App.reloadProjects()`);
    const c1 = await js(`Z.call('chats:new', ${JSON.stringify(p.id)})`);
    await js(`Z.call('chats:update', ${JSON.stringify(c1.id)}, { title: '项目里的对话' })`);
    const c0 = await js(`Z.call('chats:new', null)`);
    await js(`Z.call('chats:update', ${JSON.stringify(c0.id)}, { title: '普通对话甲' })`);
    await js(`Z.Chat.refreshList()`); await sleep(300);
    // 1.23.0 起左侧栏和 Codex 一样：置顶 → 项目（可展开）→ 最近（1.24.1 起只放不属于项目的普通对话）
    check('列表分"项目"和"最近"，项目默认收起；最近里只有普通对话，项目里的对话不出现在最近（1.24.1）', await js(`(() => { const t = document.querySelector('[data-list]').innerText; const rec = [...document.querySelectorAll('[data-list] .chat-item:not(.in-proj)')]; return /项目/.test(t) && /最近/.test(t) && /P121/.test(t) && !document.querySelector('.chat-item.in-proj') && rec.some((x) => /普通对话甲/.test(x.textContent)) && !rec.some((x) => /项目里的对话/.test(x.textContent)); })()`));
    await js(`document.querySelector('.proj-row [data-chev]').click()`); await sleep(500);
    check('点项目展开：项目下的对话缩进显示', await js(`(() => { const it = [...document.querySelectorAll('.chat-item.in-proj')]; return it.some((x) => /项目里的对话/.test(x.textContent)); })()`));
    check('展开状态记住', (await js(`Z.call('settings:get')`)).openProjects.includes(p.id));
    await js(`document.querySelector('.proj-row [data-pnew]').click()`); await sleep(700);
    check('项目行上的 + 直接在这个项目里新建对话', await js(`Z.Chat.chat && Z.Chat.chat.projectId === ${JSON.stringify(p.id)}`));
    check('顶栏显示所在项目名', await js(`/P121/.test(document.querySelector('.head-where').textContent)`));

    await js(`Z.Chat.selectProject(null)`); await sleep(300);
    await js(`Z.Chat.newChat()`); await sleep(800);
    check('开场页"接着做"：列出最近的项目，点一下进入', await waitFor(`(() => { const c = [...document.querySelectorAll('.wel-card')]; return c.some((x) => /P121/.test(x.textContent)); })()`, 5000));

    // ---------- 3. 资源中心 ----------
    await js(`Z.App.go('docs')`); await sleep(500);
    check('旧入口 go("docs") 打开资源中心的「文档」标签', await js(`Z.App.page === 'resources' && document.querySelector('[data-rt=docs]').classList.contains('on') && !!Z.Docs.el`));
    await js(`document.querySelector('[data-rt=tools]').click()`); await sleep(400);
    check('资源中心切到计算器，计算器自己的标签正常', await js(`!!document.querySelector('[data-t=crc]') && document.querySelector('[data-rt=tools]').classList.contains('on')`));
    await js(`document.querySelector('[data-rt=downloads]').click()`); await sleep(400);
    check('资源中心有"下载记录"', await js(`/还没有下载记录|成功|失败/.test(document.querySelector('[data-dl]').innerText)`));
    await js(`Z.App.go('settings')`); await sleep(500);
    check('设置里也有资源中心入口', await js(`document.querySelectorAll('[data-res]').length === 6`));
    await js(`document.querySelector('[data-res=chips]').click()`); await sleep(500);
    check('设置里点"芯片资料"跳到资源中心对应标签', await js(`Z.App.page === 'resources' && document.querySelector('[data-rt=chips]').classList.contains('on')`));

    // ---------- 4. 资料空间 ----------
    await js(`document.querySelector('[data-rail] [data-p=space]').click()`); await sleep(700);
    check('资料空间列出项目文件夹和其中的文件', await js(`/P121/.test(document.querySelector('[data-roots]').innerText) && /README\\.md/.test(document.querySelector('[data-files]').innerText)`));
    await js(`[...document.querySelectorAll('.file-row')].find((r) => /README/.test(r.textContent)).click()`); await sleep(500);
    check('点文件在下方预览文字', await js(`/测试工程/.test(document.querySelector('[data-prev]').innerText)`));
    const ren = await js(`Z.call('space:rename', ${JSON.stringify(path.join(dir, 'README.md'))}, 'readme2.md').then(() => true).catch((e) => e.message)`);
    check('重命名在项目文件夹内生效', ren === true && fs.existsSync(path.join(dir, 'readme2.md')));
    await js(`(() => { const q = document.querySelector('[data-sq]'); q.value = 'readme'; q.dispatchEvent(new Event('input')); })()`); await sleep(900);
    check('资料空间搜索：按名字找到文件', await js(`[...document.querySelectorAll('.file-row')].length === 1 && /readme2\.md/.test(document.querySelector('.file-row').textContent)`));
    const imp = await js(`Z.call('space:import', [${JSON.stringify(path.join(__dirname, 'fixtures', 'upload', 'bom.xlsx'))}], ${JSON.stringify(dir)})`);
    check('拖进资料空间：复制到当前文件夹', imp.copied.length === 1 && fs.existsSync(path.join(dir, 'bom.xlsx')));
    check('资料空间不能操作项目以外的路径', /只能管理/.test(await js(`Z.call('space:list', ${JSON.stringify(os.tmpdir())}).then(() => 'ok').catch((e) => e.message)`)));

    // ---------- 5. 插件 ----------
    await js(`Z.App.go('plugins')`);
    check('插件页：开发工具、芯片支持两组卡片，可按全部 / 已安装 / 可安装筛选', await waitFor(`document.querySelectorAll('.plug-sec').length >= 2 && document.querySelectorAll('.plug-card').length > 3 && document.querySelectorAll('.plug-filter [data-f]').length === 3`, 20000));
    await js(`document.querySelector('.plug-filter [data-f=installed]').click()`); await sleep(1500);
    check('只看已安装：每张卡片都是"已安装"', await js(`[...document.querySelectorAll('.plug-card')].every((c) => /已安装/.test(c.querySelector('.pc-st').textContent))`));

    // ---------- 6. 定时任务 ----------
    await js(`Z.App.go('sched')`); await sleep(400);
    await js(`document.querySelector('.page:not(.hidden) .page-head [data-new]').click()`); await sleep(400);
    await js(`(() => { const m = [...document.querySelectorAll('.modal')].pop(); m.querySelector('[data-p]').value = '定时任务测试：整理今天的进度'; m.querySelector('[data-type] [data-v=weekly]').click(); m.querySelectorAll('[data-d].on').forEach((b) => b.click()); m.querySelector('[data-ok]').click(); })()`); await sleep(500);
    check('每周任务没选日期时提示，不保存', await js(`/至少选一天/.test([...document.querySelectorAll('.modal')].pop().innerText) && !document.querySelector('.sched-row')`));
    await js(`(() => { const m = [...document.querySelectorAll('.modal')].pop(); m.querySelector('[data-type] [data-v=daily]').click(); m.querySelector('[data-time]').value = '07:45'; m.querySelector('[data-ok]').click(); })()`); await sleep(600);
    check('新建定时任务：列表显示时间和下次运行', await js(`(() => { const r = document.querySelector('.sched-row'); return !!r && /每天 07:45/.test(r.textContent) && /下次/.test(r.textContent); })()`));
    await js(`document.querySelector('.sched-row [data-run]').click()`);
    await waitFor(`Z.App.page === 'chat' && Z.Chat.chat && /定时任务测试/.test(Z.Chat.chat.title)`, 10000);
    const sc = await js(`Z.Chat.chat.id`);
    await idle(sc);
    check('立即运行：新开对话并执行，标题带闹钟标记', /定时任务已执行/.test(await lastMsg(sc)) && await js(`/⏰/.test(Z.Chat.chat.title)`));
    await js(`Z.App.go('sched')`); await sleep(500);
    await js(`document.querySelector('.sched-row [data-hist]').click()`); await sleep(400);
    check('运行记录里有这次运行，可以打开对话', await js(`(() => { const m = [...document.querySelectorAll('.modal')].pop(); return /手动/.test(m.innerText) && !!m.querySelector('[data-c]'); })()`));
    await js(`[...document.querySelectorAll('.modal')].pop().querySelector('[data-x]').click()`);

    // ---------- 7. 工作区：AI 用串口时自动打开串口面板；标签溢出 ----------
    await js(`Z.App.go('chat')`); await sleep(300);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`); await sleep(600);
    await js(`Z.Chat.setMode('develop')`); await sleep(200);
    await send('串口面板测试：看看有哪些串口');
    const ca = await js(`Z.Chat.chat.id`);
    const opened = await waitFor(`Z.Chat.showHw && Z.Chat.sideTab === 'serial'`, 15000);
    check('AI 调用串口工具时自动展开工作区并切到串口面板', opened);
    check('串口面板有端口选择、打开按钮、接收区和发送框', await waitFor(`!!document.querySelector('.smini [data-port]') && !!document.querySelector('.smini [data-toggle]') && !!document.querySelector('.smini [data-log]') && !!document.querySelector('.smini [data-tx]')`));
    await js(`Z.SerialMini.onData({ data: Array.from(new TextEncoder().encode('T=25.1 H=40\\nT=25.3 H=41\\nERROR sensor timeout\\nT=25.6 H=42\\n')), t: Date.now() }, 'rx')`); await sleep(400);
    check('串口面板：时间戳、错误行标红', await js(`(() => { const l = document.querySelector('.smini [data-log]'); return /T=25\.3/.test(l.textContent) && !!l.querySelector('.sm-t') && /ERROR/.test(l.querySelector('.sm-err').textContent); })()`));
    await js(`(() => { const f = document.querySelector('.smini [data-filter]'); f.value = 'error'; f.dispatchEvent(new Event('input')); })()`); await sleep(300);
    check('串口面板：过滤并高亮关键字', await js(`(() => { const l = document.querySelector('.smini [data-log]'); return l.querySelectorAll('mark').length === 1 && !/T=25\.3/.test(l.textContent); })()`));
    await js(`(() => { const f = document.querySelector('.smini [data-filter]'); f.value = ''; f.dispatchEvent(new Event('input')); })()`);
    await js(`document.querySelector('.smini .sm-seg [data-v=hex]').click()`); await sleep(500);
    check('串口面板：HEX 视图', await js(`/54 3D 32 35/.test(document.querySelector('.smini [data-log]').textContent)`));
    await js(`document.querySelector('.smini .sm-seg [data-v=plot]').click()`); await sleep(500);
    check('串口面板：数字自动画成曲线（2 条）', await js(`(() => { const lg = document.querySelector('.smini [data-legend]'); return !!document.querySelector('.smini [data-plot]') && lg.querySelectorAll('i').length === 2 && /42/.test(lg.textContent); })()`));
    await js(`document.querySelector('.smini .sm-seg [data-v=text]').click()`); await sleep(300);
    await js(`Z.App.saveSettings({ serialQuick: [{ label: '复位', text: 'AT+RST' }] }).then(() => Z.SerialMini.render(Z.SerialMini.box))`); await sleep(500);
    check('串口面板：常用指令按钮、行尾选择、HEX 发送、展开完整页面、让 AI 分析', await js(`!!document.querySelector('.smini [data-q]') && /复位/.test(document.querySelector('.smini [data-q]').textContent) && document.querySelectorAll('.smini [data-eol] option').length === 3 && !!document.querySelector('.smini [data-hexsend]') && !!document.querySelector('.smini [data-expand]') && !!document.querySelector('.smini [data-ai]')`));
    await js(`document.querySelector('.smini [data-ai]').click()`); await sleep(200);
    check('"让 AI 分析这段输出"把请求放进输入框', await js(`/分析最近的串口输出/.test(document.querySelector('[data-input]').value)`));
    await js(`Z.Chat.setInput(document.querySelector('[data-input]'), '')`);
    check('预计剩余时间：进行中显示用时（估算）', await waitFor(`!!document.querySelector('.live-time [data-elapsed]')`, 3000) || /串口列表已查看/.test(await lastMsg(ca)));
    await idle(ca);
    check('工作区像标签页：只有打开过的面板才有标签（工作成果 + AI 打开的串口），每个标签都能关闭', await js(`(() => { const t = [...document.querySelectorAll('[data-stabs] [data-st]')].map((b) => b.dataset.st); return t.join(',') === 'artifacts,serial' && document.querySelectorAll('[data-stabs] [data-stx]').length === 2; })()`));
    await js(`document.querySelector('[data-smore]').click()`); await sleep(200);
    check('"+" 里可以打开其余面板（文件 / 硬件 / 调试 / 逻辑分析）', await js(`(() => { const t = document.body.innerText; return /打开文件/.test(t) && /打开硬件/.test(t) && /打开逻辑分析/.test(t); })()`));
    await js(`document.body.click()`); await sleep(100);
    await js(`document.querySelector('[data-stx=serial]').click()`); await sleep(300);
    check('关闭串口标签：回到工作成果，串口标签消失', await js(`Z.Chat.sideTab === 'artifacts' && !document.querySelector('[data-st=serial]')`));
    await js(`document.querySelector('[data-stx=artifacts]').click()`); await sleep(300);
    check('最后一个标签也关掉：工作区收起', await js(`!Z.Chat.showHw`));
    await js(`Z.Chat.toggleSide('serial')`); await sleep(300);
    await js(`document.body.click()`); await sleep(100);
    await js(`document.querySelector('[data-sclose]').click()`); await sleep(200);
    check('收起后状态保存', !(await js(`Z.call('settings:get')`)).wsOpen);

    // ---------- 8. 回复操作栏 ----------
    check('回复底部：复制、👍、👎、重新生成、反馈、用时，不显示 Token', await js(`(() => { const f = [...document.querySelectorAll('.msg.ai .msg-foot')].pop(); return !!f.querySelector('[data-cp]') && f.querySelectorAll('[data-rate]').length === 2 && !!f.querySelector('[data-regen]') && !!f.querySelector('[data-fbm]') && /用时/.test(f.textContent) && !/Token/.test(f.textContent); })()`));
    await js(`[...document.querySelectorAll('.msg.ai .msg-foot')].pop().querySelector('[data-rate="1"]').click()`); await sleep(400);
    check('👍 保存在本机对话记录', (await js(`Z.call('chats:get', ${JSON.stringify(ca)})`)).messages.slice(-1)[0].rating === 1);
    const nMsg = (await js(`Z.call('chats:get', ${JSON.stringify(ca)})`)).messages.length;
    await js(`[...document.querySelectorAll('.msg.ai .msg-foot')].pop().querySelector('[data-regen]').click()`);
    await sleep(600); await idle(ca);
    const after = await js(`Z.call('chats:get', ${JSON.stringify(ca)})`);
    check('重新生成：把上一条消息再发一次', after.messages.length === nMsg + 2 && /串口面板测试/.test(after.messages[after.messages.length - 2].text));

    // ---------- 9. 思考深度、访问权限 ----------
    await js(`document.querySelector('[data-depth]').click()`); await sleep(200);
    check('思考深度弹出滑块：自动 / 即时 / 轻度 / 中等 / 深度 / Ultra，带说明', await js(`(() => { const p = document.querySelector('.depth-pop'); return !!p && p.querySelectorAll('.dp-labels button').length === 6 && /Ultra/.test(p.innerText) && !!p.querySelector('[data-knob]') && !!p.querySelector('[data-ddesc]').textContent; })()`));
    await js(`document.querySelectorAll('.depth-pop .dp-labels button')[5].click()`); await sleep(600);
    check('选 Ultra：保存到这个对话，按钮显示 Ultra', (await js(`Z.call('chats:get', ${JSON.stringify(ca)})`)).thinkDepth === 'ultra' && await js(`/Ultra/.test(document.querySelector('[data-depth]').textContent)`));
    await js(`(() => { const t = document.querySelector('.depth-pop [data-track]'); t.focus(); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); })()`); await sleep(600);
    check('键盘左右键也能调节', (await js(`Z.call('chats:get', ${JSON.stringify(ca)})`)).thinkDepth === 'deep');
    await js(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
    await js(`Z.call('chats:update', ${JSON.stringify(ca)}, { thinkDepth: 'auto' }).then((c) => { Z.Chat.chat.thinkDepth = c.thinkDepth; Z.Chat.renderComposer(); })`);
    check('思考深度只接受规定的值', (await js(`Z.call('chats:update', ${JSON.stringify(ca)}, { thinkDepth: 'max' })`)).thinkDepth === 'auto');
    await js(`Z.call('chats:update', ${JSON.stringify(ca)}, { access: 'full' }).then((c) => { Z.Chat.chat.access = c.access; Z.Chat.renderComposer(); })`); await sleep(300);
    check('访问权限按钮显示"完全访问"', await js(`/完全访问/.test(document.querySelector('[data-access]').textContent)`));
    await send('完全访问测试：删掉临时文件');
    let sawPerm = false;
    for (let i = 0; i < 40; i++) { if (await js(`document.querySelectorAll('[data-live] .perm:not(.done)').length`)) { sawPerm = true; break; } if (!(await js(`!!(Z.Chat.live[${JSON.stringify(ca)}] && Z.Chat.live[${JSON.stringify(ca)}].running)`))) break; await sleep(200); }
    await idle(ca);
    check('完全访问：删除命令不再询问，任务完成', !sawPerm && /完全访问下已删除/.test(await lastMsg(ca)));
    await js(`Z.call('chats:update', ${JSON.stringify(ca)}, { access: 'default' }).then((c) => { Z.Chat.chat.access = c.access; Z.Chat.renderComposer(); })`);

    // ---------- 7b. AI 主动打开面板、自己建定时任务 ----------
    await send('面板工具测试：看看总线');
    const gotLogic = await waitFor(`Z.Chat.showHw && Z.Chat.sideTab === 'logic'`, 15000);
    await idle(ca);
    check('AI 用 panel_open 主动打开工作区面板（逻辑分析），标签按需出现', gotLogic && await js(`[...document.querySelectorAll('[data-stabs] [data-st]')].some((b) => b.dataset.st === 'logic')`));
    await send('AI定时测试：每天早上帮我整理进度');
    await sleep(500); await idle(ca);
    const sl = await js(`Z.call('sched:list')`);
    const st = sl.find((t) => t.name === '每日进度');
    check('AI 用 schedule_task 自己建了定时任务（不弹授权），标记为 AI 创建', !!st && st.createdBy === 'ai' && st.schedule.time === '08:30' && st.projectId === p.id, JSON.stringify(st));
    await js(`Z.App.go('sched')`); await sleep(500);
    check('定时任务页显示"AI 创建"', await js(`/AI 创建/.test(Z.Sched.el.querySelector('[data-list]').innerText)`));
    await js(`Z.App.go('chat')`); await sleep(300);
    await js(`Z.Chat.toggleSide(false)`); await sleep(200);

    // ---------- 10. 上传文档 ----------
    await js(`Z.Chat.addFiles([${JSON.stringify(path.join(__dirname, 'fixtures', 'upload', 'pins.docx'))}])`);
    await waitFor(`(Z.Chat.fileAtts || []).length === 1 && !Z.Chat.fileAtts[0].busy`, 10000);
    check('上传 Word：输入框上方显示文件卡片和"已提取 N 字"', await js(`/pins\\.docx/.test(document.querySelector('[data-att]').innerText) && /已提取/.test(document.querySelector('[data-att]').innerText)`));
    check('文件保存在项目的「附件」文件夹，并生成提取文字', fs.existsSync(path.join(dir, '附件', 'pins.docx')) && fs.readdirSync(path.join(dir, '附件')).some((f) => /提取文字\.txt$/.test(f)));
    const n0 = logLines().length;
    await send('附件测试：文档里 PA9 是做什么的');
    await sleep(500); await idle(ca);
    const at = logLines().slice(n0).find((l) => l.attach !== undefined) || {};
    check('AI 收到附件路径和提取文字的位置，读了文字后回答', at.attach && at.note && /PA9 作 USART1_TX/.test(await lastMsg(ca)), JSON.stringify(at));
    const um = (await js(`Z.call('chats:get', ${JSON.stringify(ca)})`)).messages.filter((m) => m.role === 'user').pop();
    check('用户消息上显示文件卡片，正文不夹带长说明', um.files && um.files[0].name === 'pins.docx' && !/提取文字/.test(um.text) && await js(`!!document.querySelector('.msg.user .ufile')`));
    check('发送后附件区清空', await js(`(Z.Chat.fileAtts || []).length === 0`));
    const zr = await js(`Z.call('upload:ingest', ${JSON.stringify(ca)}, [${JSON.stringify(path.join(__dirname, 'fixtures', 'upload', 'src.zip'))}])`);
    check('上传压缩包：自动解压到同名文件夹', zr.results[0].files === 2 && fs.existsSync(path.join(dir, '附件', 'src', 'src', 'main.c')));

    // ---------- 11. 硬件信息表单、导出 ----------
    await js(`Z.Chat.hwForm()`); await sleep(300);
    await js(`(() => { const m = [...document.querySelectorAll('.modal')].pop(); m.querySelector('[data-k=probe]').value = 'ST-Link V2'; m.querySelector('[data-k=wiring]').value = 'PA9 → 串口 RX\\nPB6 → OLED SCL'; m.querySelector('[data-ok]').click(); })()`); await sleep(300);
    check('硬件信息表单：一张表填完，整理成一条消息放进输入框', await js(`(() => { const v = document.querySelector('[data-input]').value; return /主控：STM32F103C8T6/.test(v) && /调试 \\/ 下载器：ST-Link V2/.test(v) && /  - PB6 → OLED SCL/.test(v); })()`));
    await js(`Z.Chat.setInput(document.querySelector('[data-input]'), '')`);
    await js(`document.querySelector('[data-hmore]').click()`); await sleep(200);
    check('顶栏"更多"：导出对话、打开工作目录、串口、诊断、测试中心', await js(`(() => { const t = document.body.innerText; return /导出对话/.test(t) && /打开工作目录/.test(t) && /故障诊断/.test(t) && /测试中心/.test(t); })()`));
    await js(`document.body.click()`);
    await js(`Z.App.go('tests')`); await sleep(500);
    // 1.23.0 起测试中心在对话右侧工作区打开（以前是带"返回对话"的单独页面）
    check('测试中心仍可打开（1.23 起在右侧工作区）', await js(`Z.App.page === 'chat' && Z.Chat.showHw && Z.Chat.sideTab === 'tests' && /测试与报告/.test(document.querySelector('[data-hw]').innerText)`));
    await js(`Z.Chat.closeSideTab('tests')`); await sleep(300);
    check('关掉测试中心标签后留在对话', await js(`Z.App.page === 'chat' && Z.Chat.sideTab !== 'tests'`));
  } catch (e) {
    check('脚本异常', false, e.stack);
  }
  const fail = results.filter((r) => !r.ok);
  console.log(`[e2e] 1.21.0：${results.length - fail.length}/${results.length} 通过`);
  fs.writeFileSync(path.join(__dirname, 'e2e-1210-result.json'), JSON.stringify(results, null, 1));
  app.exit(fail.length ? 1 : 0);
});
