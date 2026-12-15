'use strict';
// 1.20.0：SDK 语义检查、外设初始化依赖、独立验收（解析与判定）、思考深度预算、报错文字、命令放宽、工作目录快照、遗漏核对
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const M = (n) => require(path.join(__dirname, '..', 'app', 'src', 'main', n));
const S = M('sdkcheck');
const D = M('deliverycheck');
const unit = (file, src) => ({ file, src, code: D.stripCode(src) });

test('SDK 索引随客户端发布，四个平台都能加载', () => {
  for (const f of ['zephyr', 'espidf', 'freertos', 'stm32hal']) {
    const i = S.load(f);
    assert.ok(i && Object.keys(i.sym).length > 1000, f);
  }
  assert.ok(S.load('zephyr').versions.includes('v4.1.0'));
});

test('Zephyr：结构体成员写错（dma_config.error_callback_en）→ SDK-MEMBER，并给出相近的真实成员', () => {
  const src = '#include <zephyr/drivers/dma.h>\nstatic struct dma_config c = { .error_callback_en = 1, .block_count = 1 };\n';
  const r = S.check({ units: [unit('a.c', src)], platforms: ['zephyr'] });
  const i = r.issues.find((x) => x.rule === 'SDK-MEMBER');
  assert.ok(i && i.level === 'error');
  assert.match(i.msg, /error_callback_dis/);
});

test('ESP-IDF：GPIO_NUM_x 没有包含声明它的头文件 → SDK-HEADER；包含 driver/gpio.h 后通过', () => {
  const bad = '#include "driver/spi_master.h"\nvoid f(void){ spi_bus_config_t b = { .mosi_io_num = GPIO_NUM_23 }; spi_bus_initialize(SPI2_HOST, &b, SPI_DMA_CH_AUTO); }\n';
  const r1 = S.check({ units: [unit('a.c', bad)], platforms: ['esp_idf'] });
  assert.ok(r1.issues.some((x) => x.rule === 'SDK-HEADER' && /GPIO_NUM_23/.test(x.msg)));
  assert.ok(!r1.issues.some((x) => x.rule === 'SDK-MEMBER'), '匿名 union 里的成员不能误报');
  const r2 = S.check({ units: [unit('a.c', '#include "driver/gpio.h"\n' + bad)], platforms: ['esp_idf'] });
  assert.ok(!r2.issues.some((x) => x.rule === 'SDK-HEADER'));
});

test('编造的 SDK 函数 → SDK-SYMBOL；自己定义的同名函数不报', () => {
  const src = '#include "esp_log.h"\nvoid f(void){ esp_fake_function(1); }\n';
  assert.ok(S.check({ units: [unit('a.c', src)], platforms: ['esp_idf'] }).issues.some((x) => x.rule === 'SDK-SYMBOL'));
  const own = 'static void esp_fake_function(int x){ (void)x; }\n' + src;
  assert.ok(!S.check({ units: [unit('a.c', own)], platforms: ['esp_idf'] }).issues.some((x) => x.rule === 'SDK-SYMBOL'));
});

test('参数个数和 SDK 声明不一致 → SDK-ARGS', () => {
  const src = '#include <zephyr/kernel.h>\nint main(void){ k_msleep(10, 20); return 0; }\n';
  assert.ok(S.check({ units: [unit('a.c', src)], platforms: ['zephyr'] }).issues.some((x) => x.rule === 'SDK-ARGS'));
});

test('Kconfig：不存在的配置项 → SDK-KCONFIG；日志级别模板生成的名字、板级配置不报', () => {
  const r = S.check({ units: [unit('a.c', '#include <zephyr/kernel.h>\nint main(void){return 0;}\n')], platforms: ['zephyr'], confText: 'CONFIG_GPIO=y\nCONFIG_WIFI_BLE_COEX=y\nCONFIG_SENSOR_LOG_LEVEL_DBG=y\nCONFIG_BOARD_MY_THING=y\n' });
  const k = r.issues.filter((x) => x.rule === 'SDK-KCONFIG').map((x) => x.msg);
  assert.strictEqual(k.length, 1);
  assert.match(k[0], /WIFI_BLE_COEX/);
});

