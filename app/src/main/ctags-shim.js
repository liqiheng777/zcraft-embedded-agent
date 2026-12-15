'use strict';
/**
 * 1.11.0：Arduino 编译时生成函数原型用的 ctags 适配层。
 * arduino-cli 需要 Arduino 修改版 Exuberant Ctags 的输出（函数返回类型在 returntype: 字段）；这个版本只在 Arduino 官方下载站提供。
 * ZCraft 改用 Universal Ctags（GitHub 发布、GPL-2.0），把它输出里的 typeref:typename:X 换成 returntype:X，其余原样输出。
 * 用法：<node> ctags-shim.js <ctags 可执行文件> <ctags 参数…>（由 arduino-cli 的 tools.ctags.pattern 调用；Windows 上以 ZCraft.exe + ELECTRON_RUN_AS_NODE 运行）
 */
const { spawnSync } = require('child_process');
const [exe, ...args] = process.argv.slice(2);
const r = spawnSync(exe, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
if (r.error) { process.stderr.write('ctags: ' + r.error.message + '\n'); process.exit(1); }
const out = String(r.stdout || '').split('\n').map((l) => {
  if (!l || l.startsWith('!_')) return l;
  let t = l.replace(/\ttyperef:typename:([^\t]*)/, '\treturntype:$1').replace(/\ttyperef:[^\t]*/, '');
  // Universal Ctags 用 kind:f 的长名 "function"，与 Exuberant 相同；"prototype" 也相同。去掉 Exuberant 没有的 end: / roles: 字段
  t = t.replace(/\t(end|roles|extras):[^\t]*/g, '');
  return t;
}).join('\n');
process.stdout.write(out);
if (r.stderr) process.stderr.write(r.stderr);
process.exit(r.status == null ? 1 : r.status);
