'use strict';
/**
 * 1.11.0：芯片适配包（按需安装）
 *
 * 安装 ZCraft 时只预装 STM32F1 需要的东西（内置 GCC + OpenOCD + STM32F1 芯片包）。用户开发其他芯片时：
 *   1. 先检测电脑上已有的工具：Keil C51（51 编译）、Arduino IDE 2.x（自带 arduino-cli 和已装的开发板支持）；
 *   2. 没有可用工具时，AI 调用 chip_pack_install → 弹出授权卡片，写明适配包内容和大小 → 用户同意后自动下载、校验 SHA256、解压；
 *   3. 装好后这个芯片就能编译、下载、串口验证，参与 AI 自动调试闭环。
 * 适配包装在 <用户数据>/packs/<id>/<版本>/，新版本校验通过后才替换旧版本；可以在「设置 → 芯片适配包」里查看、提前安装或卸载。
 * 不依赖 Electron（目录、下载器由调用方传入），便于单元测试。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const V = '1.11.0';
/** 适配包登记（大小、SHA256 由 scripts/build-packs*.js 生成；后台 components.ini 里登记同名 pack-<id> 时以后台为准） */
const PACKS = {
  stm32f0: { name: 'STM32F0 适配包', chips: 'STM32F030 / F031 / F042 / F051 / F070 / F072 / F091 等', kind: 'arm', platform: 'any', marker: 'pack.json', size: 606762, sha256: '244232dd37cfe7027877da6a59af3556ce447f061810da0242608958db149e84', unpacked: 18223520, contents: 'ST 官方 CMSIS 设备头文件、GCC 启动文件、HAL / LL 库（编译器和 OpenOCD 用 ZCraft 内置的）' },
  stm32f4: { name: 'STM32F4 适配包', chips: 'STM32F401 / F405 / F407 / F411 / F412 / F429 / F446 等', kind: 'arm', platform: 'any', marker: 'pack.json', size: 978183, sha256: '38546953ccf3efe64bb0d991b6d829caaf6bd353d3c919fe025111663a0e444f', unpacked: 37969086, contents: 'ST 官方 CMSIS 设备头文件、GCC 启动文件、HAL / LL 库' },
  stm32g0: { name: 'STM32G0 适配包', chips: 'STM32G030 / G031 / G070 / G071 / G0B1 等', kind: 'arm', platform: 'any', marker: 'pack.json', size: 760264, sha256: '5f87605a7350d02e8d7d28e621736f3145dfec0ff0600dc1a23791be42554aae', unpacked: 18725140, contents: 'ST 官方 CMSIS 设备头文件、GCC 启动文件、HAL / LL 库' },
  gd32: { name: 'GD32 适配包', chips: 'GD32F10x / F30x / F4xx', kind: 'arm', platform: 'any', marker: 'pack.json', size: 272050, sha256: '83ff1b7b18f0928315aa646698bc10d9299730e005c4a50b5384b4ba22da2226', unpacked: 6068786, contents: 'GD32 标准外设库、CMSIS 设备头文件、GCC 启动文件' },
  c51: { name: '51 单片机适配包', chips: 'STC89 / STC12 / STC15 / STC8 系列（AT89 只支持编译）', kind: 'c51', platform: 'win32-x64', marker: 'sdcc/bin/sdcc.exe', size: 18856576, sha256: '9a5bc53e6f305f40f38dc06fe5e4acab910ff19214e18e2bbb70d5e1442867e6', unpacked: 109736578, contents: 'SDCC 编译器（兼容 Keil C51 写法）、stcgal 串口下载工具和它需要的 Python 运行环境' },
  'arduino-avr': { name: 'Arduino 适配包', chips: 'Arduino Uno / Nano / Mega 2560 / Pro Mini（ATmega328P / 2560）', kind: 'arduino', platform: 'win32-x64', marker: 'arduino-cli.exe', size: 60891023, sha256: 'e3fc33d1fffefd210407d76bfe58881950c08058f0b803aed723496971c2c367', unpacked: 761390613, contents: 'arduino-cli、Arduino AVR 开发板支持 1.8.6、AVR GCC 编译器、avrdude 下载工具' },
  // 1.13.0：在线调试用的 GDB（OpenOCD 已内置）。不是芯片包，但同样按需安装：第一次开始在线调试时经用户同意自动安装
  debug: { name: '调试工具包', chips: 'STM32 / GD32 在线调试（断点、单步、变量、崩溃定位），ST-Link / DAP-Link / J-Link', kind: 'tool', platform: 'win32-x64', ver: '1.13.0', marker: 'bin/arm-none-eabi-gdb.exe', size: 4198680, sha256: 'b2282c40e0a7728dc49251a40fe7402d1085703a005e560f06ddc7c419052142', unpacked: 15043089, contents: 'GNU Arm GDB 15.2（arm-none-eabi-gdb，取自 xPack 官方发布）及运行库' },
  examples: { name: '官方例程库', chips: 'STM32F0 / F1 / F4 / G0（ST 官方 HAL 和 LL 例程）', kind: 'data', platform: 'any', ver: '1.15.0', marker: 'examples/index.json', size: 458847, sha256: 'fbae732e87b480f2ecbd35e73cbfabde3674da239658af189820d603ce2064f5', unpacked: 24669312, contents: 'ST 官方 STM32Cube 固件包里的基础例程 455 个（GPIO、串口、定时器、ADC、I2C、SPI、DMA、中断、低功耗、RTC、看门狗等），BSD-3-Clause 许可' },
  esp32: { name: 'ESP32 适配包', chips: 'ESP32 / ESP32-S3 / ESP32-C3（Arduino 框架）', kind: 'arduino', platform: 'win32-x64', marker: 'arduino-cli.exe', size: 292772698, sha256: '2df1bc248dc3ae8d5872a8fcb8166e686e9eb874b405d228a53742ca15e9bff0', unpacked: 2669114981, contents: 'arduino-cli、ESP32 Arduino 开发板支持 3.0.7、Xtensa / RISC-V 编译器、esptool 下载工具' },
};

