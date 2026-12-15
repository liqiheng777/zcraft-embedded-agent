'use strict';
/**
 * 完整备份、恢复与迁移（1.9.2）
 *
 * 备份内容（ZCraft 的本地数据，位于 %APPDATA%\ZCraft）：设置、项目列表、全部对话、任务记录、排队消息、
 *   检查点（撤销用的文件快照）、文件修改备份、AI 引擎会话、用量计量账本、没发出去的反馈。
 * 不备份：API Key（ai-key.bin 用本机系统密钥加密，换电脑也解不开；恢复后在设置里重新填写）、
 *   编译器 / 烧录工具（tools、deps，可以自动重新下载）、下载缓存、更新文件、浏览器缓存。
 * 可选：同时打包每个项目的工程文件夹（迁移到新电脑时用；不含 build / Objects / Listings / .git 等可重新生成的目录）。
 *
 * 备份文件是 zip（用 ZCraft 自带的 7za 打包，不占用大量内存），根目录有 zcraft-backup.json（格式、版本、每个文件的 SHA256）。
 * 恢复：先解压到临时目录并逐个核对 SHA256 → 记下"待恢复"→ 重启 ZCraft → 启动时（读取任何数据之前）
 *   把现有数据整体移到 restore-before-<时间> 文件夹保留（不删除）→ 放入备份数据 → 工程文件夹放到用户选的位置并改写路径。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const FORMAT = 1;
const DATA_ITEMS = ['settings.json', 'projects.json', 'chats', 'tasks', 'inputs', 'checkpoints', 'backups', 'engine'];   // API Key（ai-key.bin）不备份
const SKIP_DIRS = /^(build|Objects|Listings|DebugConfig|\.git|node_modules|__pycache__|\.vs|RTE)$/i;
const MAX_PROJECT_FILE = 50 * 1024 * 1024;

function sevenZip() { return require('./deps').sevenZip(); }

function run7z(args, cwd) {
  return new Promise((resolve, reject) => {
    const exe = sevenZip();
    if (!exe) return reject(new Error('找不到 7z 打包程序（应随 ZCraft 提供）'));
    execFile(exe, args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60 * 60 * 1000 }, (err, out, er) => (err ? reject(new Error('7z 出错：' + String(er || out || err.message).slice(-400))) : resolve()));
  });
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

function walk(dir, base = dir, out = [], { skipDirs = null, maxFile = 0, skipped = [] } = {}) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) { if (skipDirs && skipDirs.test(e.name)) { skipped.push(path.relative(base, p) + '/'); continue; } walk(p, base, out, { skipDirs, maxFile, skipped }); }
    else if (e.isFile()) {
      const size = fs.statSync(p).size;
      if (maxFile && size > maxFile) { skipped.push(path.relative(base, p) + `（${Math.round(size / 1048576)} MB，太大）`); continue; }
      out.push({ abs: p, rel: path.relative(base, p).split(path.sep).join('/'), size });
    }
  }
  return out;
}

/** 估算：数据大小、各项目文件夹大小（给界面显示） */
function estimate({ root, projects }) {
  const data = DATA_ITEMS.flatMap((it) => { const p = path.join(root, it); return fs.existsSync(p) ? (fs.statSync(p).isDirectory() ? walk(p, root) : [{ abs: p, rel: it, size: fs.statSync(p).size }]) : []; });
  const chats = (() => { try { return fs.readdirSync(path.join(root, 'chats')).filter((f) => f.endsWith('.json')).length; } catch { return 0; } })();
  const projs = (projects || []).map((p) => {
    const ok = p.path && fs.existsSync(p.path);
    const files = ok ? walk(p.path, p.path, [], { skipDirs: SKIP_DIRS, maxFile: MAX_PROJECT_FILE }) : [];
    return { id: p.id, name: p.name, path: p.path, exists: !!ok, files: files.length, size: files.reduce((n, f) => n + f.size, 0) };
  });
  return { dataFiles: data.length, dataSize: data.reduce((n, f) => n + f.size, 0), chats, projects: projs };
}

/**
 * 创建备份。opts：{ root, out（zip 路径）, version, projects（store.listProjects()）, includeProjects, onProgress }
 * 返回 { file, size, sha256, files, projects, skipped }
 */
