/* ================================================================
   ZCraft 界面公共工具：元素构建、图标、Markdown、提示、弹窗、菜单
   ================================================================ */
'use strict';

const Z = window.Z = {};

/* ---------------- 图标（线框风格） ---------------- */
const ICONS = {
  activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
  gauge: '<path d="M12 14l4-4"/><path d="M3.3 19a10 10 0 1 1 17.4 0"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  serial: '<path d="M4 17l6-6-6-6"/><path d="M12 19h8"/>',
  box: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  package: '<path d="M16.5 9.4 7.5 4.2"/><path d="M21 16V8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7z"/><path d="M3.3 7 12 12l8.7-5"/><path d="M12 22V12"/>',
  calc: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 6h8"/><path d="M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 19h.01M12 19h4"/>',
  cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v4M15 1v4M9 19v4M15 19v4M1 9h4M1 15h4M19 9h4M19 15h4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  checkc: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  xc: '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  folder: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2z"/>',
  folderopen: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
  hammer: '<path d="m15 12-8.4 8.4a2.1 2.1 0 0 1-3-3L12 9"/><path d="M17.6 15 22 10.6M20.9 11.7l-1.3-1.3a2 2 0 0 1-.6-1.4V7.9l-2.3-2.2a6 6 0 0 0-4.2-1.8H9l.9.8a6.2 6.2 0 0 1 2 4.5V10l2 2h1.2a2 2 0 0 1 1.4.6l1.2 1.1"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  pin: '<path d="M12 17v5M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9A2 2 0 0 1 15 10.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  edit: '<path d="M12 20h9"/><path d="M16.4 3.6a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
  external: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  panel: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
  loader: '<path d="M21 12a9 9 0 1 1-6.2-8.6"/>',
  wave: '<path d="M2 12h3l3-8 4 16 3-8h7"/>',
  bulb: '<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0 0 12 2z"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>',
  usb: '<circle cx="10" cy="7" r="1"/><circle cx="4" cy="20" r="1"/><path d="M4.7 19.3 19 5M21 3l-3 1 2 2zM9.3 7.7 6 11v3M14 12l3 3v3"/><rect x="15" y="17" width="4" height="4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  play: '<path d="m6 3 14 9-14 9z"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5M12 3v12"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8M7 3v5h8"/>',
  eraser: '<path d="m7 21-4.3-4.3a1 1 0 0 1 0-1.4l9.6-9.6a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L13 21"/><path d="M22 21H7M5 11l9 9"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
  sparkles: '<path d="M12 3 9.9 8.9 4 11l5.9 2.1L12 19l2.1-5.9L20 11l-5.9-2.1z"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
};
Z.icon = (name, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;

/* ---------------- DOM 小工具 ---------------- */
Z.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
Z.$ = (sel, root = document) => root.querySelector(sel);
Z.$$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
Z.html = (str) => {
  const t = document.createElement('template');
  t.innerHTML = str.trim();
  return t.content.firstElementChild;
};
Z.debounce = (fn, ms) => {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
};
Z.fmtTime = (ts) => {
  const d = new Date(ts);
  const now = new Date();
  const hm = d.toTimeString().slice(0, 5);
  if (d.toDateString() === now.toDateString()) return hm;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
};
/** 1.21.0：对话列表里的相对时间（刚刚 / 5 分钟前 / 3 小时前 / 2 天前 / 11月28日） */
Z.relTime = (ts) => {
  if (!ts) return '';
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return '刚刚';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  if (s < 7 * 86400) return Math.floor(s / 86400) + ' 天前';
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};
Z.fmtNum = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n));
Z.fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? (n / 1024).toFixed(0) + ' KB' : n + ' B');

/* ---------------- 后端调用（出错时自动提示） ---------------- */
Z.call = async (ch, ...args) => {
  const r = await window.zc.call(ch, ...args);
  if (r && r.__zcError === true) throw Object.assign(new Error(r.message), { code: r.code, detail: r.detail });
  return r;
};
Z.try = async (ch, ...args) => {
  try {
    return await Z.call(ch, ...args);
  } catch (e) {
    if (e.code === 'conflict' && e.detail && e.detail.fields) Z.showConflict(e);
    else Z.toast(e.message, 'bad');
    throw e;
  }
};

