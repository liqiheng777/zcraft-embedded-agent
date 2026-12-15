'use strict';
/**
 * 1.20.0：独立验收与反向审查（开发与验证之间的认知隔离）。
 *
 * 在 AI 准备交付时，由程序另开全新的会话（不续接开发会话、不带开发过程、不加载项目记忆或 CLAUDE.md、没有任何工具、
 * 工作目录是空的临时文件夹），分两个阶段：
 *   第一阶段：只看用户的原始需求（和需求里给出的接口骨架），写出验收清单和接口契约，并冻结；
 *   第二阶段：再开一个新会话，拿冻结的清单去核对最终代码，逐项给出 通过 / 不通过 / 无法判断 和证据；
 *            复杂任务同时做"反向审查"：专门找初始假设、接口兼容性、边界条件的问题。
 * 输出是结构化 JSON（本地校验；格式错只让它重排格式，不重审）。开发 AI 看不到也改不了清单；
 * 是否放行由程序按"不通过且有依据的阻塞项"判断，审查会话不能自己宣布通过。
 *
 * 同一个底层模型可能犯同样的错，所以审查只作为一道额外的门，不等于正确；"无法判断"不当作通过也不当作失败。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const SYS = [
  '你是 ZCraft 的独立验收工程师，和写代码的工程师互不相识，看不到他的思路，只对用户的原始需求负责。',
  '只输出一个 JSON 对象，不要输出任何其他文字，不要用代码块包裹。',
  '依据只能来自：用户的原始需求、需求里给出的代码骨架或接口、通用的 C 语言与所给平台 SDK 的公开知识。不要凭空增加需求里没有的要求（例如需求没规定日志格式，就不要求固定文字）。',
  '拿不准的项标 unknown，不要猜成 pass 或 fail。',
].join('\n');

function extractJson(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

function validCriteria(j) {
  return j && Array.isArray(j.criteria) && j.criteria.every((c) => c && typeof c.item === 'string');
}
function validVerdict(j) {
  return j && /^(pass|fail|unknown)$/.test(j.verdict) && Array.isArray(j.items);
}

/** 跑一次无工具、无历史的独立会话，返回最终文本 */
async function ask(query, { prompt, model, env, effort = 'medium', signal, system = null }) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-review-'));
  const ac = new AbortController();
  if (signal) signal.addEventListener('abort', () => ac.abort(), { once: true });
  let out = '';
  let usage = null;
  try {
    for await (const m of query({
      prompt,
      options: {
        cwd, model, env,
        tools: [], allowedTools: [], settingSources: [], mcpServers: {},
        systemPrompt: system || SYS, maxTurns: 1, permissionMode: 'default',
        thinking: { type: 'adaptive' }, effort,
        abortController: ac,
        canUseTool: async () => ({ behavior: 'deny', message: '独立会话不使用工具' }),
      },
    })) {
      if (m.type === 'assistant') for (const b of m.message.content || []) if (b.type === 'text') out += b.text;
      if (m.type === 'result') usage = m.usage || null;
    }
  } finally {
    try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
  return { text: out, usage };
}

async function askJson(query, opts, valid) {
  const r = await ask(query, opts);
  let j = extractJson(r.text);
  if (valid(j)) return { json: j, usage: r.usage, repaired: false };
  // 格式不对：只要求重排格式，不重新审查
  const r2 = await ask(query, { ...opts, prompt: '下面这段内容应当是一个 JSON 对象，但格式不正确。只把它整理成合法的 JSON 对象输出，内容不要改动、不要增删：\n\n' + String(r.text).slice(0, 12000) });
  j = extractJson(r2.text);
  return valid(j) ? { json: j, usage: r2.usage, repaired: true } : { json: null, usage: r2.usage, raw: r.text };
}

function phase1Prompt({ requirement, platforms }) {
  return [
    '# 任务：根据用户的原始需求，写出验收清单和接口契约（这一步看不到实现代码）',
    `平台：${platforms && platforms.length ? platforms.join('、') : '未识别'}`,
    '## 用户的原始需求',
    requirement,
    '## 输出格式',
    '{"criteria":[{"id":"C1","item":"可验证的一条要求","how":"怎么核对（看代码哪里 / 什么行为）","source":"需求原文里的依据"}],',
    ' "contract":[{"name":"函数 / 类型 / 常量名","spec":"需求或骨架规定的签名、类型或取值（例如状态常量与调用方用 == 比较）","source":"依据"}],',
    ' "ambiguities":["需求里没说清、实现者需要做假设的地方"]}',
    '要求：每条 criteria 必须能从需求原文找到依据；只写需求明确或必然隐含的要求（例如用到的外设必须初始化）；最多 12 条。',
  ].join('\n');
}

