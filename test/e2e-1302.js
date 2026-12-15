process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.30.1）：按住 Ctrl 滚鼠标滚轮调字体大小（真实输入事件 sendInputEvent，不是 DOM 模拟）
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true }));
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
  const wc = win.webContents;
  const js = (code) => wc.executeJavaScript(code);
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, name + '.png'), (await wc.capturePage()).toPNG()); };
  const fsNow = () => js(`getComputedStyle(document.documentElement).getPropertyValue('--fs').trim()`);
  const wheel = async (dy, ctrl = true, times = 1) => { for (let i = 0; i < times; i++) { wc.sendInputEvent({ type: 'mouseWheel', x: 700, y: 400, deltaX: 0, deltaY: dy, canScroll: true, modifiers: ctrl ? ['control'] : [] }); await sleep(120); } await sleep(250); };
  const key = async (k) => { wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: ['control'] }); wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: ['control'] }); await sleep(300); };
  const saved = () => JSON.parse(fs.readFileSync(path.join(ud, 'settings.json'), 'utf8')).fontSize;
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1000);
    check('默认 15px', (await fsNow()) === '15px', await fsNow());
    // sendInputEvent 的 deltaY 和 DOM wheel 事件的 deltaY 符号相反：先探一下，按 DOM 收到的方向决定"向上滚"用哪个符号
    await js(`window.__dy = null; window.addEventListener('wheel', (e) => { if (window.__dy === null) window.__dy = e.deltaY; }, { capture: true, once: true }); 1`);
    wc.sendInputEvent({ type: 'mouseWheel', x: 700, y: 400, deltaX: 0, deltaY: 120, canScroll: true, modifiers: [] });
    await sleep(300);
    const probe = await js(`window.__dy`);
    const UP = probe < 0 ? 120 : -120;   // DOM 里 deltaY < 0 是向上滚
    console.log('[e2e] 探测：sendInputEvent deltaY=120 → DOM deltaY=' + probe);
    await wheel(UP);   // 向上滚一格
    const up1 = await fsNow();
    check('Ctrl + 滚轮向上一格：字体变大 1px', up1 === '16px', up1);
    check('显示提示"字体大小 16px"，只有一个提示', await js(`document.querySelectorAll('#toasts .fs-tip').length === 1 && /字体大小 16px/.test(document.querySelector('#toasts .fs-tip').innerText)`));
    await shot('s1302-01-zoom-in');
    await wheel(UP, true, 5);
    check('连续向上：到 19px 为止，再滚提示已经是最大', (await fsNow()) === '19px' && await js(`/最大/.test(document.querySelector('#toasts .fs-tip').innerText)`), await fsNow());
    await shot('s1302-02-max');
    await wheel(-UP, true, 2);
    check('Ctrl + 滚轮向下：变小', (await fsNow()) === '17px', await fsNow());
    await sleep(500);
    check('设置已保存（重启后还是这个大小）', saved() === 17, String(saved()));
    await wheel(UP, false, 2);
    check('不按 Ctrl 滚动：字体不变（正常滚动页面）', (await fsNow()) === '17px');
    // 触控板：很多个小值，攒够才调一档
    await wheel(UP / 12, true, 3);
    check('触控板的小幅滚动不会一下跳好几号', (await fsNow()) === '17px', await fsNow());
    check('页面本身没有被浏览器缩放', wc.getZoomFactor() === 1, String(wc.getZoomFactor()));
    await key('0');
    check('Ctrl + 0：恢复默认 15px', (await fsNow()) === '15px', await fsNow());
    await key('=');
    check('Ctrl + =：变大', (await fsNow()) === '16px', await fsNow());
    await key('-');
    await key('-');
    check('Ctrl + -：变小', (await fsNow()) === '14px', await fsNow());
    await js(`Z.App.go('settings')`);
    await sleep(800);
    await wheel(UP);
    check('设置页开着时滑块跟着变（15px）', await js(`document.querySelector('[data-fs]').value === '15' && document.querySelector('[data-fsv]').textContent === '15px'`));
    check('设置页的字体大小一行写了快捷方式', await js(`/按住 Ctrl 滚动鼠标滚轮/.test(document.querySelector('.page').innerText)`));
    await js(`(() => { const r = [...document.querySelectorAll('.set-row')].find((x) => /字体大小/.test(x.innerText)); if (r) r.scrollIntoView({ block: 'center' }); })()`);
    await sleep(300);
    await shot('s1302-03-settings');
  } catch (e) {
    check('运行异常', false, e.stack || e.message);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`[e2e] 1.30.1 字体：${results.length - failed.length}/${results.length} 通过`);
  fs.rmSync(ud, { recursive: true, force: true });
  app.exit(failed.length ? 1 : 0);
});