async function createBackup({ root, out, version, projects = [], includeProjects = false, onProgress = () => {} }) {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-backup-'));
  try {
    const items = [];
    onProgress({ stage: 'copy', text: '正在整理本地数据…' });
    for (const it of DATA_ITEMS) {
      const src = path.join(root, it);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(stage, 'data', it);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.cpSync(src, dst, { recursive: true });
    }
    const projMeta = [];
    const skipped = [];
    if (includeProjects) {
      for (const p of projects) {
        if (!p.path || !fs.existsSync(p.path)) { projMeta.push({ id: p.id, name: p.name, orig_path: p.path, included: false, reason: '文件夹不存在' }); continue; }
        onProgress({ stage: 'copy', text: `正在整理工程：${p.name}` });
        const sk = [];
        const files = walk(p.path, p.path, [], { skipDirs: SKIP_DIRS, maxFile: MAX_PROJECT_FILE, skipped: sk });
        for (const f of files) {
          const dst = path.join(stage, 'projects', p.id, f.rel);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(f.abs, dst);
        }
        projMeta.push({ id: p.id, name: p.name, orig_path: p.path, folder: path.basename(p.path), included: true, files: files.length, skipped: sk.slice(0, 50) });
        skipped.push(...sk.map((x) => p.name + '：' + x));
      }
    }
    onProgress({ stage: 'hash', text: '正在计算校验值…' });
    const list = [];
    for (const f of walk(stage)) list.push({ path: f.rel, size: f.size, sha256: await sha256(f.abs) });
    const manifest = { format: FORMAT, app: 'ZCraft', app_version: version, created_at: new Date().toISOString(), include_projects: !!includeProjects, projects: projMeta, files: list, note: '不含登录状态、编译器 / 烧录工具和缓存' };
    fs.writeFileSync(path.join(stage, 'zcraft-backup.json'), JSON.stringify(manifest, null, 1));
    onProgress({ stage: 'zip', text: '正在打包…' });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    if (fs.existsSync(out)) fs.unlinkSync(out);
    await run7z(['a', '-tzip', '-mx=5', '-bd', '-y', out, '.'], stage);
    const st = fs.statSync(out);
    return { file: out, size: st.size, sha256: await sha256(out), files: list.length, projects: projMeta.filter((x) => x.included).length, skipped };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/** 检查备份：解压到临时目录、核对清单里每个文件的 SHA256。返回 { dir, manifest, summary } */
async function inspectBackup(file, { tmpRoot = os.tmpdir() } = {}) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'zcraft-restore-'));
  try {
    await run7z(['x', '-y', '-bd', '-o' + dir, file], dir);
    const mf = path.join(dir, 'zcraft-backup.json');
    if (!fs.existsSync(mf)) throw new Error('这不是 ZCraft 的备份文件（里面没有 zcraft-backup.json）');
    const manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
    if (manifest.app !== 'ZCraft' || manifest.format !== FORMAT) throw new Error('备份文件格式不认识（格式 ' + manifest.format + '）');
    for (const f of manifest.files || []) {
      if (f.path.includes('..') || path.isAbsolute(f.path)) throw new Error('备份里有不安全的路径：' + f.path);
      const p = path.join(dir, f.path);
      if (!fs.existsSync(p)) throw new Error('备份不完整，缺少：' + f.path);
      if (await sha256(p) !== f.sha256) throw new Error('备份文件损坏（校验不一致）：' + f.path);
    }
    const chats = (manifest.files || []).filter((f) => /^data\/chats\/[^/]+\.json$/.test(f.path)).length;
    let projects = [];
    try { projects = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'projects.json'), 'utf8')); } catch { /* 没有项目 */ }
    return { dir, manifest, summary: { version: manifest.app_version, created_at: manifest.created_at, chats, projects: projects.length, files: (manifest.files || []).length, include_projects: !!manifest.include_projects, project_folders: (manifest.projects || []).filter((x) => x.included).map((x) => ({ id: x.id, name: x.name, orig_path: x.orig_path, folder: x.folder })) } };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

const PENDING = 'restore-pending.json';

/** 记下"待恢复"，重启后执行。projectsTarget：工程文件夹放到哪里（备份里有工程时） */
function schedule(root, { dir, projectsTarget = '' }) {
  fs.writeFileSync(path.join(root, PENDING), JSON.stringify({ dir, projectsTarget, at: Date.now() }));
}

