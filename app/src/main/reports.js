'use strict';
/**
 * 项目报告与交付中心（总指令 7.8）
 * 完全根据项目上下文里的真实记录生成（要求、硬件、决策、进度、编译 / 烧录、测试、诊断），不调用 AI、不编造。
 * 每份报告都有"未验证项"一节，列出还没有真实证据支撑的内容。
 */
const fs = require('fs');
const path = require('path');

const TYPES = {
  readme: 'README（项目说明）',
  dev: '开发报告',
  wiring: '接线表',
  test: '测试报告',
  diag: '诊断报告',
  delivery: '交付清单',
};

const acc = (r) => (Array.isArray(r.acceptance) ? r.acceptance.filter(Boolean).join('；') : String(r.acceptance || ''));
const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');
const RES = { pass: '✅ 通过', fail: '❌ 不通过', error: '⚠️ 执行出错', not_run: '⏸ 未执行', manual_pending: '⏳ 待人工确认' };
const ENV = { real_hardware: '真机', simulated: '模拟', unknown: '未知' };
const DS = { open: '待排查', hypothesis: '假设', confirmed: '已确认原因', fix_unverified: '已修复待验证', resolved_verified: '已验证解决', wont_fix: '不处理' };
const PS = { todo: '未开始', doing: '进行中', done: '已完成', blocked: '受阻' };

/** 统计"未验证项"：哪些要求 / 测试 / 编译 / 诊断还缺真实证据 */
function unverified(ctx, eng) {
  const out = [];
  const reqs = ctx.requirements.filter((r) => r.status === 'confirmed');
  const passedCase = new Set(ctx.tests.runs.filter((r) => r.result === 'pass' && r.environment === 'real_hardware').map((r) => r.case_id));
  for (const r of reqs) {
    const cases = ctx.tests.cases.filter((c) => (c.requirement_ids || []).includes(r.id));
    if (!cases.length) out.push(`要求「${r.title}」没有关联测试用例，无法证明已满足`);
    else if (!cases.some((c) => passedCase.has(c.id) && !c.needs_retest)) out.push(`要求「${r.title}」关联的测试还没有在真机上通过`);
  }
  for (const c of ctx.tests.cases) {
    if (c.needs_retest) out.push(`测试「${c.title}」的验收条件改过，需要重新测试`);
    else if (c.last_result === 'not_run') out.push(`测试「${c.title}」还没有执行`);
    else if (c.last_result === 'manual_pending') out.push(`测试「${c.title}」等待人工确认`);
  }
  if (!eng || !eng.build) out.push('没有通过 ZCraft 编译的记录（在 Keil 里手动编译的结果 ZCraft 看不到）');
  else if (eng.build.stale) out.push('最近一次编译之后源码又改过，编译结果已过期');
  if (!eng || !eng.flash) out.push('没有通过 ZCraft 烧录的记录');
  else if (eng.flash.stale) out.push('最近一次烧录之后源码又改过，板子上可能不是最新程序');
  for (const d of ctx.diagnostics.filter((x) => !['resolved_verified', 'wont_fix'].includes(x.status))) out.push(`诊断「${d.symptom}」状态为"${DS[d.status] || d.status}"，尚未验证解决`);
  if (!ctx.hardware_profile.wiring.length) out.push('接线表为空');
  return out;
}

function header(ctx, title) {
  return [`# ${ctx.project.name || '未命名项目'} · ${title}`, '', `> 由 ZCraft 根据项目记录生成 · ${fmt(Date.now())} · 项目上下文版本 r${ctx.context_revision.rev}`, ''];
}

function wiringTable(hp) {
  if (!hp.wiring.length) return ['（接线表为空）'];
  return ['| 主控引脚 | 外设 | 外设引脚 | 说明 |', '|---|---|---|---|', ...hp.wiring.map((w) => `| ${w.mcu_pin} | ${w.device} | ${w.device_pin} | ${w.note || ''} |`)];
}

function hardware(hp) {
  return [`- 主控：${hp.mcu || '未填写'}`, hp.board ? `- 开发板：${hp.board}` : '', hp.debugger ? `- 调试器：${hp.debugger}` : '', hp.power ? `- 供电：${hp.power}` : ''].filter(Boolean);
}

function requirementsList(ctx) {
  const reqs = ctx.requirements.filter((r) => r.status === 'confirmed');
  if (!reqs.length) return ['（还没有已确认的开发要求）'];
  return reqs.map((r) => `- **${r.title}**（${r.id}，v${r.version || 1}）：${r.content}${acc(r) ? `\n  - 验收：${acc(r)}` : ''}`);
}

