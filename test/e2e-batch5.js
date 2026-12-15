process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 第 5 批端到端：测试中心（虚拟串口设备）、烧录后复检提示、报告中心
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const OUT = '/tmp/shots6';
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
  win.setSize(1440, 900);
  const js = (code) => win.webContents.executeJavaScript(code);
  win.webContents.on('console-message', (e, level, msg) => { if (level >= 2) console.log('[e2e] CONSOLE', msg.slice(0, 300)); });
  const shot = async (name) => { await sleep(300); const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG()); };
  const waitFor = async (code, max = 40) => { for (let i = 0; i < max; i++) { if (await js(code)) return true; await sleep(300); } return false; };
  const clickOk = () => js(`(() => { const b = [...document.querySelectorAll('.modal [data-ok]')].pop(); if (!b) return 'no-ok:' + document.querySelectorAll('.modal').length; b.click(); return 'ok'; })()`).then((r) => { if (r !== 'ok') console.log('[e2e] DBG clickOk', r); });
  let socat = null;
  try {
    // 虚拟设备：AT → OK；GET_TEMP → T=25.3
    socat = spawn('socat', ['-d', '-d', 'pty,raw,echo=0', 'pty,raw,echo=0']);
    const ptys = [];
    socat.stderr.on('data', (d) => { for (const m of String(d).matchAll(/PTY is (\S+)/g)) ptys.push(m[1]); });
    for (let i = 0; i < 20 && ptys.length < 2; i++) await sleep(200);
    const fd = fs.openSync(ptys[1], 'r+');
    const rs = new (require('tty').ReadStream)(fd);
    let buf = '';
    rs.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.search(/\r?\n/)) >= 0) {
        const cmd = buf.slice(0, i).trim();
        buf = buf.slice(i + 1).replace(/^\n/, '');
        if (cmd === 'AT') fs.writeSync(fd, 'OK\r\n');
        if (cmd === 'GET_TEMP') fs.writeSync(fd, 'T=25.3\r\n');
      }
    });

    await sleep(600);
    await sleep(2200);
    const dir = path.join(ud, 'projT');
    fs.mkdirSync(path.join(dir, 'User'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'User/main.c'), 'int main(void){}\n');
    const p = await js(`Z.call('projects:save', { name: '温度上报', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '每秒串口上报温度', wiring: [{ mcu_pin: 'PA9', device: 'USB-TTL', device_pin: 'RX' }] })`);
    await js(`Z.call('context:op', ${JSON.stringify(p.id)}, 'addRequirement', { title: '串口应答', content: '收到 AT 回复 OK', acceptance: '1 秒内回复 OK', status: 'confirmed' })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`);
    await js(`Z.App.go('tests')`);
    await sleep(900);
    check('测试页空状态有引导', await js(`!!Z.Tests.el.querySelector('[data-new2]')`));
    await shot('01-tests-empty');

    // 新建：串口用例（关联要求）
    await js(`Z.Tests.el.querySelector('[data-new2]').click()`);
    await waitFor(`!!document.querySelector('.modal [data-f=title]')`);
    console.log('[e2e] DBG', await js(`(() => { try { const m = [...document.querySelectorAll('.modal')].pop(); m.querySelector('[data-f=title]').value = 'AT 应答'; m.querySelector('[data-f=send]').value = 'AT'; m.querySelector('[data-f=expect]').value = 'OK'; m.querySelector('[data-req]').checked = true; return 'ok'; } catch (e) { return e.message + ' | ' + document.querySelectorAll('.modal').length + ' | ' + [...document.querySelectorAll('.modal')].pop().innerHTML.slice(0, 300); } })()`));
    await shot('02-case-editor');
    await clickOk();
    await sleep(700);
    // 数值范围
    await js(`Z.Tests.el.querySelector('[data-new]').click()`);
    await waitFor(`!!document.querySelector('.modal [data-f=title]')`);
    await js(`(() => { const m = document.querySelector('.modal'); m.querySelector('[data-kind] [data-v=range]').click(); m.querySelector('[data-f=title]').value = '温度读数'; m.querySelector('[data-f=send]').value = 'GET_TEMP'; m.querySelector('[data-r=match]').value = 'T='; m.querySelector('[data-r=min]').value = '10'; m.querySelector('[data-r=max]').value = '40'; m.querySelector('[data-r=unit]').value = '℃'; })()`);
    check('切换用例类型时只显示对应字段', await js(`document.querySelector('.modal [data-k=serial]').classList.contains('hidden') && !document.querySelector('.modal [data-k=range]').classList.contains('hidden')`));
    await clickOk();
    await sleep(700);
    // 人工确认
    await js(`Z.Tests.el.querySelector('[data-new]').click()`);
    await waitFor(`!!document.querySelector('.modal [data-f=title]')`);
    await js(`(() => { const m = document.querySelector('.modal'); m.querySelector('[data-kind] [data-v=manual]').click(); m.querySelector('[data-f=title]').value = 'LED 闪烁'; m.querySelector('[data-f=instructions]').value = '上电后 LED 每秒闪一次'; })()`);
    await clickOk();
    await sleep(700);
    check('三个用例都已保存', (await js(`Z.Tests.el.querySelectorAll('.tc-row').length`)) === 3);

    // 串口没打开 → 未执行
    await js(`Z.Tests.el.querySelector('[data-runall]').click()`);
    await waitFor(`!!document.querySelector('.modal [data-ok]')`);
    check('执行前确认要发送的串口指令', await js(`/AT/.test(document.querySelector('.modal').textContent) && /GET_TEMP/.test(document.querySelector('.modal').textContent)`));
    await clickOk();
    await sleep(1500);
    const notRun = await js(`[...Z.Tests.el.querySelectorAll('.tc-row')].map(r => r.querySelector('.tc-res').textContent.trim())`);
    check('串口没打开时记为"未执行"，不是"不通过"', notRun[0] === '未执行' && notRun[1] === '未执行', JSON.stringify(notRun));

    // 打开虚拟串口后执行
    await js(`Z.call('serial:open', { path: ${JSON.stringify(ptys[0])}, baud: 115200 })`);
    await js(`Z.Tests.render()`);
    await sleep(800);
    await js(`Z.Tests.el.querySelector('[data-runall]').click()`);
    await waitFor(`!!document.querySelector('.modal [data-ok]')`);
    await clickOk();
    await waitFor(`[...Z.Tests.el.querySelectorAll('.tc-row .tc-res')].some(x => /通过/.test(x.textContent)) && !Z.Tests.el.querySelector('.tc-res .spinner')`, 60);
    await sleep(800);
    const res = await js(`[...Z.Tests.el.querySelectorAll('.tc-row')].map(r => r.querySelector('.tc-res').textContent.trim())`);
    check('串口用例和数值范围用例在虚拟设备上通过', res[0] === '通过' && res[1] === '通过', JSON.stringify(res));
    check('人工确认用例出现"通过 / 不通过"按钮', await js(`!!Z.Tests.el.querySelector('[data-mp=pass]')`));
    await shot('03-tests-run');
    await js(`Z.Tests.el.querySelector('[data-mp=pass]').click()`);
    await sleep(800);
    const ctx = await js(`Z.call('context:get', ${JSON.stringify(p.id)}).then(r => r.ctx.tests)`);
    check('执行记录写入项目：真机环境、人工确认来源为用户', ctx.runs.filter((r) => r.result === 'pass' && r.environment === 'real_hardware').length === 3 && ctx.runs.some((r) => r.source === 'user' && /人工确认/.test(r.detail)), String(ctx.runs.length));

    // 修改验收条件 → 需重测
    await js(`Z.Tests.el.querySelector('.tc-row [data-edit]').click()`);
    await waitFor(`!!document.querySelector('.modal [data-f=expect]')`);
    await js(`document.querySelector('.modal [data-f=expect]').value = 'OK\\\\r'`);
    await clickOk();
    await sleep(800);
    check('修改期望后显示"需重测"并提示', await js(`/需重测/.test(Z.Tests.el.querySelector('.tc-row').textContent) && /验收条件改过/.test(Z.Tests.el.querySelector('.tests-body').textContent)`));

    // 模拟一次烧录记录 → 出现一键复检
    await js(`Z.call('context:op', ${JSON.stringify(p.id)}, 'removeItem', 'tests', 'none').catch(() => {})`);
    const { ProjectContextService } = require('../app/src/main/context');
    await new ProjectContextService().recordFlash(dir, { ok: true, result: '下载成功（测试用模拟记录）' });
    await js(`Z.Tests.render()`);
    await sleep(900);
    check('烧录后出现"一键复检"', await js(`!!Z.Tests.el.querySelector('[data-recheck]')`));
    await shot('04-recheck-banner');

    // 报告
    await js(`Z.Tests.el.querySelector('[data-tab=reports]').click()`);
    await waitFor(`!!Z.Tests.el.querySelector('.rep-md h1')`);
    await js(`Z.Tests.el.querySelector('[data-rt=delivery]').click()`);
    await sleep(800);
    const del = await js(`Z.Tests.el.querySelector('.rep-md').textContent`);
    check('交付清单：列出验收状态和未验证项', /验收状态/.test(del) && /未验证项/.test(del) && /串口应答/.test(del), del.slice(0, 80));
    await shot('05-report-delivery');
    await js(`Z.Tests.el.querySelector('[data-rt=test]').click()`);
    await sleep(800);
    await js(`Z.Tests.el.querySelector('[data-save]').click()`);
    await sleep(800);
    check('报告保存到项目 docs 文件夹', fs.existsSync(path.join(dir, 'docs', '测试报告.md')) && /✅ 通过/.test(fs.readFileSync(path.join(dir, 'docs', '测试报告.md'), 'utf8')));
    await shot('06-report-test');
    await js(`Z.App.saveSettings({ theme: 'dark' }).then(() => Z.App.applyTheme())`);
    await js(`Z.Tests.el.querySelector('[data-tab=cases]').click()`);
    await sleep(900);
    await shot('07-tests-dark');
    await js(`Z.call('serial:close')`);
  } catch (e) {
    console.log('[e2e] ERROR', e.stack || e);
    results.push({ name: '脚本异常', ok: false, detail: String(e) });
  }
  if (socat) socat.kill();
  fs.writeFileSync('/tmp/e2e-batch5-results.json', JSON.stringify(results, null, 2));
  console.log(`[e2e] 合计 ${results.filter((r) => r.ok).length}/${results.length} 通过`);
  app.exit(0);
});
