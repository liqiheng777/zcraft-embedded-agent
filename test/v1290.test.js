'use strict';
// 1.29.0：复杂主题专项检查——FreeRTOS、低功耗、Bootloader、CAN、USB；CAN 位时序和功耗估算计算器。
// 每项检查：至少 3 个故意写错的样例被抓出来，3 个正确样例不误报。
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const T = require(path.join(__dirname, '..', 'app', 'src', 'main', 'topics.js'));

const run = (files, opts = {}) => T.check('', { files: Object.entries(files).map(([file, src]) => ({ file, src })), ...opts });
const rules = (r) => r.issues.map((i) => i.rule);
const has = (r, rule, level) => r.issues.some((i) => i.rule === rule && (!level || i.level === level));

const CFG = (extra = '') => `#define configPRIO_BITS 4
#define configLIBRARY_LOWEST_INTERRUPT_PRIORITY 15
#define configLIBRARY_MAX_SYSCALL_INTERRUPT_PRIORITY 5
#define configKERNEL_INTERRUPT_PRIORITY ( configLIBRARY_LOWEST_INTERRUPT_PRIORITY << (8 - configPRIO_BITS) )
#define configMAX_SYSCALL_INTERRUPT_PRIORITY ( configLIBRARY_MAX_SYSCALL_INTERRUPT_PRIORITY << (8 - configPRIO_BITS) )
#define configTOTAL_HEAP_SIZE ((size_t)(10 * 1024))
#define configCHECK_FOR_STACK_OVERFLOW 2
${extra}`;
const HOOK = 'void vApplicationStackOverflowHook(TaskHandle_t t, char *n) { (void)t; (void)n; for (;;) { } }\n';

test('FreeRTOS：中断里用了不带 FromISR 的 API（3 错 3 对）', () => {
  const bad = [
    'void USART1_IRQHandler(void) { xQueueSend(q, &c, 0); }',
    'void HAL_UART_RxCpltCallback(UART_HandleTypeDef *h) { xSemaphoreGive(sem); }',
    'void EXTI0_IRQHandler(void) { vTaskDelay(10); }',
  ];
  for (const b of bad) assert.ok(has(run({ 'Core/Inc/FreeRTOSConfig.h': CFG(), 'a.c': '#include "FreeRTOS.h"\n' + HOOK + b }, { only: ['a.c'] }), 'RTOS-ISR-API', 'error'), b);
  const good = [
    'void USART1_IRQHandler(void) { BaseType_t w = pdFALSE; xQueueSendFromISR(q, &c, &w); portYIELD_FROM_ISR(w); }',
    'void HAL_UART_RxCpltCallback(UART_HandleTypeDef *h) { BaseType_t w = pdFALSE; xSemaphoreGiveFromISR(sem, &w); portYIELD_FROM_ISR(w); }',
    'void task(void *p) { for (;;) { xQueueSend(q, &c, portMAX_DELAY); vTaskDelay(10); } }',
  ];
  for (const g of good) assert.ok(!has(run({ 'Core/Inc/FreeRTOSConfig.h': CFG(), 'a.c': '#include "FreeRTOS.h"\n' + HOOK + g }, { only: ['a.c'] }), 'RTOS-ISR-API'), g);
});

test('FreeRTOS：调用 FromISR 的中断优先级比 configMAX_SYSCALL_INTERRUPT_PRIORITY 还高（3 错 3 对）', () => {
  const isr = 'void USART1_IRQHandler(void) { BaseType_t w = pdFALSE; xQueueSendFromISR(q, &c, &w); portYIELD_FROM_ISR(w); }\n';
  for (const p of [0, 2, 4]) {
    const r = run({ 'FreeRTOSConfig.h': CFG(), 'a.c': `#include "FreeRTOS.h"\n${HOOK}${isr}void init(void) { HAL_NVIC_SetPriority(USART1_IRQn, ${p}, 0); }` }, { only: ['a.c'] });
    assert.ok(has(r, 'RTOS-ISR-PRIO', 'error'), `优先级 ${p}`);
    assert.match(r.issues.find((i) => i.rule === 'RTOS-ISR-PRIO').msg, /允许的最高优先级 5/);
  }
  for (const p of [5, 6, 15]) assert.ok(!has(run({ 'FreeRTOSConfig.h': CFG(), 'a.c': `#include "FreeRTOS.h"\n${HOOK}${isr}void init(void) { HAL_NVIC_SetPriority(USART1_IRQn, ${p}, 0); }` }, { only: ['a.c'] }), 'RTOS-ISR-PRIO'), `优先级 ${p}`);
  // 没设优先级（默认 0）：提示
  assert.ok(has(run({ 'FreeRTOSConfig.h': CFG(), 'a.c': `#include "FreeRTOS.h"\n${HOOK}${isr}` }, { only: ['a.c'] }), 'RTOS-ISR-PRIO', 'warning'));
});

