'use strict';
/**
 * 1.21.0：对话里上传文件（不只是图片）。
 *   - 文件复制到这个对话的工作目录下的「附件」文件夹（没有确认工作目录时放到默认工作区的「附件」里）；
 *   - PDF / Word / Excel / PowerPoint：提取文字和表格，另存为同名 .txt，AI 直接读文字，原文件也保留；
 *   - 压缩包（zip / 7z / tar / gz，有 7-Zip 时也支持 rar）：自动解压到同名文件夹；
 *   - 音频（wav / mp3 / m4a / flac / ogg）：读取格式、时长、采样率；WAV 另外生成一段幅度概要（AI 可据此判断有无声音、是否削波）。
 *     语音转文字需要付费的识别服务，目前没有开通，会如实说明。
 * 不上传到服务器，全部在本机处理。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');

const MAX_FILE = 300 * 1048576;
const DOC = /\.(pdf|docx|xlsx|xlsm|pptx|txt|md|csv|json|c|h|cpp|hpp|py|ioc|uvprojx|ld|s)$/i;
const ARCH = /\.(zip|7z|rar|tar|gz|tgz|xz|bz2)$/i;
const AUDIO = /\.(wav|mp3|m4a|flac|ogg|aac)$/i;
const IMG = /\.(png|jpe?g|gif|webp|bmp)$/i;

function uniqueName(dir, name) {
  let n = name;
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 2; fs.existsSync(path.join(dir, n)); i++) n = `${base} (${i})${ext}`;
  return n;
}

const xmlText = (x) => x.replace(/<w:tab\/>/g, '\t').replace(/<\/w:p>/g, '\n').replace(/<a:br\/>|<w:br\/>/g, '\n').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Word：正文段落 + 表格（表格按行输出，单元格用 | 分隔） */
function docxText(file) {
  const AdmZip = require('adm-zip');
  const z = new AdmZip(file);
  const e = z.getEntry('word/document.xml');
  if (!e) throw new Error('不是有效的 Word 文档');
  let x = e.getData().toString('utf8');
  x = x.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, (tr) => '\n| ' + (tr.match(/<w:tc[ >][\s\S]*?<\/w:tc>/g) || []).map((tc) => xmlText(tc).replace(/\n+/g, ' ').trim()).join(' | ') + ' |\n');
  const imgs = z.getEntries().filter((x2) => /^word\/media\//.test(x2.entryName)).length;
  return { text: xmlText(x).replace(/\n{3,}/g, '\n\n').trim(), images: imgs };
}

/** Excel：每个工作表输出为制表符分隔的表格（共享字符串、内联字符串、数值） */
function xlsxText(file) {
  const AdmZip = require('adm-zip');
  const z = new AdmZip(file);
  const ss = [];
  const sst = z.getEntry('xl/sharedStrings.xml');
  if (sst) for (const si of sst.getData().toString('utf8').match(/<si>[\s\S]*?<\/si>/g) || []) ss.push(xmlText(si));
  const wb = z.getEntry('xl/workbook.xml');
  const names = wb ? [...wb.getData().toString('utf8').matchAll(/<sheet [^>]*name="([^"]+)"/g)].map((m) => xmlText(m[1])) : [];
  const sheets = z.getEntries().filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.entryName)).sort((a, b) => parseInt(a.entryName.match(/\d+/)[0], 10) - parseInt(b.entryName.match(/\d+/)[0], 10));
  const col = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  const out = [];
  sheets.forEach((e, i) => {
    const x = e.getData().toString('utf8');
    const rows = [];
    for (const r of x.match(/<row[ >][\s\S]*?<\/row>/g) || []) {
      const cells = [];
      for (const c of r.match(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []) {
        const ref = (c.match(/ r="([A-Z]+\d+)"/) || [])[1];
        const t = (c.match(/ t="(\w+)"/) || [])[1];
        const v = (c.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        const is = (c.match(/<is>([\s\S]*?)<\/is>/) || [])[1];
        const val = t === 's' ? ss[+v] || '' : t === 'inlineStr' ? xmlText(is || '') : v != null ? xmlText(v) : '';
        if (ref) cells[col(ref)] = val.replace(/[\t\n]+/g, ' ');
      }
      if (cells.some((c) => c)) rows.push(Array.from(cells, (c) => c || '').join('\t'));
    }
    out.push(`## 工作表：${names[i] || 'Sheet' + (i + 1)}（${rows.length} 行）\n` + rows.join('\n'));
  });
  return { text: out.join('\n\n'), sheets: sheets.length };
}

function pptxText(file) {
  const AdmZip = require('adm-zip');
  const z = new AdmZip(file);
  const slides = z.getEntries().filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.entryName)).sort((a, b) => parseInt(a.entryName.match(/\d+/)[0], 10) - parseInt(b.entryName.match(/\d+/)[0], 10));
  return { text: slides.map((e, i) => `## 第 ${i + 1} 页\n` + xmlText(e.getData().toString('utf8').replace(/<\/a:p>/g, '\n')).trim()).join('\n\n'), slides: slides.length };
}

