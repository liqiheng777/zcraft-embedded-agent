'use strict';
/**
 * 开发环境依赖管理器（研发总指令 V2.1 第 5 节）
 *
 * 原则：
 *  - 首次安装 ZCraft 不安装任何芯片 / 调试器 / 编译器专属组件；这里的组件只在具体功能需要时，由用户确认后安装。
 *  - 先检测用户已有的工具（PATH、注册表、常见路径、用户手动指定），兼容已有环境，不改系统 PATH。
 *  - ZCraft 管理的组件安装在 <用户数据>/deps/<组件>/<版本>，用绝对路径调用；新版本验证通过后才切换，失败保留旧版本。
 *  - 下载地址、版本、SHA256 由后台"组件清单"登记；没有登记校验值的组件不自动下载（不编造地址或哈希），
 *    改为提供官方下载页和"指定已安装路径"。
 *  - 商业软件（Keil）和需要登录下载的驱动（ST-Link）只检测、给官方入口。
 * 不依赖 Electron（userData 目录由调用方传入），便于单元测试。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const COMPONENTS = {
  python: {
    name: 'Python（ZCraft 专用，独立安装）', kind: 'managed', for: ['pyocd'], license: 'PSF License（可再分发）',
    homepage: 'https://www.python.org/downloads/windows/', platforms: ['win32-x64'],
    detect: { exe: ['python.exe'], managedExe: 'python.exe', versionArgs: ['--version'], versionRe: /Python (\d+\.\d+\.\d+)/ },
    note: '只供 pyOCD 使用，装在 ZCraft 自己的目录，不修改系统 PATH、不影响你已有的 Python',
  },
  pyocd: {
    name: 'pyOCD（调试器读取工具）', kind: 'pip', requires: ['python'], pipPackage: 'pyocd', license: 'Apache-2.0',
    homepage: 'https://pyocd.io/', capability: 'probe_read', ecosystems: ['stm32f1'],
    detect: { exe: ['pyocd.exe', 'pyocd'], versionArgs: ['--version'], versionRe: /(\d+\.\d+\.\d+)/ },
    note: '读取 STM32F1 寄存器快照需要 pyOCD 或 OpenOCD 之一',
  },
  openocd: {
    name: 'OpenOCD（xPack 版）', kind: 'managed', license: 'GPL-2.0（以独立程序方式调用）',
    homepage: 'https://github.com/xpack-dev-tools/openocd-xpack/releases', platforms: ['win32-x64'], capability: 'probe_read', ecosystems: ['stm32f1'],
    detect: { exe: ['openocd.exe', 'openocd'], managedExe: 'bin/openocd.exe', versionArgs: ['--version'], versionRe: /Open On-Chip Debugger (\S+)/, versionStream: 'stderr' },
    note: '1.8.0 起是内置路线的烧录后端（ST-Link / CMSIS-DAP），也用于读取寄存器快照；安装 ZCraft 时自动安装，不需要 Python',
    base: true,
  },
  'arm-gcc': {
    name: 'GNU Arm 工具链（arm-none-eabi-gcc，xPack 版）', kind: 'managed', license: 'GPL-3.0（含运行库例外；以独立程序方式调用）',
    homepage: 'https://github.com/xpack-dev-tools/arm-none-eabi-gcc-xpack/releases', platforms: ['win32-x64'], capability: 'build', ecosystems: ['stm32f1'],
    detect: { exe: ['arm-none-eabi-gcc.exe', 'arm-none-eabi-gcc'], managedExe: 'bin/arm-none-eabi-gcc.exe', versionArgs: ['--version'], versionRe: /\) (\d+\.\d+\.\d+)/ },
    note: '内置编译器：安装 ZCraft 时自动安装，不装 Keil 也能编译支持的 STM32 工程（Cortex-M 精简版，去掉了文档、GDB 和 Cortex-A/R 库）',
    base: true,
  },
  'stlink-driver-pkg': {
    name: 'ST-Link 官方 USB 驱动包（STSW-LINK009）', kind: 'managed', license: 'ST 许可（需在 ST 官网登录并同意许可后下载；是否允许再分发请管理员确认）',
    homepage: 'https://www.st.com/en/development-tools/stsw-link009.html', platforms: ['win32-x64'], capability: 'flash', ecosystems: ['stm32f1'],
    detect: { exe: [], managedExe: 'stlink_winusb.inf' },
    note: '驱动包本身不需要管理员权限即可准备；插上 ST-Link 后在开发环境中心"检查并修复"，经管理员授权安装并验证烧录工具能打开调试器',
  },
  'llvm-mingw': {
    name: '主机编译器（LLVM-MinGW：clang + clang-tidy）', kind: 'managed', license: 'Apache-2.0 WITH LLVM-exception / 各组件自身许可（以独立程序方式调用）',
    homepage: 'https://github.com/mstorsjo/llvm-mingw/releases', platforms: ['win32-x64'], capability: 'host_test',
    detect: { exe: ['clang.exe', 'clang'], managedExe: 'bin/clang.exe', versionArgs: ['--version'], versionRe: /clang version (\d+\.\d+\.\d+)/ },
    note: '1.22 起用于两件事：在电脑上跑模块测试（带地址越界 / 未定义行为检查）；clang-tidy 静态分析。不装也不影响编译和下载',
  },
  cppcheck: {
    name: 'Cppcheck（静态分析）', kind: 'detect_only', license: 'GPL-3.0（以独立程序方式调用）',
    homepage: 'https://cppcheck.sourceforge.io/', capability: 'static_check',
    detect: { exe: ['cppcheck.exe', 'cppcheck'], versionArgs: ['--version'], versionRe: /Cppcheck (\d+\.\d+(?:\.\d+)?)/ },
    note: '可选。从官网安装后会自动找到；没有时只用 clang-tidy',
  },
  'keil-mdk': {
    name: 'Keil MDK（ARM）', kind: 'detect_only', license: '商业软件（MDK-Lite 免费版有 32 KB 代码限制）',
    homepage: 'https://www.keil.arm.com/', capability: 'build', ecosystems: ['stm32f1', 'stm32', 'gd32'],
    note: '商业软件，需要你自己从官网安装；没有 Keil 时只有编译 / 下载联动不可用，其它功能照常',
  },
  'keil-c51': {
    name: 'Keil C51', kind: 'detect_only', license: '商业软件（评估版有 2 KB 代码限制）',
    homepage: 'https://www.keil.com/c51/', capability: 'build', ecosystems: ['c51'],
    note: '商业软件，需要你自己从官网安装',
  },
  'stlink-driver': {
    name: 'ST-Link USB 驱动', kind: 'detect_only', license: 'ST 软件许可（需在 ST 官网登录下载）',
    homepage: 'https://www.st.com/en/development-tools/stsw-link009.html', ecosystems: ['stm32f1', 'stm32'],
    note: 'Windows 10/11 插上 ST-Link 后通常会自动安装驱动；设备管理器里显示黄色感叹号时再安装',
  },
};

/**
 * 1.8.0 内置的组件来源（任务书 14）：版本固定，SHA256 已核对。
 * 开源版只用官方发布地址（xPack 等在 GitHub 发布的原版文件，SHA256 与发布方公布的一致）。
 */
