'use strict';
/**
 * 芯片生态适配层（研发总指令 V2.1 第 4 节）
 *
 * 每个生态声明自己的能力；能力的"实现状态"和"验证状态"分开记录，等级（L1–L5）只是汇总，
 * 不能掩盖某一项不支持。注册表只描述 ZCraft 真正写了代码的能力：没实现的一律 unsupported，
 * 工具调用时据此拒绝，而不是返回假的成功。
 *
 *   L1 通用 AI 与项目支持（对话、改代码、项目记忆、文档、计算器、串口助手）——所有芯片都有
 *   L2 知识资源（内置芯片资料 / 模块资料）
 *   L3 工程工具链（编译、下载）
 *   L4 硬件感知（经调试器读取芯片状态）
 *   L5 深度诊断（寄存器解读、专项诊断规则、引脚规划）
 *
 * implemented：代码已实现；partial：只覆盖一部分；unsupported：没有实现
 * verified：none 未测试 / simulated 只在模拟环境测试 / real 真实环境验证通过
 * 不依赖 Electron，便于单元测试。
 */
const fs = require('fs');
const path = require('path');

const U = (note) => ({ status: 'unsupported', verified: 'none', note });
const GENERAL = {
  chat: { status: 'implemented', verified: 'simulated', note: '对话、读写代码、项目记忆、文档阅读、计算器（通用）' },
  serial: { status: 'implemented', verified: 'simulated', note: '串口助手、串口验证、波形统计（与芯片无关，需要 USB 转串口）' },
};
const KEIL_BUILD = { status: 'implemented', verified: 'none', backend: 'keil', needs: ['keil-mdk'], note: '调用 Keil UV4 命令行编译，解析报错（未在真实 Keil 上验证）' };
const KEIL_FLASH = { status: 'implemented', verified: 'none', backend: 'keil', needs: ['keil-mdk'], note: '调用 Keil UV4 -f，使用工程里配置的下载器（未在真实 Keil 上验证）' };

