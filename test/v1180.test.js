'use strict';
// 1.18.0：平台识别、规则卡注入、交付前自检、命令风险分级
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const M = (n) => require(path.join(__dirname, '..', 'app', 'src', 'main', n));
const P = M('platform');
const R = M('rules');
const D = M('deliverycheck');
const K = M('risk');

function tmpProject(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc1180-'));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    fs.writeFileSync(path.join(d, rel), body);
  }
  return d;
}

// ---------------- 平台识别 ----------------
test('平台识别：从工程文件识别 Zephyr / ESP-IDF / STM32 HAL / FreeRTOS', () => {
  const z = tmpProject({ 'CMakeLists.txt': 'cmake_minimum_required(VERSION 3.20)\nfind_package(Zephyr REQUIRED)\n', 'prj.conf': 'CONFIG_GPIO=y\n', 'src/main.c': '#include <zephyr/kernel.h>\n' });
  assert.strictEqual(P.detect({ projectPath: z }).primary, 'zephyr');
  const e = tmpProject({ 'sdkconfig': 'CONFIG_IDF_TARGET="esp32"\n', 'main/app.c': '#include "esp_wifi.h"\n#include "freertos/FreeRTOS.h"\n' });
  const de = P.detect({ projectPath: e });
  assert.strictEqual(de.primary, 'esp_idf');
  assert.ok(de.platforms.some((p) => p.id === 'freertos'), 'ESP-IDF 工程同时识别出 FreeRTOS');
  const s = tmpProject({ 'demo.ioc': 'Mcu.Family=STM32F4\n', 'Core/Inc/FreeRTOSConfig.h': '', 'Core/Src/main.c': '#include "stm32f4xx_hal.h"\n' });
  const ds = P.detect({ projectPath: s });
  assert.strictEqual(ds.primary, 'stm32_hal');
  assert.ok(ds.platforms.some((p) => p.id === 'freertos'));
});

test('平台识别：只有用户文字时也能识别；单个弱关键词不足以命中', () => {
  assert.strictEqual(P.detect({ text: '用 ESP-IDF 写一个 Wi-Fi 连接程序' }).primary, 'esp_idf');
  assert.strictEqual(P.detect({ text: '帮我写个函数' }).primary, null);
  assert.strictEqual(P.detect({ text: 'Arduino' }).platforms.length, 0, 'Arduino 文字权重 1，不足 2');
});

test('平台识别：互斥平台证据悬殊时丢弃弱的一方并记录冲突', () => {
  const z = tmpProject({ 'CMakeLists.txt': 'find_package(Zephyr)\n', 'prj.conf': '', 'src/main.c': '#include <zephyr/kernel.h>\n' });
  const d = P.detect({ projectPath: z, text: '参考 HAL_GPIO_WritePin(GPIOA, GPIO_PIN_5, 1) 改一下' });
  assert.strictEqual(d.primary, 'zephyr');
  assert.ok(!d.platforms.some((p) => p.id === 'stm32_hal'));
  assert.ok(d.conflicts.length >= 1);
});

// ---------------- 规则卡 ----------------
test('规则卡：写代码的任务注入硬性规则，附出处和审计记录', () => {
  const det = P.detect({ text: '用 Zephyr 写一个 GPIO 按键中断驱动，按下后点灯' });
  const sel = R.select({ detection: det, text: '用 Zephyr 写一个 GPIO 按键中断驱动，按下后点灯' });
  assert.ok(sel.text.includes('Z-ISR-NO-BLOCK'));
  assert.ok(sel.text.includes('出处'));
  assert.ok(sel.audit.hit.includes('Z-ISR-NO-BLOCK'));
  assert.ok(sel.audit.rules_hash && sel.audit.rules_hash.length === 16);
});

test('规则卡：闲聊 / 概念问题不注入；未识别平台显式记录"未命中"', () => {
  const det = P.detect({ text: '什么是 FreeRTOS 的任务通知' });
  const sel = R.select({ detection: det, text: '什么是 FreeRTOS 的任务通知' });
  assert.strictEqual(sel.text, '');
  const none = R.select({ detection: P.detect({ text: '写一个冒泡排序' }), text: '写一个冒泡排序' });
  assert.strictEqual(none.text, '');
  assert.match(none.audit.reason, /未命中/);
});

