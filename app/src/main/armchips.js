'use strict';
/**
 * 1.11.0：ARM Cortex-M 芯片族（内置 GCC 路线）
 *
 * STM32F1 的芯片包随 ZCraft 内置；STM32F0 / F4 / G0、GD32F10x / F30x / F4xx 的芯片包（CMSIS 设备头文件、GCC 启动文件、
 * system 文件、HAL / 标准库源码）在用户第一次开发这些芯片时按需下载（chippacks.js），编译器和 OpenOCD 共用内置的那一套。
 *
 * 型号 → { family, cpu, fpu, flashKB, ramKB, define, startup, openocdTarget, pack }
 * 启动文件按芯片包里实际存在的文件选（ST：startup_stm32f401xc.s / startup_stm32f407xx.s / startup_stm32f412cx.s；
 * GD：startup_gd32f30x_hd.S / startup_gd32f407_427.S），找不到对应文件时如实报告，不猜。
 */
const fs = require('fs');
const path = require('path');

const SIZE_KB = { 4: 16, 6: 32, 8: 64, B: 128, C: 256, D: 384, E: 512, F: 768, G: 1024, H: 1536, I: 2048 };
const SIZE_ORDER = ['4', '6', '8', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];

/* RAM（KB，连续主 SRAM，不含 CCM / 备份 SRAM）：按产品线，部分按容量 */
const RAM = {
  stm32f0: { '030': (s) => ({ 4: 4, 6: 4, 8: 8, C: 32 }[s] || 8), '031': () => 4, '038': () => 4, '042': () => 6, '048': () => 6, '051': () => 8, '058': () => 8, '070': (s) => (s === 'B' ? 16 : 6), '071': () => 16, '072': () => 16, '078': () => 16, '091': () => 32, '098': () => 32 },
  stm32f4: { '401': (s) => (/[DE]/.test(s) ? 96 : 64), '405': () => 128, '407': () => 128, '410': () => 32, '411': () => 128, '412': () => 256, '413': () => 320, '415': () => 128, '417': () => 128, '423': () => 320, '427': () => 192, '429': () => 192, '437': () => 192, '439': () => 192, '446': () => 128, '469': () => 320, '479': () => 320 },
  stm32g0: { '030': () => 8, '031': () => 8, '041': () => 8, '050': () => 18, '051': () => 18, '061': () => 18, '070': () => 36, '071': () => 36, '081': () => 36, '0B0': () => 144, '0B1': () => 144, '0C1': () => 144 },
  gd32f10x: { '101': (s) => ({ 4: 6, 6: 10, 8: 10, B: 16, C: 32, D: 48, E: 48, F: 80, G: 80, I: 80, K: 80 }[s] || 16), '103': (s) => ({ 4: 6, 6: 10, 8: 20, B: 20, C: 48, D: 64, E: 64, F: 96, G: 96, I: 96, K: 96 }[s] || 20), '105': () => 64, '107': () => 96 },
  gd32f30x: { '303': (s) => ({ B: 48, C: 48, D: 64, E: 64, F: 96, G: 96, I: 96, K: 96 }[s] || 48), '305': () => 96, '307': () => 96 },
  gd32f4xx: { '405': () => 192, '407': () => 192, '425': () => 192, '427': () => 192, '450': () => 256, '470': () => 256 },
};