/** 项目记忆冲突：并排显示打开时的值、现在的值，以及是谁改的 */
Z.FIELD_NAMES = { 'hardware_profile.wiring': '接线表', 'hardware_profile.mcu': '主控芯片', 'hardware_profile.board': '开发板', 'hardware_profile.wiring_notes': '接线补充说明', 'hardware_profile.chip_id': '芯片资料', 'hardware_profile.debugger': '调试器', 'hardware_profile.power': '供电', 'engineering_profile.ide': '开发环境', 'engineering_profile.keil_project': 'Keil 工程' };
Z.showConflict = (e, proposed) => {
  const d = e.detail;
  const fmt = (v) => {
    if (v === undefined) return '<span class="muted">（无法读取旧版本）</span>';
    if (Array.isArray(v)) return v.length ? v.slice(0, 12).map((w) => Z.esc(w.mcu_pin != null ? `${w.mcu_pin} → ${w.device}${w.device_pin ? ' ' + w.device_pin : ''}` : JSON.stringify(w))).join('<br>') + (v.length > 12 ? `<br>…共 ${v.length} 条` : '') : '<span class="muted">（空）</span>';
    if (v && typeof v === 'object') return Z.esc(v.title || v.content || JSON.stringify(v).slice(0, 300));
    return v === '' || v == null ? '<span class="muted">（空）</span>' : Z.esc(String(v));
  };
  const rows = d.fields.map((f) => `<tr><td><b>${Z.esc(Z.FIELD_NAMES[f.field] || f.field)}</b></td><td>${fmt(f.base)}</td><td>${fmt(f.current)}</td><td class="small muted">${f.by.map((b) => `r${b.rev} · ${Z.esc(b.reason || b.source)}`).join('<br>')}</td></tr>`).join('');
  const m = Z.modal({ title: '项目记忆有冲突，没有保存', cls: 'wide', body: `<div>
    <p style="margin-top:0">${Z.esc(e.message)}</p>
    <table class="md conflict-table"><thead><tr><th>内容</th><th>你打开时（r${d.base_rev}）</th><th>现在（r${d.current_rev}）</th><th>谁改的</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="small muted">你的修改还在编辑窗口里，没有丢失。可以关闭本提示，对照"现在"的内容调整后再保存；没有冲突的其它字段会自动合并。</p></div>`, foot: '<button class="btn primary" data-ok>知道了</button>' });
  Z.$('[data-ok]', m.foot).onclick = () => m.close();
};

/* ---------------- 提示 ---------------- */
/**
 * 1.24.0 丝滑：重画一块内容（先清空再填）时，滚动位置会被浏览器拉回顶部，看起来就是"闪一下、跳回去"。
 * 重画前先把这块内容的高度临时撑住，内容填好后再放开，外面的滚动条就不会跳。
 */
Z.holdHeight = (el, ms = 1200) => {
  if (!el || !el.isConnected) return () => {};
  const h = el.offsetHeight;
  if (!h) return () => {};
  el.style.minHeight = h + 'px';
  let done = false;
  const release = () => { if (done) return; done = true; if (el.style) el.style.minHeight = ''; };
  setTimeout(release, ms);
  return release;
};
/** 1.24.0：对话的活动时间（最后一条消息的时间）；旧数据没有时用更新时间 */
Z.chatTime = (c) => (c && (c.activeAt || c.updatedAt)) || 0;
Z.toast = (msg, type = 'ok', ms = 2600) => {
  const t = Z.html(`<div class="toast ${type}">${Z.icon(type === 'bad' ? 'xc' : type === 'warn' ? 'alert' : 'checkc')}<span>${Z.esc(msg)}</span></div>`);
  // 1.9.2：错误提示上可以直接反馈（自动带上错误内容和诊断信息）
  if (type === 'bad' && Z.Feedback && Z.App && Z.App.user) {
    const b = Z.html('<button class="btn ghost sm" style="margin-left:6px">反馈</button>');
    b.onclick = () => { t.remove(); Z.Feedback.fromError(msg, { source: '错误提示' }); };
    t.appendChild(b);
    ms = Math.max(ms, 6000);
  }
  Z.$('#toasts').appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 300); }, ms);
};
Z.copy = async (text, tip = '已复制') => {
  await navigator.clipboard.writeText(text);
  Z.toast(tip);
};

/* ---------------- 弹窗 ---------------- */
Z.modal = ({ title, body, foot, cls = '', onClose, closable = true }) => {
  const mask = Z.html(`<div class="modal-mask"><div class="modal ${cls}">
    <div class="modal-head"><h2>${title || ''}</h2><span class="grow"></span>${closable ? `<button class="btn ghost icon sm" data-x>${Z.icon('x')}</button>` : ''}</div>
    <div class="modal-body"></div><div class="modal-foot"></div></div></div>`);
  const b = Z.$('.modal-body', mask);
  const f = Z.$('.modal-foot', mask);
  if (typeof body === 'string') b.innerHTML = body; else if (body) b.appendChild(body);
  if (foot === null) f.remove();
  else if (typeof foot === 'string') f.innerHTML = foot;
  else if (foot) f.appendChild(foot);
  const close = () => { mask.remove(); document.removeEventListener('keydown', onKey); if (onClose) onClose(); };
  const onKey = (e) => { if (e.key === 'Escape' && closable) close(); };
  document.addEventListener('keydown', onKey);
  if (closable) {
    const x = Z.$('[data-x]', mask);
    if (x) x.onclick = close;
    mask.addEventListener('mousedown', (e) => { if (e.target === mask) close(); });
  }
  document.body.appendChild(mask);
  return { el: mask, body: b, foot: f, close };
};

