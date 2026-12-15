'use strict';
/**
 * 1.22.0：在电脑上跑的主机测试（规划"并发与计时的独立测试"）。
 *  - 只测和芯片无关的模块：环形缓冲区、协议解析、状态机、滤波、CRC 这类代码；用到寄存器 / HAL 外设的代码不能在电脑上测；
 *  - 用电脑的 C 编译器（clang / gcc）加地址越界、未定义行为检查（AddressSanitizer + UndefinedBehaviorSanitizer），可选数据竞争检查（ThreadSanitizer）；
 *  - 提供虚拟时钟 zc_vclock.h：HAL_GetTick() / 毫秒时间由测试控制，可以直接跳到 49.7 天测计时器回绕；
 *  - 提供极简测试框架 zc_test.h：ZC_TEST / ZC_CHECK / ZC_CHECK_EQ，输出机器可读的结果；
 *  - 报告里写明：主机上的结果不等于芯片上的全部行为（字长、对齐、中断时序、外设都不同）。
 * Windows 上没有自带 C 编译器：需要安装"主机编译器（LLVM-MinGW）"组件，或电脑上已有 clang / gcc。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const HARNESS = {
  'zc_test.h': `/* ZCraft 主机测试框架（极简） */
#ifndef ZC_TEST_H
#define ZC_TEST_H
#include <stdio.h>
#include <stdint.h>
#include <string.h>

typedef void (*zc_test_fn)(void);
void zc_test_register(const char *name, zc_test_fn fn);
extern int zc_test_failed_in_current;

#define ZC_TEST(name) static void zc_t_##name(void); \\
  __attribute__((constructor)) static void zc_r_##name(void) { zc_test_register(#name, zc_t_##name); } \\
  static void zc_t_##name(void)
#define ZC_CHECK(cond) do { if (!(cond)) { printf("ZC_FAIL %s:%d: %s\\n", __FILE__, __LINE__, #cond); zc_test_failed_in_current = 1; } } while (0)
#define ZC_CHECK_EQ(a, b) do { long long _a = (long long)(a), _b = (long long)(b); if (_a != _b) { printf("ZC_FAIL %s:%d: %s == %s（实际 %lld，期望 %lld）\\n", __FILE__, __LINE__, #a, #b, _a, _b); zc_test_failed_in_current = 1; } } while (0)
#define ZC_CHECK_MEM(a, b, n) do { if (memcmp((a), (b), (n)) != 0) { printf("ZC_FAIL %s:%d: %s 和 %s 的前 %d 字节不同\\n", __FILE__, __LINE__, #a, #b, (int)(n)); zc_test_failed_in_current = 1; } } while (0)
#endif
`,
  'zc_test_main.c': `#include "zc_test.h"
#include <stdlib.h>
#define ZC_MAX_TESTS 512
static const char *s_names[ZC_MAX_TESTS];
static zc_test_fn s_fns[ZC_MAX_TESTS];
static int s_n;
int zc_test_failed_in_current;
void zc_test_register(const char *name, zc_test_fn fn) { if (s_n < ZC_MAX_TESTS) { s_names[s_n] = name; s_fns[s_n++] = fn; } }
int main(void)
{
  int i, fails = 0;
  setvbuf(stdout, NULL, _IONBF, 0);
  for (i = 0; i < s_n; i++) {
    zc_test_failed_in_current = 0;
    printf("ZC_RUN %s\\n", s_names[i]);
    s_fns[i]();
    printf("%s %s\\n", zc_test_failed_in_current ? "ZC_TEST_FAIL" : "ZC_TEST_PASS", s_names[i]);
    fails += zc_test_failed_in_current;
  }
  printf("ZC_SUMMARY %d %d\\n", s_n - fails, s_n);
  return fails ? 1 : 0;
}
`,
  'zc_vclock.h': `/* 虚拟时钟：测试代码控制"现在几毫秒"。被测代码调用 HAL_GetTick() 或 zc_millis() 时拿到的是这里的值 */