test('FreeRTOS：栈溢出检测、钩子函数、堆不够（3 错 3 对）', () => {
  const task = (words) => `#include "FreeRTOS.h"\nvoid t1(void *p) { for (;;) { vTaskDelay(1); } }\nvoid start(void) { xTaskCreate(t1, "t1", ${words}, NULL, 1, NULL); xTaskCreate(t1, "t2", ${words}, NULL, 1, NULL); }\n`;
  assert.ok(has(run({ 'FreeRTOSConfig.h': CFG().replace('configCHECK_FOR_STACK_OVERFLOW 2', 'configCHECK_FOR_STACK_OVERFLOW 0'), 'a.c': task(128) + HOOK }), 'RTOS-STACK-CHECK'), '没开检测');
  assert.ok(has(run({ 'FreeRTOSConfig.h': CFG(), 'a.c': task(128) }), 'RTOS-STACK-HOOK', 'error'), '开了检测没有钩子');
  assert.ok(has(run({ 'FreeRTOSConfig.h': CFG(), 'a.c': task(2048) + HOOK }), 'RTOS-HEAP', 'error'), '两个任务各 8 KB 栈 > 10 KB 堆');
  assert.deepStrictEqual(rules(run({ 'FreeRTOSConfig.h': CFG(), 'a.c': task(128) + HOOK })), []);
  assert.deepStrictEqual(rules(run({ 'FreeRTOSConfig.h': CFG(), 'a.c': task(512) + HOOK })), [], '2 × 2 KB 栈，10 KB 堆够');
  assert.deepStrictEqual(rules(run({ 'FreeRTOSConfig.h': CFG('#define configUSE_MALLOC_FAILED_HOOK 1'), 'a.c': task(128) + HOOK + 'void vApplicationMallocFailedHook(void) { for (;;) { } }\n' })), []);
});

