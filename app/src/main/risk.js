'use strict';
/**
 * 命令风险分级（1.18.0，P0-4）：按命令的实际效果判断，而不是只看"这是命令行"。
 *
 *   low     只读查询（列目录、看文件、搜索、版本查询、git 状态 / 日志 / 差异），以及【已信任项目】工作目录内的无破坏构建
 *           （make / cmake / ninja / idf.py build / west build / gcc 编译到工作目录内）→ 不弹窗，任务记录里留痕
 *   medium  其他一切：安装依赖、写工作目录外、删除、清理、烧录 / 上传 / 擦除目标、运行脚本解释器、网络下载、
 *           看不懂的命令 → 按原来的方式询问用户（可选"本次会话都允许"，危险命令仍拦截）
 *   high    engine.js 的 DANGEROUS 列表（格式化、递归删除系统目录等）→ 一律拦截，不在这里放行
 *
 * 判定是保守的白名单：整条命令按 && || ; | 换行 拆段，每一段都必须是低风险，整条才算低风险。
 * 出现命令替换 $( ) / 反引号、进程替换、重定向到工作目录外、管道给 sh / bash / python 等解释器，一律不算低风险。
 */
const path = require('path');

const READONLY = new Set(['ls', 'dir', 'cat', 'type', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'find', 'which', 'where', 'whereis',
  'echo', 'printf', 'pwd', 'file', 'stat', 'du', 'df', 'tree', 'sort', 'uniq', 'cut', 'tr', 'diff', 'cmp', 'md5sum', 'sha1sum', 'sha256sum',
  'hexdump', 'xxd', 'od', 'strings', 'nm', 'objdump', 'readelf', 'size', 'true', 'test', '[', 'basename', 'dirname', 'realpath', 'date', 'uname',
  'printenv', 'id', 'whoami', 'sed', 'cd', 'sleep', 'column', 'less', 'more', 'arm-none-eabi-size', 'arm-none-eabi-objdump', 'arm-none-eabi-nm', 'arm-none-eabi-readelf',
  // PowerShell（Windows 上 ZCraft 用 PowerShell 执行命令）
  'get-childitem', 'gci', 'get-content', 'gc', 'select-string', 'sls', 'test-path', 'get-location', 'gl', 'get-item', 'gi', 'resolve-path', 'measure-object',
  'write-output', 'write-host', 'get-command', 'gcm', 'select-object', 'where-object', 'sort-object', 'format-list', 'format-table', 'out-string', 'get-filehash', 'set-location', 'sl']);
const GIT_RO = /^(status|log|diff|show|rev-parse|ls-files|blame|remote|describe|shortlog|branch)$/;
const BUILD = new Set(['make', 'mingw32-make', 'cmake', 'ninja', 'idf.py', 'west', 'gcc', 'g++', 'cc', 'clang', 'arm-none-eabi-gcc', 'arm-none-eabi-g++', 'sdcc', 'pio', 'platformio', 'arduino-cli']);
const BUILD_BAD_ARGS = /\b(flash|upload|erase|erase_flash|erase-flash|program|monitor|install|uninstall|clean|distclean|fullclean|clean-all|--install|-t\s+clean|--target\s+(clean|install|flash|upload)|burn|debugserver|debug|attach)\b/i;
const INTERP = /^(sh|bash|zsh|dash|python|python3|py|node|perl|ruby|powershell|pwsh|cmd|cmd\.exe|iex|invoke-expression)$/i;

function inside(root, p) {
  if (!root) return false;
  const abs = path.resolve(root, p);
  const rel = path.relative(path.resolve(root), abs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 简单分词：支持单 / 双引号 */
function tokens(s) {
  const out = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(s))) out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  return out;
}

/** 拆分命令段（不处理引号里的分隔符：引号里出现 && | ; 时保守地当作分隔符，结果只会更严格） */
function segments(cmd) {
  return String(cmd).split(/&&|\|\||;|\n|\r|(?<![>|])\|(?!\|)/).map((x) => x.trim()).filter(Boolean);
}

