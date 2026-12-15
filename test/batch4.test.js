// 第 4 批单元测试：串口异常监测、MAP 分析、工程体检、寄存器解读、调试器输出解析
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SerialWatch } = require('../app/src/main/serialwatch');
const mapfile = require('../app/src/main/mapfile');
const health = require('../app/src/main/health');
const regs = require('../app/src/main/regs');
const { Probe, parseHexDump } = require('../app/src/main/probe');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc-b4-'));
const W = (dir, rel, s) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), s); };

test('串口监测：乱码、0x00/0xFF、HardFault、反复复位、无数据；同类 30 秒内只提示一次', () => {
  const w = new SerialWatch();
  w.reset({ baud: 115200 });
  let t = 1_000_000;
  const garbage = Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 37) % 32));
  let a = w.feedBytes(garbage, t);
  assert.strictEqual(a[0].type, 'garbled');
  assert.match(a[0].detail, /115200/);
  assert.strictEqual(w.feedBytes(garbage, t + 1000).length, 0, '30 秒内不重复提示');
  a = w.feedBytes(Buffer.alloc(64, 0), t + 5000);
  assert.strictEqual(a[0].type, 'zero_ff');
  a = w.feedLine('Enter HardFault_Handler, CFSR=0x00008200', t + 6000);
  assert.strictEqual(a[0].type, 'hardfault');
  // 反复复位：静默后同一行出现 3 次
  for (let i = 0; i < 3; i++) {
    w.feedBytes(Buffer.from('System start v1.0\r\n'), t + 10000 + i * 3000);
    a = w.feedLine('System start v1.0', t + 10000 + i * 3000);
  }
  assert.strictEqual(a[0].type, 'reset_loop');
  // 正常中文文本不算乱码
  const w2 = new SerialWatch();
  w2.reset({ baud: 9600 });
  assert.strictEqual(w2.feedBytes(Buffer.from('温度=25.3℃ 湿度=60%\r\n'.repeat(4)), t).length, 0);
  // 无数据
  const w3 = new SerialWatch();
  w3.reset({ baud: 9600 });
  w3.openedAt = t;
  assert.strictEqual(w3.tick(t + 3000).length, 0);
  assert.strictEqual(w3.tick(t + 5500)[0].type, 'silence');
});

test('MAP 分析：Flash/RAM 占用、栈、最大的变量、printf 体积提示；GCC 格式明确拒绝', () => {
  const r = mapfile.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'keil-ac5.map'), 'latin1'));
  assert.strictEqual(r.summary.flash.used, 0xf400);
  assert.strictEqual(r.summary.flash.max, 0x10000);
  assert.strictEqual(r.summary.flash.pct, 95.3);
  assert.strictEqual(r.summary.ram.used, 0x1618);
  assert.strictEqual(r.stack.size, 0x200);
  assert.strictEqual(r.objects[0].name, 'oled.o');
  assert.strictEqual(r.symbols.data[0].name, 'g_frame_buf');
  assert.strictEqual(r.libraries.code, 4800);
  assert.ok(r.tips.some((t) => /Flash 已用 95\.3%/.test(t.msg)));
  assert.ok(r.tips.some((t) => /栈只有 512/.test(t.msg)));
  assert.throws(() => mapfile.parse('Memory Configuration\n\nName Origin Length\n.text 0x08000000'), /GCC/);
  const dir = tmp();
  W(dir, 'Listings/app.map', fs.readFileSync(path.join(__dirname, 'fixtures', 'keil-ac5.map')));
  const a = mapfile.analyze(dir);
  assert.ok(a.ok);
  assert.strictEqual(a.file, path.join('Listings', 'app.map'));
  assert.ok(!mapfile.analyze(tmp()).ok);
});