test('#if 块里的问题降为提醒；#define 宏体不检查', () => {
  const src = '#include "esp_log.h"\n#if CONFIG_IDF_TARGET_ESP32\nvoid f(void){ esp_fake_function(1); }\n#endif\n#define X esp_other_fake()\n';
  const r = S.check({ units: [unit('a.c', src)], platforms: ['esp_idf'] });
  assert.ok(r.issues.every((x) => x.level === 'warning'));
  assert.ok(!r.issues.some((x) => /esp_other_fake/.test(x.msg)));
});

test('包含了索引之外的头文件（第三方组件）时不判断"符号不存在"', () => {
  const src = '#include "esp_codec_dev.h"\nvoid f(void){ esp_codec_dev_open(0, 0); }\n';
  assert.ok(!S.check({ units: [unit('a.c', src)], platforms: ['esp_idf'] }).issues.some((x) => x.rule === 'SDK-SYMBOL'));
});

test('STM32 HAL：外设没有 MSP 初始化 / 时钟、GPIO 端口没开时钟 → 报错；补上后通过', () => {
  const bad = '#include "stm32f1xx_hal.h"\nI2C_HandleTypeDef hi2c1;\nint main(void){ hi2c1.Instance = I2C1; HAL_I2C_Init(&hi2c1); GPIO_InitTypeDef g = {0}; HAL_GPIO_Init(GPIOC, &g); }\n';
  const r = D.check({ text: '```c\n' + bad + '```', platforms: ['stm32_hal'] });
  assert.ok(r.issues.some((x) => x.rule === 'STM32-MSP'));
  assert.ok(r.issues.some((x) => x.rule === 'STM32-GPIOCLK'));
  const good = bad.replace('int main', 'void HAL_I2C_MspInit(I2C_HandleTypeDef *h){ __HAL_RCC_I2C1_CLK_ENABLE(); }\nint main').replace('HAL_GPIO_Init(GPIOC', '__HAL_RCC_GPIOC_CLK_ENABLE(); HAL_GPIO_Init(GPIOC');
  assert.strictEqual(D.check({ text: '```c\n' + good + '```', platforms: ['stm32_hal'] }).errors, 0);
});

test('回复里的 prj.conf 代码块参与 Kconfig 检查', () => {
  assert.match(D.confBlocks('```\nCONFIG_GPIO=y\nCONFIG_X_Y=y\n```\n```c\nint a;\n```'), /CONFIG_X_Y/);
  assert.strictEqual(D.confBlocks('```c\nint CONFIG_A = 1;\n```'), '');
});

test('独立验收：JSON 解析、格式校验、判定以阻塞项为准', async () => {
  const R = M('review');
  assert.deepStrictEqual(R.extractJson('前面有字 {"a":1} 后面也有'), { a: 1 });
  assert.ok(R._internal.validCriteria({ criteria: [{ item: 'x' }] }));
  assert.ok(!R._internal.validVerdict({ verdict: 'ok', items: [] }));
  // 用假的 query 模拟两个阶段：审查会话自称 pass 却列了阻塞项 → 程序判 fail
  const replies = ['{"criteria":[{"id":"C1","item":"状态用 int"}],"contract":[],"ambiguities":[]}', '{"verdict":"pass","items":[{"id":"C1","status":"pass"}],"blocking":[{"id":"C1","problem":"用了字符串"}]}'];
  const seen = [];
  const query = ({ prompt, options }) => { seen.push(options); const t = replies.shift(); return (async function* () { yield { type: 'assistant', message: { content: [{ type: 'text', text: t }] } }; yield { type: 'result', usage: { input_tokens: 1 } }; })(); };
  const r = await R.review({ query, model: 'm', env: {}, requirement: '状态机', code: 'x' });
  assert.strictEqual(r.verdict, 'fail');
  assert.strictEqual(r.failures.length, 1);
  assert.ok(seen.every((o) => Array.isArray(o.tools) && o.tools.length === 0 && Array.isArray(o.settingSources) && o.settingSources.length === 0 && !o.resume), '无工具、不加载项目设置、不续接会话');
  // 复验沿用冻结的清单：不再出题
  const replies2 = ['{"verdict":"pass","items":[{"id":"C1","status":"pass"}],"blocking":[]}'];
  const q2 = () => { const t = replies2.shift(); return (async function* () { yield { type: 'assistant', message: { content: [{ type: 'text', text: t }] } }; })(); };
  const r2 = await R.review({ query: q2, model: 'm', env: {}, requirement: '状态机', code: 'y', frozen: r.frozen });
  assert.strictEqual(r2.verdict, 'pass');
});

