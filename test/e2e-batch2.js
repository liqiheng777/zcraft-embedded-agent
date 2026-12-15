process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 第 2 批端到端：工作模式、任务记录与从断点继续、工程检查点（命令行改动 / 删除 / 外部修改 / 冲突恢复）
// 运行：在 client 目录 xvfb-run -a npx electron --no-sandbox ../test/e2e-batch2.js
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots3';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light' }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); };
const mockLog = () => fs.readFileSync('/tmp/mock-llm.log', 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.stream && r.identity);

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code);
  const shot = async (name) => { const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG()); };
  const waitIdle = async (autoAllow = true, max = 60) => {
    for (let i = 0; i < max; i++) {
      await sleep(600);
      if (autoAllow) await js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=allow]'); if (b) b.click(); })()`);
      const running = await js(`!!(Z.Chat.chat && Z.Chat.live[Z.Chat.chat.id])`);
      if (!running && i > 1) break;
    }
    await sleep(700);
  };
  const type = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
  const tasks = () => js(`Z.call('tasks:list', { chatId: Z.Chat.chat.id })`);
  try {
    await sleep(600);
    await sleep(1500);
    const dir = path.join(ud, 'projC');
    const W = (rel, s) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), s); };
    W('User/main.c', 'int main(void){ while(1){} }\n');
    W('User/led.c', 'void led(void){}\n');
    W('Objects/app.axf', 'bin');
    const p = await js(`Z.call('projects:save', { name: '检查点测试', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '测试' })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`);
    await sleep(800);

    // 1. 命令行修改 + 删除 + 新建 都能被检查点发现
    fs.writeFileSync('/tmp/mock-llm.log', '');
    await type('请用命令行改文件');
    await waitIdle();
    const msg = await js(`Z.Chat.chat.messages.filter(m => m.role === 'assistant').pop()`);
    const ch = Object.fromEntries((msg.files || []).map((f) => [f.rel, f.change]));
    check('命令行修改、删除、新建都进入本轮改动列表', ch['User/main.c'] === 'modified' && ch['User/led.c'] === 'deleted' && ch['User/extra.c'] === 'created', JSON.stringify(ch));
    check('编译输出目录不进入检查点', !Object.keys(ch).some((k) => k.startsWith('Objects')));
    let ts = await tasks();
    check('任务记录：命令行步骤成功、有副作用标记、待复检', ts[0] && ts[0].status === 'done' && ts[0].steps.some((s) => s.side_effect === 'command' && s.status === 'ok') && ts[0].verification === 'needs_recheck', JSON.stringify(ts[0] && { st: ts[0].status, v: ts[0].verification }));
    await shot('01-cp-files-and-task');
    // 打开任务详情
    await js(`document.querySelector('[data-open-task]').click()`);
    await sleep(500);
    await shot('02-task-detail');
    await js(`document.querySelector('.modal-mask [data-c]').click()`);

    // 2. 用户之后自己改了 main.c → 恢复时 main.c 是冲突，默认不覆盖；其余文件恢复
    W('User/main.c', 'int main(void){ /* 用户自己改的 */ }\n');
    await js(`document.querySelector('.files-box [data-undo]').click()`);
    await sleep(800);
    await shot('03-restore-plan-conflict');
    const conflictUnchecked = await js(`(() => { const rows = [...document.querySelectorAll('.rs-row')]; const r = rows.find(x => x.textContent.includes('User/main.c')); return r && r.textContent.includes('之后又被改过') && !r.querySelector('input').checked; })()`);
    check('后来又被修改的文件标为冲突且默认不勾选', conflictUnchecked);
    await js(`document.querySelector('.modal [data-ok]').click()`);
    await sleep(900);
    check('恢复：删除的文件回来了、新建的文件删掉了', fs.existsSync(path.join(dir, 'User/led.c')) && !fs.existsSync(path.join(dir, 'User/extra.c')));
    check('恢复：用户后来的修改没有被覆盖', fs.readFileSync(path.join(dir, 'User/main.c'), 'utf8').includes('用户自己改的'));

    // 3. 外部修改提示：上一轮之后在 ZCraft 外改了文件 → 下一轮系统提示里列出
    W('User/key.c', 'void key(void){}\n');
    fs.writeFileSync('/tmp/mock-llm.log', '');
    await type('你好');
    await waitIdle();
    let L = mockLog();
    check('外部修改的文件会告诉 AI', L.length && L[0].extChanges);

    // 4. 咨询模式：AI 试图写文件被拦截
    await js(`Z.Chat.newChat()`);
    await sleep(600);
    await js(`document.querySelector('[data-mode]').click()`);
    await sleep(300);
    await shot('04-mode-menu');
    await js(`[...document.querySelectorAll('.menu button')].find(b => b.textContent.includes('咨询')).click()`);
    await sleep(500);
    fs.writeFileSync('/tmp/mock-llm.log', '');
    await type('咨询写文件');
    await waitIdle(true);
    L = mockLog();
    check('咨询模式：提示词带有咨询模式说明', L.length && L[0].mode === '咨询', JSON.stringify(L[0] && L[0].mode));
    check('咨询模式：写文件被拦截，没有弹授权窗', !fs.existsSync(path.join(dir, 'consult.c')));
    ts = await tasks();
    check('咨询模式：写文件工具不提供给 AI（1.6.0 起直接隐藏），或调用时被拒绝', (L[0] && L[0].hasWrite === false) || (ts[0] && ts[0].steps.some((s) => s.tool === 'Write' && s.status === 'denied')), JSON.stringify({ hasWrite: L[0] && L[0].hasWrite, steps: ts[0] && ts[0].steps.map((s) => s.tool + ':' + s.status) }));
    const chatMode = await js(`Z.Chat.chat.mode`);
    check('模式保存在对话里', chatMode === 'consult');
    await shot('05-consult-denied');
    // 同一个对话里切换模式，下一轮立即生效（续接会话不会沿用旧模式）
    await js(`document.querySelector('[data-mode]').click()`);
    await sleep(300);
    await js(`[...document.querySelectorAll('.menu button')].find(b => b.textContent.includes('开发')).click()`);
    await sleep(400);
    await js(`Z.call('context:op', ${JSON.stringify(p.id)}, 'addRequirement', { title: '新要求', content: 'OLED 刷新 10Hz', status: 'confirmed' })`);
    fs.writeFileSync('/tmp/mock-llm.log', '');
    await type('你好');
    await waitIdle();
    L = mockLog();
    check('同一对话内：切换后的模式和新增的要求在下一轮生效', L.length && L[0].mode === '开发' && L[0].hasReqA, JSON.stringify(L[0] && { mode: L[0].mode, req: L[0].hasReqA }));

    // 5. 等待人工操作
    await js(`Z.Chat.newChat()`);
    await sleep(600);
    await type('帮我接线');
    await waitIdle();
    ts = await tasks();
    check('请用户动手后，任务状态为"等待你操作"', ts[0] && ts[0].status === 'waiting_user' && ts[0].waiting.action.includes('SCL'));
    const bar = await js(`!!document.querySelector('.task-bar [data-done]')`);
    check('对话末尾出现"我已完成，填写结果"', bar);
    await shot('06-waiting-user');

    // 6. 停止长任务 → 已停止 → 从断点继续（AI 收到真实步骤记录和不重复副作用的规则）
    await js(`Z.Chat.newChat()`);
    await sleep(600);
    await type('慢任务');
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      await js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=allow]'); if (b) b.click(); })()`);
      const st = await js(`(Z.Chat.taskMap ? Object.values(Z.Chat.taskMap) : []).some(t => t.steps.some(s => s.status === 'running' && s.tool !== 'TodoWrite'))`);
      if (st) break;
    }
    await sleep(1000);
    await js(`document.querySelector('[data-stop]') && document.querySelector('[data-stop]').click()`);
    await waitIdle(false);
    ts = await tasks();
    check('停止后任务为"已停止"，正在执行的步骤标记为已取消', ts[0] && ts[0].status === 'cancelled' && ts[0].steps.some((s) => s.status === 'cancelled'), JSON.stringify(ts[0] && ts[0].steps.map((s) => s.status)));
    await shot('07-cancelled-resume-bar');
    fs.writeFileSync('/tmp/mock-llm.log', '');
    await js(`document.querySelector('.task-bar [data-r]').click()`);
    await waitIdle(false, 20);
    L = mockLog();
    check('从断点继续：AI 收到任务恢复记录和"不要自动重复"规则', L.length && L[0].resume && L[0].resumeHasFlashRule);
    ts = await tasks();
    check('新任务记录了 resume_of', ts[0] && ts[0].resume_of === ts[1].id);
    await shot('08-resumed');

    // 8. 公式渲染与归档
    const MATH1 = '欧姆定律 $U=IR$，分压：\n\n$$V_{out}=V_{in}\\frac{R_2}{R_1+R_2}$$\n\n价格 $5 元，代码 `$x$` 不变';
    const mathHtml = await js(`Z.md(${JSON.stringify(MATH1)})`);
    check('公式：行内与独立公式都渲染为 KaTeX', (mathHtml.match(/class="katex"/g) || []).length === 2 && mathHtml.includes('math-block'));
    check('公式：金额和代码里的 $ 不被当成公式', mathHtml.includes('$5') && mathHtml.includes('<code>$x$</code>'));
    const anyChat = await js(`Z.Chat.chat.id`);
    await js(`Z.call('chats:update', ${JSON.stringify(anyChat)}, { archived: true }).then(() => Z.Chat.refreshList())`);
    await sleep(500);
    const hidden = await js(`!Z.Chat.filtered().some(c => c.id === ${JSON.stringify(anyChat)}) && !!document.querySelector('.arch-toggle')`);
    check('归档：对话从列表隐藏，底部出现"显示已归档"', hidden);
    await js(`document.querySelector('.arch-toggle').click()`);
    await sleep(300);
    const shown = await js(`Z.Chat.filtered().some(c => c.id === ${JSON.stringify(anyChat)})`);
    check('归档：点击后可以看到已归档对话', shown);
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = ''; })()`);
    const MATH2 = '分压公式：\n\n$$V_{out}=V_{in}\\frac{R_2}{R_1+R_2}$$\n\n其中 $R_1=10k\\Omega$。';
    await js(`(() => { const inner = document.querySelector('[data-inner]'); const d = document.createElement('div'); d.className = 'msg ai'; d.innerHTML = '<div class="content"><div class="md">' + Z.md(${JSON.stringify(MATH2)}) + '</div></div>'; inner.appendChild(d); d.scrollIntoView(); })()`);
    await sleep(400);
    await shot('10-math-archive');
    // 7. 深色模式
    await js(`Z.App.saveSettings({ theme: 'dark' }).then(() => Z.App.applyTheme())`);
    await sleep(500);
    const firstChat = await js(`Z.Chat.filtered().find(c => (c.title||'').includes('命令行')).id`);
    await js(`Z.Chat.open(${JSON.stringify(firstChat)})`);
    await sleep(1000);
    await shot('09-dark-files-task');
  } catch (e) {
    console.log('[e2e] ERROR', e.stack || e);
    results.push({ name: '脚本异常', ok: false, detail: String(e) });
  }
  fs.writeFileSync('/tmp/e2e-batch2-results.json', JSON.stringify(results, null, 2));
  console.log(`[e2e] 合计 ${results.filter((r) => r.ok).length}/${results.length} 通过`);
  app.exit(0);
});