/** 型号 → 需要哪个适配包（null 表示内置支持或不需要） */
function packFor(mcu) {
  const m = String(mcu || '').trim();
  if (!m) return { pack: null, reason: 'no_mcu' };
  if (require('./gccbuild').chipInfo(m)) return { pack: null, builtin: true, family: 'STM32F1' };
  const arm = require('./armchips').familyOf(m);
  if (arm) return { pack: arm.f.pack, family: arm.f.name };
  if (require('./c51build').chipInfo(m)) return { pack: 'c51', family: '51 单片机' };
  const b = require('./arduinobuild').boardInfo(m);
  if (b) return b.fqbn ? { pack: b.pack, family: b.name } : { pack: null, unsupported: true, family: b.name, reason: b.note };
  return { pack: null, unsupported: true, reason: '这个芯片还没有适配包：可以正常对话、写代码和用串口验证；编译和下载请在芯片官方的开发环境里完成' };
}

function findOnPath(env, name) {
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const d of String((env && (env.PATH || env.Path)) || '').split(sep)) {
    if (!d) continue;
    const f = path.join(d.replace(/^"|"$/g, ''), name);
    try { if (fs.statSync(f).isFile()) return f; } catch { /* 没有 */ }
  }
  return '';
}

class ChipPacks {
  /**
   * dir：<用户数据>/packs；deps：DepsManager（复用它的下载 + SHA256 校验）；serverUrl：() => 适配包下载地址（设置里的 packSource，可以自建；为空时提示用户）
   * appInc：ZCraft 提供的 51 兼容头文件目录；platform：'win32-x64' 等
   */
  constructor({ dir, deps, serverUrl, getManifest = async () => ({}), platform = `${process.platform}-${process.arch}`, home = os.homedir(), env = process.env, findKeilC51 = async () => '' }) {
    this.dir = dir;
    this.deps = deps;
    this.serverUrl = serverUrl;
    this.getManifest = getManifest;
    this.plat = platform;
    this.home = home;
    this.env = env;
    this.findKeilC51 = findKeilC51;
    this.jobs = new Map();
    this.onProgress = null;
    this.appInc = path.join(__dirname, '..', 'packs', 'c51-include');
  }

  stateFile() { return path.join(this.dir, 'state.json'); }
  state() { try { return JSON.parse(fs.readFileSync(this.stateFile(), 'utf8')); } catch { return {}; } }
  saveState(s) { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(this.stateFile(), JSON.stringify(s, null, 1)); }

  /** 已安装的适配包目录（开发 / 测试时可用 ZCRAFT_PACKS_DIR 指向现成的包） */
  installedDir(id) {
    const dev = this.env.ZCRAFT_PACKS_DIR && path.join(this.env.ZCRAFT_PACKS_DIR, id);
    if (dev && fs.existsSync(dev)) return dev;
    const st = this.state()[id];
    if (st && st.dir && fs.existsSync(path.join(st.dir, PACKS[id].marker.replace(/\.exe$/, process.platform === 'win32' ? '.exe' : '')))) return st.dir;
    if (st && st.dir && fs.existsSync(st.dir) && PACKS[id].kind === 'arm') return st.dir;
    return '';
  }

