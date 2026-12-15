'use strict';
/**
 * 独立编译 / 下载路线（任务书 002）：GNU Arm Embedded GCC + pyOCD，先只支持 STM32F1（Cortex-M3）。
 *
 * - 不需要 Keil：扫描项目文件夹里的 .c / GCC 语法的 .s，自动收集头文件目录；有 Keil 工程时读取其中的宏定义和包含路径。
 * - Keil 的启动文件（armasm 语法，含 AREA）GCC 无法汇编，自动跳过，改用 ZCraft 生成的通用启动代码和链接脚本
 *   （按芯片的 Flash / RAM 容量生成，放在 build/zcraft-gcc/ 下，不改动用户的源文件）。
 *   通用启动代码已在 ZCraft 内用真实 GCC 编译、链接验证，但尚未在真实开发板上运行验证，结果里会如实标注。
 * - 输出 .elf / .hex / .bin / .map，结构化的错误 / 警告（文件、行、列），Flash / RAM 占用。
 * - 下载用 pyOCD（pyocd flash -t <目标>），需要用户授权，并占用硬件锁；这里只负责组装命令和解析结果。
 * 不依赖 Electron，便于单元测试。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const SKIP_DIRS = /^(\.git|\.zcraft|node_modules|build|Objects|Listings|DebugConfig|RTE|\.vscode|\.idea|MDK-ARM|EWARM|out|dist)$/i;
const MAX_SOURCES = 400;

/** ST 官方 CMSIS 设备包使用的型号宏（stm32f1xx.h）：按产品线和 Flash 容量代码 */
function cmsisDefine(line, sizeCode) {
  const big = /[CDE]/.test(sizeCode), xl = /[FG]/.test(sizeCode), small = /[46]/.test(sizeCode);
  if (line === '105') return 'STM32F105xC';
  if (line === '107') return 'STM32F107xC';
  if (line === '100') return big || xl ? 'STM32F100xE' : 'STM32F100xB';
  const suf = xl ? 'xG' : big ? 'xE' : small ? 'x6' : 'xB';
  if (line === '102') return 'STM32F102' + (small ? 'x6' : 'xB');
  return 'STM32F' + line + suf;
}
const PACK = path.join(__dirname, '..', 'packs', 'stm32f1');
/** LL 库的"完整驱动"（LL_xxx_Init、LL_xxx_InitTypeDef 等）要定义 USE_FULL_LL_DRIVER 才会编译进来（CubeMX / ST 例程在 IDE 工程里定义） */
const needFullLL = (src) => /\bLL_\w+_(?:Init|StructInit|DeInit|EnterInitMode|ExitInitMode)\s*\(|\bLL_\w+_InitTypeDef\b|\bLL_RCC_ClocksTypeDef\b|\bLL_RCC_GetSystemClocksFreq\b|\bLL_RTC_\w+\(/.test(src);

/** STM32F1 型号 → 容量、密度宏、pyOCD 目标名 */
function chipInfo(mcu) {
  const m = String(mcu || '').toUpperCase().replace(/\s+/g, '').match(/^(?:STM32)?F(10[0-7])([CFGHRTVZ])([468BCDEFG])/);
  if (!m) return null;
  const [, line, pins, sizeCode] = m;
  const flashKB = { 4: 16, 6: 32, 8: 64, B: 128, C: 256, D: 384, E: 512, F: 768, G: 1024 }[sizeCode];
  let density;
  if (line === '105' || line === '107') density = 'CL';
  else if (line === '100') density = flashKB <= 32 ? 'LD_VL' : flashKB <= 128 ? 'MD_VL' : 'HD_VL';
  else density = flashKB <= 32 ? 'LD' : flashKB <= 128 ? 'MD' : flashKB <= 512 ? 'HD' : 'XL';
  const ramKB = line === '100' ? (flashKB <= 32 ? 4 : flashKB <= 128 ? 8 : 32)
    : density === 'LD' ? (flashKB <= 16 ? 6 : 10)
      : density === 'MD' ? 20 : density === 'CL' ? 64 : density === 'XL' ? 96 : (flashKB <= 384 ? 48 : 64);
  return {
    family: 'stm32f1', cpu: 'cortex-m3', line: 'F' + line, flashKB, ramKB, density,
    define: 'STM32F10X_' + density,
    pyocdTarget: ('stm32f' + line + pins + sizeCode).toLowerCase(),
    cmsis: cmsisDefine(line, sizeCode),
    name: ('STM32F' + line + pins + sizeCode).toUpperCase(),
  };
}

// STM32F10x 中断向量名（与 CMSIS / 标准库一致，用户代码里写同名函数即可覆盖弱定义）
const IRQ_MD = ['WWDG', 'PVD', 'TAMPER', 'RTC', 'FLASH', 'RCC', 'EXTI0', 'EXTI1', 'EXTI2', 'EXTI3', 'EXTI4',
  'DMA1_Channel1', 'DMA1_Channel2', 'DMA1_Channel3', 'DMA1_Channel4', 'DMA1_Channel5', 'DMA1_Channel6', 'DMA1_Channel7',
  'ADC1_2', 'USB_HP_CAN1_TX', 'USB_LP_CAN1_RX0', 'CAN1_RX1', 'CAN1_SCE', 'EXTI9_5', 'TIM1_BRK', 'TIM1_UP', 'TIM1_TRG_COM', 'TIM1_CC',
  'TIM2', 'TIM3', 'TIM4', 'I2C1_EV', 'I2C1_ER', 'I2C2_EV', 'I2C2_ER', 'SPI1', 'SPI2', 'USART1', 'USART2', 'USART3',
  'EXTI15_10', 'RTCAlarm', 'USBWakeUp'];
const IRQ_HD = [...IRQ_MD, 'TIM8_BRK', 'TIM8_UP', 'TIM8_TRG_COM', 'TIM8_CC', 'ADC3', 'FSMC', 'SDIO', 'TIM5', 'SPI3', 'UART4', 'UART5',
  'TIM6', 'TIM7', 'DMA2_Channel1', 'DMA2_Channel2', 'DMA2_Channel3', 'DMA2_Channel4_5'];

function startupSource(chip) {
  // LD / MD 用 43 个外设中断；HD / XL 用 60 个。互联型（CL）和超值型（VL）的向量表不同，暂不生成，要求项目自带 GCC 启动文件
  const irqs = /^(HD|XL)$/.test(chip.density) ? IRQ_HD : /^(LD|MD)$/.test(chip.density) ? IRQ_MD : null;
  if (!irqs) return null;
  const core = ['NMI_Handler', 'HardFault_Handler', 'MemManage_Handler', 'BusFault_Handler', 'UsageFault_Handler', 0, 0, 0, 0, 'SVC_Handler', 'DebugMon_Handler', 0, 'PendSV_Handler', 'SysTick_Handler'];
  const all = [...core.filter(Boolean), ...irqs.map((n) => n + '_IRQHandler')];
  return `/* 由 ZCraft 生成的 ${chip.name}（${chip.density}）通用启动代码，供 GCC 编译使用。请不要手动修改：每次编译会重新生成。
 * 已用 GCC 编译链接验证；尚未在真实开发板上运行验证。项目里有 GCC 语法的启动文件时，ZCraft 会优先使用项目自己的。 */
#include <stdint.h>
extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss, _estack;
extern int main(void);
void __attribute__((weak)) SystemInit(void) {}
void __libc_init_array(void);
void Reset_Handler(void)
{
    uint32_t *src = &_sidata, *dst = &_sdata;
    while (dst < &_edata) *dst++ = *src++;
    for (dst = &_sbss; dst < &_ebss;) *dst++ = 0;
    SystemInit();
    __libc_init_array();
    main();
    for (;;) {}
}
void Default_Handler(void) { for (;;) {} }
${all.map((n) => `void ${n}(void) __attribute__((weak, alias("Default_Handler")));`).join('\n')}
__attribute__((section(".isr_vector"), used)) void (* const g_pfnVectors[])(void) = {
    (void (*)(void))(&_estack),
    Reset_Handler,
${core.map((n) => '    ' + (n || '0') + ',').join('\n')}
${irqs.map((n) => '    ' + n + '_IRQHandler,').join('\n')}
};
`;
}

/** 1.30.0：工程里有 Bootloader 生成器写的 zc_boot/app_memory.ld 时，App 按它的地址链接（App 区起点、RAM 让出升级标志） */
function appMemory(root) {
  if (!root) return null;
  let t = '';
  try { t = fs.readFileSync(path.join(root, 'zc_boot', 'app_memory.ld'), 'utf8'); } catch { return null; }
  const fl = /FLASH\s*\(rx\)\s*:\s*ORIGIN\s*=\s*(0x[0-9A-Fa-f]+)\s*,\s*LENGTH\s*=\s*(\d+)K/.exec(t);
  const ram = /RAM\s*\(xrw\)\s*:\s*ORIGIN\s*=\s*0x20000000\s*,\s*LENGTH\s*=\s*(\d+)/.exec(t);
  if (!fl || !ram) return null;
  return { flashOrigin: fl[1], flashLen: `${fl[2]}K`, ramLen: ram[1] };
}

function linkerScript(chip, mem) {
  const m = mem || { flashOrigin: '0x08000000', flashLen: `${chip.flashKB}K`, ramLen: `${chip.ramKB}K` };
  return `/* 由 ZCraft 生成：${chip.name}，Flash ${chip.flashKB}K，RAM ${chip.ramKB}K${mem ? `；App 按 zc_boot/app_memory.ld 链接（Bootloader 之后）` : ''} */
ENTRY(Reset_Handler)
_Min_Heap_Size = 0x200;
_Min_Stack_Size = 0x400;
MEMORY
{
  FLASH (rx)  : ORIGIN = ${m.flashOrigin}, LENGTH = ${m.flashLen}
  RAM   (xrw) : ORIGIN = 0x20000000, LENGTH = ${m.ramLen}
}
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS
{
  .isr_vector : { . = ALIGN(4); KEEP(*(.isr_vector)) . = ALIGN(4); } > FLASH
  .text : { . = ALIGN(4); *(.text) *(.text*) *(.glue_7) *(.glue_7t) *(.eh_frame) KEEP(*(.init)) KEEP(*(.fini)) . = ALIGN(4); _etext = .; } > FLASH
  .rodata : { . = ALIGN(4); *(.rodata) *(.rodata*) . = ALIGN(4); } > FLASH
  .ARM.extab : { *(.ARM.extab* .gnu.linkonce.armextab.*) } > FLASH
  .ARM : { __exidx_start = .; *(.ARM.exidx*) __exidx_end = .; } > FLASH
  .preinit_array : { PROVIDE_HIDDEN(__preinit_array_start = .); KEEP(*(.preinit_array*)) PROVIDE_HIDDEN(__preinit_array_end = .); } > FLASH
  .init_array : { PROVIDE_HIDDEN(__init_array_start = .); KEEP(*(SORT(.init_array.*))) KEEP(*(.init_array*)) PROVIDE_HIDDEN(__init_array_end = .); } > FLASH
  .fini_array : { PROVIDE_HIDDEN(__fini_array_start = .); KEEP(*(SORT(.fini_array.*))) KEEP(*(.fini_array*)) PROVIDE_HIDDEN(__fini_array_end = .); } > FLASH
  _sidata = LOADADDR(.data);
  .data : { . = ALIGN(4); _sdata = .; *(.data) *(.data*) . = ALIGN(4); _edata = .; } > RAM AT> FLASH
  .bss : { . = ALIGN(4); _sbss = .; __bss_start__ = _sbss; *(.bss) *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; __bss_end__ = _ebss; } > RAM
  ._user_heap_stack : { . = ALIGN(8); PROVIDE(end = .); PROVIDE(_end = .); . = . + _Min_Heap_Size; . = . + _Min_Stack_Size; . = ALIGN(8); } > RAM
  /DISCARD/ : { libc.a(*) libm.a(*) libgcc.a(*) }
  .ARM.attributes 0 : { *(.ARM.attributes) }
}
`.replace('  /DISCARD/ : { libc.a(*) libm.a(*) libgcc.a(*) }\n', '');
}

/** Keil 启动文件是 armasm 语法（AREA / EXPORT / PROC），GCC 不能汇编 */
function isArmasm(text) { return /^\s*AREA\s/m.test(text) || /^\s*EXPORT\s+__Vectors/m.test(text); }

/** 从 Keil 工程读取宏定义和包含路径（相对工程文件） */
function keilSettings(uvprojx) {
  try {
    const t = fs.readFileSync(uvprojx, 'utf8');
    const sect = (t.match(/<Cads>[\s\S]*?<VariousControls>([\s\S]*?)<\/VariousControls>/) || [])[1] || '';
    const defs = ((sect.match(/<Define>([\s\S]*?)<\/Define>/) || [])[1] || '').split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    const base = path.dirname(uvprojx);
    const inc = ((sect.match(/<IncludePath>([\s\S]*?)<\/IncludePath>/) || [])[1] || '').split(';').map((s) => s.trim()).filter(Boolean).map((p) => path.resolve(base, p.replace(/\\/g, '/')));
    return { defines: defs, includes: inc };
  } catch { return { defines: [], includes: [] }; }
}

function scan(root) {
  const sources = []; const asm = []; const incDirs = new Set(); const skippedAsm = [];
  const walk = (d, depth) => {
    if (depth > 8 || sources.length > MAX_SOURCES) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      // 1.30.0：zc_boot/boot 是单独的 Bootloader 工程（有自己的 main），不能编进 App；zc_boot/app 要编进 App
      if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name) && !(e.name === 'boot' && path.basename(d) === 'zc_boot')) walk(p, depth + 1); continue; }
      if (!e.isFile()) continue;
      if (/\.c$/i.test(e.name)) sources.push(p);
      else if (/\.h$/i.test(e.name)) incDirs.add(d);
      else if (/\.(s|S|asm)$/.test(e.name)) {
        let t = ''; try { t = fs.readFileSync(p, 'utf8'); } catch { /* 读不了就跳过 */ }
        if (isArmasm(t) || /\.asm$/i.test(e.name)) skippedAsm.push(p); else asm.push(p);
      }
    }
  };
  walk(root, 0);
  return { sources: sources.sort(), asm: asm.sort(), incDirs: [...incDirs].sort(), skippedAsm };
}

