'use strict';
/**
 * 1.28.0：STM32F4（F401 / F411 / F407 / F429）和 STM32G0 的 HAL 代码生成器。
 *
 * 和 F1 生成器（codegen.js）的规则一样：先过资源检查，有错误不生成；相同输入得到逐字节相同的代码；
 * 中断函数只在工程里没有同名定义时才生成；不定义 HAL 的弱回调。
 * 和 F1 的区别：每个引脚单独设复用功能（GPIO_InitTypeDef.Alternate），没有 AFIO 重映射；
 *   F4 串口寄存器是 SR / DR，G0 是 ISR / RDR / ICR；系统时钟按系列分别生成（F4：PLL M / N / P / Q；G0：HSI16 + PLL M / N / R）。
 * 这一版生成：系统时钟、串口（中断接收 + 环形缓冲区）、GPIO（输出 / 输入 / 外部中断）、定时器（PWM / 定时中断）、
 *   I2C、SPI（初始化，收发用 HAL 阻塞函数）、ADC（逐个通道轮询读）。
 * 还没有生成的：串口 DMA 接收（自动改为中断方式并说明）、CAN、USB。
 */

const hdr = (name, params, gen) => `/**
 * ${name}
 * 由 ZCraft 代码生成器（${gen}）生成，参数：${JSON.stringify(params)}
 * 重新生成会覆盖这个文件；要改行为请改参数重新生成，或把文件复制出去再改。
 */
`;
const guard = (f) => 'ZC_' + f.replace(/[^A-Za-z0-9]/g, '_').toUpperCase();
const portOf = (pin) => 'GPIO' + pin[1];
const pinNum = (pin) => +pin.slice(2);
const pinMacro = (pin) => `GPIO_PIN_${pinNum(pin)}`;

