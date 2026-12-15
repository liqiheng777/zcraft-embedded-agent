process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.22.0）：需求工程（分析 → 确认卡片 → 编号清单存进项目、冲突、个人资料只问一次、无人值守按推荐值）、
// 资源检查 + 代码生成写入工程、架构设计（独立会话 + 反向审查 + 修订 + 版本）、硬件研究（独立会话提取 + 复核 + 程序核对原文）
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
  const send = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
  const idle = async (id, ms = 60000) => { await sleep(800); for (let i = 0; i < ms / 200; i++) { if (await js(`!Z.Chat.live[${JSON.stringify(id)}] || !Z.Chat.live[${JSON.stringify(id)}].running`)) return; const a = await js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=allow]'); if (b) { b.click(); return true; } return false; })()`); if (a) await sleep(300); await sleep(200); } };
  const lastMsg = async (id) => JSON.stringify((await js(`Z.call('chats:get', ${JSON.stringify(id)})`)).messages.slice(-1));
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1200);
    const dir = path.join(ud, 'proj1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ssd1306.txt'), '## 第 1 页\nSSD1306 128x64 Dot Matrix OLED driver\n## 第 2 页\nThe slave address is 0111100 (0x3C) when SA0 is LOW.\nVDD operating voltage 1.65V to 3.3V.\n');
    const p = await js(`Z.call('projects:save', { name: 'P122', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '测试' })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`); await sleep(600);
    await js(`Z.Chat.setMode('develop')`); await sleep(200);

    // ---------- 1. 需求工程 ----------
    await send('需求工程测试：我想做一个能远程监控鱼缸的设备');
    const ca = await js(`Z.Chat.chat.id`);
    const card = await waitFor(`!!document.querySelector('.rq-card:not(.done)')`, 20000);
    check('需求确认卡片：一张卡片集中确认', card);
    check('卡片里有"关于你"（第一次问经验和预算）和待确认问题，推荐值已选好并标"推荐"', await js(`(() => { const c = document.querySelector('.rq-card'); return /关于你/.test(c.innerText) && c.querySelectorAll('.rq-item').length === 5 && c.querySelectorAll('.chip-btn.on.rec').length === 3 && /推荐/.test(c.innerText); })()`));
    check('卡片里能展开看 AI 整理的明确需求和隐含需求（带验收标准）', await js(`(() => { const d = document.querySelector('.rq-more'); return /你说的/.test(d.innerHTML) && /隐含/.test(d.innerHTML) && /验收：/.test(d.innerHTML); })()`));
    await js(`document.querySelector('.rq-card [data-ok]').click()`); await sleep(300);
    check('"关于你"没选时提示，不提交', await js(`!!document.querySelector('.rq-card:not(.done) [data-ok]')`));
    await js(`(() => { const its = document.querySelectorAll('.rq-card .rq-item'); its[0].querySelectorAll('[data-o]')[0].click(); its[1].querySelectorAll('[data-o]')[0].click();
      const bat = [...its].find((x) => /电池/.test(x.innerText)); bat.querySelector('[data-o]').click();
      const rep = [...its].find((x) => /上报/.test(x.innerText)); rep.querySelector('[data-o]').click();
      document.querySelector('.rq-card [data-ok]').click(); })()`);
    await sleep(150);
    check('卡片确认后变成一行摘要', await js(`[...document.querySelectorAll('.perm.ask.done')].some((x) => /已确认/.test(x.innerText))`) || !(await js(`!!document.querySelector('.rq-card:not(.done)')`)));
    await idle(ca);
    const rr = (logLines().reverse().find((l) => l.reqResult) || {}).reqResult || '';
    check('确认后生成编号清单（R1…），来源区分用户说的 / 用户确认 / 隐含', /"id":\s*"R1"/.test(rr) && /user_said/.test(rr) && /user_confirmed/.test(rr) && /implicit/.test(rr), rr.slice(0, 200));
    check('用户改成"电池 + 每秒上报 + WiFi"后检测到冲突并给出取舍', /battery_fast_wifi/.test(rr));
    check('需求存进项目的开发要求（独立验收按它核对）', /"saved_to_project":\s*\d/.test(rr));
    const prof = (await js(`Z.call('settings:get')`)).profile || {};
    check('经验和预算记进个人资料，以后不再问', /刚入门/.test(prof.experience || '') && /100 元以内/.test(prof.budget || ''), JSON.stringify(prof));

    await js(`Z.call('chats:autopilot', ${JSON.stringify(ca)}, true)`); await sleep(200);
    const n0 = logLines().length;
    await send('需求工程测试：再来一次');
    await idle(ca);
    const rr2 = (logLines().slice(n0).reverse().find((l) => l.reqResult) || {}).reqResult || '';
    check('无人值守：不弹卡片，按推荐值确认并明确标注', /auto_confirmed/.test(rr2) && !(await js(`!!document.querySelector('.rq-card:not(.done) [data-ok]')`)), rr2.slice(0, 160));
    check('无人值守自动确认的需求不写成"用户确认"存进项目', !/"saved_to_project"/.test(rr2));
    await js(`Z.call('chats:autopilot', ${JSON.stringify(ca)}, false)`);

    // ---------- 1b. 多轮需求（不确定 → AI 解释后再问）、多选题 ----------
    const nm = logLines().length;
    await send('多轮需求测试：监控鱼缸');
    await waitFor(`!!document.querySelector('.rq-card:not(.done) [data-ok]')`, 20000);
    check('选择题：多选题标"可多选"，推荐的两项都选中；每题都有"不确定，想多了解"', await js(`(() => { const it = [...document.querySelectorAll('.rq-card:not(.done) .rq-item')]; const ms = it.find((x) => x.classList.contains('multi')); return !!ms && /可多选/.test(ms.innerText) && ms.querySelectorAll('[data-o].on').length === 2 && it.every((x) => !!x.querySelector('[data-unsure]')); })()`));
    await js(`(() => { const it = [...document.querySelectorAll('.rq-card:not(.done) .rq-item')]; it[0].querySelector('[data-unsure]').click(); const ms = it.find((x) => x.classList.contains('multi')); ms.querySelector('[data-o="pH"]').click(); document.querySelector('.rq-card:not(.done) [data-ok]').click(); })()`);
    const r2card = await waitFor(`(() => { const c = document.querySelector('.rq-card:not(.done)'); return !!c && /第 2 轮/.test(c.innerText); })()`, 20000);
    check('标了不确定的问题，AI 解释选项后第二轮再问（只问没定的）', r2card && await js(`(() => { const c = document.querySelector('.rq-card:not(.done)'); return c.querySelectorAll('.rq-item').length === 1 && /流量卡/.test(c.querySelector('.rq-explain').innerText); })()`));
    await js(`(() => { const c = document.querySelector('.rq-card:not(.done)'); c.querySelector('[data-o^="4G"]').click(); c.querySelector('[data-ok]').click(); })()`);
    await idle(ca);
    const mr = (logLines().slice(nm).reverse().find((l) => l.multiResult) || {}).multiResult || '';
    check('第二轮确认后合并：保留第一轮的多选结果（含 pH），加上 4G，清单完整', /pH/.test(mr) && /4G/.test(mr) && !/"partial":\s*true/.test(mr) && /"round":\s*2/.test(mr), mr.slice(0, 300));

    // ---------- 1c. 物料预算 ----------
    const nb = logLines().length;
    await send('预算测试：要买什么、多少钱');
    await idle(ca);
    const br = (logLines().slice(nb).reverse().find((l) => l.bomResult) || {}).bomResult || '';
    check('物料预算：每样器件有淘宝、拼多多搜索链接和参考价，总价和预算比较', /s\.taobao\.com\/search\?q=/.test(br) && /yangkeduo\.com/.test(br) && /"total":\s*"\d+~\d+ 元/.test(br) && /"verdict":\s*"ok"/.test(br), br.slice(0, 200));
    check('物料清单存成 CSV（Excel 可打开）', fs.existsSync(path.join(dir, '物料清单与预算.csv')) && /淘宝搜索/.test(fs.readFileSync(path.join(dir, '物料清单与预算.csv'), 'utf8')));

    // ---------- 2. 资源检查 + 代码生成 ----------
    await send('代码生成测试：串口 1 和 PC13 的 LED');
    await idle(ca, 90000);
    check('资源计划检查通过并保存（.zcraft/resource-plan.json）', fs.existsSync(path.join(dir, '.zcraft', 'resource-plan.json')));
    check('代码生成器写入 zc_gen：串口、GPIO、CRC、环形缓冲区、zc_board', ['zc_usart1.c', 'zc_gpio.c', 'zc_crc.c', 'zc_ringbuf.c', 'zc_board.c'].every((f) => fs.existsSync(path.join(dir, 'zc_gen', f))));
    check('AI 收到完成回复', /代码已生成/.test(await lastMsg(ca)));

    // ---------- 3. 架构设计 ----------
    const n1 = logLines().length;
    await send('架构测试：串口收命令控制 LED');
    await idle(ca, 90000);
    const iso = logLines().slice(n1).filter((l) => l.isolated);
    check('架构设计在独立会话里做：没有工具、看不到开发对话', iso.length >= 3 && iso.every((l) => l.tools === 0 && !l.sawDev), JSON.stringify(iso));
    check('反向审查发现阻塞问题后修订一次，再审一次', iso.filter((l) => l.isolated === 'arch').length === 2 && iso.filter((l) => l.isolated === 'arch_review').length === 2);
    const ar = (logLines().slice(n1).reverse().find((l) => l.archResult) || {}).archResult || '';
    check('方案带版本号存进项目，结果里是修订后的方案', /"version":\s*1/.test(ar) && /中断\+环形缓冲/.test(ar) && fs.existsSync(path.join(dir, '.zcraft', 'arch', 'plan-v1.json')), ar.slice(0, 200));

    // ---------- 4. 硬件研究 ----------
    const n2 = logLines().length;
    await send('手册测试：查 SSD1306 的地址和电压');
    await idle(ca, 90000);
    const hr = (logLines().slice(n2).reverse().find((l) => l.hwResult) || {}).hwResult || '';
    const iso2 = logLines().slice(n2).filter((l) => l.isolated);
    check('硬件研究：提取和复核是两个独立会话', iso2.some((l) => l.isolated === 'hw_extract') && iso2.some((l) => l.isolated === 'hw_review'));
    check('程序核对原文：编造的摘录被发现；地址核对通过；电压有分歧且阻塞', /找不到/.test(hr) && /"blocking":\s*true/.test(hr) && /disputed/.test(hr) && /"status":\s*"known"/.test(hr), hr.slice(0, 200));
    check('规格存进项目（.zcraft/hw-specs）', fs.existsSync(path.join(dir, '.zcraft', 'hw-specs', 'SSD1306.json')));
    // ---------- 5. 插件页：开发工具可以自己安装 / 卸载 / 指定位置 ----------
    await js(`Z.App.go('plugins')`);
    await waitFor(`document.querySelectorAll('.plug-card').length > 3`, 20000);
    check('插件页：没装的工具有"安装"或"去官网安装"，以及"已安装，指定位置"；已装的能打开所在文件夹', await js(`(() => { const cs = [...document.querySelectorAll('.plug-sec')][0].querySelectorAll('.plug-card'); const st = (c) => (c.querySelector('.pc-st') || {}).innerText || ''; const not = [...cs].filter((c) => /未安装/.test(st(c))); const on = [...cs].filter((c) => /已安装/.test(st(c)) && !/自带/.test(c.innerText)); return not.length > 0 && not.every((c) => !!c.querySelector('[data-setpath]') && !!(c.querySelector('[data-in]') || c.querySelector('[data-home]'))) && on.every((c) => !!c.querySelector('[data-reveal]')); })()`));
    const fake = path.join(ud, 'cppcheck-fake.sh');
    fs.writeFileSync(fake, '#!/bin/sh\necho "Cppcheck 2.14.1"\n'); fs.chmodSync(fake, 0o755);
    await js(`Z.call('deps:setPath', 'cppcheck', ${JSON.stringify(fake)})`); await js(`Z.Plugins.render()`); await sleep(1500);
    check('指定位置后显示"已安装 · 你指定的位置"，可以取消指定', await js(`(() => { const c = [...document.querySelectorAll('.plug-card')].find((x) => /Cppcheck/.test(x.innerText)); return /已安装/.test(c.querySelector('.pc-st').innerText) && /你指定的位置/.test(c.innerText) && !!c.querySelector('[data-unpath]'); })()`));
    await js(`[...document.querySelectorAll('.plug-card')].find((x) => /Cppcheck/.test(x.innerText)).querySelector('[data-unpath]').click()`); await sleep(1500);
    check('取消指定后回到未安装', await js(`/未安装/.test([...document.querySelectorAll('.plug-card')].find((x) => /Cppcheck/.test(x.innerText)).querySelector('.pc-st').innerText)`));
  } catch (e) {
    check('脚本异常', false, e.stack);
  }
  const fail = results.filter((r) => !r.ok);
  console.log(`[e2e] 1.22.0：${results.length - fail.length}/${results.length} 通过`);
  fs.writeFileSync(path.join(__dirname, 'e2e-1220-result.json'), JSON.stringify(results, null, 1));
  app.exit(fail.length ? 1 : 0);
});
