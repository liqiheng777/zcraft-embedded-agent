'use strict';
/**
 * 嵌入式代码检测：针对单片机初学者最常见的问题做静态检查（不需要编译器）
 */
const fs = require('fs');
const path = require('path');

function listSources(dir, max = 400) {
  const out = [];
  const skip = /^(\.|node_modules$|third_party$|Drivers$|Libraries$|CMSIS$|DebugConfig$|Objects$|Listings$|RTE$|build$|MDK-ARM$)/i;
  const walk = (d, depth) => {
    if (depth > 6 || out.length >= max) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!skip.test(e.name)) walk(p, depth + 1);
      } else if (/\.(c|h|cpp|ino)$/i.test(e.name)) {
        out.push(p);
      }
    }
  };
  walk(dir, 0);
  return out;
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
}

function lineOf(src, idx) {
  return src.slice(0, idx).split('\n').length;
}

/** 找出所有函数体：返回 {name, start, bodyStart, bodyEnd} */
function functions(src) {
  const res = [];
  const re = /([A-Za-z_]\w*)\s*\(([^;{}()]*)\)\s*((?:interrupt\s+\d+)?\s*(?:using\s+\d+)?)\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1];
    if (/^(if|for|while|switch|return|sizeof|else)$/.test(name)) continue;
    let depth = 1;
    let i = re.lastIndex;
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
    }
    res.push({ name, isr: !!m[3].trim(), start: m.index, bodyStart: re.lastIndex, bodyEnd: i });
    re.lastIndex = i;
  }
  return res;
}

function isIsr(fn) {
  return fn.isr || /_IRQHandler$|_ISR$|_isr$|^ISR$/.test(fn.name) || /^HAL_\w+_(Callback|CpltCallback)$/.test(fn.name) || /^HAL_GPIO_EXTI_Callback$/.test(fn.name);
}

