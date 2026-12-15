'use strict';
/**
 * 资源锁（研发总指令 V2.1 第 3.3 节）
 *   write:<项目ID>  同一项目的工程写入（改文件、执行命令、编译、安装驱动）按项目串行
 *   hw              硬件（烧录、串口发送 / 测试、读寄存器）全局互斥，避免两个对话同时操作一块板子
 * 锁只在主进程内存中：ZCraft 是单实例程序，进程崩溃时锁自然消失；
 * 对话结束、停止、出错时由引擎调用 releaseOwner 释放该对话持有的全部锁。
 * 不依赖 Electron，便于单元测试。
 */
class LockManager {
  constructor() {
    this.held = new Map();    // key -> { owner, label, at }
    this.waiters = new Map(); // key -> [{ owner, resolve, label, at }]
    this.onChange = null;     // () => void，用于通知界面
  }

  status() {
    const out = [];
    for (const [key, h] of this.held) out.push({ key, owner: h.owner, label: h.label, at: h.at, waiting: (this.waiters.get(key) || []).map((w) => ({ owner: w.owner, label: w.label, at: w.at })) });
    return out;
  }

  holder(key) { return this.held.get(key) || null; }

  /**
   * 获取锁。已由同一 owner 持有时直接返回。
   * 返回 { waited, holderBefore }；signal 中止时抛出 { code: 'aborted' }。
   */
  async acquire(key, owner, { label = '', signal = null, onWait = null } = {}) {
    const h = this.held.get(key);
    if (!h) {
      this.held.set(key, { owner, label, at: Date.now() });
      this.changed();
      return { waited: false };
    }
    if (h.owner === owner) return { waited: false };
    if (onWait) { try { onWait(h); } catch { /* ignore */ } }
    const holderBefore = { ...h };
    await new Promise((resolve, reject) => {
      const w = { owner, label, at: Date.now(), resolve };
      const list = this.waiters.get(key) || [];
      list.push(w);
      this.waiters.set(key, list);
      this.changed();
      if (signal) {
        const abort = () => {
          const l = this.waiters.get(key) || [];
          const i = l.indexOf(w);
          if (i >= 0) l.splice(i, 1);
          this.changed();
          const e = new Error('已取消等待');
          e.code = 'aborted';
          reject(e);
        };
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      }
    });
    return { waited: true, holderBefore };
  }

  release(key, owner) {
    const h = this.held.get(key);
    if (!h || h.owner !== owner) return false;
    this.held.delete(key);
    const list = this.waiters.get(key) || [];
    const next = list.shift();
    if (!list.length) this.waiters.delete(key);
    if (next) {
      this.held.set(key, { owner: next.owner, label: next.label, at: Date.now() });
      next.resolve();
    }
    this.changed();
    return true;
  }

  /** 释放某个对话持有的全部锁，并移除它的等待（对话结束 / 停止 / 崩溃恢复时调用） */
  releaseOwner(owner) {
    for (const [key, list] of this.waiters) {
      const keep = list.filter((w) => w.owner !== owner);
      if (keep.length) this.waiters.set(key, keep); else this.waiters.delete(key);
    }
    for (const [key, h] of [...this.held]) if (h.owner === owner) this.release(key, owner);
    this.changed();
  }

  changed() { if (this.onChange) { try { this.onChange(this.status()); } catch { /* ignore */ } } }
}

/** 工具 → 需要的锁 */
const WRITE_TOOLS = /^(Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|mcp__zcraft__keil_build|mcp__zcraft__gcc_build|mcp__zcraft__driver_install)$/;
const HW_TOOLS = /^mcp__zcraft__(keil_flash|gcc_flash|serial_send|serial_test|register_snapshot|run_saved_tests|debug_start|debug_control|debug_inspect|debug_stop|rtt_log)$/;
function locksFor(toolName, projectId) {
  const keys = [];
  if (projectId && WRITE_TOOLS.test(toolName)) keys.push('write:' + projectId);
  if (HW_TOOLS.test(toolName)) keys.push('hw');
  if ((toolName === 'mcp__zcraft__keil_flash' || toolName === 'mcp__zcraft__gcc_flash') && projectId) keys.unshift('write:' + projectId); // 烧录时工程不能被另一个对话改动
  return keys;
}

module.exports = { LockManager, locksFor };
