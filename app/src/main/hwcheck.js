'use strict';
/**
 * 软硬件一致性检查（V2.1 批次 C）
 * 把同一个引脚在以下来源里的信息放在一起对比：
 *   接线表（含原理图网表 / CubeMX / 用户填写 / 代码推断等来源）、CubeMX .ioc、源码里的 GPIO 初始化、最近一次寄存器快照。
 * 每条结论都写明依据哪些来源；没有某个来源时明确写"没有该来源"，不做推断。
 */
const regs = require('./regs');

const norm = (s) => String(s || '').toUpperCase().replace(/[\s（）()]/g, '');
const pinKey = (s) => { const m = norm(s).match(/^P([A-K])(\d{1,2})$/); return m ? `P${m[1]}${+m[2]}` : (norm(s).match(/^P[0-7]\.[0-7]$/) ? norm(s) : ''); };

/** 模式归类：out / in / af / analog / '' */
function cls(mode) {
  const s = String(mode || '');
  if (!s) return '';
  if (/复用|AF|Alternate/i.test(s)) return 'af';
  if (/模拟|Analog/i.test(s)) return 'analog';
  if (/输出|Output/i.test(s)) return 'out';
  if (/输入|Input|EXTI|外部中断/i.test(s)) return 'in';
  return '';
}
const CLS_CN = { out: '输出', in: '输入', af: '复用功能', analog: '模拟', '': '未知' };

/** 设备引脚名 → 单片机侧应有的模式类别 */
function expectedFor(devicePin, device) {
  const d = norm(devicePin);
  if (/^(RX|RXD)$/.test(d)) return { cls: 'af', why: '对方 RX 接单片机 TX，应为复用推挽输出' };
  if (/^(TX|TXD)$/.test(d)) return { cls: 'in', alt: ['af'], why: '对方 TX 接单片机 RX，应为输入（浮空 / 上拉）' };
  if (/^(SCL|SDA)$/.test(d)) return { cls: 'af', alt: ['out'], why: 'I2C 引脚：硬件 I2C 为复用开漏，软件 I2C 为开漏输出' };
  if (/^(SCK|SCLK|MOSI|SDI|DIN)$/.test(d) && /SPI|OLED|LCD|TFT|W25|FLASH|NRF|RC522/i.test(device || '')) return { cls: 'af', alt: ['out'], why: 'SPI 时钟 / 数据输出：硬件 SPI 为复用推挽，软件 SPI 为推挽输出' };
  if (/^(MISO|SDO|DOUT)$/.test(d)) return { cls: 'in', alt: ['af'], why: 'SPI 数据输入' };
  if (/^(LED|IN\d?|EN|CS|RST|RES|DC|PWM|SIG|TRIG|BUZ|BEEP)$/.test(d)) return { cls: 'out', alt: ['af'], why: '驱动外设的控制脚，应为输出（PWM 为复用输出）' };
  if (/^(OUT|DO|ECHO|KEY|INT|IRQ|BUSY)$/.test(d)) return { cls: 'in', why: '外设输出给单片机的信号，应为输入' };
  if (/^(AO|AOUT|ADC)$/.test(d)) return { cls: 'analog', why: '模拟信号，应为模拟输入' };
  return null;
}

/**
 * @param {object} src { wiring:[], ioc:{pins:[]}|null, code:{rows:[]}|null, snapshot: 快照记录|null, currentHash, mcu }
 */
