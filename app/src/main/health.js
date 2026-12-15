'use strict';
/**
 * AI 工程体检（总指令 5.4）—— 规则检查部分
 * 输出分级报告：错误（会导致编译失败或程序跑不起来）/ 警告（很可能出问题）/ 建议。
 * 每一条都带证据（文件、行号、匹配到的代码），来源标为"规则检查"，不是 AI 推测。
 */
const fs = require('fs');
const path = require('path');
const { lint } = require('./lint');
const wiring = require('./wiring');
const mapfile = require('./mapfile');

const SKIP_DIRS = /^(\.git|node_modules|\.zcraft|Objects|Listings|OBJ|Output|build|DebugConfig|RTE)$/i;
// 厂商库文件：不当作用户代码扫描（否则库里对所有外设的引用会造成误报）
const LIB_DIR = /(^|[\\/])(Libraries|STM32F\w*_StdPeriph_Driver|StdPeriph_Driver|FWLIB|FWlib|CMSIS|HAL_Driver|STM32F\w*_HAL_Driver|Drivers[\\/]STM32\w*|Drivers[\\/]CMSIS)([\\/]|$)/i;
const LIB_FILE = /^(stm32[a-z]\d\w*_(?!it\.c$)(?!hal_msp\.c$)\w+\.c|misc\.c|system_stm32\w*\.c|core_cm\w*\.c|gd32\w*_(?!it\.c$)\w+\.c|system_gd32\w*\.c)$/i;

function walk(dir, filter, max = 3000) {
  const out = [];
  const go = (d, lv) => {
    if (lv > 6 || out.length >= max) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name)) go(p, lv + 1); } else if (filter(p, e.name)) out.push(p);
    }
  };
  go(dir, 0);
  return out;
}

const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
const lineAt = (src, i) => src.slice(0, i).split('\n').length;

/** 读取 Keil 工程文件 */
function parseUvprojx(file) {
  const xml = fs.readFileSync(file, 'utf8');
  const tag = (t, s = xml) => { const m = s.match(new RegExp(`<${t}>([^<]*)</${t}>`)); return m ? m[1].trim() : ''; };
  const files = [];
  const fre = /<File>\s*<FileName>([^<]*)<\/FileName>\s*<FileType>(\d+)<\/FileType>\s*<FilePath>([^<]*)<\/FilePath>/g;
  let m;
  while ((m = fre.exec(xml))) files.push({ name: m[1], type: +m[2], path: m[3] });
  return {
    file, target: tag('TargetName'), device: tag('Device'), vendor: tag('Vendor'),
    outputDir: tag('OutputDirectory'), createHex: tag('CreateHexFile') === '1',
    ac6: tag('uAC6') === '1', microlib: tag('useUlib') === '1',
    defines: (tag('Define') || '').split(/[,\s]+/).filter(Boolean),
    includes: (tag('IncludePath') || '').split(';').map((s) => s.trim()).filter(Boolean),
    files,
  };
}

function density(device) {
  const m = String(device || '').toUpperCase().match(/STM32F10[123]([A-Z])([0-9A-G])/);
  if (!m) return null;
  const sz = m[2];
  if ('46'.includes(sz)) return 'LD';
  if ('8B'.includes(sz)) return 'MD';
  if ('CDE'.includes(sz)) return 'HD';
  if ('FG'.includes(sz)) return 'XL';
  return null;
}

/** 外设名统一：IOPA → GPIOA 等 */
function normPeriph(n) {
  n = n.toUpperCase().replace(/^IOP([A-K])$/, 'GPIO$1');
  return n;
}

