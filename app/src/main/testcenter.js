'use strict';
/**
 * 轻量测试中心（总指令 6.10）
 * 用例类型：
 *   serial  串口指令 → 期望回复（文字或正则）
 *   range   串口读数 → 数值在范围内（从匹配的行里取数字）
 *   manual  人工确认（例如"LED 每秒闪一次"），由用户点"通过 / 不通过"
 * 结果严格区分：pass 通过 / fail 不通过 / error 工具执行失败（如串口出错）/ not_run 未执行（如串口没打开）/ manual_pending 等待人工确认
 */

function numberFrom(line, extract) {
  let re = null;
  if (extract) { try { re = new RegExp(extract); } catch { re = null; } }
  const m = re ? line.match(re) : line.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const v = parseFloat(m[1] !== undefined ? m[1] : m[0]);
  return Number.isFinite(v) ? v : null;
}

/** 执行一个用例（不写记录，只返回结果） */
async function runCase(serial, tc) {
  const t0 = Date.now();
  const done = (result, detail, extra = {}) => ({ result, detail, duration_ms: Date.now() - t0, ...extra });
  const kind = tc.kind || (tc.manual ? 'manual' : tc.range ? 'range' : 'serial');
  if (kind === 'manual') return done('manual_pending', tc.instructions || tc.description || '请人工确认', { tool_ok: true });
  const st = serial.status();
  if (!st.open) return done('not_run', '串口没有打开，未执行。请先在串口助手里打开开发板的串口。', { tool_ok: false });
  try {
    if (kind === 'range') {
      const r = tc.range || {};
      const expect = r.match || tc.expect || '-?\\d';
      const res = await serial.test({ send: tc.send, lineEnding: tc.line_ending, expect, timeoutMs: tc.timeout_ms || 3000 });
      if (!res.pass) return done('fail', `${tc.timeout_ms || 3000} ms 内没有收到包含数值的回复。最近收到：${(res.received || []).slice(-3).join(' | ') || '（无）'}`, { tool_ok: true });
      const v = numberFrom(res.matched, r.extract);
      if (v === null) return done('fail', `收到"${res.matched}"，但没有取到数值`, { tool_ok: true });
      const okMin = r.min === undefined || r.min === null || r.min === '' || v >= +r.min;
      const okMax = r.max === undefined || r.max === null || r.max === '' || v <= +r.max;
      return done(okMin && okMax ? 'pass' : 'fail', `读数 ${v}${r.unit || ''}，要求 ${r.min ?? '-∞'} ~ ${r.max ?? '+∞'}${r.unit || ''}（原始："${res.matched}"）`, { tool_ok: true, value: v });
    }
    const res = await serial.test({ send: tc.send, lineEnding: tc.line_ending, expect: tc.expect, timeoutMs: tc.timeout_ms || 3000 });
    return res.pass
      ? done('pass', `${res.after_ms} ms 后收到："${res.matched}"`, { tool_ok: true })
      : done('fail', `${tc.timeout_ms || 3000} ms 内没有收到"${tc.expect}"。最近收到：${(res.received || []).slice(-3).join(' | ') || '（无）'}`, { tool_ok: true });
  } catch (e) {
    return done('error', '执行出错：' + e.message, { tool_ok: false });
  }
}

/** 依次执行一批用例并写入项目上下文 */
async function runCases(serial, ctxSvc, projectPath, cases, { onProgress } = {}) {
  const batch = 'b_' + Date.now().toString(36);
  const out = [];
  for (const tc of cases) {
    if (onProgress) onProgress({ case_id: tc.id, state: 'running' });
    const r = await runCase(serial, tc);
    const env = r.result === 'not_run' ? 'unknown' : 'real_hardware';
    const run = await ctxSvc.recordTestRun(projectPath, { case_id: tc.id, case_version: tc.version || 1, title: tc.title, result: r.result, environment: env, detail: r.detail, tool_ok: r.tool_ok, duration_ms: r.duration_ms, batch, source: 'tool_result' });
    out.push({ case_id: tc.id, run_id: (run && run.result ? run.result : run || {}).id, ...r });
    if (onProgress) onProgress({ case_id: tc.id, state: 'done', result: r.result });
    await new Promise((res) => setTimeout(res, 150));
  }
  return { batch, results: out, summary: summarize(out) };
}

function summarize(list) {
  const s = { total: list.length, pass: 0, fail: 0, error: 0, not_run: 0, manual_pending: 0 };
  for (const r of list) s[r.result] = (s[r.result] || 0) + 1;
  return s;
}

module.exports = { runCase, runCases, numberFrom, summarize };
