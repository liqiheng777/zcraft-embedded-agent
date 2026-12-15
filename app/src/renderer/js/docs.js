/* ================= 文档阅读器（总指令 7.5）：基于 pdf.js ================= */
'use strict';
Z.Docs = {
  doc: null,       // pdf.js 文档对象
  info: null,      // { path, name, title, version, pages, scanned }
  scale: 1.25,
  page: 1,
  pageText: {},    // 页码 → 文本（搜索用）

  mount(el) {
    this.el = el;
    this.render();
  },

  async ready() {
    if (window.pdfjsLib) return window.pdfjsLib;
    await new Promise((r) => window.addEventListener('pdfjs-ready', r, { once: true }));
    return window.pdfjsLib;
  },

  async render() {
    if (this.doc) return; // 已经打开文档时保持阅读位置
    const recent = await Z.call('docs:recent').catch(() => []);
    const p = Z.Chat.project && Z.Chat.project();
    const projDocs = p ? await Z.call('docs:project', p.id).catch(() => []) : [];
    const idxList = p ? await Z.call('docs:indexed', p.id).catch(() => []) : [];
    const indexed = new Map(idxList.map((d) => [d.path, d]));
    this.el.innerHTML = `<div class="diag"><div class="page-head"><div class="grow"><h1>${Z.icon('book')}文档阅读</h1><div class="muted small">打开芯片数据手册、参考手册、模块说明书。选中文字可以直接问 AI，AI 回答时会注明文档和页码。</div></div>
        <button class="btn primary" data-open>${Z.icon('folder')}打开 PDF</button></div>
      <div class="docs-home">
        ${projDocs.length ? `<div class="card"><h3>${Z.icon('cpu')}当前项目的参考文档</h3>${projDocs.map((d) => `<button class="doc-it" data-path="${Z.esc(d.path)}">${Z.icon('file')}<span class="grow ellipsis"><b>${Z.esc(d.title || d.path.split(/[\\/]/).pop())}</b>${d.version ? ` <span class="small muted">${Z.esc(d.version)}</span>` : ''}</span>${(() => { const x = indexed.get(d.path); if (!x) return '<span class="tag small" title="重新打开并点「添加到项目」即可建立索引">未建索引</span>'; if (x.empty_pages) return `<span class="tag warn small" title="重新打开并点「添加到项目」可以识别剩下的扫描页">AI 可检索 · ${x.empty_pages} 页无文字</span>`; return `<span class="tag ok small" title="AI 在这个项目里可以检索这份文档">AI 可检索${x.ocr_pages ? ' · 含识图 ' + x.ocr_pages + ' 页' : ''}</span>`; })()}<span class="small muted">${d.pages || ''} 页</span></button>`).join('')}<div class="small muted" style="margin-top:6px">已建索引的文档，AI 在这个项目的对话里会自己检索并注明页码。</div></div>` : ''}
        <div class="card"><h3>${Z.icon('list')}最近打开</h3>${recent.length ? recent.map((d) => `<button class="doc-it" data-path="${Z.esc(d.path)}">${Z.icon('file')}<span class="grow ellipsis">${Z.esc(d.name)}</span><span class="small muted">${Z.fmtTime(d.at)}</span></button>`).join('') : '<div class="small muted">还没有打开过文档。芯片数据手册可以在芯片资料页的"官方资料"链接下载。</div>'}</div>
        <div class="small muted">只支持带文字层的 PDF。扫描件（整页是图片）无法搜索、选中文字，AI 也读不到内容，会明确提示。</div>
      </div></div>`;
    Z.$('[data-open]', this.el).onclick = () => this.pick();
    Z.$$('[data-path]', this.el).forEach((b) => { b.onclick = () => this.open(b.dataset.path); });
  },

  async pick() {
    const f = await Z.call('docs:pick');
    if (f) this.open(f);
  },

  async open(file) {
    const lib = await this.ready();
    let r;
    try { r = await Z.call('docs:read', file); } catch (e) { Z.toast('打不开：' + e.message, 'bad'); return; }
    const call = (rel) => Z.call('docs:asset', rel);
    class CMapFactory {
      constructor({ isCompressed = true } = {}) { this.isCompressed = isCompressed; }
      async fetch({ name }) { return { cMapData: await call('cmaps/' + name + (this.isCompressed ? '.bcmap' : '')), isCompressed: this.isCompressed }; }
    }
    class FontFactory {
      async fetch({ filename }) { return call('standard_fonts/' + filename); }
    }
    try {
      this.doc = await lib.getDocument({ data: r.data, CMapReaderFactory: CMapFactory, StandardFontDataFactory: FontFactory, cMapUrl: 'cmaps/', cMapPacked: true, standardFontDataUrl: 'standard_fonts/', useWorkerFetch: false, isEvalSupported: false }).promise;
    } catch (e) {
      Z.toast('PDF 解析失败：' + e.message, 'bad', 5000);
      return;
    }
    const meta = await this.doc.getMetadata().catch(() => ({}));
    const mt = meta.info && meta.info.Title && String(meta.info.Title).trim();
    const title = mt && !/^(untitled|无标题|microsoft word - .*)$/i.test(mt) ? mt : r.name.replace(/\.pdf$/i, '');
    const ver = (title.match(/\b(Rev(?:ision)?\.?\s*\d+(?:\.\d+)?|V\d+(?:\.\d+)+)\b/i) || r.name.match(/(Rev\.?\s*\d+(?:\.\d+)?|[vV]\d+(?:\.\d+)+)/) || [])[1] || '';
    this.info = { path: file, name: r.name, title, version: ver, pages: this.doc.numPages, scanned: false };
    this.pageText = {};
    this.page = 1;
    this.layout();
    // 扫描件检测：前几页几乎没有文字
    let chars = 0;
    for (let i = 1; i <= Math.min(3, this.doc.numPages); i++) chars += (await this.text(i)).replace(/\s/g, '').length;
    if (chars < 20) {
      this.info.scanned = true;
      Z.$('[data-warn]', this.el).innerHTML = `<div class="issue warning" style="margin:0">${Z.icon('alert')}<span>这份 PDF 看起来是扫描件（页面是图片，没有文字层）：无法搜索、无法选中文字。点「添加到项目」时可以用识图把页面转成文字，AI 就能检索；能找到官网原版 PDF 的话效果更好。</span></div>`;
    }
    this.outline();
  },

  docMeta() { return { path: this.info.path, title: this.info.title, version: this.info.version }; },

  /** 扫描页（没有文字层）用识图转成文字：逐页进行，可取消，已识别的页下次跳过 */
  offerOcr(p, todo, total) {
    const all = todo.length === total;
    const mins = Math.max(1, Math.round(todo.length * 20 / 60 / 2));
    const m = Z.modal({ title: '识别扫描页的文字', body: `<div>
      <p style="margin-top:0">${all ? '这份 PDF 是扫描件，' : `其中 <b>${todo.length}</b> 页是扫描图片，`}页面上的字 AI 读不到。可以用识图把这些页转成文字，转好后 AI 就能检索和引用。</p>
      <div class="row" style="gap:8px;align-items:center"><label class="check"><input type="radio" name="rg" value="all" checked> 全部 ${todo.length} 页（约 ${mins} 分钟）</label></div>
      <div class="row" style="gap:8px;align-items:center;margin-top:6px"><label class="check"><input type="radio" name="rg" value="part"> 只识别第</label><input class="input sm mono" data-a style="width:70px" value="${todo[0]}"><span>~</span><input class="input sm mono" data-b style="width:70px" value="${Math.min(todo[todo.length - 1], todo[0] + 19)}"><span>页</span></div>
      <p class="small muted">识别在后台逐页进行，可以继续阅读；中途可以取消，已识别的页会保存，下次接着识别。识图结果里的数值请对照原图核对。</p>
    </div>`, foot: '<button class="btn" data-c>暂不识别</button><button class="btn primary" data-ok>开始识别</button>' });
    Z.$('[data-c]', m.foot).onclick = () => { m.close(); Z.toast(`已添加到「${p.name}」。扫描页暂未识别，AI 读不到这些页`, 'warn'); };
    Z.$$('[data-a],[data-b]', m.body).forEach((i) => { i.onfocus = () => { Z.$('[name=rg][value=part]', m.body).checked = true; }; });
    Z.$('[data-ok]', m.foot).onclick = () => {
      let list = todo;
      if (Z.$('[name=rg][value=part]', m.body).checked) {
        const a = +Z.$('[data-a]', m.body).value || 1, b = +Z.$('[data-b]', m.body).value || a;
        list = todo.filter((n) => n >= Math.min(a, b) && n <= Math.max(a, b));
        if (!list.length) return Z.toast('这个范围里没有需要识别的扫描页', 'warn');
      }
      m.close();
      this.runOcr(p, list, total);
    };
  },

  async runOcr(p, list, total) {
    if (this.ocrJob) return Z.toast('已经有识别任务在进行', 'warn');
    const job = this.ocrJob = { cancel: false, done: 0, fail: 0 };
    const doc = this.doc;
    const meta = this.docMeta();
    const bar = Z.html(`<div class="ocr-bar"><span class="spinner"></span><span data-t>正在识别扫描页 0/${list.length}</span><div class="ocr-prog"><i></i></div><button class="btn sm" data-x>取消</button></div>`);
    (Z.$('[data-warn]', this.el) || this.el).after(bar);
    Z.$('[data-x]', bar).onclick = () => { job.cancel = true; Z.$('[data-t]', bar).textContent = '正在取消（等当前页完成）…'; };
    const one = async (n) => {
      const pg = await doc.getPage(n);
      const vp0 = pg.getViewport({ scale: 1 });
      const scale = Math.min(2.5, 1600 / vp0.width);
      const vp = pg.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await pg.render({ canvasContext: g, viewport: vp }).promise;
      const url = c.toDataURL('image/jpeg', 0.85);
      await Z.call('docs:ocrPage', p.id, meta, n, total, url);
    };
    const queue = list.slice();
    let firstErr = '';
    const worker = async () => {
      while (queue.length && !job.cancel) {
        const n = queue.shift();
        try { await one(n); job.done++; } catch (e) { job.fail++; firstErr = firstErr || e.message; if (/vision_disabled|暂未开启/.test(e.message)) job.cancel = true; }
        const k = job.done + job.fail;
        if (bar.isConnected) { Z.$('[data-t]', bar).textContent = job.cancel ? '正在取消（等当前页完成）…' : `正在识别扫描页 ${k}/${list.length}${job.fail ? `（${job.fail} 页失败）` : ''}`; Z.$('.ocr-prog i', bar).style.width = (k / list.length * 100) + '%'; }
      }
    };
    await Promise.all([worker(), worker()]);
    this.ocrJob = null;
    bar.remove();
    const left = list.length - job.done;
    if (job.done) Z.toast(`已识别 ${job.done} 页并加入「${p.name}」的文档索引${left ? `，还有 ${left} 页未识别（重新点「添加到项目」可以接着识别）` : '，AI 现在可以检索这些页'}`, left ? 'warn' : 'ok', 6000);
    else if (firstErr) Z.toast('识别失败：' + firstErr, 'err', 6000);
  },

  async text(n) {
    if (this.pageText[n] != null) return this.pageText[n];
    const pg = await this.doc.getPage(n);
    const tc = await pg.getTextContent();
    this.pageText[n] = tc.items.map((i) => i.str + (i.hasEOL ? '\n' : '')).join('');
    return this.pageText[n];
  },

  layout() {
    const d = this.info;
    this.el.innerHTML = `<div class="reader">
      <aside class="rd-side"><div class="rd-tabs"><button data-st="toc" class="on">目录</button><button data-st="find">搜索</button></div>
        <div class="rd-sbody" data-toc><div class="small muted" style="padding:10px">读取目录…</div></div>
        <div class="rd-sbody hidden" data-find><input class="input sm" data-q placeholder="搜索文档内容，回车"><div data-hits class="small muted" style="margin-top:8px">例如：USART_BRR、复用功能、最大电流</div></div></aside>
      <div class="rd-main"><div class="rd-bar">
          <button class="btn ghost sm icon" data-back title="返回文档列表">${Z.icon('x')}</button>
          <b class="ellipsis" title="${Z.esc(d.name)}">${Z.esc(d.title)}</b>${d.version ? `<span class="tag">${Z.esc(d.version)}</span>` : ''}<span class="grow"></span>
          <button class="btn ghost sm icon" data-prev title="上一页">${Z.icon('down')}</button><input class="input sm mono" data-pg value="1" style="width:56px;text-align:center"><span class="small muted">/ ${d.pages}</span><button class="btn ghost sm icon" data-next title="下一页">${Z.icon('down')}</button>
          <button class="btn ghost sm" data-zo>−</button><span class="small mono" data-zv>${Math.round(this.scale * 100)}%</span><button class="btn ghost sm" data-zi>+</button>
          ${Z.Chat.project && Z.Chat.project() ? `<button class="btn sm" data-addp>${Z.icon('plus')}添加到项目</button>` : ''}</div>
        <div data-warn></div>
        <div class="rd-pages" data-rdpages></div>
        <div class="rd-pop hidden" data-pop><button class="btn primary sm" data-ask>${Z.icon('sparkles')}问 AI</button><button class="btn sm" data-cite>${Z.icon('copy')}复制引用</button></div></div></div>`;
    const q = (s) => Z.$(s, this.el);
    q('[data-back]').onclick = () => { this.doc = null; this.render(); };
    q('[data-prev]').onclick = () => this.go(this.page - 1);
    q('[data-next]').onclick = () => this.go(this.page + 1);
    q('[data-pg]').onchange = (e) => this.go(+e.target.value || 1);
    q('[data-zi]').onclick = () => this.zoom(0.15);
    q('[data-zo]').onclick = () => this.zoom(-0.15);
    if (q('[data-addp]')) q('[data-addp]').onclick = async () => {
      const p = Z.Chat.project();
      await Z.try('docs:addToProject', p.id, this.info);
      const btn = q('[data-addp]');
      btn.disabled = true;
      const pages = [];
      for (let n = 1; n <= this.doc.numPages; n++) {
        if (n % 10 === 1) btn.innerHTML = `<span class="spinner"></span> 提取文字 ${n}/${this.doc.numPages}`;
        try { pages.push(await this.text(n)); } catch { pages.push(''); }
      }
      const r = await Z.try('docs:index', p.id, this.docMeta(), pages);
      btn.disabled = false;
      btn.innerHTML = `${Z.icon('check')}已添加到项目`;
      if (!r) return;
      const todo = r.empty_pages.filter((n) => !r.ocr_pages.includes(n));
      if (todo.length) this.offerOcr(p, todo, r.pages);
      else Z.toast(`已添加到「${p.name}」：${r.pages} 页文字已建立索引，AI 在这个项目里可以检索和引用这份文档`);
    };
    Z.$$('[data-st]', this.el).forEach((b) => { b.onclick = () => { Z.$$('[data-st]', this.el).forEach((x) => x.classList.toggle('on', x === b)); q('[data-toc]').classList.toggle('hidden', b.dataset.st !== 'toc'); q('[data-find]').classList.toggle('hidden', b.dataset.st !== 'find'); if (b.dataset.st === 'find') q('[data-q]').focus(); }; });
    q('[data-q]').onkeydown = (e) => { if (e.key === 'Enter') this.search(e.target.value.trim()); };
    this.buildPages();
    const box = q('[data-rdpages]');
    box.addEventListener('scroll', Z.debounce(() => this.track(), 80));
    box.addEventListener('mouseup', () => setTimeout(() => this.onSelect(), 10));
    q('[data-ask]').onclick = () => this.ask();
    q('[data-cite]').onclick = () => { const s = this.selection(); if (s) Z.copy(`"${s.text}"\n——《${this.info.title}》${this.info.version ? this.info.version + '，' : ''}第 ${s.page} 页`, '已复制引用'); };
  },

  async buildPages() {
    const box = Z.$('[data-rdpages]', this.el);
    box.innerHTML = '';
    const first = await this.doc.getPage(1);
    const vp = first.getViewport({ scale: this.scale });
    this.io && this.io.disconnect();
    this.io = new IntersectionObserver((ents) => { for (const e of ents) if (e.isIntersecting) this.draw(+e.target.dataset.n); }, { root: box, rootMargin: '600px 0px' });
    for (let n = 1; n <= this.doc.numPages; n++) {
      const d = Z.html(`<div class="rd-page" data-n="${n}" style="width:${vp.width}px;height:${vp.height}px"><div class="rd-pn small muted">${n}</div></div>`);
      box.appendChild(d);
      this.io.observe(d);
    }
  },

  async draw(n) {
    const holder = Z.$(`.rd-page[data-n="${n}"]`, this.el);
    if (!holder || holder.dataset.drawn === String(this.scale)) return;
    holder.dataset.drawn = String(this.scale);
    const pg = await this.doc.getPage(n);
    const vp = pg.getViewport({ scale: this.scale });
    const ratio = window.devicePixelRatio || 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width * ratio);
    canvas.height = Math.floor(vp.height * ratio);
    canvas.style.width = vp.width + 'px';
    canvas.style.height = vp.height + 'px';
    holder.querySelectorAll('canvas,.textLayer').forEach((x) => x.remove());
    holder.style.width = vp.width + 'px';
    holder.style.height = vp.height + 'px';
    holder.appendChild(canvas);
    await pg.render({ canvasContext: canvas.getContext('2d'), viewport: vp, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null }).promise;
    const tl = document.createElement('div');
    tl.className = 'textLayer';
    tl.style.setProperty('--scale-factor', String(this.scale));
    holder.appendChild(tl);
    try {
      await new window.pdfjsLib.TextLayer({ textContentSource: pg.streamTextContent(), container: tl, viewport: vp }).render();
    } catch { /* 没有文字层时忽略 */ }
  },

  zoom(d) {
    this.scale = Math.min(3, Math.max(0.5, +(this.scale + d).toFixed(2)));
    Z.$('[data-zv]', this.el).textContent = Math.round(this.scale * 100) + '%';
    const keep = this.page;
    this.buildPages().then(() => this.go(keep));
  },

  go(n) {
    n = Math.min(Math.max(1, n), this.doc.numPages);
    const el = Z.$(`.rd-page[data-n="${n}"]`, this.el);
    if (el) el.scrollIntoView({ block: 'start' });
    this.page = n;
    Z.$('[data-pg]', this.el).value = n;
  },

  track() {
    const box = Z.$('[data-rdpages]', this.el);
    if (!box) return;
    const top = box.getBoundingClientRect().top;
    for (const p of Z.$$('.rd-page', box)) {
      const r = p.getBoundingClientRect();
      if (r.bottom > top + 80) { this.page = +p.dataset.n; Z.$('[data-pg]', this.el).value = this.page; break; }
    }
  },

  async outline() {
    const box = Z.$('[data-toc]', this.el);
    const ol = await this.doc.getOutline().catch(() => null);
    if (!ol || !ol.length) { box.innerHTML = '<div class="small muted" style="padding:10px">这份文档没有目录书签，可以用"搜索"查找。</div>'; return; }
    const pageOf = async (dest) => {
      try {
        const d = typeof dest === 'string' ? await this.doc.getDestination(dest) : dest;
        if (!d) return null;
        return (await this.doc.getPageIndex(d[0])) + 1;
      } catch { return null; }
    };
    const items = [];
    const walk = async (arr, lv) => { for (const it of arr) { if (items.length > 400) return; items.push({ title: it.title, lv, page: await pageOf(it.dest) }); if (it.items && it.items.length && lv < 3) await walk(it.items, lv + 1); } };
    await walk(ol, 0);
    box.innerHTML = items.map((it, i) => `<button class="toc-it" data-i="${i}" style="padding-left:${10 + it.lv * 14}px"><span class="grow ellipsis">${Z.esc(it.title)}</span>${it.page ? `<span class="small muted">${it.page}</span>` : ''}</button>`).join('');
    Z.$$('[data-i]', box).forEach((b) => { b.onclick = () => { const it = items[+b.dataset.i]; if (it.page) this.go(it.page); }; });
  },

  async search(q) {
    const box = Z.$('[data-hits]', this.el);
    if (!q) return;
    if (this.info.scanned) { box.innerHTML = '扫描件没有文字层，无法搜索。'; return; }
    box.innerHTML = '<span class="spinner"></span> 搜索中…';
    const hits = [];
    const low = q.toLowerCase();
    for (let n = 1; n <= this.doc.numPages && hits.length < 100; n++) {
      const t = await this.text(n);
      let i = t.toLowerCase().indexOf(low);
      while (i >= 0 && hits.length < 100) {
        hits.push({ page: n, snip: t.slice(Math.max(0, i - 24), i + q.length + 30).replace(/\s+/g, ' ') });
        i = t.toLowerCase().indexOf(low, i + q.length);
      }
    }
    box.innerHTML = hits.length ? `<div style="margin-bottom:6px">找到 ${hits.length}${hits.length >= 100 ? '+' : ''} 处</div>` + hits.map((h, i) => `<button class="hit" data-h="${i}"><span class="tag">第 ${h.page} 页</span> ${Z.esc(h.snip).replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (m) => `<mark>${m}</mark>`)}</button>`).join('') : '没有找到。';
    Z.$$('[data-h]', box).forEach((b) => { b.onclick = () => this.go(hits[+b.dataset.h].page); });
  },

  selection() {
    const sel = window.getSelection();
    const text = sel ? sel.toString().replace(/\s+/g, ' ').trim() : '';
    if (!text || !sel.anchorNode) return null;
    const pg = sel.anchorNode.parentElement && sel.anchorNode.parentElement.closest('.rd-page');
    if (!pg || !this.el.contains(pg)) return null;
    return { text: text.slice(0, 1500), page: +pg.dataset.n };
  },

  onSelect() {
    const pop = Z.$('[data-pop]', this.el);
    const s = this.selection();
    if (!s) { pop.classList.add('hidden'); return; }
    const r = window.getSelection().getRangeAt(0).getBoundingClientRect();
    const host = Z.$('.rd-main', this.el).getBoundingClientRect();
    pop.style.left = Math.max(8, r.left - host.left) + 'px';
    pop.style.top = Math.max(8, r.top - host.top - 42) + 'px';
    pop.classList.remove('hidden');
  },

  async ask() {
    const s = this.selection();
    if (!s) return;
    const d = this.info;
    Z.App.go('chat');
    await Z.Chat.newChat();
    const ta = Z.$('[data-input]', Z.Chat.el);
    ta.value = `以下内容摘自《${d.title}》${d.version ? `（${d.version}）` : ''}第 ${s.page} 页：\n> ${s.text}\n\n我的问题：`;
    Z.Chat.setInput(ta, ta.value);
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  },
};