const DIAG_RE = /^(.*?):(\d+):(?:(\d+):)?\s+(fatal error|error|warning|note):\s+(.*)$/;
function parseDiagnostics(out, root) {
  const list = [];
  for (const line of String(out).split(/\r?\n/)) {
    let m = line.match(DIAG_RE);
    if (m) { list.push({ severity: m[4] === 'fatal error' ? 'error' : m[4], file: rel(root, m[1]), line: +m[2], column: m[3] ? +m[3] : null, message: m[5].trim() }); continue; }
    m = line.match(/(?:^|:\s)(?:.*?:\(.*?\):\s*)?undefined reference to [`'](.+?)'/);
    if (m) { list.push({ severity: 'error', file: '', line: null, column: null, kind: 'link', message: `链接错误：找不到 ${m[1]} 的定义（没有实现这个函数 / 变量，或对应的 .c 文件没有加入编译）`, symbol: m[1] }); continue; }
    m = line.match(/region [`'](FLASH|RAM)' overflowed by (\d+) bytes/);
    if (m) list.push({ severity: 'error', file: '', line: null, column: null, kind: 'link', message: `${m[1] === 'FLASH' ? '程序' : '内存'}超出芯片容量 ${m[2]} 字节` });
    else if (/multiple definition of [`'](.+?)'/.test(line)) list.push({ severity: 'error', file: '', line: null, column: null, kind: 'link', message: '重复定义：' + line.match(/multiple definition of [`'](.+?)'/)[1] });
  }
  // 同一条消息只保留一次（多个文件包含同一个头文件时会重复）
  const seen = new Set();
  return list.filter((d) => { const k = [d.severity, d.file, d.line, d.message].join('|'); if (seen.has(k)) return false; seen.add(k); return true; });
}
function rel(root, p) { const r = path.relative(root, path.resolve(root, p)); return r.startsWith('..') ? p : r.split(path.sep).join('/'); }

