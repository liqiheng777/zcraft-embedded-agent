'use strict';
/**
 * 官方例程库（1.15.0，改造计划第 4 条）
 *
 * 例程来自 ST 在 GitHub 发布的 STM32Cube 固件包（F0 / F1 / F4 / G0 的 Examples 和 Examples_LL），以"官方例程库"适配包分发
 * （zcraft-pack-examples-<版本>.7z，约 0.5 MB，解压后约 25 MB）。AI 写驱动前先检索最接近的官方例程：
 *   - 已有工程：读例程的做法（初始化顺序、时钟、中断、HAL / LL 调用），按用户的引脚和需求改写进工程；
 *   - 空工程：把例程复制进来作为起点，先编译、烧录跑通，再逐步改成用户要的功能。
 * GD32 的官方例程只在 GigaDevice 官网发布，暂不收录；GD32F10x 可以参考 STM32F1 例程的思路，但寄存器和库函数不同，不能直接套用。
 */
const fs = require('fs');
const path = require('path');

/** 中文 / 口语关键词 → 例程里用的英文外设和功能词 */
const SYNONYMS = [
  [/串口|uart|usart|printf|打印|收发/i, ['UART', 'USART', 'LPUART', 'Printf', 'Communication']],
  [/定时器|计时|timer|tim\b/i, ['TIM', 'TimeBase']],
  [/pwm|呼吸灯|占空比|舵机|电机调速/i, ['PWM', 'TIM', 'PWMOutput']],
  [/输入捕获|测频|测脉宽|捕获/i, ['InputCapture', 'TIM', 'PWMInput']],
  [/编码器/i, ['Encoder', 'TIM']],
  [/led|闪烁|翻转|点灯|gpio|io口/i, ['GPIO', 'IOToggle', 'Toggle']],
  [/按键|外部中断|exti|按钮/i, ['EXTI', 'GPIO', 'EXTI_ConfigLine', 'EXTI_ToggleLedOnIT']],
  [/中断/i, ['IT', 'EXTI', 'NVIC']],
  [/adc|模数|采样|电压测量|模拟输入/i, ['ADC', 'AnalogWatchdog', 'SingleConversion', 'ContinuousConversion']],
  [/温度传感器|内部温度|芯片温度/i, ['TemperatureSensor', 'ADC']],
  [/dac|数模|模拟输出/i, ['DAC']],
  [/i2c|iic|eeprom|oled|mpu6050|传感器/i, ['I2C']],
  [/spi|flash芯片|w25q|屏幕|lcd|tft/i, ['SPI']],
  [/dma/i, ['DMA']],
  [/看门狗|watchdog|复位/i, ['IWDG', 'WWDG']],
  [/低功耗|睡眠|停机|待机|sleep|stop|standby/i, ['PWR', 'Sleep', 'Stop', 'Standby', 'LowPower']],
  [/rtc|实时时钟|日历|闹钟/i, ['RTC', 'Calendar', 'Alarm']],
  [/时钟|主频|晶振|pll|hse|hsi/i, ['RCC', 'ClockConfig', 'UTILS', 'HSE', 'PLL']],
  [/内部flash|flash读写|擦除|写保护|掉电保存/i, ['FLASH', 'EraseProgram', 'WriteProtection']],
  [/crc|校验/i, ['CRC']],
  [/can|汽车总线/i, ['CAN', 'FDCAN']],
  [/延时|systick|滴答/i, ['SysTick', 'TimeBase', 'HAL']],
  [/比较器/i, ['COMP']],
  [/随机数/i, ['RNG']],
];

