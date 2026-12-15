'use strict';
// 代码检测：HAL 工程用 __HAL_RCC_GPIOx_CLK_ENABLE 开时钟，不应报"忘开时钟"（2.0.0 实测中发现的误报）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { lint } = require('../app/src/main/lint');

test('忘开时钟：标准库 / HAL / 寄存器写法都认作已开时钟，真的没开才报', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-lint-'));
  fs.mkdirSync(path.join(d, 'Src'));
  const w = (f, s) => fs.writeFileSync(path.join(d, 'Src', f), s);
  w('hal.c', 'void a(void){ GPIO_InitTypeDef g = {0}; __HAL_RCC_GPIOC_CLK_ENABLE(); HAL_GPIO_Init(GPIOC, &g); }\n');
  w('spl.c', 'void b(void){ GPIO_InitTypeDef g; RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOA, ENABLE); GPIO_Init(GPIOA, &g); }\n');
  w('reg.c', 'void c(void){ GPIO_InitTypeDef g; RCC->APB2ENR |= RCC_APB2ENR_IOPDEN; HAL_GPIO_Init(GPIOD, &g); }\n');
  w('bad.c', 'void e(void){ GPIO_InitTypeDef g = {0}; HAL_GPIO_Init(GPIOB, &g); }\n');
  const r = await lint(d);
  const clk = (r.issues || r).filter((i) => i.rule === '忘开时钟');
  assert.deepStrictEqual(clk.map((i) => i.file), ['Src/bad.c']);
});