function testsTable(ctx) {
  if (!ctx.tests.cases.length) return ['（还没有测试用例）'];
  const last = (id) => [...ctx.tests.runs].reverse().find((r) => r.case_id === id);
  return ['| 测试 | 类型 | 最近结果 | 环境 | 时间 | 说明 |', '|---|---|---|---|---|---|', ...ctx.tests.cases.map((c) => {
    const r = last(c.id);
    return `| ${c.title} | ${{ serial: '串口指令', range: '数值范围', manual: '人工确认' }[c.kind] || c.kind || '串口'} | ${c.needs_retest ? '🔁 需重测' : RES[c.last_result] || c.last_result} | ${r ? ENV[r.environment] || r.environment : '—'} | ${r ? fmt(r.at) : '—'} | ${r ? String(r.detail || '').replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 80) : ''} |`;
  })];
}

function engLines(eng) {
  const b = eng && eng.build;
  const f = eng && eng.flash;
  return [
    `- 最近编译：${b ? `${fmt(b.at)}，${b.ok ? '成功' : '失败'}${b.size ? '，' + b.size : ''}${b.stale ? '（之后源码有改动，已过期）' : ''}` : '无记录'}`,
    `- 最近烧录：${f ? `${fmt(f.at)}，${f.ok ? '成功' : '失败'}${f.stale ? '（之后源码有改动，已过期）' : ''}` : '无记录'}`,
  ];
}

function unverifiedSection(ctx, eng) {
  const u = unverified(ctx, eng);
  return ['## 未验证项', '', ...(u.length ? u.map((x) => '- ' + x) : ['- 没有发现未验证项（仍建议在真实硬件上做一次完整验收）'])];
}

function sourceFiles(projectPath) {
  const out = [];
  const walk = (d, rel, lv) => {
    if (lv > 4 || out.length > 200) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (/^(\.|node_modules|Objects|Listings|OBJ|build|DebugConfig|RTE)/.test(e.name)) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r, lv + 1);
      else if (/\.(c|h|cpp|s|uvprojx|ioc)$/i.test(e.name) && !/(stm32f\d\w*_(?!it\b)\w+|misc|core_cm\w*|system_stm32\w*)\.(c|h)$/i.test(e.name)) out.push(r);
    }
  };
  walk(projectPath, '', 0);
  return out;
}