function keilProject(dir, { define = 'USE_STDPERIPH_DRIVER,STM32F10X_HD', startup = 'startup_stm32f10x_hd.s', missing = true } = {}) {
  W(dir, 'Project/app.uvprojx', `<?xml version="1.0"?><Project><Targets><Target><TargetName>Target 1</TargetName><TargetOption><TargetCommonOption><Device>STM32F103C8</Device><OutputDirectory>.\\Objects\\</OutputDirectory><CreateHexFile>0</CreateHexFile></TargetCommonOption>
    <TargetArmAds><ArmAdsMisc><useUlib>1</useUlib></ArmAdsMisc><Cads><VariousControls><Define>${define}</Define><IncludePath>..\\User;..\\Library\\inc;..\\NotThere</IncludePath></VariousControls></Cads></TargetArmAds><uAC6>0</uAC6></TargetOption>
    <Groups><Group><GroupName>User</GroupName><Files>
      <File><FileName>main.c</FileName><FileType>1</FileType><FilePath>..\\User\\main.c</FilePath></File>
      <File><FileName>usart.c</FileName><FileType>1</FileType><FilePath>..\\User\\usart.c</FilePath></File>
      ${missing ? '<File><FileName>oled.c</FileName><FileType>1</FileType><FilePath>..\\Hardware\\oled.c</FilePath></File>' : ''}
      <File><FileName>${startup}</FileName><FileType>2</FileType><FilePath>..\\Start\\${startup}</FilePath></File>
      <File><FileName>stm32f10x_gpio.c</FileName><FileType>1</FileType><FilePath>..\\Library\\src\\stm32f10x_gpio.c</FilePath></File>
    </Files></Group></Groups></Target></Targets></Project>`);
  W(dir, `Start/${startup}`, 'Stack_Size EQU 0x400\n__Vectors DCD __initial_sp\n DCD Reset_Handler\n DCD HardFault_Handler\n DCD SysTick_Handler\n DCD USART1_IRQHandler\n DCD USART2_IRQHandler\n DCD TIM2_IRQHandler\n');
  W(dir, 'User/main.c', `#include "stm32f10x.h"
int main(void) {
  RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOA | RCC_APB2Periph_USART1, ENABLE);
  GPIO_Init(GPIOA, &g);
  USART_Init(USART1, &u);
  TIM_TimeBaseInit(TIM2, &t);  // TIM2 没开时钟
  while (1) {}
}
void TIM2_IRQHandler(void) { }
`);
  W(dir, 'User/usart.c', `#include "stm32f10x.h"
void uart_init(void) {
  RCC_APB1PeriphClockCmd(RCC_APB1Periph_USART2, ENABLE);
  USART_Init(USART2, &u);
  USART_ITConfig(USART2, USART_IT_RXNE, ENABLE);
  NVIC_InitStructure.NVIC_IRQChannel = USART2_IRQn;
  NVIC_Init(&NVIC_InitStructure);
  USART_ITConfig(USART1, USART_IT_RXNE, ENABLE);
}
void USART2_IRQHandle(void) { }
void USART1_IRQhandler(void) { }
`);
  W(dir, 'Library/inc/stm32f10x_gpio.h', '');
  W(dir, 'Library/src/stm32f10x_gpio.c', 'void GPIO_DeInit(void){ if (GPIOB) {} if (USART3) {} }');
}

