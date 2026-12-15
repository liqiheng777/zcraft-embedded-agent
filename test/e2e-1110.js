'use strict';
process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
process.env.ZCRAFT_PACKS_DIR = process.env.ZCRAFT_PACKS_DIR || '/tmp/tc/devpacks';   // 开发用：c51 / arduino-avr / stm32f4 视为已安装（Linux 版测试包）
// 端到端（1.11.0）：芯片适配包——设置页列表、项目提示一次性安装、AI 编译遇到 need_pack → 申请安装（授权卡片显示内容和大小）→ 自动下载安装 → 重新编译成功、
// 51 工程由 AI 用 SDCC 编译。只连本机模拟大模型 8100，全部是合成工程。
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots-1110';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true, packSource: process.env.ZCRAFT_PACK_SOURCE || path.join(__dirname, '..', 'dist-packs') }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 880);
  const js = (code) => win.webContents.executeJavaScript(code);
  const shot = async (n) => { await sleep(250); fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const waitFor = async (e, ms = 15000) => { for (let i = 0; i < ms / 100; i++) { if (await js(e).catch(() => false)) return true; await sleep(100); } return false; };
  const idle = () => waitFor(`!Z.Chat.chat || !Z.Chat.live[Z.Chat.chat.id] || !Z.Chat.live[Z.Chat.chat.id].running`, 90000);
  const send = async (t) => { await js(`(() => { const ta = document.querySelector('[data-input]'); ta.value = ${JSON.stringify(t)}; ta.dispatchEvent(new Event('input')); document.querySelector('[data-send]').click(); })(); 1`); await sleep(800); };
  try {
    await waitFor(`!!Z.Chat && !!Z.Chat.el`);
    await sleep(800);
    // 1. 设置页
    await js(`Z.App.go('settings'); 1`);
    await waitFor(`document.querySelectorAll('[data-cprow] .set-row').length >= 8`, 10000);
    const rows = await js(`[...document.querySelectorAll('[data-cprow] .set-row')].map((r) => r.innerText.replace(/\\s+/g, ' '))`);
    check('设置页列出 9 个适配包（7 个芯片包 + 1.13.0 的调试工具包 + 1.15.0 的官方例程库）', rows.length === 9, rows.length + '');
    check('已安装的显示"已安装"（51 / Arduino / STM32F4）', ['51 单片机', 'Arduino 适配包', 'STM32F4'].every((n) => rows.some((r) => r.includes(n) && r.includes('已安装'))), rows.filter((r) => /已安装/.test(r)).length + '');
    check('没装的显示安装按钮和大小（STM32F0 不到 1 MB）', rows.some((r) => /STM32F0/.test(r) && /安装（不到 1 MB）/.test(r)));
    check('只提供 Windows 版的包在其他平台如实说明', rows.some((r) => /ESP32 适配包/.test(r) && /win32-x64/.test(r)));
    await shot('01-设置-芯片适配包');
    // 2. 设置页提前安装 STM32F0
    await js(`document.querySelector('[data-cpi="stm32f0"]').click(); 1`);
    const ok0 = await waitFor(`[...document.querySelectorAll('[data-cprow] .set-row')].some((r) => /STM32F0/.test(r.innerText) && /已安装/.test(r.innerText))`, 30000);
    check('设置页一键安装：下载、校验、解压，状态变为已安装', ok0);
    // 3. 项目提示：STM32G030 项目，没装 G0 包时提示一次
    const dir = path.join(ud, 'g0proj'); fs.mkdirSync(path.join(dir, 'Core', 'Src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Core', 'Src', 'main.c'), '#include "stm32g0xx.h"\nint main(void){ RCC->IOPENR |= RCC_IOPENR_GPIOAEN; GPIOA->MODER &= ~(3u << 10); GPIOA->MODER |= (1u << 10); for(;;){ GPIOA->ODR ^= (1u << 5); for (volatile int i = 0; i < 100000; i++); } }\n');
    const p = await js(`Z.call('projects:save', { name: 'G0 合成项目', path: ${JSON.stringify(dir)}, mcu: 'STM32G030F6P6', goal: '点灯' })`);
    await js(`Z.App.reloadProjects(); Z.App.go('chat'); 1`);
    await sleep(500);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true); 1`);
    const hinted = await waitFor(`!!document.querySelector('[data-cphint="stm32g0"]')`, 8000);
    check('项目芯片需要适配包且没装：对话上方提示一次（不打断）', hinted);
    await shot('02-项目提示');
    if (hinted) await js(`document.querySelector('[data-cphint] [data-x]').click(); 1`);
    // 4. AI 编译 → need_pack → chip_pack_install（授权卡片）→ 自动安装 → 再编译成功
    await send('合成适配包流程：帮我编译');
    const perm = await waitFor(`!!document.querySelector('.perm:not(.done)')`, 30000);
    const permText = perm ? await js(`document.querySelector('.perm:not(.done)').innerText.replace(/\\s+/g, ' ')`) : '';
    check('AI 申请安装适配包：授权卡片写明适配包名称、内容和大小', perm && /STM32G0 适配包/.test(permText) && /MB/.test(permText), permText.slice(0, 160));
    await shot('03-申请安装授权');
    if (perm) await js(`(document.querySelector('.perm:not(.done) [data-allow]') || [...document.querySelectorAll('.perm:not(.done) button')].find((b) => /允许|同意|确认/.test(b.textContent))).click(); 1`);
    await idle();
    await sleep(500);
    const last = await js(`(() => { const m = Z.Chat.chat.messages.filter((x) => x.role === 'assistant').pop(); return (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join(''); })()`);
    check('同意后自动下载安装，AI 重新编译成功', /适配包流程完成：编译成功/.test(last), last.slice(0, 160));
    check('安装记录写在 ZCraft 自己的目录', fs.existsSync(path.join(ud, 'packs', 'stm32g0', '1.11.0', 'pack.json')));
    await shot('04-安装后编译成功');
    // 5. 51 工程：AI 用 SDCC 编译 Keil 写法的代码
    const d51 = path.join(ud, 'c51proj'); fs.mkdirSync(d51);
    fs.writeFileSync(path.join(d51, 'main.c'), '#include <REG52.H>\nsbit LED = P1^0;\nvoid delay(unsigned int n) { while (n--); }\nvoid main(void) { while (1) { LED = !LED; delay(30000); } }\n');
    const p51 = await js(`Z.call('projects:save', { name: '51 合成项目', path: ${JSON.stringify(d51)}, mcu: 'STC89C52RC', goal: '点灯' })`);
    await js(`Z.App.reloadProjects(); 1`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p51.id)}, true); 1`);
    await sleep(600);
    await send('合成51编译');
    await idle();
    const last51 = await js(`(() => { const m = Z.Chat.chat.messages.filter((x) => x.role === 'assistant').pop(); return (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join(''); })()`);
    check('51 工程：AI 调用 c51_build，用适配包里的 SDCC 编译 Keil 写法成功', /51 编译成功/.test(last51), last51.slice(0, 200));
    check('51 编译产物在工程的 build/zcraft-c51 下', fs.existsSync(path.join(d51, 'build', 'zcraft-c51', 'firmware.hex')));
  } catch (e) {
    check('运行异常', false, e.stack);
  }
  const pass = results.filter((x) => x.ok).length;
  console.log(`[e2e] 结果 ${pass}/${results.length}`);
  app.exit(pass === results.length ? 0 : 1);
});