function run(exe, args, { cwd, timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    execFile(exe, args, { cwd, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err && typeof err.code !== 'number' ? String(err.message || err) : '' });
    });
  });
}

/** 找 arm-none-eabi-gcc：ZCraft 管理的组件路径 → 用户指定 → PATH */
async function findGcc(locate) {
  const cands = [];
  if (locate) { try { const p = await locate(); if (p) cands.push(p); } catch { /* 忽略 */ } }
  const exe = process.platform === 'win32' ? 'arm-none-eabi-gcc.exe' : 'arm-none-eabi-gcc';
  for (const d of String(process.env.PATH || '').split(path.delimiter)) if (d) cands.push(path.join(d, exe));
  for (const c of cands) { try { if (fs.statSync(c).isFile()) return c; } catch { /* 下一个 */ } }
  return '';
}
const sibling = (gcc, tool) => path.join(path.dirname(gcc), path.basename(gcc).replace(/gcc(\.exe)?$/i, tool + '$1'));

/**
 * 编译。root：项目文件夹；mcu：项目主控；keilProject：可选，读取宏和包含路径。
 * 返回 { ok, backend:'gcc', exitCode, errors, warnings, diagnostics, size, artifacts, startup, ... }
 */
/** 1.22.0：写 compile_commands.json（只含工程自己的 .c），静态分析用和编译完全相同的宏和头文件路径 */
function writeCompileDb(out, root, gcc, sources, common) {
  try {
    const db = sources.map((src) => ({ directory: root, file: src, arguments: [gcc, ...common, '-std=gnu11', '-c', src] }));
    fs.writeFileSync(path.join(out, 'compile_commands.json'), JSON.stringify(db, null, 1));
  } catch { /* 写不了不影响编译 */ }
}