function generate(type, ctx, eng, { projectPath, health, snapshot } = {}) {
  const hp = ctx.hardware_profile;
  const L = [];
  if (!TYPES[type]) throw new Error('未知的报告类型：' + type);
  L.push(...header(ctx, TYPES[type]));
  if (type === 'readme') {
    const goal = ctx.requirements.find((r) => r.title === '项目目标' && r.status === 'confirmed');
    L.push('## 简介', '', goal ? goal.content : '（项目目标未填写）', '', '## 硬件', '', ...hardware(hp), '', '### 接线', '', ...wiringTable(hp), '', '## 功能要求', '', ...requirementsList(ctx));
    if (projectPath) { const fl = sourceFiles(projectPath); L.push('', '## 主要文件', '', ...(fl.length ? fl.slice(0, 40).map((f) => `- \`${f}\``) : ['（没有找到源码文件）'])); }
    L.push('', '## 编译与下载', '', '1. 用 Keil MDK 打开工程文件，按 F7 编译。', '2. 用 ST-Link 连接开发板，按 F8 下载。', '3. 打开串口助手（波特率见代码）查看输出。', '', ...engLines(eng), '', ...unverifiedSection(ctx, eng));
  } else if (type === 'dev') {
    L.push('## 项目概况', '', ...hardware(hp), '', '## 开发要求', '', ...requirementsList(ctx), '', '## 技术决策', '');
    const decs = ctx.decisions.filter((d) => d.status === 'active');
    L.push(...(decs.length ? decs.map((d) => `- **${d.title}**：${d.content}${d.reason ? `（原因：${d.reason}）` : ''}`) : ['（无记录）']));
    L.push('', '## 进度', '', ctx.progress.summary ? ctx.progress.summary.text || '' : '', ...ctx.progress.items.map((p) => `- [${p.status === 'done' ? 'x' : ' '}] ${p.title}（${PS[p.status] || p.status}）`));
    L.push('', '## 编译与烧录', '', ...engLines(eng), '', '## 测试', '', ...testsTable(ctx), '', '## 遇到的问题', '');
    L.push(...(ctx.diagnostics.length ? ctx.diagnostics.map((d) => `- ${d.symptom}：${DS[d.status] || d.status}${d.conclusion ? `，原因：${d.conclusion}` : ''}${d.fix ? `，处理：${d.fix}` : ''}`) : ['（无记录）']));
    L.push('', ...unverifiedSection(ctx, eng));
  } else if (type === 'wiring') {
    L.push(...hardware(hp), '', ...wiringTable(hp), '', '> 接线前请断电；注意 3.3V 与 5V 电平，所有模块与主控共地。');
  } else if (type === 'test') {
    const runs = ctx.tests.runs;
    const real = runs.filter((r) => r.environment === 'real_hardware');
    L.push('## 汇总', '', `- 测试用例：${ctx.tests.cases.length} 个`, `- 执行记录：${runs.length} 次（真机 ${real.length} 次）`, `- 最近一次通过 / 不通过：${ctx.tests.cases.filter((c) => c.last_result === 'pass').length} / ${ctx.tests.cases.filter((c) => c.last_result === 'fail').length}`, '', ...engLines(eng), '', '## 用例与最近结果', '', ...testsTable(ctx), '', '## 执行记录（最近 30 次）', '');
    L.push(...(runs.length ? ['| 时间 | 测试 | 结果 | 环境 | 详情 |', '|---|---|---|---|---|', ...runs.slice(-30).reverse().map((r) => `| ${fmt(r.at)} | ${r.title} | ${RES[r.result] || r.result} | ${ENV[r.environment] || r.environment} | ${String(r.detail || '').replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 100)} |`)] : ['（无记录）']));
    L.push('', '> "工具执行出错"和"未执行"不等于测试不通过；只有"真机 + 通过"才能作为验收证据。', '', ...unverifiedSection(ctx, eng));
  } else if (type === 'diag') {
    if (!ctx.diagnostics.length) L.push('（还没有诊断记录）');
    for (const d of ctx.diagnostics) {
      L.push(`## ${d.symptom}`, '', `- 状态：${DS[d.status] || d.status}`, `- 记录时间：${fmt(d.created_at)}`);
      const HS = { open: '待判断', supported: '有证据支持', ruled_out: '已排除', confirmed: '已确认', superseded: '已被取代' };
      if (d.hypotheses.length) L.push('- 假设：', ...d.hypotheses.map((h) => { const last = (h.revisions || []).slice(-1)[0]; return `  - ${h.status === 'ruled_out' || h.status === 'superseded' ? '~~' + h.text + '~~' : h.text}（${HS[h.status || 'open']}${last ? '：' + last.reason : ''}）`; }));
      const corr = (d.history || []).filter((x) => x.kind === 'correction');
      if (corr.length) L.push('- 修正历史：', ...corr.map((x) => `  - v${x.rev} ${fmt(x.at)}：${x.reason}${x.before && x.before.conclusion !== undefined ? `（原结论：${x.before.conclusion || '无'}）` : ''}`));
      if (d.evidence.length) L.push('- 证据：', ...d.evidence.map((e) => `  - [${e.type}${e.source === 'simulated' ? '，模拟' : e.source === 'device_measured' ? '，真实测量' : ''}] ${e.summary}`));
      if (d.conclusion) L.push(`- 原因：${d.conclusion}`);
      if (d.fix) L.push(`- 处理：${d.fix}`);
      L.push('');
    }
    if (health) L.push('## 最近一次工程体检', '', `${fmt(health.at)}：${health.summary.error} 个错误、${health.summary.warning} 个警告`, ...health.items.filter((i) => i.level !== 'info').slice(0, 15).map((i) => `- [${i.level === 'error' ? '错误' : '警告'}] ${i.title}${i.file ? `（${i.file}${i.line ? ':' + i.line : ''}）` : ''}`), '');
    if (snapshot) L.push('## 最近一次寄存器快照（真实测量）', '', `${fmt(snapshot.at)}，${snapshot.tool}，${snapshot.mode}`, ...(snapshot.findings || []).map((f) => `- ${f.title}${f.evidence ? `（${f.evidence}）` : ''}`), '');
    L.push(...unverifiedSection(ctx, eng));
  } else if (type === 'delivery') {
    const u = unverified(ctx, eng);
    const reqs = ctx.requirements.filter((r) => r.status === 'confirmed');
    L.push('## 交付内容', '', '- [ ] 工程源码（含 Keil 工程文件）', '- [ ] 编译生成的 HEX 文件', '- [ ] 接线表（见下）', '- [ ] README / 使用说明', '- [ ] 测试报告', '', '## 验收状态', '');
    const passedCase = new Set(ctx.tests.runs.filter((r) => r.result === 'pass' && r.environment === 'real_hardware').map((r) => r.case_id));
    L.push(...(reqs.length ? reqs.map((r) => { const cs = ctx.tests.cases.filter((c) => (c.requirement_ids || []).includes(r.id)); const ok = cs.length && cs.every((c) => passedCase.has(c.id) && !c.needs_retest); return `- [${ok ? 'x' : ' '}] ${r.title}${acc(r) ? `：${acc(r)}` : ''}${ok ? '（真机测试通过）' : cs.length ? '（测试未全部通过）' : '（没有关联测试）'}`; }) : ['（没有已确认的要求）']));
    L.push('', '## 接线', '', ...wiringTable(hp), '', ...engLines(eng), '', `## 结论`, '', u.length ? `还有 ${u.length} 项未验证，**暂不满足交付条件**。` : '所有记录在案的要求都有真机测试通过记录。', '', ...unverifiedSection(ctx, eng));
  }
  return L.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

module.exports = { TYPES, generate, unverified };
