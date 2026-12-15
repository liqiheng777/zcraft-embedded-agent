'use strict';
/**
 * Windows 上改名失败时重试（1.24.0）。
 *
 * Windows Defender、搜索索引、网盘同步等程序会在文件刚写好、刚解压出来时短暂占用它，
 * 这时 rename 会报 EPERM / EACCES / EBUSY。这类错误等一会儿通常就好了，常用的做法（graceful-fs）是重试。
 *   renameSync(a, b)        同步版：最多重试约 3 秒（用于小文件的"先写临时文件再改名"）
 *   rename(a, b, { ms })    异步版：默认最多重试 60 秒（用于解压出来的大目录）
 *   moveDir(src, dest)      目录搬家：先重试改名，仍然失败就复制过去（复制只需要读权限，杀毒扫描时也能读）
 *   install()               在 Windows 上把 fs.renameSync 换成会重试的版本，覆盖程序里所有改名
 */
const fs = require('fs');
const path = require('path');

const RETRY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const origRenameSync = fs.renameSync;
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { const end = Date.now() + ms; while (Date.now() < end) { /* 等待 */ } } };

function renameSync(a, b, ms = 3000) {
  const end = Date.now() + ms;
  let wait = 20;
  for (;;) {
    try { return origRenameSync.call(fs, a, b); } catch (e) {
      if (!RETRY.has(e.code) || Date.now() >= end) throw e;
      sleepSync(wait);
      wait = Math.min(wait * 2, 250);
    }
  }
}

async function rename(a, b, { ms = 60000 } = {}) {
  const end = Date.now() + ms;
  let wait = 50;
  for (;;) {
    try { return await fs.promises.rename(a, b); } catch (e) {
      if (!RETRY.has(e.code) || Date.now() >= end) throw e;
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 1000);
    }
  }
}

/** 把整个目录搬到 dest（dest 不能已存在）。返回 'rename' 或 'copy' */
async function moveDir(src, dest, { ms = 60000, log = () => {} } = {}) {
  try { await rename(src, dest, { ms }); return 'rename'; } catch (e) {
    if (!RETRY.has(e.code)) throw e;
    log(`改名被占用（${e.code}），改为复制：${path.basename(src)}`);
    fs.rmSync(dest, { recursive: true, force: true });
    try { fs.cpSync(src, dest, { recursive: true, errorOnExist: false, force: true }); } catch (e2) {
      fs.rmSync(dest, { recursive: true, force: true });
      throw e2;
    }
    try { fs.rmSync(src, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 删不掉的临时目录下次清理 */ }
    return 'copy';
  }
}

let installed = false;
function install(platform = process.platform) {
  if (installed || platform !== 'win32') return false;
  fs.renameSync = function renameSyncWithRetry(a, b) { return renameSync(a, b); };
  installed = true;
  return true;
}

module.exports = { renameSync, rename, moveDir, install, RETRY, _orig: origRenameSync };
