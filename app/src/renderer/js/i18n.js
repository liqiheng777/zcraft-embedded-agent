/* ================= 界面多语言（中文 / English / Deutsch） =================
 * The UI source language is Simplified Chinese. For English and German, the rendered DOM is translated at
 * runtime with a catalog extracted from the sources at build time (scripts/i18n-extract.js, i18n-translate.js):
 *   - exact entries for static text, patterns ("已恢复 {0} 个文件") for text with values in it;
 *   - text nodes and the title / placeholder / aria-label attributes are translated when they are inserted
 *     or changed (MutationObserver), before the browser paints;
 *   - user and AI content is never translated: chat messages, markdown, code, inputs, file paths.
 * The language comes from the page URL (?lang=…), set by the main process from Settings (auto = system language).
 */
'use strict';
(function () {
  const lang = new URLSearchParams(location.search).get('lang') || 'zh-CN';
  document.documentElement.lang = lang;
  window.ZC_LANG = lang;
  // load only the catalog for the current language (synchronously, while the page is still parsing)
  if (lang !== 'zh-CN' && /^[a-z]{2}$/.test(lang)) document.write(`<script src="i18n/${lang}.js"><\/script>`);
}());

window.ZI18N = {
  lang: window.ZC_LANG,
  cat: null,
  cache: new Map(),
  // user / AI content: neither text nor attributes are translated
  SKIP: '.md, .bubble, pre, code, select.no-i18n, [contenteditable], .mono:not(.i18n), .no-i18n, .textLayer, .serial-out, .term, .hl',
  // form fields: the value is the user's, but placeholder / title / aria-label are UI text
  FIELD: 'textarea, input',
  PUNCT: { '，': ', ', '。': '.', '：': ': ', '；': '; ', '！': '!', '？': '?', '、': ', ' },
  HAN: /[㐀-鿿]/,

  /** translate one string; returns the original when there is no translation */
  t(src) {
    if (!this.cat || !src || !this.HAN.test(src)) return src;
    const lead = src.match(/^\s*/)[0];
    const trail = src.match(/\s*$/)[0];
    const key = src.replace(/\s+/g, ' ').trim();
    if (this.cache.has(key)) { const v = this.cache.get(key); return v == null ? src : lead + v + trail; }
    this.cache.set(key, null);   // guards against re-entry while this key is being resolved
    let out = this.cat.entries[key];
    // a fallback result counts as complete only when no Chinese is left in it
    const full = (x) => x != null && !this.HAN.test(x);
    if (out == null) {
      let partial = null;
      for (const p of this.patterns()) {
        if (key.indexOf(p.anchor) < 0) continue;
        const m = p.re.exec(key);
        if (!m) continue;
        // values may themselves be translatable UI words (status names etc.)
        partial = p.to.replace(/\{(\d+)\}/g, (_, i) => { const at = p.order.indexOf(+i); const sv = String(at >= 0 ? m[at + 1] : ''); return this.HAN.test(sv) && sv.length < key.length ? this.t(sv) : sv; });
        if (full(partial)) out = partial;
        break;
      }
      if (out == null) {
        // "夜深了，" → "夜深了" + mapped punctuation
        const pm = key.match(/^(.*?[^，。：；！？、])([，。：；！？、])$/);
        const core = pm ? this.t(pm[1]) : null;
        if (pm && full(core)) out = core.replace(/[.:;!?,]\s*$/, '') + this.PUNCT[pm[2]];
      }
      if (out == null) out = this.pieces(key);
      if (out == null) out = partial;   // best effort: some values stay untranslated
    }
    if (this.cache.size > 20000) this.cache.clear();
    this.cache.set(key, out == null ? null : out);
    return out == null ? src : lead + out + trail;
  },

  /** composite text such as "思考 自动" or "电脑上已有：/usr/bin/gcc": translate the parts when each Chinese part is known */
  pieces(key) {
    const known = (x) => {
      if (!this.HAN.test(x)) return x;
      const v = this.t(x);
      if (v !== x && !this.HAN.test(v)) return v;
      const c = this.cat.entries[x + '：'];   // labels are often catalogued with their colon ("AI 请求：")
      return c != null && !this.HAN.test(c) ? c.replace(/[:：]\s*$/, '') : null;
    };
    // sentences first ("…电脑上。 还没有工程？"), then separators (：· | 、), then spaces
    const sents = key.split(/(?<=[。！？])\s*/).filter(Boolean);
    for (let k = sents.length - 1; k >= 1; k--) {
      const a = known(sents.slice(0, k).join(' ')), b = a != null ? known(sents.slice(k).join(' ')) : null;
      if (a != null && b != null) return a.trim() + ' ' + b.trim();
    }
    for (const sep of [/(\s*[：·|、]\s*)/, /(\s+)/]) {
      const parts = key.split(sep);
      if (parts.length < 3) continue;
      let ok = true;
      const outp = parts.map((x, i) => {
        if (i % 2 === 1) return /[：、]/.test(x) ? (x.includes('：') ? ': ' : ', ') : x;
        const v = known(x);
        if (v == null) ok = false;
        return v;
      });
      if (ok) return outp.join('');
    }
    // trailing remark in full-width parentheses: "内置工具或 Keil（未真机验证）"
    const pm = key.match(/^(.+?)\s*(（[^（）]+）)$/);
    if (pm) { const a = known(pm[1]), b = known(pm[2]); if (a != null && b != null) return a + ' ' + b.trim(); }
    return null;
  },

  patterns() {
    if (!this._pats) this._pats = (this.cat.patterns || []).map(([re, to, order, anchor]) => ({ re: new RegExp(re), to, order, anchor }));
    return this._pats;
  },

  skip(el) { return !!(el && el.closest && el.closest(this.SKIP)); },
  // attributes are UI text even on .mono inputs; only real content containers keep theirs
  SKIP_ATTR: '.md, .bubble, pre, code, [contenteditable], .textLayer, .serial-out, .term, .hl, .no-i18n',
  attrs(n) {
    if (!n.getAttribute || n.closest(this.SKIP_ATTR)) return;
    for (const a of ['title', 'placeholder', 'aria-label', 'alt', 'data-tip']) {
      const v = n.getAttribute(a);
      if (v && this.HAN.test(v)) { const tv = this.t(v); if (tv !== v) n.setAttribute(a, tv); }
    }
  },

  node(n) {
    if (n.nodeType === 3) {
      if (!this.HAN.test(n.nodeValue) || this.skip(n.parentElement) || (n.parentElement && n.parentElement.closest(this.FIELD))) return;
      const v = this.t(n.nodeValue);
      if (v !== n.nodeValue) n.nodeValue = v;
      return;
    }
    if (n.nodeType !== 1) return;
    this.attrs(n);
    if (this.skip(n)) return;
    if (n.tagName === 'INPUT' && /^(button|submit)$/i.test(n.type) && this.HAN.test(n.value)) n.value = this.t(n.value);
    if (n.matches && n.matches(this.FIELD)) return;
    const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: (x) => {
        if (x.nodeType === 1 && this.skip(x)) { this.attrs(x); x.querySelectorAll('[title], [placeholder], [aria-label], [data-tip]').forEach((y) => this.attrs(y)); return NodeFilter.FILTER_REJECT; }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let x = w.nextNode();
    while (x) { if (x !== n) this.node(x); x = w.nextNode(); }
  },

  start() {
    this.cat = window.ZC_I18N || null;
    if (!this.cat || this.lang === 'zh-CN') return;
    document.title = this.t(document.title);
    this.node(document.body);
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'characterData') this.node(m.target);
        else if (m.type === 'attributes') this.node(m.target);
        else m.addedNodes.forEach((x) => this.node(x));
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['title', 'placeholder', 'aria-label', 'alt', 'data-tip'] });
  },
};
document.addEventListener('DOMContentLoaded', () => ZI18N.start());
