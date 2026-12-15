'use strict';
/**
 * 寄存器快照历史与对比（V2.1 批次 C）
 * 快照保存在 <项目>/.zcraft/snapshots/，每份包含原始寄存器值、各读取块状态、芯片、调试工具、源码哈希、上下文版本。
 * 对比只基于两份快照里都读到的寄存器；结论是"配置值变化"，不是实际波形测量。
 */
const fs = require('fs');
const path = require('path');
const regs = require('./regs');

const KEEP = 50;
const dirOf = (p) => path.join(p, '.zcraft', 'snapshots');

function save(projectPath, snap, { sourceHash = null, contextRev = null, trigger = 'user' } = {}) {
  const dir = dirOf(projectPath);
  fs.mkdirSync(dir, { recursive: true });
  const at = snap.at || Date.now();
  const id = 'snap-' + new Date(at).toISOString().replace(/[:.]/g, '-').slice(0, 23);
  const rec = {
    id, at, mcu: snap.mcu || '', tool: snap.tool || '', mode: snap.mode || '', source: snap.source || 'device_measured',
    source_hash: sourceHash, context_rev: contextRev, trigger,
    registers: snap.registers || {},
    blocks: (snap.data && snap.data.blocks) || [],
    findings: snap.findings || [],
    summary: {
      errors: (snap.findings || []).filter((f) => f.level === 'error').length,
      warnings: (snap.findings || []).filter((f) => f.level === 'warning').length,
      sys_hz: snap.data && snap.data.clock ? snap.data.clock.sys : null,
    },
  };
  fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(rec, null, 1));
  const all = fs.readdirSync(dir).filter((f) => /^snap-.*\.json$/.test(f)).sort();
  for (const f of all.slice(0, Math.max(0, all.length - KEEP))) try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
  return rec;
}

function list(projectPath, { currentHash } = {}) {
  let files = [];
  try { files = fs.readdirSync(dirOf(projectPath)).filter((f) => /^snap-.*\.json$/.test(f)).sort().reverse(); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dirOf(projectPath), f), 'utf8'));
      out.push({ id: r.id, at: r.at, mcu: r.mcu, tool: r.tool, trigger: r.trigger, summary: r.summary, source_hash: r.source_hash, context_rev: r.context_rev,
        stale: currentHash != null && r.source_hash != null && r.source_hash !== currentHash,
        unreadable: (r.blocks || []).filter((b) => b.status !== 'ok').map((b) => b.name) });
    } catch { /* 损坏的快照跳过 */ }
  }
  return out;
}

function load(projectPath, id) {
  if (!/^snap-[\w-]+$/.test(String(id))) return null;
  try { return JSON.parse(fs.readFileSync(path.join(dirOf(projectPath), id + '.json'), 'utf8')); } catch { return null; }
}

const num = (h) => (h == null ? null : parseInt(String(h), 16) >>> 0);
const valsOf = (rec) => Object.fromEntries(Object.entries(rec.registers || {}).map(([k, v]) => [k, v.map(num)]));

