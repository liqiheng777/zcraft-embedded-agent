'use strict';
/**
 * 项目文件夹识别与项目保存；项目事实统一由 context.js（ProjectContextService）管理
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const kb = require('./kb');


/** 在目录中查找 Keil 工程文件 */
function findKeilProjects(dir, depth = 3) {
  const out = [];
  const walk = (d, lv) => {
    if (lv > depth) return;
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, lv + 1);
      else if (/\.(uvprojx|uvproj)$/i.test(e.name)) out.push(p);
    }
  };
  walk(dir, 0);
  return out;
}

/** 从 Keil 工程文件里读出芯片型号 */
function keilDevice(uvprojx) {
  try {
    const xml = fs.readFileSync(uvprojx, 'utf8');
    const m = xml.match(/<Device>([^<]+)<\/Device>/);
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

/** 扫描已有工程文件夹，推测主控和开发环境（芯片识别的一部分） */
function detectFolder(dir) {
  const info = { keil: [], device: '', ide: '', hints: [] };
  info.keil = findKeilProjects(dir);
  if (info.keil.length) {
    info.ide = 'Keil';
    info.device = keilDevice(info.keil[0]);
  }
  const exists = (f) => fs.existsSync(path.join(dir, f));
  if (exists('platformio.ini')) {
    info.ide = info.ide || 'PlatformIO';
    try {
      const ini = fs.readFileSync(path.join(dir, 'platformio.ini'), 'utf8');
      const m = ini.match(/^\s*board\s*=\s*(\S+)/m);
      if (m && !info.device) info.device = m[1];
    } catch { /* ignore */ }
  }
  try {
    const ioc = fs.readdirSync(dir).find((f) => f.endsWith('.ioc'));
    if (ioc) {
      const txt = fs.readFileSync(path.join(dir, ioc), 'utf8');
      const m = txt.match(/^Mcu\.(?:UserName|CPN)=(\S+)/m);
      if (m && !info.device) info.device = m[1];
      info.hints.push('检测到 CubeMX 工程 ' + ioc);
    }
  } catch { /* ignore */ }
  try {
    if (fs.readdirSync(dir).some((f) => f.endsWith('.ino'))) info.ide = info.ide || 'Arduino';
  } catch { /* ignore */ }
  const chip = kb.findChip(info.device);
  info.chipId = chip ? chip.id : '';
  return info;
}

function zcraftDir(projectPath) {
  const d = path.join(projectPath, '.zcraft');
  fs.mkdirSync(d, { recursive: true });
  return d;
}


/** 生成并写入 CLAUDE.md 中由 ZCraft 管理的部分（保留用户自己写的内容） */
/* ===================== 统一项目上下文接入 ===================== */
const { ProjectContextService } = require('./context');
const ctxSvc = new ProjectContextService();

/** 芯片资料拷一份到项目（视图，AI 读取更快，用户也能查看） */
function writeChipDoc(projectPath, chipId) {
  if (!chipId) return;
  const doc = kb.chipDoc(chipId);
  if (doc) fs.writeFileSync(path.join(zcraftDir(projectPath), 'chip.md'), doc.markdown, 'utf8');
}

/** 旧版本保存在 projects.json / .zcraft/project.json 里的项目字段，用于首次迁移 */
function legacyFields(project) {
  let old = {};
  try { old = JSON.parse(fs.readFileSync(path.join(project.path, '.zcraft', 'project.json'), 'utf8')); } catch { /* none */ }
  const pick = (k) => (project[k] !== undefined ? project[k] : old[k]);
  return { mcu: pick('mcu'), chipId: pick('chipId'), board: pick('board'), ide: pick('ide'), goal: pick('goal'), wiring: pick('wiring'), wiringNotes: pick('wiringNotes'), keilProject: pick('keilProject') };
}

/** 刷新项目列表索引（只是缓存，事实以 context.json 为准） */
function refreshIndex(id, ctx) {
  const hp = ctx.hardware_profile;
  const ep = ctx.engineering_profile;
  const goal = ctx.requirements.find((r) => r.kind === 'goal' && r.status !== 'archived');
  return store.upsertProject({
    id, name: ctx.project.name, path: ctx.project.path, mcu: hp.mcu, chipId: hp.chip_id, board: hp.board,
    ide: ep.ide, keilProject: ep.keil_project, goal: goal ? goal.content : '', wiring: hp.wiring,
    wiringNotes: hp.wiring_notes, contextRev: ctx.context_revision.rev,
  });
}

/** 打开项目上下文（没有则从旧数据迁移创建） */
async function openContext(project) {
  if (!project || !project.path) throw new Error('项目不存在');
  if (!fs.existsSync(project.path)) throw new Error('项目文件夹不存在：' + project.path);
  return ctxSvc.ensure({ id: project.id, name: project.name, path: project.path }, legacyFields(project));
}

/** 向导保存：硬件档案 / 基本信息写入上下文；"项目目标"作为一条正式需求（修改时生成新版本） */
async function saveProject(p) {
  const project = { ...p };
  if (!project.id) project.id = crypto.randomUUID();
  if (!project.path) throw new Error('请选择项目文件夹');
  fs.mkdirSync(project.path, { recursive: true });
  if (!project.chipId && project.mcu) {
    const c = kb.findChip(project.mcu);
    if (c) project.chipId = c.id;
  }
  if (!project.keilProject) {
    const k = findKeilProjects(project.path);
    if (k.length) project.keilProject = k[0];
  }
  const existed = ctxSvc.exists(project.path);
  await ctxSvc.ensure({ id: project.id, name: project.name, path: project.path }, existed ? {} : legacyFields(project));
  writeChipDoc(project.path, project.chipId);
  await ctxSvc.updateProfile(project.path, {
    name: project.name, mcu: project.mcu || '', chip_id: project.chipId || '', board: project.board || '',
    wiring: project.wiring || [], wiring_notes: project.wiringNotes || '', ide: project.ide || '', keil_project: project.keilProject || '',
  }, { source: 'user', baseRev: existed && project.contextRev ? project.contextRev : null });
  let ctx = ctxSvc.load(project.path);
  const goalReq = ctx.requirements.find((r) => r.kind === 'goal' && r.status !== 'archived');
  const goal = String(project.goal || '').trim();
  if (goal && !goalReq) {
    await ctxSvc.addRequirement(project.path, { title: '项目目标', content: goal, kind: 'goal', status: 'confirmed', priority: 'high' });
  } else if (goalReq && goal && goalReq.content !== goal) {
    await ctxSvc.editRequirement(project.path, goalReq.id, { content: goal }, goalReq.version);
  }
  ctx = ctxSvc.load(project.path);
  refreshIndex(project.id, ctx);
  // 项目设置（不属于项目上下文，只存在项目列表里）：编译方式、Arduino 板子、调试器、兼容国产 F103。
  // 1.13.0 修复：以前这些设置在保存时没有写入，界面上改了也不生效
  const settings = {};
  for (const k of ['buildBackend', 'arduinoFqbn', 'debugProbe']) if (project[k] !== undefined) settings[k] = String(project[k] || '');
  if (project.flashCompat !== undefined) settings.flashCompat = !!project.flashCompat;
  return store.upsertProject({ id: project.id, ...settings });
}

/** 默认工作区（未选择项目时的对话目录；不会带入任何项目的私有上下文） */
function defaultWorkspace() {
  const d = path.join(store.getSettings().workspaceDir, '默认工作区');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

module.exports = { saveProject, detectFolder, findKeilProjects, keilDevice, defaultWorkspace, openContext, refreshIndex, ctxSvc, writeChipDoc };