test('工程体检：缺文件、头文件路径、容量宏 / 启动文件不匹配、时钟未开、中断名拼错、开了中断没写函数、NVIC 没开', () => {
  const dir = tmp();
  keilProject(dir);
  const r = health.check({ path: dir, mcu: 'STM32F103C8T6', wiring: [{ mcu_pin: 'PA9', device: 'USB-TTL', device_pin: 'RX' }] });
  const titles = r.items.map((i) => `${i.level}|${i.title}`);
  const has = (re) => titles.some((t) => re.test(t));
  assert.ok(has(/^error\|工程引用的文件不存在：oled\.c/), titles.join('\n'));
  assert.ok(has(/^warning\|头文件路径不存在：\.\.\\NotThere/));
  assert.ok(has(/^error\|容量宏 STM32F10X_HD 和芯片不匹配/));
  assert.ok(has(/^error\|启动文件 startup_stm32f10x_hd\.s 和芯片不匹配/));
  assert.ok(has(/^warning\|用到了 TIM2，但没找到它的时钟使能/));
  assert.ok(!has(/用到了 GPIOB|用到了 USART3/), '厂商库文件不参与扫描');
  assert.ok(!has(/用到了 USART1，但没找到/));
  const usart2 = r.items.find((i) => /开启了 USART2 中断，但没有写 USART2_IRQHandler/.test(i.title));
  assert.ok(usart2 && /USART2_IRQHandle（/.test(usart2.detail), '指出了拼错的函数名');
  assert.ok(has(/^error\|中断函数名 USART1_IRQhandler 不在中断向量表里/));
  assert.ok(has(/^warning\|打开了 USART1 的 USART_IT_RXNE 中断，但没找到 NVIC 使能/));
  assert.ok(!has(/打开了 USART2 的/), 'USART2 已经开了 NVIC');
  assert.ok(has(/^info\|没有勾选生成 HEX/));
  assert.ok(has(/^info\|工程使用 ARM Compiler 5/));
  assert.strictEqual(r.items[0].level, 'error', '错误排在前面');
  assert.deepStrictEqual(r.resources.irqs, ['USART2']);
  // 修好后没有工程配置错误
  const ok = tmp();
  keilProject(ok, { define: 'USE_STDPERIPH_DRIVER,STM32F10X_MD', startup: 'startup_stm32f10x_md.s', missing: false });
  const r2 = health.check({ path: ok, mcu: 'STM32F103C8T6', wiring: [] });
  assert.ok(!r2.items.some((i) => i.category === '工程配置' && i.level === 'error'), JSON.stringify(r2.items.filter((i) => i.category === '工程配置')));
});

/** 构造一份典型寄存器值：72MHz（HSE 8MHz × 9），GPIOA/USART1 时钟开，PA9 复用推挽，USART1 115200 */
function goodVals() {
  const cfgr = (2 << 2) | (1 << 16) | (7 << 18) | (4 << 8); // SWS=PLL, PLLSRC=HSE, MUL=9, PPRE1=/2
  return {
    DBGMCU_IDCODE: [0x20036410],
    RCC: [0x03035a83, cfgr, 0, 0, 0, 0x14, (1 << 2) | (1 << 14), 0],
    SCB_FAULT: [0, 0, 0, 0, 0],
    GPIOA: [0x44444444, 0x444444b4, 0x00000200, 0], // PA9: MODE=11 CNF=10 → 复用推挽 50MHz
    USART1: [625, 0x200c, 0, 0],                      // BRR CR1 CR2 CR3：72MHz / 625 = 115200（不读 SR / DR）
    USART2: [0, 0, 0, 0], USART3: [0, 0, 0, 0],
  };
}

test('寄存器解读：主频、芯片 ID、引脚模式、实际波特率', () => {
  const r = regs.interpret(goodVals(), { mcu: 'STM32F103C8T6', wiring: [{ mcu_pin: 'PA9', device: 'USB-TTL', device_pin: 'RX' }] }, { baud: 115200 });
  assert.strictEqual(r.data.clock.sys, 72e6);
  assert.strictEqual(r.data.clock.pclk1, 36e6);
  assert.match(r.data.idcode.name, /中容量/);
  assert.match(r.data.gpio[0].mode, /复用推挽输出 50MHz/);
  assert.strictEqual(r.data.usart[0].baud, 115200);
  assert.ok(!r.findings.some((f) => f.level === 'error'), JSON.stringify(r.findings));
});

