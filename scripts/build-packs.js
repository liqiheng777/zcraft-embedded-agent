'use strict';
/**
 * 1.11.0：生成芯片适配包（按需下载的那部分）。
 * 用法：node scripts/build-packs.js <源码目录> <输出目录> [包名…]
 *   源码目录里需要：cmsis_device_f0/f4/g0、stm32f0xx/f4xx/g0xx_hal_driver（git clone 自 STMicroelectronics）、
 *   gd32spl（CommunityGD32Cores/gd32-pio-spl-package）；平台相关的包（c51 / arduino-avr / esp32）由 build-packs-tools.js 生成。
 * 每个包：<输出>/<id>/（目录）+ <输出>/zcraft-pack-<id>-<版本>.7z，并打印大小和 SHA256（登记到客户端 chippacks.js 和后台）。
 * 原样复制官方文件，不修改；pack.json 记录来源仓库、提交、许可。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const [SRC, OUT, ...ONLY] = process.argv.slice(2);
if (!SRC || !OUT) { console.error('用法：node scripts/build-packs.js <源码目录> <输出目录> [包名…]'); process.exit(1); }
const F1 = path.join(__dirname, '..', 'app', 'src', 'packs', 'stm32f1');
const git = (d) => execFileSync('git', ['-C', d, 'rev-parse', 'HEAD']).toString().trim();
const ver = (d) => { try { return (fs.readFileSync(path.join(d, 'Release_Notes.html'), 'utf8').match(/V\d+\.\d+\.\d+/) || [''])[0]; } catch { return ''; } };
function cp(from, to, filter = () => true) {
  const st = fs.statSync(from);
  if (st.isDirectory()) { for (const f of fs.readdirSync(from)) if (filter(f, path.join(from, f))) cp(path.join(from, f), path.join(to, f), filter); return; }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const seven = path.join(__dirname, '..', 'app', 'src', 'vendor', '7zip', 'linux-x64', '7za');

function stPack(id, dev, hal, name) {
  const d = path.join(OUT, id);
  fs.rmSync(d, { recursive: true, force: true });
  cp(path.join(F1, 'CMSIS'), path.join(d, 'CMSIS'));
  cp(path.join(SRC, dev, 'Include'), path.join(d, 'Device', 'Include'));
  cp(path.join(SRC, dev, 'Source', 'Templates', 'gcc'), path.join(d, 'Device', 'Source', 'gcc'), (f) => /\.s$/i.test(f));
  for (const f of fs.readdirSync(path.join(SRC, dev, 'Source', 'Templates'))) if (/^system_.*\.c$/.test(f)) cp(path.join(SRC, dev, 'Source', 'Templates', f), path.join(d, 'Device', 'Source', f));
  cp(path.join(SRC, dev, 'LICENSE.md'), path.join(d, 'Device', 'LICENSE.md'));
  cp(path.join(SRC, hal, 'Inc'), path.join(d, 'HAL', 'Inc'));
  cp(path.join(SRC, hal, 'Src'), path.join(d, 'HAL', 'Src'));
  cp(path.join(SRC, hal, 'LICENSE.md'), path.join(d, 'HAL', 'LICENSE.md'));
  const f1 = JSON.parse(fs.readFileSync(path.join(F1, 'pack.json'), 'utf8'));
  const pj = {
    id, name, kind: 'arm-device', note: '供 ZCraft 内置 GCC 编译路线使用。原样取自官方仓库，未修改源文件。',
    components: [
      f1.components[0],
      { name: `${name} CMSIS 设备包（头文件、GCC 启动文件、system 文件）`, version: ver(path.join(SRC, dev)), source: 'https://github.com/STMicroelectronics/' + dev, commit: git(path.join(SRC, dev)), license: 'Apache-2.0', path: 'Device' },
      { name: `${name} HAL / LL 驱动`, version: ver(path.join(SRC, hal)), source: 'https://github.com/STMicroelectronics/' + hal, commit: git(path.join(SRC, hal)), license: 'BSD-3-Clause', path: 'HAL' },
    ],
  };
  fs.writeFileSync(path.join(d, 'pack.json'), JSON.stringify(pj, null, 2));
  return d;
}

function gdPack() {
  const d = path.join(OUT, 'gd32');
  fs.rmSync(d, { recursive: true, force: true });
  const G = path.join(SRC, 'gd32spl', 'gd32');
  cp(path.join(G, 'cmsis', 'cores', 'gd32'), path.join(d, 'CMSIS', 'Core'));
  for (const v of ['gd32f10x', 'gd32f30x', 'gd32f4xx']) {
    cp(path.join(G, 'cmsis', 'variants', v), path.join(d, v, 'CMSIS'));
    cp(path.join(G, 'spl', 'variants', v, 'inc'), path.join(d, v, 'SPL', 'inc'));
    cp(path.join(G, 'spl', 'variants', v, 'src'), path.join(d, v, 'SPL', 'src'));
  }
  for (const f of fs.readdirSync(path.join(G, 'cmsis', 'startup_files'))) if (/gd32f(10x|30x|405|407|450)/.test(f)) cp(path.join(G, 'cmsis', 'startup_files', f), path.join(d, 'startup', f));
  fs.writeFileSync(path.join(d, 'pack.json'), JSON.stringify({
    id: 'gd32', name: 'GD32F10x / F30x / F4xx', kind: 'arm-device', note: '兆易创新 GD32 标准外设库（SPL）、CMSIS 设备头文件和 GCC 启动文件，取自 CommunityGD32Cores 整理的官方固件库，未修改源文件。',
    components: [{ name: 'GD32 SPL / CMSIS / GCC 启动文件', version: 'framework-spl-gd32 2.10000.0', source: 'https://github.com/CommunityGD32Cores/gd32-pio-spl-package', commit: git(path.join(SRC, 'gd32spl')), license: 'BSD-3-Clause（GigaDevice，见各源文件头）', path: '.' }],
  }, null, 2));
  return d;
}

function pack7z(id, dir, version) {
  const f = path.join(OUT, `zcraft-pack-${id}-${version}.7z`);
  fs.rmSync(f, { force: true });
  execFileSync(seven, ['a', '-t7z', '-mx=9', '-bd', f, '.'], { cwd: dir, stdio: 'ignore' });
  const st = fs.statSync(f);
  const unpacked = Number(execFileSync('du', ['-sb', dir]).toString().split(/\s/)[0]);
  const rec = { id, version, file: path.basename(f), size: st.size, sha256: sha(f), unpacked };
  console.log(JSON.stringify(rec));
  addToManifest(OUT, rec);
}

/** <output>/packs.json lists every generated pack; ZCraft reads it from the pack source to verify files */
function addToManifest(out, rec) {
  const mf = path.join(out, 'packs.json');
  let m = {};
  try { m = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch { /* new */ }
  m[rec.id] = { file: rec.file, version: rec.version, size: rec.size, sha256: rec.sha256 };
  fs.writeFileSync(mf, JSON.stringify(m, null, 2) + '\n');
}

fs.mkdirSync(OUT, { recursive: true });
const want = (id) => !ONLY.length || ONLY.includes(id);
const V = '1.11.0';
if (want('stm32f0')) pack7z('stm32f0', stPack('stm32f0', 'cmsis_device_f0', 'stm32f0xx_hal_driver', 'STM32F0'), V);
if (want('stm32f4')) pack7z('stm32f4', stPack('stm32f4', 'cmsis_device_f4', 'stm32f4xx_hal_driver', 'STM32F4'), V);
if (want('stm32g0')) pack7z('stm32g0', stPack('stm32g0', 'cmsis_device_g0', 'stm32g0xx_hal_driver', 'STM32G0'), V);
if (want('gd32')) pack7z('gd32', gdPack(), V);
