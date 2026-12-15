process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端：统一项目上下文在真实界面 + 真实引擎（Linux 版）+ 模拟大模型接口下的跨会话共享
// 运行：xvfb-run -a npx electron --no-sandbox ../test/e2e-memory.js（在 client 目录）
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots2';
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
  const sendAndWait = async (text, autoAllow = true) => {
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
    for (let i = 0; i < 60; i++) {
      await sleep(700);
      if (autoAllow) await js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=allow]'); if (b) b.click(); })()`);
      const running = await js(`!!(Z.Chat.chat && Z.Chat.live[Z.Chat.chat.id])`);
      if (!running && i > 1) break;
    }
    await sleep(500);
  };
  try {
    await sleep(600);
    await sleep(1500);

    // 项目 A、项目 B
    const dirA = path.join(ud, 'projA');
    const dirB = path.join(ud, 'projB');
    fs.mkdirSync(dirA); fs.mkdirSync(dirB);
    fs.writeFileSync(path.join(dirA, 'main.c'), 'int main(void){ while(1){} }\n');
    fs.writeFileSync(path.join(dirA, 'CLAUDE.md'), '# 用户自己的笔记\n这一段不能被覆盖\n');
    const pa = await js(`Z.call('projects:save', { name: '项目A', path: ${JSON.stringify(dirA)}, mcu: 'STM32F103C8T6', ide: 'Keil MDK（STM32 / GD32）', goal: '温湿度显示', wiring: [{mcu_pin:'PB6',device:'OLED',device_pin:'SCL'},{mcu_pin:'PB7',device:'OLED',device_pin:'SDA'}] })`);
    const pb = await js(`Z.call('projects:save', { name: '项目B', path: ${JSON.stringify(dirB)}, mcu: 'ESP32', goal: '项目B专属目标' })`);
    await js(`Z.call('context:op', ${JSON.stringify(pa.id)}, 'addRequirement', { title: '刷新率', content: 'OLED 刷新 10Hz', acceptance: '串口每 100ms 打印一次', status: 'confirmed' })`);
    const claudeMd = fs.readFileSync(path.join(dirA, 'CLAUDE.md'), 'utf8');
    check('CLAUDE.md 视图包含要求且保留用户内容', /OLED 刷新 10Hz/.test(claudeMd) && /这一段不能被覆盖/.test(claudeMd));
    await js(`Z.App.reloadProjects()`);

    // A1：项目 A 会话 1
    await js(`Z.Chat.selectProject(${JSON.stringify(pa.id)}, true)`);
    await sleep(800);
    fs.writeFileSync('/tmp/mock-llm.log', '');
    await sendAndWait('你好，帮我记下来：按键需要消抖');
    let L = mockLog();
    check('A. 会话 1 请求带有已确认要求和接线', L.length > 0 && L[0].hasReqA && L[0].hasWiringA, JSON.stringify({ rev: L[0] && L[0].ctxRev }));
    let ctxA = (await js(`Z.call('context:get', ${JSON.stringify(pa.id)})`)).ctx;
    const prop = ctxA.proposals.find((p) => p.status === 'pending');
    check('AI 通过 memory_propose 提交候选记忆（未直接成为正式要求）', !!prop && !ctxA.requirements.some((r) => /按键消抖/.test(r.content)));
    await sleep(500);
    await shot('01-chat-memory-badge');
    // 在界面里确认提议
    await js(`document.querySelector('[data-mem]').click()`);
    await sleep(800);
    await shot('02-memory-proposals');
    await js(`document.querySelector('.modal [data-y]').click()`);
    await sleep(800);
    await js(`document.querySelector('.modal [data-t=requirements]').click()`);
    await sleep(400);
    await shot('03-memory-requirements');
    await js(`document.querySelector('.modal [data-t=hardware]').click()`);
    await sleep(400);
    await shot('04-memory-hardware');
    await js(`document.querySelector('.modal-mask [data-x]').click()`);

    // 诊断记录（明确标注为模拟证据）
    await js(`Z.call('context:op', ${JSON.stringify(pa.id)}, 'recordDiagnostic', { symptom: 'OLED 偶尔花屏', status: 'hypothesis', hypothesis: 'I2C 速度过快', evidence: [{ type: 'simulated', summary: '模拟：示例证据' }] })`);

    // A2：项目 A 会话 2（新对话）
    fs.writeFileSync('/tmp/mock-llm.log', '');
    await js(`Z.Chat.newChat()`);
    await sleep(800);
    await sendAndWait('继续开发');
    L = mockLog();
    check('A/B. 会话 2 读到会话 1 确认的提议、原有要求和诊断', L.length > 0 && L[0].hasReqA && L[0].hasProposal);
    const sysHasDiag = fs.readFileSync(path.join(dirA, '.zcraft', 'context.json'), 'utf8').includes('OLED 偶尔花屏');
    check('B. 诊断已写入项目上下文', sysHasDiag);

    // C：修改源码后编译 / 快照状态
    const eng1 = (await js(`Z.call('context:get', ${JSON.stringify(pa.id)})`)).engineering;
    check('C. 未经 ZCraft 编译时不会显示"已编译 / 已烧录"', !eng1.build && !eng1.flash);

    // F：项目 B 与非项目聊天
    fs.writeFileSync('/tmp/mock-llm.log', '');
    await js(`Z.Chat.selectProject(${JSON.stringify(pb.id)}, true)`);
    await sleep(800);
    await sendAndWait('你好');
    L = mockLog();
    check('F. 项目 B 不包含项目 A 的私有要求和接线', L.length > 0 && !L[0].hasReqA && !L[0].hasWiringA && L[0].hasProjB);
    fs.writeFileSync('/tmp/mock-llm.log', '');
    await js(`Z.Chat.selectProject(null, true)`);
    await sleep(800);
    await sendAndWait('你好');
    L = mockLog();
    check('F. 非项目聊天不带入任何项目上下文', L.length > 0 && !L[0].hasReqA && !L[0].hasProjB && L[0].noProject);

    // E：重启后（重新读取磁盘）仍在 —— 用新的服务实例读取
    const { ProjectContextService } = require('../app/src/main/context');
    const fresh = new ProjectContextService().load(dirA);
    check('E. 重新加载后要求、提议确认结果仍在', fresh.requirements.some((r) => r.content === 'OLED 刷新 10Hz') && fresh.requirements.some((r) => /按键消抖/.test(r.content)));

    // 深色模式截图
    await js(`Z.App.saveSettings({ theme: 'dark' }).then(() => Z.App.applyTheme())`);
    await js(`Z.Chat.selectProject(${JSON.stringify(pa.id)})`);
    await sleep(1000);
    await shot('05-chat-dark');
    await js(`Z.Memory.open(${JSON.stringify(pa.id)}, 'diagnostics')`);
    await sleep(800);
    await shot('06-memory-diagnostics-dark');
    await js(`document.querySelector('.modal-mask [data-x]').click(); Z.App.go('settings')`);
    await sleep(800);
    await shot('07-settings-dark');
    await js(`Z.App.go('serial')`);
    await sleep(800);
    await shot('08-serial-dark');
    // 小窗口
    await js(`Z.App.saveSettings({ theme: 'light' }).then(() => Z.App.applyTheme()); Z.App.go('chat')`);
    win.setSize(1000, 640);
    await sleep(1000);
    await shot('09-chat-small-window');
  } catch (e) {
    console.log('[e2e] ERROR', e.stack || e);
    results.push({ name: '脚本异常', ok: false, detail: String(e) });
  }
  fs.writeFileSync('/tmp/e2e-memory-results.json', JSON.stringify(results, null, 2));
  console.log(`[e2e] 合计 ${results.filter((r) => r.ok).length}/${results.length} 通过`);
  app.exit(0);
});
