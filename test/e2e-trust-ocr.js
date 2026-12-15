process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 1.20.0 起工作目录内改文件默认不询问；这个测试检查严格模式下的"信任项目"流程，所以打开 strictPermissions   // 1.10.0：服务器地址不再放在 settings.json
// 端到端：项目信任（工程内文件修改自动允许，命令行仍询问）与扫描版 PDF 识图
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execSync } = require('child_process');
const OUT = '/tmp/shots-trust';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true, strictPermissions: true }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 880);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 160)); });
  win.webContents.on('console-message', (e, l, m) => { if (l >= 3) console.log('[console]', m); });
  const shot = async (name) => { await win.webContents.insertCSS('.upd-banner{display:none!important}'); await sleep(400); fs.writeFileSync(path.join(OUT, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr)) return true; await sleep(200); } return false; };
  const idle = () => waitFor(`!(Z.Chat.chat && Z.Chat.live[Z.Chat.chat.id])`, 40000);
  const send = (t) => js(`(() => { const x = document.querySelector('[data-input]'); x.value = ${JSON.stringify(t)}; document.querySelector('[data-send]').click(); })()`);
  try {
    await waitFor(`!!Z.Chat.el`);
    const dir = path.join(ud, 'proj1');
    fs.mkdirSync(dir);
    const pr = await js(`Z.call('projects:save', { name: '信任测试', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6' })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(pr.id)}, true)`);
    await sleep(800);

    // ---------- 项目信任 ----------
    await send('帮我写文件');
    const asked = await waitFor(`!!document.querySelector('.perm:not(.done) [data-trustp]')`, 30000);
    check('修改文件的授权卡片上有"信任这个项目"', asked);
    await shot('01-授权卡片');
    await js(`document.querySelector('.perm:not(.done) [data-trustp]').click()`);
    await waitFor(`!!document.querySelector('.modal [data-ok]')`);
    const ctext = await js(`document.querySelector('.modal').textContent`);
    check('确认框说明：检查点可撤销，命令行 / 烧录 / 串口仍会询问', /检查点/.test(ctext) && /烧录/.test(ctext) && /串口/.test(ctext));
    await js(`document.querySelector('.modal [data-ok]').click()`);
    await idle();
    check('信任后本次修改继续执行，文件已写入', fs.existsSync(path.join(dir, 'hello.c')));
    check('顶部显示"已信任"', await js(`!!document.querySelector('[data-trust]')`));
    await shot('02-已信任');
    {
      const { insideTrustedProject } = require('../app/src/main/engine');
      const P = { id: pr.id, path: dir };
      const cases = [
        [{ file_path: path.join(dir, 'User', 'main.c') }, true, '工程内文件'],
        [{ file_path: 'Hardware/oled.c' }, true, '工程内相对路径'],
        [{ file_path: path.join(dir, '..', 'other', 'x.c') }, false, '工程外（../）'],
        [{ file_path: path.join(dir + '-evil', 'x.c') }, false, '名字相近的其他文件夹'],
        [{ file_path: path.join(dir, '.zcraft', 'context.json') }, false, 'ZCraft 自己的 .zcraft 目录'],
        [{ file_path: '/etc/passwd' }, false, '系统文件'],
        [{}, false, '没有路径'],
      ];
      const bad = cases.filter(([inp, want]) => insideTrustedProject(P, inp, dir) !== want).map((c) => c[2]);
      check('信任范围只限工程文件夹内（排除 ../、相近文件夹名、.zcraft、系统文件）', !bad.length, bad.join('、'));
    }

    fs.rmSync(path.join(dir, 'hello.c'));
    await js(`Z.Chat.newChat()`); await sleep(600);
    await send('再帮我写文件');
    let sawPerm = false;
    for (let i = 0; i < 60; i++) { await sleep(300); if (await js(`!!document.querySelector('.perm:not(.done)')`)) { sawPerm = true; break; } if (!(await js(`!!(Z.Chat.chat && Z.Chat.live[Z.Chat.chat.id])`)) && i > 3) break; }
    await idle();
    check('已信任项目：工程内写文件不再询问，直接完成', !sawPerm && fs.existsSync(path.join(dir, 'hello.c')));

    await js(`Z.Chat.newChat()`); await sleep(600);
    await send('请用命令行改文件');
    const shellAsk = await waitFor(`!!document.querySelector('.perm:not(.done)')`, 30000);
    const shellLabel = shellAsk ? await js(`document.querySelector('.perm:not(.done) .ph').textContent`) : '';
    check('已信任项目：执行命令仍然询问，且不显示"信任"按钮', shellAsk && /命令/.test(shellLabel) && !(await js(`!!document.querySelector('.perm:not(.done) [data-trustp]')`)), shellLabel.slice(0, 40));
    await js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=deny]'); b && b.click(); })()`);
    await idle();

    await js(`document.querySelector('[data-trust]').click()`);
    await waitFor(`!!document.querySelector('.modal [data-ok]')`);
    await js(`document.querySelector('.modal [data-ok]').click()`);
    await sleep(800);
    const untrusted = !(await js(`Z.call('projects:list')`)).find((x) => x.id === pr.id).trusted;
    check('点"已信任"可以取消信任', untrusted && !(await js(`!!document.querySelector('[data-trust]')`)));

    // ---------- 扫描版 PDF 识图 ----------
    fs.writeFileSync('/tmp/mock-llm.log', '');
    await js(`Z.App.go('docs')`); await sleep(600);
    await js(`Z.Docs.open(${JSON.stringify(path.join(__dirname, 'fixtures', 'scanned.pdf'))})`);
    await waitFor(`/识图/.test((document.querySelector('[data-warn]')||{}).textContent||'')`, 8000);
    check('扫描件提示里说明可以用识图转成文字', await js(`/添加到项目.*识图/.test(document.querySelector('[data-warn]').textContent)`));
    const total = await js(`Z.Docs.doc.numPages`);
    await js(`document.querySelector('[data-addp]').click()`);
    const offer = await waitFor(`/识别扫描页/.test((document.querySelector('.modal')||{}).textContent||'')`, 15000);
    check(`添加到项目后提示识别 ${total} 页扫描页`, offer && (await js(`/全部 ${total} 页/.test(document.querySelector('.modal').textContent)`)));
    await shot('03-识图提示');
    await js(`document.querySelector('.modal [data-ok]').click()`);
    await waitFor(`!!document.querySelector('.ocr-bar')`, 5000);
    await shot('04-识图进度');
    await waitFor(`!document.querySelector('.ocr-bar')`, 60000);
    await sleep(500);
    const idx = (await js(`Z.call('docs:indexed', ${JSON.stringify(pr.id)})`))[0] || {};
    check('全部扫描页识别完成并写入索引', idx.ocr_pages === total && idx.empty_pages === 0, JSON.stringify(idx).slice(0, 160));
    const log = fs.readFileSync('/tmp/mock-llm.log', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.vision);
    check('每页都以 JPEG 图片发给配置的模型识图（用途 ocr）', log.length === total && log.every((x) => x.ocr && x.img), `${log.length} 次`);
    check('识图使用设置里配置的模型', log.every((x) => x.model === 'deepseek-flash'), [...new Set(log.map((x) => x.model))].join(','));
    const di = require('../app/src/main/docindex');
    const hits = di.search(dir, 'USART_BRR');
    const rd = hits[0] ? di.read(dir, hits[0].doc, hits[0].page) : null;
    check('AI 检索能找到识图得到的文字，读取时注明是识图转写', hits.length === total && rd && /识图转写/.test(rd.text));
    await js(`Z.Docs.doc = null; Z.Docs.render()`); await sleep(800);
    const badge = await js(`(document.querySelector('.doc-it .tag')||{}).textContent || ''`);
    check('文档列表标注"AI 可检索 · 含识图"', /含识图/.test(badge), badge);
    await shot('05-文档列表');
  } catch (e) {
    console.log('[e2e] ERROR', e.stack || e);
    results.push({ name: '异常', ok: false });
  }
  console.log(`[e2e] 合计 ${results.filter((r) => r.ok).length}/${results.length} 通过`);
  app.quit();
});
