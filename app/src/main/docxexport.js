'use strict';
/**
 * Markdown → Word（.docx）导出（1.12.0）。
 * 不依赖外部程序和额外的 npm 包：用 marked 的词法分析得到结构，直接写 OOXML，再用 adm-zip 打包。
 * 支持：标题（1–6 级）、段落（粗体 / 斜体 / 删除线 / 行内代码 / 链接 / 换行）、有序 / 无序 / 任务列表（可嵌套）、
 *       表格（表头重复、对齐）、代码块、引用、分隔线、本地 PNG / JPEG 图片、封面、目录、页眉、页码。
 * 中文字体：正文宋体、标题黑体、西文 Calibri / Consolas；Word 和 WPS 都能直接打开。
 */
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { marked } = require('../renderer/vendor/marked.js');

const PAPERS = { A4: [11906, 16838], A5: [8391, 11906], Letter: [12240, 15840] };   // 单位：twip（1/1440 英寸）
const EMU_PER_PX = 9525;   // 96 dpi

const x = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
  // XML 1.0 不允许的控制字符
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');

/* ------------------------------------------------------------------ */
/* 图片：只读本地 PNG / JPEG，读出像素尺寸                               */
/* ------------------------------------------------------------------ */
function imageSize(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { type: 'png', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
        return { type: 'jpeg', h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}

/** 解析 Markdown 里的图片地址：只允许 baseDir（项目文件夹）里的本地 PNG / JPEG，最大 20 MB */
function loadImage(href, baseDir) {
  if (!href || !baseDir || /^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[a-z]:[\\/]/i.test(href)) return null;
  let p = decodeURIComponent(String(href).split('#')[0].split('?')[0]);
  p = path.resolve(baseDir, p);
  const rel = path.relative(path.resolve(baseDir), p);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > 20 * 1024 * 1024) return null;
    const buf = fs.readFileSync(p);
    const sz = imageSize(buf);
    return sz && sz.w > 0 && sz.h > 0 ? { buf, ...sz, file: p } : null;
  } catch { return null; }
}

/* ------------------------------------------------------------------ */
/* 文档构建器                                                          */
/* ------------------------------------------------------------------ */
class DocBuilder {
  constructor(opts) {
    this.opts = opts;
    this.body = [];
    this.nums = [];          // 有序列表实例：{ id, start }
    this.media = [];         // { name, buf, type, rid }
    this.links = [];         // { rid, url }
    this.relSeq = 10;
    this.drawSeq = 1;
    const [pw, ph] = PAPERS[opts.paper] || PAPERS.A4;
    const land = opts.orientation === 'landscape';
    this.pageW = land ? ph : pw;
    this.pageH = land ? pw : ph;
    this.margin = 1247;      // 2.2 cm
    this.textWidthTwip = this.pageW - this.margin * 2;
  }

  /* ---------- 行内 ---------- */
  runs(tokens, rp = {}) {
    let out = '';
    for (const t of tokens || []) {
      switch (t.type) {
        case 'strong': out += this.runs(t.tokens, { ...rp, b: true }); break;
        case 'em': out += this.runs(t.tokens, { ...rp, i: true }); break;
        case 'del': out += this.runs(t.tokens, { ...rp, strike: true }); break;
        case 'codespan': out += this.run(decodeEntities(t.text), { ...rp, code: true }); break;
        case 'br': out += '<w:r><w:br/></w:r>'; break;
        case 'link': {
          const url = String(t.href || '');
          if (/^(https?:|mailto:)/i.test(url)) {
            const rid = 'rId' + (this.relSeq++);
            this.links.push({ rid, url });
            out += `<w:hyperlink r:id="${rid}" w:history="1">${this.runs(t.tokens, { ...rp, link: true })}</w:hyperlink>`;
          } else out += this.runs(t.tokens, rp);
          break;
        }
        case 'image': out += this.image(t) || this.run(`[图片：${t.text || t.href}]`, { ...rp, i: true }); break;
        case 'text': out += t.tokens ? this.runs(t.tokens, rp) : this.run(decodeEntities(t.text), rp); break;
        case 'escape': out += this.run(decodeEntities(t.text), rp); break;
        case 'html': out += this.run(stripTags(t.text), rp); break;
        default: if (t.text) out += this.run(decodeEntities(t.text), rp);
      }
    }
    return out;
  }

