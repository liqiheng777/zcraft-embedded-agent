process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash';   // 开源版：AI 接口指向本机模拟大模型
// 性能测量（1.24.0）：大量对话 + 大工程下，侧栏刷新、打开对话、工作区、主进程卡顿
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true, projectNudgeOff: true }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const N_CHATS = +(process.env.PERF_CHATS || 150), N_MSG = +(process.env.PERF_MSGS || 120);
// 主进程卡顿：每 20ms 一次的计时器实际间隔
let maxLag = 0, lags = [];
let last = Date.now();
setInterval(() => { const now = Date.now(); const lag = now - last - 20; last = now; if (lag > maxLag) maxLag = lag; if (lag > 50) lags.push(lag); }, 20);
const resetLag = () => { maxLag = 0; lags = []; };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code);
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const out = {};
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1200);
    // 造数据：5 个项目（每个 1500 个源文件），N_CHATS 个对话
    const store = require('../app/src/main/store.js');
    const pids = [];
    for (let k = 0; k < 5; k++) {
      const dir = path.join(ud, 'proj' + k);
      for (let d = 0; d < 30; d++) { const sd = path.join(dir, 'Drivers', 'HAL', 'm' + d); fs.mkdirSync(sd, { recursive: true }); for (let f = 0; f < 50; f++) fs.writeFileSync(path.join(sd, `f${f}.c`), '// x\n'); }
      pids.push((await js(`Z.call('projects:save', { name: '性能项目${k}', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6' }).then((p) => p.id)`)));
    }
    const big = '这是一段比较长的回复，包含代码和说明。'.repeat(40) + '\n```c\n' + 'int main(void){ HAL_Init(); while(1){} }\n'.repeat(30) + '```\n';
    const t0 = Date.now();
    for (let i = 0; i < N_CHATS; i++) {
      const c = store.newChat(i % 3 ? pids[i % 5] : null);
      c.title = '对话' + i; c.preview = '预览' + i;
      const base = Date.now() - (N_CHATS - i) * 60000;
      c.messages = [];
      for (let m = 0; m < N_MSG; m++) c.messages.push(m % 2 ? { role: 'assistant', text: big, blocks: [{ type: 'text', text: big }, { type: 'tool', name: 'Read', input: { file_path: 'a.c' }, result: big.slice(0, 2000) }], createdAt: base + m } : { role: 'user', text: '帮我看看这个问题' + m, createdAt: base + m });
      store.saveChat(c);
    }
    const bytes = fs.readdirSync(path.join(ud, 'chats')).reduce((s, f) => s + fs.statSync(path.join(ud, 'chats', f)).size, 0);
    out.data = { chats: N_CHATS, msgs: N_MSG, MB: +(bytes / 1048576).toFixed(1), seedMs: Date.now() - t0 };
    await sleep(500);
    const time = async (label, code, n = 5) => {
      const ts = [];
      resetLag();
      for (let i = 0; i < n; i++) { const t = await js(`(async () => { const t = performance.now(); ${code}; return performance.now() - t; })()`); ts.push(Math.round(t)); await sleep(100); }
      out[label] = { ms: ts, avg: Math.round(ts.reduce((a, b) => a + b, 0) / ts.length), mainMaxLag: maxLag };
    };
    if (process.env.PERF_NOWIN) await js('Z.Chat.MSG_WINDOW = 1e9');
    await time('chats:list（主进程读全部对话）', `await Z.call('chats:list')`);
    await time('refreshList（读列表 + 画侧栏）', `await Z.Chat.refreshList()`);
    await time('renderList（只画侧栏）', `Z.Chat.renderList()`);
    const ids = await js(`Z.Chat.chats.slice(0, 6).map((c) => c.id)`);
    await time('打开一个长对话', `await Z.Chat.open(${JSON.stringify(ids[0])}); await new Promise((r) => setTimeout(r, 0))`, 3);
    await time('切换到另一个长对话（每次都是新对话）', `await Z.Chat.open(Z.Chat.chats[(window.__k = (window.__k || 1) + 1)].id); await new Promise((r) => setTimeout(r, 0))`, 3);
    await time('点项目（selectProject）', `await Z.Chat.selectProject(${JSON.stringify(pids[1])}, true)`, 3);
    await js(`Z.Chat.open(${JSON.stringify(ids[1])})`); await sleep(800);
    await time('打开工作区（renderSide）', `Z.Chat.showHw = true; await Z.Chat.renderSide()`, 3);
    const cid = await js(`Z.Chat.chat.id`);
    for (const [ch, arg] of [['ws:info', cid], ['ws:list', cid], ['context:get', pids[1]], ['planlog:list', cid], ['perm:list', cid], ['chats:get', cid], ['projects:list', null]]) await time('IPC ' + ch, `await Z.call(${JSON.stringify(ch)}, ${JSON.stringify(arg)}).catch(() => null)`, 3);
    // 模拟一轮回复：200 个流式事件（每个事件后侧栏/消息重画的开销）
    resetLag();
    const evT = await js(`(async () => { const id = Z.Chat.chat.id; const t = performance.now();
      const h = Z.Chat.onEvent;
      h.call(Z.Chat, { chatId: id, type: 'start', user: { text: 'x' } });
      for (let i = 0; i < 200; i++) { h.call(Z.Chat, { chatId: id, type: 'delta', kind: 'text', text: '片段' + i + ' ' }); await new Promise((r) => setTimeout(r, 10)); }
      h.call(Z.Chat, { chatId: id, type: 'done', status: 'done' });
      return performance.now() - t; })()`);
    out['200 个流式事件'] = { ms: Math.round(evT), mainMaxLag: maxLag };
    // 后台空闲 10 秒的主进程卡顿
    resetLag(); await sleep(10000);
    out['空闲 10 秒主进程最大卡顿'] = { maxLag, over50: lags.length };
  } catch (e) { out.error = e.stack; }
  console.log('[perf] ' + JSON.stringify(out, null, 1));
  app.exit(0);
});