async function build({ root, mcu, keilProject, gcc, opt = 'O1', defines = [], jobs = 4, onProgress = () => {}, packDir = '' }) {
  const t0 = Date.now();
  const chip = chipInfo(mcu);
  if (!chip && require('./armchips').familyOf(mcu)) return buildArm({ root, mcu, keilProject, gcc, opt, defines, jobs, onProgress, packDir });
  if (!chip) return { ok: false, backend: 'gcc', message: mcu ? `内置 GCC 路线支持 STM32F0 / F1 / F4 / G0 和 GD32F10x / F30x / F4xx，当前主控是 ${mcu}。` : '项目还没有填写主控型号：GCC 编译需要知道芯片的 Flash / RAM 容量。请先确认主控型号。', need: mcu ? 'unsupported_chip' : 'mcu' };
  if (!gcc) return { ok: false, backend: 'gcc', message: '没有找到 arm-none-eabi-gcc（GNU Arm 工具链）。可以在「设置 → 开发环境」安装，或继续使用 Keil 编译。', missing_deps: ['arm-gcc'] };
  const out = path.join(root, 'build', 'zcraft-gcc');
  const obj = path.join(out, 'obj');
  fs.mkdirSync(obj, { recursive: true });
  const sc = scan(root);
  if (!sc.sources.length) return { ok: false, backend: 'gcc', message: '项目文件夹里没有找到 .c 源文件。' };
  const ks = keilProject ? keilSettings(keilProject) : { defines: [], includes: [] };
  const defs = [...new Set([...ks.defines, ...defines, chip.define, ...(fs.existsSync(path.join(root, 'stm32f10x_conf.h')) || sc.sources.some((s) => /stm32f10x_(gpio|rcc)\.c$/i.test(s)) ? ['USE_STDPERIPH_DRIVER'] : [])])];
  const incs = [...new Set([...ks.includes.filter((d) => fs.existsSync(d)), ...sc.incDirs])];
  // 工程用的是哪套库：ST 标准外设库（stm32f10x.h，需工程自带）/ CMSIS + HAL（stm32f1xx.h，ZCraft 内置）/ 纯寄存器
  const srcText = sc.sources.slice(0, 200).map((f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }).join('\n');
  const hdrNames = new Set(sc.incDirs.flatMap((d) => { try { return fs.readdirSync(d).map((x) => x.toLowerCase()); } catch { return []; } }));
  const usesStd = /#\s*include\s*[<"]stm32f10x\.h[>"]/.test(srcText);
  // 1.15.0：只用 LL 库的工程（ST 的 Examples_LL）也走 HAL / LL 这套库
  const usesLL = /#\s*include\s*[<"]stm32f1xx_ll_\w+\.h[>"]/.test(srcText);
  const usesHal = (/#\s*include\s*[<"](stm32f1xx_hal\.h|main\.h)[>"]/.test(srcText) && (/HAL_\w+\(/.test(srcText) || hdrNames.has('stm32f1xx_hal_conf.h'))) || usesLL;
  const usesCmsis = usesHal || /#\s*include\s*[<"]stm32f1xx\.h[>"]/.test(srcText);
  const pack = fs.existsSync(path.join(PACK, 'pack.json'));
  const extra = [];
  const notes = [];
  if (usesStd && !hdrNames.has('stm32f10x.h')) {
    return { ok: false, backend: 'gcc', exitCode: 1, errors: 1, diagnostics: [{ severity: 'error', file: '', line: null, column: null, message: 'stm32f10x.h: No such file or directory —— 工程使用 ST 标准外设库，但工程目录里没有库文件' }],
      message: '这个工程使用 ST 标准外设库（stm32f10x.h），工程文件夹里没有找到库文件。ZCraft 内置的是 ST 官方 CMSIS 和 HAL 库，不包含标准库。请把标准库（Libraries 目录）放进工程，或改用 Keil 路线编译。', need: 'stdperiph' };
  }
  if (pack && (usesCmsis || !usesStd)) {
    incs.push(path.join(PACK, 'CMSIS', 'Core', 'Include'), path.join(PACK, 'Device', 'Include'));
    if (!defs.includes(chip.cmsis)) defs.push(chip.cmsis);
  }
  if (pack && usesHal) {
    incs.push(path.join(PACK, 'HAL', 'Inc'));
    if (!defs.includes('USE_HAL_DRIVER')) defs.push('USE_HAL_DRIVER');
    if (needFullLL(srcText) && !defs.includes('USE_FULL_LL_DRIVER')) { defs.push('USE_FULL_LL_DRIVER'); notes.push('代码用了 LL 库的初始化函数（LL_xxx_Init 等），自动定义 USE_FULL_LL_DRIVER'); }
    if (!hdrNames.has('stm32f1xx_hal_conf.h')) {
      // 没有 CubeMX 生成的配置文件：用 ST 提供的模板（放在 build 目录，不写进用户工程）
      const cd = path.join(out, 'conf'); fs.mkdirSync(cd, { recursive: true });
      fs.copyFileSync(path.join(PACK, 'HAL', 'Inc', 'stm32f1xx_hal_conf_template.h'), path.join(cd, 'stm32f1xx_hal_conf.h'));
      incs.push(cd); notes.push('工程没有 stm32f1xx_hal_conf.h，使用 ST 官方模板配置（全部 HAL 模块启用）');
    }
    const projHal = new Set(sc.sources.map((f) => path.basename(f).toLowerCase()));
    for (const f of fs.readdirSync(path.join(PACK, 'HAL', 'Src'))) if (/\.c$/.test(f) && !/template/i.test(f) && !projHal.has(f.toLowerCase())) extra.push(path.join(PACK, 'HAL', 'Src', f));
  }
  let startup = 'project';
  const asm = [...sc.asm];
  if (!asm.length && pack) {
    // ST 官方 GCC 启动文件（和 ZCraft 生成的链接脚本使用同一组符号）
    const st = path.join(PACK, 'Device', 'Source', 'gcc', 'startup_' + chip.cmsis.toLowerCase() + '.s');
    if (fs.existsSync(st)) { asm.push(st); startup = 'st-official'; }
    // 官方启动文件会调用 SystemInit：工程里没有就编译 ST 的 system_stm32f1xx.c
    if (startup === 'st-official' && !/\bvoid\s+SystemInit\s*\(\s*void\s*\)\s*\{/.test(srcText)) {
      extra.push(path.join(PACK, 'Device', 'Source', 'system_stm32f1xx.c'));
      for (const d of [path.join(PACK, 'CMSIS', 'Core', 'Include'), path.join(PACK, 'Device', 'Include')]) if (!incs.includes(d)) incs.push(d);
      if (!defs.includes(chip.cmsis)) defs.push(chip.cmsis);
    }
  }
  if (!asm.length) {
    const s = startupSource(chip);
    if (!s) return { ok: false, backend: 'gcc', message: `${chip.name}（${chip.density}）需要项目自带 GCC 语法的启动文件（startup_*.s），ZCraft 暂不生成这个系列的启动代码。`, need: 'startup' };
    fs.writeFileSync(path.join(out, 'zcraft_startup.c'), s);
    startup = 'zcraft-generic';
  }
  const ld = path.join(out, chip.name + '.ld');
  fs.writeFileSync(ld, linkerScript(chip, appMemory(root)));
  const common = [`-mcpu=${chip.cpu}`, '-mthumb', `-${opt}`, '-g', '-ffunction-sections', '-fdata-sections', '-fstack-usage', '-Wall', '-fno-common', ...defs.map((d) => '-D' + d), ...incs.map((i) => '-I' + i)];
  const units = [...sc.sources, ...extra, ...asm, ...(startup === 'zcraft-generic' ? [path.join(out, 'zcraft_startup.c')] : [])];
  const objs = []; const logs = [];
  let idx = 0; let failed = 0;
  const one = async (src) => {
    const o = path.join(obj, path.relative(root, src).replace(/[\\/:]/g, '_') + '.o');
    objs.push(o);
    const args = /\.c$/i.test(src) ? [...common, '-std=gnu11', '-c', src, '-o', o] : [`-mcpu=${chip.cpu}`, '-mthumb', '-x', 'assembler-with-cpp', ...defs.map((d) => '-D' + d), '-c', src, '-o', o];
    const r = await run(gcc, args, { cwd: root });
    logs.push(r.stderr + r.stdout);
    if (r.code !== 0) failed++;
    onProgress({ done: ++idx, total: units.length, file: rel(root, src) });
  };
  const queue = [...units];
  writeCompileDb(out, root, gcc, units.filter((u) => /\.c$/i.test(u) && u.startsWith(root) && !u.startsWith(out)), common);
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, queue.length)) }, async () => { while (queue.length) await one(queue.shift()); }));
  const elf = path.join(out, 'firmware.elf');
  const map = path.join(out, 'firmware.map');
  let linkLog = '';
  if (!failed) {
    const r = await run(gcc, [`-mcpu=${chip.cpu}`, '-mthumb', '-T' + ld, '-Wl,--gc-sections', `-Wl,-Map=${map}`, '--specs=nano.specs', '--specs=nosys.specs', ...objs.sort(), '-o', elf, '-Wl,--start-group', '-lc', '-lm', '-Wl,--end-group'], { cwd: root });
    linkLog = r.stderr + r.stdout;
    if (r.code !== 0) failed++;
  }
  const diags = parseDiagnostics(logs.join('\n') + '\n' + linkLog, root);
  const errors = diags.filter((d) => d.severity === 'error');
  const warnings = diags.filter((d) => d.severity === 'warning');
  const res = {
    ok: failed === 0, backend: 'gcc', exitCode: failed ? 1 : 0, chip: chip.name, density: chip.density,
    errors: errors.length || (failed ? 1 : 0), warnings: warnings.length,
    diagnostics: diags.slice(0, 80), sources: units.length, skipped_keil_startup: sc.skippedAsm.map((p) => rel(root, p)),
    defines: defs, startup, startup_note: startup === 'zcraft-generic' ? '使用 ZCraft 生成的通用启动代码（已编译链接验证，未在真实开发板上验证运行）' : startup === 'st-official' ? '使用 ST 官方 GCC 启动文件（ZCraft 内置的 STM32F1 设备包）' : '使用项目自带的 GCC 启动文件',
    duration_ms: 0,
  };
  if (failed && !errors.length) res.raw_log = (logs.join('\n') + linkLog).slice(-4000);
  if (res.ok) {
    const hex = path.join(out, 'firmware.hex');
    const bin = path.join(out, 'firmware.bin');
    await run(sibling(gcc, 'objcopy'), ['-O', 'ihex', elf, hex]);
    await run(sibling(gcc, 'objcopy'), ['-O', 'binary', elf, bin]);
    const sz = await run(sibling(gcc, 'size'), ['-B', elf]);
    const m = sz.stdout.split('\n')[1] && sz.stdout.split('\n')[1].trim().split(/\s+/).map(Number);
    if (m && m.length >= 3) {
      const flash = m[0] + m[1]; const ram = m[1] + m[2];
      res.size = { text: m[0], data: m[1], bss: m[2], flash, ram, flash_pct: +(flash * 100 / (chip.flashKB * 1024)).toFixed(1), ram_pct: +(ram * 100 / (chip.ramKB * 1024)).toFixed(1) };
    }
    res.artifacts = { elf: rel(root, elf), hex: rel(root, hex), bin: rel(root, bin), map: rel(root, map), linker_script: rel(root, ld) };
    // 14-9：记录这次构建（工程、芯片、配置、工具链版本、产物哈希），烧录时用来核对"烧的是哪一次编译的产物"
    const sha = (f) => require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    const ver = (await run(gcc, ['--version'])).stdout.split('\n')[0].trim();
    res.build_id = 'b_' + Date.now().toString(36) + '_' + sha(elf).slice(0, 8);
    res.hashes = { elf: sha(elf), hex: sha(hex), bin: sha(bin) };
    res.toolchain = ver;
    fs.writeFileSync(path.join(out, 'build-info.json'), JSON.stringify({ build_id: res.build_id, at: new Date().toISOString(), root, chip: chip.name, cmsis_define: chip.cmsis, defines: defs, opt, startup, toolchain: ver, gcc, sources: units.map((u) => rel(root, u)), artifacts: res.artifacts, hashes: res.hashes, size: res.size || null }, null, 1));
  }
  if (notes.length) res.notes = notes;
  res.library = usesStd ? 'stdperiph（工程自带）' : usesHal ? 'HAL（ZCraft 内置 ST 官方 V1.1.10）' : usesCmsis ? 'CMSIS（ZCraft 内置）' : '寄存器';
  res.duration_ms = Date.now() - t0;
  res.message = res.ok ? `GCC 编译成功（${chip.name}，${units.length} 个文件${res.size ? `，Flash ${res.size.flash} 字节 / ${res.size.flash_pct}%，RAM ${res.size.ram} 字节 / ${res.size.ram_pct}%` : ''}）` : `GCC 编译失败：${res.errors} 个错误`;
  return res;
}