test('FreeRTOS：忙等、二值信号量当锁、死锁（各 3 错 3 对）', () => {
  const wrap = (body) => ({ 'FreeRTOSConfig.h': CFG(), 'a.c': `#include "FreeRTOS.h"\n${HOOK}SemaphoreHandle_t A, B, S;\nvoid init(void) { S = xSemaphoreCreateBinary(); A = xSemaphoreCreateMutex(); B = xSemaphoreCreateMutex(); xTaskCreate(t1, "t1", 128, NULL, 2, NULL); xTaskCreate(t2, "t2", 128, NULL, 1, NULL); }\n${body}` });
  // 忙等
  for (const b of ['void t1(void *p) { for (;;) { HAL_GPIO_TogglePin(GPIOC, GPIO_PIN_13); } }\nvoid t2(void *p) { for (;;) { vTaskDelay(1); } }',
    'void t1(void *p) { while (1) { if (flag) { work(); } } }\nvoid t2(void *p) { for (;;) { vTaskDelay(1); } }',
    'void t1(void *p) { while (1) { HAL_Delay(100); } }\nvoid t2(void *p) { for (;;) { vTaskDelay(1); } }']) assert.ok(has(run(wrap(b)), 'RTOS-BUSY'), b);
  for (const b of ['void t1(void *p) { for (;;) { vTaskDelay(pdMS_TO_TICKS(500)); } }\nvoid t2(void *p) { for (;;) { xQueueReceive(q, &x, portMAX_DELAY); } }',
    'static void wait(void) { ulTaskNotifyTake(pdTRUE, portMAX_DELAY); }\nvoid t1(void *p) { for (;;) { wait(); } }\nvoid t2(void *p) { for (;;) { vTaskDelay(1); } }',
    'void t1(void *p) { while (1) { osDelay(10); } }\nvoid t2(void *p) { for (;;) { vTaskDelayUntil(&w, 10); } }']) assert.ok(!has(run(wrap(b)), 'RTOS-BUSY'), b);
  // 二值信号量当锁
  for (const b of ['void t1(void *p) { for (;;) { xSemaphoreTake(S, portMAX_DELAY); shared++; xSemaphoreGive(S); vTaskDelay(1); } }\nvoid t2(void *p) { for (;;) { vTaskDelay(1); } }',
    'void t1(void *p) { for (;;) { vTaskDelay(1); } }\nvoid t2(void *p) { for (;;) { if (xSemaphoreTake(S, 10) == pdTRUE) { use(); xSemaphoreGive(S); } vTaskDelay(1); } }',
    'void put(void) { xSemaphoreTake(S, portMAX_DELAY); buf++; xSemaphoreGive(S); }\nvoid t1(void *p) { for (;;) { put(); vTaskDelay(1); } }\nvoid t2(void *p) { for (;;) { vTaskDelay(1); } }']) assert.ok(has(run(wrap(b)), 'RTOS-BINSEM-LOCK'), b);
  for (const b of ['void t1(void *p) { for (;;) { xSemaphoreTake(S, portMAX_DELAY); handle(); } }\nvoid USART1_IRQHandler(void) { BaseType_t w; xSemaphoreGiveFromISR(S, &w); }\nvoid t2(void *p) { for (;;) { vTaskDelay(1); } }',
    'void t1(void *p) { for (;;) { xSemaphoreTake(A, portMAX_DELAY); shared++; xSemaphoreGive(A); vTaskDelay(1); } }\nvoid t2(void *p) { for (;;) { vTaskDelay(1); } }',
    'void t1(void *p) { for (;;) { xSemaphoreTake(S, portMAX_DELAY); } }\nvoid t2(void *p) { for (;;) { xSemaphoreGive(S); vTaskDelay(100); } }']) assert.ok(!has(run(wrap(b)), 'RTOS-BINSEM-LOCK'), b);
  // 死锁
  for (const b of ['void t1(void *p) { for (;;) { xSemaphoreTake(A, portMAX_DELAY); xSemaphoreTake(B, portMAX_DELAY); xSemaphoreGive(B); xSemaphoreGive(A); vTaskDelay(1); } }\nvoid t2(void *p) { for (;;) { xSemaphoreTake(B, portMAX_DELAY); xSemaphoreTake(A, portMAX_DELAY); xSemaphoreGive(A); xSemaphoreGive(B); vTaskDelay(1); } }',
    'static void lockAB(void) { xSemaphoreTake(A, portMAX_DELAY); xSemaphoreTake(B, portMAX_DELAY); }\nvoid t1(void *p) { for (;;) { lockAB(); vTaskDelay(1); } }\nvoid t2(void *p) { for (;;) { xSemaphoreTake(B, 10); xSemaphoreTake(A, 10); xSemaphoreGive(A); xSemaphoreGive(B); vTaskDelay(1); } }',
    'SemaphoreHandle_t C;\nvoid t1(void *p) { for (;;) { xSemaphoreTake(A, 1); xSemaphoreTake(B, 1); xSemaphoreGive(B); xSemaphoreGive(A); vTaskDelay(1); } }\nvoid t2(void *p) { for (;;) { xSemaphoreTake(B, 1); xSemaphoreTake(C, 1); xSemaphoreGive(C); xSemaphoreGive(B); vTaskDelay(1); } }\nvoid t3(void *p) { for (;;) { xSemaphoreTake(C, 1); xSemaphoreTake(A, 1); xSemaphoreGive(A); xSemaphoreGive(C); vTaskDelay(1); } }']) assert.ok(has(run(wrap(b)), 'RTOS-DEADLOCK', 'error'), b);
  for (const b of ['void t1(void *p) { for (;;) { xSemaphoreTake(A, 1); xSemaphoreTake(B, 1); xSemaphoreGive(B); xSemaphoreGive(A); vTaskDelay(1); } }\nvoid t2(void *p) { for (;;) { xSemaphoreTake(A, 1); xSemaphoreTake(B, 1); xSemaphoreGive(B); xSemaphoreGive(A); vTaskDelay(1); } }',
    'void t1(void *p) { for (;;) { xSemaphoreTake(A, 1); xSemaphoreGive(A); xSemaphoreTake(B, 1); xSemaphoreGive(B); vTaskDelay(1); } }\nvoid t2(void *p) { for (;;) { xSemaphoreTake(B, 1); xSemaphoreGive(B); xSemaphoreTake(A, 1); xSemaphoreGive(A); vTaskDelay(1); } }',
    'void t1(void *p) { for (;;) { xSemaphoreTake(A, 1); xSemaphoreGive(A); vTaskDelay(1); } }\nvoid t2(void *p) { for (;;) { xSemaphoreTake(B, 1); xSemaphoreGive(B); vTaskDelay(1); } }']) assert.ok(!has(run(wrap(b)), 'RTOS-DEADLOCK'), b);
});

