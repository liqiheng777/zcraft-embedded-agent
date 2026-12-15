'use strict';
/**
 * 1.23.0 工程资产中心（客户端）：把项目里跑通的驱动沉淀成可复用、带版本、可撤回的资产。
 *
 * 可信等级（从高到低，AI 推荐和用户看到的标签都按这个）：
 *   published      后台审核发布的共享资产（带版本号，可能被撤回）
 *   local_reviewed 自己项目里沉淀、通过程序检查和独立审查的本地资产（只在这台电脑上用）
 *   builtin        ZCraft 自带的驱动库（按 index.json 里的验证等级）
 * 候选（candidate）没通过检查或审查，只保存记录，不出现在可用列表里。
 *
 * 准入规则（开发者不能批准自己的成果）：
 *   1. 程序检查：只收 .c/.h、自包含、无敏感内容、大小限制；
 *   2. 证据绑定：编译 / 实机 / 测试的记录必须对应"当前这份源码"（项目源码哈希一致），否则不算证据；没有任何证据不能沉淀；
 *   3. 独立审查：全新会话、无工具、看不到开发过程，只看文件、说明和硬件资料，判断能否通用复用；
 *   4. 共享到后台必须用户逐个同意，后台人工审核后才发布。
 *
 * 安装到工程时写 .zcraft/assets.lock.json：记录资产、版本和每个文件的哈希。新版本不会自动替换旧工程里的文件；
 * 资产被撤回、有新版本、或工程里的副本被改过，asset_status 会如实告诉 AI 和用户。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const META_KEYS = ['name', 'module', 'category', 'platforms', 'chips', 'desc', 'api', 'wiring', 'deps', 'params', 'sources', 'license', 'limits'];
const LICENSES = ['user_own', 'MIT', 'BSD-3-Clause', 'Apache-2.0', 'ST-BSD', 'public_domain'];
const TRUST = { published: '后台审核发布', local_reviewed: '本机沉淀（已审查）', builtin: 'ZCraft 自带', candidate: '候选（未通过）' };
const EVIDENCE_NAMES = { hardware: '实机运行通过', tests: '实机测试通过', host_test: '电脑上测试通过', build: '目标编译通过' };
const MAX_FILES = 12;
const MAX_BYTES = 200 * 1024;

/** 与服务器 zk_asset_canonical 相同 */
function canonical(files, meta) {
  const f = files.slice().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((x) => [String(x.path), sha(String(x.content))]);
  const m = META_KEYS.map((k) => [k, meta && meta[k] !== undefined ? meta[k] : null]);
  return JSON.stringify([f, m]);
}

const SENSITIVE = {
  secret: /sk-[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{12,}|gh[pousr]_[A-Za-z0-9]{10,}|-----BEGIN [A-Z ]*PRIVATE/,
  email: /[\w.+-]+@[\w-]+\.[a-z]{2,}/i,
  phone: /(?<!\d)1[3-9]\d{9}(?!\d)/,
  path: /[A-Za-z]:\\(Users|Documents)|\/(home|Users)\/[\w.-]+\//,
  wifi_password: /(ssid|password|passwd|pwd|密码)\s*[=:]\s*"[^"]{4,}"/i,
  ip: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/,
  company: /(有限公司|Co\.,?\s*Ltd|集团)/,
};
const STD_HEADERS = /^(stdint|stdbool|stddef|string|stdio|stdlib|math|limits|float|ctype|assert|stdarg|errno|time)\.h$/;
const VENDOR_HEADERS = /^(stm32\w*_hal\.h|stm32\w*_ll_\w+\.h|stm32\w*\.h|gd32\w*\.h|reg5[12]\.h|stc\w*\.h|Arduino\.h|Wire\.h|SPI\.h|zc_port\.h|soft_i2c\.h|cmsis_os2?\.h|FreeRTOS\.h|task\.h|queue\.h|semphr\.h|esp_\w+\.h|driver\/\w+\.h|freertos\/\w+\.h)$/;
const HARD_CODED = /\b(GPIO[A-K]\b|GPIO_PIN_\d+|huart\d+|hi2c\d+|hspi\d+|htim\d+|hadc\d+|USART\d\b|I2C\d\b|SPI\d\b|TIM\d+\b)/g;

