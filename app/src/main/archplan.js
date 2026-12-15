'use strict';
/**
 * 1.22.0：架构设计角色（规划第 33 条）。
 * 复杂任务开工前：
 *  1) 独立的架构会话（没有开发过程、没有工具）只看需求和项目硬件概况，给出实现方案：模块划分、接口、关键技术选择（每项列候选和论证）、风险、验证计划、假设；
 *  2) 另一个独立会话做反向审查：专找初始假设、资源冲突、时序 / 并发、边界条件、可验证性的问题；
 *  3) 有阻塞问题时，架构会话按审查意见修订一次；
 *  4) 方案带版本号存进项目（.zcraft/arch/），推翻时记录原因和可以保留的部分。开发按方案做。
 */
const fs = require('fs');
const path = require('path');

const SYS_ARCH = [
  '你是 ZCraft 的嵌入式系统架构师。只负责设计实现方案，不写完整代码。',
  '只输出一个 JSON 对象，不要输出其他文字。',
  '方案必须能落地到给定的芯片和硬件；对不确定的硬件事实写进 assumptions，不要当成已知。关键选择要列出至少两个候选并说明取舍。',
].join('\n');
const SYS_REV = [
  '你是 ZCraft 的反向审查工程师，和架构师互不相识。你的任务是找方案里的问题，而不是夸它。',
  '只输出一个 JSON 对象，不要输出其他文字。重点：初始假设是否成立、外设 / 引脚 / DMA / 中断资源是否冲突、时序和并发（中断与主循环共享数据、阻塞调用）、边界条件（溢出、超时、断电、重连）、能否验证。没有依据的问题不要提。',
].join('\n');

const FORMAT = '{"summary":"一段话概括方案","modules":[{"name":"模块名","responsibility":"职责","interface":"对外接口（函数签名或消息）","depends":["依赖"]}],"key_choices":[{"topic":"决策点","candidates":[{"option":"候选","pros":"优点","cons":"缺点"}],"choice":"选择","reason":"理由"}],"concurrency":"中断 / 主循环 / DMA 之间怎么共享数据","risks":[{"risk":"风险","mitigation":"对策"}],"verification":[{"what":"验证什么","how":"怎么验证（主机测试 / 编译 / 串口观察 / 示波器）"}],"assumptions":[{"text":"假设","check":"怎么确认"}],"steps":["实现顺序"]}';

const valid = (j) => j && typeof j.summary === 'string' && Array.isArray(j.modules) && Array.isArray(j.key_choices);

async function plan({ ask, task, requirements = '', hardware = '', previous = null, supersedeReason = '' }) {
  const usage = [];
  const ctxText = `## 任务\n${task}\n\n## 已确认的需求\n${requirements || '（没有单独确认的需求清单，以任务描述为准）'}\n\n## 项目硬件概况\n${hardware || '（未知）'}` +
    (previous ? `\n\n## 上一版方案（v${previous.version}）被推翻，原因：${supersedeReason}\n${JSON.stringify(previous.plan).slice(0, 6000)}\n请在新方案里说明哪些部分可以保留。` : '');
  const a1 = await ask(`${ctxText}\n\n按下面的格式输出实现方案：\n${FORMAT}`, SYS_ARCH, valid);
  usage.push(a1.usage);
  if (!a1.json) return { ok: false, message: '架构会话没有给出可用的方案', usage };
  let p = a1.json;
  const rv = async (pl) => {
    const r = await ask(`${ctxText}\n\n## 待审查的方案\n${JSON.stringify(pl)}\n\n输出：{"verdict":"ok|revise","issues":[{"severity":"blocking|major|minor","about":"针对方案的哪部分","problem":"问题","evidence":"依据","suggestion":"建议"}]}`, SYS_REV, (j) => j && Array.isArray(j.issues));
    usage.push(r.usage);
    return r.json || { verdict: 'unknown', issues: [] };
  };
  let review = await rv(p);
  let revised = false;
  const blocking = (review.issues || []).filter((x) => x.severity === 'blocking');
  if (blocking.length) {
    const a2 = await ask(`${ctxText}\n\n## 你之前的方案\n${JSON.stringify(p)}\n\n## 反向审查提出的阻塞问题（逐条解决，不同意的在 key_choices 里写明理由）\n${JSON.stringify(blocking)}\n\n按同样格式输出修订后的完整方案：\n${FORMAT}`, SYS_ARCH, valid);
    usage.push(a2.usage);
    if (a2.json) { p = a2.json; revised = true; review = await rv(p); }
  }
  const left = (review.issues || []).filter((x) => x.severity === 'blocking');
  return { ok: true, plan: p, review: { verdict: review.verdict, issues: (review.issues || []).slice(0, 20) }, revised, unresolved_blocking: left, usage };
}

function dir(root) { return path.join(root, '.zcraft', 'arch'); }
function latest(root) {
  try {
    const d = dir(root);
    const v = fs.readdirSync(d).map((f) => +((f.match(/^plan-v(\d+)\.json$/) || [])[1] || 0)).filter(Boolean).sort((a, b) => b - a)[0];
    return v ? JSON.parse(fs.readFileSync(path.join(d, `plan-v${v}.json`), 'utf8')) : null;
  } catch { return null; }
}
function save(root, result, { task, supersedeReason = '' } = {}) {
  const prev = latest(root);
  const version = prev ? prev.version + 1 : 1;
  fs.mkdirSync(dir(root), { recursive: true });
  const rec = { version, at: Date.now(), task, plan: result.plan, review: result.review, revised: result.revised, supersedes: prev ? { version: prev.version, reason: supersedeReason } : null };
  fs.writeFileSync(path.join(dir(root), `plan-v${version}.json`), JSON.stringify(rec, null, 1));
  return rec;
}

module.exports = { plan, save, latest };