test('FreeRTOS：栈用量（.su + 调用链，留 25% 余量）；运行时高水位监视代码', () => {
  const files = { 'a.c': '#include "FreeRTOS.h"\nvoid leaf(void) { char b[200]; use(b); }\nvoid mid(void) { leaf(); }\nvoid t1(void *p) { for (;;) { mid(); vTaskDelay(1); } }\nvoid t2(void *p) { for (;;) { vTaskDelay(1); } }\nvoid start(void) { xTaskCreate(t1, "t1", 64, NULL, 1, NULL); xTaskCreate(t2, "t2", 64, NULL, 1, NULL); }\n', 'FreeRTOSConfig.h': CFG() };
  const su = 'a.c:2:6:leaf\t216\tstatic\na.c:3:6:mid\t8\tstatic\na.c:4:6:t1\t16\tstatic\na.c:5:6:t2\t16\tstatic\n';
  const r = run({ ...files, 'a.c': files['a.c'] + HOOK }, { su });
  const t1 = r.rtos.stack.find((s) => s.task === 't1');
  assert.deepStrictEqual([t1.deepest_bytes, t1.stack_bytes, t1.ok, t1.path.join('>')], [240, 256, false, 't1>mid>leaf'], '240 × 1.25 > 256');
  assert.ok(r.rtos.stack.find((s) => s.task === 't2').ok);
  assert.ok(has(r, 'RTOS-STACK', 'error'));
  const code = T.rtosMonitorCode({ period_ms: 2000 });
  assert.match(code, /uxTaskGetSystemState/);
  assert.match(code, /pdMS_TO_TICKS\(2000\)/);
});

