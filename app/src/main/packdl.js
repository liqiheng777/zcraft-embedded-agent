'use strict';
/**
 * 芯片包下载任务（1.8.0，任务 11）：排队、下载、暂停、继续（断点续传）、取消、校验、安装、失败。
 *
 * 暂停：真正中止网络传输，保留 .part 文件和 .meta.json（地址、ETag、Last-Modified、总大小、已下载字节）。
 * 继续：带 Range: bytes=N- 和 If-Range 请求；只有服务器回 206、Content-Range 起点等于 N、总大小一致时才接着写；
 *   回 200（服务器不支持断点或资源已变化）→ 清空部分文件从头下载，并在状态里写明原因，不把完整文件拼到旧数据后面；
 *   回 416 → 资源已变化，删除部分文件后从头下载。
 * 取消：中止传输，删除部分文件和元数据，不影响已安装的包。
 * 完成：先校验（大小、是 zip、里面的 .pdsc 的厂商 / 包名 / 版本与请求的一致），再解压到临时目录、再整体改名到正式位置；
 *   校验或解压失败不留下"已安装"。
 * 程序重启后：有 .meta.json 的部分文件显示为"已暂停，可继续"，不会自动继续。
 */
const fs = require('fs');
const path = require('path');

const STATES = { queued: '等待中', downloading: '下载中', paused: '已暂停', cancelled: '已取消', verifying: '校验中', installing: '安装中', done: '已完成', failed: '失败' };

/** 下载时多久收不到数据算卡住（毫秒）；测试可以用 ZC_DL_STALL_MS 调短 */
const stallMs = () => Number(process.env.ZC_DL_STALL_MS) || 60000;

class PackDownloads {
  constructor({ dir, installDir, fetchImpl = globalThis.fetch, unzip, onChange = () => {}, maxParallel = 2 }) {
    Object.assign(this, { dir, installDir, fetchImpl, unzip, onChange, maxParallel });
    this.tasks = new Map();
    fs.mkdirSync(dir, { recursive: true });
    this.restore();
  }

  key(p) { return `${p.vendor}.${p.name}.${p.version}`; }
  part(k) { return path.join(this.dir, k + '.pack.part'); }
  meta(k) { return path.join(this.dir, k + '.pack.meta.json'); }

  /** 重启后恢复：有元数据的部分文件 → 已暂停 */
  restore() {
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch { return; }
    for (const n of names) {
      if (!n.endsWith('.pack.meta.json')) continue;
      try {
        const m = JSON.parse(fs.readFileSync(path.join(this.dir, n), 'utf8'));
        const k = n.replace(/\.pack\.meta\.json$/, '');
        const got = fs.existsSync(this.part(k)) ? fs.statSync(this.part(k)).size : 0;
        this.tasks.set(k, { key: k, pack: m.pack, state: 'paused', got, total: m.total || 0, etag: m.etag || '', lastModified: m.lastModified || '', note: '上次没下载完（程序已重启），可以继续', at: m.at || Date.now() });
      } catch { /* ignore broken meta */ }
    }
  }

  list() { return [...this.tasks.values()].map((t) => this.view(t)); }
  view(t) { return { key: t.key, pack: t.pack, state: t.state, label: STATES[t.state], got: t.got, total: t.total, note: t.note || '', error: t.error || '', resumed: !!t.resumed, installedTo: t.installedTo || '', file: t.file || '' }; }
  emit(t) { this.onChange(this.view(t)); }
  set(t, patch) { Object.assign(t, patch); this.emit(t); }
  saveMeta(t) { fs.writeFileSync(this.meta(t.key), JSON.stringify({ pack: t.pack, total: t.total, etag: t.etag, lastModified: t.lastModified, at: Date.now() })); }

  /** 开始（或重复点击时返回同一个任务） */
  start(pack) {
    const k = this.key(pack);
    const t = this.tasks.get(k);
    if (t && ['queued', 'downloading', 'verifying', 'installing'].includes(t.state)) return { ...this.view(t), duplicate: true };
    if (t && t.state === 'paused') return this.resume(k);
    const nt = { key: k, pack, state: 'queued', got: 0, total: 0, etag: '', lastModified: '', at: Date.now() };
    this.tasks.set(k, nt);
    this.emit(nt);
    this.pump();
    return this.view(nt);
  }

  pause(k) {
    const t = this.tasks.get(k);
    if (!t) return { ok: false, message: '没有这个下载任务' };
    if (t.state === 'queued') { this.set(t, { state: 'paused', note: '' }); return { ok: true }; }
    if (t.state !== 'downloading') return { ok: false, message: `当前是"${STATES[t.state]}"，不能暂停` };
    t.wantPause = true;
    if (t.ctrl) t.ctrl.abort();
    return { ok: true };
  }

