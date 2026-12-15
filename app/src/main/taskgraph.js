'use strict';
/**
 * 1.23.0：分步任务的依赖图和证据门禁（总任务书第 4 章"AI 提议方案和分工，程序负责依赖关系、状态、证据门禁"）。
 *
 * - 每一步可以声明依赖哪几步（不写 = 依赖上一步），以及必须拿到的证据（编译 / 独立验收 / 主机测试 / 静态检查 / 实机）；
 * - 一步结束时由程序按任务记录里的验证结果判定：缺证据 = "未验证"，不算完成；
 * - 没完成的步骤，依赖它的后续步骤（含间接依赖）标为"受阻"，不会在不可靠的基础上继续做；不相关的步骤照常执行。
 */
const EVIDENCE = { build: '编译通过', review: '独立验收通过', host_test: '主机测试通过', static: '静态检查无错误', hardware: '实机运行过' };

function normalize(steps) {
  const list = (steps || []).slice(0, 8);
  return list.map((x, i) => {
    let deps = Array.isArray(x.depends_on) ? x.depends_on.map((n) => Math.round(n) - 1).filter((n) => n >= 0 && n < i) : (i > 0 ? [i - 1] : []);
    deps = [...new Set(deps)];
    const verify = Array.isArray(x.verify) ? [...new Set(x.verify.filter((v) => EVIDENCE[v]))] : [];
    return {
      title: String(x.title || '').slice(0, 60) || '步骤', detail: String(x.detail || '').slice(0, 1200), acceptance: String(x.acceptance || '').slice(0, 300),
      depends_on: deps, verify, status: 'pending',
    };
  });
}

/** 从任务记录里取证据（verification_detail 由引擎在每轮结束时写；主机测试看工具步骤） */
function evidenceOf(task) {
  const v = (task && task.verification_detail) || {};
  const steps = (task && task.steps) || [];
  // 主机测试：以最后一次运行的结果为准
  const ht = steps.filter((s) => s.tool === 'mcp__zcraft__host_test' && s.status !== 'running');
  const lastHt = ht[ht.length - 1];
  return {
    build: /^pass/.test(v.build || ''),
    review: v.independent_review === 'pass',
    host_test: !!lastHt && lastHt.status === 'ok' && /"ok"\s*:\s*true/.test(lastHt.result || ''),
    static: v.static === 'pass',
    hardware: v.hardware === 'ran',
  };
}

function missing(step, ev) { return (step.verify || []).filter((k) => !ev[k]); }

/** 把依赖 index 的后续步骤（含间接）标为受阻，返回它们的序号 */
function blockDependents(plan, index) {
  const out = [];
  let changed = true;
  const bad = new Set([index]);
  while (changed) {
    changed = false;
    plan.steps.forEach((s, i) => {
      if (bad.has(i) || s.status !== 'pending') return;
      if ((s.depends_on || []).some((d) => bad.has(d))) { bad.add(i); s.status = 'blocked'; s.blocked_by = (s.depends_on || []).filter((d) => bad.has(d)).map((d) => d + 1); out.push(i); changed = true; }
    });
  }
  return out;
}

/** 这一步的依赖是否都完成了；没完成的返回序号（从 1 开始） */
function unmetDeps(plan, index) {
  const s = plan.steps[index];
  return (s.depends_on || []).filter((d) => plan.steps[d] && plan.steps[d].status !== 'done').map((d) => d + 1);
}

module.exports = { EVIDENCE, normalize, evidenceOf, missing, blockDependents, unmetDeps };
