'use strict';
/**
 * 本地存储：所有聊天、项目、设置都保存在用户电脑上（%APPDATA%/ZCraft）
 */
const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = app.getPath('userData');
const P = {
  root: ROOT,
  settings: path.join(ROOT, 'settings.json'),
  aiKey: path.join(ROOT, 'ai-key.bin'),   // 你自己的 AI 接口密钥（用系统加密保存，只在本机）
  projects: path.join(ROOT, 'projects.json'),
  chats: path.join(ROOT, 'chats'),
  backups: path.join(ROOT, 'backups'),
  engine: path.join(ROOT, 'engine'),
  cache: path.join(ROOT, 'cache'),
  checkpoints: path.join(ROOT, 'checkpoints'),
  tasks: path.join(ROOT, 'tasks'),
  meter: path.join(ROOT, 'meter'),
  inputs: path.join(ROOT, 'inputs'),
};
for (const d of [P.chats, P.backups, P.engine, P.cache, P.checkpoints, P.tasks]) fs.mkdirSync(d, { recursive: true });

const DEFAULT_SETTINGS = {
  theme: 'system',          // light | dark | system
  fontSize: 15,
  explainLevel: 'concise', // 新对话默认的讲解程度：concise | standard | teaching（1.19.0 起默认简洁；每个对话可在输入框旁单独切换）
  autoWorkaroundOff: false, // 1.19.0 关闭"遇到障碍自主换方法"
  autoRetryOff: false,      // 1.19.0 关闭断流自动重试
  tierOff: false,           // 1.19.0 关闭任务分级
  rulesOff: false,          // 1.18.0 关闭平台规则卡注入（特性开关）
  deliveryCheckOff: false,  // 1.18.0 关闭交付前自检（特性开关）
  workspaceDir: path.join(app.getPath('documents'), 'ZCraft'),
  sendWithEnter: true,
  autoAllowRead: true,
  serial: { baud: 115200, dataBits: 8, stopBits: 1, parity: 'none', lineEnding: '\\r\\n', hexSend: false, hexView: false, timestamp: true, showTx: true, quick: [] },
  lastProjectId: null,
  welcomePersonal: true,     // 1.8.0：不再提供设置项，欢迎语始终按内部规则显示；旧的 false 值被忽略
  language: 'auto',         // 界面语言：auto（跟随系统）| zh-CN | en | de
  // AI 接口：任何 Anthropic Messages 兼容的接口都可以（DeepSeek、Kimi、智谱 GLM、Anthropic 等），密钥单独加密保存
  ai: { baseUrl: 'https://api.deepseek.com/anthropic', model: 'deepseek-flash', nativeImages: true, ctxEdit: true, contextSoft: 0, contextHard: 0 },
  sidebarCollapsed: false,
  onboarded: false,
};

function readJson(file, def) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return def;
  }
}

/** 先写临时文件再改名，避免断电时把 JSON 写坏 */
function writeJson(file, data) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/* ---------------- 设置 ---------------- */
let settingsCache = null;
function getSettings() {
  if (!settingsCache) {
    const s = readJson(P.settings, {});
    // 1.10.0：服务器地址不再保存在设置文件里；旧版本留下的 serverUrl 立即删除
    if ('serverUrl' in s) { delete s.serverUrl; try { writeJson(P.settings, s); } catch { /* ignore */ } }
    // 1.19.0：讲解程度默认改为"简洁"。1.18.0 保存过的"标准"是当时的默认值，不是用户的选择，迁移一次
    if (!s.explain119) { if (s.explainLevel === 'standard') delete s.explainLevel; s.explain119 = true; try { writeJson(P.settings, s); } catch { /* ignore */ } }
    settingsCache = { ...DEFAULT_SETTINGS, ...s, serial: { ...DEFAULT_SETTINGS.serial, ...(s.serial || {}) } };
  }
  return settingsCache;
}
function setSettings(patch) {
  const s = { ...getSettings(), ...patch };
  delete s.serverUrl;
  if (patch.serial) s.serial = { ...getSettings().serial, ...patch.serial };
  settingsCache = s;
  writeJson(P.settings, s);
  return s;
}

/* ---------------- AI 接口密钥（开源版：没有账号和服务器，密钥只保存在本机，用系统加密） ---------------- */
function getAiKey() {
  if (process.env.ZCRAFT_AI_KEY) return process.env.ZCRAFT_AI_KEY;   // 测试 / 命令行启动时可以用环境变量指定
  try {
    const buf = fs.readFileSync(P.aiKey);
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8');
  } catch {
    return '';
  }
}
function setAiKey(key) {
  const k = String(key || '').trim();
  if (!k) { try { fs.unlinkSync(P.aiKey); } catch { /* ignore */ } return; }
  fs.writeFileSync(P.aiKey, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(k) : Buffer.from(k, 'utf8'));
}

