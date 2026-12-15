'use strict';
/**
 * 统一模型配置（1.7.0，任务书第一节第 2 条）
 *
 * 所有模型调用（主 Agent、子任务、小模型、标题 / 摘要、环境自检）统一使用 deepseek-flash。
 * 已核对（2026-11-29，DeepSeek 官方文档）：
 *   - API 模型名 deepseek-flash 对应 DeepSeek-V4.1-Flash-1017，支持图片输入；
 *   - Anthropic 兼容接口会把 claude-opus* 映射到 deepseek-v4-pro，claude-sonnet / claude-haiku 映射到 deepseek-flash，
 *     所以不能依赖 claude-* 别名，必须把 SDK 的每个模型入口都显式写成 deepseek-flash；
 *   - deepseek-flash 是会随官方更新而变化的别名，本程序无法锁定到某个日期版本（实际服务版本以响应为准）。
 *
 * 规则：
 *   1. 后台下发 model_policy >= 2 的配置时，以后台的 model 为准（管理员可以在后台修改）；
 *   2. 旧后台或旧缓存（没有 model_policy，或 model 是已停用的旧模型名）一律改用 deepseek-flash，并记录迁移来源；
 *   3. 后台"引擎环境变量"里任何与模型、接口地址、密钥有关的键都会被丢弃，不能覆盖统一模型设置。
 */

const UNIFIED_MODEL = 'deepseek-flash';
const MODEL_POLICY = 2;

/** SDK / Claude Code 运行时实际读取的模型相关环境变量（按 0.3.332 运行时核对） */
const MODEL_ENV_KEYS = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
];
/** 不允许被后台环境变量覆盖的键 */
const PROTECTED_ENV = new Set([
  ...MODEL_ENV_KEYS,
  'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY',
  'CLAUDE_CONFIG_DIR', 'ANTHROPIC_CUSTOM_HEADERS',
]);
const PROTECTED_PATTERN = /(^|_)MODEL($|_)|^ANTHROPIC_(DEFAULT|SMALL)_/;

/** 已停用、不能再隐式使用的模型名 */
const LEGACY = /^(deepseek-v4-pro|deepseek-v4-flash(-vision-exp)?|deepseek-chat|deepseek-reasoner|gpt-|claude-|o\d)/i;

function resolveModel(cfg) {
  const raw = String((cfg && cfg.model) || '').trim();
  const policy = Number((cfg && cfg.model_policy) || 0);
  if (policy >= MODEL_POLICY && raw && !/^claude/i.test(raw)) return { model: raw, migrated_from: null };
  if (!raw) return { model: UNIFIED_MODEL, migrated_from: null, reason: '配置里没有模型名' };
  if (raw === UNIFIED_MODEL) return { model: UNIFIED_MODEL, migrated_from: null };
  return { model: UNIFIED_MODEL, migrated_from: raw, reason: LEGACY.test(raw) ? '旧模型配置，已统一为 deepseek-flash' : '旧版本后台下发的模型名，已统一为 deepseek-flash' };
}

/** 规范化后台配置（登录、刷新、离线缓存都经过这里） */
function normalize(cfg) {
  if (!cfg || typeof cfg !== 'object') return cfg;
  const r = resolveModel(cfg);
  const out = { ...cfg, model: r.model };
  if (r.migrated_from) out.model_migrated_from = r.migrated_from;
  if (out.vision_model) out.vision_model = resolveModel({ model: out.vision_model, model_policy: out.model_policy }).model;
  return out;
}

/**
 * 生成交给 SDK 的环境变量。顺序：进程环境 → 后台附加变量（过滤后）→ 本程序强制项（最后写入，不可覆盖）。
 * 返回 { env, dropped }，dropped 为被丢弃的后台键（写日志用，不含值）。
 */
function buildEngineEnv(processEnv, cfg, extra = {}) {
  const env = { ...processEnv };
  for (const k of [...PROTECTED_ENV]) delete env[k];
  for (const k of Object.keys(env)) if (PROTECTED_PATTERN.test(k) && /^(ANTHROPIC|CLAUDE)_/.test(k)) delete env[k];
  const dropped = [];
  for (const [k, v] of Object.entries((cfg.engine && cfg.engine.env) || {})) {
    if (PROTECTED_ENV.has(k) || PROTECTED_PATTERN.test(k)) { dropped.push(k); continue; }
    env[k] = String(v);
  }
  const model = resolveModel(cfg).model;
  Object.assign(env, extra, {
    ANTHROPIC_BASE_URL: cfg.engine.base_url,
    ANTHROPIC_AUTH_TOKEN: cfg.engine.api_key,
  });
  for (const k of MODEL_ENV_KEYS) env[k] = model;
  return { env, dropped, model };
}

module.exports = { UNIFIED_MODEL, MODEL_POLICY, MODEL_ENV_KEYS, resolveModel, normalize, buildEngineEnv, LEGACY };