const ECOSYSTEMS = [
  {
    id: 'stm32f1', name: 'STM32F1', vendor: 'ST', match: /^STM32F10[0-7]/i,
    caps: {
      ...GENERAL,
      knowledge: { status: 'implemented', verified: 'simulated', note: '内置 STM32F103C8 / RC / ZE 资料（未逐项核对）' },
      // 1.7.0：Keil 之外增加 GCC + pyOCD 路线（任一可用即可）。GCC 编译已在 Linux 上用真实 arm-none-eabi-gcc 验证；pyOCD 下载只用模拟测试过
      build: { ...KEIL_BUILD, backend: 'keil|gcc', needs: ['keil-mdk|arm-gcc'], note: 'Keil 命令行编译，或内置 GNU Arm GCC 14.2（安装时自带，带官方 CMSIS / HAL；已在 Linux 上用同版本 GCC 真实编译验证，Windows 版未实测）' },
      flash: { ...KEIL_FLASH, backend: 'keil|openocd|pyocd', needs: ['keil-mdk|openocd|pyocd'], note: 'Keil 下载，或内置 OpenOCD（安装时自带）/ pyOCD 下载 + ST-Link（OpenOCD 只用虚拟开发板和模拟 OpenOCD 测试过，未接真实调试器）' },
      probe_read: { status: 'partial', verified: 'simulated', backend: 'pyocd|openocd', needs: ['pyocd|openocd'], note: '只读快照，固定白名单寄存器；只用模拟 pyOCD 测试过' },
      regs_decode: { status: 'partial', verified: 'simulated', note: 'RCC / GPIO / AFIO / USART / I2C / TIM / SysTick / Fault 解读，依据 RM0008，未用 SVD 逐项核对' },
      clock_calc: { status: 'implemented', verified: 'simulated', note: '时钟树计算（F101/F102/F103）' },
      pin_plan: { status: 'partial', verified: 'simulated', note: '只支持 STM32F103C8T6（LQFP48）' },
      diag_rules: { status: 'partial', verified: 'simulated', note: '工程体检、MAP 分析（armlink）、串口异常、软硬件一致性' },
      templates: { status: 'partial', verified: 'none', note: '候选模板，未经 Keil 编译验证' },
      drivers: { status: 'partial', verified: 'none', note: '15 个驱动只做过主机语法检查' },
    },
  },
  {
    id: 'stm32', name: 'STM32（F1 以外的系列）', vendor: 'ST', match: /^STM32/i,
    caps: {
      ...GENERAL,
      knowledge: { status: 'partial', verified: 'none', note: '内置 F030 / G030 / F401 / F407 / F411 / H743 资料，其余系列没有' },
      // 1.11.0：F0 / F4 / G0 增加内置 GCC 路线（芯片适配包按需下载）；其他系列（H7 / L4 等）仍需 Keil
      build: { ...KEIL_BUILD, backend: 'keil|gcc', needs: ['keil-mdk|arm-gcc'], note: 'Keil 编译，或内置 GCC + 芯片适配包（F0 / F4 / G0：ST 官方 CMSIS / HAL，Linux 上用真实 GCC 编译验证；H7 / L4 等其他系列仍需 Keil）' },
      flash: { ...KEIL_FLASH, backend: 'keil|openocd', needs: ['keil-mdk|openocd'], note: 'Keil 下载，或内置 OpenOCD（stm32f0x / f4x / g0x 配置；未接真实调试器验证）' },
      probe_read: U('寄存器快照的地址表只适配了 STM32F1，其他系列暂不支持（避免读错地址）'),
      regs_decode: U('未适配'), clock_calc: U('时钟树计算只支持 F1'), pin_plan: U('引脚规划只支持 F103C8T6'),
      diag_rules: { status: 'partial', verified: 'simulated', note: '工程体检、MAP 分析（armlink）、串口异常' },
      templates: U('没有模板'), drivers: { status: 'partial', verified: 'none', note: '驱动只做过主机语法检查' },
    },
  },
  {
    id: 'gd32', name: 'GD32', vendor: 'GigaDevice', match: /^GD32/i,
    caps: {
      ...GENERAL,
      knowledge: { status: 'partial', verified: 'none', note: '内置 GD32F103 资料' },
      build: { ...KEIL_BUILD, backend: 'keil|gcc', needs: ['keil-mdk|arm-gcc'], note: 'Keil 编译，或内置 GCC + GD32 适配包（F10x / F30x / F4xx 标准库，Linux 上用真实 GCC 编译验证）' },
      flash: { ...KEIL_FLASH, backend: 'keil|openocd', needs: ['keil-mdk|openocd'], note: 'Keil 下载，或内置 OpenOCD（按 STM32F1 / F4 驱动放宽 IDCODE；F4xx 属试验性；未接真实调试器验证）' },
      probe_read: U('GD32F10x 与 STM32F1 寄存器大体兼容，但未逐项核对，暂不启用寄存器快照'),
      regs_decode: U('未核对'), clock_calc: U('时钟上限与 STM32F1 不同，暂不提供'), pin_plan: U('未适配'),
      diag_rules: { status: 'partial', verified: 'simulated', note: '工程体检、MAP 分析（armlink）、串口异常' },
      templates: U('没有模板'), drivers: { status: 'partial', verified: 'none', note: '驱动只做过主机语法检查' },
    },
  },
  {
    id: 'ch32', name: 'CH32（沁恒）', vendor: 'WCH', match: /^CH32/i,
    caps: {
      ...GENERAL,
      knowledge: { status: 'partial', verified: 'none', note: '内置 CH32V003 / CH32V203 资料' },
      build: U('CH32V（RISC-V）通常用 MounRiver Studio，ZCraft 暂未对接；CH32F 可在 Keil 中开发'),
      flash: U('WCH-Link 下载暂未对接'), probe_read: U('未适配'), regs_decode: U('未适配'),
      clock_calc: U('未适配'), pin_plan: U('未适配'), diag_rules: U('未适配'), templates: U('没有模板'), drivers: U('未适配'),
    },
  },
  {
    id: 'c51', name: '51 单片机（STC / AT89 等）', vendor: 'STC 等', match: /^(STC|IAP1[25]|AT89|N76|MS51|8051|W78)/i,
    caps: {
      ...GENERAL,
      knowledge: { status: 'partial', verified: 'none', note: '内置 STC89C52 / STC12C5A60S2 / STC15F2K60S2 / STC8A / STC8H 资料' },
      build: { status: 'implemented', verified: 'simulated', backend: 'keil|sdcc', needs: [], note: 'Keil C51，或 51 适配包里的 SDCC（自动兼容 Keil 写法；Linux 上用真实 SDCC 编译验证）' },
      flash: { status: 'implemented', verified: 'simulated', backend: 'stcgal', needs: [], note: 'STC 系列：51 适配包里的 stcgal 串口下载（需要冷启动；只用模拟测试过）。AT89 需要编程器，不支持' },
      probe_read: U('51 单片机没有 SWD 调试口'), regs_decode: U('未适配'), clock_calc: U('未适配'), pin_plan: U('未适配'),
      diag_rules: { status: 'partial', verified: 'simulated', note: 'C51 编译报错解析、串口异常' },
      templates: U('没有模板'), drivers: { status: 'partial', verified: 'none', note: '部分驱动带 C51 分支，只做过主机语法检查' },
    },
  },
  {
    id: 'esp32', name: 'ESP32 / ESP8266', vendor: 'Espressif', match: /^ESP(32|8266)|^ESP-?(WROOM|01|12)/i,
    caps: {
      ...GENERAL,
      knowledge: { status: 'partial', verified: 'none', note: '内置 ESP32 / WROVER / ESP32-CAM / S2 / S3 / C3 / C6 / ESP8266 资料' },
      build: { status: 'implemented', verified: 'simulated', backend: 'arduino', needs: [], note: 'ESP32 / S3 / C3（Arduino 框架）：ESP32 适配包或已装的 Arduino IDE；Linux 上用真实工具链编译验证。ESP-IDF 工程、ESP8266 暂不支持' },
      flash: { status: 'implemented', verified: 'simulated', backend: 'esptool', needs: [], note: 'esptool 串口上传（未接真实开发板验证）' }, probe_read: U('未适配'), regs_decode: U('未适配'), clock_calc: U('未适配'),
      pin_plan: U('未适配'), diag_rules: U('未适配（串口异常监测可用）'), templates: U('没有模板'), drivers: U('内置驱动没有 ESP 分支'),
    },
  },
  {
    id: 'arduino', name: 'Arduino（AVR 等）', vendor: 'Arduino', match: /^(ATMEGA|ATTINY|ARDUINO)/i,
    caps: {
      ...GENERAL,
      knowledge: { status: 'partial', verified: 'none', note: '内置 ATmega328P / ATmega2560 资料' },
      build: { status: 'implemented', verified: 'simulated', backend: 'arduino', needs: [], note: 'Uno / Nano / Mega 2560：Arduino 适配包或已装的 Arduino IDE；Linux 上用真实工具链编译验证' },
      flash: { status: 'implemented', verified: 'simulated', backend: 'avrdude', needs: [], note: 'avrdude 串口上传（未接真实开发板验证）' },
      probe_read: U('未适配'), regs_decode: U('未适配'), clock_calc: U('未适配'), pin_plan: U('未适配'), diag_rules: U('未适配'),
      templates: U('没有模板'), drivers: U('内置驱动没有 Arduino 分支'),
    },
  },
  { id: 'rp2040', name: 'RP2040 / RP2350', vendor: 'Raspberry Pi', match: /^RP2(040|350)/i, kb: 'RP2040' },
  { id: 'nrf', name: 'nRF5x', vendor: 'Nordic', match: /^NRF5/i, kb: 'nRF52840' },
  { id: 'msp430', name: 'MSP430', vendor: 'TI', match: /^MSP430/i, kb: 'MSP430G2553' },
  { id: 'nxp', name: 'NXP（LPC / Kinetis / i.MX RT / S32K）', vendor: 'NXP', match: /^(LPC\d|MK[LEVW]\d|MIMXRT|IMXRT|S32K)/i },
  { id: 'c2000', name: 'TI C2000', vendor: 'TI', match: /^(TMS320F28|F28\d{3})/i },
  { id: 'generic', name: '其他 / 未知芯片', vendor: '', match: /.*/ },
];
// 只有通用能力的生态：其余能力统一标为不支持
for (const e of ECOSYSTEMS) {
  if (e.caps) continue;
  e.caps = {
    ...GENERAL,
    knowledge: e.kb ? { status: 'partial', verified: 'none', note: `内置 ${e.kb} 资料（未逐项核对）` } : U('没有内置资料，可在文档阅读器中添加数据手册'),
    build: U('该生态的编译工具链暂未对接；请在官方 IDE 中编译下载，再回到 ZCraft 用串口验证'),
    flash: U('暂未对接'), probe_read: U('暂未对接'), regs_decode: U('暂未对接'), clock_calc: U('暂未对接'),
    pin_plan: U('暂未对接'), diag_rules: U('暂未对接'), templates: U('没有模板'), drivers: U('没有驱动'),
  };
}
// 1.13.0：在线调试（GDB）与 RTT 日志——STM32F0 / F1 / F4 / G0、GD32 走内置 GCC + OpenOCD / J-Link 路线
const DEBUG_CAP = { status: 'partial', verified: 'simulated', backend: 'gdb+openocd|jlink', needs: [], note: '断点、单步、变量、调用栈、崩溃定位（GCC 编译的 elf；用 QEMU 模拟的 Cortex-M4 验证过，未接真实调试器）' };
const RTT_CAP = { status: 'partial', verified: 'simulated', backend: 'openocd|jlink', needs: [], note: '通过调试器读取 RTT 输出（需要程序里有 zc_rtt / SEGGER RTT；只用模拟调试服务器测试过）' };
for (const e of ECOSYSTEMS) {
  const arm = ['stm32f1', 'stm32', 'gd32'].includes(e.id);
  e.caps.debug = arm ? (e.id === 'stm32' ? { ...DEBUG_CAP, note: DEBUG_CAP.note + '；F1 以外只支持 F0 / F4 / G0' } : DEBUG_CAP) : U('暂未对接在线调试；可以用芯片官方 IDE 调试，再回到 ZCraft 用串口验证');
  e.caps.rtt = arm ? RTT_CAP : U('暂未对接');
}

