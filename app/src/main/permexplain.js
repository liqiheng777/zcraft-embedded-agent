'use strict';
/**
 * 1.30.1：授权卡片的大白话说明。
 * 用户看到的是"要做什么、为什么、有什么影响"，而不是工具参数 JSON。
 * 返回 { title, what, impact, risk, details }：
 *   title  —— 卡片标题（一句话，做什么）
 *   what   —— 一两句解释（对谁做、做完会怎样）
 *   impact —— 影响 / 能不能撤销（可选）
 *   risk   —— 'low' | 'normal' | 'high'（删除、烧录、git 回退等标 high，界面上用醒目颜色）
 *   details—— 折叠起来的具体内容：[{ label, text, kind: 'text' | 'code' | 'diff' }]（默认不展开）
 */
const path = require('path');

const hasCjk = (s) => /[一-鿿]/.test(String(s || ''));
const short = (s, n = 60) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const base = (p) => (p ? path.basename(String(p).replace(/\\/g, '/')) : '');
const lines = (s) => (s ? String(s).replace(/\n$/, '').split('\n').length : 0);   // 末尾的换行不算一行
const quoteStrip = (s) => String(s || '').replace(/^["']|["']$/g, '');

/** 一步命令 → { title（短）, what（一句话）, risk } */
function onePart(first) {
  const w = first.trim().split(/\s+/);
  const exe = base(quoteStrip(w[0])).toLowerCase().replace(/\.exe$/, '');
  const args = w.slice(1).filter((a) => !/^-/.test(a)).map(quoteStrip);
  const names = (n = 3) => args.slice(0, n).map(base).join('、') + (args.length > n ? ` 等 ${args.length} 个` : '');
  const R = (title, what, risk = 'normal') => ({ title, what, risk });
  if (/^(rm|del|erase|rmdir|rd|remove-item|unlink|shred)$/.test(exe)) { const t = /-r|\/s|-recurse/i.test(first) ? '文件夹' : '文件'; return R(`删除${t}`, `删除${t}：${names() || '（见命令）'}`, 'high'); }
  if (/^(mkdir|md|new-item)$/.test(exe)) return R('新建文件夹', `新建文件夹：${names()}`, 'low');
  if (/^(cp|copy|xcopy|robocopy|copy-item)$/.test(exe)) return R('复制文件', `复制文件：${names(2)}`, 'normal');
  if (/^(mv|move|ren|rename|move-item|rename-item)$/.test(exe)) return R('移动 / 改名文件', `移动或改名：${names(2)}`, 'normal');
  if (exe === 'git') {
    const sub = (args[0] || '').toLowerCase();
    if (/^(reset|clean|checkout|restore|rebase)$/.test(sub) && /--hard|\s-f|clean|restore|checkout\s+(--|\.)/.test(first)) return R('用 git 恢复旧版本', '用 git 把文件恢复到以前的版本：没存进版本记录的改动会丢掉', 'high');
    if (sub === 'push') return R('推送代码到远程仓库', '把代码推送到远程仓库（别人能看到）', 'high');
    if (sub === 'commit') return R('保存一个 git 版本', '把当前改动存进 git 版本记录', 'normal');
    if (sub === 'clone') return R('下载代码仓库', '从网上下载一个代码仓库', 'normal');
    if (/^(status|log|diff|show|branch)$/.test(sub)) return R('查看 git 记录', '查看 git 版本记录（只读）', 'low');
    return R('git 操作', `执行 git 操作：${sub || '（见命令）'}`, 'normal');
  }
  if (/^(make|cmake|ninja|mingw32-make|scons|msbuild|uv4|uvision)$/.test(exe) || /gcc$|g\+\+$|^cc$|^clang|^sdcc$|^armcc$|^iccarm$/.test(exe)) return R('编译程序', '编译程序，生成的文件放在工程的编译输出目录', 'low');
  if (/objcopy$|^fromelf$|^hex2bin|^srec_cat$/.test(exe)) return R('转换固件格式', '转换固件文件格式（例如 elf → bin / hex）', 'low');
  if (/^(openocd|st-flash|st-link_cli|stm32_programmer_cli|pyocd|jlink|jlinkexe|stcgal|avrdude|esptool(\.py)?)$/.test(exe)) return R('下载程序到芯片', '把程序下载到芯片：会擦掉芯片里原来的程序', 'high');
  if (/^(pip|pip3|npm|pnpm|yarn|apt|apt-get|brew|choco|winget|conda)$/.test(exe) && /install|add/.test(first)) return R('安装软件包', `安装软件包：${args.filter((x) => !/^(install|add)$/.test(x)).slice(0, 3).join('、') || '（见命令）'}`, 'normal');
  if (/^(curl|wget|invoke-webrequest|iwr)$/.test(exe)) return R('从网上下载文件', '从网上下载文件', 'normal');
  if (/^(python|python3|py|node|bash|sh|pwsh|powershell)$/.test(exe)) return R('运行脚本', args[0] ? `运行脚本 ${base(args[0])}` : '运行一段脚本', 'normal');
  if (/^(ls|dir|cat|type|head|tail|grep|findstr|find|get-childitem|get-content|tree|wc|stat|where|which|echo|pwd|cd|set-location)$/.test(exe)) return R('查看文件', '查看文件或目录（只读，不改东西）', 'low');
  if (/^(taskkill|kill|pkill|stop-process)$/.test(exe)) return R('结束一个程序', '结束一个正在运行的程序', 'high');
  if (/^(chmod|attrib|icacls)$/.test(exe)) return R('修改文件权限', '修改文件权限 / 属性', 'normal');
  if (/^(tar|zip|unzip|7z|expand-archive|compress-archive)$/.test(exe)) return R('压缩或解压文件', '压缩或解压文件', 'normal');
  return R(`运行程序 ${exe}`, `运行程序 ${exe || '（见命令）'}`, 'normal');
}

/** 把一条（可能是好几步连起来的）命令翻成大白话：每一步都看，挑风险最高的一步作为标题，其余列出来 */
function describeCommand(cmd) {
  const full = String(cmd || '').trim();
  const c = full.replace(/^(\w+=\S+\s+)+/, '');
  const parts = c.split(/\s*(?:&&|\|\||;|\n|\|)\s*/).map((x) => x.trim()).filter(Boolean);
  const ds = parts.map(onePart);
  const real = ds.filter((d) => d.title !== '查看文件' || ds.length === 1);   // cd / ls 这类不单独说
  const list = real.length ? real : ds;
  const rank = { high: 2, normal: 1, low: 0 };
  const main = list.reduce((m, d) => (rank[d.risk] > rank[m.risk] ? d : m), list[0] || { title: '执行命令', what: '执行命令', risk: 'normal' });
  const others = list.filter((d) => d !== main && d.what !== main.what).map((d) => d.what);
  return {
    title: main.title,
    what: main.what + (others.length ? `；另外还会：${[...new Set(others)].slice(0, 3).join('；')}` : ''),
    risk: main.risk,
    steps: parts.length,
  };
}

function diffStat(oldS, newS) {
  const a = String(oldS || '').split('\n'), b = String(newS || '').split('\n');
  const sa = new Set(a), sb = new Set(b);
  return { add: b.filter((x) => !sa.has(x)).length, del: a.filter((x) => !sb.has(x)).length };
}

const SERIAL = (s) => { const t = String(s || ''); return /[\x00-\x08\x0e-\x1f]/.test(t) ? `${t.length} 字节的二进制数据` : `“${short(t, 40)}”`; };

/**
 * name：工具名；input：原始参数；sum：summarizeInput 的结果（含 MCP 工具已有的 command / description）
 */
function explain(name, input, { cwd = '', sum = {}, label = '' } = {}) {
  input = input || {};
  const rel = (p) => { if (!p) return ''; try { const r = path.relative(cwd, p); return r && !r.startsWith('..') ? r.replace(/\\/g, '/') : String(p); } catch { return String(p); } };
  const undo = '改之前会自动保存检查点，不满意可以一键撤销。';
  switch (name) {
    case 'Write': {
      const f = rel(input.file_path);
      return { title: `新建或覆盖文件 ${base(f)}`, what: `AI 要把内容写进 ${f}（${lines(input.content)} 行）。文件已经存在的话会被整个替换。`, impact: undo, risk: 'normal', details: [{ label: '查看要写入的内容', kind: 'diff', old: '', new: String(input.content || '').slice(0, 20000) }] };
    }
    case 'Edit': {
      const f = rel(input.file_path); const d = diffStat(input.old_string, input.new_string);
      return { title: `修改文件 ${base(f)}`, what: `AI 要改 ${f} 里的一处代码（新增 ${d.add} 行、删掉 ${d.del} 行）${input.replace_all ? '，文件里相同的地方全部替换' : ''}。`, impact: undo, risk: 'normal', details: [{ label: '查看改动', kind: 'diff', old: String(input.old_string || '').slice(0, 8000), new: String(input.new_string || '').slice(0, 8000) }] };
    }
    case 'MultiEdit': {
      const f = rel(input.file_path); const es = input.edits || [];
      return { title: `修改文件 ${base(f)}`, what: `AI 要改 ${f} 里的 ${es.length} 处代码。`, impact: undo, risk: 'normal', details: es.slice(0, 10).map((e, i) => ({ label: `查看第 ${i + 1} 处改动`, kind: 'diff', old: String(e.old_string || '').slice(0, 3000), new: String(e.new_string || '').slice(0, 3000) })) };
    }
    case 'NotebookEdit': return { title: `修改笔记本 ${base(rel(input.notebook_path))}`, what: `AI 要改 ${rel(input.notebook_path)} 里的一个单元格。`, impact: undo, risk: 'normal', details: [] };
    case 'Bash': case 'PowerShell': {
      const d = describeCommand(input.command);
      const ai = hasCjk(input.description) ? short(input.description, 120) : '';
      return {
        title: `执行命令：${d.title}`,
        what: `${d.what}。${ai ? `AI 的说明：${ai}` : ''}`,
        impact: d.risk === 'high' ? '这一步改动比较大，确认没问题再允许。' : '命令在工程文件夹里执行，删除系统文件之类的危险命令会被直接拦截。',
        risk: d.risk,
        details: [{ label: '查看要执行的命令', kind: 'code', text: String(input.command || '') }].concat(input.description && !ai ? [{ label: 'AI 写的英文说明', kind: 'text', text: String(input.description) }] : []),
      };
    }
    case 'WebFetch': return { title: '打开一个网页', what: `AI 要读取网页 ${short(input.url, 80)} 的内容（只读）。`, impact: '', risk: 'low', details: [] };
    case 'mcp__zcraft__keil_flash': case 'mcp__zcraft__gcc_flash': case 'mcp__zcraft__c51_flash': case 'mcp__zcraft__arduino_upload':
      return { title: label || '下载程序到芯片', what: '把刚编译好的程序下载到你的板子上，下载完板子会重新启动、运行新程序。', impact: '会擦掉芯片里原来的程序。下载前请确认板子已经接好、不在驱动电机等危险设备。', risk: 'high', details: sumDetails(sum) };
    case 'mcp__zcraft__serial_send':
      return { title: '通过串口给设备发数据', what: `AI 要往串口发送 ${input.hex ? `${String(input.data || '').replace(/\s+/g, '').length / 2} 字节的十六进制数据` : SERIAL(input.data)}，设备会按收到的指令动作（例如开关灯、改参数）。`, impact: '如果设备连着电机、继电器等，确认这条指令是安全的。', risk: 'normal', details: input.hex ? [{ label: '查看要发送的数据', kind: 'code', text: String(input.data || '') }] : [] };
    case 'mcp__zcraft__serial_test':
      return { title: `串口测试${input.title ? `：${short(input.title, 30)}` : ''}`, what: `${input.send ? `AI 要通过串口给设备发 ${input.hex ? '一段十六进制数据' : SERIAL(input.send)}，然后看` : 'AI 不发送数据，只等着看'}设备是不是${input.send ? '回复' : '输出'}${input.expect ? ` ${SERIAL(input.expect)}` : '了预期的内容'}，用来验证程序是不是按要求工作。`, impact: '设备会按指令动作；连着电机、继电器时注意安全。', risk: 'normal', details: [] };
    case 'mcp__zcraft__run_saved_tests':
      return { title: '运行项目里保存的测试', what: '按之前保存的测试用例，通过串口逐条发指令并检查设备回复。', impact: '设备会按指令动作；连着电机、继电器时注意安全。', risk: 'normal', details: [] };
    case 'mcp__zcraft__driver_install':
      return { title: `把 ${input.id || ''} 的驱动代码加进工程`, what: `把已经验证过的 ${input.id || ''} 驱动代码复制到你的工程${input.dest ? `（${input.dest} 文件夹）` : ''}，AI 接下来会用它来写功能。`, impact: input.overwrite ? '工程里已经有同名的驱动文件时会被替换（可以撤销）。' : '只新增文件，不改你已有的代码。', risk: input.overwrite ? 'normal' : 'low', details: [] };
    case 'mcp__zcraft__chip_pack_install':
      return { title: sum.command || '下载安装芯片适配包', what: `${sum.description || '下载这类芯片编译和下载需要的文件'}。`.replace(/。。$/, '。'), impact: '只下载到 ZCraft 自己的文件夹，不改你的工程。', risk: 'low', details: [] };
    case 'mcp__zcraft__code_generate':
      return input.bootloader
        ? { title: '生成 Bootloader（串口升级程序）', what: `用经过验证的生成器生成一个可以通过串口升级程序的 Bootloader，写到工程的 zc_boot 文件夹；同时生成你的程序要改的地址说明。`, impact: '只写生成器自己的文件，不改你已有的代码。', risk: 'low', details: sumDetails(sum) }
        : { title: '生成外设初始化代码', what: `用经过验证的代码生成器，按检查过的引脚和时钟生成 ${((input.peripherals || []).map((x) => x.inst || x.timer || x.pin || x.type)).join('、') || '通用模块'} 的初始化代码${input.lib === 'spl' ? '（ST 标准库写法）' : ''}，写到工程的 zc_gen 文件夹。`, impact: '只写 zc_gen 里生成器自己的文件，不改你已有的代码；可以撤销。', risk: 'low', details: [] };
    case 'mcp__zcraft__doc_export':
      return { title: sum.command || '生成文档', what: `${sum.description || '把内容生成 Word / PDF 文档，保存到项目文件夹'}`, impact: '', risk: 'low', details: [] };
    case 'mcp__zcraft__example_start':
      return { title: '用官方例程作为起点', what: `把官方例程 ${input.id || ''} 的源文件复制到项目文件夹，在它的基础上改，比从零写更可靠。`, impact: '只新增文件；项目里已有同名文件时会先问你。', risk: 'low', details: [] };
    case 'mcp__zcraft__debug_start':
      // 用 engine 里已有的完整说明（复位与否、调试时不能下载），不另写一份简化版丢信息
      return { title: '开始在线调试', what: sum.description || `用调试器连上芯片，${input.mode === 'attach' ? '暂停正在运行的程序' : '让芯片复位、程序停在开头'}，这样能一步步看程序在哪里出问题。`, impact: '调试期间芯片是暂停的，板子上的功能会停住；调试时不能下载程序。', risk: 'normal', details: [] };
    case 'mcp__zcraft__debug_control':
      return { title: '控制调试（继续 / 单步 / 断点）', what: '让暂停的程序继续运行、单步执行或设置断点。', impact: '', risk: 'low', details: [] };
    case 'mcp__zcraft__rtt_log':
      if (input.action === 'start') return { title: '通过调试器读取单片机的日志（RTT）', what: sum.description || '连接调试器，读取单片机通过 RTT 打印的内容（不暂停芯片、不复位）。', impact: '不改程序，也不会让芯片暂停。', risk: 'low', details: [] };
      return { title: input.action === 'stop' ? '停止读取单片机的日志（RTT）' : '查看 RTT 日志的状态', what: input.action === 'stop' ? '断开调试器的 RTT 读取，串口助手恢复正常使用。' : '看一下现在有没有在读 RTT 日志。', impact: '', risk: 'low', details: [] };
    case 'mcp__zcraft__register_snapshot':
      return { title: '读取芯片寄存器', what: '通过调试器读一下芯片里外设的设置（时钟、引脚、串口等），对照代码找问题。', impact: '只读，不改芯片、不暂停程序。', risk: 'low', details: [] };
    default: {
      // 其他工具：用已有的大白话描述；都没有时只给标题，参数放进折叠区（逐项列出，不是 JSON）
      const desc = sum && sum.description;
      return { title: label || '执行一个操作', what: desc ? String(desc) : `AI 要执行「${label || name.replace(/^mcp__zcraft__/, '')}」。`, impact: '', risk: 'normal', details: paramDetails(input) };
    }
  }
}

function sumDetails(sum) {
  return sum && sum.command ? [{ label: '查看具体操作', kind: 'text', text: [sum.command, sum.description].filter(Boolean).join('\n') }] : [];
}

/** 参数逐项列成"名称：值"，长的截断（只放在折叠区里） */
function paramDetails(input) {
  const rows = [];
  for (const [k, v] of Object.entries(input || {})) {
    if (v === undefined || v === null || v === '') continue;
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    rows.push(`${k}：${s.length > 300 ? s.slice(0, 300) + '…' : s}`);
  }
  return rows.length ? [{ label: '查看参数', kind: 'text', text: rows.slice(0, 20).join('\n') }] : [];
}

module.exports = { explain, describeCommand, diffStat };