  resume(k) {
    const t = this.tasks.get(k);
    if (!t) return { ok: false, message: '没有这个下载任务' };
    if (t.state !== 'paused' && t.state !== 'failed') return { ok: false, message: `当前是"${STATES[t.state]}"，不需要继续` };
    this.set(t, { state: 'queued', error: '', note: '' });
    this.pump();
    return this.view(t);
  }

  cancel(k) {
    const t = this.tasks.get(k);
    if (!t) return { ok: false, message: '没有这个下载任务' };
    if (['done', 'cancelled'].includes(t.state)) return { ok: false, message: `已经${STATES[t.state]}` };
    if (['verifying', 'installing'].includes(t.state)) return { ok: false, message: '正在校验 / 安装，马上就好，完成后可以删除' };
    t.wantCancel = true;
    if (t.state === 'downloading' && t.ctrl) { t.ctrl.abort(); return { ok: true }; }
    this.cleanup(t);
    this.set(t, { state: 'cancelled', got: 0, note: '已删除下载了一部分的文件' });
    return { ok: true };
  }

  cleanup(t) {
    for (const f of [this.part(t.key), this.meta(t.key)]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  }

  pump() {
    const running = [...this.tasks.values()].filter((t) => t.state === 'downloading').length;
    const next = [...this.tasks.values()].filter((t) => t.state === 'queued').sort((a, b) => a.at - b.at).slice(0, Math.max(0, this.maxParallel - running));
    for (const t of next) this.run(t).catch(() => {});
  }

  async run(t) {
    t.wantPause = false; t.wantCancel = false;
    const part = this.part(t.key);
    let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    t.ctrl = new AbortController();
    let stallTimer = null, kick = () => {};
    this.set(t, { state: 'downloading', got: have, error: '', note: have ? '' : t.note, resumed: false });
    try {
      const headers = { 'User-Agent': 'ZCraft-Embedded-Assistant' };
      if (have > 0) { headers.Range = `bytes=${have}-`; if (t.etag || t.lastModified) headers['If-Range'] = t.etag || t.lastModified; }
      // 1.25.0：网络卡住（长时间收不到数据）时中断，保留已下载的部分，可以点继续
      const ctrl = t.ctrl;
      t.stalled = false;
      kick = () => { clearTimeout(stallTimer); stallTimer = setTimeout(() => { t.stalled = true; ctrl.abort(); }, stallMs()); };
      kick();
      const res = await this.fetchImpl(t.pack.download, { headers, signal: t.ctrl.signal, redirect: 'follow' });
      if (res.status === 404) throw Object.assign(new Error('服务器上没有这个包（HTTP 404），可能已下架或版本号变了，请重新搜索'), { code: 'E404' });
      if (res.status === 416) {
        // 请求的起点超出了文件大小：资源变化了，部分文件作废
        this.cleanup(t); t.etag = ''; t.lastModified = '';
        t.note = '服务器上的文件已变化，部分文件已作废，重新下载';
        return this.run(t);
      }
      if (!res.ok) throw new Error('下载失败：HTTP ' + res.status);
      const etag = res.headers.get('etag') || '';
      const lm = res.headers.get('last-modified') || '';
      let flags = 'w';
      if (have > 0 && res.status === 206) {
        const cr = res.headers.get('content-range') || '';
        const m = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
        const total = m && m[3] !== '*' ? +m[3] : 0;
        if (!m || +m[1] !== have || (t.total && total && total !== t.total) || (t.etag && etag && etag !== t.etag)) {
          // 返回的片段对不上：不拼接，从头下载
          try { await res.body.cancel(); } catch { /* ignore */ }
          this.cleanup(t); t.etag = ''; t.lastModified = ''; t.total = 0;
          t.note = '断点信息对不上（服务器返回的片段起点或文件大小与本地不一致），已从头重新下载';
          return this.run(t);
        }
        flags = 'a';
        t.total = total || t.total;
        t.resumed = true;
        t.note = `从 ${fmt(have)} 处继续（断点续传）`;
      } else {
        if (have > 0) t.note = res.status === 200 ? '服务器不支持断点续传或文件已变化，已从头重新下载' : t.note;
        have = 0;
        t.total = +res.headers.get('content-length') || 0;
      }
      t.etag = etag; t.lastModified = lm;
      this.saveMeta(t);
      const out = fs.createWriteStream(part, { flags });
      let got = have; let last = 0;
      try {
        for await (const chunk of res.body) {
          kick();
          if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
          got += chunk.length;
          if (Date.now() - last > 150) { last = Date.now(); this.set(t, { got }); }
        }
      } finally { await new Promise((r) => out.end(r)); }
      clearTimeout(stallTimer);
      this.set(t, { got });
      if (t.total && got !== t.total) throw new Error(`下载不完整（${fmt(got)} / ${fmt(t.total)}），可以点继续`);
      t.ctrl = null;
      await this.finish(t);
    } catch (e) {
      clearTimeout(stallTimer);
      t.ctrl = null;
      if (t.stalled && !t.wantCancel && !t.wantPause) e = new Error(`网络长时间没有数据（超过 ${Math.round(stallMs() / 1000)} 秒），已保留下载了一部分的文件，可以点继续`);
      if (t.wantCancel) { this.cleanup(t); this.set(t, { state: 'cancelled', got: 0, note: '已停止下载并删除部分文件' }); }
      else if (t.wantPause) { const got = fs.existsSync(part) ? fs.statSync(part).size : 0; this.set(t, { state: 'paused', got, note: `已暂停，已下载 ${fmt(got)}${t.total ? ' / ' + fmt(t.total) : ''}` }); }
      else {
        const msg = e.code === 'ENOSPC' ? '磁盘空间不足，请清理后点继续' : e.code === 'E404' ? e.message : /fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|network|terminated/i.test(String(e.message) + (e.cause ? e.cause.code : '')) ? '网络连接失败，已保留下载了一部分的文件，可以点继续' : e.message;
        const got = fs.existsSync(part) ? fs.statSync(part).size : 0;
        this.set(t, { state: 'failed', error: msg, got });
      }
    } finally {
      this.pump();
    }
  }

  async finish(t) {
    this.set(t, { state: 'verifying', note: '' });
    const part = this.part(t.key);
    const want = t.pack;
    let pdscName;
    try {
      const entries = this.unzip.list(part);
      pdscName = entries.find((n) => /^[^/]+\.pdsc$/i.test(n) || /^[^/]+\/[^/]+\.pdsc$/i.test(n));
      if (!pdscName) throw new Error('包里没有 .pdsc 描述文件，不是有效的 CMSIS-Pack');
      const pdsc = this.unzip.read(part, pdscName).toString('utf8');
      const vendor = (pdsc.match(/<vendor>\s*([^<]+?)\s*<\/vendor>/) || [])[1];
      const name = (pdsc.match(/<name>\s*([^<]+?)\s*<\/name>/) || [])[1];
      const ver = (pdsc.match(/<release\s+[^>]*version="([^"]+)"/) || [])[1];
      if (vendor !== want.vendor || name !== want.name) throw new Error(`包内容是 ${vendor}.${name}，与要下载的 ${want.vendor}.${want.name} 不一致`);
      if (ver && ver !== want.version) throw new Error(`包内最新版本是 ${ver}，与要下载的 ${want.version} 不一致（服务器上的版本可能变了，请重新搜索）`);
      for (const n of entries) if (n.includes('..') || path.isAbsolute(n) || /^[a-z]:/i.test(n)) throw new Error('包里有不安全的路径：' + n);
    } catch (e) {
      this.cleanup(t);
      this.set(t, { state: 'failed', error: '校验失败：' + e.message + '。已删除下载的文件，旧的芯片包不受影响。' });
      return;
    }
    this.set(t, { state: 'installing' });
    const dest = path.join(this.installDir, `${want.vendor}.${want.name}`, want.version);
    const tmp = dest + '.tmp-' + process.pid;
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      this.unzip.extract(part, tmp);
      if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(tmp, dest);
      const file = path.join(this.dir, t.key + '.pack');
      fs.renameSync(part, file);
      try { fs.unlinkSync(this.meta(t.key)); } catch { /* ignore */ }
      this.set(t, { state: 'done', installedTo: dest, file, note: '已校验并解压' });
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      this.set(t, { state: 'failed', error: (e.code === 'ENOSPC' ? '磁盘空间不足' : '解压失败：' + e.message) + '，没有安装，旧的芯片包不受影响' });
    }
  }
}

