process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
process.env.ZCRAFT_E2E = '1';
// 端到端（1.26.0）：修 bug 先复现，再动手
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
  const shot = async (n) => { if (!process.env.ZC_SHOTS) return; await sleep(600); fs.writeFileSync(path.join(process.env.ZC_SHOTS, 's1260-' + n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const send = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
  const running = (id) => js(`!!(Z.Chat.live[${JSON.stringify(id)}] && Z.Chat.live[${JSON.stringify(id)}].running)`);
  const idle = async (id, ms = 90000) => { await sleep(800); for (let i = 0; i < ms / 200; i++) { if (!(await running(id))) return; const a = await js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=allow]'); if (b) { b.click(); return true; } return false; })()`); if (a) await sleep(300); await sleep(200); } };
  const store = require('../app/src/main/store.js');
  const lastAi = (id) => store.getChat(id).messages.filter((m) => m.role === 'assistant').pop();
  const textOf = (m) => (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const newChatIn = async (pid) => { await js(`Z.Chat.selectProject(${JSON.stringify(pid)}, true)`); await sleep(700); await js(`Z.Chat.setMode('develop')`); await sleep(200); return js(`Z.Chat.chat.id`); };
  const runScenario = async (pid, text, depth) => { const id = await newChatIn(pid); if (depth) await js(`Z.call('chats:update', ${JSON.stringify(id)}, { thinkDepth: ${JSON.stringify(depth)} }).then((c) => { Z.Chat.chat.thinkDepth = ${JSON.stringify(depth)}; return 1; })`); const n0 = logLines().length; await send(text); await idle(id); await sleep(800); return { id, logs: logLines().slice(n0) }; };
  try {
    await waitFor(`!!document.querySelector('[data-input]')`, 8000);
    await js(`(() => { document.querySelectorAll('.modal-mask [data-x], .modal-mask [data-later]').forEach((b) => b.click()); Z.App.go('chat'); return 1; })()`).catch(() => {});
    await waitFor(`!!(Z.Chat && Z.Chat.el && document.querySelector('[data-input]'))`);
    await sleep(1200);
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zc1260-proj-')), 'proj1260');
    fs.mkdirSync(path.join(dir, 'User'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'User', 'ring.c'), '#include <stdint.h>\n#define RB_N 4\nstatic uint8_t buf[RB_N];\nstatic int head, tail, cnt;\nint ring_put(uint8_t v) {\n  buf[head] = v; head = (head + 1) % RB_N; cnt++;\n  return 1;\n}\nint ring_get(uint8_t *v) {\n  if (!cnt) return 0;\n  *v = buf[tail]; tail = (tail + 1) % RB_N; cnt--;\n  return 1;\n}\nvoid ring_reset(void) { head = tail = cnt = 0; }\n');
    fs.writeFileSync(path.join(dir, 'User', 'led.c'), '#include "stm32f1xx.h"\nvoid led_on(void) { }\n');
    fs.writeFileSync(path.join(dir, 'User', 'uart.c'), '#include <stdint.h>\nuint32_t baud = 9600;\n');
    const p = await js(`Z.call('projects:save', { name: 'P126', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8', goal: '测试 1.26' })`);
    await js(`Z.call('projects:trust', ${JSON.stringify(p.id)}, true).then(() => Z.App.reloadProjects())`);
    const E = () => global.__zcraft.engine;
    const evs = (m) => { try { return (E().tasks.get(m.taskId).events || []).map((e) => e.kind); } catch { return []; } };

    // ---------- 1. 先复现：没复现就改代码 → 退回；复现（红）→ 修 → 没重跑就说修好 → 退回；同一检查转绿 ----------
    let s = await runScenario(p.id, `复现测试1260 ROOT=${dir} ：环形缓冲区满了以后数据错乱，修一下`);
    check('识别为修 bug 任务，状态块里加了"先复现"规则', s.logs.some((x) => x.rules1260 === true && x.scen === '复现测试'));
    const dn = s.logs.find((x) => x.deny1260);
    check('还没复现就改代码：被退回，要求先复现（可以先写测试）', !!dn && /还没有复现问题/.test(dn.deny1260) && /tests\//.test(dn.deny1260), dn && dn.deny1260.slice(0, 160));
    const rd = s.logs.find((x) => x.red1260);
    check('复现用的主机测试改动前确实失败（真实编译运行）', !!rd && /"ok": false/.test(rd.red1260) && /full_rejects/.test(rd.red1260), rd && rd.red1260.slice(0, 200));
    const ng = s.logs.find((x) => x.notgreen1260);
    check('改完没重跑就说"已修复"：退回，要求用同一个检查确认', !!ng && /主机测试（tests\/test_ring\.c）/.test(ng.notgreen1260) && /还没有用同一个检查再跑一次/.test(ng.notgreen1260), ng && ng.notgreen1260.slice(0, 200));
    const gr = s.logs.find((x) => x.green1260);
    check('同一个检查改完后通过', !!gr && /"ok": true/.test(gr.green1260), gr && gr.green1260.slice(0, 200));
    let m = lastAi(s.id);
    check('回复下面标"已复现并确认修好"，并说明复现测试文件留在工程里', m.reproNote && m.reproNote.status === 'verified' && /tests\/test_ring\.c/.test(m.reproNote.regression || '') && !m.claimNotes, JSON.stringify(m.reproNote));
    check('任务记录：修 bug 任务、改前退回、没重跑退回、结果', ['bugfix_task', 'bugfix_edit_before_repro', 'bugfix_not_green', 'bugfix_result'].every((k) => evs(m).includes(k)), evs(m).join(','));
    check('代码确实修好了（满了以后拒绝写入）', /if \(cnt >= RB_N\) return 0;/.test(fs.readFileSync(path.join(dir, 'User', 'ring.c'), 'utf8')));
    check('界面显示"已复现并确认修好"', await js(`[...document.querySelectorAll('.verify-note.ok')].some((e) => /已复现并确认修好/.test(e.textContent) && /主机测试/.test(e.textContent))`));
    await shot('01-verified');

    // ---------- 2. 猜测 3 个都被推翻 → 退回规划；没法自动复现 → 说明原因后可以改，结论标"未经复现验证" ----------
    s = await runScenario(p.id, `无法复现1260 ROOT=${dir} ：LED 不亮，修一下`);
    const rp = s.logs.find((x) => x.replan1260);
    check('3 个猜测都被推翻：要求退回规划', !!rp && /"escalate": true/.test(rp.replan1260) && /退回规划/.test(rp.replan1260), rp && rp.replan1260.slice(0, 200));
    m = lastAi(s.id);
    check('说明没法复现后可以改代码；回复下面标"未经复现验证"和原因', m.reproNote && m.reproNote.status === 'unverified' && /人眼看 LED/.test(m.reproNote.reason) && /GPIOC->BRR/.test(fs.readFileSync(path.join(dir, 'User', 'led.c'), 'utf8')), JSON.stringify(m.reproNote));
    check('猜测和推翻记进方案记录', (() => { try { const pl = JSON.parse(fs.readFileSync(path.join(dir, '.zcraft', 'plan-log.json'), 'utf8')); const t = JSON.stringify(pl); return /GPIO 时钟没开/.test(t) && /被推翻/.test(t) && /没法自动复现/.test(t); } catch (e) { return false; } })());
    check('界面显示"未经复现验证"', await js(`[...document.querySelectorAll('.verify-note.warn')].some((e) => /未经复现验证/.test(e.textContent) && /人眼看 LED/.test(e.textContent))`));
    await shot('02-unverified');

    // ---------- 3. 坚持不复现：只退回一次，第二次允许改；交付时再退回一次，然后标注 ----------
    s = await runScenario(p.id, `坚持不复现1260 ROOT=${dir} ：串口乱码，修一下`);
    check('改代码前只退回一次，第二次放行', s.logs.some((x) => x.deny1260b && /还没有复现问题/.test(x.deny1260b)) && /115200/.test(fs.readFileSync(path.join(dir, 'User', 'uart.c'), 'utf8')));
    const nr = s.logs.find((x) => x.norepro1260);
    check('交付时没有复现检查：退回一次，要求复现或说明', !!nr && /没有找到能复现问题的检查/.test(nr.norepro1260), nr && nr.norepro1260.slice(0, 160));
    m = lastAi(s.id);
    check('第二次不再拦，标"未经复现验证"', m.reproNote && m.reproNote.status === 'unverified' && /没有找到能复现问题的检查/.test(m.reproNote.reason), JSON.stringify(m.reproNote));

    // ---------- 4. 普通开发任务不受影响 ----------
    s = await runScenario(p.id, `普通开发1260 ROOT=${dir} ：写一个 LED 闪烁函数`);
    m = lastAi(s.id);
    check('普通开发：不加修 bug 规则、不拦、不标注', s.logs.some((x) => x.rules1260 === false && x.scen === '普通开发') && !m.reproNote && fs.existsSync(path.join(dir, 'User', 'blink.c')) && !evs(m).some((k) => /^bugfix/.test(k)), evs(m).join(','));
  } catch (e) {
    check('运行异常', false, e.stack);
  }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] 1.26.0：${results.length - fail}/${results.length} 通过`);
  app.exit(fail ? 1 : 0);
});
