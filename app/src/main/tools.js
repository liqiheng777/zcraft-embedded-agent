'use strict';
/**
 * ZCraft 嵌入式工具集：作为进程内 MCP 服务器提供给 AI 引擎调用
 */
const path = require('path');
const fs = require('fs');
const { z } = require('zod');
const kb = require('./kb');
const keil = require('./keil');
const lint = require('./lint');
const online = require('./online');
const calc = require('../shared/calc');
const wiring = require('./wiring');

const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }] });

/** 只读、无副作用的工具：自动允许，不弹窗 */
const AUTO_ALLOW = [
  'chip_info', 'module_info', 'keil_error_help', 'keil_build', 'gcc_build', 'serial_ports', 'serial_log',
  'wave_stats', 'driver_list', 'calc_timer', 'calc_baud', 'calc_checksum', 'calc_adc', 'chip_select', 'gpio_plan', 'case_search', 'code_check', 'pack_search', 'wiring_check', 'hardware_status',
  'c51_build', 'arduino_build', 'chip_pack_status', 'task_split', 'debug_stop', 'debug_control', 'debug_inspect', 'schematic_query', 'unattended_report', 'example_search', 'example_read', 'la_status', 'la_capture', 'la_decode', 'la_compare',
  'bug_repro', 'topic_check', 'can_timing', 'power_estimate', 'project_context', 'project_from_chat', 'panel_open', 'schedule_task', 'resource_check', 'static_check', 'host_test', 'req_analyze', 'req_confirm', 'hw_research', 'arch_plan', 'bom_budget', 'plan_record', 'test_freeze', 'test_unfreeze', 'asset_propose', 'asset_status', 'memory_propose', 'progress_update', 'diagnostic_record', 'user_action_request',
  'project_health', 'map_analyze', 'wiring_ask', 'hardware_ask', 'workdir_ask', 'doc_search', 'doc_read', 'ioc_info', 'calc_clock', 'ecosystem_info', 'hw_consistency', 'snapshot_history',
].map((n) => 'mcp__zcraft__' + n);

/** 需要用户确认的工具（会操作硬件或往工程里写文件） */
const TOOL_LABELS = {
  mcp__zcraft__keil_flash: '下载程序到芯片',
  mcp__zcraft__gcc_flash: '下载程序到芯片（内置烧录工具）',
  mcp__zcraft__c51_flash: '下载程序到 51 单片机（stcgal 串口下载）',
  mcp__zcraft__arduino_upload: '上传程序到 Arduino / ESP32 开发板',
  mcp__zcraft__chip_pack_install: '下载并安装芯片适配包',
  mcp__zcraft__serial_send: '通过串口发送数据',
  mcp__zcraft__serial_test: '串口自动测试（发送指令并等待回复）',
  mcp__zcraft__driver_install: '把驱动代码复制到工程',
  mcp__zcraft__doc_export: '生成 Word / PDF 文档并保存到项目文件夹',
  mcp__zcraft__example_start: '以官方例程为起点（复制到项目）',
  mcp__zcraft__code_generate: '生成外设代码到 zc_gen 文件夹',
  mcp__zcraft__debug_start: '开始在线调试（连接调试器，会暂停芯片）',
  mcp__zcraft__debug_control: '控制调试（继续 / 暂停 / 单步 / 断点）',
  mcp__zcraft__debug_inspect: '查看调试中的程序状态（变量 / 调用栈 / 内存 / 崩溃分析）',
  mcp__zcraft__rtt_log: '通过调试器读取 RTT 日志',
  mcp__zcraft__register_snapshot: '通过调试器读取芯片寄存器（只读附加，不发送复位 / 暂停）',
  mcp__zcraft__snapshot_history: '查看 / 对比寄存器快照',
  mcp__zcraft__hw_consistency: '软硬件一致性检查',
  mcp__zcraft__run_saved_tests: '执行项目里保存的测试用例（会通过串口发送用例里的指令）',
};

