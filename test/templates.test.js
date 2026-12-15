/** 工程模板中心（V2.1 第六节第 2 条）。模板没有在 Keil 中编译过；这里验证元数据、创建流程、不覆盖、工程文件结构和主机语法检查 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const T = require('../app/src/main/templates');
const kb = require('../app/src/main/kb');
const H = require('../app/src/main/health');

const ud = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc-tpl-'));

test('内置模板元数据完整，且全部标为候选（没有真实 Keil 编译前不得显示为已验证）', () => {
  const list = T.list(ud());
  assert.ok(list.length >= 4);
  for (const t of list) {
    for (const k of ['id', 'name', 'desc', 'chips', 'toolchain', 'library', 'license', 'requires', 'verify']) assert.ok(t[k], `${t.id} 缺 ${k}`);
    assert.strictEqual(t.verify.level, 'candidate', t.id);
    assert.match(t.verify.note, /未在 Keil 中编译/);
  }
  assert.ok(list.some((t) => /串口/.test(t.name)) && list.some((t) => /OLED/.test(t.name)));
});

test('创建工程：写入源码、驱动、.uvprojx 和 README；能被 ZCraft 自己的工程解析器读出芯片、宏和文件', () => {
  const u = ud();
  const dir = path.join(u, '新工程 带空格');
  const r = T.create(u, 'f103-std-oled', { dir, name: 'OLED 演示', device: 'STM32F103C8T6' }, { kb });
  assert.ok(r.files.includes('User/main.c') && r.files.includes('Drivers/oled.c') && r.files.includes('Drivers/zc_port.c'));
  const uv = H.parseUvprojx(path.join(dir, 'OLED 演示.uvprojx'));
  assert.strictEqual(uv.device, 'STM32F103C8');
  assert.deepStrictEqual(uv.defines, ['USE_STDPERIPH_DRIVER', 'ZC_PLATFORM_STD']);
  assert.ok(uv.files.some((f) => f.path === '.\\Drivers\\oled.c'));
  assert.ok(!uv.files.some((f) => /\.h$/.test(f.name)), '头文件不进编译分组');
  const xml = fs.readFileSync(path.join(dir, 'OLED 演示.uvprojx'), 'utf8');
  assert.match(xml, /Cgroup="StdPeriph Drivers" Csub="GPIO"/);
  assert.match(xml, /未经 Keil 打开验证/);
  // XML 格式正确
  execFileSync('python3', ['-c', 'import sys,xml.dom.minidom as m; m.parse(sys.argv[1])', path.join(dir, 'OLED 演示.uvprojx')]);
  assert.match(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), /候选模板，尚未在 Keil 中编译验证/);
  const uart = T.create(u, 'f103-std-uart', { dir: path.join(u, 'uart') }, { kb });
  assert.match(fs.readFileSync(path.join(uart.dir, uart.name + '.uvprojx'), 'utf8'), /<useUlib>1<\/useUlib>/);
  assert.strictEqual(uart.tests.length, 1);
});

test('不覆盖：目标文件夹非空时拒绝，原有文件保持不变', () => {
  const u = ud();
  const dir = path.join(u, 'exist');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'main.c'), 'my code');
  assert.throws(() => T.create(u, 'f103-reg-blink', { dir }, { kb }), (e) => e.code === 'not_empty');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'main.c'), 'utf8'), 'my code');
  assert.deepStrictEqual(fs.readdirSync(dir), ['main.c']);
});

test('自定义模板：只保存源码和工程文件，不含编译输出；可创建、可删除；不能删除内置模板', () => {
  const u = ud();
  const src = path.join(u, 'mine');
  fs.mkdirSync(path.join(src, 'Objects'), { recursive: true });
  fs.mkdirSync(path.join(src, 'User'));
  fs.writeFileSync(path.join(src, 'User', 'main.c'), 'int main(void){return 0;}');
  fs.writeFileSync(path.join(src, 'demo.uvprojx'), '<Project/>');
  fs.writeFileSync(path.join(src, 'Objects', 'demo.axf'), 'bin');
  const s = T.saveCustom(u, src, { name: '我的点灯' });
  assert.strictEqual(s.files, 2);
  const t = T.list(u).find((x) => x.id === s.id);
  assert.strictEqual(t.kind, 'custom');
  assert.strictEqual(t.verify.level, 'user');
  const r = T.create(u, s.id, { dir: path.join(u, 'copy') }, { kb });
  assert.ok(r.files.includes('demo.uvprojx') && !r.files.some((f) => /axf/.test(f)));
  assert.throws(() => T.removeCustom(u, 'f103-reg-blink'), /只能删除自定义模板/);
  T.removeCustom(u, s.id);
  assert.ok(!T.list(u).some((x) => x.id === s.id));
});

test('本机编译通过标记只记录在本机，不改变内置模板的验证等级', () => {
  const u = ud();
  T.markLocalVerified(u, 'f103-reg-blink', { by: 'user' });
  assert.ok(T.localVerified(u)['f103-reg-blink'].at);
  assert.strictEqual(T.find(u, 'f103-reg-blink').verify.level, 'candidate');
});

test('主机 GCC 语法检查（桩头文件，不代表目标编译通过）：全部模板源码 + OLED 模板用到的驱动 STD 分支', () => {
  const S = path.join(__dirname, 'fixtures', 'stm32-stub');
  const D = path.join(__dirname, '..', 'app', 'src', 'drivers');
  for (const t of T.list(ud())) {
    const files = [path.join(T.BUILTIN_DIR, t.id, 'User', 'main.c')];
    if ((t.drivers || []).includes('oled')) files.push(path.join(D, 'oled_ssd1306', 'oled.c'), path.join(D, 'soft_i2c', 'soft_i2c.c'), path.join(D, 'common', 'zc_port.c'));
    for (const f of files) execFileSync('gcc', ['-fsyntax-only', '-std=c99', '-Wall', '-Werror', '-DZC_PLATFORM_STD', '-I' + S, '-I' + path.join(D, 'common'), '-I' + path.join(D, 'soft_i2c'), '-I' + path.join(D, 'oled_ssd1306'), f], { stdio: 'pipe' });
  }
});