test('规则卡：注入受字数预算限制，超出部分记为跳过', () => {
  const det = P.detect({ text: '用 ESP-IDF 和 FreeRTOS 写 Wi-Fi 重连、中断、定时器、看门狗、DMA 任务' });
  const sel = R.select({ detection: det, text: '用 ESP-IDF 和 FreeRTOS 写 Wi-Fi 重连、中断 isr、定时器 timer、看门狗 watchdog、DMA 任务 task xTaskCreate', budget: 600 });
  assert.ok(sel.audit.chars <= 600);
  assert.ok(sel.audit.skipped.some((x) => x.reason === '超出注入预算'));
});

test('规则卡：每条规则都有出处，kind 合法', () => {
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'app', 'src', 'main', 'rules'))) {
    const c = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'rules', f), 'utf8'));
    const ids = new Set(c.sources.map((s) => s.id));
    for (const r of c.rules) {
      assert.ok(['hard', 'conditional', 'advice'].includes(r.kind), r.id);
      assert.ok(ids.has(r.source), r.id + ' 出处');
      if (r.when) new RegExp(r.when, 'i');
    }
  }
});

// ---------------- 交付前自检 ----------------
const block = (code) => '```c\n' + code + '\n```';

test('自检：注释和字符串里出现的函数名不算调用', () => {
  const r = D.check({ text: block('/* 中断里绝不能 k_sleep */\nstatic void cb(const struct device *d, struct gpio_callback *c, uint32_t p) { printk("k_sleep(1)"); }'), platforms: ['zephyr'] });
  assert.strictEqual(r.errors, 0);
});

test('自检：识别各平台中断上下文里的阻塞调用', () => {
  const z = D.check({ text: block('static void cb(const struct device *d, struct gpio_callback *c, uint32_t p) { k_msleep(5); }'), platforms: ['zephyr'] });
  assert.strictEqual(z.errors, 1);
  const e = D.check({ text: block('static void IRAM_ATTR isr(void *a) { xQueueSend(q, &a, 0); }\nvoid app_main(void){ gpio_isr_handler_add(4, isr, NULL); }'), platforms: ['esp_idf', 'freertos'] });
  assert.strictEqual(e.errors, 1, '两张规则卡指向同一处只报一次');
  const ok = D.check({ text: block('static void IRAM_ATTR isr(void *a) { BaseType_t w = pdFALSE; xQueueSendFromISR(q, &a, &w); portYIELD_FROM_ISR(w); }'), platforms: ['esp_idf', 'freertos'] });
  assert.strictEqual(ok.errors, 0, 'FromISR 版本不报');
  const h = D.check({ text: block('void HAL_GPIO_EXTI_Callback(uint16_t pin) { HAL_Delay(10); }'), platforms: ['stm32_hal'] });
  assert.strictEqual(h.errors, 1);
});

test('自检：初始化顺序只在确定时报错（跨函数不按文件位置判断）', () => {
  const cross = D.check({ text: block('static void wifi_up(void){ esp_wifi_init(&c); }\nvoid app_main(void){ nvs_flash_init(); wifi_up(); }'), platforms: ['esp_idf'] });
  assert.strictEqual(cross.errors, 0);
  const missing = D.check({ text: block('void app_main(void){ esp_wifi_init(&c); }'), platforms: ['esp_idf'] });
  assert.strictEqual(missing.errors, 1);
  const wrong = D.check({ text: block('void app_main(void){ esp_wifi_init(&c); nvs_flash_init(); }'), platforms: ['esp_idf'] });
  assert.strictEqual(wrong.errors, 1);
});

test('自检：弃用 API 和缺少就绪检查只给警告', () => {
  const r = D.check({ text: block('void f(void){ const struct device *d = DEVICE_DT_GET(DT_NODELABEL(i2c0)); i2c_slave_register(d, 0); }'), platforms: ['zephyr'] });
  assert.strictEqual(r.errors, 0);
  assert.strictEqual(r.warnings, 2);
});