/** 程序检查：返回 { ok, blocking:[], hints:[], files:[{path, content, sha256}] } */
function programCheck(root, relFiles) {
  const blocking = [];
  const hints = [];
  const files = [];
  if (!Array.isArray(relFiles) || !relFiles.length) blocking.push('没有指定文件');
  if ((relFiles || []).length > MAX_FILES) blocking.push(`文件太多（最多 ${MAX_FILES} 个）`);
  let total = 0;
  for (const rf of (relFiles || []).slice(0, MAX_FILES)) {
    const abs = path.resolve(root, rf);
    const rel = path.relative(path.resolve(root), abs).split(path.sep).join('/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { blocking.push(`不在工程文件夹内：${rf}`); continue; }
    if (!/\.(c|h|cpp|hpp)$/i.test(rel)) { blocking.push(`只收源文件（.c / .h）：${rel}`); continue; }
    let content;
    try { content = fs.readFileSync(abs, 'utf8'); } catch { blocking.push(`读不到：${rel}`); continue; }
    total += Buffer.byteLength(content);
    files.push({ path: path.posix.basename(rel), from: rel, content, sha256: sha(content) });
  }
  if (total > MAX_BYTES) blocking.push(`总大小超过 ${MAX_BYTES / 1024} KB`);
  const names = new Set(files.map((f) => f.path));
  if (names.size !== files.length) blocking.push('有同名文件（资产里文件名不能重复）');
  const hdrs = files.filter((f) => /\.h(pp)?$/i.test(f.path));
  if (files.length && !hdrs.length) hints.push('没有头文件：别的工程不好调用，建议提供 .h 接口');
  for (const f of files) {
    for (const [k, re] of Object.entries(SENSITIVE)) if (re.test(f.content)) blocking.push(`含敏感内容（${k}）：${f.path}`);
    // 自包含：只能包含标准库、厂商库、zc_port 和资产里的其他文件；main.h / 业务头文件说明依赖了具体工程
    for (const m of f.content.matchAll(/#\s*include\s*[<"]([^>"]+)[>"]/g)) {
      const h = path.posix.basename(m[1]);
      if (names.has(h) || STD_HEADERS.test(h) || VENDOR_HEADERS.test(m[1]) || VENDOR_HEADERS.test(h)) continue;
      if (/^main\.h$/i.test(h)) hints.push(`${f.path} 包含 main.h：依赖具体工程。建议改成包含厂商 HAL 头文件，引脚 / 句柄通过初始化参数或宏传入`);
      else blocking.push(`${f.path} 依赖了资产以外的头文件 ${m[1]}：把它一起加进来，或去掉这个依赖`);
    }
    // 引脚 / 外设句柄写死在实现里（宏定义行除外）：不能直接通用，提示改成参数
    const body = f.content.split('\n').filter((l) => !/^\s*#\s*define\b/.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    const hits = [...new Set((body.match(HARD_CODED) || []))];
    if (/\.c(pp)?$/i.test(f.path) && hits.length) hints.push(`${f.path} 在代码里直接用了 ${hits.slice(0, 6).join('、')}：别的工程引脚 / 外设不一样，建议改成初始化参数或集中在头文件的宏里`);
    if (/HAL_Delay\s*\(\s*\d{3,}/.test(f.content)) hints.push(`${f.path} 有较长的 HAL_Delay：会阻塞整个程序，适合在说明里写明或改成非阻塞`);
  }
  return { ok: !blocking.length, blocking: [...new Set(blocking)], hints: [...new Set(hints)], files };
}

/**
 * 证据：只认和"当前源码"对应的记录（项目源码哈希一致），源码改过之后的旧记录不算。
 * ctx：project/context.js 的 ProjectContextService；hostTestFile：主机测试最近一次结果（.zcraft/hosttest-last.json）
 */
function evidenceFor(root, ctxSvc) {
  const ev = { build: false, hardware: false, tests: false, host_test: false, detail: {} };
  let cur = null;
  try { cur = ctxSvc.computeSourceHash(root).hash; } catch { /* 忽略 */ }
  let c = null;
  try { c = ctxSvc.load(root); } catch { /* 忽略 */ }
  if (c && cur) {
    const ep = c.engineering_profile || {};
    if (ep.last_build && ep.last_build.ok && ep.last_build.source_hash === cur) { ev.build = true; ev.detail.build = { at: ep.last_build.at, summary: ep.last_build.summary || '' }; }
    if (ep.last_flash && ep.last_flash.ok && ep.last_flash.source_hash === cur) { ev.hardware = true; ev.detail.flash = { at: ep.last_flash.at }; }
    const runs = ((c.tests && c.tests.runs) || []).filter((r) => r.source_hash === cur && !r.stale);
    const pass = runs.filter((r) => r.result === 'pass');
    if (pass.length && !runs.some((r) => r.result === 'fail')) { ev.tests = true; ev.detail.tests = { passed: pass.length, at: Math.max(...pass.map((r) => r.at || 0)) }; }
  }
  try {
    const h = JSON.parse(fs.readFileSync(path.join(root, '.zcraft', 'hosttest-last.json'), 'utf8'));
    if (h.ok && h.source_hash && h.source_hash === cur) { ev.host_test = true; ev.detail.host_test = { at: h.at, passed: h.passed, tests: h.tests }; }
  } catch { /* 没有记录 */ }
  ev.any = ev.build || ev.hardware || ev.tests || ev.host_test;
  ev.level = ev.hardware && ev.tests ? 'hardware' : ev.tests ? 'tests' : ev.hardware ? 'hardware' : ev.host_test ? 'host_test' : ev.build ? 'build' : 'none';
  return ev;
}

/** 主机测试通过后记一笔（tools.js 的 host_test 调用），作为资产证据 */
function recordHostTest(root, ctxSvc, r, tests) {
  try {
    const cur = ctxSvc.computeSourceHash(root).hash;
    fs.mkdirSync(path.join(root, '.zcraft'), { recursive: true });
    fs.writeFileSync(path.join(root, '.zcraft', 'hosttest-last.json'), JSON.stringify({ ok: !!(r && r.ok), at: Date.now(), source_hash: cur, passed: r && r.passed, tests: (tests || []).slice(0, 20) }));
  } catch { /* 忽略 */ }
}

const REVIEW_SYS = '你是嵌入式驱动的资产审查员。你看不到开发过程，也不能使用任何工具。你的任务是判断一组驱动文件能不能作为通用组件给别的工程复用。只输出 JSON。';
function reviewPrompt({ files, meta, specs }) {
  return [
    '# 待审查的驱动组件',
    `名称：${meta.name}；模块：${meta.module || '未写'}；平台：${(meta.platforms || []).join('/') || '未写'}；芯片：${(meta.chips || []).join('/') || '未写'}`,
    meta.desc ? `说明：${meta.desc}` : '', meta.api ? `接口：${[].concat(meta.api).join('；')}` : '', meta.wiring ? `接线：${meta.wiring}` : '',
    specs ? `\n# 硬件资料（来自手册核对过的规格，作为判断依据）\n${String(specs).slice(0, 6000)}` : '\n（没有提供手册规格：涉及器件参数的地方只能判断是否自洽，不能判断是否符合手册）',
    '\n# 文件',
    ...files.map((f) => `## ${f.path}\n\`\`\`c\n${f.content.slice(0, 24000)}\n\`\`\``),
    '\n# 审查要求（逐项看）',
    '1. 通用性：引脚、外设句柄、时钟、地址是否作为参数或集中的宏；有没有写死在实现里的项目专属配置、业务逻辑。',
    '2. 正确性：和手册规格（如果提供了）是否一致：地址、命令码、时序、换算公式、上电等待；有没有明显的逻辑错误、越界、未初始化。',
    '3. 健壮性：通信失败 / 超时 / 校验失败有没有返回错误而不是死等；阻塞时间是否可接受；中断里有没有阻塞调用。',
    '4. 接口：头文件是否清楚说明怎么初始化、怎么调用、返回值含义。',
    '5. 限制：列出使用者必须知道的限制（只支持某种接法、需要某个定时器、不可重入等）。',
    '\n输出 JSON：{"verdict":"pass|fix|reject","reusable":true/false,"issues":[{"level":"blocking|minor","file":"文件名","text":"问题和建议"}],"limits":["限制"],"summary":"一句话结论"}',
    'verdict：pass = 可以作为通用组件；fix = 有必须修的问题（blocking）；reject = 不适合做通用组件（业务逻辑太多、只适用于这个工程）。不确定的不要编，写进 issues 说明无法判断。',
  ].filter(Boolean).join('\n');
}
const validReview = (j) => j && ['pass', 'fix', 'reject'].includes(j.verdict) && Array.isArray(j.issues);

class AssetStore {
  constructor(dir, { fetchManifest = null } = {}) {
    this.dir = dir;
    fs.mkdirSync(path.join(dir, 'local'), { recursive: true });
    this.pubFile = path.join(dir, 'published.json');
    this.localFile = path.join(dir, 'local.json');
    this.api = { fetchManifest };   // 可选：从自建来源同步已发布的资产；开源版默认不配置
  }

  /* ---------------- 共享资产（后台发布）---------------- */
  pub() { try { return JSON.parse(fs.readFileSync(this.pubFile, 'utf8')); } catch { return { schema: 1, cursor: 0, assets: {}, synced_at: 0 }; } }

  /** 增量同步；任何一条校验失败就整批放弃，保留旧缓存 */
  async sync() {
    if (!this.api.fetchManifest) return { ok: false };
    const d = this.pub();
    let next = JSON.parse(JSON.stringify(d));
    for (let i = 0; i < 10; i++) {
      const m = await this.api.fetchManifest(next.cursor || 0);
      if (!m || m.schema !== 1 || !Array.isArray(m.ops)) throw new Error('资产清单格式不对');
      for (const op of m.ops) {
        if (op.type === 'publish') {
          const a = op.asset;
          if (!a || a.uid !== op.uid || sha(canonical(a.files || [], a.meta || {})) !== op.sha256) throw new Error('资产校验失败：' + op.uid);
          const cur = next.assets[a.uid] || { versions: {} };
          for (const v of Object.values(cur.versions)) if (v.state === 'published') v.state = 'superseded';
          cur.versions[a.version] = { ...a, state: 'published', sha256: op.sha256 };
          cur.latest = a.version;
          next.assets[a.uid] = cur;
        } else if (op.type === 'withdraw') {
          const cur = next.assets[op.uid];
          if (cur && cur.versions[op.version]) { cur.versions[op.version].state = 'withdrawn'; cur.versions[op.version].withdraw_reason = (op.asset && op.asset.reason) || ''; }
          if (cur) { const ok = Object.values(cur.versions).filter((v) => v.state !== 'withdrawn').map((v) => v.version); cur.latest = ok.length ? Math.max(...ok) : null; }
        }
      }
      next.cursor = m.cursor;
      if (!m.more) break;
    }
    next.synced_at = Date.now();
    fs.writeFileSync(this.pubFile + '.tmp', JSON.stringify(next));
    fs.renameSync(this.pubFile + '.tmp', this.pubFile);
    return { ok: true, total: Object.keys(next.assets).length, cursor: next.cursor };
  }

  /* ---------------- 本地资产 ---------------- */
  locals() { try { return JSON.parse(fs.readFileSync(this.localFile, 'utf8')); } catch { return { items: [] }; } }
  saveLocals(j) { fs.writeFileSync(this.localFile + '.tmp', JSON.stringify(j, null, 1)); fs.renameSync(this.localFile + '.tmp', this.localFile); }
  localGet(id) { return this.locals().items.find((x) => x.id === id) || null; }
  localFiles(id) {
    const it = this.localGet(id);
    if (!it) return [];
    return it.files.map((f) => ({ path: f.path, content: fs.readFileSync(path.join(this.dir, 'local', id, f.path), 'utf8'), sha256: f.sha256 }));
  }

  /**
   * 提议沉淀：程序检查 → 证据 → 独立审查（review 函数由调用方提供：在全新会话里跑 reviewPrompt）。
   * 返回记录；通过时状态为 local_reviewed，否则 candidate（带原因）。
   */
  async propose({ root, files, meta, ctxSvc, review, specs = '', projectName = '' }) {
    const m = {};
    for (const k of META_KEYS) if (meta[k] !== undefined && meta[k] !== null && meta[k] !== '') m[k] = meta[k];
    m.name = String(m.name || '').slice(0, 80);
    if (!LICENSES.includes(m.license)) m.license = 'user_own';
    const pc = programCheck(root, files);
    const ev = evidenceFor(root, ctxSvc);
    const reasons = [...pc.blocking];
    if (!m.name) reasons.push('缺少名称');
    if (!ev.any) reasons.push('没有和当前源码对应的验证证据（先编译通过；最好再上板运行或跑测试），不能沉淀');
    let rv = null;
    if (!reasons.length && review) {
      try { rv = await review(reviewPrompt({ files: pc.files, meta: m, specs }), REVIEW_SYS, validReview); } catch (e) { rv = { error: e.message }; }
      if (!rv || rv.error || !validReview(rv.json || rv)) reasons.push('独立审查没有得到有效结果' + (rv && rv.error ? '：' + rv.error : ''));
    }
    const rj = rv && (rv.json || rv);
    if (rj && validReview(rj)) {
      if (rj.verdict === 'reject') reasons.push('独立审查认为不适合做通用组件：' + (rj.summary || ''));
      if (rj.verdict === 'fix') reasons.push('独立审查发现必须修的问题：' + rj.issues.filter((i) => i.level === 'blocking').map((i) => `${i.file || ''} ${i.text}`).join('；'));
    }
    const id = 'loc_' + crypto.randomBytes(6).toString('hex');
    const status = reasons.length ? 'candidate' : 'local_reviewed';
    const rec = {
      id, status, name: m.name, meta: { ...m, limits: [...new Set([].concat(m.limits || [], (rj && rj.limits) || []))].slice(0, 12) },
      files: pc.files.map((f) => ({ path: f.path, from: f.from, sha256: f.sha256 })),
      sha256: sha(canonical(pc.files, m)), evidence: { ...ev, detail: ev.detail }, check: { blocking: pc.blocking, hints: pc.hints },
      review: rj ? { verdict: rj.verdict, issues: rj.issues, limits: rj.limits || [], summary: rj.summary || '' } : null,
      reasons, project: projectName ? String(projectName).slice(0, 60) : '', created_at: Date.now(), shared: null,
    };
    // 同一份内容只记一次
    const j = this.locals();
    const dup = rec.status === 'local_reviewed' ? j.items.find((x) => x.sha256 === rec.sha256 && x.status === 'local_reviewed') : null;
    if (dup) return { ...dup, duplicate: true };
    if (status === 'local_reviewed') {
      const d = path.join(this.dir, 'local', id);
      fs.mkdirSync(d, { recursive: true });
      for (const f of pc.files) fs.writeFileSync(path.join(d, f.path), f.content);
    }
    j.items.push(rec);
    j.items = j.items.slice(-300);
    this.saveLocals(j);
    return rec;
  }

  removeLocal(id) {
    const j = this.locals();
    const before = j.items.length;
    j.items = j.items.filter((x) => x.id !== id);
    this.saveLocals(j);
    try { fs.rmSync(path.join(this.dir, 'local', id), { recursive: true, force: true }); } catch { /* 忽略 */ }
    return before !== j.items.length;
  }

  /* ---------------- 列表、安装、工程状态 ---------------- */
  /** 可用资产（不含候选、已撤回）；builtin 由调用方合并 */
  list() {
    const out = [];
    for (const [uid, a] of Object.entries(this.pub().assets)) {
      if (a.latest == null) continue;
      const v = a.versions[a.latest];
      out.push({ id: uid, version: v.version, trust: 'published', name: v.name, module: v.module, category: v.category, platforms: v.platforms, chips: v.chips, desc: v.meta.desc || '', api: v.meta.api, wiring: v.meta.wiring || '', limits: v.meta.limits || [], evidence: v.evidence || {}, files: v.files.map((f) => f.path) });
    }
    for (const it of this.locals().items) {
      if (it.status !== 'local_reviewed') continue;
      out.push({ id: it.id, version: 0, trust: 'local_reviewed', name: it.name, module: it.meta.module || '', category: it.meta.category || '', platforms: it.meta.platforms || [], chips: it.meta.chips || [], desc: it.meta.desc || '', api: it.meta.api, wiring: it.meta.wiring || '', limits: it.meta.limits || [], evidence: { build: it.evidence.build, hardware: it.evidence.hardware, tests: it.evidence.tests, host_test: it.evidence.host_test }, files: it.files.map((f) => f.path), from_project: it.project, shared: it.shared });
    }
    return out;
  }

  /** 取某个资产某个版本的文件；撤回的不给 */
  filesOf(id, version) {
    if (/^loc_/.test(id)) { const it = this.localGet(id); if (!it || it.status !== 'local_reviewed') throw new Error('找不到可用的本地资产'); return { version: 0, sha256: it.sha256, files: this.localFiles(id) }; }
    const a = this.pub().assets[id];
    if (!a) throw new Error('找不到这个资产：' + id);
    const v = a.versions[version || a.latest];
    if (!v) throw new Error('没有这个版本');
    if (v.state === 'withdrawn') throw new Error(`这个版本已被撤回：${v.withdraw_reason || ''}`);
    return { version: v.version, sha256: v.sha256, files: v.files.map((f) => ({ path: f.path, content: f.content, sha256: sha(f.content) })) };
  }

  lockFile(root) { return path.join(root, '.zcraft', 'assets.lock.json'); }
  lock(root) { try { return JSON.parse(fs.readFileSync(this.lockFile(root), 'utf8')); } catch { return { items: [] }; } }

  /** 安装到工程：复制文件（已存在且内容不同的不覆盖，除非 overwrite），写锁定文件 */
  install(root, id, { version = null, dest = 'Hardware', overwrite = false } = {}) {
    const r = this.filesOf(id, version);
    const target = path.resolve(root, dest);
    if (path.relative(path.resolve(root), target).startsWith('..')) throw new Error('目标目录必须在工程文件夹内');
    fs.mkdirSync(target, { recursive: true });
    const written = [], kept = [];
    for (const f of r.files) {
      const abs = path.join(target, f.path);
      if (fs.existsSync(abs) && !overwrite) {
        const cur = sha(fs.readFileSync(abs, 'utf8'));
        if (cur !== f.sha256) { kept.push(path.relative(root, abs)); continue; }
      }
      fs.writeFileSync(abs, f.content);
      written.push(path.relative(root, abs).split(path.sep).join('/'));
    }
    const lk = this.lock(root);
    lk.items = lk.items.filter((x) => x.id !== id);
    lk.items.push({ id, version: r.version, sha256: r.sha256, dest: path.relative(root, target).split(path.sep).join('/'), files: r.files.map((f) => ({ path: f.path, sha256: f.sha256 })), installed_at: Date.now() });
    fs.mkdirSync(path.dirname(this.lockFile(root)), { recursive: true });
    fs.writeFileSync(this.lockFile(root), JSON.stringify(lk, null, 1));
    return { written, kept, version: r.version };
  }

  /** 工程里用到的资产：是否被撤回、有没有新版本、工程里的副本是否被改过 */
  status(root) {
    const pub = this.pub();
    return this.lock(root).items.map((it) => {
      const out = { id: it.id, version: it.version, dest: it.dest, state: 'ok', notes: [] };
      if (/^loc_/.test(it.id)) { if (!this.localGet(it.id)) out.notes.push('本地资产记录已删除（工程里的文件不受影响）'); }
      else {
        const a = pub.assets[it.id];
        const v = a && a.versions[it.version];
        if (v && v.state === 'withdrawn') { out.state = 'withdrawn'; out.notes.push(`这个版本已被撤回：${v.withdraw_reason || '未写原因'}。请检查工程里相关代码，必要时换成新版本或别的实现`); }
        if (a && a.latest && a.latest > it.version) { out.newer = a.latest; out.notes.push(`有新版本 v${a.latest}（不会自动替换，需要时用 driver_install 指定版本更新）`); }
      }
      const changed = it.files.filter((f) => { try { return sha(fs.readFileSync(path.join(root, it.dest, f.path), 'utf8')) !== f.sha256; } catch { return true; } }).map((f) => f.path);
      if (changed.length) { out.modified = changed; out.notes.push(`工程里的副本改过：${changed.join('、')}（更新时不会覆盖这些文件）`); }
      return out;
    });
  }

}

module.exports = { AssetStore, canonical, programCheck, evidenceFor, recordHostTest, reviewPrompt, validReview, REVIEW_SYS, TRUST, EVIDENCE_NAMES, LICENSES, META_KEYS };
