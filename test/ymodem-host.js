'use strict';
// 1.30.0：用 lrzsz 的 sz --ymodem 当上位机，测 Bootloader 生成器的 YMODEM 接收代码（在电脑上，不需要板子）。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const available = () => spawnSync('sz', ['--version']).status === 0 && spawnSync('cc', ['--version']).status === 0;

/** 把生成结果里的 zc_ymodem.c 和测试桩一起编译成电脑上的程序 */
function build(gen, { unit, eraseUnit }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ym-'));
  for (const f of ['zc_boot_cfg.h', 'zc_flash.h', 'zc_ymodem.h', 'zc_ymodem.c']) fs.writeFileSync(path.join(dir, f), gen.files['zc_boot/boot/' + f]);
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'ymodem_harness.c'), path.join(dir, 'harness.c'));
  const exe = path.join(dir, 'rx');
  const r = spawnSync('cc', ['-std=c99', '-D_POSIX_C_SOURCE=200809L', '-O1', '-Wall', '-Wextra', '-Werror', '-fsanitize=address,undefined', '-DZC_YM_PACKET_TIMEOUT_MS=400u', `-DUNIT=${unit}`, `-DERASE_UNIT=${eraseUnit}u`, '-I' + dir, path.join(dir, 'zc_ymodem.c'), path.join(dir, 'harness.c'), '-o', exe], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return { dir, exe };
}

/**
 * 跑一次传输：sz 发 file，接收程序收。opts.noise：接收端按概率改坏字节；opts.cutAfter：sz 发了这么多字节后断开（模拟掉电 / 拔线）
 * 返回 { result, size, writes, bad, head, image }
 */
function run(b, file, { noise = 0, cutAfter = 0, timeoutMs = 60000, k128 = false } = {}) {
  return new Promise((resolve) => {
    const out = path.join(b.dir, 'img-' + Math.random().toString(36).slice(2) + '.bin');
    const rx = spawn(b.exe, [out, String(noise)], { stdio: ['pipe', 'pipe', 'pipe'] });
    const sz = spawn('sz', ['--ymodem', ...(k128 ? [] : ['-k']), '-q', path.basename(file)], { cwd: path.dirname(file), stdio: ['pipe', 'pipe', 'ignore'] });
    let sent = 0, cut = false, err = '';
    rx.stdout.on('data', (d) => { try { sz.stdin.write(d); } catch { /* sz 已退出 */ } });
    sz.stdout.on('data', (d) => {
      if (cut) return;
      if (cutAfter && sent + d.length >= cutAfter) { cut = true; try { rx.stdin.write(d.subarray(0, cutAfter - sent)); } catch { /* */ } sz.kill('SIGKILL'); return; }
      sent += d.length;
      try { rx.stdin.write(d); } catch { /* */ }
    });
    sz.stdin.on('error', () => {});
    rx.stdin.on('error', () => {});
    rx.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { rx.kill('SIGKILL'); sz.kill('SIGKILL'); }, timeoutMs);
    rx.on('exit', () => {
      clearTimeout(timer);
      try { sz.kill('SIGKILL'); } catch { /* */ }
      const m = /RESULT (-?\d+) SIZE (\d+) WRITES (\d+) BAD (\d+) HEAD (\w+)/.exec(err);
      const image = fs.existsSync(out) ? fs.readFileSync(out) : null;
      resolve(m ? { result: +m[1], size: +m[2], writes: +m[3], bad: +m[4], head: m[5], image, stderr: err } : { result: null, stderr: err, image });
    });
  });
}

/** 造一个"像真的"App 镜像：栈顶在 RAM 里，复位向量在 App 区 */
function fakeApp(file, size, { appAddr, ramTop }) {
  const buf = Buffer.alloc(size);
  let x = 0x12345678;
  for (let i = 0; i < size; i++) { x = (x * 1103515245 + 12345) >>> 0; buf[i] = x >>> 24; }
  buf.writeUInt32LE(ramTop, 0);
  buf.writeUInt32LE(appAddr + 0x101, 4);
  fs.writeFileSync(file, buf);
  return buf;
}

module.exports = { available, build, run, fakeApp };
