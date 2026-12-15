'use strict';
// 1.11.0：芯片适配包——型号对应、状态、下载校验安装 / 卸载、检测已有 Arduino IDE、用安装好的包真实编译
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { ChipPacks, packFor, PACKS } = require('../app/src/main/chippacks');
const { DepsManager } = require('../app/src/main/deps');

const ARMPACKS = process.env.ZC_PACKS || '/tmp/tc/packs';
const TP = process.env.ZC_TOOLPACKS || '/tmp/tc/tp/linux';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc-cp-'));

test('型号 → 适配包：F1 内置；F4 / GD32 / 51 / Arduino / ESP32 各自的包；不支持的说明原因', () => {
  assert.deepStrictEqual(packFor('STM32F103C8T6'), { pack: null, builtin: true, family: 'STM32F1' });
  assert.strictEqual(packFor('STM32F407VET6').pack, 'stm32f4');
  assert.strictEqual(packFor('GD32F303RCT6').pack, 'gd32');
  assert.strictEqual(packFor('STC89C52RC').pack, 'c51');
  assert.strictEqual(packFor('Arduino Uno').pack, 'arduino-avr');
  assert.strictEqual(packFor('ESP32-S3').pack, 'esp32');
  assert.ok(packFor('RP2040').unsupported);
  assert.ok(packFor('ESP32-C6').unsupported);
});

