'use strict';
/**
 * 交付前自检（1.18.0，P0-2）：AI 准备结束本轮、把代码交给用户之前，程序自动检查本轮写的代码。
 *
 * 检查对象：本轮新建 / 修改的源文件；没有改文件时，检查回复里的 C/C++ 代码块（"只要代码片段"的情况）。
 * 检查方法（都先去掉注释和字符串，避免把"注释里提到某个函数"当成真的调用）：
 *   isr_forbid     识别中断上下文函数（*_IRQHandler、HAL 回调、IRAM_ATTR、gpio_isr_handler_add / IRQ_CONNECT /
 *                  gpio_init_callback / k_timer_init 注册的函数），在里面禁止调用规则卡列出的阻塞 / 非 ISR 版本 API
 *   order          同一文件里 A 必须先于 B 调用（例如 nvs_flash_init 先于 esp_wifi_init）
 *   require_after  用了 A 就应当有 B（例如 DEVICE_DT_GET 之后检查 device_is_ready）——只给警告
 *   deprecated     用了已弃用的 API ——只给警告（与目标 SDK 版本有关）
 *   symbols        工程里有 STM32 HAL/LL 头文件时，检查调用的 HAL_ / LL_ 函数是否真的存在（防编造 API）
 *   lint           复用 lint.js 的单片机规则（中断里延时 / 死循环、忘开时钟等），只取本轮改过的文件
 * 只有 level=error 的问题会让程序要求 AI 修复（最多 2 轮）；warning 写进结论供用户判断。
 * 验证级别 verification_level：none（没有代码）/ static（静态检查）/ static+symbols（还核对了 SDK 头文件里的符号）。
 * 这里不编译、不运行；编译 / 烧录 / 实机验证由对应工具完成，结论里必须分开写。
 */
const fs = require('fs');
const path = require('path');

/** 去掉注释和字符串字面量（保留换行和长度，行号不变） */
function stripCode(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '*') {
      const e = src.indexOf('*/', i + 2);
      const end = e < 0 ? n : e + 2;
      out += src.slice(i, end).replace(/[^\n]/g, ' ');
      i = end;
    } else if (c === '/' && d === '/') {
      let e = src.indexOf('\n', i);
      if (e < 0) e = n;
      out += ' '.repeat(e - i);
      i = e;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      const end = Math.min(n, j + 1);
      out += c + ' '.repeat(Math.max(0, end - i - 2)) + (end - i >= 2 ? c : '');
      i = end;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function lineOf(src, idx) { return src.slice(0, idx).split('\n').length; }

/** 函数体列表 {name, start, bodyStart, bodyEnd, header} */
function functions(src) {
  const res = [];
  const re = /([A-Za-z_]\w*)\s*\(([^;{}()]*(?:\([^)]*\)[^;{}()]*)*)\)\s*(?:IRAM_ATTR\s*)?\{/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1];
    if (/^(if|for|while|switch|return|sizeof|else|do)$/.test(name)) continue;
    let depth = 1;
    let i = re.lastIndex;
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
    }
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    const header = src.slice(Math.max(0, lineStart - 200), re.lastIndex);
    res.push({ name, start: m.index, bodyStart: re.lastIndex, bodyEnd: i, header, params: m[2] });
    re.lastIndex = i;
  }
  return res;
}

