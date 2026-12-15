process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.18.0）：平台规则卡主动注入、交付前自检与定向修复、低风险命令不弹窗、讲解程度设置、特性开关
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
const logLines = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const send = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
  const idle = async (id) => { await sleep(800); for (let i = 0; i < 400; i++) { if (await js(`!Z.Chat.live[${JSON.stringify(id)}] || !Z.Chat.live[${JSON.stringify(id)}].running`)) return; await sleep(200); } };
  const lastTask = async (chatId) => { const ts = await js(`Z.call('tasks:list', { chatId: ${JSON.stringify(chatId)} })`); return ts.sort((a, b) => (b.created_at || 0) - (a.created_at || 0))[0] || {}; };
  const lastText = (chatId) => js(`Z.call('chats:get', ${JSON.stringify(chatId)}).then((c) => { const m = c.messages.filter((x) => x.role === 'assistant').pop(); return (m && m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\\n'); })`);
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1200);
    // Zephyr 工程
    const dir = path.join(ud, 'zproj');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.20)\nfind_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})\nproject(app)\ntarget_sources(app PRIVATE src/main.c)\n');
    fs.writeFileSync(path.join(dir, 'prj.conf'), 'CONFIG_GPIO=y\n');
    fs.writeFileSync(path.join(dir, 'src', 'main.c'), '#include <zephyr/kernel.h>\nint main(void){ return 0; }\n');
    const p = await js(`Z.call('projects:save', { name: 'Z1', path: ${JSON.stringify(dir)}, mcu: '', goal: '测试' })`);
    await js(`Z.call('projects:trust', ${JSON.stringify(p.id)}, true)`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`); await sleep(600);
    await js(`Z.Chat.setMode('develop')`); await sleep(200);

    // ---------- 规则卡注入 + 交付前自检 ----------
    const n0 = logLines().length;
    await send('交付自检测试：用 Zephyr 写按键中断点灯代码');
    const chatId = await js(`Z.Chat.chat.id`);
    await idle(chatId);
    const lines = logLines().slice(n0);
    check('写代码的任务：本轮状态块里注入了平台规则', lines.some((l) => l.rulesInjected), lines.length);
    const t1 = await lastTask(chatId);
    check('任务记录：识别出 Zephyr，并记录命中的规则编号', t1.knowledge && t1.knowledge.primary === 'zephyr' && (t1.knowledge.hit || []).includes('Z-ISR-NO-BLOCK'), JSON.stringify(t1.knowledge || {}).slice(0, 200));
    check('首个候选在中断里调用了 k_msleep：被自检拦下，自动修复 1 次后交付', t1.quality && t1.quality.first_candidate_pass === false && t1.quality.first_delivery_pass === true && t1.quality.repair_rounds === 1, JSON.stringify(t1.quality || {}));
    check('验证级别如实记为"静态检查"（没有编译 / 实机）', t1.quality && /^static/.test(t1.quality.verification_level));   // 1.20.0 起有 SDK 符号检查时为 static+symbols，仍然不是编译 / 实机
    check('最终交付的代码是修复后的版本', /已修正/.test(await lastText(chatId)));
    check('模型收到的修复要求只列错误、写明规则编号', lines.some((l) => (l.repairRules || []).includes('[Z-ISR-NO-BLOCK]')), JSON.stringify(lines.map((l) => l.repairRules)));

    // ---------- 非写代码的问题不注入 ----------
    const n1 = logLines().length;
    await send('什么是 FreeRTOS 的任务通知？');
    await idle(chatId);
    check('概念问题：不注入平台规则', !logLines().slice(n1).some((l) => l.rulesInjected));
    const t2 = await lastTask(chatId);
    check('任务记录写明不注入的原因', t2.knowledge && /不是写 \/ 改代码/.test(t2.knowledge.reason || ''), (t2.knowledge || {}).reason);

    // ---------- 低风险命令不弹窗 / 中风险照常询问 ----------
    let sawPerm = false;
    await send('低风险命令测试：编译一下');
    for (let i = 0; i < 40; i++) { if (await js(`!!document.querySelector('.perm:not(.done):not(.ask)')`)) { sawPerm = true; break; } if (await js(`!Z.Chat.live[${JSON.stringify(chatId)}] || !Z.Chat.live[${JSON.stringify(chatId)}].running`)) break; await sleep(200); }
    await idle(chatId);
    check('已信任项目工作目录内的构建（make）：不弹授权，直接执行', !sawPerm && /低风险命令/.test(await lastText(chatId)));
    const t3 = await lastTask(chatId);
    check('自动放行在任务记录里留痕（auto_allowed，写明原因）', (t3.auto_allowed || []).some((x) => /Bash|PowerShell/.test(x.tool) && /构建/.test(x.reason)), JSON.stringify(t3.auto_allowed || []));
    await send('中风险命令测试：建一个文件');
    const asked = await waitFor(`!!document.querySelector('.perm:not(.done):not(.ask)')`, 20000);
    check('删除文件的命令（rm）：仍然询问用户', asked);
    if (asked) await js(`document.querySelector('.perm:not(.done):not(.ask) [data-a=deny]').click()`);
    await idle(chatId);

    // ---------- 讲解程度设置 ----------
    await js(`Z.App.go('settings')`); await sleep(700);
    check('设置 → 对话：有"新对话默认讲解程度"，默认"简洁"（1.19.0 起）', await js(`(() => { const s = document.querySelector('[data-explain]'); return !!s && s.querySelector('.on').dataset.v === 'concise'; })()`));
    check('设置里有"平台规则"和"交付前自检"开关，默认开启', await js(`document.querySelector('[data-rules]').checked && document.querySelector('[data-dcheck]').checked`));
    await js(`document.querySelector('[data-explain] [data-v=teaching]').click()`); await sleep(400);
    check('点"教学"后保存到设置', (await js(`Z.call('settings:get')`)).explainLevel === 'teaching');
    await js(`document.querySelector('[data-dcheck]').click()`); await sleep(300);
    check('关闭交付前自检后保存到设置', (await js(`Z.call('settings:get')`)).deliveryCheckOff === true);
    await js(`Z.App.go('chat')`); await sleep(500);
    const n2 = logLines().length;
    await send('交付自检测试：再写一次');
    await idle(chatId);
    const l2 = logLines().slice(n2);
    check('没单独设置过的对话按新的默认讲解程度生成（教学）', l2.some((l) => l.explain === '教学'), l2.map((l) => l.explain).join(','));
    const t4 = await lastTask(chatId);
    check('关闭交付前自检后：不拦截、不记录质量指标（特性开关可降级）', !t4.quality && !/已修正/.test(await lastText(chatId)), JSON.stringify(t4.quality || null));
    await js(`Z.call('settings:set', { explainLevel: 'concise', deliveryCheckOff: false })`);
  } catch (e) {
    console.log('[e2e] ERROR', e.stack);
    check('没有异常', false, e.message);
  } finally {
    const fail = results.filter((r) => !r.ok).length;
    console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
    app.exit(fail ? 1 : 0);
  }
});