test('下载 → SHA256 校验 → 解压 → 登记；状态变为已安装；卸载', { skip: !fs.existsSync(path.join(ARMPACKS, 'zcraft-pack-gd32-1.11.0.7z')) }, async () => {
  const file = path.join(ARMPACKS, 'zcraft-pack-gd32-1.11.0.7z');
  const srv = http.createServer((req, res) => { if (req.url.endsWith('zcraft-pack-gd32-1.11.0.7z')) { res.writeHead(200, { 'content-length': fs.statSync(file).size }); fs.createReadStream(file).pipe(res); } else { res.writeHead(404); res.end(); } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const ud = tmp();
  const deps = new DepsManager({ dir: path.join(ud, 'deps') });
  const cp = new ChipPacks({ dir: path.join(ud, 'packs'), deps, serverUrl: () => `http://127.0.0.1:${srv.address().port}/packs/`, platform: 'win32-x64', env: {} });
  const prog = [];
  cp.onProgress = (p) => prog.push(p.stage);
  const s0 = await cp.statusFor('GD32F303RCT6');
  assert.strictEqual(s0.ready, false);
  assert.strictEqual(s0.pack_info.size, PACKS.gd32.size);
  const r = await cp.install('gd32');
  assert.ok(r.ok);
  assert.ok(fs.existsSync(path.join(r.dir, 'pack.json')));
  assert.ok(prog.includes('download') && prog.includes('extract') && prog.includes('done'));
  assert.strictEqual((await cp.statusFor('GD32F103C8T6')).ready, true);
  assert.strictEqual(cp.armPackDir('gd32'), r.dir);
  // 被篡改的包：校验失败，不安装
  PACKS.stm32f0._sha = PACKS.stm32f0.sha256; PACKS.stm32f0.sha256 = PACKS.gd32.sha256;
  await assert.rejects(() => cp.install('stm32f0'), /HTTP 404|校验/);
  PACKS.stm32f0.sha256 = PACKS.stm32f0._sha;
  assert.ok(cp.uninstall('gd32').ok);
  assert.strictEqual((await cp.statusFor('GD32F103C8T6')).ready, false);
  srv.close();
});

test('平台相关的包只提供 Windows 版：其他平台如实说明', async () => {
  const cp = new ChipPacks({ dir: tmp(), deps: new DepsManager({ dir: tmp() }), serverUrl: () => 'http://x/', platform: 'linux-x64', env: {} });
  const i = await cp.info('esp32');
  assert.strictEqual(i.can_install, false);
});

test('检测已装的 Arduino IDE 2.x（自带 arduino-cli 和 Arduino15 里的 ESP32 支持）', async () => {
  const home = tmp();
  const local = path.join(home, 'AppData', 'Local');
  const cli = path.join(local, 'Programs', 'Arduino IDE', 'resources', 'app', 'lib', 'backend', 'resources', 'arduino-cli.exe');
  fs.mkdirSync(path.dirname(cli), { recursive: true }); fs.writeFileSync(cli, '');
  fs.mkdirSync(path.join(local, 'Arduino15', 'packages', 'esp32', 'hardware', 'esp32', '3.1.0'), { recursive: true });
  const cp = new ChipPacks({ dir: tmp(), deps: new DepsManager({ dir: tmp() }), serverUrl: () => 'http://x/', platform: 'win32-x64', home, env: { LOCALAPPDATA: local } });
  const ex = await cp.detectExisting('esp32');
  assert.strictEqual(ex.source, 'arduino-ide');
  assert.match(ex.detail, /3\.1\.0/);
  assert.strictEqual(await cp.detectExisting('arduino-avr'), null, '没装 AVR 支持');
  const st = await cp.statusFor('ESP32');
  assert.strictEqual(st.ready, true);
  const env = await cp.arduinoEnv('esp32');
  assert.strictEqual(env.source, 'arduino-ide');
});

test('用安装好的适配包真实编译：51（SDCC）和 Arduino UNO', { skip: !fs.existsSync(path.join(TP, 'c51')) || !fs.existsSync(path.join(TP, 'arduino-avr')) }, async () => {
  const cp = new ChipPacks({ dir: tmp(), deps: new DepsManager({ dir: tmp() }), serverUrl: () => 'http://x/', platform: 'linux-x64', env: { ZCRAFT_PACKS_DIR: TP } });
  const ce = cp.c51Env();
  const d = tmp();
  fs.writeFileSync(path.join(d, 'main.c'), '#include <REG52.H>\nsbit LED = P1^0;\nvoid main(void) { while (1) LED = !LED; }\n');
  const r = await require('../app/src/main/c51build').build({ root: d, mcu: 'STC89C52RC', ...ce });
  assert.ok(r.ok, r.message + JSON.stringify(r.diagnostics));
  const ae = await cp.arduinoEnv('arduino-avr');
  assert.strictEqual(ae.source, 'pack');
  const sk = path.join(tmp(), 'Blink'); fs.mkdirSync(sk);
  fs.writeFileSync(path.join(sk, 'Blink.ino'), 'void setup(){ pinMode(13, OUTPUT); }\nvoid loop(){ toggle(); delay(500); }\nvoid toggle(){ digitalWrite(13, !digitalRead(13)); }\n');
  const r2 = await require('../app/src/main/arduinobuild').build({ root: sk, mcu: 'Arduino Uno', env: ae });
  assert.ok(r2.ok, (r2.raw_log || '') + JSON.stringify(r2.diagnostics));
  // stcgal 能从适配包里的 pylib 运行（串口不存在时如实报错）
  const fl = await require('../app/src/main/c51build').flash({ root: d, mcu: 'STC89C52RC', port: '/dev/ttyZC404', python: '/usr/bin/python3', pylib: ce.pylib, timeoutMs: 20000 });
  assert.strictEqual(fl.ok, false);
  assert.strictEqual(fl.reason, 'port', fl.output);
});

test('开源版：适配包来源可以是本机文件夹（自己用脚本生成的 .7z）；没有配置来源时给出明确提示', { skip: !fs.existsSync(path.join(ARMPACKS, 'zcraft-pack-gd32-1.11.0.7z')) }, async () => {
  const ud = tmp();
  const deps = new DepsManager({ dir: path.join(ud, 'deps') });
  const cp = new ChipPacks({ dir: path.join(ud, 'packs'), deps, serverUrl: () => ARMPACKS, platform: 'win32-x64', env: {} });
  const r = await cp.install('gd32');
  assert.ok(r.ok);
  assert.ok(fs.existsSync(path.join(ARMPACKS, 'zcraft-pack-gd32-1.11.0.7z')), '不删除用户自己的包文件');
  const none = new ChipPacks({ dir: path.join(ud, 'packs2'), deps, serverUrl: () => '', platform: 'win32-x64', env: {} });
  await assert.rejects(() => none.install('stm32f4'), /还没有配置适配包来源/);
});

test('开源版：适配包来源里的 packs.json 清单优先（自己生成的包 SHA256 和内置登记不同），校验不一致时拒绝安装', { skip: !fs.existsSync(path.join(ARMPACKS, 'zcraft-pack-gd32-1.11.0.7z')) }, async () => {
  const ud = tmp();
  const src = path.join(ud, 'my-packs');
  fs.mkdirSync(src, { recursive: true });
  const f = path.join(src, 'my-gd32-build.7z');
  fs.copyFileSync(path.join(ARMPACKS, 'zcraft-pack-gd32-1.11.0.7z'), f);
  const sha = require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  fs.writeFileSync(path.join(src, 'packs.json'), JSON.stringify({ gd32: { file: 'my-gd32-build.7z', version: '9.9.9', size: fs.statSync(f).size, sha256: sha } }));
  const deps = new DepsManager({ dir: path.join(ud, 'deps') });
  const cp = new ChipPacks({ dir: path.join(ud, 'packs'), deps, serverUrl: () => src, platform: 'win32-x64', env: {} });
  const reg = await cp.registration('gd32');
  assert.strictEqual(reg.localFile, f);
  assert.strictEqual(reg.version, '9.9.9');
  assert.ok((await cp.install('gd32')).ok);
  fs.writeFileSync(path.join(src, 'packs.json'), JSON.stringify({ gd32: { file: 'my-gd32-build.7z', sha256: 'a'.repeat(64) } }));
  const cp2 = new ChipPacks({ dir: path.join(ud, 'packs2'), deps, serverUrl: () => src, platform: 'win32-x64', env: {} });
  await assert.rejects(() => cp2.install('gd32'), /校验不一致/);
});