#ifndef ZC_VCLOCK_H
#define ZC_VCLOCK_H
#include <stdint.h>
extern volatile uint32_t zc_vclock_ms;
static inline void zc_vclock_set(uint32_t ms) { zc_vclock_ms = ms; }
static inline void zc_vclock_advance(uint32_t ms) { zc_vclock_ms += ms; }   /* 无符号加法，会自然回绕 */
uint32_t HAL_GetTick(void);
uint32_t zc_millis(void);
#endif
`,
  'zc_vclock.c': `#include "zc_vclock.h"
volatile uint32_t zc_vclock_ms;
uint32_t HAL_GetTick(void) { return zc_vclock_ms; }
uint32_t zc_millis(void) { return zc_vclock_ms; }
`,
};

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 16 * 1048576, timeout: opts.timeout || 120000, cwd: opts.cwd, env: { ...process.env, ...(opts.env || {}) } }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), timedOut: !!(err && err.killed) });
    });
  });
}

/** 找电脑上的 C 编译器：优先 ZCraft 管理的 LLVM-MinGW，再找 PATH 里的 clang / gcc */
async function findCompilers(extra = []) {
  const out = [];
  for (const c of [...extra.filter(Boolean), 'clang', 'gcc', 'cc']) {
    const r = await run(c, ['--version'], { timeout: 8000 });
    if (r.code === 0) out.push({ cc: c, kind: /clang/i.test(r.stdout) ? 'clang' : 'gcc', version: r.stdout.split('\n')[0].trim() });
  }
  return out;
}
async function findCompiler(extra = []) { return (await findCompilers(extra))[0] || null; }

/** 检查编译器能不能用某组检查器（MinGW 的 gcc 不支持 AddressSanitizer） */
async function sanitizersSupported(cc, list, dir) {
  if (!list.length) return [];
  const f = path.join(dir, 'zc_probe.c');
  fs.writeFileSync(f, 'int main(void){return 0;}\n');
  const r = await run(cc, [`-fsanitize=${list.join(',')}`, f, '-o', path.join(dir, process.platform === 'win32' ? 'zc_probe.exe' : 'zc_probe')], { cwd: dir, timeout: 60000 });
  return r.code === 0 ? list : null;
}

/**
 * sources：被测的 .c（必须和芯片无关）；tests：测试 .c（用 zc_test.h 写）；includes：头文件目录
 * sanitize：['address','undefined']（默认）或 ['thread']（测多线程模拟并发时用，不能和 address 同时开）
 * defines：额外宏（会自动加 ZC_HOST_TEST）
 */
async function runTests({ root, sources = [], tests = [], includes = [], defines = [], sanitize = ['address', 'undefined'], compilers = [], timeoutMs = 30000 }) {
  const comps = await findCompilers(compilers);
  let comp = comps[0];
  if (!comp) return { ok: false, need: 'host_cc', message: '电脑上没有找到 C 编译器（clang / gcc）。在「插件」里安装"主机编译器（LLVM-MinGW）"后可以在电脑上跑模块测试；没有它也可以只做交叉编译和真板验证。' };
  const abs = (p) => (path.isAbsolute(p) ? p : path.join(root, p));
  const srcs = [...sources, ...tests].map(abs);
  for (const s of srcs) if (!fs.existsSync(s)) return { ok: false, message: `找不到文件：${s}` };
  // 被测代码里出现寄存器 / 外设句柄就拒绝：这类代码不能在电脑上测
  const hw = [];
  for (const s of sources.map(abs)) {
    const t = fs.readFileSync(s, 'utf8');
    const m = t.match(/\b(HAL_(?!GetTick\b)\w+\s*\(|GPIO[A-G]->|USART\d->|TIM\d+->|RCC->|NVIC_\w+\s*\(|__HAL_\w+)/);
    if (m) hw.push(`${path.relative(root, s)}：${m[0]}`);
  }
  if (hw.length) return { ok: false, message: '这些文件直接操作了外设或 HAL，不能在电脑上测试。请把纯逻辑（解析、计算、状态机）拆到单独的 .c 里再测：\n' + hw.join('\n') };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-host-'));
  for (const [n, t] of Object.entries(HARNESS)) fs.writeFileSync(path.join(work, n), t);
  let san = sanitize.filter((x) => ['address', 'undefined', 'thread', 'leak'].includes(x));
  if (san.includes('thread') && san.includes('address')) san = san.filter((x) => x !== 'address');
  let sanNote = '';
  // 选第一个能用这组检查器的编译器（有的 clang 没装检查器运行库）
  let sup = null;
  for (const c of comps) { sup = await sanitizersSupported(c.cc, san, work); if (sup !== null) { comp = c; break; } }
  if (sup === null) {
    const ub = await sanitizersSupported(comp.cc, ['undefined'], work);
    sanNote = `这个编译器（${comp.version}）不支持 ${san.join(' / ')} 检查${ub ? '，只开了未定义行为检查' : '，没有开任何检查'}；要完整检查请用 LLVM-MinGW（clang）`;
    san = ub ? ['undefined'] : [];
  }
  const exe = path.join(work, process.platform === 'win32' ? 'zc_tests.exe' : 'zc_tests');
  const args = ['-std=gnu11', '-g', '-O1', '-Wall', '-Wextra', '-fno-omit-frame-pointer', ...(san.length ? [`-fsanitize=${san.join(',')}`, '-fno-sanitize-recover=undefined'] : []),
    '-DZC_HOST_TEST', ...defines.map((d) => '-D' + d), '-I' + work, ...includes.map((i) => '-I' + abs(i)), ...srcs, path.join(work, 'zc_test_main.c'), path.join(work, 'zc_vclock.c'), '-o', exe, ...(san.includes('thread') || /pthread/.test(srcs.map((s) => fs.readFileSync(s, 'utf8')).join('')) ? ['-lpthread'] : [])];
  const b = await run(comp.cc, args, { cwd: root, timeout: 180000 });
  const warn = (b.stderr.match(/warning: [^\n]+/g) || []).slice(0, 20);
  if (b.code !== 0) return { ok: false, stage: 'compile', compiler: comp.version, message: '测试编译失败', output: (b.stderr || b.stdout).slice(-6000) };
  const r = await run(exe, [], { cwd: root, timeout: timeoutMs, env: { ASAN_OPTIONS: 'detect_leaks=1:abort_on_error=0', UBSAN_OPTIONS: 'print_stacktrace=1', TSAN_OPTIONS: 'halt_on_error=0' } });
  const out = r.stdout;
  const results = [];
  for (const m of out.matchAll(/^ZC_TEST_(PASS|FAIL) (\S+)$/gm)) results.push({ name: m[2], ok: m[1] === 'PASS' });
  const failures = [...out.matchAll(/^ZC_FAIL ([^\n]+)$/gm)].map((m) => m[1].replace(work + path.sep, '').replace(root + path.sep, ''));
  const sanitizer = (r.stderr.match(/(ERROR: (AddressSanitizer|LeakSanitizer|ThreadSanitizer)[^\n]*|WARNING: ThreadSanitizer[^\n]*|runtime error: [^\n]*)/g) || []).slice(0, 10).map((x) => x.replace(root + path.sep, ''));
  const sum = /ZC_SUMMARY (\d+) (\d+)/.exec(out);
  const crashed = !sum;
  try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* 忽略 */ }
  return {
    ok: !crashed && r.code === 0 && !sanitizer.length && failures.length === 0,
    compiler: comp.version, sanitizers: san, sanitizer_note: sanNote || undefined,
    passed: sum ? +sum[1] : results.filter((x) => x.ok).length, total: sum ? +sum[2] : results.length,
    results, failures, sanitizer_findings: sanitizer, timed_out: r.timedOut || undefined,
    crashed: crashed ? (r.timedOut ? '测试超时（可能死循环）' : '测试程序中途退出：' + (r.stderr.split('\n').find((l) => /ERROR|error|Segmentation|abort/i.test(l)) || '原因见输出')) : undefined,
    compile_warnings: warn, output_tail: (out + '\n' + r.stderr).slice(-3000),
    caveat: '这是在电脑上跑的结果：int 宽度、字节对齐、浮点、中断打断的时机和外设都和芯片不同，通过不代表芯片上一定正确；和硬件有关的行为仍要编译到芯片上验证。',
  };
}

module.exports = { runTests, findCompiler, findCompilers, HARNESS };