  run(text, rp = {}) {
    if (text === '') return '';
    let pr = '';
    if (rp.code) pr += '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="宋体" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>';
    if (rp.b) pr += '<w:b/><w:bCs/>';
    if (rp.i) pr += '<w:i/><w:iCs/>';
    if (rp.strike) pr += '<w:strike/>';
    if (rp.link) pr += '<w:color w:val="0563C1"/><w:u w:val="single"/>';
    if (rp.color) pr += `<w:color w:val="${rp.color}"/>`;
    if (rp.sz) pr += `<w:sz w:val="${rp.sz}"/><w:szCs w:val="${rp.sz}"/>`;
    const rPr = pr ? `<w:rPr>${pr}</w:rPr>` : '';
    // 换行和制表符拆成独立元素
    return String(text).split('\n').map((line, li) => {
      const parts = line.split('\t').map((seg, si) => (si ? '<w:tab/>' : '') + (seg ? `<w:t xml:space="preserve">${x(seg)}</w:t>` : '')).join('');
      return `<w:r>${rPr}${li ? '<w:br/>' : ''}${parts}</w:r>`;
    }).join('');
  }

  image(t) {
    const img = loadImage(t.href, this.opts.baseDir);
    if (!img) return '';
    const name = `image${this.media.length + 1}.${img.type === 'png' ? 'png' : 'jpeg'}`;
    const rid = 'rId' + (this.relSeq++);
    this.media.push({ name, buf: img.buf, type: img.type, rid });
    const maxW = Math.floor(this.textWidthTwip / 1440 * 96);   // 版心宽度（像素）
    let w = img.w, h = img.h;
    if (w > maxW) { h = Math.round(h * maxW / w); w = maxW; }
    const cx = w * EMU_PER_PX, cy = h * EMU_PER_PX, id = this.drawSeq++;
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="图片 ${id}" descr="${x(t.text || '')}"/>`
      + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
      + `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>`
      + `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
      + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>`
      + '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  }

  /* ---------- 块 ---------- */
  p(content, { style = '', jc = '', numId = 0, ilvl = 0, ind = 0, keepNext = false, border = '' } = {}) {
    let pPr = '';
    if (style) pPr += `<w:pStyle w:val="${style}"/>`;
    if (keepNext) pPr += '<w:keepNext/>';
    if (numId) pPr += `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`;
    if (border) pPr += border;
    if (ind) pPr += `<w:ind w:left="${ind}"/>`;
    if (jc) pPr += `<w:jc w:val="${jc}"/>`;
    return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${content}</w:p>`;
  }

  blocks(tokens, ctx = {}) {
    for (const t of tokens || []) this.block(t, ctx);
  }

  block(t, ctx) {
    const ind = ctx.quote ? 567 * ctx.quote : 0;
    switch (t.type) {
      case 'space': break;
      case 'heading': this.body.push(this.p(this.runs(t.tokens), { style: 'Heading' + Math.min(6, t.depth), keepNext: true })); break;
      case 'paragraph': this.body.push(this.p(this.runs(t.tokens), { style: ctx.quote ? 'Quote' : '', ind })); break;
      case 'text': this.body.push(this.p(t.tokens ? this.runs(t.tokens) : this.run(decodeEntities(t.text)), { ind })); break;
      case 'list': this.list(t, ctx, 0); break;
      case 'table': this.table(t); break;
      case 'code': {
        const lines = String(t.text || '').replace(/\r/g, '').split('\n');
        lines.forEach((ln) => this.body.push(this.p(this.run(ln || ' ', { code: false }), { style: 'CodeBlock', ind })));
        break;
      }
      case 'blockquote': this.blocks(t.tokens, { ...ctx, quote: (ctx.quote || 0) + 1 }); break;
      case 'hr': this.body.push(this.p('', { border: '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>' })); break;
      case 'html': {
        const s = stripTags(t.text).trim();
        if (/<!--\s*pagebreak\s*-->|page-break/i.test(t.text)) this.body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
        else if (s) this.body.push(this.p(this.run(s), { ind }));
        break;
      }
      default: if (t.text) this.body.push(this.p(this.run(decodeEntities(t.text)), { ind }));
    }
  }

