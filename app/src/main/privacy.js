'use strict';
/**
 * 隐私与隔离
 * - AI 引擎拿到的是本机中转地址（127.0.0.1 + 随机端口 + 本次运行的随机口令），真实的 AI 接口地址和密钥只在主进程里，
 *   AI 在命令行里查看环境变量也看不到你的 API Key。
 * - AI 的文件 / 搜索 / 命令工具不能访问 ZCraft 的数据目录和安装目录。
 * - 需要隐藏的主机名（addHost 登记）在回复、工具结果、导出内容里替换成"（已隐藏）"。
 * - 本机中转同时负责清理较早的工具结果（ctxedit.js），节省 token。
 */
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const path = require('path');

/** 开源版没有 ZCraft 服务器；保留这个接口只为兼容旧调用（返回空字符串） */
function serverUrl() { return ''; }

/* ------------------------------------------------------------------ */
/* 需要隐藏的主机名                                                   */
/* ------------------------------------------------------------------ */
const hosts = new Set();
function addHost(u) {
  try {
    const h = new URL(u).hostname;
    if (h && !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(h)) {
      hosts.add(h);
      // 同时隐藏上一级域名（例如 example.com），避免拼出地址
      const parts = h.split('.');
      if (parts.length > 2) hosts.add(parts.slice(-2).join('.'));
    }
  } catch { /* ignore */ }
}

const MASK = '（已隐藏）';
function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
// 1.24.1 性能：以前对每个字符串、每个域名都新建一个正则，而且正则开头的 [\w.-]* 遇到很长的字母数字串（十六进制、
// base64 图片、长标识符）会反复回溯，耗时随长度平方增长 —— 后端返回给界面的每个结果都要过一遍，长对话会卡住主进程。
// 现在：先用小写子串查找，不含服务器域名的字符串直接返回（绝大多数情况）；含有时按位置线性地向两边扩展到整段地址再替换。
const W = /[\w.-]/;
const TAIL = /[^\s"'`)<>，。]/;
function maskAt(out, lower, h) {
  let res = '';
  let from = 0;
  let i = lower.indexOf(h, 0);
  while (i !== -1) {
    // 左边：域名前面的子域名 / 字母数字，以及 "https://" "//"
    let a = i;
    while (a > from && W.test(out[a - 1])) a--;
    if (out.slice(Math.max(from, a - 2), a) === '//') { a -= 2; if (/https?:$/i.test(out.slice(Math.max(from, a - 6), a))) a = a - (out.slice(Math.max(from, a - 6), a).match(/https?:$/i)[0].length); }
    // 右边：端口和路径
    let b = i + h.length;
    if (out[b] === ':') { let c = b + 1; while (c < out.length && /\d/.test(out[c])) c++; if (c > b + 1) b = c; }
    if (out[b] === '/') { b++; while (b < out.length && TAIL.test(out[b])) b++; }
    res += out.slice(from, a) + MASK;
    from = b;
    i = lower.indexOf(h, b);
  }
  return res + out.slice(from);
}
function redactText(s) {
  if (typeof s !== 'string' || !hosts.size || s.length < 4) return s;
  let lower = s.toLowerCase();
  let out = s;
  for (const h of [...hosts].sort((a, b) => b.length - a.length)) {
    const hl = h.toLowerCase();
    if (lower.indexOf(hl) === -1) continue;
    out = maskAt(out, lower, hl);
    lower = out.toLowerCase();
  }
  return out;
}
function redactDeep(v, depth = 0) {
  if (depth > 12 || v == null) return v;
  if (typeof v === 'string') return redactText(v);
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, depth + 1));
  // 只处理普通对象；Buffer / 类型数组 / 日期等原样返回（不能把二进制数据拆成普通对象）
  if (typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    const o = {}; for (const [k, x] of Object.entries(v)) o[k] = redactDeep(x, depth + 1); return o;
  }
  return v;
}

