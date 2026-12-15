process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 文档阅读器端到端：中文 PDF（CID 字体，需要 CMap）、目录、搜索、选中文字问 AI、添加到项目、扫描件提示
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots7';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const FIX = path.join(__dirname, 'fixtures');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1440, 900);
  const js = (code) => win.webContents.executeJavaScript(code);
  win.webContents.on('console-message', (e, level, msg) => { if (level >= 2) console.log('[e2e] CONSOLE', msg.slice(0, 300)); });
  const shot = async (name) => { await sleep(300); const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG()); };
  const waitFor = async (code, max = 40) => { for (let i = 0; i < max; i++) { if (await js(code)) return true; await sleep(300); } return false; };
  try {
    await sleep(600);
    await sleep(2200);
    const dir = path.join(ud, 'projP');
    fs.mkdirSync(dir);
    const p = await js(`Z.call('projects:save', { name: '温湿度采集', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '读取 ZC-SENSOR' })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`);
    await js(`Z.App.go('docs')`);
    await sleep(800);
    check('pdf.js 模块加载成功', await waitFor(`!!window.pdfjsLib`, 20));
    await js(`Z.Docs.open(${JSON.stringify(path.join(FIX, 'sample-datasheet.pdf'))})`);
    await waitFor(`!!document.querySelector('.rd-page canvas')`, 40);
    const info = await js(`Z.Docs.info`);
    check('读取页数、标题和版本号', info.pages === 4 && /ZC-SENSOR/.test(info.title) && /Rev 1\.2/i.test(info.version), JSON.stringify(info));
    check('中文文字层可提取（CMap 加载正常）', /上拉电阻/.test(await js(`Z.Docs.text(2)`)));
    await waitFor(`document.querySelectorAll('.toc-it').length === 4`, 20);
    check('目录书签：4 章，带页码', (await js(`[...document.querySelectorAll('.toc-it')].map(x => x.textContent.trim())`)).join('|').includes('3 通信时序3'));
    await js(`[...document.querySelectorAll('.toc-it')][2].click()`);
    await sleep(600);
    check('点目录跳到对应页', (await js(`Z.Docs.page`)) === 3);
    await shot('01-reader');
    await js(`document.querySelector('[data-st=find]').click()`);
    await js(`(() => { const i = document.querySelector('[data-q]'); i.value = '上拉'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); })()`);
    await waitFor(`document.querySelectorAll('.hit').length > 0`, 20);
    check('全文搜索命中第 2 页', /第 2 页/.test(await js(`document.querySelector('.hit').textContent`)));
    await js(`document.querySelector('.hit').click()`);
    await sleep(800);
    await waitFor(`!!document.querySelector('.rd-page[data-n="2"] .textLayer span')`, 20);
    // 选中第 2 页的一段文字
    await js(`(() => { const sp = [...document.querySelectorAll('.rd-page[data-n="2"] .textLayer span')].find(s => /上拉/.test(s.textContent)); const r = document.createRange(); r.selectNodeContents(sp); const s = getSelection(); s.removeAllRanges(); s.addRange(r); sp.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`);
    await sleep(400);
    check('选中文字后出现"问 AI"', await js(`!document.querySelector('[data-pop]').classList.contains('hidden')`));
    await shot('02-select');
    await js(`document.querySelector('[data-ask]').click()`);
    await sleep(1200);
    const ta = await js(`Z.$('[data-input]', Z.Chat.el).value`);
    check('问 AI：输入框带上原文、文档名、版本和页码', /ZC-SENSOR/.test(ta) && /Rev 1\.2/i.test(ta) && /第 2 页/.test(ta) && /上拉电阻/.test(ta), ta.slice(0, 120));
    await shot('03-ask-ai');
    await js(`Z.App.go('docs')`);
    await sleep(500);
    await js(`document.querySelector('[data-addp]').click()`);
    await sleep(800);
    const arts = await js(`Z.call('docs:project', ${JSON.stringify(p.id)})`);
    check('添加到项目参考文档（含版本和页数）', arts.length === 1 && arts[0].version && arts[0].pages === 4);
    for (let i = 0; i < 20 && !(await js(`Z.call('docs:indexed', ${JSON.stringify(p.id)}).then(l => l.length)`)); i++) await sleep(300);
    const idx = await js(`Z.call('docs:indexed', ${JSON.stringify(p.id)})`);
    check('添加到项目时提取 4 页文字并建立索引（AI 可检索）', idx.length === 1 && idx[0].pages === 4, JSON.stringify(idx));
    const hits = require('../app/src/main/docindex').search(dir, '工作电压');
    check('AI 检索工具能在项目文档里找到"工作电压"并给出页码', hits.length > 0 && hits[0].page >= 1, JSON.stringify(hits[0] || {}).slice(0, 120));
    // 扫描件
    await js(`Z.Docs.open(${JSON.stringify(path.join(FIX, 'scanned.pdf'))})`);
    await waitFor(`Z.Docs.info && /scanned/.test(Z.Docs.info.path)`, 20);
    await waitFor(`/扫描件/.test(document.querySelector('[data-warn]').textContent)`, 20);
    check('扫描件明确提示无法搜索和让 AI 读取', await js(`/扫描件/.test(document.querySelector('[data-warn]').textContent) && Z.Docs.info.scanned`));
    await shot('04-scanned');
    await js(`document.querySelector('[data-back]').click()`);
    await sleep(800);
    check('文档首页列出项目参考文档和最近打开', await js(`document.querySelectorAll('.doc-it').length >= 3`));
    await shot('05-docs-home');
  } catch (e) {
    console.log('[e2e] ERROR', e.stack || e);
    results.push({ name: '脚本异常', ok: false, detail: String(e) });
  }
  fs.writeFileSync('/tmp/e2e-docs-results.json', JSON.stringify(results, null, 2));
  console.log(`[e2e] 合计 ${results.filter((r) => r.ok).length}/${results.length} 通过`);
  app.exit(0);
});
