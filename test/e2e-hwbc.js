process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（V2.1 批次 B / C）：开发环境中心、按需依赖、快照历史与对比、软硬件一致性、证据中心。
// 运行环境：Linux + Xvfb；本机没有调试器和 Keil，寄存器快照为构造数据（模拟），截图标注为 Linux。
// 依赖：
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots-hwbc';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const S = require('../app/src/main/snapshots');
const regs = require('../app/src/main/regs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 880);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  win.webContents.on('console-message', (e, l, m) => { if (l >= 3) console.log('[console]', m); });
  const shot = async (name) => { await win.webContents.insertCSS('.upd-banner{display:none!important}'); await sleep(400); fs.writeFileSync(path.join(OUT, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr)) return true; await sleep(200); } return false; };
  const closeModals = () => js(`document.querySelectorAll('.modal-back, .modal-wrap, .modal-mask').forEach((m) => { const c = m.querySelector('[data-c]'); if (c) c.click(); })`).then(() => sleep(300));
  try {
    await waitFor(`!!Z.Chat.el`);
    // 项目：标准库点灯 + CubeMX + 接线
    const dir = path.join(ud, 'hwproj');
    fs.mkdirSync(path.join(dir, 'User'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'User', 'main.c'), '#include "stm32f10x.h"\nvoid LED_Init(void){ GPIO_InitTypeDef g; g.GPIO_Pin = GPIO_Pin_13; g.GPIO_Mode = GPIO_Mode_Out_PP; GPIO_Init(GPIOC, &g); }\nvoid U(void){ GPIO_InitTypeDef g; g.GPIO_Pin = GPIO_Pin_9; g.GPIO_Mode = GPIO_Mode_AF_PP; GPIO_Init(GPIOA, &g); }\nint main(void){ LED_Init(); U(); while(1){} }\n');
    fs.writeFileSync(path.join(dir, 'demo.ioc'), 'Mcu.Name=STM32F103C(8-B)Tx\nPC13-TAMPER-RTC.Signal=GPIO_Input\nPC13-TAMPER-RTC.GPIO_Label=LED\n');
    const pr = await js(`Z.call('projects:save', { name: '硬件诊断演示', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', wiring: [{ mcu_pin: 'PC13', device: 'LED', device_pin: 'LED' }, { mcu_pin: 'PA9', device: 'USB 转串口', device_pin: 'RXD' }, { mcu_pin: 'PB6', device: 'OLED', device_pin: 'SCL' }, { mcu_pin: 'PB6', device: 'MPU6050', device_pin: 'SCL' }] })`);
    await js(`Z.App.reloadProjects()`);

    // ---------- 开发环境中心 ----------
    await js(`Z.EnvCenter.open({ project: Z.App.projects.find((x) => x.id === ${JSON.stringify(pr.id)}) })`);
    await waitFor(`!!document.querySelector('.env-item')`);
    await waitFor(`!!document.querySelector('.eco-table')`, 5000);
    const env = await js(`[...document.querySelectorAll('.env-item')].map((e) => e.innerText.replace(/\\s+/g, ' '))`);
    check('环境中心：列出 Python / pyOCD / OpenOCD / Keil MDK / Keil C51 / ST-Link 驱动', ['Python', 'pyOCD', 'OpenOCD', 'Keil MDK', 'C51', 'ST-Link'].every((k) => env.some((t) => t.includes(k))), env.length + ' 项');
    check('环境中心：Keil 和 ST-Link 驱动只检测、给官方页面，不提供自动安装', env.filter((t) => /Keil|ST-Link 驱动/.test(t)).every((t) => !/安装\b|一键/.test(t.replace(/未安装|安装位置|手动安装|安装后/g, ''))), '');
    const eco = await js(`document.querySelector('.eco-table') ? document.querySelector('.eco-table').innerText : ''`);
    check('环境中心：显示项目芯片生态与各能力的实现 / 验证状态', /STM32F1/.test(eco) && /(未验证|模拟|真机)/.test(eco), eco.slice(0, 60).replace(/\s+/g, ' '));
    await shot('01-环境中心-Linux');
    // 点击 OpenOCD 安装：后台没有登记 SHA256 → 不会下载
    const plan = await js(`Z.call('deps:plan', 'openocd')`);
    check('按需安装：OpenOCD 不会自动下载（Linux 上为平台不支持；Windows 上需后台登记 SHA256，见 deps.test.js）', plan.can_auto === false && /登记|SHA256|只提供/.test(JSON.stringify(plan.steps)), JSON.stringify(plan.steps[0]).slice(0, 100));
    const pplan = await js(`Z.call('deps:plan', 'pyocd')`);
    check('按需安装：pyOCD 计划为"先装 ZCraft 专用 Python，再装 pyOCD"', pplan.steps.map((s) => s.id).join(',') === 'python,pyocd', pplan.steps.map((s) => s.id).join(','));
    await closeModals();

    // ---------- 诊断页：读快照前检查依赖 ----------
    await js(`Z.App.go('diag')`); await sleep(500);
    await js(`(() => { Z.Diag.projectId = ${JSON.stringify(pr.id)}; Z.Diag.ev = {}; return Z.Diag.render(); })()`); await sleep(800);
    await js(`Z.Diag.el.querySelector('[data-run=snapshot]').click()`);
    const opened = await waitFor(`!!document.querySelector('.env-item') && /pyOCD 或 OpenOCD/.test(document.body.innerText)`, 8000);
    check('诊断页：缺少调试工具时不尝试读取，打开环境中心并说明需要什么', opened);
    await shot('02-读快照缺依赖-Linux');
    await closeModals();

    // ---------- 快照历史：写入两份构造快照（模拟数据） ----------
    const hex = (o) => Object.fromEntries(Object.entries(o).map(([k, a]) => [k, a.map(regs.h8)]));
    const cfgr = (2 << 2) | (1 << 16) | (7 << 18) | (4 << 8);
    const v1 = { DBGMCU_IDCODE: [0x20036410], RCC: [0x03035a83, 0, 0, 0, 0, 0x14, (1 << 2) | (1 << 4) | (1 << 14), 1 << 1], GPIOA: [0x44444444, 0x44444444, 0, 0], GPIOC: [0x44444444, 0x44444444, 0, 0], USART1: [625, 0x200c, 0, 0], SCB_FAULT: [0, 0, 0, 0, 0] };
    const mk = (v, at, hash) => { const r = regs.interpret(v, { mcu: 'STM32F103C8T6' }, { baud: 115200 }); return S.save(dir, { at, tool: 'pyocd', mcu: 'STM32F103C8T6', registers: hex(v), findings: r.findings, data: r.data }, { sourceHash: hash, contextRev: 1 }); };
    mk(v1, Date.now() - 600000, 'old');
    const v2 = JSON.parse(JSON.stringify(v1));
    v2.RCC[1] = cfgr; v2.GPIOA[1] = 0x44444434; v2.GPIOC[1] = 0x44344444;
    v2.TIM3 = [1, 0, 0, 0, 0]; v2.TIM3_C = [0x68, 0, 1, 0, 71, 999, 0, 250, 0, 0, 0, 0];
    const cur = await js(`Z.call('evidence:list', ${JSON.stringify(pr.id)})`).then(() => require('../app/src/main/project').ctxSvc.computeSourceHash(dir).hash);
    mk(v2, Date.now() - 60000, cur);
    await js(`Z.Diag.el.querySelector('[data-snaph]').click()`);
    await waitFor(`!!document.querySelector('.snap-diff')`);
    const diff = await js(`document.querySelector('.snap-diff').innerText`);
    check('快照对比：显示时钟从 HSI 8MHz 变为 72MHz', /8 MHz[\s\S]*72 MHz/.test(diff));
    check('快照对比：显示 PA9 / PC13 引脚模式变化与已消失的问题', /PA9/.test(diff) && /PC13/.test(diff) && /已消失的问题/.test(diff));
    check('快照对比：标注推算值不是测量值、中间改过代码', /不是测量值/.test(diff) && /中间改过代码/.test(diff));
    const rows = await js(`document.querySelectorAll('.snap-table tr').length - 1`);
    check('快照历史：列出两份快照，旧的标"代码已改动"', rows === 2 && await js(`/代码已改动/.test(document.querySelector('.snap-table').innerText)`));
    await shot('03-快照历史与对比-模拟数据-Linux');
    await closeModals();

    // ---------- 软硬件一致性 ----------
    await js(`Z.Diag.el.querySelector('[data-hc]').click()`);
    await waitFor(`!!document.querySelector('.hc-table')`);
    const hc = await js(`document.querySelector('[data-hc]') && document.querySelector('.hc-table').innerText`);
    const src = await js(`document.querySelector('.hc-src').innerText`);
    check('一致性：四个来源都标出了数据情况', /接线表/.test(src) && /demo\.ioc/.test(src) && /扫描了/.test(src) && /与当前代码一致/.test(src), src.replace(/\s+/g, ' ').slice(0, 120));
    check('一致性：PA9 代码是复用、芯片里是推挽输出 → 矛盾（依据：源码 + 寄存器快照）', /PA9[\s\S]*矛盾/.test(hc) && /源码 \+ 寄存器快照/.test(hc));
    check('一致性：PC13 代码是输出、CubeMX 是输入；PB6 接了两个器件', /代码是输出，CubeMX 是输入/.test(hc) && /接了多个器件/.test(hc));
    await shot('04-软硬件一致性-模拟数据-Linux');
    await closeModals();

    // ---------- 证据中心 ----------
    await js(`Z.call('diag:record', ${JSON.stringify(pr.id)}, { symptom: '串口乱码', status: 'open', evidence: [{ type: 'ai_inference', summary: '可能是时钟没配置' }, { type: 'user_observation', summary: '串口助手显示乱码', source: 'user' }] })`).catch((e) => console.log('diag:record', e.message));
    await js(`Z.Diag.el.querySelector('[data-evc]').click()`);
    await waitFor(`!!document.querySelector('.evc-table')`);
    const ev = await js(`document.querySelector('.evc-table').innerText`);
    check('证据中心：寄存器快照标"真机实测"，AI 推断单独标出，旧快照标"已过期"', /寄存器快照[\s\S]*真机实测/.test(ev) && /AI 推断/.test(ev) && /已过期/.test(ev), '');
    await js(`document.querySelector('[data-f=weak]').click()`); await sleep(200);
    const weak = await js(`document.querySelector('.evc-table') ? document.querySelector('.evc-table').innerText : ''`);
    check('证据中心：筛选"模拟 / AI 推断"只剩不能作为验收证据的条目', /AI 推断/.test(weak) && !/真机实测/.test(weak));
    await js(`document.querySelector('[data-f=all]').click()`); await sleep(200);
    await shot('05-证据中心-模拟数据-Linux');
    await closeModals();

    // ---------- 深色主题截图 ----------
    await js(`document.documentElement.dataset.theme = 'dark'`); await sleep(300);
    await js(`Z.EnvCenter.open({})`); await waitFor(`!!document.querySelector('.env-item')`);
    await shot('06-环境中心-深色-Linux'); await closeModals();
    await js(`Z.Diag.el.querySelector('[data-hc]').click()`); await waitFor(`!!document.querySelector('.hc-table')`);
    await shot('07-软硬件一致性-深色-模拟数据-Linux'); await closeModals();
    await js(`Z.Diag.el.querySelector('[data-evc]').click()`); await waitFor(`!!document.querySelector('.evc-table')`);
    await shot('08-证据中心-深色-模拟数据-Linux'); await closeModals();
    await js(`document.documentElement.dataset.theme = 'light'`);
    const errs = await js(`[...document.querySelectorAll('.msg-error')].map((e) => e.innerText)`);
    check('全程无错误提示框', !errs.length, errs.join('|'));
  } catch (e) {
    check('脚本执行', false, e.message);
  }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  app.exit(fail ? 1 : 0);
});
