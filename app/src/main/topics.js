'use strict';
/**
 * 1.29.0：复杂主题专项检查——FreeRTOS、低功耗、Bootloader / 远程升级、CAN、USB。
 *
 * 能用程序判断的交给程序：从工程源码里静态找出这些主题最常见、出了问题最难查的坑。
 *   - 交付前自检按工程内容自动加跑（用到 FreeRTOS / 低功耗 / CAN / USB / Bootloader 才查），不靠 AI 记得调用；
 *   - 也可以由 AI 用 topic_check 工具主动查；
 *   - 计算器：CAN 位时序（canTiming）、功耗估算（powerEstimate）。
 * 结论分级：error 是确定的错误（会随机死机、收不到数据、唤醒后跑在 8 MHz……），warning 是需要注意的取舍，note 是提醒。
 * 没把握的不报 error（静态分析看不到运行时的情况，宁可提示也不误拦）。
 */
const fs = require('fs');
const path = require('path');
const { stripCode, functions, isrNames } = require('./deliverycheck');
const lineOf = (src, idx) => src.slice(0, idx).split('\n').length;

const SKIP_DIR = /^(\.|build|Debug|Release|Objects|Listings|node_modules|zc_gen|Drivers|CMSIS|out|\.zcraft|\.pio)$/i;
// FreeRTOS 内核源码不查（Middlewares/Third_Party/FreeRTOS/Source 下的 tasks.c 等）
const KERNEL = /[\\/](FreeRTOS|FreeRTOS-Kernel)[\\/](Source|portable|include)[\\/]|[\\/]Middlewares[\\/]ST[\\/]/i;

/** 读工程源码（.c / .h / .ld），最多 400 个文件、3 MB */
function loadProject(root, { max = 400, bytes = 3e6 } = {}) {
  const out = [];
  let total = 0;
  const walk = (d, depth) => {
    if (depth > 7 || out.length >= max) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length >= max || total > bytes) return;
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIR.test(e.name)) walk(f, depth + 1); continue; }
      if (!/\.(c|h|ld|lds)$/i.test(e.name) || KERNEL.test(f)) continue;
      try { const st = fs.statSync(f); if (st.size > 400000) continue; const src = fs.readFileSync(f, 'utf8'); total += src.length; out.push({ file: path.relative(root, f).split(path.sep).join('/'), src }); } catch { /* ignore */ }
    }
  };
  walk(root, 0);
  return out;
}

