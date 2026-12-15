'use strict';
/**
 * ST-Link 驱动检测与自动安装（任务书 18）。
 *
 * 分开报告四件事，不互相代替：
 *   1. 驱动包已准备：ST 官方签名驱动包 STSW-LINK009（WinUSB 版，含 stlink_winusb.inf / dpinst）已下载并校验；
 *   2. 设备已连接：按 VID 0483 + 已知 PID 精确识别探针，复合设备只看调试接口（MI_00），虚拟串口 / 存储接口不动；
 *   3. 驱动已绑定：调试接口绑定的服务是 WinUSB / libusbK / libusb0（OpenOCD 能用的用户态接口）；
 *   4. 烧录后端可访问：用 OpenOCD 实际打开探针（看到 "STLINK V..." 版本行才算），
 *      "打开成功但连不上芯片"归为接线 / 供电问题，不会因此重装驱动。
 *
 * 安装用 Windows 自带的 pnputil /add-driver <inf> /install（Windows 10 1607+ 文档化参数），失败时回退到驱动包自带的 dpinst（/SW /SE /SA）。
 * 两者都需要管理员权限：通过 PowerShell Start-Process -Verb RunAs 弹出正常的 UAC 提示；用户取消记为"未完成"，可以重试。
 * 不模拟点击 Zadig，不绕过 UAC / 驱动签名，不批量绑定无关 USB 设备，不擅自重启电脑。
 * 驱动包来源：ST 官网需要登录并同意许可才能下载，ZCraft 不内置；由管理员在后台组件清单登记（服务器计算校验值），或用户指定本机路径。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

// ST-Link 各代的 PID（ST 官方驱动 inf 中列出的）：V1 3744、V2 3748、V2-1 374B / 3752、V3 374D 374E 374F 3753 3754、V3PWR 3757
const PIDS = { '3744': 'ST-Link V1', '3748': 'ST-Link V2', '374B': 'ST-Link V2-1', '3752': 'ST-Link V2-1', '374A': 'ST-Link V2-1', '374D': 'ST-Link V3', '374E': 'ST-Link V3', '374F': 'ST-Link V3', '3753': 'ST-Link V3', '3754': 'ST-Link V3', '3757': 'ST-Link V3PWR' };
const OK_SERVICES = /^(winusb|libusbk|libusb0|libusb-win32)$/i;

/** 解析 PowerShell 输出的设备列表（JSON），只保留 ST-Link 的调试接口 */
function parseDevices(json) {
  let arr = [];
  try { arr = JSON.parse(json || '[]'); } catch { return []; }
  if (!Array.isArray(arr)) arr = [arr];
  const out = [];
  for (const d of arr) {
    const id = String(d.InstanceId || '');
    const m = id.match(/^USB\\VID_0483&PID_([0-9A-F]{4})(?:&MI_([0-9A-F]{2}))?\\/i);
    if (!m) continue;
    const pid = m[1].toUpperCase();
    if (!PIDS[pid]) continue;
    const mi = m[2] || '';
    // 复合设备：父设备（没有 MI）只是容器；调试接口是 MI_00。其他接口（虚拟串口 / 存储）不处理
    const composite = arr.some((x) => new RegExp(`^USB\\\\VID_0483&PID_${pid}&MI_`, 'i').test(String(x.InstanceId || '')));
    if (composite && mi !== '00') continue;
    const service = String(d.Service || '');
    const status = String(d.Status || '');
    let state, text;
    if (!service || /error|unknown|degraded/i.test(status) && !service) { state = 'driver_missing'; text = '没有安装驱动'; }
    else if (!OK_SERVICES.test(service)) { state = 'driver_incompatible'; text = `当前驱动（${service}）烧录工具不能直接使用，需要更新为 ST 官方 WinUSB 驱动`; }
    else if (!/^ok$/i.test(status)) { state = 'driver_error'; text = `驱动已安装但设备状态异常（${status}），可以重新插拔后再检查`; }
    else { state = 'driver_bound'; text = `驱动正常（${service}${d.DriverVersion ? ' ' + d.DriverVersion : ''}）`; }
    out.push({ instance_id: id, name: d.FriendlyName || PIDS[pid], model: PIDS[pid], vidpid: `0483:${pid}`, mi, service, status, driver_version: d.DriverVersion || '', inf: d.InfName || '', state, state_text: text });
  }
  return out;
}

