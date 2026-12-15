process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.19.0）：讲解程度默认简洁 + 按对话切换；任务分级；遇到障碍自主换方法；无响应看门狗 + 有限次自动重试 + 取消
// 依赖：模拟大模型（test/mock-llm.js）
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
// 1.18.0 保存过的默认值"标准"：升级后应迁移成"简洁"
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true, projectNudgeOff: true, explainLevel: 'standard', stallWarnSec: 2, stallAbortSec: 4, autoRetryBaseMs: 600 }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${String(detail).slice(0, 300)}`); };
const LOG = '/tmp/mock-llm.log';
const logLines = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const send = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
  const idle = async (id) => { await sleep(800); for (let i = 0; i < 400; i++) { if (await js(`!Z.Chat.live[${JSON.stringify(id)}] || !Z.Chat.live[${JSON.stringify(id)}].running`)) return; await sleep(200); } };
  const tasksOf = async (chatId) => (await js(`Z.call('tasks:list', { chatId: ${JSON.stringify(chatId)} })`)).sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
  const lastTask = async (chatId) => (await tasksOf(chatId)).pop() || {};
  const lastText = (chatId) => js(`Z.call('chats:get', ${JSON.stringify(chatId)}).then((c) => { const m = c.messages.filter((x) => x.role === 'assistant').pop(); return (m && m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\\n'); })`);
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1200);
    const dir = path.join(ud, 'proj1');
    fs.mkdirSync(path.join(dir, 'User'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'User', 'main.c'), '#include "stm32f10x.h"\nint main(void){ while(1){} }\n');
    const p = await js(`Z.call('projects:save', { name: 'P19', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '测试' })`);
    await js(`Z.call('projects:trust', ${JSON.stringify(p.id)}, true)`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`); await sleep(600);
    await js(`Z.Chat.setMode('develop')`); await sleep(200);

    // ---------- 讲解程度：默认简洁，输入框旁按对话切换 ----------
    check('升级迁移：1.18.0 保存的默认"标准"改成"简洁"', (await js(`Z.call('settings:get')`)).explainLevel === 'concise');
    check('输入框旁有"讲解"切换按钮，新对话显示"简洁"', await js(`(() => { const b = document.querySelector('[data-explainchip]'); return !!b && /简洁/.test(b.textContent); })()`));
    let n0 = logLines().length;
    await send('什么是看门狗？');
    const chatA = await js(`Z.Chat.chat.id`);
    await idle(chatA);
    let l = logLines().slice(n0);
    check('对话 A 默认按"简洁"生成', l.some((x) => x.explain === '简洁'), l.map((x) => x.explain).join(','));
    check('任务分级：概念问题 → 简单（状态块写明，任务记录留痕）', l.some((x) => x.tier === '简单') && (await lastTask(chatA)).tier && (await lastTask(chatA)).tier.tier === 'fast', JSON.stringify((await lastTask(chatA)).tier || {}));
    check('每轮状态块带"遇到障碍时"提醒', l.some((x) => x.autonomyHint));
    await js(`Z.Chat.pickExplain(document.querySelector('[data-explainchip]'))`); await sleep(300);
    const picked = await js(`(() => { const it = [...document.querySelectorAll('.menu button, .menu .item, .menu [role=menuitem], .zmenu button')].find((x) => /教学/.test(x.textContent)); if (it) { it.click(); return true; } return false; })()`);
    if (!picked) await js(`Z.Chat.setExplain('teaching')`);
    await sleep(500);
    check('在对话 A 选"教学"：只保存到这个对话', (await js(`Z.call('chats:get', ${JSON.stringify(chatA)})`)).explainLevel === 'teaching' && (await js(`Z.call('settings:get')`)).explainLevel === 'concise');
    check('按钮文字随之变成"教学"', await js(`/教学/.test(document.querySelector('[data-explainchip]').textContent)`));
    n0 = logLines().length;
    await send('从零开始做一个完整的温湿度项目：\n1. OLED 显示\n2. 串口上报\n3. 按键切页\n4. 超温报警');
    await idle(chatA);
    l = logLines().slice(n0);
    check('对话 A 下一条按"教学"生成', l.some((x) => x.explain === '教学'), l.map((x) => x.explain).join(','));
    check('任务分级：多条需求的整项目 → 复杂', l.some((x) => x.tier === '复杂') && (await lastTask(chatA)).tier.tier === 'complex');
    await js(`Z.Chat.newChat ? Z.Chat.newChat() : Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`); await sleep(600);
    check('新对话：按钮回到默认"简洁"（不受对话 A 影响）', await js(`/简洁/.test(document.querySelector('[data-explainchip]').textContent)`));

    // ---------- 目标优先：失败后先想丢给用户 → 程序要求换方法 → 自己做成 ----------
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`); await sleep(500);
    n0 = logLines().length;
    await send('自主换方法测试：把板子配置头文件补上');
    const chatB = await js(`Z.Chat.chat.id`);
    await idle(chatB);
    l = logLines().slice(n0);
    const tb = await lastTask(chatB);
    check('AI 准备说"你可以手动创建"时被拦下，收到换方法的要求', l.some((x) => x.nudge), l.length);
    check('之后 AI 自己创建了文件（目的达成）', fs.existsSync(path.join(dir, 'cfg', 'missing.h')) && /已自己创建/.test(await lastText(chatB)));
    check('任务记录：工具失败 1 次、拦截 1 次、失败后恢复', tb.autonomy && tb.autonomy.tool_failures >= 1 && tb.autonomy.nudged === 1 && tb.autonomy.recovered_after_failure >= 1, JSON.stringify(tb.autonomy || {}));
    check('任务阶段记录里有"操作失败后自主换方法"', (tb.events || []).some((e) => e.phase === 'repairing' && /换方法/.test(e.note || '')), JSON.stringify((tb.events || []).map((e) => e.phase)));
    n0 = logLines().length;
    await send('物理交接测试：读配置');
    await idle(chatB);
    l = logLines().slice(n0);
    check('需要用户动手（按 BOOT、上电）的交接：不拦截', !l.some((x) => x.nudge) && /BOOT/.test(await lastText(chatB)));
    await js(`Z.call('settings:set', { autoWorkaroundOff: true })`);
    fs.rmSync(path.join(dir, 'cfg'), { recursive: true, force: true });
    n0 = logLines().length;
    await send('自主换方法测试：再来一次');
    await idle(chatB);
    check('关闭"遇到障碍自己换方法"后：不拦截（开关可降级）', !logLines().slice(n0).some((x) => x.nudge) && /你可以手动/.test(await lastText(chatB)));
    await js(`Z.call('settings:set', { autoWorkaroundOff: false })`);

    // ---------- 无响应看门狗 + 自动重试（从断点继续） ----------
    const before = (await tasksOf(chatB)).length;
    const t0 = Date.now();
    await send('断流测试：编译一下');
    let ok = false;
    for (let i = 0; i < 150; i++) { const ts = await tasksOf(chatB); if (ts.length >= before + 2 && ts[ts.length - 1].outcome) { ok = true; break; } await sleep(200); }
    await idle(chatB);
    const ts = await tasksOf(chatB);
    const hung = ts[before], resumed = ts[before + 1] || {};
    check('上游不回应：看门狗先提示、再自动中止（不会一直转圈）', hung && (hung.events || []).some((e) => e.kind === 'stall_warn') && (hung.events || []).some((e) => e.kind === 'stall_abort'), JSON.stringify((hung && hung.events || []).map((e) => e.kind || e.phase)));
    check('中止后记为失败（不是假完成）', hung && hung.outcome === 'failed' && /没有响应/.test(hung.error || ''), hung && hung.error);
    check('自动重试 1 次：走"从断点继续"，有退避', ok && resumed.resume_of === hung.id && (hung.events || []).some((e) => e.kind === 'auto_retry' && e.delay_ms >= 600), JSON.stringify({ resume_of: resumed.resume_of, ms: Date.now() - t0 }));
    check('重试后完成任务', resumed.outcome === 'completed' && /已从断点继续/.test(await lastText(chatB)));
    // 取消：等待重试时点停止 → 不再执行
    await js(`Z.call('settings:set', { autoRetryBaseMs: 4000 })`);
    const before2 = (await tasksOf(chatB)).length;
    await send('断流测试：第二次');
    await waitFor(`Z.call('tasks:list', { chatId: ${JSON.stringify(chatB)} }).then((ts) => ts.some((t) => (t.events || []).some((e) => e.kind === 'auto_retry')) && ts.length === ${before2 + 1})`, 20000);
    await idle(chatB);
    await js(`Z.call('engine:stop', ${JSON.stringify(chatB)})`);
    await sleep(5500);
    check('等待自动重试时点停止：重试被取消，不再开新任务', (await tasksOf(chatB)).length === before2 + 1, (await tasksOf(chatB)).length - before2);
  } catch (e) {
    console.log('[e2e] ERROR', e.stack);
    check('没有异常', false, e.message);
  } finally {
    const fail = results.filter((r) => !r.ok).length;
    console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
    app.exit(fail ? 1 : 0);
  }
});
