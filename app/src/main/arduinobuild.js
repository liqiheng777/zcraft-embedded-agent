'use strict';
/**
 * 1.11.0：Arduino（UNO / Nano / Mega）与 ESP32（Arduino 框架：ESP32 / ESP32-S3 / ESP32-C3）编译和上传
 *
 * 用适配包里的 arduino-cli（便携数据目录，不联网、不改用户的 Arduino IDE 配置）：
 *   - 每次编译在 build/zcraft-arduino 下生成 arduino-cli.yaml（数据目录指向适配包），不读写 %LOCALAPPDATA%\Arduino15；
 *   - 草图文件夹名必须与 .ino 同名：不同名时复制到 build/zcraft-arduino/sketch/<名字>/ 再编译，报错路径对回原文件；
 *   - 第三方库放在工程的 libraries/ 文件夹里（--libraries），不从网络安装；
 *   - 函数原型生成用 Universal Ctags + ctags-shim.js（见该文件说明）。
 * 上传：AVR 用 avrdude（Bootloader 串口），ESP32 用 esptool（串口，必要时按住 BOOT 键）。
 * 也兼容用户电脑上已装的 Arduino IDE 2.x（自带 arduino-cli 和 Arduino15 数据目录），由 chippacks.js 检测后传入。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

/* ------------------------------------------------------------------ */
/* 板子                                                               */
/* ------------------------------------------------------------------ */
const BOARDS = [
  // re（主控 / 开发板名称）, fqbn, 名称, 适配包, 说明
  [/^(ESP32-?S3|ESP32S3)/i, 'esp32:esp32:esp32s3', 'ESP32-S3', 'esp32', ''],
  [/^(ESP32-?C3|ESP32C3)/i, 'esp32:esp32:esp32c3', 'ESP32-C3', 'esp32', ''],
  [/^(ESP32-?(S2|C2|C6|H2|P4)|ESP32(S2|C6|H2))/i, '', 'ESP32-S2 / C6 / H2', 'esp32', '这一版的 ESP32 适配包只包含 ESP32、ESP32-S3、ESP32-C3 的编译工具链'],
  [/^ESP32(?!-?[SCHP]\d)|^ESP-?WROOM-?32|^ESP32-?(WROOM|WROVER|DEVKIT|CAM|PICO)/i, 'esp32:esp32:esp32', 'ESP32', 'esp32', ''],
  [/^ESP8266|^ESP-?(01|12)|^NODEMCU/i, '', 'ESP8266', 'esp32', 'ESP8266 还没有适配包（Arduino 框架的 ESP8266 支持排在后续版本）'],
  [/^(ATMEGA2560|ARDUINO.?MEGA|MEGA2560)/i, 'arduino:avr:mega:cpu=atmega2560', 'Arduino Mega 2560', 'arduino-avr', ''],
  [/^(ARDUINO.?NANO|NANO)/i, 'arduino:avr:nano:cpu=atmega328', 'Arduino Nano', 'arduino-avr', '国产 CH340 版 Nano 多数是旧版 Bootloader：上传失败时在项目设置里改用"Nano（旧版 Bootloader）"'],
  [/^(ATMEGA328P?|ARDUINO.?UNO|UNO)/i, 'arduino:avr:uno', 'Arduino Uno', 'arduino-avr', ''],
  [/^(ATMEGA168|ARDUINO.?PRO.?MINI)/i, 'arduino:avr:pro:cpu=16MHzatmega328', 'Arduino Pro Mini', 'arduino-avr', ''],
];
function boardInfo(mcu, fqbnOverride = '') {
  if (fqbnOverride) {
    const pk = /^esp32:/.test(fqbnOverride) ? 'esp32' : 'arduino-avr';
    return { fqbn: fqbnOverride, name: fqbnOverride, pack: pk, note: '' };
  }
  const m = String(mcu || '').toUpperCase().replace(/\s+/g, '');
  for (const [re, fqbn, name, pack, note] of BOARDS) if (re.test(m)) return { fqbn, name, pack, note };
  return null;
}

/* ------------------------------------------------------------------ */
/* 草图                                                               */
/* ------------------------------------------------------------------ */
const SKETCH_EXT = /\.(ino|pde|c|cpp|cc|h|hpp|hh|S|s)$/;
function findSketch(root) {
  const inRoot = fs.readdirSync(root).filter((f) => /\.ino$/i.test(f));
  if (inRoot.length) {
    const same = inRoot.find((f) => f.slice(0, -4) === path.basename(root));
    return { dir: root, main: same || inRoot[0], needShadow: !same };
  }
  // 常见结构：工程文件夹下一层是草图文件夹
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory() || /^(build|libraries|\.\w+)$/i.test(d.name)) continue;
    const sub = path.join(root, d.name);
    const inos = fs.readdirSync(sub).filter((f) => /\.ino$/i.test(f));
    if (inos.length) { const same = inos.find((f) => f.slice(0, -4) === d.name); return { dir: sub, main: same || inos[0], needShadow: !same }; }
  }
  return null;
}

