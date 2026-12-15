'use strict';
/**
 * 证据中心（V2.1 批次 C）：把散落在诊断、测试、编译 / 烧录、寄存器快照里的证据汇总成一张表。
 * 每条证据标出：来源类型、可信度（真机实测 / 工具结果 / 用户确认 / 模拟 / AI 推断）、
 * 是否过期（证据之后代码改过）、对应的上下文版本。
 */
const TRUST = {
  device_measured: { label: '真机实测', rank: 5 },
  user: { label: '用户确认', rank: 4 },
  tool_result: { label: '工具结果', rank: 3 },
  checkpoint: { label: '工具结果', rank: 3 },
  simulated: { label: '模拟', rank: 1 },
  ai_inference: { label: 'AI 推断', rank: 0 },
};
const TYPE_CN = { build_log: '编译日志', serial_log: '串口日志', register_snapshot: '寄存器快照', test_run: '测试记录', user_observation: '用户观察', source_code: '源码', simulated: '模拟', ai_inference: 'AI 推断', map_analysis: 'MAP 分析', health_check: '工程体检', build: '编译', flash: '烧录' };

function collect(c, { snapshots = [], currentHash = null } = {}) {
  const items = [];
  const staleOf = (h, flag) => !!flag || (currentHash != null && h != null && h !== currentHash);
  for (const d of c.diagnostics || []) {
    for (const e of d.evidence || []) {
      const src = e.type === 'ai_inference' ? 'ai_inference' : e.type === 'simulated' ? 'simulated' : e.source || 'tool_result';
      items.push({ id: e.id, kind: e.type, kind_cn: TYPE_CN[e.type] || e.type, summary: e.summary, at: e.at, source: src, trust: (TRUST[src] || TRUST.tool_result).label,
        stale: staleOf(e.source_hash, e.stale), stale_reason: e.stale_reason || '', context_rev: e.context_rev, link: { diagnostic: d.id, title: d.title || d.symptom || '' } });
    }
  }
  for (const r of (c.tests && c.tests.runs) || []) {
    const src = r.environment === 'simulated' ? 'simulated' : r.environment === 'real_hardware' ? 'device_measured' : r.source || 'tool_result';
    items.push({ id: r.id, kind: 'test_run', kind_cn: '测试记录', summary: `${r.title || r.case_id || '测试'}：${({ pass: '通过', fail: '不通过', error: '执行出错', not_run: '未执行' })[r.result] || r.result}`, at: r.at, source: src, trust: (TRUST[src] || TRUST.tool_result).label,
      stale: staleOf(r.source_hash, r.stale), stale_reason: r.stale_reason || '', context_rev: r.context_rev, link: { case: r.case_id } });
  }
  const ep = c.engineering_profile || {};
  if (ep.last_build) items.push({ id: 'build', kind: 'build', kind_cn: '编译', summary: `${ep.last_build.ok ? '编译成功' : '编译失败'}：${ep.last_build.summary || ep.last_build.result || ''}`, at: ep.last_build.at, source: 'tool_result', trust: '工具结果', stale: staleOf(ep.last_build.source_hash), context_rev: null, link: {} });
  if (ep.last_flash) items.push({ id: 'flash', kind: 'flash', kind_cn: '烧录', summary: ep.last_flash.ok ? '下载完成' : '下载未确认成功', at: ep.last_flash.at, source: 'tool_result', trust: '工具结果', stale: staleOf(ep.last_flash.source_hash), context_rev: null, link: {} });
  for (const s of snapshots) items.push({ id: s.id, kind: 'register_snapshot', kind_cn: '寄存器快照', summary: `${s.summary ? s.summary.errors : 0} 个问题、${s.summary ? s.summary.warnings : 0} 个提醒（${s.tool || '调试器'}${s.unreadable && s.unreadable.length ? `，${s.unreadable.length} 块未读到` : ''}）`, at: s.at, source: 'device_measured', trust: '真机实测', stale: staleOf(s.source_hash), context_rev: s.context_rev, link: { snapshot: s.id } });
  items.sort((a, b) => (b.at || 0) - (a.at || 0));
  const count = (f) => items.filter(f).length;
  return {
    items,
    counts: { total: items.length, valid: count((x) => !x.stale && x.trust !== '模拟' && x.trust !== 'AI 推断'), stale: count((x) => x.stale), simulated: count((x) => x.trust === '模拟'), ai: count((x) => x.trust === 'AI 推断'), real: count((x) => x.trust === '真机实测' && !x.stale) },
    note: '过期 = 证据产生之后代码改过，需要重新编译、烧录、测试后才能作为当前版本的证据。模拟和 AI 推断不能作为验收证据。',
  };
}

module.exports = { collect, TRUST, TYPE_CN };