  /** 电脑上已有的工具（不需要下载适配包也能用的部分） */
  async detectExisting(id) {
    if (id === 'c51') {
      const uv4 = await this.findKeilC51().catch(() => '');
      return uv4 ? { source: 'keil-c51', detail: 'Keil C51：' + uv4, covers: ['build'] } : null;
    }
    if (id === 'arduino-avr' || id === 'esp32') {
      const ide = this.arduinoIde();
      if (!ide) return null;
      const core = id === 'esp32' ? path.join(ide.dataDir, 'packages', 'esp32', 'hardware', 'esp32') : path.join(ide.dataDir, 'packages', 'arduino', 'hardware', 'avr');
      if (!fs.existsSync(core) || !fs.readdirSync(core).length) return null;
      return { source: 'arduino-ide', detail: `Arduino IDE（${ide.cli}），已安装 ${id === 'esp32' ? 'ESP32' : 'Arduino AVR'} 开发板支持 ${fs.readdirSync(core).sort().pop()}`, covers: ['build', 'flash'], env: { cli: ide.cli, dataDir: ide.dataDir, indexes: [] } };
    }
    if (id === 'debug') {
      const gdb = findOnPath(this.env, /^win32/.test(this.plat) ? 'arm-none-eabi-gdb.exe' : 'arm-none-eabi-gdb');
      return gdb ? { source: 'path', detail: '电脑上已有 GDB：' + gdb, covers: ['debug'], env: { gdb } } : null;
    }
    return null;
  }

  /** 1.13.0：GDB 路径（已安装的调试工具包优先，其次电脑上已有的） */
  async gdbPath() {
    const dir = this.installedDir('debug');
    if (dir) {
      const f = path.join(dir, 'bin', process.platform === 'win32' ? 'arm-none-eabi-gdb.exe' : 'arm-none-eabi-gdb');
      if (fs.existsSync(f)) return f;
    }
    const ex = await this.detectExisting('debug');
    return ex ? ex.env.gdb : '';
  }

  /** Arduino IDE 2.x：自带的 arduino-cli 和 Arduino15 数据目录 */
  arduinoIde() {
    if (!/^win32/.test(this.plat)) return null;
    const local = this.env.LOCALAPPDATA || path.join(this.home, 'AppData', 'Local');
    const cands = [
      path.join(local, 'Programs', 'Arduino IDE', 'resources', 'app', 'lib', 'backend', 'resources', 'arduino-cli.exe'),
      path.join(this.env.ProgramFiles || 'C:\\Program Files', 'Arduino IDE', 'resources', 'app', 'lib', 'backend', 'resources', 'arduino-cli.exe'),
    ];
    const cli = cands.find((f) => fs.existsSync(f));
    const dataDir = path.join(local, 'Arduino15');
    return cli && fs.existsSync(dataDir) ? { cli, dataDir } : null;
  }

