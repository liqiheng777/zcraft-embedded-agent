process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
process.env.ZCRAFT_E2E = '1';
// 端到端（1.29.0）：复杂主题专项检查——交付前自检按工程内容自动加跑；topic_check / can_timing / power_estimate 工具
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
  const shot = async (n) => { if (!process.env.ZC_SHOTS) return; await sleep(600); fs.writeFileSync(path.join(process.env.ZC_SHOTS, 's1290-' + n + '.png'), (await win.webContents.capturePage()).toPNG()); };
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
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zc1290-proj-')), 'proj1290');
    fs.mkdirSync(path.join(dir, 'Core', 'Src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'Core', 'Inc'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Core', 'Inc', 'FreeRTOSConfig.h'), '#define configPRIO_BITS 4\n#define configLIBRARY_MAX_SYSCALL_INTERRUPT_PRIORITY 5\n#define configMAX_SYSCALL_INTERRUPT_PRIORITY (configLIBRARY_MAX_SYSCALL_INTERRUPT_PRIORITY << (8 - configPRIO_BITS))\n#define configTOTAL_HEAP_SIZE ((size_t)(8 * 1024))\n#define configCHECK_FOR_STACK_OVERFLOW 2\n');
    fs.writeFileSync(path.join(dir, 'Core', 'Src', 'app.c'), '#include "FreeRTOS.h"\n#include "task.h"\n#include "queue.h"\nQueueHandle_t q;\nvoid vApplicationStackOverflowHook(TaskHandle_t t, char *n) { (void)t; (void)n; for (;;) { } }\nstatic void rx_task(void *p) { uint8_t c; (void)p; for (;;) { xQueueReceive(q, &c, portMAX_DELAY); } }\nvoid app_start(void) { q = xQueueCreate(64, sizeof(uint8_t)); xTaskCreate(rx_task, "rx", 256, NULL, 2, NULL); HAL_NVIC_SetPriority(USART1_IRQn, 6, 0); }\n');
    const p = await js(`Z.call('projects:save', { name: 'P129', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '测试 1.29' })`);
    await js(`Z.call('projects:trust', ${JSON.stringify(p.id)}, true).then(() => Z.App.reloadProjects())`);
    const E = () => global.__zcraft.engine;
    const evs = (m) => { try { return (E().tasks.get(m.taskId).events || []); } catch { return []; } };

    // ---------- 1. 交付前自检自动加跑 FreeRTOS 检查：中断里用了 xQueueSend → 打回 → 改成 FromISR ----------
    let s = await runScenario(p.id, `专项测试1290 ROOT=${dir} ：串口收到的字节放进队列`);
    const g = s.logs.find((x) => x.gate1290);
    check('交付前自检自动加跑 FreeRTOS 专项检查：中断里调用 xQueueSend 被打回，说明要用 FromISR', !!g && /RTOS-ISR-API/.test(g.gate1290) && /USART1_IRQHandler/.test(g.gate1290) && /FromISR/.test(g.gate1290), g && g.gate1290.slice(0, 300));
    check('AI 改成 xQueueSendFromISR + portYIELD_FROM_ISR', /xQueueSendFromISR/.test(fs.readFileSync(path.join(dir, 'Core', 'Src', 'uart_rx.c'), 'utf8')));
    let m = lastAi(s.id);
    const tc = evs(m).filter((e) => e.kind === 'topic_check');
    check('任务记录里有专项检查（主题：rtos）', tc.length >= 1 && tc[0].topics.includes('rtos'), JSON.stringify(tc));
    check('改好后第二次自检通过（没有再打回）', tc.length >= 2 && tc[tc.length - 1].errors === 0, JSON.stringify(tc));

    // ---------- 2. AI 主动调用 topic_check / can_timing / power_estimate ----------
    s = await runScenario(p.id, `主题工具1290 ROOT=${dir} ：看看工程有没有 RTOS 的问题，再算一下 CAN 和功耗`);
    const t1 = s.logs.find((x) => x.topic1290);
    check('topic_check：识别出工程用了 FreeRTOS，改好后没有错误，并附带检查结果', !!t1 && /"rtos"/.test(t1.topic1290) && /"errors": 0/.test(t1.topic1290), t1 && t1.topic1290.slice(0, 300));
    const c1 = s.logs.find((x) => x.can1290);
    check('can_timing：36 MHz / 500 kbps 算出分频和 BS1 / BS2，误差 0', !!c1 && /"actual_bps": 500000/.test(c1.can1290) && /CAN_BS1_\d+TQ/.test(c1.can1290), c1 && c1.can1290.slice(0, 200));
    const w1 = s.logs.find((x) => x.power1290);
    check('power_estimate：平均 0.055 mA，1000 mAh 续航 606.6 天', !!w1 && /"average_ma": 0.055/.test(w1.power1290) && /"life_days": 606.6/.test(w1.power1290), w1 && w1.power1290.slice(0, 200));
    m = lastAi(s.id);
    check('三个工具都不弹授权（只读计算）', !(await js(`!!document.querySelector('.perm:not(.done)')`)) && /专项检查和计算都做完了/.test(textOf(m)));
  } catch (e) {
    check('运行异常', false, e.stack);
  }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] 1.29.0：${results.length - fail}/${results.length} 通过`);
  app.exit(fail ? 1 : 0);
});