test('低功耗：唤醒后没恢复时钟、SysTick、唤醒源（各 3 错 3 对）', () => {
  const ex = 'void init(void) { g.Mode = GPIO_MODE_IT_FALLING; HAL_GPIO_Init(GPIOA, &g); HAL_NVIC_EnableIRQ(EXTI0_IRQn); }\n';
  for (const b of ['void sleep(void) { HAL_SuspendTick(); HAL_PWR_EnterSTOPMode(PWR_LOWPOWERREGULATOR_ON, PWR_STOPENTRY_WFI); HAL_ResumeTick(); }',
    'void enter(void) { HAL_SuspendTick(); HAL_PWR_EnterSTOPMode(PWR_MAINREGULATOR_ON, PWR_STOPENTRY_WFI); }\nvoid loop(void) { enter(); printf("awake"); }',
    'int main(void) { for (;;) { HAL_SuspendTick(); HAL_PWREx_EnterSTOP1Mode(PWR_STOPENTRY_WFI); HAL_ResumeTick(); } }']) assert.ok(has(run({ 'a.c': ex + b }), 'LP-CLOCK', 'error'), b);
  for (const b of ['void sleep(void) { HAL_SuspendTick(); HAL_PWR_EnterSTOPMode(PWR_LOWPOWERREGULATOR_ON, PWR_STOPENTRY_WFI); SystemClock_Config(); HAL_ResumeTick(); }',
    'void enter(void) { HAL_SuspendTick(); HAL_PWR_EnterSTOPMode(PWR_MAINREGULATOR_ON, PWR_STOPENTRY_WFI); }\nvoid loop(void) { enter(); SystemClock_Config(); HAL_ResumeTick(); }',
    'void enter(void) { HAL_SuspendTick(); HAL_PWR_EnterSTOPMode(PWR_MAINREGULATOR_ON, PWR_STOPENTRY_WFI); }\nvoid HAL_GPIO_EXTI_Callback(uint16_t p) { SystemClock_Config(); HAL_ResumeTick(); }']) assert.ok(!has(run({ 'a.c': ex + b }), 'LP-CLOCK'), b);
  // SysTick
  for (const b of ['void s(void) { HAL_PWR_EnterSLEEPMode(PWR_MAINREGULATOR_ON, PWR_SLEEPENTRY_WFI); }', 'void s(void) { while (1) { HAL_PWR_EnterSLEEPMode(PWR_LOWPOWERREGULATOR_ON, PWR_SLEEPENTRY_WFI); } }', 'void s(void) { x = 1; HAL_PWR_EnterSLEEPMode(PWR_MAINREGULATOR_ON, PWR_SLEEPENTRY_WFE); }']) assert.ok(has(run({ 'a.c': ex + b }), 'LP-SYSTICK', 'error'), b);
  for (const b of ['void s(void) { HAL_SuspendTick(); HAL_PWR_EnterSLEEPMode(PWR_MAINREGULATOR_ON, PWR_SLEEPENTRY_WFI); HAL_ResumeTick(); }', 'void s(void) { HAL_SuspendTick(); __WFI(); }', 'void idle(void) { __WFI(); }']) assert.ok(!has(run({ 'a.c': ex + b }), 'LP-SYSTICK', 'error'), b);
  // 唤醒源
  for (const b of ['void s(void) { HAL_PWR_EnterSTANDBYMode(); }', 'void s(void) { HAL_SuspendTick(); HAL_PWR_EnterSTOPMode(PWR_MAINREGULATOR_ON, PWR_STOPENTRY_WFI); SystemClock_Config(); }', 'void s(void) { __HAL_PWR_CLEAR_FLAG(PWR_FLAG_WU); HAL_PWR_EnterSTANDBYMode(); }']) assert.ok(has(run({ 'a.c': b }), 'LP-WAKE', 'error'), b);
  for (const b of ['void s(void) { HAL_PWR_EnableWakeUpPin(PWR_WAKEUP_PIN1); __HAL_PWR_CLEAR_FLAG(PWR_FLAG_WU); HAL_PWR_EnterSTANDBYMode(); }', 'void s(void) { HAL_RTCEx_SetWakeUpTimer_IT(&h, 2047, RTC_WAKEUPCLOCK_RTCCLK_DIV16); HAL_SuspendTick(); HAL_PWR_EnterSTOPMode(PWR_MAINREGULATOR_ON, PWR_STOPENTRY_WFI); SystemClock_Config(); }', ex + 'void s(void) { HAL_SuspendTick(); HAL_PWR_EnterSTOPMode(PWR_MAINREGULATOR_ON, PWR_STOPENTRY_WFI); SystemClock_Config(); }']) assert.ok(!has(run({ 'a.c': b }), 'LP-WAKE'), b);
});

test('功耗估算：平均电流和续航', () => {
  // 工作 10 ms、5 mA；睡眠 990 ms、5 µA → 平均 0.05495 mA；1000 mAh × 0.8 / 0.05495 ≈ 14559 小时
  const r = T.powerEstimate({ states: [{ name: '工作', current_ma: 5, time_ms: 10 }, { name: '睡眠', current_ma: 0.005, time_ms: 990 }], battery_mah: 1000 });
  assert.ok(r.ok);
  assert.strictEqual(r.average_ma, 0.055);
  assert.strictEqual(r.life_days, 606.6);
  assert.strictEqual(r.rows[0].share_pct, 91);
  assert.ok(!T.powerEstimate({ states: [{ name: 'a', current_ma: 1, ratio: 0.5 }] }).ok, '占比加起来不是 100%');
});

