'use strict';
/**
 * 1.23.0：冻结的测试和验收标准（总任务书第 5 章"开发者不能修改冻结的测试、预期结果、审查记录"）。
 *
 * 冻结 = 程序记下文件的 SHA256，并在 .zcraft/frozen/store/ 留一份原件：
 *   - 修改文件的工具（Edit / Write）碰到冻结文件直接拒绝；命令行里带冻结文件名的写操作也拒绝；
 *   - 每次跑主机测试前、交付前核对哈希，被改动就从原件恢复，并告诉 AI 不能改；
 *   - 确实需要改（需求变了、测试本身写错），必须用 test_unfreeze 说明理由，用户在卡片上同意后才解冻，理由记进方案记录。
 * 独立验收第一阶段冻结的验收清单也存在这里（acceptance-*.json），开发者看得到但改不了。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const dir = (root) => path.join(root, '.zcraft', 'frozen');
const manifestFile = (root) => path.join(dir(root), 'manifest.json');
const relOf = (root, f) => path.relative(path.resolve(root), path.resolve(root, f)).split(path.sep).join('/');

function load(root) {
  if (!root) return { items: [] };
  try { const j = JSON.parse(fs.readFileSync(manifestFile(root), 'utf8')); return { items: Array.isArray(j.items) ? j.items : [] }; } catch { return { items: [] }; }
}
function save(root, m) {
  fs.mkdirSync(dir(root), { recursive: true });
  fs.writeFileSync(manifestFile(root) + '.tmp', JSON.stringify(m, null, 1));
  fs.renameSync(manifestFile(root) + '.tmp', manifestFile(root));
}

/** 冻结文件（必须在 root 内、存在、不超过 512 KB）；已冻结的同名文件更新为当前内容需要先解冻 */
function freeze(root, files, { by = 'ai', reason = '', taskId = '' } = {}) {
  const m = load(root);
  const done = [], skipped = [];
  for (const f of files || []) {
    const rel = relOf(root, f);
    const abs = path.resolve(root, rel);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { skipped.push({ file: f, why: '不在项目文件夹内' }); continue; }
    if (rel.startsWith('.zcraft/frozen/')) { skipped.push({ file: rel, why: '冻结区本身不能再冻结' }); continue; }
    let buf;
    try { buf = fs.readFileSync(abs); } catch { skipped.push({ file: rel, why: '文件不存在' }); continue; }
    if (buf.length > 512 * 1024) { skipped.push({ file: rel, why: '文件太大（超过 512 KB）' }); continue; }
    if (m.items.some((x) => x.rel === rel)) { skipped.push({ file: rel, why: '已经冻结' }); continue; }
    const h = sha(buf);
    fs.mkdirSync(path.join(dir(root), 'store'), { recursive: true });
    fs.writeFileSync(path.join(dir(root), 'store', h), buf);
    m.items.push({ rel, sha256: h, at: Date.now(), by, reason: String(reason).slice(0, 300), task_id: taskId || undefined });
    done.push(rel);
  }
  if (done.length) save(root, m);
  return { frozen: done, skipped };
}

/** 保存独立验收冻结的清单（只读的验收标准） */
function freezeAcceptance(root, taskId, frozenObj) {
  if (!root || !frozenObj) return null;
  const rel = `.zcraft/acceptance/acceptance-${String(taskId).replace(/[^\w-]/g, '')}.json`;
  const abs = path.join(root, rel);
  try {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify({ task_id: taskId, at: Date.now(), ...frozenObj }, null, 1));
    freeze(root, [rel], { by: 'review', reason: '独立验收第一阶段冻结的验收清单和接口契约', taskId });
    return rel;
  } catch { return null; }
}

function isFrozen(root, file) {
  if (!root || !file) return null;
  const rel = relOf(root, file);
  return load(root).items.find((x) => x.rel === rel) || null;
}

/** 核对：返回被改动 / 删除的冻结文件；restore=true 时从原件恢复 */
function verify(root, { restore = false } = {}) {
  const m = load(root);
  const bad = [];
  for (const it of m.items) {
    const abs = path.join(root, it.rel);
    let cur = null;
    try { cur = sha(fs.readFileSync(abs)); } catch { cur = null; }
    if (cur === it.sha256) continue;
    const b = { rel: it.rel, state: cur ? 'modified' : 'deleted' };
    if (restore) {
      try { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.copyFileSync(path.join(dir(root), 'store', it.sha256), abs); b.restored = true; } catch { b.restored = false; }
    }
    bad.push(b);
  }
  return bad;
}

/** 解冻（只能在用户同意之后由程序调用） */
function unfreeze(root, files) {
  const m = load(root);
  const rels = new Set((files || []).map((f) => relOf(root, f)));
  const before = m.items.length;
  m.items = m.items.filter((x) => !rels.has(x.rel));
  if (m.items.length !== before) save(root, m);
  return before - m.items.length;
}

/** 命令行里的写操作是否碰到冻结文件（按文件名粗查：重定向、sed -i、rm、mv、cp、tee、truncate、Set-Content 等） */
function shellTouches(root, command) {
  const cmd = String(command || '');
  if (!/(>|\bsed\s+-i|\brm\b|\bdel\b|\bmv\b|\bmove\b|\bcp\b|\bcopy\b|\btee\b|\btruncate\b|Set-Content|Out-File|Remove-Item|Move-Item|Copy-Item|\bperl\s+-[a-z]*i|\bpython[\d.]*\s+-c|\bnode\s+-e|\bgit\s+(checkout|restore|rm|mv)\b)/i.test(cmd)) return null;
  for (const it of load(root).items) {
    const base = path.posix.basename(it.rel);
    if (base && cmd.includes(base)) return it;
  }
  return null;
}

module.exports = { load, freeze, freezeAcceptance, isFrozen, verify, unfreeze, shellTouches, relOf };