const RTOS_BLOCKING = /\b(vTaskDelay|vTaskDelayUntil|xTaskDelayUntil|osDelay|osDelayUntil|xQueueReceive|xQueuePeek|xQueueSend(ToBack|ToFront)?|ulTaskNotifyTake|xTaskNotifyWait|xEventGroupWaitBits|xStreamBufferReceive|xMessageBufferReceive|osMessageQueueGet|osSemaphoreAcquire|osMutexAcquire|osThreadFlagsWait|osEventFlagsWait|vTaskSuspend|xSemaphoreTake)\s*\(/;
// 中断里不能调用的 API（要用 FromISR 版本）
const RTOS_TASK_ONLY = ['xQueueSend', 'xQueueSendToBack', 'xQueueSendToFront', 'xQueueReceive', 'xQueueOverwrite', 'xSemaphoreGive', 'xSemaphoreTake', 'xTaskNotify', 'xTaskNotifyGive', 'xEventGroupSetBits', 'xEventGroupClearBits', 'vTaskDelay', 'vTaskDelayUntil', 'xTimerStart', 'xTimerStop', 'xTimerReset', 'xTimerChangePeriod', 'xStreamBufferSend', 'xMessageBufferSend', 'vTaskResume', 'osDelay', 'osSemaphoreAcquire', 'osMutexAcquire', 'osMutexRelease', 'printf', 'pvPortMalloc', 'vPortFree'];
const FROM_ISR = /\b\w+FromISR\s*\(|\bportYIELD_FROM_ISR\b|\bportEND_SWITCHING_ISR\b/;

/** 宏定义的数值（支持 (5) / 5UL / ( 5 << 4 ) 这种常见写法） */
function macroValue(code, name, macros = {}) {
  const m = new RegExp(`#\\s*define\\s+${name}\\s+(.+)`).exec(code);
  if (!m) return undefined;
  let ex = m[1].replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '').trim();
  ex = ex.replace(/\(\s*\(\s*size_t\s*\)\s*/g, '(').replace(/\b(\d+)[uUlL]+\b/g, '$1').replace(/\(\s*(uint32_t|size_t|TickType_t|int|unsigned\s+long)\s*\)/g, '');
  ex = ex.replace(/\b([A-Za-z_]\w*)\b/g, (w) => (macros[w] !== undefined ? String(macros[w]) : w));
  if (!/^[\d\s()+\-*/<>x0-9a-fA-F]+$/.test(ex)) return undefined;
  try { return Function(`"use strict"; return (${ex});`)(); } catch { return undefined; }
}

/* ======================= FreeRTOS ======================= */
function checkRtos(units, all, add) {
  const cfgUnit = all.find((u) => /(^|\/)FreeRTOSConfig\.h$/.test(u.file));
  const cfg = cfgUnit ? cfgUnit.code : '';
  const macros = {};
  for (const n of ['configPRIO_BITS', '__NVIC_PRIO_BITS', 'configLIBRARY_LOWEST_INTERRUPT_PRIORITY', 'configLIBRARY_MAX_SYSCALL_INTERRUPT_PRIORITY']) { const v = macroValue(cfg, n, macros); if (v !== undefined) macros[n] = v; }
  if (macros.configPRIO_BITS === undefined) macros.configPRIO_BITS = macros.__NVIC_PRIO_BITS !== undefined ? macros.__NVIC_PRIO_BITS : 4;
  const maxSys = macros.configLIBRARY_MAX_SYSCALL_INTERRUPT_PRIORITY !== undefined ? macros.configLIBRARY_MAX_SYSCALL_INTERRUPT_PRIORITY
    : (() => { const raw = macroValue(cfg, 'configMAX_SYSCALL_INTERRUPT_PRIORITY', macros); return raw !== undefined ? raw >> (8 - macros.configPRIO_BITS) : undefined; })();
  const joined = all.map((u) => u.code).join('\n');
  const allFns = [];
  for (const u of all) for (const f of functions(u.code)) allFns.push({ ...f, u, body: u.code.slice(f.bodyStart, f.bodyEnd) });
  const isr = isrNames(joined, allFns);
  // 1. 中断里用了任务 API
  for (const f of allFns) {
    if (!isr.has(f.name) || !units.includes(f.u)) continue;
    for (const api of RTOS_TASK_ONLY) {
      const m = new RegExp(`\\b${api}\\s*\\(`).exec(f.body);
      if (m) add('RTOS-ISR-API', 'error', f.u.file, lineOf(f.u.code, f.bodyStart + m.index), `中断函数 ${f.name} 里调用了 ${api}()：中断里只能用带 FromISR 的版本（例如 ${api.replace(/^x|^v/, (c) => c)}FromISR），否则会破坏内核数据，随机死机`);
    }
  }
  // 2. 调用 FromISR 的中断优先级必须在 configMAX_SYSCALL_INTERRUPT_PRIORITY 允许的范围（数值不能更小）
  if (maxSys !== undefined) {
    const prio = {};
    for (const u of all) for (const m of u.code.matchAll(/HAL_NVIC_SetPriority\s*\(\s*(\w+)_IRQn\s*,\s*(\d+)/g)) prio[m[1]] = { pre: +m[2], u, idx: m.index };
    for (const u of all) for (const m of u.code.matchAll(/NVIC_SetPriority\s*\(\s*(\w+)_IRQn\s*,\s*(\d+)\s*\)/g)) if (!prio[m[1]]) prio[m[1]] = { pre: +m[2], u, idx: m.index };
    for (const f of allFns) {
      if (!/_IRQHandler$/.test(f.name) || !FROM_ISR.test(f.body)) continue;
      // 处理函数里调用 HAL_xxx_IRQHandler 时，回调在 HAL 里——一起算
      const irq = f.name.replace(/_IRQHandler$/, '');
      const p = prio[irq];
      if (!p) { if (units.includes(f.u)) add('RTOS-ISR-PRIO', 'warning', f.u.file, lineOf(f.u.code, f.bodyStart), `${f.name} 里调用了 FromISR 的 API，但工程里没找到 ${irq}_IRQn 的优先级设置。默认优先级 0 比 FreeRTOS 允许的最高优先级（${maxSys}）还高，会随机死机：用 HAL_NVIC_SetPriority 设成 ${maxSys}~${(1 << macros.configPRIO_BITS) - 1}`); continue; }
      if (p.pre < maxSys) add('RTOS-ISR-PRIO', 'error', p.u.file, lineOf(p.u.code, p.idx), `${irq}_IRQn 的抢占优先级是 ${p.pre}，比 configMAX_SYSCALL_INTERRUPT_PRIORITY 允许的最高优先级 ${maxSys} 还高（数值越小越高），它的中断函数 ${f.name} 却调用了 FromISR 的 API。这是 STM32 上 FreeRTOS 最常见的随机死机原因：把优先级改成 ${maxSys}~${(1 << macros.configPRIO_BITS) - 1}`);
    }
    // HAL 回调（在中断里执行）用了 FromISR：对应的中断也要检查，回调名不能直接对应到中断号，只提示
  }
  // 3. 栈溢出检测
  if (cfg) {
    const so = macroValue(cfg, 'configCHECK_FOR_STACK_OVERFLOW', macros);
    if (!so) add('RTOS-STACK-CHECK', 'warning', cfgUnit.file, 1, 'configCHECK_FOR_STACK_OVERFLOW 没有打开：任务栈溢出时不会有任何提示，只会随机出错。开发阶段建议设为 2，并实现 vApplicationStackOverflowHook');
    else if (!/\bvApplicationStackOverflowHook\s*\(/.test(joined.replace(/#\s*define[^\n]*/g, '')) || !allFns.some((f) => f.name === 'vApplicationStackOverflowHook')) add('RTOS-STACK-HOOK', 'error', cfgUnit.file, 1, `打开了 configCHECK_FOR_STACK_OVERFLOW（${so}），但工程里没有实现 vApplicationStackOverflowHook，链接会失败`);
    if (macroValue(cfg, 'configUSE_MALLOC_FAILED_HOOK', macros) && !allFns.some((f) => f.name === 'vApplicationMallocFailedHook')) add('RTOS-MALLOC-HOOK', 'error', cfgUnit.file, 1, '打开了 configUSE_MALLOC_FAILED_HOOK，但没有实现 vApplicationMallocFailedHook');
  }
  // 4. 堆够不够：xTaskCreate 的栈（字）× 4 + 队列长度 × 元素大小 + 每个对象的控制块，和 configTOTAL_HEAP_SIZE 比
  const heap = cfg ? macroValue(cfg, 'configTOTAL_HEAP_SIZE', macros) : undefined;
  const tasks = [];
  for (const u of all) for (const m of u.code.matchAll(/xTaskCreate\s*\(\s*(\w+)\s*,[^,]*,\s*([^,]+?)\s*,[^,]*,\s*([^,]+?)\s*,/g)) {
    const words = /^\d+$/.test(m[2].trim()) ? +m[2] : macroValue(joined, m[2].trim().replace(/[()]/g, ''), {});
    tasks.push({ fn: m[1], words, u, idx: m.index });
  }
  for (const u of all) for (const m of u.code.matchAll(/osThreadNew\s*\(\s*(\w+)\s*,/g)) tasks.push({ fn: m[1], words: undefined, u, idx: m.index });
  if (heap && tasks.length) {
    let used = 0, known = true;
    for (const t of tasks) { if (t.words === undefined) known = false; else used += t.words * 4 + 100; }
    for (const u of all) for (const m of u.code.matchAll(/xQueueCreate\s*\(\s*(\d+)\s*,\s*sizeof\s*\(\s*(u?int(8|16|32)_t|char|float|uint8_t)\s*\)\s*\)/g)) used += +m[1] * ({ 8: 1, 16: 2, 32: 4 }[m[3]] || (m[2] === 'char' ? 1 : 4)) + 80;
    used += 6 * 1024 > heap ? 0 : 0;
    if (known && used > heap) add('RTOS-HEAP', 'error', cfgUnit.file, 1, `所有任务栈和队列至少要 ${used} 字节，超过了 configTOTAL_HEAP_SIZE（${heap} 字节）：后面的 xTaskCreate 会失败返回，任务根本没有创建（空闲任务和定时器任务也要占堆）`);
    else if (known && used > heap * 0.9) add('RTOS-HEAP', 'warning', cfgUnit.file, 1, `任务栈和队列大约用掉 ${used} / ${heap} 字节堆，余量不足 10%（空闲任务、定时器任务、信号量也要占堆）`);
  }
  // 5. 忙等：任务函数里的死循环没有任何阻塞调用 → 比它低优先级的任务全部饿死
  for (const t of tasks) {
    const f = allFns.find((x) => x.name === t.fn);
    if (!f || !units.includes(f.u)) continue;
    const loop = /\b(for\s*\(\s*;\s*;\s*\)|while\s*\(\s*(1|true|TRUE|pdTRUE)\s*\))\s*\{/.exec(f.body);
    if (!loop) continue;
    // 取循环体
    let depth = 1, i = loop.index + loop[0].length;
    for (; i < f.body.length && depth > 0; i++) { if (f.body[i] === '{') depth++; else if (f.body[i] === '}') depth--; }
    const lb = f.body.slice(loop.index, i);
    const callsBlocking = RTOS_BLOCKING.test(lb) || allFns.some((g) => g.name !== f.name && new RegExp(`\\b${g.name}\\s*\\(`).test(lb) && RTOS_BLOCKING.test(g.body));
    if (!callsBlocking && !/taskYIELD\s*\(/.test(lb)) add('RTOS-BUSY', 'warning', f.u.file, lineOf(f.u.code, f.bodyStart + loop.index), `任务 ${t.fn} 的循环里没有任何阻塞调用（vTaskDelay、等队列 / 通知 / 信号量）。它会一直占着 CPU，优先级比它低的任务全部得不到运行`);
  }
  // 6. 二值信号量当锁 → 应该用互斥量（有优先级继承，避免优先级反转）
  const bins = new Set();
  for (const u of all) for (const m of u.code.matchAll(/(\w+)\s*=\s*xSemaphoreCreateBinary\s*\(/g)) bins.add(m[1]);
  for (const f of allFns) {
    if (!units.includes(f.u) || isr.has(f.name)) continue;
    for (const s of bins) {
      const take = new RegExp(`xSemaphoreTake\\s*\\(\\s*${s}\\b`).exec(f.body);
      const give = new RegExp(`xSemaphoreGive\\s*\\(\\s*${s}\\b`).exec(f.body);
      if (take && give && give.index > take.index) add('RTOS-BINSEM-LOCK', 'warning', f.u.file, lineOf(f.u.code, f.bodyStart + take.index), `${f.name} 里先拿后还 ${s}，把二值信号量当锁用。锁要用互斥量（xSemaphoreCreateMutex）：它有优先级继承，二值信号量会出现优先级反转（高优先级任务被中优先级任务卡住）`);
    }
  }
  // 7. 死锁：同一个任务里"拿着 A 再拿 B"，另一个地方"拿着 B 再拿 A" → 环
  const edges = new Map(); const where = {};
  for (const f of allFns) {
    const ev = [...f.body.matchAll(/xSemaphore(Take|Give)\s*\(\s*(\w+)/g)].map((m) => ({ op: m[1], s: m[2], idx: m.index }));
    const held = [];
    for (const e of ev) {
      if (e.op === 'Take') { for (const h of held) { const k = h + '>' + e.s; if (h !== e.s && !edges.has(k)) { edges.set(k, true); where[k] = { f, idx: e.idx }; } } held.push(e.s); } else { const i = held.lastIndexOf(e.s); if (i >= 0) held.splice(i, 1); }
    }
  }
  const adj = {};
  for (const k of edges.keys()) { const [a, b] = k.split('>'); (adj[a] = adj[a] || []).push(b); }
  const reported = new Set();
  for (const k of edges.keys()) {
    const [a, b] = k.split('>');
    // b 能不能回到 a
    const seen = new Set(); const st = [b]; let back = false;
    while (st.length) { const x = st.pop(); if (x === a) { back = true; break; } if (seen.has(x)) continue; seen.add(x); for (const y of adj[x] || []) st.push(y); }
    const key = [a, b].sort().join('/');
    if (back && !reported.has(key)) {
      reported.add(key);
      const w = where[k];
      const rev = [...edges.keys()].find((x) => x.startsWith(b + '>'));
      add('RTOS-DEADLOCK', 'error', w.f.u.file, lineOf(w.f.u.code, w.f.bodyStart + w.idx), `可能死锁：${w.f.name} 拿着 ${a} 再去拿 ${b}，而${rev && where[rev] ? ` ${where[rev].f.name} ` : '别处'}拿着 ${b} 再去拿 ${a}。两个任务各拿一个就会互相等死。所有地方按同一个顺序拿锁（例如总是先 ${[a, b].sort()[0]} 后 ${[a, b].sort()[1]}）`);
    }
  }
  return { tasks: tasks.map((t) => ({ fn: t.fn, words: t.words, stack_words: t.words })), max_syscall_priority: maxSys, heap };
}

/** 栈用量（gcc -fstack-usage 输出的 .su 文件 + 源码里的调用关系）：每个任务最深调用链和创建时给的栈比较，留 25% 余量 */
function stackUsage(suText, all, tasks) {
  const frame = {};
  for (const line of String(suText || '').split('\n')) { const m = /:([A-Za-z_]\w*)\s+(\d+)\s+(static|dynamic|bounded)/.exec(line); if (m) frame[m[1]] = Math.max(frame[m[1]] || 0, +m[2] + (m[3] === 'dynamic' ? 1e6 : 0)); }
  const fns = {};
  for (const u of all) for (const f of functions(u.code)) fns[f.name] = u.code.slice(f.bodyStart, f.bodyEnd);
  const memo = {};
  const deepest = (name, stack = []) => {
    if (memo[name] !== undefined) return memo[name];
    if (stack.includes(name)) return { bytes: 0, recursive: true };
    const own = frame[name] || 0;
    let best = { bytes: 0, path: [] };
    for (const m of (fns[name] || '').matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
      const c = m[1];
      if (!fns[c] && frame[c] === undefined) continue;
      const r = deepest(c, [...stack, name]);
      if (r.recursive) return (memo[name] = { bytes: own, recursive: true, path: [name, c] });
      if (r.bytes > best.bytes) best = r;
    }
    return (memo[name] = { bytes: own + best.bytes, path: [name, ...(best.path || [])] });
  };
  return tasks.filter((t) => t.words).map((t) => {
    const d = deepest(t.fn);
    const limit = t.words * 4;
    return { task: t.fn, stack_bytes: limit, deepest_bytes: d.bytes, path: d.path, recursive: !!d.recursive, ok: !d.recursive && d.bytes < 1e6 && d.bytes * 1.25 <= limit };
  });
}

/* ======================= 低功耗 ======================= */
function checkLowPower(units, all, add) {
  const joined = all.map((u) => u.code).join('\n');
  const wake = {
    exti: /GPIO_MODE_IT_|GPIO_MODE_EVT_|HAL_NVIC_EnableIRQ\s*\(\s*EXTI/.test(joined),
    rtc: /HAL_RTCEx_SetWakeUpTimer|HAL_RTC_SetAlarm_IT|HAL_RTCEx_SetWakeUpTimer_IT/.test(joined),
    wkup: /HAL_PWR_EnableWakeUpPin/.test(joined),
    uart: /HAL_UARTEx_EnableStopMode|UART_WAKEUP/.test(joined),
  };
  for (const u of units) {
    for (const f of functions(u.code)) {
      const body = u.code.slice(f.bodyStart, f.bodyEnd);
      const stop = /\b(HAL_PWR_EnterSTOPMode|HAL_PWREx_EnterSTOP[0-2]Mode|HAL_PWREx_EnterSTOP2Mode)\s*\(/.exec(body);
      const stby = /\bHAL_PWR_EnterSTANDBYMode\s*\(/.exec(body);
      const sleep = /\b(HAL_PWR_EnterSLEEPMode)\s*\(|__WFI\s*\(\s*\)/.exec(body);
      const at = (m) => lineOf(u.code, f.bodyStart + m.index);
      if (stop) {
        const after = body.slice(stop.index + stop[0].length);
        const RESTORE = /\b(SystemClock_Config|ZC_SystemClock_Config|HAL_RCC_OscConfig|SYSCLKConfig_STOP|SystemClock_Restore)\s*\(/;
        // 进 Stop 常常封装在一个函数里，由调用它的地方恢复时钟：调用处后面恢复了也算
        const restoredByCaller = all.some((cu) => functions(cu.code).some((cf) => { const cb = cu.code.slice(cf.bodyStart, cf.bodyEnd); const c = new RegExp(`\\b${f.name}\\s*\\(`).exec(cb); return c && cf.name !== f.name && RESTORE.test(cb.slice(c.index)); }));
        // 也可能在唤醒中断的回调里恢复（HAL_GPIO_EXTI_Callback、HAL_RTCEx_WakeUpTimerEventCallback）
        const restoredInCallback = all.some((cu) => functions(cu.code).some((cf) => /Callback$|_IRQHandler$/.test(cf.name) && RESTORE.test(cu.code.slice(cf.bodyStart, cf.bodyEnd))));
        if (!RESTORE.test(after) && !restoredByCaller && !restoredInCallback) add('LP-CLOCK', 'error', u.file, at(stop), `${f.name} 进入 Stop 模式后没有重新配置系统时钟。STM32 从 Stop 唤醒后会跑在内部 8 / 16 MHz 的 HSI 上，串口波特率、定时器全部不对：唤醒后马上调用 SystemClock_Config()`);
        if (!/HAL_SuspendTick\s*\(/.test(body.slice(0, stop.index))) add('LP-SYSTICK', 'warning', u.file, at(stop), `${f.name} 进入 Stop 模式前没有 HAL_SuspendTick()：如果正好有 SysTick 中断挂起，会立刻被唤醒；唤醒后再 HAL_ResumeTick()`);
        if (!wake.exti && !wake.rtc && !wake.uart) add('LP-WAKE', 'error', u.file, at(stop), `${f.name} 进入 Stop 模式，但工程里没有配置任何唤醒源（外部中断 / 事件、RTC 唤醒、可唤醒的串口），进去就出不来了`);
      }
      if (stby && !wake.wkup && !wake.rtc) add('LP-WAKE', 'error', u.file, at(stby), `${f.name} 进入 Standby 模式，但没有使能 WKUP 引脚（HAL_PWR_EnableWakeUpPin）或 RTC 唤醒：只能靠复位键唤醒`);
      if (stby && !/__HAL_PWR_CLEAR_FLAG\s*\(\s*PWR_FLAG_WU|HAL_PWR_ClearWakeupFlag|PWR_FLAG_WUF/.test(joined)) add('LP-WUF', 'warning', u.file, at(stby), '进入 Standby 前没有清除唤醒标志（__HAL_PWR_CLEAR_FLAG(PWR_FLAG_WU)）：上一次的标志没清，会立刻被唤醒');
      if (sleep && !stop && !stby && /HAL_PWR_EnterSLEEPMode/.test(sleep[0]) && !/HAL_SuspendTick\s*\(/.test(body.slice(0, sleep.index))) add('LP-SYSTICK', 'error', u.file, at(sleep), `${f.name} 进入 Sleep 模式前没有 HAL_SuspendTick()：SysTick 每 1 ms 一次中断，进去马上就被唤醒，等于没睡`);
      if ((stop || stby) && !/HAL_DBGMCU_EnableDBG(Stop|Standby)Mode|DBGMCU->CR/.test(joined)) add('LP-DEBUG', 'note', u.file, at(stop || stby), '低功耗模式下调试器会断开（下载、断点都会失败）。调试阶段可以调用 HAL_DBGMCU_EnableDBGStopMode() / EnableDBGStandbyMode()，正式版去掉（否则功耗偏高）');
      if ((stop || stby) && !/GPIO_MODE_ANALOG/.test(joined)) add('LP-PINS', 'note', u.file, at(stop || stby), '没用到的引脚建议设成模拟输入（GPIO_MODE_ANALOG）：浮空输入在电平不稳时会多耗几十到几百微安');
    }
  }
}

/** 功耗估算：各状态电流 × 时间占比 → 平均电流 → 电池续航 */
function powerEstimate({ states = [], battery_mah = 0, derating = 0.8 } = {}) {
  const errs = [];
  const rows = [];
  let period = 0;
  for (const s of states) if (s.time_ms !== undefined) period += Number(s.time_ms) || 0;
  let ratioSum = 0;
  for (const s of states) {
    const ma = Number(s.current_ma);
    if (!(ma >= 0)) { errs.push(`${s.name || '状态'} 的电流不对`); continue; }
    const ratio = s.ratio !== undefined ? Number(s.ratio) : period ? (Number(s.time_ms) || 0) / period : 0;
    ratioSum += ratio;
    rows.push({ name: s.name || '', current_ma: ma, ratio: +ratio.toFixed(6), avg_ma: ma * ratio });
  }
  if (Math.abs(ratioSum - 1) > 0.01) errs.push(`各状态的时间占比加起来是 ${(ratioSum * 100).toFixed(1)}%，应该是 100%`);
  const avg = rows.reduce((a, r) => a + r.avg_ma, 0);
  const life_h = battery_mah && avg > 0 ? battery_mah * derating / avg : null;
  return {
    ok: !errs.length, errors: errs, rows: rows.map((r) => ({ ...r, avg_ma: +r.avg_ma.toFixed(4), share_pct: avg ? +(r.avg_ma / avg * 100).toFixed(1) : 0 })),
    average_ma: +avg.toFixed(4), average_ua: +(avg * 1000).toFixed(1), battery_mah, derating,
    life_hours: life_h === null ? null : +life_h.toFixed(1), life_days: life_h === null ? null : +(life_h / 24).toFixed(1),
    note: '估算按电池容量的 80% 计（自放电、低温、截止电压）；实际电流请用万用表 / 电流表或 INA219 测量后对照',
  };
}

/* ======================= Bootloader / 远程升级 ======================= */
function checkBoot(units, all, add) {
  const joined = all.map((u) => u.code).join('\n');
  // 链接脚本里的 FLASH 起始地址
  const ld = all.find((u) => /\.ld$/i.test(u.file) && /MEMORY\s*\{/.test(u.src));
  const flashOrigin = ld ? (() => { const m = /FLASH\s*\([^)]*\)\s*:\s*ORIGIN\s*=\s*(0x[0-9A-Fa-f]+)/.exec(ld.src); return m ? parseInt(m[1], 16) : undefined; })() : undefined;
  for (const u of units) {
    // App：设置 VTOR
    for (const m of u.code.matchAll(/SCB\s*->\s*VTOR\s*=\s*([^;]+);/g)) {
      const ex = m[1].replace(/\b(\d+|0x[0-9A-Fa-f]+)[uUlL]*\b/g, '$1');
      let v;
      const mm = /(?:FLASH_BASE|0x08000000)\s*(?:\|\s*|\+\s*)\(?\s*(0x[0-9A-Fa-f]+|\d+)\s*\)?/.exec(ex) || /^\s*\(?\s*(0x[0-9A-Fa-f]+)\s*\)?\s*$/.exec(ex);
      if (mm) v = /FLASH_BASE|0x08000000\s*[|+]/.test(ex) ? 0x08000000 + Number(mm[1]) : Number(mm[1]);
      if (v === undefined) continue;
      if (v % 0x200) add('BOOT-VTOR-ALIGN', 'error', u.file, lineOf(u.code, m.index), `向量表地址 0x${v.toString(16).toUpperCase()} 没有按 0x200（512 字节）对齐：Cortex-M3 / M4 的 VTOR 要按向量表大小向上取 2 的幂对齐，地址不对中断会跳到错误的位置`);
      if (flashOrigin !== undefined && v !== flashOrigin && flashOrigin !== 0x08000000) add('BOOT-VTOR-LD', 'error', u.file, lineOf(u.code, m.index), `代码把 VTOR 设成 0x${v.toString(16).toUpperCase()}，但链接脚本 ${ld.file} 里 FLASH 从 0x${flashOrigin.toString(16).toUpperCase()} 开始：两者必须一致，否则一进中断就跑飞`);
    }
    // Bootloader：跳转到 App
    for (const f of functions(u.code)) {
      const body = u.code.slice(f.bodyStart, f.bodyEnd);
      const msp = /__set_MSP\s*\(/.exec(body);
      if (!msp) continue;
      const before = body.slice(0, msp.index);
      const at = lineOf(u.code, f.bodyStart + msp.index);
      const miss = [];
      if (!/__disable_irq\s*\(|__set_PRIMASK\s*\(\s*1/.test(before)) miss.push('关中断（__disable_irq）');
      if (!/SysTick\s*->\s*CTRL\s*=\s*0|HAL_DeInit\s*\(|SysTick->CTRL\s*&=/.test(before)) miss.push('停 SysTick（SysTick->CTRL = 0 或 HAL_DeInit）');
      if (!/HAL_RCC_DeInit\s*\(|HAL_DeInit\s*\(|DeInit\s*\(/.test(before)) miss.push('反初始化用到的外设和时钟（HAL_RCC_DeInit / HAL_xxx_DeInit）');
      if (!/NVIC\s*->\s*IC(ER|PR)|NVIC_ClearPendingIRQ|NVIC_DisableIRQ/.test(before)) miss.push('关闭并清除所有挂起的中断（NVIC->ICER / ICPR）');
      if (miss.length) add('BOOT-JUMP', miss.length >= 2 ? 'error' : 'warning', u.file, at, `${f.name} 跳转到 App 之前少了：${miss.join('、')}。缺了这几步，App 一开中断就可能进 Bootloader 留下的中断，或者跑在 Bootloader 的时钟配置上。正确顺序：关中断 → 反初始化外设 → 停 SysTick → 清挂起中断 → 设置主栈指针 → 跳转`);
      if (!/0x2FFE0000|0x2FFC0000|0x2FF00000|_estack|RAM_BASE|RAM_START|0x20000000|\b\w*[Aa]pp_?[Vv]alid\w*\s*\(|\bis_?app\w*\s*\(/.test(before + body)) add('BOOT-SP-CHECK', 'warning', u.file, at, `${f.name} 跳转前没有检查 App 区第一个字（栈顶地址）是不是在 RAM 范围里。App 区是空的（0xFFFFFFFF）时直接跳过去会硬件错误`);
      if (!/crc|CRC|checksum|verify|Verify|sha|SHA|sign|Sign/.test(joined)) add('BOOT-VERIFY', 'warning', u.file, at, '工程里没有看到对 App 镜像的 CRC / 签名校验：升级写到一半断电、或者收到损坏的镜像时，Bootloader 会跳进坏的程序。跳转前先校验，失败就停在 Bootloader 等待重新升级');
    }
    // 擦写
    const prog = /\bHAL_FLASH_Program\s*\(/.exec(u.code);
    if (prog && !/HAL_FLASH_Unlock\s*\(/.test(u.code)) add('BOOT-FLASH-UNLOCK', 'error', u.file, lineOf(u.code, prog.index), '调用了 HAL_FLASH_Program 但这个文件里没有 HAL_FLASH_Unlock：Flash 默认是锁住的，写入会失败');
    if (prog && !/HAL_FLASHEx_Erase\s*\(|FLASH_PageErase|FLASH_Erase_Sector/.test(joined)) add('BOOT-FLASH-ERASE', 'warning', u.file, lineOf(u.code, prog.index), '写 Flash 前没有看到擦除（HAL_FLASHEx_Erase）：没擦过的位置只能把 1 写成 0，写进去的数据会是错的');
    if (prog && !/memcmp|\*\s*\(\s*(volatile\s+)?(__IO\s+)?uint(32|16|64)_t\s*\*\s*\)|verify|Verify|校验/.test(u.code)) add('BOOT-FLASH-VERIFY', 'note', u.file, lineOf(u.code, prog.index), '写完 Flash 后建议读回比较（或算 CRC），确认写对了再继续');
  }
  if (/__set_MSP\s*\(/.test(joined) && !/backup|Backup|BACKUP|slot|Slot|SLOT|bank|Bank|BANK|rollback|回滚|双分区/.test(joined)) add('BOOT-POWERFAIL', 'note', units[0] ? units[0].file : '', 1, '掉电安全：只有一个 App 区时，升级写到一半断电，设备就只剩 Bootloader 能用（还能再升级，前提是 Bootloader 自己不被擦）。要求更高的产品用"双分区 + 回滚"或"先下载到备份区、校验后再拷贝"');
}

/* ======================= CAN ======================= */
/** bxCAN（F1 / F4）和 FDCAN（G0B1 等）的位时序：采样点默认 87.5% */
function canTiming({ clock_hz, bitrate, sample_point = 0.875, fdcan = false } = {}) {
  if (!(clock_hz > 0 && bitrate > 0)) return { ok: false, error: '需要 CAN 时钟（APB1）和波特率' };
  const L = fdcan ? { pre: [1, 512], tq: [4, 385], bs1: [1, 256], bs2: [1, 128], sjw: 128 } : { pre: [1, 1024], tq: [8, 25], bs1: [1, 16], bs2: [1, 8], sjw: 4 };
  let best = null;
  for (let pre = L.pre[0]; pre <= L.pre[1]; pre++) {
    const tqTotal = clock_hz / pre / bitrate;
    const n = Math.round(tqTotal);
    if (n < L.tq[0] || n > Math.min(L.tq[1], fdcan ? 385 : 25)) continue;
    const bs2 = Math.max(L.bs2[0], Math.min(L.bs2[1], Math.round(n * (1 - sample_point))));
    const bs1 = n - 1 - bs2;
    if (bs1 < L.bs1[0] || bs1 > L.bs1[1]) continue;
    const actual = clock_hz / pre / n;
    const err = Math.abs(actual - bitrate) / bitrate;
    const sp = (1 + bs1) / n;
    const score = err * 1000 + Math.abs(sp - sample_point) + (n < 16 ? 0.001 : 0);
    if (!best || score < best.score - 1e-12) best = { pre, bs1, bs2, n, actual, err, sp, score };
  }
  if (!best) return { ok: false, error: `${clock_hz / 1e6} MHz 时钟下凑不出 ${bitrate} bps` };
  const sjw = Math.min(L.sjw, best.bs2);
  return {
    ok: best.err < 0.005, prescaler: best.pre, bs1: best.bs1, bs2: best.bs2, sjw, tq_per_bit: best.n,
    actual_bps: +best.actual.toFixed(2), err_pct: +(best.err * 100).toFixed(3), sample_point_pct: +(best.sp * 100).toFixed(1),
    hal: fdcan ? { NominalPrescaler: best.pre, NominalTimeSeg1: best.bs1, NominalTimeSeg2: best.bs2, NominalSyncJumpWidth: sjw } : { Prescaler: best.pre, TimeSeg1: `CAN_BS1_${best.bs1}TQ`, TimeSeg2: `CAN_BS2_${best.bs2}TQ`, SyncJumpWidth: `CAN_SJW_${sjw}TQ` },
    note: best.err >= 0.005 ? '误差超过 0.5%，和别的节点通信可能出错：换一个 APB1 频率' : '采样点按 87.5%（CANopen 推荐值）；总线两端各接一个 120 Ω 终端电阻',
  };
}

function checkCan(units, all, add, { pclk1_hz } = {}) {
  const joined = all.map((u) => u.code).join('\n');
  for (const u of units) {
    const start = /\bHAL_CAN_Start\s*\(/.exec(u.code);
    if (start && !/HAL_CAN_ConfigFilter\s*\(/.test(joined)) add('CAN-NOFILTER', 'error', u.file, lineOf(u.code, start.index), 'bxCAN 没有配置任何过滤器就启动了：默认所有报文都被过滤掉，什么也收不到。至少配一个"全接收"过滤器（掩码模式、ID 和掩码都为 0）');
    const fstart = /\bHAL_FDCAN_Start\s*\(/.exec(u.code);
    if (fstart && !/HAL_FDCAN_ConfigFilter\s*\(|HAL_FDCAN_ConfigGlobalFilter\s*\(/.test(joined)) add('CAN-NOFILTER', 'warning', u.file, lineOf(u.code, fstart.index), 'FDCAN 没有配置过滤器，也没有设置全局过滤（HAL_FDCAN_ConfigGlobalFilter）：确认默认的全局过滤会把要收的报文放进 FIFO');
    // 过滤器分给 FIFO1，却只处理 FIFO0（或反过来）
    const fifo = /FilterFIFOAssignment\s*=\s*CAN_(FILTER_FIFO|FIFO)([01])/.exec(u.code);
    if (fifo) {
      const want = fifo[2];
      const other = want === '0' ? '1' : '0';
      const uses = new RegExp(`CAN_IT_RX_FIFO${other}_MSG_PENDING|HAL_CAN_RxFifo${other}MsgPendingCallback|CAN_RX_FIFO${other}`).test(joined);
      const usesWant = new RegExp(`CAN_IT_RX_FIFO${want}_MSG_PENDING|HAL_CAN_RxFifo${want}MsgPendingCallback|CAN_RX_FIFO${want}`).test(joined);
      if (uses && !usesWant) add('CAN-FIFO', 'error', u.file, lineOf(u.code, fifo.index), `过滤器把报文放进 FIFO${want}，但接收代码只处理 FIFO${other}（中断 / 回调 / HAL_CAN_GetRxMessage 的参数）：收到的报文永远读不到`);
    }
    // 回环模式留在正式代码里
    const lb = /\.Mode\s*=\s*CAN_MODE_(LOOPBACK|SILENT_LOOPBACK)/.exec(u.code);
    if (lb) add('CAN-LOOPBACK', 'warning', u.file, lineOf(u.code, lb.index), `CAN 是${lb[1] === 'LOOPBACK' ? '回环' : '静默回环'}模式：只适合自测，接上总线后不会真正发出去。自测通过后改成 CAN_MODE_NORMAL`);
    // 位时序和时钟算出来的波特率
    const pre = /\.Init\.Prescaler\s*=\s*(\d+)/.exec(u.code), s1 = /\.Init\.TimeSeg1\s*=\s*CAN_BS1_(\d+)TQ/.exec(u.code), s2 = /\.Init\.TimeSeg2\s*=\s*CAN_BS2_(\d+)TQ/.exec(u.code);
    if (pre && s1 && s2 && pclk1_hz) {
      const n = 1 + +s1[1] + +s2[1];
      const bps = pclk1_hz / +pre[1] / n;
      const std = [10e3, 20e3, 50e3, 100e3, 125e3, 250e3, 500e3, 800e3, 1e6];
      const near = std.reduce((a, b) => (Math.abs(b - bps) < Math.abs(a - bps) ? b : a));
      const err = Math.abs(bps - near) / near;
      const sp = (1 + +s1[1]) / n;
      if (err > 0.005) add('CAN-BITRATE', 'error', u.file, lineOf(u.code, pre.index), `按 APB1 = ${pclk1_hz / 1e6} MHz 算，Prescaler ${pre[1]}、BS1 ${s1[1]}、BS2 ${s2[1]} 得到 ${Math.round(bps)} bps，离最近的标准速率 ${near / 1000} kbps 差 ${(err * 100).toFixed(2)}%。用 can_timing 重新算`);
      else if (sp < 0.7 || sp > 0.9) add('CAN-SAMPLE', 'warning', u.file, lineOf(u.code, pre.index), `采样点 ${(sp * 100).toFixed(1)}%，建议 75%~87.5%（CANopen 推荐 87.5%），长线或高速时容易出错`);
    }
  }
  if (units.some((u) => /HAL_(FD)?CAN_Init\s*\(/.test(u.code))) add('CAN-HW', 'note', units.find((u) => /HAL_(FD)?CAN_Init\s*\(/.test(u.code)).file, 1, '上板前：先用回环模式自测；总线两端各接 120 Ω 终端电阻；收发器的供电要对（TJA1050 要 5 V，3.3 V 系统用 SN65HVD230 / TJA1051T/3）；可以用逻辑分析仪抓 CAN 波形，按位时序对照');
}

/* ======================= USB ======================= */
function checkUsb(units, all, add, { mcu = '' } = {}) {
  const joined = all.map((u) => u.code).join('\n');
  for (const u of units) {
    // CDC 发送不检查忙
    for (const m of u.code.matchAll(/(^|[^=!<>\w])\s*CDC_Transmit_(FS|HS)\s*\(/gm)) {
      const line = u.code.slice(u.code.lastIndexOf('\n', m.index) + 1, u.code.indexOf('\n', m.index));
      if (!/=|if\s*\(|while\s*\(|return/.test(line)) add('USB-CDC-BUSY', 'warning', u.file, lineOf(u.code, m.index), `CDC_Transmit_${m[2]} 的返回值没有检查：上一包还没发完时返回 USBD_BUSY，这一包就丢了；电脑没打开串口时会一直忙。检查返回值，忙时稍后重发或放进缓冲区`);
    }
    // 设备描述符
    const dd = /__ALIGN_BEGIN\s+uint8_t\s+USBD_\w*DeviceDesc\s*\[[^\]]*\]\s*__ALIGN_END\s*=\s*\{([\s\S]*?)\};/.exec(u.code) || /uint8_t\s+\w*DeviceDesc\w*\s*\[[^\]]*\]\s*=\s*\{([\s\S]*?)\};/.exec(u.code);
    if (dd) {
      const first = /^\s*(0x12|18|USB_LEN_DEV_DESC)\b/.test(dd[1]);
      if (!first) add('USB-DESC-LEN', 'error', u.file, lineOf(u.code, dd.index), '设备描述符的第一个字节（bLength）应该是 0x12（18）：长度不对，电脑枚举会失败');
    }
    const vid = /#\s*define\s+USBD_VID\s+(0x[0-9A-Fa-f]+|\d+)/.exec(u.code);
    if (vid && Number(vid[1]) === 0x0483) add('USB-VID', 'note', u.file, lineOf(u.code, vid.index), 'VID 0x0483 是 ST 的厂商号，只能用于开发和测试；正式产品要用自己申请的 VID / PID');
  }
  if (/\bMX_USB_DEVICE_Init|USBD_Init\s*\(/.test(joined) && /^STM32F103C[8B]/i.test(String(mcu).replace(/\s/g, ''))) add('USB-PULLUP', 'note', units[0] ? units[0].file : '', 1, '"蓝色小板"（STM32F103C8T6）上 D+（PA12）的上拉电阻常常是 10 kΩ（R10），标准要求 1.5 kΩ，部分电脑识别不了。识别不了时把 R10 换成 1.5 kΩ，或在 PA12 和 3.3 V 之间并一个 1.8 kΩ');
  if (/\bMX_USB_DEVICE_Init|USBD_Init\s*\(/.test(joined) && /HAL_CAN_Init\s*\(/.test(joined) && /^STM32F10[23]/i.test(String(mcu).replace(/\s/g, ''))) add('USB-CAN', 'error', units[0] ? units[0].file : '', 1, 'STM32F103 的 USB 和 CAN 共用 512 字节 SRAM，不能同时使用（只能分时）');
}

/* ======================= 入口 ======================= */
/** 工程里用到了哪些主题 */
function detectTopics(code) {
  return {
    rtos: /#\s*include\s*[<"](FreeRTOS\.h|cmsis_os2?\.h)[>"]|\bxTaskCreate\s*\(|\bosThreadNew\s*\(/.test(code),
    lowpower: /HAL_PWR_Enter(STOP|STANDBY|SLEEP)Mode|HAL_PWREx_EnterSTOP\dMode|__WFI\s*\(\s*\)|__WFE\s*\(\s*\)/.test(code),
    boot: /__set_MSP\s*\(|SCB\s*->\s*VTOR\s*=|HAL_FLASH_Program\s*\(/.test(code),
    can: /HAL_(FD)?CAN_(Init|Start)\s*\(/.test(code),
    usb: /\bUSBD_Init\s*\(|MX_USB_DEVICE_Init|CDC_Transmit_(FS|HS)/.test(code),
  };
}

/**
 * 查一个工程。
 * opts.only：只报这些文件里的问题（交付前自检传本轮改过的文件）；工程级的配置问题（FreeRTOSConfig.h、链接脚本）总是报，
 *            但只在本轮改动涉及这个主题时才查这个主题。
 * opts.pclk1_hz：CAN 位时序核对用；opts.mcu：USB / CAN 的芯片相关提示；opts.su：gcc -fstack-usage 的 .su 内容（可选）。
 */
function check(root, opts = {}) {
  const files = opts.files || loadProject(root);
  const all = files.map((u) => ({ ...u, code: /\.ld$/i.test(u.file) ? u.src : stripCode(u.src) }));
  const only = opts.only ? new Set(opts.only) : null;
  const units = only ? all.filter((u) => only.has(u.file)) : all.filter((u) => /\.(c|h)$/i.test(u.file));
  const issues = [];
  const add = (rule, level, file, line, msg) => { if (!issues.some((i) => i.rule === rule && i.file === file && i.line === line)) issues.push({ rule, level, file, line, msg }); };
  // 用原文判断（去掉注释后的代码会把字符串清空，#include "FreeRTOS.h" 就看不到了）
  const noComment = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const scope = detectTopics(units.map((u) => noComment(u.src)).join('\n'));
  const proj = detectTopics(all.map((u) => noComment(u.src)).join('\n'));
  const topics = Object.keys(scope).filter((k) => scope[k]);
  const out = { topics, project_topics: Object.keys(proj).filter((k) => proj[k]) };
  if (scope.rtos) {
    const r = checkRtos(units, all, add);
    out.rtos = r;
    if (opts.su) out.rtos.stack = stackUsage(opts.su, all, r.tasks);
    for (const s of (out.rtos.stack || [])) if (!s.ok) add('RTOS-STACK', s.recursive ? 'warning' : 'error', '', 0, s.recursive ? `任务 ${s.task} 的调用链里有递归（${s.path.join(' → ')}），栈用量没法静态算出来，请用运行时的高水位检查` : `任务 ${s.task} 最深的调用链（${s.path.join(' → ')}）要 ${s.deepest_bytes} 字节栈，创建时只给了 ${s.stack_bytes} 字节（要留 25% 余量，至少 ${Math.ceil(s.deepest_bytes * 1.25 / 4)} 字）`);
  }
  if (scope.lowpower) checkLowPower(units, all, add);
  if (scope.boot) checkBoot(units, all, add);
  if (scope.can) checkCan(units, all, add, { pclk1_hz: opts.pclk1_hz });
  if (scope.usb) checkUsb(units, all, add, { mcu: opts.mcu });
  out.issues = issues;
  out.errors = issues.filter((i) => i.level === 'error').length;
  out.warnings = issues.filter((i) => i.level === 'warning').length;
  return out;
}

/** 内置 GCC 编译时生成的 .su 文件（-fstack-usage），给 FreeRTOS 任务栈用量检查用 */
function readStackUsage(root) {
  const dir = path.join(root, 'build', 'zcraft-gcc');
  let out = '';
  const walk = (d, depth) => {
    if (depth > 6 || out.length > 2e6) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f, depth + 1); else if (e.name.endsWith('.su')) { try { out += fs.readFileSync(f, 'utf8') + '\n'; } catch { /* ignore */ } } }
  };
  walk(dir, 0);
  return out;
}

/** 1.29.0：运行时栈高水位监视（生成器）：定时把每个任务剩余的栈打印出来，用过 80% 报警 */
function rtosMonitorCode({ print = 'printf', period_ms = 5000 } = {}) {
  return `/* 由 ZCraft 生成：FreeRTOS 任务栈高水位监视。需要 configUSE_TRACE_FACILITY = 1、INCLUDE_uxTaskGetStackHighWaterMark = 1。
 * 用法：xTaskCreate(ZC_RtosMonitorTask, "zcmon", 256, NULL, 1, NULL); 每 ${period_ms} ms 打印一次，剩余不到 20% 的任务前面标 "!!"。 */
#include <stdio.h>
#include "FreeRTOS.h"
#include "task.h"

#define ZC_MON_MAX_TASKS 16u

void ZC_RtosMonitorTask(void *arg)
{
  static TaskStatus_t st[ZC_MON_MAX_TASKS];
  (void)arg;
  for (;;) {
    UBaseType_t n = uxTaskGetSystemState(st, ZC_MON_MAX_TASKS, NULL);
    for (UBaseType_t i = 0; i < n; i++) {
      unsigned left = (unsigned)st[i].usStackHighWaterMark;   /* 剩余的最小值（字） */
      ${print}("%s%-12s stack left %u words\\r\\n", left < 32u ? "!! " : "   ", st[i].pcTaskName, left);
    }
    ${print}("   heap free %u (min %u)\\r\\n", (unsigned)xPortGetFreeHeapSize(), (unsigned)xPortGetMinimumEverFreeHeapSize());
    vTaskDelay(pdMS_TO_TICKS(${period_ms}));
  }
}
`;
}

module.exports = { check, readStackUsage, detectTopics, loadProject, canTiming, powerEstimate, stackUsage, rtosMonitorCode, macroValue };
