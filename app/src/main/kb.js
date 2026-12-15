'use strict';
/**
 * 芯片知识库 / 模块资料 / 驱动库 访问
 */
const fs = require('fs');
const path = require('path');

const KB_DIR = path.join(__dirname, '..', 'kb');
const DRV_DIR = path.join(__dirname, '..', 'drivers');

let chipIndex = null;
function chips() {
  if (!chipIndex) chipIndex = JSON.parse(fs.readFileSync(path.join(KB_DIR, 'index.json'), 'utf8')).chips;
  return chipIndex;
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/[\s_\-（）()]/g, '');
}

/** 根据型号或别名找芯片，返回最匹配的一条 */
function findChip(query) {
  const q = norm(query);
  if (!q) return null;
  let best = null;
  let bestScore = 0;
  for (const c of chips()) {
    const keys = [c.id, c.name, ...(c.aliases || [])].map(norm);
    for (const k of keys) {
      if (!k) continue;
      let score = 0;
      if (q === k) score = 100;
      else if (q.includes(k)) score = 50 + k.length;
      else if (k.includes(q) && q.length >= 3) score = 30 + q.length;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
  }
  return best;
}

function chipDoc(id) {
  const c = chips().find((x) => x.id === id);
  if (!c) return null;
  const md = fs.readFileSync(path.join(KB_DIR, 'chips', id + '.md'), 'utf8');
  return { ...c, markdown: md };
}

function readKbFile(name) {
  const safe = path.basename(name);
  return fs.readFileSync(path.join(KB_DIR, safe), 'utf8');
}

let modIndex = null;
/** 1.8.0：模块资料目录（kb/modules.json），每个条目带型号、接口、供电、电平、接线、常见问题、来源、驱动 */
function modules() {
  if (!modIndex) modIndex = JSON.parse(fs.readFileSync(path.join(KB_DIR, 'modules.json'), 'utf8')).modules;
  return modIndex;
}

/** 按名称、型号、中英文别名搜索模块；返回按匹配度排序的条目 */
function searchModules(query) {
  const q = norm(query);
  if (!q) return modules();
  const scored = [];
  for (const m of modules()) {
    const keys = [m.id, m.name, m.models, m.sub, ...(m.aliases || [])].map(norm).filter(Boolean);
    let s = 0;
    for (const k of keys) {
      if (k === q) s = Math.max(s, 100);
      else if (k.includes(q)) s = Math.max(s, 60 + q.length);
      else if (q.length >= 3 && q.includes(k) && k.length >= 3) s = Math.max(s, 40 + k.length);
    }
    if (!s && q.length >= 2 && norm([m.category, m.interface, ...(m.notes || [])].join(' ')).includes(q)) s = 10;
    if (s) scored.push([s, m]);
  }
  return scored.sort((a, b) => b[0] - a[0]).map((x) => x[1]);
}

/** 在模块资料里按名称查找：结构化条目 + modules.md 里对应小节（AI 工具 module_info 使用，按需检索） */
function moduleDoc(query) {
  const md = readKbFile('modules.md');
  const q = norm(query);
  const sections = md.split(/\n(?=### )/);
  const found = searchModules(query).slice(0, 3);
  const parts = [];
  for (const m of found) {
    parts.push(`### ${m.name}\n- 型号：${m.models}\n- 接口：${m.interface}\n- 供电：${m.supply}；电平：${m.logic}\n- 接线：${m.wiring}\n${(m.notes || []).map((n) => '- 注意：' + n).join('\n')}\n- 适用平台：${m.platforms}\n- 内置驱动：${m.driver ? m.driver + '（驱动验证等级见 driver_list）' : '没有，只有资料'}\n- 资料来源：${m.source}`);
    if (m.doc) { const sec = sections.find((x) => x.startsWith('### ' + m.doc)); if (sec) parts.push(sec); }
  }
  if (!parts.length) {
    const hits = sections.filter((s) => norm(s.split('\n')[0]).includes(q) || (q.length >= 3 && norm(s).includes(q)));
    return hits.length ? hits.slice(0, 3).join('\n\n') : null;
  }
  return parts.join('\n\n');
}

let drvIndex = null;
function drivers() {
  if (!drvIndex) drvIndex = JSON.parse(fs.readFileSync(path.join(DRV_DIR, 'index.json'), 'utf8')).drivers;
  return drvIndex;
}

function driverFiles(id) {
  const d = drivers().find((x) => x.id === id);
  if (!d) return null;
  return d.files.map((f) => ({ name: path.basename(f), rel: f, content: fs.readFileSync(path.join(DRV_DIR, f), 'utf8') }));
}

/** 把驱动（含依赖）复制到工程目录下的 dest 子目录，返回复制的文件列表 */
function installDriver(id, destDir) {
  const seen = new Set();
  const order = [];
  const visit = (x) => {
    if (seen.has(x)) return;
    seen.add(x);
    const d = drivers().find((k) => k.id === x);
    if (!d) throw new Error('未知驱动：' + x);
    (d.deps || []).forEach(visit);
    order.push(d);
  };
  visit(id);
  fs.mkdirSync(destDir, { recursive: true });
  const copied = [];
  for (const d of order) {
    for (const f of d.files) {
      const target = path.join(destDir, path.basename(f));
      fs.writeFileSync(target, fs.readFileSync(path.join(DRV_DIR, f)));
      copied.push(target);
    }
  }
  return copied;
}

module.exports = { modules, searchModules, chips, findChip, chipDoc, readKbFile, moduleDoc, drivers, driverFiles, installDriver, KB_DIR };