/** PDF：逐页提取文字（扫描件没有文字层时如实说明，交给已有的手册解析 / 识图） */
async function pdfText(file) {
  const dir = path.join(__dirname, '..', 'renderer', 'vendor', 'pdfjs');
  const pdfjs = await import(pathToFileURL(path.join(dir, 'pdf.min.mjs')).href);
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(dir, 'pdf.worker.min.mjs')).href;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  const pages = [];
  let imgPages = 0;
  const n = Math.min(doc.numPages, 800);
  for (let i = 1; i <= n; i++) {
    const p = await doc.getPage(i);
    const tc = await p.getTextContent();
    let line = '';
    let lastY = null;
    const lines = [];
    for (const it of tc.items) {
      const y = it.transform ? Math.round(it.transform[5]) : 0;
      if (lastY !== null && Math.abs(y - lastY) > 2) { lines.push(line); line = ''; }
      line += it.str + (it.hasEOL ? '' : '');
      lastY = y;
    }
    if (line) lines.push(line);
    const t = lines.join('\n').trim();
    try { const ops = await p.getOperatorList(); if (ops.fnArray.some((f) => f === pdfjs.OPS.paintImageXObject || f === pdfjs.OPS.paintJpegXObject)) imgPages++; } catch { /* 忽略 */ }
    pages.push(`## 第 ${i} 页\n${t}`);
  }
  const text = pages.join('\n\n');
  const chars = text.replace(/## 第 \d+ 页/g, '').replace(/\s/g, '').length;
  return { text, pages: doc.numPages, truncated: doc.numPages > n, scanned: chars < doc.numPages * 20, imgPages };
}

/** WAV 头 + 幅度概要（每 1/20 秒一个峰值，最多 400 段） */
function wavInfo(file) {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(Math.min(fs.statSync(file).size, 1 << 20));
  fs.readSync(fd, head, 0, head.length, 0);
  if (head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') { fs.closeSync(fd); return null; }
  let off = 12; let fmt = null; let dataOff = 0; let dataLen = 0;
  while (off + 8 <= head.length) {
    const id = head.toString('ascii', off, off + 4); const len = head.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { format: head.readUInt16LE(off + 8), channels: head.readUInt16LE(off + 10), rate: head.readUInt32LE(off + 12), bits: head.readUInt16LE(off + 22) };
    if (id === 'data') { dataOff = off + 8; dataLen = len; break; }
    off += 8 + len + (len & 1);
  }
  if (!fmt || !dataOff || fmt.format !== 1 || fmt.bits !== 16) { fs.closeSync(fd); return fmt ? { ...fmt, seconds: dataLen && fmt.rate ? dataLen / (fmt.rate * fmt.channels * (fmt.bits / 8)) : null } : null; }
  const frame = fmt.channels * 2;
  const total = Math.floor(dataLen / frame);
  const seconds = total / fmt.rate;
  const segs = Math.min(400, Math.max(1, Math.ceil(seconds * 20)));
  const per = Math.max(1, Math.floor(total / segs));
  const env = [];
  let clipped = 0;
  const buf = Buffer.alloc(per * frame);
  for (let s = 0; s < segs; s++) {
    const n = fs.readSync(fd, buf, 0, buf.length, dataOff + s * per * frame);
    let pk = 0;
    for (let i = 0; i + 1 < n; i += 2) { const v = Math.abs(buf.readInt16LE(i)); if (v > pk) pk = v; if (v >= 32700) clipped++; }
    env.push(Math.round(pk / 327.67));
  }
  fs.closeSync(fd);
  return { ...fmt, seconds, peakPct: Math.max(...env), envelope: env, clippedSamples: clipped };
}

function sevenZipFor(name) {
  const d = require('./deps');
  if (!/\.rar$/i.test(name)) return d.sevenZip();
  const cands = process.platform === 'win32' ? ['C:\\Program Files\\7-Zip\\7z.exe', 'C:\\Program Files (x86)\\7-Zip\\7z.exe'] : ['/usr/bin/7z', '/usr/bin/unrar'];
  return cands.find((p) => fs.existsSync(p)) || '';
}

function extractArchive(file, dest) {
  if (/\.zip$/i.test(file)) {
    const AdmZip = require('adm-zip');
    const z = new AdmZip(file);
    // 防止压缩包里的 ../ 路径写到外面
    for (const e of z.getEntries()) {
      const to = path.resolve(dest, e.entryName);
      if (!to.startsWith(path.resolve(dest) + path.sep) && to !== path.resolve(dest)) throw new Error('压缩包里有指向外部的路径，已停止解压');
    }
    fs.mkdirSync(dest, { recursive: true });
    z.extractAllTo(dest, true);
    return Promise.resolve();
  }
  const exe = sevenZipFor(file);
  if (!exe) return Promise.reject(new Error(/\.rar$/i.test(file) ? 'RAR 需要电脑上安装 7-Zip 才能解压（ZCraft 自带的解压程序不支持 RAR）。原文件已保存，可以手动解压后再告诉 AI' : '找不到解压程序'));
  fs.mkdirSync(dest, { recursive: true });
  return new Promise((resolve, reject) => execFile(exe, ['x', '-y', '-bd', '-o' + dest, file], { windowsHide: true, maxBuffer: 16 * 1048576, timeout: 10 * 60000 }, (err, _o, er) => (err ? reject(new Error('解压失败：' + String(er || err.message).slice(-200))) : resolve())));
}

function countFiles(dir) {
  let n = 0;
  const walk = (d, depth) => { if (depth > 8) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(d, e.name), depth + 1); else n++; } };
  try { walk(dir, 0); } catch { /* 忽略 */ }
  return n;
}