test('Bootloader：向量表、跳转顺序、Flash 擦写（各 3 错 3 对）', () => {
  const LD = (o) => `MEMORY\n{\n  RAM (xrw) : ORIGIN = 0x20000000, LENGTH = 20K\n  FLASH (rx) : ORIGIN = ${o}, LENGTH = 48K\n}\n`;
  for (const [v, ld] of [['FLASH_BASE | 0x4100', '0x08004000'], ['0x08004000', '0x08008000'], ['(0x08000000 + 0x2000)', '0x08004000']]) assert.ok(rules(run({ 'STM32F103C8Tx_FLASH.ld': LD(ld), 'a.c': `void SystemInit(void) { SCB->VTOR = ${v}; }` })).some((r) => /BOOT-VTOR/.test(r)), v + ' / ' + ld);
  for (const [v, ld] of [['FLASH_BASE | 0x4000', '0x08004000'], ['0x08008000', '0x08008000'], ['(0x08000000 + 0x2000)', '0x08002000']]) assert.ok(!rules(run({ 'STM32F103C8Tx_FLASH.ld': LD(ld), 'a.c': `void SystemInit(void) { SCB->VTOR = ${v}; }` })).some((r) => /BOOT-VTOR/.test(r)), v);
  const jumpOk = 'void jump(void) { uint32_t sp = *(volatile uint32_t *)0x08004000; if ((sp & 0x2FFE0000) != 0x20000000) return; __disable_irq(); HAL_RCC_DeInit(); HAL_DeInit(); SysTick->CTRL = 0; for (int i = 0; i < 8; i++) { NVIC->ICER[i] = 0xFFFFFFFF; NVIC->ICPR[i] = 0xFFFFFFFF; } __set_MSP(sp); ((void (*)(void))(*(volatile uint32_t *)0x08004004))(); }\nuint32_t crc32(const uint8_t *p, uint32_t n);';
  for (const b of ['void jump(void) { __set_MSP(*(uint32_t *)0x08004000); ((void (*)(void))(*(uint32_t *)0x08004004))(); }',
    'void jump(void) { __disable_irq(); __set_MSP(*(uint32_t *)0x08004000); app(); }',
    'void jump(void) { HAL_DeInit(); __set_MSP(*(uint32_t *)0x08004000); app(); }']) assert.ok(has(run({ 'a.c': b + '\nuint32_t crc32(void);' }), 'BOOT-JUMP'), b);
  assert.ok(!has(run({ 'a.c': jumpOk }), 'BOOT-JUMP') && !has(run({ 'a.c': jumpOk }), 'BOOT-SP-CHECK') && !has(run({ 'a.c': jumpOk }), 'BOOT-VERIFY'));
  assert.ok(has(run({ 'a.c': jumpOk.replace('uint32_t crc32(const uint8_t *p, uint32_t n);', '') }), 'BOOT-VERIFY'), '没有镜像校验');
  // 擦写
  for (const b of ['void w(void) { HAL_FLASH_Program(FLASH_TYPEPROGRAM_WORD, a, d); }', 'void w(void) { HAL_FLASHEx_Erase(&e, &err); HAL_FLASH_Program(FLASH_TYPEPROGRAM_HALFWORD, a, d); }', 'void w(uint32_t a, uint32_t d) { if (HAL_FLASH_Program(FLASH_TYPEPROGRAM_WORD, a, d) != HAL_OK) return; HAL_FLASH_Lock(); }']) assert.ok(has(run({ 'a.c': b }), 'BOOT-FLASH-UNLOCK', 'error'), b);
  for (const b of ['void w(void) { HAL_FLASH_Unlock(); HAL_FLASHEx_Erase(&e, &err); HAL_FLASH_Program(FLASH_TYPEPROGRAM_WORD, a, d); if (*(volatile uint32_t *)a != d) err = 1; HAL_FLASH_Lock(); }',
    'void w(void) { HAL_FLASH_Unlock(); HAL_FLASHEx_Erase(&e, &err); HAL_FLASH_Program(FLASH_TYPEPROGRAM_WORD, a, d); HAL_FLASH_Lock(); verify(); }',
    'void w(void) { HAL_FLASH_Unlock(); HAL_FLASHEx_Erase(&e, &err); for (i = 0; i < n; i += 4) HAL_FLASH_Program(FLASH_TYPEPROGRAM_WORD, a + i, d[i]); HAL_FLASH_Lock(); if (memcmp((void *)a, d, n)) err = 1; }']) { const r = run({ 'a.c': b }); assert.ok(!has(r, 'BOOT-FLASH-UNLOCK') && !has(r, 'BOOT-FLASH-ERASE') && !has(r, 'BOOT-FLASH-VERIFY'), b + JSON.stringify(rules(r))); }
});

