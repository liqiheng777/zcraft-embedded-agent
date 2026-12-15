'use strict';
// 1.30.0：把标准库 / GD32 / CAN / Bootloader 生成器的输出用官方库真编译（-Wall -Wextra -Werror），
// 再和库文件、system 文件、官方启动文件一起链接成 elf；并检查生成的每个中断函数名都在启动文件的向量表里。
// 需要 arm-none-eabi-gcc 和 ZC_STDLIB 目录（默认 /tmp/stdlib）：
//   spl/f1  = STM32F10x_StdPeriph_Lib_V3.5.0
//   spl/f4  = STM32F4xx_DSP_StdPeriph_Lib_V1.8.0（Libraries + Project/STM32F4xx_StdPeriph_Templates + system_stm32f4xx.c + startup/）
//   gd32/f10x、gd32/f30x（inc / src / gd32xxx.h / system_gd32xxx.c）、gd32/core（CMSIS）、gd32/startup
// 这些库只用来测试，不放进产品。没有时测试跳过。
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const LIB = process.env.ZC_STDLIB || '/tmp/stdlib';
const CACHE = path.join(os.tmpdir(), 'zc-splobj');
const has = (...p) => fs.existsSync(path.join(LIB, ...p));
const available = () => spawnSync('arm-none-eabi-gcc', ['--version']).status === 0 && has('spl', 'f1') && has('spl', 'f4') && has('gd32', 'f10x') && has('gd32', 'f30x');

const F1 = path.join(LIB, 'spl', 'f1', 'Libraries');
const F4 = path.join(LIB, 'spl', 'f4', 'Libraries');

