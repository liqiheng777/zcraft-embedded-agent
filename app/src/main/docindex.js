'use strict';
/**
 * 项目参考文档的文字索引：用户在文档阅读器里把 PDF 添加到项目时，
 * 界面用 pdf.js 提取每页文字，保存到 <项目>/.zcraft/docs/<id>.json，供 AI 检索和按页读取。
 * 扫描件没有文字层，不建索引。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const idOf = (docPath) => 'd' + crypto.createHash('sha1').update(path.resolve(docPath).toLowerCase()).digest('hex').slice(0, 10);
const dirOf = (projectPath) => path.join(projectPath, '.zcraft', 'docs');

function save(projectPath, doc, pages) {
  const d = dirOf(projectPath);
  fs.mkdirSync(d, { recursive: true });
  const clean = (pages || []).slice(0, 2000).map((t) => String(t || '').replace(/[ \t]+/g, ' ').slice(0, 20000));
  const rec = { id: idOf(doc.path), path: doc.path, title: String(doc.title || path.basename(doc.path)).slice(0, 200), version: doc.version || '', pages: clean, at: Date.now() };
  // 重新提取文字时保留之前识图得到的页面
  try {
    const old = JSON.parse(fs.readFileSync(path.join(d, rec.id + '.json'), 'utf8'));
    for (const n of old.ocr || []) if (old.pages[n - 1] && String(clean[n - 1] || '').replace(/\s/g, '').length < 20) clean[n - 1] = old.pages[n - 1];
    rec.ocr = old.ocr || [];
  } catch { /* 第一次建立 */ }
  fs.writeFileSync(path.join(d, rec.id + '.json'), JSON.stringify(rec), 'utf8');
  return { id: rec.id, pages: clean.length, chars: clean.reduce((n, t) => n + t.length, 0), empty_pages: emptyPages(rec), ocr_pages: rec.ocr || [] };
}

/** 逐页写入（扫描件识图结果）：记录不存在时先按总页数建空记录 */
function setPage(projectPath, doc, n, text, total) {
  const d = dirOf(projectPath);
  fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, idOf(doc.path) + '.json');
  let rec = null;
  try { rec = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* 新建 */ }
  if (!rec) rec = { id: idOf(doc.path), path: doc.path, title: String(doc.title || path.basename(doc.path)).slice(0, 200), version: doc.version || '', pages: [], at: Date.now() };
  while (rec.pages.length < (total || n)) rec.pages.push('');
  rec.pages[n - 1] = String(text || '').slice(0, 20000);
  rec.ocr = [...new Set([...(rec.ocr || []), n])].sort((a, b) => a - b);
  rec.at = Date.now();
  fs.writeFileSync(f, JSON.stringify(rec), 'utf8');
  return { id: rec.id, page: n, chars: rec.pages[n - 1].length, ocr_pages: rec.ocr.length };
}

const emptyPages = (r) => r.pages.map((t, i) => (String(t).replace(/\s/g, '').length < 20 ? i + 1 : 0)).filter(Boolean);

function all(projectPath) {
  const d = dirOf(projectPath);
  let files = [];
  try { files = fs.readdirSync(d).filter((f) => /^d[0-9a-f]{10}\.json$/.test(f)); } catch { return []; }
  const out = [];
  for (const f of files) {
    try { out.push(JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'))); } catch { /* 损坏的索引跳过 */ }
  }
  return out;
}

function list(projectPath) {
  return all(projectPath).map((r) => ({ id: r.id, title: r.title, version: r.version, pages: r.pages.length, file: path.basename(r.path), path: r.path, ocr_pages: (r.ocr || []).length, empty_pages: emptyPages(r).length }));
}

/** 关键词检索：按词命中数打分，返回页码和上下文片段 */
function search(projectPath, query, docId, limit = 8) {
  const terms = String(query || '').toLowerCase().split(/[\s,，、]+/).filter((t) => t.length > 0).slice(0, 8);
  if (!terms.length) return [];
  const hits = [];
  for (const r of all(projectPath)) {
    if (docId && r.id !== docId) continue;
    r.pages.forEach((t, i) => {
      const low = t.toLowerCase();
      let score = 0, first = -1;
      for (const term of terms) {
        let n = 0, at = low.indexOf(term);
        if (at >= 0 && (first < 0 || at < first)) first = at;
        while (at >= 0 && n < 20) { n++; at = low.indexOf(term, at + term.length); }
        score += n ? 10 + n : 0;
      }
      if (score) hits.push({ doc: r.id, title: r.title, page: i + 1, score, snippet: t.slice(Math.max(0, first - 80), first + 220).replace(/\s+/g, ' ').trim() });
    });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit).map(({ score, ...h }) => h);
}

function read(projectPath, docId, from, to, maxChars = 12000) {
  const r = all(projectPath).find((x) => x.id === docId);
  if (!r) return null;
  const a = Math.max(1, from | 0 || 1), b = Math.min(r.pages.length, Math.max(a, to | 0 || a), a + 9);
  let text = '';
  let last = a - 1;
  for (let p = a; p <= b; p++) {
    const body = String(r.pages[p - 1] || '').replace(/\s/g, '').length < 20 ? '（这一页没有文字：可能是扫描图片且尚未识别，或者是空白 / 纯图片页）' : r.pages[p - 1];
    const add = `\n===== 第 ${p} 页${(r.ocr || []).includes(p) ? '（识图转写，数值请对照原图核对）' : ''} =====\n` + body;
    if (text.length + add.length > maxChars && p > a) break;
    text += add.slice(0, maxChars);
    last = p;
  }
  return { id: r.id, title: r.title, version: r.version, total_pages: r.pages.length, from: a, to: last, text, more: last < r.pages.length };
}

module.exports = { save, setPage, list, search, read, idOf };
