'use strict';
/**
 * 1.20.0：SDK 语义检查（交付前自检的一部分，程序判断，不靠 AI 自觉）。
 *
 * 用随客户端发布的 SDK 索引（scripts/build-sdkindex.py 从官方源码生成：Zephyr 3.7 / 4.1 / 4.5、ESP-IDF 5.3 / 5.5、
 * FreeRTOS 11.1、STM32 HAL F0 / F1 / F4 / G0）检查本轮代码：
 *   SDK-SYMBOL   用到的 SDK 函数 / 宏 / 类型在所有已索引版本里都不存在（编造或拼错）
 *   SDK-HEADER   符号存在，但声明它的头文件没有被直接或间接包含（编译会报未定义）
 *   SDK-MEMBER   结构体没有这个成员（字段名写错或版本不对）
 *   SDK-ARGS     函数参数个数和 SDK 声明不一致
 *   SDK-KCONFIG  CONFIG_ 配置项在 Kconfig 里不存在
 *
 * 只检查带明确 SDK 前缀的标识符；本轮代码和项目里自己定义的同名符号一律放过；
 * 包含了索引之外的头文件（第三方库）时，不做"头文件没包含"的判断。宁可漏报，不误导 AI 去改正确的代码。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const DIR = path.join(__dirname, '..', 'sdkindex');
const cache = new Map();

const FAMILY_OF = { zephyr: ['zephyr'], esp_idf: ['espidf'], freertos: ['freertos'], stm32_hal: ['stm32hal'] };
const NAMES = { zephyr: 'Zephyr', espidf: 'ESP-IDF', freertos: 'FreeRTOS', stm32hal: 'STM32 HAL' };

const PREFIX = {
  zephyr: /^(k_|K_|z_|sys_|SYS_|gpio_|GPIO_|DT_|DEVICE_|device_|i2c_|I2C_|spi_|SPI_|uart_|UART_|adc_|ADC_|pwm_|PWM_|dma_|DMA_|sensor_|SENSOR_|LOG_|atomic_|ATOMIC_|irq_|IRQ_|net_|NET_|bt_|BT_|flash_|FLASH_|counter_|COUNTER_|wdt_|WDT_|can_|CAN_|led_|LED_|ring_buf|RING_BUF|mbox_|SHELL_|shell_|pm_|PM_|rtc_|RTC_|ZBUS_|zbus_|settings_|nvs_|fs_|FS_|smf_|SMF_|crc\d|ipm_|mipi_|display_|regulator_|retained_|hwinfo_|entropy_|STRUCT_SECTION|ITERABLE_SECTION)/,
  espidf: /^(esp_|ESP_|gpio_|GPIO_|spi_|SPI_|i2c_|I2C_|uart_|UART_|ledc_|LEDC_|adc_|ADC_|rmt_|RMT_|mcpwm_|MCPWM_|gptimer_|GPTIMER_|i2s_|I2S_|twai_|TWAI_|pcnt_|PCNT_|nvs_|NVS_|wifi_|WIFI_|heap_caps_|MALLOC_CAP|xTask|vTask|uxTask|xQueue|vQueue|xSemaphore|vSemaphore|xTimer|xEventGroup|pdMS_TO_TICKS|httpd_|esp_mqtt|tcpip_|sdmmc_|SDMMC_|touch_pad|dac_|DAC_|temperature_sensor|usb_serial|ulp_)/,
  freertos: /^(xTask|vTask|uxTask|eTask|ulTask|pcTask|xQueue|vQueue|uxQueue|xSemaphore|vSemaphore|uxSemaphore|xTimer|vTimer|pvTimer|xEventGroup|vEventGroup|xStreamBuffer|xMessageBuffer|pdMS_TO_TICKS|taskENTER|taskEXIT|taskYIELD|taskDISABLE|taskENABLE|TaskHandle_t|QueueHandle_t|SemaphoreHandle_t|TimerHandle_t|EventGroupHandle_t|TickType_t|BaseType_t|UBaseType_t|StackType_t)/,
  stm32hal: /^(HAL_|__HAL_|LL_|GPIO_(PIN|MODE|SPEED|PULL|NOPULL|InitTypeDef)|RCC_|TIM_|UART_|USART_|I2C_|SPI_|ADC_|DMA_|NVIC_|EXTI_|PWR_|IWDG_|WWDG_)/,
};
// 这些前缀的配置项多来自板级 / 应用自己的 Kconfig，不判断
// 以及：日志级别等由 Kconfig 模板生成的名字、west 外部模块（LVGL、MCUboot、厂商 HAL 等）的配置项
const KCONFIG_SKIP = /^(BOARD|SOC|APP|PROJECT|USER|EXAMPLE|MY|LV|LVGL|MCUBOOT|OPENTHREAD|TFM|NRF|NRFX|HAL|CHRE|TINYCRYPT|CANOPENNODE|LORAMAC|SEGGER|PERCEPIO|ZCBOR|NANOPB|ACPI)_|_LOG_LEVEL(_[A-Z]+)?$/;
// 由构建过程生成、不在头文件里的名字
const GENERATED = /^(K_OBJ_|K_SYSCALL_|DT_N_|DT_FOREACH_OKAY_|Z_KOBJ)/;
// 寄存器映射结构体随具体芯片变化，成员检查容易误报
const REGMAP = /(_regs|_Type|Regs|_TypeDef|_dev_t)$/;
const STD = new Set(['size_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t', 'bool', 'NULL']);

function load(family) {
  if (cache.has(family)) return cache.get(family);
  let idx = null;
  try {
    const fp = path.join(DIR, family + '.json.gz');
    idx = JSON.parse(zlib.gunzipSync(fs.readFileSync(fp)).toString('utf8'));
    idx.hidx = new Map(idx.hdr.map((h, i) => [h, i]));
    // 同一个头文件常通过不同的包含路径引用（"portmacro.h" 和 "freertos/portmacro.h"）：按文件名再建一份
    idx.byBase = new Map();
    idx.hdr.forEach((h, i) => { const b = h.split('/').pop(); if (!idx.byBase.has(b)) idx.byBase.set(b, []); idx.byBase.get(b).push(i); });
    idx.bagSet = new Set(idx.bag || []);
    idx.mbagSet = new Set(idx.mbag || []);
  } catch { idx = null; }
  cache.set(family, idx);
  return idx;
}

function familiesFor(platforms) {
  const out = new Set();
  for (const p of platforms || []) for (const f of FAMILY_OF[p] || []) out.add(f);
  if (out.has('espidf')) out.add('freertos');   // ESP-IDF 自带 FreeRTOS
  return [...out];
}

function lineOf(src, idx) { return src.slice(0, idx).split('\n').length; }

function includesOf(src) {
  const out = [];
  const re = /^\s*#\s*include\s*[<"]([^>"]+)[>"]/gm;
  let m;
  while ((m = re.exec(src))) out.push(m[1]);
  return out;
}

/** 代码里自己定义 / 声明过的名字（宁多勿少：多了只会少报） */
function localNames(code) {
  const s = new Set();
  const add = (re, g = 1) => { let m; while ((m = re.exec(code))) s.add(m[g]); };
  add(/#\s*define\s+([A-Za-z_]\w*)/g);
  add(/\b(?:struct|union|enum)\s+([A-Za-z_]\w*)\s*\{/g);
  add(/\btypedef\b[^;]*?\b([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*;/g);
  add(/\}\s*([A-Za-z_]\w*)\s*(?:,\s*\*?\s*[A-Za-z_]\w*\s*)*;/g);   // typedef struct {...} name;
  add(/\b[A-Z_]\w*(?:DECLARE|DEFINE|REGISTER)\w*\s*\(\s*([A-Za-z_]\w*)/g);   // K_SEM_DEFINE(name, ...)、ESP_EVENT_DECLARE_BASE(name) 这类宏定义出来的名字
  add(/(?:^|[;{}]\s*)(?:static\s+|extern\s+|inline\s+|const\s+|volatile\s+)*[A-Za-z_][\w\s\*]*?\b([A-Za-z_]\w*)\s*\([^;{)]*\)\s*[{;]/gm);
  add(/\b[A-Za-z_]\w*\s+\**\s*([A-Za-z_]\w*)\s*(?:=|;|\[|,|\))/g);
  // 枚举常量
  const er = /\benum\b[^{;]*\{([^}]*)\}/g;
  let m;
  while ((m = er.exec(code))) for (const part of m[1].split(',')) { const n = part.trim().match(/^([A-Za-z_]\w*)/); if (n) s.add(n[1]); }
  return s;
}

/** 项目里其他文件定义的名字（只读 .h / .c，跳过构建和依赖目录，数量有限） */
function projectNames(projectPath) {
  const s = new Set();
  const incs = new Map();   // 相对路径 / 文件名 → 它包含的头文件
  if (!projectPath || !fs.existsSync(projectPath)) return { names: s, incs, has: false };
  let n = 0;
  const walk = (d, depth) => {
    if (depth > 6 || n > 600) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || /^(build|node_modules|Objects|Listings|out|dist)$/i.test(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/\.(h|c|hpp|cpp)$/i.test(e.name) && n++ < 600) {
        try {
          const src = fs.readFileSync(p, 'utf8');
          if (src.length > 400000) continue;
          for (const x of localNames(require('./deliverycheck').stripCode(src))) s.add(x);
          if (/\.h(pp)?$/i.test(e.name)) incs.set(e.name, includesOf(src));
        } catch { /* 忽略 */ }
      }
    }
  };
  walk(projectPath, 0);
  return { names: s, incs, has: true };
}

/** 从文件的 #include 出发，沿索引里的包含关系展开，得到能看到的头文件集合；遇到索引外的头文件记为 unknown */
function reachable(includes, idxs, local) {
  // 只有用户代码 / 项目头文件直接包含的未知头文件才算"可能来自第三方库"；SDK 头文件内部包含的系统头文件、
  // 生成文件（sdkconfig.h 等）不影响判断
  const seen = new Set();
  const seenBase = new Set();
  let unknown = false;
  let halAll = false;
  const q = includes.map((h) => [h, false]);
  while (q.length) {
    const [h, fromSdk] = q.shift();
    if (seen.has(h)) continue;
    seen.add(h);
    let found = false;
    for (const idx of idxs) {
      const direct = idx.hidx.get(h);
      const list = direct !== undefined ? [direct] : (idx.byBase.get(h.split('/').pop()) || []);
      for (const i of list) {
        found = true;
        seenBase.add(idx.hdr[i].split('/').pop());
        for (const x of idx.inc[i] || []) if (!seen.has(x)) q.push([x, true]);
      }
    }
    const base = h.split('/').pop();
    if (local.has(base)) { found = true; for (const x of local.get(base)) if (!seen.has(x)) q.push([x, false]); }
    // STM32 HAL：stm32xxxx_hal.h 包含工程自己的 stm32xxxx_hal_conf.h，后者按 CubeMX 模板包含各外设头文件
    if (!found && /_hal_conf(_template)?\.h$/.test(h)) { halAll = true; continue; }
    if (!found && !fromSdk && !SYS_HDR.test(h)) unknown = true;
  }
  for (const h of seen) seenBase.add(h.split('/').pop());
  return { seen, seenBase, unknown, halAll };
}

const SYS_HDR = /^(std\w*|string|strings|stdio|stdlib|math|limits|errno|ctype|assert|time|float|inttypes|stdarg|stddef|signal|setjmp|locale|wchar|iso646|complex|fenv|tgmath|threads|stdatomic|stdalign|stdnoreturn|unistd|fcntl|pthread|sys\/\w+|sdkconfig|autoconf|app_version|devicetree_generated)\.h$|^(zephyr\/)?(syscalls|generated)\//;

function lookup(idxs, name) {
  for (const idx of idxs) { const e = idx.sym[name]; if (e) return { idx, e }; }
  return null;
}

function structKey(idx, typeName) {
  if (!typeName) return null;
  if (idx.mem[typeName]) return typeName;
  const t = idx.tdef[typeName];
  return t && idx.mem[t] ? t : null;
}

function closest(cands, want) {
  const score = (a) => { let s = 0; for (const w of want.split('_')) if (w && a.includes(w)) s += w.length; return s; };
  return cands.map((c) => [c, score(c)]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0]);
}

/** 统计调用的实参个数（括号配平；空括号为 0） */
function callArgc(code, openIdx) {
  let depth = 0, n = 0, any = false;
  for (let i = openIdx; i < code.length && i < openIdx + 4000; i++) {
    const ch = code[i];
    if (ch === '(' || ch === '[' || ch === '{') { depth++; if (depth > 1) any = true; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth--; if (depth === 0) return any ? n + 1 : 0; continue; }
    if (depth === 1) { if (ch === ',') n++; else if (!/\s/.test(ch)) any = true; }
  }
  return null;
}

/**
 * check({ units: [{file, src, code}], platforms, projectPath, confText }) → { issues, families, symbols_checked }
 * confText：prj.conf / sdkconfig.defaults 等配置文件内容（用于 Kconfig 检查）
 */
function check({ units = [], platforms = [], projectPath = null, confText = '' } = {}) {
  const fams = familiesFor(platforms);
  const idxs = fams.map(load).filter(Boolean);
  const res = { issues: [], families: idxs.map((i) => i.family), symbols_checked: 0 };
  if (!idxs.length || !units.length) return res;
  const add = (rule, level, file, line, msg) => res.issues.push({ rule, level, file, line, msg });
  const proj = projectNames(projectPath);
  const allLocal = new Set(proj.names);
  for (const u of units) for (const x of localNames(u.code)) allLocal.add(x);
  const prefixes = idxs.map((i) => PREFIX[i.family]).filter(Boolean);
  const isSdkName = (n) => prefixes.some((re) => re.test(n));
  const famName = idxs.map((i) => NAMES[i.family]).join(' / ');

  for (const u of units) {
    const incs = includesOf(u.src);
    // 只有真的包含了 SDK 头文件（而不仅是文字里提到平台）才按"错误"报告
    const strong = incs.some((h) => idxs.some((idx) => idx.hidx.has(h)));
    const level = strong ? 'error' : 'warning';
    const vis = reachable(incs, idxs, proj.incs);
    const reported = new Set();
    // 在 #if / #ifdef 块里的代码可能只针对某个芯片或配置编译：这里的问题降为提醒
    const condLines = conditionalLines(u.src);
    const lvl = (line) => (condLines.has(line) ? 'warning' : level);
    // 1. 符号存在性、头文件可见性、参数个数
    // 预处理行（#define 的宏体只在被使用时才展开，#if 条件里的名字可能本来就不存在）不检查
    const ppCode = u.code.replace(/^[ \t]*#.*(?:\\\r?\n.*)*$/gm, (l) => l.replace(/[^\n]/g, ' '));
    const re = /(?<![.\w>])([A-Za-z_]\w*)\b(\s*\()?/g;
    let m;
    while ((m = re.exec(ppCode))) {
      const name = m[1];
      if (reported.has(name) || STD.has(name) || GENERATED.test(name) || !isSdkName(name)) continue;
      const isCall = !!m[2];
      if (!isCall && !/^[A-Z0-9_]+$/.test(name) && !/_t$/.test(name)) continue;   // 只查调用、全大写宏和 _t 类型
      if (allLocal.has(name)) continue;
      // 紧跟在 #define / 声明里的定义位置不查
      const before = u.code.slice(Math.max(0, m.index - 12), m.index);
      if (/#\s*define\s+$|#\s*if(n)?def\s+$|defined\s*\(\s*$/.test(before)) continue;
      res.symbols_checked++;
      const hit = lookup(idxs, name);
      if (!hit) {
        // 头文件里以别的形式出现过（条件编译的另一个分支等）、或包含了索引之外的头文件（第三方组件）：不判断
        if (idxs.some((i) => i.bagSet.has(name)) || vis.unknown) continue;
        reported.add(name);
        add('SDK-SYMBOL', lvl(lineOf(u.code, m.index)), u.file, lineOf(u.code, m.index), `${name} 在 ${famName} 的已索引版本里都不存在，可能是编造或拼错的名字。请对照 SDK 头文件改用真实存在的接口。`);
        continue;
      }
      const [, , hdrs, argc] = hit.e;
      // 没有任何 #include 的代码片段（只是函数片段）不判断头文件是否包含
      if (incs.length && !vis.unknown && hdrs && hdrs.length) {
        const names = hdrs.map((i) => hit.idx.hdr[i]);
        if (!names.some((h) => vis.seen.has(h) || vis.seenBase.has(h.split('/').pop()) || (vis.halAll && /_(hal|ll)(_\w+)?\.h$/.test(h)))) {
          reported.add(name);
          add('SDK-HEADER', lvl(lineOf(u.code, m.index)), u.file, lineOf(u.code, m.index), `${name} 声明在 <${names[0]}>${names.length > 1 ? ' 等头文件' : ''} 中，但这个文件没有直接或间接包含它，编译会报未声明。请补上对应的 #include。`);
          continue;
        }
      }
      if (isCall && hit.e[0] === 'f' && typeof argc === 'number' && argc >= 0) {
        const n = callArgc(u.code, m.index + m[0].length - 1);
        if (n !== null && n !== argc) {
          reported.add(name);
          add('SDK-ARGS', lvl(lineOf(u.code, m.index)), u.file, lineOf(u.code, m.index), `${name}() 在 SDK 里需要 ${argc} 个参数，这里传了 ${n} 个。`);
        }
      }
    }

    // 2. 结构体成员：指定初始化 .field = 和 变量.field / 变量->field（预处理行不参与）
    const codeNP = u.code.replace(/^[ \t]*#.*$/gm, (l) => ' '.repeat(l.length));
    const vars = new Map();
    const dre = /\b(?:(?:const|static|volatile)\s+)*(?:struct\s+([A-Za-z_]\w*)|([A-Za-z_]\w*_t|[A-Z]\w*TypeDef))\s+(?:\*\s*(?:const\s+)?)*([A-Za-z_]\w*)\s*(\[[^\]]*\])?\s*(=\s*\{)?/g;
    while ((m = dre.exec(codeNP))) {
      if (/^(const|volatile|static)$/.test(m[3])) continue;
      const type = m[1] || m[2];
      vars.set(m[3], type);
      if (!m[5]) continue;
      // 指定初始化：只看第一层的 .field
      const start = m.index + m[0].length;
      let depth = 1, i = start;
      for (; i < codeNP.length && depth > 0; i++) { if (codeNP[i] === '{') depth++; else if (codeNP[i] === '}') depth--; }
      const body = codeNP.slice(start, i - 1);
      let d = 0;
      // 只看每一项开头的第一个指定符（.a.b = 1 只查 a）
      const fre = /[{}]|(^|[{,])\s*\.([A-Za-z_]\w*)/g;
      let f;
      while ((f = fre.exec(body))) {
        if (f[0] === '{') { d++; continue; }
        if (f[0] === '}') { d--; continue; }
        const lead = f[1] === '{' ? 1 : 0;
        if (d + lead !== (m[4] ? 1 : 0)) continue;
        checkMember(type, f[2], lineOf(u.code, start + f.index));
      }
    }
    const are = /\b([A-Za-z_]\w*)\s*(?:\.|->)\s*([A-Za-z_]\w*)/g;
    while ((m = are.exec(codeNP))) {
      const t = vars.get(m[1]);
      if (t) checkMember(t, m[2], lineOf(u.code, m.index));
    }
    function checkMember(type, field, line) {
      if (allLocal.has(type) && !lookup(idxs, type)) return;   // 自己定义的结构体
      if (REGMAP.test(type)) return;
      for (const idx of idxs) {
        const k = structKey(idx, type);
        if (!k) continue;
        const mem = idx.mem[k];
        if (mem[field] !== undefined || idx.mbagSet.has(field)) return;
        const key = type + '.' + field;
        if (reported.has(key)) return;
        reported.add(key);
        const sug = closest(Object.keys(mem), field);
        add('SDK-MEMBER', lvl(line), u.file, line, `${type} 没有成员 ${field}（${NAMES[idx.family]} 已索引版本里都没有）${sug.length ? '，相近的成员：' + sug.join('、') : ''}。`);
        return;
      }
    }
  }

  // 3. Kconfig 配置项（Zephyr / ESP-IDF）
  const kidx = idxs.filter((i) => i.kcfg && Object.keys(i.kcfg).length);
  const managed = projectPath && ['idf_component.yml', 'main/idf_component.yml', 'managed_components', 'west.yml'].some((f) => fs.existsSync(path.join(projectPath, f)));
  if (kidx.length && !managed) {
    const projK = projectKconfig(projectPath);
    const seen = new Set();
    const scan = (text, file, isConf) => {
      const kre = isConf ? /^\s*#?\s*CONFIG_([A-Za-z0-9_]+)\s*=/gm : /\bCONFIG_([A-Za-z0-9_]+)\b/g;
      let k;
      while ((k = kre.exec(text))) {
        const sym = k[1];
        if (seen.has(sym) || KCONFIG_SKIP.test(sym) || projK.has(sym)) continue;
        seen.add(sym);
        if (kidx.some((i) => i.kcfg[sym] !== undefined)) continue;
        add('SDK-KCONFIG', 'error', file, lineOf(text, k.index), `配置项 CONFIG_${sym} 在 ${kidx.map((i) => NAMES[i.family]).join(' / ')} 的 Kconfig 里不存在（已索引版本），请改用真实的配置项或删掉。`);
      }
    };
    for (const u of units) scan(u.code, u.file, false);
    if (confText) scan(confText, '配置文件', true);
  }
  return res;
}

/** 位于 #if / #ifdef / #ifndef 块内的行号（头文件保护宏 #ifndef X_H 除外） */
function conditionalLines(src) {
  const out = new Set();
  const lines = src.split('\n');
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*#\s*if/.test(l)) {
      const guard = /^\s*#\s*ifndef\s+(\w+)/.exec(l);
      if (guard && lines[i + 1] && new RegExp('^\\s*#\\s*define\\s+' + guard[1] + '\\b').test(lines[i + 1])) { lines[i] = '#if 1 /*guard*/'; depth += 0; continue; }
      depth++;
    } else if (/^\s*#\s*endif/.test(l)) depth = Math.max(0, depth - 1);
    else if (depth > 0) out.add(i + 1);
  }
  return out;
}

function projectKconfig(projectPath) {
  const s = new Set();
  if (!projectPath) return s;
  for (const f of ['Kconfig', 'Kconfig.projbuild', 'main/Kconfig.projbuild', 'src/Kconfig']) {
    try { const t = fs.readFileSync(path.join(projectPath, f), 'utf8'); let m; const re = /^\s*(?:menu)?config\s+([A-Za-z0-9_]+)/gm; while ((m = re.exec(t))) s.add(m[1]); } catch { /* 没有 */ }
  }
  return s;
}

/** 读取项目里的 Kconfig 片段（prj.conf / sdkconfig.defaults / *.conf） */
function confFiles(projectPath, files = []) {
  const out = [];
  const cands = new Set(files.filter((f) => /(prj\.conf|\.conf|sdkconfig\.defaults(\.\w+)?)$/.test(f)));
  if (projectPath) for (const f of ['prj.conf', 'sdkconfig.defaults']) cands.add(path.join(projectPath, f));
  for (const f of cands) { try { out.push(fs.readFileSync(f, 'utf8')); } catch { /* 没有 */ } }
  return out.join('\n');
}

module.exports = { check, load, familiesFor, confFiles, _internal: { localNames, reachable, callArgc, includesOf } };
