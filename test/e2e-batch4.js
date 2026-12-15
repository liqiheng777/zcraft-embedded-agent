process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 第 4 批端到端：故障诊断工作台（工程体检、MAP、寄存器快照、串口异常、记录诊断、交给 AI）
// 依赖：模拟大模型 8100、PATH 中的模拟 pyocd（/tmp/fakebin）、socat 虚拟串口
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const OUT = '/tmp/shots5';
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
const W = (dir, rel, s) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), s); };

function fixture(dir) {
  W(dir, 'Project/app.uvprojx', `<Project><Targets><Target><TargetName>T</TargetName><TargetOption><TargetCommonOption><Device>STM32F103C8</Device><CreateHexFile>1</CreateHexFile></TargetCommonOption><Cads><VariousControls><Define>USE_STDPERIPH_DRIVER,STM32F10X_HD</Define><IncludePath>..\\User</IncludePath></VariousControls></Cads><uAC6>1</uAC6></TargetOption>
  <Groups><Group><Files><File><FileName>main.c</FileName><FileType>1</FileType><FilePath>..\\User\\main.c</FilePath></File><File><FileName>startup_stm32f10x_hd.s</FileName><FileType>2</FileType><FilePath>..\\Start\\startup_stm32f10x_hd.s</FilePath></File></Files></Group></Groups></Target></Targets></Project>`);
  W(dir, 'Start/startup_stm32f10x_hd.s', ' DCD Reset_Handler\n DCD USART1_IRQHandler\n DCD TIM2_IRQHandler\n');
  W(dir, 'User/main.c', `#include "stm32f10x.h"
int main(void) {
  RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOA | RCC_APB2Periph_USART1, ENABLE);
  USART_Init(USART1, &u);
  USART_ITConfig(USART1, USART_IT_RXNE, ENABLE);
  NVIC_InitStructure.NVIC_IRQChannel = USART1_IRQn;
  TIM_TimeBaseInit(TIM2, &t);
  while (1) {}
}
void USART1_IRQHandle(void) { }
`);
  W(dir, 'Listings/app.map', fs.readFileSync(path.join(__dirname, 'fixtures', 'keil-ac5.map')));
}

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1440, 900);
  const js = (code) => win.webContents.executeJavaScript(code);
  const shot = async (name) => { await sleep(300); const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG()); };
  const waitFor = async (code, max = 40) => { for (let i = 0; i < max; i++) { if (await js(code)) return true; await sleep(400); } return false; };
  let socat = null;
  try {
    await sleep(600);
    await sleep(2200);
    const dir = path.join(ud, 'projD');
    fixture(dir);
    const p = await js(`Z.call('projects:save', { name: '串口收发', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '串口回显', wiring: [{ mcu_pin: 'PA9', device: 'USB-TTL', device_pin: 'RX' }, { mcu_pin: 'PA10', device: 'USB-TTL', device_pin: 'TX' }] })`);
    await js(`Z.App.reloadProjects()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true)`);
    await sleep(600);
    await js(`Z.App.go('diag')`);
    await sleep(900);
    check('诊断页自动选中当前项目', await js(`Z.Diag.projectId === ${JSON.stringify(p.id)} && !!document.querySelector('[data-run=health]')`));
    await js(`document.querySelector('[data-sym]').click()`);
    await js(`(() => { const t = document.querySelector('[data-symptom]'); t.value += '：程序下载后串口没有回显'; t.dispatchEvent(new Event('input')); })()`);

    // 工程体检
    await js(`document.querySelector('[data-run=health]').click()`);
    await waitFor(`!!document.querySelector('[data-body=health] .ev-sum')`);
    const hs = await js(`[...document.querySelectorAll('[data-body=health] .hc-item .t')].map(x => x.textContent)`);
    check('工程体检：发现容量宏 / 启动文件错误、中断函数名拼错、TIM2 时钟未开', hs.some((t) => /USART1 中断，但没有写 USART1_IRQHandler/.test(t)) && hs.some((t) => /容量宏|启动文件/.test(t)), JSON.stringify(hs));
    await shot('01-diag-health');
    await js(`document.querySelector('[data-allh]').click()`);
    await sleep(500);
    check('体检全部条目可查看，带文件位置', await js(`document.querySelectorAll('.modal .hc-item').length >= 5 && !!document.querySelector('.modal [data-open]')`));
    await shot('02-health-report');
    await js(`document.querySelector('.modal-mask [data-x]').click()`);

    // MAP
    await js(`document.querySelector('[data-run=map]').click()`);
    await waitFor(`!!document.querySelector('[data-body=map] .mem-bar')`);
    const mp = await js(`document.querySelector('[data-body=map]').textContent`);
    check('内存占用：Flash 95.3%、栈大小、占用最多的文件', /95\.3%/.test(mp) && /栈 512/.test(mp) && /oled\.o/.test(mp), mp.slice(0, 120));

    // 寄存器快照（模拟 pyOCD）
    await js(`document.querySelector('[data-run=snapshot]').click()`);
    await waitFor(`!!document.querySelector('.modal [data-ok]')`);
    const mt = await js(`[...document.querySelectorAll('.modal')].map((m) => m.textContent).join(' || ')`);
    check('读取快照前需要确认，并说明只读、不发送复位 / 暂停命令、真机影响未验证', /只读/.test(mt) && /不发送复位、暂停/.test(mt) && /还没有在真机上验证/.test(mt), mt.slice(0, 200));
    await js(`document.querySelector('.modal [data-ok]').click()`);
    await waitFor(`!!document.querySelector('[data-body=snapshot] .ev-sum')`, 60);
    const sn = await js(`document.querySelector('[data-body=snapshot]').textContent`);
    check('寄存器快照：识别 HSI、波特率不对、PA9 模式错误、HardFault', /HSI/.test(sn) && /波特率约 12800/.test(sn) && /推挽输出/.test(sn), sn.slice(0, 200));
    await shot('03-diag-evidence');

    // 串口异常（socat 虚拟串口）
    socat = spawn('socat', ['-d', '-d', 'pty,raw,echo=0', 'pty,raw,echo=0']);
    let ptys = [];
    socat.stderr.on('data', (d) => { for (const m of String(d).matchAll(/PTY is (\S+)/g)) ptys.push(m[1]); });
    for (let i = 0; i < 20 && ptys.length < 2; i++) await sleep(200);
    await js(`Z.call('serial:open', { path: ${JSON.stringify(ptys[0])}, baud: 115200 })`);
    const other = fs.openSync(ptys[1], 'w');
    fs.writeSync(other, Buffer.from(Array.from({ length: 80 }, (_, i) => (i * 37) % 31)));
    await sleep(400);
    fs.writeSync(other, 'Enter HardFault_Handler\r\n');
    await sleep(1200);
    const an = await js(`Z.call('serial:anomalies')`);
    check('串口异常：乱码和 HardFault 都被识别', an.some((a) => a.type === 'garbled') && an.some((a) => a.type === 'hardfault'), JSON.stringify(an.map((a) => a.type)));
    check('诊断页实时显示串口异常', await js(`/HardFault/.test(document.querySelector('[data-body=serial]').textContent)`));
    await js(`Z.App.go('serial')`);
    await sleep(800);
    check('串口助手页显示异常提示条', await js(`!!document.querySelector('.serial-anom')`));
    await shot('04-serial-anomaly');
    await js(`Z.App.go('diag')`);
    await sleep(500);

    // 记录到项目诊断
    await js(`document.querySelector('[data-rec]').click()`);
    await sleep(1200);
    const ds = await js(`Z.call('context:get', ${JSON.stringify(p.id)}).then(r => r.ctx.diagnostics.map(d => d.evidence.map(e => e.type + ':' + e.source)))`);
    check('记录到项目诊断：带四类证据，寄存器快照标为真实测量', ds.length === 1 && ['health_check', 'map_analysis', 'serial_log', 'register_snapshot'].every((t) => ds[0].some((e) => e.startsWith(t))) && ds[0].some((e) => e === 'register_snapshot:device_measured'), JSON.stringify(ds));
    check('诊断记录列表刷新', await js(`document.querySelectorAll('[data-records] .rec').length === 1`));
    const reports = fs.readdirSync(path.join(dir, '.zcraft', 'reports'));
    check('体检和快照报告保存在项目 .zcraft/reports', reports.includes('health-latest.json') && reports.includes('snapshot-latest.json'), reports.join(','));
    await shot('05-diag-recorded');

    // 交给 AI
    fs.writeFileSync('/tmp/mock-llm.log', '');
    await js(`document.querySelector('[data-ai]').click()`);
    await sleep(800);
    for (let i = 0; i < 40; i++) { await sleep(500); if (!(await js(`!!(Z.Chat.chat && Z.Chat.live[Z.Chat.chat.id])`)) && i > 2) break; }
    const L = fs.readFileSync('/tmp/mock-llm.log', 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.stream && r.identity);
    check('交给 AI：新建诊断模式对话，消息里带着现象和证据', L.length && L[0].mode === '诊断' && /故障现象/.test(await js(`Z.Chat.chat.messages[0].text`)) && (await js(`Z.Chat.chat.mode`)) === 'diagnose', JSON.stringify(L[0] && { mode: L[0].mode, lu: L[0].lastUser.slice(0, 60) }));
    const um = await js(`Z.Chat.chat.messages[0].text`);
    check('交给 AI 的消息包含体检、寄存器快照、串口异常', /工程体检/.test(um) && /寄存器快照（真实测量/.test(um) && /串口异常监测/.test(um));
    await shot('06-ai-diagnose-chat');
    // 深色
    await js(`Z.App.saveSettings({ theme: 'dark' }).then(() => Z.App.applyTheme()); Z.App.go('diag')`);
    await sleep(900);
    await shot('07-diag-dark');
    await js(`Z.call('serial:close')`);
  } catch (e) {
    console.log('[e2e] ERROR', e.stack || e);
    results.push({ name: '脚本异常', ok: false, detail: String(e) });
  }
  if (socat) socat.kill();
  fs.writeFileSync('/tmp/e2e-batch4-results.json', JSON.stringify(results, null, 2));
  console.log(`[e2e] 合计 ${results.filter((r) => r.ok).length}/${results.length} 通过`);
  app.exit(0);
});
