process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// ZCraft 端到端测试：启动真实界面，登录、发消息、处理权限、截图各页面
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const OUT = '/tmp/shots';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: process.env.THEME || 'light' }));
process.chdir(path.join(__dirname, '..', 'app'));
require('../app/src/main/main.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[e2e]', ...a);

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 860);
  const js = (code) => win.webContents.executeJavaScript(code);
  const shot = async (name) => { const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG()); log('shot', name); };
  win.webContents.on('console-message', (e, level, msg) => { if (level >= 2) log('console', msg); });
  try {
    await sleep(800);
    await shot('01-login');
    // 注册页
    await js(`document.querySelector('[data-t=reg]').click()`);
    await sleep(300);
    await shot('02-register');
    await js(`document.querySelector('[data-t=login]').click()`);
    await sleep(200);
    await sleep(1500);
    await shot('03-chat-empty');

    // 新建项目：直接通过接口保存（向导界面另外截图）
    const projDir = path.join(ud, 'proj1');
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, 'demo.uvprojx'), '<Project><Targets><Target><TargetOption><TargetCommonOption><Device>STM32F103C8</Device></TargetCommonOption></TargetOption></Target></Targets></Project>');
    fs.writeFileSync(path.join(projDir, 'main.c'), '#include "stm32f10x.h"\nunsigned char flag;\nvoid TIM2_IRQHandler(void){ flag=1; delay_ms(5); }\nint main(void){ GPIO_InitTypeDef g; GPIO_Init(GPIOC,&g); while(1){} }\n');
    await js(`Z.Project.open()`);
    await sleep(600);
    await shot('04-project-wizard-1');
    const saved = await js(`Z.call('projects:save', { name: '智能避障小车', path: ${JSON.stringify(projDir)}, mcu: 'STM32F103C8T6', ide: 'Keil MDK（STM32 / GD32）', goal: '超声波测距，小于 20cm 停车并报警，OLED 显示距离', wiring: [{mcu_pin:'PB6',device:'OLED',device_pin:'SCL',note:''},{mcu_pin:'PB7',device:'OLED',device_pin:'SDA',note:''},{mcu_pin:'PA0',device:'HC-SR04',device_pin:'Echo',note:'5V'},{mcu_pin:'PA9',device:'HC-05',device_pin:'TX',note:''},{mcu_pin:'PC13',device:'LED',device_pin:'',note:'低电平点亮'}] })`);
    log('project saved', saved.id, fs.existsSync(path.join(projDir, 'CLAUDE.md')));
    await js(`document.querySelector('.modal-mask [data-x]').click()`);
    // 打开向导第 2 步截图（编辑模式）
    await js(`Z.App.reloadProjects().then(() => Z.Project.open(Z.App.projects[0]))`);
    await sleep(500);
    await js(`document.querySelector('.modal-foot [data-n]').click()`);
    await sleep(800);
    await shot('05-project-wizard-2');
    await js(`document.querySelector('.modal-mask [data-x]').click()`);
    await js(`Z.Chat.selectProject(${JSON.stringify(saved.id)}, true)`);
    await sleep(800);
    await shot('06-chat-project-empty');

    // 发送消息：触发 芯片查询 → 写文件（需要授权）→ 总结
    await js(`(() => { const t = document.querySelector('[data-input]'); t.value = '帮我查一下芯片资料，然后写文件 hello.c'; document.querySelector('[data-send]').click(); })()`);
    let permShot = false;
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      const st = await js(`({ perm: !!document.querySelector('.perm:not(.done) [data-a=allow]'), live: !!document.querySelector('[data-live]'), running: !!(Z.Chat.chat && Z.Chat.live[Z.Chat.chat.id]) })`);
      if (st.perm && !permShot) {
        await shot('07-permission');
        permShot = true;
        await js(`document.querySelector('.perm:not(.done) [data-a=allow]').click()`);
      }
      if (!st.running && i > 2) break;
    }
    await sleep(800);
    await shot('08-chat-done');
    const chat = await js(`Z.Chat.chat`);
    const last = chat.messages[chat.messages.length - 1];
    log('assistant status', last.status, 'error', last.error || '', 'blocks', (last.blocks || []).map((b) => b.type + ':' + (b.name || '')).join(','), 'files', JSON.stringify(last.files));
    log('hello.c exists', fs.existsSync(path.join(projDir, 'hello.c')));
    // 展开工具详情 + 打开硬件面板
    await js(`document.querySelectorAll('.tool').forEach((t,i)=>{ if(i===0) t.open = true })`);
    await js(`document.querySelector('[data-hwbtn]').click()`);
    await sleep(1500);
    await shot('09-hw-panel');
    // 撤销
    await js(`document.querySelector('[data-undo]') && document.querySelector('[data-undo]').click()`);
    await sleep(400);
    await js(`document.querySelector('.modal-foot [data-ok]') && document.querySelector('.modal-foot [data-ok]').click()`);
    await sleep(800);
    log('hello.c after undo', fs.existsSync(path.join(projDir, 'hello.c')));

    for (const [p, name] of [['serial', '10-serial'], ['modules', '11-modules'], ['chips', '12-chips'], ['packs', '13-packs'], ['tools', '14-tools'], ['settings', '15-settings']]) {
      await js(`Z.App.go('${p}')`);
      await sleep(900);
      await shot(name);
    }
    await js(`Z.App.go('modules'); document.querySelector('.dcard') && document.querySelectorAll('.dcard')[1].click()`);
    await sleep(800);
    await shot('16-driver-detail');
    await js(`document.querySelector('.modal-mask [data-x]').click(); Z.App.go('tools'); document.querySelector('[data-t=crc]').click()`);
    await sleep(500);
    await shot('17-tools-crc');
    // 串口波形：注入模拟数据
    await js(`Z.App.go('serial'); (() => { for (let i=0;i<200;i++){ const s = (Math.sin(i/10)*50+100).toFixed(1)+','+(Math.cos(i/15)*30+60).toFixed(1)+'\\n'; Z.Serial.onData({data: Array.from(new TextEncoder().encode(s)), t: Date.now()+i*20}, 'rx'); } })(); Z.Serial.setView('plot')`);
    await sleep(800);
    await shot('18-serial-plot');
    await js(`Z.Serial.setView('text')`);
    await sleep(500);
    await shot('19-serial-text');
  } catch (e) {
    log('ERROR', e.stack || e);
  }
  log('done');
  app.exit(0);
});
