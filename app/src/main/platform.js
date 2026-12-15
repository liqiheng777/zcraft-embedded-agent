'use strict';
/**
 * 平台识别（1.18.0）：判断本轮任务用的是哪种 SDK / 框架 / RTOS，给规则卡注入用。
 *
 * 证据来源（按可靠程度排序，同一平台多条证据累加）：
 *   工程文件   .ioc、sdkconfig、idf_component.yml、prj.conf + CMakeLists 里的 find_package(Zephyr)、FreeRTOSConfig.h、Kbuild / obj-m、.bb 配方、.ino 草图、reg51.h …  权重 5
 *   源码包含   #include "stm32f4xx_hal.h"、"esp_wifi.h"、<zephyr/kernel.h>、"FreeRTOS.h"、<linux/module.h> …                                 权重 3
 *   项目档案   主控型号（STM32 / GD32 / ESP32 / 51 / Arduino）                                                                                      权重 2
 *   用户文字   "HAL"、"ESP-IDF"、"Zephyr"、"FreeRTOS"、"k_sleep"、"xTaskCreate" …                                                                  权重 1–2
 * 结果按得分排序；FreeRTOS 可与 STM32 HAL / ESP-IDF 同时成立（ESP-IDF 自带 FreeRTOS）。
 * 互斥的平台（例如 Zephyr 与 STM32 HAL）同时出现时，只保留得分明显更高的一方，并把冲突写进 conflicts，避免错误规则卡污染生成。
 */
const fs = require('fs');
const path = require('path');

const PLATFORMS = {
  stm32_hal: { name: 'STM32 HAL/LL', family: 'mcu-sdk' },
  esp_idf: { name: 'ESP-IDF', family: 'mcu-sdk' },
  zephyr: { name: 'Zephyr RTOS', family: 'rtos-sdk' },
  freertos: { name: 'FreeRTOS', family: 'rtos' },
  arduino: { name: 'Arduino', family: 'mcu-sdk' },
  c51: { name: '8051 / C51', family: 'mcu-sdk' },
  gd32: { name: 'GD32 标准库', family: 'mcu-sdk' },
  linux_driver: { name: 'Linux 内核驱动', family: 'os' },
  yocto: { name: 'Yocto / BitBake', family: 'build' },
};
// 不能同时作为"主平台"的组合（FreeRTOS 不在其中：它常与 HAL / IDF 并存）
const EXCLUSIVE = ['stm32_hal', 'esp_idf', 'zephyr', 'arduino', 'c51', 'gd32', 'linux_driver', 'yocto'];

