'use strict';
/**
 * 开发 / 调试闭环的自动修复边界（任务书 010）。
 * 提示词里写了"最多自动修复 5 轮"，这里在程序里强制执行，不依赖模型自觉：
 *  - 每轮对话（一次用户消息）里编译失败最多 5 次，超过后本轮拒绝再编译，要求向用户说明；
 *  - 同样的错误连续 3 次没有变化，说明修复没有进展，立即停止；
 *  - 有些错误不是改代码能解决的（缺芯片库头文件、超出芯片容量、缺工具、芯片不支持），第一次出现就停下来问用户，
 *    不让模型去删代码、改芯片型号、关掉功能来"让编译通过"。
 * 硬件闭环（编译 → 下载 → 读串口验证 → 改代码 → 再下载）同样有边界：
 *  - 下载次数由用户按次数授权（permissions.js）；这里另设单轮上限 MAX_FLASH，防止授权次数给得很大时无止境地试；
 *  - 下载失败且原因是硬件 / 连接问题（没有调试器、连不上芯片、读保护、芯片型号不对、缺工具），第一次就停下来请用户检查，
 *    不能靠改代码解决，也不重复尝试；原因不明的下载失败连续 2 次也停止；
 *  - 运行结果验证（serial_test）连续 3 次得到同样的错误输出，说明改动没有效果，停止；
 *  - 下载成功不等于功能正常：必须用串口输出 / 测试结果验证，不能只凭下载成功就说"已修好"。
 */

const MAX_FAILED = 5;
const MAX_SAME = 3;
const MAX_FLASH = 6;
const HW_STOP = { no_probe: '没有检测到调试器', connect: '连接芯片失败', protected: '芯片处于读保护状态', target: '调试工具不认识这个芯片型号', wrong_target: '芯片和项目填写的型号不一致', driver: '调试器驱动不可用', busy: '调试器被其他软件占用', verify_failed: '写入或校验失败' };

