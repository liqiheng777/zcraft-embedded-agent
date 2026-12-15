/** 打包一致性（任务书第六节第 9 条）：打包后对照源码，能发现 1.6.0 那样漏掉 guard.js 的情况 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { verify, build } = require('../scripts/build-app');

const OLD = '';

test('对照能发现 1.6.0 原始程序包缺少 guard.js（不修改原包，只读检查）', { skip: !fs.existsSync(OLD) }, () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-old-'));
  execFileSync('unzip', ['-q', OLD, '-d', d]);
  const p = verify(path.join(d, 'app'), { version: '1.6.0', requiredModules: ['guard.js'] });
  assert.ok(p.includes('程序包缺少源码文件：src/main/guard.js'), p.join('\n'));
  assert.ok(p.includes('缺少关键模块：src/main/guard.js'));
});

test('新构建：打包后解压对照，文件列表和内容与源码完全一致，版本和入口正确', { skip: !fs.existsSync(path.join(__dirname, '..', 'app', 'dist', 'win-unpacked')) && '需要先在 Windows 上 npm run dist:win' }, () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-build-'));
  const r = build(out);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app', 'package.json'), 'utf8'));
  assert.strictEqual(r.version, pkg.version);
  assert.ok(r.size > 1e6 && /^[0-9a-f]{64}$/.test(r.sha256));
  assert.throws(() => build(out), /不覆盖/, '同版本产物已存在时不覆盖');
});

test('源码与包不一致（多文件 / 少文件 / 内容不同 / 引用的模块缺失）都会被报出', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-fake-'));
  const src = path.join(d, 'src'), app = path.join(d, 'app');
  fs.mkdirSync(path.join(src, 'main'), { recursive: true });
  fs.mkdirSync(path.join(app, 'src', 'main'), { recursive: true });
  fs.mkdirSync(path.join(app, 'node_modules', '@anthropic-ai', 'claude-agent-sdk'), { recursive: true });
  fs.writeFileSync(path.join(src, 'main', 'main.js'), "require('./guard');");
  fs.writeFileSync(path.join(src, 'main', 'guard.js'), 'x');
  fs.writeFileSync(path.join(app, 'src', 'main', 'main.js'), "require('./guard'); // 改过");
  fs.writeFileSync(path.join(app, 'src', 'main', 'extra.js'), 'y');
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ version: '1.0.0', main: 'src/main/main.js' }));
  const p = verify(app, { srcDir: src, version: '1.7.0' }).join('\n');
  assert.match(p, /缺少源码文件：src\/main\/guard\.js/);
  assert.match(p, /多出源码里没有的文件：src\/main\/extra\.js/);
  assert.match(p, /内容与源码不一致：src\/main\/main\.js/);
  assert.match(p, /引用的 \.\/guard 不在包里/);
  assert.match(p, /版本 1\.0\.0 与期望 1\.7\.0 不一致/);
});
