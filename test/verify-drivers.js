// 驱动库验证等级（总指令 7.4）：用主机 GCC 对 HOST 分支做语法检查，结果写回 drivers/index.json
// 等级：unverified 未验证 / host_syntax 主机语法检查通过 / host_logic 主机逻辑测试通过（模拟器件，见 test/drivers-host）/ target_build 目标编译通过 / hardware 真机通过
// 注意：主机语法检查只说明代码能被 C 编译器解析，不代表在 STM32 / 51 上能编译或能工作。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DIR = path.join(__dirname, '..', 'app', 'src', 'drivers');
const idx = JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf8'));
const byId = Object.fromEntries(idx.drivers.map((d) => [d.id, d]));
const today = new Date().toISOString().slice(0, 10);
let pass = 0;
for (const d of idx.drivers) {
  const deps = [d, ...(d.deps || []).map((x) => byId[x])];
  const incs = [...new Set(deps.flatMap((x) => x.files.map((f) => path.join(DIR, path.dirname(f)))))];
  const srcs = d.files.filter((f) => f.endsWith('.c'));
  const errors = [];
  for (const s of srcs) {
    try {
      execFileSync('gcc', ['-fsyntax-only', '-std=c99', '-Wall', '-Wno-unused-function', '-DZC_PLATFORM_HOST', ...incs.map((i) => '-I' + i), path.join(DIR, s)], { stdio: 'pipe' });
    } catch (e) {
      errors.push(String(e.stderr || e.message).split('\n').slice(0, 3).join(' '));
    }
  }
  const prev = d.verify || {};
  // 已经有更高等级（目标编译 / 真机）的记录不降级
  if (['host_logic', 'target_build', 'hardware'].includes(prev.level)) { console.log(`${d.id}: 保留 ${prev.level}`); continue; }
  if (!srcs.length) { d.verify = { level: 'unverified', note: '没有 C 源文件可检查' }; continue; }
  if (errors.length) {
    d.verify = { level: 'unverified', note: '主机语法检查未通过：' + errors[0].slice(0, 200), at: today };
    console.log(`${d.id}: 未通过 ${errors[0].slice(0, 160)}`);
  } else {
    d.verify = { level: 'host_syntax', note: '主机 GCC 语法检查通过（HOST 分支）。尚未在目标芯片上编译或运行。', at: today, platforms_checked: ['HOST'] };
    pass++;
    console.log(`${d.id}: 主机语法检查通过`);
  }
}
fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify(idx, null, 2) + '\n');
console.log(`共 ${idx.drivers.length} 个，主机语法检查通过 ${pass} 个`);
