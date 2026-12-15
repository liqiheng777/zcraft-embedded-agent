#!/usr/bin/env node
/**
 * Extract every Chinese UI text fragment from the app sources into a catalog (i18n/source.json).
 *
 * The UI is written in Chinese (the source language). Instead of rewriting thousands of template strings
 * into t('key') calls, ZCraft translates the rendered DOM at runtime (src/renderer/js/i18n.js) using a
 * catalog extracted here at build time:
 *   - every string literal and template literal containing CJK characters is parsed with acorn;
 *   - template literals are split at HTML tags (a rendered text node never spans a tag) and `${...}`
 *     expressions become numbered placeholders {0}, {1}, ...;
 *   - fragments with placeholders become patterns ("已恢复 {0} 个文件"), the rest exact entries;
 *   - leading / trailing placeholders are also stripped, because an expression such as ${Z.icon('x')}
 *     renders an element that splits the text node.
 *
 * Usage:  node scripts/i18n-extract.js            (writes app/src/renderer/i18n/source.json)
 * Needs:  acorn, acorn-walk (devDependencies of app/)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', 'app');
const req = (m) => { try { return require(path.join(ROOT, 'node_modules', m)); } catch { return require(m); } };
const acorn = req('acorn');
const walk = req('acorn-walk');

const CJK = /[㐀-鿿！-～　-〿]/;
const HAS_HAN = /[㐀-鿿]/;
const MAX_LEN = 400;            // renderer: longer strings are not UI text
const MAX_MAIN = 160;           // main process: longer strings are AI prompts / tool descriptions, which stay in the source language

const SOURCES = [
  ...fs.readdirSync(path.join(ROOT, 'src/renderer/js')).filter((f) => f.endsWith('.js') && f !== 'i18n.js').map((f) => 'src/renderer/js/' + f),
  ...fs.readdirSync(path.join(ROOT, 'src/shared')).filter((f) => f.endsWith('.js')).map((f) => 'src/shared/' + f),
  ...fs.readdirSync(path.join(ROOT, 'src/main')).filter((f) => f.endsWith('.js')).map((f) => 'src/main/' + f),
];

const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
const out = new Map();   // key -> { files:Set }

function add(text, file) {
  const k = norm(text);
  if (!k || !HAS_HAN.test(k) || k.length > (file.startsWith('src/main/') ? MAX_MAIN : MAX_LEN)) return;
  if (/[<>]/.test(k) && /<\/?[a-z]/i.test(k)) return;   // still contains markup: not a text node
  if (!out.has(k)) out.set(k, new Set());
  out.get(k).add(file);
}

/** split a sequence of { s } (static) and { p } (placeholder) parts at HTML tags into text segments.
 *  Tags may contain placeholders (attributes), so the parts are joined with markers before splitting. */
const M = '\u0001';
function segments(parts) {
  const joined = parts.map((x) => (x.p !== undefined ? M + x.p + M : x.s)).join('');
  const segs = [];
  const push = (piece) => {
    const seg = [];
    piece.split(M).forEach((t, i) => {
      if (i % 2 === 1) seg.push({ p: Number(t) });
      else if (t) seg.push({ s: t.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"') });
    });
    if (seg.length) segs.push(seg);
  };
  for (const piece of joined.split(/<[^<>]*>/)) push(piece);
  // translatable attribute values inside tags (title / placeholder / aria-label / alt / data-tip)
  for (const tag of joined.match(/<[^<>]*>/g) || []) {
    for (const m of tag.matchAll(/\b(?:title|placeholder|aria-label|alt|data-tip)="([^"]*)"/g)) push(m[1]);
  }
  return segs;
}

function emit(seg, file) {
  // number placeholders in order
  let n = 0;
  const text = (s) => s.map((x) => (x.p !== undefined ? `{${n++}}` : x.s)).join('');
  if (!seg.some((x) => x.s && CJK.test(x.s))) return;
  n = 0; add(text(seg), file);
  // variants without leading / trailing placeholders (an icon or element may sit there)
  let a = 0, b = seg.length;
  while (a < b && (seg[a].p !== undefined || !norm(seg[a].s))) a++;
  while (b > a && (seg[b - 1].p !== undefined || !norm(seg[b - 1].s))) b--;
  if (a > 0 || b < seg.length) { n = 0; add(text(seg.slice(a, b)), file); }
  // static runs on their own (an expression in the middle may render an element)
  for (const x of seg) if (x.s && HAS_HAN.test(x.s)) add(x.s, file);
}

for (const rel of SOURCES) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  let ast;
  try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true }); }
  catch (e) { console.error('skip (parse error)', rel, e.message); continue; }
  walk.full(ast, (node) => {
    if (node.type === 'Literal' && typeof node.value === 'string' && CJK.test(node.value)) {
      for (const seg of segments([{ s: node.value }])) emit(seg, rel);
    } else if (node.type === 'TemplateLiteral') {
      const parts = [];
      node.quasis.forEach((q, i) => { parts.push({ s: q.value.cooked == null ? q.value.raw : q.value.cooked }); if (i < node.expressions.length) parts.push({ p: i }); });
      if (!parts.some((x) => x.s && CJK.test(x.s))) return;
      for (const seg of segments(parts)) emit(seg, rel);
    }
  });
}
// knowledge-base data shown in lists (chip / module names, interfaces, categories): short values only
{
  const kb = path.join(ROOT, 'src/kb');
  const files = fs.readdirSync(kb).filter((f) => f.endsWith('.json')).map((f) => path.join(kb, f))
    .concat(fs.readdirSync(path.join(kb, 'chips')).filter((f) => f.endsWith('.json')).map((f) => path.join(kb, 'chips', f)));
  const visit = (o, rel) => {
    if (typeof o === 'string') { if (o.length <= 80) for (const seg of segments([{ s: o }])) emit(seg, rel); }
    else if (Array.isArray(o)) o.forEach((x) => visit(x, rel));
    else if (o && typeof o === 'object') Object.values(o).forEach((x) => visit(x, rel));
  };
  for (const f of files) visit(JSON.parse(fs.readFileSync(f, 'utf8')), 'src/kb/' + path.relative(kb, f));
}
// index.html static text
const html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
for (const seg of segments([{ s: html.replace(/<script[\s\S]*?<\/script>/g, '') }])) emit(seg, 'src/renderer/index.html');

const list = [...out.entries()].map(([k, files]) => ({ k, ui: [...files].some((f) => !f.startsWith('src/main/')) })).sort((a, b) => (a.k < b.k ? -1 : 1));
const dir = path.join(ROOT, 'src/renderer/i18n');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'source.json'), JSON.stringify(list.map((x) => x.k), null, 0).replace(/","/g, '",\n"') + '\n');
console.log(`catalog: ${list.length} fragments (${list.filter((x) => /\{\d+\}/.test(x.k)).length} patterns)`);