/** 不应自动修复、需要用户决定的错误 */
const NEED_USER = [
  { re: /(stm32f10x|stm32f1xx_hal|stm32f4xx|core_cm3|misc|stm32f10x_\w+)\.h['"]?:?\s*No such file|fatal error: (stm32\w*|core_cm\d|system_stm32\w*)\.h/i, why: '缺少芯片厂商的库文件（标准库 / HAL）。需要用户把库加入工程或提供路径，不能靠删代码绕过' },
  { re: /(超出芯片容量|overflowed by|region .* overflowed)/i, why: '程序或内存超出芯片容量。需要用户决定裁剪功能、换优化等级还是换更大的芯片' },
  { re: /(只支持 STM32F1|不支持|unsupported_chip)/, why: '当前编译方式不支持这个芯片，需要用户换编译方式或确认型号' },
  { re: /(没有找到 arm-none-eabi-gcc|missing_deps|没有检测到 Keil|没有找到 Keil)/, why: '缺少编译工具，需要用户安装' },
  { re: /code size limit|L6050U/i, why: 'Keil 评估版有代码大小限制，需要用户决定' },
];

function signature(r) {
  const list = (r.diagnostics || []).filter((d) => d.severity === 'error').map((d) => `${d.file || ''}:${String(d.message || '').replace(/\d+/g, '#')}`);   // 不含行号：改动导致行号变化但错误相同，仍算没有进展
  const keil = Array.isArray(r.errors) ? r.errors.map((e) => typeof e === 'string' ? e : `${e.file || ''}:${e.line || ''}:${e.message || e.text || ''}`) : [];
  const all = [...list, ...keil].slice(0, 5).sort().join('|');
  return all || String(r.message || '').slice(0, 160);
}

function needUser(r) {
  const text = [r.message, r.need, ...(r.missing_deps || []), ...((r.diagnostics || []).map((d) => d.message)), r.raw_log || '', JSON.stringify(r.errors || '')].join('\n');
  for (const n of NEED_USER) if (n.re.test(text)) return n.why;
  return '';
}

class AutoFixGuard {
  constructor({ maxFailed = MAX_FAILED, maxSame = MAX_SAME, maxVerifySame = MAX_SAME } = {}) {
    this.maxFailed = maxFailed;
    this.maxSame = maxSame;
    this.maxVerifySame = maxVerifySame;   // 评测消融（关闭自动修复）时为 1，正常为 MAX_SAME
    this.reset();
  }
  reset() { this.failed = 0; this.same = 0; this.lastSig = ''; this.stopped = ''; this.builds = 0; this.flashes = 0; this.flashFails = 0; this.verifySame = 0; this.lastVerify = ''; this.verifyFails = 0; }

  /** 下载前调用 */
  beforeFlash() {
    if (this.stopped) return this.before();
    if (this.flashes >= MAX_FLASH) {
      this.stopped = `本轮已经下载 ${this.flashes} 次（单轮上限 ${MAX_FLASH} 次）`;
      return this.before();
    }
    return { allowed: true };
  }

  /** 下载后调用：返回附加到结果里的 loop 字段 */
  afterFlash(r) {
    const ok = r && r.ok === true;
    if (ok) {
      this.flashes++; this.flashFails = 0;
      return { flash_attempt: this.flashes, max_flash_per_turn: MAX_FLASH, ok: true, stop: false,
        instruction: '下载成功不等于功能正常。等程序运行 1–3 秒后用 serial_log（after_flash: true）或 serial_test 检查新程序的输出，并和验收条件对照。' };
    }
    this.flashFails++;
    const hw = r && (HW_STOP[r.reason] || ((r.missing_deps || []).length ? '缺少下载工具' : ''));
    if (hw) this.stopped = `${hw}：这是硬件或环境问题，改代码解决不了，需要用户检查`;
    else if (this.flashFails >= 2) this.stopped = '下载连续失败 2 次，原因不明';
    return { flash_attempt: this.flashes, ok: false, stop: !!this.stopped, reason: this.stopped || '',
      instruction: this.stopped
        ? '停止：不要再重试下载或修改代码。如实告诉用户下载失败的原因和需要检查的地方（调试器连接、供电、接线、驱动、是否被其他软件占用）。'
        : '可以检查后再尝试一次下载；再失败就停止并告诉用户。' };
  }

  /** 运行结果验证（serial_test）后调用 */
  afterVerify(r) {
    if (r && r.pass) { this.verifyFails = 0; this.verifySame = 0; this.lastVerify = ''; return { verify_ok: true, stop: false }; }
    this.verifyFails++;
    // 烧录后完全没有串口数据：先排查硬件（串口线、波特率、TX/RX、程序是否运行），连续 2 次就停下来问用户
    if (!((r && r.received) || []).length) {
      this.noData = (this.noData || 0) + 1;
      if (this.noData >= 2) this.stopped = '烧录后串口连续 2 次没有收到任何数据：需要检查串口线、波特率、TX/RX 接线，或确认程序已经运行';
      return { verify_ok: false, no_data: true, verify_fails: this.verifyFails, stop: !!this.stopped, reason: this.stopped || '',
        instruction: this.stopped ? '停止：请用户检查串口连接（USB 转串口是否插好、波特率、TX 接 RX）、目标板供电，以及程序是否卡在启动阶段，等用户反馈后再继续。不要靠改代码猜测。' : '没有收到数据：先确认串口已打开、波特率一致，可以等 1–3 秒再读一次；仍然没有就停下来请用户检查连接。' };
    }
    this.noData = 0;
    const sig = ((r && r.received) || []).slice(-5).join('|').replace(/\d+/g, '#') || (r && r.reason) || '';
    this.verifySame = sig && sig === this.lastVerify ? this.verifySame + 1 : 1;
    this.lastVerify = sig;
    if (this.verifySame >= this.maxVerifySame) this.stopped = `运行结果连续 ${this.verifySame} 次相同且不符合预期，修改没有效果`;
    return { verify_ok: false, verify_fails: this.verifyFails, same_result_in_a_row: this.verifySame, stop: !!this.stopped, reason: this.stopped || '',
      instruction: this.stopped
        ? '停止自动修复：把观察到的输出、已经尝试的修改和下一步建议告诉用户，等用户决定。'
        : '根据实际输出分析原因（代码、接线、配置）。如果是代码问题，可以修改后重新编译、下载、再验证；如果怀疑接线或硬件，停止并请用户检查，不要靠改代码掩盖。' };
  }

  /** 编译前调用：返回 { allowed, message } */
  before() {
    if (this.stopped) return { allowed: false, message: `本轮已停止自动修复：${this.stopped}。请把当前状况、已尝试的修改和需要用户决定的事情告诉用户，等用户回复后再继续。` };
    return { allowed: true };
  }

  /** 编译后调用：返回附加到工具结果里的 loop 字段 */
  after(r) {
    this.builds++;
    const ok = r && r.ok === true;
    if (ok) { this.failed = 0; this.same = 0; this.lastSig = ''; return { attempt: this.builds, ok: true }; }
    this.failed++;
    const sig = signature(r || {});
    this.same = sig && sig === this.lastSig ? this.same + 1 : 1;
    this.lastSig = sig;
    const why = needUser(r || {});
    if (why) this.stopped = why;
    else if (this.same >= this.maxSame) this.stopped = `同样的错误连续出现 ${this.same} 次，修改没有进展`;
    else if (this.failed >= this.maxFailed) this.stopped = `本轮已连续编译失败 ${this.failed} 次（上限 ${this.maxFailed} 次）`;
    return {
      attempt: this.builds, ok: false, failed_in_a_row: this.failed, max: this.maxFailed, same_error_in_a_row: this.same,
      stop: !!this.stopped, reason: this.stopped || '',
      instruction: this.stopped
        ? '停止自动修复：不要再改代码或重新编译。如实告诉用户失败原因、已经尝试过什么、需要用户提供或决定什么。不要为了编译通过而删除功能、注释掉报错代码或修改芯片型号。'
        : `可以根据报错修改后再编译（本轮还可以失败 ${this.maxFailed - this.failed} 次）。只修复报错指出的问题，不要删除功能来绕过错误。`,
    };
  }
}

module.exports = { AutoFixGuard, signature, needUser, MAX_FAILED, MAX_SAME, MAX_FLASH };
