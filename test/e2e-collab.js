process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（V2.1 第 3.6 节）：多聊天协作。A 定需求和接线 → B 实现 → C 诊断读到同一要求并确认故障 →
// B 读到新证据 → 测试中心复检 → 报告引用同一需求版本；另测两个工程写任务竞争、外部编辑冲突、撤销后测试过期、旧聊天看到新要求。
// 依赖：模拟大模型 8100
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots-collab';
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
  const running = (id) => js(`!!Z.Chat.live[${JSON.stringify(id)}]`);
  const send = async (text, { allow = true } = {}) => {
    const id = await js(`Z.Chat.chat.id`);
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
    for (let i = 0; i < 150; i++) {
      await sleep(300);
      if (allow) await js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=allow]'); if (b) b.click(); })()`);
      if (!(await running(id)) && i > 2) break;
    }
    return id;
  };
  const ctxOf = async (pid) => (await js(`Z.call('context:get', ${JSON.stringify(pid)})`)).ctx;
  try {
    await waitFor(`!!Z.Chat.el`);
    const dir = path.join(ud, 'proj1');
    fs.mkdirSync(path.join(dir, 'User'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'User', 'main.c'), 'int main(void){ while(1){} }\n');
    const pr = await js(`Z.call('projects:save', { name: '协作测试', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6' })`);
    const pb = await js(`Z.call('projects:save', { name: '隔离项目B', path: ${JSON.stringify(path.join(ud, 'projB'))}, mcu: 'ESP32' })`);
    await js(`Z.App.reloadProjects()`);
    fs.writeFileSync('/tmp/mock-llm.log', '');

    // ---------- 聊天 A：确定需求和接线 ----------
    await js(`Z.Chat.selectProject(${JSON.stringify(pr.id)}, true)`); await sleep(600);
    await send('你好，帮我记下来：按键需要消抖');
    let c = await ctxOf(pr.id);
    const prop = c.proposals.find((p) => p.status === 'pending');
    await js(`Z.call('context:op', ${JSON.stringify(pr.id)}, 'acceptProposal', { id: ${JSON.stringify(prop && prop.id)} })`);
    const saved = (await js(`Z.call('projects:list')`)).find((x) => x.id === pr.id);
    await js(`Z.call('projects:save', ${JSON.stringify({ ...saved, wiring: [{ mcu_pin: 'PB6', device: 'OLED', device_pin: 'SCL' }, { mcu_pin: 'PA9', device: 'USB 转串口', device_pin: 'RXD' }] })})`);
    c = await ctxOf(pr.id);
    const req = c.requirements.find((r) => /按键消抖/.test(r.content));
    check('A：用户确认后需求成为正式要求，接线写入硬件档案', !!req && req.status === 'confirmed' && c.hardware_profile.wiring.length === 2, `req=${req && req.id} v${req && req.version} rev=${c.context_revision.rev}`);
    const chatA = await js(`Z.Chat.chat.id`);

    // ---------- 聊天 B：直接实现 ----------
    await js(`Z.Chat.newChat()`); await sleep(500);
    const chatB = await send('帮我写文件');
    let L = mockLog();
    let lastB = L[L.length - 1];
    check('B：新聊天的请求里带着 A 确认的要求和接线', /按键需要消抖|按键消抖/.test(lastB.st) && /PB6 → OLED\.SCL/.test(lastB.st), `ctxRev=${lastB.ctxRev}`);
    check('B：写入工程文件成功', fs.existsSync(path.join(dir, 'hello.c')));

    // ---------- 聊天 C（诊断模式）：读同一要求，确认故障 ----------
    await js(`Z.Chat.newChat()`); await sleep(500);
    const chatC = await js(`Z.Chat.chat.id`);
    await js(`Z.call('chats:update', ${JSON.stringify(chatC)}, { mode: 'diagnose' })`);
    await js(`Z.Chat.open(${JSON.stringify(chatC)})`); await sleep(500);
    await send('串口一直输出乱码，帮我看看');
    L = mockLog();
    const lastC = L[L.length - 1];
    check('C：诊断模式请求带着同一份要求和接线', lastC.mode === '诊断' && /按键消抖/.test(lastC.st) && /PA9/.test(lastC.st), `mode=${lastC.mode}`);
    await js(`Z.call('context:op', ${JSON.stringify(pr.id)}, 'recordDiagnostic', { symptom: '串口乱码 DIAG-UART-MARK', status: 'confirmed', conclusion: '代码按 72MHz 计算波特率，实际时钟为 8MHz', evidence: [{ type: 'user_observation', summary: '串口助手 115200 下全是乱码' }] })`);
    c = await ctxOf(pr.id);
    const diag = c.diagnostics.find((d) => /DIAG-UART-MARK/.test(d.symptom));
    check('C：故障结论按来源写回项目记忆（用户确认 + 证据）', !!diag && diag.status === 'confirmed' && diag.evidence.length === 1 && diag.evidence[0].context_rev > 0);

    // ---------- 回到 B：读到新证据 ----------
    await js(`Z.Chat.open(${JSON.stringify(chatB)})`); await sleep(500);
    await send('继续，根据诊断结果修复');
    L = mockLog();
    const lastB2 = L[L.length - 1];
    check('B（旧聊天续接）：看到 C 写回的诊断结论，项目版本号已更新', /DIAG-UART-MARK|72MHz/.test(lastB2.st) && +lastB2.ctxRev > +lastB.ctxRev, `r${lastB.ctxRev} → r${lastB2.ctxRev}`);

    // ---------- 聊天 A（最早的聊天）看到之后新增的要求 ----------
    await js(`Z.call('context:op', ${JSON.stringify(pr.id)}, 'addRequirement', { title: '低功耗', content: 'REQ-V2-MARK 空闲时进入睡眠', status: 'confirmed' })`);
    await js(`Z.Chat.open(${JSON.stringify(chatA)})`); await sleep(500);
    await send('你好');
    L = mockLog();
    check('A（最早的聊天）续接后看到后来新增的要求', /REQ-V2-MARK/.test(L[L.length - 1].st));

    // ---------- 测试中心复检 + 报告引用同一需求版本 ----------
    const tc = await js(`Z.call('tests:save', ${JSON.stringify(pr.id)}, { title: '按键消抖验证', kind: 'manual', instructions: '快速按键 10 次，计数加 10', requirement_id: ${JSON.stringify(req.id)} })`);
    const tcId = (tc && (tc.id || (tc.case && tc.case.id))) || (await ctxOf(pr.id)).tests.cases.slice(-1)[0].id;
    await js(`Z.call('tests:manual', ${JSON.stringify(pr.id)}, ${JSON.stringify(tcId)}, 'pass', '人工确认')`);
    c = await ctxOf(pr.id);
    const run = c.tests.runs.slice(-1)[0];
    check('测试中心：复检结果记入同一项目，带项目版本号和源码指纹', run && run.result === 'pass' && run.context_rev > 0 && !!run.source_hash, `rev=${run && run.context_rev}`);
    const rep = await js(`Z.call('reports:generate', ${JSON.stringify(pr.id)}, 'dev')`);
    const text = typeof rep === 'string' ? rep : (rep && (rep.content || rep.md || rep.text)) || JSON.stringify(rep);
    check('报告引用同一需求（含编号和版本）与诊断结论', text.includes(req.id) && /按键消抖/.test(text) && /v\d|版本/.test(text) && /DIAG-UART-MARK|串口乱码/.test(text));

    // ---------- 隔离 ----------
    const pbPrompt = (await js(`Z.call('context:get', ${JSON.stringify(pb.id)})`)).ctx;
    check('项目 B 看不到项目 A 的要求和诊断', !JSON.stringify(pbPrompt).includes('按键消抖') && !JSON.stringify(pbPrompt).includes('DIAG-UART-MARK'));

    // ---------- 两个工程写任务竞争 ----------
    await js(`Z.Chat.newChat()`); await sleep(400);
    if (!(await waitFor(`!!document.querySelector('[data-send]')`, 20000))) console.log('[e2e] 发送按钮未出现', await js(`JSON.stringify({ live: Object.keys(Z.Chat.live), cur: Z.Chat.chat && Z.Chat.chat.id })`));
    const chat1 = await js(`Z.Chat.chat.id`);
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = '慢任务'; document.querySelector('[data-send]').click(); })()`);
    await waitFor(`!!document.querySelector('.perm:not(.done) [data-a=allow]')`, 30000);
    await js(`document.querySelector('.perm:not(.done) [data-a=allow]').click()`);
    await sleep(1500);
    await js(`Z.Chat.newChat()`); await sleep(400);
    const chat2 = await js(`Z.Chat.chat.id`);
    await waitFor(`!!document.querySelector('[data-send]')`, 20000);
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = '慢任务'; document.querySelector('[data-send]').click(); })()`);
    const waiting = await waitFor(`/等待：这个项目的工程文件正被/.test((document.querySelector('[data-lstatus]') || {}).textContent || '')`, 30000);
    const wtext = await js(`(document.querySelector('[data-lstatus]') || {}).textContent || ''`);
    check('第二个工程写任务排队等待，并显示被哪个对话占用', waiting, wtext.slice(0, 60));
    await shot('01-写任务排队');
    const locks = await js(`new Promise((r) => { const off = window.zc.on('engine:event', (e) => { if (e.type === 'locks') { off(); r(e.locks); } }); Z.call('engine:stop', ${JSON.stringify(chat1)}); })`);
    check('停止第一个任务后锁交给第二个任务', Array.isArray(locks) && locks.some((l) => l.key === 'write:' + pr.id && l.owner === chat2), JSON.stringify(locks).slice(0, 120));
    for (let i = 0; i < 100 && (await running(chat2)); i++) await sleep(300);
    const chat2Data = await js(`Z.call('chats:get', ${JSON.stringify(chat2)})`);
    const denied = JSON.stringify(chat2Data.messages).includes('重新读取');
    check('拿到锁后第一次修改被暂缓，要求先重新读取文件和要求（避免盲目覆盖）', denied);
    const st = await js(`new Promise((r) => { const off = window.zc.on('engine:event', (e) => { if (e.type === 'locks') { off(); r(e.locks); } }); setTimeout(() => r('timeout'), 1500); })`);
    check('两个任务结束后没有残留的锁', st === 'timeout' || (Array.isArray(st) && !st.length), JSON.stringify(st).slice(0, 80));

    // ---------- 字段级冲突（界面）----------
    const stale = (await js(`Z.call('projects:list')`)).find((x) => x.id === pr.id);
    await js(`Z.call('projects:save', ${JSON.stringify({ ...(await js(`Z.call('projects:list')`)).find((x) => x.id === pr.id), wiring: [{ mcu_pin: 'PB7', device: 'OLED', device_pin: 'SDA' }] })})`);
    const conflict = await js(`Z.try('projects:save', ${JSON.stringify({ ...stale, wiring: [{ mcu_pin: 'PB8', device: 'OLED', device_pin: 'SDA' }] })}).then(() => 'saved').catch((e) => e.code || ('ERR:' + e.message))`);
    await sleep(400);
    const dlg = await js(`(document.querySelector('.conflict-table') || {}).textContent || ''`);
    check('两个窗口改同一字段：第二次保存被拒绝，弹窗显示打开时、现在和修改来源', conflict === 'conflict' && /PB6/.test(dlg) && /PB7/.test(dlg), conflict + ' / rev=' + stale.contextRev + ' / ' + dlg.slice(0, 160));
    await shot('02-冲突提示');
    await js(`document.querySelectorAll('.modal-mask').forEach((m) => m.remove())`);
    const stale2 = (await js(`Z.call('projects:list')`)).find((x) => x.id === pr.id);
    await js(`Z.call('projects:save', ${JSON.stringify({ ...stale, board: '野火指南者' })})`);
    const hp = (await ctxOf(pr.id)).hardware_profile;
    check('同时打开但改的是不同字段：自动合并（开发板更新，接线保持对方的修改）', hp.board === '野火指南者' && hp.wiring[0].mcu_pin === 'PB7', `${hp.board} / ${hp.wiring.map((w) => w.mcu_pin)}`);
    void stale2;

    // ---------- 撤销后测试过期 ----------
    const chatWithCp = (await js(`Z.call('chats:get', ${JSON.stringify(chatB)})`)).messages.find((m) => m.role === 'assistant' && m.checkpoint);
    if (chatWithCp) {
      const r = await js(`Z.call('checkpoint:restore', ${JSON.stringify(chatB)}, ${JSON.stringify(chatWithCp.turnId)}, ['hello.c'], ['hello.c'])`);
      c = await ctxOf(pr.id);
      check('撤销代码后：之前的测试标记过期、用例待复检，正式需求不变，提示固件不会回滚', r.stale && r.stale.runs >= 1 && c.tests.cases.find((x) => x.id === tcId).needs_retest && c.requirements.some((x) => x.id === req.id && x.status === 'confirmed') && /固件/.test(r.firmware_note || ''), JSON.stringify(r.stale));
    } else check('撤销后测试过期（没有找到带检查点的回复）', false);
  } catch (e) {
    console.log('[e2e] ERROR', e.stack || e);
    results.push({ name: '异常', ok: false });
    await shot('99-error');
  }
  console.log(`[e2e] 合计 ${results.filter((r) => r.ok).length}/${results.length} 通过`);
  app.quit();
});
