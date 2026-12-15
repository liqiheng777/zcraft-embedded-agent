'use strict';
/**
 * 构建程序本体 zcraft-app-<版本>.zip，并在打包后逐文件对照源码（防止再次出现 guard.js 未进入程序本体的问题）。
 * 用法：node scripts/build-app.js [输出目录]
 *   - 版本号取 app/package.json；
 *   - node_modules 取 app/dist/win-unpacked/resources/app/node_modules（Windows 版依赖，由 electron-builder 准备）；
 *   - 打包后解压到临时目录，比较 app/src 与 app/src 的文件列表和 SHA256，检查入口、版本和关键模块；任何不一致都失败退出。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CLIENT = path.join(ROOT, 'app');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else if (!/\.map$/.test(e.name)) out.push(path.relative(base, p).replace(/\\/g, '/'));
  }
  return out.sort();
}

/** 对照：返回问题列表（空 = 一致） */
function verify(appDir, { srcDir = path.join(CLIENT, 'src'), version, requiredModules = [] } = {}) {
  const problems = [];
  const a = walk(path.join(appDir, 'src')), s = walk(srcDir);
  const setA = new Set(a), setS = new Set(s);
  for (const f of s) if (!setA.has(f)) problems.push('程序包缺少源码文件：src/' + f);
  for (const f of a) if (!setS.has(f)) problems.push('程序包多出源码里没有的文件：src/' + f);
  for (const f of s) if (setA.has(f) && sha(path.join(appDir, 'src', f)) !== sha(path.join(srcDir, f))) problems.push('内容与源码不一致：src/' + f);
  const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
  if (version && pkg.version !== version) problems.push(`程序包版本 ${pkg.version} 与期望 ${version} 不一致`);
  if (!fs.existsSync(path.join(appDir, pkg.main || 'src/main/main.js'))) problems.push('入口文件不存在：' + pkg.main);
  for (const m of requiredModules) if (!fs.existsSync(path.join(appDir, 'src', 'main', m))) problems.push('缺少关键模块：src/main/' + m);
  // 主进程里 require('./xxx') 引用的本地模块必须都在包里
  for (const f of a.filter((x) => /^main\/.*\.js$/.test(x))) {
    const txt = fs.readFileSync(path.join(appDir, 'src', f), 'utf8');
    for (const m of txt.matchAll(/require\('\.\/([\w-]+)'\)/g)) if (!fs.existsSync(path.join(appDir, 'src', 'main', m[1] + '.js'))) problems.push(`src/${f} 引用的 ./${m[1]} 不在包里`);
  }
  if (!fs.existsSync(path.join(appDir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk'))) problems.push('缺少 Agent SDK 依赖');
  return problems;
}

function build(outDir = path.join(ROOT, 'dist-app')) {
  const pkg = JSON.parse(fs.readFileSync(path.join(CLIENT, 'package.json'), 'utf8'));
  const nm = path.join(CLIENT, 'dist', 'win-unpacked', 'resources', 'app', 'node_modules');
  if (!fs.existsSync(nm)) throw new Error('没有 Windows 版 node_modules：' + nm);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-app-'));
  const app = path.join(stage, 'app');
  fs.mkdirSync(app);
  fs.cpSync(nm, path.join(app, 'node_modules'), { recursive: true });
  fs.cpSync(path.join(CLIENT, 'src'), path.join(app, 'src'), { recursive: true, filter: (p) => !/\.map$/.test(p) });
  fs.copyFileSync(path.join(CLIENT, 'package.json'), path.join(app, 'package.json'));
  const zip = path.join(path.resolve(outDir), `zcraft-app-${pkg.version}.zip`);   // zip 在暂存目录里执行，输出路径必须是绝对路径
  if (fs.existsSync(zip)) throw new Error('目标文件已存在，不覆盖：' + zip);
  execFileSync('zip', ['-qr', '-X', zip, 'app'], { cwd: stage });
  // 打包后：解压出来再对照（检查的是最终产物，不是暂存目录）
  const check = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-chk-'));
  execFileSync('unzip', ['-q', zip, '-d', check]);
  const problems = verify(path.join(check, 'app'), { version: pkg.version, requiredModules: ['guard.js', 'modelcfg.js', 'meter.js', 'inputs.js', 'permissions.js', 'feedback.js', 'gccbuild.js', 'autofix.js', 'regs.js', 'stlink.js', 'workdir.js', 'update-exec.js', 'keilfind.js', 'api.js', 'backup.js', 'packdl.js', 'engine.js', 'main.js', 'debugsession.js', 'schematic.js', 'unattended.js', 'examples.js', 'manuals.js', 'logic.js', 'logiccap.js', 'projectnudge.js'] });
  const files = walk(path.join(check, 'app', 'src')).length;
  // 暂存目录和对照目录用完就删（每次约 45 MB，以前会一直留在临时目录里）
  for (const d of [stage, check]) fs.rmSync(d, { recursive: true, force: true });
  if (problems.length) { fs.unlinkSync(zip); throw new Error('打包后对照失败，已删除产物：\n' + problems.join('\n')); }
  return { zip, version: pkg.version, size: fs.statSync(zip).size, sha256: sha(zip), files };
}

module.exports = { verify, build, walk };

if (require.main === module) {
  try {
    const r = build(process.argv[2]);
    console.log(`已生成并通过对照：${r.zip}\n版本 ${r.version}，${r.files} 个源码文件，${r.size} 字节\nSHA256 ${r.sha256}`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