/**
 * 1.11.0：STM32F0 / F4 / G0、GD32F10x / F30x / F4xx（芯片包按需下载，编译器共用内置 GCC）
 * 库的选择：工程自己带的头文件优先（ST 标准外设库、GD 标准库、CubeMX 生成的 HAL），缺的部分用芯片包补齐；
 * 启动文件用芯片包里的官方 GCC 启动文件（工程自带 GCC 语法启动文件时用工程的）；链接脚本按容量生成。
 */
async function buildArm({ root, mcu, keilProject, gcc, opt = 'O1', defines = [], jobs = 4, onProgress = () => {}, packDir = '' }) {
  const t0 = Date.now();
  const A = require('./armchips');
  const fam = A.familyOf(mcu);
  const packName = A.FAMILIES[fam.id].pack;
  if (!packDir || !fs.existsSync(path.join(packDir, 'pack.json'))) {
    return { ok: false, backend: 'gcc', need_pack: packName, message: `编译 ${A.FAMILIES[fam.id].name} 需要先安装"${packName.toUpperCase()} 芯片适配包"（CMSIS 设备头文件、启动文件和官方库，约 1 MB）。请调用 chip_pack_install 申请安装，用户同意后会自动下载。` };
  }
  const chip = A.chipInfo(mcu, packDir);
  if (!gcc) return { ok: false, backend: 'gcc', message: '没有找到 arm-none-eabi-gcc（GNU Arm 工具链）。可以在「设置 → 开发环境」修复内置编译环境。', missing_deps: ['arm-gcc'] };
  if (!chip.startup) return { ok: false, backend: 'gcc', message: `芯片包里没有 ${chip.name} 对应的启动文件，请确认型号是否写对。`, need: 'startup' };
  const L = A.packLayout(packDir, chip);
  const out = path.join(root, 'build', 'zcraft-gcc');
  const obj = path.join(out, 'obj');
  fs.rmSync(obj, { recursive: true, force: true });
  fs.mkdirSync(obj, { recursive: true });
  const sc = scan(root);
  if (!sc.sources.length) return { ok: false, backend: 'gcc', message: '项目文件夹里没有找到 .c 源文件。' };
  const ks = keilProject ? keilSettings(keilProject) : { defines: [], includes: [] };
  const defs = [...new Set([...ks.defines, ...defines])];
  const incs = [...new Set([...ks.includes.filter((d) => fs.existsSync(d)), ...sc.incDirs])];
  const srcText = sc.sources.slice(0, 200).map((f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }).join('\n');
  const hdrNames = new Set(sc.incDirs.flatMap((d) => { try { return fs.readdirSync(d).map((x) => x.toLowerCase()); } catch { return []; } }));
  const projBase = new Set(sc.sources.map((f) => path.basename(f).toLowerCase()));
  const extra = []; const notes = [];
  let library = '寄存器';
  if (chip.vendor === 'st') {
    const usesHal = (new RegExp('#\\s*include\\s*[<"](' + chip.halPrefix + '_hal\\.h|main\\.h)[>"]').test(srcText) && (/HAL_\w+\(/.test(srcText) || hdrNames.has(chip.halPrefix + '_hal_conf.h')))
      || new RegExp('#\\s*include\\s*[<"]' + chip.halPrefix + '_ll_\\w+\\.h[>"]').test(srcText);
    const usesStd = !usesHal && new RegExp('#\\s*include\\s*[<"]' + chip.halPrefix + '_(gpio|rcc|usart|conf)\\.h[>"]').test(srcText);
    if (usesStd && !hdrNames.has(chip.halPrefix + '_gpio.h')) return { ok: false, backend: 'gcc', message: `这个工程使用 ST 标准外设库（${chip.halPrefix}_gpio.h 等），工程文件夹里没有找到库文件。芯片包里是 ST 官方 CMSIS 和 HAL，不含标准库：请把标准库放进工程，或改用 HAL。`, need: 'stdperiph' };
    // 工程自带的设备头文件优先（标准库工程有自己的 stm32f4xx.h）
    for (const d of L.includes) if (!(d.endsWith(path.join('Device', 'Include')) && hdrNames.has(chip.deviceHeader))) incs.push(d);
    if (!hdrNames.has(chip.deviceHeader) && !defs.includes(chip.define)) defs.push(chip.define);
    if (hdrNames.has(chip.deviceHeader) && usesStd) defs.push(...[chip.define].filter((d) => !defs.includes(d)));
    if (usesStd) { library = '标准外设库（工程自带）'; if (!defs.includes('USE_STDPERIPH_DRIVER')) defs.push('USE_STDPERIPH_DRIVER'); }
    if (usesHal) {
      library = 'HAL（芯片包内 ST 官方库）';
      incs.push(L.halInc);
      if (!defs.includes('USE_HAL_DRIVER')) defs.push('USE_HAL_DRIVER');
      if (needFullLL(srcText) && !defs.includes('USE_FULL_LL_DRIVER')) { defs.push('USE_FULL_LL_DRIVER'); notes.push('代码用了 LL 库的初始化函数（LL_xxx_Init 等），自动定义 USE_FULL_LL_DRIVER'); }
      if (!hdrNames.has(L.halConfName)) {
        const cd = path.join(out, 'conf'); fs.mkdirSync(cd, { recursive: true });
        fs.copyFileSync(L.halConfTemplate, path.join(cd, L.halConfName));
        incs.push(cd); notes.push(`工程没有 ${L.halConfName}，使用 ST 官方模板配置（全部 HAL 模块启用）`);
      }
      for (const f of fs.readdirSync(L.halSrc)) if (/\.c$/.test(f) && !/template/i.test(f) && !projBase.has(f.toLowerCase())) extra.push(path.join(L.halSrc, f));
    } else if (!usesStd && new RegExp('#\\s*include\\s*[<"]' + chip.deviceHeader.replace('.', '\\.') + '[>"]').test(srcText)) library = 'CMSIS（芯片包）';
  } else {
    // GD32：标准库（SPL）。工程自带库源码时用工程的，缺的从芯片包补齐
    incs.push(...L.includes, L.splInc);
    if (!defs.includes(chip.define)) defs.push(chip.define);
    if (!defs.includes('USE_STDPERIPH_DRIVER')) defs.push('USE_STDPERIPH_DRIVER');
    const usesSpl = new RegExp(chip.variant + '_(gpio|rcu|usart)\\.h|' + chip.variant + '\\.h').test(srcText);
    if (usesSpl) {
      library = 'GD32 标准库（芯片包）';
      for (const f of fs.readdirSync(L.splSrc)) if (/\.c$/.test(f) && !projBase.has(f.toLowerCase())) extra.push(path.join(L.splSrc, f));
    }
  }
  let startup = 'project';
  const asm = [...sc.asm];
  if (!asm.length) {
    asm.push(L.startup); startup = 'official';
    if (!/\bvoid\s+SystemInit\s*\(\s*void\s*\)\s*\{/.test(srcText) && !projBase.has(path.basename(L.system).toLowerCase())) extra.push(L.system);
  }
  const ld = path.join(out, chip.name + '.ld');
  fs.writeFileSync(ld, linkerScript(chip, appMemory(root)));
  const cpu = A.cpuFlags(chip);
  const common = [...cpu, `-${opt}`, '-g', '-ffunction-sections', '-fdata-sections', '-fstack-usage', '-Wall', '-fno-common', ...defs.map((d) => '-D' + d), ...incs.map((i) => '-I' + i)];
  const units = [...sc.sources, ...extra, ...asm];
  const objs = []; const logs = [];
  let idx = 0; let failed = 0;
  const one = async (src) => {
    const o = path.join(obj, (src.startsWith(root) ? path.relative(root, src) : 'pack_' + path.basename(src)).replace(/[\\/:]/g, '_') + '.o');
    objs.push(o);
    const args = /\.c$/i.test(src) ? [...common, '-std=gnu11', '-c', src, '-o', o] : [...cpu, '-x', 'assembler-with-cpp', ...defs.map((d) => '-D' + d), '-c', src, '-o', o];
    const r = await run(gcc, args, { cwd: root });
    logs.push(r.stderr + r.stdout);
    if (r.code !== 0) failed++;
    onProgress({ done: ++idx, total: units.length, file: rel(root, src) });
  };
  const queue = [...units];
  writeCompileDb(out, root, gcc, units.filter((u) => /\.c$/i.test(u) && u.startsWith(root) && !u.startsWith(out)), common);
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, queue.length)) }, async () => { while (queue.length) await one(queue.shift()); }));
  const elf = path.join(out, 'firmware.elf');
  const map = path.join(out, 'firmware.map');
  let linkLog = '';
  if (!failed) {
    const r = await run(gcc, [...cpu, '-T' + ld, '-Wl,--gc-sections', `-Wl,-Map=${map}`, '--specs=nano.specs', '--specs=nosys.specs', ...objs.sort(), '-o', elf, '-Wl,--start-group', '-lc', '-lm', '-Wl,--end-group'], { cwd: root });
    linkLog = r.stderr + r.stdout;
    if (r.code !== 0) failed++;
  }
  const diags = parseDiagnostics(logs.join('\n') + '\n' + linkLog, root).filter((d) => !(d.severity === 'warning' && /^(\.\.\/|\/|[A-Za-z]:)/.test(d.file) && !String(d.file).startsWith(root)));
  const errors = diags.filter((d) => d.severity === 'error');
  const res = {
    ok: failed === 0, backend: 'gcc', exitCode: failed ? 1 : 0, chip: chip.name, family: chip.familyName,
    errors: errors.length || (failed ? 1 : 0), warnings: diags.filter((d) => d.severity === 'warning').length,
    diagnostics: diags.slice(0, 80), sources: units.length, skipped_keil_startup: sc.skippedAsm.map((p) => rel(root, p)),
    defines: defs, startup, startup_note: startup === 'official' ? `使用芯片包里的官方 GCC 启动文件（${chip.startup}）` : '使用项目自带的 GCC 启动文件',
    library, pack: packName,
  };
  if (failed && !errors.length) res.raw_log = (logs.join('\n') + linkLog).slice(-4000);
  if (res.ok) Object.assign(res, await finishArtifacts({ gcc, root, out, elf, map, ld, chip, defs, opt, startup, units }));
  if (notes.length) res.notes = notes;
  res.duration_ms = Date.now() - t0;
  res.message = res.ok ? `GCC 编译成功（${chip.name}，${units.length} 个文件${res.size ? `，Flash ${res.size.flash} 字节 / ${res.size.flash_pct}%，RAM ${res.size.ram} 字节 / ${res.size.ram_pct}%` : ''}）` : `GCC 编译失败：${res.errors} 个错误`;
  return res;
}