/** 每种库：编译选项、头文件路径、要链接的库源文件、system 文件、启动文件、内存大小 */
function target(lib, mcu) {
  const M = String(mcu).toUpperCase();
  if (lib === 'stf1') {
    const hd = /F103[RVZ][CDE]/.test(M);
    const dens = hd ? 'STM32F10X_HD' : 'STM32F10X_MD';
    return {
      key: 'stf1-' + dens,
      cpu: ['-mcpu=cortex-m3', '-mthumb'],
      defs: ['-DUSE_STDPERIPH_DRIVER', '-D' + dens, '-DHSE_VALUE=8000000'],
      inc: [path.join(F1, 'CMSIS/CM3/CoreSupport'), path.join(F1, 'CMSIS/CM3/DeviceSupport/ST/STM32F10x'), path.join(F1, 'STM32F10x_StdPeriph_Driver/inc'), path.join(LIB, 'spl/f1/Project/STM32F10x_StdPeriph_Template')],
      libsrc: ['gpio', 'rcc', 'usart', 'tim', 'i2c', 'spi', 'adc', 'can', 'exti', 'flash'].map((x) => path.join(F1, `STM32F10x_StdPeriph_Driver/src/stm32f10x_${x}.c`)).concat([path.join(F1, 'STM32F10x_StdPeriph_Driver/src/misc.c')]),
      system: path.join(F1, 'CMSIS/CM3/DeviceSupport/ST/STM32F10x/system_stm32f10x.c'),
      startup: path.join(F1, `CMSIS/CM3/DeviceSupport/ST/STM32F10x/startup/TrueSTUDIO/startup_stm32f10x_${hd ? 'hd' : 'md'}.s`),
      flashKB: hd ? 256 : 64, ramKB: hd ? 48 : 20,
    };
  }
  if (lib === 'stf4') {
    const def = /F401/.test(M) ? 'STM32F401xx' : /F411/.test(M) ? 'STM32F411xE' : /F429/.test(M) ? 'STM32F429_439xx' : 'STM32F40_41xxx';
    const st = { STM32F401xx: 'startup_stm32f401xx.s', STM32F411xE: 'startup_stm32f411xe.s', STM32F429_439xx: 'startup_stm32f429_439xx.s', STM32F40_41xxx: 'startup_stm32f40_41xxx.s' }[def];
    return {
      key: 'stf4-' + def,
      cpu: ['-mcpu=cortex-m4', '-mthumb', '-mfpu=fpv4-sp-d16', '-mfloat-abi=hard'],
      defs: ['-DUSE_STDPERIPH_DRIVER', '-D' + def, '-DHSE_VALUE=8000000'],
      inc: [path.join(F4, 'CMSIS/Include'), path.join(F4, 'CMSIS/Device/ST/STM32F4xx/Include'), path.join(F4, 'STM32F4xx_StdPeriph_Driver/inc'), path.join(LIB, 'spl/f4/Project/STM32F4xx_StdPeriph_Templates')],
      libsrc: ['gpio', 'rcc', 'usart', 'tim', 'i2c', 'spi', 'adc', 'can', 'exti', 'syscfg', 'pwr', 'flash'].map((x) => path.join(F4, `STM32F4xx_StdPeriph_Driver/src/stm32f4xx_${x}.c`)).concat([path.join(F4, 'STM32F4xx_StdPeriph_Driver/src/misc.c')]),
      system: path.join(LIB, 'spl/f4/system_stm32f4xx.c'),
      startup: path.join(LIB, 'spl/f4/startup', st),
      flashKB: 256, ramKB: 64,
    };
  }
  if (lib === 'hal') {
    // 1.30.0：HAL 工程整体链接（Bootloader 用）。需要 ZC_STLIB（默认 /tmp/stlib）里的 ST 官方 HAL 仓库
    const ST = process.env.ZC_STLIB || '/tmp/stlib';
    const f4 = /F4/.test(M);
    const fam = f4 ? 'f4' : 'f1';
    const def = f4 ? (/F401/.test(M) ? (/F401.?[BC]/.test(M) ? 'STM32F401xC' : 'STM32F401xE') : /F411/.test(M) ? 'STM32F411xE' : /F429/.test(M) ? 'STM32F429xx' : 'STM32F407xx') : (/F103.?[CDE]/.test(M) ? 'STM32F103xE' : 'STM32F103xB');
    const drv = path.join(ST, `stm32${fam}xx_hal_driver`);
    const conf = path.join(CACHE, 'halconf-' + fam);
    fs.mkdirSync(conf, { recursive: true });
    fs.copyFileSync(path.join(drv, 'Inc', `stm32${fam}xx_hal_conf_template.h`), path.join(conf, `stm32${fam}xx_hal_conf.h`));
    const big = /F103.?[CDE]/.test(M);
    return {
      key: 'hal-' + def,
      cpu: f4 ? ['-mcpu=cortex-m4', '-mthumb', '-mfpu=fpv4-sp-d16', '-mfloat-abi=hard'] : ['-mcpu=cortex-m3', '-mthumb'],
      defs: ['-DUSE_HAL_DRIVER', '-D' + def],
      inc: [conf, path.join(drv, 'Inc'), path.join(ST, `cmsis_device_${fam}`, 'Include'), path.join(ST, 'cmsis_core', 'Include'), path.join(ST, 'cmsis_core', 'CMSIS', 'Core', 'Include')],
      libsrc: ['', '_cortex', '_rcc', '_rcc_ex', '_gpio', '_uart', '_dma', '_flash', '_flash_ex', '_pwr', '_can'].map((x) => path.join(drv, 'Src', `stm32${fam}xx_hal${x}.c`)).concat(f4 ? [path.join(drv, 'Src', 'stm32f4xx_hal_flash_ramfunc.c')] : []),
      system: path.join(ST, `cmsis_device_${fam}`, 'Source', 'Templates', `system_stm32${fam}xx.c`),
      startup: path.join(ST, `cmsis_device_${fam}`, 'Source', 'Templates', 'gcc', `startup_${def.toLowerCase()}.s`),
      flashKB: f4 ? 1024 : big ? 256 : 64, ramKB: f4 ? 128 : big ? 48 : 20,
    };
  }
  // gd
  const f30 = /GD32F30/.test(M);
  const line = f30 ? 'f30x' : 'f10x';
  const big = /GD32F\d{3}[A-Z][CDE]/.test(M);
  const dens = f30 ? 'GD32F30X_HD' : big ? 'GD32F10X_HD' : 'GD32F10X_MD';
  const dir = path.join(LIB, 'gd32', line);
  return {
    key: 'gd-' + dens,
    cpu: f30 ? ['-mcpu=cortex-m4', '-mthumb', '-mfpu=fpv4-sp-d16', '-mfloat-abi=hard'] : ['-mcpu=cortex-m3', '-mthumb'],
    defs: ['-D' + dens],
    inc: [path.join(LIB, 'gd32/core'), dir, path.join(dir, 'inc')],
    libsrc: ['gpio', 'rcu', 'usart', 'timer', 'i2c', 'spi', 'adc', 'can', 'exti', 'misc', 'pmu', 'fmc'].map((x) => path.join(dir, 'src', `gd32${line}_${x}.c`)),
    system: path.join(dir, `system_gd32${line}.c`),
    startup: path.join(LIB, 'gd32/startup', `startup_gd32${line}_${dens.slice(-2).toLowerCase()}.S`),
    flashKB: big || f30 ? 256 : 64, ramKB: big || f30 ? 48 : 20,
  };
}

