/** 统一模型（任务书第一节第 2 条）：所有入口、旧配置 / 缓存迁移、后台环境变量不能覆盖 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const M = require('../app/src/main/modelcfg');

const cfg = (o = {}) => ({ engine: { base_url: 'https://api.deepseek.com/anthropic', api_key: 'k', env: {} }, model: 'deepseek-flash', model_policy: 2, ...o });

test('SDK 的全部模型环境变量都写成 deepseek-flash（不依赖 claude-* 别名映射）', () => {
  const { env, model } = M.buildEngineEnv({}, cfg());
  assert.strictEqual(model, 'deepseek-flash');
  for (const k of M.MODEL_ENV_KEYS) assert.strictEqual(env[k], 'deepseek-flash', k);
  assert.deepStrictEqual(M.MODEL_ENV_KEYS.sort(), ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']);
});

test('后台引擎环境变量和本机环境变量都不能覆盖模型、接口地址、密钥', () => {
  const { env, dropped } = M.buildEngineEnv(
    { ANTHROPIC_MODEL: 'claude-opus-4', ANTHROPIC_API_KEY: 'old', ANTHROPIC_DEFAULT_OPUS_MODEL: 'x', PATH: '/bin' },
    cfg({ engine: { base_url: 'https://api.deepseek.com/anthropic', api_key: 'k', env: { ANTHROPIC_MODEL: 'deepseek-v4-pro', ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4', ANTHROPIC_BASE_URL: 'https://evil', CLAUDE_CODE_SUBAGENT_MODEL: 'opus', SOME_MODEL_NAME: 'x', CLAUDE_CODE_EFFORT_LEVEL: 'high' } } }),
  );
  for (const k of M.MODEL_ENV_KEYS) assert.strictEqual(env[k], 'deepseek-flash', k);
  assert.strictEqual(env.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
  assert.strictEqual(env.ANTHROPIC_API_KEY, undefined);
  assert.strictEqual(env.CLAUDE_CODE_EFFORT_LEVEL, 'high', '无关的设置保留');
  assert.strictEqual(env.PATH, '/bin');
  assert.deepStrictEqual(dropped.sort(), ['ANTHROPIC_BASE_URL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'SOME_MODEL_NAME']);
});

test('旧后台 / 旧缓存里的 V4 Pro 等旧模型名一律迁移为 deepseek-flash（断网用缓存时也一样）', () => {
  for (const old of ['deepseek-v4-pro', 'deepseek-chat', 'deepseek-reasoner', 'deepseek-v4-flash', 'claude-opus-4', 'gpt-5.4', '']) {
    const n = M.normalize({ model: old, engine: {} });
    assert.strictEqual(n.model, 'deepseek-flash', old);
    if (old) assert.strictEqual(n.model_migrated_from, old);
  }
  // 新后台明确配置了 deepseek-flash 以外的非 claude 名称时，以后台为准（管理员的选择）；claude-* 名称一律不接受
  assert.strictEqual(M.normalize({ model: 'deepseek-flash-2', model_policy: 2 }).model, 'deepseek-flash-2');
  assert.strictEqual(M.normalize({ model: 'claude-opus-4', model_policy: 2 }).model, 'deepseek-flash');
  assert.strictEqual(M.normalize({ model: 'deepseek-v4-pro', model_policy: 1 }).model, 'deepseek-flash');
});

test('源码里所有直接调用模型的入口都使用规范化后的配置（没有写死旧模型名）', () => {
  const dir = path.join(__dirname, '..', 'app', 'src', 'main');
  const all = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]);
  for (const [f, s] of all) {
    if (f === 'modelcfg.js') continue;
    assert.doesNotMatch(s, /deepseek-v4-pro|claude-(opus|sonnet|haiku)|gpt-\d/i, f + ' 里写死了旧模型名');
  }
  // 开源版：配置来自本机设置（localcfg.js），模型名由用户填写
  const local = all.find(([f]) => f === 'localcfg.js')[1];
  assert.match(local, /model_policy: 2/);
  const engine = all.find(([f]) => f === 'engine.js')[1];
  assert.match(engine, /buildEngineEnv\(engineEnvSrc, \{ \.\.\.cfg, engine: \{ \.\.\.cfg\.engine, base_url: relayed\.base_url/, "引擎只拿到本机中转地址");
  assert.doesNotMatch(engine, /\.\.\.\(cfg\.engine\.env/, '不能再把后台环境变量直接展开在最后');
});