function phase2Prompt({ requirement, frozen, code, answer, reverse, platforms, diff = '', scope = '' }) {
  return [
    '# 任务：按已冻结的验收清单，独立核对最终实现',
    `平台：${platforms && platforms.length ? platforms.join('、') : '未识别'}`,
    '## 用户的原始需求', requirement,
    '## 已冻结的验收清单和接口契约（不能修改）', JSON.stringify(frozen, null, 1),
    '## 最终实现', code || '（本轮没有代码文件，下面是给用户的回复）\n' + String(answer || '').slice(0, 20000),
    // 1.25.0：审查者看本轮改动差异和改动范围（才看得出多改了什么），以及开发者给用户的回复（把里面的说法当作待核实的内容）
    diff ? '## 本轮改动差异（- 是修改前，+ 是修改后）\n' + diff : '',
    scope ? '## 本轮改动范围（程序统计）\n' + scope : '',
    code && answer ? '## 开发者给用户的回复（里面的说法是待核实的内容，不是事实）\n' + String(answer).slice(0, 6000) : '',
    reverse ? '## 反向审查（额外要求）\n主动寻找：实现者没有说出来的假设（类型、单位、取值、调用方式）是否和需求 / 骨架 / 常见调用方式冲突；公开接口的兼容性（类型、返回值、比较方式）；边界条件（溢出、超时、空指针、重入、中断与任务并发）。只报告有具体依据的问题。' : '',
    '## 另外三项检查（1.25 起）',
    '1. 需求以外的改动：对照用户需求和已确认的需求清单（用户确认过的扩展功能也算需求；为实现需求必须动到的代码算相关），列出找不到依据的改动，例如顺手重写没出问题的函数、整文件重排、清单以外的新功能。没有就给空数组。',
    '2. 开发者说法的核对：从开发者的回复里挑出关于代码的具体说法（例如"加了超时处理""改成了中断方式"），逐条看代码里是不是真的这样。只核对代码能看出来的说法，编译 / 测试 / 实机结果不用核对。',
    '3. 测试期望值的来源：如果改动里有测试，看期望值是不是用被测代码自己的公式或函数算出来的（这样的测试永远通过）。期望值应当是具体数值，来自手册、手算或需求原文。',
    '## 输出格式',
    '{"verdict":"pass|fail|unknown","items":[{"id":"C1","status":"pass|fail|unknown","evidence":"代码里的依据（文件 / 函数 / 行为）"}],',
    ' "assumptions":[{"text":"实现里隐含的假设","ok":true,"why":"和需求是否一致及依据"}],',
    ' "blocking":[{"id":"C1 或 R1","problem":"必须修改的问题（要有依据）","fix_hint":"修改方向"}],',
    ' "out_of_scope":[{"file":"文件","what":"改了什么","why_unrelated":"为什么在需求里找不到依据"}],',
    ' "claims":[{"claim":"开发者的说法","consistent":true,"evidence":"代码里的依据"}],',
    ' "test_expectations":[{"file":"测试文件","problem":"哪条断言的期望值是用被测代码算出来的"}]}',
    '规则：只有 blocking 非空时 verdict 才是 fail；没有把握的问题放进 items 标 unknown，不要放进 blocking。需求以外的改动不放进 blocking（由程序请开发者说明理由）。',
  ].filter(Boolean).join('\n');
}

/**
 * review({ query, model, env, requirement, code, answer, platforms, reverse, signal })
 *   → { verdict, criteria, items, assumptions, blocking, failures, usage[], error? }
 */