/**
 * classifyCommand(cmd, { workdir, trusted }) → { tier: 'low' | 'medium', reason }
 * （high 由 engine.js 的危险命令拦截负责）
 */
const FILEOPS = new Set(['mkdir', 'md', 'touch', 'cp', 'copy', 'mv', 'move', 'ren', 'rename', 'new-item', 'ni', 'copy-item', 'cpi', 'move-item', 'mi', 'rename-item', 'rni', 'set-content', 'add-content', 'out-file', 'tee', 'unzip', 'tar', 'expand-archive', 'compress-archive', '7z', '7za', 'ln']);
// 脚本里出现这些就不自动放行：删除、联网、调用系统命令、改系统设置
const SCRIPT_RISKY = /os\.remove|os\.unlink|shutil\.rmtree|rmtree|unlink|rmdir|remove-item|\bdel\b|\brm\b|urllib|requests\.|http\.client|socket|subprocess|os\.system|os\.popen|child_process|exec\(|invoke-webrequest|invoke-restmethod|start-process|net\.webclient|registry|set-executionpolicy|format-volume/i;

/**
 * 1.20.0：relaxed（默认开启）——用户反馈授权弹窗太多。工作目录内的常规操作不再询问：
 * 构建（不再要求先信任项目）、在工作目录内新建 / 复制 / 移动 / 解压文件、输出重定向到工作目录内、
 * 运行工作目录内的脚本或不含删除 / 联网 / 调用系统命令的内联脚本。
 * 删除、联网下载、安装依赖、写工作目录外、烧录等仍然询问；危险命令仍由 engine.js 拦截。
 */
function classifyCommand(cmd, { workdir = '', trusted = false, relaxed = true } = {}) {
  if (relaxed && workdir) trusted = true;
  const c = String(cmd || '').trim();
  if (!c) return { tier: 'medium', reason: '空命令' };
  if (/\$\(|`|<\(|>\(/.test(c)) return { tier: 'medium', reason: '包含命令替换 / 进程替换' };
  if (/<</.test(c)) return { tier: 'medium', reason: '包含 here-doc' };
  let cwd = workdir;
  let sawBuild = false;
  for (const seg0 of segments(c)) {
    let seg = seg0;
    // 重定向：只允许丢弃输出或合并输出；写到工作目录内的文件只在已信任项目里算低风险
    const redirs = [...seg.matchAll(/(\d?>>?|&>)\s*("[^"]+"|'[^']+'|\S+)/g)];
    for (const r of redirs) {
      const target = r[2].replace(/^["']|["']$/g, '');
      if (/^(&[12]|\/dev\/null|nul|\$null)$/i.test(target)) continue;
      if (trusted && inside(cwd, target)) continue;
      return { tier: 'medium', reason: '输出重定向到 ' + target };
    }
    seg = seg.replace(/(\d?>>?|&>)\s*("[^"]+"|'[^']+'|\S+)/g, ' ').replace(/\d?<\s*\S+/g, ' ');
    let tk = tokens(seg);
    while (tk.length && /^[A-Za-z_]\w*=/.test(tk[0])) tk = tk.slice(1);   // 前置环境变量
    if (!tk.length) continue;
    const name = path.basename(tk[0]).toLowerCase().replace(/\.exe$/, '');
    const args = tk.slice(1);
    if (INTERP.test(name)) {
      if (args.length === 1 && /^(--version|-v|-V|--help)$/.test(args[0])) continue;
      if (relaxed && workdir && !/^(sh|bash|zsh|dash|cmd|cmd\.exe|iex|invoke-expression)$/i.test(name)) {
        const inline = args.findIndex((a) => /^(-c|-e|--eval|-command|-Command)$/.test(a));
        if (inline >= 0) {
          const code = args.slice(inline + 1).join(' ');
          if (!SCRIPT_RISKY.test(code) && !/\b(pip|npm|install)\b/i.test(code)) { sawBuild = sawBuild || false; continue; }
          return { tier: 'medium', reason: '内联脚本包含删除 / 联网 / 调用系统命令' };
        }
        const script = args.find((a) => !a.startsWith('-'));
        if (script && /\.(py|js|mjs|cjs|ps1)$/i.test(script) && inside(workdir, path.resolve(cwd || workdir, script)) && !/^-m$/.test(args[0] || '')) continue;
      }
      return { tier: 'medium', reason: '运行脚本解释器 ' + name };
    }
    if (relaxed && workdir && FILEOPS.has(name)) {
      const paths = args.filter((a) => !a.startsWith('-') && !/^[A-Za-z]+$/.test(a) || /[\\/.]/.test(a));
      if (paths.every((a) => a.startsWith('-') || inside(workdir, path.resolve(cwd || workdir, a.replace(/^["']|["']$/g, ''))))) continue;
      return { tier: 'medium', reason: name + ' 涉及工作目录外的文件' };
    }
    if (args.length === 1 && /^(--version|-v|-V|version|--help|-h)$/.test(args[0])) continue;   // 版本 / 帮助查询
    if (name === 'cd' || name === 'set-location' || name === 'sl') {
      const to = args[0] || '';
      if (to && !/^~/.test(to)) cwd = path.resolve(cwd || '.', to);
      continue;
    }
    if (name === 'find' && args.some((a) => /^-(delete|exec|execdir|ok|okdir|fprint|fprintf|fls)$/.test(a))) return { tier: 'medium', reason: 'find 带有执行或删除动作' };
    if (name === 'sed' && args.some((a) => /^-i|^--in-place/.test(a))) return { tier: 'medium', reason: 'sed -i 会修改文件' };
    if (name === 'git') {
      const sub = args.find((a) => !a.startsWith('-')) || '';
      if (GIT_RO.test(sub) && !args.some((a) => /^-(d|D|m|M|-delete|-move|-set-url|-add)$|^(add|remove|rm|set-url|rename)$/.test(a))) continue;
      return { tier: 'medium', reason: 'git ' + sub + ' 可能修改仓库' };
    }
    if (READONLY.has(name)) continue;
    if (BUILD.has(name)) {
      if (!trusted) return { tier: 'medium', reason: '项目未信任，构建命令需要确认' };
      if (!cwd || !inside(workdir, cwd)) return { tier: 'medium', reason: '构建目录不在工作目录内' };
      if (BUILD_BAD_ARGS.test(args.join(' '))) return { tier: 'medium', reason: '包含烧录 / 安装 / 清理等动作' };
      if (name === 'west' && args[0] !== 'build') return { tier: 'medium', reason: 'west ' + (args[0] || '') };
      if (name === 'idf.py' && !args.every((a) => /^(build|size|size-components|reconfigure|-C|-B|-D\S*|\S*=\S*|[./\w-]+)$/.test(a))) return { tier: 'medium', reason: 'idf.py 参数需要确认' };
      const out = args.indexOf('-o');
      if (out >= 0 && args[out + 1] && !inside(cwd, args[out + 1])) return { tier: 'medium', reason: '编译输出到工作目录外' };
      const bdir = args.indexOf('-B');
      if (bdir >= 0 && args[bdir + 1] && !inside(workdir, path.resolve(cwd, args[bdir + 1]))) return { tier: 'medium', reason: '构建目录不在工作目录内' };
      sawBuild = true;
      continue;
    }
    return { tier: 'medium', reason: '未识别的命令 ' + name };
  }
  return { tier: 'low', reason: sawBuild ? '工作目录内的构建' : '只读或工作目录内的常规操作' };
}

module.exports = { classifyCommand, segments };