test('CAN 位时序计算器（和常用值一致）', () => {
  // F103：APB1 36 MHz、500 kbps → Prescaler 4、BS1 15、BS2 2（18 tq，采样点 88.9%）或 Prescaler 4、13 / 4…；取误差 0、采样点最接近 87.5%
  let r = T.canTiming({ clock_hz: 36e6, bitrate: 500e3 });
  assert.ok(r.ok);
  assert.strictEqual(r.actual_bps, 500000);
  assert.ok(Math.abs(r.sample_point_pct - 87.5) <= 2, JSON.stringify(r));
  // F407：APB1 42 MHz、500 kbps → Prescaler 6、14 tq（BS1 11、BS2 2）采样点 85.7%，或 Prescaler 7、12 tq
  r = T.canTiming({ clock_hz: 42e6, bitrate: 500e3 });
  assert.ok(r.ok && r.actual_bps === 500000, JSON.stringify(r));
  assert.match(r.hal.TimeSeg1, /^CAN_BS1_\d+TQ$/);
  // 1 Mbps @ 36 MHz：Prescaler 2、18 tq 或 3、12 tq
  r = T.canTiming({ clock_hz: 36e6, bitrate: 1e6 });
  assert.ok(r.ok && r.actual_bps === 1e6);
  // FDCAN（G0B1，64 MHz）
  r = T.canTiming({ clock_hz: 64e6, bitrate: 500e3, fdcan: true });
  assert.ok(r.ok && r.actual_bps === 500000 && r.hal.NominalPrescaler >= 1);
  assert.ok(!T.canTiming({ clock_hz: 7e6, bitrate: 1e6 }).ok, '7 MHz 凑不出 1 Mbps');
});

test('CAN：没配过滤器、FIFO 对不上、回环模式、波特率和时钟对不上（各 3 错 3 对）', () => {
  const filt = 'void f(void) { CAN_FilterTypeDef c = {0}; c.FilterFIFOAssignment = CAN_FILTER_FIFO0; c.FilterActivation = ENABLE; HAL_CAN_ConfigFilter(&hcan, &c); }\n';
  for (const b of ['void s(void) { HAL_CAN_Start(&hcan); }', 'void s(void) { HAL_CAN_Init(&hcan); HAL_CAN_Start(&hcan); HAL_CAN_ActivateNotification(&hcan, CAN_IT_RX_FIFO0_MSG_PENDING); }', 'void s(void) { if (HAL_CAN_Start(&hcan) != HAL_OK) Error_Handler(); }']) assert.ok(has(run({ 'a.c': b }), 'CAN-NOFILTER', 'error'), b);
  for (const b of ['void s(void) { HAL_CAN_Start(&hcan); }', 'void s(void) { HAL_CAN_Start(&hcan); HAL_CAN_ActivateNotification(&hcan, CAN_IT_RX_FIFO0_MSG_PENDING); }', 'void s(void) { HAL_CAN_Start(&hcan); HAL_CAN_GetRxMessage(&hcan, CAN_RX_FIFO0, &h, d); }']) assert.ok(!has(run({ 'a.c': filt + b }), 'CAN-NOFILTER') && !has(run({ 'a.c': filt + b }), 'CAN-FIFO'), b);
  const f1 = filt.replace('CAN_FILTER_FIFO0', 'CAN_FILTER_FIFO1');
  for (const b of ['void s(void) { HAL_CAN_Start(&hcan); HAL_CAN_ActivateNotification(&hcan, CAN_IT_RX_FIFO0_MSG_PENDING); }', 'void HAL_CAN_RxFifo0MsgPendingCallback(CAN_HandleTypeDef *h) { HAL_CAN_GetRxMessage(h, CAN_RX_FIFO0, &x, d); }\nvoid s(void) { HAL_CAN_Start(&hcan); }', 'void s(void) { HAL_CAN_Start(&hcan); while (HAL_CAN_GetRxFifoFillLevel(&hcan, CAN_RX_FIFO0) == 0) { } }']) assert.ok(has(run({ 'a.c': f1 + b }), 'CAN-FIFO', 'error'), b);
  const init = (pre, s1, s2, mode = 'CAN_MODE_NORMAL') => `void i(void) { hcan.Init.Prescaler = ${pre}; hcan.Init.Mode = ${mode}; hcan.Init.TimeSeg1 = CAN_BS1_${s1}TQ; hcan.Init.TimeSeg2 = CAN_BS2_${s2}TQ; HAL_CAN_Init(&hcan); }\n`;
  // 36 MHz：4 / 13 / 5 → 19 tq → 473684 bps；5 / 15 / 2 → 400 kbps；7 / 10 / 3 → 367347 bps，都不是标准速率
  for (const [p, a, b] of [[4, 13, 5], [5, 15, 2], [7, 10, 3]]) assert.ok(has(run({ 'a.c': filt + init(p, a, b) }, { pclk1_hz: 36e6 }), 'CAN-BITRATE', 'error'), `${p}/${a}/${b}`);
  // 36 MHz：4 / 15 / 2 → 500 kbps；9 / 6 / 1 → 500 kbps；2 / 15 / 2 → 1 Mbps
  for (const [p, a, b] of [[4, 15, 2], [9, 6, 1], [2, 15, 2]]) assert.ok(!has(run({ 'a.c': filt + init(p, a, b) }, { pclk1_hz: 36e6 }), 'CAN-BITRATE'), `${p}/${a}/${b}`);
  assert.ok(has(run({ 'a.c': filt + init(4, 15, 2, 'CAN_MODE_LOOPBACK') }, { pclk1_hz: 36e6 }), 'CAN-LOOPBACK'));
});

