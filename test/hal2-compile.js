'use strict';
// 1.28.0：把 F4 / G0 生成器的输出用官方 HAL 真编译（-Wall -Wextra -Werror），供 v1280.test.js 和手工检查用。
// 需要 arm-none-eabi-gcc 和 ST 官方仓库：stm32f4xx_hal_driver、cmsis_device_f4、stm32g0xx_hal_driver、cmsis_device_g0、cmsis_core
// （放在 ZC_STLIB 目录下，默认 /tmp/stlib；没有时测试跳过）。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const LIB = process.env.ZC_STLIB || '/tmp/stlib';
const available = () => spawnSync('arm-none-eabi-gcc', ['--version']).status === 0 && ['stm32f4xx_hal_driver', 'cmsis_device_f4', 'stm32g0xx_hal_driver', 'cmsis_device_g0', 'cmsis_core'].every((d) => fs.existsSync(path.join(LIB, d)));

// 型号 → 编译宏
const DEF = (ref) => {
  const r = ref.toUpperCase();
  if (/F103.?[468B]/.test(r)) return ['f1', 'STM32F103xB'];   // 1.30.0：F1 的 HAL（CAN、Bootloader 生成器用）
  if (/F103.?[CDE]/.test(r)) return ['f1', 'STM32F103xE'];
  if (/F401.?[BC]/.test(r)) return ['f4', 'STM32F401xC'];
  if (/F401/.test(r)) return ['f4', 'STM32F401xE'];
  if (/F411/.test(r)) return ['f4', 'STM32F411xE'];
  if (/F407/.test(r)) return ['f4', 'STM32F407xx'];
  if (/F429/.test(r)) return ['f4', 'STM32F429xx'];
  if (/G030/.test(r)) return ['g0', 'STM32G030xx'];
  if (/G031/.test(r)) return ['g0', 'STM32G031xx'];
  if (/G070/.test(r)) return ['g0', 'STM32G070xx'];
  if (/G071/.test(r)) return ['g0', 'STM32G071xx'];
  if (/G0B1/.test(r)) return ['g0', 'STM32G0B1xx'];
  return null;
};

/** 编译一份生成结果；返回 { ok, out } */
function compile(gen, mcu) {
  const [fam, def] = DEF(mcu);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-hal2-'));
  for (const [rel, text] of Object.entries(gen.files)) { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
  const drv = `stm32${fam}xx_hal_driver`;
  const dev = `cmsis_device_${fam}`;
  const conf = `stm32${fam}xx_hal_conf`;
  fs.copyFileSync(path.join(LIB, drv, 'Inc', conf + '_template.h'), path.join(dir, conf + '.h'));
  const cpu = fam === 'f4' ? ['-mcpu=cortex-m4', '-mthumb', '-mfpu=fpv4-sp-d16', '-mfloat-abi=hard'] : fam === 'f1' ? ['-mcpu=cortex-m3', '-mthumb'] : ['-mcpu=cortex-m0plus', '-mthumb'];
  const inc = ['-I' + dir, '-I' + path.join(dir, 'zc_gen'), '-I' + path.join(LIB, drv, 'Inc'), '-I' + path.join(LIB, dev, 'Include'), '-I' + path.join(LIB, 'cmsis_core', 'Include'), '-I' + path.join(LIB, 'cmsis_core', 'CMSIS', 'Core', 'Include')];
  const srcs = Object.keys(gen.files).filter((f) => f.endsWith('.c'));
  let out = '';
  for (const s of srcs) {
    const r = spawnSync('arm-none-eabi-gcc', [...cpu, '-std=c99', '-O1', '-Wall', '-Wextra', '-Werror', '-D' + def, '-DUSE_HAL_DRIVER', ...inc, '-c', path.join(dir, s), '-o', path.join(dir, path.basename(s) + '.o')], { encoding: 'utf8' });
    if (r.status !== 0) out += `--- ${s}\n${r.stderr}\n`;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: !out, out, files: srcs.length };
}

module.exports = { compile, available, DEF };