/** 找出中断上下文函数名（按平台常见写法） */
function isrNames(code, fns) {
  const names = new Set();
  for (const f of fns) {
    if (/_IRQHandler$|_ISR$|_isr$|^ISR$|_irq_handler$/.test(f.name)) names.add(f.name);
    if (/^HAL_\w+(Callback)$/.test(f.name)) names.add(f.name);
    if (/IRAM_ATTR/.test(f.header)) names.add(f.name);
    // Zephyr GPIO 回调签名：(const struct device *, struct gpio_callback *, uint32_t)
    if (/struct\s+gpio_callback\s*\*/.test(f.params) && /struct\s+device\s*\*/.test(f.params)) names.add(f.name);
    if (/^\s*struct\s+k_timer\s*\*\s*\w*\s*$/.test(f.params)) names.add(f.name);
  }
  const reg = [
    /gpio_isr_handler_add\s*\([^,]+,\s*&?([A-Za-z_]\w*)/g,
    /IRQ_CONNECT\s*\([^,]+,[^,]+,\s*&?([A-Za-z_]\w*)/g,
    /irq_connect_dynamic\s*\([^,]+,[^,]+,\s*&?([A-Za-z_]\w*)/g,
    /gpio_init_callback\s*\([^,]+,\s*&?([A-Za-z_]\w*)/g,
    /k_timer_init\s*\([^,]+,\s*&?([A-Za-z_]\w*)/g,
    /esp_intr_alloc\s*\([^,]+,[^,]+,\s*&?([A-Za-z_]\w*)/g,
  ];
  for (const re of reg) { let m; while ((m = re.exec(code))) if (m[1] !== 'NULL') names.add(m[1]); }
  return names;
}

function callRe(name) { return new RegExp('\\b' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\('); }

/** 从回复文字里取出 C / C++ 代码块 */
function codeBlocks(text) {
  const out = [];
  const re = /```([\w+#-]*)\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const lang = (m[1] || '').toLowerCase();
    if (/^(c|cpp|c\+\+|h|arduino|ino)$/.test(lang) || (!lang && /#\s*include|\bvoid\s+\w+\s*\(|\bint\s+main\s*\(/.test(m[2]))) out.push(m[2]);
  }
  return out;
}

/** 工程里的 STM32 HAL / LL 符号表（只在工程自带 HAL 头文件时可用） */
function halSymbols(projectPath) {
  if (!projectPath) return null;
  const dirs = [];
  const look = (d, depth) => {
    if (depth > 3) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const p = path.join(d, e.name);
      if (/^STM32\w+_HAL_Driver$/i.test(e.name)) dirs.push(path.join(p, 'Inc'));
      else if (!/^(\.|build|node_modules)/.test(e.name)) look(p, depth + 1);
    }
  };
  look(projectPath, 0);
  if (!dirs.length) return null;
  const syms = new Set();
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(d).filter((f) => f.endsWith('.h')); } catch { continue; }
    for (const f of files) {
      let t = '';
      try { t = fs.readFileSync(path.join(d, f), 'utf8'); } catch { continue; }
      const re = /\b((?:HAL|LL)_\w+)\s*\(/g;
      let m;
      while ((m = re.exec(t))) syms.add(m[1]);
      const re2 = /#define\s+((?:HAL|LL|__HAL|__LL)_\w+)/g;
      while ((m = re2.exec(t))) syms.add(m[1]);
    }
  }
  return syms.size ? syms : null;
}

/**
 * check({ files: [绝对路径], text: 回复文字, platforms: [平台 id], projectPath })
 * → { verification_level, scanned: [...], issues: [{rule, level, file, line, msg}], errors: n, warnings: n }
 */
function check({ files = [], text = '', platforms = [], projectPath = null } = {}) {
  const units = [];
  for (const f of files) {
    if (!/\.(c|h|cpp|hpp|ino)$/i.test(f)) continue;
    try { units.push({ file: projectPath ? path.relative(projectPath, f) || f : f, abs: f, src: fs.readFileSync(f, 'utf8') }); } catch { /* 文件已删除 */ }
  }
  if (!units.length) codeBlocks(text).forEach((b, i) => units.push({ file: `回复中的代码块 ${i + 1}`, abs: null, src: b }));
  const res = { verification_level: units.length ? 'static' : 'none', scanned: units.map((u) => u.file), issues: [], errors: 0, warnings: 0 };
  if (!units.length) return res;
  const add = (rule, level, file, line, msg) => res.issues.push({ rule, level, file, line, msg });
  const checks = require('./rules').checksFor(platforms);
  const all = units.map((u) => ({ ...u, code: stripCode(u.src) }));
  const joined = all.map((u) => u.code).join('\n');

  for (const u of all) {
    const fns = functions(u.code);
    const isr = isrNames(joined, fns);
    for (const c of checks) {
      if (c.type === 'isr_forbid') {
        for (const f of fns) {
          if (!isr.has(f.name)) continue;
          const body = u.code.slice(f.bodyStart, f.bodyEnd);
          for (const call of c.calls) {
            const m = callRe(call).exec(body);
            if (m) add(c.id, 'error', u.file, lineOf(u.code, f.bodyStart + m.index), `中断上下文函数 ${f.name} 里调用了 ${call}()。${c.text}`);
          }
        }
      } else if (c.type === 'order') {
        // 只在确定的情况下报错：完全没有调用 first；或两者在同一个函数里且 first 在后。
        // 分在不同函数里时，文件中的先后不代表执行先后，不判断（避免误报）。
        const b = callRe(c.then).exec(u.code);
        if (b) {
          if (!callRe(c.first).test(joined)) add(c.id, 'error', u.file, lineOf(u.code, b.index), `调用了 ${c.then}()，但代码里没有调用 ${c.first}()。${c.text}`);
          else {
            const fb = fns.find((f) => b.index >= f.bodyStart && b.index < f.bodyEnd);
            if (fb) {
              const body = u.code.slice(fb.bodyStart, fb.bodyEnd);
              const ia = body.search(callRe(c.first));
              if (ia >= 0 && ia > b.index - fb.bodyStart) add(c.id, 'error', u.file, lineOf(u.code, b.index), `${fb.name} 里先调用了 ${c.then}()、后调用 ${c.first}()，顺序反了。${c.text}`);
            }
          }
        }
      } else if (c.type === 'require_after') {
        const a = callRe(c.first).exec(u.code);
        if (a && !new RegExp('\\b(' + c.then + ')').test(joined)) add(c.id, c.level || 'warning', u.file, lineOf(u.code, a.index), `用了 ${c.first} 但没有就绪检查（${c.then.replace(/\|/g, ' / ')}）。${c.text}`);
      } else if (c.type === 'deprecated') {
        for (const call of c.calls) {
          const m = callRe(call).exec(u.code);
          if (m) add(c.id, c.level || 'warning', u.file, lineOf(u.code, m.index), `${call}() 已弃用，建议改用 ${c.replacement}（与目标 SDK 版本有关，确认版本后再决定）。`);
        }
      }
    }
  }

  // 防编造 API：工程自带 STM32 HAL 头文件时核对 HAL_ / LL_ 函数是否存在
  if (platforms.includes('stm32_hal')) {
    const syms = halSymbols(projectPath);
    if (syms) {
      res.verification_level = 'static+symbols';
      const defined = new Set();
      for (const u of all) { const re = /\b((?:HAL|LL)_\w+)\s*\([^;{)]*\)\s*\{/g; let m; while ((m = re.exec(u.code))) defined.add(m[1]); }
      for (const u of all) {
        const re = /\b((?:HAL|LL)_\w+)\s*\(/g;
        let m;
        const seen = new Set();
        while ((m = re.exec(u.code))) {
          const s = m[1];
          if (syms.has(s) || defined.has(s) || seen.has(s) || /Callback$|MspInit$|MspDeInit$/.test(s)) continue;
          seen.add(s);
          add('HAL-SYMBOL', 'error', u.file, lineOf(u.code, m.index), `${s}() 在工程的 HAL / LL 头文件里找不到，可能是不存在或写错的函数名。请对照工程 Drivers 目录下的头文件改正。`);
        }
      }
    }
  }

  // 1.20.0：SDK 语义检查（符号是否存在、头文件是否包含、结构体成员、参数个数、Kconfig 配置项）
  try {
    const S = require('./sdkcheck');
    const sr = S.check({ units: all, platforms, projectPath, confText: S.confFiles(projectPath, files) + '\n' + confBlocks(text) });
    if (sr.families.length) res.verification_level = 'static+symbols';
    res.sdk = { families: sr.families, symbols_checked: sr.symbols_checked };
    for (const i of sr.issues) add(i.rule, i.level, i.file, i.line, i.msg);
  } catch (e) { console.error('sdkcheck', e.message); }

  // 1.20.0：STM32 HAL 外设初始化依赖——外设时钟、MSP 初始化、GPIO 端口时钟（跨文件查）
  if (platforms.includes('stm32_hal')) {
    const whole = projectPath ? projectCode(projectPath) + '\n' + joined : joined;
    const selfContained = projectPath || /\bint\s+main\s*\(/.test(joined);
    if (selfContained) for (const i of periphDeps(all, whole)) add(i.rule, 'error', i.file, i.line, i.msg);
  }

  // 复用单片机通用规则（只取本轮改过的文件；回复代码块不跑，lint 需要真实工程）
  if (projectPath && units.some((u) => u.abs) && platforms.some((p) => /stm32_hal|gd32|c51/.test(p))) {
    try {
      const L = require('./lint').lint(projectPath);
      const mine = new Set(units.filter((u) => u.abs).map((u) => path.relative(projectPath, u.abs)));
      for (const i of L.issues) if (mine.has(i.file)) add('LINT-' + i.rule, i.level, i.file, i.line, i.msg);
    } catch { /* lint 失败不影响交付 */ }
  }

  // SDK-SYMBOL 指的符号在同一行已经被其他规则（旧的 HAL-SYMBOL、弃用 API 规则卡）指出：只留更具体的那条
  const symOf = (i) => (i.msg.match(/^(\w+)/) || [])[1];
  res.issues = res.issues.filter((i) => i.rule !== 'SDK-SYMBOL' || !res.issues.some((o) => o !== i && o.rule !== 'SDK-SYMBOL' && o.file === i.file && o.line === i.line && o.msg.includes(symOf(i))));
  // 同一问题只报一次
  const key = (i) => `${i.file}|${i.line}|${i.msg.split('。')[0]}`;   // 不同规则卡指出同一处问题时只报一次
  const uniq = new Map();
  for (const i of res.issues) if (!uniq.has(key(i))) uniq.set(key(i), i);
  res.issues = [...uniq.values()].slice(0, 30);
  res.errors = res.issues.filter((i) => i.level === 'error').length;
  res.warnings = res.issues.filter((i) => i.level !== 'error').length;
  return res;
}

/** 回复里的配置代码块（prj.conf / sdkconfig 片段：整块都是 CONFIG_X=... 行） */
function confBlocks(text) {
  const out = [];
  const re = /```[^\n]*\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const lines = m[1].split('\n').filter((l) => l.trim() && !/^\s*#(?!\s*CONFIG_)/.test(l));
    if (lines.length && lines.every((l) => /^\s*#?\s*CONFIG_[A-Za-z0-9_]+\s*=|^\s*#\s*CONFIG_\w+ is not set/.test(l))) out.push(m[1]);
  }
  return out.join('\n');
}

/** 项目里所有 .c 文件（去掉注释和字符串），用于跨文件的依赖检查 */
function projectCode(projectPath) {
  let out = '', n = 0;
  const walk = (d, depth) => {
    if (depth > 6 || out.length > 3e6) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || /^(build|Objects|Listings|out|dist|node_modules|Drivers|Middlewares)$/i.test(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/\.c$/i.test(e.name) && n++ < 400) { try { out += stripCode(fs.readFileSync(p, 'utf8')) + '\n'; } catch { /* 忽略 */ } }
    }
  };
  walk(projectPath, 0);
  return out;
}

/** STM32 HAL：调用了 HAL_X_Init 却没有 MSP 初始化 / 外设时钟；用了 GPIO 端口却没开端口时钟 */
function periphDeps(units, whole) {
  const out = [];
  const seen = new Set();
  for (const u of units) {
    const re = /\bHAL_((?:I2C|SPI|UART|USART|ADC|DAC|CAN|FDCAN|TIM_Base|TIM_PWM|TIM_OC|TIM_IC|TIM_Encoder|RTC|I2S|SD|QSPI|USB|PCD|HRTIM|LPTIM|IWDG|WWDG|DMA2D))_Init\s*\(\s*&\s*(\w+)/g;
    let m;
    while ((m = re.exec(u.code))) {
      const per = m[1], h = m[2];
      if (/IWDG|WWDG/.test(per)) continue;
      const inst = (new RegExp('\\b' + h + '\\s*\\.\\s*Instance\\s*=\\s*(\\w+)').exec(whole) || [])[1] || '';
      const msp = 'HAL_' + per + '_MspInit';
      const hasMsp = new RegExp('\\b' + msp + '\\s*\\([^;{)]*\\)\\s*\\{').test(whole);
      const hasClk = inst ? new RegExp('__HAL_RCC_' + inst + '_CLK_ENABLE|LL_\\w+_EnableClock\\s*\\([^)]*PERIPH_' + inst + '\\b').test(whole) : false;
      const key = per + '|' + h;
      if (hasMsp || hasClk || seen.has(key)) continue;
      seen.add(key);
      out.push({ rule: 'STM32-MSP', file: u.file, line: lineOf(u.code, m.index), msg: `调用了 HAL_${per}_Init(&${h})${inst ? '（' + inst + '）' : ''}，但工程里既没有定义 ${msp}()，也没有使能 ${inst ? '__HAL_RCC_' + inst + '_CLK_ENABLE()' : '对应外设的时钟'}：外设时钟和引脚复用不会被初始化，外设不会工作。请补上 ${msp}()（使能外设和 GPIO 时钟、配置引脚复用和中断）。` });
    }
    const gre = /\bHAL_GPIO_Init\s*\(\s*(GPIO[A-K])\b/g;
    while ((m = gre.exec(u.code))) {
      const port = m[1];
      if (seen.has(port) || new RegExp('__HAL_RCC_' + port + '_CLK_ENABLE|LL_\\w+_EnableClock\\s*\\([^)]*PERIPH_' + port + '\\b').test(whole)) continue;
      seen.add(port);
      out.push({ rule: 'STM32-GPIOCLK', file: u.file, line: lineOf(u.code, m.index), msg: `初始化了 ${port} 的引脚，但工程里没有 __HAL_RCC_${port}_CLK_ENABLE()：端口时钟没开，引脚配置不会生效。` });
    }
  }
  return out;
}

/** 给 AI 的修复要求（只列错误；警告留给结论） */
function repairPrompt(r, round, maxRounds) {
  const errs = r.issues.filter((i) => i.level === 'error');
  return [
    `ZCraft 交付前自检（第 ${round}/${maxRounds} 次修复机会）：本轮代码有 ${errs.length} 个必须修正的问题，请按诊断做最小修改，不要删除功能，也不要只靠删注释或改名绕过检查：`,
    ...errs.map((i, k) => `${k + 1}. [${i.rule}] ${i.file}${i.line ? ' 第 ' + i.line + ' 行' : ''}：${i.msg}`),
    '修改后直接结束，不需要向用户复述这段自检说明；如果你确认某条是误报（例如该函数并不运行在中断里），在给用户的结论里用一句话说明理由即可。',
  ].join('\n');
}

module.exports = { check, repairPrompt, stripCode, codeBlocks, isrNames, functions, periphDeps, confBlocks };