const CAP_NAMES = {
  chat: '对话 / 代码 / 项目记忆', serial: '串口助手与串口验证', knowledge: '内置芯片资料', build: '编译', flash: '下载', probe_read: '调试器读取芯片状态',
  regs_decode: '寄存器解读', clock_calc: '时钟树计算', pin_plan: '引脚规划', diag_rules: '专项诊断规则', templates: '工程模板', drivers: '驱动库',
  debug: '在线调试（断点 / 单步 / 崩溃定位）', rtt: 'RTT 日志（经调试器）',
};
const LEVEL_CAPS = { L1: ['chat', 'serial'], L2: ['knowledge'], L3: ['build', 'flash'], L4: ['probe_read', 'debug', 'rtt'], L5: ['regs_decode', 'diag_rules'] };

function byId(id) { return ECOSYSTEMS.find((e) => e.id === id) || null; }

/** 由芯片型号判断生态；型号为空或无法识别时返回 generic（L1 通用功能照常可用） */
function forMcu(mcu) {
  const m = String(mcu || '').trim().replace(/\s+/g, '');
  if (!m) return byId('generic');
  return ECOSYSTEMS.find((e) => e.match.test(m)) || byId('generic');
}

/** 等级：某一级的能力至少有一项已实现（含部分实现）才算达到；同时返回该级不支持的细项 */
function levels(eco) {
  const out = {};
  for (const [L, keys] of Object.entries(LEVEL_CAPS)) {
    const st = keys.map((k) => eco.caps[k] && eco.caps[k].status);
    out[L] = { reached: st.some((s) => s === 'implemented' || s === 'partial'), missing: keys.filter((k, i) => st[i] === 'unsupported').map((k) => CAP_NAMES[k]), caps: keys, real: keys.every((k) => !eco.caps[k] || eco.caps[k].status === 'unsupported' || eco.caps[k].verified === 'real') };
  }
  return out;
}

