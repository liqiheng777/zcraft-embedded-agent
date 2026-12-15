'use strict';
/**
 * 1.22.0：硬件研究与规格审查。
 *  1) 程序从数据手册（PDF 或提取好的文字，按页）里挑出和问题相关的页；
 *  2) 独立会话 A（没有开发过程、没有工具）只从这些页里提取规格：引脚、电压、地址、寄存器、时序、初始化顺序，每条写页码和原文；
 *  3) 程序核对：每条"已知"规格的原文必须真的出现在那一页，数值必须出现在原文里，否则降为"未核实"；
 *  4) 独立会话 B 对照同样的原文复核每一条，给出 同意 / 不同意 / 说不清；
 *  5) 重大分歧（会影响接线、电压、地址、时序的）列出来，没解决前不往下做。
 * 没有可信资料时不编造：返回 need_source，请用户上传手册。
 */
const fs = require('fs');
const path = require('path');

const SYS_EXTRACT = [
  '你是 ZCraft 的硬件资料研究员，只根据给你的数据手册原文提取规格，不用记忆补充。',
  '只输出一个 JSON 对象，不要输出其他文字。',
  '每条规格必须给出页码和一段逐字摘录的原文（quote，不超过 160 字，必须是原文里连续出现的文字）。原文里没有的，status 写 unknown，不要猜；从多处原文推出来的写 inferred 并在 note 里写推理过程。',
].join('\n');
const SYS_REVIEW = [
  '你是 ZCraft 的硬件资料复核员，和提取规格的人互不相识。逐条对照数据手册原文核对他提取的规格。',
  '只输出一个 JSON 对象，不要输出其他文字。只依据给你的原文；原文没有覆盖的写 unclear。',
].join('\n');