  list(t, ctx, level) {
    let numId = 1;   // 无序列表共用 1 号
    if (t.ordered) {
      numId = 2 + this.nums.length;
      this.nums.push({ id: numId, start: Number(t.start) || 1 });
    }
    for (const item of t.items || []) {
      let first = true;
      for (const c of item.tokens || []) {
        if (c.type === 'list') { this.list(c, ctx, Math.min(8, level + 1)); continue; }
        if (c.type === 'space') continue;
        if (first && (c.type === 'text' || c.type === 'paragraph')) {
          const box = item.task ? this.run(item.checked ? '☑ ' : '☐ ') : '';
          this.body.push(this.p(box + this.runs(c.tokens || [{ type: 'text', text: c.text }]), item.task ? { style: 'ListParagraph', ind: 420 * level + 420 } : { style: 'ListParagraph', numId, ilvl: level }));
          first = false;
        } else if (c.type === 'text' || c.type === 'paragraph') {
          this.body.push(this.p(this.runs(c.tokens || [{ type: 'text', text: c.text }]), { style: 'ListParagraph', ind: 420 * (level + 1) + 420 }));
        } else {
          this.block(c, ctx);
        }
      }
      if (first) this.body.push(this.p('', { style: 'ListParagraph', numId, ilvl: level }));
    }
  }

  table(t) {
    const cols = Math.max(1, (t.header || []).length);
    const colW = Math.floor(this.textWidthTwip / cols);
    const align = (i) => ({ center: 'center', right: 'right' })[(t.align || [])[i]] || '';
    const cell = (c, i, head) => {
      const shd = head ? '<w:shd w:val="clear" w:color="auto" w:fill="EDEDED"/>' : '';
      return `<w:tc><w:tcPr><w:tcW w:w="${colW}" w:type="dxa"/>${shd}</w:tcPr>${this.p(this.runs(c.tokens, head ? { b: true } : {}), { style: 'TableText', jc: align(i) })}</w:tc>`;
    };
    let xml = '<w:tbl><w:tblPr><w:tblStyle w:val="ZcTable"/><w:tblW w:w="5000" w:type="pct"/><w:tblLayout w:type="autofit"/>'
      + '<w:tblBorders><w:top w:val="single" w:sz="4" w:color="A6A6A6"/><w:left w:val="single" w:sz="4" w:color="A6A6A6"/><w:bottom w:val="single" w:sz="4" w:color="A6A6A6"/><w:right w:val="single" w:sz="4" w:color="A6A6A6"/><w:insideH w:val="single" w:sz="4" w:color="A6A6A6"/><w:insideV w:val="single" w:sz="4" w:color="A6A6A6"/></w:tblBorders>'
      + '<w:tblCellMar><w:left w:w="85" w:type="dxa"/><w:right w:w="85" w:type="dxa"/></w:tblCellMar></w:tblPr>';
    xml += '<w:tblGrid>' + Array.from({ length: cols }, () => `<w:gridCol w:w="${colW}"/>`).join('') + '</w:tblGrid>';
    xml += '<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>' + (t.header || []).map((c, i) => cell(c, i, true)).join('') + '</w:tr>';
    for (const row of t.rows || []) {
      const cells = row.slice(0, cols);
      while (cells.length < cols) cells.push({ tokens: [] });
      xml += '<w:tr><w:trPr><w:cantSplit/></w:trPr>' + cells.map((c, i) => cell(c, i, false)).join('') + '</w:tr>';
    }
    xml += '</w:tbl>';
    this.body.push(xml);
    this.body.push(this.p('', { style: 'TableGap' }));
  }

  /* ---------- 封面、目录 ---------- */
  cover({ title, subtitle, author, date }) {
    const blank = this.p('');
    this.body.push(blank, blank, blank, blank, blank);
    this.body.push(this.p(this.run(title, { b: true, sz: 52 }), { jc: 'center' }));
    if (subtitle) this.body.push(this.p(this.run(subtitle, { sz: 30, color: '404040' }), { jc: 'center' }));
    this.body.push(blank, blank, blank, blank, blank, blank, blank, blank);
    if (author) this.body.push(this.p(this.run(author, { sz: 28 }), { jc: 'center' }));
    if (date) this.body.push(this.p(this.run(date, { sz: 28 }), { jc: 'center' }));
    this.body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  }

