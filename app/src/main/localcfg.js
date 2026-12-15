'use strict';
/**
 * Local AI endpoint configuration (open-source edition).
 *
 * ZCraft has no account system and no backend server: the user enters their own AI endpoint
 * (any Anthropic Messages-compatible API: DeepSeek, Moonshot Kimi, Zhipu GLM, Anthropic, ...)
 * in Settings. The API key is stored encrypted on this machine only (see store.getAiKey).
 *
 * build() returns the same configuration shape the engine has always consumed, so the rest of the
 * code base does not need to know where the configuration comes from.
 */
const store = require('./store');

// Known Anthropic-compatible endpoints. Only DeepSeek's model name is pre-filled (the configuration the project is
// developed and tested with); for the others, enter the model name from the provider's documentation.
const PRESETS = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/anthropic', model: 'deepseek-flash', images: true },
  { id: 'kimi', name: 'Moonshot Kimi', baseUrl: 'https://api.moonshot.cn/anthropic', model: '' },
  { id: 'glm', name: 'Zhipu GLM', baseUrl: 'https://open.bigmodel.cn/api/anthropic', model: '' },
  { id: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: '' },
  { id: 'custom', name: 'Custom', baseUrl: '', model: '' },
];

function settings() {
  const s = store.getSettings();
  const ai = { ...(s.ai || {}) };
  // Environment overrides (used by automated tests and command-line launches)
  if (process.env.ZCRAFT_AI_BASE_URL) ai.baseUrl = process.env.ZCRAFT_AI_BASE_URL;
  if (process.env.ZCRAFT_AI_MODEL) ai.model = process.env.ZCRAFT_AI_MODEL;
  return ai;
}

/** Engine configuration built from local settings. Throws a readable error when the endpoint is not configured. */
function build({ strict = false } = {}) {
  const ai = settings();
  const key = store.getAiKey();
  const baseUrl = String(ai.baseUrl || '').trim().replace(/\/+$/, '');
  const model = String(ai.model || '').trim();
  if (strict && (!baseUrl || !key || !model)) {
    const e = new Error('请先在「设置 → AI 接口」里填写接口地址、API Key 和模型名称。');
    e.code = 'ai_not_configured';
    throw e;
  }
  return {
    engine: { base_url: baseUrl, api_key: key, env: {} },
    model: model || 'deepseek-flash',
    model_policy: 2,                       // the configured model is used as-is
    vision_enabled: !!key,
    native_images: ai.nativeImages !== false,
    ctx_edit: ai.ctxEdit === false ? false : {},
    context_soft: Number(ai.contextSoft) || 0,
    context_hard: Number(ai.contextHard) || 0,
    store_chats: false,
    task_summary_enabled: false,
  };
}

/** What the settings page may show (never the key itself) */
function publicView() {
  const ai = settings();
  const key = store.getAiKey();
  return {
    baseUrl: ai.baseUrl || '', model: ai.model || '', nativeImages: ai.nativeImages !== false, ctxEdit: ai.ctxEdit !== false,
    hasKey: !!key, keyHint: key ? key.slice(0, 3) + '…' + key.slice(-4) : '', presets: PRESETS,
  };
}

function save(patch = {}) {
  const cur = store.getSettings().ai || {};
  const next = { ...cur };
  for (const k of ['baseUrl', 'model']) if (patch[k] !== undefined) next[k] = String(patch[k]).trim();
  for (const k of ['nativeImages', 'ctxEdit']) if (patch[k] !== undefined) next[k] = !!patch[k];
  store.setSettings({ ai: next });
  if (patch.apiKey !== undefined) store.setAiKey(patch.apiKey);
  return publicView();
}

/**
 * Minimal Messages API call against the configured endpoint (used by the connection test and image
 * reading outside a chat turn). Goes straight to the user's endpoint; nothing else is contacted.
 */
async function message({ content, maxTokens = 1024, system = '', timeout = 120000, cfg = null } = {}) {
  const c = cfg || build({ strict: true });
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(c.engine.base_url + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': c.engine.api_key, authorization: 'Bearer ' + c.engine.api_key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: c.model, max_tokens: maxTokens, ...(system ? { system } : {}), messages: [{ role: 'user', content }] }),
      signal: ctrl.signal,
    });
    const txt = await res.text();
    let j = null;
    try { j = JSON.parse(txt); } catch { /* not JSON */ }
    if (!res.ok) {
      const msg = (j && j.error && (j.error.message || j.error.type)) || txt.slice(0, 200) || ('HTTP ' + res.status);
      const e = new Error(`AI 接口返回错误（HTTP ${res.status}）：${msg}`);
      e.status = res.status;
      throw e;
    }
    const text = ((j && j.content) || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    return { text, usage: (j && j.usage) || null, model: (j && j.model) || c.model, id: (j && j.id) || '' };
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error('AI 接口没有在规定时间内响应，请检查网络和接口地址。');
    if (e && e.cause && !e.status) throw new Error('无法连接 AI 接口：' + (e.cause.code || e.cause.message || e.message));
    throw e;
  } finally {
    clearTimeout(t);
  }
}

/** Settings page "Test connection" */
async function test(patch = null) {
  if (patch) save(patch);
  const t0 = Date.now();
  const r = await message({ content: 'Reply with the single word OK.', maxTokens: 512, timeout: 60000 });
  return { ok: true, ms: Date.now() - t0, model: r.model, reply: r.text.slice(0, 40) };
}

module.exports = { build, publicView, save, message, test, PRESETS };