test('寄存器解读：HSI 未切换导致波特率不对、引脚模式错误、GPIO 时钟没开、HardFault', () => {
  const v = goodVals();
  v.RCC[1] = 0;                      // 还在 HSI 8MHz
  v.USART1[0] = 625;                 // 按 72MHz 算的 BRR → 实际 12800
  v.GPIOA[1] = 0x44444434;           // PA9 推挽输出（不是复用）
  v.SCB_FAULT = [0x00008200, 0x40000000, 0, 0, 0x20005000];
  let r = regs.interpret(v, { mcu: 'STM32F103C8T6', wiring: [{ mcu_pin: 'PA9', device: 'USB-TTL', device_pin: 'RX' }] }, { baud: 115200 });
  const t = r.findings.map((f) => f.level + '|' + f.title).join('\n');
  assert.match(t, /warning\|系统时钟还在用内部 HSI/);
  assert.match(t, /error\|USART1 按寄存器推算的波特率约 12800/);
  assert.match(t, /warning\|PA9 接的是 USB-TTL\.RX.*推挽输出/);
  assert.match(t, /error\|发生过硬件错误/);
  assert.ok(r.data.fault.decoded.some((x) => /PRECISERR.*0x20005000/.test(x)));
  assert.ok(r.data.fault.decoded.some((x) => /FORCED/.test(x)));
  v.RCC[6] = 1 << 14;               // GPIOA 时钟关闭
  r = regs.interpret(v, { wiring: [{ mcu_pin: 'PA9', device: 'USB-TTL', device_pin: 'RX' }] });
  assert.ok(r.findings.some((f) => /GPIOA 时钟没有打开/.test(f.title)));
});

test('调试器：解析 pyOCD / OpenOCD 输出；没有工具 / 连不上时给出可操作的提示', async () => {
  const d = parseHexDump('e0042000:  20036410    |.d. |\n0x40021000: 03035a83 001d0400 00000000\n');
  assert.strictEqual(d.get(0xe0042000), 0x20036410);
  assert.strictEqual(d.get(0x40021004), 0x001d0400);
  // 伪造 pyocd：按请求的地址返回 goodVals
  const vals = goodVals();
  const plan = regs.plan();
  const fake = async (cmd, args) => {
    if (args[0] === 'json') return { ok: true, out: JSON.stringify({ boards: [{ unique_id: '066DFF', product_name: 'STM32 STLink' }] }), err: '' };
    let out = '';
    for (let i = 0; i < args.length; i++) {
      if (args[i] !== '-c') continue;
      const m = args[i + 1].match(/read32 0x([0-9a-f]+) (\d+)/);
      const blk = plan.find((b) => b[1] === parseInt(m[1], 16));
      const words = vals[blk[0]] || Array(blk[2]).fill(0);
      out += `${blk[1].toString(16).padStart(8, '0')}:  ${words.map((x) => x.toString(16).padStart(8, '0')).join(' ')}\n`;
    }
    return { ok: true, out, err: '' };
  };
  const p = new Probe({ runner: fake });
  p.tool = { name: 'pyocd', path: 'pyocd' };
  const snap = await p.snapshot({ mcu: 'STM32F103C8T6', wiring: [] }, { baud: 115200 });
  assert.strictEqual(snap.source, 'device_measured');
  assert.strictEqual(snap.data.clock.sys, 72e6);
  assert.match(snap.mode, /不发送复位 \/ 暂停 \/ 写入命令/);
  assert.match(snap.mode, /未经真机验证/);
  const bad = new Probe({ runner: async () => ({ ok: false, out: '', err: 'No connected debug probes' }) });
  bad.tool = { name: 'pyocd', path: 'pyocd' };
  await assert.rejects(bad.snapshot({}), /没有连接到调试器/);
  const bad2 = new Probe({ runner: async () => ({ ok: false, out: '', err: 'Error: Failed to connect to target' }) });
  bad2.tool = { name: 'openocd', path: 'openocd' };
  await assert.rejects(bad2.snapshot({}), /连不上芯片.*PA13\/PA14/);
});