const BUILTIN_SOURCES = {
  'arm-gcc': {
    version: '14.2.1-1.1', platform: 'win32-x64',
    sources: [
      { url: 'https://github.com/xpack-dev-tools/arm-none-eabi-gcc-xpack/releases/download/v14.2.1-1.1/xpack-arm-none-eabi-gcc-14.2.1-1.1-win32-x64.zip', sha256: '0b2d496b383ba578182eb57b3f7d35ff510e36eda56257883b902fa07c3bba55', size: 323368593, format: 'zip' },
    ],
  },
  openocd: {
    version: '0.12.0-6', platform: 'win32-x64',
    sources: [
      { url: 'https://github.com/xpack-dev-tools/openocd-xpack/releases/download/v0.12.0-6/xpack-openocd-0.12.0-6-win32-x64.zip', sha256: 'c57724f87219bafde78f61b54fb7f303f456fed9826a3d0ee2d54d461ad58020', size: 3090548, format: 'zip' },
    ],
  },
  // 1.22.0：用户在「插件」里一键安装，不依赖后台登记。SHA256 和大小都是实际下载文件后计算的。
  'llvm-mingw': {
    version: '20260519', platform: 'win32-x64',
    sources: [
      { url: 'https://github.com/mstorsjo/llvm-mingw/releases/download/20260519/llvm-mingw-20260519-ucrt-x86_64.zip', sha256: '72dbd6e64614e3b3401998992d1bd9c8ace29e74611d71c80309ea71c3fb26f9', size: 187181771, format: 'zip' },
    ],
  },
  // 嵌入式 Python 不带 pip：用 PyPI 上固定版本的 pip 安装包（wheel）安装 pip，代替内容会变化的 get-pip.py
  'get-pip': {
    version: '26.3.1', platform: 'win32-x64',
    sources: [
      { url: 'https://files.pythonhosted.org/packages/81/58/267b69da183283de67d6f1567dca30b7725f556a5a96451a096e426097e4/pip-26.3.1-py3-none-any.whl', sha256: '5a08f47025d7d2502ca1434017098ba9ad26ab253cbfde8065aa4accc0d22afb', size: 1951159, format: 'whl', wheel: 'pip-26.3.1-py3-none-any.whl' },
    ],
  },
};
/** 安装 ZCraft 时就要准备好的基础组件（14：安装结束时编译环境可用；烧录后端一并准备） */
const BASE_COMPONENTS = ['arm-gcc', 'openocd'];