function check(src) {
  const pins = new Map();
  const row = (k) => { if (!pins.has(k)) pins.set(k, { pin: k, wiring: [], ioc: null, code: [], snapshot: null, issues: [] }); return pins.get(k); };
  for (const w of src.wiring || []) { const k = pinKey(w.mcu_pin); if (k) row(k).wiring.push({ device: w.device || '', device_pin: w.device_pin || '', source: w.source || 'user', uncertain: !!w.uncertain }); }
  for (const p of (src.ioc && src.ioc.pins) || []) { const k = pinKey(p.pin); if (k) row(k).ioc = { signal: p.signal || '', label: p.label || '', mode: /Output/.test(p.signal) ? '输出' : /Input|EXTI/.test(p.signal) ? '输入' : /Analog|ADC/.test(p.signal) ? '模拟' : /^GPIO_/.test(p.signal) ? '' : '复用功能' }; }
  for (const c of (src.code && src.code.rows) || []) { const k = pinKey(c.mcu_pin); if (k) row(k).code.push({ device: c.device || '', mode: c.mode || '', at: c.at || '' }); }
  const snap = src.snapshot;
  const snapStale = !!(snap && src.currentHash && snap.source_hash && snap.source_hash !== src.currentHash);
  if (snap) {
    const v = Object.fromEntries(Object.entries(snap.registers || {}).map(([k, a]) => [k, a.map((h) => parseInt(h, 16) >>> 0)]));
    for (const r of pins.values()) {
      const m = r.pin.match(/^P([A-E])(\d+)$/);
      if (!m || !v['GPIO' + m[1]]) continue;
      const [crl, crh, idr, odr] = v['GPIO' + m[1]];
      r.snapshot = { mode: regs.gpioPinMode(crl, crh, odr, +m[2]), level: (idr >>> +m[2]) & 1 };
    }
  }
  const hasCode = !!(src.code && src.code.files);
  const hasIoc = !!(src.ioc && (src.ioc.pins || []).length);
  for (const r of pins.values()) {
    const I = (level, msg, basis) => r.issues.push({ level, msg, basis });
    const devs = [...new Set(r.wiring.map((w) => norm(w.device)).filter(Boolean))];
    if (devs.length > 1) I('warning', `接线表里这个引脚接了多个器件：${r.wiring.map((w) => w.device).join('、')}`, ['接线表']);
    if (r.wiring.length && hasIoc && r.ioc && r.ioc.label && !devs.some((d) => norm(r.ioc.label).includes(d) || d.includes(norm(r.ioc.label)))) I('info', `CubeMX 里标签是「${r.ioc.label}」，接线表是「${r.wiring[0].device}」，请确认是不是同一个器件`, ['接线表', 'CubeMX']);
    if (r.wiring.length && hasCode && !r.code.length && !/调试器|晶振/.test(r.wiring[0].device) && !(r.ioc)) I('info', '接线表里有，但源码里没找到这个引脚的 GPIO 初始化（可能用了别的写法或还没写）', ['接线表', '源码']);
    if (!r.wiring.length && r.code.length) I('info', `代码初始化了这个引脚（${r.code[0].at}），但接线表里没有记录它接了什么`, ['源码', '接线表']);
    if (/^PA1[34]$/.test(r.pin) && r.code.some((c) => cls(c.mode) === 'out' || cls(c.mode) === 'in')) I('warning', `${r.pin} 是 SWD 调试脚，代码把它当普通 IO 用了：之后可能连不上调试器（需要按住复位再连接）`, ['源码']);
    // 期望模式（来自接线表里的器件引脚名）
    const exp = r.wiring.map((w) => expectedFor(w.device_pin, w.device)).find(Boolean);
    const codeCls = r.code.map((c) => cls(c.mode)).find(Boolean) || '';
    const iocCls = r.ioc ? cls(r.ioc.mode) : '';
    const snapCls = r.snapshot ? cls(r.snapshot.mode) : '';
    const okCls = (c) => exp && (c === exp.cls || (exp.alt || []).includes(c));
    if (exp && codeCls && !okCls(codeCls)) I('warning', `接的是 ${r.wiring[0].device}.${r.wiring[0].device_pin}（${exp.why}），代码里初始化成了${CLS_CN[codeCls]}`, ['接线表', '源码']);
    if (exp && iocCls && !okCls(iocCls)) I('warning', `接的是 ${r.wiring[0].device}.${r.wiring[0].device_pin}（${exp.why}），CubeMX 里配置成了${CLS_CN[iocCls]}`, ['接线表', 'CubeMX']);
    if (codeCls && iocCls && codeCls !== iocCls) I('warning', `代码是${CLS_CN[codeCls]}，CubeMX 是${CLS_CN[iocCls]}：可能改了代码没同步 .ioc，下次 CubeMX 生成代码会覆盖`, ['源码', 'CubeMX']);
    if (snapCls && codeCls && snapCls !== codeCls) {
      I(snapStale ? 'info' : 'error', `代码初始化为${CLS_CN[codeCls]}，但芯片里读到的是「${r.snapshot.mode}」` + (snapStale ? '（快照是旧代码时读的，请烧录后重新读取）' : '：可能芯片里运行的不是当前代码、程序没运行到初始化、或者初始化后又被改了'), ['源码', '寄存器快照']);
    }
    if (exp && snapCls && !okCls(snapCls) && !codeCls) I(snapStale ? 'info' : 'warning', `接的是 ${r.wiring[0].device}.${r.wiring[0].device_pin}，芯片里读到的是「${r.snapshot.mode}」（${exp.why}）`, ['接线表', '寄存器快照']);
    r.status = r.issues.some((i) => i.level === 'error') ? 'conflict' : r.issues.some((i) => i.level === 'warning') ? 'warning' : r.issues.length ? 'note' : 'consistent';
  }
  const rows = [...pins.values()].sort((a, b) => a.pin.localeCompare(b.pin, 'en', { numeric: true }));
  return {
    sources: {
      wiring: (src.wiring || []).length ? `${src.wiring.length} 条` : '没有接线表',
      ioc: hasIoc ? `${src.ioc.file || '.ioc'}（${src.ioc.pins.length} 个引脚）` : '没有 CubeMX 工程',
      code: hasCode ? `扫描了 ${src.code.files} 个源文件，找到 ${src.code.rows.length} 处 GPIO 初始化` : '没有扫描源码',
      snapshot: snap ? `${new Date(snap.at).toLocaleString('zh-CN')}（${snapStale ? '代码已改动，快照已过期' : '与当前代码一致'}）` : '没有寄存器快照',
    },
    snapshot_stale: snapStale,
    counts: { pins: rows.length, conflict: rows.filter((r) => r.status === 'conflict').length, warning: rows.filter((r) => r.status === 'warning').length, consistent: rows.filter((r) => r.status === 'consistent').length },
    rows,
    note: '只对比 GPIO 层面的引脚用途和模式。代码扫描只识别标准库 / HAL 的 GPIO_Init 写法，寄存器直接配置的写法识别不到。',
  };
}

module.exports = { check, cls, expectedFor, pinKey };