test('读取白名单：不读有读副作用的寄存器（SysTick CTRL、USART SR/DR、I2C SR1/SR2/DR）', () => {
  const plan = regs.plan();
  const covers = (addr) => plan.some(([, a, n]) => addr >= a && addr < a + n * 4);
  assert.ok(!covers(0xe000e010), 'SysTick CTRL');
  assert.ok(covers(0xe000e014) && covers(0xe000e018), 'SysTick LOAD / VAL');
  for (const b of [0x40013800, 0x40004400, 0x40004800]) { assert.ok(!covers(b), 'USART SR'); assert.ok(!covers(b + 4), 'USART DR'); assert.ok(covers(b + 8), 'USART BRR'); }
  for (const b of [0x40005400, 0x40005800]) for (const off of [0x10, 0x14, 0x18]) assert.ok(!covers(b + off), 'I2C DR/SR1/SR2 @' + off);
  for (const b of Object.values(regs.TIM_BASE)) { assert.ok(!covers(b + 0x14), 'TIM EGR'); assert.ok(covers(b + 0x28) && covers(b + 0x2c), 'TIM PSC/ARR'); }
  assert.ok(regs.NOT_READ.length >= 4);
  const r = regs.interpret(goodVals(), {});
  assert.ok(r.data.blocks.find((b) => b.name === 'USART1').status === 'ok');
  assert.ok(r.data.blocks.find((b) => b.name === 'TIM3').status === 'unreadable');
});

test('TIM / PWM：PSC、ARR、CCR 推算频率与占空比；APB1 分频时定时器时钟 ×2；TIM1 MOE 未开报错', () => {
  const v = goodVals();
  v.RCC[7] = 1 << 1;                                   // TIM3 时钟
  v.RCC[6] |= 1 << 11;                                 // TIM1 时钟
  // TIM3：PSC=71 ARR=999 CH1 PWM1 CCR1=250 → 72MHz/72/1000 = 1kHz，25%
  v.TIM3 = [0x1, 0, 0, 0, 0];
  v.TIM3_C = [0x68, 0, 0x1, 0, 71, 999, 0, 250, 0, 0, 0, 0];
  // TIM1：同样配置但 BDTR.MOE=0
  v.TIM1 = [0x1, 0, 0, 0, 0];
  v.TIM1_C = [0x68, 0, 0x1, 0, 71, 999, 0, 500, 0, 0, 0, 0];
  const r = regs.interpret(v, {});
  const t3 = r.data.timers.find((t) => t.name === 'TIM3');
  assert.strictEqual(t3.timer_clock_hz, 72e6, 'APB1=36MHz 分频 2 → 定时器 72MHz');
  assert.strictEqual(t3.pwm_freq_hz, 1000);
  assert.strictEqual(t3.channels[0].duty_high_pct, 25);
  assert.match(t3.note, /不是实际测量/);
  const t1 = r.data.timers.find((t) => t.name === 'TIM1');
  assert.strictEqual(t1.timer_clock_hz, 72e6, 'APB2 不分频 → 定时器 = PCLK2');
  assert.strictEqual(t1.channels[0].duty_high_pct, 50);
  const t = r.findings.map((f) => f.level + '|' + f.title).join('\n');
  assert.match(t, /info\|TIM3 输出 PWM：约 1\.00 kHz，CH1 占空比约 25%/);
  assert.match(t, /error\|TIM1 是高级定时器，主输出 MOE 没有打开/);
  // 通道开了但计数器没启动；PWM 模式 2 + 低电平有效
  v.TIM3 = [0, 0, 0, 0, 0];
  v.TIM3_C = [0x78, 0, 0x3, 0, 71, 999, 0, 250, 0, 0, 0, 0];
  const r2 = regs.interpret(v, {});
  assert.ok(r2.findings.some((f) => /TIM3 通道已使能，但计数器没有启动/.test(f.title)));
  assert.strictEqual(r2.data.timers.find((x) => x.name === 'TIM3').channels[0].duty_high_pct, 25, 'PWM2 取反 + 低有效再取反');
});
