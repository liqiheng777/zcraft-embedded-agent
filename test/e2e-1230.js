process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.23.0）：冻结测试（拒绝修改 / 命令行拦截 / 解冻要用户同意）、任务上限（程序停止并如实交付）、
// 按项目长期授权（同项目的新对话不再询问）、失败分流写进方案记录、工程资产（证据 → 独立审查 → 本机资产库 → 插件页）、
// 故障诊断 / 测试中心在工作区打开、设置里的任务上限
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
const logLines = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }); } catch { return []; } };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const send = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
  const running = (id) => js(`!!(Z.Chat.live[${JSON.stringify(id)}] && Z.Chat.live[${JSON.stringify(id)}].running)`);
  const idle = async (id, ms = 60000, { allow = true } = {}) => { await sleep(800); for (let i = 0; i < ms / 200; i++) { if (!(await running(id))) return; if (allow) { const a = await js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=allow]'); if (b) { b.click(); return true; } return false; })()`); if (a) await sleep(300); } await sleep(200); } };
  const since = (n) => logLines().slice(n);
  // 交付截图（设置 ZC_SHOTS 目录时才拍）
  const shot = async (n, scroll) => { if (!process.env.ZC_SHOTS) return; if (scroll) await js(scroll).catch(() => {}); await sleep(600); fs.writeFileSync(path.join(process.env.ZC_SHOTS, 's1230-' + n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1200);
    const dir = path.join(ud, 'proj1');
    fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'Hardware'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tests', 'test_a.c'), '#include "zc_test.h"\nZC_TEST(report){ int n = report_count(); ZC_CHECK_EQ(n, 1); }\n');
    fs.writeFileSync(path.join(dir, 'Hardware', 'ds18b20.h'), '#ifndef DS18B20_H\n#define DS18B20_H\n#include "stm32f1xx_hal.h"\ntypedef struct { GPIO_TypeDef *port; uint16_t pin; } ds18b20_t;\nint ds18b20_read(ds18b20_t *d, float *t);\n#endif\n');
    fs.writeFileSync(path.join(dir, 'Hardware', 'ds18b20.c'), '#include "ds18b20.h"\nint ds18b20_read(ds18b20_t *d, float *t){ if(!d||!t) return -1; *t = 25.0f; return 0; }\n');
    const p = await js(`Z.call('projects:save', { name: 'P123', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '测试' })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`); await sleep(600);
    await js(`Z.Chat.setMode('develop')`); await sleep(200);

    // ---------- 1. 冻结测试 ----------
    let n0 = logLines().length;
    await send(`冻结测试1230 ROOT=${dir}`);
    const c1 = await js(`Z.Chat.chat.id`);
    const uf = await waitFor(`!!document.querySelector('.perm.ask:not(.done) [data-no]') && /冻结/.test(document.querySelector('.perm.ask:not(.done)').innerText)`, 40000);
    const fr = since(n0).filter((l) => l.frozen1230);
    const edit = fr.find((l) => l.frozen1230 === 'Edit') || {};
    const bash = fr.find((l) => l.frozen1230 === 'Bash') || {};
    check('冻结后用 Edit 改测试：程序拒绝', /冻结的测试，不能修改/.test(edit.res || ''), (edit.res || '').slice(0, 160));
    check('冻结后用命令行改测试：程序拦截', /冻结文件/.test(bash.res || ''), (bash.res || '').slice(0, 160));
    check('测试文件内容没有被改', /ZC_CHECK_EQ\(n, 1\)/.test(fs.readFileSync(path.join(dir, 'tests', 'test_a.c'), 'utf8')));
    check('申请修改冻结的测试：弹出卡片，显示理由，需要用户同意', uf && await js(`/每 2 秒/.test(document.querySelector('.perm.ask:not(.done)').innerText)`));
    await shot('unfreeze', `document.querySelector('.perm.ask:not(.done)').scrollIntoView({ block: 'center' })`);
    await js(`document.querySelector('.perm.ask:not(.done) [data-no]').click()`);
    await idle(c1);
    const unf = since(n0).filter((l) => l.frozen1230 === 'test_unfreeze').pop() || {};
    check('用户不同意：保持冻结，AI 被告知继续修实现', /没有同意/.test(unf.res || '') && !!JSON.parse(fs.readFileSync(path.join(dir, '.zcraft', 'frozen', 'manifest.json'), 'utf8')).items.length, (unf.res || '').slice(0, 120));
    // 工作区：方案记录 + 冻结数量
    await js(`Z.Chat.toggleSide('artifacts')`); await sleep(1200);
    check('工作区显示方案记录（冻结测试、用户没有同意修改）和冻结文件数量', await js(`(() => { const t = document.querySelector('[data-hw]').innerText; return /方案记录/.test(t) && /冻结测试/.test(t) && /没有同意修改/.test(t) && /冻结的测试 \\/ 验收清单 1 个/.test(t); })()`));

    // ---------- 2. 失败分流 ----------
    n0 = logLines().length;
    await send('分流测试1230');
    await idle(c1);
    const rt = since(n0).filter((l) => l.route1230).pop() || {};
    const plog = JSON.parse(fs.readFileSync(path.join(dir, '.zcraft', 'plan-log.json'), 'utf8')).entries;
    check('链接错误：程序把它分到"符号 / 头文件"一类，记进方案记录', plog.some((e) => e.kind === 'route' && /符号/.test(e.text)), JSON.stringify(plog.slice(-2)).slice(0, 200));
    const req = since(n0).filter((l) => l.url).pop() || {};
    check('分流建议随工具结果交给 AI（查目标 SDK 的实际定义）', since(n0).some((l) => /查目标 SDK/.test(JSON.stringify(l))) || /undefined reference/.test(rt.route1230 || ''), '');

    // ---------- 3. 任务上限 ----------
    await js(`Z.App.saveSettings({ taskLimits: { maxToolCalls: 3 } })`);
    n0 = logLines().length;
    await send('上限测试1230');
    await idle(c1, 40000);
    const t = await js(`(async () => { const c = await Z.call('chats:get', Z.Chat.chat.id); return c.messages[c.messages.length - 1]; })()`);
    check('超过工具调用上限：程序停止任务，回复里写明上限，可以发消息接着做', /已达到任务上限：工具调用次数/.test(t.error || '') && /接着做/.test(t.error || ''), (t.error || '').slice(0, 120));
    const tasks = await js(`Z.call('tasks:list', { chatId: Z.Chat.chat.id })`).catch(() => []);
    const lt = (tasks || []).find((x) => x.turn_id === t.turnId) || (tasks || [])[0] || {};
    check('任务状态是"部分完成"，记录了超出的上限', lt.status === 'partial' && lt.limit_hit && lt.limit_hit.key === 'maxToolCalls', JSON.stringify({ s: lt.status, l: lt.limit_hit }));
    await js(`Z.App.saveSettings({ taskLimits: {} })`);

    // ---------- 4. 按项目长期授权 ----------
    n0 = logLines().length;
    await send('授权测试1230');
    const pc = await waitFor(`!!document.querySelector('.perm:not(.done) [data-a=project_always]')`, 20000);
    check('授权卡片有"这个项目一直允许"', pc);
    await shot('project-grant', `document.querySelector('.perm:not(.done)').scrollIntoView({ block: 'center' })`);
    await js(`document.querySelector('.perm:not(.done) [data-a=project_always]').click()`);
    await idle(c1, 30000, { allow: false });
    const grants = await js(`Z.call('projperm:list', ${JSON.stringify(p.id)})`);
    check('项目长期授权已保存', grants.length === 1 && grants[0].scope_kind === 'project', JSON.stringify(grants).slice(0, 160));
    // 同一项目里新建对话：同样的操作不再询问
    await js(`Z.Chat.newChat ? Z.Chat.newChat() : document.querySelector('[data-newchat]').click()`); await sleep(800);
    await js(`Z.Chat.setMode('develop')`); await sleep(200);
    await send('授权测试1230');
    const c2 = await js(`Z.Chat.chat.id`);
    let asked = false;
    for (let i = 0; i < 60; i++) { if (await js(`!!document.querySelector('.perm:not(.done) [data-a]')`)) { asked = true; break; } if (!(await running(c2)) && i > 4) break; await sleep(250); }
    check('同项目的新对话：同类操作不再询问', c2 !== c1 && !asked);
    await idle(c2, 30000);
    await js(`Z.Chat.toggleSide('artifacts')`); await sleep(300); if (!(await js('Z.Chat.showHw'))) await js(`Z.Chat.toggleSide('artifacts')`); await sleep(1200);
    await shot('workspace-plan-grants', `(() => { const h = document.querySelector('[data-hw]'); const sec = [...h.querySelectorAll('.hw-sec')].find((x) => /方案记录/.test(x.innerText)); if (sec) sec.scrollIntoView({ block: 'start' }); })()`);
    check('工作区授权列表标出"项目"授权，可以撤销', await js(`(() => { const t = document.querySelector('[data-hw]').innerText; return /项目·串口发送/.test(t) && !!document.querySelector('[data-hw] [data-revoke^=pg_]'); })()`));
    await js(`Z.Chat.projectGrantsDialog(Z.App.projects.find((x) => x.id === ${JSON.stringify(p.id)}))`); await sleep(800);
    await shot('project-grants-dialog');
    check('项目菜单里的"长期授权"对话框列出并能撤销', await js(`(() => { const m = document.querySelector('.modal'); return /串口发送/.test(m.innerText) && !!m.querySelector('[data-rv]'); })()`));
    await js(`document.querySelector('.modal [data-rv]').click()`); await sleep(800);
    check('撤销后列表为空', (await js(`Z.call('projperm:list', ${JSON.stringify(p.id)})`)).length === 0);
    await js(`document.querySelector('.modal [data-close]').click()`);

    // ---------- 5. 工程资产 ----------
    const projectMod = require('../app/src/main/project');
    await projectMod.ctxSvc.recordBuild(dir, { ok: true, summary: '编译成功（e2e 构造）' });
    n0 = logLines().length;
    await send('资产测试1230');
    await idle(await js('Z.Chat.chat.id'));
    const iso = since(n0).find((l) => l.isolated === 'asset_review') || {};
    check('资产审查在独立会话里：没有工具、看不到项目和对话', iso.tools === 0 && iso.sawProject === false && iso.hasFile === true, JSON.stringify(iso));
    check('驱动通过检查和独立审查后：直接存进本机资产库，不弹共享卡片（开源版没有共享后台）', !(await js(`!!document.querySelector('.perm.ask:not(.done) [data-yes]')`)));
    const ar = since(n0).filter((l) => l.asset1230).pop() || {};
    check('沉淀结果：本机资产库（已审查）', /"status": "local_reviewed"/.test(ar.asset1230 || ''), (ar.asset1230 || '').slice(0, 200));
    const lst = await js(`Z.call('assets:list')`);
    check('资产库里有这个驱动，带证据和审查给出的限制', lst.locals.length === 1 && lst.locals[0].status === 'local_reviewed' && lst.usable.some((x) => x.trust === 'local_reviewed' && x.limits.includes('一条总线只接一个 DS18B20')));
    await js(`Z.App.go('plugins')`);
    await waitFor(`/工程资产/.test(document.body.innerText)`, 15000);
    await shot('plugins-assets', `[...document.querySelectorAll('.plug-sec')].find((x) => /工程资产/.test(x.innerText)).scrollIntoView({ block: 'start' })`);
    check('插件页"工程资产"显示本机资产，可以删除', await js(`(() => { const s = [...document.querySelectorAll('.plug-sec')].find((x) => /工程资产/.test(x.innerText)); return !!s && /DS18B20/.test(s.innerText) && /编译通过/.test(s.innerText) && !!s.querySelector('[data-arm]'); })()`));

    // ---------- 6. 故障诊断 / 测试中心在工作区 ----------
    await js(`Z.App.go('diag')`); await sleep(1500);
    check('故障诊断在对话右侧工作区打开（不再是单独页面）', await js(`Z.App.page === 'chat' && Z.Chat.showHw && Z.Chat.sideTab === 'diag' && /故障诊断/.test(document.querySelector('[data-hw]').innerText)`));
    await shot('diag-workspace');
    await js(`Z.App.go('tests')`); await sleep(1500);
    check('测试中心同样在工作区打开，标签栏里两个标签都在', await js(`Z.Chat.sideTab === 'tests' && /测试与报告/.test(document.querySelector('[data-hw]').innerText) && /故障诊断/.test(document.querySelector('[data-stabs]').innerText) && /测试中心/.test(document.querySelector('[data-stabs]').innerText)`));
    await js(`Z.Chat.pickSideTab('diag')`); await sleep(800);
    check('切回诊断标签：同一个诊断面板（保留状态）', await js(`!!Z.Diag.el && document.querySelector('[data-hw]').contains(Z.Diag.el)`));

    // ---------- 6b. 左侧栏（和 Codex 一样：项目和普通对话在同一列） ----------
    await js(`Z.App.go('chat')`); await sleep(400);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)})`); await sleep(800);
    check('左侧栏没有顶部项目切换卡片；分"项目"和"最近"', await js(`!document.querySelector('.project-switch') && [...document.querySelectorAll('.chat-group')].map((x) => x.innerText.trim()).filter((x) => /^(项目|最近)/.test(x)).length === 2`));
    check('在项目里时"新建对话"写明会建在这个项目下，旁边有"新建普通对话"', await js(`/新建对话 · P123/.test(document.querySelector('[data-newlabel]').textContent) && !document.querySelector('[data-newplain]').classList.contains('hidden')`));
    await js(`document.querySelector('[data-new]').click()`); await sleep(900);
    check('在项目里点"新建对话"：新对话建在这个项目下', await js(`Z.Chat.chat.projectId === ${JSON.stringify(p.id)} && !Z.Chat.chat.messages.length`));
    await js(`document.querySelector('[data-newplain]').click()`); await sleep(900);
    check('点旁边的"新建普通对话"：不属于任何项目；按钮回到"新建对话"', await js(`!Z.Chat.chat.projectId && document.querySelector('[data-newlabel]').textContent === '新建对话' && document.querySelector('[data-newplain]').classList.contains('hidden')`));
    await js(`(() => { const r = [...document.querySelectorAll('.proj-row')].find((x) => /P123/.test(x.textContent)); r.querySelector('[data-popen]').click(); })()`); await sleep(1000);
    check('点项目名：进入这个项目的开场页，项目行高亮、展开', await js(`Z.Chat.chat.projectId === ${JSON.stringify(p.id)} && /准备好继续「P123」|继续做「P123」/.test(document.querySelector('[data-main]').innerText) && [...document.querySelectorAll('.proj-row.on')].some((x) => /P123/.test(x.textContent)) && !!document.querySelector('.chat-item.in-proj')`));
    check('项目里的对话只出现在"项目"下面，不出现在"最近"里（1.24.1）', await js(`(() => { const rec = [...document.querySelectorAll('[data-list] .chat-item:not(.in-proj)')]; return !rec.some((x) => /授权测试1230/.test(x.textContent)) && [...document.querySelectorAll(".chat-item.in-proj")].some((x) => /授权测试1230/.test(x.textContent)); })()`));
    await shot('sidebar-project');

    // ---------- 7. 设置：任务上限 ----------
    await js(`Z.App.go('settings')`); await sleep(800);
    check('设置里不显示任务上限（上限是产品默认值，用户不用设置）', await js(`!document.querySelector('[data-lim]') && !/任务上限/.test(document.body.innerText)`));
    await js(`Z.App.saveSettings({ projectNudgeOff: false })`); await js(`Z.Settings.render ? Z.Settings.render() : null`); await sleep(500);
    check('"提示把对话转为项目"默认开启', await js(`!!document.querySelector('[data-pnudge]') && document.querySelector('[data-pnudge]').checked`));
    await shot('settings-chat', `document.querySelector('[data-pnudge]').scrollIntoView({ block: 'center' })`);
  } catch (e) {
    check('脚本异常', false, e.stack);
  }
  const ok = results.filter((r) => r.ok).length;
  console.log(`[e2e] 1.23.0：${ok}/${results.length} 通过`);
  fs.writeFileSync(path.join(__dirname, 'e2e-1230-result.json'), JSON.stringify(results, null, 1));
  app.exit(ok === results.length ? 0 : 1);
});
