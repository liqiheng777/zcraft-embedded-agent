process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.10.0 任务十一）：长消息发送后输入框高度立即恢复。全部用合成测试文本。
// 覆盖：按钮发送、Enter 发送、运行中排队发送、连续多次、发送失败保留草稿和高度、手动删短 / 清空、对话切换草稿恢复、深色主题。
// 依赖：模拟大模型 8100
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots-composer';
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
const LONG = Array.from({ length: 24 }, (_, i) => `合成测试第 ${i + 1} 行：GPIOA->ODR ^= (1u << ${i % 16}); // 这是一段用于撑高输入框的测试文字`).join('\n');

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 880);
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => { throw new Error('JS 失败：' + code.slice(0, 90)); });
  const shot = async (n) => { await win.webContents.insertCSS('.upd-banner{display:none!important}'); await sleep(250); fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const waitFor = async (e, ms = 15000) => { for (let i = 0; i < ms / 100; i++) { if (await js(e)) return true; await sleep(100); } return false; };
  const H = () => js(`(() => { const t = document.querySelector('[data-input]'); const c = document.querySelector('.composer'); return { ta: Math.round(t.getBoundingClientRect().height), box: Math.round(c.getBoundingClientRect().height), val: t.value.length, inline: t.style.height, scroll: t.scrollTop }; })()`);
  const type = (t) => js(`(() => { const ta = document.querySelector('[data-input]'); ta.value = ${JSON.stringify(t)}; ta.dispatchEvent(new Event('input')); })()`);
  try {
    await waitFor(`!!Z.Chat && !!Z.Chat.el`); await waitFor(`!!document.querySelector('[data-input]')`, 15000); await sleep(800);
    const h0 = await H();
    // 1. 长文本撑高，最大 260 后框内滚动
    await type(LONG); await sleep(100);
    const h1 = await H();
    check('长文本：输入框长高，最高 260 像素，超出后框内滚动', h1.ta > h0.ta + 100 && h1.ta <= 262 && (await js(`getComputedStyle(document.querySelector('[data-input]')).overflowY`)) === 'auto', `${h0.ta} → ${h1.ta}`);
    await shot('01-发送前-长消息撑高输入框-Linux');
    // 2. 按钮发送：被接受后立即恢复（不等 AI 回复）
    await js(`window.__t0 = performance.now(); document.querySelector('[data-send]').click()`);
    await waitFor(`document.querySelector('[data-input]').value === ''`, 5000);
    const h2 = await H();
    const running = await js(`!!(Z.Chat.chat && Z.Chat.live[Z.Chat.chat.id] && Z.Chat.live[Z.Chat.chat.id].running)`);
    check('按钮发送：清空后立即恢复最小高度（AI 还没回复完）', h2.ta <= h0.ta + 2 && h2.inline === '' && h2.box <= h0.box + 2, `${h1.ta} → ${h2.ta}，外框 ${h2.box}（初始 ${h0.box}），AI 运行中=${running}`);
    await shot('02-发送后-立即恢复-Linux');
    await waitFor(`!Z.Chat.live[Z.Chat.chat.id] || !Z.Chat.live[Z.Chat.chat.id].running`, 30000);
    // 3. Enter 发送 + 连续多次
    const hs = [];
    for (let i = 0; i < 3; i++) {
      await type(LONG.split('\n').slice(0, 10 + i * 4).join('\n')); await sleep(80);
      const up = (await H()).ta;
      await js(`document.querySelector('[data-input]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
      await waitFor(`document.querySelector('[data-input]').value === ''`, 5000);
      hs.push([up, (await H()).ta]);
      await waitFor(`!Z.Chat.live[Z.Chat.chat.id] || !Z.Chat.live[Z.Chat.chat.id].running`, 30000);
    }
    check('Enter 发送，连续 3 次"长输入—发送—缩回"：每次都回到同一个最小高度，没有累积', hs.every(([u, d]) => u > h0.ta + 60 && d === h0.ta), JSON.stringify(hs));
    // 4. 运行中发送（排队）
    await type('慢任务：持续输出'); await js(`document.querySelector('[data-send]').click()`);
    await waitFor(`!!Z.Chat.live[Z.Chat.chat.id] && Z.Chat.live[Z.Chat.chat.id].running`, 10000);
    await type(LONG); await sleep(80);
    await js(`document.querySelector('[data-send]').click()`);
    await waitFor(`document.querySelector('[data-input]').value === ''`, 5000);
    const hq = await H();
    check('AI 运行中发送（进入排队）：同样立即恢复', hq.ta === h0.ta, String(hq.ta));
    await js(`Z.call('engine:stop', Z.Chat.chat.id)`); await sleep(1500);
    await js(`Z.call('engine:queueClear', Z.Chat.chat.id)`); await sleep(500);
    // 5. 发送失败：草稿和高度保留
    await js(`window.__realCall = Z.call; Z.call = (ch, ...a) => ch === 'engine:submit' ? Promise.reject(Object.assign(new Error('模拟发送失败'), { code: 'x' })) : window.__realCall(ch, ...a); 1`);
    await type(LONG); await sleep(80);
    const hf0 = (await H()).ta;
    await js(`document.querySelector('[data-send]').click()`); await sleep(800);
    const hf = await H();
    await js(`Z.call = window.__realCall; 1`);
    check('发送失败：草稿保留，按内容维持高度', hf.val === LONG.length && hf.ta === hf0, `${hf.val} 字，${hf.ta}`);
    // 6. 手动删短、清空
    await type(LONG.split('\n').slice(0, 3).join('\n')); await sleep(80);
    const hShort = (await H()).ta;
    await type(''); await sleep(80);
    const hEmpty = await H();
    check('手动删短会缩小，全部删除回到最小高度', hShort < hf0 && hEmpty.ta === h0.ta && hEmpty.inline === '', `${hf0} → ${hShort} → ${hEmpty.ta}`);
    // 7. 对话切换：新对话正常高度，切回有草稿的对话按草稿恢复
    const chatA = await js(`Z.Chat.chat.id`);
    await type(LONG); await sleep(80);
    const hA = (await H()).ta;
    await js(`Z.Chat.newChat()`); await sleep(800);
    const hB = await H();
    await js(`Z.Chat.open(${JSON.stringify(chatA)})`); await sleep(800);
    const hA2 = await H();
    check('切到新对话是正常高度，切回原对话恢复草稿和对应高度', hB.ta === h0.ta && hB.val === 0 && hA2.val === LONG.length && hA2.ta === hA, `新对话 ${hB.ta}；原对话 ${hA} → ${hA2.ta}`);
    // 8. 深色主题 + 窄窗口
    await js(`Z.App.saveSettings({ theme: 'dark' }).then(() => Z.App.applyTheme())`); win.setSize(1000, 720); await sleep(600);
    await js(`document.querySelector('[data-send]').click()`);
    await waitFor(`document.querySelector('[data-input]').value === ''`, 5000);
    const hd = await H();
    const btn = await js(`(() => { const b = document.querySelector('[data-send]').getBoundingClientRect(); const c = document.querySelector('.composer').getBoundingClientRect(); return b.bottom <= c.bottom + 1 && b.right <= c.right + 1; })()`);
    await shot('03-深色窄窗口-发送后-Linux');
    check('深色主题、窄窗口：发送后恢复，发送按钮在输入框内没有错位', hd.ta === h0.ta && btn, String(hd.ta));
    const n = (await js(`Z.call('chats:get', ${JSON.stringify(chatA)})`)).messages.filter((m) => m.role === 'user' && m.text.startsWith('合成测试第 1 行')).length;
    check('每条成功发送的消息恰好一条（按钮 1 + Enter 3 + 深色 1 = 5；排队后清空的那条不执行；失败的那条没有发出）', n === 5, String(n));
  } catch (e) { check('脚本执行', false, e.stack || e.message); }
  const fail = results.filter((r) => !r.ok).length;
  console.log(`[e2e] 结果 ${results.length - fail}/${results.length}`);
  app.exit(fail ? 1 : 0);
});