function createTools(sdk, ctx) {
  // 1.15.0 官方例程库（适配包 examples）
  const exampleLib = () => {
    const dir = ctx.chipPacks && ctx.chipPacks.installedDir('examples');
    if (!dir) return null;
    const { ExampleLib } = require('./examples');
    const L = new ExampleLib(dir);
    return L.ok() ? L : null;
  };
  const { createSdkMcpServer } = sdk;
  const tool = (name, desc, schema, fn) => sdk.tool(name, desc, schema, fn, { alwaysLoad: true });
  const cwd = () => ctx.cwd;
  // 下载之后：在串口记录里插入"程序已下载"标记，附上闭环边界和剩余的烧录授权次数
  const afterFlash = (r) => {
    if (r && r.ok && ctx.serial && ctx.serial.mark) {
      const st = ctx.serial.status();
      ctx.serial.mark(`—— ZCraft：程序已下载到芯片（${new Date().toTimeString().slice(0, 8)}${r.build_id ? '，构建 ' + r.build_id : ''}），下面是新程序的输出 ——`);
      r.serial = st.open ? `串口 ${st.info.path} 已打开，可以用 serial_log（after_flash: true）读取新程序的输出` : '串口没有打开：请用户在串口助手里打开串口后再验证运行结果';
    }
    if (ctx.autofix) r.loop = ctx.autofix.afterFlash(r);
    if (ctx.flashLeft) r.flash_authorizations_left = ctx.flashLeft();
    return r;
  };

  /**
   * 串口下载（STC / Arduino / ESP32）：确定串口 → 串口助手占用时先关闭 → 下载 → 按原参数重新打开
   * 串口：参数指定 > 串口助手当前的串口 > 电脑上唯一的 USB 转串口
   */
  const withPort = async (want, fn) => {
    const st = ctx.serial ? ctx.serial.status() : { open: false };
    let port = want || (st.open && st.info ? st.info.path : '');
    if (!port && ctx.serial) {
      try {
        const list = (await ctx.serial.list()).filter((x) => !/ST-?Link/i.test(x.chip || ''));
        if (list.length === 1) port = list[0].path;
        else if (list.length > 1) return { ok: false, reason: 'need_port', message: '电脑上有多个串口，请用户在串口助手里选择开发板对应的串口，或调用时指定 port。', ports: list.map((x) => ({ path: x.path, chip: x.chip, friendly: x.friendly })) };
      } catch { /* 枚举失败：交给下载工具报错 */ }
    }
    const reopen = st.open && st.info && st.info.path === port ? { ...st.info, path: st.info.path } : null;
    if (reopen) await ctx.serial.close();
    try { return await fn(port); } finally {
      if (reopen) { try { await new Promise((r) => setTimeout(r, 300)); await ctx.serial.open(reopen); } catch { /* 板子可能还在复位，用户可以手动重新打开 */ } }
    }
  };

  const tools = [
    tool('chip_info', '查询单片机芯片资料（引脚复用表、时钟、下载方式、常见坑、代码片段）。写涉及引脚、外设、时钟的代码前先查询。参数为型号或别名，如 STM32F103C8T6、ESP32、STC89C52、Arduino Uno。',
      { chip: z.string().describe('芯片型号或开发板名称') },
      async ({ chip }) => {
        const c = kb.findChip(chip);
        if (!c) {
          return text(`知识库里没有 "${chip}" 的资料。已收录：${kb.chips().map((x) => x.name).join('、')}。请以原厂数据手册为准，不要凭记忆编造寄存器或引脚。`);
        }
        const d = kb.chipDoc(c.id);
        return text(d.markdown + `\n\n官方资料：${c.doc}\n\n【资料可信度】${(c.verify && c.verify.note) || '未核对'}引用具体引脚、寄存器位、电气参数时提醒用户以数据手册为准。`);
      }),

    tool('module_info', '查询常用外设模块资料（OLED、LCD1602、DHT11、DS18B20、HC-SR04、MPU6050、舵机、TB6612、L298N、WS2812、HC-05、ESP8266、NRF24L01、W25Q、继电器、步进电机、红外等）的接线、地址、时序要点。',
      { module: z.string().describe('模块名称，如 OLED、DHT11、舵机') },
      async ({ module }) => {
        const d = kb.moduleDoc(module);
        const drv = kb.drivers().filter((x) => !x.hidden && (x.name.toLowerCase().includes(String(module).toLowerCase()) || x.id.includes(String(module).toLowerCase())));
        let out = d || `模块资料里没有找到 "${module}"。`;
        if (drv.length) out += `\n\nZCraft 内置驱动可用：${drv.map((x) => `${x.name}（id: ${x.id}，平台：${x.platforms.join('/')}）`).join('；')}。可以用 driver_install 工具复制到工程。`;
        return text(out);
      }),

    tool('keil_error_help', '获取 Keil MDK / C51 常见编译、链接、下载报错的原因与解决方法对照表。',
      {}, async () => text(kb.readKbFile('keil.md') + '\n\n' + kb.readKbFile('general.md'))),

    tool('keil_build', '调用 Keil 命令行编译当前项目的 Keil 工程（.uvprojx / .uvproj），返回错误、警告、程序大小。修改代码后应调用它确认能编译通过。',
      {
        project_file: z.string().optional().describe('Keil 工程文件路径，不填则自动查找'),
        rebuild: z.boolean().optional().describe('true 为全部重新编译'),
      },
      async ({ project_file, rebuild }) => {
        const g = ctx.autofix ? ctx.autofix.before() : { allowed: true };
        if (!g.allowed) return text({ ok: false, blocked: true, message: g.message });
        const r = await keil.build({ projectFile: project_file || ctx.keilProject, cwd: cwd(), rebuild: !!rebuild });
        if (ctx.ctxSvc && r.exitCode !== undefined) await ctx.ctxSvc.recordBuild(ctx.projectPath, r).catch(() => {});
        if (ctx.autofix) r.loop = ctx.autofix.after(r);
        return text(require('./logtrim').trimBuild(r));
      }),

    tool('keil_flash', '使用 Keil 工程中配置好的调试器（ST-Link / DAP-Link / J-Link）把程序下载到芯片。下载前要先编译成功。',
      { project_file: z.string().optional() },
      async ({ project_file }) => {
        const g = ctx.autofix ? ctx.autofix.beforeFlash() : { allowed: true };
        if (!g.allowed) return text({ ok: false, blocked: true, message: g.message });
        const r = await keil.flash({ projectFile: project_file || ctx.keilProject, cwd: cwd() });
        if (ctx.ctxSvc && r.exitCode !== undefined) await ctx.ctxSvc.recordFlash(ctx.projectPath, r).catch(() => {});
        return text(afterFlash(r));
      }),

    tool('gcc_build', '不依赖 Keil，用内置 GNU Arm GCC 编译当前项目：STM32F1 直接可用；STM32F0 / F4 / G0、GD32F10x / F30x / F4xx 需要对应的芯片适配包（没装时结果里有 need_pack，先调用 chip_pack_install）。自动收集 .c 和头文件目录、读取 Keil 工程里的宏定义；Keil 的启动文件会被跳过，改用 ZCraft 生成的通用启动代码。返回结构化错误（文件 / 行 / 列）、Flash / RAM 占用和 .hex 路径。项目的编译方式是 GCC，或者没有 Keil 时使用。',
      { optimize: z.enum(['O0', 'O1', 'O2', 'Os', 'Og']).optional().describe('优化等级，默认 O1') },
      async ({ optimize }) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录：先调用 workdir_ask 请用户选择工程文件夹。' });
        const g = ctx.autofix ? ctx.autofix.before() : { allowed: true };
        if (!g.allowed) return text({ ok: false, blocked: true, message: g.message });
        const gb = require('./gccbuild');
        const loc = gb.locator ? await gb.locator().catch(() => ({})) : {};
        const mcu = ctx.mcu ? ctx.mcu() : '';
        const fam = require('./armchips').familyOf(mcu);
        const packDir = fam && ctx.chipPacks ? ctx.chipPacks.armPackDir(require('./armchips').FAMILIES[fam.id].pack) : '';
        const r = await gb.build({ root, mcu, keilProject: ctx.keilProject, gcc: await gb.findGcc(async () => loc.gcc || ''), opt: optimize || 'O1', packDir });
        if (ctx.ctxSvc && ctx.projectPath && r.exitCode !== undefined) await ctx.ctxSvc.recordBuild(ctx.projectPath, { ...r, ok: r.ok, errors: r.errors, warnings: r.warnings, backend: 'gcc' }).catch(() => {});
        if (ctx.autofix) r.loop = ctx.autofix.after(r);
        return text(require('./logtrim').trimBuild(r));
      }),

    tool('gcc_flash', '用内置烧录工具 OpenOCD（没有时用 pyOCD）把 GCC 编译出的程序（默认 build/zcraft-gcc/firmware.elf）下载到 STM32F0 / F1 / F4 / G0 或 GD32（GD32F4xx 属于试验性支持），下载后校验并复位运行。结果里的 build_id / sha256 对应本次烧进去的固件。需要用户授权，下载前要先 gcc_build 成功。下载成功不等于程序运行正常。',
      { file: z.string().optional().describe('项目内的 .hex / .bin 相对路径，默认 build/zcraft-gcc/firmware.hex') },
      async ({ file }) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录：先调用 workdir_ask 请用户选择工程文件夹。' });
        const g = ctx.autofix ? ctx.autofix.beforeFlash() : { allowed: true };
        if (!g.allowed) return text({ ok: false, blocked: true, message: g.message });
        const gb = require('./gccbuild');
        const loc = gb.locator ? await gb.locator().catch(() => ({})) : {};
        const prj = ctx.projectId && ctx.getProject ? ctx.getProject() : null;
        // 1.13.0：调试器被调试会话 / RTT 占用时先释放；J-Link + 已安装 SEGGER 软件时用 J-Link 自己的下载工具
        const released = ctx.debug ? await ctx.debug.releaseForFlash().catch(() => false) : false;
        const probe = (prj && prj.debugProbe) || 'stlink';
        const jlink = probe === 'jlink' ? require('./jlink').findJLink() : null;
        const r = await gb.flash({ root, mcu: ctx.mcu ? ctx.mcu() : '', file, openocd: loc.openocd || '', pyocd: loc.pyocd || '', probe, anyIdcode: !!(prj && prj.flashCompat), jlink });
        if (released) r.note = '下载前已结束正在进行的调试会话 / RTT（调试器同一时间只能做一件事）。需要的话下载后重新开始。';
        if (ctx.ctxSvc && r.exitCode !== undefined) await ctx.ctxSvc.recordFlash(ctx.projectPath, r).catch(() => {});
        return text(afterFlash(r));
      }),

    tool('chip_pack_status', '查询当前项目的芯片需要哪个适配包、是否已经安装、电脑上是否已有可用的工具（Keil C51、Arduino IDE）。编译 / 下载结果里出现 need_pack 时先调用它确认，再用 chip_pack_install 申请安装。',
      {}, async () => {
        if (!ctx.chipPacks) return text({ error: '适配包管理不可用' });
        const mcu = ctx.mcu ? ctx.mcu() : '';
        return text(await ctx.chipPacks.statusFor(mcu));
      }),

    tool('chip_pack_install', '申请下载并安装芯片适配包（需要用户同意；会显示适配包内容和大小）。安装完成后即可编译 / 下载这类芯片。pack 取值：stm32f0 / stm32f4 / stm32g0 / gd32 / c51 / arduino-avr / esp32；debug = 调试工具包（在线调试用的 GDB，debug_start 结果里有 need_pack 时安装）；examples = 官方例程库（example_search 结果里有 need_pack 时安装）。',
      { pack: z.enum(['stm32f0', 'stm32f4', 'stm32g0', 'gd32', 'c51', 'arduino-avr', 'esp32', 'debug', 'examples']), reason: z.string().optional().describe('一句话说明为什么需要（显示给用户）') },
      async ({ pack }) => {
        if (!ctx.chipPacks) return text({ ok: false, message: '适配包管理不可用' });
        const info = await ctx.chipPacks.info(pack);
        if (info.installed) return text({ ok: true, already: true, message: `${info.name} 已经安装` });
        if (!info.can_install) return text({ ok: false, message: `${info.name} 不能自动安装：${info.why_not}` });
        try {
          if (ctx.notify) ctx.notify(`正在下载${info.name}（约 ${Math.max(1, Math.round(info.size / 1048576))} MB）…`, 'info');
          const r = await ctx.chipPacks.install(pack, { by: 'ai' });
          return text({ ok: true, message: pack === 'debug' ? `${info.name} 安装完成，现在可以重新调用 debug_start 开始调试了` : pack === 'examples' ? `${info.name} 安装完成，现在可以用 example_search 检索了` : `${info.name} 安装完成，现在可以重新编译了`, version: r.version });
        } catch (e) {
          return text({ ok: false, message: `${info.name} 安装失败：${e.message}。可以让用户在「设置 → 芯片适配包」里重试。` });
        }
      }),

    tool('c51_build', '编译 51 单片机工程（STC89 / STC12 / STC15 / STC8 / AT89）。没有 Keil C51 时用 51 适配包里的 SDCC：自动把 Keil C51 写法（sfr / sbit / bit / code / xdata / interrupt / using、<reg52.h> / <intrins.h>）转换后编译，用户源文件不改动，报错对回原文件行号。电脑上装了 Keil C51 且有 Keil 工程时，优先用 keil_build。',
      {}, async () => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录：先调用 workdir_ask 请用户选择工程文件夹。' });
        const g = ctx.autofix ? ctx.autofix.before() : { allowed: true };
        if (!g.allowed) return text({ ok: false, blocked: true, message: g.message });
        const env = ctx.chipPacks ? ctx.chipPacks.c51Env() : null;
        const r = await require('./c51build').build({ root, mcu: ctx.mcu ? ctx.mcu() : '', ...(env || { sdccDir: '' }) });
        if (ctx.ctxSvc && ctx.projectPath && r.exitCode !== undefined) await ctx.ctxSvc.recordBuild(ctx.projectPath, { ...r, backend: 'sdcc' }).catch(() => {});
        if (ctx.autofix) r.loop = ctx.autofix.after(r);
        return text(require('./logtrim').trimBuild(r));
      }),

    tool('c51_flash', '用 stcgal 通过串口把程序下载到 STC 单片机（默认 build/zcraft-c51/firmware.hex；Keil 编译的用 Objects/*.hex）。STC 需要冷启动：开始后提示用户给单片机断电再上电。会暂时占用串口（串口助手打开着会先关闭，下载完重新打开）。需要用户授权。',
      { file: z.string().optional(), port: z.string().optional().describe('串口，如 COM3；不填时用串口助手当前的串口或唯一的 USB 转串口'), baud: z.number().int().optional().describe('下载波特率，默认由 stcgal 决定；通信不稳时用 9600') },
      async ({ file, port, baud }) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录。' });
        const g = ctx.autofix ? ctx.autofix.beforeFlash() : { allowed: true };
        if (!g.allowed) return text({ ok: false, blocked: true, message: g.message });
        const env = ctx.chipPacks ? ctx.chipPacks.c51Env() : null;
        const r = await withPort(port, async (p) => require('./c51build').flash({ root, mcu: ctx.mcu ? ctx.mcu() : '', file, port: p, baud, python: env && env.python, pylib: env && env.pylib, onWaitPower: () => ctx.notify && ctx.notify('请现在给单片机断电，再重新上电（冷启动），ZCraft 正在等待单片机响应', 'warn') }));
        if (ctx.ctxSvc && r.exitCode !== undefined) await ctx.ctxSvc.recordFlash(ctx.projectPath, r).catch(() => {});
        return text(afterFlash(r));
      }),

    tool('arduino_build', '编译 Arduino（Uno / Nano / Mega 2560）或 ESP32 / ESP32-S3 / ESP32-C3（Arduino 框架）的 .ino 草图。函数原型自动生成；第三方库放在工程的 libraries/ 文件夹（不从网络安装）。项目设置里可以指定 FQBN（如 Nano 旧版 Bootloader：arduino:avr:nano:cpu=atmega328old）。',
      { fqbn: z.string().optional().describe('可选：覆盖板子类型') },
      async ({ fqbn }) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录：先调用 workdir_ask 请用户选择工程文件夹。' });
        const g = ctx.autofix ? ctx.autofix.before() : { allowed: true };
        if (!g.allowed) return text({ ok: false, blocked: true, message: g.message });
        const AB = require('./arduinobuild');
        const prj = ctx.getProject ? ctx.getProject() : null;
        const bi = AB.boardInfo(ctx.mcu ? ctx.mcu() : '', fqbn || (prj && prj.arduinoFqbn) || '');
        const env = bi && ctx.chipPacks ? await ctx.chipPacks.arduinoEnv(bi.pack) : null;
        const r = await AB.build({ root, mcu: ctx.mcu ? ctx.mcu() : '', fqbn: fqbn || (prj && prj.arduinoFqbn) || '', env });
        if (ctx.ctxSvc && ctx.projectPath && r.exitCode !== undefined) await ctx.ctxSvc.recordBuild(ctx.projectPath, { ...r, backend: 'arduino' }).catch(() => {});
        if (ctx.autofix) r.loop = ctx.autofix.after(r);
        return text(require('./logtrim').trimBuild(r));
      }),

    tool('arduino_upload', '把 arduino_build 编译好的程序上传到 Arduino / ESP32 开发板（AVR 用 avrdude，ESP32 用 esptool，都走 USB 串口）。会暂时占用串口（串口助手打开着会先关闭，上传完重新打开）。ESP32 连不上时提示用户按住 BOOT 键。需要用户授权。',
      { port: z.string().optional(), fqbn: z.string().optional() },
      async ({ port, fqbn }) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录。' });
        const g = ctx.autofix ? ctx.autofix.beforeFlash() : { allowed: true };
        if (!g.allowed) return text({ ok: false, blocked: true, message: g.message });
        const AB = require('./arduinobuild');
        const prj = ctx.getProject ? ctx.getProject() : null;
        const fq = fqbn || (prj && prj.arduinoFqbn) || '';
        const bi = AB.boardInfo(ctx.mcu ? ctx.mcu() : '', fq);
        const env = bi && ctx.chipPacks ? await ctx.chipPacks.arduinoEnv(bi.pack) : null;
        const r = await withPort(port, async (p) => AB.upload({ root, mcu: ctx.mcu ? ctx.mcu() : '', fqbn: fq, port: p, env }));
        if (ctx.ctxSvc && r.exitCode !== undefined) await ctx.ctxSvc.recordFlash(ctx.projectPath, r).catch(() => {});
        return text(afterFlash(r));
      }),

    tool('serial_ports', '列出电脑上的串口，并根据 USB 芯片识别是什么设备（CH340、CP2102、ST-Link 虚拟串口、ESP32-S3 原生 USB、Arduino 等），可用于判断用户插的是什么板子。',
      {}, async () => {
        try {
          const ports = await ctx.serial.list();
          return text({ ports, opened: ctx.serial.status() });
        } catch (e) {
          return text({ ports: [], opened: ctx.serial.status(), error: '无法枚举串口：' + (e.message || e) + '（请检查驱动或系统权限）' });
        }
      }),

    tool('serial_log', '读取 ZCraft 串口助手最近接收到的数据（带时间戳），用于分析单片机的打印输出、报错信息。需要用户已在串口助手中打开串口。连续重复的行会合并；日志很多时用 filter 只看相关的行，不要一次读取大量无关输出。',
      {
        lines: z.number().int().min(1).max(1000).optional().describe('读取最近多少行，默认 100'),
        after_flash: z.boolean().optional().describe('true 时只返回最近一次下载程序之后的输出（新程序的输出），用于验证修改是否生效'),
        filter: z.string().max(200).optional().describe('只看相关的行：关键字（多个用 | 分隔，如 "error|Temp"）或 /正则/；匹配行前后各带 1 行'),
      },
      async ({ lines, after_flash, filter }) => {
        const st = ctx.serial.status();
        // 1.12.0：重复行合并、可按关键字筛选、超过 8000 字只保留最新部分，减少上下文占用
        const raw = ctx.serial.recentLog(lines || 100, { afterMark: !!after_flash });
        const c = raw ? require('./logtrim').compactLog(raw, { filter, maxChars: 8000 }) : null;
        const log = c ? c.text + (filter ? `\n（按"${filter}"筛选：${c.matched ? '保留匹配行及前后各 1 行' : '没有匹配的行'}，原始 ${c.total} 行）` : '') : '';
        const an = (ctx.serial.anomalies ? ctx.serial.anomalies() : []).slice(-5);
        const anText = an.length ? '\n\nZCraft 串口异常监测（规则判断，仅供参考）：\n' + an.map((x) => `- ${new Date(x.at).toTimeString().slice(0, 8)} ${x.title}${x.sample ? '：' + x.sample : ''}`).join('\n') : '';
        return text((st.open ? (st.info.kind === 'rtt' ? 'RTT（经调试器）已连接。' : `串口 ${st.info.path} @ ${st.info.baud} 已打开。`) : '串口当前未打开（以下为之前缓存的数据）。') + '\n' + (log || '（没有收到任何数据）') + anText);
      }),

    tool('serial_send', '通过已打开的串口发送数据（文本或 HEX），例如给模块发 AT 指令、给单片机发测试命令。',
      {
        data: z.string(),
        hex: z.boolean().optional().describe('true 表示 data 是 HEX 字符串，如 "01 03 00 00 00 0A"'),
        line_ending: z.enum(['none', 'crlf', 'lf']).optional(),
      },
      async ({ data, hex, line_ending }) => {
        const end = line_ending === 'crlf' ? '\r\n' : line_ending === 'lf' ? '\n' : '';
        const n = await ctx.serial.write(hex ? data : data + end, !!hex);
        await new Promise((r) => setTimeout(r, 800));
        return text(`已发送 ${n} 字节。发送后 0.8 秒内收到：\n` + (ctx.serial.recentLog(20) || '（无）'));
      }),

    tool('serial_test', '串口自动测试：（可选）发送一条测试指令，然后在超时时间内等待单片机回复中出现预期内容（支持正则）。用于验证功能是否真正实现，例如等待 "Temp=\\d+" 或 "OK"。',
      {
        send: z.string().optional().describe('要发送的指令，不填则只等待'),
        hex: z.boolean().optional(),
        line_ending: z.enum(['none', 'crlf', 'lf']).optional(),
        expect: z.string().describe('预期出现的内容或正则表达式'),
        timeout_ms: z.number().int().min(100).max(60000).optional(),
        test_case_id: z.string().optional().describe('对应项目测试用例 ID（project_context 的 tests 中可查），结果会记入项目测试记录'),
        title: z.string().optional().describe('本次测试名称'),
      },
      async ({ send, hex, line_ending, expect, timeout_ms, test_case_id, title }) => {
        if (!ctx.serial.status().open) return text('串口未打开。请提示用户在「串口助手」里选择端口和波特率并打开，然后再测试。（未执行，不算测试失败）');
        const end = line_ending === 'crlf' ? '\r\n' : line_ending === 'lf' ? '\n' : '';
        const r = await ctx.serial.test({ send, hex, lineEnding: end, expect, timeoutMs: timeout_ms || 3000 });
        if (ctx.autofix) r.loop = ctx.autofix.afterVerify(r);
        if (ctx.ctxSvc) {
          const { result: run } = await ctx.ctxSvc.recordTestRun(ctx.projectPath, {
            case_id: test_case_id || null, title: title || ('串口测试：' + expect), result: r.pass ? 'pass' : 'fail',
            environment: 'real_hardware', detail: JSON.stringify(r).slice(0, 3000), source: 'tool_result',
          }).catch(() => ({ result: null }));
          if (run) r.test_run_id = run.id;
        }
        return text(r);
      }),

    tool('wiring_check', '检查当前项目的接线表：引脚重复、占用下载口、启动脚、只能输入的引脚、5V 兼容、串口未交叉等问题。写代码前和用户修改接线后调用。',
      {}, async () => {
        if (!ctx.ctxSvc) return text('当前对话没有关联项目，无法读取接线表。');
        const c = ctx.ctxSvc.load(ctx.projectPath);
        const hp = c.hardware_profile;
        return text({ chip: hp.mcu, wiring: hp.wiring, ...wiring.check({ chipId: hp.chip_id, wiring: hp.wiring }) });
      }),

    tool('project_health', '对当前项目做规则体检：Keil 工程配置（缺文件、头文件路径、启动文件 / 容量宏与芯片是否匹配、编译器版本）、外设时钟是否使能、中断函数名是否在向量表里、开了中断却没写中断函数、代码常见坑、接线冲突、Flash/RAM 占用。结果全部来自规则检查并带文件和行号。排查"编译不过""程序不动""中断不进"时先调用。',
      {}, async () => {
        if (!ctx.ctxSvc) return text('当前对话没有关联项目，无法体检。');
        const c = ctx.ctxSvc.load(ctx.projectPath);
        const hp = c.hardware_profile;
        const r = require('./health').check({ path: ctx.projectPath, mcu: hp.mcu, wiring: hp.wiring, chipId: hp.chip_id });
        if (ctx.onHealth) ctx.onHealth(r);
        return text(r);
      }),

    tool('map_analyze', '分析 Keil 编译生成的 .map 文件：Flash / RAM 使用量和上限、各源文件占用、最大的全局变量和函数、栈和堆大小。怀疑内存不够、栈溢出、程序太大下载失败时调用。',
      { map_file: z.string().optional().describe('MAP 文件路径，不填则自动查找项目里最新的') },
      async ({ map_file }) => {
        const dir = ctx.projectPath || cwd();
        try {
          return text(require('./mapfile').analyze(dir, map_file ? path.resolve(dir, map_file) : undefined));
        } catch (e) {
          return text({ ok: false, error: e.message });
        }
      }),

    tool('register_snapshot', '通过 ST-Link 等调试器（pyOCD / OpenOCD）只读读取 STM32F1 的关键寄存器：芯片 ID、时钟配置、外设时钟、接线引脚的 GPIO 模式、串口实际波特率、I2C 配置、定时器 / PWM 配置、HardFault 故障寄存器，并给出带证据的解读。按项目主控型号适配读取范围（STM32F1 各容量、封装；不存在的外设不读）。附加读取，不发送复位 / 暂停 / 写入命令；会清标志的寄存器（串口 SR/DR、I2C SR1/SR2/DR、SysTick CTRL）不读。频率、占空比、波特率都是由寄存器推算的配置值，不是测量值。快照会保存到历史，可用 snapshot_history 对比。需要用户确认。程序"没反应""卡死""乱码"且代码看不出问题时使用。',
      { expect_baud: z.number().int().optional().describe('期望的串口波特率，用于检查实际波特率') },
      async ({ expect_baud }) => {
        const hp = ctx.ctxSvc ? ctx.ctxSvc.load(ctx.projectPath).hardware_profile : {};
        const eco = require('./ecosystems').describe(hp.mcu);
        if (eco.caps.probe_read.status === 'unsupported') return text({ ok: false, unsupported: true, ecosystem: eco.name, mcu: hp.mcu || '（未填写）', reason: eco.caps.probe_read.note, note: '寄存器快照目前只适配 STM32F1。不要声称已读取寄存器；可以用串口输出、编译日志等其它证据诊断。' });
        if (ctx.debug && ctx.debug.status().debug) return text({ ok: false, busy: true, message: '调试器正被在线调试会话使用：可以直接用 debug_inspect 读取寄存器 / 内存（会话里芯片可以暂停），或者先 debug_stop 结束调试再读快照。' });
        if (ctx.debug && ctx.debug.status().rtt) await ctx.debug.stopRtt().catch(() => {});
        try {
          const { Probe } = require('./probe');
          const prj0 = ctx.getProject ? ctx.getProject() : null;
          const pr = (prj0 && prj0.debugProbe) || 'stlink';
          const snap = await new Probe().snapshot({ mcu: hp.mcu, wiring: hp.wiring || [] }, { baud: expect_baud }, { iface: pr === 'cmsis-dap' ? 'cmsisdap' : pr });
          delete snap.raw;
          if (ctx.ctxSvc && ctx.projectPath) {
            const c = ctx.ctxSvc.load(ctx.projectPath);
            const rec = require('./snapshots').save(ctx.projectPath, snap, { sourceHash: ctx.ctxSvc.computeSourceHash(ctx.projectPath).hash, contextRev: c.context_revision.rev, trigger: 'ai' });
            snap.snapshot_id = rec.id;
            await ctx.ctxSvc.saveReport(ctx.projectPath, 'snapshot', snap, { title: `寄存器快照：${rec.summary.errors} 个问题`, source: 'device_measured' }).catch(() => {});
          }
          if (ctx.onSnapshot) ctx.onSnapshot(snap);
          return text(snap);
        } catch (e) {
          return text({ ok: false, error: e.message, detail: e.detail ? e.detail.slice(-600) : undefined });
        }
      }),

    tool('run_saved_tests', '执行项目测试中心里保存的测试用例（用户定义的正式验收用例），结果写入项目测试记录。烧录后复检、修改代码后回归测试时使用。只能执行，不能修改用例；想新增或修改用例请用 memory_propose（kind=test）提议。需要用户确认。',
      { ids: z.array(z.string()).optional().describe('要执行的用例 ID，不填则执行所有勾选了"烧录后复检"的串口 / 数值用例') },
      async ({ ids }) => {
        if (!ctx.ctxSvc) return text('当前对话没有关联项目。');
        const c = ctx.ctxSvc.load(ctx.projectPath);
        const cases = c.tests.cases.filter((x) => (ids && ids.length ? ids.includes(x.id) : x.recheck !== false) && x.kind !== 'manual');
        if (!cases.length) return text({ ok: false, error: '没有可执行的用例。用户可以在「测试」页面添加；人工确认类用例需要用户自己在界面上确认。' });
        const r = await require('./testcenter').runCases(ctx.serial, ctx.ctxSvc, ctx.projectPath, cases);
        return text({ ...r, note: 'pass=通过，fail=不通过，error=工具执行出错，not_run=未执行（例如串口没打开）。只有真机 pass 才能作为验收证据。' });
      }),

    tool('hardware_status', '获取当前硬件环境：项目芯片、Keil 工程、Keil 是否安装、已连接的 USB 串口设备及识别结果、串口助手状态、最近一次编译结果。开始调试或烧录前调用，确认硬件环境。',
      {}, async () => text(await ctx.hardwareStatus())),

    tool('project_context', '读取当前项目的统一上下文（项目要求、硬件档案、工程状态、决策、进度、诊断、测试、成果）。这是项目事实的唯一来源；所有会话共享。开始写代码、诊断、测试或写报告前先查询相关部分。',
      { section: z.enum(['summary', 'requirements', 'hardware', 'engineering', 'decisions', 'progress', 'diagnostics', 'tests', 'artifacts', 'proposals', 'all']).optional().describe('默认 summary') },
      async ({ section }) => {
        if (!ctx.ctxSvc) return text('当前对话没有关联项目（普通聊天不会带入任何项目的私有信息）。');
        const c = ctx.ctxSvc.load(ctx.projectPath);
        const sec = section || 'summary';
        if (sec === 'summary') return text(ctx.ctxSvc.promptSummary(c, ctx.ctxSvc.engineeringState(ctx.projectPath, c)));
        if (sec === 'engineering') return text({ ...c.engineering_profile, state: ctx.ctxSvc.engineeringState(ctx.projectPath, c) });
        const map = { requirements: c.requirements, hardware: c.hardware_profile, decisions: c.decisions, progress: c.progress, diagnostics: c.diagnostics, tests: c.tests, artifacts: c.artifacts.slice(-50), proposals: c.proposals.filter((x) => x.status === 'pending') };
        if (sec === 'all') { const copy = { ...c }; delete copy.changelog; return text(copy); }
        return text({ context_rev: c.context_revision.rev, [sec]: map[sec] });
      }),

    tool('project_from_chat', '把当前对话转换成项目：用对话的工作目录（没有时在默认位置新建文件夹）新建项目，并把这个对话移进去。用户说"转成项目""建个项目""把这个聊天变成项目"时直接调用，不要让用户手动去新建。本轮回复结束后自动完成转换。',
      { name: z.string().optional().describe('项目名，不填由系统根据对话内容起名'), mcu: z.string().optional().describe('主控型号（对话里明确提到时填）') },
      async ({ name, mcu }) => text(ctx.convertAfterTurn ? ctx.convertAfterTurn({ name, mcu }) : '当前环境不支持转换项目')),

    // 1.21.0：AI 按需打开右侧工作区的面板（例如要用户看串口输出、看波形时）
    tool('panel_open', '打开右侧工作区的某个面板给用户看：serial（串口实时输出和发送）、files（工作目录文件）、artifacts（工作成果）、hardware（硬件状态）、debug（在线调试）、logic（逻辑分析）、diag（故障诊断工作台）、tests（测试中心）。需要用户看串口输出、观察现象、或接下来要用到某个面板时调用；不要为了展示而频繁打开。',
      { panel: z.enum(['serial', 'files', 'artifacts', 'hardware', 'debug', 'logic', 'diag', 'tests']), reason: z.string().optional().describe('一句话说明为什么打开（显示给用户）') },
      async ({ panel, reason }) => { if (ctx.openPanel) ctx.openPanel(panel, reason || ''); return text(`已在右侧打开「${{ serial: '串口', files: '文件', artifacts: '工作成果', hardware: '硬件', debug: '调试', logic: '逻辑分析', diag: '故障诊断', tests: '测试中心' }[panel]}」面板。`); }),

    // 1.21.0：AI 自己建定时任务（到点在新对话或同一个对话里执行），也能查看和删除
    tool('schedule_task', '管理定时任务（到时间自动让 AI 执行一段指令，ZCraft 需要开着）。用户说"每天/每周/过一会儿/到某个时间帮我做…""定时提醒""定期检查"时用 create；先用 list 看看有没有重复的。prompt 要写成完整、独立的指令（执行时没有这次对话的上下文）。',
      {
        action: z.enum(['create', 'list', 'delete', 'pause', 'resume']),
        id: z.string().optional().describe('delete / pause / resume 时填任务 id'),
        name: z.string().optional(),
        prompt: z.string().optional().describe('到点时发给 AI 的完整指令'),
        type: z.enum(['once', 'daily', 'weekly', 'interval']).optional(),
        time: z.string().optional().describe('daily / weekly 的时间，HH:MM（本地时间）'),
        days: z.array(z.number().int().min(0).max(6)).optional().describe('weekly：0=周日 … 6=周六'),
        every_min: z.number().int().min(15).optional().describe('interval：间隔分钟，最少 15'),
        at: z.string().optional().describe('once：本地时间，例如 2026-12-11 09:30；或"30分钟后"这类写法请换算成具体时间'),
        same_chat: z.boolean().optional().describe('true：每次在当前对话里继续；默认每次新开对话'),
        autopilot: z.boolean().optional().describe('是否无人值守运行，默认 true'),
      },
      async (a) => {
        const S = ctx.scheduler && ctx.scheduler();
        if (!S) return text('当前环境不支持定时任务');
        try {
          if (a.action === 'list') return text(S.list().map((t) => ({ id: t.id, name: t.name, when: t.desc, enabled: t.enabled, nextRun: t.nextRun ? new Date(t.nextRun).toLocaleString('zh-CN') : null })));
          if (a.action === 'delete') { S.remove(a.id); ctx.notifySched && ctx.notifySched(); return text('已删除定时任务 ' + a.id); }
          if (a.action === 'pause' || a.action === 'resume') { S.toggle(a.id, a.action === 'resume'); ctx.notifySched && ctx.notifySched(); return text((a.action === 'resume' ? '已恢复' : '已暂停') + '定时任务 ' + a.id); }
          const schedule = { type: a.type || 'daily' };
          if (schedule.type === 'daily' || schedule.type === 'weekly') schedule.time = /^\d{1,2}:\d{2}$/.test(a.time || '') ? a.time.padStart(5, '0') : '09:00';
          if (schedule.type === 'weekly') schedule.days = a.days || [];
          if (schedule.type === 'interval') schedule.everyMin = a.every_min || 60;
          if (schedule.type === 'once') { const t = Date.parse(String(a.at || '').replace(' ', 'T')); schedule.at = t; }
          const t = S.upsert({ name: a.name, prompt: a.prompt, schedule, projectId: ctx.projectId || null, chatMode: a.same_chat ? 'same' : 'new', autopilot: a.autopilot !== false, missed: 'run', createdBy: 'ai', chatId: a.same_chat ? ctx.chatId : undefined });
          ctx.notifySched && ctx.notifySched();
          return text({ ok: true, id: t.id, name: t.name, when: require('./hubsvc').describe(t.schedule), nextRun: t.nextRun ? new Date(t.nextRun).toLocaleString('zh-CN') : null, tip: '告诉用户：已建好，可以在左侧「定时任务」里查看、修改或停用。' });
        } catch (e) { return text('没有建成：' + e.message); }
      }),

    tool('memory_propose', '向用户提交一条"候选项目记忆"（新需求、技术决策、接线 / 硬件信息、进度项、测试用例、诊断记录）。用户在「项目记忆」里确认后才成为正式记录。不要把猜测当成已确认事实。',
      {
        kind: z.enum(['requirement', 'decision', 'hardware', 'progress', 'test', 'diagnostic']),
        title: z.string(),
        content: z.string().optional(),
        acceptance: z.array(z.string()).optional().describe('需求的验收条件'),
        reason: z.string().optional().describe('为什么提出：引用用户原话或证据'),
        payload: z.record(z.string(), z.any()).optional().describe('结构化数据，例如 hardware 的 {wiring:[{mcu_pin,device,device_pin,note}], mcu}；test 的 {send, expect, timeout_ms}'),
      },
      async (a) => {
        if (!ctx.ctxSvc) return text('当前对话没有关联项目，无法保存项目记忆。');
        const { proposal } = await ctx.ctxSvc.propose(ctx.projectPath, { ...a, session_ref: ctx.chatId });
        return text({ ok: true, proposal_id: proposal.id, status: 'pending', tip: '已提交给用户确认，确认前不要当作正式要求。' });
      }),

    tool('progress_update', '更新项目进度项（todo / in_progress / to_verify / done / blocked）。只有真实验证过（编译通过不算功能验证）才能标记 done；写完代码但没验证的用 to_verify。',
      {
        id: z.string().optional(),
        title: z.string().optional(),
        status: z.enum(['todo', 'in_progress', 'to_verify', 'done', 'blocked']),
        note: z.string().optional().describe('依据：例如"串口测试 run_xxx 通过"或"等待用户观察 OLED"'),
      },
      async (a) => {
        if (!ctx.ctxSvc) return text('当前对话没有关联项目。');
        const { result } = await ctx.ctxSvc.upsertProgress(ctx.projectPath, a, { source: 'tool_result' });
        return text({ ok: true, item: result });
      }),

    tool('diagnostic_record', '记录或更新项目诊断：故障现象、证据（必须注明类型）、假设、结论、修复。状态 open / hypothesis / confirmed / fix_unverified / resolved_verified / wont_fix。没有真实证据不能 confirmed；没有通过的真实测试（test_run 证据引用测试执行 ID）不能 resolved_verified；改了代码只能 fix_unverified。'
      + '发现之前的判断错了：用同一个 id 更新原诊断（不要新建另一条），用 hypothesis_updates 把被推翻的假设标为 ruled_out（附反证）或 superseded，改结论或把状态往回改时必须写 correction_reason；原记录会保留在修正历史里。'
      + '只有返回 ok:true 才算已保存；返回 ok:false 时必须如实告诉用户"诊断没有更新"，不能说已经同步。',
      {
        id: z.string().optional().describe('已有诊断的 ID；修正时必填'),
        symptom: z.string().optional(),
        status: z.enum(['open', 'hypothesis', 'confirmed', 'fix_unverified', 'resolved_verified', 'wont_fix']).optional(),
        hypothesis: z.string().optional().describe('新增一个假设'),
        hypothesis_updates: z.array(z.object({
          hypothesis_id: z.string(),
          status: z.enum(['open', 'supported', 'ruled_out', 'confirmed', 'superseded']),
          reason: z.string().describe('为什么改变这个假设的状态'),
          evidence_ids: z.array(z.string()).optional().describe('支持这次判断的已有证据 ID；本次新增的证据会自动关联'),
        })).optional(),
        correction_reason: z.string().optional().describe('修改已有结论或把状态往回改时必填'),
        evidence: z.array(z.object({
          type: z.enum(['build_log', 'serial_log', 'register_snapshot', 'test_run', 'user_observation', 'source_code', 'simulated', 'ai_inference']),
          summary: z.string(),
          ref: z.string().optional(),
        })).optional(),
        conclusion: z.string().optional(),
        fix: z.string().optional(),
      },
      async (a) => {
        if (!ctx.ctxSvc) return text({ ok: false, saved: false, error: '当前对话没有关联项目，诊断没有保存。' });
        try {
          const { result, ctx: after } = await ctx.ctxSvc.recordDiagnostic(ctx.projectPath, a, { source: 'tool_result' });
          return text({ ok: true, saved: true, diagnostic: { id: result.id, status: result.status, revision: result.revision, hypotheses: result.hypotheses.map((h) => ({ id: h.id, status: h.status, text: h.text.slice(0, 80) })) }, context_rev: after && after.context_revision ? after.context_revision.rev : undefined });
        } catch (e) {
          return text({ ok: false, saved: false, error: e.message, note: '诊断没有更新，请如实告诉用户，修正参数后再试' });
        }
      }),

    tool('user_action_request', '需要用户动手做 AI 无法完成的事情时调用：接线、拔插、按复位键、用万用表测量、观察 OLED / LED / 电机、在 Keil 里手动编译烧录等。调用后在回复里清楚说明要做什么、怎么判断结果，然后结束本轮，等用户回复后再继续。不要编造用户的操作结果。',
      {
        action: z.string().describe('需要用户做的事，一句话'),
        expected: z.string().optional().describe('用户应该观察 / 报告什么，例如"LED 是否每秒闪烁一次"'),
        steps: z.array(z.string()).optional().describe('具体操作步骤'),
      },
      async ({ action }) => text({ ok: true, recorded: true, note: `已登记等待用户操作："${action}"。请在回复中说明步骤和需要反馈的结果，然后结束本轮；用户回复前不要假设结果。` })),

    tool('wiring_ask', '向用户确认一个具体引脚的接线，用户在对话里的卡片上作答，答案自动记入项目接线表（不需要用户再确认一次）。写代码需要某个引脚、而接线表里没有或有冲突时调用，每次只问一个器件引脚，例如器件 DHT11、引脚 DATA。不要凭猜测写引脚，也不要让用户一次填完整张接线表。用户选择"帮我选一个"时，用 gpio_plan / chip_info 选空闲且功能合适的引脚，告诉用户怎么接，再用 memory_propose（kind=hardware）提交。',
      {
        device: z.string().describe('器件或模块名，如 DHT11、0.96 寸 OLED、LED1'),
        device_pin: z.string().describe('器件上的引脚，如 DATA、SCL、TX、正极'),
        why: z.string().optional().describe('为什么需要：一句话，如"写 DHT11 驱动需要知道数据线接在哪"'),
        suggest_pins: z.array(z.string()).optional().describe('推荐的主控引脚（功能合适且空闲），最多 4 个，如 ["PB6","PB8"]'),
      },
      async ({ device, device_pin, why, suggest_pins }) => {
        if (!ctx.projectPath || !ctx.ctxSvc || !ctx.askUser) return text({ error: '当前不是项目对话，请直接在回复里询问用户' });
        const hp = ctx.ctxSvc.load(ctx.projectPath).hardware_profile;
        const norm = (x) => String(x || '').toUpperCase().replace(/\s+/g, '');
        const known = hp.wiring.find((w) => w.mcu_pin && w.source !== 'ai_proposed' && ((norm(w.device).includes(norm(device)) && (!device_pin || norm(w.device_pin).includes(norm(device_pin)))) || norm(w.note).includes(norm(`即 ${device} 的 ${device_pin}`))));
        if (known) return text({ already_known: true, mcu_pin: known.mcu_pin, row: known, note: '接线表里已有这条，不需要再问用户' });
        const used = new Set(hp.wiring.map((w) => norm(w.mcu_pin)).filter(Boolean));
        // 名称相近的已有接线（如网表里的 DHT_DATA）：很可能就是要问的那根线，作为首选提示给用户
        const stem = norm(device).replace(/[^A-Z0-9]/g, '').replace(/\d+$/, '');
        const pk = norm(device_pin).replace(/[^A-Z0-9]/g, '');
        const maybe = stem.length >= 2 ? hp.wiring.filter((w) => w.mcu_pin && (() => { const t = norm(w.device + ' ' + w.device_pin + ' ' + w.note).replace(/[^A-Z0-9一-龥]/g, ''); return t.includes(stem) && (!pk || t.includes(pk)); })()).slice(0, 2).map((w) => ({ pin: String(w.mcu_pin).toUpperCase(), label: [w.device, w.device_pin].filter(Boolean).join(' ') })) : [];
        const maybePins = new Set(maybe.map((m) => m.pin));
        const sugg = (suggest_pins || []).slice(0, 4).filter((p) => !maybePins.has(String(p).toUpperCase())).map((p) => ({ pin: String(p).toUpperCase(), used: used.has(norm(p)) }));
        const r = await ctx.askUser({ kind: 'wiring', device, device_pin, why: why || '', mcu: hp.mcu || '', suggest: sugg, maybe, used: [...used].slice(0, 60) });
        if (r.decision !== 'answer') return text({ cancelled: true, note: r.note || '用户取消了提问（停止了本轮）' });
        const a = r.answer || {};
        if (a.choice === 'pick') return text({ status: 'not_wired', note: `用户还没有接 ${device} 的 ${device_pin}，请你推荐一个空闲且功能合适的引脚（已占用：${[...used].join(', ') || '无'}），说明怎么接线，并用 memory_propose（kind=hardware）提交这条接线等用户确认` });
        if (a.choice === 'unknown') return text({ status: 'unknown', note: '用户不确定接在哪个引脚。请告诉用户怎么查（看开发板丝印、原理图或顺着杜邦线找），代码里先用宏定义集中写引脚，方便以后修改；不要假设一个引脚当成已确认' });
        const pin = String(a.pin || '').trim().toUpperCase();
        if (!pin) return text({ status: 'unknown', note: '用户没有填写引脚' });
        const same = maybePins.has(pin) ? hp.wiring.find((w) => String(w.mcu_pin).toUpperCase() === pin && maybe.some((m) => m.pin === pin)) : null;
        if (same) {
          // 用户确认接线表里已有的那根线就是它：补充说明，不新增重复行
          const note = [same.note, `即 ${device} 的 ${device_pin}`, a.note].filter(Boolean).join('；');
          const { ctx: c3, result: row3 } = await ctx.ctxSvc.addWiring(ctx.projectPath, { mcu_pin: pin, device: same.device, device_pin: same.device_pin, note }, { source: 'user_confirmed' });
          if (ctx.onWiring) ctx.onWiring(c3);
          return text({ status: 'confirmed', mcu_pin: pin, saved: true, row: row3, note: `用户确认：接线表里的「${same.device}」就是 ${device} 的 ${device_pin}，接在 ${pin}` });
        }
        const { ctx: c2, result: row } = await ctx.ctxSvc.addWiring(ctx.projectPath, { mcu_pin: pin, device, device_pin, note: a.note || '' }, { source: 'user_confirmed' });
        if (ctx.onWiring) ctx.onWiring(c2);
        const conflict = hp.wiring.filter((w) => norm(w.mcu_pin) === norm(pin) && !(norm(w.device) === norm(device) && norm(w.device_pin) === norm(device_pin)));
        return text({ status: 'confirmed', mcu_pin: pin, saved: true, row, conflict_with: conflict.map((w) => `${w.device} ${w.device_pin}`), note: conflict.length ? `注意：${pin} 在接线表里已经接了 ${conflict.map((w) => w.device).join('、')}，请向用户指出冲突` : '已记入项目接线表' });
      }),

    tool('hardware_ask', '向用户确认一项硬件信息（主控型号、开发板、某个模块的具体型号、串口波特率、通信接口、供电电压等），用户在卡片上回答，答案记入项目档案，所有对话都能看到。'
      + '只在当前任务确实需要时问（例如写引脚代码、选驱动、编译、烧录、读寄存器之前），一次只问一项；项目档案里已经有的不要再问。具体某个器件引脚接哪里请用 wiring_ask。'
      + '用户可能回答"我不知道"或"帮我推荐"：推荐时用 chip_info / chip_select 给出建议并说明依据，推荐值只记为推荐，不能当成用户确认的事实。',
      {
        key: z.string().describe('信息项：mcu（主控型号）/ board（开发板）/ module.<名称>（模块型号，如 module.oled）/ serial.baud / interface.<名称> / power 等'),
        question: z.string().describe('问用户的一句话，如"你用的 OLED 是 0.96 寸 I2C（SSD1306）还是 SPI 的？"'),
        why: z.string().optional().describe('为什么现在需要'),
        options: z.array(z.string()).optional().describe('可选答案，最多 6 个'),
      },
      async ({ key, question, why, options }) => {
        if (!ctx.projectPath || !ctx.ctxSvc || !ctx.askUser) return text({ error: '当前不是项目对话，请直接在回复里询问用户' });
        const hp = ctx.ctxSvc.load(ctx.projectPath).hardware_profile;
        const known = key === 'mcu' ? (hp.mcu ? { value: hp.mcu, source: hp.mcu_source || 'user' } : null) : (hp.facts || []).find((f) => f.key === key && ['user', 'user_confirmed'].includes(f.source));
        if (known && known.value) return text({ already_known: true, key, value: known.value, note: '项目档案里已经有这一项，不需要再问用户' });
        const r = await ctx.askUser({ kind: 'info', key, question, why: why || '', options: (options || []).slice(0, 6) });
        if (r.decision !== 'answer') return text({ cancelled: true, note: r.note || '用户取消了提问（停止了本轮）' });
        const a = r.answer || {};
        if (a.choice === 'unknown') {
          await ctx.ctxSvc.setHardwareFact(ctx.projectPath, { key, value: '', label: question, note: '用户表示不知道' }, { source: 'user_unknown' }).catch(() => {});
          return text({ status: 'unknown', note: '用户不知道。请告诉用户怎么查（看芯片丝印、开发板标签、购买页面或原理图），需要时可以先按最常见的情况写成可修改的宏，并明确标注"待确认"；不能把猜测当成事实' });
        }
        if (a.choice === 'recommend') return text({ status: 'needs_recommendation', note: '用户希望你推荐。请给出推荐值和依据（chip_info / chip_select / 官方资料），说明这是推荐，再用 memory_propose（kind=hardware）提交，等用户确认；在用户确认前不要当成已确认的事实' });
        const value = String(a.value || '').trim();
        if (!value) return text({ status: 'unknown', note: '用户没有填写' });
        const res = (await ctx.ctxSvc.setHardwareFact(ctx.projectPath, { key, value, label: question }, { source: 'user_confirmed' })).result;
        if (res.conflict) return text({ status: 'conflict', key, existing: res.existing, offered: res.offered, note: `项目档案里这一项已经是"${res.existing}"，和用户刚才回答的"${res.offered}"不一致。请向用户指出并请用户确认用哪一个（用户确认后可以在项目档案里修改），不要自行选择` });
        if (ctx.onWiring) ctx.onWiring(ctx.ctxSvc.load(ctx.projectPath));
        return text({ status: 'confirmed', key, value, saved: true, note: '已记入项目档案，所有对话都能看到' });
      }),

    tool('workdir_ask', '请用户选择或输入本对话的工作目录（工程文件夹）。这个对话没有关联工程、也没有确认过工作目录时，任何需要创建 / 修改文件、执行命令、编译或安装驱动的任务都要先调用它；'
      + '纯问答、查资料、计算不需要。用户取消或不回答时保持等待，不要把文件写到其他位置。',
      {
        reason: z.string().describe('为什么需要工作目录，一句话，例如"要生成 led.c 和 main.c"'),
        suggested_name: z.string().optional().describe('建议的新文件夹名（用户新建目录时作为参考），例如 led-demo'),
      },
      async ({ reason, suggested_name }) => {
        const cur = ctx.workDir ? ctx.workDir() : '';
        if (cur) return text({ ok: true, already_confirmed: true, dir: cur, note: '本对话已经有确认的工作目录，直接使用' });
        if (!ctx.askUser) return text({ ok: false, error: '无法弹出选择卡片，请在回复里请用户在标题栏"工作目录"处选择文件夹' });
        const r = await ctx.askUser({ kind: 'workdir', question: '这个任务需要一个工作目录', why: reason, suggested: suggested_name || '' });
        if (r.decision !== 'answer' || !r.answer || !r.answer.dir) return text({ ok: false, cancelled: true, note: r.note || '用户还没有选择工作目录。请等待用户选择后再继续，不要写任何文件，也不要使用默认目录。' });
        return text({ ok: true, dir: r.answer.dir, note: `工作目录已确认：${r.answer.dir}。本轮写文件请使用这个目录下的绝对路径；执行命令请以 cd "${r.answer.dir}" && 开头。` });
      }),

    tool('wave_stats', '波形分析：对串口助手最近收到的数值数据做统计（每个通道的最小值、最大值、均值、标准差、峰峰值、估算频率、采样率）。单片机按 "数值1,数值2\\n" 的格式打印即可。',
      { seconds: z.number().min(1).max(120).optional().describe('统计最近多少秒，默认 10') },
      async ({ seconds }) => text(ctx.serial.waveStats(seconds || 10))),

    tool('driver_list', '列出 ZCraft 内置的模块驱动库（OLED、DHT11、DS18B20、HC-SR04、MPU6050、BH1750、LCD1602、按键、红外、舵机、TB6612、WS2812、printf 重定向等）。',
      {}, async () => {
        const A = ctx.assets && ctx.assets();
        const own = A ? A.list() : [];
        return text({
          note: '验证等级：unverified 未验证 / host_syntax 只做过主机语法检查（没有在目标芯片上编译或运行）/ host_logic 用模拟器件在电脑上测试过命令和换算（没有接过真实器件）/ target_build 目标编译通过 / hardware 真机验证通过。向用户推荐驱动时如实说明等级，不要说成"已验证可用"。'
            + '1.23 起还有工程资产：trust=published 是后台审核发布的（带版本号）、local_reviewed 是用户自己项目里沉淀并通过独立审查的；evidence 是它们在原项目里拿到的证据。同一个模块，优先用证据更强、平台匹配的那一个。',
          drivers: kb.drivers().filter((d) => !d.hidden).map((d) => ({ id: d.id, trust: 'builtin', name: d.name, platforms: d.platforms, desc: d.desc, wiring: d.wiring, verify: d.verify || { level: 'unverified' } })),
          assets: own.map((x) => ({ id: x.id, trust: x.trust, version: x.version || undefined, name: x.name, module: x.module, platforms: x.platforms, chips: x.chips, desc: x.desc, api: x.api, wiring: x.wiring, limits: x.limits, evidence: Object.keys(require('./assets').EVIDENCE_NAMES).filter((k) => x.evidence && x.evidence[k]).map((k) => require('./assets').EVIDENCE_NAMES[k]) })),
        });
      }),

    tool('driver_install', '把内置驱动（含依赖的 zc_port 移植层）复制到当前工程的指定子目录。复制后还需要把 .c 文件添加到 Keil 工程分组、添加头文件路径，并定义平台宏 ZC_PLATFORM_HAL / ZC_PLATFORM_STD / ZC_PLATFORM_C51。',
      {
        id: z.string().describe('驱动 id，见 driver_list（as_ / loc_ 开头的是工程资产）'),
        dest: z.string().optional().describe('相对工程根目录的子目录，默认 Hardware'),
        version: z.number().int().optional().describe('工程资产的版本号，不填用最新的可用版本'),
        overwrite: z.boolean().optional().describe('工程里已有同名但内容不同的文件时是否覆盖，默认不覆盖'),
      },
      async ({ id, dest, version, overwrite }) => {
        // 1.23.0：工程资产（as_ 后台发布 / loc_ 本机沉淀）——按版本复制并写锁定文件，已有的不同内容不覆盖
        if (/^(as|loc)_/.test(id)) {
          const A = ctx.assets && ctx.assets();
          if (!A) return text({ ok: false, message: '资产库不可用' });
          try {
            const r = A.install(cwd(), id, { version: version || null, dest: dest || 'Hardware', overwrite: !!overwrite });
            return text({ ok: true, version: r.version || undefined, copied: r.written, kept: r.kept.length ? { files: r.kept, note: '工程里已有同名文件且内容不同，没有覆盖（需要时 overwrite=true）' } : undefined, lock: '.zcraft/assets.lock.json', next: '把 .c 加进工程（Keil 分组 / CMake / Makefile），按资产说明的接口初始化；引脚、外设句柄按用户的硬件传入。' });
          } catch (e) { return text({ ok: false, message: e.message }); }
        }
        const target = path.resolve(cwd(), dest || 'Hardware');
        if (!target.startsWith(path.resolve(cwd()))) return text('目标目录必须在工程文件夹内');
        const files = kb.installDriver(id, target);
        return text({ copied: files.map((f) => path.relative(cwd(), f)), next: '请把 .c 文件加入 Keil 工程，Include Paths 添加该目录，C/C++ → Define 中加入平台宏（如 ZC_PLATFORM_STD），并在 main 开头调用 zc_port_init()。' });
      }),

    /* ---------------- 1.23.0 工程资产中心 ---------------- */
    tool('asset_propose', '把这个项目里已经跑通的驱动 / 模块沉淀成可复用资产。适用：一个外设或传感器的驱动在当前源码上已经编译通过（最好已经上板运行或测试通过），而且以后别的项目也会用到。'
      + '程序会：检查文件（只收 .c/.h、自包含、无敏感内容）→ 核对证据是否对应当前源码 → 在独立会话里审查能否通用（你看不到也不能影响审查）。通过的存进本机资产库，再问用户要不要共享给其他用户（共享后由后台人工审核发布）。'
      + '只放驱动本身，不放 main.c 和业务逻辑；引脚、外设句柄最好做成参数。没通过时如实告诉用户原因，不要为了通过去改证据或绕过检查。',
      {
        files: z.array(z.string()).min(1).max(12).describe('驱动文件（相对工程目录的 .c/.h）'),
        name: z.string().min(2).max(80).describe('资产名称，如"DS18B20 温度传感器驱动（HAL，单总线）"'),
        module: z.string().max(60).optional().describe('器件型号，如 DS18B20'),
        category: z.enum(['sensor', 'display', 'comm', 'motor', 'storage', 'power', 'input', 'other']).optional(),
        platforms: z.array(z.enum(['HAL', 'LL', 'STD', 'C51', 'Arduino', 'ESP-IDF', 'Zephyr', 'FreeRTOS', 'GENERIC'])).optional(),
        chips: z.array(z.string().max(30)).max(10).optional().describe('验证过的芯片 / 系列，如 STM32F103C8T6'),
        desc: z.string().max(400).optional(),
        api: z.array(z.string().max(160)).max(20).optional().describe('主要接口，如 "int ds18b20_read(float *t)：成功返回 0"'),
        wiring: z.string().max(300).optional(),
        sources: z.array(z.string().max(200)).max(10).optional().describe('参考资料：手册名称和页码、官方例程'),
        limits: z.array(z.string().max(200)).max(10).optional().describe('已知限制'),
        license: z.enum(['user_own', 'MIT', 'BSD-3-Clause', 'Apache-2.0', 'ST-BSD', 'public_domain']).optional().describe('来源许可：用户自己写的 user_own；改自官方例程的写对应许可'),
      },
      async (a) => {
        const A = ctx.assets && ctx.assets();
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!A || !root) return text({ ok: false, message: '需要项目文件夹才能沉淀资产。' });
        let specs = '';
        try { const dir = path.join(root, '.zcraft', 'hw-specs'); for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).slice(-3)) specs += fs.readFileSync(path.join(dir, f), 'utf8').slice(0, 3000) + '\n'; } catch { /* 没有硬件研究记录 */ }
        const rec = await A.propose({
          root, files: a.files, ctxSvc: require('./project').ctxSvc, specs, projectName: ctx.projectName ? ctx.projectName() : '',
          meta: { name: a.name, module: a.module, category: a.category, platforms: a.platforms, chips: a.chips, desc: a.desc, api: a.api, wiring: a.wiring, sources: a.sources, limits: a.limits, license: a.license },
          review: ctx.isolatedAsk ? (prompt, system, valid) => ctx.isolatedAsk(prompt, system, valid) : null,
        });
        const out = { ok: rec.status === 'local_reviewed', id: rec.id, status: rec.status, evidence: Object.keys(require('./assets').EVIDENCE_NAMES).filter((k) => rec.evidence && rec.evidence[k]).map((k) => require('./assets').EVIDENCE_NAMES[k]), reasons: rec.reasons, hints: rec.check && rec.check.hints, review: rec.review, duplicate: rec.duplicate || undefined };
        if (rec.status !== 'local_reviewed') return text({ ...out, next: '没有通过：如实告诉用户原因。能修的（例如把写死的引脚改成参数、补上头文件）修好、重新编译 / 验证后可以再提一次。' });
        return text({ ...out, next: '已存进这台电脑的资产库，以后这台电脑上的项目可以直接用（driver_install）。告诉用户这件事。' });
      }),

    tool('asset_status', '查看当前工程用到的工程资产：版本、是否被撤回、有没有新版本、工程里的副本是否被改过。修改或排查用了资产的模块前、交付前看一下；被撤回的要告诉用户并给出处理建议。',
      {},
      async () => {
        const A = ctx.assets && ctx.assets();
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!A || !root) return text({ ok: false, message: '没有项目文件夹' });
        try { await A.sync(); } catch { /* 离线时用缓存 */ }
        const st = A.status(root);
        return text({ ok: true, items: st, note: st.length ? undefined : '这个工程没有通过 driver_install 安装过工程资产' });
      }),

    /* ---------------- 1.15.0 官方例程库 ---------------- */
    tool('example_search', '在 ST 官方例程库（STM32Cube 固件包的 HAL / LL 基础例程，STM32F0 / F1 / F4 / G0 共 455 个）里检索和需求最接近的例程。写某个外设的驱动或功能前先查：照官方例程的初始化顺序、时钟和中断配置来写，比从空白写可靠。'
      + 'query 用中文或英文描述功能（"串口中断收发""PWM 呼吸灯""ADC DMA 连续采样""看门狗"）；默认按项目主控的系列检索。结果里 uses_board_bsp=true 的例程用了 ST 开发板的板级驱动，只能参考写法，不能直接编译。GD32 没有收录官方例程，会给出 STM32 对应系列的例程，只参考流程、函数要按 GD32 标准库改写。',
      {
        query: z.string().min(2).max(200),
        family: z.enum(['F0', 'F1', 'F4', 'G0']).optional().describe('指定系列；默认按项目主控'),
        api: z.enum(['HAL', 'LL']).optional().describe('只看 HAL 或 LL 例程'),
      },
      async ({ query, family, api }) => {
        const L = exampleLib();
        if (!L) return text({ ok: false, need_pack: 'examples', message: '官方例程库还没有安装（约 0.5 MB）：调用 chip_pack_install（pack=examples）安装后再检索。' });
        const mcu = ctx.mcu ? ctx.mcu() : '';
        const r = L.search(query, { mcu, family, api });
        if (!r.family && !family) return text({ ok: false, message: `例程库收录的是 STM32F0 / F1 / F4 / G0，${mcu ? '项目主控 ' + mcu + ' 不在其中' : '项目没有设置主控型号'}；可以用 family 指定一个相近的系列参考。` });
        return text({ ok: true, family: r.family.family, note: r.family.note, total_matches: r.total, results: r.results, next: r.results.length ? '用 example_read 读最接近的例程（说明、文件列表、main.c）；空工程可以用 example_start 把不依赖 BSP 的例程复制进来先跑通' : '没有找到相关例程，换个说法（外设名，如 USART、TIM、ADC）再试' });
      }),

    tool('example_read', '读官方例程：说明（做什么、用到的引脚和时钟、原开发板）、文件列表和某个文件的内容（默认 main.c；还可以读 Src/stm32xxx_it.c 中断函数、Inc/main.h 等）。参考它的写法改写到用户的工程里时，引脚、时钟、串口号要按用户的硬件改。',
      { id: z.string().max(200).describe('example_search 结果里的 id'), file: z.string().max(200).optional().describe('例程内的相对路径，默认 main.c') },
      async ({ id, file }) => {
        const L = exampleLib();
        if (!L) return text({ ok: false, need_pack: 'examples', message: '官方例程库还没有安装：调用 chip_pack_install（pack=examples）' });
        try { return text({ ok: true, ...L.read(id, file) }); } catch (e) { return text({ ok: false, message: e.message }); }
      }),

    tool('example_start', '把一个官方例程复制进项目作为起点（只能用于还没有 C 源文件的空工程；会写入 Src / Inc 下的例程文件和一份 EXAMPLE_SOURCE.txt 说明来源与许可，需要用户确认）。复制后先 gcc_build、烧录跑通原例程，再一步步改成用户要的功能（引脚、时钟按用户的板子改）。用了开发板 BSP 的例程不能复制。',
      { id: z.string().max(200), reason: z.string().max(200).optional().describe('一句话说明为什么选这个例程（显示给用户）') },
      async ({ id }) => {
        const L = exampleLib();
        if (!L) return text({ ok: false, need_pack: 'examples', message: '官方例程库还没有安装：调用 chip_pack_install（pack=examples）' });
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录：先调用 workdir_ask 请用户选择工程文件夹。' });
        try {
          const r = L.copyInto(id, root);
          const e = L.get(id);
          const mcu = ctx.mcu ? ctx.mcu() : '';
          return text({ ok: true, copied: r.files, note: `已复制 ${e.title}（原开发板 ${e.board}，芯片 ${e.chip}）。${mcu && e.chip && !mcu.toUpperCase().startsWith(e.chip.slice(0, 9)) ? `用户的主控是 ${mcu}，和原例程的 ${e.chip} 不同：先检查 main.c 里的引脚（LED、串口）和时钟配置是否适用于用户的板子。` : ''}下一步：gcc_build 编译，烧录后按例程说明验证，跑通后再修改。` });
        } catch (e) { return text({ ok: false, reason: e.code || 'error', message: e.message }); }
      }),

    /* ---------------- 1.15.0 逻辑分析仪 ---------------- */
    tool('la_status', '逻辑分析仪状态：电脑上有没有 sigrok-cli、接了哪些逻辑分析仪（24MHz fx2lafw 兼容板、DSLogic），以及项目里已有的捕获文件。',
      {},
      async () => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        const st = ctx.logicCap ? await ctx.logicCap.status() : { sigrok: false };
        return text({ ...st, captures: root ? require('./logiccap').listCaptures(root).slice(0, 10).map((c) => c.file) : [], import_formats: 'PulseView .sr、DSView .dsl、VCD、CSV（放进项目文件夹即可，或在右侧"逻辑分析"里导入）' });
      }),

    tool('la_capture', '用逻辑分析仪采集一段波形（需要电脑上有 sigrok-cli，见 la_status），保存到项目的 .zcraft/captures。采集只读信号，不影响开发板。'
      + 'samplerate 至少是信号最高频率的 4 倍（串口 115200 用 2M 以上，I2C 400k 用 4M 以上，SPI 用时钟的 4–8 倍，24MHz 分析仪最高 24M）；duration_ms 覆盖要观察的通信（默认 1000）；trigger 例如 "D0=f"（D0 下降沿开始），等信号出现再采。'
      + '采集前确认分析仪的地线和开发板共地、通道接到了哪个信号（不知道就先用 user_action_request 问用户）。',
      {
        samplerate: z.string().max(10).optional().describe('如 4M、24M、500k，默认 4M'),
        duration_ms: z.number().int().min(1).max(60000).optional(),
        channels: z.array(z.string().max(8)).max(16).optional().describe('只采这些通道，如 ["D0","D1"]'),
        trigger: z.string().max(40).optional(),
      },
      async (a) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录：先调用 workdir_ask。' });
        if (!ctx.logicCap) return text({ ok: false, message: '逻辑分析仪不可用' });
        try {
          const r = await ctx.logicCap.capture({ dir: require('path').join(root, '.zcraft', 'captures'), ...a });
          const L = require('./logic');
          const cap = L.readCapture(r.file);
          return text({ ok: true, file: require('path').relative(root, r.file).split(require('path').sep).join('/'), ...L.summary(cap), next: '用 la_decode 按协议解码（指定通道），或 la_compare 和固件应发的内容对比' });
        } catch (e) { return text({ ok: false, reason: e.code || 'error', message: e.message }); }
      }),

    tool('la_decode', '解码逻辑分析仪捕获的协议数据：uart（rx 通道，baud 不填自动判断）、i2c（scl、sda）、spi（sck、mosi、miso、cs，cpol / cpha 默认按空闲电平和模式 0）、can（rx 接 CAN 收发器的 RX 脚，bitrate 不填自动判断）。'
      + 'file 默认最近一次采集（"last"），也可以是项目里的 .sr / .dsl / .vcd / .csv。channels 写通道名或序号，如 {"scl":"D0","sda":"D1"}。结果给出解码出的数据、错误（NACK、帧错误、CRC）和提示。',
      {
        protocol: z.enum(['uart', 'i2c', 'spi', 'can']),
        channels: z.record(z.string(), z.string()).describe('uart: rx；i2c: scl, sda；spi: sck, mosi, miso, cs；can: rx'),
        file: z.string().max(300).optional(),
        baud: z.number().int().positive().optional(), bitrate: z.number().int().positive().optional(),
        parity: z.enum(['none', 'even', 'odd']).optional(), invert: z.boolean().optional(),
        cpol: z.number().int().min(0).max(1).optional(), cpha: z.number().int().min(0).max(1).optional(), lsb_first: z.boolean().optional(), bits: z.number().int().min(4).max(16).optional(),
      },
      async (a) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录' });
        const L = require('./logic');
        try {
          const f = require('./logiccap').resolveCapture(root, a.file);
          const cap = L.readCapture(f);
          const r = L.decode(cap, a.protocol, { ...a.channels, ...a });
          return text({ file: require('path').relative(root, f).split(require('path').sep).join('/'), ...L.brief(r) });
        } catch (e) { return text({ ok: false, message: e.message }); }
      }),

    tool('la_compare', '把逻辑分析仪解码出的实际总线数据和固件应该发出的内容对比，逐条给出是否一致。参数同 la_decode，另加 expected：'
      + 'uart {"text":"OK\\r\\n"} 或 {"hex":"AA 55"}；i2c [{"addr":"0x3C","write":"00 AE"},{"addr":"0x68","read":6}]（7 位地址，按顺序）；spi [{"mosi":"9F","miso":"EF 40 18"}]（按片选周期顺序）；can [{"id":"0x123","data":"01 02"}]。'
      + 'expected 要来自固件代码（你写的发送内容、驱动里的命令序列），不要从解码结果反推。',
      {
        protocol: z.enum(['uart', 'i2c', 'spi', 'can']),
        channels: z.record(z.string(), z.string()),
        expected: z.any(),
        file: z.string().max(300).optional(),
        baud: z.number().int().positive().optional(), bitrate: z.number().int().positive().optional(),
        cpol: z.number().int().min(0).max(1).optional(), cpha: z.number().int().min(0).max(1).optional(),
      },
      async (a) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录' });
        const L = require('./logic');
        try {
          const f = require('./logiccap').resolveCapture(root, a.file);
          const r = L.decode(L.readCapture(f), a.protocol, { ...a.channels, ...a });
          if (r.ok === false) return text(r);
          const c = L.compare(r, typeof a.expected === 'string' ? JSON.parse(a.expected) : a.expected);
          return text({ ok: true, pass: c.pass, checks: c.checks, decoded_warnings: r.warnings, summary: c.pass ? '总线上的实际数据和固件应发的内容一致' : '有不一致的地方，见 checks' });
        } catch (e) { return text({ ok: false, message: e.message }); }
      }),

    tool('schematic_query', '查原理图：找出某个信号 / 元件 / 引脚接在主控的哪个脚上，以及每个主控引脚接了什么。会穿过串联电阻、电感、磁珠、0 欧、跳线追到真正的器件，并标出上拉 / 下拉。'
      + 'query 写关键词，多个用逗号分隔：引脚名（PA9）、主控引脚号（30）、网络名的一部分（LED、SCL、UART1_TX）、元件位号（R68、U3、J2）、元件型号（DHT11、CH340，3 个字符以上）；query 为空时列出主控全部引脚的连接。'
      + '原理图来源：项目里导入过的网表 / Altium Smart PDF（.zcraft/schematic.json）。还没导入时，用 file 指定项目里的网表（.net / .NET / .asc / KiCad .xml）或 Altium Smart PDF；不知道文件名时先不带参数调用，结果里会列出项目里找到的候选文件。'
      + '写代码前确认引脚、排查"接哪了"时用它，不要凭猜测；结论以原理图为准，但原理图和实物可能不一致（飞线、改板），关键处请用户确认。',
      {
        query: z.string().max(300).optional().describe('关键词，逗号分隔；为空时列出主控全部引脚'),
        file: z.string().max(300).optional().describe('导入 / 重新导入项目里的原理图文件（相对项目文件夹）'),
        mcu_ref: z.string().max(20).optional().describe('主控的位号（如 U1）；自动判断错时指定'),
      },
      async ({ query, file, mcu_ref }) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '查原理图需要在项目里进行' });
        const S = require('./schematic');
        let data = null;
        let imported = null;
        try {
          if (file) { data = await S.importFile(root, file); imported = file; }
          else data = S.load(root);
        } catch (e) {
          return text({ ok: false, reason: e.code || 'parse_error', message: e.message });
        }
        if (!data) {
          const cands = S.candidates(root);
          return text({ ok: false, reason: 'no_schematic', message: cands.length ? '项目还没有导入原理图。下面是项目文件夹里可能的原理图文件：用 file 参数导入（网表最准确；PDF 只支持 Altium 的 Smart PDF）。' : '项目文件夹里没有找到网表或 PDF。请用户从 EDA 导出网表（嘉立创 EDA 选 PADS 或 Protel2，Altium 选 Protel，KiCad 选 KiCad 格式）放进项目文件夹，或在项目设置 → 接线里导入。', candidates: cands });
        }
        const m = new S.Model(data, { mcu: ctx.mcu ? ctx.mcu() : '', mcuRef: mcu_ref || '' });
        const head = { ok: true, source: data.source || '（项目设置里导入）', format: data.format, imported: imported ? `已从 ${imported} 导入并保存` : undefined, components: data.comps.length, nets: data.nets.length,
          mcu: m.mcu ? `${m.mcu.ref}${m.mcu.value ? '（' + m.mcu.value + '）' : ''}${m.mcuGuessed ? '（按连接数推断的主控，不对时用 mcu_ref 指定）' : ''}` : '没有找到主控', pin_names: m.pinMapSource || (m.mcu ? '原理图里没有引脚名，只有引脚号（这颗芯片没有内置引脚表）' : '') };
        if (!m.mcu) return text({ ...head, ok: false, message: '原理图里没有识别出主控：用 mcu_ref 指定主控位号（如 U1）。', candidates: data.comps.slice(0, 30).map((c) => c.ref + (c.value ? ' ' + c.value : '')) });
        if (!query || !query.trim()) {
          const pins = m.mcuPins();
          const sig = pins.filter((p) => !p.power);
          return text({ ...head, mcu_pins: sig.length, power_pins: pins.length - sig.length, connections: sig.slice(0, 120).map(S.fmtPin), truncated: sig.length > 120 ? `只列出前 120 个，其余用 query 查询` : undefined });
        }
        const r = m.query(query);
        return text({ ...head, query, matches: r.pins.map(S.fmtPin), not_on_mcu: r.other.filter((o) => !o.none), not_found: r.other.filter((o) => o.none).map((o) => o.term), note: r.pins.length ? undefined : '没有找到连到主控的匹配项（not_on_mcu 里是没有连到主控的元件 / 网络）' });
      }),

    tool('unattended_report', '【只在无人值守模式下使用】报告无人值守任务的结果：passed（满足验收条件，evidence 必须贴上串口输出 / 测试结果原文）、failed（确定做不到，summary 写明试过什么、卡在哪里、建议下一步）、need_user（需要用户动手或提供信息，summary 写清楚要用户做什么）。报告后本轮结束，程序生成结束报告并通知用户。',
      {
        status: z.enum(['passed', 'failed', 'need_user']),
        summary: z.string().max(3000).describe('做了什么、结果如何；need_user 时写清要用户做什么'),
        evidence: z.string().max(3000).optional().describe('证据原文：串口输出、serial_test 结果、调试读到的值'),
      },
      async (a) => {
        if (!ctx.unattendedReport) return text({ ok: false, message: '当前不是无人值守模式' });
        try { return text(ctx.unattendedReport(a)); } catch (e) { return text({ ok: false, message: e.message }); }
      }),

    /* ---------------- 1.13.0 在线调试（GDB）与 RTT ---------------- */
    tool('debug_start', '开始在线调试（GDB）：连接调试器（ST-Link / DAP-Link / J-Link），可以下断点、单步、看变量和调用栈、定位崩溃（HardFault）到源码行。'
      + '支持 STM32F0 / F1 / F4 / G0 和 GD32（用 GCC 编译出的 build/zcraft-gcc/firmware.elf；调试前芯片里的程序要和这个 elf 一致，不一致先 gcc_flash）。'
      + 'mode=reset：复位并停在程序开头（之后设断点、continue）；mode=attach：不复位，暂停在程序当前执行的位置（"卡死了 / 没反应 / 不知道跑到哪了"时用，配合 debug_inspect what=fault 看是否崩溃）。'
      + '会暂停芯片，需要用户授权。第一次使用需要安装"调试工具包"（结果里有 need_pack 时调用 chip_pack_install，pack=debug）。调试结束后调用 debug_stop（程序会继续运行）。',
      {
        mode: z.enum(['reset', 'attach']).default('reset').describe('reset = 复位并停在开头；attach = 不复位，停在当前位置'),
        elf: z.string().optional().describe('项目内的 .elf 相对路径，默认 build/zcraft-gcc/firmware.elf'),
      },
      async ({ mode, elf }) => {
        if (!ctx.debug) return text({ ok: false, message: '在线调试不可用' });
        const prj = ctx.getProject ? ctx.getProject() : null;
        if (!prj) return text({ ok: false, message: '在线调试需要在项目里进行' });
        try {
          const v = await ctx.debug.start({ project: prj, chatId: ctx.chatId, mode: mode || 'reset', elf });
          return text({ ok: true, ...v, next: mode === 'attach' ? '已暂停在程序当前位置：用 debug_inspect（what=fault）判断是否崩溃，或 backtrace 看调用栈。' : '已复位并暂停在程序开头：用 debug_control 设断点（break_add）后 continue。' });
        } catch (e) {
          return text({ ok: false, reason: e.reason || 'error', need_pack: e.pack || undefined, message: e.message, detail: e.detail ? String(e.detail).slice(-800) : undefined });
        }
      }),

    tool('debug_control', '控制正在进行的调试会话：continue（继续运行，等到停在断点或超时）、halt（暂停）、step（单步，进入函数）、next（单步，跳过函数）、finish（运行到当前函数返回）、until（运行到某一行 / 函数）、reset（复位并暂停）、break_add / break_remove / break_list（断点，位置写 文件名:行号 或 函数名，可加条件）。'
      + '每次返回停下的位置和附近的源码。continue 时用 wait_ms 控制最多等多久（默认 3 秒，最多 60 秒），没停下就报告"仍在运行"。',
      {
        action: z.enum(['continue', 'halt', 'step', 'next', 'finish', 'until', 'reset', 'break_add', 'break_remove', 'break_list']),
        location: z.string().max(300).optional().describe('until / break_add 的位置：main.c:42、Core/Src/main.c:42 或函数名 HAL_UART_RxCpltCallback'),
        condition: z.string().max(200).optional().describe('断点条件（C 表达式），如 count == 10'),
        id: z.string().optional().describe('break_remove 的断点编号，"all" 删除全部'),
        wait_ms: z.number().int().min(100).max(60000).optional(),
      },
      async ({ action, location, condition, id, wait_ms }) => {
        if (!ctx.debug) return text({ ok: false, message: '在线调试不可用' });
        try {
          const s = ctx.debug.current(ctx.projectId);
          if (action === 'break_add') return text({ ok: true, breakpoint: await s.breakAdd(location, { condition }), breakpoints: s.view().breakpoints.length });
          if (action === 'break_remove') { await s.breakDel(id || 'all'); return text({ ok: true, breakpoints: s.view().breakpoints }); }
          if (action === 'break_list') return text({ ok: true, breakpoints: s.view().breakpoints, state: s.state });
          return text({ ok: true, ...(await s.run(action, { location, wait_ms })) });
        } catch (e) {
          return text({ ok: false, reason: e.reason || 'error', message: e.message });
        }
      }),

    tool('debug_inspect', '在调试会话里查看程序状态（芯片需要处于暂停状态，运行中会先暂停）：backtrace（调用栈）、locals（当前函数的参数和局部变量）、eval（表达式，如 counter、huart1.Instance->BRR、*buf@8，也可以赋值 x=5）、memory（读内存，address + length）、registers（内核寄存器）、fault（崩溃分析：是否进入 HardFault 等，读故障寄存器，定位出错的函数和源码行，说明原因）。',
      {
        what: z.enum(['backtrace', 'locals', 'eval', 'memory', 'registers', 'fault']),
        expressions: z.array(z.string().max(200)).max(10).optional().describe('eval 用：要计算的表达式，最多 10 个'),
        address: z.string().max(60).optional().describe('memory 用：地址或表达式，如 0x20000000、&rx_buf'),
        length: z.number().int().min(1).max(1024).optional().describe('memory 用：字节数，默认 64'),
        frame: z.number().int().min(0).max(30).optional().describe('locals 用：第几层栈帧，默认 0（当前）'),
      },
      async ({ what, expressions, address, length, frame }) => {
        if (!ctx.debug) return text({ ok: false, message: '在线调试不可用' });
        try {
          const s = ctx.debug.current(ctx.projectId);
          if (what === 'fault') return text({ ok: true, ...(await s.fault()) });
          if (s.state === 'running') { await s.run('halt'); }
          if (what === 'backtrace') return text({ ok: true, state: s.state, backtrace: await s.backtrace(16) });
          if (what === 'locals') return text({ ok: true, frame: frame || 0, locals: await s.locals(frame || 0) });
          if (what === 'eval') {
            const out = [];
            for (const ex of (expressions || []).slice(0, 10)) { try { out.push({ expr: ex, value: await s.evaluate(ex) }); } catch (e) { out.push({ expr: ex, error: e.message }); } }
            return text({ ok: true, values: out });
          }
          if (what === 'memory') {
            if (!address) return text({ ok: false, message: 'memory 需要 address' });
            const m = await s.readMemory(address, length || 64);
            const hex = (m.contents || '').match(/.{1,2}/g) || [];
            const rows = [];
            for (let i = 0; i < hex.length; i += 16) rows.push(hex.slice(i, i + 16).join(' '));
            return text({ ok: true, begin: m.begin, bytes: hex.length, hex: rows });
          }
          if (what === 'registers') {
            const names = ['pc', 'sp', 'lr', 'r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r12', 'xpsr', 'msp', 'psp', 'primask', 'control'];
            const out = {};
            for (const n of names) { const v = await s.reg(n); if (v != null) out[n] = '0x' + v.toString(16).toUpperCase().padStart(8, '0'); }
            return text({ ok: true, registers: out });
          }
          return text({ ok: false, message: '未知查看项' });
        } catch (e) {
          return text({ ok: false, reason: e.reason || 'error', message: e.message });
        }
      }),

    tool('debug_stop', '结束在线调试会话：删除断点，让程序继续运行，释放调试器（之后可以下载程序、读寄存器快照）。调试完一定要调用。',
      {}, async () => {
        if (!ctx.debug) return text({ ok: false, message: '在线调试不可用' });
        return text(await ctx.debug.stop());
      }),

    tool('rtt_log', 'RTT 日志：通过调试器（ST-Link / DAP-Link / J-Link）读取单片机的打印输出，不需要 USB 转串口。action=start 开始读取（数据进入 ZCraft 串口助手，之后用 serial_log / serial_test 读取和验证，和串口一样），stop 停止，status 查看状态。'
      + '单片机程序里需要 RTT 代码：用 driver_install 安装 ZCraft 驱动库的 rtt（zc_rtt_init / zc_rtt_printf，与 SEGGER RTT 兼容），程序运行到 zc_rtt_init 之后才能读到。不需要暂停芯片，但需要用户授权使用调试器。',
      { action: z.enum(['start', 'stop', 'status']) },
      async ({ action }) => {
        if (!ctx.debug) return text({ ok: false, message: 'RTT 不可用' });
        if (action === 'status') return text({ ok: true, rtt: ctx.debug.status().rtt, serial: ctx.serial ? ctx.serial.status() : null });
        if (action === 'stop') return text(await ctx.debug.stopRtt());
        const prj = ctx.getProject ? ctx.getProject() : null;
        try {
          const r = await ctx.debug.startRtt({ project: prj });
          return text({ ...r, next: '用 serial_log（filter 可选）读取输出，或 serial_test 等待期望的内容。' });
        } catch (e) {
          return text({ ok: false, reason: e.reason || 'error', message: e.message, detail: e.detail ? String(e.detail).slice(-600) : undefined });
        }
      }),

    // ---------- 1.23.0：方案记录（决策、放弃的方案、假设、需要重新验证的内容） ----------
    tool('plan_record', '记录方案过程中的关键信息，存进项目的方案记录：做了什么关键决策（decision）、放弃了哪个方案及原因（abandon）、依赖了什么还没确认的假设（assumption）、哪些已完成的验证因为改动需要重做（verify）。'
      + '放弃一个方案、推翻一个假设、换技术路线时必须记录，后面的会话和续做会看到，避免重走老路。也可以把之前记录的假设标成已确认 / 已推翻（settle_id + settle）。只记录事实和理由，一两句话即可。',
      {
        kind: z.enum(['decision', 'abandon', 'assumption', 'verify']).optional(),
        text: z.string().max(600).optional().describe('内容'),
        evidence: z.string().max(400).optional().describe('依据：手册页码、编译 / 测试结果、实测现象'),
        scope: z.string().max(200).optional().describe('影响范围：哪些模块 / 文件'),
        settle_id: z.string().max(40).optional().describe('要标记的假设 id（pl_ 开头，见 list=true 的结果）'),
        settle: z.enum(['confirmed', 'refuted']).optional(),
        list: z.boolean().optional().describe('true 时只列出最近的记录'),
      },
      async ({ kind, text: t, evidence, scope, settle_id, settle, list }) => {
        const PL = require('./planlog');
        const root = ctx.planRoot && ctx.planRoot();
        if (!root) return text({ ok: false, message: '这个对话没有项目或工作目录，方案记录无处保存；直接在回复里说明即可。' });
        if (list) return text({ ok: true, entries: PL.load(root).entries.slice(-30) });
        if (settle_id) { const e = PL.settle(root, settle_id, settle || 'confirmed', evidence); return text(e ? { ok: true, entry: e } : { ok: false, message: '找不到这条假设' }); }
        if (!kind || !t) return text({ ok: false, message: '需要 kind 和 text' });
        const e = PL.add(root, { kind, text: t, evidence, scope, by: 'ai', task_id: ctx.taskId && ctx.taskId() });
        if (kind === 'abandon' && ctx.countReplan) ctx.countReplan();
        return text({ ok: !!e, id: e && e.id, note: kind === 'abandon' ? '已记录。换方案时保留已经验证正确的模块，只重做受影响的部分。' : '已记录' });
      }),

    tool('task_split', '把较大的需求拆成几个可以单独完成和验证的步骤，请用户确认后按步骤执行：每一步在新的会话里进行（上下文更短、更专注），项目要求、接线和前面步骤的结果会自动带过去。'
      + '适用：需求包含 3 个以上相对独立的功能模块（如同时要求传感器采集、显示、按键菜单、无线上报），或预计需要多轮编译调试。简单需求、单个功能、修一个 bug 不要拆分。'
      + '每一步要写清楚做什么和完成标准（最好能通过编译、串口输出或用户观察来验证）。用户确认后本轮立即结束，只简短告诉用户计划已开始，不要在本轮开始做第一步；用户选择不拆分时按原方式继续。',
      {
        goal: z.string().min(1).max(500).describe('总目标，一两句话'),
        steps: z.array(z.object({
          title: z.string().min(1).max(60).describe('步骤名称，如"OLED 显示驱动"'),
          detail: z.string().min(1).max(1200).describe('这一步具体做什么'),
          acceptance: z.string().max(300).optional().describe('完成标准，如"编译通过，OLED 第一行显示 Hello"'),
          depends_on: z.array(z.number().int().min(1).max(8)).optional().describe('依赖前面哪几步（步骤序号，从 1 开始）；不填 = 依赖上一步。被依赖的步骤没有通过，这一步不会执行'),
          verify: z.array(z.enum(['build', 'review', 'host_test', 'static', 'hardware'])).optional().describe('这一步必须拿到的证据：build 编译通过 / review 独立验收通过 / host_test 主机测试通过 / static 静态检查无错误 / hardware 实机运行过。程序按证据判定这一步是否完成，没有证据不算完成'),
        })).min(2).max(8),
      },
      async ({ goal, steps }) => {
        if (!ctx.planAsk) return text({ ok: false, message: '当前不能使用分步执行，请直接完成需求。' });
        const r = await ctx.planAsk({ goal, steps });
        if (!r || r.decision !== 'answer') return text({ ok: false, cancelled: true, message: (r && r.note) || '用户没有确认（任务已停止或卡片被关闭）。' });
        const a = r.answer || {};
        if (a.choice !== 'run') return text({ ok: true, split: false, message: '用户选择不拆分：请按原方式在本轮继续完成需求。' + (a.note ? `用户补充：${a.note}` : '') });
        const plan = ctx.planStart({ goal, steps: Array.isArray(a.steps) && a.steps.length ? a.steps : steps, note: a.note || '' });
        return text({ ok: true, split: true, plan_id: plan.id, total: plan.steps.length, message: `用户已确认分 ${plan.steps.length} 步执行，ZCraft 会在本轮结束后按顺序在新的会话里逐步执行。请用一两句话告诉用户计划已开始，然后立即结束本轮，不要开始做第一步。` });
      }),

    tool('doc_export','把一份文档生成为 Word（.docx）和 / 或 PDF 文件，保存到项目文件夹。用于用户要求的说明书、实验报告、设计文档、接线说明、测试报告、交付文档等。'
      + '正文用 Markdown 写：标题、段落、粗体 / 斜体、列表、表格、代码块、引用、分隔线；本地图片用 ![说明](相对项目文件夹的路径)，只支持项目文件夹内的 PNG / JPEG；单独一行 <!-- pagebreak --> 表示分页。'
      + '用户对格式有要求（封面、目录、页眉、横向、字号、纸张）就按要求设置。内容必须来自真实的项目记录和你确认过的信息，不要编造测试数据或结论；没有验证的内容要写明"未验证"。'
      + '不会覆盖已有文件（同名时自动加序号），除非 overwrite 为 true。生成后告诉用户文件位置。',
      {
        title: z.string().min(1).max(120).describe('文档标题'),
        content: z.string().min(1).max(2000000).describe('文档正文（Markdown）'),
        format: z.enum(['docx', 'pdf', 'both']).default('docx').describe('docx = Word；pdf；both = 同时生成两种'),
        file_path: z.string().optional().describe('保存位置，相对项目文件夹，如 docs/使用说明书.docx；默认 docs/<标题>。扩展名按 format 自动调整'),
        cover: z.boolean().optional().describe('是否加封面（标题、副标题、作者、日期）'),
        subtitle: z.string().max(200).optional(),
        author: z.string().max(100).optional().describe('作者 / 单位，用于封面和文档属性'),
        date: z.string().max(40).optional().describe('封面日期，如 2026-11-30'),
        toc: z.boolean().optional().describe('是否加目录'),
        header_text: z.string().max(100).optional().describe('页眉文字，不填则没有页眉'),
        page_numbers: z.boolean().optional().describe('页脚页码，默认有'),
        orientation: z.enum(['portrait', 'landscape']).optional().describe('纸张方向，默认纵向'),
        paper: z.enum(['A4', 'A5', 'Letter']).optional().describe('纸张，默认 A4'),
        font_size: z.number().min(8).max(16).optional().describe('正文字号（磅），默认 10.5（五号）'),
        overwrite: z.boolean().optional().describe('同名文件已存在时是否覆盖，默认 false'),
      },
      async (a) => {
        const root = ctx.projectPath || cwd();
        if (!root) return text({ ok: false, message: '没有项目文件夹，无法保存文档。请先选择或新建项目。' });
        const safeTitle = String(a.title).replace(/[\\/:*?"<>|\r\n\t]/g, '_').slice(0, 80) || '文档';
        let rel = (a.file_path || path.join('docs', safeTitle)).replace(/\\/g, '/');
        rel = rel.replace(/\.(docx|pdf|doc|md)$/i, '');
        const absBase = path.resolve(root, rel);
        const relCheck = path.relative(path.resolve(root), absBase);
        if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) return text({ ok: false, message: '保存位置必须在项目文件夹内' });
        const formats = a.format === 'both' ? ['docx', 'pdf'] : [a.format || 'docx'];
        const opts = {
          title: a.title, markdown: a.content, baseDir: root, cover: !!a.cover, subtitle: a.subtitle, author: a.author, date: a.date,
          toc: !!a.toc, headerText: a.header_text || '', pageNumbers: a.page_numbers !== false, orientation: a.orientation || 'portrait',
          paper: a.paper || 'A4', fontSize: a.font_size || 10.5,
        };
        const pick = (ext) => {
          let f = absBase + '.' + ext;
          if (a.overwrite) return f;
          for (let i = 2; fs.existsSync(f) && i < 1000; i++) f = `${absBase}(${i}).${ext}`;
          return f;
        };
        const out = [];
        try {
          for (const ext of formats) {
            const buf = ext === 'docx' ? require('./docxexport').toDocx(opts) : await require('./pdfexport').toPdf(opts);
            const f = pick(ext);
            fs.mkdirSync(path.dirname(f), { recursive: true });
            fs.writeFileSync(f, buf);
            out.push({ format: ext === 'docx' ? 'Word' : 'PDF', file: path.relative(root, f).replace(/\\/g, '/'), bytes: buf.length });
          }
        } catch (e) {
          return text({ ok: false, message: '生成文档失败：' + (e && e.message || e), saved: out });
        }
        const imgs = (a.content.match(/!\[[^\]]*\]\(([^)\s]+)/g) || []).length;
        if (ctx.ctxSvc && ctx.projectPath) await ctx.ctxSvc.saveReport(ctx.projectPath, 'doc_ai', { files: out.map((o) => o.file) }, { title: 'AI 生成文档：' + a.title, source: 'tool_result' }).catch(() => {});
        return text({ ok: true, saved: out, note: imgs ? '只有项目文件夹内的 PNG / JPEG 图片会嵌入文档，其他图片显示为"[图片：说明]"。' : undefined, tip: '目录（toc）在 Word / WPS 里打开后右键"更新域"即可生成页码。' });
      }),

    // ---------- 1.22.0：需求工程 ----------
    tool('req_analyze', '需求工程第一步：用户只给了一个想法（"做一个能远程监控鱼缸的设备""整理这份真题 PDF"），或需求明显不完整、会影响方案选择时调用。程序按产品类型列出要确认的问题（带按用户经验和预算算出的推荐值）和常见隐含需求（防水、看门狗、断电恢复……）。需求已经很具体（"PA9 改成 9600 波特率"）、或只是问问题时不要用。',
      { goal: z.string().describe('用户的原话或目标') },
      async ({ goal }) => {
        const known = {};
        if (ctx.ctxSvc && ctx.projectPath) { try { for (const f of ctx.ctxSvc.load(ctx.projectPath).hardware_profile.facts || []) if (f.value) known[f.key] = f.value; } catch { /* 忽略 */ } }
        const r = require('./reqeng').analyze({ goal, profile: ctx.profile ? ctx.profile() : {}, known });
        return text({ ...r, existing_requirements: ctx.ctxSvc && ctx.projectPath ? ctx.ctxSvc.load(ctx.projectPath).requirements.filter((x) => x.status === 'confirmed').map((x) => x.title) : [] });
      }),

    tool('req_confirm', '需求工程第二步：把明确需求、隐含需求和待确认问题交给用户确认（一张卡片，每个问题是选择题，带推荐值；multi=true 的可以多选；用户可以标"不确定，想多了解"）。程序会检查冲突（例如电池供电 + 每秒 WiFi 上报），生成带编号和验收标准的需求清单；项目对话里存进"开发要求"，独立验收按它核对。可以多轮：用户标了不确定的问题、或回答里引出新问题时，先用通俗的话解释各选项的区别、代价和适合谁，再调用一次 req_confirm，只问还没定的（可以拆成更细的选择题），上一轮确认的会保留、编号接着往下排。之后需求有变化用 memory_propose 提议修改。',
      {
        goal: z.string(),
        explicit: z.array(z.object({ title: z.string(), acceptance: z.string().describe('怎么判断做到了：数值、现象或测试方法'), content: z.string().optional() })).describe('用户原话里明确说了的'),
        implicit: z.array(z.object({ title: z.string(), acceptance: z.string(), content: z.string().optional() })).describe('没说但必须有的（可以从 req_analyze 的 implicit 里挑，也可以补充）'),
        to_confirm: z.array(z.object({ key: z.string(), question: z.string(), options: z.array(z.string()).optional(), recommend: z.string().optional(), why: z.string().optional(), acceptance: z.string().optional(), multi: z.boolean().optional().describe('可以多选'), explain: z.string().optional().describe('第二轮用：通俗解释各选项的区别') })).max(8).describe('影响方案、需要用户拍板的问题，每轮最多 8 个'),
        round: z.number().int().optional().describe('第几轮，第一轮不用填'),
      },
      async (a) => {
        const E = require('./reqeng');
        const errs = [...E.validateItems(a.explicit, '明确需求'), ...E.validateItems(a.implicit, '隐含需求')];
        if (errs.length) return text({ ok: false, errors: errs, note: '补全验收标准后再调用' });
        const profile = ctx.profile ? ctx.profile() : {};
        const needProfile = !profile.experience || !profile.budget;
        const pre = E.conflictsOf({ ...Object.fromEntries((a.to_confirm || []).map((q) => [q.key, q.recommend || ''])), ...profile });
        if (!ctx.askUser) return text({ ok: false, note: '当前环境不能弹出确认卡片，请在回复里列出待确认项请用户回答' });
        // 无人值守：没人回答，按推荐值确认，并在结果里标明
        const prevState = ctx.loadReqs ? ctx.loadReqs() : null;
        const round = a.round || (prevState && prevState.pending && prevState.pending.length ? (prevState.round || 1) + 1 : 1);
        const r = ctx.autopilotOn && ctx.autopilotOn() ? { decision: 'answer', answer: { answers: {}, note: '', auto: true } } : await ctx.askUser({ kind: 'reqs', goal: a.goal, round, explicit: a.explicit, implicit: a.implicit, to_confirm: a.to_confirm, profile_q: needProfile ? E.PROFILE_Q : [], conflicts: pre });
        if (r.decision !== 'answer') return text({ cancelled: true, note: r.note || '用户没有确认需求（停止了本轮）。不要继续按猜测开发。' });
        const ans = r.answer || {};
        if (ans.profile && ctx.saveProfile) ctx.saveProfile(ans.profile);
        const cont = round > 1 && prevState && Array.isArray(prevState.list);
        const fin = E.finalize({ goal: a.goal, explicit: a.explicit, implicit: a.implicit, to_confirm: a.to_confirm, answers: ans.answers || {}, profile: { ...profile, ...(ans.profile || {}) }, unsure: ans.unsure || [], previous: cont ? prevState.list : [], prevAnswers: cont ? prevState.answers || {} : {} });
        let saved = 0;
        const before = new Set(cont ? prevState.list.map((x) => x.id + x.title) : []);
        if (ctx.ctxSvc && ctx.projectPath && !ans.auto) {   // 无人值守自动确认的不写成"用户确认"，只存在这个对话里
          for (const q of fin.requirements.filter((x) => !before.has(x.id + x.title))) {
            try { await ctx.ctxSvc.addRequirement(ctx.projectPath, { title: `${q.id} ${q.title}`, content: q.content, acceptance: q.acceptance, kind: 'acceptance', priority: q.priority, status: 'confirmed' }, { source: 'user_confirmed' }); saved++; } catch { /* 单条失败不影响其它 */ }
          }
        }
        if (ctx.saveReqs) ctx.saveReqs({ list: fin.requirements, answers: fin.answers, pending: fin.pending, round });
        if (fin.pending.length) {
          return text({ ok: true, round, partial: true, confirmed_so_far: fin.requirements, unsure: fin.pending, user_note: ans.note || '', saved_to_project: saved || undefined,
            next: `用户对 ${fin.pending.length} 个问题还拿不准：先用通俗的话解释每个选项意味着什么（成本、难度、效果、适合什么情况），必要时拆成更小的选择题，然后再调用 req_confirm（round=${round + 1}），只问这些问题。已经确认的不用再问。` });
        }
        return text({ ok: true, round, auto_confirmed: ans.auto ? '无人值守：用户不在，全部按推荐值确认；最后的报告里要列出这些推荐值，请用户回来后核对' : undefined, requirements: fin.requirements, conflicts: fin.conflicts, user_note: ans.note || '', saved_to_project: saved || undefined,
          next: fin.conflicts.length ? '还有冲突没解决：先向用户说明取舍并请他选（可以直接在回复里问），再开始方案设计。' : '需求已确认：按清单设计方案和实现，交付前逐条对照验收标准。recommended_default 表示用户没改、沿用推荐值。' });
      }),

    tool('bom_budget', '物料清单和预算：列出要买的器件，程序给出每样的淘宝、拼多多搜索链接，常见模块给参考价区间（内置经验估计，不是实时价格），算出总价区间并和用户预算比较；save=true 时在工作目录存一份"物料清单与预算.csv"（Excel 能打开，带链接）。硬件方案定下来后、或用户问要买什么 / 要花多少钱时用。不认识的器件不编价格。',
      {
        items: z.array(z.object({ name: z.string().describe('器件名，例如 DS18B20 防水温度探头'), spec: z.string().optional().describe('型号 / 规格'), qty: z.number().optional(), keyword: z.string().optional().describe('搜索关键词（不填用名称 + 规格）') })).min(1).max(60),
        budget_yuan: z.number().optional().describe('用户的预算上限（元），不填用个人资料里的预算'),
        save: z.boolean().optional(),
      },
      async ({ items, budget_yuan, save }) => {
        const B = require('./bom');
        const prof = ctx.profile ? ctx.profile() : {};
        const est = B.estimate({ items, budget: budget_yuan != null ? budget_yuan : prof.budget });
        if (save) { const root = ctx.projectPath || (ctx.workDir && ctx.workDir()); if (root) { try { est.saved = path.relative(root, B.save(root, est)); } catch (e) { est.save_error = e.message; } } else est.save_error = '这个对话还没有工作目录，没有保存文件'; }
        est.how_to_show = '回复里用表格列出：器件、数量、参考单价、小计、[淘宝](链接)、[拼多多](链接)，最后写总价区间；明确说参考价不是实时价格。' + (est.verdict === 'over' ? '总价已经超过预算：给出能省钱的替换方案（更便宜的型号、去掉非必需的部件、先做最小可用版本），请用户选。' : est.verdict === 'maybe_over' ? '按高价买可能超预算：提醒用户优先买参考价低的店，或说明可以省掉哪些部件。' : '');
        return text(est);
      }),

    // ---------- 1.22.0：硬件研究、架构设计（独立会话） ----------
    tool('hw_research', '从数据手册里提取并复核器件规格：程序挑出相关页，一个独立会话逐条提取（带页码和原文摘录），程序核对原文确实在手册里，另一个独立会话再对照原文复核。用于引脚、电压、I2C 地址、寄存器、时序、初始化顺序这类"写错就烧板子或不工作"的信息。手册可以是工作目录里的 PDF，或上传后提取的文字文件。有 disputes 且 blocking=true 时不要按有争议的值往下做。结果存进项目的 .zcraft/hw-specs/。',
      {
        subject: z.string().describe('器件名，例如 SSD1306、MPU6050、STM32F103C8 的 USART'),
        question: z.string().describe('要查清楚什么，例如"I2C 地址、供电范围、上电初始化顺序和等待时间"'),
        file: z.string().describe('数据手册：PDF 或"xxx.提取文字.txt"（相对工作目录或绝对路径）'),
      },
      async ({ subject, question, file }) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!ctx.isolatedAsk) return text({ ok: false, message: '当前环境不支持独立会话' });
        const f = path.isAbsolute(file) ? file : path.join(root || '', file);
        if (!fs.existsSync(f)) return text({ ok: false, need_source: true, message: `找不到 ${file}。请用户上传数据手册（PDF），上传后会自动提取文字。` });
        let txt = '';
        try { txt = /\.pdf$/i.test(f) ? (await require('./upload').pdfText(f)).text : fs.readFileSync(f, 'utf8'); } catch (e) { return text({ ok: false, message: '读取手册失败：' + e.message }); }
        const H = require('./hwresearch');
        const r = await H.research({ ask: ctx.isolatedAsk, text: txt, subject, question, source: path.basename(f) });
        if (r.ok && root) { try { r.saved = H.save(root, subject, r); } catch { /* 存不了不影响结果 */ } }
        delete r.usage;
        return text(r);
      }),

    tool('arch_plan', '复杂任务的架构设计：另开一个独立会话，只看需求和项目硬件概况，给出模块划分、接口、关键技术选择（每项有候选和论证）、并发方案、风险、验证计划和假设；再由反向审查会话找问题，有阻塞问题时修订一次。方案带版本号存进项目。开发要按方案做；要推翻方案时再次调用并在 supersede_reason 写明原因（会记录哪些可以保留）。简单任务不要用。',
      { task: z.string().describe('要做的事（完整描述，独立会话看不到对话）'), supersede_reason: z.string().optional().describe('推翻上一版方案的原因') },
      async ({ task, supersede_reason }) => {
        if (!ctx.isolatedAsk) return text({ ok: false, message: '当前环境不支持独立会话' });
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        let reqs = ''; let hw = '';
        if (ctx.ctxSvc && ctx.projectPath) {
          try {
            const c = ctx.ctxSvc.load(ctx.projectPath);
            reqs = c.requirements.filter((x) => x.status === 'confirmed').slice(-40).map((x) => `- ${x.title}${(x.acceptance || []).length ? '（验收：' + x.acceptance.join('；') + '）' : ''}`).join('\n');
            const hp = c.hardware_profile;
            hw = [`主控：${hp.mcu || '未填'}`, ...(hp.wiring || []).slice(0, 40).map((w) => `接线：${w.device || ''} ${w.device_pin || ''} → ${w.mcu_pin || w.pin || ''}`), ...(hp.facts || []).filter((f) => f.value).slice(0, 30).map((f) => `${f.label || f.key}：${f.value}`)].join('\n');
          } catch { /* 读不到就按任务描述 */ }
        } else if (ctx.mcu) hw = `主控：${ctx.mcu() || '未填'}`;
        if (root) { try { const rp = path.join(root, '.zcraft', 'resource-plan.json'); if (fs.existsSync(rp)) hw += '\n已通过检查的资源计划：' + JSON.stringify(JSON.parse(fs.readFileSync(rp, 'utf8')).derived.pins || []).slice(0, 2000); } catch { /* 忽略 */ } }
        const A = require('./archplan');
        const prev = root ? A.latest(root) : null;
        if (supersede_reason && !prev) return text({ ok: false, message: '还没有方案可以推翻' });
        const r = await A.plan({ ask: ctx.isolatedAsk, task, requirements: reqs, hardware: hw, previous: supersede_reason ? prev : null, supersedeReason: supersede_reason || '' });
        if (!r.ok) return text(r);
        const rec = root ? A.save(root, r, { task, supersedeReason: supersede_reason || '' }) : { version: 1 };
        // 1.23.0：方案修订计入重新规划次数，并写进方案记录
        if (rec.version > 1) { if (ctx.countReplan) ctx.countReplan(); try { require('./planlog').add(root, { kind: 'replan', by: 'program', text: `架构方案修订为第 ${rec.version} 版${supersede_reason ? '：' + supersede_reason : ''}`, task_id: ctx.taskId && ctx.taskId() }); } catch { /* 忽略 */ } }
        return text({ ok: true, version: rec.version, saved: root ? `.zcraft/arch/plan-v${rec.version}.json` : undefined, plan: r.plan, review: r.review, revised: r.revised, unresolved_blocking: r.unresolved_blocking,
          next: r.unresolved_blocking.length ? '反向审查还有阻塞问题没解决：先向用户说明并请他决定，或补充信息后再次调用。' : '按方案的 steps 顺序实现；方案里的 assumptions 要先确认；verification 里的每项交付前都要做。' });
      }),

    // ---------- 1.22.0：资源求解、代码生成、主机测试、静态分析 ----------
    tool('resource_check', '硬件资源求解与检查（由程序计算，结论不能被推翻）。支持：STM32F1（含大容量的 DMA2）、GD32F10x / F30x、STM32F401 / F411 / F407 / F429、STM32G0 全系列（引脚和复用功能来自 ST 官方引脚数据）、51 单片机（STC89 / AT89、STC12、STC15、STC8）、Arduino Uno / Nano / Mega、ESP32 / ESP32-S3 / ESP32-C3。检查引脚是否存在、引脚冲突、复用功能能不能放在这个引脚、SWD / JTAG / 启动配置 / Flash 专用引脚、DMA 冲突、同一定时器各通道频率是否一致、PSC/ARR、串口波特率误差（51 给出重装值）、时钟和总线上限、中断优先级范围、Flash/RAM 余量；Arduino / ESP32 检查引脚能力（PWM、模拟输入、中断、只能输入、ADC2 和 WiFi）。规划引脚和外设、或写初始化代码之前先用它；errors 不为空时必须先改计划，不能绕过。其他芯片返回 supported=false，需要按手册人工核对并在回答里说明。',
      {
        mcu: z.string().optional().describe('不填用项目主控'),
        clock: z.object({ hse_hz: z.number().optional(), pllmul: z.number().optional(), apb1_div: z.number().optional(), apb2_div: z.number().optional(), adc_div: z.number().optional(), sysclk_src: z.enum(['hsi', 'hse', 'pll']).optional(), pll_src: z.enum(['hsi_div2', 'hse', 'hse_div2']).optional(),
          pll_m: z.number().optional(), pll_n: z.number().optional(), pll_p: z.number().optional(), pll_q: z.number().optional(), pll_r: z.number().optional(), ahb_div: z.number().optional(), apb_div: z.number().optional(), src: z.enum(['hsi', 'hse']).optional(), pll_prediv: z.number().optional() }).optional()
          .describe('不填用各系列的常用配置：F1 8 MHz ×9 = 72 MHz；F401 84 MHz、F411 96 MHz、F407 / F429 168 MHz（8 MHz 晶振，PLL M/N/P/Q）；G0 HSI16 → 64 MHz（PLL M/N/R）；GD32F10x 108 MHz、F30x 120 MHz'),
        fosc_hz: z.number().optional().describe('51 单片机的晶振频率，默认 11.0592 MHz'),
        t1x: z.number().optional().describe('51：STC12 / STC15 / STC8 的定时器用 1T 还是 12T，默认 1T；STC89 只有 12T'),
        wifi: z.boolean().optional().describe('ESP32：是否用 WiFi（用 WiFi 时 ADC2 不能用），默认 true'),
        nvic_group: z.number().int().min(0).max(4).optional().describe('优先级分组，HAL 默认 4'),
        lse: z.boolean().optional().describe('是否接了 32.768 kHz 晶振（占用 PC14/PC15）'),
        peripherals: z.array(z.object({
          type: z.enum(['uart', 'i2c', 'spi', 'pwm', 'timer', 'adc', 'gpio', 'can', 'usb']),
          inst: z.string().optional().describe('USART1 / I2C1 / SPI2 / ADC1 …'), timer: z.string().optional().describe('pwm / timer 用：TIM1~TIM8'),
          channel: z.number().int().optional(), pin: z.string().optional(), pins: z.array(z.string()).optional(),
          tx: z.string().optional(), rx: z.string().optional(), scl: z.string().optional(), sda: z.string().optional(), sck: z.string().optional(), miso: z.string().optional(), mosi: z.string().optional(), nss: z.string().optional(), nss_hw: z.boolean().optional(),
          baud: z.number().optional(), speed_hz: z.number().optional(), freq_hz: z.number().optional(), duty_permille: z.number().optional(), mode: z.union([z.string(), z.number()]).optional(),
          dma: z.boolean().optional(), dma_rx: z.boolean().optional(), dma_tx: z.boolean().optional(), sample_rate_hz: z.number().optional(), bitrate: z.number().optional(),
          baud_timer: z.string().optional().describe('51：串口用哪个定时器产生波特率（T1 / T2 / BRT），不填按芯片默认'), smod: z.boolean().optional(), cs: z.string().optional(),
          label: z.string().optional(), active_low: z.boolean().optional(), edge: z.enum(['rising', 'falling', 'both']).optional(), pull: z.enum(['up', 'down', 'none']).optional(),
          irq: z.object({ pre: z.number().int(), sub: z.number().int().optional() }).optional(),
        })).describe('外设清单'),
        ram_buffers_bytes: z.number().optional().describe('计划用的缓冲区总字节数（估算 RAM）'),
        save: z.boolean().optional().describe('检查通过后存为项目的资源计划（代码生成和交付检查会参照它）'),
      },
      async (a) => {
        const plan = { ...a, mcu: a.mcu || (ctx.mcu ? ctx.mcu() : '') };
        if (ctx.projectPath) { try { const ep = ctx.ctxSvc && ctx.ctxSvc.load(ctx.projectPath).engineering_profile; const last = ep && ep.last_build; if (last && last.memory) plan.build = { flash_used: last.memory.flash, ram_used: last.memory.ram }; } catch { /* 忽略 */ } }
        const r = require('./resource').check(plan);
        if (a.save && r.ok && (ctx.projectPath || (ctx.workDir && ctx.workDir()))) {
          const root = ctx.projectPath || ctx.workDir();
          try { fs.mkdirSync(path.join(root, '.zcraft'), { recursive: true }); fs.writeFileSync(path.join(root, '.zcraft', 'resource-plan.json'), JSON.stringify({ saved_at: Date.now(), plan: { ...plan, save: undefined, build: undefined }, derived: r.derived }, null, 1)); r.saved = '.zcraft/resource-plan.json'; } catch (e) { r.save_error = e.message; }
        }
        return text(r);
      }),

    tool('code_generate', '用经过验证的代码生成器生成外设代码：STM32F1 HAL（GPIO 输出/输入/外部中断、串口中断或 DMA 接收 + 环形缓冲区、I2C（带总线恢复）、SPI、ADC（单次或 DMA 连续扫描）、PWM、定时中断、CAN）；STM32F4 / G0 HAL（系统时钟、串口中断接收 + 环形缓冲区、GPIO、PWM、定时中断、I2C、SPI、ADC 轮询、CAN（F4））；ST 标准库（lib: "spl"，STM32F1 / F4）和 GD32F10x / F30x 固件库（GD32 自动用固件库）：系统时钟、串口、GPIO、PWM、定时中断、I2C（含寄存器读写）、SPI（含收发）、ADC 轮询、CAN；CAN 生成初始化 + 过滤器 + 中断接收队列 + 发送，位时序自动计算；51 单片机（串口波特率、定时器中断、外部中断、STC12 / STC15 的 PCA PWM，Keil C51 和 SDCC 通用）；STM32F1 / F4 最小 Bootloader（bootloader 参数：串口 YMODEM 升级，掉电安全，生成 Bootloader 工程文件 + App 要改的链接地址和向量表）。生成的 ARM 代码都用官方库编译零警告。Arduino、ESP32 只做资源检查。还生成与芯片无关的模块（环形缓冲区、按键消抖、CRC、表驱动状态机），写到工程的 zc_gen/（Bootloader 写到 zc_boot/）。生成前自动做 resource_check，有错误就不生成。相同参数生成的代码完全相同；已有同名中断函数时不会重复定义。代码来源优先级：本生成器 → 已验证驱动 → 原厂例程 → 可信第三方 → 自己按手册写。生成后仍要编译和验收',
      {
        peripherals: z.array(z.record(z.any())).optional().describe('同 resource_check 的 peripherals'),
        clock: z.record(z.any()).optional(), nvic_group: z.number().int().optional(),
        fosc_hz: z.number().optional().describe('51：晶振频率'), t1x: z.number().optional().describe('51：1 或 12'),
        modules: z.object({
          ringbuf: z.object({ size: z.number().int() }).optional(),
          debounce: z.object({ keys: z.number().int().optional(), ms: z.number().int().optional(), long_ms: z.number().int().optional() }).optional(),
          crc: z.object({ kinds: z.array(z.enum(['crc8', 'crc8_maxim', 'crc16_modbus', 'crc16_ccitt_false', 'crc16_xmodem', 'crc32'])) }).optional(),
          fsm: z.array(z.object({ name: z.string(), states: z.array(z.string()), events: z.array(z.string()), transitions: z.array(z.object({ from: z.string(), event: z.string(), to: z.string(), guard: z.string().optional(), action: z.string().optional() })) })).optional(),
        }).optional(),
        lib: z.enum(['hal', 'spl', 'gd']).optional().describe('STM32 用哪个库：hal（默认）或 spl（ST 标准库，F1 / F4）；GD32 固定用 GD32 固件库。按工程已经用的库选，不要混用'),
        bootloader: z.object({
          uart: z.object({ inst: z.string(), tx: z.string(), rx: z.string(), baud: z.number().int().optional() }).describe('升级用的串口'),
          boot_kb: z.number().int().optional().describe('Bootloader 大小：F1 默认 16（页大小的整数倍），F4 默认 32（只能是扇区边界 16 / 32 / 48 / 64 / 128）'),
          wait_ms: z.number().int().optional().describe('上电等多久按键进入升级，默认 1000'),
          key: z.string().optional().describe("进入升级的按键，默认 'u'"),
        }).optional().describe('生成最小 Bootloader（STM32F1 / F4）：串口 YMODEM 升级。给了这个参数时只生成 Bootloader，peripherals 不用'),
        dry_run: z.boolean().optional().describe('只返回会生成的文件，不写入'),
      },
      async (a) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root && !a.dry_run) return text({ ok: false, message: '这个对话还没有工作目录：先调用 workdir_ask。' });
        const C = require('./codegen');
        let r;
        if (a.bootloader) {
          try { r = require('./codegen-boot').generate({ mcu: ctx.mcu ? ctx.mcu() : '', ...a.bootloader }); } catch (e) { return text({ ok: false, error: e.message }); }
          if (!r.ok) return text({ ok: false, error: r.error });
          const written = a.dry_run ? [] : C.write(root, r);
          return text({ ok: true, generator: require('./codegen-boot').GEN, sha: r.sha, layout: r.layout, files: a.dry_run ? Object.fromEntries(Object.entries(r.files).map(([k, v]) => [k, v.length > 4000 ? v.slice(0, 4000) + '\n…' : v])) : written, usage: r.usage, notes: r.notes, next: 'Bootloader 是单独的工程：按 zc_boot/README.txt 建工程、用 -Os 编译、烧录；App 工程改链接地址（app_memory.ld 或 Keil IROM1）并在 main 第一行调用 ZC_App_Init()。跳转、断电恢复、App 请求升级三项要在真实板子上验证。' });
        }
        try { r = C.generate({ mcu: ctx.mcu ? ctx.mcu() : '', lib: a.lib, clock: a.clock, nvic_group: a.nvic_group, fosc_hz: a.fosc_hz, t1x: a.t1x, peripherals: a.peripherals || [], modules: a.modules || {} }, { root }); } catch (e) { return text({ ok: false, error: e.message }); }
        if (!r.ok) return text(r);
        const written = a.dry_run ? [] : C.write(root, r);
        return text({ ok: true, generator: C.GEN_VERSION, sha: r.sha, files: a.dry_run ? Object.fromEntries(Object.entries(r.files).map(([k, v]) => [k, v.length > 4000 ? v.slice(0, 4000) + '\n…' : v])) : written, board_init: r.board_init, usage: r.usage, notes: r.notes, warnings: r.warnings, resource: r.resource ? { derived: r.resource.derived, warnings: r.resource.warnings, notes: r.resource.notes } : null, next: '把 zc_gen/ 加进编译（内置 GCC 会自动找到；Keil 工程需要把 .c 加进工程分组、把 zc_gen 加进头文件路径），然后编译验证。' });
      }),

    tool('host_test', '在电脑上编译并运行模块测试（不需要板子）：适合和芯片无关的代码，如环形缓冲区、协议解析、状态机、滤波、CRC。自动开启地址越界和未定义行为检查；提供虚拟时钟（#include "zc_vclock.h"，zc_vclock_set / zc_vclock_advance 控制 HAL_GetTick() 的值，可以测 49.7 天回绕、超时、重启）和测试框架（#include "zc_test.h"，ZC_TEST(name){ ZC_CHECK(...); ZC_CHECK_EQ(a,b); }）。测试文件由你按需求写，边界值、溢出、乱序输入都要测；有明确输出格式要求时才校验固定文字。用到寄存器或 HAL 外设的文件会被拒绝。结果在电脑上得到，不等于芯片上的全部行为。',
      {
        sources: z.array(z.string()).describe('被测的 .c（相对工程目录）'),
        tests: z.array(z.string()).describe('测试 .c（相对工程目录）'),
        includes: z.array(z.string()).optional(), defines: z.array(z.string()).optional(),
        sanitize: z.array(z.enum(['address', 'undefined', 'thread', 'leak'])).optional().describe('默认 address + undefined；测多线程模拟并发时用 thread'),
      },
      async (a) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录：先调用 workdir_ask。' });
        const loc = require('./gccbuild').locator ? await require('./gccbuild').locator().catch(() => ({})) : {};
        // 1.23.0：冻结的测试先核对，被改过就从原件恢复再跑
        const restored = require('./frozen').verify(root, { restore: true });
        const r = await require('./hosttest').runTests({ root, ...a, compilers: [loc.hostCc] });
        try { require('./assets').recordHostTest(root, require('./project').ctxSvc, r, a.tests); } catch { /* 忽略 */ }
        if (restored.length) r.frozen_restored = { files: restored.map((x) => x.rel), note: '这些冻结的测试被改动过，已经恢复成冻结时的内容再运行。冻结的测试不能改。' };
        const fz = require('./frozen').load(root).items.map((x) => x.rel);
        if (fz.length) r.frozen_tests = fz.filter((f) => (a.tests || []).some((t) => require('./frozen').relOf(root, t) === f));
        return text(r);
      }),

    tool('test_freeze', '冻结测试文件：写好验收测试（主机测试、串口测试脚本、期望输出）并且确认它们表达的是需求本身之后调用。冻结后任何人（包括你）都不能再改这些文件：程序会拒绝修改，被改动会自动恢复。'
      + '用途是防止实现写不对时为了通过去改测试。先冻结测试、再写实现最有效。只冻结测试和期望数据，不要冻结实现代码。期望值要写具体数值，来自手册（注明页码）、手算或需求原文，不能调用被测函数或照抄被测代码的公式去算（那样的测试永远通过）。',
      {
        files: z.array(z.string()).min(1).max(20).describe('测试文件（相对工程目录）'),
        reason: z.string().max(300).describe('这些测试验证什么需求'),
      },
      async ({ files, reason }) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录。' });
        // 1.25.0：测试不能"自己证明自己"：先检查期望值是不是用被测代码算出来的。有问题的文件先不冻结（改好再冻结，
        // 免得冻结后要改还得请用户同意解冻），没问题的照常冻结
        let taut = [];
        try { taut = require('./tautology').check(root, files); } catch (e) { console.error('tautology', e.message); }
        const F0 = require('./frozen');
        const badFiles = new Set(taut.map((h) => h.file));
        const okFiles = files.filter((f) => !badFiles.has(F0.relOf(root, f)));
        const r = okFiles.length ? F0.freeze(root, okFiles, { by: 'ai', reason, taskId: ctx.taskId && ctx.taskId() }) : { frozen: [] };
        if (r.frozen.length) try { require('./planlog').add(root, { kind: 'decision', by: 'program', text: `冻结测试：${r.frozen.join('、')}（${reason}）`, task_id: ctx.taskId && ctx.taskId() }); } catch { /* 忽略 */ }
        if (taut.length) {
          try { require('./planlog').add(root, { kind: 'note', by: 'program', text: `没有冻结 ${[...badFiles].join('、')}：有 ${taut.length} 条断言的期望值像是用被测代码算出来的`, task_id: ctx.taskId && ctx.taskId() }); } catch { /* 忽略 */ }
          return text({ ok: false, ...r, not_frozen: [...badFiles], tautology: taut, next: require('./tautology').hintText(taut) + '这些文件还没有冻结；改好以后再调用 test_freeze。' });
        }
        return text({ ok: r.frozen.length > 0, ...r });
      }),

    tool('test_unfreeze', '申请修改冻结的测试：只有需求变了、或者测试本身写错（期望值和手册 / 需求不符）时才能用。会弹出卡片请用户同意，理由要具体（哪一条期望错在哪、依据是什么）；用户不同意就不能改，继续修实现。',
      {
        files: z.array(z.string()).min(1).max(20),
        reason: z.string().min(10).max(500).describe('为什么要改：哪条期望错了、依据（需求原文 / 手册页码）'),
      },
      async ({ files, reason }) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录。' });
        const F = require('./frozen');
        const items = files.map((f) => F.isFrozen(root, f)).filter(Boolean);
        if (!items.length) return text({ ok: false, message: '这些文件没有被冻结，可以直接修改。' });
        if (!ctx.askUser) return text({ ok: false, message: '当前无法请用户确认，冻结的测试不能改。' });
        const r = await ctx.askUser({ kind: 'unfreeze', files: items.map((x) => x.rel), reason, frozen_by: items.map((x) => x.by) });
        const ok = r && r.decision === 'answer' && r.answer && r.answer.ok;
        try { require('./planlog').add(root, { kind: 'decision', by: 'program', text: `${ok ? '用户同意' : '用户没有同意'}修改冻结的测试：${items.map((x) => x.rel).join('、')}`, evidence: reason, task_id: ctx.taskId && ctx.taskId() }); } catch { /* 忽略 */ }
        if (!ok) return text({ ok: false, message: '用户没有同意修改冻结的测试：保持测试不变，继续修实现。' + (r && r.answer && r.answer.note ? `用户说：${r.answer.note}` : '') });
        F.unfreeze(root, items.map((x) => x.rel));
        return text({ ok: true, unfrozen: items.map((x) => x.rel), next: '已解冻。只改理由里说的那几处，改完后用 test_freeze 重新冻结，再跑一遍。' });
      }),

    tool('static_check', '静态分析（clang-tidy + Cppcheck，用工程真实的编译参数，需要先用 gcc_build 编译一次）：找空指针、数组越界、除零、未初始化变量、内存泄漏、可疑的 sizeof/memset 等。结果分 problem（工具有把握，先读代码确认再修）和 hint（只提示，代码本来正确时不要为了让工具不报而改）。只看工程自己的代码，不查厂商库。',
      { files: z.array(z.string()).optional().describe('只查这些文件（相对路径），不填查全部') },
      async ({ files }) => {
        const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
        if (!root) return text({ ok: false, message: '这个对话还没有工作目录。' });
        const loc = require('./gccbuild').locator ? await require('./gccbuild').locator().catch(() => ({})) : {};
        return text(await require('./statictool').analyze({ root, files, tools: { clangTidy: loc.clangTidy || null, cppcheck: loc.cppcheck || null, gcc: loc.gcc || 'arm-none-eabi-gcc' } }));
      }),

    tool('calc_timer', '计算定时器 / PWM 的预分频 PSC 和自动重装值 ARR。输入定时器时钟频率和目标频率，返回误差最小的几组参数。',
      {
        timer_clock_hz: z.number().positive().describe('定时器输入时钟，如 STM32F103 一般为 72000000'),
        target_hz: z.number().positive().describe('目标中断或 PWM 频率'),
      },
      async ({ timer_clock_hz, target_hz }) => text(calc.timer(timer_clock_hz, target_hz))),

    tool('calc_checksum', '计算一串数据的校验值：累加和、异或、CRC-8、CRC-16/MODBUS（含发送字节顺序）、CRC-16/CCITT-FALSE、CRC-32。与 ZCraft 计算器使用同一套算法。输入可以是 HEX（如 01 03 00 00 00 0A）或普通文本。',
      { data: z.string().describe('HEX 字节或文本'), } , async ({ data }) => text(calc.checksums(data))),

    tool('calc_adc', 'ADC 原始值换算电压：给出采样位数、参考电压、分压比，返回引脚电压、实际输入电压和 1 LSB 对应的电压。与 ZCraft 计算器使用同一套算法。',
      { raw: z.number().describe('ADC 读数'), bits: z.number().int().default(12).describe('分辨率位数，STM32 为 12'), vref: z.number().default(3.3).describe('参考电压 V'), div_ratio: z.number().optional().describe('输入分压比（实际电压 / 引脚电压），没有分压填 1') },
      async ({ raw, bits, vref, div_ratio }) => text(calc.adc(raw, bits, vref, div_ratio))),

    tool('chip_select', '按需求筛选 ZCraft 收录的单片机：架构、需要的功能（wifi / ble / fpu / v5 / can / usb / dac）、最少 Flash / RAM / 主频 / 串口 / I2C / SPI / ADC 通道 / IO 数。返回参数对比。参数未逐项核对，不含价格库存；推荐时说明理由和需要用户核对的地方。',
      {
        arch: z.string().optional().describe('架构关键字，如 Cortex-M3、RISC-V、8051、AVR'),
        need: z.array(z.enum(['wifi', 'ble', 'fpu', 'v5', 'can', 'usb', 'dac'])).optional(),
        min: z.object({ flash_kb: z.number().optional(), ram_kb: z.number().optional(), mhz: z.number().optional(), uart: z.number().optional(), i2c: z.number().optional(), spi: z.number().optional(), adc_ch: z.number().optional(), gpio: z.number().optional() }).optional(),
      },
      async (q) => {
        const data = JSON.parse(require('fs').readFileSync(path.join(__dirname, '..', 'kb', 'selection.json'), 'utf8'));
        const list = require('../shared/select').filter(data.chips, q);
        return text({ note: data.note, count: list.length, chips: list });
      }),

    tool('gpio_plan', '为 STM32F103C8T6（LQFP48）规划引脚：按需要的串口 / I2C / SPI / PWM / ADC / 普通输入输出 / CAN / USB 数量分配引脚，避开 SWD、晶振、BOOT1 和接线表里已占用的引脚，给出重映射 / 关闭 JTAG 提示和标准库初始化代码。也可以查询单个引脚的复用功能。数据来自 ST DS5319 表 5，由开发者转录、未经第二人核对。其他芯片暂不支持，请查数据手册。',
      {
        need: z.object({ usart: z.number().int().optional(), i2c: z.number().int().optional(), spi: z.number().int().optional(), pwm: z.number().int().optional(), adc: z.number().int().optional(), out: z.number().int().optional(), in: z.number().int().optional(), can: z.boolean().optional(), usb: z.boolean().optional(), lse: z.boolean().optional() }).optional(),
        pin: z.string().optional().describe('只查询某个引脚的功能，例如 PB6'),
      },
      async ({ need, pin }) => {
        const pp = require('../shared/pinplan');
        if (pin) return text(pp.lookup(pin) ? { ...pp.lookup(pin), source: pp.DATA.source, verified: false } : { error: '没有这个引脚（只支持 STM32F103C8T6 LQFP48）' });
        let used = [];
        if (ctx.ctxSvc) used = (ctx.ctxSvc.load(ctx.projectPath).hardware_profile.wiring || []).map((w) => ({ pin: w.mcu_pin, what: w.device }));
        return text(pp.plan(need || {}, used));
      }),

    tool('doc_search', '在当前项目的参考文档（用户在文档阅读器里"添加到项目"的芯片数据手册、参考手册、模块说明书 PDF）中按关键词检索，返回文档、页码和原文片段。写寄存器配置、时序、引脚功能、电气参数相关代码前，优先查用户提供的手册，引用时注明文档和页码。',
      { query: z.string().describe('关键词，空格分隔，如 "USART BRR" "I2C 时序 SCL"'), doc: z.string().optional().describe('只在某份文档中检索，填 doc_list 返回的 id') },
      async ({ query, doc }) => {
        if (!ctx.projectPath) return text({ error: '当前不是项目对话，没有项目文档' });
        const di = require('./docindex');
        const docs = di.list(ctx.projectPath);
        if (!docs.length) return text({ docs: [], hits: [], tip: '项目里还没有可检索的文档。请用户在「文档」页面打开 PDF 后点「添加到项目」（扫描件没有文字层，无法检索）。' });
        return text({ docs, hits: di.search(ctx.projectPath, query, doc), note: '片段来自 PDF 文字层，表格可能错位；关键数值请用 doc_read 读整页核对。' });
      }),

    tool('doc_read', '按页读取项目参考文档的文字（每次最多 10 页 / 约 1.2 万字）。先用 doc_search 找到页码再读。',
      { doc: z.string().describe('文档 id（doc_search 返回）'), from: z.number().int().describe('起始页'), to: z.number().int().optional().describe('结束页，默认等于起始页') },
      async ({ doc, from, to }) => {
        if (!ctx.projectPath) return text({ error: '当前不是项目对话' });
        const r = require('./docindex').read(ctx.projectPath, doc, from, to);
        return text(r || { error: '没有这份文档，请先用 doc_search 查看可用文档' });
      }),

    tool('ioc_info', '读取工程目录里 STM32CubeMX 的 .ioc 文件：芯片型号、引脚分配（功能 / 用户标签 / 上下拉）、启用的外设、时钟频率（SYSCLK / APB1 / APB2 / 定时器时钟）、开启的中断，并与项目接线表比对。CubeMX 生成的 HAL 工程写代码前先调用，引脚和时钟以 .ioc 为准。',
      {},
      async () => {
        const ioc = require('./ioc');
        const r = ioc.load(cwd());
        if (!r) return text({ error: '工程根目录下没有 .ioc 文件（不是 CubeMX 工程，或 .ioc 在子目录里）' });
        let wiring = [];
        if (ctx.ctxSvc && ctx.projectPath) wiring = ctx.ctxSvc.load(ctx.projectPath).hardware_profile.wiring || [];
        return text({ ...r, wiring_compare: ioc.compareWiring(r, wiring), note: '在 CubeMX 里改了配置并重新生成代码后，/* USER CODE BEGIN */ 和 /* USER CODE END */ 之外的代码会被覆盖，代码要写在这两个标记之间。' });
      }),

    tool('calc_clock', 'STM32F1（F101/F102/F103）时钟树计算与检查：给出时钟源、HSE 频率、PLL 倍频、AHB/APB1/APB2/ADC/USB 分频，返回 SYSCLK、HCLK、PCLK1、PCLK2、定时器实际时钟（APB 分频不为 1 时 ×2）、ADC 和 USB 时钟，以及超频、ADC 超 14 MHz、USB 不是 48 MHz、Flash 等待周期等错误提示。算定时器、波特率前先用它确认总线时钟。',
      {
        sysclk_src: z.enum(['hsi', 'hse', 'pll']).default('pll'),
        pll_src: z.enum(['hsi_div2', 'hse', 'hse_div2']).default('hse'),
        hse_hz: z.number().default(8000000), pllmul: z.number().int().default(9),
        ahb_div: z.number().int().default(1), apb1_div: z.number().int().default(2), apb2_div: z.number().int().default(1),
        adc_div: z.number().int().default(6), usb_div: z.number().default(1.5), need_usb: z.boolean().optional(),
      },
      async (o) => text(calc.stm32f1Clock(o))),

    tool('ecosystem_info', '查看当前项目芯片所属的生态，以及 ZCraft 对它实际支持哪些能力（编译、下载、调试器读取、寄存器解读、引脚规划等），每项都带实现状态和验证状态；并列出工程文件夹里识别到的工程证据（Keil、CubeMX、PlatformIO、ESP-IDF、Arduino 等）。回答"能不能帮我编译 / 烧录 / 读寄存器"之前先查这里，不支持的能力如实告诉用户。',
      {},
      async () => {
        const E = require('./ecosystems');
        const hp = ctx.ctxSvc && ctx.projectPath ? ctx.ctxSvc.load(ctx.projectPath).hardware_profile : {};
        const deps = ctx.depsStatus ? await ctx.depsStatus().catch(() => ({})) : {};
        return text({ ...E.describe(hp.mcu, deps), project_evidence: ctx.projectPath ? E.detectProject(ctx.projectPath) : null, note: 'USB 调试器的型号不等于芯片型号；芯片以工程文件和用户确认为准。' });
      }),

    tool('snapshot_history', '查看寄存器快照历史，或对比两次快照（默认对比最近两次）：时钟、外设时钟、所有引脚模式、串口波特率、定时器 PWM、故障寄存器的变化，以及问题是"修好了"还是"新出现"。改代码烧录前后各读一次，用来确认修改是否生效。只读本地记录，不访问硬件。',
      { action: z.enum(['list', 'diff']).default('list'), a: z.string().optional().describe('较早的快照 ID'), b: z.string().optional().describe('较新的快照 ID') },
      async ({ action, a, b }) => {
        if (!ctx.ctxSvc || !ctx.projectPath) return text('当前对话没有关联项目。');
        const S = require('./snapshots');
        const cur = ctx.ctxSvc.computeSourceHash(ctx.projectPath).hash;
        const items = S.list(ctx.projectPath, { currentHash: cur });
        if (action === 'list') return text({ count: items.length, items: items.slice(0, 20), note: 'stale=true 表示快照之后代码改过' });
        const ib = b || (items[0] && items[0].id), ia = a || (items[1] && items[1].id);
        const ra = ia && S.load(ctx.projectPath, ia), rb = ib && S.load(ctx.projectPath, ib);
        if (!ra || !rb) return text({ ok: false, error: '至少需要两份快照才能对比', count: items.length });
        const hp = ctx.ctxSvc.load(ctx.projectPath).hardware_profile;
        return text(S.diff(ra.at <= rb.at ? ra : rb, ra.at <= rb.at ? rb : ra, { mcu: hp.mcu, wiring: hp.wiring || [] }));
      }),

    tool('hw_consistency', '软硬件一致性检查：把每个引脚在接线表（原理图网表 / CubeMX / 用户填写）、CubeMX .ioc、源码 GPIO 初始化、最近一次寄存器快照里的信息放在一起对比，找出"接线和代码不一致""代码和芯片实际配置不一致""CubeMX 和代码不同步""SWD 脚被占用"等问题。每条结论都注明依据哪些来源。写代码前后、诊断"没反应"时使用。只读，不访问硬件。',
      {},
      async () => {
        if (!ctx.ctxSvc || !ctx.projectPath) return text('当前对话没有关联项目。');
        const hp = ctx.ctxSvc.load(ctx.projectPath).hardware_profile;
        const S = require('./snapshots');
        const cur = ctx.ctxSvc.computeSourceHash(ctx.projectPath).hash;
        const last = S.list(ctx.projectPath)[0];
        let code = null;
        try { code = require('./wiringsrc').fromCode(ctx.projectPath); } catch { /* ignore */ }
        const r = require('./hwcheck').check({ wiring: hp.wiring || [], ioc: require('./ioc').load(ctx.projectPath), code, snapshot: last ? S.load(ctx.projectPath, last.id) : null, currentHash: cur, mcu: hp.mcu });
        return text({ ...r, rows: r.rows.filter((x) => x.status !== 'consistent').concat(r.rows.filter((x) => x.status === 'consistent').map((x) => ({ pin: x.pin, status: x.status }))) });
      }),

    tool('case_search', '检索已确认的真实故障案例：用户自己保存的案例（本机）和审核通过的共享案例。用关键词描述现象（如"串口乱码 HSE"），可附带芯片型号。案例只能作为排查思路：必须说明"相似案例不等于当前故障的结论"，并用当前项目的证据验证。',
      { query: z.string().describe('现象关键词，空格分隔'), chip: z.string().optional() },
      async ({ query, chip }) => {
        if (!ctx.caseSearch) return text({ error: '案例库不可用' });
        const r = await ctx.caseSearch(query, chip);
        return text({ ...r, note: '相似案例不等于当前故障的结论。请对照当前项目的证据逐条验证，不要直接照搬。' });
      }),

    tool('calc_baud', '计算串口波特率参数：STM32 的 BRR 值与误差，或 51 单片机定时器 1 方式 2 的 TH1 初值与误差。',
      {
        mcu: z.enum(['stm32', 'c51']),
        clock_hz: z.number().positive().describe('STM32 为串口所在总线时钟（PCLK），51 为晶振频率'),
        baud: z.number().positive(),
        smod: z.boolean().optional().describe('51：SMOD=1 波特率加倍'),
        one_t: z.boolean().optional().describe('51：1T 模式（STC 新系列）'),
      },
      async ({ mcu, clock_hz, baud, smod, one_t }) => text(mcu === 'stm32' ? calc.stm32Baud(clock_hz, baud) : calc.c51Baud(clock_hz, baud, smod, one_t))),

    tool('code_check', '嵌入式代码检测：扫描工程里的 C 代码，查找初学者常见问题（中断里延时 / 打印、中断变量缺 volatile、忘开 GPIO 时钟、局部大数组栈溢出、if 里误写赋值、SWD 引脚被占用、printf 未重定向等）。',
      { dir: z.string().optional().describe('要扫描的子目录，默认整个工程') },
      async ({ dir }) => text(lint.lint(dir ? path.resolve(cwd(), dir) : cwd()))),

    tool('pack_search', '在 Keil 官方 Pack 索引中搜索芯片包（Device Family Pack），例如 "STM32F1"、"GD32F10x"。用户遇到 Keil 里找不到芯片型号时使用。',
      { keyword: z.string() },
      async ({ keyword }) => {
        try {
          const r = await online.searchPacks(keyword);
          return text({ source: r.source, results: r.items.slice(0, 15).map((p) => `${p.vendor}.${p.name} ${p.version}${p.deprecated ? '（已停止维护）' : ''}`), note: r.note || undefined, tip: '用户可以在 ZCraft 左侧「芯片包」页面下载（可暂停、继续、取消），下载后会校验并解压；装了 Keil 时可以一键交给 Keil Pack Installer。' });
        } catch (e) {
          return text('无法获取 Keil Pack 索引：' + e.message);
        }
      }),
  ];

  // 1.29.0：复杂主题专项检查和计算器
  tools.push(tool('topic_check', '复杂主题专项检查（程序静态分析整个工程，按工程内容自动选择）：FreeRTOS（中断里调用了不带 FromISR 的 API、调用 FromISR 的中断优先级高于 configMAX_SYSCALL_INTERRUPT_PRIORITY、栈溢出检测和钩子、堆够不够、任务栈用量（用内置 GCC 编译过才有）、忙等、二值信号量当锁、互斥量死锁）；低功耗（Stop 唤醒后没恢复时钟、没暂停 SysTick、没配唤醒源、调试器、浮空引脚）；Bootloader / 远程升级（向量表地址和链接脚本、跳转前的步骤、栈顶检查、镜像校验、Flash 解锁 / 擦除 / 校验、掉电安全）；CAN（没配过滤器、FIFO 对不上、回环模式、位时序和时钟算出的波特率）；USB（CDC 发送不检查忙、设备描述符长度、蓝色小板上拉、F103 的 USB 和 CAN 冲突）。error 是确定的错误，必须改。',
    { files: z.array(z.string()).optional().describe('只看这些文件里的问题（相对工程目录），不填看整个工程'), rtos_monitor: z.boolean().optional().describe('同时返回 FreeRTOS 任务栈高水位监视代码（上板时打印各任务剩余的栈）') },
    async (a) => {
      const root = ctx.projectPath || (ctx.workDir && ctx.workDir());
      if (!root) return text({ ok: false, message: '这个对话还没有工作目录：先调用 workdir_ask。' });
      let plan = null;
      try { plan = JSON.parse(fs.readFileSync(path.join(root, '.zcraft', 'resource-plan.json'), 'utf8')); } catch { /* 没有资源计划 */ }
      const r = require('./topics').check(root, { only: a.files && a.files.length ? a.files : null, mcu: ctx.mcu ? ctx.mcu() : '', pclk1_hz: plan && plan.derived && plan.derived.clock_mhz ? plan.derived.clock_mhz.pclk1 * 1e6 : undefined, su: require('./topics').readStackUsage(root) });
      if (!r.topics.length) return text({ ok: true, topics: [], message: '工程里没有用到 FreeRTOS、低功耗、Bootloader、CAN、USB，不需要专项检查' });
      return text({ ok: !r.errors, ...r, rtos_monitor_code: a.rtos_monitor ? require('./topics').rtosMonitorCode({}) : undefined, note: r.rtos && !r.rtos.stack ? '任务栈用量要用内置 GCC（gcc_build）编译一次才能算' : undefined });
    }));
  tools.push(tool('can_timing', 'CAN 位时序计算器：给定 CAN 时钟（bxCAN 是 APB1，FDCAN 是 FDCAN 内核时钟）和波特率，算出分频、BS1、BS2、SJW，采样点按 87.5%（CANopen 推荐），给出 HAL 初始化参数；凑不出精确值时给误差。',
    { clock_hz: z.number().describe('CAN 时钟，例如 F103 的 APB1 36000000'), bitrate: z.number().describe('波特率，例如 500000'), sample_point: z.number().optional().describe('目标采样点，默认 0.875'), fdcan: z.boolean().optional().describe('G0B1 / G4 / H7 的 FDCAN 填 true') },
    async (a) => text(require('./topics').canTiming(a))));
  tools.push(tool('power_estimate', '功耗估算：各状态的电流 × 时间占比 → 平均电流 → 电池续航（按容量 80% 计）。用于低功耗设计时估算，实际要用电流表测量对照。',
    { states: z.array(z.object({ name: z.string(), current_ma: z.number(), time_ms: z.number().optional(), ratio: z.number().optional() })).describe('每个状态：电流（mA）和一个周期里的时间（ms），或时间占比（0~1）'), battery_mah: z.number().optional(), derating: z.number().optional() },
    async (a) => text(require('./topics').powerEstimate(a))));

  // 1.26.0：修 bug 先复现再动手——猜测记录、标记推翻、说明没法自动复现
  tools.push(tool('bug_repro', '修 bug 时的记录工具（"先复现，再动手"）。action=hypotheses：列 3 到 5 个可以验证真假的猜测（guess：可能的原因；check：如果是它，改了什么、哪个现象会消失）；action=refute / confirm：用证据推翻或确认第 index 个猜测（从 0 开始）；action=cannot：实在没法自动复现时说明原因（例如要靠人眼看灯、要用户操作外部设备、手边没有硬件），之后可以改代码，结论会标"未经复现验证"；action=status：查看本轮的复现检查和猜测。',
    {
      action: z.enum(['hypotheses', 'refute', 'confirm', 'cannot', 'status']),
      hypotheses: z.array(z.object({ guess: z.string(), check: z.string() })).optional(),
      index: z.number().int().min(0).max(9).optional(),
      evidence: z.string().optional().describe('推翻 / 确认的依据（工具结果、读数、手册页码）'),
      reason: z.string().optional().describe('action=cannot 时：为什么没法自动复现'),
    },
    async (a) => {
      const bs = ctx.bugfix;
      if (!bs) return text({ ok: false, error: '当前对话不支持这个工具' });
      const planRoot = ctx.projectPath || (ctx.workDir && ctx.workDir());
      const note = (kind, t) => { try { if (planRoot) require('./planlog').add(planRoot, { kind, by: 'ai', text: t }); } catch { /* ignore */ } };
      if (a.action === 'hypotheses') {
        const r = bs.hyp.set(a.hypotheses);
        if (r.ok) note('note', '修 bug 的猜测：' + bs.hyp.list.map((h, i) => `${i + 1}. ${h.guess}（验证：${h.check}）`).join('；'));
        return text({ ...r, next: r.ok ? '一次只验证 / 修改一个猜测；推翻的用 action=refute 标记，附上依据。' : undefined });
      }
      if (a.action === 'refute' || a.action === 'confirm') {
        const r = a.action === 'refute' ? bs.hyp.refute(a.index ?? -1, a.evidence) : bs.hyp.confirm(a.index ?? -1, a.evidence);
        if (r.ok) note(r.escalate ? 'replan' : 'note', `猜测 ${(a.index ?? 0) + 1} ${a.action === 'refute' ? '被推翻' : '得到确认'}：${a.evidence || ''}`);
        return text(r.escalate ? { ...r, replan: require('./bugfix').REPLAN_TEXT } : r);
      }
      if (a.action === 'cannot') {
        const why = String(a.reason || '').trim();
        if (why.length < 4) return text({ ok: false, error: '请写明为什么没法自动复现' });
        bs.cannot = why.slice(0, 300);
        note('note', '没法自动复现：' + bs.cannot);
        return text({ ok: true, note: '已记录。可以开始修改；修完后回复里写明"未经复现验证"，并告诉用户怎么确认。' });
      }
      return text({ ok: true, bug_task: bs.bug, reason: bs.reason, cannot_reproduce: bs.cannot || null, hypotheses: bs.hyp.list });
    }));

  // 按模式 / 芯片生态只提供相关工具（ctx.visible：工具短名集合；null 表示全部）
  const evHidden = new Set(require('./evalmode').hiddenTools(tools.map((t) => t.name)));   // 评测消融开关，正常使用时为空
  const visible = tools.filter((t) => (!ctx.visible || ctx.visible.has(t.name)) && !(ctx.hidden && ctx.hidden.has(t.name)) && !evHidden.has(t.name));
  const server = createSdkMcpServer({
    name: 'zcraft',
    version: '1.0.0',
    instructions: 'ZCraft 嵌入式开发工具集：芯片资料、模块资料、编译与下载、串口、波形分析、驱动库、计算器、代码检测、芯片包搜索。',
    tools: visible,
  });
  try { Object.defineProperty(server, 'zcNames', { value: visible.map((t) => t.name), enumerable: false }); } catch { /* 忽略 */ }
  return server;
}

module.exports = { createTools, AUTO_ALLOW, TOOL_LABELS };