/**
 * 描述某个项目 / 芯片的实际能力。deps：依赖检测结果 { 组件ID: { found } }，用于判断"已实现但缺工具"。
 * 返回的 available：implemented/partial 且依赖满足；missing_deps：缺哪些组件。
 */
function describe(mcu, deps = {}) {
  const eco = forMcu(mcu);
  const caps = {};
  for (const [k, c] of Object.entries(eco.caps)) {
    const needs = c.needs || [];
    const missing = c.status === 'unsupported' ? [] : needs.filter((n) => !n.split('|').some((alt) => deps[alt] && deps[alt].found));
    caps[k] = { name: CAP_NAMES[k], ...c, available: c.status !== 'unsupported' && !missing.length, missing_deps: missing };
  }
  return { id: eco.id, name: eco.name, mcu: String(mcu || ''), unknown: eco.id === 'generic', levels: levels(eco), caps };
}

/** 生态不支持的工具：从 AI 可见工具中去掉，避免 AI 去调用必然失败的功能 */
function hiddenTools(mcu) {
  const c = forMcu(mcu).caps;
  const hide = [];
  if (c.probe_read.status === 'unsupported') hide.push('register_snapshot');
  if (c.build.status === 'unsupported') hide.push('keil_build', 'keil_error_help');
  if (c.flash.status === 'unsupported') hide.push('keil_flash');
  // 1.11.0：内置 GCC 路线覆盖 STM32F0 / F1 / F4 / G0、GD32F10x / F30x / F4xx；51 用 c51_*；Arduino / ESP32 用 arduino_*
  if (!require('./gccbuild').chipInfo(mcu) && !require('./armchips').familyOf(mcu)) hide.push('gcc_build', 'gcc_flash', 'debug_start', 'debug_control', 'debug_inspect', 'debug_stop', 'rtt_log', 'example_start');   // 1.13.0：在线调试 / RTT 走同一条 ARM 路线
  const pf = require('./chippacks').packFor(mcu);
  if (pf.pack !== 'c51') hide.push('c51_build', 'c51_flash');
  if (pf.pack !== 'arduino-avr' && pf.pack !== 'esp32') hide.push('arduino_build', 'arduino_upload');
  // 1.15.0：内置支持的芯片（STM32F1）也可能要装调试工具包、官方例程库，ARM 芯片不隐藏
  if (!pf.pack && !require('./gccbuild').chipInfo(mcu) && !require('./armchips').familyOf(mcu)) hide.push('chip_pack_install');
  if (pf.pack === 'c51') hide.push('keil_flash');   // STC 用 stcgal 串口下载（c51_flash），Keil 不能下载 STC
  if (pf.pack === 'arduino-avr' || pf.pack === 'esp32') hide.push('keil_build', 'keil_flash', 'keil_error_help');
  if (c.pin_plan.status === 'unsupported') hide.push('gpio_plan');
  if (c.clock_calc.status === 'unsupported') hide.push('calc_clock');
  return hide;
}