Z.confirm = (title, text, { ok = '确定', danger = false } = {}) => new Promise((resolve) => {
  const m = Z.modal({
    title, cls: 'narrow',
    body: `<div style="font-size:14px;color:var(--text-2)">${text}</div>`,
    foot: `<button class="btn" data-c>取消</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${ok}</button>`,
    onClose: () => resolve(false),
  });
  Z.$('[data-c]', m.el).onclick = () => m.close();
  Z.$('[data-ok]', m.el).onclick = () => { resolve(true); m.el.remove(); };
});

Z.prompt = (title, value = '', placeholder = '') => new Promise((resolve) => {
  const m = Z.modal({
    title, cls: 'narrow',
    body: `<input class="input" value="${Z.esc(value)}" placeholder="${Z.esc(placeholder)}">`,
    foot: '<button class="btn" data-c>取消</button><button class="btn primary" data-ok>确定</button>',
    onClose: () => resolve(null),
  });
  const inp = Z.$('input', m.el);
  setTimeout(() => { inp.focus(); inp.select(); }, 30);
  const ok = () => { resolve(inp.value.trim()); m.el.remove(); };
  inp.onkeydown = (e) => { if (e.key === 'Enter') ok(); };
  Z.$('[data-c]', m.el).onclick = () => m.close();
  Z.$('[data-ok]', m.el).onclick = ok;
});

/* ---------------- 右键 / 更多菜单 ---------------- */
Z.menu = (anchor, items) => {
  Z.$$('.menu').forEach((m) => m.remove());
  const m = Z.html('<div class="menu"></div>');
  for (const it of items) {
    if (it === '-') { m.appendChild(document.createElement('hr')); continue; }
    const b = Z.html(`<button class="${it.danger ? 'danger' : ''}">${Z.icon(it.icon || 'right')}<span>${Z.esc(it.label)}</span></button>`);
    b.onclick = () => { m.remove(); it.run(); };
    m.appendChild(b);
  }
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, bottom: anchor.y, right: anchor.x };
  const w = m.offsetWidth;
  const h = m.offsetHeight;
  let x = Math.min(r.left, window.innerWidth - w - 8);
  let y = r.bottom + 4;
  if (y + h > window.innerHeight - 8) y = (r.top || y) - h - 4;
  m.style.left = Math.max(8, x) + 'px';
  m.style.top = Math.max(8, y) + 'px';
  setTimeout(() => document.addEventListener('mousedown', function off(e) {
    if (!m.contains(e.target)) { m.remove(); document.removeEventListener('mousedown', off); }
  }), 0);
};

/* ---------------- Markdown 渲染 ---------------- */
const renderer = new marked.Renderer();
renderer.code = function (token) {
  const code = typeof token === 'object' ? token.text : token;
  const lang = (typeof token === 'object' ? token.lang : arguments[1]) || '';
  let html;
  try {
    html = lang && hljs.getLanguage(lang) ? hljs.highlight(code, { language: lang }).value : hljs.highlightAuto(code, ['c', 'cpp', 'json', 'bash', 'powershell', 'ini', 'python', 'x86asm', 'armasm', 'makefile', 'xml']).value;
  } catch {
    html = Z.esc(code);
  }
  return `<pre><div class="code-head"><span>${Z.esc(lang || 'code')}</span><button data-copy>${Z.icon('copy')}复制</button></div><code class="hljs">${html}</code></pre>`;
};
marked.setOptions({ renderer, gfm: true, breaks: true });
/**
 * Markdown + 公式：先把代码块 / 行内代码保护起来，再把 $$…$$、\[…\]、$…$、\(…\) 用 KaTeX 渲染成占位符，最后交给 marked。
 * 行内 $…$ 要求紧贴内容（"$ 5"、"5$" 这类金额写法不会被当成公式）。
 */
