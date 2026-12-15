'use strict';
// 1.11.0：Arduino（AVR）/ ESP32（Arduino 框架）编译与上传。
// 有适配包时（ZC_ARDUINO 指向含 arduino-cli 和 data 的目录）用真实 arduino-cli 编译；上传只检查参数和结果解析（没有开发板）。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('../app/src/main/arduinobuild');

const BASE = process.env.ZC_ARDUINO || '/tmp/tc/x/acli';
const CTAGS = ['/usr/bin/ctags-universal', '/usr/bin/ctags'].find((f) => fs.existsSync(f));
const HAVE = fs.existsSync(path.join(BASE, 'arduino-cli')) && !!CTAGS;
const env = (packs) => ({
  cli: path.join(BASE, 'arduino-cli'), dataDir: path.join(BASE, 'data'), ctags: CTAGS, node: process.execPath,
  indexes: packs.map((p) => path.join(BASE, p)),
});
const ENV = env(['esp32_index_zc.json', 'package_zcraft_avr_index.json']);
const proj = (files, name) => { const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ard-')), name || 'proj'); for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); } return d; };

test('板子识别：ESP32 / S3 / C3、UNO / Nano / Mega；暂不支持的型号说明原因', () => {
  assert.strictEqual(A.boardInfo('ESP32-WROOM-32').fqbn, 'esp32:esp32:esp32');
  assert.strictEqual(A.boardInfo('ESP32-S3').fqbn, 'esp32:esp32:esp32s3');
  assert.strictEqual(A.boardInfo('esp32c3').fqbn, 'esp32:esp32:esp32c3');
  assert.strictEqual(A.boardInfo('ATmega328P').fqbn, 'arduino:avr:uno');
  assert.strictEqual(A.boardInfo('Arduino Nano').fqbn, 'arduino:avr:nano:cpu=atmega328');
  assert.strictEqual(A.boardInfo('ATmega2560').pack, 'arduino-avr');
  assert.strictEqual(A.boardInfo('ESP32-C6').fqbn, '');
  assert.match(A.boardInfo('ESP8266').note, /还没有适配包/);
  assert.strictEqual(A.boardInfo('X', 'arduino:avr:nano:cpu=atmega328old').fqbn, 'arduino:avr:nano:cpu=atmega328old');
});

test('没有适配包：返回 need_pack', async () => {
  const r = await A.build({ root: proj({ 'proj.ino': 'void setup(){} void loop(){}' }), mcu: 'ESP32', env: null });
  assert.strictEqual(r.need_pack, 'esp32');
});

const SKETCH = `#include <Wire.h>
void setup() { Serial.begin(115200); Wire.begin(); pinMode(LED_PIN, OUTPUT); }
void loop() { blink(200); Serial.println(addOne(41)); }
void blink(int ms) { digitalWrite(LED_PIN, !digitalRead(LED_PIN)); delay(ms); }
int addOne(int x) { return x + 1; }
`;
for (const [mcu, led] of [['Arduino Uno', 13], ['ATmega2560', 13], ['ESP32', 2], ['ESP32-S3', 48], ['ESP32-C3', 8]]) {
  test(`真实编译：${mcu}（函数原型自动生成、Wire 库、草图文件夹名与 .ino 不同）`, { skip: !HAVE }, async () => {
    const d = proj({ 'blink_demo.ino': `#define LED_PIN ${led}\n` + SKETCH, 'helper.h': '#pragma once\n' }, 'MyProject');
    const r = await A.build({ root: d, mcu, env: ENV });
    assert.ok(r.ok, (r.raw_log || '') + JSON.stringify(r.diagnostics.slice(0, 3)));
    assert.ok(r.size && r.size.flash > 500, JSON.stringify(r.size));
    assert.ok(fs.existsSync(path.join(d, r.artifacts.firmware)));
    assert.strictEqual(fs.readFileSync(path.join(d, 'blink_demo.ino'), 'utf8').startsWith('#define LED_PIN'), true, '原文件没有被改名或修改');
  });
}

test('真实编译：报错对回原文件和行号；缺少库给出放到 libraries/ 的提示；工程 libraries/ 里的库能用', { skip: !HAVE }, async () => {
  const d = proj({ 'Demo.ino': 'void setup() {\n  Serial.begin(9600);\n}\nvoid loop() {\n  int x = undefined_thing;\n}\n' }, 'Demo');
  const r = await A.build({ root: d, mcu: 'Arduino Uno', env: ENV });
  assert.strictEqual(r.ok, false);
  const e = r.diagnostics.find((x) => x.severity === 'error');
  assert.deepStrictEqual([e.file, e.line], ['Demo.ino', 5]);
  const d2 = proj({ 'Demo2.ino': '#include <NoSuchLib.h>\nvoid setup(){}\nvoid loop(){}\n' }, 'Demo2');
  const r2 = await A.build({ root: d2, mcu: 'Arduino Uno', env: ENV });
  assert.match(r2.diagnostics[0].hint || '', /libraries\//);
  const d3 = proj({ 'Demo3.ino': '#include <MyLib.h>\nvoid setup(){ Serial.begin(9600); Serial.println(myLibValue()); }\nvoid loop(){}\n', 'libraries/MyLib/MyLib.h': 'int myLibValue();\n', 'libraries/MyLib/MyLib.cpp': '#include "MyLib.h"\nint myLibValue(){ return 7; }\n' }, 'Demo3');
  const r3 = await A.build({ root: d3, mcu: 'Arduino Uno', env: ENV });
  assert.ok(r3.ok, (r3.raw_log || '') + JSON.stringify(r3.diagnostics));
});

test('上传结果解析：成功、ESP32 需要按 BOOT、AVR Bootloader 不响应、串口占用', () => {
  assert.ok(A.interpretUpload('Hash of data verified.\nLeaving...', 0, true).ok);
  assert.strictEqual(A.interpretUpload('A fatal error occurred: Failed to connect to ESP32: No serial data received.', 2, true).reason, 'boot_mode');
  assert.strictEqual(A.interpretUpload('avrdude: stk500_recv(): programmer is not responding', 1, false).reason, 'bootloader');
  assert.strictEqual(A.interpretUpload("avrdude: ser_open(): can't open device \"\\\\.\\COM3\": Access is denied.", 1, false).reason, 'port');
});

test('上传前检查：没有编译记录或板子不一致时拒绝；没有串口时要求选择', async () => {
  const d = proj({ 'p.ino': '' }, 'p');
  const fake = { cli: process.execPath, dataDir: '/tmp' };
  assert.strictEqual((await A.upload({ root: d, mcu: 'ESP32', env: fake })).reason, 'need_port');
  assert.match((await A.upload({ root: d, mcu: 'ESP32', port: 'COM3', env: fake })).message, /先用 arduino_build 编译/);
});