/** 生成 hex / bin、统计占用、写 build-info.json（F1 与其他芯片族共用） */
async function finishArtifacts({ gcc, root, out, elf, map, ld, chip, defs, opt, startup, units }) {
  const res = {};
  const hex = path.join(out, 'firmware.hex');
  const bin = path.join(out, 'firmware.bin');
  await run(sibling(gcc, 'objcopy'), ['-O', 'ihex', elf, hex]);
  await run(sibling(gcc, 'objcopy'), ['-O', 'binary', elf, bin]);
  const sz = await run(sibling(gcc, 'size'), ['-B', elf]);
  const m = sz.stdout.split('\n')[1] && sz.stdout.split('\n')[1].trim().split(/\s+/).map(Number);
  if (m && m.length >= 3) {
    const flash = m[0] + m[1]; const ram = m[1] + m[2];
    res.size = { text: m[0], data: m[1], bss: m[2], flash, ram, flash_pct: +(flash * 100 / (chip.flashKB * 1024)).toFixed(1), ram_pct: +(ram * 100 / (chip.ramKB * 1024)).toFixed(1) };
  }
  res.artifacts = { elf: rel(root, elf), hex: rel(root, hex), bin: rel(root, bin), map: rel(root, map), linker_script: rel(root, ld) };
  const sha = (f) => require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const ver = (await run(gcc, ['--version'])).stdout.split('\n')[0].trim();
  res.build_id = 'b_' + Date.now().toString(36) + '_' + sha(elf).slice(0, 8);
  res.hashes = { elf: sha(elf), hex: sha(hex), bin: sha(bin) };
  res.toolchain = ver;
  fs.writeFileSync(path.join(out, 'build-info.json'), JSON.stringify({ build_id: res.build_id, at: new Date().toISOString(), root, chip: chip.name, family: chip.family || 'stm32f1', defines: defs, opt, startup, toolchain: ver, gcc, sources: units.map((u) => rel(root, u)), artifacts: res.artifacts, hashes: res.hashes, size: res.size || null }, null, 1));
  return res;
}