const FAMILIES = {
  stm32f1: { name: 'STM32F1', vendor: 'st', cpu: 'cortex-m3', fpu: null, openocd: 'target/stm32f1x.cfg', pack: 'stm32f1', builtin: true, re: /^(?:STM32)?F(10[0-7])([CFGHRTVZ])([468BCDEFG])/ },
  stm32f0: { name: 'STM32F0', vendor: 'st', cpu: 'cortex-m0', fpu: null, openocd: 'target/stm32f0x.cfg', pack: 'stm32f0', re: /^(?:STM32)?F(0(?:3[018]|4[28]|5[18]|7[0128]|9[18]))([FGKCRV])([468BC])/ },
  stm32f4: { name: 'STM32F4', vendor: 'st', cpu: 'cortex-m4', fpu: 'fpv4-sp-d16', openocd: 'target/stm32f4x.cfg', pack: 'stm32f4', re: /^(?:STM32)?F(4(?:0[157]|1[0-7]|2[379]|3[79]|46|69|79))([CJMORVZAIN])([BCDEGHI])/ },
  stm32g0: { name: 'STM32G0', vendor: 'st', cpu: 'cortex-m0plus', fpu: null, openocd: 'target/stm32g0x.cfg', pack: 'stm32g0', re: /^(?:STM32)?G(0(?:3[01]|41|5[01]|61|7[01]|81|B[01]|C1))([FGKCRVEJM])([468BCE])/ },
  gd32f10x: { name: 'GD32F10x', vendor: 'gd', cpu: 'cortex-m3', fpu: null, openocd: 'target/stm32f1x.cfg', anyIdcode: true, pack: 'gd32', re: /^GD32F(10[1357])([CRTVZ])([468BCDEFGIK])/ },
  gd32f30x: { name: 'GD32F30x', vendor: 'gd', cpu: 'cortex-m4', fpu: 'fpv4-sp-d16', openocd: 'target/stm32f1x.cfg', anyIdcode: true, pack: 'gd32', re: /^GD32F(30[357])([CRVZ])([BCDEFGIK])/ },
  gd32f4xx: { name: 'GD32F4xx', vendor: 'gd', cpu: 'cortex-m4', fpu: 'fpv4-sp-d16', openocd: 'target/stm32f4x.cfg', anyIdcode: true, flashExperimental: true, pack: 'gd32', re: /^GD32F(4(?:05|07|25|27|50|70))([RVZIK])([EGIK])/ },
};

function familyOf(mcu) {
  const m = String(mcu || '').toUpperCase().replace(/\s+/g, '');
  for (const [id, f] of Object.entries(FAMILIES)) { const x = m.match(f.re); if (x) return { id, f, x }; }
  return null;
}

/** 在 ST 芯片包里挑启动文件：按产品线，后缀是 xx（任意）/ x<容量>（容量不超过）/ <封装>x（封装一致） */
function pickStStartup(files, prefix, line, pins, size) {
  const cands = files.map((f) => f.match(new RegExp('^startup_' + prefix + '(' + line.toLowerCase() + ')(x[0-9a-z]|[a-z]x)\\.s$', 'i'))).filter(Boolean);
  if (!cands.length) return null;
  const exact = (suf) => cands.find((c) => c[2].toLowerCase() === suf);
  if (exact('xx')) return exact('xx')[0];
  const pin = cands.find((c) => /^[a-z]x$/.test(c[2]) && c[2][0].toUpperCase() === pins);
  if (pin) return pin[0];
  const bySize = cands.filter((c) => /^x[0-9a-z]$/.test(c[2])).map((c) => ({ f: c[0], o: SIZE_ORDER.indexOf(c[2][1].toUpperCase()) })).filter((c) => c.o >= 0).sort((a, b) => a.o - b.o);
  const want = SIZE_ORDER.indexOf(size);
  const hit = bySize.find((c) => c.o >= want) || null;
  return hit ? hit.f : null;
}
function stDefine(startupFile, prefix) {
  const m = startupFile.match(new RegExp('^startup_' + prefix + '(\\w+?)(x[0-9a-z]|[a-z]x)\\.s$', 'i'));
  const suf = m[2].toLowerCase() === 'xx' ? 'xx' : /^x/.test(m[2]) ? 'x' + m[2][1].toUpperCase() : m[2][0].toUpperCase() + 'x';
  return prefix.toUpperCase() + m[1].toUpperCase() + suf;
}

/** GD32：启动文件和型号宏（GD32F10X_MD / GD32F30X_HD / GD32F407） */
function gdPick(fid, line, size, flashKB) {
  if (fid === 'gd32f10x') {
    const d = line === '105' || line === '107' ? 'cl' : flashKB <= 128 ? 'md' : flashKB <= 512 ? 'hd' : 'xd';
    return { startup: `startup_gd32f10x_${d}.S`, define: 'GD32F10X_' + d.toUpperCase(), variant: 'gd32f10x' };
  }
  if (fid === 'gd32f30x') {
    const d = line === '305' || line === '307' ? 'cl' : flashKB <= 512 ? 'hd' : 'xd';
    return { startup: `startup_gd32f30x_${d}.S`, define: 'GD32F30X_' + d.toUpperCase(), variant: 'gd32f30x' };
  }
  if (fid === 'gd32f4xx') {
    const s = /^(405|425)$/.test(line) ? '405_425' : /^(407|427)$/.test(line) ? '407_427' : '450_470';
    return { startup: `startup_gd32f${s}.S`, define: 'GD32F' + line, variant: 'gd32f4xx' };
  }
  return null;
}

