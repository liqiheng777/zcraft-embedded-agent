process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（V2.1 批次 D）：工程模板中心、报告 PDF 导出、计算器收藏 / 最近 / 记入项目、后台新增统计；关键页面浅色 / 深色截图（Linux）
// 依赖：
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots-batchd';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 880);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  win.webContents.on('console-message', (e, l, m) => { if (l >= 3) console.log('[console]', m); });
  const shot = async (name, w = win) => { await w.webContents.insertCSS('.upd-banner{display:none!important}'); await sleep(400); fs.writeFileSync(path.join(OUT, name + '.png'), (await w.webContents.capturePage()).toPNG()); };
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr)) return true; await sleep(200); } return false; };
  const closeModals = () => js(`document.querySelectorAll('[data-c]').forEach((c) => c.click())`).then(() => sleep(300));
  const theme = async (t) => { await js(`Z.App.saveSettings({ theme: '${t}' }).then(() => Z.App.applyTheme())`); await sleep(300); };
  try {
    await waitFor(`!!Z.Chat.el`);

    // ---------- 工程模板 ----------
    await js(`Z.Templates.open()`);
    await waitFor(`!!document.querySelector('.tpl-it') && !!document.querySelector('.tpl-code pre')`);
    const items = await js(`[...document.querySelectorAll('.tpl-it')].map((x) => x.innerText.replace(/\\s+/g, ' '))`);
    check('模板中心：列出 4 个内置模板，全部标"候选 · 未经 Keil 编译验证"', items.length >= 4 && items.every((t) => /候选/.test(t)), items.length + ' 个');
    await js(`[...document.querySelectorAll('.tpl-it')].find((x) => /串口/.test(x.innerText)).click()`);
    await waitFor(`/USART1/.test(document.querySelector('.tpl-code pre').textContent)`);
    const meta = await js(`document.querySelector('.tpl-meta').innerText`);
    check('模板详情：来源 / 许可、工具链、芯片包组件、本机环境（Linux 上没有 Keil）都显示', /许可/.test(meta) && /Keil MDK/.test(meta) && /StdPeriph/.test(meta) && /未找到/.test(meta));
    await shot('01-工程模板-Linux');
    const target = path.join(ud, 'tplout');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'keep.txt'), '用户已有文件');
    await js(`(() => { document.querySelector('[data-tv] [data-dir]').value = ${JSON.stringify(target)}; document.querySelector('[data-tv] [data-name]').value = 'uart-demo'; document.querySelector('[data-create]').click(); })()`);
    const made = path.join(target, 'uart-demo');
    await waitFor(`!document.querySelector('.tpl-wrap')`, 8000);
    check('模板创建：选的文件夹非空时自动建子文件夹，原文件不动', fs.existsSync(path.join(made, 'uart-demo.uvprojx')) && fs.readFileSync(path.join(target, 'keep.txt'), 'utf8') === '用户已有文件');
    const projs = await js(`Z.call('projects:list')`);
    const pj = projs.find((p) => p.path === made);
    check('模板创建：同时建立 ZCraft 项目并带上模板接线（PA9/PA10）', !!pj && (pj.wiring || []).length === 2 && pj.mcu === 'STM32F103C8T6', pj ? pj.mcu : '');

    // ---------- 报告 PDF ----------
    await js(`Z.App.go('tests')`); await sleep(500);
    await js(`(async () => { Z.Tests.projectId = ${JSON.stringify(pj && pj.id)}; Z.Tests.tab = 'reports'; await Z.Tests.render(); })()`).catch(() => {});
    await sleep(800);
    const pdf = await js(`(async () => { const md = await Z.call('reports:generate', ${JSON.stringify(pj && pj.id)}, 'dev'); return Z.call('reports:pdf', ${JSON.stringify(pj && pj.id)}, 'dev', Z.md(md), { toProject: true, name: '开发报告' }); })()`);
    const pdfFile = path.join(made, 'docs', '开发报告.pdf');
    const head = fs.existsSync(pdfFile) ? fs.readFileSync(pdfFile).slice(0, 5).toString() : '';
    check('报告导出 PDF：生成真实 PDF 文件（%PDF 头），保存到项目 docs/', head === '%PDF-' && pdf.bytes > 5000, pdf.bytes + ' 字节');
    fs.copyFileSync(pdfFile, path.join(OUT, '02-开发报告-Linux.pdf'));
    const pdfBtn = await js(`!!document.querySelector('[data-pdf]')`);
    check('报告中心有"导出 PDF"按钮', pdfBtn);
    await shot('03-报告中心-Linux');

    // ---------- 计算器：收藏 / 最近 / 记入项目 ----------
    await js(`Z.Chat.selectProject(${JSON.stringify(pj && pj.id)}, true)`); await sleep(300);
    await js(`Z.App.go('tools')`); await sleep(400);
    await js(`[...document.querySelectorAll('[data-tabs] button')].find((b) => /校验/.test(b.textContent)).click()`); await sleep(300);
    await js(`document.querySelector('[data-fav]').click()`); await sleep(500);
    const first = await js(`document.querySelector('[data-tabs] button').textContent`);
    check('计算器：收藏后排到最前并带 ★', /★.*校验/.test(first), first);
    const recent = await js(`Z.App.settings.toolRecent || []`);
    check('计算器：记录最近使用', recent[0] === 'crc', recent.join(','));
    await js(`document.querySelector('[data-toproj]').click()`); await sleep(800);
    const ctx = (await js(`Z.call('context:get', ${JSON.stringify(pj && pj.id)})`)).ctx;
    check('计算器：结果记入项目决策（所有对话可见，来源为用户）', ctx.decisions.some((d) => /校验计算参数/.test(d.title) && d.source === 'user'));
    await js(`Z.Palette ? Z.Palette.open() : document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))`); await sleep(400);
    await js(`(() => { const q = document.querySelector('.pal [data-q]'); if (q) { q.value = '校验'; q.dispatchEvent(new Event('input')); } })()`); await sleep(300);
    const pal = await js(`document.querySelector('.pal-list') ? document.querySelector('.pal-list').innerText : ''`);
    check('全局搜索：能搜到计算器并标出"收藏的计算器"', /收藏的计算器/.test(pal) && /校验计算/.test(pal), pal.replace(/\s+/g, ' ').slice(0, 80));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`); await closeModals();
    await shot('04-计算器收藏-Linux');

    // ---------- 关键页面浅色 / 深色截图 ----------
    const pages = [['chat', '对话'], ['diag', '诊断'], ['tests', '测试与报告'], ['serial', '串口'], ['docs', '文档'], ['tools', '计算器']];
    for (const t of ['light', 'dark']) {
      await theme(t);
      for (const [id, n] of pages) { await js(`Z.App.go('${id}')`); await sleep(500); await shot(`10-${t === 'light' ? '浅色' : '深色'}-${n}-Linux`); }
      await js(`Z.Templates.open()`); await waitFor(`!!document.querySelector('.tpl-code pre')`); await shot(`10-${t === 'light' ? '浅色' : '深色'}-工程模板-Linux`); await closeModals();
      await js(`Z.EnvCenter.open({})`); await waitFor(`!!document.querySelector('.env-item')`); await shot(`10-${t === 'light' ? '浅色' : '深色'}-开发环境中心-Linux`); await closeModals();
    }
    await theme('light');
    const errs = await js(`[...document.querySelectorAll('.msg-error')].map((e) => e.innerText)`);
    check('页面上没有错误提示框', !errs.length, errs.join('|'));


  } catch (e) {
    check('脚本执行', false, e.stack || e.message);
  }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  app.exit(fail ? 1 : 0);
});