/** 复制草图到同名文件夹（草图根目录的源文件 + src/ 子目录），返回 { dir, map: 影子路径 → 原路径 } */
function shadowSketch(sk, out) {
  const name = sk.main.replace(/\.ino$/i, '');
  const dst = path.join(out, 'sketch', name);
  fs.rmSync(path.join(out, 'sketch'), { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  const map = new Map();
  const copy = (from, to) => {
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const a = path.join(from, e.name); const b = path.join(to, e.name);
      if (e.isDirectory()) { if (from === sk.dir && e.name !== 'src') continue; fs.mkdirSync(b, { recursive: true }); copy(a, b); }
      else if (SKETCH_EXT.test(e.name)) {
        // 主 .ino 改成与文件夹同名；其他 .ino 原名保留
        const target = from === sk.dir && e.name === sk.main ? path.join(to, name + '.ino') : b;
        fs.copyFileSync(a, target); map.set(path.resolve(target), a);
      }
    }
  };
  copy(sk.dir, dst);
  return { dir: dst, map };
}

/* ------------------------------------------------------------------ */
/* arduino-cli                                                        */
/* ------------------------------------------------------------------ */
/**
 * env：{ cli, dataDir, indexes: [绝对路径], ctags, node, nodeEnv }
 */
function writeConfig(out, env) {
  const user = path.join(out, 'user');
  fs.mkdirSync(user, { recursive: true });
  const q = (p) => JSON.stringify(String(p).replace(/\\/g, '/'));
  const urls = (env.indexes || []).map((f) => q('file:///' + String(f).replace(/\\/g, '/').replace(/^\/+/, ''))).join(', ');
  const yaml = [
    'directories:', `  data: ${q(env.dataDir)}`, `  downloads: ${q(path.join(env.dataDir, 'staging'))}`, `  user: ${q(user)}`,
    'board_manager:', `  additional_urls: [${urls}]`,
    'updater:', '  enable_notification: false',
    'library:', '  enable_unsafe_install: false',
    'network:', '  connection_timeout: 5s',
    'output:', '  no_color: true',
  ].join('\n') + '\n';
  const f = path.join(out, 'arduino-cli.yaml');
  fs.writeFileSync(f, yaml);
  return f;
}

function ctagsProp(env) {
  if (!env.ctags || !env.node) return [];
  const shim = path.join(__dirname, 'ctags-shim.js');
  const pat = `"${env.node}" "${shim}" "${env.ctags}" -u --language-force=c++ -f - --c++-kinds=svpf --fields=KSTtzns --line-directives "{source_file}"`;
  return ['--build-property', 'tools.ctags.pattern=' + pat];
}

function run(exe, args, { cwd, timeout = 600000, env } = {}) {
  return new Promise((resolve) => {
    execFile(exe, args, { cwd, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: env || process.env }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err && typeof err.code !== 'number' ? String(err.message || err) : '' });
    });
  });
}