/** 把"## 第 N 页"格式的文字拆成页 */
function splitPages(text) {
  const parts = String(text).split(/^## 第 (\d+) 页\s*$/m);
  const pages = [];
  if (parts.length < 3) return [{ page: 1, text: String(text) }];
  for (let i = 1; i < parts.length; i += 2) pages.push({ page: +parts[i], text: parts[i + 1].trim() });
  return pages;
}

const norm = (s) => String(s || '').replace(/\s+/g, '').replace(/[“”"'‘’]/g, '').toLowerCase();

/** 按关键词给页面打分，挑最相关的页（总长度有上限） */
function pickPages(pages, query, maxChars = 36000) {
  const kws = [...new Set(String(query).toLowerCase().split(/[\s,，、;；/]+/).filter((w) => w.length >= 2))];
  const base = ['pin', 'pinout', 'electrical', 'characteristics', 'absolute', 'maximum', 'register', 'address', 'timing', 'initialization', '引脚', '电气', '时序', '寄存器', '地址', '初始化', 'vdd', 'vcc', 'i2c', 'spi', 'uart'];
  const scored = pages.map((p) => {
    const t = p.text.toLowerCase();
    let s = 0;
    for (const k of kws) s += Math.min(20, (t.split(k).length - 1)) * 3;
    for (const k of base) s += Math.min(5, t.split(k).length - 1);
    return { ...p, score: s + (p.page <= 3 ? 4 : 0) };
  }).filter((p) => p.text.length > 30).sort((a, b) => b.score - a.score);
  const out = [];
  let n = 0;
  for (const p of scored) { if (n + p.text.length > maxChars) continue; out.push(p); n += p.text.length; if (out.length >= 24) break; }
  return out.sort((a, b) => a.page - b.page);
}

const asPrompt = (pages) => pages.map((p) => `### 第 ${p.page} 页\n${p.text.slice(0, 6000)}`).join('\n\n');

/** 程序核对：原文是否在那一页、数值是否在原文里 */
function verifySpecs(specs, pages) {
  const byPage = new Map(pages.map((p) => [p.page, norm(p.text)]));
  return specs.map((s) => {
    const out = { ...s, checks: [] };
    if (s.status === 'unknown') return out;
    const pg = byPage.get(+s.page);
    const q = norm(s.quote);
    if (!pg) { out.checks.push('页码不在给出的原文里'); out.status = 'unverified'; return out; }
    if (!q || q.length < 4 || !pg.includes(q)) {
      // 允许摘录跨页或少量出入：在全部页里找
      const any = [...byPage.entries()].find(([, t]) => q && q.length >= 4 && t.includes(q));
      if (any) { out.checks.push(`原文在第 ${any[0]} 页（不是第 ${s.page} 页）`); out.page = any[0]; } else { out.checks.push('原文摘录在手册里找不到'); out.status = 'unverified'; return out; }
    }
    if (s.status === 'known' && s.value != null && String(s.value).trim()) {
      const v = norm(String(s.value).replace(/[^\d.xa-fA-FxX±~\-]/g, ' ').split(' ').filter(Boolean)[0] || s.value);
      if (v && !q.includes(v)) { out.checks.push(`数值 ${s.value} 不在摘录的原文里`); out.status = 'inferred'; }
    }
    return out;
  });
}

const MAJOR = /pin|引脚|电压|vdd|vcc|voltage|地址|address|时序|timing|频率|clock|电流|current|极限|maximum|初始化|init/i;

/**
 * ask：(prompt, system, validator) → { json, usage }（独立会话，由引擎提供）
 * text：手册全文（"## 第 N 页"格式）；subject：器件名；question：要查什么
 */
async function research({ ask, text, subject, question, source }) {
  const pages = splitPages(text);
  if (!pages.length || pages.every((p) => p.text.length < 30)) return { ok: false, need_source: true, message: '手册里没有可用的文字（可能是扫描件）。请上传有文字层的数据手册，或在资源中心的文档里做识图解析。不会凭记忆编造规格。' };
  const picked = pickPages(pages, `${subject} ${question}`);
  const usage = [];
  const p1 = await ask(`器件：${subject}\n要查清楚的问题：${question}\n\n下面是数据手册（${source || '用户提供'}）里相关的页：\n\n${asPrompt(picked)}\n\n` +
    '输出格式：{"specs":[{"item":"规格项（如 I2C 地址、VDD 工作范围、上电到可通信的等待时间、引脚 3 的功能）","value":"数值或结论","unit":"单位","page":页码,"quote":"逐字摘录","status":"known|inferred|unknown","note":"推理或说明"}],"init_sequence":[{"step":"初始化步骤","page":页码,"quote":"摘录"}],"not_covered":["原文里没有、需要别的资料的项"]}\n最多 40 条 specs。',
  SYS_EXTRACT, (j) => j && Array.isArray(j.specs));
  usage.push(p1.usage);
  if (!p1.json) return { ok: false, message: '提取规格的会话没有给出可用的结果，请稍后再试', usage };
  const specs = verifySpecs(p1.json.specs.slice(0, 40), picked);
  const p2 = await ask(`器件：${subject}\n\n数据手册原文：\n\n${asPrompt(picked)}\n\n另一位研究员提取的规格（逐条核对）：\n${JSON.stringify(specs.map((s, i) => ({ n: i + 1, item: s.item, value: s.value, unit: s.unit, page: s.page, quote: s.quote, status: s.status })), null, 0)}\n\n` +
    '输出格式：{"reviews":[{"n":序号,"verdict":"agree|disagree|unclear","correct_value":"不同意时你认为正确的值","page":页码,"reason":"依据"}],"missing":["重要但他漏掉的规格"]}',
  SYS_REVIEW, (j) => j && Array.isArray(j.reviews));
  usage.push(p2.usage);
  const rv = new Map(((p2.json && p2.json.reviews) || []).map((r) => [+r.n, r]));
  const final = specs.map((s, i) => {
    const r = rv.get(i + 1);
    return { ...s, review: r ? { verdict: r.verdict, correct_value: r.correct_value || undefined, reason: r.reason } : { verdict: 'unclear', reason: '复核会话没有给出结论' } };
  });
  const disputes = final.filter((s) => s.review.verdict === 'disagree').map((s) => ({ item: s.item, extracted: s.value, reviewer: s.review.correct_value, page: s.page, reason: s.review.reason, major: MAJOR.test(s.item) }));
  const major = disputes.filter((d) => d.major);
  return {
    ok: true, subject, pages_used: picked.map((p) => p.page),
    specs: final.map((s) => ({ item: s.item, value: s.value, unit: s.unit, page: s.page, status: s.review.verdict === 'disagree' ? 'disputed' : s.status, quote: s.quote, note: s.note, checks: s.checks.length ? s.checks : undefined, review: s.review.verdict })),
    init_sequence: (p1.json.init_sequence || []).slice(0, 20),
    not_covered: [...new Set([...(p1.json.not_covered || []), ...((p2.json && p2.json.missing) || [])])].slice(0, 20),
    disputes, blocking: major.length > 0,
    rule: major.length ? '有影响接线 / 电压 / 地址 / 时序的分歧：先请用户确认或找更权威的资料，解决前不要按有争议的值写代码或接线。' : '规格已提取并复核。known = 原文直接写明并核对过；inferred = 推出来的，用之前说明依据；unverified = 原文对不上，不能当事实；unknown = 手册没写。',
    usage,
  };
}

function save(root, subject, result) {
  const dir = path.join(root, '.zcraft', 'hw-specs');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, String(subject).replace(/[^\w.-]+/g, '_').slice(0, 60) + '.json');
  fs.writeFileSync(f, JSON.stringify({ saved_at: Date.now(), ...result, usage: undefined }, null, 1));
  return path.relative(root, f);
}

module.exports = { research, splitPages, pickPages, verifySpecs, save };