function fmt(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB'; }

/* ---------- 官方索引解析 ---------- */
function parsePidx(xml) {
  const out = [];
  const re = /<pdsc\s+([^>]+?)\/?>/g;
  let m;
  while ((m = re.exec(xml))) {
    const a = {};
    m[1].replace(/(\w+)="([^"]*)"/g, (_, k, v) => { a[k] = v; return ''; });
    if (a.vendor && a.name && a.url) {
      const base = a.url.replace(/\/?$/, '/');
      out.push({ vendor: a.vendor, name: a.name, version: a.version || '', url: a.url, deprecated: a.deprecated || '', replacement: a.replacement || '',
        file: `${a.vendor}.${a.name}.${a.version}.pack`, pdsc: base + `${a.vendor}.${a.name}.pdsc`, download: base + `${a.vendor}.${a.name}.${a.version}.pack`, source: 'Keil / Arm 官方 CMSIS-Pack 索引' });
    }
  }
  return out;
}

/** 解析 .pdsc：说明、适用芯片系列 / 型号、依赖包、发布日期 */
function parsePdsc(xml) {
  const desc = (xml.match(/<package[^>]*>[\s\S]*?<description>([\s\S]*?)<\/description>/) || [])[1] || '';
  const families = [...xml.matchAll(/<family\s+[^>]*Dfamily="([^"]+)"/g)].map((x) => x[1]);
  const subs = [...xml.matchAll(/<subFamily\s+[^>]*DsubFamily="([^"]+)"/g)].map((x) => x[1]);
  const devices = [...new Set([...xml.matchAll(/<device\s+[^>]*Dname="([^"]+)"/g)].map((x) => x[1]))];
  const req = [...(((xml.match(/<requirements>([\s\S]*?)<\/requirements>/) || [])[1] || '').matchAll(/<package\s+([^>]+?)\/?>/g))].map((x) => {
    const a = {}; x[1].replace(/(\w+)="([^"]*)"/g, (_, k, v) => { a[k] = v; return ''; });
    return `${a.vendor}.${a.name}${a.version ? ' ' + a.version : ''}`;
  });
  const rel = xml.match(/<release\s+[^>]*version="([^"]+)"[^>]*?(?:date="([^"]+)")?/);
  return { description: desc.replace(/\s+/g, ' ').trim().slice(0, 400), families, subFamilies: subs, devices, deviceCount: devices.length, requires: req, latest: rel ? rel[1] : '', date: rel ? rel[2] || '' : '' };
}

