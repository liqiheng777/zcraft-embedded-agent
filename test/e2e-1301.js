process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.30.1）：授权卡片用大白话说明要做什么、有什么影响；命令 / 代码默认折叠，不显示参数 JSON
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
// 打开严格授权：工作目录内的文件修改也要确认（默认是自动允许），这样能看到改文件的授权卡片
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true, projectNudgeOff: true, strictPermissions: true }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${String(detail).slice(0, 300)}`); };
const SHOTS = process.env.ZC_SHOTS || '';

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const send = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
  const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(SHOTS, name + '.png'), img.toPNG()); };
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1200);
    const dir = path.join(ud, 'proj');
    fs.mkdirSync(path.join(dir, 'Src'), { recursive: true });
    const p = await js(`Z.call('projects:save', { name: '温控板', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '测试' })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`); await sleep(600);
    await js(`Z.Chat.setMode('develop')`); await sleep(200);
    await send('授权说明测试：写个 LED 驱动、重新编译、串口发 LED ON');
    const cards = [];
    for (let n = 0; n < 3; n++) {
      const ok = await waitFor(`!!document.querySelector('.perm:not(.done) [data-a=allow]')`, 30000);
      if (!ok) break;
      await js(`(() => { const p = document.querySelector('.perm:not(.done)'); p.scrollIntoView({ block: 'center' }); })()`);
      await sleep(300);
      const c = await js(`(() => { const p = document.querySelector('.perm:not(.done)'); return { title: p.querySelector('.ph').innerText, what: (p.querySelector('.perm-what') || {}).innerText || '', impact: (p.querySelector('.perm-impact') || {}).innerText || '', visible: p.innerText, folded: [...p.querySelectorAll('details.perm-more')].map((d) => ({ open: d.open, label: d.querySelector('summary').innerText, body: d.innerText })), high: p.classList.contains('risk-high') }; })()`);
      cards.push(c);
      await shot(`s1301-0${n + 1}-perm`);
      // 展开"查看具体内容"再截一张（第 2 张卡片：命令）
      console.log('[e2e] 卡片', n + 1, c.title.replace(/\s+/g, ' '), '|', c.what.slice(0, 80));
      if (/执行命令/.test(c.title)) { await js(`(() => { const d = document.querySelector('.perm:not(.done) details.perm-more'); if (d) d.open = true; })()`); await sleep(200); await shot('s1301-02b-perm-open'); }
      await js(`document.querySelector('.perm:not(.done) [data-a=allow]').click()`);
      await sleep(600);
    }
    check('三次操作都弹出授权卡片', cards.length === 3, cards.map((c) => c.title).join(' | '));
    const noJson = (t) => !/[{}"]/.test(t.replace(/“[^”]*”/g, ''));
    const [w, b, s] = cards;
    check('写文件：标题和说明是大白话（哪个文件、几行、可以撤销），代码默认折叠', w && /AI 请求：新建或覆盖文件 led\.c/.test(w.title) && /Src\/led\.c（6 行）/.test(w.what) && /撤销/.test(w.impact) && w.folded.length === 1 && !w.folded[0].open && /查看要写入的内容/.test(w.folded[0].label) && !/HAL_GPIO_WritePin/.test(w.visible), JSON.stringify(w && { t: w.title, what: w.what }));
    check('带删除的命令：标题写"删除文件夹"并标"请留意"，还说明另外会编译；英文说明和原命令都在折叠区', b && /执行命令：删除文件夹/.test(b.title) && /请留意/.test(b.title) && b.high && /build/.test(b.what) && /另外还会：编译程序/.test(b.what) && !/rm -rf/.test(b.visible) && !/Clean build/.test(b.visible) && b.folded.some((f) => /查看要执行的命令/.test(f.label)), JSON.stringify(b && { t: b.title, what: b.what }));
    check('串口发送：说明发什么、设备会动作、注意安全', s && /通过串口给设备发数据/.test(s.title) && /“LED ON”/.test(s.what) && /电机|继电器/.test(s.impact), JSON.stringify(s && { t: s.title, what: s.what }));
    check('三张卡片看得见的部分都没有参数 JSON', cards.every((c) => noJson(c.title + c.what + c.impact)), cards.map((c) => c.what).join(' | '));
    // 等这一轮跑完再检查和清理（还在跑时删掉临时目录，后台写任务记录会报错、进程退不出）
    const cid = await js(`Z.Chat.chat && Z.Chat.chat.id`);
    await waitFor(`!Z.Chat.live[${JSON.stringify(cid)}] || !Z.Chat.live[${JSON.stringify(cid)}].running`, 60000);
    await sleep(800);
    check('允许后的卡片收成一行（只留标题和结果）', await js(`[...document.querySelectorAll('.perm.done')].every((p) => !p.querySelector('.perm-what'))`));
  } catch (e) {
    check('运行异常', false, e.stack || e.message);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`[e2e] 1.30.1：${results.length - failed.length}/${results.length} 通过`);
  fs.rmSync(ud, { recursive: true, force: true });
  app.exit(failed.length ? 1 : 0);
});