test('思考深度与步数预算：按分级自动选；即时档关闭思考', () => {
  const B = M('budget');
  assert.strictEqual(B.budgetFor({ tier: 'fast' }).depth, 'light');
  assert.strictEqual(B.budgetFor({ tier: 'complex' }).depth, 'deep');
  assert.ok(B.budgetFor({ tier: 'complex' }).reverse);
  assert.deepStrictEqual(B.budgetFor({ depth: 'instant' }).thinking, { type: 'disabled' });
  assert.ok(B.budgetFor({ depth: 'ultra' }).maxTurns > 80);
  assert.ok(B.UNUSED_BUILTINS.includes('ScheduleWakeup'));
});

test('报错文字不出现底层引擎名字；步数用完说明会自动续做', () => {
  const B = M('budget');
  const a = B.friendlyError('Claude Code returned an error result: Reached maximum number of turns (80)');
  assert.ok(!/Claude/.test(a) && /自动从断点继续/.test(a));
  assert.ok(!/Claude|Anthropic/.test(B.friendlyError('Claude Code returned an error result: Anthropic upstream boom')));
  assert.ok(M('retry').isMaxTurns('error_max_turns'));
});

test('命令放宽：工作目录内的脚本、文件操作、构建不问；删除、联网、写目录外仍问', () => {
  const R = M('risk');
  const w = '/tmp/w';
  for (const c of ['python gen.py', 'python -c "print(1)"', 'mkdir out && cp a.c out/', 'make -j4', 'node build.js 2>&1 | tail -3']) assert.strictEqual(R.classifyCommand(c, { workdir: w }).tier, 'low', c);
  for (const c of ['rm -rf out', 'pip install x', 'curl http://x', 'cp a.c /etc/x', 'python /etc/x.py', 'python -c "import os;os.remove(1)"']) assert.strictEqual(R.classifyCommand(c, { workdir: w }).tier, 'medium', c);
  assert.strictEqual(R.classifyCommand('make', { workdir: w, relaxed: false }).tier, 'medium', '严格模式下保持原来的行为');
});

test('工作目录快照：命令行生成的文件也能追踪；成果文件筛选', () => {
  const W = M('wssnap');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc1200-'));
  fs.writeFileSync(path.join(d, 'a.c'), 'x');
  const a = W.snapshot(d);
  fs.writeFileSync(path.join(d, 'out.pdf'), '%PDF');
  fs.writeFileSync(path.join(d, 'gen.py'), 'print(1)');
  fs.mkdirSync(path.join(d, 'node_modules'));
  fs.writeFileSync(path.join(d, 'node_modules', 'x.pdf'), 'x');
  const df = W.diff(a, W.snapshot(d));
  assert.deepStrictEqual(df.created.sort(), ['gen.py', 'out.pdf']);
  assert.deepStrictEqual(W.deliverables(d, df.created).map((x) => x.name), ['out.pdf']);
});

test('遗漏核对：原材料有图片、生成的 PDF 没有图片 → 提醒；PDF 有图片或用户说不要图片 → 不提醒', () => {
  const C = M('coverage');
  const W = M('wssnap');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc1200c-'));
  fs.writeFileSync(path.join(d, 'q1.png'), 'x');
  const before = W.snapshot(d);
  fs.writeFileSync(path.join(d, '真题.pdf'), '%PDF-1.4 text only');
  assert.ok(C.check({ before, root: d, created: ['真题.pdf'], requirement: '整理成 PDF' }));
  assert.strictEqual(C.check({ before, root: d, created: ['真题.pdf'], requirement: '整理成 PDF，不要图片' }), null);
  fs.writeFileSync(path.join(d, '真题.pdf'), '%PDF-1.4 /Subtype /Image');
  assert.strictEqual(C.check({ before, root: d, created: ['真题.pdf'], requirement: '整理成 PDF' }), null);
});