const INCLUDE_RULES = [
  [/#\s*include\s*[<"](stm32\w*_hal\.h|stm32\w*_ll_\w+\.h|stm32\w*xx\.h|main\.h)[>"]/i, 'stm32_hal', (m) => m[1].toLowerCase() !== 'main.h'],
  [/#\s*include\s*[<"](esp_\w+\.h|freertos\/FreeRTOS\.h|driver\/(gpio|i2c|spi_master|uart|ledc|gptimer)\.h|nvs_flash\.h)[>"]/, 'esp_idf'],
  [/#\s*include\s*[<"]zephyr\/[\w/]+\.h[>"]/, 'zephyr'],
  [/#\s*include\s*[<"](FreeRTOS\.h|task\.h|queue\.h|semphr\.h|timers\.h|freertos\/\w+\.h)[>"]/, 'freertos'],
  [/#\s*include\s*[<"]Arduino\.h[>"]/, 'arduino'],
  [/#\s*include\s*[<"](reg51\.h|reg52\.h|STC\w*\.h|8051\.h)[>"]/i, 'c51'],
  [/#\s*include\s*[<"]gd32\w+\.h[>"]/i, 'gd32'],
  [/#\s*include\s*[<"]linux\/(module|init|platform_device|of|interrupt|kernel)\.h[>"]/, 'linux_driver'],
];

const TEXT_RULES = [
  [/\bHAL_\w+\(|\bstm32\w*\b|\bCubeMX\b|\bHAL\s*库/i, 'stm32_hal', 2],
  [/\bESP-?IDF\b|\besp_err_t\b|\bidf\.py\b|\besp_wifi_\w+|\bnvs_flash_init\b/i, 'esp_idf', 2],
  [/\bzephyr\b|\bk_(sleep|msleep|thread_create|sem_\w+|work_\w+)\b|\bDEVICE_DT_GET\b|\bprj\.conf\b|\bdevicetree\b/i, 'zephyr', 2],
  [/\bFreeRTOS\b|\bxTaskCreate\w*\b|\bxQueue\w+\b|\bxSemaphore\w+\b|\bvTaskDelay\b/, 'freertos', 2],
  [/\bArduino\b|\.ino\b|\bdigitalWrite\b|\bSerial\.begin\b/i, 'arduino', 1],
  [/\b(8051|C51|STC89|STC15|STC8)\w*|\bsbit\b|\breg52\.h\b/i, 'c51', 2],
  [/\bGD32\w*/i, 'gd32', 2],
  [/\b(Linux|内核)\s*(kernel\s*)?(驱动|driver|module)|\bplatform_driver\b|\bmodule_init\b|\bdevm_\w+\(/i, 'linux_driver', 2],
  [/\bYocto\b|\bBitBake\b|\.bbappend?\b|\bmeta-\w+\b/i, 'yocto', 2],
];

function readHead(f, n = 65536) {
  try {
    const fd = fs.openSync(f, 'r');
    const buf = Buffer.alloc(n);
    const len = fs.readSync(fd, buf, 0, n, 0);
    fs.closeSync(fd);
    return buf.slice(0, len).toString('utf8');
  } catch { return ''; }
}

/** 扫描工程目录（有上限：最多 400 个文件、深度 5，跳过第三方库目录） */
function scanProject(dir) {
  const ev = [];
  if (!dir) return ev;
  const skip = /^(\.|node_modules$|build$|Debug$|Release$|Objects$|Listings$|managed_components$|\.pio$)/i;
  let files = 0;
  const walk = (d, depth) => {
    if (depth > 5 || files > 400) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (/^STM32\w+_HAL_Driver$/i.test(e.name)) ev.push({ platform: 'stm32_hal', weight: 5, source: 'file', detail: path.relative(dir, p) });
        if (/^(Drivers|Middlewares|ThirdParty)$/i.test(e.name) && depth === 0) { // 只看一层，判断是否带 HAL / FreeRTOS
          try {
            for (const s of fs.readdirSync(p)) {
              if (/^STM32\w+_HAL_Driver$/i.test(s)) ev.push({ platform: 'stm32_hal', weight: 5, source: 'file', detail: path.join(e.name, s) });
              if (/^FreeRTOS$/i.test(s)) ev.push({ platform: 'freertos', weight: 5, source: 'file', detail: path.join(e.name, s) });
            }
          } catch { /* 忽略 */ }
          continue;
        }
        if (!skip.test(e.name)) walk(p, depth + 1);
        continue;
      }
      files++;
      const n = e.name;
      const rel = path.relative(dir, p);
      if (/\.ioc$/i.test(n)) ev.push({ platform: 'stm32_hal', weight: 5, source: 'file', detail: rel });
      else if (/^sdkconfig(\.defaults)?$/.test(n) || n === 'idf_component.yml') ev.push({ platform: 'esp_idf', weight: 5, source: 'file', detail: rel });
      else if (n === 'prj.conf') ev.push({ platform: 'zephyr', weight: 4, source: 'file', detail: rel });
      else if (n === 'FreeRTOSConfig.h') ev.push({ platform: 'freertos', weight: 5, source: 'file', detail: rel });
      else if (n === 'Kbuild') ev.push({ platform: 'linux_driver', weight: 5, source: 'file', detail: rel });
      else if (/\.bb(append)?$/.test(n)) ev.push({ platform: 'yocto', weight: 5, source: 'file', detail: rel });
      else if (/\.ino$/i.test(n)) ev.push({ platform: 'arduino', weight: 5, source: 'file', detail: rel });
      else if (n === 'CMakeLists.txt') {
        const t = readHead(p, 8192);
        if (/find_package\s*\(\s*Zephyr/i.test(t)) ev.push({ platform: 'zephyr', weight: 5, source: 'file', detail: rel + '（find_package(Zephyr)）' });
        if (/\$ENV\{IDF_PATH\}|project\.cmake|idf_component_register/i.test(t)) ev.push({ platform: 'esp_idf', weight: 5, source: 'file', detail: rel + '（ESP-IDF 构建）' });
      } else if (n === 'Makefile' || n === 'makefile') {
        const t = readHead(p, 8192);
        if (/\bobj-m\s*[+:]?=/.test(t)) ev.push({ platform: 'linux_driver', weight: 5, source: 'file', detail: rel + '（obj-m）' });
      }
      if (/\.(c|h|cpp|ino)$/i.test(n)) {
        const t = readHead(p, 16384);
        for (const [re, pf, ok] of INCLUDE_RULES) {
          const m = t.match(re);
          if (m && (!ok || ok(m))) ev.push({ platform: pf, weight: 3, source: 'include', detail: `${rel}: ${m[0].trim()}` });
        }
      }
    }
  };
  walk(dir, 0);
  return ev;
}

function fromMcu(mcu) {
  const s = String(mcu || '');
  if (!s) return [];
  if (/^STM32/i.test(s)) return [{ platform: 'stm32_hal', weight: 2, source: 'profile', detail: '项目主控 ' + s }];
  if (/^GD32/i.test(s)) return [{ platform: 'gd32', weight: 2, source: 'profile', detail: '项目主控 ' + s }];
  if (/^ESP32/i.test(s)) return [];   // ESP32 在 ZCraft 里可能是 Arduino 框架也可能是 IDF，由工程文件决定
  if (/^(STC|AT89|8051|C51|N76)/i.test(s)) return [{ platform: 'c51', weight: 2, source: 'profile', detail: '项目主控 ' + s }];
  if (/arduino|atmega328|atmega2560/i.test(s)) return [{ platform: 'arduino', weight: 2, source: 'profile', detail: '项目主控 ' + s }];
  return [];
}

function fromText(text) {
  const ev = [];
  const t = String(text || '').slice(0, 20000);
  for (const [re, pf, w] of TEXT_RULES) {
    const m = t.match(re);
    if (m) ev.push({ platform: pf, weight: w, source: 'text', detail: '用户需求提到 ' + m[0].slice(0, 40) });
  }
  // 代码片段里的 #include 也算较强证据
  for (const [re, pf, ok] of INCLUDE_RULES) {
    const m = t.match(re);
    if (m && (!ok || ok(m))) ev.push({ platform: pf, weight: 3, source: 'text-include', detail: m[0].trim() });
  }
  return ev;
}

/**
 * detect({ projectPath, mcu, text }) → { platforms: [{id, name, score, evidence[]}], primary, conflicts[] }
 * score < 2 的平台不算命中（单个弱关键词不足以注入规则卡）。
 */
function detect({ projectPath, mcu, text } = {}) {
  const ev = [...scanProject(projectPath), ...fromMcu(mcu), ...fromText(text)];
  const by = new Map();
  for (const e of ev) {
    const x = by.get(e.platform) || { id: e.platform, name: PLATFORMS[e.platform].name, score: 0, evidence: [] };
    if (x.evidence.length < 6 && !x.evidence.some((y) => y.detail === e.detail)) x.evidence.push(e);
    x.score += e.weight;
    by.set(e.platform, x);
  }
  let list = [...by.values()].filter((x) => x.score >= 2).sort((a, b) => b.score - a.score);
  // ESP-IDF 自带 FreeRTOS：同时成立；Zephyr 与 FreeRTOS 互斥（Zephyr 有自己的内核）
  const conflicts = [];
  const excl = list.filter((x) => EXCLUSIVE.includes(x.id));
  if (excl.length > 1) {
    const [top, ...rest] = excl;
    for (const r of rest) {
      if (top.score >= r.score * 2) { conflicts.push({ kept: top.id, dropped: r.id, reason: `证据得分 ${top.score} 对 ${r.score}` }); list = list.filter((x) => x.id !== r.id); }
      else conflicts.push({ kept: null, both: [top.id, r.id], reason: `证据接近（${top.score} 对 ${r.score}），两套规则都只注入通用部分` });
    }
  }
  if (list.some((x) => x.id === 'zephyr')) list = list.filter((x) => x.id !== 'freertos' || x.score >= 6);
  const primary = list.find((x) => EXCLUSIVE.includes(x.id)) || list[0] || null;
  return { platforms: list, primary: primary ? primary.id : null, conflicts };
}

module.exports = { detect, PLATFORMS, scanProject, fromText };
