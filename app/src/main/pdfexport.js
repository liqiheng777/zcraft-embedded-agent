'use strict';
/**
 * PDF 导出：用 Chromium 的 printToPDF 生成真实 PDF。
 * - 中文字体：Windows 用微软雅黑 / 宋体，macOS 用苹方，Linux 用 Noto Sans CJK；
 * - 分页、页眉页脚（标题 + 页码）、表格不跨页断行、标题不落在页底；
 * - 报告导出（V2.1 第六节第 6 条）：页首显示生成时间与"未验证项以报告中标注为准"的说明（meta）；
 * - 1.12.0：AI 生成文档（doc_export）——可选纸张 / 横向 / 页眉 / 封面 / 目录，不显示 meta 说明框；
 *   Markdown 在主进程用 marked 转换，原始 HTML 一律转义，本地图片转成 data: 内嵌（只允许项目文件夹内的 PNG / JPEG）。
 * 页面不执行脚本（javascript: false + CSP），通过临时文件加载，避免大图片超出 data: 地址长度限制。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const PAPER = { A4: 'A4', A5: 'A5', Letter: 'Letter' };

function pageHtml({ title, html, meta, paper = 'A4', landscape = false, fontSize = 10.5 }) {
  const size = `${PAPER[paper] || 'A4'}${landscape ? ' landscape' : ''}`;
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<style>
  @page { size: ${size}; margin: 18mm 16mm 18mm 16mm; }
  html, body { font-family: "Microsoft YaHei", "微软雅黑", "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", "SimSun", sans-serif; font-size: ${fontSize}pt; line-height: 1.6; color: #111; }
  h1 { font-size: 18pt; margin: 0 0 6pt; } h2 { font-size: 14pt; margin: 14pt 0 6pt; border-bottom: 1px solid #ccc; padding-bottom: 2pt; }
  h3 { font-size: 12pt; margin: 10pt 0 4pt; } h1, h2, h3, h4 { break-after: avoid; page-break-after: avoid; }
  table { border-collapse: collapse; width: 100%; margin: 6pt 0; font-size: 9.5pt; }
  th, td { border: 1px solid #bbb; padding: 3pt 5pt; text-align: left; vertical-align: top; }
  th[align=center], td[align=center] { text-align: center; } th[align=right], td[align=right] { text-align: right; }
  th { background: #f0f0f0; } tr { break-inside: avoid; page-break-inside: avoid; } thead { display: table-header-group; }
  code, pre { font-family: Consolas, "Cascadia Mono", "Noto Sans Mono CJK SC", monospace; font-size: 9pt; }
  pre { background: #f6f6f6; padding: 6pt; white-space: pre-wrap; word-break: break-all; break-inside: avoid; }
  blockquote { border-left: 3px solid #ccc; margin: 6pt 0; padding: 2pt 8pt; color: #444; }
  .zc-meta { font-size: 9pt; color: #555; border: 1px solid #ddd; background: #fafafa; padding: 5pt 8pt; margin-bottom: 10pt; }
  img { max-width: 100%; break-inside: avoid; }
  .zc-cover { height: 230mm; display: flex; flex-direction: column; justify-content: center; text-align: center; page-break-after: always; }
  .zc-cover h1 { font-size: 26pt; margin-bottom: 14pt; } .zc-cover .sub { font-size: 15pt; color: #444; } .zc-cover .who { margin-top: 70mm; font-size: 13pt; line-height: 2; }
  .zc-toc { page-break-after: always; } .zc-toc h2 { text-align: center; border: 0; } .zc-toc div { margin: 3pt 0; } .zc-toc .l2 { padding-left: 2em; } .zc-toc .l3 { padding-left: 4em; }
  .zc-title { text-align: center; font-size: 20pt; }
  .zc-pb { page-break-after: always; }
  li.task { list-style: none; }
</style></head><body>${meta ? `<div class="zc-meta">${esc(meta)}</div>` : ''}${html}</body></html>`;
}

/** 本地图片（项目文件夹内的 PNG / JPEG）→ data: 地址；其余返回 null */
function imageDataUri(href, baseDir) {
  const { loadImage } = require('./docxexport');
  const img = loadImage(href, baseDir);
  return img ? `data:image/${img.type};base64,${img.buf.toString('base64')}` : null;
}