  /** 下载来源：后台登记（components.ini 的 pack-<id>）优先，其次内置登记 */
  async registration(id) {
    const p = PACKS[id];
    const m = await this.getManifest().catch(() => ({}));
    const e = m && m.components && m.components['pack-' + id];
    const entry = e ? ((e.platforms && e.platforms[this.plat]) || e) : null;
    const ver = (p && p.ver) || V;
    if (entry && entry.url && /^[0-9a-f]{64}$/i.test(entry.sha256 || '')) return { version: e.version || ver, sources: [entry.url, ...(entry.mirrors || [])].map((url) => ({ url, sha256: entry.sha256.toLowerCase(), size: +entry.size || 0, format: '7z' })), size: +entry.size || 0, sha256: entry.sha256.toLowerCase() };
    const base = String((this.serverUrl && this.serverUrl()) || '').trim();
    if (!base) return null;   // 没有配置适配包来源：由调用方提示用户（scripts/build-packs.js 可以从官方源码自己生成适配包）
    // 来源里的 packs.json（生成脚本写的清单）优先：自己生成的包 SHA256 和内置登记的不一样
    const own = (await this.sourceManifest(base).catch(() => null) || {})[id];
    if (own && own.file && /^[0-9a-f]{64}$/i.test(own.sha256 || '')) {
      const sha256 = own.sha256.toLowerCase();
      if (!/^https?:\/\//i.test(base)) return { version: own.version || ver, localFile: path.join(base, path.basename(own.file)), sources: [], size: +own.size || 0, sha256 };
      return { version: own.version || ver, sources: [{ url: base.replace(/\/?$/, '/') + encodeURIComponent(path.basename(own.file)), sha256, size: +own.size || 0, format: '7z' }], size: +own.size || 0, sha256 };
    }
    if (!p.sha256) return null;
    const file = `zcraft-pack-${id}-${ver}${p.platform === 'any' ? '' : '-' + p.platform}.7z`;
    // 适配包来源可以是网址（自建的下载服务器 / GitHub Release），也可以是本机文件夹（自己用脚本生成的 .7z 放在里面）
    if (!/^https?:\/\//i.test(base)) return { version: ver, localFile: path.join(base, file), sources: [], size: p.size, sha256: p.sha256 };
    return { version: ver, sources: [{ url: base.replace(/\/?$/, '/') + file, sha256: p.sha256, size: p.size, format: '7z' }], size: p.size, sha256: p.sha256 };
  }

  /** 适配包来源里的清单 packs.json：{ "<id>": { file, sha256, size, version } }；没有时返回 null。缓存 1 分钟 */
  async sourceManifest(base) {
    const now = Date.now();
    if (this._srcMan && this._srcMan.base === base && now - this._srcMan.at < 60000) return this._srcMan.data;
    let data = null;
    try {
      if (/^https?:\/\//i.test(base)) {
        const r = await fetch(base.replace(/\/?$/, '/') + 'packs.json', { signal: AbortSignal.timeout(8000) });
        if (r.ok) data = await r.json();
      } else {
        const f = path.join(base, 'packs.json');
        if (fs.existsSync(f)) data = JSON.parse(fs.readFileSync(f, 'utf8'));
      }
    } catch { data = null; }
    this._srcMan = { base, at: now, data };
    return data;
  }

  async info(id) {
    const p = PACKS[id];
    if (!p) throw new Error('未知的适配包：' + id);
    const dir = this.installedDir(id);
    const st = this.state()[id] || null;
    const reg = await this.registration(id);
    const platformOk = p.platform === 'any' || p.platform === this.plat;
    return {
      id, name: p.name, chips: p.chips, contents: p.contents, kind: p.kind,
      size: (reg && reg.size) || p.size, unpacked: p.unpacked,
      installed: dir ? { dir, version: (st && st.version) || 'dev', at: st && st.installed_at } : null,
      existing: await this.detectExisting(id),
      can_install: platformOk && !!reg, why_not: !platformOk ? `这个适配包目前只提供 ${p.platform} 版本` : !reg ? '后台还没有登记这个适配包的下载地址' : '',
      installing: this.jobs.has(id),
    };
  }

  async list() { const out = []; for (const id of Object.keys(PACKS)) out.push(await this.info(id)); return out; }

  /** 某个型号能否编译 / 下载，以及需要做什么 */
  async statusFor(mcu) {
    const f = packFor(mcu);
    if (!f.pack) return { ...f, ready: !!f.builtin };
    const i = await this.info(f.pack);
    const existingFull = i.existing && i.existing.covers.includes('flash');
    return { ...f, ready: !!i.installed || !!existingFull, build_ready: !!i.installed || !!i.existing, flash_ready: !!i.installed || !!existingFull, pack_info: i };
  }

  progress(id, p) { const j = this.jobs.get(id); if (j) j.progress = p; if (this.onProgress) { try { this.onProgress({ id, ...p }); } catch { /* ignore */ } } }
  cancel(id) { const j = this.jobs.get(id); if (j) { j.abort.abort(); return true; } return false; }

  /** 下载 → 校验 → 解压到临时目录 → 检查内容 → 替换旧版本 */
  async install(id) {
    const p = PACKS[id];
    if (!p) throw new Error('未知的适配包：' + id);
    if (this.jobs.has(id)) throw new Error('这个适配包正在安装');
    const reg = await this.registration(id);
    if (!reg) throw new Error(`${p.name}：还没有配置适配包来源。在「设置 → 开发环境 → 芯片适配包来源」填写下载地址或本机文件夹（可以用 scripts/build-packs.js 从官方源码生成适配包）`);
    if (p.platform !== 'any' && p.platform !== this.plat) throw new Error(`${p.name}目前只提供 ${p.platform} 版本`);
    const abort = new AbortController();
    this.jobs.set(id, { abort, progress: { stage: 'start' } });
    const dest = path.join(this.dir, id, reg.version);
    const staging = dest + '.staging';
    let file = '';
    try {
      const st = await fs.promises.statfs(this.dir).catch(() => null);
      const need = (p.unpacked || reg.size * 3) + reg.size;
      if (st && st.bavail * st.bsize < need) throw Object.assign(new Error(`磁盘空间不足：安装${p.name}需要约 ${Math.ceil(need / 1048576)} MB`), { code: 'disk_full' });
      // 复用 DepsManager 的下载（多来源、SHA256 校验、取消、进度）
      const prevHook = this.deps.onProgress;
      this.deps.onProgress = (x) => { if (x.id === 'pack-' + id) this.progress(id, { stage: x.stage, got: x.got, total: x.total }); };
      this.deps.jobs.set('pack-' + id, { abort, progress: {} });
      if (reg.localFile) {
        if (!fs.existsSync(reg.localFile)) throw new Error(`没有找到适配包文件：${reg.localFile}`);
        const h = require('crypto').createHash('sha256').update(fs.readFileSync(reg.localFile)).digest('hex');
        if (h !== reg.sha256) throw new Error(`适配包文件校验不一致（SHA256 应为 ${reg.sha256}），请用对应版本的脚本重新生成`);
        file = reg.localFile;
        this.deps.onProgress = prevHook; this.deps.jobs.delete('pack-' + id);
      } else {
        try { file = await this.deps.download('pack-' + id, { ...reg }, abort.signal); } finally { this.deps.onProgress = prevHook; this.deps.jobs.delete('pack-' + id); }
      }
      this.progress(id, { stage: 'extract' });
      fs.rmSync(staging, { recursive: true, force: true });
      await require('./deps').extract7z(file, staging);
      const marker = path.join(staging, p.marker);
      if (!fs.existsSync(marker)) throw new Error('适配包内容不正确：找不到 ' + p.marker);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(staging, dest);
      const s = this.state();
      const old = s[id];
      s[id] = { version: reg.version, dir: dest, installed_at: Date.now(), sha256: reg.sha256 };
      this.saveState(s);
      if (old && old.dir && old.dir !== dest) fs.rmSync(old.dir, { recursive: true, force: true });
      this.progress(id, { stage: 'done' });
      return { ok: true, id, version: reg.version, dir: dest };
    } catch (e) {
      fs.rmSync(staging, { recursive: true, force: true });
      this.progress(id, { stage: 'failed', error: e.message });
      throw e;
    } finally {
      if (file && !reg.localFile) { try { fs.unlinkSync(file); } catch { /* ignore */ } }
      this.jobs.delete(id);
    }
  }

  uninstall(id) {
    const s = this.state();
    if (!s[id]) return { ok: false, message: '这个适配包没有安装' };
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
    delete s[id];
    this.saveState(s);
    return { ok: true };
  }

  /* ---------- 各类工具的运行环境 ---------- */
  armPackDir(packId) { return this.installedDir(packId); }

  c51Env() {
    const d = this.installedDir('c51');
    if (!d) return null;
    const win = process.platform === 'win32';
    return {
      sdccDir: path.join(d, 'sdcc'),
      python: win ? path.join(d, 'python', 'python.exe') : (fs.existsSync(path.join(d, 'python', 'bin', 'python3')) ? path.join(d, 'python', 'bin', 'python3') : 'python3'),
      pylib: path.join(d, 'pylib'),
      incDir: this.appInc,
    };
  }

  /** Arduino / ESP32：适配包优先，其次用户已装的 Arduino IDE */
  async arduinoEnv(packId) {
    const d = this.installedDir(packId);
    const nodeEnv = process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {};
    if (d) {
      const win = process.platform === 'win32';
      const idx = path.join(d, 'index');
      return {
        cli: path.join(d, win ? 'arduino-cli.exe' : 'arduino-cli'), dataDir: path.join(d, 'data'),
        indexes: fs.existsSync(idx) ? fs.readdirSync(idx).filter((f) => /\.json$/.test(f)).map((f) => path.join(idx, f)) : [],
        ctags: path.join(d, 'ctags', win ? 'ctags.exe' : 'ctags'), node: process.execPath, nodeEnv, source: 'pack',
      };
    }
    const ex = await this.detectExisting(packId);
    if (ex && ex.env) return { ...ex.env, source: 'arduino-ide' };
    return null;
  }
}

module.exports = { ChipPacks, PACKS, packFor, VERSION: V };