const ldScript = (flashOrigin, flashKB, ramKB) => `ENTRY(Reset_Handler)
_estack = ORIGIN(RAM) + LENGTH(RAM);
_Min_Heap_Size = 0x0;
_Min_Stack_Size = 0x400;
MEMORY
{
  FLASH (rx) : ORIGIN = ${flashOrigin}, LENGTH = ${flashKB}K
  RAM (xrw)  : ORIGIN = 0x20000000, LENGTH = ${ramKB}K
}
SECTIONS
{
  .isr_vector : { . = ALIGN(4); KEEP(*(.isr_vector)) . = ALIGN(4); } >FLASH
  .text : { . = ALIGN(4); *(.text) *(.text*) *(.glue_7) *(.glue_7t) *(.eh_frame) KEEP(*(.init)) KEEP(*(.fini)) . = ALIGN(4); _etext = .; } >FLASH
  .rodata : { . = ALIGN(4); *(.rodata) *(.rodata*) . = ALIGN(4); } >FLASH
  .ARM.extab : { *(.ARM.extab* .gnu.linkonce.armextab.*) } >FLASH
  .ARM : { __exidx_start = .; *(.ARM.exidx*) __exidx_end = .; } >FLASH
  .preinit_array : { PROVIDE_HIDDEN (__preinit_array_start = .); KEEP (*(.preinit_array*)) PROVIDE_HIDDEN (__preinit_array_end = .); } >FLASH
  .init_array : { PROVIDE_HIDDEN (__init_array_start = .); KEEP (*(SORT(.init_array.*))) KEEP (*(.init_array*)) PROVIDE_HIDDEN (__init_array_end = .); } >FLASH
  .fini_array : { PROVIDE_HIDDEN (__fini_array_start = .); KEEP (*(SORT(.fini_array.*))) KEEP (*(.fini_array*)) PROVIDE_HIDDEN (__fini_array_end = .); } >FLASH
  _sidata = LOADADDR(.data);
  .data : { . = ALIGN(4); _sdata = .; *(.data) *(.data*) . = ALIGN(4); _edata = .; } >RAM AT> FLASH
  .bss : { . = ALIGN(4); _sbss = .; __bss_start__ = _sbss; *(.bss) *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; __bss_end__ = _ebss; } >RAM
  ._user_heap_stack : { . = ALIGN(8); PROVIDE ( end = . ); PROVIDE ( _end = . ); . = . + _Min_Heap_Size; . = . + _Min_Stack_Size; . = ALIGN(8); } >RAM
  /DISCARD/ : { libc.a ( * ) libm.a ( * ) libgcc.a ( * ) }
}
`;

function gcc(args, cwd) { return spawnSync('arm-none-eabi-gcc', args, { cwd, encoding: 'utf8' }); }

/** 把库源文件、system 文件、启动文件编译成 .o（按库和型号缓存，库的警告不管） */
function libObjects(T) {
  const dir = path.join(CACHE, T.key);
  const stamp = path.join(dir, 'ok');
  if (fs.existsSync(stamp)) return fs.readdirSync(dir).filter((f) => f.endsWith('.o')).map((f) => path.join(dir, f));
  fs.mkdirSync(dir, { recursive: true });
  const objs = [];
  for (const src of [...T.libsrc, T.system, T.startup]) {
    const o = path.join(dir, path.basename(src).replace(/\.[csS]$/, '') + '.o');
    const r = gcc([...T.cpu, '-std=gnu99', T.key.startsWith('hal-') ? '-Os' : '-O1', '-ffunction-sections', '-fdata-sections', ...T.defs, ...T.inc.map((i) => '-I' + i), '-w', '-c', src, '-o', o]);
    if (r.status !== 0) throw new Error(`库文件编译失败 ${src}\n${r.stderr.slice(0, 1500)}`);
    objs.push(o);
  }
  fs.writeFileSync(stamp, '1');
  return objs;
}

/**
 * 编译并链接一份生成结果。
 * opts：{ lib: 'stf1' | 'stf4' | 'gd', mcu, main（可选，main.c 内容）, flashOrigin, flashKB, link（默认 true） }
 * 返回 { ok, out, size: { text, data, bss }, missingHandlers }
 */
