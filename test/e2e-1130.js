'use strict';
process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
process.env.ZCRAFT_PACKS_DIR = process.env.ZCRAFT_PACKS_DIR || '/tmp/tc/devpacks';   // 开发用：调试工具包（Linux 版 GDB）视为已安装
// 端到端（1.13.0）：AI 在线调试（授权 → 断点 → 变量 → 崩溃定位 → 结束）、调试面板按钮、RTT 日志进串口助手、项目调试器设置。
// 芯片用 QEMU 模拟（netduinoplus2 / STM32F405），GDB 是真实的 arm-none-eabi-gdb；OpenOCD 是测试替身（把 GDB 连接转发给 QEMU、模拟 RTT）。
// 只连本机模拟大模型 8100。
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const { spawn, execFileSync } = require('child_process');
const OUT = '/tmp/shots-1130';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true }));
// OpenOCD 测试替身放进 PATH（名字叫 openocd）
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ocdbin-'));
fs.symlinkSync(path.join(__dirname, 'vboard', 'openocd-debug'), path.join(bin, 'openocd'));
process.env.PATH = bin + path.delimiter + process.env.PATH;
const VB = fs.mkdtempSync(path.join(os.tmpdir(), 'vboard-'));
process.env.ZC_VBOARD_DIR = VB;
// 测试固件
const GCC = '/tmp/gl/xpack-arm-none-eabi-gcc-14.2.1-1.1/bin/arm-none-eabi-gcc';
const FX = path.join(__dirname, 'fixtures', 'qemu-m4');
const proj = path.join(ud, 'dbgproj');
fs.mkdirSync(path.join(proj, 'build', 'zcraft-gcc'), { recursive: true });
for (const f of ['main.c', 'startup.c', 'link.ld']) fs.copyFileSync(path.join(FX, f), path.join(proj, f));
const ELF = path.join(proj, 'build', 'zcraft-gcc', 'firmware.elf');
const RTTD = path.join(__dirname, '..', 'app', 'src', 'drivers', 'rtt');
execFileSync(GCC, ['-mcpu=cortex-m4', '-mthumb', '-g', '-Og', '-Wall', '-I' + RTTD, '-T', path.join(proj, 'link.ld'), '-nostartfiles', '--specs=nano.specs', '--specs=nosys.specs', path.join(proj, 'startup.c'), path.join(proj, 'main.c'), path.join(RTTD, 'zc_rtt.c'), '-o', ELF], { cwd: proj, stdio: 'pipe' });
fs.writeFileSync(path.join(proj, 'build', 'zcraft-gcc', 'build-info.json'), JSON.stringify({ opt: 'Og', build_id: 'test', hashes: {} }));
let qemu = null;
async function startQemu() {
  const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  qemu = spawn('qemu-system-arm', ['-M', 'netduinoplus2', '-nographic', '-kernel', ELF, '-S', '-gdb', `tcp:127.0.0.1:${port}`, '-monitor', 'none', '-serial', 'none'], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 1200));
  process.env.ZC_QEMU_GDB = `127.0.0.1:${port}`;
}
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); };

