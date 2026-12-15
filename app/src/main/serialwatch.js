'use strict';
/**
 * 串口异常监测（总指令 6.9）
 * 只根据实际收到的数据做规则判断，给出"可能原因"和下一步，不下结论。
 * 同一类异常 30 秒内只提示一次，避免刷屏。
 */
const RULES_TEXT = [
  { type: 'hardfault', re: /hard\s*fault|HardFault_Handler|\bHFSR\b|\bCFSR\b/i, level: 'error', title: '程序进入了 HardFault',
    detail: '常见原因：数组越界或野指针、栈溢出（局部大数组）、在中断里做了耗时操作、调用了没初始化的外设。可以在「诊断」页读取故障寄存器（CFSR/HFSR）定位类型。' },
  { type: 'assert', re: /assert(?:ion)?[_ ]failed|Error_Handler|Wrong parameters value/i, level: 'error', title: '程序报告了断言失败 / 错误处理',
    detail: '库函数检查到参数不合法（例如引脚号、波特率参数写错），或 HAL 初始化返回错误后进入 Error_Handler。看输出里的文件名和行号，或让 AI 检查对应的初始化代码。' },
  { type: 'stack', re: /stack overflow|stack_overflow/i, level: 'error', title: '程序报告栈溢出',
    detail: '把大的局部数组改成全局或 static，或者在启动文件里调大 Stack_Size。' },
];

class SerialWatch {
  constructor() {
    this.reset();
  }

  reset(info = {}) {
    this.info = info;
    this.openedAt = Date.now();
    this.window = [];       // 最近 2 秒的字节统计
    this.firstLines = [];   // 静默后出现的第一行（用于判断反复复位）
    this.lastDataAt = 0;
    this.last = {};         // 每类异常上次提示时间
    this.list = [];
    this.gotAny = false;
  }

  emit(now, a) {
    if (this.last[a.type] && now - this.last[a.type] < 30000) return null;
    this.last[a.type] = now;
    const item = { ...a, at: now, baud: this.info.baud || null };
    this.list.push(item);
    if (this.list.length > 50) this.list.shift();
    return item;
  }

  /** 输入一块原始数据，返回新产生的异常 */
  feedBytes(buf, now = Date.now()) {
    const out = [];
    const quietBefore = this.lastDataAt ? now - this.lastDataAt : Infinity;
    this.lastDataAt = now;
    this.gotAny = true;
    let bad = 0;
    let zero = 0;
    let ff = 0;
    for (const b of buf) {
      if (b === 0) zero++;
      else if (b === 0xff) ff++;
      // 可打印 ASCII、换行、制表符、UTF-8 多字节都算"正常"
      if (!((b >= 0x20 && b < 0x7f) || b === 0x0a || b === 0x0d || b === 0x09 || b >= 0x80)) bad++;
    }
    // UTF-8 合法性：把非法 UTF-8 序列也算作乱码
    const txt = Buffer.from(buf).toString('utf8');
    const repl = (txt.match(/�/g) || []).length;
    this.window.push({ t: now, n: buf.length, bad: bad + repl, zero, ff });
    this.window = this.window.filter((w) => now - w.t < 2000);
    const tot = this.window.reduce((a, w) => a + w.n, 0);
    const badTot = this.window.reduce((a, w) => a + w.bad, 0);
    const zf = this.window.reduce((a, w) => a + w.zero + w.ff, 0);
    if (tot >= 32 && zf / tot > 0.6) {
      const a = this.emit(now, { type: 'zero_ff', level: 'warning', title: '收到大量 0x00 / 0xFF',
        detail: '通常是接线或电平问题：TX/RX 接反或悬空、没有共地、3.3V 与 5V 电平不匹配，也可能是波特率相差很大。先确认 GND 相连、TX 接 RX。' });
      if (a) out.push(a);
    } else if (tot >= 32 && badTot / tot > 0.3) {
      const a = this.emit(now, { type: 'garbled', level: 'warning', title: '疑似乱码（波特率可能不匹配）',
        detail: `当前波特率 ${this.info.baud || '未知'}。请确认和程序里设置的一致；如果一致仍是乱码，检查外部晶振频率（HSE_VALUE）是否和板子上的晶振相同，以及数据位 / 校验位设置。`, sample: txt.slice(0, 80) });
      if (a) out.push(a);
    }
    if (quietBefore > 800) this.pendingFirst = true;
    return out;
  }

  /** 输入完整的一行文本 */
  feedLine(line, now = Date.now()) {
    const out = [];
    for (const r of RULES_TEXT) {
      if (r.re.test(line)) {
        const a = this.emit(now, { type: r.type, level: r.level, title: r.title, detail: r.detail, sample: line.slice(0, 160) });
        if (a) out.push(a);
      }
    }
    // 反复复位：静默后出现的第一行在 15 秒内重复出现 3 次以上
    if (this.pendingFirst && line.trim()) {
      this.pendingFirst = false;
      const key = line.trim().slice(0, 60);
      this.firstLines.push({ t: now, key });
      this.firstLines = this.firstLines.filter((x) => now - x.t < 15000);
      const n = this.firstLines.filter((x) => x.key === key).length;
      if (n >= 3) {
        const a = this.emit(now, { type: 'reset_loop', level: 'error', title: '疑似反复复位',
          detail: `"${key}" 在 15 秒内出现了 ${n} 次，像是程序启动后又重启。常见原因：看门狗没有喂狗、HardFault 后复位、供电不足（电机、舵机、蜂鸣器抢电）、复位引脚接触不良。`, sample: key });
        if (a) out.push(a);
      }
    }
    return out;
  }

  /** 定时检查：打开后长时间没有数据 */
  tick(now = Date.now(), open = true) {
    if (!open || this.gotAny) return [];
    if (now - this.openedAt >= 5000) {
      const a = this.emit(now, { type: 'silence', level: 'info', title: '打开串口后 5 秒没有收到数据',
        detail: '如果程序应该一上电就打印：检查 TX/RX 是否交叉连接、GND 是否相连、选的串口号对不对、程序是否已经下载并运行（可以按一下复位键）。有些程序要收到指令才回复，这种情况可以忽略。' });
      return a ? [a] : [];
    }
    return [];
  }
}

module.exports = { SerialWatch };
