process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.30.0）：GD32 工程自动按固件库生成（含 CAN）、ST 标准库（lib: spl）、Bootloader 生成（授权卡片写的是 zc_boot、文件写进工程、回复里列出待验证）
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
const SHOTS = process.env.ZC_SHOTS || '';

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const send = (text) => js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
  const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(SHOTS, name + '.png'), img.toPNG()); };
  // 等授权卡片：记下卡片文字（可选截图）再允许，直到这一轮结束
  const run = async (id, { shotPerm, ms = 60000 } = {}) => {
    const perms = [];
    await sleep(800);
    for (let i = 0; i < ms / 200; i++) {
      if (await js(`!Z.Chat.live[${JSON.stringify(id)}] || !Z.Chat.live[${JSON.stringify(id)}].running`)) break;
      const t = await js(`(() => { const p = document.querySelector('.perm:not(.done)'); return p ? p.innerText : ''; })()`);
      if (t) {
        perms.push(t);
        if (shotPerm && perms.length === 1) { await js(`(() => { const p = document.querySelector('.perm:not(.done)'); if (p) p.scrollIntoView({ block: 'center' }); })()`); await sleep(300); await shot(shotPerm); }
        await js(`(() => { const b = document.querySelector('.perm:not(.done) [data-a=allow]'); if (b) b.click(); })()`);
        await sleep(400);
      }
      await sleep(200);
    }
    return perms;
  };
  const lastText = async (id) => { const m = (await js(`Z.call('chats:get', ${JSON.stringify(id)})`)).messages; const a = m.filter((x) => x.role === 'assistant').slice(-1)[0]; return a ? JSON.stringify(a) : ''; };
  try {
    await waitFor(`!!document.querySelector('[data-input]')`);
    await sleep(1200);

    // ---------- 1. GD32 工程：自动按固件库生成，含 CAN ----------
    const gdDir = path.join(ud, 'gdproj');
    fs.mkdirSync(gdDir, { recursive: true });
    const pg = await js(`Z.call('projects:save', { name: 'GD32 小车', path: ${JSON.stringify(gdDir)}, mcu: 'GD32F103C8T6', goal: '测试' })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(pg.id)}, true)`); await sleep(600);
    await js(`Z.Chat.setMode('develop')`); await sleep(200);
    const n0 = logLines().length;
    await send('GD32 生成测试：串口 1、PC13 的 LED、CAN 500k');
    const c1 = await js(`Z.Chat.chat.id`);
    await run(c1);
    const gr = (logLines().slice(n0).reverse().find((l) => l.gdGen) || {}).gdGen || '';
    check('GD32 工程不用传 lib：自动按 GD32 固件库生成', /"ok":\s*true/.test(gr) && fs.existsSync(path.join(gdDir, 'zc_gen', 'zc_usart1.c')) && /usart_baudrate_set\(USART0/.test(fs.readFileSync(path.join(gdDir, 'zc_gen', 'zc_usart1.c'), 'utf8')), gr.slice(0, 200));
    check('CAN 生成：位时序、过滤器、中断接收（GD32 的 CAN0）', fs.existsSync(path.join(gdDir, 'zc_gen', 'zc_can1.c')) && /can_filter_init[\s\S]*USBD_LP_CAN0_RX0_IRQHandler/.test(fs.readFileSync(path.join(gdDir, 'zc_gen', 'zc_can1.c'), 'utf8')));
    check('工具结果里说明 GD32 外设从 0 编号', /从 0 编号/.test(gr));
    await sleep(400);
    await shot('s1300-01-gd32');

    // ---------- 2. ST 标准库 ----------
    const stDir = path.join(ud, 'stproj');
    fs.mkdirSync(stDir, { recursive: true });
    const ps = await js(`Z.call('projects:save', { name: '温控板', path: ${JSON.stringify(stDir)}, mcu: 'STM32F103C8T6', goal: '测试' })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(ps.id)}, true)`); await sleep(600);
    await js(`Z.Chat.setMode('develop')`); await sleep(200);
    const n1 = logLines().length;
    await send('标准库生成测试：工程用的是标准库');
    const c2 = await js(`Z.Chat.chat.id`);
    await run(c2);
    const sr = (logLines().slice(n1).reverse().find((l) => l.splGen) || {}).splGen || '';
    const u1 = fs.existsSync(path.join(stDir, 'zc_gen', 'zc_usart1.c')) ? fs.readFileSync(path.join(stDir, 'zc_gen', 'zc_usart1.c'), 'utf8') : '';
    check('lib: spl 按 ST 标准库生成（USART_Init，没有 HAL）', /USART_Init\(USART1/.test(u1) && !/HAL_/.test(u1), sr.slice(0, 200));
    check('说明里提示要定义 USE_STDPERIPH_DRIVER 和型号宏', /USE_STDPERIPH_DRIVER/.test(sr) && /STM32F10X_MD/.test(sr));

    // ---------- 3. Bootloader ----------
    const n2 = logLines().length;
    await send('Bootloader 生成测试：要能串口升级');
    const perms = await run(c2, { shotPerm: 's1300-02-boot-perm' });
    check('授权卡片用大白话写生成 Bootloader、写到 zc_boot（不是 zc_gen），没有参数 JSON', perms.some((t) => /AI 请求：生成 Bootloader（串口升级程序）/.test(t) && /zc_boot/.test(t) && !/zc_gen/.test(t) && !/[{}]/.test(t)), perms.join(' | ').slice(0, 300));
    const br = (logLines().slice(n2).reverse().find((l) => l.bootGen) || {}).bootGen || '';
    check('Bootloader 文件写进工程：boot/（单独工程）、app/（App 要加的）、两份链接脚本、说明', ['boot/boot_main.c', 'boot/zc_ymodem.c', 'boot/zc_flash.c', 'app/zc_app_boot.c', 'app_memory.ld', 'boot_memory.ld', 'README.txt'].every((f) => fs.existsSync(path.join(stDir, 'zc_boot', f))));
    check('工具结果给出 Flash 布局（App 从 0x08004000 开始）', /"app_addr":\s*"0x08004000"/.test(br), br.slice(0, 200));
    check('等待时间按参数生成（1500 ms）', /ZC_BOOT_WAIT_MS\s+1500u/.test(fs.readFileSync(path.join(stDir, 'zc_boot', 'boot', 'zc_boot_cfg.h'), 'utf8')));
    const lt = await lastText(c2);
    check('回复里列出接下来三件事和要在板子上验证的项目', /ZC_App_Init/.test(lt) && /真实板子上验证/.test(lt));
    const g = require('../app/src/main/gccbuild');
    check('内置 GCC：App 编译时不带 Bootloader 的 main，按 App 区链接', !g.scan(stDir).sources.some((x) => /boot_main\.c$/.test(x)) && (g.appMemory(stDir) || {}).flashOrigin === '0x08004000');
    await sleep(500);
    await js(`(() => { const m = document.querySelector('[data-msgs]') || document.querySelector('.msgs'); if (m) m.scrollTop = m.scrollHeight; })()`);
    await sleep(300);
    await shot('s1300-03-boot-done');
  } catch (e) {
    check('运行异常', false, e.stack || e.message);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`[e2e] 1.30.0：${results.length - failed.length}/${results.length} 通过`);
  fs.rmSync(ud, { recursive: true, force: true });
  app.exit(failed.length ? 1 : 0);
});
