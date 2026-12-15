#!/usr/bin/env node
// 测试用的 sigrok-cli 替身：--scan 报告一台 24MHz 逻辑分析仪；采集时把 ZC_LA_SOURCE 指定的 .sr 复制到 -o 的位置
const fs = require('fs');
(() => {
  const a = process.argv.slice(2);
  const say = (t) => process.stdout.write(t + '\n', () => process.exit(0));
  if (a.includes('--version')) return say('sigrok-cli 0.7.2 (mock)');
  if (a.includes('--scan')) return say('The following devices were found:\nfx2lafw:conn=1.6 - Saleae Logic with 8 channels: D0 D1 D2 D3 D4 D5 D6 D7');
  const o = a[a.indexOf('-o') + 1];
  if (!o || !process.env.ZC_LA_SOURCE) { process.stderr.write('mock: no output\n'); process.exitCode = 1; return; }
  fs.copyFileSync(process.env.ZC_LA_SOURCE, o);
  if (process.env.ZC_LA_LOG) fs.appendFileSync(process.env.ZC_LA_LOG, JSON.stringify(a) + '\n');
})();
