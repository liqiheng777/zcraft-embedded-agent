process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash';   // 开源版：AI 接口指向本机模拟大模型
process.env.ZCRAFT_E2E = '1';
// 卡顿排查（1.24.1）：大工程（约 3 万个文件，像 Android 工程那样带 sdk / build）下，
// 新建 / 打开项目、跑一轮 AI 任务时，主进程每一次卡住超过 50ms 的时间点和原因（CPU 采样），界面进程的长任务
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const inspector = require('inspector');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true, projectNudgeOff: true }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BIG = process.env.BIG;   // path to a large existing project (thousands of files) used for the performance check
if (!BIG) { console.log('[perf] set BIG=<path to a large project> to run this check'); process.exit(0); }
const OUT = process.env.OUT || '/tmp/zcscratch/perfbig';
fs.mkdirSync(OUT, { recursive: true });
// 主进程卡顿时间线
let phase = 'start';
const spikes = [];
let last = Date.now();
setInterval(() => { const now = Date.now(); const lag = now - last - 20; last = now; if (lag > 50) spikes.push({ phase, lag, at: now }); }, 20);
const sess = new inspector.Session();
sess.connect();
const post = (m, p) => new Promise((res, rej) => sess.post(m, p || {}, (e, r) => (e ? rej(e) : res(r))));

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (c) => win.webContents.executeJavaScript(c);
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const res = { phases: {} };
  try {
    await waitFor(`!!document.querySelector('[data-input]')`, 8000);
    // 测试站点上放着更高版本的测试程序包，登录后可能先显示更新提示：关掉，回到对话页
    await js(`(() => { document.querySelectorAll('.modal-mask [data-x], .modal-mask [data-later]').forEach((b) => b.click()); Z.App.go('chat'); return 1; })()`).catch(() => {});
    await waitFor(`!!(Z.Chat && Z.Chat.el && document.querySelector('[data-input]'))`);
    console.log('[perf] state ' + JSON.stringify(await js(`({ page: Z.App.page, el: !!(Z.Chat && Z.Chat.el), input: !!document.querySelector('[data-input]'), modal: (document.querySelector('.modal') || {}).innerText ? document.querySelector('.modal').innerText.slice(0, 120) : '', body: document.body.innerText.slice(0, 160) })`)));
    await sleep(1500);
    // 界面进程长任务（>50ms）
    await js(`window.__lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push({ d: Math.round(e.duration), at: Math.round(e.startTime), ph: window.__ph || '' }); }).observe({ entryTypes: ['longtask'] }); 1`);
    await post('Profiler.enable');
    await post('Profiler.setSamplingInterval', { interval: 500 });
    await post('Profiler.start');
    const step = async (name, fn) => { phase = name; await js(`window.__ph = ${JSON.stringify(name)}; 1`); const t = Date.now(); await fn(); res.phases[name] = Date.now() - t; };
    let pid;
    await step('新建项目（大工程）', async () => { pid = await js(`Z.call('projects:save', { name: 'big-project', path: ${JSON.stringify(BIG)}, mcu: 'STM32F103C8T6' }).then((p) => p.id)`); await js(`Z.App.reloadProjects()`); });
    await step('点项目', async () => { await js(`Z.Chat.selectProject(${JSON.stringify(pid)}, true)`); await sleep(1500); });
    await step('打开工作区文件标签', async () => { await js(`(() => { Z.Chat.sideTab = 'files'; if (!Z.Chat.showHw) Z.Chat.toggleSide('files'); else Z.Chat.renderSide(); })()`); await sleep(1500); });
    await step('跑一轮 AI 任务（含命令）', async () => {
      const cid = await js(`Z.Chat.chat.id`);
      await js(`(() => { const t = document.querySelector('[data-input]'); t.value = '分流测试1230：编译一下'; document.querySelector('[data-send]').click(); })()`);
      await sleep(800);
      for (let i = 0; i < 300; i++) {
        await js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=allow]'); if (b) b.click(); })()`);
        if (!(await js(`!!(Z.Chat.live[${JSON.stringify(cid)}] && Z.Chat.live[${JSON.stringify(cid)}].running)`))) break;
        await sleep(200);
      }
      await sleep(1500);
    });
    await step('切换到普通对话再切回项目', async () => { await js(`Z.Chat.selectProject(null)`); await sleep(800); await js(`Z.Chat.selectProject(${JSON.stringify(pid)})`); await sleep(1200); });
    await step('空闲 8 秒', async () => { await sleep(8000); });
    const { profile } = await post('Profiler.stop');
    fs.writeFileSync(path.join(OUT, 'main.cpuprofile'), JSON.stringify(profile));
    res.longTasks = await js(`window.__lt`);
  } catch (e) { res.error = e.stack; }
  res.spikes = spikes;
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(res, null, 1));
  console.log('[perf] done ' + JSON.stringify(res.phases));
  app.exit(0);
});