app.whenReady().then(async () => {
  await startQemu();
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1400, 900);
  const js = (code) => win.webContents.executeJavaScript(code);
  const shot = async (n) => { await sleep(250); fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const waitFor = async (e, ms = 15000) => { for (let i = 0; i < ms / 100; i++) { if (await js(e).catch(() => false)) return true; await sleep(100); } return false; };
  const idle = () => waitFor(`!Z.Chat.chat || !Z.Chat.live[Z.Chat.chat.id] || !Z.Chat.live[Z.Chat.chat.id].running`, 120000);
  const send = async (t) => { await js(`(() => { const ta = document.querySelector('[data-input]'); ta.value = ${JSON.stringify(t)}; ta.dispatchEvent(new Event('input')); document.querySelector('[data-send]').click(); })(); 1`); await sleep(800); };
  const lastAi = () => js(`(() => { const m = Z.Chat.chat.messages.filter((x) => x.role === 'assistant').pop(); return m ? (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('') : ''; })()`);
  const allowAll = async (ms = 60000) => {
    const end = Date.now() + ms;
    const texts = [];
    while (Date.now() < end) {
      const t = await js(`(() => { const p = document.querySelector('.perm:not(.done)'); if (!p) return null; const txt = p.innerText.replace(/\\s+/g, ' '); const b = p.querySelector('[data-a="allow"]'); if (b) b.click(); return txt; })()`).catch(() => null);
      if (t) texts.push(t);
      if (await js(`!Z.Chat.live[Z.Chat.chat.id] || !Z.Chat.live[Z.Chat.chat.id].running`).catch(() => false)) break;
      await sleep(300);
    }
    return texts;
  };
  try {
    await waitFor(`!!Z.Chat && !!Z.Chat.el`);
    await sleep(800);
    const p = await js(`Z.call('projects:save', { name: '调试合成项目', path: ${JSON.stringify(proj)}, mcu: 'STM32F405RGT6', goal: '计数', debugProbe: 'stlink', buildBackend: 'gcc' })`);
    await js(`Z.App.reloadProjects(); 1`);
    // 1. 项目设置：调试器选择、兼容国产 F103
    const saved = await js(`Z.call('projects:save', { ...(Z.App.projects.find((x) => x.id === ${JSON.stringify(p.id)})), debugProbe: 'jlink', flashCompat: true }).then(() => Z.App.reloadProjects()).then(() => Z.App.projects.find((x) => x.id === ${JSON.stringify(p.id)}))`);
    check('项目设置保存调试器（J-Link）和"兼容国产 F103"', saved.debugProbe === 'jlink' && saved.flashCompat === true);
    await js(`Z.call('projects:save', { ...(Z.App.projects.find((x) => x.id === ${JSON.stringify(p.id)})), debugProbe: 'stlink', flashCompat: false }).then(() => Z.App.reloadProjects())`);
    await js(`Z.App.go('chat'); 1`);
    await sleep(400);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true); 1`);
    await sleep(700);

    // 2. AI 在线调试
    await send('合成调试流程：程序跑一会儿就卡死，帮我调试');
    const perms = await allowAll(90000);
    await idle();
    await sleep(500);
    check('AI 开始在线调试前请求授权：卡片写明会暂停芯片 / 复位、调试时不能下载', perms.some((t) => /在线调试/.test(t) && /暂停/.test(t) && /复位/.test(t)), perms.map((t) => t.slice(0, 60)).join(' | '));
    check('只在开始调试时询问一次：断点 / 继续 / 查看不再逐项询问', perms.length === 1, String(perms.length));
    const la = await lastAi();
    check('AI 在断点停下、改变量触发故障，崩溃分析定位到 do_fault()，main.c 第 16 行，原因是总线错误', /调试结束：程序进入了 HardFault，出错位置在 do_fault\(\)，main\.c 第 16 行/.test(la) && /PRECISERR/.test(la) && /断点命中/.test(la), la.slice(0, 260));
    const st1 = await js(`Z.call('debug:status')`);
    check('AI 调用 debug_stop 后调试会话结束，调试器释放', !st1.debug, JSON.stringify(st1).slice(0, 120));
    const toolNames = await js(`Z.Chat.chat.messages.filter((m) => m.role === 'assistant').pop().blocks.filter((b) => b.type === 'tool').map((b) => b.name.replace('mcp__zcraft__', '') + ':' + b.status).join(',')`);
    check('对话里显示每一步调试工具和结果', /debug_start:ok/.test(toolNames) && /debug_inspect:ok/.test(toolNames) && /debug_stop:ok/.test(toolNames), toolNames);
    await shot('01-AI在线调试');

    // 3. 调试面板（界面按钮与 AI 共用会话）
    qemu.kill(); await sleep(300); await startQemu();
    await js(`Z.Chat.toggleSide('debug'); 1`);
    await waitFor(`!!document.querySelector('[data-dc="start-reset"]')`, 8000);
    check('工作面板有"调试"标签：显示调试器和开始按钮', await js(`/调试器：ST-Link/.test(document.querySelector('[data-hw]').innerText)`));
    await js(`document.querySelector('[data-dc="start-reset"]').click(); 1`);
    const halted = await waitFor(`/已暂停/.test((document.querySelector('[data-hw] .dbg h4') || {}).innerText || '')`, 30000);
    check('点"开始调试"：连接调试器，复位并暂停，显示当前位置和代码', halted && await js(`/Reset_Handler/.test(document.querySelector('[data-hw]').innerText) && !!document.querySelector('.dbg-code')`));
    await waitFor(`!Z.DebugPanel.busy`, 15000);
    await js(`(() => { const i = document.querySelector('[data-bploc]'); i.value = 'add_scaled'; document.querySelector('[data-bpadd]').click(); })(); 1`);
    await waitFor(`document.querySelectorAll('.dbg-bps [data-bpdel]').length === 1`, 10000);
    await waitFor(`!Z.DebugPanel.busy`, 15000);
    await js(`document.querySelector('[data-dc="continue"]').click(); 1`);
    const atBp = await waitFor(`/停在断点/.test(document.querySelector('[data-hw]').innerText) && /add_scaled/.test(document.querySelector('[data-hw]').innerText)`, 20000);
    check('添加断点 → 继续：停在断点，显示函数和源码行', atBp && await js(`/→\\s+9\\s+int r = a \\* 3 \\+ b;/.test(document.querySelector('.dbg-code').innerText)`));
    await shot('02-调试面板-断点');
    await waitFor(`!Z.DebugPanel.busy`, 15000);
    await js(`document.querySelector('[data-dc="locals"]').click(); 1`);
    const locals = await waitFor(`/局部变量/.test((document.querySelector('.dbg-extra') || {}).innerText || '')`, 10000);
    check('点"局部变量"：显示参数和局部变量（-Og 编译，能看到值）', locals && await js(`/int a = \\d+/.test(document.querySelector('.dbg-extra').innerText)`), await js(`(document.querySelector('.dbg-extra') || {}).innerText || ''`));
    await waitFor(`!Z.DebugPanel.busy`, 15000);
    await js(`document.querySelector('[data-dc="next"]').click(); 1`);
    await waitFor(`/单步结束/.test(document.querySelector('[data-hw]').innerText)`, 10000);
    check('点"跳过"（单步）：位置更新', await js(`/单步结束/.test(document.querySelector('[data-hw]').innerText)`));
    // AI 在同一个会话里看到界面设置的断点
    const bpsByAi = await js(`Z.call('debug:status').then((s) => s.debug.breakpoints.map((b) => b.func))`);
    check('界面设置的断点和 AI 共用（同一个调试会话）', bpsByAi.includes('add_scaled'), JSON.stringify(bpsByAi));
    await waitFor(`!Z.DebugPanel.busy`, 15000);
    await js(`document.querySelector('[data-dc="fault"]').click(); 1`);
    await waitFor(`/崩溃分析/.test((document.querySelector('.dbg-extra') || {}).innerText || '')`, 10000);
    check('点"崩溃分析"：程序没崩溃时如实说明', await js(`/没有发生崩溃/.test(document.querySelector('.dbg-extra').innerText)`));
    await waitFor(`!Z.DebugPanel.busy`, 15000);
    await js(`document.querySelector('[data-dc="stop"]').click(); 1`);
    const ended = await waitFor(`!!document.querySelector('[data-dc="start-reset"]')`, 10000);
    check('点"结束调试"：会话结束，回到开始状态', ended);
    await shot('03-调试面板-结束');

    // 4. RTT 日志（不开调试会话）
    await js(`Z.Chat.newChat(); 1`);
    await sleep(600);
    await send('合成RTT流程：用调试器看一下程序的打印');
    const rperms = await allowAll(60000);
    await idle();
    await sleep(400);
    const lr = await lastAi();
    check('RTT：AI 申请使用调试器读取 RTT（卡片说明不暂停芯片、会关闭当前串口）', rperms.some((t) => /RTT/.test(t) && /不暂停芯片/.test(t)), rperms.map((t) => t.slice(0, 80)).join(' | '));
    check('RTT 数据进入串口助手，serial_test / serial_log 读到并验证通过', /RTT 流程结束：读到了 RTT 输出，验证通过/.test(lr), lr);
    const rst = await js(`Z.call('debug:status')`);
    check('rtt_log stop 后 RTT 停止', !rst.rtt);
    // 调试面板里手动开始 RTT，串口助手显示 RTT
    await js(`Z.Chat.toggleSide('debug'); Z.Chat.toggleSide('debug'); 1`);
    await waitFor(`!!document.querySelector('[data-rtt="start"]')`, 8000);
    await js(`document.querySelector('[data-rtt="start"]').click(); 1`);
    const rttOn = await waitFor(`!!document.querySelector('[data-rtt="stop"]')`, 20000);
    check('调试面板"开始读取 RTT"：状态变为读取中', rttOn);
    await js(`Z.App.go('serial'); 1`);
    await sleep(1200);
    const serText = await js(`document.body.innerText`);
    check('串口助手显示"RTT（调试器）"和 RTT 输出', /RTT（调试器）/.test(serText) && /RTT tick \d+/.test(serText), serText.match(/RTT[^\n]{0,40}/g) ? serText.match(/RTT[^\n]{0,40}/g).slice(0, 3).join(' | ') : '');
    await shot('04-串口助手-RTT');
    await js(`Z.call('rtt:stop')`);
    await js(`Z.App.go('chat'); 1`);
  } catch (e) {
    check('运行异常', false, e.stack);
  }
  try { if (qemu) qemu.kill(); } catch { /* ignore */ }
  const pass = results.filter((x) => x.ok).length;
  console.log(`[e2e] 结果 ${pass}/${results.length}`);
  app.exit(pass === results.length ? 0 : 1);
});