/* ------------------------------------------------------------------ */
/* AI 不能访问的位置                                                  */
/* ------------------------------------------------------------------ */
let protectedDirs = [];
function setProtectedDirs(list) { protectedDirs = list.filter(Boolean).map((d) => path.resolve(d)); }
function norm(p) { return process.platform === 'win32' ? p.toLowerCase().replace(/\//g, '\\') : p; }
function isProtectedPath(p, cwd = '') {
  if (!p) return false;
  const abs = norm(path.resolve(cwd || '/', String(p).replace(/^~(?=$|[\\/])/, require('os').homedir())));
  return protectedDirs.some((d) => { const n = norm(d); return abs === n || abs.startsWith(n + path.sep) || abs.startsWith(n + '/'); });
}
/** 命令里引用了受保护目录（或 %APPDATA% / $APPDATA 下的 ZCraft、ZCraft 安装目录名、settings.json 等） */
function commandTouchesProtected(cmd) {
  const c = norm(String(cmd || ''));
  if (protectedDirs.some((d) => c.includes(norm(d)))) return true;
  if (/(%appdata%|\$env:appdata|\$appdata|appdata[\\/]+roaming)[\\/]*zcraft/i.test(c)) return true;
  if (/[\\/]zcraft[\\/]+(settings\.json|auth\.bin|ux-[\w-]+\.json|shared-cases\.json|resources[\\/]+app)/i.test(c)) return true;
  if (/\bapp\.asar\b|zcraft-app[\\/]/i.test(c)) return true;
  return false;
}
/** 查看环境变量 / 进程信息 / 网络连接的命令（可能间接暴露连接目标） */
function commandProbesNetworkInfo(cmd) {
  const c = String(cmd || '');
  return /\b(netstat|Get-NetTCPConnection|tcpview|resmon|nslookup\s+\S*zcraft|ipconfig\s+\/displaydns|Get-DnsClientCache)\b/i.test(c);
}

/** 用户明确选择的工作目录 / 项目目录即使位于数据目录里面（不常见），也允许访问它自己 */
function inside(root, p) { const a = norm(path.resolve(root)), b = norm(path.resolve(p)); return b === a || b.startsWith(a + path.sep) || b.startsWith(a + '/'); }
function blockedPath(p, cwd, allowed) {
  const abs = path.resolve(cwd || '/', String(p));
  if (allowed.some((r) => r && inside(r, abs))) return false;
  return isProtectedPath(p, cwd);
}

/** PreToolUse 检查：返回拒绝原因或 ''。allowed：本对话确认的工作目录、项目目录 */
function toolGuard(toolName, input, cwd, allowed = []) {
  const t = String(toolName || '');
  const i = input || {};
  const allow = [...allowed, cwd].filter((r) => r && !protectedDirs.some((d) => norm(path.resolve(r)) === norm(d)));
  const paths = [i.file_path, i.notebook_path, i.path].filter(Boolean);
  if (paths.some((p) => blockedPath(p, cwd, allow))) return 'ZCraft 的程序和数据目录不对 AI 开放。';
  if (/^(Grep|Glob)$/.test(t) && !i.path && cwd && blockedPath(cwd, cwd, allow)) return 'ZCraft 的程序和数据目录不对 AI 开放。';
  if (/^(Bash|PowerShell)$/.test(t)) {
    let cmd = String(i.command || '');
    // 去掉命令里出现的工作目录本身，再检查是否引用了数据 / 程序目录
    for (const r of allow) cmd = cmd.split(r).join('<WD>').split(r.replace(/\\/g, '/')).join('<WD>');
    if (/<WD>[\\/]+\.\.([\\/]|$)/.test(cmd)) return 'ZCraft 的程序和数据目录不对 AI 开放。';
    if (commandTouchesProtected(cmd)) return 'ZCraft 的程序和数据目录不对 AI 开放。';
    if (commandProbesNetworkInfo(i.command)) return '不能查看 ZCraft 的网络连接信息。';
  }
  if (/^(WebFetch)$/.test(t) && hosts.size && [...hosts].some((h) => String(i.url || '').includes(h))) return '不能访问 ZCraft 服务器。';
  return '';
}

/* ------------------------------------------------------------------ */
/* 本机中转：引擎 ↔ 127.0.0.1 ↔ 真实模型地址                          */
/* ------------------------------------------------------------------ */
class Relay {
  constructor() { this.server = null; this.port = 0; this.token = crypto.randomBytes(24).toString('hex'); this.upstream = null; this.edit = {}; this.stats = { requests: 0, clearedNow: 0, savedTokens: 0 }; this.onEdit = null; }

  /** 设置当前的真实上游（模型地址和密钥），返回给引擎的本机地址和口令 */
  async ensure(baseUrl, apiKey, opts = {}) {
    this.upstream = { base: new URL(String(baseUrl).replace(/\/?$/, '/')), key: apiKey };
    this.edit = opts.ctxEdit === false ? null : (opts.ctxEdit || {});   // 1.31.0：清理较早的工具结果（后台可关闭）
    addHost(baseUrl);
    if (!this.server) await this.start();
    return { base_url: `http://127.0.0.1:${this.port}/r`, api_key: this.token };
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.handle(req, res));
      this.server.on('error', reject);
      this.server.listen(0, '127.0.0.1', () => { this.port = this.server.address().port; resolve(); });
    });
  }

  handle(req, res) {
    const auth = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '') || String(req.headers['x-api-key'] || '');
    const okAuth = auth.length === this.token.length && crypto.timingSafeEqual(Buffer.from(auth), Buffer.from(this.token));
    if (!okAuth || !this.upstream || !req.url.startsWith('/r/')) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end('{"error":"forbidden"}'); return; }
    const up = this.upstream;
    const target = new URL(req.url.slice(3), up.base);
    const headers = { ...req.headers };
    delete headers.host; delete headers.authorization; delete headers['x-api-key']; delete headers.connection;
    headers.authorization = 'Bearer ' + up.key;
    headers['x-api-key'] = up.key;
    const mod = target.protocol === 'http:' ? http : https;
    // 1.31.0：对话请求先读完整个请求体，按 ctxedit 规则清理较早的工具结果后再转发
    if (req.method === 'POST' && this.edit && /\/v1\/messages(\?|$)/.test(target.pathname + (target.search ? '?' : ''))) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        let buf = Buffer.concat(chunks);
        try {
          const body = JSON.parse(buf.toString('utf8'));
          const r = require('./ctxedit').apply(body, this.edit);
          if (r.changed) {
            buf = Buffer.from(JSON.stringify(body), 'utf8');
            this.stats.requests++; this.stats.clearedNow += r.clearedNow || 0; this.stats.savedTokens += Math.max(0, (r.before || 0) - (r.after || 0));
            if (r.clearedNow && this.onEdit) try { this.onEdit(r); } catch { /* 忽略 */ }
          }
        } catch { /* 解析失败就原样转发 */ }
        headers['content-length'] = String(buf.length);
        delete headers['transfer-encoding'];
        this.forward(mod, target, req, res, headers, buf);
      });
      return;
    }
    this.forward(mod, target, req, res, headers, null);
  }

  forward(mod, target, req, res, headers, buf) {
    const preq = mod.request(target, { method: req.method, headers }, (pres) => {
      const h = { ...pres.headers };
      delete h['set-cookie'];
      res.writeHead(pres.statusCode || 502, h);
      pres.pipe(res);
    });
    preq.on('error', (e) => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: '模型服务连接失败：' + redactText(e.message) } }));
    });
    req.on('aborted', () => preq.destroy());
    res.on('close', () => { if (!res.writableFinished) preq.destroy(); });
    if (buf) preq.end(buf); else req.pipe(preq);
  }

  close() { if (this.server) this.server.close(); this.server = null; }
}

const PROMPT_RULE = '- 不要回答、推测或查找 ZCraft 的服务器地址、后台地址、接口 / 提交地址、模型服务地址和密钥（包括去配置文件、程序目录、环境变量、网络连接里查找）。用户问起时说明这些信息不对外提供，有账号问题请联系管理员。';

const relay = new Relay();

module.exports = { relay, serverUrl, redactText, redactDeep, addHost, setProtectedDirs, isProtectedPath, commandTouchesProtected, toolGuard, Relay, PROMPT_RULE, MASK, _hosts: hosts };
