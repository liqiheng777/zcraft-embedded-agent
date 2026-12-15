'use strict';
// 任务书 011：新增驱动（AHT20 / BMP280 / AT24C02）的主机逻辑测试：模拟 I2C 器件 + 数据手册示例值；
// 64 位主机、模拟 32 位运算（UBSan 检查有符号溢出）两种方式各跑一遍；另用 ARM GCC 编译检查（本机有工具链时）
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync, spawnSync } = require('child_process');
const D = path.join(__dirname, '..', 'app', 'src', 'drivers');
const H = path.join(__dirname, 'drivers-host');
const IDS = ['aht20', 'bmp280', 'at24c02'];
const inc = ['common', 'soft_i2c', ...IDS].map((x) => '-I' + path.join(D, x));
const srcs = [path.join(H, 'test_main.c'), path.join(H, 'sim_i2c.c'), ...IDS.map((x) => path.join(D, x, x + '.c'))];
const have = (exe) => spawnSync(exe, ['--version']).status === 0;

for (const [label, extra] of [['64 位主机', []], ['模拟 32 位运算 + UBSan', ['-DZC_HOST_EXACT32', '-fsanitize=undefined', '-fno-sanitize-recover=all']]]) {
  test(`驱动主机逻辑测试（${label}）`, (t) => {
    if (!have('gcc')) return t.skip('没有 gcc');
    const out = path.join(os.tmpdir(), 'zc-drv-' + process.pid + (extra.length ? '-32' : ''));
    execFileSync('gcc', ['-std=c99', '-Wall', '-Werror', '-DZC_PLATFORM_HOST', ...extra, ...inc, ...srcs, '-o', out]);
    const r = spawnSync(out, { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /RESULT OK/);
    assert.ok(!/FAIL/.test(r.stdout), r.stdout);
  });
}

test('新驱动用 arm-none-eabi-gcc（Cortex-M3）编译无警告', (t) => {
  if (!have('arm-none-eabi-gcc')) return t.skip('没有 arm-none-eabi-gcc');
  for (const id of IDS) execFileSync('arm-none-eabi-gcc', ['-mcpu=cortex-m3', '-mthumb', '-std=c99', '-Wall', '-Werror', '-O1', '-DZC_PLATFORM_HOST', ...inc, '-c', path.join(D, id, id + '.c'), '-o', path.join(os.tmpdir(), id + '.o')]);
});

test('驱动索引：新驱动标为 host_logic，并如实说明没有接过真实器件；所有驱动都有验证等级', () => {
  const idx = JSON.parse(fs.readFileSync(path.join(D, 'index.json'), 'utf8')).drivers;
  for (const id of IDS) {
    const d = idx.find((x) => x.id === id);
    assert.ok(d, id);
    assert.strictEqual(d.verify.level, 'host_logic');
    assert.match(d.verify.note, /尚未在真实芯片和真实器件上运行/);
    for (const f of d.files) assert.ok(fs.existsSync(path.join(D, f)), f);
  }
  for (const d of idx) assert.ok(d.verify && d.verify.level, d.id);
  assert.ok(!idx.some((d) => ['target_build', 'hardware'].includes(d.verify.level)), '没有任何驱动在目标芯片 / 真机上验证过，不能出现这两个等级');
});