function familyOf(mcu) {
  const m = String(mcu || '').toUpperCase().replace(/\s+/g, '');
  let r = /^(?:STM32)?(F0|F1|F4|G0)/.exec(m.replace(/^STM32/, ''));
  if (r) return { family: r[1], exact: true };
  r = /^(?:STM32)?F(\d)/.exec(m.replace(/^STM32/, ''));
  if (/^STM32F10|^F10/.test(m)) return { family: 'F1', exact: true };
  if (/^GD32F1/.test(m)) return { family: 'F1', exact: false, note: 'GD32F10x 没有收录官方例程，下面是 STM32F1 的例程：外设思路相通，但 GD32 的寄存器和库函数（gpio_init、usart_baudrate_set 等）不同，只参考流程，不要照抄函数调用。' };
  if (/^GD32F3/.test(m)) return { family: 'F1', exact: false, note: 'GD32F30x 没有收录官方例程，下面是 STM32F1 的例程，只参考流程，函数要按 GD32 标准库改写。' };
  if (/^GD32F4/.test(m)) return { family: 'F4', exact: false, note: 'GD32F4xx 没有收录官方例程，下面是 STM32F4 的例程，只参考流程，函数要按 GD32 标准库改写。' };
  void r;
  return null;
}

class ExampleLib {
  constructor(dir) {
    this.dir = dir;
    this.root = dir ? path.join(dir, 'examples') : '';
    this.data = null;
  }

  ok() { return !!this.root && fs.existsSync(path.join(this.root, 'index.json')); }

  load() {
    if (!this.data) this.data = JSON.parse(fs.readFileSync(path.join(this.root, 'index.json'), 'utf8'));
    return this.data;
  }

  get(id) { return this.load().examples.find((e) => e.id === id) || null; }

  /** 检索：返回按相关度排序的例程（含得分理由） */
  search(query, { mcu = '', family = '', api = '', limit = 8 } = {}) {
    const d = this.load();
    const fam = family ? { family: family.toUpperCase(), exact: true } : familyOf(mcu);
    const q = String(query || '');
    const words = new Set(q.split(/[\s,，;；/、]+/).map((w) => w.trim()).filter((w) => w.length >= 2));
    for (const [re, add] of SYNONYMS) if (re.test(q)) add.forEach((w) => words.add(w));
    const terms = [...words].map((w) => w.toLowerCase());
    const scored = [];
    for (const e of d.examples) {
      if (fam && e.family !== fam.family) continue;
      if (api && e.api !== api.toUpperCase()) continue;
      const name = e.name.toLowerCase(), cat = e.category.toLowerCase();
      const nameParts = name.split('_');
      const desc = (e.title + ' ' + e.desc).toLowerCase();
      let s = 0;
      for (const t of terms) {
        if (cat === t) s += 6;
        if (nameParts.includes(t)) s += 5;
        else if (name.includes(t)) s += 3;
        if (e.periph.some((p) => p.toLowerCase() === t)) s += 2;
        if (desc.includes(t)) s += 1;
      }
      if (!s) continue;
      if (!e.bsp) s += 6;               // 不依赖开发板 BSP（Nucleo / Discovery 板级驱动）的例程可以直接编译运行
      scored.push({ e, s });
    }
    scored.sort((a, b) => b.s - a.s || a.e.id.localeCompare(b.e.id));
    return { family: fam, results: scored.slice(0, limit).map(({ e, s }) => ({ id: e.id, score: s, api: e.api, category: e.category, name: e.name, title: e.title, board: e.board, chip: e.chip, uses_board_bsp: e.bsp, summary: e.desc.replace(/@note[\s\S]*/i, '').replace(/\s+/g, ' ').trim().slice(0, 260) })), total: scored.length };
  }

  /** 读例程：说明 + 文件列表 + 指定文件（默认 main.c）内容 */
  read(id, file) {
    const e = this.get(id);
    if (!e) throw new Error('没有这个例程：' + id + '（id 用 example_search 结果里的）');
    const dir = path.join(this.root, ...e.id.split('/'));
    const want = file || e.files.find((f) => /(^|\/)main\.c$/.test(f));
    if (want && !e.files.includes(want)) throw new Error('例程里没有这个文件：' + want + '。文件列表：' + e.files.join('、'));
    let content = '';
    if (want) {
      content = fs.readFileSync(path.join(dir, ...want.split('/')), 'utf8');
      content = stripBanner(content);
    }
    const src = this.load().sources.find((s) => s.family === e.family) || {};
    return {
      id: e.id, title: e.title, api: e.api, board: e.board, chip: e.chip, also_on: e.boards.slice(1),
      source: `${src.package || ''} ${src.version || ''}（ST 官方，BSD-3-Clause）`.trim(),
      description: e.desc, hardware: e.hardware, files: e.files, uses_board_bsp: e.bsp, peripherals: e.periph,
      file: want || '', content: content.length > 24000 ? content.slice(0, 24000) + '\n/* …… 文件较长，后面省略 …… */' : content,
    };
  }

