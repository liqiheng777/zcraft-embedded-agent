process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
process.env.ZCRAFT_E2E = '1';
// 端到端（1.25.0）：说"已完成"之前必须有证据、审查查"多做了什么"并看改动差异、测试不能自己证明自己、
// CubeMX USER CODE 保护、调试代码残留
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

const MAIN_C = `#include "main.h"
/* USER CODE BEGIN Includes */
/* USER CODE END Includes */
int main(void)
{
  HAL_Init();
  /* USER CODE BEGIN 2 */
  /* USER CODE END 2 */
  while (1)
  {
    /* USER CODE BEGIN 3 */
    /* USER CODE END 3 */
  }
}
`;

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const shot = async (n) => { if (!process.env.ZC_SHOTS) return; await sleep(600); fs.writeFileSync(path.join(process.env.ZC_SHOTS, 's1250-' + n + '.png'), (await win.webContents.capturePage()).toPNG()); };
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
    // 工程放在 ZCraft 数据目录之外（数据目录不对 AI 开放）
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zc1250-proj-')), 'proj1250');
    fs.mkdirSync(path.join(dir, 'Core', 'Src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'User'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'proj1250.ioc'), '#MicroXplorer Configuration settings - do not modify\nMcu.Name=STM32F103C(8-B)Tx\n');
    fs.writeFileSync(path.join(dir, 'Core', 'Src', 'main.c'), MAIN_C);
    const p = await js(`Z.call('projects:save', { name: 'P125', path: ${JSON.stringify(dir)}, mcu: '', goal: '测试 1.25' })`);
    await js(`Z.call('projects:trust', ${JSON.stringify(p.id)}, true).then(() => Z.App.reloadProjects())`);

    // ---------- 1. 说"已完成"之前必须有证据 ----------
    let s = await runScenario(p.id, `证据测试1250 ROOT=${dir}：点亮 LED`);
    const cl = s.logs.find((x) => x.claim1250);
    check('回复说"编译通过""已修复"但本轮没编译：程序打回，指出没有记录', !!cl && /编译通过/.test(cl.claim1250) && /最后一次修改代码之后没有编译过/.test(cl.claim1250), cl && cl.claim1250.slice(0, 200));
    const m1 = lastAi(s.id);
    check('AI 改成如实的说法（已修改，未编译），不再有标注', /未编译/.test(textOf(m1)) && !m1.claimNotes, textOf(m1));
    check('任务里记下了"结论对不上"（以后统计用）', JSON.stringify(require('../app/src/main/tasks.js') && store.getChat(s.id).messages.length > 0) && (() => { try { const E = global.__zcraft.engine; const t = E.tasks.get(m1.taskId); return (t.events || []).some((e) => e.kind === 'claims_unverified'); } catch { return false; } })());

    s = await runScenario(p.id, `证据坚持1250 ROOT=${dir}：关灯`);
    const m2 = lastAi(s.id);
    check('第二次仍然对不上：不再打回，在回复下面标注"程序核对"', (m2.claimNotes || []).length === 1 && m2.claimNotes[0].kind === 'build', JSON.stringify(m2.claimNotes));
    check('界面显示"程序核对：这几句结论在本轮的记录里找不到依据"', await js(`/程序核对：这几句结论在本轮的记录里找不到依据/.test((document.querySelector('.verify-note.warn') || {}).innerText || '') && /编译通过/.test(document.querySelector('.verify-note.warn').innerText)`));
    await shot('01-claim-note');

    // ---------- 2. CubeMX USER CODE 保护 ----------
    s = await runScenario(p.id, `用户代码测试1250 ROOT=${dir}：在 main 里调用 led_init`);
    const uc = s.logs.find((x) => x.usercode1250);
    check('改动在 USER CODE 区域外：交付前自检打回（[USER-CODE]），说明重新生成会被覆盖', !!uc && /USER-CODE/.test(uc.usercode1250) && /重新生成/.test(uc.usercode1250), uc && uc.usercode1250.slice(0, 200));
    const mainNow = fs.readFileSync(path.join(dir, 'Core', 'Src', 'main.c'), 'utf8');
    check('AI 把代码移进了 USER CODE 区域，区域外恢复原样', /USER CODE BEGIN 2 \*\/\n  led_init\(\);\n  \/\* USER CODE END 2/.test(mainNow) && !/HAL_Init\(\);\n  led_init/.test(mainNow), mainNow.slice(60, 200));

    // ---------- 3. 调试代码残留 ----------
    s = await runScenario(p.id, `调试测试1250 ROOT=${dir}：写一个 calc`);
    const dl = s.logs.find((x) => x.debug1250);
    check('带 ZCDBG 标记的调试打印没删：交付前自检打回（[DEBUG-LEFT]）', !!dl && /DEBUG-LEFT/.test(dl.debug1250) && /ZCDBG/.test(dl.debug1250), dl && dl.debug1250.slice(0, 200));
    check('AI 删掉了调试代码', !/ZCDBG/.test(fs.readFileSync(path.join(dir, 'User', 'calc.c'), 'utf8')));

    // ---------- 4. 测试不能自己证明自己 ----------
    s = await runScenario(p.id, `冻结测试1250 ROOT=${dir}：写 ADC 换算和测试`);
    const fz = s.logs.find((x) => x.freeze1250);
    let fr = {};
    try { fr = JSON.parse(fz.freeze1250.slice(fz.freeze1250.indexOf('{'))); } catch { /* 下面会失败 */ }
    check('期望值照搬了被测公式的测试：不冻结，指出是哪一行、为什么', (fr.not_frozen || []).includes('tests/test_adc.c') && (fr.tautology || []).some((h) => h.kind === 'copied_expr' && h.line === 4), fz && fz.freeze1250.slice(0, 300));
    check('期望值是手算数值的测试照常冻结', (fr.frozen || []).includes('tests/test_ok.c') && !(fr.frozen || []).includes('tests/test_adc.c'), JSON.stringify(fr.frozen));
    const man = JSON.parse(fs.readFileSync(path.join(dir, '.zcraft', 'frozen', 'manifest.json'), 'utf8'));
    const frozenTests = man.items.map((x) => x.rel).filter((r) => r.startsWith('tests/'));   // 清单里还有独立验收自动冻结的验收文件
    check('冻结清单里只有没问题的测试', frozenTests.join(',') === 'tests/test_ok.c', frozenTests.join(','));

    // ---------- 5. 审查查"多做了什么"、看改动差异 ----------
    // 简单任务默认"轻度"思考、不做独立验收；这里指定"中等"，让独立验收运行
    s = await runScenario(p.id, `范围测试1250 ROOT=${dir} ：点亮 LED`, 'medium');
    const rv = s.logs.filter((x) => x.review === 'phase2').pop();
    check('审查会话看到了本轮改动差异、改动范围和开发者的回复，并做三项新检查', !!rv && rv.hasDiff && rv.hasScope && rv.hasAnswer && rv.threeChecks, JSON.stringify(rv));
    const sc = s.logs.find((x) => x.scope1250);
    check('审查指出需求以外的改动：请 AI 撤回或说明理由（不是硬拦）', !!sc && /key_scan/.test(sc.scope1250) && /撤回/.test(sc.scope1250) && /说明为什么/.test(sc.scope1250));
    const m5 = lastAi(s.id);
    check('AI 说明了理由；需求以外的改动列在回复下面给用户看', /说明理由/.test(textOf(m5)) && (m5.outOfScope || []).length === 1, JSON.stringify(m5.outOfScope));
    await js(`(() => { const d = [...document.querySelectorAll('details.verify-note')].pop(); if (d) d.open = true; return 1; })()`);
    check('界面显示"独立审查：1 处改动在需求清单里找不到依据"，点开能看到具体内容', await js(`(() => { const d = [...document.querySelectorAll('details.verify-note')].pop(); return !!d && /1 处改动在需求清单里找不到依据/.test(d.innerText) && /key_scan/.test(d.innerText); })()`));
    await shot('02-out-of-scope');
  } catch (e) {
    check('运行异常', false, e.stack);
  }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] 1.25.0：${results.length - fail}/${results.length} 通过`);
  app.exit(fail ? 1 : 0);
});