/** 对比两份快照：a 为较早，b 为较新 */
function diff(a, b, project = {}) {
  const va = valsOf(a), vb = valsOf(b);
  const ia = regs.interpret(va, project), ib = regs.interpret(vb, project);
  const changes = [];
  const add = (area, what, before, after, evidence) => changes.push({ area, what, before, after, evidence });
  // 读取状态
  const okA = new Set(Object.keys(va)), okB = new Set(Object.keys(vb));
  for (const n of okA) if (!okB.has(n)) add('读取', `${n} 这次没有读到`, '已读取', '读取失败', '');
  for (const n of okB) if (!okA.has(n)) add('读取', `${n} 这次读到了`, '读取失败', '已读取', '');
  // 时钟
  const ca = ia.data.clock, cb = ib.data.clock;
  if (ca && cb && (ca.sys !== cb.sys || ca.src !== cb.src)) add('时钟', '系统时钟', `${ca.sys / 1e6} MHz（${ca.src}）`, `${cb.sys / 1e6} MHz（${cb.src}）`, `CFGR ${a.registers.RCC[1]} → ${b.registers.RCC[1]}`);
  const ea = new Set(ia.data.enabled || []), eb = new Set(ib.data.enabled || []);
  for (const x of eb) if (ea.size && !ea.has(x)) add('外设时钟', `${x} 时钟打开了`, '关', '开', '');
  for (const x of ea) if (eb.size && !eb.has(x)) add('外设时钟', `${x} 时钟关闭了`, '开', '关', '');
  // GPIO：所有引脚的模式（不只接线表里的）
  for (const port of ['A', 'B', 'C', 'D', 'E']) {
    const ga = va['GPIO' + port], gb = vb['GPIO' + port];
    if (!ga || !gb) continue;
    for (let pin = 0; pin < 16; pin++) {
      const ma = regs.gpioPinMode(ga[0], ga[1], ga[3], pin), mb = regs.gpioPinMode(gb[0], gb[1], gb[3], pin);
      if (ma !== mb) add('引脚模式', `P${port}${pin}`, ma, mb, `GPIO${port}_${pin < 8 ? 'CRL' : 'CRH'}`);
      const la = (ga[2] >>> pin) & 1, lb = (gb[2] >>> pin) & 1;
      if (ma === mb && la !== lb) add('引脚电平', `P${port}${pin}`, la ? '高' : '低', lb ? '高' : '低', `GPIO${port}_IDR（瞬时值，可能本来就在变化）`);
    }
  }
  // 串口
  for (const ub of ib.data.usart || []) {
    const ua = (ia.data.usart || []).find((x) => x.name === ub.name);
    if (!ua) continue;
    if (ua.baud !== ub.baud) add('串口', `${ub.name} 推算波特率`, ua.baud, ub.baud, `BRR ${ua.brr} → ${ub.brr}`);
    if (ua.enabled !== ub.enabled) add('串口', `${ub.name} 使能`, ua.enabled ? '开' : '关', ub.enabled ? '开' : '关', 'CR1.UE');
  }
  // 定时器
  for (const tb of ib.data.timers || []) {
    const ta = (ia.data.timers || []).find((x) => x.name === tb.name);
    if (!ta) { add('定时器', `${tb.name} 开始工作`, '未启用', `${tb.pwm_freq_hz ?? '?'} Hz`, ''); continue; }
    if (ta.pwm_freq_hz !== tb.pwm_freq_hz) add('定时器', `${tb.name} PWM 频率（推算）`, ta.pwm_freq_hz, tb.pwm_freq_hz, `PSC ${ta.psc}→${tb.psc}，ARR ${ta.arr}→${tb.arr}`);
    for (const ch of tb.channels) {
      const cha = ta.channels[ch.ch - 1];
      if (cha.duty_high_pct !== ch.duty_high_pct || cha.enabled !== ch.enabled) add('定时器', `${tb.name} CH${ch.ch} 占空比（推算）`, cha.enabled ? cha.duty_high_pct + '%' : '未使能', ch.enabled ? ch.duty_high_pct + '%' : '未使能', `CCR ${cha.ccr}→${ch.ccr}`);
    }
    if (ta.running !== tb.running) add('定时器', `${tb.name} 计数器`, ta.running ? '运行' : '停止', tb.running ? '运行' : '停止', 'CR1.CEN');
  }
  // 故障
  const fa = ia.data.fault, fb = ib.data.fault;
  if (fa && fb && (fa.CFSR !== fb.CFSR || fa.HFSR !== fb.HFSR)) add('故障', 'HardFault 故障寄存器', `CFSR=${fa.CFSR}`, `CFSR=${fb.CFSR}`, fb.decoded.join('；'));
  // 结论变化
  const key = (f) => f.level + '|' + f.title.replace(/\d+(\.\d+)?/g, '#');
  const ka = new Set(ia.findings.filter((f) => f.level !== 'info').map(key));
  const kb = new Set(ib.findings.filter((f) => f.level !== 'info').map(key));
  const fixed = ia.findings.filter((f) => f.level !== 'info' && !kb.has(key(f))).map((f) => f.title);
  const added = ib.findings.filter((f) => f.level !== 'info' && !ka.has(key(f))).map((f) => f.title);
  return {
    a: { id: a.id, at: a.at, source_hash: a.source_hash }, b: { id: b.id, at: b.at, source_hash: b.source_hash },
    same_code: a.source_hash != null && a.source_hash === b.source_hash,
    same_mcu: a.mcu === b.mcu,
    changes, fixed, added,
    note: '对比的是寄存器配置值；频率、占空比、波特率都是由寄存器推算的，不是测量值。引脚电平是读取瞬间的值。' + (a.source_hash !== b.source_hash ? '两次快照之间代码改过。' : ''),
  };
}

module.exports = { save, list, load, diff, dirOf };