/** 把一批文件收进 destDir，返回每个文件的处理结果和给 AI 的说明 */
async function ingest(paths, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const results = [];
  for (const src of paths) {
    const name = path.basename(src);
    const r = { name, ok: false };
    try {
      const st = fs.statSync(src);
      if (st.isDirectory()) throw new Error('暂不支持直接上传文件夹，可以压缩成 zip 再上传');
      if (st.size > MAX_FILE) throw new Error(`文件太大（${Math.round(st.size / 1048576)} MB），上限 300 MB`);
      const saved = path.join(destDir, uniqueName(destDir, name));
      fs.copyFileSync(src, saved);
      r.saved = saved; r.size = st.size; r.ok = true;
      if (IMG.test(name)) r.kind = 'image';
      else if (ARCH.test(name)) {
        r.kind = 'archive';
        const folder = path.join(destDir, uniqueName(destDir, name.replace(/\.(tar\.gz|tar\.xz|tgz|zip|7z|rar|tar|gz|xz|bz2)$/i, '')));
        try { await extractArchive(saved, folder); r.folder = folder; r.files = countFiles(folder); } catch (e) { r.warn = e.message; }
      } else if (AUDIO.test(name)) {
        r.kind = 'audio';
        r.audio = /\.wav$/i.test(name) ? wavInfo(saved) : null;
        r.warn = '语音转文字需要付费的语音识别服务，目前没有开通；可以分析格式、时长、音量和波形';
      } else if (/\.(pdf|docx|xlsx|xlsm|pptx)$/i.test(name)) {
        r.kind = 'document';
        const ext = path.extname(name).toLowerCase();
        const x = ext === '.pdf' ? await pdfText(saved) : ext === '.docx' ? docxText(saved) : ext === '.pptx' ? pptxText(saved) : xlsxText(saved);
        const txt = saved.replace(/\.[^.]+$/, '') + '.提取文字.txt';
        fs.writeFileSync(txt, x.text, 'utf8');
        r.text = txt; r.chars = x.text.length;
        r.meta = { pages: x.pages, sheets: x.sheets, slides: x.slides, images: x.images, imgPages: x.imgPages, scanned: !!x.scanned, truncated: !!x.truncated };
        if (x.scanned) r.warn = '这个 PDF 基本没有文字层（可能是扫描件），提取到的文字很少；数据手册可以在资源中心的「文档」里做识图解析';
      } else if (DOC.test(name)) r.kind = 'text';
      else r.kind = 'file';
    } catch (e) { r.error = e.message; }
    results.push(r);
  }
  return { results, note: noteFor(results) };
}

/** 随消息一起发给 AI 的附件说明（只有路径和概要，内容由 AI 按需读取） */
function noteFor(results) {
  const ok = results.filter((r) => r.ok);
  if (!ok.length) return '';
  const lines = ['[我上传了这些文件，已经保存到本机]'];
  for (const r of ok) {
    let l = `- ${r.name}：${r.saved}`;
    if (r.kind === 'document') l += `；已提取文字到 ${r.text}（${r.chars} 字${r.meta.pages ? `，${r.meta.pages} 页` : ''}${r.meta.sheets ? `，${r.meta.sheets} 个工作表` : ''}${r.meta.images || r.meta.imgPages ? '，原文件里有图片，需要时请从原文件提取' : ''}）`;
    if (r.kind === 'archive' && r.folder) l += `；已解压到 ${r.folder}（${r.files} 个文件）`;
    if (r.kind === 'audio' && r.audio) l += `；${r.audio.channels} 声道 ${r.audio.rate} Hz ${r.audio.bits || ''} 位${r.audio.seconds ? `，时长 ${r.audio.seconds.toFixed(1)} 秒` : ''}${r.audio.peakPct != null ? `，峰值 ${r.audio.peakPct}%${r.audio.clippedSamples ? `，有 ${r.audio.clippedSamples} 个削波采样` : ''}，每 0.05 秒的峰值（%）：${r.audio.envelope.slice(0, 200).join(',')}` : ''}`;
    if (r.warn) l += `（注意：${r.warn}）`;
    lines.push(l);
  }
  return lines.join('\n');
}

module.exports = { ingest, noteFor, docxText, xlsxText, pptxText, pdfText, wavInfo, extractArchive };