test('USB：CDC 发送不检查忙、设备描述符长度、蓝色小板上拉（各 3 错 3 对）', () => {
  for (const b of ['void s(void) { CDC_Transmit_FS(buf, n); }', 'void loop(void) { for (;;) { CDC_Transmit_FS((uint8_t *)"hi", 2); HAL_Delay(10); } }', 'void s(void) {\n  CDC_Transmit_HS(b, 3);\n}']) assert.ok(has(run({ 'a.c': '#include "usbd_cdc_if.h"\n' + b }), 'USB-CDC-BUSY'), b);
  for (const b of ['void s(void) { while (CDC_Transmit_FS(buf, n) == USBD_BUSY) { } }', 'void s(void) { uint8_t r = CDC_Transmit_FS(buf, n); (void)r; }', 'int s(void) { if (CDC_Transmit_FS(buf, n) != USBD_OK) return -1; return 0; }']) assert.ok(!has(run({ 'a.c': '#include "usbd_cdc_if.h"\n' + b }), 'USB-CDC-BUSY'), b);
  for (const d of ['0x11', '0x09', '0x00']) assert.ok(has(run({ 'usbd_desc.c': `__ALIGN_BEGIN uint8_t USBD_FS_DeviceDesc[USB_LEN_DEV_DESC] __ALIGN_END = { ${d}, USB_DESC_TYPE_DEVICE, 0x00, 0x02 };\nvoid x(void) { USBD_Init(&h, &d, 0); }` }), 'USB-DESC-LEN', 'error'), d);
  for (const d of ['0x12', '18', 'USB_LEN_DEV_DESC']) assert.ok(!has(run({ 'usbd_desc.c': `__ALIGN_BEGIN uint8_t USBD_FS_DeviceDesc[USB_LEN_DEV_DESC] __ALIGN_END = { ${d}, USB_DESC_TYPE_DEVICE, 0x00, 0x02 };\nvoid x(void) { USBD_Init(&h, &d, 0); }` }), 'USB-DESC-LEN'), d);
  assert.ok(has(run({ 'a.c': 'void x(void) { MX_USB_DEVICE_Init(); }' }, { mcu: 'STM32F103C8T6' }), 'USB-PULLUP'));
  assert.ok(!has(run({ 'a.c': 'void x(void) { MX_USB_DEVICE_Init(); }' }, { mcu: 'STM32F407VGT6' }), 'USB-PULLUP'));
  assert.ok(has(run({ 'a.c': 'void x(void) { MX_USB_DEVICE_Init(); HAL_CAN_Init(&hcan); }' }, { mcu: 'STM32F103C8T6' }), 'USB-CAN', 'error'));
});

test('按工程内容触发：没用到这些主题的工程不查；交付时只报本轮改过的文件', () => {
  assert.deepStrictEqual(run({ 'a.c': 'int main(void) { HAL_Init(); while (1) { } }' }).topics, []);
  const files = { 'FreeRTOSConfig.h': CFG(), 'old.c': '#include "FreeRTOS.h"\nvoid USART1_IRQHandler(void) { xQueueSend(q, &c, 0); }\n' + HOOK, 'new.c': '#include "FreeRTOS.h"\nvoid t(void *p) { for (;;) { vTaskDelay(1); } }\n' };
  const r = run(files, { only: ['new.c'] });
  assert.ok(!has(r, 'RTOS-ISR-API'), '旧文件里的问题不在本轮交付里报');
  assert.ok(has(run(files, { only: ['old.c'] }), 'RTOS-ISR-API'));
  assert.deepStrictEqual(T.detectTopics('HAL_PWR_EnterSTOPMode(1,2); HAL_CAN_Start(&h);'), { rtos: false, lowpower: true, boot: false, can: true, usb: false });
});