async function review({ query, model, env, requirement, code = '', answer = '', platforms = [], reverse = false, signal = null, effort = 'medium', frozen = null, diff = '', scope = '' }) {
  const usage = [];
  let p1 = { repaired: false };
  if (!frozen) {
    // 同一轮里清单只出一次并冻结：修复后的复验沿用同一份清单，不能因为实现变了而改标准
    p1 = await askJson(query, { prompt: phase1Prompt({ requirement, platforms }), model, env, effort, signal }, validCriteria);
    usage.push(p1.usage);
    if (!p1.json) return { verdict: 'unknown', error: '验收清单格式无法解析', usage };
    frozen = { criteria: p1.json.criteria.slice(0, 12), contract: (p1.json.contract || []).slice(0, 12), ambiguities: (p1.json.ambiguities || []).slice(0, 8) };
  }
  const p2 = await askJson(query, { prompt: phase2Prompt({ requirement, frozen, code, answer, reverse, platforms, diff, scope }), model, env, effort, signal }, validVerdict);
  usage.push(p2.usage);
  if (!p2.json) return { verdict: 'unknown', criteria: frozen.criteria, error: '验收结果格式无法解析', usage };
  const j = p2.json;
  const blocking = (Array.isArray(j.blocking) ? j.blocking : []).filter((b) => b && b.problem).slice(0, 8);
  // 1.25.0：开发者说法和代码对不上、测试期望值用被测代码算 → 也是必须修改的问题（改代码，或者改说法 / 改成独立的期望值）
  const claimIssues = (Array.isArray(j.claims) ? j.claims : []).filter((c) => c && c.claim && c.consistent === false).slice(0, 6);
  const testIssues = (Array.isArray(j.test_expectations) ? j.test_expectations : []).filter((t) => t && t.problem).slice(0, 6);
  const outOfScope = (Array.isArray(j.out_of_scope) ? j.out_of_scope : []).filter((o) => o && o.what).slice(0, 8);
  for (const c of claimIssues) blocking.push({ id: '说法', problem: `回复里说"${String(c.claim).slice(0, 80)}"，但代码里不是这样（${String(c.evidence || '').slice(0, 120)}）`, fix_hint: '按说法把代码补上，或者把回复改成和代码一致' });
  for (const t of testIssues) blocking.push({ id: '测试', problem: `${t.file || '测试'}：${String(t.problem).slice(0, 160)}`, fix_hint: '期望值改成手册 / 手算 / 需求原文里的具体数值，并注明来源' });
  // 程序判定：有阻塞项才算不通过；审查会话说 pass 但列了阻塞项，以阻塞项为准
  const verdict = blocking.length ? 'fail' : (j.items.some((i) => i.status === 'fail') ? 'fail' : (j.verdict === 'pass' ? 'pass' : 'unknown'));
  const failures = blocking.length ? blocking.map((b) => ({ item: `${b.id ? b.id + '：' : ''}${b.problem}`, hint: b.fix_hint || '' }))
    : j.items.filter((i) => i.status === 'fail').map((i) => ({ item: `${i.id}：${(frozen.criteria.find((c) => c.id === i.id) || {}).item || ''}（${i.evidence || ''}）`, hint: '' }));
  return { verdict, frozen, criteria: frozen.criteria, contract: frozen.contract, ambiguities: frozen.ambiguities, items: j.items, assumptions: (j.assumptions || []).slice(0, 10), blocking, failures, outOfScope, claimIssues, testIssues, usage, repaired: p1.repaired || p2.repaired };
}

function repairPrompt(r, round, max) {
  return [
    `ZCraft 独立验收（第 ${round}/${max} 次修复机会）：另一个没有参与开发的验收会话，按用户原始需求冻结的清单核对了你的实现，发现以下问题：`,
    ...r.failures.map((f, i) => `${i + 1}. ${f.item}${f.hint ? '（建议：' + f.hint + '）' : ''}`),
    ...((r.assumptions || []).filter((a) => a && a.ok === false).slice(0, 4).map((a) => `- 有问题的假设：${a.text}（${a.why || ''}）`)),
    '请核实每一条：确实是问题就做最小修改；如果某条和用户需求矛盾或证据不成立，不要为了通过而改坏正确的代码，在给用户的结论里用一句话说明理由。不要修改需求本身，不要删功能。',
  ].join('\n');
}

/** 把本轮代码整理成审查材料（最多 30KB） */
function collectCode(files, answer, root) {
  let out = '';
  for (const f of files) {
    if (!/\.(c|h|cpp|hpp|ino|py|conf|overlay|txt|cmake|ld|s)$/i.test(f) && !/CMakeLists\.txt$|prj\.conf$|sdkconfig/.test(f)) continue;
    try {
      const t = fs.readFileSync(f, 'utf8');
      out += `\n### ${root ? path.relative(root, f) : f}\n\`\`\`\n${t.slice(0, 12000)}\n\`\`\`\n`;
    } catch { /* 已删除 */ }
    if (out.length > 30000) break;
  }
  if (!out) {
    const blocks = [...String(answer || '').matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[0]);
    out = blocks.join('\n').slice(0, 30000);
  }
  return out;
}

/** 1.25.0：需求以外的改动：请开发者撤回，或在结论里说明理由（不是硬拦，用户在界面上能看到这份清单） */
function scopePrompt(items) {
  return [
    'ZCraft 独立审查：下面这些改动，在用户的需求和已确认的需求清单里找不到依据：',
    ...items.map((o, i) => `${i + 1}. ${o.file ? o.file + '：' : ''}${o.what}（${o.why_unrelated || '需求里没有提到'}）`),
    '请逐条二选一：和需求无关、也不是实现需求必须的，就撤回（恢复成原来的样子）；确实需要的，在给用户的结论里用一句话说明为什么要改。用户确认过的扩展功能算需求，不用撤回。不要为了这条去删需求里要的功能。',
  ].join('\n');
}

module.exports = { scopePrompt, review, repairPrompt, collectCode, extractJson, ask, askJson, _internal: { phase1Prompt, phase2Prompt, validCriteria, validVerdict } };
