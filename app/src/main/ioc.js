'use strict';
/**
 * STM32CubeMX 工程文件（.ioc）解析：芯片、引脚分配、外设、时钟。
 * .ioc 是 key=value 文本；只读取常用字段，未知字段忽略。
 */
const fs = require('fs');
const path = require('path');

function parse(txt) {
  const kv = {};
  for (const line of String(txt).split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i <= 0 || line[0] === '#') continue;
    kv[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/\\:/g, ':');
  }
  const pins = {};
  for (const [k, v] of Object.entries(kv)) {
    const m = k.match(/^(P[A-K]\d{1,2})(?:-[^.]+)?\.(Signal|GPIO_Label|Mode|GPIO_PuPd|GPIO_Speed|PinState|Locked)$/);
    if (!m) continue;
    const p = pins[m[1]] || (pins[m[1]] = { pin: m[1] });
    p[{ Signal: 'signal', GPIO_Label: 'label', Mode: 'mode', GPIO_PuPd: 'pull', GPIO_Speed: 'speed', PinState: 'init', Locked: 'locked' }[m[2]]] = v;
  }
  const order = (a) => { const m = a.match(/^P([A-K])(\d+)$/); return m ? m[1].charCodeAt(0) * 100 + +m[2] : 0; };
  const pinList = Object.values(pins).filter((p) => p.signal || p.label).sort((a, b) => order(a.pin) - order(b.pin));
  const ips = Object.keys(kv).filter((k) => /^Mcu\.IP\d+$/.test(k)).map((k) => kv[k]).filter((x) => !/^(NVIC|RCC|SYS)$/.test(x));
  const num = (k) => (kv[k] && !isNaN(+kv[k]) ? +kv[k] : null);
  const mhz = (k) => { const v = num(k); return v == null ? null : +(v / 1e6).toFixed(3); };
  const clocks = {
    hse_mhz: mhz('RCC.HSE_VALUE'), sysclk_mhz: mhz('RCC.SYSCLKFreq_VALUE'), hclk_mhz: mhz('RCC.HCLKFreq_Value') ?? mhz('RCC.AHBFreq_Value'),
    apb1_mhz: mhz('RCC.APB1Freq_Value'), apb2_mhz: mhz('RCC.APB2Freq_Value'),
    apb1_tim_mhz: mhz('RCC.APB1TimFreq_Value'), apb2_tim_mhz: mhz('RCC.APB2TimFreq_Value'),
    sysclk_source: kv['RCC.SYSCLKSource'] || null, pll_source: kv['RCC.PLLSourceVirtual'] || kv['RCC.PLLSource'] || null, pllmul: kv['RCC.PLLMUL'] || null,
  };
  Object.keys(clocks).forEach((k) => clocks[k] == null && delete clocks[k]);
  const nvic = Object.keys(kv).filter((k) => /^NVIC\.\w+_IRQn$/.test(k) && /^true/.test(kv[k])).map((k) => k.slice(5));
  return {
    mcu: kv['Mcu.UserName'] || kv['Mcu.CPN'] || kv['Mcu.Name'] || '',
    family: kv['Mcu.Family'] || '', package: kv['Mcu.Package'] || '',
    toolchain: kv['ProjectManager.TargetToolchain'] || '', firmware: kv['ProjectManager.FirmwarePackage'] || '',
    project: kv['ProjectManager.ProjectName'] || '',
    debug: Object.values(pins).some((p) => /SYS_JTMS-SWDIO|SYS_JTCK-SWCLK/.test(p.signal || '')) ? 'SWD 已在 CubeMX 中开启' : '未在 CubeMX 中看到 SWD 引脚（Debug 未设为 Serial Wire 时，下载一次后可能就连不上调试器）',
    ips, pins: pinList, clocks, nvic_enabled: nvic,
  };
}

function find(dir) {
  try {
    const f = fs.readdirSync(dir).find((x) => /\.ioc$/i.test(x));
    return f ? path.join(dir, f) : null;
  } catch { return null; }
}

function load(dir) {
  const f = find(dir);
  if (!f) return null;
  return { file: path.basename(f), ...parse(fs.readFileSync(f, 'utf8')) };
}

/** 与 ZCraft 接线表比对：同一引脚在 CubeMX 里的功能和接线表不一致时提示 */
function compareWiring(ioc, wiring) {
  const out = [];
  const byPin = Object.fromEntries((ioc.pins || []).map((p) => [p.pin, p]));
  for (const w of wiring || []) {
    const pin = String(w.mcu_pin || '').toUpperCase();
    if (!/^P[A-K]\d+$/.test(pin)) continue;
    const p = byPin[pin];
    if (!p) out.push({ pin, level: 'warn', msg: `接线表里 ${pin} 接了 ${w.device}${w.device_pin ? ' ' + w.device_pin : ''}，但 CubeMX 里这个引脚没有配置` });
  }
  return out;
}

module.exports = { parse, load, find, compareWiring };