/** 解析 OpenOCD 打开探针的输出：能打开探针 / 打开失败（驱动或占用）/ 探针正常但连不上芯片 */
function parseOpenocdProbe(text) {
  const t = String(text || '');
  const ver = (t.match(/STLINK (V\S+)/) || [])[1];
  if (/LIBUSB_ERROR_ACCESS|LIBUSB_ERROR_BUSY|resource busy/i.test(t)) return { opened: false, reason: 'busy', text: '调试器被其他软件占用（例如 Keil、STM32CubeProgrammer），请先关闭它们' };
  if (/LIBUSB_ERROR_NOT_SUPPORTED|LIBUSB_ERROR_NOT_FOUND/i.test(t)) return { opened: false, reason: 'driver', text: '调试器的驱动不是烧录工具能使用的类型（需要 WinUSB 驱动）' };
  if (!ver && /open failed|No ST-?LINK|unable to open/i.test(t)) return { opened: false, reason: 'not_found', text: '烧录工具没有找到可用的 ST-Link（未连接，或驱动不可用）' };
  if (ver && /(unable to connect to the target|init mode failed|Error connecting DP|target voltage may be too low)/i.test(t)) return { opened: true, version: ver, target: false, reason: 'target', text: `调试器正常（${ver}），但连不上芯片：检查 SWDIO / SWCLK / GND / 3.3V 接线和目标板供电` };
  if (ver) return { opened: true, version: ver, target: /Cortex-M|cortex_m|stm32f1x\.cpu/i.test(t) ? true : null, text: `烧录工具可以打开调试器（${ver}）` };
  return { opened: false, reason: 'unknown', text: '无法判断调试器状态' };
}

/** pnputil 返回码：0 成功，3010 需要重启，259 没有更新（已经是最新）；其他为失败 */
function interpretPnputil(code, out) {
  if (code === 0) return { ok: true, reboot: false };
  if (code === 3010) return { ok: true, reboot: true };
  if (code === 259) return { ok: true, reboot: false, note: '驱动已是最新，设备没有需要更新的' };
  if (code === 1223 || /cancel/i.test(out || '')) return { ok: false, reason: 'uac_cancelled', text: '你取消了管理员授权，驱动没有安装' };
  if (code === 5) return { ok: false, reason: 'access_denied', text: '没有管理员权限（或系统策略禁止安装驱动）' };
  return { ok: false, reason: 'failed', text: `驱动安装失败（返回码 ${code}）` };
}

/** dpinst 返回码 0xWWXXYYZZ：WW 0x80 有失败、0x40 需要重启；ZZ 安装到设备的数量 */
function interpretDpinst(code) {
  const c = Number(code) >>> 0;
  const failed = (c >>> 24) & 0x80, reboot = (c >>> 24) & 0x40, installed = c & 0xff, staged = (c >>> 8) & 0xff;
  if (failed) return { ok: false, reason: 'failed', text: `驱动安装有失败项（dpinst 返回 0x${c.toString(16)}）` };
  return { ok: true, reboot: !!reboot, installed, staged };
}

