#!/usr/bin/env node
/**
 * Machine-translate the UI catalog (app/src/renderer/i18n/source.json) and build the runtime catalogs.
 *
 *   node scripts/i18n-translate.js translate en de   # translate missing entries with an Anthropic-compatible model
 *   node scripts/i18n-translate.js build             # build i18n/<lang>.js runtime files from <lang>.json
 *
 * Environment for "translate": ZCRAFT_TR_BASE_URL (default https://api.deepseek.com/anthropic),
 * ZCRAFT_TR_KEY (API key), ZCRAFT_TR_MODEL (default deepseek-flash).
 * Existing translations in <lang>.json are kept, so hand-made corrections survive re-runs.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, '..', 'app', 'src', 'renderer', 'i18n');
const LANGS = { en: 'English', de: 'German (Deutsch)' };

const GLOSSARY = {
  en: '烧录/下载(固件)=flash; 串口=serial port; 芯片适配包=chip support pack; 工作目录=working directory; 项目=project; 对话=chat; 接线=wiring; 主控=MCU; 开发板=dev board; 调试器=debug probe; 无人值守=unattended; 讲解=explanation; 授权=permission; 撤销=undo; 检查点=checkpoint; 资料空间=Files; 资源中心=Resources; 插件=Plugins; 定时任务=Scheduled tasks; 主页=Home; 项目记忆=project memory; 工程资产=project assets; 逻辑分析仪=logic analyzer; 交付前自检=pre-delivery check; 复现=reproduce',
  de: '烧录/下载(固件)=flashen; 串口=serielle Schnittstelle; 芯片适配包=Chip-Supportpaket; 工作目录=Arbeitsverzeichnis; 项目=Projekt; 对话=Chat; 接线=Verdrahtung; 主控=MCU; 开发板=Entwicklungsboard; 调试器=Debug-Probe; 无人值守=unbeaufsichtigt; 讲解=Erklärung; 授权=Berechtigung; 撤销=rückgängig machen; 检查点=Checkpoint; 资料空间=Dateien; 资源中心=Ressourcen; 插件=Plugins; 定时任务=Geplante Aufgaben; 主页=Start; 项目记忆=Projektgedächtnis; 工程资产=Projekt-Assets; 逻辑分析仪=Logikanalysator; 交付前自检=Prüfung vor der Auslieferung; 复现=reproduzieren',
};

function system(lang) {
  return [
    `You translate user-interface text of ZCraft, a desktop AI agent for embedded development (STM32, GD32, 51 MCUs, Keil, GCC, OpenOCD), from Simplified Chinese into ${LANGS[lang]}.`,
    'Rules:',
    '- Return ONLY a JSON array of strings, same length and order as the input array. No comments, no code fences.',
    '- Keep placeholders like {0}, {1} exactly as they are (same count), moving them where the target grammar needs them.',
    '- Many inputs are fragments of a longer sentence (they may start or end with punctuation, or a word). Translate the fragment as a fragment; keep leading/trailing punctuation and spaces in the corresponding position, converting full-width Chinese punctuation to the target language style (，→ ", " ；→ "; " ：→ ": " 。→ ". " （）→ " ()" ).',
    '- Keep technical terms, product names, file names, code identifiers, register names, units, keyboard shortcuts and command names unchanged (e.g. STM32F103, HAL, Keil MDK, ST-Link, Ctrl+K, project_context, .uvprojx).',
    '- UI style: concise, plain, friendly; sentence case; no exclamation marks.',
    `- Glossary: ${GLOSSARY[lang]}`,
  ].join('\n');
}

async function call(lang, batch, cfg) {
  const body = { model: cfg.model, max_tokens: 16000, system: system(lang), messages: [{ role: 'user', content: JSON.stringify(batch) }] };
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(cfg.base + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body) });
      const j = await res.json();
      if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + JSON.stringify(j).slice(0, 200));
      const txt = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim().replace(/^```(json)?|```$/g, '').trim();
      const arr = JSON.parse(txt);
      if (!Array.isArray(arr) || arr.length !== batch.length) throw new Error('length mismatch ' + (arr && arr.length) + ' vs ' + batch.length);
      return arr.map((t, i) => {
        const ph = (s) => (String(s).match(/\{\d+\}/g) || []).sort().join(',');
        return typeof t === 'string' && ph(t) === ph(batch[i]) ? t : null;
      });
    } catch (e) {
      if (attempt === 4) { console.error(`[${lang}] batch failed: ${e.message}`); return batch.map(() => null); }
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

async function translate(langs) {
  const src = JSON.parse(fs.readFileSync(path.join(DIR, 'source.json'), 'utf8'));
  const cfg = { base: (process.env.ZCRAFT_TR_BASE_URL || 'https://api.deepseek.com/anthropic').replace(/\/+$/, ''), key: process.env.ZCRAFT_TR_KEY || '', model: process.env.ZCRAFT_TR_MODEL || 'deepseek-flash' };
  if (!cfg.key) throw new Error('set ZCRAFT_TR_KEY');
  for (const lang of langs) {
    const file = path.join(DIR, lang + '.json');
    const have = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    const todo = src.filter((k) => !have[k]);
    console.log(`[${lang}] ${todo.length} to translate`);
    const batches = [];
    for (let i = 0; i < todo.length; i += 80) batches.push(todo.slice(i, i + 80));
    let next = 0, done = 0;
    const worker = async () => {
      while (next < batches.length) {
        const b = batches[next++];
        const r = await call(lang, b, cfg);
        b.forEach((k, i) => { if (r[i]) have[k] = r[i]; });
        done++;
        if (done % 10 === 0) { fs.writeFileSync(file, JSON.stringify(have, null, 1)); console.log(`[${lang}] ${done}/${batches.length}`); }
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    const sorted = Object.fromEntries(Object.keys(have).sort().map((k) => [k, have[k]]));
    fs.writeFileSync(file, JSON.stringify(sorted, null, 1) + '\n');
    console.log(`[${lang}] ${Object.keys(sorted).length}/${src.length} translated`);
  }
}

/** runtime catalog: exact entries + patterns ({0} → capture group) */
function build() {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const lang of Object.keys(LANGS)) {
    const file = path.join(DIR, lang + '.json');
    if (!fs.existsSync(file)) continue;
    const map = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = {};
    const patterns = [];
    // full-width punctuation left in a translation reads oddly in Latin text
    const latin = (v) => (/[㐀-鿿]/.test(v) ? v : v.replace(/\s*（/g, ' (').replace(/）/g, ')').replace(/：\s*/g, ': ').replace(/，\s*/g, ', ').replace(/；\s*/g, '; ').replace(/^ \(/, '(').replace(/ {2,}/g, ' '));
    for (const [k, v0] of Object.entries(map)) {
      const v = latin(v0);
      if (/\{\d+\}/.test(k)) {
        const order = [];
        const re = '^' + k.split(/(\{\d+\})/).map((p) => { const m = /^\{(\d+)\}$/.exec(p); if (m) { order.push(+m[1]); return '([\\s\\S]+?)'; } return esc(p); }).join('') + '$';
        const anchor = (k.replace(/\{\d+\}/g, '\u0000').split('\u0000').sort((a, b) => b.length - a.length)[0] || '').trim();
        if (anchor.length < 2) continue;   // too generic to match safely
        patterns.push([re, v, order, anchor]);
      } else entries[k] = v;
    }
    // aliases without leading / trailing punctuation: "。留空表示不修改" is also found as "留空表示不修改"
    for (const [k, v] of Object.entries(entries)) {
      const bare = k.replace(/^[，。：；、！？\s]+|[，。：；、！？\s]+$/g, '');
      if (bare && bare !== k && /[㐀-鿿]/.test(bare) && entries[bare] == null) entries[bare] = v.replace(/^[.,:;!?\s]+|[.,:;\s]+$/g, '');
    }
    // most specific first: more literal text, then fewer placeholders
    const lit = (p) => p[0].replace(/\(\[\\s\\S\]\+\?\)/g, '').length;
    patterns.sort((a, b) => lit(b) - lit(a) || a[2].length - b[2].length);
    const js = `/* generated by scripts/i18n-translate.js build — do not edit; edit ${lang}.json instead */\nwindow.ZC_I18N = ${JSON.stringify({ lang, entries, patterns })};\n`;
    fs.writeFileSync(path.join(DIR, lang + '.js'), js);
    console.log(`${lang}.js: ${Object.keys(entries).length} entries, ${patterns.length} patterns, ${(js.length / 1024).toFixed(0)} KB`);
  }
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'translate') translate(rest.length ? rest : Object.keys(LANGS)).catch((e) => { console.error(e.message); process.exit(1); });
else if (cmd === 'build') build();
else console.log('usage: i18n-translate.js translate [en de] | build');