/** pyOCD 下载命令（不执行）。hexFile 相对 root */
function flashArgs({ chip, file, probe, frequency }) {
  const a = ['flash', '-t', chip.pyocdTarget, '--format', /\.bin$/i.test(file) ? 'bin' : 'hex'];
  if (/\.bin$/i.test(file)) a.push('--base-address', '0x08000000');
  if (probe) a.push('-u', probe);
  if (frequency) a.push('-f', String(frequency));
  a.push(file);
  return a;
}

function interpretFlash(r) {
  const t = (r.stdout || '') + '\n' + (r.stderr || '');
  if (r.code === 0 && !/error/i.test(r.stderr || '')) return { ok: true, message: '下载完成（pyOCD）。下载成功不等于程序运行正常，请观察现象或用串口 / 寄存器快照验证。' };
  if (/No (connected |available )?debug probes?/i.test(t)) return { ok: false, reason: 'no_probe', message: '没有检测到调试器：请确认 ST-Link / DAP-Link 已插好、驱动正常，并且没有被 Keil 等其它软件占用。' };
  if (/Target type .* not recognized|not supported|unknown target/i.test(t)) return { ok: false, reason: 'target', message: 'pyOCD 不认识这个芯片型号，可能需要安装对应的芯片支持包（pyocd pack install）。' };
  if (/(locked|read.?out protect)/i.test(t)) return { ok: false, reason: 'protected', message: '芯片处于读保护状态，pyOCD 不能下载。解除读保护会擦除芯片，ZCraft 不会自动执行，请在官方工具中确认后操作。' };
  if (/(fault|Failed to|timeout|No ACK)/i.test(t)) return { ok: false, reason: 'connect', message: '连接芯片失败：检查 SWDIO / SWCLK / GND / 3.3V 接线和供电，必要时按住复位再下载。' };
  return { ok: false, reason: 'unknown', message: '下载失败，请查看输出。' };
}

/**
 * OpenOCD 下载（1.8.0 起内置路线的默认后端）：program <elf> verify reset exit。
 * 结果以 OpenOCD 的真实输出为准："** Programming Finished **" 和 "** Verified OK **" 都出现才算下载成功。
 */
function openocdArgs({ chip, file, probe = 'stlink', anyIdcode = false }) {
  const iface = { 'cmsis-dap': 'interface/cmsis-dap.cfg', jlink: 'interface/jlink.cfg' }[probe] || 'interface/stlink.cfg';
  const a = ['-f', iface];
  if (probe === 'jlink') a.push('-c', 'transport select swd');   // 1.13.0：J-Link 默认是 JTAG，STM32 用 SWD
  if (anyIdcode) a.push('-c', 'set CPUTAPID 0');   // 国产兼容芯片（CKS32 / GD32 等）的 IDCODE 与 ST 不同；只在用户开启后使用
  a.push('-f', chip.openocdTarget || 'target/stm32f1x.cfg', '-c', `program "${String(file).replace(/\\/g, '/')}" verify reset exit`);
  return a;
}

function interpretOpenocd(r) {
  const t = (r.stdout || '') + '\n' + (r.stderr || '');
  if (/\*\* Programming Finished \*\*/.test(t) && /\*\* Verified OK \*\*/.test(t)) return { ok: true, verified: true, message: '下载完成并校验通过（OpenOCD）。下载成功不等于程序运行正常，请读取串口输出或硬件状态验证。' };
  if (/LIBUSB_ERROR_ACCESS|LIBUSB_ERROR_BUSY|resource busy/i.test(t)) return { ok: false, reason: 'busy', message: '调试器被其他软件占用（Keil、STM32CubeProgrammer 等），请关闭后再试。' };
  if (/LIBUSB_ERROR_NOT_SUPPORTED|LIBUSB_ERROR_NOT_FOUND/i.test(t)) return { ok: false, reason: 'driver', message: '调试器驱动不可用：在「开发环境中心 → 内置编译与烧录环境」点"检查并修复"安装 ST-Link 驱动。' };
  if (/open failed|No ST-?LINK|unable to find a matching CMSIS-DAP|No CMSIS-DAP device found|No J-Link device found|jaylink_open|No matching J-Link/i.test(t)) return { ok: false, reason: 'no_probe', message: '没有找到调试器：请确认 ST-Link / DAP-Link / J-Link 已插好；如果刚插上，可以在开发环境中心检查驱动。' };
  if (/UNEXPECTED idcode|expected 1 of 1/i.test(t)) return { ok: false, reason: 'wrong_target', message: '芯片的 IDCODE 和 STM32F1 不一致：可能是国产兼容芯片（CKS32 / GD32 等）或芯片型号填错。请确认芯片型号；确认是兼容芯片后可在项目设置里开启"兼容国产 F103"。' };
  if (/(read protection|is locked|RDP)/i.test(t)) return { ok: false, reason: 'protected', message: '芯片处于读保护状态，不能下载。解除读保护会擦除芯片，ZCraft 不会自动执行。' };
  if (/(unable to connect to the target|init mode failed|Error connecting DP|target voltage may be too low|Target not examined)/i.test(t)) return { ok: false, reason: 'connect', message: '调试器正常，但连不上芯片：检查 SWDIO / SWCLK / GND / 3.3V 接线和目标板供电，必要时按住复位再下载。' };
  if (/(Verify Failed|checksum mismatch|contents differ|flash write failed|failed erasing)/i.test(t)) return { ok: false, reason: 'verify_failed', message: '写入或校验失败：Flash 可能写保护、芯片容量和程序不匹配，或连接不稳定。' };
  return { ok: false, reason: 'unknown', message: '下载失败，请查看输出。' };
}

/**
 * 下载：优先 OpenOCD（安装 ZCraft 时自带），没有时用 pyOCD。
 * 只允许下载工作目录里、由 ZCraft 本次构建记录（build-info.json）对应的产物，并把构建编号和哈希写进结果，
 * 让之后读到的串口输出能对应到"这一次烧进去的固件"。
 */
