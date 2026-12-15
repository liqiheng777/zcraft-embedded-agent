'use strict';
/**
 * 1.22.0：静态分析（clang-tidy、Cppcheck）。
 *  - 用工程真实的编译参数：GCC 编译时写出的 build/zcraft-gcc/compile_commands.json（同样的宏、头文件路径、-mcpu）；
 *  - 只开误报少、价值高的检查（空指针、越界、除零、未初始化、内存泄漏、整数溢出、可疑的 sizeof / memset 等）；
 *  - 结果分两档：problem（工具有把握的缺陷，AI 要先读代码确认，再修）和 hint（只提示，不要为了让工具不报而去改正确的代码）；
 *  - 跳过厂商库（Drivers / CMSIS / HAL / StdPeriph），只看工程自己的代码。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const VENDOR = /[\\/](Drivers|CMSIS|STM32F\w*_StdPeriph_Driver|Libraries|HAL_Driver|Middlewares|RTE|packs)[\\/]/i;
const TIDY_CHECKS = [
  '-*',
  'clang-analyzer-core.*', 'clang-analyzer-unix.Malloc', 'clang-analyzer-unix.MallocSizeof', 'clang-analyzer-security.insecureAPI.strcpy',
  'clang-analyzer-deadcode.DeadStores',
  'bugprone-sizeof-expression', 'bugprone-suspicious-memset-usage', 'bugprone-misplaced-widening-cast', 'bugprone-integer-division',
  'bugprone-infinite-loop', 'bugprone-signed-char-misuse', 'bugprone-suspicious-string-compare', 'bugprone-not-null-terminated-result',
  'bugprone-too-small-loop-variable', 'bugprone-bool-pointer-implicit-conversion', 'misc-redundant-expression', 'bugprone-branch-clone',
].join(',');
// 有把握的缺陷；其余（死存储、分支重复、整数除法等）只提示
const SURE = /^(clang-analyzer-core\.|clang-analyzer-unix\.Malloc|bugprone-sizeof-expression|bugprone-suspicious-memset-usage|bugprone-not-null-terminated-result|bugprone-too-small-loop-variable|bugprone-infinite-loop)/;
const CPPCHECK_SURE = /^(nullPointer|nullPointerRedundantCheck|arrayIndexOutOfBounds|arrayIndexOutOfBoundsCond|bufferAccessOutOfBounds|uninitvar|memleak|resourceLeak|zerodiv|zerodivcond|negativeIndex|outOfBounds|invalidPointerCast|shiftTooManyBits|integerOverflow|danglingLifetime|returnDanglingLifetime|doubleFree|deallocuse|useClosedFile)$/;

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 32 * 1048576, timeout: opts.timeout || 300000, cwd: opts.cwd }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), missing: !!(err && err.code === 'ENOENT') });
    });
  });
}

/** arm-none-eabi-gcc 的系统头文件目录（newlib），clang-tidy 解析时要用 */
async function gccSystemIncludes(gcc) {
  const r = await run(gcc, ['-xc', '-E', '-v', process.platform === 'win32' ? 'NUL' : '/dev/null'], { timeout: 20000 });
  const t = r.stderr;
  const a = t.indexOf('#include <...> search starts here:');
  const b = t.indexOf('End of search list.');
  if (a < 0 || b < 0) return [];
  return t.slice(a, b).split('\n').slice(1).map((l) => l.trim()).filter((l) => l && fs.existsSync(l));
}

function loadDb(root) {
  const f = path.join(root, 'build', 'zcraft-gcc', 'compile_commands.json');
  if (!fs.existsSync(f)) return null;
  try { return { file: f, entries: JSON.parse(fs.readFileSync(f, 'utf8')) }; } catch { return null; }
}

function parseTidy(out, root) {
  const res = [];
  const re = /^(.+?):(\d+):(\d+): (warning|error): (.+?) \[([\w.,-]+)\]$/gm;
  let m;
  while ((m = re.exec(out))) {
    const file = m[1];
    if (VENDOR.test(file)) continue;
    const id = m[6].split(',')[0];
    res.push({ tool: 'clang-tidy', file: path.relative(root, file), line: +m[2], col: +m[3], id, message: m[5], level: SURE.test(id) ? 'problem' : 'hint' });
  }
  return res;
}

function parseCppcheck(out, root) {
  const res = [];
  for (const l of out.split('\n')) {
    const m = /^(.+?)\|(\d+)\|(\w+)\|(\w+)\|(.*)$/.exec(l.trim());
    if (!m) continue;
    if (VENDOR.test(m[1]) || /^(missingInclude|missingIncludeSystem|unmatchedSuppression|checkersReport|toomanyconfigs|normalCheckLevelMaxBranches)$/.test(m[4])) continue;
    res.push({ tool: 'cppcheck', file: path.relative(root, m[1]), line: +m[2], id: m[4], severity: m[3], message: m[5], level: m[3] === 'error' || CPPCHECK_SURE.test(m[4]) ? 'problem' : 'hint' });
  }
  return res;
}