class StlinkDriver {
  constructor({ platform = process.platform, run = null, findPackage = async () => null, openocd = async () => '', log = () => {} } = {}) {
    this.platform = platform;
    this.findPackage = findPackage;   // 返回驱动包目录（含 stlink_winusb.inf 或 dpinst_amd64.exe），没有返回 null
    this.openocd = openocd;
    this.log = log;
    this.run = run || ((cmd, args, opt = {}) => new Promise((resolve) => {
      execFile(cmd, args, { timeout: opt.timeout || 60000, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, (err, out, er) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out: String(out || ''), err: String(er || '') }));
    }));
  }

  async enumerate() {
    const ps = "Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match '^USB\\\\VID_0483&PID_' } | ForEach-Object { $s = (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName DEVPKEY_Device_Service -ErrorAction SilentlyContinue).Data; $v = (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName DEVPKEY_Device_DriverVersion -ErrorAction SilentlyContinue).Data; $i = (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName DEVPKEY_Device_DriverInfPath -ErrorAction SilentlyContinue).Data; [pscustomobject]@{ InstanceId = $_.InstanceId; FriendlyName = $_.FriendlyName; Status = $_.Status; Service = $s; DriverVersion = $v; InfName = $i } } | ConvertTo-Json -Compress";
    const r = await this.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 30000 });
    if (r.code !== 0 && !r.out.trim()) return { ok: false, error: '无法查询 USB 设备：' + (r.err || r.code) };
    return { ok: true, devices: parseDevices(r.out.trim() || '[]') };
  }

  async probeBackend() {
    const exe = await this.openocd();
    if (!exe) return { opened: false, reason: 'no_backend', text: '烧录工具 OpenOCD 没有安装（在"内置编译与烧录环境"里修复）' };
    const r = await this.run(exe, ['-f', 'interface/stlink.cfg', '-f', 'target/stm32f1x.cfg', '-c', 'init', '-c', 'shutdown'], { timeout: 20000 });
    return { ...parseOpenocdProbe(r.out + '\n' + r.err), raw: (r.out + r.err).slice(-1500) };
  }

  /** 真实状态（不做任何修改） */
  async status() {
    if (this.platform !== 'win32') return { platform: this.platform, items: [], package: null, note: '调试器驱动只在 Windows 上需要安装' };
    const pkg = await this.findPackage().catch(() => null);
    const en = await this.enumerate();
    const items = en.ok ? en.devices : [];
    let backend = null;
    if (items.some((x) => x.state === 'driver_bound')) backend = await this.probeBackend();
    for (const it of items) it.backend_ok = it.state === 'driver_bound' && !!(backend && backend.opened);
    return {
      platform: 'win32', items, enumerate_error: en.ok ? '' : en.error, backend,
      package: pkg ? { ready: true, dir: pkg, text: '已准备（ST 官方签名驱动包）' } : { ready: false, text: '未准备：需要管理员在后台登记 ST 官方驱动包 STSW-LINK009，或在开发环境中心指定本机已下载的驱动包' },
    };
  }

  /**
   * 修复：没有设备时只报告，不算失败；驱动正常且后端能打开时不改动；
   * 驱动缺失 / 不兼容时用官方驱动包安装（需要 confirmed：替换已有的非 ST 驱动前必须得到用户确认）。
   */
  async repair({ confirmed = false } = {}) {
    const st = await this.status();
    if (st.platform !== 'win32') return { result: 'not_needed', ...st };
    if (st.enumerate_error) return { result: 'unknown', message: st.enumerate_error, ...st };
    if (!st.items.length) return { result: 'no_device', message: '没有检测到插着的 ST-Link。插上调试器后再点"检查并修复"（驱动包可以先准备好）', ...st };
    const need = st.items.filter((x) => x.state === 'driver_missing' || x.state === 'driver_incompatible');
    if (!need.length) {
      if (st.backend && st.backend.opened) return { result: 'ready', message: st.backend.target === false ? st.backend.text : '驱动正常，烧录工具可以打开调试器', ...st };
      if (st.items.some((x) => x.state === 'driver_error')) return { result: 'replug', message: '驱动已安装但设备状态异常：请拔下 ST-Link 重新插上，然后再检查', ...st };
      return { result: 'backend_failed', message: st.backend ? st.backend.text : '烧录工具无法打开调试器', ...st };
    }
    if (!st.package.ready) return { result: 'package_unavailable', message: st.package.text, ...st };
    const replacing = need.filter((x) => x.state === 'driver_incompatible');
    if (replacing.length && !confirmed) {
      return { result: 'need_confirm', message: `将把 ${replacing.map((x) => x.name).join('、')} 当前的驱动（${replacing.map((x) => x.service).join('、')}）更新为 ST 官方 WinUSB 驱动。Keil、STM32CubeProgrammer 也使用这个官方驱动；之前用 Zadig 等工具装过别的驱动时，可以在设备管理器"回退驱动程序"恢复（原驱动信息：${replacing.map((x) => x.inf || '未知').join('、')}）。`, ...st };
    }
    const inst = await this.install(st.package.dir);
    if (!inst.ok) return { result: 'install_failed', message: inst.text, install: inst, ...st };
    const after = await this.status();
    const still = after.items.filter((x) => x.state !== 'driver_bound');
    if (still.length) return { result: inst.reboot ? 'reboot' : 'replug', message: inst.reboot ? '驱动已安装，需要重启电脑后生效（ZCraft 不会自动重启）' : '驱动已安装：请拔下 ST-Link 重新插上，然后再点"检查"确认', install: inst, ...after };
    if (after.backend && after.backend.opened) return { result: 'ready', message: '驱动已安装，烧录工具可以打开调试器', install: inst, ...after };
    return { result: 'backend_failed', message: after.backend ? after.backend.text : '驱动已绑定，但烧录工具仍无法打开调试器', install: inst, ...after };
  }

  /** 以管理员身份安装驱动包（弹出 UAC）；pnputil 优先，dpinst 备用 */
  async install(dir) {
    const inf = ['stlink_winusb.inf', 'stlink_dbg_winusb.inf'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
    const dp = ['dpinst_amd64.exe', 'dpinst_x86.exe'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
    const elevated = async (exe, args) => {
      // Start-Process -Verb RunAs：Windows 正常的管理员授权提示；-PassThru + -Wait 取得退出码
      const ps = `try { $p = Start-Process -FilePath '${exe.replace(/'/g, "''")}' -ArgumentList '${args.replace(/'/g, "''")}' -Verb RunAs -Wait -PassThru -WindowStyle Hidden; exit $p.ExitCode } catch { if ($_.Exception.NativeErrorCode -eq 1223) { exit 1223 } else { exit 5 } }`;
      return this.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 10 * 60 * 1000 });
    };
    if (inf) {
      const r = await elevated(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'pnputil.exe'), `/add-driver "${inf}" /install`);
      const i = interpretPnputil(r.code, r.out + r.err);
      this.log(`pnputil 返回 ${r.code}`);
      if (i.ok || i.reason === 'uac_cancelled' || !dp) return { ...i, via: 'pnputil' };
    }
    if (dp) {
      const r = await elevated(dp, '/SW /SE /SA');
      if (r.code === 1223 || r.code === 5) return { ...interpretPnputil(r.code, ''), via: 'dpinst' };
      return { ...interpretDpinst(r.code), via: 'dpinst' };
    }
    return { ok: false, reason: 'bad_package', text: '驱动包里没有找到 stlink_winusb.inf 或 dpinst，可能不是 STSW-LINK009' };
  }
}

module.exports = { StlinkDriver, parseDevices, parseOpenocdProbe, interpretPnputil, interpretDpinst, PIDS };