/**
 * 型号信息。packDir：该芯片族芯片包所在目录（已安装时）；没装时只返回基本信息和 pack 名，build 时提示安装。
 */
function chipInfo(mcu, packDir = '') {
  const hit = familyOf(mcu);
  if (!hit) return null;
  const { id, f, x } = hit;
  const [, line, pins, size] = x;
  const flashKB = SIZE_KB[size] || 64;
  const ramFn = (RAM[id] || {})[line];
  const ramKB = ramFn ? ramFn(size) : 8;
  const base = {
    family: id, familyName: f.name, vendor: f.vendor, cpu: f.cpu, fpu: f.fpu, line, pins, sizeCode: size, flashKB, ramKB,
    openocdTarget: f.openocd, anyIdcode: !!f.anyIdcode, flashExperimental: !!f.flashExperimental, pack: f.pack, builtinPack: !!f.builtin,
    name: (f.vendor === 'gd' ? 'GD32F' : id === 'stm32g0' ? 'STM32G' : 'STM32F') + line + pins + size,
  };
  if (id === 'stm32f1') return null;   // F1 仍由 gccbuild.js 原有逻辑处理（内置芯片包、通用启动代码）
  if (f.vendor === 'st') {
    const prefix = id === 'stm32g0' ? 'stm32g' : 'stm32f';
    const gccDir = packDir ? path.join(packDir, 'Device', 'Source', 'gcc') : '';
    let files = [];
    try { files = gccDir ? fs.readdirSync(gccDir) : []; } catch { files = []; }
    const st = files.length ? pickStStartup(files, prefix, line, pins, size) : null;
    base.startup = st || '';
    base.define = st ? stDefine(st, prefix) : '';
    base.halPrefix = { stm32f0: 'stm32f0xx', stm32f4: 'stm32f4xx', stm32g0: 'stm32g0xx' }[id];
    base.deviceHeader = base.halPrefix + '.h';
  } else {
    const g = gdPick(id, line, size, flashKB);
    Object.assign(base, g, { deviceHeader: g.variant + '.h', halPrefix: g.variant });
  }
  return base;
}

/** 芯片包目录布局（scripts/build-packs.js 生成） */
function packLayout(packDir, chip) {
  if (!packDir) return null;
  if (chip.vendor === 'st') {
    return {
      includes: [path.join(packDir, 'CMSIS', 'Core', 'Include'), path.join(packDir, 'Device', 'Include')],
      startup: chip.startup ? path.join(packDir, 'Device', 'Source', 'gcc', chip.startup) : '',
      system: path.join(packDir, 'Device', 'Source', `system_${chip.halPrefix}.c`),
      halInc: path.join(packDir, 'HAL', 'Inc'), halSrc: path.join(packDir, 'HAL', 'Src'),
      halConfTemplate: path.join(packDir, 'HAL', 'Inc', `${chip.halPrefix}_hal_conf_template.h`),
      halConfName: `${chip.halPrefix}_hal_conf.h`, halHeader: `${chip.halPrefix}_hal.h`,
    };
  }
  const v = chip.variant;
  return {
    includes: [path.join(packDir, 'CMSIS', 'Core'), path.join(packDir, v, 'CMSIS')],
    startup: path.join(packDir, 'startup', chip.startup),
    system: path.join(packDir, v, 'CMSIS', `system_${v}.c`),
    splInc: path.join(packDir, v, 'SPL', 'inc'), splSrc: path.join(packDir, v, 'SPL', 'src'),
    libopt: `${v}_libopt.h`,
  };
}

function cpuFlags(chip) {
  const f = [`-mcpu=${chip.cpu}`, '-mthumb'];
  if (chip.fpu) f.push(`-mfpu=${chip.fpu}`, '-mfloat-abi=hard');
  return f;
}

module.exports = { FAMILIES, familyOf, chipInfo, packLayout, cpuFlags, pickStStartup, stDefine, SIZE_KB };