/**
 * 启动时（读取任何数据之前）执行待恢复。返回结果（写入 restore-result.json，界面启动后提示），没有待恢复时返回 null。
 * 现有数据整体移到 restore-before-<时间>（保留，不删除）；任何一步失败都把它移回来。
 */
function applyPending(root) {
  const pf = path.join(root, PENDING);
  if (!fs.existsSync(pf)) return null;
  let job;
  try { job = JSON.parse(fs.readFileSync(pf, 'utf8')); } catch { fs.unlinkSync(pf); return null; }
  fs.unlinkSync(pf);   // 只尝试一次，避免失败后每次启动都重复
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const keep = path.join(root, 'restore-before-' + stamp);
  const moved = [];
  const result = { ok: false, at: Date.now(), kept: keep, projects: [] };
  try {
    const src = path.join(job.dir, 'data');
    if (!fs.existsSync(src)) throw new Error('临时目录里的备份数据不见了：' + src);
    fs.mkdirSync(keep, { recursive: true });
    for (const it of DATA_ITEMS) {
      const cur = path.join(root, it);
      if (fs.existsSync(cur)) { const k = path.join(keep, it); fs.mkdirSync(path.dirname(k), { recursive: true }); fs.renameSync(cur, k); moved.push(it); }
    }
    for (const it of DATA_ITEMS) {
      const s = path.join(src, it);
      if (fs.existsSync(s)) { const d = path.join(root, it); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.cpSync(s, d, { recursive: true }); }
    }
    // 工程文件夹：放到用户选的位置，并改写项目路径和对话的工作目录
    const projSrc = path.join(job.dir, 'projects');
    let manifest = {};
    try { manifest = JSON.parse(fs.readFileSync(path.join(job.dir, 'zcraft-backup.json'), 'utf8')); } catch { /* ignore */ }
    const remap = {};
    if (fs.existsSync(projSrc) && job.projectsTarget) {
      fs.mkdirSync(job.projectsTarget, { recursive: true });
      for (const pm of (manifest.projects || []).filter((x) => x.included)) {
        let dest = path.join(job.projectsTarget, pm.folder || pm.name || pm.id);
        for (let n = 2; fs.existsSync(dest); n++) dest = path.join(job.projectsTarget, (pm.folder || pm.id) + '-' + n);
        fs.cpSync(path.join(projSrc, pm.id), dest, { recursive: true });
        remap[pm.orig_path] = dest;
        result.projects.push({ name: pm.name, from: pm.orig_path, to: dest });
      }
      const pj = path.join(root, 'projects.json');
      try {
        const list = JSON.parse(fs.readFileSync(pj, 'utf8'));
        for (const p of list) if (remap[p.path]) p.path = remap[p.path];
        fs.writeFileSync(pj, JSON.stringify(list, null, 1));
      } catch { /* ignore */ }
      const cd = path.join(root, 'chats');
      for (const f of fs.existsSync(cd) ? fs.readdirSync(cd).filter((x) => x.endsWith('.json')) : []) {
        try {
          const c = JSON.parse(fs.readFileSync(path.join(cd, f), 'utf8'));
          let changed = false;
          for (const [from, to] of Object.entries(remap)) {
            if (c.workDir && (c.workDir === from || c.workDir.startsWith(from + path.sep))) { c.workDir = to + c.workDir.slice(from.length); changed = true; }
          }
          if (changed) fs.writeFileSync(path.join(cd, f), JSON.stringify(c));
        } catch { /* ignore */ }
      }
    }
    result.ok = true;
    result.version = manifest.app_version || '';
    result.created_at = manifest.created_at || '';
  } catch (e) {
    result.error = e.message;
    // 失败：把原来的数据放回去
    for (const it of moved) { try { fs.rmSync(path.join(root, it), { recursive: true, force: true }); fs.renameSync(path.join(keep, it), path.join(root, it)); } catch { /* ignore */ } }
  }
  try { fs.rmSync(job.dir, { recursive: true, force: true }); } catch { /* ignore */ }
  fs.writeFileSync(path.join(root, 'restore-result.json'), JSON.stringify(result));
  return result;
}

module.exports = { createBackup, inspectBackup, schedule, applyPending, estimate, DATA_ITEMS, FORMAT };