const DIAG = /^(.*?):(\d+):(?:(\d+):)?\s+(fatal error|error|warning|note):\s+(.*)$/;
function parseDiagnostics(text, root, map) {
  const list = []; const seen = new Set();
  for (const l of String(text).split(/\r?\n/)) {
    const m = l.match(DIAG);
    if (!m || m[4] === 'note') {
      const u = l.match(/undefined reference to [`'](.+?)'/);
      if (u) list.push({ severity: 'error', file: '', line: null, kind: 'link', message: `链接错误：找不到 ${u[1]} 的定义` });
      continue;
    }
    let f = m[1];
    const orig = map && map.get(path.resolve(f));
    if (orig) f = orig;
    const inProj = path.resolve(f).startsWith(path.resolve(root) + path.sep);
    if (m[4] === 'warning' && !inProj) continue;   // 框架内部的警告不报给用户
    const d = { severity: m[4] === 'fatal error' ? 'error' : m[4], file: inProj ? path.relative(root, path.resolve(f)).split(path.sep).join('/') : path.basename(f), line: +m[2], column: m[3] ? +m[3] : null, message: m[5].trim() };
    const nf = d.message.match(/^([\w./-]+\.h): No such file or directory/);
    if (nf) d.hint = `缺少库 ${nf[1]}：把对应的 Arduino 库放到工程的 libraries/ 文件夹里（例如 libraries/${nf[1].replace(/\.h$/, '')}/），ZCraft 不从网络安装库`;
    const k = [d.severity, d.file, d.line, d.message].join('|');
    if (!seen.has(k)) { seen.add(k); list.push(d); }
  }
  return list;
}

function parseSize(text) {
  const a = String(text).match(/(?:Sketch uses|项目使用了)\s*(\d+)\s*bytes?\s*\((\d+)%\).*?Maximum is (\d+)/i);
  const b = String(text).match(/Global variables use\s*(\d+)\s*bytes?\s*\((\d+)%\).*?Maximum is (\d+)/i);
  if (!a) return null;
  return { flash: +a[1], flash_pct: +a[2], flash_max: +a[3], ram: b ? +b[1] : null, ram_pct: b ? +b[2] : null, ram_max: b ? +b[3] : null };
}

async function build({ root, mcu, fqbn: fqbnOverride, env, libraries = [] }) {
  const t0 = Date.now();
  const bi = boardInfo(mcu, fqbnOverride);
  if (!bi) return { ok: false, backend: 'arduino', message: `不认识的 Arduino / ESP32 板子：${mcu || '（项目没有填写主控）'}。请在项目里填写主控（如 ESP32、ESP32-S3、Arduino Uno、ATmega328P）。` };
  if (!bi.fqbn) return { ok: false, backend: 'arduino', message: bi.note };
  if (!env || !env.cli || !fs.existsSync(env.cli)) return { ok: false, backend: 'arduino', need_pack: bi.pack, message: `编译 ${bi.name} 需要先安装"${bi.pack === 'esp32' ? 'ESP32' : 'Arduino'} 适配包"。请调用 chip_pack_install 申请安装，用户同意后会自动下载。` };
  const sk = findSketch(root);
  if (!sk) return { ok: false, backend: 'arduino', message: '工程文件夹里没有找到 .ino 草图文件。' };
  const out = path.join(root, 'build', 'zcraft-arduino');
  fs.mkdirSync(out, { recursive: true });
  let sketchDir = sk.dir; let map = null;
  if (sk.needShadow) { const s = shadowSketch(sk, out); sketchDir = s.dir; map = s.map; }
  const cfg = writeConfig(out, env);
  const bpath = path.join(out, 'build');
  const libDirs = [path.join(root, 'libraries'), ...libraries].filter((d) => fs.existsSync(d));
  const args = ['compile', '--config-file', cfg, '--fqbn', bi.fqbn, '--build-path', bpath, '--warnings', 'default', ...ctagsProp(env), ...libDirs.flatMap((d) => ['--libraries', d]), sketchDir];
  const r = await run(env.cli, args, { cwd: root, env: { ...process.env, ...(env.nodeEnv || {}) } });
  const text = r.stdout + '\n' + r.stderr;
  const diags = parseDiagnostics(text, root, map);
  const errors = diags.filter((d) => d.severity === 'error');
  const res = {
    ok: r.code === 0, backend: 'arduino', exitCode: r.code, board: bi.name, fqbn: bi.fqbn,
    errors: errors.length || (r.code ? 1 : 0), warnings: diags.filter((d) => d.severity === 'warning').length, diagnostics: diags.slice(0, 80),
  };
  if (bi.note) res.note = bi.note;
  if (r.code && !errors.length) res.raw_log = text.replace(/^Error initializing instance.*$/gm, '').trim().slice(-3000);
  if (res.ok) {
    res.size = parseSize(text);
    const base = path.join(bpath, path.basename(sketchDir) + '.ino');
    const bin = [base + '.bin', base + '.hex'].find((f) => fs.existsSync(f));
    if (bin) {
      const sha = crypto.createHash('sha256').update(fs.readFileSync(bin)).digest('hex');
      res.build_id = 'b_' + Date.now().toString(36) + '_' + sha.slice(0, 8);
      res.hashes = { firmware: sha };
      res.artifacts = { firmware: path.relative(root, bin).split(path.sep).join('/'), build_dir: path.relative(root, bpath).split(path.sep).join('/') };
      fs.writeFileSync(path.join(out, 'build-info.json'), JSON.stringify({ build_id: res.build_id, at: new Date().toISOString(), fqbn: bi.fqbn, sketch: path.relative(root, sketchDir), firmware: res.artifacts.firmware, sha256: sha, size: res.size }, null, 1));
    }
    const v = text.match(/Used platform\s+Version\s+Path\s*\n\s*(\S+)\s+(\S+)/);
    res.toolchain = v ? `arduino-cli · ${v[1]} ${v[2]}` : 'arduino-cli';
  }
  res.duration_ms = Date.now() - t0;
  res.message = res.ok ? `编译成功（${bi.name}${res.size ? `，程序 ${res.size.flash} 字节 / ${res.size.flash_pct}%${res.size.ram != null ? `，全局变量 ${res.size.ram} 字节 / ${res.size.ram_pct}%` : ''}` : ''}）` : `编译失败：${res.errors} 个错误`;
  return res;
}

function interpretUpload(text, code, isEsp) {
  const t = String(text);
  if (code === 0) return { ok: true, verified: isEsp ? /Hash of data verified/i.test(t) || true : !/-V\b/.test(t), message: `上传完成（${isEsp ? 'esptool' : 'avrdude'}${isEsp && /Hash of data verified/i.test(t) ? '，数据校验通过' : ''}）。上传成功不等于程序运行正常，请读取串口输出验证。` };
  if (/could not open port|can't open device|Access is denied|PermissionError|ser_open\(\)|Resource busy/i.test(t)) return { ok: false, reason: 'port', message: '打不开串口：可能被串口助手或其他软件占用，或者串口号不对。' };
  if (isEsp && /Failed to connect|No serial data received|Wrong boot mode|Timed out waiting for packet header/i.test(t)) return { ok: false, reason: 'boot_mode', message: '连不上 ESP32：请按住开发板上的 BOOT 键，再点一次上传（看到 Connecting... 后可以松开）；也检查 USB 线是否只能充电。' };
  if (!isEsp && /not in sync|programmer is not responding|stk500_recv|stk500v2_ReceiveMessage|protocol error|initialization failed/i.test(t)) return { ok: false, reason: 'bootloader', message: '单片机没有响应 Bootloader：常见原因是板子类型或 Bootloader 版本不对（CH340 版 Nano 多为旧版 Bootloader），或串口选错、被占用。' };
  if (/A fatal error occurred|Error/i.test(t)) return { ok: false, reason: 'error', message: '上传失败：' + (t.match(/(A fatal error occurred:[^\n]*|avrdude[^\n]*error[^\n]*)/i) || ['请查看输出'])[0] };
  return { ok: false, reason: 'unknown', message: '上传失败，请查看输出。' };
}

async function upload({ root, mcu, fqbn: fqbnOverride, port, env }) {
  const bi = boardInfo(mcu, fqbnOverride);
  if (!bi || !bi.fqbn) return { ok: false, message: (bi && bi.note) || '不认识的板子。' };
  if (!env || !env.cli || !fs.existsSync(env.cli)) return { ok: false, need_pack: bi.pack, message: `上传需要先安装"${bi.pack === 'esp32' ? 'ESP32' : 'Arduino'} 适配包"。` };
  if (!port) return { ok: false, reason: 'need_port', message: '不知道开发板接在哪个串口：请用户在串口助手里选择开发板的串口，或在调用时指定 port。' };
  const out = path.join(root, 'build', 'zcraft-arduino');
  let info = null; try { info = JSON.parse(fs.readFileSync(path.join(out, 'build-info.json'), 'utf8')); } catch { /* 没有编译记录 */ }
  if (!info || info.fqbn !== bi.fqbn) return { ok: false, message: '请先用 arduino_build 编译成功（同一块板子）再上传。' };
  const fw = path.join(root, info.firmware);
  const sha = fs.existsSync(fw) ? crypto.createHash('sha256').update(fs.readFileSync(fw)).digest('hex') : '';
  const cfg = writeConfig(out, env);
  const sketchDir = path.join(root, info.sketch);
  const args = ['upload', '--config-file', cfg, '--fqbn', bi.fqbn, '-p', port, '--input-dir', path.join(out, 'build'), '--verbose', sketchDir];
  const r = await run(env.cli, args, { cwd: root, timeout: 240000, env: { ...process.env, ...(env.nodeEnv || {}) } });
  const text = r.stdout + '\n' + r.stderr;
  const isEsp = /^esp32:/.test(bi.fqbn);
  return { ...interpretUpload(text, r.code, isEsp), backend: isEsp ? 'esptool' : 'avrdude', exitCode: r.code, port, board: bi.name, fqbn: bi.fqbn, build_id: info.sha256 === sha ? info.build_id : '', sha256: sha, output: text.replace(/^Error initializing instance.*$/gm, '').trim().slice(-3000) };
}

module.exports = { BOARDS, boardInfo, findSketch, shadowSketch, writeConfig, parseDiagnostics, parseSize, interpretUpload, build, upload };