function make(family, GEN) {
  const HAL = family === 'g0' ? 'stm32g0xx_hal.h' : 'stm32f4xx_hal.h';
  const H = (file, params, body) => `${hdr(file, params, GEN)}#ifndef ${guard(file)}\n#define ${guard(file)}\n\n${body}\n#endif /* ${guard(file)} */\n`;
  const C = (file, params, body) => `${hdr(file, params, GEN)}${body}`;
  const gpio = (pin, mode, pull, speed, af, sig) => `  __HAL_RCC_GPIO${pin[1]}_CLK_ENABLE();
  g.Pin = ${pinMacro(pin)}; g.Mode = ${mode}; g.Pull = ${pull}; g.Speed = ${speed};${af !== undefined ? ` g.Alternate = ${af}u;   /* ${sig}：AF${af} */` : ''}
  HAL_GPIO_Init(${portOf(pin)}, &g);`;
  const afOf = (res, pin) => (res.derived.af[pin] || {}).af;

  function clock(res) {
    const c = res.derived.clock, M = res.derived.clock_mhz;
    const div = (n) => `RCC_HCLK_DIV${n}`;
    if (family === 'f4') {
      const scale = res.chip.line === 'F401' ? 'PWR_REGULATOR_VOLTAGE_SCALE2' : 'PWR_REGULATOR_VOLTAGE_SCALE1';
      return C('zc_clock.c', c, `#include "${HAL}"
#include "zc_clock.h"

/* 系统时钟：HSE ${c.hse_hz / 1e6} MHz ÷ ${c.pll_m} × ${c.pll_n} ÷ ${c.pll_p} = ${M.sysclk} MHz；APB1 ${M.pclk1} MHz，APB2 ${M.pclk2} MHz；PLLQ 输出 ${+M.usb48.toFixed(3)} MHz（USB / SDIO） */
HAL_StatusTypeDef ZC_SystemClock_Config(void)
{
  RCC_OscInitTypeDef o = {0};
  RCC_ClkInitTypeDef k = {0};
  __HAL_RCC_PWR_CLK_ENABLE();
  __HAL_PWR_VOLTAGESCALING_CONFIG(${scale});
  o.OscillatorType = RCC_OSCILLATORTYPE_HSE;
  o.HSEState = RCC_HSE_ON;
  o.PLL.PLLState = RCC_PLL_ON;
  o.PLL.PLLSource = RCC_PLLSOURCE_HSE;
  o.PLL.PLLM = ${c.pll_m}u;
  o.PLL.PLLN = ${c.pll_n}u;
  o.PLL.PLLP = RCC_PLLP_DIV${c.pll_p};
  o.PLL.PLLQ = ${c.pll_q}u;
  if (HAL_RCC_OscConfig(&o) != HAL_OK) return HAL_ERROR;
${res.chip.line === 'F429' && M.sysclk > 168 ? '  if (HAL_PWREx_EnableOverDrive() != HAL_OK) return HAL_ERROR;   /* 168 MHz 以上要打开过驱动 */\n' : ''}  k.ClockType = RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_SYSCLK | RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;
  k.SYSCLKSource = RCC_SYSCLKSOURCE_PLLCLK;
  k.AHBCLKDivider = RCC_SYSCLK_DIV${c.ahb_div};
  k.APB1CLKDivider = ${div(c.apb1_div)};
  k.APB2CLKDivider = ${div(c.apb2_div)};
  return HAL_RCC_ClockConfig(&k, FLASH_LATENCY_${res.derived.flash_latency});   /* ${res.derived.flash_latency} 个等待周期（2.7~3.6 V） */
}
`);
    }
    return C('zc_clock.c', c, `#include "${HAL}"
#include "zc_clock.h"

/* 系统时钟：${c.src === 'hse' ? `HSE ${c.hse_hz / 1e6} MHz` : 'HSI16'} ÷ ${c.pll_m} × ${c.pll_n} ÷ ${c.pll_r} = ${M.sysclk} MHz；APB ${M.pclk1} MHz */
HAL_StatusTypeDef ZC_SystemClock_Config(void)
{
  RCC_OscInitTypeDef o = {0};
  RCC_ClkInitTypeDef k = {0};
  HAL_PWREx_ControlVoltageScaling(PWR_REGULATOR_VOLTAGE_SCALE1);
${c.src === 'hse' ? `  o.OscillatorType = RCC_OSCILLATORTYPE_HSE;
  o.HSEState = RCC_HSE_ON;
  o.PLL.PLLSource = RCC_PLLSOURCE_HSE;` : `  o.OscillatorType = RCC_OSCILLATORTYPE_HSI;
  o.HSIState = RCC_HSI_ON;
  o.HSIDiv = RCC_HSI_DIV1;
  o.HSICalibrationValue = RCC_HSICALIBRATION_DEFAULT;
  o.PLL.PLLSource = RCC_PLLSOURCE_HSI;`}
  o.PLL.PLLState = RCC_PLL_ON;
  o.PLL.PLLM = RCC_PLLM_DIV${c.pll_m};
  o.PLL.PLLN = ${c.pll_n}u;
  o.PLL.PLLP = RCC_PLLP_DIV2;
  o.PLL.PLLR = RCC_PLLR_DIV${c.pll_r};
  if (HAL_RCC_OscConfig(&o) != HAL_OK) return HAL_ERROR;
  k.ClockType = RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_SYSCLK | RCC_CLOCKTYPE_PCLK1;
  k.SYSCLKSource = RCC_SYSCLKSOURCE_PLLCLK;
  k.AHBCLKDivider = RCC_SYSCLK_DIV${c.ahb_div};
  k.APB1CLKDivider = ${div(c.apb_div)};
  return HAL_RCC_ClockConfig(&k, FLASH_LATENCY_${res.derived.flash_latency});   /* ${res.derived.flash_latency} 个等待周期 */
}
`);
  }

  function uart(u, res, ctx) {
    const inst = u.inst, n = inst.toLowerCase();
    const d = res.derived.uart[inst];
    const handler = `${inst}_IRQHandler`;
    const own = !ctx.existing.has(handler);
    const pre = (u.irq && u.irq.pre) || (family === 'g0' ? 2 : 5), sub = family === 'g0' ? 0 : ((u.irq && u.irq.sub) || 0);
    const p = { inst, tx: u.tx, rx: u.rx, baud: d.baud };
    const files = {};
    files[`zc_${n}.h`] = H(`zc_${n}.h`, p, `#include <stdint.h>
#include "${HAL}"
#include "zc_ringbuf.h"

extern UART_HandleTypeDef zc_h${n};
extern zc_ringbuf_t zc_${n}_rx;   /* 收到的字节；主循环里用 zc_rb_get / zc_rb_read 取 */

HAL_StatusTypeDef ZC_${inst}_Init(void);
void ZC_${inst}_Write(const uint8_t *data, uint16_t len);   /* 阻塞发送 */
void ZC_${inst}_Print(const char *s);
${own ? '' : `void ZC_${inst}_IRQ(void);   /* 工程里已有 ${handler}：请在里面调用它 */\n`}`);
    const isr = family === 'g0'
      ? `  uint32_t isr = zc_h${n}.Instance->ISR;
  if (isr & (USART_ISR_ORE | USART_ISR_NE | USART_ISR_FE)) zc_h${n}.Instance->ICR = USART_ICR_ORECF | USART_ICR_NECF | USART_ICR_FECF;   /* 清错误标志，否则会一直进中断 */
  if (isr & USART_ISR_RXNE_RXFNE) zc_rb_put(&zc_${n}_rx, (uint8_t)(zc_h${n}.Instance->RDR & 0xFFu));`
      : `  uint32_t sr = zc_h${n}.Instance->SR;
  if (sr & USART_SR_RXNE) zc_rb_put(&zc_${n}_rx, (uint8_t)(zc_h${n}.Instance->DR & 0xFFu));
  else if (sr & (USART_SR_ORE | USART_SR_NE | USART_SR_FE)) (void)zc_h${n}.Instance->DR;   /* 读 SR 后读 DR 清除错误标志 */`;
    files[`zc_${n}.c`] = C(`zc_${n}.c`, p, `#include "${HAL}"
#include "zc_${n}.h"
#include <string.h>

UART_HandleTypeDef zc_h${n};
zc_ringbuf_t zc_${n}_rx;

HAL_StatusTypeDef ZC_${inst}_Init(void)
{
  GPIO_InitTypeDef g = {0};
  zc_rb_init(&zc_${n}_rx);
  __HAL_RCC_${inst}_CLK_ENABLE();
${gpio(u.tx, 'GPIO_MODE_AF_PP', 'GPIO_NOPULL', 'GPIO_SPEED_FREQ_HIGH', afOf(res, u.tx), inst + '_TX')}
${gpio(u.rx, 'GPIO_MODE_AF_PP', 'GPIO_PULLUP', 'GPIO_SPEED_FREQ_HIGH', afOf(res, u.rx), inst + '_RX')}

  zc_h${n}.Instance = ${inst};
  zc_h${n}.Init.BaudRate = ${d.baud}u;   /* 总线 ${d.bus_hz / 1e6} MHz，实际 ${d.actual}，误差 ${d.err_pct}% */
  zc_h${n}.Init.WordLength = UART_WORDLENGTH_8B;
  zc_h${n}.Init.StopBits = UART_STOPBITS_1;
  zc_h${n}.Init.Parity = UART_PARITY_NONE;
  zc_h${n}.Init.Mode = UART_MODE_TX_RX;
  zc_h${n}.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  zc_h${n}.Init.OverSampling = UART_OVERSAMPLING_16;
${family === 'g0' ? `  zc_h${n}.Init.OneBitSampling = UART_ONE_BIT_SAMPLE_DISABLE;
  zc_h${n}.Init.ClockPrescaler = UART_PRESCALER_DIV1;
  zc_h${n}.AdvancedInit.AdvFeatureInit = UART_ADVFEATURE_NO_INIT;
` : ''}  if (HAL_UART_Init(&zc_h${n}) != HAL_OK) return HAL_ERROR;
  __HAL_UART_ENABLE_IT(&zc_h${n}, UART_IT_RXNE);
  HAL_NVIC_SetPriority(${inst}_IRQn, ${pre}, ${sub});
  HAL_NVIC_EnableIRQ(${inst}_IRQn);
  return HAL_OK;
}

void ZC_${inst}_Write(const uint8_t *data, uint16_t len) { HAL_UART_Transmit(&zc_h${n}, (uint8_t *)data, len, 1000u); }
void ZC_${inst}_Print(const char *s) { ZC_${inst}_Write((const uint8_t *)s, (uint16_t)strlen(s)); }

${own ? `void ${handler}(void)` : `void ZC_${inst}_IRQ(void)`}
{
${isr}
}
`);
    const notes = [];
    if (!own) notes.push(`工程里已经有 ${handler}，没有重复定义：请在 ${handler} 里调用 ZC_${inst}_IRQ()`);
    if (u.dma_rx || u.dma_tx) notes.push(`${inst} 的 DMA 收发这一版还没有生成器（F4 / G0），先生成了中断接收；需要 DMA 时按资源检查给出的数据流 / 通道照例程写`);
    return { files, notes, ram: (u.rx_buffer || 256) + 72, init: `ZC_${inst}_Init()` };
  }

  function exti(n) { return family === 'g0' ? (n <= 1 ? 'EXTI0_1' : n <= 3 ? 'EXTI2_3' : 'EXTI4_15') : (n <= 4 ? `EXTI${n}` : n <= 9 ? 'EXTI9_5' : 'EXTI15_10'); }

  function gpioGen(list, ctx) {
    const outs = list.filter((x) => x.mode === 'out'), ins = list.filter((x) => x.mode === 'in'), ex = list.filter((x) => x.mode === 'exti');
    const p = { gpio: list.map((x) => ({ pin: x.pin, mode: x.mode, label: x.label || null, pull: x.pull || null, active_low: !!x.active_low, edge: x.edge || null })) };
    const nm = (x) => (x.label ? String(x.label).replace(/[^A-Za-z0-9_]/g, '_').toUpperCase() : x.pin);
    const handlers = {};
    for (const x of ex) (handlers[exti(pinNum(x.pin)) + '_IRQHandler'] = handlers[exti(pinNum(x.pin)) + '_IRQHandler'] || []).push(x);
    const notes = [];
    // G0 的 EXTI 上升沿 / 下降沿是分开的两个挂起位
    const clr = (x) => (family === 'g0'
      ? `if (__HAL_GPIO_EXTI_GET_RISING_IT(${pinMacro(x.pin)}) != 0u || __HAL_GPIO_EXTI_GET_FALLING_IT(${pinMacro(x.pin)}) != 0u) { __HAL_GPIO_EXTI_CLEAR_RISING_IT(${pinMacro(x.pin)}); __HAL_GPIO_EXTI_CLEAR_FALLING_IT(${pinMacro(x.pin)}); ZC_${nm(x)}_OnEdge(); }`
      : `if (__HAL_GPIO_EXTI_GET_IT(${pinMacro(x.pin)}) != 0u) { __HAL_GPIO_EXTI_CLEAR_IT(${pinMacro(x.pin)}); ZC_${nm(x)}_OnEdge(); }`);
    const body = Object.entries(handlers).map(([h, gs]) => {
      const own = !ctx.existing.has(h);
      if (!own) notes.push(`工程里已经有 ${h}，请在里面调用 ZC_${h.replace('_IRQHandler', '')}_IRQ()`);
      return `${own ? `void ${h}(void)` : `void ZC_${h.replace('_IRQHandler', '')}_IRQ(void)`}\n{\n${gs.map((x) => '  ' + clr(x)).join('\n')}\n}`;
    }).join('\n\n');
    const pull = (x) => (x.pull === 'down' ? 'GPIO_PULLDOWN' : x.pull === 'none' ? 'GPIO_NOPULL' : 'GPIO_PULLUP');
    const files = {
      'zc_gpio.h': H('zc_gpio.h', p, `#include "${HAL}"

void ZC_GPIO_Init(void);
${outs.map((x) => `#define ZC_${nm(x)}_ON()     HAL_GPIO_WritePin(${portOf(x.pin)}, ${pinMacro(x.pin)}, ${x.active_low ? 'GPIO_PIN_RESET' : 'GPIO_PIN_SET'})
#define ZC_${nm(x)}_OFF()    HAL_GPIO_WritePin(${portOf(x.pin)}, ${pinMacro(x.pin)}, ${x.active_low ? 'GPIO_PIN_SET' : 'GPIO_PIN_RESET'})
#define ZC_${nm(x)}_TOGGLE() HAL_GPIO_TogglePin(${portOf(x.pin)}, ${pinMacro(x.pin)})`).join('\n')}
${ins.concat(ex).map((x) => `#define ZC_${nm(x)}_ACTIVE() (HAL_GPIO_ReadPin(${portOf(x.pin)}, ${pinMacro(x.pin)}) == ${x.active_low ? 'GPIO_PIN_RESET' : 'GPIO_PIN_SET'})`).join('\n')}
${ex.map((x) => `void ZC_${nm(x)}_OnEdge(void);   /* 外部中断回调：在中断里执行，要短；默认是空函数，可以自己重新定义 */`).join('\n')}
${Object.keys(handlers).filter((h) => ctx.existing.has(h)).map((h) => `void ZC_${h.replace('_IRQHandler', '')}_IRQ(void);`).join('\n')}
`),
      'zc_gpio.c': C('zc_gpio.c', p, `#include "${HAL}"
#include "zc_gpio.h"

void ZC_GPIO_Init(void)
{
  GPIO_InitTypeDef g = {0};
${outs.map((x) => `  __HAL_RCC_GPIO${x.pin[1]}_CLK_ENABLE();
  HAL_GPIO_WritePin(${portOf(x.pin)}, ${pinMacro(x.pin)}, ${x.active_low ? 'GPIO_PIN_SET' : 'GPIO_PIN_RESET'});   /* 先设成"关" */
${gpio(x.pin, x.od ? 'GPIO_MODE_OUTPUT_OD' : 'GPIO_MODE_OUTPUT_PP', 'GPIO_NOPULL', 'GPIO_SPEED_FREQ_LOW')}`).join('\n')}
${ins.map((x) => gpio(x.pin, 'GPIO_MODE_INPUT', pull(x), 'GPIO_SPEED_FREQ_LOW')).join('\n')}
${ex.map((x) => gpio(x.pin, x.edge === 'rising' ? 'GPIO_MODE_IT_RISING' : x.edge === 'both' ? 'GPIO_MODE_IT_RISING_FALLING' : 'GPIO_MODE_IT_FALLING', pull(x), 'GPIO_SPEED_FREQ_LOW')).join('\n')}
${[...new Set(ex.map((x) => exti(pinNum(x.pin))))].map((irq) => { const x = ex.find((y) => exti(pinNum(y.pin)) === irq); return `  HAL_NVIC_SetPriority(${irq}_IRQn, ${(x.irq && x.irq.pre) || (family === 'g0' ? 3 : 10)}, ${family === 'g0' ? 0 : (x.irq && x.irq.sub) || 0});\n  HAL_NVIC_EnableIRQ(${irq}_IRQn);`; }).join('\n')}
}
${ex.map((x) => `\n__attribute__((weak)) void ZC_${nm(x)}_OnEdge(void) {}`).join('')}
${body ? '\n' + body + '\n' : ''}`),
    };
    return { files, notes, init: 'ZC_GPIO_Init()' };
  }

  function timers(plan, res, ctx) {
    const files = {}, notes = [], inits = [];
    const by = {};
    for (const q of plan.peripherals) if (q.type === 'pwm' || q.type === 'timer') (by[q.timer.toUpperCase()] = by[q.timer.toUpperCase()] || []).push(q);
    for (const [inst, list] of Object.entries(by).sort()) {
      const d = res.derived.timer[inst];
      const n = inst.toLowerCase();
      const pwm = list.filter((x) => x.type === 'pwm').sort((a, b) => a.channel - b.channel);
      const tick = list.find((x) => x.type === 'timer');
      // 高级定时器 TIM1 / TIM8 的更新中断名字和普通定时器不同
      const irqBase = family === 'g0'
        ? ({ TIM1: 'TIM1_BRK_UP_TRG_COM', TIM6: 'TIM6_DAC_LPTIM1', TIM7: 'TIM7_LPTIM2' }[inst] || inst)
        : ({ TIM1: 'TIM1_UP_TIM10', TIM8: 'TIM8_UP_TIM13', TIM6: 'TIM6_DAC', TIM9: 'TIM1_BRK_TIM9', TIM10: 'TIM1_UP_TIM10', TIM11: 'TIM1_TRG_COM_TIM11' }[inst] || inst);
      const handler = `${irqBase}_IRQHandler`, irqn = `${irqBase}_IRQn`;
      const own = !ctx.existing.has(handler);
      const p = { inst, freq_hz: d.freq_hz, psc: d.psc, arr: d.arr, pwm: pwm.map((x) => ({ ch: x.channel, pin: x.pin, duty_permille: x.duty_permille || 0 })), tick: !!tick };
      files[`zc_${n}.h`] = H(`zc_${n}.h`, p, `#include "${HAL}"

extern TIM_HandleTypeDef zc_h${n};
#define ZC_${inst}_ARR ${d.arr}u   /* ${d.clock_hz / 1e6} MHz / (${d.psc} + 1) / (${d.arr} + 1) = ${d.actual_hz} Hz */

HAL_StatusTypeDef ZC_${inst}_Init(void);
${pwm.length ? `void ZC_${inst}_SetDuty(uint32_t channel, uint16_t permille);   /* channel：1~4，permille：0~1000（千分比） */\n` : ''}${tick ? `void ZC_${inst}_OnTick(void);   /* 每 ${+(1000 / d.freq_hz).toFixed(6)} ms 调用一次（中断里执行，要短） */\n` : ''}${tick && !own ? `void ZC_${inst}_IRQ(void);\n` : ''}`);
      files[`zc_${n}.c`] = C(`zc_${n}.c`, p, `#include "${HAL}"
#include "zc_${n}.h"

TIM_HandleTypeDef zc_h${n};
${pwm.length ? 'static const uint32_t s_ch[4] = { TIM_CHANNEL_1, TIM_CHANNEL_2, TIM_CHANNEL_3, TIM_CHANNEL_4 };\n' : ''}
HAL_StatusTypeDef ZC_${inst}_Init(void)
{
${pwm.length ? '  GPIO_InitTypeDef g = {0};\n  TIM_OC_InitTypeDef oc = {0};\n' : ''}  __HAL_RCC_${inst}_CLK_ENABLE();
${pwm.map((x) => gpio(x.pin, 'GPIO_MODE_AF_PP', 'GPIO_NOPULL', 'GPIO_SPEED_FREQ_HIGH', afOf(res, x.pin), `${inst}_CH${x.channel}`)).join('\n')}
  zc_h${n}.Instance = ${inst};
  zc_h${n}.Init.Prescaler = ${d.psc}u;
  zc_h${n}.Init.CounterMode = TIM_COUNTERMODE_UP;
  zc_h${n}.Init.Period = ${d.arr}u;
  zc_h${n}.Init.ClockDivision = TIM_CLOCKDIVISION_DIV1;
  zc_h${n}.Init.RepetitionCounter = 0;
  zc_h${n}.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_ENABLE;
${pwm.length ? `  if (HAL_TIM_PWM_Init(&zc_h${n}) != HAL_OK) return HAL_ERROR;
  oc.OCMode = TIM_OCMODE_PWM1;
  oc.OCPolarity = TIM_OCPOLARITY_HIGH;
  oc.OCFastMode = TIM_OCFAST_DISABLE;
${pwm.map((x) => `  oc.Pulse = ${Math.round((x.duty_permille || 0) * (d.arr + 1) / 1000)}u;
  if (HAL_TIM_PWM_ConfigChannel(&zc_h${n}, &oc, TIM_CHANNEL_${x.channel}) != HAL_OK) return HAL_ERROR;
  if (HAL_TIM_PWM_Start(&zc_h${n}, TIM_CHANNEL_${x.channel}) != HAL_OK) return HAL_ERROR;`).join('\n')}
` : `  if (HAL_TIM_Base_Init(&zc_h${n}) != HAL_OK) return HAL_ERROR;
`}${tick ? `  __HAL_TIM_CLEAR_FLAG(&zc_h${n}, TIM_FLAG_UPDATE);
  HAL_NVIC_SetPriority(${irqn}, ${(tick.irq && tick.irq.pre) || (family === 'g0' ? 3 : 6)}, ${family === 'g0' ? 0 : (tick.irq && tick.irq.sub) || 0});
  HAL_NVIC_EnableIRQ(${irqn});
  if (HAL_TIM_Base_Start_IT(&zc_h${n}) != HAL_OK) return HAL_ERROR;
` : ''}  return HAL_OK;
}
${pwm.length ? `
void ZC_${inst}_SetDuty(uint32_t channel, uint16_t permille)
{
  if (channel < 1u || channel > 4u) return;
  if (permille > 1000u) permille = 1000u;
  __HAL_TIM_SET_COMPARE(&zc_h${n}, s_ch[channel - 1u], (uint32_t)((uint64_t)permille * (ZC_${inst}_ARR + 1u) / 1000u));
}
` : ''}${tick ? `
__attribute__((weak)) void ZC_${inst}_OnTick(void) {}

${own ? `void ${handler}(void)` : `void ZC_${inst}_IRQ(void)`}
{
  if (__HAL_TIM_GET_FLAG(&zc_h${n}, TIM_FLAG_UPDATE) != RESET && __HAL_TIM_GET_IT_SOURCE(&zc_h${n}, TIM_IT_UPDATE) != RESET) {
    __HAL_TIM_CLEAR_IT(&zc_h${n}, TIM_IT_UPDATE);
    ZC_${inst}_OnTick();
  }
}
` : ''}`);
      if (tick && !own) notes.push(`工程里已经有 ${handler}，请在里面调用 ZC_${inst}_IRQ()`);
      if (tick && /^(TIM1_UP_TIM10|TIM8_UP_TIM13|TIM1_BRK_TIM9|TIM1_TRG_COM_TIM11|TIM6_DAC|TIM6_DAC_LPTIM1|TIM7_LPTIM2)$/.test(irqBase)) notes.push(`${inst} 的中断和别的外设共用 ${handler}：同一工程里其他定时器 / DAC 也用这个中断时，要在同一个处理函数里分别判断`);
      inits.push(`ZC_${inst}_Init()`);
    }
    return { files, notes, inits };
  }

  function i2c(c, res) {
    const inst = c.inst.toUpperCase(), n = inst.toLowerCase();
    const sp = res.derived.i2c[inst].speed_hz;
    const p = { inst, scl: c.scl, sda: c.sda, speed_hz: sp };
    // G0 的 I2C 用 TIMINGR：PCLK 64 MHz 时 100 kHz / 400 kHz / 1 MHz 的常用值（RM0444 I2C 时序表，经 CubeMX 计算）
    const tim = { 100000: '0x10707DBCu', 400000: '0x00602173u', 1000000: '0x00300B29u' }[sp];
    if (family === 'g0' && (!tim || res.derived.clock_mhz.pclk1 !== 64)) return { files: {}, notes: [`${inst}：G0 的 I2C 时序寄存器（TIMINGR）这一版只预置了 PCLK 64 MHz 时 100 kHz / 400 kHz / 1 MHz 的值，当前配置没有生成，请用 CubeMX 计算`], init: null };
    const files = {
      [`zc_${n}.h`]: H(`zc_${n}.h`, p, `#include "${HAL}"

extern I2C_HandleTypeDef zc_h${n};
HAL_StatusTypeDef ZC_${inst}_Init(void);
/* 收发用 HAL_I2C_Mem_Read / HAL_I2C_Mem_Write / HAL_I2C_Master_Transmit（设备地址要左移一位） */
`),
      [`zc_${n}.c`]: C(`zc_${n}.c`, p, `#include "${HAL}"
#include "zc_${n}.h"

I2C_HandleTypeDef zc_h${n};

HAL_StatusTypeDef ZC_${inst}_Init(void)
{
  GPIO_InitTypeDef g = {0};
${gpio(c.scl, 'GPIO_MODE_AF_OD', 'GPIO_PULLUP', 'GPIO_SPEED_FREQ_HIGH', afOf(res, c.scl), inst + '_SCL')}
${gpio(c.sda, 'GPIO_MODE_AF_OD', 'GPIO_PULLUP', 'GPIO_SPEED_FREQ_HIGH', afOf(res, c.sda), inst + '_SDA')}
  __HAL_RCC_${inst}_CLK_ENABLE();
  zc_h${n}.Instance = ${inst};
${family === 'g0' ? `  zc_h${n}.Init.Timing = ${tim};   /* ${sp / 1000} kHz @ PCLK 64 MHz */` : `  zc_h${n}.Init.ClockSpeed = ${sp}u;
  zc_h${n}.Init.DutyCycle = I2C_DUTYCYCLE_2;`}
  zc_h${n}.Init.OwnAddress1 = 0;
  zc_h${n}.Init.AddressingMode = I2C_ADDRESSINGMODE_7BIT;
  zc_h${n}.Init.DualAddressMode = I2C_DUALADDRESS_DISABLE;
  zc_h${n}.Init.OwnAddress2 = 0;
${family === 'g0' ? `  zc_h${n}.Init.OwnAddress2Masks = I2C_OA2_NOMASK;\n` : ''}  zc_h${n}.Init.GeneralCallMode = I2C_GENERALCALL_DISABLE;
  zc_h${n}.Init.NoStretchMode = I2C_NOSTRETCH_DISABLE;
  return HAL_I2C_Init(&zc_h${n});
}
`),
    };
    return { files, notes: [`${inst} 的 SCL / SDA 内部上拉太弱（约 40 kΩ），要外接 4.7 kΩ 上拉`], init: `ZC_${inst}_Init()`, ram: 88 };
  }

  function spi(s, res) {
    const inst = s.inst.toUpperCase(), n = inst.toLowerCase();
    const d = res.derived.spi[inst];
    const p = { inst, sck: s.sck, miso: s.miso || null, mosi: s.mosi || null, nss: s.nss || null, speed_hz: s.speed_hz || 1000000, mode: s.mode || 0 };
    const mode = p.mode & 3;
    const files = {
      [`zc_${n}.h`]: H(`zc_${n}.h`, p, `#include "${HAL}"

extern SPI_HandleTypeDef zc_h${n};
HAL_StatusTypeDef ZC_${inst}_Init(void);
${s.nss && !s.nss_hw ? `#define ZC_${inst}_CS_LOW()  HAL_GPIO_WritePin(${portOf(s.nss)}, ${pinMacro(s.nss)}, GPIO_PIN_RESET)\n#define ZC_${inst}_CS_HIGH() HAL_GPIO_WritePin(${portOf(s.nss)}, ${pinMacro(s.nss)}, GPIO_PIN_SET)\n` : ''}/* 收发用 HAL_SPI_TransmitReceive / HAL_SPI_Transmit */
`),
      [`zc_${n}.c`]: C(`zc_${n}.c`, p, `#include "${HAL}"
#include "zc_${n}.h"

SPI_HandleTypeDef zc_h${n};

HAL_StatusTypeDef ZC_${inst}_Init(void)
{
  GPIO_InitTypeDef g = {0};
  __HAL_RCC_${inst}_CLK_ENABLE();
${gpio(s.sck, 'GPIO_MODE_AF_PP', 'GPIO_NOPULL', 'GPIO_SPEED_FREQ_VERY_HIGH', afOf(res, s.sck), inst + '_SCK')}
${s.mosi ? gpio(s.mosi, 'GPIO_MODE_AF_PP', 'GPIO_NOPULL', 'GPIO_SPEED_FREQ_VERY_HIGH', afOf(res, s.mosi), inst + '_MOSI') : ''}
${s.miso ? gpio(s.miso, 'GPIO_MODE_AF_PP', 'GPIO_PULLUP', 'GPIO_SPEED_FREQ_VERY_HIGH', afOf(res, s.miso), inst + '_MISO') : ''}
${s.nss && !s.nss_hw ? `  HAL_GPIO_WritePin(${portOf(s.nss)}, ${pinMacro(s.nss)}, GPIO_PIN_SET);\n${gpio(s.nss, 'GPIO_MODE_OUTPUT_PP', 'GPIO_NOPULL', 'GPIO_SPEED_FREQ_HIGH')}` : ''}
  zc_h${n}.Instance = ${inst};
  zc_h${n}.Init.Mode = SPI_MODE_MASTER;
  zc_h${n}.Init.Direction = SPI_DIRECTION_2LINES;
  zc_h${n}.Init.DataSize = SPI_DATASIZE_8BIT;
  zc_h${n}.Init.CLKPolarity = ${mode & 2 ? 'SPI_POLARITY_HIGH' : 'SPI_POLARITY_LOW'};
  zc_h${n}.Init.CLKPhase = ${mode & 1 ? 'SPI_PHASE_2EDGE' : 'SPI_PHASE_1EDGE'};
  zc_h${n}.Init.NSS = SPI_NSS_SOFT;
  zc_h${n}.Init.BaudRatePrescaler = SPI_BAUDRATEPRESCALER_${d.prescaler};   /* ${d.bus_hz / 1e6} MHz / ${d.prescaler} = ${d.actual_hz / 1e6} MHz */
  zc_h${n}.Init.FirstBit = SPI_FIRSTBIT_MSB;
  zc_h${n}.Init.TIMode = SPI_TIMODE_DISABLE;
  zc_h${n}.Init.CRCCalculation = SPI_CRCCALCULATION_DISABLE;
  zc_h${n}.Init.CRCPolynomial = 7;
${family === 'g0' ? `  zc_h${n}.Init.CRCLength = SPI_CRC_LENGTH_DATASIZE;\n  zc_h${n}.Init.NSSPMode = SPI_NSS_PULSE_DISABLE;\n` : ''}  return HAL_SPI_Init(&zc_h${n});
}
`),
    };
    return { files, notes: [], init: `ZC_${inst}_Init()`, ram: 100 };
  }

  function adc(a, res) {
    const inst = (a.inst || 'ADC1').toUpperCase(), n = inst.toLowerCase();
    const d = res.derived.adc[inst];
    const p = { inst, pins: a.pins, channels: d.channels };
    const pre = family === 'g0' ? `ADC_CLOCK_SYNC_PCLK_DIV${d.prescaler}` : `ADC_CLOCK_SYNC_PCLK_DIV${d.prescaler}`;
    const files = {
      [`zc_${n}.h`]: H(`zc_${n}.h`, p, `#include <stdint.h>
#include "${HAL}"

extern ADC_HandleTypeDef zc_h${n};
#define ZC_${inst}_NCH ${d.channels.length}u
HAL_StatusTypeDef ZC_${inst}_Init(void);
/* 读第 idx 个通道（按资源计划里的顺序：${a.pins.join('、')}），返回 12 位原始值（0~4095）；失败返回 0xFFFF */
uint16_t ZC_${inst}_Read(uint8_t idx);
`),
      [`zc_${n}.c`]: C(`zc_${n}.c`, p, `#include "${HAL}"
#include "zc_${n}.h"

ADC_HandleTypeDef zc_h${n};
static const uint32_t s_ch[${d.channels.length}] = { ${d.channels.map((c) => `ADC_CHANNEL_${c}`).join(', ')} };

HAL_StatusTypeDef ZC_${inst}_Init(void)
{
  GPIO_InitTypeDef g = {0};
${a.pins.map((pin) => gpio(String(pin).toUpperCase(), 'GPIO_MODE_ANALOG', 'GPIO_NOPULL', 'GPIO_SPEED_FREQ_LOW')).join('\n')}
  __HAL_RCC_${family === 'g0' ? 'ADC' : inst}_CLK_ENABLE();
  zc_h${n}.Instance = ${inst};
  zc_h${n}.Init.ClockPrescaler = ${pre};   /* ADC 时钟 ${d.adc_clock_mhz} MHz */
  zc_h${n}.Init.Resolution = ADC_RESOLUTION_12B;
  zc_h${n}.Init.DataAlign = ADC_DATAALIGN_RIGHT;
  zc_h${n}.Init.ScanConvMode = ${family === 'g0' ? 'ADC_SCAN_DISABLE' : 'DISABLE'};
  zc_h${n}.Init.ContinuousConvMode = DISABLE;
  zc_h${n}.Init.DiscontinuousConvMode = DISABLE;
  zc_h${n}.Init.ExternalTrigConv = ADC_SOFTWARE_START;
  zc_h${n}.Init.ExternalTrigConvEdge = ADC_EXTERNALTRIGCONVEDGE_NONE;
  zc_h${n}.Init.NbrOfConversion = 1;
  zc_h${n}.Init.DMAContinuousRequests = DISABLE;
  zc_h${n}.Init.EOCSelection = ADC_EOC_SINGLE_CONV;
${family === 'g0' ? `  zc_h${n}.Init.LowPowerAutoWait = DISABLE;
  zc_h${n}.Init.LowPowerAutoPowerOff = DISABLE;
  zc_h${n}.Init.Overrun = ADC_OVR_DATA_OVERWRITTEN;
  zc_h${n}.Init.SamplingTimeCommon1 = ADC_SAMPLETIME_79CYCLES_5;
  zc_h${n}.Init.SamplingTimeCommon2 = ADC_SAMPLETIME_79CYCLES_5;
  zc_h${n}.Init.OversamplingMode = DISABLE;
  zc_h${n}.Init.TriggerFrequencyMode = ADC_TRIGGER_FREQ_HIGH;
  if (HAL_ADC_Init(&zc_h${n}) != HAL_OK) return HAL_ERROR;
  return HAL_ADCEx_Calibration_Start(&zc_h${n});   /* G0 上电后先校准 */` : `  return HAL_ADC_Init(&zc_h${n});`}
}

uint16_t ZC_${inst}_Read(uint8_t idx)
{
  ADC_ChannelConfTypeDef c = {0};
  uint16_t v;
  if (idx >= ZC_${inst}_NCH) return 0xFFFFu;
  c.Channel = s_ch[idx];
  c.Rank = ${family === 'g0' ? 'ADC_REGULAR_RANK_1' : '1'};
  c.SamplingTime = ${family === 'g0' ? 'ADC_SAMPLINGTIME_COMMON_1' : 'ADC_SAMPLETIME_84CYCLES'};
  if (HAL_ADC_ConfigChannel(&zc_h${n}, &c) != HAL_OK) return 0xFFFFu;
  if (HAL_ADC_Start(&zc_h${n}) != HAL_OK) return 0xFFFFu;
  if (HAL_ADC_PollForConversion(&zc_h${n}, 10u) != HAL_OK) { (void)HAL_ADC_Stop(&zc_h${n}); return 0xFFFFu; }
  v = (uint16_t)HAL_ADC_GetValue(&zc_h${n});
  (void)HAL_ADC_Stop(&zc_h${n});
  return v;
}
`),
    };
    const notes = a.dma ? [`${inst} 的 DMA 扫描这一版还没有生成器（F4 / G0），生成的是逐个通道轮询读`] : [];
    return { files, notes, init: `ZC_${inst}_Init()`, ram: 80 };
  }

  return { HAL, H, C, clock, uart, gpioGen, timers, i2c, spi, adc };
}

module.exports = { make };