Z.renderMath = (text) => {
  const keep = [];
  const hold = (html) => `ZCMATH${keep.push(html) - 1}ZCEND`;
  const code = [];
  let t = String(text || '').replace(/```[\s\S]*?(```|$)|`[^`\n]*`/g, (m) => `\u0000C${code.push(m) - 1}\u0000`);
  const tex = (src, display) => {
    if (typeof katex === 'undefined') return null;
    try { return katex.renderToString(src, { displayMode: display, throwOnError: false, output: 'html', strict: 'ignore' }); } catch { return null; }
  };
  const sub = (re, display) => {
    t = t.replace(re, (m, src) => {
      const h = tex(src.trim(), display);
      return h ? (display ? '\n\n' + hold(`<div class="math-block">${h}</div>`) + '\n\n' : hold(h)) : m;
    });
  };
  sub(/\$\$([\s\S]+?)\$\$/g, true);
  sub(/\\\[([\s\S]+?)\\\]/g, true);
  sub(/\\\(([\s\S]+?)\\\)/g, false);
  sub(/(?<![\\$\w])\$(?![\s$])((?:[^$\n\\]|\\.)+?)(?<!\s)\$(?![\w$])/g, false);
  t = t.replace(/\u0000C(\d+)\u0000/g, (m, i) => code[+i]);
  return { text: t, restore: (html) => html.replace(/<p>ZCMATH(\d+)ZCEND<\/p>/g, (m, i) => keep[+i]).replace(/ZCMATH(\d+)ZCEND/g, (m, i) => keep[+i]) };
};
Z.md = (text) => {
  const m = Z.renderMath(text);
  return DOMPurify.sanitize(m.restore(marked.parse(m.text)), { ADD_ATTR: ['data-copy', 'target', 'aria-hidden'] });
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]');
  if (b) {
    const code = b.closest('pre').querySelector('code');
    Z.copy(code.innerText);
    return;
  }
  const a = e.target.closest('a[href]');
  if (a && /^https?:/.test(a.getAttribute('href'))) {
    e.preventDefault();
    Z.call('shell:open', a.getAttribute('href'));
  }
});

/* ---------------- 差异显示 ---------------- */
Z.diffHtml = (before, after, ctx = 3) => {
  const parts = Diff.diffLines(before || '', after || '');
  const lines = [];
  for (const p of parts) {
    const ls = p.value.replace(/\n$/, '').split('\n');
    for (const l of ls) lines.push({ t: p.added ? 'add' : p.removed ? 'del' : 'ctx', l });
  }
  // 只保留变化附近的上下文
  const keep = new Array(lines.length).fill(false);
  lines.forEach((x, i) => { if (x.t !== 'ctx') for (let k = Math.max(0, i - ctx); k <= Math.min(lines.length - 1, i + ctx); k++) keep[k] = true; });
  let out = '';
  let skipped = 0;
  lines.forEach((x, i) => {
    if (!keep[i]) { skipped++; return; }
    if (skipped) { out += `<div class="gap">··· ${skipped} 行未改动 ···</div>`; skipped = 0; }
    out += `<div class="${x.t}">${x.t === 'add' ? '+ ' : x.t === 'del' ? '- ' : '  '}${Z.esc(x.l)}</div>`;
  });
  if (skipped) out += `<div class="gap">··· ${skipped} 行未改动 ···</div>`;
  return `<div class="diff">${out || '<div class="ctx">（没有差异）</div>'}</div>`;
};

/* ---------------- 图片处理：压缩后再上传 ---------------- */
Z.loadImage = (file, maxSide = 1600) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    const dataUrl = c.toDataURL('image/jpeg', 0.88);
    const t = document.createElement('canvas');
    const ts = Math.min(1, 240 / Math.max(img.width, img.height));
    t.width = Math.round(img.width * ts);
    t.height = Math.round(img.height * ts);
    t.getContext('2d').drawImage(img, 0, 0, t.width, t.height);
    URL.revokeObjectURL(url);
    resolve({ dataUrl, thumb: t.toDataURL('image/jpeg', 0.8) });
  };
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('无法读取图片')); };
  img.src = url;
});

// 1.12.0：文件拖到没有处理拖放的地方时，不让窗口打开 / 跳转到这个文件
document.addEventListener('dragover', (e) => { if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')) e.preventDefault(); });
document.addEventListener('drop', (e) => { if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')) e.preventDefault(); });

/* 1.24.1 卡顿记录：界面进程超过 0.3 秒的长任务报给主进程记到本机（只有时长、页面、刚才点了什么，不含内容） */
(() => {
  let lastAction = '';
  let lastSent = 0;
  document.addEventListener('click', (e) => {
    const el = e.target && e.target.closest && e.target.closest('button, a, .chat-item, .proj-row, [role=button]');
    if (el) lastAction = (el.getAttribute('aria-label') || el.title || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30);
  }, true);
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.duration < 300 || Date.now() - lastSent < 1500) continue;
        lastSent = Date.now();
        const c = Z.Chat || {};
        Z.call('perf:longtask', { ms: Math.round(e.duration), page: (Z.App && Z.App.page) || '', side: c.showHw ? c.sideTab : '', msgs: c.chat && c.chat.messages ? c.chat.messages.length : undefined, action: lastAction }).catch(() => {});
      }
    }).observe({ entryTypes: ['longtask'] });
  } catch { /* 不支持就不记 */ }
})();