/* ================================================================== */
/* 工程识别：只依据工程文件里的实际证据；不把 USB 调试器型号当作芯片型号      */
/* ================================================================== */
const SKIP = /^(\.git|\.zcraft|node_modules|build|Objects|Listings|OBJ|output|Debug|Release|\.pio|managed_components|RTE)$/i;

function walk(dir, depth, out, max = 3000) {
  if (depth < 0 || out.length >= max) return;
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (out.length >= max) return;
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.test(e.name)) walk(f, depth - 1, out, max); } else out.push(f);
  }
}

function read(f, n = 200000) { try { return fs.readFileSync(f, 'utf8').slice(0, n); } catch { return ''; } }

function detectProject(dir) {
  const files = [];
  walk(dir, 3, files);
  const rel = (f) => path.relative(dir, f).replace(/\\/g, '/');
  const ev = [];
  for (const f of files) {
    const b = path.basename(f);
    if (/\.uvprojx?$/i.test(b)) {
      const t = read(f);
      const dev = (t.match(/<Device>([^<]+)<\/Device>/) || [])[1] || '';
      const c51 = /<TargetName>[^<]*<\/TargetName>[\s\S]*?<uAC6>|C51|<ToolsetName>MCS-51/i.test(t) && /MCS-51|C51/i.test(t);
      ev.push({ type: 'keil', file: rel(f), mcu: dev, framework: c51 ? 'Keil C51' : 'Keil MDK', detail: dev ? `Keil 工程中的 Device：${dev}` : 'Keil 工程（未写明芯片）' });
    } else if (/\.ioc$/i.test(b)) {
      const t = read(f);
      const m = (t.match(/^Mcu\.(?:UserName|CPN)=(\S+)/m) || [])[1] || '';
      ev.push({ type: 'cubemx', file: rel(f), mcu: m, framework: 'STM32CubeMX', detail: `CubeMX 芯片：${m || '未知'}` });
    } else if (b === 'platformio.ini') {
      const t = read(f);
      const board = (t.match(/^\s*board\s*=\s*(\S+)/m) || [])[1] || '';
      const plat = (t.match(/^\s*platform\s*=\s*(\S+)/m) || [])[1] || '';
      const fw = (t.match(/^\s*framework\s*=\s*(\S+)/m) || [])[1] || '';
      const guess = /espressif32/.test(plat) ? 'ESP32' : /espressif8266/.test(plat) ? 'ESP8266' : /atmelavr/.test(plat) ? (/mega2560/.test(board) ? 'ATmega2560' : /uno|nano|328/.test(board) ? 'ATmega328P' : '') : /raspberrypi/.test(plat) ? 'RP2040' : /ststm32/.test(plat) ? (board.match(/(stm32\w+|bluepill_f103c8)/i) ? (/bluepill_f103c8/.test(board) ? 'STM32F103C8' : board.toUpperCase()) : 'STM32') : /nordicnrf52/.test(plat) ? 'nRF52' : '';
      ev.push({ type: 'platformio', file: rel(f), mcu: guess, framework: 'PlatformIO' + (fw ? ' / ' + fw : ''), detail: `PlatformIO：platform=${plat || '?'}，board=${board || '?'}`, uncertain: !!guess });
    } else if (b === 'sdkconfig' || b === 'idf_component.yml') {
      const t = read(f, 20000);
      const tgt = (t.match(/^CONFIG_IDF_TARGET="(\w+)"/m) || [])[1] || '';
      ev.push({ type: 'esp-idf', file: rel(f), mcu: tgt ? tgt.toUpperCase().replace(/^ESP32(\w*)/, 'ESP32$1') : 'ESP32', framework: 'ESP-IDF', detail: `ESP-IDF 工程${tgt ? '，目标 ' + tgt : ''}`, uncertain: !tgt });
    } else if (b === 'CMakeLists.txt') {
      const t = read(f, 50000);
      if (/pico_sdk_import|pico_sdk_init/.test(t)) ev.push({ type: 'pico-sdk', file: rel(f), mcu: /rp2350/i.test(t) ? 'RP2350' : 'RP2040', framework: 'Pico SDK', detail: 'Pico SDK 工程（CMake）', uncertain: true });
      else if (/project\.cmake|idf_component_register/.test(t)) ev.push({ type: 'esp-idf', file: rel(f), mcu: 'ESP32', framework: 'ESP-IDF', detail: 'ESP-IDF 工程（CMake），具体芯片见 sdkconfig', uncertain: true });
      else if (/arm-none-eabi|CMAKE_SYSTEM_PROCESSOR\s+arm/i.test(t)) {
        const m = (t.match(/(STM32[A-Z]\d{3}[A-Z0-9]*|GD32[A-Z]\d{3}\w*)/i) || [])[1] || '';
        ev.push({ type: 'cmake-arm', file: rel(f), mcu: m.toUpperCase(), framework: 'CMake + GCC', detail: 'ARM GCC 的 CMake 工程' + (m ? '，宏 / 文件名中出现 ' + m : ''), uncertain: true });
      }
    } else if (/\.ino$/i.test(b)) {
      ev.push({ type: 'arduino', file: rel(f), mcu: '', framework: 'Arduino', detail: 'Arduino 草图（.ino）；Arduino 是开发框架，具体芯片请确认', uncertain: true });
    } else if (/\.wvproj$/i.test(b)) {
      ev.push({ type: 'mounriver', file: rel(f), mcu: 'CH32', framework: 'MounRiver Studio', detail: 'MounRiver（沁恒）工程', uncertain: true });
    } else if (b === '.cproject' && /STM32|stm32/.test(read(f, 50000))) {
      const m = (read(f, 50000).match(/STM32[A-Z]\d{3}[A-Z0-9]*/) || [])[0] || '';
      ev.push({ type: 'cubeide', file: rel(f), mcu: m, framework: 'STM32CubeIDE', detail: 'STM32CubeIDE 工程' + (m ? '：' + m : ''), uncertain: !m });
    }
  }
  // 汇总：确定的证据优先；多个证据型号矛盾时需要用户确认
  const sure = ev.filter((e) => e.mcu && !e.uncertain);
  const norm = (m) => String(m).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11);
  const kinds = [...new Set(sure.map((e) => norm(e.mcu)))];
  const conflict = kinds.length > 1 && !kinds.every((k) => kinds.every((j) => k.startsWith(j.slice(0, 9)) || j.startsWith(k.slice(0, 9))));
  const mcu = sure.length ? sure[0].mcu : (ev.find((e) => e.mcu) || {}).mcu || '';
  const eco = forMcu(mcu);
  return {
    evidence: ev,
    mcu,
    ecosystem: { id: eco.id, name: eco.name },
    frameworks: [...new Set(ev.map((e) => e.framework))],
    needs_confirm: !sure.length || conflict,
    reason: !ev.length ? '工程文件夹里没有找到可识别的工程文件，请手动填写芯片型号' : conflict ? `不同工程文件给出的芯片不一致：${[...new Set(sure.map((e) => e.mcu))].join('、')}，请确认实际芯片` : !sure.length ? '只有间接证据（如 Arduino、CMake），具体芯片请确认' : '',
  };
}

module.exports = { ECOSYSTEMS, CAP_NAMES, LEVEL_CAPS, forMcu, describe, levels, hiddenTools, detectProject, byId };
