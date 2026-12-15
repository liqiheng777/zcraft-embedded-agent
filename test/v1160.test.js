/**
 * 1.16.0：对话开始做硬件开发时提示"转为项目"
 * 运行：node --test test/v1160.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const PN = require('../app/src/main/projectnudge');

const chat = (texts, extra = {}) => ({ id: 'c', title: '新对话', messages: texts.map((t) => ({ role: 'user', text: t })), ...extra });
const turn = (tools, status = 'done') => ({ status, tools });

test('从对话里找芯片 / 板子型号：取最后提到的完整型号；常见板子名换成芯片', () => {
  assert.strictEqual(PN.findMcu(['用 STM32F103C8T6 点灯']), 'STM32F103C8T6');
  assert.strictEqual(PN.findMcu(['先用 stm32f103c8t6', '后来换成 STM32F411CEU6 了']), 'STM32F411CEU6');
  assert.strictEqual(PN.findMcu(['GD32F303RCT6 的串口']), 'GD32F303RCT6');
  assert.strictEqual(PN.findMcu(['STC89C52RC 数码管']), 'STC89C52RC');
  assert.strictEqual(PN.findMcu(['我有一块 Arduino Uno']), 'ATmega328P');
  assert.strictEqual(PN.findMcu(['ESP32-S3 连 WiFi']), 'ESP32-S3');
  assert.strictEqual(PN.findMcu(['atmega328p 读 ADC']), 'ATmega328P');
  assert.strictEqual(PN.findMcu(['PWM 的 PSC 和 ARR 怎么算']), '');
});

test('什么时候提示：编译 / 烧录 / 问接线 / 写工程代码；只提到型号的，第二轮才提示；纯问答不提示', () => {
  assert.deepStrictEqual(PN.shouldNudge(chat(['帮我编译']), turn([{ name: 'mcp__zcraft__gcc_build' }]), {}), { reason: '编译', mcu: '' });
  assert.strictEqual(PN.shouldNudge(chat(['烧进去']), turn([{ name: 'mcp__zcraft__gcc_flash' }]), {}).reason, '操作硬件');
  assert.strictEqual(PN.shouldNudge(chat(['DHT11 接哪']), turn([{ name: 'mcp__zcraft__wiring_ask' }]), {}).reason, '确认接线');
  assert.strictEqual(PN.shouldNudge(chat(['写个驱动']), turn([{ name: 'Write', file: 'User/dht11.c' }]), {}).reason, '编写工程代码');
  assert.strictEqual(PN.shouldNudge(chat(['写个说明']), turn([{ name: 'Write', file: 'README.md' }]), {}), null);
  // 只问了一句带型号的问题：不打扰；第二轮继续聊这块板子再提示
  assert.strictEqual(PN.shouldNudge(chat(['STM32F103C8T6 的 PC13 能输出 PWM 吗']), turn([]), {}), null);
  assert.deepStrictEqual(PN.shouldNudge(chat(['STM32F103C8T6 的 PC13 能输出 PWM 吗', '那 PA8 呢']), turn([]), {}), { reason: '开发 STM32F103C8T6', mcu: 'STM32F103C8T6' });
  assert.strictEqual(PN.shouldNudge(chat(['PWM 的 PSC 怎么算', '72MHz 呢']), turn([{ name: 'mcp__zcraft__calc_timer' }]), {}), null);
});

test('不提示的情况：已属于项目、已经提示过 / 以后再说、全局关闭、这一轮出错或被停止', () => {
  const t = turn([{ name: 'mcp__zcraft__gcc_build' }]);
  assert.strictEqual(PN.shouldNudge(chat(['编译'], { projectId: 'p1' }), t, {}), null);
  assert.strictEqual(PN.shouldNudge(chat(['编译'], { projectNudge: { status: 'dismissed' } }), t, {}), null);
  assert.strictEqual(PN.shouldNudge(chat(['编译'], { projectNudge: { status: 'shown' } }), t, {}), null);
  assert.strictEqual(PN.shouldNudge(chat(['编译']), t, { projectNudgeOff: true }), null);
  assert.strictEqual(PN.shouldNudge(chat(['编译']), turn([{ name: 'mcp__zcraft__gcc_build' }], 'stopped'), {}), null);
  assert.strictEqual(PN.shouldNudge(chat(['编译']), turn([{ name: 'mcp__zcraft__gcc_build' }], 'error'), {}), null);
});

test('项目名：AI 起名结果的解析和清理；失败时用对话标题或芯片兜底；名字能直接当文件夹名', () => {
  assert.deepStrictEqual(PN.parseNaming('好的：{"name":"温湿度监测器","goal":"每 2 秒读一次","mcu":"STM32F103C8T6"}'), { name: '温湿度监测器', goal: '每 2 秒读一次', mcu: 'STM32F103C8T6' });
  assert.strictEqual(PN.parseNaming('{"name":"智能小车项目"}').name, '智能小车');
  assert.strictEqual(PN.parseNaming('{"name":"a/b:c*d?"}').name, 'a b c d');
  assert.strictEqual(PN.parseNaming('{"name":""}'), null);
  assert.strictEqual(PN.parseNaming('不是 JSON'), null);
  assert.strictEqual(PN.fallbackName({ title: '帮我用 DHT11 读温湿度' }, ''), 'DHT11 读温湿度');
  assert.strictEqual(PN.fallbackName({ title: '新对话' }, 'STM32F103C8T6'), 'STM32F103C8T6 项目');
  assert.strictEqual(PN.fallbackName({ title: '新对话' }, ''), '新项目');
  assert.ok(Array.from(PN.safeName('很'.repeat(40))).length <= 24);
  assert.strictEqual(PN.safeName('  ..名字..  '), '名字');
  const p = PN.namingPrompt(chat(['用 STM32F103C8T6 读 DHT11', '每两秒打印']), 'STM32F103C8T6');
  assert.match(p, /只输出 JSON/);
  assert.match(p, /对话里出现的型号：STM32F103C8T6/);
  assert.match(p, /每两秒打印/);
});