test('自检：工程自带 HAL 头文件时核对函数是否存在（防编造 API）', () => {
  const d = tmpProject({ 'Drivers/STM32F4xx_HAL_Driver/Inc/stm32f4xx_hal_gpio.h': 'void HAL_GPIO_WritePin(GPIO_TypeDef *p, uint16_t pin, int s);\nvoid HAL_GPIO_TogglePin(GPIO_TypeDef *p, uint16_t pin);\n', 'Core/Src/main.c': '#include "stm32f4xx_hal.h"\nint main(void){ HAL_GPIO_TogglePin(GPIOA, 5); HAL_GPIO_BlinkPin(GPIOA, 5); }\n' });
  const r = D.check({ files: [path.join(d, 'Core/Src/main.c')], platforms: ['stm32_hal'], projectPath: d });
  assert.strictEqual(r.verification_level, 'static+symbols');
  assert.strictEqual(r.errors, 1);
  assert.match(r.issues[0].msg, /HAL_GPIO_BlinkPin/);
});

test('自检：没有代码时验证级别为 none，不打扰', () => {
  const r = D.check({ text: '好的，已经说明了原理。', platforms: ['zephyr'] });
  assert.strictEqual(r.verification_level, 'none');
});

// ---------------- 命令风险分级 ----------------
test('风险：只读命令为低风险', () => {
  const w = '/proj';
  for (const c of ['ls -la', 'cd "/proj" && grep -rn HAL_Init Core', 'git status', 'git log --oneline -5', 'cat src/main.c | head -40', 'find . -name "*.c"', 'arm-none-eabi-gcc --version', 'Get-ChildItem -Recurse', 'ls 2>/dev/null', 'sed -n 1,20p a.c']) {
    assert.strictEqual(K.classifyCommand(c, { workdir: w }).tier, 'low', c);
  }
});

test('风险（严格模式，1.20.0 起需要在设置里打开）：有副作用或看不懂的命令不算低风险', () => {
  const w = '/proj';
  for (const c of ['rm -f build.log', 'pip install pyserial', 'curl -o x https://e.com/x', 'echo hi > /etc/x', 'cat a | sh', 'echo $(whoami)', 'find . -name "*.o" -delete', 'sed -i s/a/b/ main.c', 'git commit -m x', 'git branch -D old', 'python build.py', 'some_tool --flag']) {
    assert.strictEqual(K.classifyCommand(c, { workdir: w, trusted: true, relaxed: false }).tier, 'medium', c);
  }
});

test('风险（严格模式）：构建命令只在已信任项目、工作目录内、且不含烧录 / 清理时为低风险', () => {
  const w = '/proj';
  assert.strictEqual(K.classifyCommand('cd /proj && make -j4', { workdir: w, trusted: true, relaxed: false }).tier, 'low');
  assert.strictEqual(K.classifyCommand('cd /proj && make -j4', { workdir: w, trusted: false, relaxed: false }).tier, 'medium');
  assert.strictEqual(K.classifyCommand('cd /proj && make flash', { workdir: w, trusted: true, relaxed: false }).tier, 'medium');
  assert.strictEqual(K.classifyCommand('idf.py build', { workdir: w, trusted: true, relaxed: false }).tier, 'low');
  assert.strictEqual(K.classifyCommand('idf.py -p COM3 flash', { workdir: w, trusted: true, relaxed: false }).tier, 'medium');
  assert.strictEqual(K.classifyCommand('west flash', { workdir: w, trusted: true, relaxed: false }).tier, 'medium');
  assert.strictEqual(K.classifyCommand('cd /tmp && make', { workdir: w, trusted: true, relaxed: false }).tier, 'medium');
  assert.strictEqual(K.classifyCommand('gcc -c main.c -o /etc/main.o', { workdir: w, trusted: true, relaxed: false }).tier, 'medium');
  assert.strictEqual(K.classifyCommand('make > build.log 2>&1', { workdir: w, trusted: true, relaxed: false }).tier, 'low');
});
