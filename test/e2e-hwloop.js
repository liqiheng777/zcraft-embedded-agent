process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.7.0 补充）：AI 硬件闭环。编译 → 下载 → 读串口验证 → 改代码 → 重新编译下载 → 验证通过。
// 使用模拟大模型（固定步骤），但每一步都是真实执行：真实 arm-none-eabi-gcc 编译、QEMU 虚拟开发板真实运行固件、
// 模拟的 pyocd 把 .hex 交给虚拟板、ZCraft 串口助手读取虚拟串口。
// 覆盖：烧录按次数授权（一次允许 N 次、次数内不再询问、用完重新申请）、"程序已下载"标记、闭环边界（没有调试器时停止并拒绝再次下载）。
// 依赖：模拟大模型 8100、qemu-system-arm、arm-none-eabi-gcc
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFileSync } = require('child_process');
const OUT = '/tmp/shots-hwloop';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
const VB = fs.mkdtempSync(path.join(os.tmpdir(), 'vboard-'));
process.env.ZC_VBOARD_DIR = VB;
process.env.PATH = path.join(__dirname, 'vboard') + path.delimiter + process.env.PATH;   // 模拟的 pyocd
const board = spawn('python3', [path.join(__dirname, 'vboard', 'vboard.py'), '--dir', VB], { stdio: 'ignore' });
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${String(detail).slice(0, 300)}`); };
const boardStatus = () => JSON.parse(execFileSync('python3', ['-c', `import socket,sys;s=socket.socket(socket.AF_UNIX);s.connect(${JSON.stringify(path.join(VB, 'ctl.sock'))});s.sendall(b'{"op":"status"}\\n');print(s.makefile().readline())`]).toString());

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 880);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 120) + ' ← ' + e.message); });
  win.webContents.on('console-message', (e, l, m) => { if (l >= 3) console.log('[console]', m); });
  const shot = async (name) => { await win.webContents.insertCSS('.upd-banner{display:none!important}'); await sleep(300); fs.writeFileSync(path.join(OUT, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 200; i++) { if (await js(expr)) return true; await sleep(200); } return false; };
  // 跑一轮，按策略处理授权卡片；返回烧录授权卡片的信息
  const runTurn = async (text, { flash = 'quota', quotaN = 3, onFlashCard = null } = {}) => {
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = ${JSON.stringify(text)}; document.querySelector('[data-send]').click(); })()`);
    const id = await js(`Z.Chat.chat.id`);
    await waitFor(`!!Z.Chat.live[${JSON.stringify(id)}]`, 20000);
    const cards = [];
    for (let i = 0; i < 600; i++) {
      const c = await js(`(() => { const p = document.querySelector('.perm:not(.done):not(.ask)'); if (!p) return null; return { text: p.innerText, quota: !!p.querySelector('[data-quota]'), always: !!p.querySelector('[data-a=always]') }; })()`);
      if (c) {
        if (c.quota) {
          cards.push(c);
          if (onFlashCard) await onFlashCard(c);
          if (flash === 'quota') await js(`(() => { const p = document.querySelector('.perm:not(.done):not(.ask)'); p.querySelector('[data-qn]').value = '${quotaN}'; p.querySelector('[data-quota]').click(); })()`);
          else await js(`document.querySelector('.perm:not(.done):not(.ask) [data-a=allow]').click()`);
        } else await js(`document.querySelector('.perm:not(.done):not(.ask) [data-a=allow]').click()`);
        await sleep(600);
        continue;
      }
      if (!(await js(`!!Z.Chat.live[${JSON.stringify(id)}]`))) break;
      await sleep(300);
    }
    await sleep(600);
    const m = (await js(`Z.call('chats:get', ${JSON.stringify(id)})`)).messages.filter((x) => x.role === 'assistant').slice(-1)[0] || {};
    const tools = (m.blocks || []).filter((b) => b.type === 'tool').map((b) => ({ name: b.name.replace('mcp__zcraft__', ''), result: b.result || '', status: b.status }));
    return { id, cards, tools, text: (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n') };
  };
  const J = (s) => { try { return JSON.parse(s); } catch { return {}; } };
  try {
    await waitFor(`!!Z.Chat.el`);
    await waitFor(`!!document.querySelector('[data-input]')`); await sleep(1000);
    for (let i = 0; i < 30 && !fs.existsSync(path.join(VB, 'ready')); i++) await sleep(200);
    const dir = path.join(ud, 'hwproj');
    fs.cpSync(path.join(__dirname, 'vboard', 'project-temp'), dir, { recursive: true });
    const pr = await js(`Z.call('projects:save', { name: '温度上报（虚拟板）', path: ${JSON.stringify(dir)}, mcu: 'STM32F100RBT6', buildBackend: 'gcc' })`);
    await js(`Z.App.reloadProjects()`);
    const selErr = await js(`Z.Chat.selectProject(${JSON.stringify(pr.id)}, true).then(() => '', (e) => e.stack)`); if (selErr) { console.log('[e2e] DBG', selErr, await js(`JSON.stringify({ el: !!Z.Chat.el, page: Z.App.page, modal: [...document.querySelectorAll('.modal')].map((m) => m.innerText.slice(0, 80)) })`)); await shot('dbg'); } await sleep(500);
    await js(`Z.Chat.setMode('develop')`); await sleep(300);
    await js(`Z.call('serial:open', { path: ${JSON.stringify(path.join(VB, 'ttyZC'))}, baud: 115200 })`);
    check('串口助手打开了虚拟开发板的串口', await js(`Z.call('serial:status').then((s) => s.open)`));

    // ---------- 1. 完整闭环 ----------
    let shotDone = false;
    const r1 = await runTurn('硬件闭环测试：编译、烧录并验证温度输出（20–30 ℃），有问题就修好', { quotaN: 3, onFlashCard: async () => { if (!shotDone) { shotDone = true; await shot('01-烧录按次数授权-Linux'); } } });
    const seq = r1.tools.map((t) => t.name);
    check('闭环步骤：编译 → 下载 → 验证失败 → 读输出 → 改代码 → 重新编译 → 重新下载 → 验证通过', JSON.stringify(seq) === JSON.stringify(['gcc_build', 'gcc_flash', 'serial_test', 'serial_log', 'Read', 'Edit', 'gcc_build', 'gcc_flash', 'serial_test']), seq.join(','));
    check('烧录授权只问了 1 次（选择"本任务允许烧录 3 次"），卡片没有"一直允许"', r1.cards.length === 1 && !r1.cards[0].always && /允许多次/.test(r1.cards[0].text), JSON.stringify(r1.cards.map((c) => c.text.slice(0, 80))));
    const f1 = J(r1.tools[1] && r1.tools[1].result), f2 = J(r1.tools[7] && r1.tools[7].result);
    check('两次下载都成功；剩余授权次数 2 → 1', f1.ok === true && f2.ok === true && f1.flash_authorizations_left === 2 && f2.flash_authorizations_left === 1, JSON.stringify({ a: f1.flash_authorizations_left, b: f2.flash_authorizations_left }));
    const b1 = J(r1.tools[0] && r1.tools[0].result), b2 = J(r1.tools[6] && r1.tools[6].result);
    check('1.8.0：内置路线用 OpenOCD 烧录（不需要 Keil），结果带本次固件的构建编号和 SHA256', f1.backend === 'openocd' && f2.backend === 'openocd' && /program .*verify reset exit/.test(f1.command || '') && /^[0-9a-f]{64}$/.test(f1.sha256 || ''), JSON.stringify({ backend: f1.backend, cmd: (f1.command || '').slice(0, 120) }));
    check('每次烧录对应各自那次编译：烧录结果的 build_id 与编译结果一致，两次不同', b1.build_id && f1.build_id === b1.build_id && f2.build_id === b2.build_id && b1.build_id !== b2.build_id, JSON.stringify([b1.build_id, f1.build_id, b2.build_id, f2.build_id]));
    const v1 = J(r1.tools[2] && r1.tools[2].result), v2 = J(r1.tools[8] && r1.tools[8].result);
    check('修复前：虚拟板真实运行的固件输出 T=0.0，验证失败', v1.pass === false && (v1.received || []).some((l) => /T=0\.0/.test(l)) && v1.loop && v1.loop.verify_ok === false, JSON.stringify((v1.received || []).slice(0, 3)));
    const log1 = (r1.tools[3] && r1.tools[3].result) || '';
    check('serial_log（after_flash）从"程序已下载"标记开始，只含新程序的输出', /ZCraft：程序已下载到芯片/.test(log1) && /T=0\.0/.test(log1), log1.slice(0, 200));
    check('串口里的"程序已下载"标记带本次构建编号，验证数据能对应到这次烧录的固件', log1.includes('构建 ' + f1.build_id), log1.slice(0, 160));
    check('修复后：重新下载的固件输出 20–30 ℃，验证通过', v2.pass === true && /T=2\d\.\d/.test(v2.matched || ''), JSON.stringify(v2.matched));
    check('代码修复已写入工程（整数除法改为先乘后除）', /\(uint32_t\)raw \* 3300u \/ 4096u/.test(fs.readFileSync(path.join(dir, 'User', 'sensor.c'), 'utf8')));
    const bs = boardStatus();
    check('虚拟开发板确实被下载了 2 次，正在运行', bs.count === 2 && bs.running === true, JSON.stringify(bs));
    let grants = await js(`Z.call('perm:list', ${JSON.stringify(r1.id)})`);
    check('右侧授权面板显示烧录授权"还剩 1 次，共 3 次"', grants.some((g) => g.category === 'flash' && g.remaining === 1 && /还剩 1 次，共 3 次/.test(g.label)), JSON.stringify(grants));
    if (!(await js(`Z.Chat.showHw`))) await js(`Z.Chat.toggleSide('artifacts')`);
    await sleep(800);
    await shot('02-闭环完成-Linux');

    // ---------- 2. 次数用完后重新申请 ----------
    const r2 = await runTurn('烧录两次测试', { flash: 'allow' });
    const fl = r2.tools.filter((t) => t.name === 'gcc_flash').map((t) => J(t.result));
    check('授权次数内不再询问；用完后再次下载会重新申请，并说明之前的次数已用完', r2.cards.length === 1 && /之前允许的 3 次烧录已经用完/.test(r2.cards[0].text) && fl.length === 2 && fl.every((x) => x.ok), JSON.stringify({ cards: r2.cards.map((c) => c.text.slice(0, 60)), ok: fl.map((x) => x.ok) }));
    grants = await js(`Z.call('perm:list', ${JSON.stringify(r2.id)})`);
    check('"只允许这一次"不会留下授权', !grants.some((g) => g.category === 'flash'), JSON.stringify(grants));

    // ---------- 3. 没有调试器：停止，并且不再弹授权、不再下载 ----------
    fs.writeFileSync(path.join(VB, 'no_probe'), '');
    const before = boardStatus().count;
    const r3 = await runTurn('无调试器测试', { flash: 'allow' });
    const d1 = J(r3.tools[0] && r3.tools[0].result);
    check('没有调试器：下载失败，程序要求停止（硬件问题，改代码解决不了）', d1.ok === false && d1.reason === 'no_probe' && d1.loop && d1.loop.stop === true, JSON.stringify(d1.loop));
    check('停止后模型再次尝试下载：直接拒绝，不再弹授权打扰用户', r3.cards.length === 1 && /程序已阻止再次下载/.test(r3.text) && boardStatus().count === before, JSON.stringify({ cards: r3.cards.length, text: r3.text.slice(0, 80) }));
    fs.unlinkSync(path.join(VB, 'no_probe'));
    await shot('03-无调试器停止-Linux');

    // ---------- 4. 错误目标 / 校验失败：同样立即停止，不反复尝试 ----------
    for (const [flag, prompt, reason] of [['wrong_target', '错误目标测试', 'wrong_target'], ['verify_fail', '校验失败测试', 'verify_failed']]) {
      fs.writeFileSync(path.join(VB, flag), '');
      const n0 = boardStatus().count;
      const r = await runTurn(prompt, { flash: 'allow' });
      const d = J(r.tools[0] && r.tools[0].result);
      check(`${prompt}：识别为 ${reason}，程序要求停止，再次下载被拒绝`, d.ok === false && d.reason === reason && d.loop && d.loop.stop === true && /程序已阻止再次下载/.test(r.text) && boardStatus().count === n0, JSON.stringify({ reason: d.reason, stop: d.loop && d.loop.stop, text: r.text.slice(0, 60) }));
      fs.unlinkSync(path.join(VB, flag));
    }

    // ---------- 5. 烧录成功但串口没有数据：连续 2 次没数据后停止，不靠改代码猜 ----------
    // 串口换成一对空的虚拟串口（socat）：端口正常打开，但没有任何程序往里写——模拟"程序没跑起来 / TX 没接"
    await js(`Z.call('serial:close')`);
    const silent = path.join(VB, 'silent');
    const sc = spawn('socat', ['pty,raw,echo=0,link=' + silent + 'A', 'pty,raw,echo=0,link=' + silent + 'B'], { stdio: 'ignore' });
    for (let i = 0; i < 30 && !fs.existsSync(silent + 'A'); i++) await sleep(100);
    await js(`Z.call('serial:open', { path: ${JSON.stringify(silent + 'A')}, baud: 115200 })`);
    const r5 = await runTurn('无串口数据测试', { flash: 'allow' });
    const s1 = J(r5.tools[1] && r5.tools[1].result), s2 = J(r5.tools[2] && r5.tools[2].result);
    check('没有串口数据：第 1 次提示再读一次，第 2 次要求停止并请用户检查连接；之后再下载被拒绝', s1.loop && s1.loop.no_data && !s1.loop.stop && s2.loop && s2.loop.stop === true && /串口/.test(s2.loop.reason) && /程序已阻止再次下载/.test(r5.text), JSON.stringify({ a: s1.loop, b: s2.loop && s2.loop.reason, t: r5.text.slice(0, 50) }));
    await shot('04-无串口数据停止-Linux');
    await js(`Z.call('serial:close')`); sc.kill();
  } catch (e) {
    check('脚本执行', false, e.stack || e.message);
  }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  board.kill('SIGTERM');
  app.exit(fail ? 1 : 0);
});