/** 本机用户：开源版没有登录，所有功能都以这个本机身份运行 */
const LOCAL_USER = { id: 0, username: 'local', real_name: '', phone: '', student_no: '' };
/** 兼容旧代码的"登录信息"：始终返回本机用户和本机 AI 接口配置 */
function getAuth() {
  return { user: LOCAL_USER, config: require('./localcfg').build() };
}

/* ---------------- 项目 ---------------- */
function listProjects() {
  return readJson(P.projects, []);
}
function saveProjects(list) {
  writeJson(P.projects, list);
}
function getProject(id) {
  return listProjects().find((p) => p.id === id) || null;
}
function upsertProject(p) {
  const list = listProjects();
  const i = list.findIndex((x) => x.id === p.id);
  if (i >= 0) list[i] = { ...list[i], ...p, updatedAt: Date.now() };
  else list.unshift({ ...p, createdAt: Date.now(), updatedAt: Date.now() });
  saveProjects(list);
  return list.find((x) => x.id === p.id);
}
function removeProject(id) {
  saveProjects(listProjects().filter((p) => p.id !== id));
}

/* ---------------- 对话 ---------------- */
function chatFile(id) {
  if (!/^[a-z0-9-]{8,64}$/i.test(id)) throw new Error('bad chat id');
  return path.join(P.chats, id + '.json');
}
// 1.24.0 性能：对话列表只取元数据。以前每次刷新侧栏都要把所有对话文件（含全部消息）读出来解析，
// 对话多、聊得长时每次要几百毫秒，主进程卡住、界面跟着卡。现在按文件大小和修改时间缓存，只重新解析变过的文件。
const listCache = new Map(); // 文件名 → { size, mtimeMs, meta }
function chatMeta(c) {
  return {
    id: c.id, title: c.title, projectId: c.projectId, pinned: !!c.pinned, archived: !!c.archived, mode: c.mode || 'auto',
    createdAt: c.createdAt, updatedAt: c.updatedAt, activeAt: c.activeAt || activeAtOf(c), preview: c.preview || '', workDir: c.workDir || null,
    unread: !!c.unread,
  };
}
function listChats() {
  const out = [];
  const seen = new Set();
  for (const f of fs.readdirSync(P.chats)) {
    if (!f.endsWith('.json')) continue;
    seen.add(f);
    const file = path.join(P.chats, f);
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    const hit = listCache.get(f);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) { out.push({ ...hit.meta }); continue; }
    const c = readJson(file, null);
    if (!c) continue;
    const meta = chatMeta(c);
    listCache.set(f, { size: st.size, mtimeMs: st.mtimeMs, meta });
    out.push({ ...meta });
  }
  for (const k of listCache.keys()) if (!seen.has(k)) listCache.delete(k);
  out.sort((a, b) => (b.pinned - a.pinned) || (b.activeAt - a.activeAt));
  return out;
}
function getChat(id) {
  return readJson(chatFile(id), null);
}
// 1.24.0：活动时间 = 最后一条消息的时间。侧栏按它排序，生成摘要、改名、归档、移动等保存不会让对话跳到最上面
function activeAtOf(chat) {
  const ms = chat.messages || [];
  for (let i = ms.length - 1; i >= 0; i--) if (ms[i] && ms[i].createdAt) return ms[i].createdAt;
  return chat.createdAt || chat.updatedAt || 0;
}
function saveChat(chat) {
  chat.updatedAt = Date.now();
  chat.activeAt = activeAtOf(chat);
  const file = chatFile(chat.id);
  writeJson(file, chat);
  try { const st = fs.statSync(file); listCache.set(path.basename(file), { size: st.size, mtimeMs: st.mtimeMs, meta: chatMeta(chat) }); } catch { /* 下次列表时重新读 */ }
  return chat;
}
function newChat(projectId) {
  const chat = {
    id: crypto.randomUUID(),
    title: '新对话',
    projectId: projectId || null,
    pinned: false,
    sessionId: null,
    messages: [],
    turnsSinceSummary: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  return saveChat(chat);
}
function deleteChat(id) {
  try { fs.unlinkSync(chatFile(id)); } catch { /* ignore */ }
  fs.rmSync(path.join(P.backups, id), { recursive: true, force: true });
}

module.exports = {
  P, getSettings, setSettings, getAuth, getAiKey, setAiKey, LOCAL_USER,
  listProjects, getProject, upsertProject, removeProject,
  listChats, getChat, saveChat, activeAtOf, newChat, deleteChat, readJson, writeJson,
};