/**
 * root：工程目录（要先用内置 GCC 编译过一次，生成 compile_commands.json）
 * tools：{ clangTidy: 路径或 null, cppcheck: 路径或 null, gcc: arm-none-eabi-gcc 路径 }
 * files：只查这些文件（相对路径）；不给就查工程自己的全部 .c
 */
async function analyze({ root, tools = {}, files = null, maxFindings = 80 }) {
  const db = loadDb(root);
  if (!db) return { ok: false, need: 'build', message: '还没有编译数据库：请先用内置 GCC 编译一次（gcc_build），静态分析会用和编译完全相同的参数。用 Keil 的工程暂不支持。' };
  let entries = db.entries.filter((e) => !VENDOR.test(e.file));
  if (files && files.length) { const want = new Set(files.map((f) => path.resolve(root, f))); entries = entries.filter((e) => want.has(path.resolve(e.file))); }
  if (!entries.length) return { ok: false, message: '没有找到要检查的工程源文件' };
  const findings = [];
  const ran = [];
  const missing = [];
  const tidy = tools.clangTidy || 'clang-tidy';
  {
    const v = await run(tidy, ['--version'], { timeout: 10000 });
    if (v.code !== 0) missing.push('clang-tidy');
    else {
      const sys = tools.gcc ? await gccSystemIncludes(tools.gcc) : [];
      const extra = ['--target=arm-none-eabi', '-Wno-unknown-warning-option', '-Wno-unused-command-line-argument', ...sys.map((d) => '-isystem' + d)];
      const args = ['-p', path.dirname(db.file), `--checks=${TIDY_CHECKS}`, '--quiet', ...extra.map((x) => '--extra-arg=' + x), ...entries.map((e) => e.file)];
      const r = await run(tidy, args, { cwd: root, timeout: 600000 });
      findings.push(...parseTidy(r.stdout + '\n' + r.stderr, root));
      ran.push((v.stdout.match(/version [\d.]+/) || ['clang-tidy'])[0].replace('version', 'clang-tidy'));
      const fatal = (r.stdout + r.stderr).match(/error: [^\n]*file not found[^\n]*/);
      if (fatal) findings.push({ tool: 'clang-tidy', id: 'setup', level: 'hint', message: 'clang-tidy 有头文件没找到，部分检查可能不完整：' + fatal[0] });
    }
  }
  const cpp = tools.cppcheck || 'cppcheck';
  {
    const v = await run(cpp, ['--version'], { timeout: 10000 });
    if (v.code !== 0) missing.push('cppcheck');
    else {
      const args = [`--project=${db.file}`, '--enable=warning,portability', '--inline-suppr', '-q', '--platform=arm32-wchar_t2', '--suppress=missingIncludeSystem', '--suppress=missingInclude',
        '--template={file}|{line}|{severity}|{id}|{message}', ...entries.length < db.entries.length ? [] : []];
      if (files && files.length) for (const e of entries) args.push(`--file-filter=${e.file}`);
      const r = await run(cpp, args, { cwd: root, timeout: 600000 });
      findings.push(...parseCppcheck(r.stderr + '\n' + r.stdout, root));
      ran.push(v.stdout.trim());
    }
  }
  if (!ran.length) return { ok: false, need: 'static_tools', missing, message: '没有找到 clang-tidy 和 Cppcheck。clang-tidy 随"主机编译器（LLVM-MinGW）"组件一起安装；Cppcheck 可以从官网安装后在「插件 → 详情」里指定路径。' };
  // 去重（两个工具报同一行同一类问题）
  const seen = new Set();
  const uniq = findings.filter((f) => { const k = `${f.file}:${f.line}:${f.level}:${f.message.slice(0, 40)}`; if (seen.has(k)) return false; seen.add(k); return true; });
  uniq.sort((a, b) => (a.level === b.level ? 0 : a.level === 'problem' ? -1 : 1) || String(a.file).localeCompare(String(b.file)) || a.line - b.line);
  const problems = uniq.filter((f) => f.level === 'problem');
  return {
    ok: true, tools: ran, missing: missing.length ? missing : undefined, files_checked: entries.length,
    problems: problems.length, hints: uniq.length - problems.length, findings: uniq.slice(0, maxFindings), truncated: uniq.length > maxFindings || undefined,
    rule: 'problem 是工具有把握的缺陷：先读代码确认确实会发生，再修改；hint 只是提醒，代码本来正确时不要为了让工具不报而改动。静态分析没报问题不等于代码正确。',
  };
}

module.exports = { analyze, parseTidy, parseCppcheck, gccSystemIncludes, TIDY_CHECKS };
