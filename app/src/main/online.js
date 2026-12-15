'use strict';
/**
 * 在线资源：只使用官方开放的索引接口
 *  - Keil 官方 Pack 索引（芯片包）
 *  - Arduino 官方库索引（传感器 / 模块驱动库）
 *  - GitHub 开源仓库搜索（显示开源协议）
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { shell } = require('electron');
const AdmZip = require('adm-zip');
const store = require('./store');

const UA = { 'User-Agent': 'ZCraft-Embedded-Assistant' };
const DAY = 24 * 3600 * 1000;

async function fetchBuf(url, { timeout = 30000, headers = {} } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { headers: { ...UA, ...headers }, signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(t);
  }
}

function cachePath(name) {
  return path.join(store.P.cache, name);
}

async function cached(name, maxAge, loader) {
  const f = cachePath(name);
  try {
    const st = fs.statSync(f);
    if (Date.now() - st.mtimeMs < maxAge) return fs.readFileSync(f);
  } catch { /* no cache */ }
  try {
    const buf = await loader();
    fs.writeFileSync(f, buf);
    return buf;
  } catch (e) {
    if (fs.existsSync(f)) return fs.readFileSync(f);   // 网络失败时用旧缓存
    throw e;
  }
}

/* ======================= 芯片包（CMSIS-Pack 官方索引） ======================= */
const packdl = require('./packdl');
// 官方索引地址：Keil 网站和 Arm 的 CDN（同一份索引），依次尝试
const PIDX_URLS = ['https://www.keil.com/pack/index.pidx', 'https://keilpack.azureedge.net/pack/index.pidx'];
let packList = null;
let packSource = '';
const packDetails = new Map();   // vendor.name → parsePdsc 结果 + size
async function loadPacks() {
  if (packList) return packList;
  let lastErr;
  for (const u of PIDX_URLS) {
    try {
      const buf = await cached('keil_index.pidx', 7 * DAY, () => fetchBuf(u, { timeout: 40000 }));
      packList = packdl.parsePidx(buf.toString('utf8'));
      if (packList.length) { packSource = u; return packList; }
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('索引为空');
}

async function searchPacks(keyword) {
  const list = await loadPacks();
  return { items: packdl.searchIndex(list, keyword, packDetails).map((p) => ({ ...p, detail: packDetails.get(p.vendor + '.' + p.name) || null })), source: packSource, total: list.length, note: packdl.ecosystemNote(keyword) };
}

/** 一个包的详细信息：说明、适用芯片、依赖（来自它的 .pdsc），大小（HEAD 请求） */
async function packDetail(p) {
  const k = p.vendor + '.' + p.name;
  if (packDetails.has(k) && packDetails.get(k).version === p.version) return packDetails.get(k);
  const xml = (await cached(`pdsc_${k}.pdsc`, 7 * DAY, () => fetchBuf(p.pdsc, { timeout: 30000 }))).toString('utf8');
  const d = { ...packdl.parsePdsc(xml), version: p.version, size: 0 };
  try {
    const h = await fetch(p.download, { method: 'HEAD', headers: UA, redirect: 'follow' });
    d.size = +h.headers.get('content-length') || 0;
    d.rangeSupported = /bytes/i.test(h.headers.get('accept-ranges') || '');
  } catch { /* 大小未知 */ }
  packDetails.set(k, d);
  return d;
}

let downloads = null;
function packDownloads(onChange) {
  if (downloads) return downloads;
  const zipAdapter = {
    list: (f) => new AdmZip(f).getEntries().map((e) => e.entryName),
    read: (f, n) => new AdmZip(f).readFile(n),
    extract: (f, dest) => new AdmZip(f).extractAllTo(dest, true),
  };
  downloads = new packdl.PackDownloads({ dir: path.join(store.P.cache, 'packs'), installDir: path.join(store.P.root, 'packs'), unzip: zipAdapter, onChange });
  return downloads;
}

/** 已下载并校验的包交给 Keil Pack Installer（装了 Keil 才有用） */
async function openInKeil(file) {
  const err = await shell.openPath(file);
  return { opened: !err, message: err ? '无法自动打开：' + err + '（需要安装 Keil MDK）。文件在 ' + file : '已调起 Keil Pack Installer' };
}

async function installPack(pack, onProgress) {
  // 1.7.1 及以前的接口：保留给 AI 工具使用，内部改走下载任务
  const dl = packDownloads(() => {});
  dl.start(pack);
  const k = dl.key(pack);
  for (;;) {
    await new Promise((r) => setTimeout(r, 300));
    const t = dl.tasks.get(k);
    if (onProgress) onProgress(t.got, t.total);
    if (t.state === 'done') return { file: t.file, installedTo: t.installedTo, ...(await openInKeil(t.file)) };
    if (['failed', 'cancelled', 'paused'].includes(t.state)) throw new Error(t.error || t.note || packdl.STATES[t.state]);
  }
}

/* ======================= Arduino 官方库索引 ======================= */
let arduinoLibs = null;
async function loadArduino() {
  if (arduinoLibs) return arduinoLibs;
  const gz = await cached('arduino_library_index.json.gz', 7 * DAY,
    () => fetchBuf('https://downloads.arduino.cc/libraries/library_index.json.gz', { timeout: 90000 }));
  const json = JSON.parse(zlib.gunzipSync(gz).toString('utf8'));
  const latest = new Map();
  for (const l of json.libraries || []) {
    const prev = latest.get(l.name);
    if (!prev || cmpVer(l.version, prev.version) > 0) latest.set(l.name, l);
  }
  arduinoLibs = [...latest.values()].map((l) => ({
    source: 'Arduino 官方库', name: l.name, version: l.version, author: l.author || '',
    desc: l.sentence || '', detail: l.paragraph || '', category: l.category || '',
    website: l.website || '', download: l.url, size: l.size || 0, license: '见库内 LICENSE',
  }));
  return arduinoLibs;
}

function cmpVer(a, b) {
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

async function searchArduino(keyword) {
  const libs = await loadArduino();
  const words = String(keyword).toLowerCase().split(/\s+/).filter(Boolean);
  const scored = [];
  for (const l of libs) {
    const name = l.name.toLowerCase();
    const hay = `${name} ${l.desc} ${l.author}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    let s = 0;
    for (const w of words) if (name.includes(w)) s += 10;
    if (/adafruit|sparkfun|arduino|dfrobot|seeed/i.test(l.author)) s += 3;
    scored.push([s, l]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, 30).map((x) => x[1]);
}

/* ======================= GitHub 开源仓库 ======================= */
async function searchGithub(keyword) {
  const q = encodeURIComponent(`${keyword} in:name,description,readme`);
  const url = `https://api.github.com/search/repositories?q=${q}+language:C&sort=stars&order=desc&per_page=20`;
  const buf = await fetchBuf(url, { timeout: 20000, headers: { Accept: 'application/vnd.github+json' } });
  const json = JSON.parse(buf.toString('utf8'));
  return (json.items || []).map((r) => ({
    source: 'GitHub', name: r.full_name, version: r.default_branch, author: r.owner && r.owner.login,
    desc: r.description || '', stars: r.stargazers_count, updated: r.pushed_at,
    website: r.html_url, download: `https://api.github.com/repos/${r.full_name}/zipball`,
    license: (r.license && (r.license.spdx_id !== 'NOASSERTION' ? r.license.spdx_id : r.license.name)) || '未声明（使用前请确认授权）',
  }));
}

async function searchLibraries(keyword) {
  const results = await Promise.allSettled([searchArduino(keyword), searchGithub(keyword)]);
  const items = [];
  const errors = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') items.push(...r.value);
    else errors.push((i === 0 ? 'Arduino 库索引' : 'GitHub') + '：' + (r.reason && r.reason.message));
  });
  return { items, errors };
}

/* ======================= 下载 ======================= */
async function downloadWithProgress(url, dest, onProgress) {
  const res = await fetch(url, { headers: UA, redirect: 'follow' });
  if (!res.ok) throw new Error('下载失败：HTTP ' + res.status);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    got += value.length;
    if (onProgress) onProgress(got, total);
  }
  const buf = Buffer.concat(chunks);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  return dest;
}

/** 下载开源库 zip 并解压到工程目录 third_party/<名称> */
async function installLibrary(item, projectDir, onProgress) {
  const safe = String(item.name).replace(/[^\w.\-]+/g, '_');
  const tmp = path.join(store.P.cache, 'libs', safe + '.zip');
  await downloadWithProgress(item.download, tmp, onProgress);
  const target = path.join(projectDir, 'third_party', safe);
  fs.mkdirSync(target, { recursive: true });
  const zip = new AdmZip(tmp);
  const entries = zip.getEntries();
  // 去掉压缩包里多余的一层根目录
  const roots = new Set(entries.map((e) => e.entryName.split('/')[0]));
  const strip = roots.size === 1 ? [...roots][0] + '/' : '';
  for (const e of entries) {
    if (e.isDirectory) continue;
    const rel = strip && e.entryName.startsWith(strip) ? e.entryName.slice(strip.length) : e.entryName;
    const out = path.resolve(target, rel);
    if (!out.startsWith(path.resolve(target) + path.sep)) continue;   // 防止压缩包路径穿越
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, e.getData());
  }
  return { dir: target, files: entries.filter((e) => !e.isDirectory).length, license: item.license };
}

module.exports = { packDetail, packDownloads, openInKeil, searchPacks, searchLibraries, searchArduino, searchGithub, installPack, installLibrary };