function lint(dir) {
  const files = listSources(dir);
  const issues = [];
  const all = {};
  for (const f of files) {
    try { all[f] = stripComments(fs.readFileSync(f, 'utf8')); } catch { /* ignore */ }
  }
  const joined = Object.values(all).join('\n');
  const add = (file, line, level, rule, msg) => issues.push({ file: path.relative(dir, file), line, level, rule, msg });

  // 全局 volatile 声明表
  const volatileVars = new Set();
  for (const src of Object.values(all)) {
    const re = /volatile[^;=()]*?\b([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?:=|;)/g;
    let m;
    while ((m = re.exec(src))) volatileVars.add(m[1]);
  }

  for (const [file, src] of Object.entries(all)) {
    const fns = functions(src);
    // 文件级全局变量
    const globals = new Set();
    let outside = src;
    for (const fn of fns.slice().reverse()) outside = outside.slice(0, fn.bodyStart) + ' '.repeat(fn.bodyEnd - fn.bodyStart) + outside.slice(fn.bodyEnd);
    {
      const re = /^\s*(?:static\s+)?(?:unsigned\s+|signed\s+)?(?:char|short|int|long|float|double|u8|u16|u32|uint8_t|uint16_t|uint32_t|int8_t|int16_t|int32_t|bit|bool|zc_u8|zc_u16|zc_u32)\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?:=[^;]*)?;/gm;
      let m;
      while ((m = re.exec(outside))) globals.add(m[1]);
    }

    for (const fn of fns) {
      const body = src.slice(fn.bodyStart, fn.bodyEnd);
      const ln = lineOf(src, fn.start);
      if (isIsr(fn)) {
        if (/\b(HAL_Delay|delay_ms|delay_us|Delay_ms|Delay_us|delay|Delay|osDelay|vTaskDelay)\s*\(/.test(body)) {
          add(file, ln, 'error', '中断里延时', `中断函数 ${fn.name} 里调用了延时函数。中断应尽快返回，延时会卡住整个系统（HAL_Delay 在中断里还可能永远不返回）。建议在中断里只置标志位，到主循环处理。`);
        }
        if (/\b(printf|sprintf|puts|Serial\.print\w*)\s*\(/.test(body)) {
          add(file, ln, 'warning', '中断里打印', `中断函数 ${fn.name} 里使用了 printf / 串口打印，耗时很长，可能导致丢中断或卡死。`);
        }
        if (/\bwhile\s*\(\s*(1|true)\s*\)/.test(body)) {
          add(file, ln, 'error', '中断里死循环', `中断函数 ${fn.name} 里有 while(1)，程序会卡在中断里。`);
        }
        // 中断里写入的全局变量必须 volatile
        const re = /\b([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?:[+\-*/|&^]?=(?!=)|\+\+|--)/g;
        let m;
        const reported = new Set();
        while ((m = re.exec(body))) {
          const v = m[1];
          if (globals.has(v) && !volatileVars.has(v) && !reported.has(v)) {
            reported.add(v);
            add(file, lineOf(src, fn.bodyStart + m.index), 'warning', '缺少 volatile', `变量 ${v} 在中断 ${fn.name} 里被修改，但没有声明为 volatile。主循环读取它时可能一直读到旧值（尤其是开了优化后）。`);
          }
        }
      }
      // 大数组放在栈上
      {
        const re = /^\s*(?:unsigned\s+)?(?:char|short|int|long|float|double|u8|u16|u32|uint8_t|uint16_t|uint32_t|int16_t|int32_t)\s+([A-Za-z_]\w*)\s*\[\s*(\d+)\s*\]\s*;/gm;
        let m;
        while ((m = re.exec(body))) {
          const n = parseInt(m[2], 10);
          const type = m[0];
          const size = n * (/(long|u32|int32|uint32|float|int\b)/.test(type) ? 4 : /(short|u16|int16|uint16)/.test(type) ? 2 : /double/.test(type) ? 8 : 1);
          if (size >= 1024) {
            add(file, lineOf(src, fn.bodyStart + m.index), 'warning', '栈溢出风险', `函数 ${fn.name} 里的局部数组 ${m[1]} 约 ${size} 字节。单片机栈通常只有 1~2 KB，容易栈溢出导致 HardFault。建议改成 static 或全局变量。`);
          }
        }
      }
      // if (a = b)
      {
        const re = /\bif\s*\(\s*[A-Za-z_][\w.\->\[\]]*\s*=\s*[^=][^)]*\)/g;
        let m;
        while ((m = re.exec(body))) {
          if (/[!<>]=/.test(m[0].slice(0, m[0].indexOf('=') + 1))) continue;
          add(file, lineOf(src, fn.bodyStart + m.index), 'warning', '条件里写成赋值', `"${m[0].trim()}" 在 if 条件里用了 "="（赋值），是不是想写 "=="？`);
        }
      }
    }

    // 标准库：用 GPIO 却没开时钟
    {
      const re = /GPIO_Init\s*\(\s*(GPIO[A-G])\s*,/g;
      let m;
      const reported = new Set();
      while ((m = re.exec(src))) {
        const port = m[1];
        const x = port.slice(-1);
        // 标准库 RCC_APB2PeriphClockCmd、HAL 宏 __HAL_RCC_GPIOx_CLK_ENABLE、LL 和寄存器写法都算开了时钟
        const clk = new RegExp('RCC_(APB2|AHB1|AHB)Periph_' + port + '\\b|__HAL_RCC_' + port + '_CLK_ENABLE|LL_(APB2|AHB1|AHB)_GRP1_PERIPH_' + port + '\\b|RCC_(APB2ENR_IOP|AHB1ENR_GPIO|AHBENR_GPIO|IOPENR_GPIO)' + x + 'EN\\b');
        if (!clk.test(joined) && !reported.has(port)) {
          reported.add(port);
          add(file, lineOf(src, m.index), 'error', '忘开时钟', `初始化了 ${port}，但整个工程里没有找到 ${port} 的时钟使能（RCC_APB2PeriphClockCmd(RCC_APB2Periph_${port}, ENABLE)）。不开时钟，引脚配置不会生效。`);
        }
      }
    }
    // PA13 / PA14 被当普通 IO
    if (/GPIOA[\s\S]{0,200}GPIO_(?:Pin|PIN)_1[34]\b|GPIO_(?:Pin|PIN)_1[34][\s\S]{0,200}GPIOA/.test(src) && /GPIO_Mode_Out|GPIO_MODE_OUTPUT/.test(src)) {
      add(file, 1, 'warning', 'SWD 引脚被占用', '代码可能把 PA13 / PA14（SWD 调试口）配置成了普通 IO，下载后 ST-Link 可能连不上。如果确实需要，记住"按住复位键再下载"的恢复方法。');
    }
  }

  if (/\bprintf\s*\(/.test(joined) && !/\bfputc\s*\(|\b_write\s*\(|\bputchar\s*\(|Serial\.begin|ESP_LOG|<Arduino\.h>|stdio_init_all/.test(joined)) {
    issues.push({ file: '(工程)', line: 0, level: 'warning', rule: 'printf 未重定向', msg: '工程里用了 printf，但没有找到 fputc 重定向。printf 不会从串口输出，在 Keil 里还可能卡死。可在 ZCraft「模块驱动库」里添加「printf 串口重定向」。' });
  }
  return { scanned: files.length, issues: issues.slice(0, 100) };
}

module.exports = { lint };