  toc() {
    this.body.push(this.p(this.run('目录', { b: true, sz: 32 }), { jc: 'center' }));
    this.body.push('<w:p><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>'
      + '<w:r><w:rPr><w:color w:val="808080"/></w:rPr><w:t>（打开文档后右键此处选择"更新域"即可生成目录）</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>');
    this.body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  }

  /* ---------- 各部件 ---------- */
  documentXml() {
    const o = this.opts;
    const hdr = o.headerText ? '<w:headerReference w:type="default" r:id="rId3"/>' : '';
    const ftr = o.pageNumbers !== false ? '<w:footerReference w:type="default" r:id="rId4"/>' : '';
    const sect = `<w:sectPr>${hdr}${ftr}<w:pgSz w:w="${this.pageW}" w:h="${this.pageH}"${o.orientation === 'landscape' ? ' w:orient="landscape"' : ''}/>`
      + `<w:pgMar w:top="1440" w:right="${this.margin}" w:bottom="1440" w:left="${this.margin}" w:header="851" w:footer="851" w:gutter="0"/>${o.cover ? '<w:titlePg/>' : ''}</w:sectPr>`;
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
      + `<w:body>${this.body.join('')}${sect}</w:body></w:document>`;
  }

  stylesXml() {
    const sz = Math.round((this.opts.fontSize || 10.5) * 2);
    const hd = (n, size, before, after) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>`
      + `<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${before}" w:after="${after}"/><w:outlineLvl w:val="${n - 1}"/></w:pPr>`
      + `<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="黑体"/><w:b/><w:bCs/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
      + `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体" w:cs="Times New Roman"/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault>`
      + '<w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
      + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="center"/><w:spacing w:before="240" w:after="240"/></w:pPr><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>'
      + hd(1, 32, 360, 180) + hd(2, 28, 300, 140) + hd(3, 24, 240, 120) + hd(4, sz + 2, 200, 100) + hd(5, sz, 160, 80) + hd(6, sz, 160, 80)
      + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="40"/></w:pPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BFBFBF"/></w:pBdr><w:ind w:left="284"/></w:pPr><w:rPr><w:color w:val="404040"/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="113" w:right="113"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="宋体" w:cs="Consolas"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="20" w:after="20" w:line="276" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="' + Math.max(16, sz - 2) + '"/><w:szCs w:val="' + Math.max(16, sz - 2) + '"/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="TableGap"><w:name w:val="Table Gap"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="120" w:lineRule="auto"/></w:pPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:after="60"/><w:ind w:left="420"/></w:pPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="TOC3"><w:name w:val="toc 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:after="60"/><w:ind w:left="840"/></w:pPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="BFBFBF"/></w:pBdr><w:jc w:val="center"/><w:spacing w:after="0"/></w:pPr><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/><w:color w:val="595959"/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:after="0"/></w:pPr><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/><w:color w:val="595959"/></w:rPr></w:style>'
      + '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>'
      + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
      + '<w:style w:type="table" w:styleId="ZcTable"><w:name w:val="ZCraft Table"/><w:basedOn w:val="TableNormal"/></w:style>'
      + '</w:styles>';
  }

  numberingXml() {
    const bullets = ['•', '◦', '▪'];
    const lvls = (fmt) => Array.from({ length: 9 }, (_, i) => {
      const left = 420 * (i + 1);
      const text = fmt === 'bullet' ? bullets[i % 3] : (i % 3 === 0 ? `%${i + 1}.` : i % 3 === 1 ? `%${i + 1})` : `%${i + 1}.`);
      const numFmt = fmt === 'bullet' ? 'bullet' : (i % 3 === 0 ? 'decimal' : i % 3 === 1 ? 'lowerLetter' : 'lowerRoman');
      return `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${numFmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${left}" w:hanging="420"/></w:pPr>${fmt === 'bullet' ? '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr>' : ''}</w:lvl>`;
    }).join('');
    let xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">';
    xml += `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvls('bullet')}</w:abstractNum>`;
    xml += `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${lvls('decimal')}</w:abstractNum>`;
    xml += '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>';
    for (const n of this.nums) xml += `<w:num w:numId="${n.id}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${n.start}"/></w:lvlOverride></w:num>`;
    return xml + '</w:numbering>';
  }

