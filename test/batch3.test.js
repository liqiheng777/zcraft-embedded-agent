// 第 3 批单元测试：统计发件箱、ZIP 解压、自动更新（下载 / 校验 / 解压 / 脚本）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const unzip = require('../app/src/main/unzip');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc-b3-'));

test('ZIP 解压：Deflate / 存储，CRC 校验，拒绝路径穿越', () => {
  const src = tmp();
  fs.mkdirSync(path.join(src, 'app', 'src'), { recursive: true });
  fs.writeFileSync(path.join(src, 'app', 'package.json'), JSON.stringify({ version: '9.9.9' }));
  fs.writeFileSync(path.join(src, 'app', 'src', '中文.txt'), '你好'.repeat(1000));
  fs.writeFileSync(path.join(src, 'app', 'empty.txt'), '');
  const z = path.join(tmp(), 'a.zip');
  execFileSync('zip', ['-qr', z, 'app'], { cwd: src });
  const out = tmp();
  const n = unzip.extract(z, out);
  assert.strictEqual(n, 3);
  assert.strictEqual(fs.readFileSync(path.join(out, 'app', 'src', '中文.txt'), 'utf8'), '你好'.repeat(1000));
  // 篡改内容 → CRC 失败
  const buf = fs.readFileSync(z);
  const i = buf.indexOf(Buffer.from('9.9.9'));
  if (i > 0) { buf[i] = 0x38; const z2 = z + '2.zip'; fs.writeFileSync(z2, buf); assert.throws(() => unzip.extract(z2, tmp()), /校验失败/); }
  // 构造带 ../ 的条目
  const evil = tmp();
  fs.writeFileSync(path.join(evil, 'x.txt'), 'x');
  const ez = path.join(tmp(), 'evil.zip');
  execFileSync('zip', ['-q', ez, 'x.txt'], { cwd: evil });
  const eb = fs.readFileSync(ez);
  let p;
  while ((p = eb.indexOf(Buffer.from('x.txt'))) >= 0) eb.write('../xx', p, 'latin1');
  fs.writeFileSync(ez, eb);
  assert.throws(() => unzip.extract(ez, tmp()), /不安全的路径/);
});