/** Markdown → 安全 HTML（原始 HTML 转义；只内嵌项目内的本地图片），并返回标题列表（做目录用） */
function markdownToHtml(md, { baseDir = '' } = {}) {
  const { Marked } = require('../renderer/vendor/marked.js');
  const heads = [];
  let seq = 0;
  const m = new Marked({ gfm: true, breaks: false });
  m.use({
    renderer: {
      html(t) { const raw = typeof t === 'string' ? t : t.text; return /<!--\s*pagebreak\s*-->/i.test(raw) ? '<div class="zc-pb"></div>' : esc(raw); },
      heading(t) {
        const text = this.parser.parseInline(t.tokens);
        const id = 'h' + (++seq);
        heads.push({ depth: t.depth, text: text.replace(/<[^>]*>/g, ''), id });
        return `<h${t.depth} id="${id}">${text}</h${t.depth}>\n`;
      },
      image(t) {
        const uri = imageDataUri(t.href, baseDir);
        return uri ? `<img src="${uri}" alt="${esc(t.text || '')}">` : `<em>[图片：${esc(t.text || t.href)}]</em>`;
      },
      link(t) {
        const text = this.parser.parseInline(t.tokens);
        return /^(https?:|mailto:)/i.test(t.href || '') ? `<a href="${esc(t.href)}">${text}</a>` : text;
      },
    },
  });
  const html = m.parse(String(md || ''));
  return { html, heads };
}

/**
 * 返回 PDF Buffer
 * 报告导出：{ title, html, meta }
 * AI 文档：{ title, markdown, baseDir, paper, orientation, headerText, pageNumbers, cover, subtitle, author, date, toc, fontSize }
 */
async function toPdf(o) {
  const { BrowserWindow } = require('electron');
  let { title = '', html = '', meta = '' } = o;
  if (o.markdown != null) {
    const r = markdownToHtml(o.markdown, { baseDir: o.baseDir });
    let pre = '';
    if (o.cover) {
      pre += `<div class="zc-cover"><h1>${esc(title)}</h1>${o.subtitle ? `<div class="sub">${esc(o.subtitle)}</div>` : ''}<div class="who">${o.author ? esc(o.author) + '<br>' : ''}${o.date ? esc(o.date) : ''}</div></div>`;
    }
    if (o.toc) {
      pre += '<div class="zc-toc"><h2>目录</h2>' + r.heads.filter((h) => h.depth <= 3).map((h) => `<div class="l${h.depth}">${esc(h.text)}</div>`).join('') + '</div>';
    }
    const firstH1 = /^\s*<h1[\s>]/.test(r.html);
    if (!o.cover && title && !firstH1) pre += `<h1 class="zc-title">${esc(title)}</h1>`;
    html = pre + r.html;
    meta = '';
  }
  const landscape = o.orientation === 'landscape';
  const fontSize = Math.min(16, Math.max(8, Number(o.fontSize) || 10.5));
  const tmp = path.join(os.tmpdir(), `zcraft-pdf-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
  fs.writeFileSync(tmp, pageHtml({ title, html, meta, paper: o.paper, landscape, fontSize }));
  const w = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { javascript: false, sandbox: true, offscreen: false } });
  try {
    await w.loadFile(tmp);
    const headText = o.markdown != null ? (o.headerText || '') : title;
    const head = `<div style="font-size:8px;width:100%;padding:0 16mm;color:#888;font-family:'Microsoft YaHei','PingFang SC','Noto Sans CJK SC',sans-serif">${esc(headText)}</div>`;
    const foot = o.pageNumbers === false ? '<div></div>' : '<div style="font-size:8px;width:100%;text-align:center;color:#888">第 <span class="pageNumber"></span> / <span class="totalPages"></span> 页</div>';
    return await w.webContents.printToPDF({
      pageSize: PAPER[o.paper] || 'A4', landscape, printBackground: true, displayHeaderFooter: true, headerTemplate: head, footerTemplate: foot,
      margins: { marginType: 'custom', top: 0.7, bottom: 0.7, left: 0.6, right: 0.6 },
    });
  } finally {
    w.destroy();
    try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
  }
}

module.exports = { toPdf, pageHtml, markdownToHtml };
