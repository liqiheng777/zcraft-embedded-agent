'use strict';
/**
 * 最小 ZIP 解压（只用 Node 自带 zlib）：用于客户端自动更新程序包。
 * 支持"存储"和"Deflate"两种压缩方式，不支持 ZIP64、加密；拒绝跳出目标目录的路径。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function readEntries(buf) {
  // 从末尾找"中央目录结束"记录
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP 文件');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (off === 0xffffffff) throw new Error('不支持 ZIP64');
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('ZIP 目录损坏');
    const method = buf.readUInt16LE(off + 10);
    const flags = buf.readUInt16LE(off + 8);
    const crc = buf.readUInt32LE(off + 16);
    const csize = buf.readUInt32LE(off + 20);
    const usize = buf.readUInt32LE(off + 24);
    const nlen = buf.readUInt16LE(off + 28);
    const elen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const raw = buf.slice(off + 46, off + 46 + nlen);
    // 没有 UTF-8 标志时（例如 Linux 上 Info-ZIP 打的包）先按 UTF-8 解码，不合法再按 latin1
    let name = raw.toString('utf8');
    if (!(flags & 0x800) && name.includes('\ufffd')) name = raw.toString('latin1');
    entries.push({ name, method, flags, crc, csize, usize, local });
    off += 46 + nlen + elen + clen;
  }
  return entries;
}

function crc32(buf) {
  let c;
  const table = crc32.t || (crc32.t = Array.from({ length: 256 }, (_, n) => {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  }));
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** 解压到 dest；返回写出的文件数 */
function extract(zipFile, dest) {
  const buf = fs.readFileSync(zipFile);
  const root = path.resolve(dest);
  let files = 0;
  for (const e of readEntries(buf)) {
    if (e.flags & 1) throw new Error('不支持加密的 ZIP');
    const name = e.name.replace(/\\/g, '/');
    if (!name || name.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(name) || /^[a-zA-Z]:/.test(name)) throw new Error('ZIP 中有不安全的路径：' + name);
    const out = path.resolve(root, name);
    if (out !== root && !out.startsWith(root + path.sep)) throw new Error('ZIP 中有不安全的路径：' + name);
    if (name.endsWith('/')) { fs.mkdirSync(out, { recursive: true }); continue; }
    const lh = e.local;
    if (buf.readUInt32LE(lh) !== 0x04034b50) throw new Error('ZIP 文件头损坏：' + name);
    const start = lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28);
    const raw = buf.slice(start, start + e.csize);
    let data;
    if (e.method === 0) data = raw;
    else if (e.method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`不支持的压缩方式 ${e.method}：${name}`);
    if (data.length !== e.usize || crc32(data) !== e.crc) throw new Error('文件校验失败：' + name);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
    files++;
  }
  return files;
}

module.exports = { extract, readEntries, crc32 };