function compile(gen, opts) {
  const T = target(opts.lib, opts.mcu);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-spl-'));
  for (const [rel, text] of Object.entries(gen.files)) { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
  const srcDirs = [...new Set(Object.keys(gen.files).map((f) => path.dirname(path.join(dir, f))))];
  const main = opts.main === false ? false : opts.main || `#include "zc_board.h"\nint main(void)\n{\n  if (ZC_SystemClock_Config() != 0) { for (;;) { } }\n  (void)ZC_Board_Init();\n  for (;;) { }\n}\n`;
  if (main !== false) fs.writeFileSync(path.join(dir, 'main.c'), main);
  // GD32F10x 的 gd32f10x_libopt.h（官方模板也一样）包含 gd32f10x_enet.h，它在 -Wall 下报"static 函数没定义"——库本身的问题。
  // 非互联型（CL）没有以太网，测试时用去掉这一行的 libopt.h（生成结果的说明里也提示了用户）
  if (T.key.startsWith('gd-GD32F10X') && !/_CL$/.test(T.key)) {
    const src = path.join(LIB, 'gd32', 'f10x', 'inc', 'gd32f10x_libopt.h');
    fs.mkdirSync(path.join(dir, 'zc_libopt'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'zc_libopt', 'gd32f10x_libopt.h'), fs.readFileSync(src, 'utf8').replace(/^#include "gd32f10x_enet.h"\s*$/m, ''));
    srcDirs.unshift(path.join(dir, 'zc_libopt'));
  }
  // 库的头文件用 -isystem：库自己头文件里的警告不算生成代码的问题
  const inc = [...srcDirs, dir].map((i) => '-I' + i).concat(T.inc.flatMap((i) => ['-isystem', i]));
  const srcs = Object.keys(gen.files).filter((f) => f.endsWith('.c')).map((f) => path.join(dir, f)).concat(main !== false ? [path.join(dir, 'main.c')] : []);
  let out = '';
  const objs = [];
  for (const s of srcs) {
    const o = path.join(dir, crypto.createHash('md5').update(s).digest('hex').slice(0, 8) + '.o');
    const r = gcc([...T.cpu, '-std=c99', opts.opt || '-O1', '-ffunction-sections', '-fdata-sections', '-Wall', '-Wextra', '-Werror', ...T.defs, ...(opts.defs || []), ...inc, '-c', s, '-o', o]);
    if (r.status !== 0) out += `--- ${path.relative(dir, s)}\n${r.stderr}\n`;
    objs.push(o);
  }
  // 生成的中断函数名必须在启动文件的向量表里，否则编译能过但永远不会进中断
  const vec = fs.readFileSync(T.startup, 'utf8');
  const missingHandlers = [];
  for (const [rel, text] of Object.entries(gen.files)) {
    if (!rel.endsWith('.c')) continue;
    for (const m of text.matchAll(/^void (\w+_IRQHandler)\(void\)/gm)) if (!new RegExp(`\\b${m[1]}\\b`).test(vec)) missingHandlers.push(m[1]);
  }
  let size = null;
  if (!out && opts.link !== false) {
    const lib = libObjects(T);
    const ld = path.join(dir, 'link.ld');
    fs.writeFileSync(ld, opts.ld || ldScript(opts.flashOrigin || '0x08000000', opts.flashKB || T.flashKB, T.ramKB));
    const elf = path.join(dir, 'fw.elf');
    // 不链接 crt0：补上 __libc_init_array 要的 _init / _fini
    fs.writeFileSync(path.join(dir, 'zc_stubs.c'), 'void _init(void);\nvoid _fini(void);\nvoid _init(void) { }\nvoid _fini(void) { }\n');
    const so = path.join(dir, 'zc_stubs.o');
    gcc([...T.cpu, '-c', path.join(dir, 'zc_stubs.c'), '-o', so]);
    objs.push(so);
    const r = gcc([...T.cpu, '-T' + ld, '-Wl,--gc-sections', '--specs=nano.specs', '--specs=nosys.specs', '-nostartfiles', ...objs, ...lib, '-o', elf]);
    if (r.status !== 0) out += `--- 链接\n${r.stderr}\n`;
    else {
      const sz = spawnSync('arm-none-eabi-size', [elf], { encoding: 'utf8' }).stdout.trim().split('\n')[1].trim().split(/\s+/).map(Number);
      size = { text: sz[0], data: sz[1], bss: sz[2] };
    }
  }
  if (!process.env.ZC_KEEP) fs.rmSync(dir, { recursive: true, force: true });
  else out += `\n(保留在 ${dir})`;
  return { ok: !out && !missingHandlers.length, out, size, missingHandlers, files: srcs.length };
}

module.exports = { compile, available, target, ldScript, libObjects, LIB };