async function flash({ root, mcu, file, openocd, pyocd, probe, anyIdcode = false, jlink = null, run: runner = run }) {
  const chip = chipInfo(mcu) || require('./armchips').chipInfo(mcu);
  if (!chip) return { ok: false, message: '内置下载路线支持 STM32F0 / F1 / F4 / G0 和 GD32F10x / F30x / F4xx。' };
  if (chip.anyIdcode) anyIdcode = true;   // GD32 的 IDCODE 与 ST 不同
  // 1.13.0：J-Link + 已安装 SEGGER J-Link 软件 → 用 J-Link Commander 下载（下载 hex）
  if (probe === 'jlink' && jlink && jlink.commander) {
    const f2 = file || 'build/zcraft-gcc/firmware.hex';
    const abs2 = path.resolve(root, f2.replace(/\.elf$/i, '.hex'));
    if (!abs2.startsWith(path.resolve(root) + path.sep)) return { ok: false, message: '只能下载工作目录里的程序文件。' };
    if (!fs.existsSync(abs2)) return { ok: false, message: `没有找到 ${rel(root, abs2)}，请先用 GCC 编译成功。` };
    let info2 = null;
    try { info2 = JSON.parse(fs.readFileSync(path.join(path.dirname(abs2), 'build-info.json'), 'utf8')); } catch { /* 用户自己的产物 */ }
    const sha2 = require('crypto').createHash('sha256').update(fs.readFileSync(abs2)).digest('hex');
    const fromBuild2 = info2 && Object.values(info2.hashes || {}).includes(sha2);
    const J = require('./jlink');
    const device = J.jlinkDevice(mcu);
    const r = await J.flash({ jlink, device, hexFile: abs2, runner: runner === run ? undefined : (cmd, args, timeout) => runner(cmd, args, { cwd: root, timeout }) });
    return { ...r, backend: 'jlink', probe: 'jlink', device, jlink_version: jlink.version || '', file: rel(root, abs2), sha256: sha2, build_id: fromBuild2 ? info2.build_id : '', build_time: fromBuild2 ? info2.at : '', chip: chip.name };
  }
  if (!openocd && !pyocd) return { ok: false, message: '没有找到烧录工具（OpenOCD）。在「开发环境中心 → 内置编译与烧录环境」点"检查并修复"自动安装，或使用 Keil 下载。', missing_deps: ['openocd'] };
  const def = openocd ? 'build/zcraft-gcc/firmware.elf' : 'build/zcraft-gcc/firmware.hex';
  const f = file || def;
  const abs = path.resolve(root, f);
  if (!abs.startsWith(path.resolve(root) + path.sep)) return { ok: false, message: '只能下载工作目录里的程序文件。' };
  if (!fs.existsSync(abs)) return { ok: false, message: `没有找到 ${f}，请先用 GCC 编译成功。` };
  let info = null;
  try { info = JSON.parse(fs.readFileSync(path.join(path.dirname(abs), 'build-info.json'), 'utf8')); } catch { /* 用户自己的产物 */ }
  const fileSha = require('crypto').createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
  const fromBuild = info && Object.values(info.hashes || {}).includes(fileSha);
  const meta = { file: rel(root, abs), sha256: fileSha, build_id: fromBuild ? info.build_id : '', build_time: fromBuild ? info.at : '', chip: chip.name };
  if (openocd) {
    const args = openocdArgs({ chip, file: abs, probe, anyIdcode });
    const r = await runner(openocd, args, { cwd: root, timeout: 180000 });
    const io = interpretOpenocd(r);
    if (!io.ok && chip.flashExperimental) io.message += `（${chip.familyName} 通过 OpenOCD 的 STM32F4 驱动下载属于试验性支持，未在真机验证；也可以用 GD-Link / Keil 下载）`;
    if (!io.ok && probe === 'jlink' && /driver|no_probe/.test(io.reason || '')) io.message += '（OpenOCD 使用 J-Link 需要 WinUSB 驱动。建议安装 SEGGER J-Link 软件，ZCraft 会自动改用 J-Link 自己的下载工具）';
    return { ...io, backend: 'openocd', exitCode: r.code, target: (chip.openocdTarget || 'target/stm32f1x.cfg').replace(/^target\/|\.cfg$/g, ''), probe: probe || 'stlink', ...meta, command: ['openocd', ...args.map((a) => a.replace(abs.replace(/\\/g, '/'), f))].join(' '), output: (r.stdout + r.stderr).slice(-3000) };
  }
  const args = flashArgs({ chip, file: abs, probe });
  const r = await runner(pyocd, args, { cwd: root, timeout: 180000 });
  const i = interpretFlash(r);
  return { ...i, backend: 'pyocd', exitCode: r.code, target: chip.pyocdTarget, ...meta, command: ['pyocd', ...args.map((a) => (a === abs ? f : a))].join(' '), output: (r.stdout + r.stderr).slice(-3000) };
}

/**
 * 选择编译方式（任务书 002 / 013）：项目可设 buildBackend = auto | keil | gcc。
 * auto：有 Keil 工程且装了 Keil → Keil（保持用户原有习惯）；否则 STM32F1 且有 GCC → GCC；否则说明缺什么。
 */
function resolveBackend(project, { uv4, gcc }) {
  const want = project.buildBackend || 'auto';
  const f1 = !!chipInfo(project.mcu) || !!require('./armchips').familyOf(project.mcu);
  if (want === 'keil') return { backend: 'keil', tool: 'keil_build', ready: !!uv4 && !!project.keilProject, reason: !uv4 ? '项目设为 Keil，但没有检测到 Keil' : !project.keilProject ? '项目设为 Keil，但文件夹里没有 Keil 工程' : '项目设为 Keil' };
  if (want === 'gcc') return { backend: 'gcc', tool: 'gcc_build', ready: gcc && f1, reason: !f1 ? 'GCC 路线支持 STM32F0 / F1 / F4 / G0 和 GD32F10x / F30x / F4xx' : !gcc ? '项目设为 GCC，但没有找到 arm-none-eabi-gcc' : '项目设为 GCC' };
  if (uv4 && project.keilProject) return { backend: 'keil', tool: 'keil_build', ready: true, reason: '有 Keil 工程且已安装 Keil（自动）' };
  if (f1 && gcc) return { backend: 'gcc', tool: 'gcc_build', ready: true, reason: project.keilProject ? '有 Keil 工程但没有安装 Keil，改用 GCC（自动）' : '没有 Keil 工程，使用 GCC（自动）' };
  return { backend: 'none', tool: '', ready: false, reason: !f1 ? (project.keilProject ? '没有安装 Keil；GCC 路线不支持这个芯片' : '没有可用的编译方式') : '没有安装 Keil，也没有找到 arm-none-eabi-gcc' };
}

module.exports = { writeCompileDb, buildArm, finishArtifacts, resolveBackend, openocdArgs, interpretOpenocd, cmsisDefine, chipInfo, startupSource, linkerScript, appMemory, scan, keilSettings, isArmasm, parseDiagnostics, findGcc, build, flash, flashArgs, interpretFlash, IRQ_MD, IRQ_HD };
