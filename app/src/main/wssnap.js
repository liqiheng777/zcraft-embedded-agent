'use strict';
/**
 * 1.20.0：工作目录快照（轻量）。
 * 没有关联项目的对话没有工程检查点，命令行、脚本生成或修改的文件以前追踪不到。
 * 这里在每轮开始和交付前各记一次"路径 → 大小 + 修改时间"，比较得到本轮新建 / 修改 / 删除的文件，
 * 用于：交付前自检覆盖命令行改动的代码、回复末尾的文件卡片。
 * 不读文件内容，不跟随符号链接；跳过依赖目录、构建目录和隐藏目录；条目数和深度有上限，超出时标记 partial。
 */
const fs = require('fs');
const path = require('path');

const { isHeavyDir } = require('./walkskip');
const MAX_ENTRIES = 20000;
const MAX_DEPTH = 8;

// 1.24.1：遍历逻辑写成生成器：同步版直接跑完；异步版每隔几毫秒让出主线程（大工程不再卡住界面）
function* walkGen(root, maxEntries) {
  const files = new Map();
  let partial = false;
  const stack = [[root, 0]];
  while (stack.length && !partial) {
    const [dir, depth] = stack.pop();
    if (depth > MAX_DEPTH) continue;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (files.size >= maxEntries) { partial = true; break; }
      if (e.isSymbolicLink()) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (isHeavyDir(e.name) || e.name.startsWith('.') || e.name === 'RTE') continue;
        stack.push([abs, depth + 1]);
      } else if (e.isFile()) {
        try { const st = fs.statSync(abs); files.set(path.relative(root, abs).split(path.sep).join('/'), { size: st.size, mtime: Math.floor(st.mtimeMs) }); } catch { /* 忽略 */ }
      }
      if ((files.size & 63) === 0) yield;
    }
    yield;
  }
  return { files, partial };
}

function snapshot(root, { maxEntries = MAX_ENTRIES } = {}) {
  if (!root || !fs.existsSync(root)) return { root, at: Date.now(), files: new Map(), partial: false };
  const g = walkGen(root, maxEntries);
  let r = g.next();
  while (!r.done) r = g.next();
  return { root, at: Date.now(), files: r.value.files, partial: r.value.partial };
}

/** 1.24.1：不阻塞主线程的版本（每轮开始 / 结束、交付前检查用） */
async function snapshotAsync(root, { maxEntries = MAX_ENTRIES } = {}) {
  if (!root || !fs.existsSync(root)) return { root, at: Date.now(), files: new Map(), partial: false };
  const pause = require('./walkskip').yielder();
  const g = walkGen(root, maxEntries);
  let r = g.next();
  while (!r.done) { await pause(); r = g.next(); }
  return { root, at: Date.now(), files: r.value.files, partial: r.value.partial };
}

function diff(a, b) {
  const created = [], modified = [], deleted = [];
  if (!a || !b) return { created, modified, deleted };
  for (const [rel, m] of b.files) {
    const o = a.files.get(rel);
    if (!o) created.push(rel);
    else if (o.size !== m.size || o.mtime !== m.mtime) modified.push(rel);
  }
  for (const rel of a.files.keys()) if (!b.files.has(rel)) deleted.push(rel);
  return { created, modified, deleted, partial: a.partial || b.partial };
}

/** 适合直接交给用户的成果文件（文档、表格、压缩包、固件、图片、音视频、网页等）；源码不算 */
const DELIVERABLE = /\.(pdf|docx?|xlsx?|pptx?|csv|zip|7z|rar|tar|gz|apk|exe|msi|hex|bin|elf|axf|uf2|png|jpe?g|gif|svg|webp|bmp|mp3|wav|flac|ogg|mp4|mov|html?|md|txt)$/i;
const SOURCE = /\.(c|h|cpp|hpp|cc|cxx|s|asm|py|js|ts|mjs|cjs|java|kt|go|rs|ino|ld|mk|cmake|json|ya?ml|toml|ini|conf|cfg|bat|ps1|sh)$/i;

function deliverables(root, rels, { limit = 12 } = {}) {
  const out = [];
  for (const rel of rels) {
    if (!DELIVERABLE.test(rel) || SOURCE.test(rel)) continue;
    // 构建过程的中间产物（.o 旁边的 .hex 除外）、日志、临时文件不当成果
    if (/(^|\/)(tmp|temp|cache|logs?)\//i.test(rel) || /(^|\/)~\$/.test(rel)) continue;
    const abs = path.isAbsolute(rel) ? rel : path.join(root, rel);
    let size = 0;
    try { size = fs.statSync(abs).size; } catch { continue; }
    out.push({ path: abs, rel: path.isAbsolute(rel) ? abs : rel, name: path.basename(rel), size });
    if (out.length >= limit) break;
  }
  return out;
}

module.exports = { snapshotAsync, snapshot, diff, deliverables, DELIVERABLE, SOURCE };