/** 7z 解压：Windows 用随软件提供的 7za.exe（7zip-bin，LGPL），其它系统用随附的 7za 或系统 7z */
function sevenZip() {
  const base = path.join(__dirname, '..', 'vendor', '7zip');
  const cand = process.platform === 'win32' ? [path.join(base, 'win-x64', '7za.exe')] : [path.join(base, 'linux-x64', '7za'), '/usr/bin/7z', '/usr/bin/7za'];
  return cand.find((p) => fs.existsSync(p)) || '';
}
function extract7z(file, dest) {
  return new Promise((resolve, reject) => {
    const exe = sevenZip();
    if (!exe) return reject(new Error('找不到 7z 解压程序（应随 ZCraft 提供）'));
    fs.mkdirSync(dest, { recursive: true });
    execFile(exe, ['x', '-y', '-bd', '-o' + dest, file], { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60 * 1000 }, (err, out, er) => (err ? reject(new Error('解压失败：' + String(er || err.message).slice(-300))) : resolve()));
  });
}

/** 下载时多久收不到数据算卡住（毫秒）；测试可以用 ZC_DL_STALL_MS 调短 */
const stallMs = () => Number(process.env.ZC_DL_STALL_MS) || 60000;

class DepsManager {
  constructor({ dir, toolsDir = '', platform = process.platform, arch = process.arch, getManifest = async () => ({}), getSettings = () => ({}), saveSettings = () => {}, findUV4 = async () => '', probeUsb = async () => null, fetchImpl = globalThis.fetch, run = null } = {}) {
    this.dir = dir;
    this.toolsDir = toolsDir;   // 安装器装在程序目录下的组件（<安装目录>\\tools\\<组件>）
    this.plat = `${platform}-${arch}`;
    this.platform = platform;
    this.getManifest = getManifest;
    this.getSettings = getSettings;
    this.saveSettings = saveSettings;
    this.findUV4 = findUV4;
    this.probeUsb = probeUsb;
    this.fetch = fetchImpl;
    this.run = run || ((cmd, args, opt = {}) => new Promise((resolve) => {
      execFile(cmd, args, { timeout: opt.timeout || 15000, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: opt.env || process.env, cwd: opt.cwd }, (err, stdout, stderr) => {
        resolve({ ok: !err, code: err ? (err.code ?? 1) : 0, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') });
      });
    }));
    this.jobs = new Map(); // id -> { abort, progress }
    this.onProgress = null;
  }

  stateFile() { return path.join(this.dir, 'state.json'); }
  state() { try { return JSON.parse(fs.readFileSync(this.stateFile(), 'utf8')); } catch { return {}; } }
  saveState(st) { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(this.stateFile(), JSON.stringify(st, null, 2)); }
  managedDir(id, ver) { return path.join(this.dir, id, ver); }
  log(id, line) {
    try { fs.mkdirSync(path.join(this.dir, 'logs'), { recursive: true }); fs.appendFileSync(path.join(this.dir, 'logs', id + '.log'), `[${new Date().toISOString()}] ${line}\n`); } catch { /* ignore */ }
  }
  logFile(id) { return path.join(this.dir, 'logs', id + '.log'); }

  async which(name) {
    const r = this.platform === 'win32' ? await this.run('where', [name], { timeout: 5000 }) : await this.run('which', [name], { timeout: 5000 });
    return r.ok && r.out.trim() ? r.out.trim().split(/\r?\n/)[0] : '';
  }

  async version(exe, d) {
    if (!d.versionArgs) return '';
    const r = await this.run(exe, d.versionArgs, { timeout: 15000 });
    const m = ((d.versionStream === 'stderr' ? r.err + r.out : r.out + r.err).match(d.versionRe) || [])[1];
    return m || '';
  }

  /** 检测一个组件：手动指定 > ZCraft 管理的安装 > 系统中已有 */
  async detect(id) {
    const c = COMPONENTS[id];
    if (!c) throw new Error('未知组件：' + id);
    const base = { id, name: c.name, kind: c.kind, license: c.license, homepage: c.homepage, note: c.note, found: false, version: '', path: '', source: '' };
    if (id === 'keil-mdk' || id === 'keil-c51') {
      const uv4 = await this.findUV4().catch(() => '');
      if (!uv4) return base;
      const root = path.dirname(path.dirname(uv4));
      const ok = id === 'keil-mdk' ? fs.existsSync(path.join(root, 'ARM')) : fs.existsSync(path.join(root, 'C51'));
      return ok ? { ...base, found: true, path: uv4, source: 'system' } : { ...base, path: '', detail: `找到了 Keil（${uv4}），但没有 ${id === 'keil-mdk' ? 'MDK-ARM' : 'C51'} 组件` };
    }
    if (id === 'stlink-driver') {
      const r = await this.probeUsb().catch(() => null);
      if (!r) return { ...base, found: false, unknown: true, detail: this.platform === 'win32' ? '无法查询 USB 设备' : '非 Windows 系统，无法检测' };
      return { ...base, found: r.ok, detail: r.detail || '', source: 'system' };
    }
    const st = this.state()[id];
    const custom = (this.getSettings().depsPaths || {})[id];
    const cands = [];
    if (custom) cands.push([custom, 'custom']);
    if (st && st.path) cands.push([st.path, 'managed']);
    if (this.toolsDir && c.detect && c.detect.managedExe) cands.push([path.join(this.toolsDir, id, c.detect.managedExe), 'installer']);
    for (const e of (c.detect && c.detect.exe) || []) { const w = await this.which(e); if (w) cands.push([w, 'system']); }
    if (id === 'pyocd') {
      const py = await this.detect('python');
      if (py.found && py.source === 'managed') {
        const scripts = path.join(path.dirname(py.path), 'Scripts', 'pyocd.exe');
        if (fs.existsSync(scripts)) cands.push([scripts, 'managed']);
      }
    }
    for (const [p, source] of cands) {
      if (!p || !fs.existsSync(p)) continue;
      const v = await this.version(p, c.detect).catch(() => '');
      if (v || source !== 'system') return { ...base, found: true, version: v, path: p, source };
    }
    return base;
  }

  async detectAll(ids = Object.keys(COMPONENTS)) {
    const out = {};
    for (const id of ids) out[id] = await this.detect(id).catch((e) => ({ id, found: false, error: e.message }));
    return out;
  }

  /** 后台组件清单中的登记信息（地址、版本、大小、SHA256） */
  async registration(id) {
    const m = await this.getManifest().catch(() => ({}));
    const e = (m && m.components && m.components[id]) || null;
    const b = BUILTIN_SOURCES[id] && BUILTIN_SOURCES[id].platform === this.plat ? BUILTIN_SOURCES[id] : null;
    const entry = e ? ((e.platforms && e.platforms[this.plat]) || e) : null;
    const server = entry && entry.url && /^[0-9a-f]{64}$/i.test(entry.sha256 || '')
      ? [entry.url, ...(entry.mirrors || [])].map((url) => ({ url, sha256: entry.sha256.toLowerCase(), size: +entry.size || 0, format: /\.7z($|\?)/i.test(url) ? '7z' : 'zip' })) : [];
    // 后台登记的版本和内置版本不同时，只用后台的（避免混用两个版本的校验值）
    const useBuiltin = b && (!server.length || !(e.version) || e.version === b.version);
    const sources = [...server, ...(useBuiltin ? b.sources : [])];
    if (!sources.length) return e ? { version: e.version || '', incomplete: true } : null;
    const first = sources[0];
    return { version: (server.length ? e.version : '') || (b ? b.version : '') || '', url: first.url, mirrors: [], sha256: first.sha256, size: first.size, sources, pip_index: (e && e.pip_index) || '' };
  }

  /** 安装计划：缺哪些、各自大小与许可、能否自动安装、为什么不能 */
  async plan(id) {
    const c = COMPONENTS[id];
    if (!c) throw new Error('未知组件：' + id);
    const steps = [];
    const visit = async (cid) => {
      const cc = COMPONENTS[cid];
      if (steps.some((s) => s.id === cid)) return;
      const d = await this.detect(cid);
      if (d.found) return; // 已经有了（包括系统里自己装的），不需要再装它的依赖
      for (const r of cc.requires || []) await visit(r);
      let can = false, why = '', reg = null;
      if (cc.kind === 'detect_only') why = '需要你自己从官网安装（商业软件或需要登录下载）';
      else if (cc.platforms && !cc.platforms.includes(this.plat)) why = `目前只提供 ${cc.platforms.join(' / ')} 版本`;
      else if (cc.kind === 'pip') { can = true; reg = await this.registration(cid); }
      else {
        reg = await this.registration(cid);
        if (!reg) why = '后台的组件清单还没有登记这个组件，无法自动下载';
        else if (reg.incomplete) why = '后台登记的组件缺少下载地址或 SHA256，出于安全不自动下载';
        else can = true;
      }
      steps.push({ id: cid, name: cc.name, license: cc.license, homepage: cc.homepage, kind: cc.kind, size: reg && reg.size, version: reg && reg.version, can_auto: can, why });
    };
    await visit(id);
    return { id, steps, can_auto: steps.every((s) => s.can_auto), nothing_to_do: !steps.length };
  }

  progress(id, p) { const j = this.jobs.get(id); if (j) j.progress = p; if (this.onProgress) { try { this.onProgress({ id, ...p }); } catch { /* ignore */ } } }

  cancel(id) { const j = this.jobs.get(id); if (j) { j.abort.abort(); return true; } return false; }

  /** 下载并校验；任何失败都清理临时文件 */
  async download(id, reg, signal) {
    const tmp = path.join(this.dir, 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    const file = path.join(tmp, `${id}-${Date.now()}.download`);
    try {
      const st = await fs.promises.statfs(tmp).catch(() => null);
      if (st && reg.size && st.bavail * st.bsize < reg.size * 3) throw Object.assign(new Error(`磁盘空间不足：需要约 ${Math.ceil(reg.size * 3 / 1048576)} MB`), { code: 'disk_full' });
      let lastErr = null;
      const list = reg.sources || [reg.url, ...(reg.mirrors || [])].map((url) => ({ url, sha256: reg.sha256, size: reg.size, format: /\.7z($|\?)/i.test(url) ? '7z' : 'zip' }));
      for (const src of list) {
        const url = src.url;
        reg.sha256 = src.sha256; reg.size = src.size || reg.size; reg.format = src.format;
        try {
          this.log(id, '下载 ' + url);
          // 1.25.0：网络卡住（长时间收不到数据）时放弃这个来源，换下一个镜像或报错，不再无限等待
          const local = new AbortController();
          const onOuter = () => local.abort();
          signal.addEventListener('abort', onOuter, { once: true });
          let stalled = false, timer = null;
          const kick = () => { clearTimeout(timer); timer = setTimeout(() => { stalled = true; local.abort(); }, stallMs()); };
          const stallErr = () => Object.assign(new Error(`网络长时间没有数据（超过 ${Math.round(stallMs() / 1000)} 秒），已放弃这个下载来源`), { code: 'stalled' });
          kick();
          try {
          let res;
          try { res = await this.fetch(url, { signal: local.signal }); } catch (e) { throw stalled ? stallErr() : e; }
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const total = +res.headers.get('content-length') || reg.size || 0;
          const out = fs.createWriteStream(file);
          const hash = crypto.createHash('sha256');
          let got = 0;
          try {
            for await (const chunk of res.body) {
              if (signal.aborted) throw Object.assign(new Error('已取消'), { code: 'cancelled' });
              kick();
              hash.update(chunk); got += chunk.length;
              if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
              this.progress(id, { stage: 'download', got, total });
            }
          } catch (e) { await new Promise((r) => out.end(r)); throw stalled ? stallErr() : e; }
          clearTimeout(timer);
          await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
          const h = hash.digest('hex');
          if (h !== reg.sha256) throw Object.assign(new Error(`校验失败：文件 SHA256 与后台登记不一致（可能下载不完整或被篡改）`), { code: 'bad_hash' });
          return file;
          } finally { clearTimeout(timer); signal.removeEventListener('abort', onOuter); }
        } catch (e) {
          if (signal.aborted || e.code === 'cancelled') throw Object.assign(new Error('已取消'), { code: 'cancelled' });
          lastErr = e;
          this.log(id, '失败：' + e.message);
          try { fs.unlinkSync(file); } catch { /* ignore */ }
        }
      }
      throw lastErr || new Error('下载失败');
    } catch (e) {
      try { fs.unlinkSync(file); } catch { /* ignore */ }
      throw e;
    }
  }

  /**
   * 1.8.0 基础组件（编译器 + 烧录后端）状态：安装器装的、ZCraft 补装的、手动指定的都算；
   * 返回 { ready, items: [{ id, name, found, version, path, source, supported }] }
   */
  async baseStatus() {
    const items = [];
    for (const id of BASE_COMPONENTS) {
      const c = COMPONENTS[id];
      const supported = !c.platforms || c.platforms.includes(this.plat);
      const d = await this.detect(id).catch((e) => ({ found: false, detail: e.message }));
      items.push({ id, name: c.name, supported, found: !!d.found, version: d.version || '', path: d.path || '', source: d.source || '', detail: d.detail || '' });
    }
    return { ready: items.every((x) => x.found || !x.supported), items, platform: this.plat };
  }

  /**
   * 安装或升级后自动补齐基础组件（14 / 16-E）：缺什么装什么，不需要用户去找下载地址或填路径。
   * 这是安装流程的一部分（安装器失败或从旧版本自动更新上来时补齐），不是首次编译时才触发。
   */
  async ensureBase({ onStatus = () => {} } = {}) {
    if (this.ensuring) return this.ensuring;
    this.ensuring = (async () => {
      const st0 = await this.baseStatus();
      onStatus({ stage: st0.ready ? 'ready' : 'installing', ...st0 });
      if (st0.ready) return st0;
      const errors = [];
      for (const it of st0.items) {
        if (it.found || !it.supported) continue;
        // 1.9.1：自动重试 3 次（间隔 3 秒），仍不成功才报告失败
        let lastErr = null;
        for (let n = 1; n <= 3; n++) {
          try { await this.install(it.id); lastErr = null; break; } catch (e) { lastErr = e; this.log(it.id, `自动补装第 ${n} 次失败：` + e.message); if (n < 3) await new Promise((r) => setTimeout(r, this.retryDelayMs == null ? 3000 : this.retryDelayMs)); }
        }
        if (lastErr) errors.push({ id: it.id, name: it.name, error: lastErr.message });
        onStatus({ stage: 'installing', ...(await this.baseStatus()) });
      }
      const st = await this.baseStatus();
      onStatus({ stage: st.ready ? 'ready' : 'failed', errors, ...st });
      return { ...st, errors };
    })().finally(() => { this.ensuring = null; });
    return this.ensuring;
  }

  /**
   * 安装（含依赖）。只在用户确认后由界面调用。
   * 新版本装到独立目录、验证通过后才写入 state；失败时旧版本保持可用。
   */
  async install(id) {
    if (this.jobs.has(id)) throw new Error('这个组件正在安装');
    const plan = await this.plan(id);
    if (plan.nothing_to_do) return { ok: true, already: true, detected: await this.detect(id) };
    const blocked = plan.steps.find((s) => !s.can_auto);
    if (blocked) throw Object.assign(new Error(`${blocked.name}：${blocked.why}`), { code: 'not_auto', homepage: blocked.homepage });
    const abort = new AbortController();
    this.jobs.set(id, { abort, progress: { stage: 'start' } });
    try {
      for (const s of plan.steps) await this.installOne(s.id, abort.signal);
      const d = await this.detect(id);
      if (!d.found) throw new Error('安装完成后仍检测不到，请查看日志');
      this.progress(id, { stage: 'done' });
      return { ok: true, detected: d };
    } catch (e) {
      this.progress(id, { stage: 'failed', error: e.message });
      this.log(id, '安装失败：' + e.message);
      throw e;
    } finally {
      this.jobs.delete(id);
    }
  }

  async installOne(id, signal) {
    const c = COMPONENTS[id];
    this.log(id, '开始安装');
    if (c.kind === 'pip') return this.pipInstall(id, signal);
    const reg = await this.registration(id);
    const file = await this.download(id, reg, signal);
    const ver = reg.version || 'v' + Date.now();
    const dest = this.managedDir(id, ver);
    // 1.24.0：每次用新的临时目录；上次失败留下的临时目录尽量清理，清不掉（被占用）也不影响这次安装
    const parent = path.dirname(dest);
    fs.mkdirSync(parent, { recursive: true });
    for (const k of fs.readdirSync(parent)) if (k.startsWith(path.basename(dest) + '.staging')) { try { fs.rmSync(path.join(parent, k), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* 下次再清 */ } }
    const staging = dest + '.staging-' + Date.now();
    try {
      this.progress(id, { stage: 'extract' });
      if (reg.format === '7z') await extract7z(file, staging);
      else await require('./unzip').extract(file, staging);
      // xPack 等压缩包里有一层顶级目录：直接把这层目录搬成安装目录。
      // 1.24.0：以前先把顶级目录改名、再逐个移出来，Windows 上杀毒软件扫描刚解压的文件时会报 EPERM；
      // 现在只搬一次，改名被占用时重试，仍然不行就复制（fsretry.moveDir）。
      const kids = fs.readdirSync(staging);
      let root = staging;
      if (kids.length === 1 && fs.statSync(path.join(staging, kids[0])).isDirectory() && !fs.existsSync(path.join(staging, c.detect.managedExe))) root = path.join(staging, kids[0]);
      if (id === 'python') {
        // 嵌入式 Python：打开 site，使 pip 安装的包可以被导入
        for (const f of fs.readdirSync(root).filter((x) => /^python\d+\._pth$/.test(x))) {
          const p = path.join(root, f);
          fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/^#\s*import site/m, 'import site') + (/(^|\n)Lib\\site-packages/.test(fs.readFileSync(p, 'utf8')) ? '' : '\nLib\\site-packages\n'));
        }
      }
      const exe = path.join(root, c.detect.managedExe);
      if (!fs.existsSync(exe)) throw new Error('压缩包内容不正确：找不到 ' + c.detect.managedExe);
      this.progress(id, { stage: 'move' });
      fs.rmSync(dest, { recursive: true, force: true });
      const how = await require('./fsretry').moveDir(root, dest, { log: (l) => this.log(id, l) });
      if (how === 'copy') this.log(id, '已用复制方式完成安装');
      if (root !== staging) { try { fs.rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 留下的空临时目录下次安装前会清理 */ } }
      const st = this.state();
      const old = st[id];
      st[id] = { version: ver, path: path.join(dest, c.detect.managedExe), installed_at: Date.now(), sha256: reg.sha256 };
      this.saveState(st);
      if (old && old.path && !old.path.startsWith(dest)) this.log(id, '旧版本保留在 ' + path.dirname(old.path) + '（可在开发环境中心清理）');
      this.log(id, '安装完成 ' + ver);
    } catch (e) {
      try { fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* 下次安装前再清 */ }
      throw e;
    } finally {
      try { fs.unlinkSync(file); } catch { /* ignore */ }
    }
  }

  /** pip 组件：只装进 ZCraft 管理的 Python，不动系统 Python */
  async pipInstall(id, signal) {
    const c = COMPONENTS[id];
    const py = await this.detect('python');
    if (!py.found || py.source !== 'managed') throw new Error('需要先安装 ZCraft 专用的 Python');
    const reg = await this.registration(id).catch(() => null);
    const index = (reg && reg.pip_index) || (this.getSettings().pipIndex) || 'https://pypi.tuna.tsinghua.edu.cn/simple';
    const pyDir = path.dirname(py.path);
    const run = async (args, timeout) => {
      if (signal.aborted) throw Object.assign(new Error('已取消'), { code: 'cancelled' });
      this.log(id, 'python ' + args.join(' '));
      const r = await this.run(py.path, args, { timeout, cwd: pyDir, env: { ...process.env, PYTHONNOUSERSITE: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1' } });
      this.log(id, (r.out + r.err).slice(-4000));
      return r;
    };
    let r = await run(['-m', 'pip', '--version'], 30000);
    if (!r.ok) {
      const gp = await this.registration('get-pip').catch(() => null);
      if (!gp || gp.incomplete) throw new Error('ZCraft 专用 Python 里没有 pip，且后台没有登记 get-pip（无法自动安装 pip）');
      let f = await this.download('get-pip', gp, signal);
      if (gp.format === 'whl') {
        // pip 的 wheel 可以直接运行自己来安装自己；pip 要求文件名是标准的 wheel 名
        const src = (gp.sources || []).find((x) => x.format === 'whl');
        const w = path.join(path.dirname(f), (src && src.wheel) || 'pip-0-py3-none-any.whl');
        fs.renameSync(f, w); f = w;
        r = await run([path.join(f, 'pip'), 'install', '--no-index', '--no-warn-script-location', f], 600000);
      } else r = await run([f, '-i', index], 600000);
      try { fs.unlinkSync(f); } catch { /* ignore */ }
      if (!r.ok) throw new Error('安装 pip 失败，请查看日志');
    }
    this.progress(id, { stage: 'pip' });
    const spec = reg && reg.version ? `${c.pipPackage}==${reg.version}` : c.pipPackage;
    r = await run(['-m', 'pip', 'install', '--no-warn-script-location', '-i', index, spec], 900000);
    if (!r.ok) throw new Error(`pip 安装 ${c.pipPackage} 失败：${(r.err || r.out).split('\n').filter(Boolean).slice(-2).join(' ')}`);
    this.log(id, '安装完成');
  }

  /** 卸载：只删除 ZCraft 管理的安装，用户自己装的工具不动 */
  async uninstall(id) {
    const st = this.state();
    if (COMPONENTS[id].kind === 'pip') {
      const py = await this.detect('python');
      if (!py.found || py.source !== 'managed') return { ok: false, message: '这不是 ZCraft 安装的组件' };
      const r = await this.run(py.path, ['-m', 'pip', 'uninstall', '-y', COMPONENTS[id].pipPackage], { timeout: 120000 });
      return { ok: r.ok };
    }
    if (!st[id]) return { ok: false, message: '这不是 ZCraft 安装的组件（不会删除你自己安装的工具）' };
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
    delete st[id];
    this.saveState(st);
    return { ok: true };
  }

  /** 用户指定已安装的路径（兼容已有环境） */
  async setCustomPath(id, p) {
    const s = this.getSettings();
    const depsPaths = { ...(s.depsPaths || {}) };
    if (p) {
      if (!fs.existsSync(p)) throw new Error('文件不存在：' + p);
      depsPaths[id] = p;
    } else delete depsPaths[id];
    this.saveSettings({ depsPaths });
    return this.detect(id);
  }

  /** 某个功能需要哪些组件（按芯片生态的真实能力判断，不默认推定 STM32） */
  async neededFor(mcu, capability) {
    const eco = require('./ecosystems').describe(mcu, await this.detectAll(['pyocd', 'openocd', 'arm-gcc', 'keil-mdk', 'keil-c51']));
    const cap = eco.caps[capability];
    if (!cap || cap.status === 'unsupported') return { supported: false, ecosystem: eco.name, reason: cap ? cap.note : '未知能力' };
    return { supported: true, ecosystem: eco.name, missing: cap.missing_deps, ready: !cap.missing_deps.length };
  }
}

module.exports = { BUILTIN_SOURCES, BASE_COMPONENTS, extract7z, sevenZip, DepsManager, COMPONENTS };