function editDistance(a, b) {
  a = a.toLowerCase(); b = b.toLowerCase();
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

function scanResources(userFiles, root) {
  const clocks = new Map();   // 外设 → 证据
  const used = new Map();
  const handlers = new Map(); // 中断函数 → 位置
  const enabledIrq = new Map();
  const itConfig = [];
  const addMap = (m, k, v) => { if (!m.has(k)) m.set(k, v); };
  for (const f of userFiles) {
    let src;
    try { src = strip(fs.readFileSync(f, 'utf8')); } catch { continue; }
    const rel = path.relative(root, f);
    let m;
    // 时钟使能：标准库 / HAL / LL / 寄存器宏
    const reClk = /RCC_(?:APB\d|AHB\d?)PeriphClockCmd\s*\(([^;]*?),\s*ENABLE\s*\)/g;
    while ((m = reClk.exec(src))) for (const p of m[1].matchAll(/RCC_(?:APB\d|AHB\d?)Periph_(\w+)/g)) addMap(clocks, normPeriph(p[1]), { file: rel, line: lineAt(src, m.index) });
    for (const p of src.matchAll(/__HAL_RCC_(\w+?)_CLK_ENABLE\s*\(/g)) addMap(clocks, normPeriph(p[1]), { file: rel, line: lineAt(src, p.index) });
    for (const p of src.matchAll(/LL_\w+_GRP\d_PERIPH_(\w+)/g)) addMap(clocks, normPeriph(p[1]), { file: rel, line: lineAt(src, p.index) });
    for (const p of src.matchAll(/RCC_(?:APB\d|AHB\d?)ENR_(\w+?)EN\b/g)) addMap(clocks, normPeriph(p[1]), { file: rel, line: lineAt(src, p.index) });
    // 使用到的外设实例
    for (const p of src.matchAll(/\b(GPIO[A-K]|USART[1-6]|UART[4-8]|TIM(?:1[0-7]|[1-9])|I2C[1-3]|SPI[1-3]|ADC[1-3]|CAN[12]|DAC)\b/g)) addMap(used, p[1], { file: rel, line: lineAt(src, p.index) });
    for (const p of src.matchAll(/\b(DMA[12])_(?:Channel|Stream)\d/g)) addMap(used, p[1], { file: rel, line: lineAt(src, p.index) });
    // 中断函数定义
    for (const p of src.matchAll(/\bvoid\s+(\w+_(?:IRQ)?Handler)\s*\(\s*(?:void)?\s*\)\s*\{/g)) addMap(handlers, p[1], { file: rel, line: lineAt(src, p.index) });
    // 看起来像中断函数但名字不以 Handler 结尾（如 USART1_IRQHandle），多半是拼写错误
    for (const p of src.matchAll(/\bvoid\s+(\w*(?:IRQ|_Handl)\w*)\s*\(\s*(?:void)?\s*\)\s*\{/g)) if (!/Handler$/.test(p[1])) addMap(handlers, p[1], { file: rel, line: lineAt(src, p.index), suspicious: true });
    // 开启的中断
    for (const p of src.matchAll(/NVIC_IRQChannel\s*=\s*(\w+)_IRQn|(?:HAL_)?NVIC_EnableIRQ\s*\(\s*(\w+)_IRQn\s*\)/g)) addMap(enabledIrq, p[1] || p[2], { file: rel, line: lineAt(src, p.index) });
    for (const p of src.matchAll(/(\w+)_ITConfig\s*\(\s*(\w+)\s*,\s*(\w+)\s*,\s*ENABLE\s*\)/g)) itConfig.push({ periph: p[2], it: p[3], file: rel, line: lineAt(src, p.index) });
  }
  return { clocks, used, handlers, enabledIrq, itConfig };
}

/**
 * 运行规则体检
 * project: { path, mcu, wiring, chipId }
 */
function check(project) {
  const root = project.path;
  const items = [];
  const add = (category, level, title, detail, ev = {}) => items.push({ category, level, title, detail, source: 'rule', ...ev });

  // ---------- Keil 工程 ----------
  const uvs = walk(root, (p, n) => /\.uvprojx?$/i.test(n), 10);
  let uv = null;
  if (!uvs.length) {
    add('工程配置', 'info', '没有找到 Keil 工程文件（.uvprojx）', '如果用的是 Keil，请确认项目文件夹选对了；用其他开发环境可以忽略这一条。');
  } else {
    try { uv = parseUvprojx(uvs[0]); } catch (e) { add('工程配置', 'warning', 'Keil 工程文件无法解析', e.message, { file: path.relative(root, uvs[0]) }); }
  }
  let startupVectors = new Set();
  if (uv) {
    const uvRel = path.relative(root, uv.file);
    const uvDir = path.dirname(uv.file);
    if (project.mcu && uv.device && !project.mcu.toUpperCase().startsWith(uv.device.toUpperCase().replace(/X+$/, ''))) {
      add('工程配置', 'warning', 'Keil 工程里选的芯片和项目档案不一致', `Keil 工程：${uv.device}；项目档案：${project.mcu}。烧录和外设地址都按 Keil 里的型号来，请确认哪个是对的。`, { file: uvRel, evidence: `<Device>${uv.device}</Device>` });
    }
    const missing = uv.files.filter((f) => f.type !== 5 && !fs.existsSync(path.resolve(uvDir, f.path.replace(/\\/g, '/'))));
    for (const f of missing.slice(0, 10)) add('工程配置', 'error', `工程引用的文件不存在：${f.name}`, '编译时会报 "cannot open source input file"。可能是文件被移动 / 删除，或者工程是从别人电脑拷来的（路径不同）。在 Keil 左侧工程树里删掉它重新添加。', { file: uvRel, evidence: f.path });
    if (missing.length > 10) add('工程配置', 'error', `还有 ${missing.length - 10} 个引用的文件不存在`, '');
    for (const inc of uv.includes) {
      if (!fs.existsSync(path.resolve(uvDir, inc.replace(/\\/g, '/')))) add('工程配置', 'warning', `头文件路径不存在：${inc}`, '会导致 "cannot open source input file xxx.h"。在 Options → C/C++ → Include Paths 里修改。', { file: uvRel });
    }
    const startup = uv.files.filter((f) => /\.s$/i.test(f.name));
    if (uv.files.length && !startup.length) add('工程配置', 'error', '工程里没有启动文件（startup_xxx.s）', '没有启动文件程序无法运行，链接时还可能报 "undefined symbol Reset_Handler"。从标准库 / 芯片包里把对应的启动文件加进工程。', { file: uvRel });
    // 容量宏 / 启动文件与芯片型号
    const d = density(uv.device || project.mcu);
    if (d) {
      const def = uv.defines.find((x) => /^STM32F10X_(LD|MD|HD|XL|CL|LD_VL|MD_VL|HD_VL)$/i.test(x));
      if (def && !new RegExp(`_${d}$`, 'i').test(def)) add('工程配置', 'error', `容量宏 ${def} 和芯片不匹配`, `${uv.device || project.mcu} 是 ${d} 容量的芯片，应该定义 STM32F10X_${d}。宏错了会导致中断向量和外设定义对不上。`, { file: uvRel, evidence: uv.defines.join(',') });
      for (const s of startup) {
        const mm = s.name.match(/_(ld|md|hd|xl|cl)(?:_vl)?\.s$/i);
        if (mm && mm[1].toUpperCase() !== d) add('工程配置', 'error', `启动文件 ${s.name} 和芯片不匹配`, `${uv.device || project.mcu} 应该用 startup_stm32f10x_${d.toLowerCase()}.s。用错了部分中断（如 USART3、TIM5 等）会进不去。`, { file: uvRel });
      }
    }
    if (uv.defines.length && !uv.defines.some((x) => /USE_STDPERIPH_DRIVER|USE_HAL_DRIVER|USE_FULL_LL_DRIVER/i.test(x)) && uv.files.some((f) => /stm32f\w+_(gpio|rcc)\.c$/i.test(f.name))) {
      add('工程配置', 'warning', '工程里有标准库文件，但没有定义 USE_STDPERIPH_DRIVER', '在 Options → C/C++ → Define 里加上 USE_STDPERIPH_DRIVER，否则库头文件不会被包含，会出现大量 undefined identifier。', { file: uvRel, evidence: uv.defines.join(',') });
    }
    if (!uv.createHex) add('工程配置', 'info', '没有勾选生成 HEX 文件', '用 Keil 直接下载不受影响；如果要用串口 ISP（FlyMcu）或其他工具下载，需要在 Options → Output 勾选 Create HEX File。', { file: uvRel });
    if (!uv.ac6) add('工程配置', 'info', '工程使用 ARM Compiler 5（AC5）', '新版 Keil（5.37 以后）默认不带 AC5。如果编译报 "Missing: Compiler Version 5"，可以在 Options → Target 里改成 Version 6，或单独安装 AC5。', { file: uvRel });
    // 启动文件中的中断向量表
    for (const s of startup) {
      try {
        const asm = fs.readFileSync(path.resolve(uvDir, s.path.replace(/\\/g, '/')), 'latin1');
        for (const mm of asm.matchAll(/^\s*DCD\s+(\w+)/gm)) startupVectors.add(mm[1]);
      } catch { /* ignore */ }
    }
  }
  if (!startupVectors.size) {
    for (const f of walk(root, (p, n) => /^startup_\w+\.s$/i.test(n), 3)) {
      try { for (const mm of fs.readFileSync(f, 'latin1').matchAll(/^\s*DCD\s+(\w+)/gm)) startupVectors.add(mm[1]); } catch { /* ignore */ }
    }
  }

  // ---------- 时钟 / 中断 ----------
  const userFiles = walk(root, (p, n) => /\.(c|cpp)$/i.test(n) && !LIB_FILE.test(n) && !LIB_DIR.test(path.relative(root, p)));
  const res = scanResources(userFiles, root);
  const isStm32 = /^(STM32|GD32)/i.test(project.mcu || '') || (uv && /STM32|GD32/i.test(uv.device));
  if (isStm32) {
    for (const [p, ev] of res.used) {
      if (/^(DMA|DAC)/.test(p) && !res.clocks.size) continue;
      if (!res.clocks.has(p)) add('时钟与外设', 'warning', `用到了 ${p}，但没找到它的时钟使能`, `STM32 的外设必须先开时钟才能工作，否则配置写不进去、外设没有任何反应。标准库：RCC_APBxPeriphClockCmd(RCC_APBxPeriph_${p}, ENABLE)；HAL：__HAL_RCC_${p}_CLK_ENABLE()。如果你是用寄存器直接开的，可以忽略。`, { file: ev.file, line: ev.line });
    }
    if (!startupVectors.size) {
      for (const [h, ev] of res.handlers) if (ev.suspicious && ![...res.enabledIrq.keys()].some((i) => h.startsWith(i + '_'))) { add('中断', 'warning', `函数名 ${h} 像中断函数但不以 Handler 结尾`, '中断函数的名字必须和启动文件里的完全一样（例如 USART1_IRQHandler），否则中断不会进入这个函数。', { file: ev.file, line: ev.line }); }
    }
    if (startupVectors.size) {
      for (const [h, ev] of res.handlers) {
        if (ev.suspicious && [...res.enabledIrq.keys()].some((i) => h.startsWith(i + '_') && !res.handlers.has(i + '_IRQHandler'))) continue;
        if (!startupVectors.has(h)) add('中断', 'error', `中断函数名 ${h} 不在中断向量表里`, `启动文件里没有叫 ${h} 的中断，名字很可能拼错了（大小写、少了 IRQ、编号不对）。名字不对时中断发生后不会进入这个函数，而是卡在 Default_Handler 死循环。`, { file: ev.file, line: ev.line });
      }
    }
    for (const [irq, ev] of res.enabledIrq) {
      const h = irq + '_IRQHandler';
      if (!res.handlers.has(h) && !/^(SysTick|PendSV|SVCall)$/.test(irq)) {
        const cands = [...res.handlers.keys()].filter((k) => k !== h);
        const near = cands.find((k) => k.toLowerCase() === h.toLowerCase()) || cands.find((k) => k.startsWith(irq + '_')) || cands.find((k) => editDistance(k, h) <= 2 && !startupVectors.has(k));
        add('中断', 'error', `开启了 ${irq} 中断，但没有写 ${h}`, near ? `找到一个很像的函数 ${near}（${res.handlers.get(near).file}:${res.handlers.get(near).line}），名字应该是 ${h}，一个字母都不能差。名字不对时中断一触发程序就卡在 Default_Handler 死循环。` : `中断一触发，程序就会跳进 Default_Handler 死循环，表现为"程序卡死"。请补上 void ${h}(void) { ... }。`, { file: near ? res.handlers.get(near).file : ev.file, line: near ? res.handlers.get(near).line : ev.line, evidence: near ? `${near} ≠ ${h}` : undefined });
      }
    }
    for (const it of res.itConfig) {
      const irqName = it.periph.replace(/^(TIM)(1)$/, 'TIM1_UP');
      if (![...res.enabledIrq.keys()].some((k) => k === it.periph || k.startsWith(irqName) || k.startsWith(it.periph + '_'))) {
        add('中断', 'warning', `打开了 ${it.periph} 的 ${it.it} 中断，但没找到 NVIC 使能`, '外设中断只打开了一半：还需要用 NVIC_Init（标准库）或 HAL_NVIC_EnableIRQ 打开总中断，否则中断函数永远不会被调用。', { file: it.file, line: it.line });
      }
    }
  }

  // ---------- 代码规则 ----------
  const lr = lint(root);
  for (const i of lr.issues) add('代码', i.level === 'error' ? 'error' : i.level === 'warning' ? 'warning' : 'info', i.rule, i.msg, { file: i.file, line: i.line });

  // ---------- 接线 ----------
  const wr = wiring.check(project);
  for (const i of wr.issues) add('接线', i.level === 'error' ? 'error' : i.level === 'warning' ? 'warning' : 'info', i.pin ? `引脚 ${i.pin}` : '接线表', i.msg);

  // ---------- 内存占用 ----------
  let map = null;
  try {
    map = mapfile.analyze(root);
    if (map.ok) {
      for (const t of map.tips) add('内存', t.level, t.msg.split('，')[0], t.msg, { file: map.file });
      if (map.stale) add('内存', 'info', 'MAP 文件比源码旧', '下面的内存数据来自上一次编译，改过代码后请重新编译再看。', { file: map.file });
    }
  } catch (e) {
    map = { ok: false, error: e.message };
  }

  // ---------- CubeMX（.ioc） ----------
  try {
    const ioc = require('./ioc').load(root);
    if (ioc) {
      const f = ioc.file;
      if (!/SWD 已/.test(ioc.debug)) add('CubeMX 配置', 'warning', 'CubeMX 里没有开启 SWD 调试接口', 'SYS → Debug 没有设为 Serial Wire 时，生成的代码会把 PA13/PA14 当普通引脚，下载一次后调试器可能就连不上（需要按住复位或改 BOOT0 才能再下载）。', { file: f });
      for (const c of require('./ioc').compareWiring(ioc, project.wiring)) add('CubeMX 配置', 'warning', c.msg, '代码由 CubeMX 生成时，引脚以 .ioc 为准。请在 CubeMX 里配置这个引脚并重新生成，或改正接线表。', { file: f });
      if (ioc.mcu && project.mcu && !String(ioc.mcu).toUpperCase().startsWith(String(project.mcu).toUpperCase().slice(0, 9))) add('CubeMX 配置', 'warning', `CubeMX 芯片（${ioc.mcu}）和项目主控（${project.mcu}）不一致`, '确认实际使用的芯片，改正其中一处。', { file: f });
    }
  } catch { /* .ioc 解析失败不影响体检 */ }

  const order = { error: 0, warning: 1, info: 2 };
  items.sort((a, b) => order[a.level] - order[b.level]);
  return {
    at: Date.now(),
    scanned: { userFiles: userFiles.length, keil: uv ? path.relative(root, uv.file) : null, startupVectors: startupVectors.size },
    summary: { error: items.filter((i) => i.level === 'error').length, warning: items.filter((i) => i.level === 'warning').length, info: items.filter((i) => i.level === 'info').length },
    keil: uv ? { device: uv.device, target: uv.target, defines: uv.defines, ac6: uv.ac6, microlib: uv.microlib, files: uv.files.length } : null,
    resources: {
      clocks: [...res.clocks.keys()].sort(),
      used: [...res.used.keys()].sort(),
      irqs: [...res.enabledIrq.keys()].sort(),
      handlers: [...res.handlers.keys()].sort(),
    },
    map: map && map.ok ? { file: map.file, stale: map.stale, summary: map.summary, stack: map.stack, heap: map.heap } : map,
    items: items.slice(0, 150),
  };
}

module.exports = { check, parseUvprojx, density, scanResources, LIB_FILE };
