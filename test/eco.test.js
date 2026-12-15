/** 芯片生态适配层（V2.1 第 4 节）：生态识别、能力等级、真实依赖检测、工程识别 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const E = require('../app/src/main/ecosystems');

test('芯片型号 → 生态；空型号和未知型号归为"其他 / 未知"，仍有 L1 通用能力', () => {
  const m = (x) => E.forMcu(x).id;
  assert.deepStrictEqual(
    ['STM32F103C8T6', 'stm32f407vet6', 'GD32F103C8T6', 'CH32V003F4P6', 'STC89C52RC', 'IAP15W4K58S4', 'ESP32-S3', 'ESP8266', 'ATmega328P', 'RP2040', 'nRF52840', 'MSP430G2553', 'LPC1768', 'TMS320F28335', 'XYZ123', ''].map(m),
    ['stm32f1', 'stm32', 'gd32', 'ch32', 'c51', 'c51', 'esp32', 'esp32', 'arduino', 'rp2040', 'nrf', 'msp430', 'nxp', 'c2000', 'generic', 'generic']);
  const g = E.describe('XYZ123');
  assert.ok(g.unknown);
  assert.ok(g.levels.L1.reached);
  assert.strictEqual(g.caps.chat.available, true);
  assert.strictEqual(g.caps.build.available, false);
});

test('每个生态都声明全部能力，且等级不能掩盖不支持的细项', () => {
  for (const e of E.ECOSYSTEMS) {
    for (const k of Object.keys(E.CAP_NAMES)) assert.ok(e.caps[k], `${e.id} 缺少能力 ${k}`);
    for (const c of Object.values(e.caps)) {
      assert.ok(['implemented', 'partial', 'unsupported'].includes(c.status));
      assert.ok(['none', 'simulated', 'real'].includes(c.verified));
      assert.ok(c.note, '每项都要有说明');
      if (c.status === 'unsupported') assert.strictEqual(c.verified, 'none');
    }
  }
  // 没有任何能力被标成真实验证通过（目前没有真实环境测试）
  assert.ok(!E.ECOSYSTEMS.some((e) => Object.values(e.caps).some((c) => c.verified === 'real')));
  const f1 = E.describe('STM32F103C8T6');
  assert.ok(f1.levels.L5.reached);
  const c51 = E.describe('STC89C52RC');
  assert.ok(c51.levels.L3.reached, 'C51 有编译');
  assert.deepStrictEqual(c51.levels.L3.missing, [], '1.11.0：STC 用 stcgal 下载');
  assert.ok(!c51.levels.L4.reached, '51 没有调试器读取');
});

test('能力可用性取决于真实依赖检测：缺 Keil / pyOCD 时不可用，并列出缺的组件', () => {
  const none = E.describe('STM32F103C8T6', {});
  assert.strictEqual(none.caps.build.status, 'implemented');
  assert.strictEqual(none.caps.build.available, false);
  assert.deepStrictEqual(none.caps.build.missing_deps, ['keil-mdk|arm-gcc'], '1.7.0：Keil 或 GCC 任一即可');
  assert.strictEqual(E.describe('STM32F103C8T6', { 'arm-gcc': { found: true } }).caps.build.available, true, '只有 GCC 也能编译 STM32F1');
  assert.deepStrictEqual(none.caps.probe_read.missing_deps, ['pyocd|openocd']);
  const withOcd = E.describe('STM32F103C8T6', { openocd: { found: true }, 'keil-mdk': { found: true } });
  assert.strictEqual(withOcd.caps.probe_read.available, true, 'pyOCD 或 OpenOCD 任一即可');
  assert.strictEqual(withOcd.caps.build.available, true);
  assert.match(E.describe('STC8H8K64U', {}).caps.build.note, /SDCC/, '1.11.0：51 没有 Keil C51 时用适配包里的 SDCC');
});

test('不支持的能力对应的工具对 AI 隐藏', () => {
  assert.deepStrictEqual(E.hiddenTools('STM32F103C8T6'), ['c51_build', 'c51_flash', 'arduino_build', 'arduino_upload'], 'F1 内置不需要芯片适配包；1.15.0 起仍可安装调试工具包、官方例程库');
  assert.ok(!E.hiddenTools('STM32F407VET6').includes('gcc_build'), '1.11.0：F4 有 GCC 路线');
  assert.ok(E.hiddenTools('ESP32').includes('keil_build') && !E.hiddenTools('ESP32').includes('arduino_build'));
  assert.ok(E.hiddenTools('STM32F407VET6').includes('register_snapshot'));
  assert.ok(E.hiddenTools('STM32F407VET6').includes('gpio_plan'));
  assert.ok(!E.hiddenTools('STM32F407VET6').includes('keil_build'));
  for (const t of ['keil_build', 'keil_flash', 'register_snapshot', 'calc_clock']) assert.ok(E.hiddenTools('ESP32').includes(t), t);
  assert.ok(E.hiddenTools('STC89C52RC').includes('keil_flash'));
  assert.ok(!E.hiddenTools('STC89C52RC').includes('keil_build'));
  assert.ok(!E.hiddenTools('STC89C52RC').includes('c51_flash'));
  assert.ok(E.hiddenTools('').includes('register_snapshot'), '未知芯片不能读寄存器');
});

function proj(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-eco-'));
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); }
  return d;
}

test('工程识别：Keil / CubeMX / PlatformIO / ESP-IDF / Pico / Arduino / 矛盾证据 / 无证据', () => {
  const k = E.detectProject(proj({ 'MDK-ARM/demo.uvprojx': '<Project><Targets><Target><TargetOption><TargetCommonOption><Device>STM32F103C8</Device></TargetCommonOption></TargetOption></Target></Targets></Project>', 'demo.ioc': 'Mcu.UserName=STM32F103C8Tx\n' }));
  assert.strictEqual(k.mcu, 'STM32F103C8');
  assert.strictEqual(k.ecosystem.id, 'stm32f1');
  assert.deepStrictEqual(k.frameworks.sort(), ['Keil MDK', 'STM32CubeMX']);
  assert.strictEqual(k.needs_confirm, false);

  const pio = E.detectProject(proj({ 'platformio.ini': '[env:esp]\nplatform = espressif32\nboard = esp32dev\nframework = arduino\n' }));
  assert.strictEqual(pio.ecosystem.id, 'esp32');
  assert.ok(pio.needs_confirm, '从 board 推断的芯片需要确认');

  const idf = E.detectProject(proj({ 'CMakeLists.txt': 'include($ENV{IDF_PATH}/tools/cmake/project.cmake)\nproject(x)\n', sdkconfig: 'CONFIG_IDF_TARGET="esp32c3"\n' }));
  assert.ok(idf.evidence.some((e) => e.type === 'esp-idf' && /ESP32C3/i.test(e.mcu)));
  assert.strictEqual(idf.ecosystem.id, 'esp32');

  const pico = E.detectProject(proj({ 'CMakeLists.txt': 'include(pico_sdk_import.cmake)\npico_sdk_init()\n' }));
  assert.strictEqual(pico.ecosystem.id, 'rp2040');

  const ino = E.detectProject(proj({ 'blink/blink.ino': 'void setup(){}\nvoid loop(){}\n' }));
  assert.ok(ino.needs_confirm);
  assert.strictEqual(ino.ecosystem.id, 'generic', 'Arduino 是框架，不能当作某个芯片');

  const bad = E.detectProject(proj({ 'a.uvprojx': '<Device>STM32F103C8</Device>', 'b.ioc': 'Mcu.UserName=STM32F407VGTx\n' }));
  assert.ok(bad.needs_confirm);
  assert.match(bad.reason, /不一致/);

  const empty = E.detectProject(proj({ 'readme.txt': 'hi' }));
  assert.ok(empty.needs_confirm);
  assert.strictEqual(empty.evidence.length, 0);
});