  build() {
    const o = this.opts;
    const z = new AdmZip();
    const add = (n, s) => z.addFile(n, Buffer.isBuffer(s) ? s : Buffer.from(s, 'utf8'));
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    add('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + '<Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
      + '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
      + '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>'
      + '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
      + '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
      + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
      + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>');
    add('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
      + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>');
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    add('docProps/core.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
      + `<dc:title>${x(o.title)}</dc:title><dc:creator>${x(o.author || 'ZCraft')}</dc:creator><cp:lastModifiedBy>ZCraft</cp:lastModifiedBy>`
      + `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`);
    add('docProps/app.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>ZCraft</Application></Properties>');
    let rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'
      + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'
      + '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'
      + '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>';
    for (const m of this.media) rels += `<Relationship Id="${m.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`;
    for (const l of this.links) rels += `<Relationship Id="${l.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${x(l.url)}" TargetMode="External"/>`;
    add('word/_rels/document.xml.rels', rels + '</Relationships>');
    add('word/document.xml', this.documentXml());
    add('word/styles.xml', this.stylesXml());
    add('word/numbering.xml', this.numberingXml());
    add('word/settings.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings ${W}>${o.toc ? '<w:updateFields w:val="true"/>' : ''}<w:defaultTabStop w:val="420"/><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`);
    add('word/header1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W}><w:p><w:pPr><w:pStyle w:val="Header"/></w:pPr>${this.run(o.headerText || '')}</w:p></w:hdr>`);
    add('word/footer1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${W}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>`
      + '<w:r><w:t xml:space="preserve">第 </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
      + '<w:r><w:t xml:space="preserve"> 页 / 共 </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve"> 页</w:t></w:r></w:p></w:ftr>');
    for (const m of this.media) z.addFile('word/media/' + m.name, m.buf);
    return z.toBuffer();
  }
}

function decodeEntities(s) {
  return String(s == null ? '' : s).replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'", nbsp: ' ' })[e]);
}
function stripTags(s) { return decodeEntities(String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')); }

/**
 * 生成 .docx
 * @param {object} o
 *   title        文档标题（文档属性；markdown 不以一级标题开头且没有封面时，作为首行标题）
 *   markdown     正文
 *   subtitle / author / date  封面信息（cover=true 时使用）
 *   cover        是否加封面
 *   toc          是否加目录（Word / WPS 打开时提示更新域后生成）
 *   headerText   页眉文字（空 = 不要页眉）
 *   pageNumbers  页脚页码，默认 true
 *   paper        A4 / A5 / Letter；orientation portrait / landscape；fontSize 正文字号（磅，默认 10.5 即五号）
 *   baseDir      图片相对路径的根目录（项目文件夹）；只嵌入此目录内的 PNG / JPEG
 * @returns {Buffer}
 */
function toDocx(o) {
  const opts = { paper: 'A4', orientation: 'portrait', fontSize: 10.5, pageNumbers: true, ...o };
  opts.fontSize = Math.min(16, Math.max(8, Number(opts.fontSize) || 10.5));
  const b = new DocBuilder(opts);
  const tokens = marked.lexer(String(opts.markdown || ''));
  if (opts.cover) b.cover({ title: opts.title || '', subtitle: opts.subtitle, author: opts.author, date: opts.date });
  if (opts.toc) b.toc();
  const firstReal = tokens.find((t) => t.type !== 'space');
  if (!opts.cover && opts.title && !(firstReal && firstReal.type === 'heading' && firstReal.depth === 1)) {
    b.body.push(b.p(b.run(opts.title), { style: 'Title' }));
  }
  b.blocks(tokens);
  if (!b.body.length) b.body.push('<w:p/>');
  return b.build();
}

module.exports = { toDocx, imageSize, loadImage };