  /**
   * 把例程复制进项目作为起点（只用于还没有 C 源文件的空工程），保持例程的 Src / Inc 结构，
   * 另外写一份 EXAMPLE_SOURCE.txt 说明来源和许可。返回复制的文件。
   */
  copyInto(id, root) {
    const e = this.get(id);
    if (!e) throw new Error('没有这个例程：' + id);
    if (e.bsp) {
      const alt = this.load().examples.filter((x) => x.family === e.family && x.category === e.category && !x.bsp).slice(0, 5).map((x) => x.id);
      const err = new Error(`这个例程用了 ST 开发板（${e.board}）的板级驱动 BSP，例程库里不带 BSP，复制过来编译不了。可以用 example_read 参考它的写法；要直接跑通，换一个不依赖 BSP 的例程${alt.length ? '：' + alt.join('、') : ''}。`);
      err.code = 'needs_bsp';
      throw err;
    }
    const existing = listC(root);
    if (existing.length) {
      const err = new Error(`项目里已经有 ${existing.length} 个 C 源文件（如 ${existing.slice(0, 3).join('、')}），不能把例程复制进来覆盖或混在一起。已有工程请用 example_read 参考例程写法，再修改工程里的代码。`);
      err.code = 'not_empty';
      throw err;
    }
    const dir = path.join(this.root, ...e.id.split('/'));
    const copied = [];
    for (const f of e.files) {
      if (/readme\.txt$/i.test(f)) continue;
      const dst = path.join(root, ...f.split('/'));
      if (fs.existsSync(dst)) continue;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(dir, ...f.split('/')), dst);
      copied.push(f);
    }
    const src = this.load().sources.find((s) => s.family === e.family) || {};
    fs.writeFileSync(path.join(root, 'EXAMPLE_SOURCE.txt'), [
      `本工程以 ST 官方例程为起点：${e.id}（${e.title}）`,
      `来源：${src.package} ${src.version}，Projects/${e.board}/${e.api === 'HAL' ? 'Examples' : 'Examples_LL'}/${e.category}/${e.name}`,
      `原例程的开发板：${e.board}（${e.chip}）`,
      '许可：BSD-3-Clause，版权归 STMicroelectronics 所有，详见各文件头部和 STM32Cube 固件包的 LICENSE.md。',
      '',
    ].join('\r\n'));
    return { files: copied, readme: e.desc };
  }
}

function stripBanner(t) {
  // ST 文件头的版权声明很长，读给 AI 时压缩成一行（复制进工程时保留原样）
  return t.replace(/^\/\*\*[\s\S]{0,1600}?@attention[\s\S]{0,1200}?\*{10,}\s*\n\s*\*\/\s*\n?/, '/* (C) STMicroelectronics，BSD-3-Clause（文件头版权声明已省略） */\n');
}

function listC(root) {
  const out = [];
  const SKIP = /^(\.git|\.zcraft|node_modules|build|Objects|Listings|Debug|Release)$/i;
  const walk = (d, depth) => {
    if (depth > 6 || out.length > 20) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const x of ents) {
      if (SKIP.test(x.name) || x.name.startsWith('.')) continue;
      const p = path.join(d, x.name);
      if (x.isDirectory()) walk(p, depth + 1);
      else if (/\.(c|cpp)$/i.test(x.name)) out.push(path.relative(root, p).split(path.sep).join('/'));
    }
  };
  walk(root, 0);
  return out;
}

module.exports = { ExampleLib, familyOf, SYNONYMS, stripBanner };