/** 搜索：厂商、包名、版本、芯片型号（STM32F103C8 → 也匹配 STM32F1）；结果标明来源 */
function searchIndex(list, keyword, detailCache = new Map()) {
  const raw = String(keyword || '').trim().toLowerCase();
  const words = raw.split(/\s+/).filter(Boolean);
  if (!words.length) return list.filter((p) => /DFP$/.test(p.name) && !p.deprecated).slice(0, 60);
  const scored = [];
  for (const p of list) {
    const hay = `${p.vendor} ${p.name} ${p.version}`.toLowerCase();
    const det = detailCache.get(p.vendor + '.' + p.name);
    const devHay = det ? (det.devices.join(' ') + ' ' + det.subFamilies.join(' ') + ' ' + det.families.join(' ')).toLowerCase() : '';
    let ok = true; let s = 0;
    for (const w of words) {
      const fam = w.replace(/^(stm32[a-z]\d)\d*.*$/, '$1').replace(/^(gd32[a-z]\d)\d*.*$/, '$1').replace(/^(at32[a-z]\d)\d*.*$/, '$1').replace(/^(nrf5\d)\d*.*$/, '$1');
      if (hay.includes(w)) s += 10;
      else if (devHay.includes(w)) s += 8;
      else if (fam !== w && hay.includes(fam)) s += 5;
      else { ok = false; break; }
    }
    if (!ok) continue;
    if (/DFP$/.test(p.name)) s += 3;
    if (p.deprecated) s -= 20;
    scored.push([s, p]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, 80).map((x) => x[1]);
}

/** 不同生态的资源类型：芯片包只适用于 Arm Cortex-M（CMSIS-Pack），其他生态说明对应的资源 */
function ecosystemNote(keyword) {
  const k = String(keyword || '').toLowerCase();
  if (/stc|^8051|^51|c51|at89|stc8|stc15|stc12|stc89/.test(k)) return 'STC / 8051 单片机不使用 CMSIS-Pack 芯片包：Keil C51 自带 8051 器件库，STC 型号的头文件和器件数据来自 STC-ISP 工具里的"添加型号和头文件到 Keil"。ZCraft 资料库里已有 STC 常用型号资料。';
  if (/esp32|esp8266|esp-idf|esp/.test(k)) return 'ESP32 / ESP8266 不使用 CMSIS-Pack 芯片包：对应的开发资源是乐鑫 ESP-IDF 或 Arduino-ESP32 核心，需要按乐鑫的安装方式准备。ZCraft 资料库里已有 ESP32 常用型号资料。';
  if (/avr|atmega|arduino/.test(k)) return 'Arduino / AVR 一般使用 Arduino 核心和库（可以在"开源库"里搜索），不是 CMSIS-Pack。';
  return '';
}

module.exports = { PackDownloads, parsePidx, parsePdsc, searchIndex, ecosystemNote, STATES };
