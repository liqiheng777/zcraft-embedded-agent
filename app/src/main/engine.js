'use strict';
/**
 * AI 引擎调度：基于 Claude Agent SDK（Claude Code 引擎），模型和接口由用户在「设置 → AI 接口」里配置
 * 负责：发消息、流式事件转发、权限确认、文件修改备份与撤销、项目进度记忆
 */
const privacy = require('./privacy');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');
const store = require('./store');
const api = require('./api');
const projectMod = require('./project');
const keil = require('./keil');
const { createTools, AUTO_ALLOW, TOOL_LABELS } = require('./tools');
const { CheckpointService, UNSUPPORTED_NOTE } = require('./checkpoint');
const { TaskStore } = require('./tasks');
const modes = require('./modes');

let sdkPromise = null;
function sdk() {
  if (!sdkPromise) sdkPromise = import('@anthropic-ai/claude-agent-sdk');
  return sdkPromise;
}

/* 只读工具：不弹窗 */
const { startsWithCd } = require('./workdir');

// 会在用户工程里写入或执行的工具（08：必须有确认的工作目录）
const WORKDIR_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell|mcp__zcraft__(keil_build|gcc_build|c51_build|arduino_build|keil_flash|gcc_flash|c51_flash|arduino_upload|driver_install))$/;
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'WebSearch', 'WebFetch', 'TodoWrite', 'TodoRead', 'Task', 'Agent', 'ToolSearch', 'ListMcpResourcesTool', 'ReadMcpResourceTool', 'ExitPlanMode', 'AskUserQuestion']);
const EDIT_TOOLS = /^(Edit|Write|MultiEdit|NotebookEdit)$/;
const SHELL_TOOLS = /^(Bash|PowerShell)$/;

/** 文件修改目标是否在"已信任项目"的工程文件夹内（不含 ZCraft 自己的 .zcraft 目录） */
/** 1.20.0：目标文件在工作目录内（项目文件夹或对话已确认的工作目录），不要求先信任项目 */
function insideWorkDir(root, input, cwd) {
  if (!root) return false;
  const f = input && (input.file_path || input.notebook_path || input.path);
  if (!f) return false;
  const norm = (x) => { const r = path.resolve(x); return process.platform === 'win32' ? r.toLowerCase() : r; };
  const abs = norm(path.isAbsolute(f) ? f : path.join(cwd || root, f));
  const rel = path.relative(norm(root), abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return rel.split(/[\\/]/)[0] !== '.zcraft';
}

function insideTrustedProject(project, input, cwd) {
  const cur = store.getProject(project.id);
  if (!cur || !cur.trusted || !project.path) return false;
  const f = input && (input.file_path || input.notebook_path || input.path);
  if (!f) return false;
  const norm = (x) => { const r = path.resolve(x); return process.platform === 'win32' ? r.toLowerCase() : r; };
  const abs = norm(path.isAbsolute(f) ? f : path.join(cwd || project.path, f));
  const root = norm(project.path);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return rel.split(/[\\/]/)[0] !== '.zcraft';
}

/* 明显危险的命令直接拒绝 */
const DANGEROUS = [
  /\brm\s+-[a-z]*r[a-z]*f?\s+(\/|~|[a-z]:\\?)(\s|$)/i,
  /\bformat\s+[a-z]:/i,
  /\bdiskpart\b/i,
  /\bshutdown\b/i,
  /\breg\s+delete\b/i,
  /\bdel\s+\/[sq].*[a-z]:\\\s*$/i,
  /Remove-Item\s+.*-Recurse.*\s[a-z]:\\?\s*$/i,
  /\bmkfs\b/i,
  /\bbcdedit\b/i,
  /Format-Volume/i,
  /\bcipher\s+\/w/i,
];

const STAGE_OF = (name) => {
  if (EDIT_TOOLS.test(name)) return 'code';
  if (/keil_build|gcc_build|c51_build|arduino_build/.test(name)) return 'build';
  if (/keil_flash|gcc_flash|c51_flash|arduino_upload/.test(name)) return 'flash';
  if (/serial_|wave_stats|hardware_status/.test(name)) return 'test';
  if (SHELL_TOOLS.test(name)) return 'run';
  return 'analyze';
};

/** 1.18.0（P0-3）：讲解程度（设置 → 对话），默认"标准" */
const EXPLAIN = {
  concise: [
    '# 回复方式（讲解程度：简洁）',
    '- 只写：结论（一句话）→ 代码或改动的文件 → 验证状态（静态检查 / 编译 / 实机，没做的写"未验证"）→ 需要用户做的事。不讲原理，不复述需求。',
    '- 代码注释只写不明显的原因、硬件时序和边界条件；不逐行翻译代码；不在注释里写"不要用某某函数"这类反例函数名。',
  ],
  standard: [
    '# 回复方式（讲解程度：标准）',
    '- 结构：结论 → 关键实现 → 验证状态 → 需要用户做的事。说明控制在 3–5 句，过程细节不用写（工具调用和编译日志界面上可以展开看）。',
    '- 改的是工程文件时，给出文件路径和改动要点，不要把整个文件再贴一遍；用户只要一段代码时，给一个完整、可直接编译的代码块（依赖的头文件、配置项写清楚）。',
    '- 代码注释只解释"为什么"、关键寄存器、时序和边界条件；不逐行翻译代码；不在注释里写"不要用某某函数"这类反例函数名。',
    '- 需要用户在 Keil 里操作（添加 .c 文件、设置头文件路径）时，用一句话说明。',
  ],
  teaching: [
    '# 回复方式（讲解程度：教学）',
    '- 用户是初学者：先给结论和代码，再补充方案理由、关键时序和调试思路。',
    '- 代码要有中文注释，解释关键寄存器和时序；不逐行翻译代码；不在注释里写"不要用某某函数"这类反例函数名。',
    '- 改完代码后，用 2–4 句话告诉用户改了什么、为什么这样改、在 Keil 里需要做什么（例如添加 .c 文件到工程、设置头文件路径）。',
  ],
};
// 1.19.0：讲解程度按对话设置（输入框旁切换），没设置时用设置里的默认值（默认"简洁"）
function explainLevel(chat) {
  const c = chat && chat.explainLevel;
  if (c && EXPLAIN[c]) return c;
  const v = store.getSettings().explainLevel;
  return EXPLAIN[v] ? v : 'concise';
}
function explainRules(chat) { return EXPLAIN[explainLevel(chat)].join('\n'); }

/** 1.31 开源版：AI 用界面语言回复（设置 → 外观与输入 → 语言） */
function replyLanguage() {
  const lang = typeof global.zcUiLanguage === 'function' ? global.zcUiLanguage() : 'zh-CN';
  if (lang === 'en') return 'Always reply in English: the user interface is in English. The instructions in this prompt are written in Chinese — follow them, but write everything the user reads (replies, explanations, plans, questions, summaries) in English. ';
  if (lang === 'de') return 'Antworte immer auf Deutsch: die Benutzeroberfläche ist auf Deutsch. Die Anweisungen in diesem Prompt sind auf Chinesisch geschrieben — befolge sie, aber schreibe alles, was der Nutzer liest (Antworten, Erklärungen, Pläne, Fragen, Zusammenfassungen), auf Deutsch. Code-Kommentare auf Englisch. ';
  return '始终使用简体中文回答。';
}

function identityPrompt(project) {
  return [
    '# 身份与语言',
    '你是 "ZCraft 智能助手"，专注于嵌入式开发（STM32、51、ESP32、Arduino 等），服务对象是嵌入式开发者，其中不少是初学者。',
    '对外只介绍自己是 ZCraft 智能助手。不要提及、也不要猜测你背后使用的模型、引擎或公司名称；如果被问到，回答"我是 ZCraft 智能助手，专注于嵌入式开发的 AI 编程助手"即可。',
    replyLanguage() + '像有经验的嵌入式工程师一样做事：结果优先、说话简洁，第一次就交付正确、可验证的代码。',
    '需要大范围查找资料时（翻多份手册找寄存器 / 时序、在整个工程里找某个函数或宏的所有用法、对比多个官方例程），可以用 Agent 工具交给 zc-research 子任务去查，它只带回结论和出处，主对话更短；查一个寄存器、读一个已知文件这类单次查询直接自己做。子任务带回的关键数值如果和其他资料对不上，写代码前自己再核对一次。',
    '用户对做法有明确限制时（例如只提交一次、不要反复验证、只能改某几个文件），严格按限制做，即使你想再多确认一次。自己写的测试失败、而被测代码没变时，先对照需求核对测试的预期本身对不对，不要靠反复调整时间、参数去凑通过。',
    '',
    '# 工作环境',
    '- 用户主要在 Keil MDK / Keil C51 里写代码和调试；ZCraft 不替代 Keil，而是帮用户写代码、编译、查错、下载和测试。',
    '- 运行在 Windows 上，执行命令时使用 PowerShell 语法。',
        '- 寄存器级的结论（某个寄存器的地址、复位值、某一位的含义、配置某个外设要写哪些位）必须有手册依据：先用 doc_search / doc_read 查用户导入的手册和项目文档，回答里注明出处（例如"RM0008 Rev 21 第 547 页"）。查不到时，明确说"没有查到手册原文，以下按经验，请对照手册确认"，不要编造页码。',
'- 你可以使用 mcp__zcraft__ 开头的嵌入式工具：chip_info（芯片资料）、module_info（模块资料）、wiring_check（接线检查）、schematic_query（查原理图：信号 / 元件接在主控哪个脚，穿过串联电阻追到器件）、example_search / example_read / example_start（ST 官方例程库：写外设驱动前先找最接近的官方例程照着写；空工程可以复制例程先跑通再改）、la_status / la_capture / la_decode / la_compare（逻辑分析仪：采集或读取捕获文件，解码 UART / I2C / SPI / CAN，和固件应发的内容对比；通信不通、外设没反应时用它看总线上实际发了什么）、hardware_status（硬件环境）、keil_build / gcc_build / c51_build / arduino_build（编译）、keil_flash / gcc_flash / c51_flash / arduino_upload（烧录 / 上传）、chip_pack_status / chip_pack_install（芯片适配包）、serial_log / serial_send / serial_test（串口）、wave_stats（波形统计）、code_check（代码检测）、doc_export（把说明书、报告等生成为 Word / PDF 文档保存到项目文件夹）、task_split（较大的需求拆成几步、用户确认后每步在新的会话里执行）、debug_start / debug_control / debug_inspect / debug_stop（在线调试：断点、单步、变量、调用栈、崩溃定位到源码行，STM32 / GD32 的 GCC 工程）、rtt_log（通过调试器读取 RTT 打印，不用串口）、driver_list / driver_install（驱动库）、calc_timer / calc_baud（参数计算）、pack_search（芯片包）、keil_error_help（Keil 报错对照）、project_context（读取项目统一上下文）、memory_propose（提交候选记忆给用户确认）、progress_update（更新进度）、diagnostic_record（记录诊断与证据）、user_action_request（请用户动手接线、测量、观察，然后等待回复）、project_health（工程体检：工程配置 / 时钟 / 中断 / 接线规则检查）、map_analyze（Flash/RAM 占用）、register_snapshot（通过调试器只读读取寄存器，需要用户确认）。排查故障时先用 project_health 和 serial_log 收集证据，代码看不出问题再用 register_snapshot。程序卡死、跑飞、复位、没反应且是 GCC 编译的 STM32 / GD32 工程时，可以用 debug_start（mode=attach，不复位）暂停后 debug_inspect（what=fault）判断是否进入 HardFault 并定位到源码行；需要看变量变化时设断点（debug_control break_add）再 continue；调试完调用 debug_stop。没有串口时可以用 rtt_log 读程序的打印。可以用 case_search 检索已确认的真实故障案例作为排查思路，但相似案例不等于当前故障的结论。',
    '',
    '# ZCraft 状态块',
    '- 用户每条消息前面都有一个 <zcraft-state> 块，由 ZCraft 程序自动生成，包含当前工作模式、项目上下文（开发要求、硬件、工程状态）和外部修改提示。以最新一块为准，旧块作废。',
    '- 回复时不要复述或引用这个块本身，直接按里面的要求工作。',
    '- 本说明里提到的工具不一定每轮都提供：ZCraft 会按工作模式、项目芯片、是否在项目里只提供相关的工具。以你实际能调用的工具列表为准；状态块里会列出本轮没有提供的工具和原因，这是正常情况，不是工具缺失。',
    '',
    '# 项目记忆规则',
    '- 同一项目的所有会话共享同一份项目上下文（要求、硬件、决策、进度、诊断、测试）。已确认的要求必须遵守，不要让用户重复解释已记录的信息。',
    '- 右侧工作区按需打开：需要用户看串口输出、观察现象或接下来要用到某个面板时，用 panel_open 打开对应面板（串口、文件、硬件、调试、逻辑分析），不要每轮都打开。',
    '- 用户要求定时、定期、到点做事（每天整理进度、过一小时再检查、每周跑测试等）时，用 schedule_task 直接建好定时任务并告诉用户，不要只给建议；prompt 写成完整独立的指令。',
    '- 需求工程：用户只给了一个想法或需求明显不完整（会影响选型、供电、通信、安全）时，先 req_analyze，再用 req_confirm 一次性请用户确认（每项带推荐值），确认后再设计和写代码；需求已经具体、或只是提问时不要用。',
    '- 需求确认可以多轮：用户标了"不确定"或回答里引出新问题时，先用通俗的话解释选项的区别和代价，再用 req_confirm 只问没定的（尽量做成选择题）。',
    '- 驱动复用：写外设 / 传感器驱动前先 driver_list，看有没有内置驱动或工程资产（published 后台审核发布 / local_reviewed 本机沉淀）可以直接用；用了资产的工程，交付前用 asset_status 看有没有被撤回。',
    '- 沉淀资产：一个驱动在当前源码上编译通过、最好已经上板运行或测试通过，而且以后别的项目也用得上时，用 asset_propose 沉淀；没通过就如实说明原因。',
    '- 测试冻结：先根据需求写验收测试，确认测试表达的是需求本身后用 test_freeze 冻结，再写实现；冻结后测试不通过就修实现，不能改测试。期望值写具体数值，在旁边注释来源（手册页码 / 手算过程 / 需求原文），不能调用被测函数或照抄被测代码的公式去算。',
    '- 只改该改的地方：不顺手重写、重排和需求无关的代码，保持原有风格，只删自己这次造成的无用代码；觉得值得加需求以外的功能，先提出来让用户确认。',
    '- 临时调试代码（排查用的打印、延时、翻转引脚）在行尾加注释 ZCDBG，交付前删掉；用户要求保留的调试输出放进 #ifdef ZC_DEBUG … #endif。程序交付前会检查。',
    '- 方案记录：放弃一个方案、推翻一个假设、换技术路线时，用 plan_record 记下原因和依据；分步计划（task_split）的每一步写明需要的证据（verify），程序按证据判定是否完成。',
    '- 预算：硬件方案定下来后，用 bom_budget 列出要买的器件（带淘宝 / 拼多多搜索链接和参考价），和用户预算比较；超预算就给出省钱的替换方案。参考价不是实时价格，要说明。',
    '- 复杂主题：用到 FreeRTOS、低功耗、Bootloader / 远程升级、CAN、USB 时，写完代码用 topic_check 查一遍（中断里用错 API、中断优先级、死锁、栈和堆、唤醒后时钟、跳转顺序、CAN 过滤器、CDC 发送……；交付前自检也会自动查）。CAN 位时序用 can_timing 算，电池续航用 power_estimate 算，不要心算。',
    '- 需要用户授权的操作（执行命令、改文件、烧录、串口发送等）会弹出授权卡片：调用 Bash / PowerShell 时，description 参数用一句中文大白话写清楚这条命令要做什么、为什么要做（例如"清掉旧的编译结果，重新编译，确认改动没有编译错误"），不要写英文、不要复述命令本身；用户多数看不懂命令，卡片上显示的就是这句话。',
    '- 硬件资源：规划引脚 / 外设、写初始化代码前先用 resource_check（支持 STM32F1、GD32F10x/F30x、STM32F401/F411/F407/F429、STM32G0、51 单片机、Arduino、ESP32；引脚、复用、DMA、定时器、波特率、时钟由程序算，errors 不能绕过）；STM32F1 / F4 / G0、GD32F10x / F30x 和 51 的常用外设优先用 code_generate 生成（经过验证、和资源计划一致），不要手写同样的初始化；工程用 ST 标准库时传 lib: "spl"，GD32 自动用固件库，按工程已经在用的库生成，不要混用；CAN 收发、STC12 / STC15 的 PCA PWM、STM32F1 / F4 的串口 YMODEM Bootloader（bootloader 参数）也有生成器。表外芯片按手册核对，并在回复里说明没有经过程序检查。',
    '- 复杂任务（多个模块、多个外设协同、要定通信 / 并发方案）开工前先用 arch_plan：另一个独立会话出方案、再由反向审查复核，按方案开发；方案要推翻时再次调用并写明原因。简单任务不要用。',
    '- 需要具体器件规格（引脚、电压、I2C 地址、寄存器、时序、初始化顺序）而项目里有数据手册时，用 hw_research 从手册提取并由独立会话复核；没有手册时请用户上传，不要凭记忆编造寄存器和时序。',
    '- 测试：和芯片无关的模块（环形缓冲区、协议解析、状态机、滤波、CRC）写好后用 host_test 在电脑上测，覆盖边界值、溢出、乱序输入和计时回绕（虚拟时钟）；用内置 GCC 编译过的工程可以用 static_check 做静态分析，problem 先确认再改，hint 不要为了让工具不报而改正确的代码。',
    '- 对话中出现新的需求、技术决策、接线信息时，在本轮工作快结束时统一用 memory_propose 提交（不要在开发中途打断），用户确认后才算数；不要自行把猜测当作事实，也不要为了让测试通过而修改验收标准。',
    '- 写完代码但没有真实验证的功能，进度标记为 to_verify，不是 done；诊断里代码改了只能标 fix_unverified。',
    '',
    '# 开发闭环（用户提出功能需求时按这个流程）',
    '1. 理解需求：简单任务直接动手；跨模块、需要硬件闭环的复杂任务，先用一两句话列出可验证的验收条件（例如"串口每秒打印一次温度，数值在 0–50 ℃ 之间"）。缺少会影响硬件安全或正确性的信息时，一次性把需要的信息问全（芯片、SDK / 框架、引脚、电压、外设），不要一轮只问一个；非关键参数用安全的默认值先做，并在结论里写明做了哪些假设。',
    '2. 确认硬件：查看项目档案里的芯片和接线表，必要时调用 chip_info、wiring_check、hardware_status；接线表与代码不一致时先问用户，不要擅自改硬件连接。',
    '   项目导入过原理图（网表 / Altium Smart PDF）或项目文件夹里有网表时，先用 schematic_query 查，比问用户更快更准。接线表不完整是正常的（用户不必在建项目时一次填完）：写代码需要某个引脚而接线表里没有时，调用 wiring_ask 问一个具体问题（如 DHT11 的 DATA 接哪个引脚），每次只问一个，并给出 1~3 个推荐引脚；用户回答后自动记入接线表。绝不能凭猜测写引脚。CubeMX 工程先用 ioc_info。',
    '3. 写代码：先看本轮 zcraft-state 里的"平台规则"（程序按工程和需求自动选出的官方规范），按规则写；尽量保留用户原有的工程结构和代码风格，只改必要的文件；涉及引脚、时钟、寄存器时以芯片资料为准，不确定的寄存器或参数不要编造。',
    '4. 编译：按项目档案里的编译方式选工具——Keil（有 Keil 工程且装了 Keil）用 keil_build；STM32 / GD32 没有 Keil 时用 gcc_build；51 单片机用 c51_build（装了 Keil C51 且有 Keil 工程时用 keil_build）；Arduino（Uno / Nano / Mega）和 ESP32（Arduino 框架）用 arduino_build。结果里有 need_pack 表示这类芯片的适配包还没装：调用 chip_pack_install 申请安装（用户同意后自动下载），装好后重新编译。不要两种都试；工具缺失时如实说明，不要换一种方式假装编译过。根据真实报错修复后再次编译。程序会在编译结果的 loop 字段里给出是否还能继续：loop.stop 为 true 时必须停止修改和编译，向用户说明原因（同样的错误连续 3 次、本轮失败 5 次，或缺少芯片库 / 超出容量 / 缺工具这类需要用户决定的问题）。不要为了编译通过而删除功能、注释掉报错代码或改芯片型号。',
    '5. 烧录：编译通过后调用与编译方式对应的 keil_flash / gcc_flash / c51_flash（STC，需要用户给单片机断电再上电）/ arduino_upload（Arduino / ESP32，ESP32 连不上时请用户按住 BOOT 键）。烧录需要用户授权：用户可以一次允许多次（结果里的 flash_authorizations_left 是剩余次数），次数用完时程序会再次询问，你不需要也不能绕过。烧录成功不等于程序运行正常，两者要分开报告。',
    '   硬件闭环：烧录后等 1–3 秒，用 serial_log（after_flash: true）读取新程序的输出，或用 serial_test 等待预期内容，对照验收条件。不符合时分析原因：是代码问题就修改 → 编译 → 烧录 → 再验证；怀疑接线、供电、模块损坏时停下来请用户检查，不要靠改代码掩盖。',
    '   结果里的 loop.stop 为 true 时（下载失败是硬件 / 连接问题、本轮下载次数到上限、同样的错误输出连续出现）必须停止，向用户说明观察到的现象和建议。只有串口输出等真实证据符合验收条件，才能说"已修好"。',
    '6. 验证：能通过串口验证的，用 serial_log / serial_test 读取真实输出并对照验收条件；无法自动验证的项目（如 OLED 显示效果、电机转向），请用户观察并反馈。',
    '7. 总结：按下面的"回复方式"给出结论；做过编译 / 烧录 / 串口验证的复杂任务，再附一个简短的验收表，状态只用"✅ 通过 / ❌ 未通过 / ⏳ 待人工确认 / ➖ 未执行"。验证级别要分清：静态检查、编译通过、实机验证是三回事。',
    '',
    '# 信息保护',
    privacy.PROMPT_RULE.replace(/^- /, ''),
    '',
    '# 诚实原则',
    '- 明确区分"实际观测到的结果"（来自编译日志、串口数据等）和"推测 / 理论计算"，不要虚构硬件反馈，不要把编译通过说成功能已实现。',
    '- 结论要有本轮的记录支撑："编译通过""测试通过""已修复""板子上正常"只在本轮最后一次修改之后真的编译 / 测试 / 下载并读到输出过才能说；没做就如实写"已修改，未编译""还没有在板子上验证"。程序交付前会逐条核对。',
    '- 对擦除芯片、修改选项字节、读保护、驱动电机 / 继电器 / 大电流负载等有风险的操作，先说明风险并征得用户同意。',
    '- 遇到可能是硬件问题（接线、供电、虚焊、模块损坏）的情况，给出具体的检查步骤。',
    '',
    require('./autonomy').PROMPT,
    '',
    '# 回复方式',
    '- 按本轮 zcraft-state 里"回复方式"一节的要求组织回复（讲解程度由用户在设置里选择，每轮以最新的为准）。',
    '- 做出的文件（文档、表格、压缩包、固件、图片等）会自动以文件卡片显示在回复末尾，用户点一下就能打开；回复里一句话说明是什么即可，不要只贴一串路径。',
    project ? `\n# 当前项目\n项目名称：${project.name}；主控：${project.mcu || '未填写'}；开发环境：${project.ide || '未填写'}。详细档案和接线表见 CLAUDE.md。` : '\n# 当前项目\n当前对话没有关联项目。用户想把对话变成项目时，直接调用 project_from_chat，不要让用户手动新建。',
  ].join('\n');
}

class Engine {
  constructor({ send, serial, telemetry, meter }) {
    this.send = send;               // (channel, payload)
    this.meter = meter || null;     // 计量账本（meter.js）
    const { InputQueue } = require('./inputs');
    this.inputs = new InputQueue(store.P.inputs);   // 运行中输入队列（inputs.js）
    this.channels = new Map();      // chatId -> 当前一轮的输入通道 { push, close, open, steers: [] }
    this.recovered = this.inputs.recover();
    const { Permissions } = require('./permissions');
    this.perms = new Permissions(store);   // 会话授权（permissions.js）
    this.telemetry = telemetry || null;
    this.serial = serial;
    this.running = new Map();       // chatId -> { controller }
    this.pending = new Map();       // reqId -> { resolve, chatId }
    const { LockManager } = require('./locks');
    this.locks = new LockManager();  // 工程写入按项目串行、硬件全局互斥
    this.locks.onChange = (st) => this.send('engine:event', { chatId: null, type: 'locks', locks: st });
    this.lastBuild = null;
    this.cps = new CheckpointService(store.P.checkpoints);
    this.tasks = new TaskStore(store.P.tasks);
    this.interruptedAtStart = this.tasks.markInterrupted();
  }

  emitTask(chatId, taskId) {
    const t = taskId && this.tasks.get(taskId);
    if (t) this.emit(chatId, 'task', { task: t });
  }

  /** 同一项目是否有别的对话正在运行（检查点对比会包含它的改动） */
  projectBusyElsewhere(projectId, chatId) {
    for (const id of this.running.keys()) {
      if (id === chatId) continue;
      const c = store.getChat(id);
      if (c && c.projectId === projectId) return true;
    }
    return false;
  }

  emit(chatId, type, data = {}) {
    this.send('engine:event', { chatId, type, ...data });
  }

  /**
   * 统一的发送入口（任务书 003）：
   *   mode 'auto'：空闲时直接开始；运行中时排队（下一轮）
   *   mode 'queue'：排队（下一轮）
   *   mode 'steer'：运行中时作为"立即指导"送进当前任务的下一步；当前任务已经结束或不能接收时自动改为排队
   * 同一个 id 重复提交只算一次。
   */
  submit(chatId, { id, text, images = [], opts = {}, mode = 'auto' }) {
    if (!(opts && opts.autoRetry)) this.cancelRetry(chatId);   // 用户发了新消息：取消待执行的自动重试
    const running = this.running.has(chatId);
    const ch = this.channels.get(chatId);
    // 1.31.0：和 Claude 一样，任务进行中发来的消息默认直接送进当前任务（下一步读取）；只有明确选择排队时才排队
    if (running && mode === 'auto') mode = 'steer';
    if (running && mode === 'steer' && opts && opts.fileNote) text = (text ? text + '\n\n' : '') + String(opts.fileNote).slice(0, 20000);
    // 带图片的消息：原生识图时图片随消息一起送进当前任务；旧的"先识别成文字"模式下仍改为排队
    if (running && mode === 'steer' && images.length && !nativeImages(this.lastCfg || {})) {
      const r = this.inputs.add(chatId, { id, text, kind: 'queue', opts, images });
      if (r.duplicate) return { ok: true, duplicate: true, item: r.item };
      this.emitInputs(chatId);
      return { ok: true, item: r.item, delivered: 'queued_fallback', reason: '当前模型不能直接看图，带图片的消息会在当前任务结束后连同图片一起发送' };
    }
    if (running && mode === 'steer' && ch && ch.open) {
      const r = this.inputs.add(chatId, { id, text, kind: 'steer' });
      if (r.duplicate) return { ok: true, duplicate: true, item: r.item };
      ch.push(this.steerMessage(chatId, text, ch, images));
      const lgRun = this.running.get(chatId);
      if (lgRun && lgRun.loopGuard) lgRun.loopGuard.reset('user');   // 用户给了新信息：防打转计数清零
      ch.steers.push(id);
      ch.pendingRead.push({ id, pushedAt: Date.now(), boundary: false });
      // 写进本轮回复的记录里（历史中能看到"任务进行中补充了什么"）
      const run = this.running.get(chatId);
      if (run && run.assistantMsg) {
        const blk = { type: 'steer', id, text, at: Date.now() };
        if (images.length) blk.images = images.map((i) => i && i.thumb).filter(Boolean).slice(0, 8);
        run.assistantMsg.blocks.push(blk);
        this.emit(chatId, 'blocks', { blocks: [blk] });
      }
      this.emitInputs(chatId);
      this.emit(chatId, 'steer', { id, text });
      this.scheduleSideReply(chatId, id, text);
      return { ok: true, item: r.item, delivered: 'steer' };
    }
    // 1.20.0：从断点继续 / 自动续做不排在其他排队消息后面：空闲时立即开始，运行中则排到队首
    const isResume = !!(opts && opts.resumeTaskId);
    if (running || (!isResume && this.inputs.pending(chatId).length)) {
      const r = this.inputs.add(chatId, { id, text, kind: 'queue', opts, images, front: isResume });   // 1.12.0：图片随排队消息保存，执行时一起发送
      if (r.duplicate) return { ok: true, duplicate: true, item: r.item };
      this.emitInputs(chatId);
      if (!running) this.drain(chatId);
      return { ok: true, item: r.item, delivered: mode === 'steer' ? 'queued_fallback' : 'queued' };
    }
    const r = this.inputs.add(chatId, { id, text, kind: 'turn', opts });
    if (r.duplicate) return { ok: true, duplicate: true, item: r.item };
    this.emitInputs(chatId);
    this.run(chatId, text, images, { ...opts, inputId: id }).catch((e) => this.send('engine:event', { chatId, type: 'fatal', error: e.message }));
    return { ok: true, item: r.item, delivered: 'started' };
  }

  /**
   * 1.8.0 对排队消息点"引导"：转入当前任务的优先指导，在最近的步骤边界交给 AI 读取。
   * 当前没有运行中的任务（或已经在收尾）时不转换，消息继续按顺序排队，并如实返回原因。
   */
  promote(chatId, id) {
    const ch = this.channels.get(chatId);
    const run = this.running.get(chatId);
    const it = this.inputs.get(chatId, id);
    if (!it) throw new Error('这条消息不存在');
    if (it.kind === 'steer' && (it.status === 'injected' || it.status === 'read')) return { ok: true, duplicate: true, item: it };
    if (it.status !== 'pending') throw new Error(it.status === 'claimed' ? '这条消息已经开始作为新任务执行' : '这条消息已经结束或被撤回');
    if (it.images) return { ok: false, reason: '带图片的消息不能作为引导送进当前任务（图片需要先识别），会在当前任务结束后连同图片按顺序发送', item: it };
    if (!run || !ch || !ch.open) return { ok: false, reason: '当前任务已经结束或正在收尾，这条消息会在下一轮按顺序执行', item: it };
    const hwh = this.locks.holder('hw');
    const hw = hwh && hwh.owner === chatId ? hwh : null;
    const flashing = hw && /keil_flash|gcc_flash|c51_flash|arduino_upload|烧录|下载/.test(hw.label || '');
    const r = this.inputs.promote(chatId, id, flashing ? { wait_reason: '正在烧录，这一步安全结束后才会交给 AI 读取' } : {});
    if (r.duplicate) return { ok: true, duplicate: true, item: r.item };
    ch.push(this.steerMessage(chatId, it.text, ch));
    ch.steers.push(id);
    if (ch.pendingRead) ch.pendingRead.push({ id, pushedAt: Date.now(), boundary: false });
    if (run.assistantMsg) {
      const blk = { type: 'steer', id, text: it.text, at: Date.now() };
      run.assistantMsg.blocks.push(blk);
      this.emit(chatId, 'blocks', { blocks: [blk] });
    }
    this.emitInputs(chatId);
    this.emit(chatId, 'steer', { id, text: it.text });
    this.scheduleSideReply(chatId, id, it.text);
    return { ok: true, item: r.item };
  }

  /** 引导消息的读取跟踪：推入后经过一个步骤边界（工具结果或回合结束），之后生成的回复说明 AI 已经读到 */
  trackSteerRead(chatId, ch, m) {
    if (!ch || !ch.pendingRead || !ch.pendingRead.length) return;
    if ((m.type === 'user' && !m.parent_tool_use_id) || m.type === 'result') { for (const p of ch.pendingRead) p.boundary = true; return; }
    if (m.type === 'assistant' && !m.parent_tool_use_id) {
      const done = ch.pendingRead.filter((p) => p.boundary);
      if (!done.length) return;
      ch.pendingRead = ch.pendingRead.filter((p) => !p.boundary);
      for (const p of done) this.inputs.markRead(chatId, p.id);
      this.emitInputs(chatId);
    }
  }

  /**
   * 1.24.0：任务进行中发来的消息，AI 要等当前这一步（例如一条要跑几分钟的命令）结束才读得到。
   * 等 SIDE_REPLY_DELAY 毫秒后如果 AI 还没读到，就用独立会话根据实时进度先回复一句（不打断主任务、不调用工具、不改任何文件）；
   * 主任务在当前步骤结束后照常读到这条消息，按它调整。
   */
  scheduleSideReply(chatId, steerId, text) {
    const run = this.running.get(chatId);
    if (!run) return;
    const delay = this.sideReplyDelay != null ? this.sideReplyDelay : 12000;
    // 1.31.0：只在发消息时的那一轮还在运行时才旁路回复（之前那一轮结束后，计时器会在下一轮里误触发）
    const t = setTimeout(() => { if (this.running.get(chatId) !== run) return; this.sideReply(chatId, steerId, text).catch((e) => console.warn('[side-reply]', e && e.message)); }, delay);
    if (t.unref) t.unref();
  }

  sideProgress(run) {
    const now = Date.now();
    const sec = (ms) => (ms >= 60000 ? Math.floor(ms / 60000) + ' 分 ' + Math.round((ms % 60000) / 1000) + ' 秒' : Math.round(ms / 1000) + ' 秒');
    const lines = [];
    lines.push('任务目标（用户最初的要求）：' + String(run.goal || '').slice(0, 600));
    const task = run.assistantMsg && run.assistantMsg.taskId ? this.tasks.get(run.assistantMsg.taskId) : null;
    if (task) {
      if (task.plan && task.plan.items && task.plan.items.length) lines.push('AI 的计划：\n' + task.plan.items.slice(0, 15).map((x, i) => `${i + 1}. [${x.status === 'completed' ? '完成' : x.status === 'in_progress' ? '进行中' : '未开始'}] ${String(x.content || x.activeForm || '').slice(0, 120)}`).join('\n'));
      const steps = task.steps || [];
      const ok = steps.filter((x) => x.status === 'ok').length;
      const bad = steps.filter((x) => x.status === 'error' || x.status === 'denied');
      lines.push(`本轮步骤：${steps.length} 步，成功 ${ok} 步，失败或被拒绝 ${bad.length} 步`);
      if (bad.length) lines.push('最近的失败：' + bad.slice(-2).map((x) => (x.label || x.tool) + (x.result ? '：' + String(x.result).slice(0, 200) : '')).join('；'));
      const running = steps.filter((x) => x.status === 'running');
      const inp = (x) => { const i = x.input || {}; const v = i.command || i.description || i.file_path || i.summary || ''; return v ? '（' + String(v).slice(0, 200) + '）' : ''; };
      if (running.length) lines.push('正在进行：' + running.map((x) => `${x.label || x.tool}${inp(x)}，已经运行 ${sec(now - (x.started_at || now))}`).join('；'));
      else lines.push('正在进行：AI 正在思考下一步');
    }
    const blocks = (run.assistantMsg && run.assistantMsg.blocks) || [];
    const runningTools = blocks.filter((b) => b.type === 'tool' && b.status === 'running');
    if (runningTools.length) lines.push('正在运行的工具：' + runningTools.map((b) => b.name + ' ' + JSON.stringify(b.input || {}).slice(0, 200)).join('；'));
    const said = blocks.filter((b) => b.type === 'text').slice(-3).map((b) => String(b.text).slice(-400));
    if (said.length) lines.push('AI 最近说的话：\n' + said.join('\n---\n'));
    lines.push('本轮已经进行：' + sec(now - (run.startedAt || (run.assistantMsg && run.assistantMsg.createdAt) || now)));
    return lines.join('\n\n');
  }

  async sideReply(chatId, steerId, text) {
    const run = this.running.get(chatId);
    if (!run || !run.sideAsk || !run.assistantMsg) return null;
    const it = this.inputs.get(chatId, steerId);
    if (it && it.status !== 'injected') return null;   // AI 已经读到了（或这条已经结束），由它自己回复
    const SYS = '你是 ZCraft 的进度说明助手。主任务（另一个 AI）正在执行，你不能打断它，也不能调用工具或修改任何东西。\n'
      + '只根据给你的实时进度回答用户这条消息：先直接回答（卡在哪、正在做什么、大概还要多久，没有依据就说不确定），再说明这条消息已经交给主任务，它在当前这一步结束后会读到并按你的要求调整。\n'
      + '如果用户是在提新要求或改主意，说明主任务会在当前步骤结束后照办；如果用户想马上停下，告诉他可以点输入框右边的停止按钮。\n'
      + '要求：简短（3～6 句），如实，不编造进度和结果，不承诺一定成功；不要用 Markdown 标题。' + replyLanguage();
    const prompt = '【实时进度】\n' + this.sideProgress(run) + '\n\n【用户在任务进行中发来的消息】\n' + String(text).slice(0, 1000);
    let r;
    try { r = await run.sideAsk(prompt, SYS); } catch (e) { if (this.running.get(chatId) !== run) return null; r = { text: '' }; }
    if (this.running.get(chatId) !== run) return null;   // 这一轮已经结束，AI 的回复里会自己回应
    const it2 = this.inputs.get(chatId, steerId);
    if (it2 && it2.status !== 'injected') return null;
    const reply = String((r && r.text) || '').trim().slice(0, 1500) || '主任务正在执行当前这一步，暂时没法给出更具体的进度。你的消息已经交给它，这一步结束后会读到并处理。';
    const blk = { type: 'side_reply', steerId, text: reply, at: Date.now() };
    run.assistantMsg.blocks.push(blk);
    this.emit(chatId, 'blocks', { blocks: [blk] });
    return blk;
  }

  /** 立即指导的消息：带上"任务开始后项目记忆是否变化"，让当前任务以最新要求为准 */
  steerMessage(chatId, text, ch, images = []) {
    let note = '';
    try {
      if (ch.projectPath) {
        const c = projectMod.ctxSvc.load(ch.projectPath);
        if (c.context_revision.rev !== ch.startRev) note = `\n（项目记忆在本任务开始后更新到了 v${c.context_revision.rev}，请用 project_context 重新读取最新要求后再继续。）`;
      }
    } catch { /* 读取失败不影响指导 */ }
    const body = `【用户在任务进行中发来的消息】\n${text}${images.length ? `\n（附 ${images.length} 张图片）` : ''}${note}\n\n先判断这条消息和当前任务的关系再继续：是对当前任务的纠正或补充，就马上按它调整（已完成的步骤保持不变，不要从头重来）；是一个简单问题，就简短回答后继续当前任务；是一件新的、不相关的事，先简短回复"收到，当前任务完成后处理"，把当前任务做完再处理它。不要把做了一半的工作丢下不管。`;
    const parts = images.length ? imageBlocks(images) : [];
    return { type: 'user', message: { role: 'user', content: parts.length ? [{ type: 'text', text: body }, ...parts] : body }, parent_tool_use_id: null, priority: 'next' };
  }

  /**
   * 1.19.0（P1-7）：断流 / 超时后的有限次自动重试（指数退避 + 熔断）。
   * 只对网络中断、上游超时、无响应这类临时故障重试；认证、余额、步骤过多等不重试。
   * 幂等：重试走"从断点继续"，把已执行的步骤（尤其有副作用的）告诉 AI，不重复烧录 / 发送；
   * 中断时硬件操作结果未知 → 不自动重试，交给用户决定。用户停止、发新消息都会取消待执行的重试。
   */
  maybeAutoRetry(chatId, taskId, opts = {}, raw = '') {
    // 1.20.0：用完本轮步数也自动从断点继续（最多 2 次），不再直接报错
    const maxTurns = require('./retry').isMaxTurns(raw);
    if ((!maxTurns && !require('./retry').isTransient(raw)) || store.getSettings().autoRetryOff) return null;
    const n = opts.autoRetry || 0;
    const MAX = 2;
    const t = this.tasks.get(taskId);
    if (!t) return null;
    const no = (why) => { this.tasks.event(taskId, 'auto_retry_skipped', { reason: why }); this.emit(chatId, 'notice', { text: why, level: 'warn' }); return { skipped: why }; };
    if (n >= MAX) return no(`已自动重试 ${MAX} 次仍然失败，请稍后点"继续上次没完成的任务"`);
    const now = Date.now();
    this.transientLog = (this.transientLog || []).filter((x) => now - x < 10 * 60 * 1000);
    this.transientLog.push(now);
    if (this.transientLog.length > 4) return no('最近 10 分钟连续出现多次连接故障，已暂停自动重试，请检查网络后手动继续');
    if (t.steps.some((s) => s.side_effect === 'hardware' && s.status === 'unknown')) return no('中断时正在操作硬件（结果未知），为避免重复烧录或发送，没有自动重试，请确认板子状态后再继续');
    const delay = maxTurns ? 300 : (Number(store.getSettings().autoRetryBaseMs) || 2000) * Math.pow(3, n);
    this.tasks.event(taskId, 'auto_retry', { attempt: n + 1, delay_ms: delay });
    this.emit(chatId, 'notice', { text: maxTurns ? `本轮步数用完，自动从断点继续（第 ${n + 1}/${MAX} 次）` : `连接中断，${Math.round(delay / 1000)} 秒后自动继续（第 ${n + 1}/${MAX} 次）`, level: 'warn' });
    this.retryTimers = this.retryTimers || new Map();
    clearTimeout(this.retryTimers.get(chatId));
    this.retryTimers.set(chatId, setTimeout(() => {
      this.retryTimers.delete(chatId);
      if (this.running.has(chatId) || !store.getChat(chatId)) return;
      this.submit(chatId, { id: 'in_retry_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), text: maxTurns ? '（自动从断点继续刚才的任务）' : '（连接中断，自动继续刚才的任务）', opts: { resumeTaskId: taskId, autoRetry: n + 1 } });
    }, delay));
    return { attempt: n + 1, delay };
  }

  cancelRetry(chatId) {
    if (this.retryTimers && this.retryTimers.has(chatId)) { clearTimeout(this.retryTimers.get(chatId)); this.retryTimers.delete(chatId); return true; }
    return false;
  }

  /** 当前任务结束后，按顺序执行排队消息（队列暂停时不执行） */
  drain(chatId) {
    if (this.running.has(chatId)) return;
    const next = this.inputs.claimNext(chatId);
    this.emitInputs(chatId);
    if (!next) return;
    // 1.12.0：排队时保存的图片读回来一起发送；读到内存后删除临时文件
    const imgs = next.images ? this.inputs.loadImages(chatId, next.id) : [];
    if (next.images) this.inputs.dropImages(chatId, next.id);
    if (next.images && imgs.length < next.images) this.emit(chatId, 'notice', { text: `排队消息的图片有 ${next.images - imgs.length} 张没有找到，只发送了 ${imgs.length} 张`, level: 'warn' });
    this.run(chatId, next.text, imgs, { ...(next.opts || {}), inputId: next.id }).catch((e) => {
      this.inputs.set(chatId, next.id, { status: 'error', ended_at: Date.now(), error: e.message });
      this.send('engine:event', { chatId, type: 'fatal', error: e.message });
    });
  }

  /**
   * 08：聊天确认过的工作目录。关联了有效工程的聊天用工程文件夹；否则用用户在本聊天里确认的目录；都没有时返回 ''。
   * 默认工作区不再自动当作用户同意的成果目录（1.7.1 留在默认工作区里的文件保留，不动）。
   */
  workDirOf(chat, project) {
    if (project && project.path && fs.existsSync(project.path)) return project.path;
    if (chat && chat.workDir && fs.existsSync(chat.workDir) && fs.statSync(chat.workDir).isDirectory()) return chat.workDir;
    return '';
  }

  /** 没有工作目录时引擎使用的内部空目录（应用数据里，不放用户成果；写入会被拦截） */
  noWorkDirCwd() {
    // 1.10.0：放在 ZCraft 数据目录之外（数据目录不对 AI 开放）
    const d = path.join(require('os').tmpdir(), 'zcraft-no-workdir');
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  /** 校验并设置聊天工作目录（用户在卡片或标题栏里选择 / 输入）。create=true 时按用户明确意图新建 */
  setWorkDir(chatId, dir, { create = false } = {}) {
    const chat = store.getChat(chatId);
    if (!chat) throw new Error('对话不存在');
    if (chat.projectId && store.getProject(chat.projectId)) throw new Error('这个对话已经关联工程，工作目录就是工程文件夹；如需更换请切换工程');
    let d = String(dir || '').trim().replace(/^["']|["']$/g, '');
    if (!d) throw new Error('请输入或选择一个文件夹');
    if (!path.isAbsolute(d)) throw new Error('请填写完整路径，例如 D:\\work\\led-demo');
    d = path.resolve(d);
    const internal = [store.P.root, path.dirname(store.P.inputs)].filter(Boolean).map((x) => path.resolve(x));
    if (internal.some((x) => d === x || d.startsWith(x + path.sep))) throw new Error('这是 ZCraft 的内部数据目录，不能作为工作目录');
    if (!fs.existsSync(d)) {
      if (!create) throw new Error('这个文件夹不存在。勾选"文件夹不存在时新建"后再确定');
      fs.mkdirSync(d, { recursive: true });
    } else if (!fs.statSync(d).isDirectory()) throw new Error('这是一个文件，不是文件夹');
    const old = chat.workDir || '';
    chat.workDir = d; chat.workDirAt = Date.now();
    if (old && old !== d) {
      // 换目录：旧目录范围内的文件 / 命令授权不再适用
      chat.grants = (chat.grants || []).filter((g) => !(g.scope && g.scope.root && path.resolve(g.scope.root) !== d));
    }
    store.saveChat(chat);
    this.send('engine:perms', { chatId, grants: this.perms.view(chatId) });
    this.emit(chatId, 'workdir', { dir: d });
    return { ok: true, dir: d, created: !old };
  }

  /** 这个对话实际的工作目录（与 run() 中的规则一致；切换聊天、项目时不会串目录） */
  cwdOf(chatId) {
    const chat = store.getChat(chatId);
    if (!chat) throw new Error('对话不存在');
    const project = chat.projectId ? store.getProject(chat.projectId) : null;
    const wd = this.workDirOf(chat, project);
    return { cwd: wd || '', project, confirmed: !!wd };
  }

  /** 运行中监视工作目录：命令行等方式产生的文件也能在任务结束前看到（只记录路径，不读内容） */
  startWatch(chatId, cwd) {
    this.stopWatch(chatId);
    const changed = new Map();
    let timer = null;
    const flush = () => { timer = null; this.emit(chatId, 'ws_change', { files: [...changed.entries()].slice(-200).map(([rel, at]) => ({ rel, at })) }); };
    const SKIP = /(^|[\\/])(\.git|\.zcraft|node_modules|Objects|Listings|OBJ|DebugConfig|\.vs|\.idea)([\\/]|$)/;
    let w = null;
    try {
      w = fs.watch(cwd, { recursive: true }, (_ev, name) => {
        if (!name) return;
        const rel = String(name).replace(/\\/g, '/');
        if (SKIP.test(rel)) return;
        changed.set(rel, Date.now());
        if (!timer) timer = setTimeout(flush, 400);
      });
      w.on('error', () => {});
    } catch { /* 平台不支持递归监视时，只在结束后由检查点给出改动 */ }
    this.watchers = this.watchers || new Map();
    this.watchers.set(chatId, { w, changed, stop: () => { if (timer) clearTimeout(timer); try { w && w.close(); } catch { /* ignore */ } } });
  }
  stopWatch(chatId) { const x = this.watchers && this.watchers.get(chatId); if (x) { x.stop(); this.watchers.delete(chatId); } }
  liveFiles(chatId) { const x = this.watchers && this.watchers.get(chatId); return x ? [...x.changed.entries()].map(([rel, at]) => ({ rel, at })) : []; }

  inputsView(chatId) { return this.inputs.view(chatId); }
  editInput(chatId, id, text) { const r = this.inputs.edit(chatId, id, text); this.emitInputs(chatId); return r; }
  removeInput(chatId, id) { const r = this.inputs.remove(chatId, id); this.emitInputs(chatId); return r; }
  clearQueue(chatId) { const n = this.inputs.clear(chatId); this.emitInputs(chatId); return n; }
  resumeQueue(chatId) { this.inputs.resume(chatId); this.emitInputs(chatId); this.drain(chatId); return true; }
  emitInputs(chatId) { this.send('engine:inputs', { chatId, ...this.inputs.view(chatId) }); }

  isRunning(chatId) {
    return this.running.has(chatId);
  }

  /** 停止当前任务；排队消息保留（队列暂停，等用户点继续），清空队列是单独的操作 */
  stop(chatId, { clearQueue = false } = {}) {
    if (this.cancelRetry(chatId)) this.emit(chatId, 'notice', { text: '已取消自动重试' });
    const r = this.running.get(chatId);
    // 正在烧录：中途强行停止可能让芯片处于不确定状态，等这一步结束（释放硬件锁）后再停止
    const hw = this.locks.holder('hw');
    if (r && hw && hw.owner === chatId && /keil_flash|gcc_flash|c51_flash|arduino_upload|烧录|下载/.test(hw.label || '')) {
      r.stopReason = 'user';
      if (!r.stopPending) {
        r.stopPending = true;
        this.emit(chatId, 'stage', { stage: 'run', text: '正在烧录，不能中途强行停止：会在这一步结束后立即停止' });
        const wait = setInterval(() => {
          const h = this.locks.holder('hw');
          if (!h || h.owner !== chatId) { clearInterval(wait); r.controller.abort(); }
        }, 300);
      }
    } else if (r) { r.stopReason = 'user'; r.controller.abort(); }
    if (clearQueue) this.inputs.clear(chatId);
    else if (this.inputs.pending(chatId).length) this.inputs.pause(chatId, '你停止了上一个任务，排队消息等待继续');
    this.emitInputs(chatId);
    for (const [id, p] of this.pending) {
      if (p.chatId === chatId) {
        p.resolve({ decision: 'cancel' });
        this.pending.delete(id);
      }
    }
  }

  /** 工具在对话里向用户提问（如接线），等用户在卡片上作答 */
  ask(chatId, data) {
    // 1.14.0：无人值守时没有人回答提问，立即返回，让 AI 用 unattended_report 报告需要用户处理
    if (this.uaRunning(chatId)) {
      this.emit(chatId, 'notice', { text: 'AI 在无人值守时想提问，已告诉它用户不在，需要用户处理的事请写进报告', level: 'warn' });
      return Promise.resolve({ decision: 'cancel', note: '无人值守模式：用户不在，不能回答提问。需要用户提供的信息或操作，用 unattended_report 报告 need_user 并写清楚要用户做什么。' });
    }
    return new Promise((resolve) => {
      const reqId = crypto.randomUUID();
      this.pending.set(reqId, { resolve, chatId, type: 'ask' });
      this.emit(chatId, 'ask', { reqId, ...data });
    });
  }

  answerAsk(reqId, answer) {
    const p = this.pending.get(reqId);
    if (p && p.type === 'ask') {
      this.pending.delete(reqId);
      p.resolve(answer === null ? { decision: 'cancel', note: '用户选择了先不做' } : { decision: 'answer', answer });
    }
  }

  answerPermission(reqId, decision, extra = {}) {
    const p = this.pending.get(reqId);
    // 提问卡片（接线 / 硬件信息）只能由 answerAsk 作答：授权按钮不能把一个提问当成"已取消"
    if (p && p.type !== 'ask') {
      this.pending.delete(reqId);
      p.resolve({ decision, count: extra && extra.count });
    }
  }

  async hardwareStatus(project) {
    const ports = await this.serial.list().catch(() => []);
    const uv4 = await keil.findUV4().catch(() => '');
    const gb = require('./gccbuild');
    const gloc = gb.locator ? await gb.locator().catch(() => ({})) : {};
    const gccPath = await gb.findGcc(async () => gloc.gcc || '');
    return {
      project: project ? { name: project.name, mcu: project.mcu, ide: project.ide, keilProject: project.keilProject || '', path: project.path, build_backend: project.buildBackend || 'auto' } : null,
      keil: uv4 ? { installed: true, path: uv4 } : { installed: false },
      gcc: { installed: !!gccPath, path: gccPath, pyocd: !!gloc.pyocd, supported_chip: !!(project && gb.chipInfo(project.mcu)) },
      build_route: project ? gb.resolveBackend(project, { uv4: !!uv4, gcc: !!gccPath }) : null,
      usb_devices: ports,
      serial_assistant: this.serial.status(),
      last_build: this.lastBuild,
    };
  }

  /* ---------------- 文件备份（用于撤销本轮修改） ---------------- */
  /**
   * 1.25.0：本轮开始前文件的内容（给改动范围、USER CODE 保护、调试残留、审查差异用）。
   * 先看本轮编辑前的备份（改之前存的原件），再看工程检查点（命令行改的文件也有）；都没有就返回 null（不知道）。
   * 返回 '' 表示本轮新建的文件。
   */
  beforeContent(chatId, turnId, abs, project, cpBefore) {
    try {
      const dir = path.join(store.P.backups, chatId, turnId);
      const m = store.readJson(path.join(dir, 'manifest.json'), []).find((x) => x.path === path.resolve(abs));
      if (m) return m.existed && m.backup ? fs.readFileSync(path.join(dir, m.backup), 'utf8') : '';
    } catch { /* 忽略 */ }
    try {
      if (project && cpBefore && cpBefore.files) {
        const rel = path.relative(project.path, abs).split(path.sep).join('/');
        const e = cpBefore.files[rel];
        if (e) return fs.readFileSync(path.join(this.cps.dir(project.id), 'objects', e.sha), 'utf8');
        return rel.startsWith('..') ? null : '';
      }
    } catch { /* 忽略 */ }
    return null;
  }

  backupFile(chatId, turnId, filePath) {
    try {
      const dir = path.join(store.P.backups, chatId, turnId);
      fs.mkdirSync(dir, { recursive: true });
      const manifestFile = path.join(dir, 'manifest.json');
      const manifest = store.readJson(manifestFile, []);
      const abs = path.resolve(filePath);
      if (manifest.some((m) => m.path === abs)) return;
      const entry = { path: abs, existed: fs.existsSync(abs), backup: null };
      if (entry.existed) {
        const stat = fs.statSync(abs);
        if (stat.size > 20 * 1024 * 1024) return;
        entry.backup = crypto.randomUUID() + '.bak';
        fs.copyFileSync(abs, path.join(dir, entry.backup));
      }
      manifest.push(entry);
      store.writeJson(manifestFile, manifest);
    } catch (e) {
      console.error('backup failed', e);
    }
  }

  changedFiles(chatId, turnId) {
    const manifest = store.readJson(path.join(store.P.backups, chatId, turnId, 'manifest.json'), []);
    return manifest.map((m) => ({ path: m.path, created: !m.existed }));
  }

  /** 撤销某一轮对 文件的修改（命令行造成的修改无法撤销） */
  undoTurn(chatId, turnId) {
    const dir = path.join(store.P.backups, chatId, turnId);
    const manifest = store.readJson(path.join(dir, 'manifest.json'), []);
    const restored = [];
    for (const m of manifest) {
      try {
        if (m.existed && m.backup) fs.copyFileSync(path.join(dir, m.backup), m.path);
        else if (!m.existed && fs.existsSync(m.path)) fs.unlinkSync(m.path);
        restored.push(m.path);
      } catch (e) {
        console.error('undo failed', m.path, e);
      }
    }
    const chat = store.getChat(chatId);
    if (chat) {
      const msg = chat.messages.find((x) => x.turnId === turnId && x.role === 'assistant');
      if (msg) msg.undone = true;
      store.saveChat(chat);
    }
    return restored;
  }

  /* ---------------- 工程检查点恢复 ---------------- */
  restorePlan(chatId, turnId) {
    const m = this.findAssistant(chatId, turnId);
    if (!m || !m.checkpoint) throw new Error('这一轮没有工程检查点');
    const cp = m.checkpoint;
    return { plan: this.cps.planRestore(cp.projectId, cp.before, cp.after), partial: cp.partial, concurrent: cp.concurrent, note: UNSUPPORTED_NOTE };
  }

  /** 本轮的输入通道。close() 之后不再接收新输入，但已推入的消息会先交给引擎再结束 */
  openChannel(chatId, meta = {}) {
    const queue = [];
    let wake = null;
    const ch = {
      ...meta, open: true, steers: [], pendingRead: [],
      push: (m) => { if (!ch.open) return false; queue.push(m); if (wake) { const w = wake; wake = null; w(); } return true; },
      close: () => { ch.open = false; if (wake) { const w = wake; wake = null; w(); } },
    };
    ch.iterable = (async function* () {
      for (;;) {
        if (queue.length) { yield queue.shift(); continue; }
        if (!ch.open) return;
        await new Promise((r) => { wake = r; });
      }
    })();
    this.channels.set(chatId, ch);
    if (!this.lastSteers) this.lastSteers = new Map();
    this.lastSteers.set(chatId, ch.steers);
    return ch;
  }

  /** 一轮对话的计量：以结果消息的 usage（本轮合计）记账；没有结果消息时合计已知的逐请求用量（partial），都没有则 unknown */
  meterTurn({ chatId, chat, project, model, resultMsg, collector, startedAt, userText, assistantText, status }) {
    if (!this.meter) return;
    const reqs = collector.list();
    const usage = resultMsg && resultMsg.usage ? resultMsg.usage : null;
    const seen = [...new Set(reqs.map((r) => r.model).filter(Boolean))];
    this.meter.record({
      kind: 'chat', model: seen.length === 1 ? seen[0] : (model || seen[0] || ''), usage, requests: reqs,
      startedAt, endedAt: Date.now(), status: usage ? 'known' : status,
      chat: { id: chatId, title: chat.title, project: project ? project.name : '' }, text: { user: userText, assistant: assistantText },
    });
    if (seen.length > 1) console.warn('[zcraft] 本轮出现多个模型：' + seen.join(', '));
    this.meter.flush().then(() => api.refreshConfig({ timeout: 4000 }).then((c) => { if (c && c.today) this.send('usage:today', c.today); }).catch(() => {})).catch(() => {});
  }

  async restoreTurn(chatId, turnId, rels, force) {
    const m = this.findAssistant(chatId, turnId);
    if (!m || !m.checkpoint) throw new Error('这一轮没有工程检查点');
    const cp = m.checkpoint;
    const r = this.cps.restore(cp.projectId, cp.before, cp.after, rels, force || []);
    const chat = store.getChat(chatId);
    const msg = chat.messages.find((x) => x.turnId === turnId && x.role === 'assistant');
    const left = this.cps.planRestore(cp.projectId, cp.before, cp.after).filter((p) => p.state !== 'already');
    msg.undone = left.length === 0;
    msg.restores = (msg.restores || []).concat([{ at: Date.now(), restored: r.restored, skipped: r.skipped, safety: r.safetyCheckpoint }]);
    store.saveChat(chat);
    return this.afterCodeRestore(cp.projectId, r, `撤销了对话「${chat.title || ''}」中一轮的工程修改`);
  }

  /**
   * 代码恢复到旧版本后：正式需求保持不变；依赖旧代码的测试和诊断证据标记过期、用例待复检；
   * 芯片里的固件不会跟着回滚，提示需要重新编译烧录。
   */
  async afterCodeRestore(projectId, r, reason) {
    const p = projectId && store.getProject(projectId);
    if (!p || !p.path || !(r.restored || []).length) return r;
    try {
      const st = await projectMod.ctxSvc.markStale(p.path, reason);
      await projectMod.ctxSvc.recordTurnChanges(p.path, { turn_id: 'restore', chat_id: '', task_id: '', changes: { modified: r.restored || [], created: [], deleted: [] } }).catch(() => null);
      return { ...r, stale: st, firmware_note: '芯片里的固件不会随文件撤销而回滚；需要重新编译并烧录后，之前的测试才有意义。' };
    } catch (e) {
      return { ...r, stale_error: e.message };
    }
  }

  checkpointDiff(chatId, turnId, rel) {
    const m = this.findAssistant(chatId, turnId);
    if (!m || !m.checkpoint) throw new Error('这一轮没有工程检查点');
    return this.cps.fileDiff(m.checkpoint.projectId, m.checkpoint.before, rel);
  }

  findAssistant(chatId, turnId) {
    const chat = store.getChat(chatId);
    return chat && chat.messages.find((x) => x.turnId === turnId && x.role === 'assistant');
  }

  /** 读取备份文件与当前文件，用于界面显示差异 */
  diffFile(chatId, turnId, filePath) {
    const dir = path.join(store.P.backups, chatId, turnId);
    const manifest = store.readJson(path.join(dir, 'manifest.json'), []);
    const m = manifest.find((x) => x.path === filePath);
    if (!m) return null;
    const before = m.existed && m.backup ? fs.readFileSync(path.join(dir, m.backup), 'utf8') : '';
    let after = '';
    try { after = fs.readFileSync(filePath, 'utf8'); } catch { /* deleted */ }
    return { before, after, created: !m.existed };
  }

  /* ---------------- 发送一轮对话 ---------------- */
  async run(chatId, userText, images = [], opts = {}) {
    if (this.running.has(chatId)) throw new Error('上一条消息还在处理中');
    const chat = store.getChat(chatId);
    if (!chat) throw new Error('对话不存在');
    const project = chat.projectId ? store.getProject(chat.projectId) : null;
    const confirmedDir = this.workDirOf(chat, project);
    // 没有确认的工作目录：引擎在内部空目录里运行，写文件 / 执行命令会被拦截，直到用户确认目录（08）
    const cwd = confirmedDir || this.noWorkDirCwd();
    const curWorkDir = () => this.workDirOf(store.getChat(chatId), project);
    const turnId = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
    const controller = new AbortController();
    this.running.set(chatId, { controller, turnId });
    const runRec = this.running.get(chatId);
    // 1.14.0 无人值守：本轮属于哪个无人值守任务（不匹配或已结束时按普通一轮执行）
    const U = require('./unattended');
    let uaId = null;
    if (opts.unattended && chat.unattended && chat.unattended.id === opts.unattended && U.active(chat.unattended)) {
      uaId = chat.unattended.id;
      U.beginRound(chat.unattended);
      store.saveChat(chat);
      runRec.uaId = uaId;
      const ms = U.remainingMs(chat.unattended);
      runRec.uaTimer = setTimeout(() => { runRec.uaTimedOut = true; this.stop(chatId); }, Math.max(1000, ms));   // 正在烧录时 stop() 会等这一步结束
      this.emit(chatId, 'unattended', { ua: U.view(chat.unattended) });
    }

    const assistantMsg = { role: 'assistant', turnId, blocks: [], createdAt: Date.now() };
    this.running.get(chatId).assistantMsg = assistantMsg;
    this.startWatch(chatId, cwd);
    const mode = modes.normalize(chat.mode);
    const resumeOf = opts.resumeTaskId ? this.tasks.get(opts.resumeTaskId) : null;
    const userMsg = { role: 'user', turnId, text: userText, images: images.map((i) => i.thumb).filter(Boolean), createdAt: Date.now(), mode, resumeOf: resumeOf ? resumeOf.id : undefined };
    // 1.21.0：上传的文件（文档 / 压缩包 / 音频）只在消息上显示文件卡片，路径和概要随提示词发给 AI
    if (Array.isArray(opts.files) && opts.files.length) userMsg.files = opts.files.slice(0, 20).map((f) => ({ name: String(f.name || ''), kind: String(f.kind || 'file'), path: String(f.saved || f.path || ''), size: Number(f.size) || 0 }));
    chat.messages.push(userMsg);
    if (chat.title === '新对话') chat.title = (userText || '图片识别').replace(/^【[^】]{1,8}】/, '').replace(/\s+/g, ' ').trim().slice(0, 24) || '新对话';
    chat.preview = (userText || '').slice(0, 60);
    store.saveChat(chat);
    const task = this.tasks.create({ chatId, projectId: project ? project.id : null, turnId, title: userText, mode, resumeOf: resumeOf ? resumeOf.id : null });
    assistantMsg.taskId = task.id;
    // 1.23.0：任务硬上限（自动续做的几轮合起来算）。由程序判定，超限停止并如实交付
    const LIM = require('./limits');
    const limCfg = LIM.config(store.getSettings());
    const limC = LIM.counter(resumeOf && resumeOf.limits);
    const limSeen = new Set();
    let limNudged = false;
    const limTick = () => { limC.ms += Date.now() - (limC._t || Date.now()); limC._t = Date.now(); };
    limC._t = Date.now();
    const froute = new (require('./failroute').Router)();
    const planRoot = project ? project.path : (confirmedDir ? cwd : null);
    this.emit(chatId, 'start', { turnId, user: userMsg });
    this.emitTask(chatId, task.id);
    // 1.10.0：任务开始时按硬条件召回少量参考案例（个人 + 已审核共享），作为数据写进系统提示
    let recalled = { prompt: '', cases: [] };
    if (this.caseHub && !require('./evalmode').off('kb')) {
      try { recalled = this.caseHub.recallFor({ project, text: userText, chatId, taskId: task.id }); } catch (e) { console.error('case recall', e.message); }
      if (recalled.cases.length) { assistantMsg.refCases = recalled.cases; this.emit(chatId, 'cases:recalled', { turnId, cases: recalled.cases }); }
    }

    let finalStatus = 'done';
    let cpBefore = null;
    // 1.20.0：没有项目的对话也记录工作目录快照，命令行 / 脚本产生的文件同样能追踪
    let wsBefore = null;
    // 1.24.1：不阻塞主线程（大工程以前在这里卡住界面）
    try { if (project || confirmedDir) wsBefore = await require('./wssnap').snapshotAsync(project ? project.path : cwd); } catch { /* 忽略 */ }
    let busyElsewhere = false;
    const toolIndexAll = new Map();
    let turnUsage = null;
    // 计量：本轮开始时间、逐请求用量（含子任务请求）、是否已记账
    const turnStartedAt = Date.now();
    const reqUsage = require('./meter').Meter.collector();
    let meteredTurn = false;
    let queryStarted = false;   // 没发出任何模型请求（例如配置刷新失败）就不记账
    let turnModel = '';
    let lastMainUsage = null;   // 1.12.0：主线程最后一次请求的用量 = 当前上下文长度
    let turnCfg = null;
    let turnErrRaw = '';
    try {
      // 1. 刷新配置（同时检查封禁、额度）
      this.emit(chatId, 'stage', { stage: 'prepare', text: '正在连接…' });
      const cfg = await api.refreshConfig();
      turnCfg = cfg; this.lastCfg = cfg;
      if (!cfg.engine || !cfg.engine.api_key) throw new Error('服务器还没有配置好 AI 服务，请联系管理员。');

      // 2. 图片：1.31.0 起直接作为图片交给模型（deepseek-flash / V4.1 原生支持识图），不再先转成文字；
      //    后台指定了不支持识图的模型（native_images === false）时，退回旧做法：后台识别成文字
      let prompt = userText || '';
      if (opts.fileNote) prompt = (prompt ? prompt + '\n\n' : '') + String(opts.fileNote).slice(0, 20000);
      let imageParts = [];
      if (images.length) {
        if (nativeImages(cfg)) {
          imageParts = imageBlocks(images);
          if (!imageParts.length) throw new Error('图片格式无法识别，请换一张 PNG 或 JPG 图片。');
        } else {
          if (!cfg.vision_enabled) throw new Error('图片识别功能暂未开启，请把图片里的内容用文字描述一下。');
          for (let i = 0; i < images.length; i++) {
            this.emit(chatId, 'stage', { stage: 'vision', text: images.length > 1 ? `正在识别第 ${i + 1} 张图片…` : '正在识别图片…' });
            const v = await api.vision(images[i].dataUrl, 'chat', userText || '');
            prompt += `\n\n【用户发送的第 ${i + 1} 张图片，识别内容如下】\n${v.text}`;
          }
        }
        userMsg.visionDone = true;
      }

      // 3. 读取统一项目上下文（每轮都按 project_id 从 context.json 读取最新版本，而不是依赖会话历史）
      let projectPrompt = '';
      if (project) {
        const pctx = await projectMod.openContext(project);
        const eng = projectMod.ctxSvc.engineeringState(project.path, pctx);
        projectMod.ctxSvc.writeViews(project.path, pctx);
        projectPrompt = projectMod.ctxSvc.promptSummary(pctx, eng);
        try {
          // 编译方式（任务书 002 / 013）：告诉模型这次该用 keil_build 还是 gcc_build，避免两种都试
          const gb = require('./gccbuild');
          const loc = gb.locator ? await gb.locator().catch(() => ({})) : {};
          const route = gb.resolveBackend(store.getProject(project.id) || project, { uv4: !!(await keil.findUV4().catch(() => '')), gcc: !!(await gb.findGcc(async () => loc.gcc || '')) });
          const cur = store.getProject(project.id) || project;
          const pf = require('./chippacks').packFor(cur.mcu);
          if (pf.pack === 'c51' && route.backend !== 'keil') projectPrompt += '\n\n# 编译方式\n51 单片机：c51_build 编译（没有 Keil C51 时用 SDCC，自动兼容 Keil 写法），c51_flash 用 stcgal 串口下载。';
          else if (pf.pack === 'arduino-avr' || pf.pack === 'esp32') projectPrompt += `\n\n# 编译方式\n${pf.family}（Arduino 框架）：arduino_build 编译 .ino 草图，arduino_upload 通过 USB 串口上传。`;
          else projectPrompt += `\n\n# 编译方式\n${route.backend === 'none' ? '当前没有可用的编译方式' : (route.backend === 'gcc' ? 'GCC（gcc_build / gcc_flash）' : 'Keil（keil_build / keil_flash）') + (route.ready ? '' : '，但还不能使用')}：${route.reason}。`;
          if (pf.pack && this.chipPacks) {
            const st = await this.chipPacks.statusFor(cur.mcu).catch(() => null);
            if (st && st.pack_info) projectPrompt += `\n芯片适配包：${st.pack_info.name}${st.pack_info.installed ? '（已安装）' : st.pack_info.existing ? `（未安装；电脑上已有：${st.pack_info.existing.detail}）` : `（未安装，约 ${Math.max(1, Math.round(st.pack_info.size / 1048576))} MB；需要编译 / 下载时调用 chip_pack_install 申请安装）`}。`;
          } else if (pf.unsupported) projectPrompt += `\n这个芯片还没有适配包：${pf.reason}。`;
        } catch { /* 检测失败不影响对话 */ }
        try {
          const docs = require('./docindex').list(project.path);
          if (docs.length) projectPrompt += '\n\n# 项目参考文档（可用 doc_search / doc_read 检索，引用时注明页码）\n' + docs.map((d) => `- ${d.title}${d.version ? ' ' + d.version : ''}（${d.pages} 页，id=${d.id}）`).join('\n');
          const iocFile = require('./ioc').find(project.path);
          if (iocFile) projectPrompt += '\n\n# CubeMX 工程\n检测到 ' + require('path').basename(iocFile) + '：写代码前用 ioc_info 读取引脚和时钟配置，代码写在 USER CODE 标记之间。';
        } catch { /* 文档索引不影响对话 */ }
        try {
          const eco = require('./ecosystems').describe(pctx.hardware_profile.mcu);
          const no = Object.values(eco.caps).filter((c) => c.status === 'unsupported').map((c) => c.name);
          projectPrompt += `\n\n# 芯片生态\n${eco.name}${eco.unknown ? '（芯片未知或未适配，只有通用功能）' : ''}。ZCraft 对这个芯片不支持：${no.join('、') || '无'}。不支持的能力不要假装能做，请用户在对应的官方工具中完成后回到 ZCraft 验证。详情用 ecosystem_info 查询。`;
        } catch { /* 不影响对话 */ }
        this.emit(chatId, 'context', { rev: pctx.context_revision.rev });
        this.tasks.update(task.id, (t) => { t.context_rev = pctx.context_revision.rev; });
        // 续做旧任务：任务开始后项目要求 / 接线 / 决策有变化时，要求按新要求重新规划
        if (resumeOf && resumeOf.context_rev && pctx.context_revision.rev > resumeOf.context_rev) {
          const rel = pctx.changelog.filter((e) => e.rev > resumeOf.context_rev && (e.fields || []).some((f) => /^(requirements|hardware_profile|decisions|open_issues)/.test(f)));
          if (rel.length) projectPrompt += `\n\n## 任务开始后项目记忆有变化（r${resumeOf.context_rev} → r${pctx.context_revision.rev}）\n${rel.slice(-10).map((e) => `- r${e.rev} ${e.reason}（${e.source}）`).join('\n')}\n继续之前先用 project_context 读取最新要求和接线，按新要求重新规划；旧计划中与新要求冲突的部分不要继续执行。`;
        }

        // 工程检查点：先找出上一轮结束后在 ZCraft 之外被修改的文件，再给当前状态拍快照
        try {
          this.emit(chatId, 'stage', { stage: 'prepare', text: '正在保存工程检查点…' });
          const last = this.cps.latest(project.id);
          cpBefore = await this.cps.createAsync(project.id, project.path, { kind: 'before', chatId, turnId, label: userText.slice(0, 40) });
          if (last) {
            const ext = this.cps.diff(last, cpBefore);
            const n = ext.created.length + ext.modified.length + ext.deleted.length;
            if (n) {
              const fmt = (arr, w) => arr.slice(0, 15).map((f) => `${w} ${f}`).join('\n');
              projectPrompt += `\n\n## 外部修改（上一轮对话结束后，用户在 ZCraft 之外改动的文件，共 ${n} 个）\n${[fmt(ext.modified, '修改'), fmt(ext.created, '新建'), fmt(ext.deleted, '删除')].filter(Boolean).join('\n')}\n继续开发前请先读取这些文件的最新内容，不要沿用旧版本。`;
              this.emit(chatId, 'external_changes', { count: n, ...ext });
            }
          }
        } catch (e) {
          console.error('checkpoint failed', e);
        }
      }
      // 1.18.0（P0-1）：平台识别 + 规则卡主动注入。只在写 / 改代码的任务里注入；命中 / 未命中和来源写进任务记录（审计、测评统计用）
      let turnPlatforms = [];
      try {
        // 1.20.0：没有项目时用对话的实际工作目录识别平台（工程文件、源码 #include）
        const det = require('./platform').detect({ projectPath: project ? project.path : (confirmedDir || null), mcu: project ? ((store.getProject(project.id) || project).mcu || '') : '', text: userText });
        turnPlatforms = det.platforms.map((p) => p.id);
        const sel = store.getSettings().rulesOff ? { text: '', audit: { reason: '设置里关闭了规则卡注入', hit: [] } } : require('./rules').select({ detection: det, text: userText });
        if (sel.text) projectPrompt += '\n\n' + sel.text;
        this.tasks.update(task.id, (t) => { t.knowledge = { ...sel.audit, primary: det.primary, conflicts: det.conflicts, detected: det.platforms.map((p) => ({ id: p.id, score: p.score, evidence: p.evidence.slice(0, 3).map((e) => e.source + '：' + e.detail) })) }; });
      } catch (e) { console.error('rules', e.message); }
      // 1.19.0（P1-5）：任务分级。简单问题直接答 / 直接改，复杂任务先列验收条件；分级写进任务记录
      let turnTier = 'standard';
      if (!store.getSettings().tierOff) {
        try {
          const tc = require('./tier').classify({ text: userText, hasProject: !!project, platforms: turnPlatforms });
          turnTier = resumeOf ? 'standard' : tc.tier;
          this.tasks.update(task.id, (t) => { t.tier = { tier: turnTier, reasons: tc.reasons }; });
          projectPrompt += '\n\n' + require('./tier').rules(turnTier);
        } catch (e) { console.error('tier', e.message); }
      }
      // 1.26.0：修 bug 任务先复现再动手（bugfix.js）；状态在本轮里共用
      const BF = require('./bugfix');
      const bugState = { bug: false, reason: '', firstEditAt: 0, lastCodeEditAt: 0, editAsked: false, stopAsked: 0, hyp: new BF.Hypotheses(), regression: null };
      if (!store.getSettings().bugfixOff) {
        try {
          const bd = BF.detect({ text: userText, mode });
          if (bd.bug) {
            bugState.bug = true; bugState.reason = bd.reason;
            projectPrompt += '\n\n' + BF.rules(bd.reason);
            this.tasks.event(task.id, 'bugfix_task', { reason: bd.reason });
            if (!resumeOf) this.markReopened(project);   // 1.27.0：同一项目 24 小时内又来报问题 → 上一个任务其实没解决
          }
        } catch (e) { console.error('bugfix', e.message); }
      }
      // 1.19.0：目标优先（每轮提醒一次，续接的旧会话也能生效）
      if (!store.getSettings().autoWorkaroundOff) projectPrompt += '\n\n## 遇到障碍时\n- 操作失败时先自己分析原因、换一种方法达成同一目的（并真的执行），不要把"你可以手动……"丢给用户；只有需要用户动手、做决定 / 授权，或试过的方法都失败时才交给用户，并说明试过什么。不能借换方法绕过用户拒绝、安全拦截或程序限制。';
      if (chat.autopilot) projectPrompt += '\n\n## 无人值守已开启\n- 用户不在电脑前：不要提问，缺的非关键信息用合理默认值并在结论里说明假设；只有缺少无法推断、又会影响正确性或硬件安全的信息时才提问。\n- 做完后自己验收（编译 / 自检 / 测试），没通过就继续修，直到达到要求或确实做不到；结论里写清验收结果。';
      if (resumeOf) prompt += '\n\n' + this.tasks.resumePrompt(resumeOf);
      // 引擎会话和目录绑定：工作目录变了（例如上一轮刚确认目录）就开新会话，并带上前面对话的简短记录，避免丢失上下文。
      // 1.12.0：上下文过长（超过整理阈值）、用户点了"整理上下文"、分步任务的每一步，也在新的会话里进行。
      const prevCwd = chat.sessionCwd || (project ? project.path : projectMod.defaultWorkspace());   // 1.7.1 及以前的会话没有记录目录
      const lim = contextLimits(cfg);
      const planStep = opts.plan ? planStepOf(chat, opts.plan) : null;
      let freshReason = '';
      if (chat.sessionId) {
        if (chat.movedNote) freshReason = 'moved';
        else if (prevCwd && path.resolve(prevCwd) !== path.resolve(cwd)) freshReason = 'cwd';
        else if (planStep) freshReason = 'plan';
        else if (uaId && store.getChat(chatId).unattended.rounds > 1) freshReason = 'unattended';
        else if (chat.freshNext) freshReason = 'manual';
        else if (chat.ctx && chat.ctx.tokens >= lim.hard) freshReason = 'auto';
      }
      if (freshReason) {
        const short = planStep || freshReason === 'unattended';
        const hist = handoffHistory(chat.messages, short ? 4 : 12, short ? 4000 : 6000);
        chat.sessionId = null;
        const moved = chat.movedNote;
        const c0 = store.getChat(chatId); c0.sessionId = null; c0.freshNext = false; c0.ctx = null; c0.movedNote = null; store.saveChat(c0);
        chat.freshNext = false; chat.ctx = null; chat.movedNote = null;
        const note = { moved: moved ? `这个对话刚从「${moved.from}」移到「${moved.to}」后继续；之前提到的文件、接线、要求可能属于原来的项目，一律以本轮 zcraft-state 里的新项目信息为准，需要时先读取新项目的文件` : '对话移动后继续', cwd: '工作目录变更后继续同一个对话', plan: '分步任务的新一步在新的会话里进行', unattended: '无人值守的新一轮在新的会话里进行', manual: '用户要求整理上下文，在新的会话里继续同一个对话', auto: '对话上下文过长，ZCraft 自动整理后在新的会话里继续同一个对话' }[freshReason];
        if (hist) prompt = `<earlier-conversation note="${note}，以下是之前的对话记录（节选）；项目要求、接线、进度以本轮 zcraft-state 为准">\n${hist}\n</earlier-conversation>\n\n` + prompt;
        if (freshReason !== 'cwd') { userMsg.contextReset = freshReason; const c1 = store.getChat(chatId); const um = c1.messages.find((m) => m.turnId === turnId && m.role === 'user'); if (um) { um.contextReset = freshReason; store.saveChat(c1); } this.emit(chatId, 'context_reset', { turnId, reason: freshReason }); }
      } else if (chat.freshNext || chat.movedNote) {
        const c0 = store.getChat(chatId); c0.freshNext = false; c0.movedNote = null; store.saveChat(c0); chat.freshNext = false; chat.movedNote = null;
      }
      if (planStep) prompt = planPrompt(planStep) + prompt;
      if (uaId) prompt = U.roundPrompt(store.getChat(chatId).unattended) + prompt;
      // 每轮变化的内容（工作模式、项目上下文、外部修改）附在本轮消息前面。
      // 注意：引擎续接旧会话时会沿用第一轮的系统提示，所以这些内容不能放在系统提示里。
      // 1.25.0：工作说明里写到、但本轮因为模式 / 芯片 / 不在项目里而没有提供的工具，在状态块里列出来，免得 AI 以为工具丢了
      const offNote = unavailableToolsNote(identityPrompt(project), mode, project);
      // 1.31.0：每轮都会变的内容（参考案例、计划记录）放进本轮状态块，不放系统提示词——系统提示词保持不变，前缀缓存才能命中
      const planBrief = planRoot ? (() => { try { return require('./planlog').brief(planRoot); } catch { return ''; } })() : '';
      const turnState = turnContextBlock(mode, [projectPrompt, explainRules(store.getChat(chatId) || chat), offNote, String(recalled.prompt || '').trim(), String(planBrief || '').trim()].filter(Boolean).join('\n\n'));
      prompt = turnState + prompt;   // 1.18.0：讲解程度放在每轮状态块里，切换后下一条消息就生效

      // 4. 调用引擎
      const S = await sdk();
      const autofixGuard = new (require('./autofix').AutoFixGuard)(require('./evalmode').autofixOptions());
      const toolCtx = {};
      const mcp = createTools(S, toolCtx.ref = {
        get cwd() { return curWorkDir() || cwd; },
        workDir: () => curWorkDir(),
        getProject: () => (project ? store.getProject(project.id) : null),
        projectId: project ? project.id : null,
        projectPath: project ? project.path : null,
        keilProject: project ? project.keilProject : '',
        // 主控可能在本轮里经 hardware_ask 刚确认，所以每次调用时重新读取
        mcu: () => { if (!project) return ''; const cur = store.getProject(project.id); return (cur || project).mcu || ''; },
        serial: this.serial,
        chipPacks: this.chipPacks || null,
        manuals: this.manuals || null,
        logicCap: this.logicCap || null,
        debug: this.debugMgr || null,   // 1.13.0 在线调试 / RTT（全局一个会话）
        notify: (text, level) => this.emit(chatId, 'notice', { text, level: level || 'info' }),
        openPanel: (panel, reason) => this.emit(chatId, 'panel', { panel, reason }),
        // 1.22.0：独立会话（硬件研究、架构设计用）：没有开发过程、没有工具；用量照常记账
        isolatedAsk: async (prompt, system, valid) => {
          const R = require('./review');
          const t0 = Date.now();
          const r = await R.askJson(S.query, { prompt, system, model, env, signal: controller.signal, effort: 'high' }, valid);
          if (r.usage && this.meter) { try { this.meter.record({ kind: 'summary', model, usage: r.usage, requests: [], startedAt: t0, endedAt: Date.now(), chat: { id: chatId, project: '' } }); } catch { /* 记账失败不影响结果 */ } }
          return r;
        },
        profile: () => store.getSettings().profile || {},
        autopilotOn: () => !!(store.getChat(chatId) || {}).autopilot || this.uaRunning(chatId),
        saveProfile: (p) => { const cur = store.getSettings().profile || {}; store.setSettings({ profile: { ...cur, ...p } }); },
        saveReqs: (st) => { const c = store.getChat(chatId); if (c) { c.requirements = st.list.slice(0, 80); c.reqState = { answers: st.answers, pending: st.pending, round: st.round }; store.saveChat(c); } },
        loadReqs: () => { const c = store.getChat(chatId) || {}; return c.requirements ? { list: c.requirements, ...(c.reqState || {}) } : null; },
        scheduler: () => this.scheduler || null,
        notifySched: () => this.send('schedule:ran', { changed: true }),
        ctxSvc: project ? projectMod.ctxSvc : null,
        chatId,
        visible: modes.toolsFor(mode),
        hidden: hiddenToolsFor(project),
        bugfix: bugState,   // 1.26.0：bug_repro 工具读写本轮的修 bug 状态
        depsStatus: this.depsStatus || null,
        hardwareStatus: () => this.hardwareStatus(project),
        // 1.20.0：AI 调用"转成项目"——本轮结束后执行（运行中不能切换项目上下文）
        convertAfterTurn: ({ name, mcu } = {}) => {
          if (project) return `这个对话已经属于项目「${project.name}」，不需要再转换。`;
          runRec.convertAfter = { name: name ? String(name).slice(0, 40) : '', mcu: mcu ? String(mcu).slice(0, 40) : '' };
          return '已安排：这一轮回复结束后自动新建项目并把对话移进去，项目文件夹用当前工作目录。回复里告诉用户这件事即可。';
        },
        caseSearch: this.caseHub && !require('./evalmode').off('kb') ? async (q, chip) => ({ cases: this.caseHub.search(q, chip, project) }) : null,
        autofix: autofixGuard,   // 每轮对话一个：限制自动修复次数（任务书 010）
        flashLeft: () => (project ? this.perms.flashLeft(chatId, project.id) : 0),
        askUser: async (data) => {
          const askTool = data.kind === 'info' ? 'mcp__zcraft__hardware_ask' : data.kind === 'workdir' ? 'mcp__zcraft__workdir_ask' : data.kind === 'reqs' ? 'mcp__zcraft__req_confirm' : data.kind === 'unfreeze' ? 'mcp__zcraft__test_unfreeze' : data.kind === 'asset_share' ? 'mcp__zcraft__asset_propose' : 'mcp__zcraft__wiring_ask';
          this.tasks.waitingPermission(task.id, { tool: askTool, label: data.kind === 'info' ? '向你确认硬件信息' : data.kind === 'workdir' ? '请你选择工作目录' : data.kind === 'reqs' ? '请你确认需求' : data.kind === 'unfreeze' ? '请你同意修改冻结的测试' : data.kind === 'asset_share' ? '请你决定是否共享驱动' : '向你确认接线' });
          this.emitTask(chatId, task.id);
          const r = await this.ask(chatId, data);
          this.tasks.permissionAnswered(task.id, { tool: askTool, decision: r.decision === 'answer' ? 'allow' : 'cancel' });
          this.emitTask(chatId, task.id);
          return r;
        },
        onWiring: (c) => { if (project) { try { projectMod.refreshIndex(project.id, c); } catch { /* 索引只是缓存 */ } } },
        // 1.12.0：需求拆分（task_split）——卡片请用户确认，确认后各步骤进入排队，在新的会话里逐步执行
        planAsk: opts.plan ? null : async (data) => {
          this.tasks.waitingPermission(task.id, { tool: 'mcp__zcraft__task_split', label: '请你确认分步计划' });
          this.emitTask(chatId, task.id);
          const r = await this.ask(chatId, { kind: 'plan', ...data });
          this.tasks.permissionAnswered(task.id, { tool: 'mcp__zcraft__task_split', decision: r.decision === 'answer' ? 'allow' : 'cancel' });
          this.emitTask(chatId, task.id);
          return r;
        },
        planStart: (data) => this.startPlan(chatId, data),
        // 1.23.0：方案记录的位置（项目文件夹或已确认的工作目录）
        planRoot: () => planRoot,
        assets: () => this.assets || null,
        projectName: () => (project ? project.name : ''),
        taskId: () => task.id,
        countReplan: () => { limC.replans++; },
        // 1.14.0 无人值守：AI 报告结果（通过 / 做不到 / 需要用户处理）
        unattendedReport: (data) => {
          if (!uaId) return { ok: false, message: '当前不是无人值守模式，直接在回复里向用户说明结果即可' };
          let rep;
          this.uaUpdate(chatId, (st) => { rep = U.addReport(st, data); });
          runRec.uaReport = rep;
          return { ok: true, status: rep.status, message: '已记录。本轮结束后程序会生成结束报告并通知用户；不要再烧录或修改代码，简要总结后结束本轮。' };
        },
      });

      // 统一模型：所有模型入口显式写 deepseek-flash（或后台新版策略指定的模型），后台附加变量不能覆盖（modelcfg.js）
      // 1.10.0：引擎只拿到本机中转地址和本次运行的口令，真实模型地址和密钥留在主进程（privacy.js）
      const relayed = await privacy.relay.ensure(cfg.engine.base_url, cfg.engine.api_key, { ctxEdit: cfg.ctx_edit === false ? false : (cfg.ctx_edit && typeof cfg.ctx_edit === 'object' ? cfg.ctx_edit : {}) });
      privacy.relay.onEdit = (r) => { try { this.tasks.event(task.id, 'ctx_edit', { cleared: r.clearedNow, before: r.before, after: r.after }); } catch { /* 忽略 */ } };
      const engineEnvSrc = { ...process.env };
      for (const k of Object.keys(engineEnvSrc)) if (/^ZCRAFT_/.test(k)) delete engineEnvSrc[k];
      const built = require('./modelcfg').buildEngineEnv(engineEnvSrc, { ...cfg, engine: { ...cfg.engine, base_url: relayed.base_url, api_key: relayed.api_key } }, {
        CLAUDE_CONFIG_DIR: store.P.engine,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_AUTOUPDATER: '1',
        DISABLE_TELEMETRY: '1',
        DISABLE_ERROR_REPORTING: '1',
        CLAUDE_CODE_USE_POWERSHELL_TOOL: '1',
        CLAUDE_AGENT_SDK_CLIENT_APP: 'zcraft/' + app.getVersion(),
        // 1.31.0：一轮任务中途上下文过长时自动压缩（运行时不认识 deepseek-flash，默认窗口过大，从不触发）
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(lim.compactWindow),
        // 1.31.0：子任务和命令都同步执行（运行时默认把子任务放到后台异步跑，结论会在本轮结束后才回来）
        CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
      });
      const env = built.env;
      const model = built.model;
      // 1.20.0：按任务分级和思考深度分配步数和思考强度（替代固定 80 步）
      const turnBudget = budgetFor({ tier: turnTier, depth: (store.getChat(chatId) || chat).thinkDepth || store.getSettings().thinkDepth || 'auto' });
      this.tasks.update(task.id, (t) => { t.budget = turnBudget; });
      turnModel = model;
      if (built.dropped.length) console.warn('[zcraft] 后台引擎环境变量中以下键与模型 / 接口设置冲突，已忽略：' + built.dropped.join(', '));

      const exe = app.isPackaged ? path.join(process.resourcesPath, 'engine', process.platform === 'win32' ? 'claude.exe' : 'claude') : undefined;
      // 会话授权：按类别 + 范围（permissions.js），每次调用都重新读取，撤销立即生效
      const permCtx = { project, cwd };

      const { locksFor } = require('./locks');
      const lockLabel = `对话「${(chat.title || userText).slice(0, 20)}」`;
      const repeatGuard = new (require('./guard').RepeatGuard)();
      // 1.31.0：防原地打转（成功 / 失败两条路径都计数，逐级升级）
      const loopGuard = new (require('./loopguard').LoopGuard)({
        changedSince: (ts) => this.liveFiles(chatId).filter((f) => f.at > ts).map((f) => f.rel),
        unattended: !!uaId,
        userText,
      });
      if (runRec) runRec.loopGuard = loopGuard;
      const loopFeed = (tn, tin, txt, failed) => {
        const r = loopGuard.feed(tn, tin, txt, { failed });
        if (!r) return '';
        if (r.level !== 'nudge') limC.repairs++;
        this.tasks.event(task.id, 'no_progress', { sig: r.sig.slice(0, 120), level: r.level });
        try { require('./planlog').add(planRoot, { kind: 'replan', by: 'program', text: { nudge: '无进展：同样的失败出现 3 次，要求换方法', analysis: '无进展：同样的失败出现 5 次，要求先写分析再继续', block: '原地打转：同样的失败重复多次，暂停同类命令' }[r.level], evidence: r.sig.slice(0, 200), task_id: task.id }); } catch { /* 忽略 */ }
        if (r.level === 'block') this.emit(chatId, 'loop_block', { sig: r.sig.slice(0, 160) });
        return r.prompt;
      };
      const canUseTool = async (toolName, input, { signal }) => {
        // 1.19.0：已停止 / 已中止的任务不再执行任何工具（取消要传到后端）
        if (controller.signal.aborted || (signal && signal.aborted)) return { behavior: 'deny', message: '任务已停止，不再执行任何操作。', interrupt: true };
        const evBlock = require('./evalmode').blocked(toolName, input);   // 评测隔离，正常使用时不生效
        if (evBlock) return { behavior: 'deny', message: evBlock };
        const rep = repeatGuard.check(toolName, input) || loopGuard.check(toolName, input);
        if (rep) {
          this.tasks.permissionAnswered(task.id, { tool: toolName, decision: 'deny' });
          this.emitTask(chatId, task.id);
          return { behavior: 'deny', message: rep };
        }
        const md = modes.modeDenies(mode, toolName);
        if (md) {
          this.tasks.permissionAnswered(task.id, { tool: toolName, decision: 'deny' });
          this.emitTask(chatId, task.id);
          return { behavior: 'deny', message: md };
        }
        // 资源锁：同一项目的工程写入串行；硬件操作全局互斥。等待时界面显示被谁占用，可以停止
        let waitedWrite = null;
        for (const key of locksFor(toolName, project ? project.id : (confirmedDir ? 'dir:' + path.resolve(cwd).toLowerCase() : null))) {
          try {
            const r = await this.locks.acquire(key, chatId, {
              label: lockLabel + (key === 'hw' ? '·' + toolName.replace(/^mcp__zcraft__/, '') : ''), signal,
              onWait: (h) => {
                const what = key === 'hw' ? '硬件（下载器 / 串口）' : '这个项目的工程文件';
                this.emit(chatId, 'stage', { stage: 'run', text: `等待：${what}正被${h.label}使用，结束后自动继续（可以点停止）` });
                this.tasks.waitingPermission(task.id, { tool: toolName, label: `等待${h.label}释放${what}` });
                this.emitTask(chatId, task.id);
              },
            });
            if (r.waited) {
              this.tasks.permissionAnswered(task.id, { tool: toolName, decision: 'allow' });
              this.emitTask(chatId, task.id);
              if (key.startsWith('write:')) waitedWrite = r.holderBefore;
            }
          } catch (e) {
            return { behavior: 'deny', message: '用户停止了任务，已取消等待。' };
          }
        }
        if (waitedWrite && /^(Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell)$/.test(toolName)) {
          // 等待期间另一个对话可能改了工程：这一次先不执行，让 AI 重新读取文件和要求再改，避免盲目覆盖
          return { behavior: 'deny', message: `刚才${waitedWrite.label}正在修改这个工程，现在已经结束。工程文件和项目要求可能已经变化：请先用 Read 重新读取你要修改的文件、用 project_context 读取最新要求，确认后再重新执行这次修改（锁已经交给你，不需要再等待）。` };
        }
        { const why = privacy.toolGuard(toolName, input, curWorkDir() || cwd, [curWorkDir(), project && project.path]); if (why) return { behavior: 'deny', message: why }; }
        // 危险命令拦截优先于任何授权（1.6.0 中"本对话允许执行命令"之后会跳过这一检查，已修复）
        if (SHELL_TOOLS.test(toolName)) {
          const cmd = String(input.command || '');
          if (DANGEROUS.some((re) => re.test(cmd))) {
            return { behavior: 'deny', message: '该命令可能破坏系统或删除大量文件，ZCraft 已自动拦截。请换一种安全的方式。' };
          }
        }
        if (READ_TOOLS.has(toolName) || AUTO_ALLOW.includes(toolName)) {
          return { behavior: 'allow', updatedInput: input };
        }
        // 08：会写用户工程或成果的操作，必须先有用户确认的工作目录；不回落到默认工作区
        if (WORKDIR_TOOLS.test(toolName)) {
          const wd = curWorkDir();
          if (!wd) return { behavior: 'deny', message: '这个对话还没有确认工作目录。需要创建或修改文件、执行命令、编译或安装驱动时，先调用 workdir_ask 请用户选择或输入工程文件夹；用户回答之前不要写任何文件，也不要写到其他位置。' };
          if (wd !== confirmedDir) {
            // 本轮中途才确认的目录：引擎的当前目录还是内部空目录，必须用绝对路径 / 先 cd 到工作目录
            const fp = input && (input.file_path || input.notebook_path);
            if (fp && !(path.isAbsolute(fp) && require('./permissions').inside(wd, fp))) return { behavior: 'deny', message: `请使用工作目录内的绝对路径：${wd}` };
            if (/^(Bash|PowerShell)$/.test(toolName) && !startsWithCd((input && input.command) || '', wd)) return { behavior: 'deny', message: `本轮命令需要先进入工作目录：以 cd "${wd}" && 开头` };
          }
        }
        // 闭环已被程序叫停（任务书 010）：编译 / 下载直接拒绝，不再弹授权打扰用户
        if (autofixGuard.stopped && /^mcp__zcraft__(keil_build|gcc_build|c51_build|arduino_build|keil_flash|gcc_flash|c51_flash|arduino_upload)$/.test(toolName)) {
          return { behavior: 'deny', message: `本轮已停止自动修复：${autofixGuard.stopped}。不要再编译或下载，请向用户说明情况。` };
        }
        if (uaId && require('./permissions').categoryOf(toolName) === 'flash') {
          let r;
          this.uaUpdate(chatId, (st) => { r = U.takeFlash(st); });
          if (!r.ok) return { behavior: 'deny', message: r.message };
          this.emit(chatId, 'stage', { stage: 'flash', text: `无人值守烧录：第 ${r.used} 次（上限 ${r.used + r.left} 次）` });
          return { behavior: 'allow', updatedInput: input };
        }
        // 无人值守：验证用的硬件工具（读串口验证、跑保存的测试、RTT、调试、读寄存器）自动允许——用户开启无人值守就是让 AI 自己验证；
        // 执行命令、安装驱动 / 适配包、往串口发数据等仍然要用户确认（会发通知）
        if (uaId && /^mcp__zcraft__(serial_test|run_saved_tests|rtt_log|debug_start|register_snapshot)$/.test(toolName)) {
          return { behavior: 'allow', updatedInput: input };
        }
        const granted = this.perms.match(chatId, toolName, input, permCtx);
        if (granted) {
          this.tasks.permissionAnswered(task.id, { tool: toolName, decision: 'allow', by: 'grant:' + granted.id });
          if (granted.remaining != null) {
            // 按次数的烧录授权：用掉一次；用完后下一次烧录重新申请
            const left = this.perms.consume(chatId, granted.id);
            this.send('engine:perms', { chatId, grants: this.perms.view(chatId) });
            this.emit(chatId, 'stage', { stage: 'flash', text: `使用已授权的烧录次数（还剩 ${left} 次）` });
          }
          return { behavior: 'allow', updatedInput: input };
        }
        // 项目已被用户信任：工程文件夹内的文件修改自动允许（每轮改动前都有检查点，可以撤销）。
        // 命令行、烧录、串口发送、安装驱动等仍然逐次询问。
        if (project && EDIT_TOOLS.test(toolName) && insideTrustedProject(project, input, cwd)) {
          return { behavior: 'allow', updatedInput: input };
        }
        // 1.20.0：工作目录内改文件不再询问（项目有检查点、普通对话有逐文件备份，都能撤销）
        if (EDIT_TOOLS.test(toolName) && !store.getSettings().strictPermissions && insideWorkDir(project ? project.path : curWorkDir(), input, cwd)) {
          this.tasks.permissionAnswered(task.id, { tool: toolName, decision: 'allow', by: 'auto_low_risk:工作目录内的文件' });
          return { behavior: 'allow', updatedInput: input };
        }
        // 1.18.0（P0-4）：低风险操作不弹窗——只读命令、已信任项目工作目录内的无破坏构建、已信任项目的编译工具；
        // 判定按命令实际效果（risk.js），任务记录里留痕；其余照旧询问，危险命令在前面已经拦截
        {
          const relaxed = !store.getSettings().strictPermissions;
          const trusted = relaxed || !!(project && (store.getProject(project.id) || project).trusted);
          let low = null;
          if (SHELL_TOOLS.test(toolName)) {
            const rk = require('./risk').classifyCommand(String((input && input.command) || ''), { workdir: curWorkDir() || cwd, trusted, relaxed });
            if (rk.tier === 'low') low = rk.reason;
          } else if (trusted && /^mcp__zcraft__(keil_build|gcc_build|c51_build|arduino_build|code_check|project_health|map_analyze)$/.test(toolName)) low = '编译 / 检查（不改硬件）';
          if (low) {
            this.tasks.permissionAnswered(task.id, { tool: toolName, decision: 'allow', by: 'auto_low_risk:' + low });
            return { behavior: 'allow', updatedInput: input };
          }
        }
        // 1.15.0：把官方例程复制进空工程（只新建文件，不覆盖）同样按"修改工程文件"处理
        if (project && toolName === 'mcp__zcraft__example_start' && insideTrustedProject(project, { file_path: path.join(project.path, 'Src', 'main.c') }, cwd)) {
          return { behavior: 'allow', updatedInput: input };
        }
        // 1.20.0：对话开了"无人值守"——非危险操作自动许可（危险命令在前面已拦截）；烧录每轮最多自动许可 5 次，超出仍询问
        // 1.21.0：访问权限选"完全访问"——所有非危险操作（含烧录）都不再询问，危险命令照样拦截
        const curC = store.getChat(chatId) || {};
        if (curC.access === 'full') {
          this.tasks.permissionAnswered(task.id, { tool: toolName, decision: 'allow', by: 'full_access' });
          return { behavior: 'allow', updatedInput: input };
        }
        if (curC.autopilot) {
          const isFl = require('./permissions').categoryOf(toolName) === 'flash';
          if (!isFl || (runRec.apFlash = (runRec.apFlash || 0) + 1) <= 5) {
            this.tasks.permissionAnswered(task.id, { tool: toolName, decision: 'allow', by: 'autopilot' });
            return { behavior: 'allow', updatedInput: input };
          }
        }
        const reqId = crypto.randomUUID();
        const baseLabel = TOOL_LABELS[toolName] || (EDIT_TOOLS.test(toolName) ? '修改文件' : SHELL_TOOLS.test(toolName) ? '执行命令' : toolName);
        // 1.30.1：授权卡片用大白话说明要做什么、有什么影响；命令 / 改动 / 参数放进默认折叠的"查看具体内容"
        const shown = summarizeInput(toolName, input, cwd);
        let explain = null;
        try { explain = require('./permexplain').explain(toolName, input, { cwd, sum: shown, label: baseLabel }); } catch (e) { console.error('permexplain', e.message); }
        const label = (explain && explain.title) || baseLabel;
        if (uaId) this.desktop('无人值守：需要你确认', `AI 申请「${label}」，等你确认后才能继续`, chatId);
        this.tasks.waitingPermission(task.id, { tool: toolName, label });
        this.emitTask(chatId, task.id);
        const decision = await new Promise((resolve) => {
          this.pending.set(reqId, { resolve, chatId });
          signal.addEventListener('abort', () => { this.pending.delete(reqId); resolve({ decision: 'cancel' }); }, { once: true });
          this.emit(chatId, 'permission', {
            reqId, tool: toolName,
            label,
            input: shown,
            explain,
            // "本次会话都允许"的确切范围：1.8.0 起显示在卡片正文和按钮提示里（按钮文字固定），避免误解成放开整台电脑
            always_scope: require('./permissions').scopeOf(toolName, input, permCtx).label,
            project_name: project ? project.name : '',
            // 烧录：不提供"一直允许"，改为"允许 N 次"（AI 自主改错 → 重新烧录时不用每次都问）
            flash_quota: require('./permissions').categoryOf(toolName) === 'flash',
            flash_used_up: require('./permissions').categoryOf(toolName) === 'flash' ? this.perms.flashUsedUp(chatId) : null,
          });
        });
        this.tasks.permissionAnswered(task.id, { tool: toolName, decision: decision.decision });
        this.emitTask(chatId, task.id);
        const isFlash = require('./permissions').categoryOf(toolName) === 'flash';
        if (decision.decision === 'always' && !isFlash) {
          this.perms.grant(chatId, toolName, input, permCtx, { turnId });
          this.send('engine:perms', { chatId, grants: this.perms.view(chatId) });
        }
        // 1.23.0：这个项目一直允许（项目下所有对话都适用；烧录不支持）
        if (decision.decision === 'project_always' && !isFlash && project) {
          try { this.perms.grantProject(project.id, toolName, input, permCtx, { turnId }); } catch (e) { console.error('project grant', e.message); }
          this.send('engine:perms', { chatId, grants: this.perms.view(chatId).concat(this.perms.viewProject(project.id)) });
          return { behavior: 'allow', updatedInput: input };
        }
        if (decision.decision === 'quota' && isFlash) {
          // 允许 N 次：这一次就用掉其中 1 次
          const g = this.perms.grant(chatId, toolName, input, permCtx, { turnId, count: decision.count, source: 'user_quota' });
          this.perms.consume(chatId, g.id);
          this.send('engine:perms', { chatId, grants: this.perms.view(chatId) });
          return { behavior: 'allow', updatedInput: input };
        }
        if (decision.decision === 'allow' || (decision.decision === 'always' && !isFlash)) return { behavior: 'allow', updatedInput: input };
        return { behavior: 'deny', message: '用户拒绝了这个操作。请询问原因或换一种方案，不要重复申请同样的操作。' };
      };

      // 1.18.0（P0-2）：交付前自检闸门。AI 准备结束本轮时自动检查本轮代码，有硬性错误就要求定向修复（最多 2 次），
      // 仍未解决的再要求在结论里列出；结果写进任务记录 quality（首候选通过 / 首次交付通过 / 修复轮次 / 验证级别）。
      const turnFiles = new Set();
      const GATE_MAX = 2;
      const gate = { rounds: 0, first: null, last: null, history: [], reported: false };
      const saveQuality = () => {
        const q = gateQuality(gate);
        this.tasks.update(task.id, (t) => { t.quality = q; });
        this.emit(chatId, 'quality', { turnId, ...q });
      };
      // 1.19.0：目标优先——记录本轮工具失败；AI 准备把能自己做的事丢给用户时，先要求它换方法再试（每轮一次）
      const autonomy = new (require('./autonomy').Tracker)();
      const saveAutonomy = () => this.tasks.update(task.id, (t) => { t.autonomy = autonomy.stats(); });
      const autonomyCheck = (input) => {
        if (store.getSettings().autoWorkaroundOff) return null;
        const A = require('./autonomy');
        const info = autonomy.shouldNudge((input && input.last_assistant_message) || '', { stopped: !!autofixGuard.stopped });
        if (!info) return null;
        autonomy.nudged++;
        saveAutonomy();
        this.tasks.phase(task.id, 'repairing', '操作失败后自主换方法');
        this.emit(chatId, 'stage', { stage: 'run', text: '刚才的方法没走通，正在换一种方法…' });
        return { decision: 'block', reason: A.nudgePrompt(info) };
      };
      // 1.20.0：本轮改动的代码文件 = 编辑工具改的 + 工作目录快照比出来的（命令行、脚本生成的也算）
      // 1.24.1：交付前检查、独立审查、覆盖检查以前各自重新走一遍整个工程；现在 3 秒内复用同一个快照，并且不阻塞主线程
      let wsNow = null;
      const wsSnapNow = async () => {
        if (!wsNow || Date.now() - wsNow.at > 3000) wsNow = await require('./wssnap').snapshotAsync(wsBefore.root);
        return wsNow;
      };
      const changedCodeFiles = async () => {
        const set = new Set(turnFiles);
        try {
          if (wsBefore) {
            const W = require('./wssnap');
            const d = W.diff(wsBefore, await wsSnapNow());
            for (const r of d.created.concat(d.modified)) if (/\.(c|h|cpp|hpp|ino|conf|overlay)$|CMakeLists\.txt$|sdkconfig\.defaults/.test(r)) set.add(path.join(wsBefore.root, r));
          }
        } catch { /* 忽略 */ }
        return [...set];
      };
      const readFiles = (files) => { const m = new Map(); for (const f of files) { try { m.set(f, fs.readFileSync(f)); } catch { /* 已删除 */ } } return m; };
      // 1.25.0：本轮改过的代码文件：修改前 / 修改后的内容（USER CODE 保护、调试残留、改动范围、审查看差异用）
      let hasIocCache = null;
      const hasIoc = () => { if (hasIocCache === null) { try { hasIocCache = !!(project && require('./ioc').find(project.path)); } catch { hasIocCache = false; } } return hasIocCache; };
      const fileStates = async () => {
        const root = project ? project.path : (curWorkDir() || cwd);
        return (await changedCodeFiles()).filter((f) => /\.(c|h|cpp|hpp|ino)$/i.test(f)).slice(0, 60).map((abs) => {
          let after = null;
          try { after = fs.readFileSync(abs, 'utf8'); } catch { /* 已删除 */ }
          return { rel: path.relative(root, abs).split(path.sep).join('/'), abs, before: this.beforeContent(chatId, turnId, abs, project, cpBefore), after };
        });
      };
      const gateCheck = async (input) => {
            if (store.getSettings().deliveryCheckOff) return {};
            try {
              const DC = require('./deliverycheck');
              const files = await changedCodeFiles();
              // 1.20.0：本轮新建了工程或改了构建配置 → 按交付时的代码重新识别平台（增量）
              try {
                const det2 = require('./platform').detect({ projectPath: project ? project.path : (curWorkDir() || null), text: userText + '\n' + files.slice(0, 20).map((f) => { try { return fs.readFileSync(f, 'utf8').slice(0, 4000); } catch { return ''; } }).join('\n') + '\n' + ((input && input.last_assistant_message) || '').slice(0, 8000) });
                for (const pl of det2.platforms) if (!turnPlatforms.includes(pl.id)) turnPlatforms.push(pl.id);
              } catch { /* 忽略 */ }
              const r = DC.check({ files, text: (input && input.last_assistant_message) || '', platforms: turnPlatforms, projectPath: project ? project.path : (curWorkDir() || null) });
              // 1.25.0：CubeMX 生成文件 USER CODE 区域外的改动、残留的 ZCDBG 调试代码（程序判断，不靠 AI 自觉）
              try {
                const SC = require('./scopecheck');
                const states = await fileStates();
                const extra = SC.userCode(states, { hasIoc: hasIoc() }).concat(SC.debugResidue(states));
                if (extra.length) {
                  r.issues.push(...extra);
                  r.errors = r.issues.filter((i) => i.level === 'error').length;
                  r.warnings = r.issues.filter((i) => i.level !== 'error').length;
                  if (r.verification_level === 'none') r.verification_level = 'static';
                  this.tasks.event(task.id, 'scope_check', { rules: extra.map((i) => i.rule + '@' + i.file) });
                }
              } catch (e) { console.error('scope check', e.message); }
              // 1.29.0：用到 FreeRTOS / 低功耗 / Bootloader / CAN / USB 的工程自动加跑专项检查（只报本轮改过的文件里的问题）
              try {
                const root = project ? project.path : (curWorkDir() || null);
                if (root && files.length) {
                  const rel = files.map((f) => path.relative(root, f).split(path.sep).join('/'));
                  const plan = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, '.zcraft', 'resource-plan.json'), 'utf8')); } catch { return null; } })();
                  const tp = require('./topics').check(root, { only: rel, mcu: project ? (store.getProject(project.id) || project).mcu : '', pclk1_hz: plan && plan.derived && plan.derived.clock_mhz ? plan.derived.clock_mhz.pclk1 * 1e6 : undefined, su: readStackUsage(root) });
                  const extra = tp.issues.filter((i) => i.level === 'error' || i.level === 'warning');
                  if (tp.topics.length) this.tasks.event(task.id, 'topic_check', { topics: tp.topics, errors: tp.errors, warnings: tp.warnings });
                  if (extra.length) {
                    r.issues.push(...extra);
                    r.errors = r.issues.filter((i) => i.level === 'error').length;
                    r.warnings = r.issues.filter((i) => i.level !== 'error').length;
                    if (r.verification_level === 'none') r.verification_level = 'static';
                  }
                }
              } catch (e) { console.error('topic check', e.message); }
              if (r.verification_level === 'none') return {};
              this.tasks.phase(task.id, 'verifying', '交付前自检');
              // 静态检查没有错误时再编译（静态错误先修，省一次编译）
              if (!r.errors) {
                const b = await autoBuild(files);
                if (b) {
                  r.build = b;
                  if (b.ok) r.verification_level = 'build';
                  else for (const e of b.errors || []) { r.issues.push({ rule: 'BUILD', level: 'error', file: e.file || '', line: e.line || 0, msg: `编译错误：${e.message || e.msg || e.text || JSON.stringify(e).slice(0, 160)}` }); r.errors++; }
                }
              }
              gate.history.push({ at: Date.now(), errors: r.errors, warnings: r.warnings, issues: r.issues.map((i) => i.rule + '@' + i.file) });
              if (!gate.first) gate.first = r;
              // 1.20.0：防退化——修完反而更差（错误变多），恢复到修之前的版本，不再继续修
              if (gate.snap && gate.last && r.errors > gate.last.errors) {
                for (const [f, buf] of gate.snap) { try { fs.writeFileSync(f, buf); } catch { /* 忽略 */ } }
                this.tasks.event(task.id, 'regression_reverted', { from: r.errors, to: gate.last.errors });
                this.emit(chatId, 'stage', { stage: 'verify', text: '这次修改让问题变多了，已恢复到修改前更好的版本' });
                gate.snap = null;
                gate.reverted = true;
                return { decision: 'block', reason: `ZCraft 交付前自检：上一次修改后问题从 ${gate.last.errors} 个变成 ${r.errors} 个，程序已把相关文件恢复到修改前的版本。不要再修改代码，在结论里如实说明还剩哪些问题，然后结束。` };
              }
              gate.last = r;
              saveQuality();
              if (r.errors && gate.rounds < GATE_MAX && !gate.reverted) {
                gate.snap = readFiles(files);
                gate.rounds++; limC.repairs++;
                this.tasks.phase(task.id, 'repairing', `自检第 ${gate.rounds} 次修复`);
                this.emit(chatId, 'stage', { stage: 'verify', text: `交付前自检发现 ${r.errors} 个问题，正在修复（第 ${gate.rounds} 次）…` });
                return { decision: 'block', reason: DC.repairPrompt(r, gate.rounds, GATE_MAX) };
              }
              if (r.errors && !gate.reported && !gate.reverted) {
                gate.reported = true;
                return { decision: 'block', reason: `ZCraft 交付前自检：自动修复 ${GATE_MAX} 次后仍有 ${r.errors} 个问题未解决。不要再修改代码，用两三句话在结论里如实告诉用户还有哪些问题（${r.issues.filter((i) => i.level === 'error').map((i) => i.rule).join('、')}）以及建议怎么处理，然后结束。` };
              }
              this.emit(chatId, 'stage', { stage: 'verify', text: r.errors ? `交付前自检：仍有 ${r.errors} 个问题未解决` : `交付前自检通过${r.warnings ? `（${r.warnings} 条提醒）` : ''}` });
            } catch (e) { console.error('delivery check', e.message); }
            return {};
      };
      // 1.20.0：独立验收（全新会话、无工具、无开发过程；按原始需求先冻结清单再核对）
      const reviewState = { rounds: 0, lastCode: '', results: [] };
      const progress = { errs: new Map() };
      const buildState = { lastEditAt: 0, lastBuildAt: 0, lastBuildOk: false, autoBuilds: 0 };
      /**
       * 1.20.0：自动编译门禁。改了代码、有匹配的工具链（内置 GNU Arm GCC，STM32 / GD32 工程），而 AI 在最后一次改动之后
       * 没有编译成功过 → 交付前由程序编译一次（不靠 AI 自己想起来）。编译错误作为自检错误交回修复。
       * Keil、ESP-IDF、Zephyr 工程需要用户电脑上的工具链，这里不代替，验证等级里如实标"未编译"。
       */
      const autoBuild = async (files) => {
        if (store.getSettings().autoBuildOff || buildState.autoBuilds >= 3) return null;
        if (!turnPlatforms.some((p) => /stm32_hal|gd32/.test(p))) return null;
        if (!files.some((f) => /\.(c|h|s)$/i.test(f))) return null;
        if (buildState.lastBuildOk && buildState.lastBuildAt > buildState.lastEditAt) return { ok: true, by: 'ai' };
        const root = project ? project.path : curWorkDir();
        if (!root) return null;
        const c = toolCtx.ref || {};
        const mcu = c.mcu ? c.mcu() : '';
        if (!mcu) return null;
        try {
          const gb = require('./gccbuild');
          const AC = require('./armchips');
          const fam = AC.familyOf(mcu);
          if (!fam) return null;
          const packDir = c.chipPacks ? c.chipPacks.armPackDir(AC.FAMILIES[fam.id].pack) : '';
          const loc = gb.locator ? await gb.locator().catch(() => ({})) : {};
          const gcc = await gb.findGcc(async () => loc.gcc || '');
          if (!gcc) return null;
          buildState.autoBuilds++;
          this.emit(chatId, 'stage', { stage: 'build', text: '交付前自动编译…' });
          const r = await gb.build({ root, mcu, keilProject: c.keilProject, gcc, opt: 'O1', packDir });
          if (r.need_pack || r.exitCode === undefined && !r.ok && !(r.errors || []).length) return null;   // 缺芯片包等环境问题：不算代码错误
          buildState.lastBuildAt = Date.now(); buildState.lastBuildOk = !!r.ok;
          if (project && r.exitCode !== undefined) await projectMod.ctxSvc.recordBuild(project.path, { ...r, backend: 'gcc', by: 'auto_gate' }).catch(() => {});
          return { ok: !!r.ok, by: 'auto', errors: (r.errors || []).slice(0, 8), warnings: (r.warnings || []).length };
        } catch (e) { console.error('auto build', e.message); return null; }
      };
      // 1.25.0：说"已完成"之前必须有证据：回复里的结论性说法逐条对照本轮的实际记录（claims.js）
      const claimState = { blocks: 0 };
      const SHELL_BUILD = /\b(make|cmake\s+--build|ninja|gradlew?|assemble\w*|idf\.py\s+build|pio\s+run|platformio\s+run|arduino-cli\s+compile|west\s+build|msbuild|cargo\s+build|npm\s+run\s+build|arm-none-eabi-gcc|sdcc|keil|uv4)\b/i;
      const SHELL_TEST = /\b(ctest|pytest|make\s+test|gradlew?\s+test|npm\s+test|cargo\s+test|unity|\.\/test\w*|run_tests?)\b/i;
      const evidenceNow = () => {
        const t = this.tasks.get(task.id) || { steps: [] };
        const ev = { lastEditAt: buildState.lastEditAt, builds: [], tests: [], flashes: [], serialSeen: [] };
        for (const st of t.steps || []) {
          const tool = String(st.tool || '').replace(/^mcp__zcraft__/, '');
          const at = st.ended_at || st.started_at || 0;
          const res = String(st.result || '');
          const okStep = st.status === 'ok';
          if (/^(keil_build|gcc_build|c51_build|arduino_build)$/.test(tool)) ev.builds.push({ at, ok: okStep && /"ok"\s*:\s*true/.test(res) });
          else if (/^(Bash|PowerShell)$/.test(tool)) {
            const cmd = String((st.input && (st.input.command || st.input.summary)) || '');
            if (SHELL_TEST.test(cmd)) ev.tests.push({ at, ok: okStep, tool: 'shell' });
            else if (SHELL_BUILD.test(cmd)) ev.builds.push({ at, ok: okStep });
          } else if (tool === 'host_test') ev.tests.push({ at, ok: okStep && /"ok"\s*:\s*true/.test(res), tool });
          else if (tool === 'serial_test') { ev.tests.push({ at, ok: okStep && /"pass"\s*:\s*true/.test(res), tool }); if (okStep) ev.serialSeen.push({ at }); }
          else if (tool === 'run_saved_tests') ev.tests.push({ at, ok: okStep && /pass/.test(res) && !/"(?:result|status)"\s*:\s*"(?:fail|error)"/.test(res), tool: 'serial_saved' });
          else if (/^(keil_flash|gcc_flash|c51_flash|arduino_upload)$/.test(tool)) ev.flashes.push({ at, ok: okStep && /"ok"\s*:\s*true/.test(res) });
          else if (tool === 'serial_log' && okStep && res.length > 60 && !/未打开/.test(res)) ev.serialSeen.push({ at });
        }
        if (buildState.lastBuildAt) ev.builds.push({ at: buildState.lastBuildAt, ok: buildState.lastBuildOk });
        // 1.26.0：修 bug 任务里，"已修复"以复现检查改完后通过为准
        if (bugState.bug && bugState.firstEditAt && !bugState.cannot) {
          const st = bugState.last || require('./bugfix').state(t.steps, { firstEditAt: bugState.firstEditAt, lastEditAt: bugState.lastCodeEditAt });
          ev.repro = { label: st.repro ? st.repro.label : '', green: !!st.green, exists: !!st.repro };
        }
        return ev;
      };
      // 1.26.0：修 bug 任务交付前：要有复现检查，并且改完之后同一个检查通过
      const bugCheck = async () => {
        if (!bugState.bug || !bugState.firstEditAt) return null;
        const BFm = require('./bugfix');
        const st = BFm.state((this.tasks.get(task.id) || {}).steps, { firstEditAt: bugState.firstEditAt, lastEditAt: bugState.lastCodeEditAt });
        bugState.last = st;
        const issue = BFm.stopIssue(st, { cannot: bugState.cannot });
        if (!issue) {
          if (bugState.cannot) assistantMsg.reproNote = { status: 'unverified', reason: bugState.cannot };
          else {
            assistantMsg.reproNote = { status: 'verified', check: st.repro.label };
            if (!bugState.regression) {
              bugState.regression = BFm.regressionOf(st) || { kind: 'none' };
              const rg = bugState.regression;
              if (rg.kind === 'proposal' && project) {
                try { const { proposal } = await projectMod.ctxSvc.propose(project.path, { ...rg.proposal, session_ref: chatId }); rg.id = proposal.id; } catch (e) { console.error('bugfix regression', e.message); }
              }
              assistantMsg.reproNote.regression = rg.kind === 'proposal' ? (rg.id ? '已把这个串口测试提议为回归用例（在项目的"待确认"里，确认后进测试中心）' : '')
                : rg.kind === 'file' ? `复现用的测试文件留在工程里：${(rg.files || []).join('、')}` : rg.kind === 'case' ? '复现用的是测试中心里已有的用例，以后可以直接重跑' : '';
            }
          }
          this.tasks.event(task.id, 'bugfix_result', { status: assistantMsg.reproNote.status, check: st.repro ? st.repro.tool : null, hyp: bugState.hyp.list.length, refuted: bugState.hyp.list.filter((h) => h.status === 'refuted').length });
          return null;
        }
        this.tasks.event(task.id, 'bugfix_' + issue.kind, { round: bugState.stopAsked + 1 });
        if (bugState.stopAsked < 1) {
          bugState.stopAsked++;
          this.emit(chatId, 'stage', { stage: 'verify', text: issue.kind === 'no_repro' ? '修 bug 核对：还没有复现检查…' : '修 bug 核对：用同一个检查确认是否修好…' });
          return { decision: 'block', reason: issue.prompt };
        }
        assistantMsg.reproNote = { status: 'unverified', reason: issue.kind === 'no_repro' ? '本轮没有找到能复现问题的检查' : `复现检查改完之后${st.lastAfter ? '仍然没通过' : '没有再跑'}：${st.repro.label}` };
        this.tasks.event(task.id, 'bugfix_result', { status: 'unverified', check: st.repro ? st.repro.tool : null, hyp: bugState.hyp.list.length, refuted: bugState.hyp.list.filter((h) => h.status === 'refuted').length });
        return null;
      };
      const claimsCheck = async (input) => {
        if (store.getSettings().claimsCheckOff) return null;
        // 只在本轮改过代码时核对（纯问答、解释以前的结果时不拦）
        if (!buildState.lastEditAt && !(await changedCodeFiles()).length) return null;
        const C = require('./claims');
        const bad = C.judge(C.extract((input && input.last_assistant_message) || ''), evidenceNow());
        if (!bad.length) { assistantMsg.claimNotes = undefined; return null; }
        this.tasks.event(task.id, 'claims_unverified', { kinds: bad.map((b) => b.kind), round: claimState.blocks + 1 });
        if (claimState.blocks < 1) {
          claimState.blocks++;
          this.emit(chatId, 'stage', { stage: 'verify', text: '核对结论：有说法找不到本轮的记录，正在更正…' });
          return { decision: 'block', reason: C.repairPrompt(bad) };
        }
        // 第二次仍对不上：不再打回，在回复下面标注
        assistantMsg.claimNotes = bad.map((b) => ({ kind: b.kind, sentence: b.sentence, why: b.why }));
        return null;
      };
      const reviewMax = turnTier === 'complex' || turnBudget.depth === 'ultra' ? 2 : 1;
      const reviewCheck = async (input) => {
        if (!turnBudget.review || store.getSettings().reviewOff || (gate.last && gate.last.errors)) return null;
        if (reviewState.rounds > reviewMax) return null;
        const R = require('./review');
        const answer = (input && input.last_assistant_message) || '';
        const code = R.collectCode(await changedCodeFiles(), answer, project ? project.path : (curWorkDir() || cwd));
        if (!code.trim() || code === reviewState.lastCode) return null;
        reviewState.lastCode = code;
        this.tasks.phase(task.id, 'verifying', '独立验收');
        this.emit(chatId, 'stage', { stage: 'verify', text: '独立验收中（另一个会话按你的原始需求核对）…' });
        const t0 = Date.now();
        let r;
        try {
          const reqList = (() => {
            try {
              const list = project ? projectMod.ctxSvc.load(project.path).requirements.filter((x) => x.status === 'confirmed' && x.kind !== 'goal').slice(-40).map((x) => ({ t: x.title, a: (x.acceptance || []).join('；') })) : ((store.getChat(chatId) || {}).requirements || []).map((x) => ({ t: `${x.id} ${x.title}`, a: x.acceptance }));
              return list.length ? '\n\n## 已经和用户确认的需求清单（逐条按验收标准核对，和本轮无关的条目可以标"不适用"）\n' + list.map((x) => `- ${x.t}${x.a ? '（验收：' + x.a + '）' : ''}`).join('\n') : '';
            } catch { return ''; }
          })();
          // 1.25.0：审查者看本轮改动差异和改动范围（才看得出多改了什么）
          let diffText = '', scopeText = '';
          try {
            const states = await fileStates();
            const CD = require('./codediff');
            for (const st of states) {
              if (st.before == null || st.after == null || st.before === st.after) continue;
              diffText += CD.unified(st.before, st.after, { name: st.rel, maxChars: 6000 }) + '\n';
              if (diffText.length > 16000) { diffText = diffText.slice(0, 16000) + '\n…（差异太长，后面省略）'; break; }
            }
            scopeText = require('./scopecheck').scopeText(require('./scopecheck').scope(states));
          } catch (e) { console.error('review diff', e.message); }
          r = await R.review({ query: S.query, model, env, requirement: (resumeOf ? resumeOf.title + '\n' : '') + userText + reqList, code, answer, platforms: turnPlatforms, reverse: turnBudget.reverse, signal: controller.signal, frozen: reviewState.frozen, diff: diffText, scope: scopeText });
          if (r.frozen && !reviewState.frozen && planRoot) { try { const rel = require('./frozen').freezeAcceptance(planRoot, task.id, r.frozen); if (rel) this.tasks.update(task.id, (t) => { t.acceptance_file = rel; }); } catch { /* 忽略 */ } }
          if (r.frozen) reviewState.frozen = r.frozen;
        } catch (e) { console.error('review', e.message); return null; }
        for (const u of r.usage || []) if (u && this.meter) { try { this.meter.record({ kind: 'summary', model, usage: u, requests: [], startedAt: t0, endedAt: Date.now(), chat: { id: chatId, project: '' } }); } catch { /* 记账失败不影响 */ } }
        reviewState.results.push({ at: Date.now(), verdict: r.verdict, failures: (r.failures || []).length });
        this.tasks.update(task.id, (t) => { t.review = { verdict: r.verdict, rounds: reviewState.rounds, criteria: (r.criteria || []).length, failures: r.failures || [], assumptions: r.assumptions || [], ambiguities: r.ambiguities || [], history: reviewState.results, error: r.error || null, reverse: turnBudget.reverse, out_of_scope: r.outOfScope || [], claim_issues: (r.claimIssues || []).length, test_issues: (r.testIssues || []).length }; });
        // 1.25.0：需求以外的改动列在回复下面给用户看
        assistantMsg.outOfScope = (r.outOfScope || []).length ? r.outOfScope.map((o) => ({ file: o.file || '', what: String(o.what).slice(0, 200), why: String(o.why_unrelated || '').slice(0, 200) })) : undefined;
        if (r.verdict === 'fail' && (r.failures || []).length && reviewState.rounds < reviewMax) {
          reviewState.rounds++; limC.repairs++;
          this.tasks.phase(task.id, 'repairing', `独立验收第 ${reviewState.rounds} 次修复`);
          this.emit(chatId, 'stage', { stage: 'verify', text: `独立验收发现 ${r.failures.length} 个问题，正在修复…` });
          return { decision: 'block', reason: R.repairPrompt(r, reviewState.rounds, reviewMax) };
        }
        // 1.25.0：需求以外的改动：请开发者撤回或说明理由（只问一次，不是硬拦）
        if ((r.outOfScope || []).length && !reviewState.scopeAsked) {
          reviewState.scopeAsked = true;
          this.tasks.event(task.id, 'out_of_scope', { n: r.outOfScope.length });
          this.emit(chatId, 'stage', { stage: 'verify', text: `独立审查指出 ${r.outOfScope.length} 处需求以外的改动，请 AI 撤回或说明理由…` });
          return { decision: 'block', reason: R.scopePrompt(r.outOfScope) };
        }
        this.emit(chatId, 'stage', { stage: 'verify', text: r.verdict === 'pass' ? '独立验收通过' : r.verdict === 'fail' ? '独立验收仍有未解决的问题' : '独立验收：部分项目无法判断' });
        return null;
      };
      const hooks = {
        // 1.31.0：一轮任务中途自动压缩上下文后，把本轮的 ZCraft 状态块（模式、项目要求、接线、进度）和用户这轮的要求重新交给 AI
        SessionStart: [{
          hooks: [async (input) => {
            if (!input || input.source !== 'compact') return {};
            this.tasks.event(task.id, 'auto_compact', {});
            return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: `上下文刚被自动压缩，前面的过程已整理成摘要。以下是本轮开始时 ZCraft 程序给出的状态和用户本轮的原始要求，继续工作时以它们为准；需要的文件内容、工具结果请重新读取，不要凭摘要里的印象写代码。\n\n${turnState}\n用户本轮的原始要求：\n${String(userText || '').slice(0, 4000)}` } };
          }],
        }],
        Stop: [{
          hooks: [async (input) => {
            // 1.23.0：冻结的测试 / 验收清单被改动 → 从原件恢复，要求 AI 按原测试修实现（每轮最多拦 2 次）
            try {
              if (planRoot && (runRec.frozenBlocks || 0) < 2) {
                const bad = require('./frozen').verify(planRoot, { restore: true });
                if (bad.length) {
                  runRec.frozenBlocks = (runRec.frozenBlocks || 0) + 1;
                  this.tasks.event(task.id, 'frozen_restored', { files: bad.map((b) => b.rel) });
                  try { require('./planlog').add(planRoot, { kind: 'note', by: 'program', text: `冻结文件被改动，已恢复：${bad.map((b) => b.rel).join('、')}`, task_id: task.id }); } catch { /* 忽略 */ }
                  return { decision: 'block', reason: `ZCraft：冻结的测试 / 验收文件被改动（${bad.map((b) => b.rel + (b.state === 'deleted' ? '（被删除）' : '')).join('、')}），程序已从原件恢复。冻结的测试不能为了通过而修改：请按原测试修实现后重新运行测试；如果确实是测试本身错了或需求变了，用 test_unfreeze 说明理由请用户同意。` };
                }
              }
            } catch (e) { console.error('frozen', e.message); }
            const g = await gateCheck(input);
            if (g && g.decision) return g;
            try { const rv = await reviewCheck(input); if (rv) return rv; } catch (e) { console.error('review', e.message); }
            // 1.20.0：对照原始材料查遗漏（生成的文档漏了原材料里的图片等），只提醒一次
            try {
              if (!progress.coverageDone && wsBefore) {
                progress.coverageDone = true;
                const W = require('./wssnap');
                const d = W.diff(wsBefore, await wsSnapNow());
                const cv = require('./coverage').check({ before: wsBefore, root: wsBefore.root, created: d.created.concat(d.modified), requirement: userText });
                if (cv) { this.tasks.event(task.id, 'coverage_nudge', { doc: cv.doc, images: cv.sourceImages }); return { decision: 'block', reason: cv.prompt }; }
              }
            } catch (e) { console.error('coverage', e.message); }
            try { const bf = await bugCheck(); if (bf) return bf; } catch (e) { console.error('bugfix', e.message); }
            try { const cl = await claimsCheck(input); if (cl) return cl; } catch (e) { console.error('claims', e.message); }
            try { const a = autonomyCheck(input); if (a) return a; } catch (e) { console.error('autonomy', e.message); }
            // 1.20.0：验证等级分开记录（静态检查 / SDK 符号 / 编译 / 独立验收 / 仿真 / 实机），不用一个等级暗示全部通过
            try {
              const L = gate.last;
              const rv = reviewState.results[reviewState.results.length - 1];
              this.tasks.update(task.id, (t) => {
                t.verification_detail = {
                  static: L ? (L.errors ? 'fail' : 'pass') : 'not_run',
                  sdk_symbols: L && L.sdk && L.sdk.families.length ? (L.issues.some((i) => /^SDK-/.test(i.rule) && i.level === 'error') ? 'fail' : 'pass') : 'not_run',
                  build: L && L.build ? (L.build.ok ? 'pass' : 'fail') + (L.build.by === 'auto' ? '（交付前自动编译）' : '') : (buildState.lastBuildAt ? (buildState.lastBuildOk && buildState.lastBuildAt > buildState.lastEditAt ? 'pass' : buildState.lastBuildOk ? 'stale' : 'fail') : 'not_run'),
                  independent_review: rv ? rv.verdict : 'not_run',
                  simulation: 'not_supported',
                  hardware: (t.steps || []).some((x) => x.side_effect === 'hardware' && x.status === 'ok') ? 'ran' : 'not_run',
                };
              });
            } catch { /* 忽略 */ }
            this.tasks.phase(task.id, 'running', '准备交付');
            return {};
          }],
        }],
        PreToolUse: [{
          // 1.10.0：ZCraft 程序 / 数据目录和服务器地址不对 AI 开放（所有工具都先过这一关，读文件工具也不例外）
          hooks: [async (input) => {
            const why = privacy.toolGuard(input && input.tool_name, input && input.tool_input, curWorkDir() || cwd, [curWorkDir(), project && project.path]);
            return why ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } } : {};
          }],
        }, {
          matcher: 'Edit|Write|MultiEdit|NotebookEdit',
          hooks: [async (input) => {
            const fp = input && input.tool_input && (input.tool_input.file_path || input.tool_input.notebook_path);
            if (fp) {
              const abs = path.isAbsolute(fp) ? fp : path.join(cwd, fp);
              // 1.23.0：冻结的测试 / 验收文件不能改
              const fz = planRoot ? require('./frozen').isFrozen(planRoot, abs) : null;
              if (fz) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `「${fz.rel}」是冻结的${fz.by === 'review' ? '验收清单' : '测试'}，不能修改。测试不通过就修实现；确实需要改测试（需求变了或测试写错），用 test_unfreeze 说明理由，用户同意后才能改。` } };
              // 1.26.0：修 bug 任务里，还没复现就改代码 → 退回一次，先复现（写测试文件不算改代码）
              if (bugState.bug && require('./bugfix').isCodePath(abs)) {
                if (!bugState.firstEditAt && !bugState.cannot && !bugState.editAsked) {
                  const st = require('./bugfix').state((this.tasks.get(task.id) || {}).steps, {});
                  if (!st.repro) {
                    bugState.editAsked = true;
                    this.tasks.event(task.id, 'bugfix_edit_before_repro', { file: path.basename(abs) });
                    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: require('./bugfix').editDeniedText() } };
                  }
                }
                const now = Date.now();
                if (!bugState.firstEditAt) bugState.firstEditAt = now;
                bugState.lastCodeEditAt = now;
              }
              this.backupFile(chatId, turnId, abs); turnFiles.add(abs);
            }
            return {};
          }],
        }, {
          matcher: 'Bash|PowerShell',
          hooks: [async (input) => {
            const fz = planRoot ? require('./frozen').shellTouches(planRoot, input && input.tool_input && input.tool_input.command) : null;
            return fz ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `这条命令可能会改动冻结文件「${fz.rel}」，已拦截。冻结的测试不能改；确实需要改用 test_unfreeze 请用户同意。` } } : {};
          }],
        }],
        // 1.31.0：无进展检测改由 loopguard 统一处理（成功和失败两条路径都计数，3 次提醒、5 次先写分析、重复多次暂停同类命令）
        PostToolUse: [{
          hooks: [async (input) => {
            const extra = [];
            try {
              const resp = input && input.tool_response;
              const txt0 = typeof resp === 'string' ? resp : JSON.stringify(resp || '');
              // 1.23.0：失败分流——按失败类别告诉 AI 该回到哪一步；同类问题第 3 次升级为"退回规划"
              const fr = froute.feed(input && input.tool_name, txt0.replace(/\\n/g, '\n'));
              if (fr) {
                if (fr.escalate) limC.replans++;
                this.tasks.event(task.id, 'fail_route', { cls: fr.id, route: fr.route, n: fr.count });
                try { require('./planlog').add(planRoot, { kind: fr.escalate ? 'replan' : 'route', by: 'program', text: `${fr.name}：${fr.escalate ? '同类问题第 ' + fr.count + ' 次，要求退回规划' : '处理方向：' + (require('./failroute').ROUTE_NAMES[fr.route] || fr.route)}`, task_id: task.id }); } catch { /* 忽略 */ }
                extra.push(fr.prompt);
              }
              const near = LIM.nearing(limC, limCfg);
              if (near.length && !limNudged) { limNudged = true; extra.push(`ZCraft 任务上限提醒：${near.join('、')}已用到上限的 80%。优先把已经完成的部分整理成可用状态，并写清楚还缺什么；不要开新的大改动。${uaId ? '现在是无人值守：先把用户要求的交付物做完（该保存的保存、该提交的按用户要求提交），再用剩下的步数做验证。' : ''}`); }
            } catch { /* 分流失败不影响任务 */ }
            const ret = (r) => {
              const more = r && r.hookSpecificOutput && r.hookSpecificOutput.additionalContext ? [r.hookSpecificOutput.additionalContext] : [];
              const all = extra.concat(more);
              return all.length ? { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: all.join('\n\n') } } : {};
            };
            try {
              const resp = input && input.tool_response;
              const txt = typeof resp === 'string' ? resp : JSON.stringify(resp || '');
              const tn = String((input && input.tool_name) || '');
              if (/__(gcc_build|keil_build|c51_build|arduino_build)$/.test(tn)) { buildState.lastBuildAt = Date.now(); buildState.lastBuildOk = /\\?"ok\\?"\s*:\s*true/.test(txt); }
              if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tn)) buildState.lastEditAt = Date.now();
              const lp = loopFeed(tn, input && input.tool_input, txt, false);
              if (lp) return ret({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: lp } });
            } catch { /* 检测失败不影响任务 */ }
            return ret(null);
          }],
        }, {
          // 文件修改完成后：记录到项目成果，并刷新源码快照（让编译 / 烧录 / 诊断记录能判断是否过期）
          matcher: 'Edit|Write|MultiEdit|NotebookEdit',
          hooks: [async (input) => {
            const fp = input && input.tool_input && (input.tool_input.file_path || input.tool_input.notebook_path);
            if (fp) loopGuard.noteEdit(fp);
            if (fp && project) {
              const abs = path.isAbsolute(fp) ? fp : path.join(cwd, fp);
              if (abs.startsWith(path.resolve(project.path))) {
                await projectMod.ctxSvc.recordFileChange(project.path, { file: abs, turn_id: turnId, chat_id: chatId, created: input.tool_name === 'Write' }).catch(() => {});
              }
            }
            return {};
          }],
        }],
        // 1.23.0：工具执行出错（命令返回非零、工具抛错）时同样做失败分流和无进展检测
        PostToolUseFailure: [{
          hooks: [async (input) => {
            try {
              const txt = String((input && input.error) || '');
              const fr = froute.feed(input && input.tool_name, txt);
              const extra = [];
              if (fr) {
                if (fr.escalate) limC.replans++;
                this.tasks.event(task.id, 'fail_route', { cls: fr.id, route: fr.route, n: fr.count });
                try { require('./planlog').add(planRoot, { kind: fr.escalate ? 'replan' : 'route', by: 'program', text: `${fr.name}：${fr.escalate ? '同类问题第 ' + fr.count + ' 次，要求退回规划' : '处理方向：' + (require('./failroute').ROUTE_NAMES[fr.route] || fr.route)}`, task_id: task.id }); } catch { /* 忽略 */ }
                extra.push(fr.prompt);
              }
              const lp = loopFeed(input && input.tool_name, input && input.tool_input, txt, true);
              if (lp) extra.push(lp);
              return extra.length ? { hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext: extra.join('\n\n') } } : {};
            } catch { return {}; }
          }],
        }],
      };

      const options = {
        cwd,
        model,
        env,
        resume: chat.sessionId || undefined,
        includePartialMessages: true,
        permissionMode: 'default',
        canUseTool,
        hooks,
        mcpServers: { zcraft: mcp },
        settingSources: ['project'],
        // 1.20.0：隐藏 ZCraft 用不到的内置工具（定时唤醒、通知、新手引导、技能等），减少每次请求的工具说明和干扰
        disallowedTools: modes.builtinHidden(mode).concat(UNUSED_BUILTINS),
        // 1.31.0：查资料子任务——大范围查找交给它，只把结论和出处带回主对话（主对话更短、更省）
        agents: researchAgents(mcp && mcp.zcNames),
        settings: { includeCoAuthoredBy: false, attribution: { commit: '', pr: '' }, spinnerTipsEnabled: false },
        systemPrompt: { type: 'preset', preset: 'claude_code', append: identityPrompt(project) },
        abortController: controller,
        maxTurns: turnBudget.maxTurns,
        thinking: turnBudget.thinking,
        effort: turnBudget.effort,
        stderr: (d) => { if (process.env.ZCRAFT_DEBUG) console.error('[engine]', d); },
      };
      if (exe && fs.existsSync(exe)) options.pathToClaudeCodeExecutable = exe;

      this.emit(chatId, 'stage', { stage: 'analyze', text: '正在思考…' });
      const toolIndex = toolIndexAll;
      let resultMsg = null;
      const resultMsgs = [];

      queryStarted = true;
      // 输入通道：第一条是本轮的消息；运行中的"立即指导"以 priority 'next' 推入，在下一个步骤边界被读取
      const ch = this.openChannel(chatId, { projectPath: project ? project.path : null, startRev: project ? (projectMod.ctxSvc.load(project.path).context_revision || {}).rev : null });
      ch.push({ type: 'user', message: { role: 'user', content: imageParts.length ? [{ type: 'text', text: prompt }, ...imageParts] : prompt }, parent_tool_use_id: null });
      let reqUsageNow = reqUsage;
      // 1.19.0（P1-7）：无输出看门狗。工具执行中、等待授权 / 用户回答时不计时；
      // 超过提示阈值提示用户（可停止），超过中止阈值自动中止本次请求，随后按断流处理（有限次自动重试）
      runRec.lastAct = Date.now();
      const st0 = store.getSettings();
      const warnMs = Math.max(5, Number(st0.stallWarnSec) || 90) * 1000;
      const abortMs = Math.max(10, Number(st0.stallAbortSec) || 300) * 1000;
      let stallWarned = false;
      runRec.watchdog = setInterval(() => {
        // 1.23.0：等用户回答 / 授权的时间不算进任务耗时上限
        if ([...this.pending.values()].some((p) => p.chatId === chatId)) limC._t = Date.now(); else limTick();
        { const over = LIM.exceeded(limC, limCfg); if (over && !runRec.stopReason) { runRec.stopReason = 'limit'; runRec.limitHit = over; this.tasks.event(task.id, 'limit_stop', over); this.emit(chatId, 'notice', { text: LIM.message(over), level: 'warn' }); controller.abort(); return; } }
        const busy = [...toolIndexAll.values()].some((b) => b.status === 'running') || [...this.pending.values()].some((p) => p.chatId === chatId);
        if (busy) { runRec.lastAct = Date.now(); stallWarned = false; return; }
        const idle = Date.now() - runRec.lastAct;
        if (idle >= abortMs && !runRec.stopReason) {
          runRec.stopReason = 'stall';
          this.tasks.event(task.id, 'stall_abort', { idle_ms: idle });
          this.emit(chatId, 'stage', { stage: 'run', text: `AI 已 ${Math.round(idle / 1000)} 秒没有响应，已中止这次请求` });
          controller.abort();
        } else if (idle >= warnMs && !stallWarned) {
          stallWarned = true;
          this.tasks.event(task.id, 'stall_warn', { idle_ms: idle });
          this.emit(chatId, 'stall', { idleSec: Math.round(idle / 1000) });
          this.emit(chatId, 'stage', { stage: 'run', text: `AI 已 ${Math.round(idle / 1000)} 秒没有响应，仍在等待…（可以点停止）` });
        }
      }, Math.min(5000, Math.max(500, Math.floor(warnMs / 4))));
      // 1.24.0：任务进行中用户问进度时的旁路回复（独立会话、没有工具、不打断主任务；用量照常记账）
      runRec.sideAsk = async (prompt, system) => {
        const R = require('./review');
        const t0 = Date.now();
        const r = await R.ask(S.query, { prompt, system, model, env, signal: controller.signal, effort: 'low' });
        if (r.usage && this.meter) { try { this.meter.record({ kind: 'summary', model, usage: r.usage, requests: [], startedAt: t0, endedAt: Date.now(), chat: { id: chatId, project: '' } }); } catch { /* 记账失败不影响 */ } }
        return r;
      };
      runRec.goal = userText;
      for await (const m of S.query({ prompt: ch.iterable, options })) {
        runRec.lastAct = Date.now();
        if (stallWarned) { stallWarned = false; this.emit(chatId, 'stage', { stage: 'run', text: '已恢复响应' }); }
        if (m.type === 'assistant') reqUsageNow.add(m);
        if (m.type === 'assistant' && m.message && m.message.usage && m.message.id && !limSeen.has(m.message.id)) {
          limSeen.add(m.message.id);
          limC.tokens += LIM.tokensOf(m.message.usage);
          limC.tools += (m.message.content || []).filter((b) => b.type === 'tool_use').length;
          limTick();
          const over = LIM.exceeded(limC, limCfg);
          if (over && !runRec.stopReason) {
            runRec.stopReason = 'limit'; runRec.limitHit = over;
            this.tasks.event(task.id, 'limit_stop', over);
            try { require('./planlog').add(planRoot, { kind: 'limit', by: 'program', text: LIM.message(over).split('。')[0], task_id: task.id }); } catch { /* 忽略 */ }
            this.emit(chatId, 'notice', { text: LIM.message(over), level: 'warn' });
            controller.abort();
          }
        }
        if (m.type === 'assistant' && !m.parent_tool_use_id && m.message && m.message.usage) lastMainUsage = m.message.usage;
        this.trackSteerRead(chatId, ch, m);
        if (m.type === 'system' && m.subtype === 'init' && m.session_id) {
          if (chat.sessionId !== m.session_id) {
            const c = store.getChat(chatId);
            c.sessionId = m.session_id;
            c.sessionCwd = cwd;
            store.saveChat(c);
            chat.sessionId = m.session_id;
          }
        } else if (m.type === 'system' && m.subtype === 'compact_boundary' && !m.parent_tool_use_id) {
          // 1.31.0：一轮中途的自动压缩，在回复里留一行说明
          const md = m.compact_metadata || {};
          const blk = { type: 'compact', at: Date.now(), pre: md.pre_tokens || 0, post: md.post_tokens || 0 };
          assistantMsg.blocks.push(blk);
          this.emit(chatId, 'blocks', { blocks: [blk] });
        } else if (m.type === 'stream_event' && !m.parent_tool_use_id) {
          const ev = m.event || {};
          if (ev.type === 'content_block_delta' && ev.delta) {
            if (ev.delta.type === 'text_delta') { this.emit(chatId, 'delta', { kind: 'text', text: ev.delta.text }); if (!m.parent_tool_use_id) loopGuard.noteText(ev.delta.text); }
            else if (ev.delta.type === 'thinking_delta') this.emit(chatId, 'delta', { kind: 'thinking', text: ev.delta.thinking });
          } else if (ev.type === 'message_start') {
            this.emit(chatId, 'live_reset');
          }
        } else if (m.type === 'assistant' && m.message && !m.parent_tool_use_id) {
          const blocks = [];
          for (const b of m.message.content || []) {
            if (b.type === 'text' && b.text.trim()) blocks.push({ type: 'text', text: b.text });
            else if (b.type === 'thinking' && (b.thinking || '').trim()) blocks.push({ type: 'thinking', text: b.thinking });
            else if (b.type === 'tool_use') {
              const blk = { type: 'tool', id: b.id, name: b.name, input: summarizeInput(b.name, b.input, cwd), status: 'running' };
              toolIndex.set(b.id, blk);
              blocks.push(blk);
              this.tasks.stepStart(task.id, { toolUseId: b.id, name: b.name, input: b.input });
              this.emitTask(chatId, task.id);
              const stage = STAGE_OF(b.name);
              this.emit(chatId, 'stage', { stage, text: stageText(stage, b.name) });
            }
          }
          assistantMsg.blocks.push(...blocks);
          this.emit(chatId, 'blocks', { blocks });
        } else if (m.type === 'user' && m.message && Array.isArray(m.message.content) && !m.parent_tool_use_id) {
          for (const b of m.message.content) {
            if (b.type !== 'tool_result') continue;
            const blk = toolIndex.get(b.tool_use_id);
            const out = toolResultText(b.content);
            if (blk) {
              blk.status = b.is_error ? 'error' : 'ok';
              blk.result = out.length > 4000 ? out.slice(0, 4000) + '\n…（已截断）' : out;
              if (/keil_build|gcc_build|c51_build|arduino_build/.test(blk.name)) {
                try { this.lastBuild = { at: Date.now(), ...pick(JSON.parse(out), ['ok', 'result', 'summary', 'size']) }; } catch { /* ignore */ }
              }
            }
            if (autonomy.record({ tool: blk ? blk.name : '', isError: !!b.is_error, text: out }) || autonomy.failures.length) saveAutonomy();
            this.tasks.stepResult(task.id, { toolUseId: b.tool_use_id, ok: !b.is_error, result: out, cancelled: controller.signal.aborted });
            this.emitTask(chatId, task.id);
            this.emit(chatId, 'tool_result', { id: b.tool_use_id, status: b.is_error ? 'error' : 'ok', result: blk ? blk.result : out.slice(0, 4000) });
          }
        } else if (m.type === 'result') {
          // 每个结果消息单独记账（指导或残留输入可能让引擎多跑一个回合，不能只记最后一个）
          if (resultMsg) this.meterTurn({ chatId, chat, project, model, resultMsg, collector: reqUsageNow, startedAt: turnStartedAt, userText: '', assistantText: '' });
          resultMsg = m;
          if (resultMsgs.length) reqUsageNow = require('./meter').Meter.collector();
          resultMsgs.push(m);
          // 收到第一个结果就关闭通道：之后的指导改为排队；已推入但还没被读取的消息仍会被引擎处理
          ch.close();
        }
      }
      reqUsage.list = reqUsageNow.list;

      if (resultMsg && resultMsg.is_error && resultMsg.subtype !== 'success') {
        turnErrRaw = resultMsg.errors ? resultMsg.errors.join('; ') : resultMsg.subtype;
        finalStatus = 'error';
        assistantMsg.error = friendlyError(resultMsg.errors ? resultMsg.errors.join('; ') : resultMsg.subtype);
      }
      const usage = (resultMsg && resultMsg.usage) || {};
      if (resultMsg && resultMsg.usage) turnUsage = { input: (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0), output: usage.output_tokens || 0, cacheRead: usage.cache_read_input_tokens || 0 };
      assistantMsg.usage = {
        input: (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0),
        output: usage.output_tokens || 0,
        cacheRead: usage.cache_read_input_tokens || 0,
        ms: resultMsg ? resultMsg.duration_ms : 0,
      };
      const assistantText = assistantMsg.blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');
      this.meterTurn({ chatId, chat, project, model, resultMsg, collector: reqUsage, startedAt: turnStartedAt, userText: userText + (images.length ? `\n[附带 ${images.length} 张图片]` : ''), assistantText });
      meteredTurn = true;
    } catch (e) {
      // 中断或出错：已经发生的请求也要记账（只有部分用量时标为 partial，什么都没有时标为 unknown）
      if (!meteredTurn && queryStarted) { try { this.meterTurn({ chatId, chat, project, model: turnModel, resultMsg: null, collector: reqUsage, startedAt: turnStartedAt, userText, assistantText: '', status: reqUsage.list().length ? 'partial' : 'unknown' }); meteredTurn = true; } catch { /* 记账失败不影响对话 */ } }
      turnErrRaw = (e && e.message) || String(e);
      if (controller.signal.aborted && runRec.stopReason === 'stall') {
        finalStatus = 'error';
        turnErrRaw = 'stall';
        assistantMsg.error = 'AI 长时间没有响应，已自动中止这次请求。';
      } else if (controller.signal.aborted && runRec.stopReason === 'limit') {
        finalStatus = 'stopped';
        assistantMsg.limit = runRec.limitHit;
        assistantMsg.error = LIM.message(runRec.limitHit);
      } else if (controller.signal.aborted) {
        finalStatus = 'stopped';
      } else {
        finalStatus = 'error';
        assistantMsg.error = e instanceof api.ApiError ? e.message : friendlyError(e && e.message);
        if (e instanceof api.ApiError && (e.code === 'banned' || e.code === 'unauthorized')) {
          this.send('auth:expired', { message: e.message });
        }
      }
    } finally {
      if (runRec.watchdog) clearInterval(runRec.watchdog);
      const chNow = this.channels.get(chatId);
      if (chNow) { chNow.close(); this.channels.delete(chatId); }
      this.stopWatch(chatId);
      this.locks.releaseOwner(chatId);
      busyElsewhere = project ? this.projectBusyElsewhere(project.id, chatId) : false;
      this.running.delete(chatId);
      if (runRec.uaTimer) clearTimeout(runRec.uaTimer);
    }

    assistantMsg.status = finalStatus;
    // 没拿到结果的工具：停止 → 已取消，其他情况 → 结果未知（不显示为还在转圈）
    for (const blk of toolIndexAll.values()) if (blk.status === 'running') blk.status = finalStatus === 'stopped' ? 'cancelled' : 'unknown';
    let changes = null;
    if (project && cpBefore) {
      // 结束后再拍一次快照，对比得到本轮全部改动（包括命令行修改、新建、删除）
      try {
        const cpAfter = await this.cps.createAsync(project.id, project.path, { kind: 'after', chatId, turnId, pairOf: cpBefore.id });
        changes = this.cps.diff(cpBefore, cpAfter);
        const n = changes.created.length + changes.modified.length + changes.deleted.length;
        if (n) {
          assistantMsg.checkpoint = { projectId: project.id, before: cpBefore.id, after: cpAfter.id, partial: cpBefore.partial || cpAfter.partial, concurrent: busyElsewhere };
          projectMod.ctxSvc.recordTurnChanges(project.path, { turn_id: turnId, chat_id: chatId, task_id: task.id, changes }).catch(() => {});
          assistantMsg.files = [
            ...changes.modified.map((r) => ({ path: path.join(project.path, r), rel: r, change: 'modified' })),
            ...changes.created.map((r) => ({ path: path.join(project.path, r), rel: r, change: 'created', created: true })),
            ...changes.deleted.map((r) => ({ path: path.join(project.path, r), rel: r, change: 'deleted' })),
          ];
        } else {
          this.cps.remove(project.id, cpBefore.id);
          assistantMsg.files = [];
        }
      } catch (e) {
        console.error('checkpoint after failed', e);
        assistantMsg.files = this.changedFiles(chatId, turnId);
      }
      // 1.24.1：二进制文件不再进检查点，本轮新做出来的报告、固件、图片等成果文件改由工作目录快照补上（回复末尾照样有文件卡片）
      if (wsBefore) {
        try {
          const W = require('./wssnap');
          const BIN = require('./walkskip').BINARY_EXT;
          const d = W.diff(wsBefore, await W.snapshotAsync(project.path));
          assistantMsg.files = assistantMsg.files || [];
          const seen = new Set(assistantMsg.files.map((f) => path.resolve(f.path)));
          for (const r of d.created.concat(d.modified)) {
            if (!BIN.has(path.extname(r).toLowerCase())) continue;   // 源码和配置已经由检查点给出
            const abs = path.join(project.path, r);
            if (seen.has(path.resolve(abs))) continue;
            const created = d.created.includes(r);
            assistantMsg.files.push({ path: abs, rel: r, change: created ? 'created' : 'modified', created, via: 'binary' });
          }
        } catch (e) { console.error('ws snapshot (project)', e.message); }
      }
    } else {
      assistantMsg.files = this.changedFiles(chatId, turnId);
      if (wsBefore && !project) {
        try {
          const W = require('./wssnap');
          const d = W.diff(wsBefore, await W.snapshotAsync(cwd));
          const seen = new Set(assistantMsg.files.map((f) => path.resolve(f.path)));
          for (const r of d.created.concat(d.modified)) {
            const abs = path.join(cwd, r);
            if (!seen.has(path.resolve(abs))) assistantMsg.files.push({ path: abs, created: d.created.includes(r), via: 'command' });
          }
          changes = { created: d.created, modified: d.modified, deleted: d.deleted, root: cwd };
        } catch (e) { console.error('ws snapshot', e.message); }
      }
    }
    // 1.20.0：本轮做出的成果文件（文档、压缩包、固件、图片等）在回复末尾显示成文件卡片
    try {
      const W = require('./wssnap');
      const root = project ? project.path : cwd;
      const rels = (assistantMsg.files || []).filter((f) => f.change !== 'deleted' && f.path).map((f) => path.relative(root, f.path).split(path.sep).join('/')).filter((r) => !r.startsWith('..'));
      const outside = (assistantMsg.files || []).filter((f) => f.path && path.relative(root, f.path).startsWith('..'));
      assistantMsg.artifacts = W.deliverables(root, rels).concat(outside.length ? W.deliverables(root, outside.map((f) => path.resolve(f.path))) : []);
    } catch (e) { console.error('artifacts', e.message); }
    const taskStatus = runRec.stopReason === 'limit' ? 'partial' : ({ done: 'done', stopped: 'cancelled', error: 'failed' }[finalStatus] || finalStatus);
    try { limTick(); const { _t, ...lc } = limC; this.tasks.update(task.id, (t) => { t.limits = lc; if (runRec.limitHit) t.limit_hit = runRec.limitHit; }); } catch { /* 忽略 */ }
    this.tasks.finish(task.id, { status: taskStatus, error: assistantMsg.error, changes, checkpoint: assistantMsg.checkpoint || null });
    this.emitTask(chatId, task.id);
    this.trackTurn(task.id, { project, mode, finalStatus, usage: turnUsage, started: userMsg.createdAt });
    if (finalStatus === 'error') { try { this.maybeAutoRetry(chatId, task.id, opts, turnErrRaw); } catch (e) { console.error('auto retry', e.message); } }
    if (finalStatus === 'done') { try { this.autopilotAfterTurn(chatId, task, opts); } catch (e) { console.error('autopilot', e.message); } }
    if (runRec.convertAfter && finalStatus !== 'error') {
      const want = runRec.convertAfter;
      setTimeout(() => {
        this.convertToProject(chatId, want).then((r) => {
          this.emit(chatId, 'notice', { text: `已新建项目「${r.project.name}」并把这个对话移进去` });
          this.emit(chatId, 'project_converted', { projectId: r.project.id });
        }).catch((e) => this.emit(chatId, 'notice', { text: '转为项目失败：' + e.message, level: 'warn' }));
      }, 200);
    }
    // 1.10.0：判断问题是否已解决 → 提示保存个人案例；加入体验计划的自动脱敏贡献
    if (this.caseHub && finalStatus === 'done') {
      try {
        const r = this.caseHub.afterTask({ chatId, project, taskId: task.id });
        if (r.suggest) assistantMsg.caseSuggest = r.suggest;
      } catch (e) { console.error('case afterTask', e.message); }
    }
    const c = store.getChat(chatId);
    c.messages.push(privacy.redactDeep(assistantMsg));
    c.turnsSinceSummary = (c.turnsSinceSummary || 0) + (finalStatus === 'done' ? 1 : 0);
    // 1.12.0：上下文用量（主线程最后一次请求的输入 + 输出），超过提示阈值时界面建议整理，超过整理阈值时下一轮自动在新会话继续
    if (lastMainUsage) {
      const u = lastMainUsage;
      const lim = contextLimits(turnCfg);
      const tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
      c.ctx = { tokens, soft: lim.soft, hard: lim.hard, level: tokens >= lim.hard ? 'hard' : tokens >= lim.soft ? 'soft' : 'ok', at: Date.now() };
    }
    let planDone = null;
    if (opts.plan && c.plan && c.plan.id === opts.plan.id && c.plan.steps[opts.plan.index]) {
      const st = c.plan.steps[opts.plan.index];
      st.status = { done: 'done', stopped: 'stopped', error: 'failed' }[finalStatus] || finalStatus;
      st.turnId = turnId;
      st.endedAt = Date.now();
      const txt = assistantMsg.blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n').trim();
      st.result = txt.length > 1500 ? '…' + txt.slice(-1500) : txt;
      st.files = (assistantMsg.files || []).map((f) => f.rel || path.basename(f.path)).slice(0, 30);
      // 1.23.0：任务图——按证据判定这一步是否真的完成；没通过的步骤，依赖它的后续步骤标为"受阻"并撤出排队
      const TG = require('./taskgraph');
      const tk = this.tasks.get(task.id) || {};
      if (st.status === 'done') {
        const ev = TG.evidenceOf(tk);
        const miss = TG.missing(st, ev);
        st.evidence = ev;
        if (miss.length) { st.status = 'unverified'; st.missing = miss; }
      }
      if (st.status !== 'done') {
        const blocked = TG.blockDependents(c.plan, opts.plan.index);
        for (const it of this.inputs.pending(chatId)) if (it.opts && it.opts.plan && it.opts.plan.id === c.plan.id && blocked.includes(it.opts.plan.index)) this.inputs.set(chatId, it.id, { status: 'withdrawn', ended_at: Date.now() });
        if (blocked.length) this.emit(chatId, 'notice', { text: `第 ${opts.plan.index + 1} 步${st.status === 'unverified' ? '缺少证据（' + st.missing.map((m) => TG.EVIDENCE[m]).join('、') + '）' : '没有完成'}，依赖它的第 ${blocked.map((i) => i + 1).join('、')} 步暂不执行`, level: 'warn' });
        try { if (planRoot) require('./planlog').add(planRoot, { kind: 'note', by: 'program', text: `分步计划第 ${opts.plan.index + 1} 步「${st.title}」${st.status === 'unverified' ? '缺少证据：' + st.missing.map((m) => TG.EVIDENCE[m]).join('、') : '未完成'}${blocked.length ? '；受阻：第 ' + blocked.map((i) => i + 1).join('、') + ' 步' : ''}`, task_id: task.id }); } catch { /* 忽略 */ }
      }
      if (c.plan.steps.every((x) => x.status === 'done')) { c.plan.status = 'done'; c.plan.endedAt = Date.now(); planDone = c.plan; }
      else if (c.plan.steps.some((x) => x.status === 'pending')) c.plan.status = st.status === 'done' ? 'running' : (finalStatus === 'done' ? 'running' : 'paused');
      else c.plan.status = 'paused';
    }
    store.saveChat(c);
    if (c.ctx) this.emit(chatId, 'context_usage', { ctx: c.ctx });
    if (c.plan && opts.plan) this.emit(chatId, 'plan', { plan: c.plan });
    if (planDone) this.emit(chatId, 'notice', { text: `分步任务全部完成（共 ${planDone.steps.length} 步）`, level: 'info' });
    this.emit(chatId, 'done', { turnId, status: finalStatus, message: assistantMsg });
    // 输入队列：结束本轮领取的输入和注入的指导；正常完成时继续下一条排队消息，停止或出错时暂停队列
    const steerIds = (this.lastSteers && this.lastSteers.get(chatId)) || [];
    this.inputs.finishTurn(chatId, { inputId: opts.inputId, turnStatus: finalStatus, steerIds });
    if (finalStatus !== 'done' && this.inputs.pending(chatId).length) this.inputs.pause(chatId, finalStatus === 'stopped' ? '你停止了上一个任务，排队消息等待继续' : '上一个任务出错，排队消息等待你确认后继续');
    this.emitInputs(chatId);
    // 1.16.0：不属于项目的对话开始做硬件开发时，提示一次"转为项目"
    if (!project && !uaId) {
      try {
        const PN = require('./projectnudge');
        const turn = { status: finalStatus, tools: (assistantMsg.blocks || []).filter((b) => b.type === 'tool').map((b) => ({ name: b.name, file: b.input && b.input.file })) };
        const cn = store.getChat(chatId);
        const hit = PN.shouldNudge(cn, turn, store.getSettings());
        if (hit) {
          cn.projectNudge = { status: 'shown', at: Date.now(), turnId, reason: hit.reason, mcu: hit.mcu };
          store.saveChat(cn);
          this.emit(chatId, 'project_nudge', { nudge: cn.projectNudge });
        }
      } catch (e) { console.error('project nudge', e.message); }
    }
    if (uaId) { try { this.uaAfterTurn(chatId, uaId, { finalStatus, report: runRec.uaReport, timedOut: !!runRec.uaTimedOut, userStopped: runRec.stopReason === 'user' && !runRec.uaTimedOut }); } catch (e) { console.error('unattended', e); } }
    setImmediate(() => this.drain(chatId));

    if (project && c.turnsSinceSummary >= 3) this.summarize(chatId).catch(() => {});
    return assistantMsg;
  }

  /** 统计上报：一轮对话 + 每次工具调用 + 编译 / 烧录 / 串口测试结果（只上报指标，不含内容） */
  trackTurn(taskId, { project, mode, finalStatus, usage, started }) {
    if (!this.telemetry) { this.recordSummary(taskId, project); return; }
    try {
      const t = this.tasks.get(taskId);
      const chip = project ? (project.mcu || '').slice(0, 48) : '';
      const ref = (s) => (s ? crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 16) : undefined);
      const common = { project_ref: ref(project && project.id), session_ref: ref(t && t.chat_id), task_ref: ref(taskId), chip: chip || undefined, mode };
      this.telemetry.track('chat_turn', {
        ...common, status: finalStatus, source: 'engine', duration_ms: Date.now() - started,
        input_tokens: usage ? usage.input : undefined, output_tokens: usage ? usage.output : undefined, cache_read_tokens: usage ? usage.cacheRead : undefined,
        metrics: t ? { steps: t.steps.length, verification: t.verification, files_changed: t.changes ? t.changes.created.length + t.changes.modified.length + t.changes.deleted.length : 0, resumed: !!t.resume_of } : undefined,
      });
      // 1.24.1：任务结果（后台"任务完成"卡片用；以前客户端没有上报，后台这张卡片一直是空的）。只有状态和数字，不含内容
      if (t) this.telemetry.track('task', { ...common, status: finalStatus === 'done' ? 'done' : String(finalStatus || 'unknown').slice(0, 24), source: t.resume_of ? 'resume' : 'new', duration_ms: Date.now() - started, metrics: { steps: t.steps.length, failed_steps: t.steps.filter((x) => x.status === 'error' || x.status === 'denied').length, limit: t.limit_hit ? t.limit_hit.key : undefined } });
      for (const s of (t ? t.steps : [])) {
        if (s.tool === 'TodoWrite') continue;
        const tool = s.tool.replace(/^mcp__zcraft__/, '');
        const dur = s.ended_at ? s.ended_at - s.started_at : undefined;
        this.telemetry.track('tool_call', { ...common, tool, status: s.status, duration_ms: dur, source: 'engine' });
        if (/^(keil_build|gcc_build|c51_build|arduino_build)$/.test(tool) && (s.status === 'ok' || s.status === 'error')) {
          const ok = /"ok":\s*true/.test(s.result || '');
          if (/"ok":\s*(true|false)/.test(s.result || '')) this.telemetry.track('build', { ...common, status: ok ? 'ok' : 'fail', duration_ms: dur, source: 'agent', backend: tool === 'gcc_build' ? 'gcc' : tool === 'c51_build' ? 'sdcc' : tool === 'arduino_build' ? 'arduino' : 'keil' });
        }
        if (/^(keil_flash|gcc_flash|c51_flash|arduino_upload)$/.test(tool) && /"ok":\s*(true|false)/.test(s.result || '')) this.telemetry.track('flash', { ...common, status: /"ok":\s*true/.test(s.result) ? 'ok' : 'fail', duration_ms: dur, source: 'agent' });
        if (tool === 'serial_test' && /"pass":\s*(true|false)/.test(s.result || '')) this.telemetry.track('serial_test', { ...common, status: /"pass":\s*true/.test(s.result) ? 'pass' : 'fail', duration_ms: dur, source: 'agent' });
      }
      this.telemetry.flush().catch(() => {});
    } catch (e) {
      console.error('telemetry failed', e);
    }
    this.recordSummary(taskId, project);
  }

  /** 1.27.0：任务结果摘要：写本机统计；满足上传条件时放进发件箱 */
  recordSummary(taskId, project) {
    if (!this.taskStats) return null;
    try {
      const t = this.tasks.get(taskId);
      if (!t) return null;
      const TS = require('./tasksummary');
      const mcu = project ? (store.getProject(project.id) || project).mcu || '' : '';
      let eco = '';
      try { eco = mcu ? require('./ecosystems').forMcu(mcu).id : ''; } catch { /* ignore */ }
      const sum = TS.build(t, { version: require('electron').app.getVersion(), mcu, eco });
      const projectRef = project ? crypto.createHash('sha256').update(String(project.id)).digest('hex').slice(0, 16) : '';
      this.taskStats.add(sum, { projectRef });
      t.summary_sid = sum.sid;
      this.tasks.update(taskId, (x) => { x.summary_sid = sum.sid; });
      return sum;
    } catch (e) { console.error('task summary', e.message); return null; }
  }

  /** 回复的 👍 / 👎 补进对应任务的摘要 */
  rateSummary(taskId, rating) {
    if (!this.taskStats || !taskId) return;
    const t = this.tasks.get(taskId);
    if (!t || !t.summary_sid) return;
    const s = this.taskStats.update(t.summary_sid, { rating: rating === 1 ? 'up' : rating === -1 ? 'down' : 'none' });
  }

  /** 新的修 bug 任务开始：同一项目 24 小时内上一个"完成"的任务记为"其实没解决" */
  markReopened(project) {
    if (!this.taskStats || !project) return null;
    const ref = crypto.createHash('sha256').update(String(project.id)).digest('hex').slice(0, 16);
    const prev = this.taskStats.recentDone(ref);
    if (!prev) return null;
    const s = this.taskStats.update(prev.sid, { reopened: 1 });
    return s;
  }

  /** 生成项目进度摘要（辅助信息，写入 context.progress.summary_md，不会改动需求、决策等正式记录） */
  /**
   * 1.12.0 分步任务：保存计划并把各步骤放进排队（排在已有排队消息之后）。当前一轮结束后按顺序执行，
   * 每一步在新的会话里进行；某一步出错或被停止时队列暂停，等用户确认后再继续。
   */
  startPlan(chatId, { goal, steps, note = '' }) {
    const c = store.getChat(chatId);
    if (!c) throw new Error('对话不存在');
    const clean = require('./taskgraph').normalize(steps);
    const plan = { id: 'plan-' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'), goal: String(goal || '').slice(0, 500), note: String(note || '').slice(0, 500), steps: clean, status: 'queued', createdAt: Date.now() };
    if (c.plan && c.plan.status !== 'done') {
      // 旧计划还没完成：撤回它剩下的排队步骤，避免两个计划交错执行
      for (const it of this.inputs.pending(chatId)) if (it.opts && it.opts.plan && it.opts.plan.id === c.plan.id) this.inputs.set(chatId, it.id, { status: 'withdrawn', ended_at: Date.now() });
      c.plan.status = 'replaced';
    }
    c.plan = plan;
    store.saveChat(c);
    clean.forEach((st, i) => {
      this.inputs.add(chatId, { id: `${plan.id}-${i + 1}`, text: `【分步 ${i + 1}/${clean.length}】${st.title}`, kind: 'queue', opts: { plan: { id: plan.id, index: i } } });
    });
    this.emitInputs(chatId);
    this.emit(chatId, 'plan', { plan });
    return plan;
  }

  /**
   * 1.12.0 把对话移动到某个项目（projectId = null 表示移出项目）。
   * 正在执行或还有排队消息时不能移动；本对话的授权全部清除（范围属于原项目）；
   * 下一条消息在新的会话里继续，带上之前的对话节选，并告诉 AI 对话来自哪个项目、以新项目的信息为准。
   */
  moveChat(chatId, projectId) {
    const c = store.getChat(chatId);
    if (!c) throw new Error('对话不存在');
    const target = projectId ? store.getProject(projectId) : null;
    if (projectId && !target) throw new Error('目标项目不存在');
    if (target && !fs.existsSync(target.path)) throw new Error(`目标项目的文件夹不存在：${target.path}`);
    if ((c.projectId || null) === (projectId || null)) return { ok: true, same: true, chat: c };
    if (this.running.has(chatId)) throw new Error('这个对话正在执行任务，请等任务结束或停止后再移动');
    const pend = this.inputs.pending(chatId).length;
    if (pend) throw new Error(`这个对话还有 ${pend} 条排队消息，请等它们执行完或清空排队后再移动`);
    const from = c.projectId ? store.getProject(c.projectId) : null;
    const fromName = from ? from.name : '（不属于任何项目）';
    const toName = target ? target.name : '（不属于任何项目）';
    c.projectId = target ? target.id : null;
    c.grants = []; c.alwaysAllow = []; c.grantsMigrated = true;   // 授权范围属于原项目
    if (c.sessionId) { c.freshNext = true; c.movedNote = { from: fromName, to: toName, at: Date.now() }; }
    c.ctx = null;
    if (c.plan && c.plan.status !== 'done') c.plan.status = 'replaced';
    c.moves = [...(c.moves || []), { from: from ? from.id : null, fromName, to: c.projectId, toName, at: Date.now() }].slice(-20);
    store.saveChat(c);
    this.send('engine:perms', { chatId, grants: this.perms.view(chatId) });
    return { ok: true, chat: c, from: fromName, to: toName };
  }

  /* ---------------- 1.16.0 对话一键转为项目 ---------------- */
  /** 让 AI 给项目起名（失败时用对话标题兜底），15 秒超时 */
  async nameProject(chat, mcu) {
    const PN = require('./projectnudge');
    const a = store.getAuth();
    const cfg = a && a.config;
    if (cfg && cfg.engine && cfg.engine.api_key) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      const t0 = Date.now();
      try {
        const res = await fetch(String(cfg.engine.base_url).replace(/\/$/, '') + '/v1/messages', {
          method: 'POST', signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json', 'x-api-key': cfg.engine.api_key, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: cfg.model, max_tokens: 200, messages: [{ role: 'user', content: PN.namingPrompt(chat, mcu) }] }),
        });
        if (res.ok) {
          const j = await res.json();
          if (j.usage && this.meter) { this.meter.record({ kind: 'summary', model: j.model || cfg.model, usage: j.usage, requests: j.id ? [{ id: j.id, usage: j.usage }] : [], startedAt: t0, endedAt: Date.now(), chat: { id: chat.id, project: '' } }); this.meter.flush().catch(() => {}); }
          const r = PN.parseNaming((j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'));
          if (r) return { ...r, by: 'ai' };
        }
      } catch { /* 用兜底 */ } finally { clearTimeout(timer); }
    }
    const first = (chat.messages || []).find((m) => m.role === 'user');
    return { name: PN.fallbackName(chat, mcu), goal: first ? String(first.text || '').replace(/\s+/g, ' ').slice(0, 80) : '', mcu: '', by: 'fallback' };
  }

  /**
   * 一键转为项目：AI 起名 → 项目文件夹（对话已确认的工作目录；没有时在默认位置新建）→ 建项目 → 把对话移进去。
   * 芯片型号优先用对话里用户说出的完整型号。
   */
  async convertToProject(chatId, want = {}) {
    const PN = require('./projectnudge');
    const projectMod2 = require('./project');
    const c = store.getChat(chatId);
    if (!c) throw new Error('对话不存在');
    if (c.projectId && store.getProject(c.projectId)) throw new Error('这个对话已经属于一个项目');
    if (this.running.has(chatId)) throw new Error('这个对话正在执行任务，请等这一轮结束后再转为项目');
    const userTexts = (c.messages || []).filter((m) => m.role === 'user').map((m) => m.text || '');
    const mcuSeen = PN.findMcu(userTexts);
    const named = want.name ? { name: want.name.replace(/[\\/:*?"<>|]/g, '').trim() || 'project', goal: '', mcu: want.mcu || '', by: 'ai_tool' } : await this.nameProject(c, mcuSeen);
    const mcu = mcuSeen || (want.mcu && PN.findMcu([want.mcu])) || (named.mcu && PN.findMcu([named.mcu])) || '';
    // 项目文件夹：对话里已经确认的工作目录（代码就在那里），且不和已有项目重复；否则 <工作区>/<项目名>
    let dir = '';
    const wd = c.workDir && fs.existsSync(c.workDir) ? path.resolve(c.workDir) : '';
    const taken = (p) => store.listProjects().some((x) => x.path && path.resolve(x.path) === p);
    if (wd && !taken(wd)) dir = wd;
    if (!dir) {
      const base = store.getSettings().workspaceDir;
      let n = 1;
      dir = path.join(base, named.name);
      while (fs.existsSync(dir) && (fs.readdirSync(dir).length || taken(dir))) dir = path.join(base, `${named.name}-${++n}`);
    }
    const project = await projectMod2.saveProject({ name: named.name, path: dir, mcu, goal: named.goal });
    this.moveChat(chatId, project.id);
    const c2 = store.getChat(chatId);
    c2.projectNudge = { ...(c2.projectNudge || {}), status: 'converted', projectId: project.id, convertedAt: Date.now(), namedBy: named.by };
    store.saveChat(c2);
    return { ok: true, project: store.getProject(project.id), chat: c2, reusedWorkDir: dir === wd, namedBy: named.by };
  }

  dismissProjectNudge(chatId, forever) {
    const c = store.getChat(chatId);
    if (!c) throw new Error('对话不存在');
    c.projectNudge = { ...(c.projectNudge || {}), status: 'dismissed', dismissedAt: Date.now() };
    store.saveChat(c);
    if (forever) store.setSettings({ projectNudgeOff: true });
    return { ok: true };
  }

  /* ---------------- 1.20.0 无人值守开关（任何对话、任何时候） ---------------- */
  setAutopilot(chatId, on) {
    const c = store.getChat(chatId);
    if (!c) throw new Error('对话不存在');
    c.autopilot = !!on;
    store.saveChat(c);
    if (on) {
      // 正在等你确认的授权：直接按无人值守处理（提问卡片不自动回答）
      for (const [id, p] of this.pending) if (p.chatId === chatId && p.type !== 'ask') this.answerPermission(id, 'allow');
    }
    this.emit(chatId, 'autopilot', { on: !!on });
    return { ok: true, on: !!on };
  }

  /** 无人值守：本轮交付后验收没通过 → 自动再续一轮（每条用户消息最多 2 轮） */
  autopilotAfterTurn(chatId, task, opts = {}) {
    const c = store.getChat(chatId);
    if (!c || !c.autopilot) return null;
    const t = this.tasks.get(task.id) || task;
    const q = t.quality || {};
    const r = t.review || {};
    const failed = (q.errors_final > 0) || (r.verdict === 'fail');
    if (!failed) return null;
    const n = (opts.autopilotRound || 0) + 1;
    if (n > 2) { this.emit(chatId, 'notice', { text: '无人值守：自动续做 2 轮后仍有未通过的验收项，已停下等你查看', level: 'warn' }); return null; }
    const todo = [...(q.errors_final > 0 ? ['交付前自检还有未解决的问题'] : []), ...((r.failures || []).slice(0, 5).map((f) => f.item || f))].join('；');
    this.submit(chatId, { id: 'in_ap_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), text: `（无人值守）继续：上一轮验收没有通过——${todo}。修复后重新验收。`, opts: { autopilotRound: n } });
    return { round: n };
  }

  /* ---------------- 1.14.0 无人值守 ---------------- */
  uaRunning(chatId) {
    const r = this.running.get(chatId);
    return !!(r && r.uaId);
  }

  uaUpdate(chatId, fn) {
    const c = store.getChat(chatId);
    if (!c || !c.unattended) throw new Error('没有无人值守任务');
    fn(c.unattended);
    store.saveChat(c);
    this.emit(chatId, 'unattended', { ua: require('./unattended').view(c.unattended) });
    return c.unattended;
  }

  /** 桌面通知（main.js 设置 desktopNotify） */
  desktop(title, body, chatId) {
    try { if (this.desktopNotify) this.desktopNotify({ title, body, chatId }); } catch (e) { console.error('notify', e.message); }
  }

  startUnattended(chatId, cfg) {
    const U = require('./unattended');
    const c = store.getChat(chatId);
    if (!c) throw new Error('对话不存在');
    const project = c.projectId ? store.getProject(c.projectId) : null;
    if (!project || !fs.existsSync(project.path)) throw new Error('无人值守需要在项目里进行（要编译、烧录这个项目的工程）。请先把对话移到项目里');
    if (this.running.has(chatId)) throw new Error('这个对话正在执行任务，请等它结束或停止后再开启无人值守');
    const pend = this.inputs.pending(chatId).length;
    if (pend) throw new Error(`这个对话还有 ${pend} 条排队消息，请先等它们执行完或清空排队`);
    if (c.unattended && U.active(c.unattended)) throw new Error('这个对话已经在无人值守了');
    const st = U.create(cfg);
    c.unattended = st;
    // 咨询 / 教学模式不能烧录：无人值守切到开发模式（用户自己选的开发 / 诊断 / 自动保持不变）
    if (['consult', 'teach'].includes(c.mode)) { st.modeBefore = c.mode; c.mode = 'develop'; }
    if (c.plan && c.plan.status !== 'done') c.plan.status = 'replaced';
    store.saveChat(c);
    this.emit(chatId, 'unattended', { ua: U.view(st) });
    this.submit(chatId, { id: st.id + '-1', text: `【无人值守】${st.goal}\n验收条件：${st.criteria}\n（烧录上限 ${st.flashLimit} 次，时长上限 ${st.minutes} 分钟）`, opts: { unattended: st.id } });
    return U.view(st);
  }

  stopUnattended(chatId) {
    const U = require('./unattended');
    const c = store.getChat(chatId);
    if (!c || !c.unattended || !U.active(c.unattended)) return { ok: true, already: true };
    const r = this.running.get(chatId);
    if (r && r.uaId === c.unattended.id) { this.stop(chatId); return { ok: true, stopping: true }; }   // 本轮结束时 uaAfterTurn 生成报告
    // 当前没有在运行（例如在两轮之间）：撤回排队的下一轮，直接结束
    for (const it of this.inputs.pending(chatId)) if (it.opts && it.opts.unattended === c.unattended.id) this.inputs.set(chatId, it.id, { status: 'withdrawn', ended_at: Date.now() });
    this.emitInputs(chatId);
    U.stop(c.unattended);
    store.saveChat(c);
    this.uaFinish(chatId);
    return { ok: true };
  }

  uaAfterTurn(chatId, uaId, info) {
    const U = require('./unattended');
    const c = store.getChat(chatId);
    if (!c || !c.unattended || c.unattended.id !== uaId) return;
    const d = U.afterTurn(c.unattended, info);
    store.saveChat(c);
    if (d.action === 'continue') {
      const n = c.unattended.rounds + 1;
      // 排在队首：无人值守期间用户发的消息排在后面（用户回来时可以先停止无人值守）
      this.inputs.add(chatId, { id: `${uaId}-${n}`, text: `【无人值守 第 ${n} 轮】继续：${c.unattended.goal.replace(/\s+/g, ' ').slice(0, 60)}`, kind: 'queue', opts: { unattended: uaId }, front: true });
      if (this.inputs.load(chatId).paused) this.inputs.resume(chatId);
      this.emitInputs(chatId);
      this.emit(chatId, 'unattended', { ua: U.view(c.unattended) });
      return;
    }
    this.uaFinish(chatId);
  }

  /** 无人值守结束：写结束报告、通知用户 */
  uaFinish(chatId) {
    const U = require('./unattended');
    const c = store.getChat(chatId);
    const st = c && c.unattended;
    if (!st || st.reported) return;
    st.reported = true;
    const text = U.finalReport(st);
    const msg = { role: 'assistant', turnId: 'ua-' + Date.now().toString(36), blocks: [{ type: 'text', text }], createdAt: Date.now(), status: 'done', unattendedReport: { status: st.status } };
    c.messages.push(msg);
    store.saveChat(c);
    this.emit(chatId, 'unattended', { ua: U.view(st) });
    this.emit(chatId, 'unattended_report', { message: msg, ua: U.view(st) });
    const n = U.notifyText(st);
    this.desktop(n.title, n.body, chatId);
  }

  /** 1.12.0：用户点"整理上下文"——下一条消息在新的会话里继续（带上对话节选，项目上下文照常注入） */
  compactContext(chatId) {
    const c = store.getChat(chatId);
    if (!c) throw new Error('对话不存在');
    if (!c.sessionId) return { ok: true, already: true };
    c.freshNext = true;
    store.saveChat(c);
    return { ok: true };
  }

  async summarize(chatId) {
    const chat = store.getChat(chatId);
    if (!chat || !chat.projectId || !chat.turnsSinceSummary) return;
    const project = store.getProject(chat.projectId);
    if (!project || !fs.existsSync(project.path)) return;
    const pctx = await projectMod.openContext(project);
    const a = store.getAuth();
    const cfg = a && a.config;
    if (!cfg || !cfg.engine || !cfg.engine.api_key) return;
    const recent = chat.messages.slice(-16).map((m) => {
      if (m.role === 'user') return '用户：' + (m.text || '').slice(0, 800);
      const t = (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').slice(0, 1500);
      const files = (m.files || []).map((f) => path.basename(f.path)).join('、');
      return '助手：' + t + (files ? `\n（修改了文件：${files}）` : '');
    }).join('\n\n');
    const old = pctx.progress.summary_md || '';
    const prompt = `你在维护一个嵌入式项目的进度摘要。根据"已有摘要"和"最新对话"，输出更新后的完整摘要（Markdown，不超过 20 行）：已完成的功能、当前遇到的问题、下一步计划。只写对话中有依据的内容，不要编造测试结果，不要把猜测写成结论，不要改写开发要求。只输出摘要本身。\n\n## 项目\n${pctx.project.name}，主控 ${pctx.hardware_profile.mcu || '未知'}\n\n## 已有摘要\n${old}\n\n## 最新对话\n${recent}`;
    const base = String(cfg.engine.base_url).replace(/\/$/, '');
    const sumStart = Date.now();
    const res = await fetch(base + '/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': cfg.engine.api_key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: cfg.model, max_tokens: 1200, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!res.ok) return;
    const j = await res.json();
    const txt = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    if (txt) {
      await projectMod.ctxSvc.setProgressSummary(project.path, txt, 'ai_summary');
      const c = store.getChat(chatId);
      c.turnsSinceSummary = 0;
      store.saveChat(c);
    }
    if (j.usage) {
      if (this.meter) { this.meter.record({ kind: 'summary', model: j.model || cfg.model, usage: j.usage, requests: j.id ? [{ id: j.id, usage: j.usage }] : [], startedAt: sumStart, endedAt: Date.now(), chat: { id: chatId, project: project.name } }); this.meter.flush().catch(() => {}); }
    }
  }
}

/**
 * 1.12.0 上下文阈值（token）：soft 提示"偏长、建议整理"，hard 时下一轮自动在新会话继续。
 * 模型的上下文窗口很大（1M），这里的阈值是按回答质量和费用设的，不是窗口上限；后台配置 context_soft / context_hard 可以调整。
 */
/** 1.31.0：查资料子任务（只读：读文件、搜索、查手册 / 例程 / 芯片资料，不能改文件、不能执行命令、不能碰硬件） */
const RESEARCH_TOOLS = ['Read', 'Grep', 'Glob', ...['doc_search', 'doc_read', 'example_search', 'example_read', 'chip_info', 'module_info', 'schematic_query', 'case_search', 'project_context', 'keil_error_help'].map((t) => 'mcp__zcraft__' + t)];
function researchAgents(names) {
  const have = names ? new Set(names.map((n) => 'mcp__zcraft__' + n)) : null;
  const tools = RESEARCH_TOOLS.filter((t) => !t.startsWith('mcp__') || !have || have.has(t));
  return {
    'zc-research': {
      description: '只读的查资料子任务：需要大范围查找时使用——翻多份手册 / 数据手册找寄存器和时序、在整个工程里找某个函数或宏的定义和所有用法、对比多个官方例程。它只返回结论和出处，查找过程不进主对话。单次查一个寄存器、读一个已知文件不要用它，直接自己查。',
      prompt: [
        '你是 ZCraft 的查资料子任务，只读，不能修改文件、不能执行命令、不能操作硬件。' + replyLanguage(),
        '按主任务给的问题查找，最后只返回一份精确的结论，主任务会直接用它写代码：',
        '- 每个关键事实都写出确切的值和出处：寄存器名 / 地址偏移 / 复位值 / 位字段（带手册文档号和页码），引脚和复用功能，函数或宏的定义位置（文件:行号）和用法。',
        '- 原文里的关键数值、代码片段照抄，不要改写或四舍五入。',
        '- 查不到、或资料之间互相矛盾的，明确写出来，不要猜测补全。',
        '- 不写查找过程，不写客套话，不给与问题无关的建议。',
      ].join('\n'),
      tools,
      model: 'inherit',
    },
  };
}

/** 1.31.0：当前模型能不能直接看图（deepseek-flash = V4.1 原生多模态；后台可用 native_images:false 关掉） */
function nativeImages(cfg) {
  if (cfg && cfg.native_images === false) return false;
  if (cfg && cfg.native_images === true) return true;
  const m = require('./modelcfg').resolveModel(cfg || {}).model;
  return /^deepseek-flash$|v4\.1/i.test(m);
}

/** data URL → Anthropic 图片块（只接受常见格式） */
function imageBlocks(images) {
  const out = [];
  for (const im of images || []) {
    const m = /^data:(image\/(png|jpe?g|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(String((im && im.dataUrl) || ''));
    if (!m) continue;
    out.push({ type: 'image', source: { type: 'base64', media_type: m[1].toLowerCase().replace('jpg', 'jpeg'), data: m[3].replace(/\s+/g, '') } });
  }
  return out;
}

function contextLimits(cfg) {
  const n = (v, d) => { const x = Number(v); return Number.isFinite(x) && x >= 20000 ? x : d; };
  const soft = n(cfg && cfg.context_soft, 100000);
  const hard = Math.max(soft + 10000, n(cfg && cfg.context_hard, 150000));
  const compactWindow = Math.max(hard + 30000, n(cfg && cfg.compact_window, 200000));
  return { soft, hard, compactWindow };
}

/** 开新会话时带上的对话节选（最近几条，长内容截断） */
function handoffHistory(messages, count, maxChars) {
  return (messages || []).filter((m) => m.role === 'user' || m.role === 'assistant').slice(-count - 1, -1).map((m) => {
    const t = m.role === 'user' ? m.text : (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    return `${m.role === 'user' ? '用户' : 'ZCraft'}：${String(t || '').slice(0, 800)}`;
  }).join('\n').slice(-maxChars);
}

function planStepOf(chat, ref) {
  const p = chat && chat.plan;
  if (!p || !ref || p.id !== ref.id || !p.steps[ref.index]) return null;
  return { plan: p, index: ref.index, step: p.steps[ref.index] };
}

/** 分步任务的当前步骤说明（附在本轮消息前面） */
function planPrompt({ plan, index, step }) {
  const N = plan.steps.length;
  const prev = plan.steps.slice(0, index).map((s, i) => {
    const st = { done: '已完成', failed: '出错', stopped: '被停止', pending: '未执行' }[s.status] || s.status;
    return `- 第 ${i + 1} 步「${s.title}」：${st}${s.files && s.files.length ? `；改动文件：${s.files.slice(0, 10).join('、')}` : ''}${s.result ? `\n  结果摘要：${s.result.replace(/\s+/g, ' ').slice(-600)}` : ''}`;
  }).join('\n');
  const next = plan.steps.slice(index + 1).map((s, i) => `- 第 ${index + i + 2} 步「${s.title}」`).join('\n');
  return [
    '<zcraft-plan>',
    '（由 ZCraft 程序生成：用户已确认按步骤完成下面的需求，这是其中一步）',
    `总目标：${plan.goal}`,
    plan.note ? `用户补充：${plan.note}` : '',
    `共 ${N} 步，现在做第 ${index + 1} 步。`,
    prev ? `\n前面的步骤：\n${prev}` : '',
    `\n本步：${step.title}\n具体内容：${step.detail}${step.acceptance ? `\n完成标准：${step.acceptance}` : ''}`,
    (step.verify || []).length ? `\n本步必须拿到的证据（程序按证据判定是否完成，缺了就算"未验证"，依赖它的步骤不会执行）：${step.verify.map((k) => require('./taskgraph').EVIDENCE[k]).join('、')}` : '',
    (() => { const u = require('./taskgraph').unmetDeps(plan, index); return u.length ? `\n注意：本步依赖的第 ${u.join('、')} 步没有通过。先检查它们的状态和遗留问题；如果本步不能在那个基础上可靠完成，说明原因后停止，不要假设它们已经完成。` : ''; })(),
    next ? `\n后面的步骤（本步不要做）：\n${next}` : '',
    '\n要求：先用 project_context 和读取相关文件了解当前工程状态（前面步骤的改动已经在工程里），只完成本步；完成后用几句话总结：做了什么、改了哪些文件、怎么验证的（没有验证要写明"未验证"）、遗留问题。本步无法完成时说明原因并停止，不要跳到后面的步骤。',
    '</zcraft-plan>',
    '',
  ].filter((x) => x !== '').join('\n') + '\n';
}

/** 交付前自检的质量指标（1.18.0）：首候选和首次交付分开记，不能混为一谈 */
function gateQuality(gate) {
  if (!gate.first) return { verification_level: 'none' };
  const firstIds = new Set((gate.history[0] || { issues: [] }).issues);
  const later = gate.history.slice(1).flatMap((h) => h.issues).filter((x) => !firstIds.has(x));
  return {
    verification_level: gate.last.verification_level,
    first_candidate_pass: gate.first.errors === 0,
    first_delivery_pass: gate.last.errors === 0,
    repair_rounds: gate.rounds,
    repair_success: gate.rounds ? gate.last.errors === 0 : null,
    regression_count: new Set(later).size,
    errors_first: gate.first.errors, errors_final: gate.last.errors, warnings_final: gate.last.warnings,
    issues_final: gate.last.issues.slice(0, 10),
  };
}

const readStackUsage = (root) => require('./topics').readStackUsage(root);   // 1.29.0

/** 因芯片生态或不在项目里而不提供的工具（和工具列表的过滤共用一份规则） */
function hiddenToolsFor(project) {
  return new Set(project ? require('./ecosystems').hiddenTools(project.mcu) : ['register_snapshot']);
}

/**
 * 1.25.0：工作说明（系统提示）是固定的，列出了所有工具；但每轮实际提供的工具会按模式、芯片、是否在项目里过滤。
 * 系统提示不跟着改（保持不变才能命中缓存），而是在本轮状态块里写明：说明里提到的哪些工具这一轮没有、为什么。
 */
function unavailableToolsNote(identityText, mode, project) {
  const sets = ['consult', 'teach', 'develop', 'diagnose'].map((m) => modes.toolsFor(m)).filter(Boolean);
  const known = new Set([...sets.flatMap((x) => [...x]), ...modes.HW_SIDE_EFFECT]);
  const mentioned = [...new Set(String(identityText).match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) || [])].filter((n) => known.has(n));
  const visible = modes.toolsFor(mode);
  const hidden = hiddenToolsFor(project);
  const byMode = [], byChip = [], byProject = [];
  for (const n of mentioned) {
    if (visible && !visible.has(n)) byMode.push(n);
    else if (hidden.has(n)) (project ? byChip : byProject).push(n);
  }
  if (!byMode.length && !byChip.length && !byProject.length) return '';
  const modeName = (modes.MODES[modes.normalize(mode)] || {}).name || mode;
  const lines = ['# 本轮没有提供的工具', '工作说明里提到了下面这些工具，但这一轮没有提供（不是工具丢了）。以你实际能调用的工具列表为准，不要尝试调用它们；用户需要相关功能时，告诉用户怎样才能用：'];
  if (byMode.length) lines.push(`- 当前是「${modeName}」模式，这个模式不提供：${byMode.join('、')}。需要时请用户切换到合适的模式（例如开发或诊断）。`);
  if (byChip.length) lines.push(`- 当前项目的芯片（${project.mcu || '未设置'}）不支持：${byChip.join('、')}。`);
  if (byProject.length) lines.push(`- 当前对话不属于项目（没有芯片和硬件信息），不提供：${byProject.join('、')}。需要时可以先把对话转成项目并设置芯片。`);
  return lines.join('\n');
}

/** 本轮状态块：由程序生成，模型以最新一块为准 */
function turnContextBlock(mode, projectPrompt) {
  return [
    '<zcraft-state>',
    '（以下由 ZCraft 程序在本轮自动生成，不是用户写的；以最新一条 zcraft-state 为准，之前对话里的旧状态一律作废）',
    '# 工作模式',
    modes.MODES[mode].prompt,
    projectPrompt ? '\n' + projectPrompt : '',
    '</zcraft-state>',
    '',
    '用户的消息：',
    '',
  ].join('\n');
}

function pick(o, keys) {
  const r = {};
  for (const k of keys) if (o && o[k] !== undefined) r[k] = o[k];
  return r;
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c.type === 'text' ? c.text : c.type === 'image' ? '[图片]' : '')).join('\n');
  return '';
}

function rel(p, cwd) {
  if (!p) return '';
  try {
    const r = path.relative(cwd, p);
    return r && !r.startsWith('..') ? r : p;
  } catch {
    return p;
  }
}

/** 给界面显示的工具参数摘要 */
function summarizeInput(name, input, cwd) {
  input = input || {};
  switch (name) {
    case 'Read': return { file: rel(input.file_path, cwd) };
    case 'Write': return { file: rel(input.file_path, cwd), content: String(input.content || '').slice(0, 20000) };
    case 'Edit': return { file: rel(input.file_path, cwd), old: String(input.old_string || '').slice(0, 8000), new: String(input.new_string || '').slice(0, 8000) };
    case 'MultiEdit': return { file: rel(input.file_path, cwd), edits: (input.edits || []).slice(0, 10).map((e) => ({ old: String(e.old_string || '').slice(0, 3000), new: String(e.new_string || '').slice(0, 3000) })) };
    case 'Bash': case 'PowerShell': return { command: input.command, description: input.description || '' };
    case 'Glob': case 'Grep': return { pattern: input.pattern, path: rel(input.path, cwd) };
    case 'WebSearch': return { query: input.query };
    case 'WebFetch': return { url: input.url };
    case 'TodoWrite': return { todos: (input.todos || []).map((t) => ({ content: t.content, status: t.status })) };
    case 'mcp__zcraft__gcc_flash': return { command: '下载 ' + (input.file || 'build/zcraft-gcc/firmware.elf'), description: '用内置烧录工具把刚编译的程序下载到芯片（会擦写芯片 Flash，下载后校验并复位运行新程序）' };
    case 'mcp__zcraft__c51_flash': return { command: 'stcgal 下载 ' + (input.file || 'build/zcraft-c51/firmware.hex') + (input.port ? '（' + input.port + '）' : ''), description: '通过串口把程序下载到 STC 单片机（会擦写芯片 Flash；需要给单片机断电再上电）' };
    case 'mcp__zcraft__arduino_upload': return { command: '上传到开发板' + (input.port ? '（' + input.port + '）' : ''), description: '通过 USB 串口把刚编译的程序上传到 Arduino / ESP32（会擦写芯片 Flash，上传后开发板复位运行新程序）' };
    case 'mcp__zcraft__chip_pack_install': {
      const P = require('./chippacks').PACKS[input.pack] || {};
      return { command: `下载安装：${P.name || input.pack}`, description: `${P.contents || ''}${P.size ? `。下载约 ${Math.max(1, Math.round(P.size / 1048576))} MB` : ''}${P.unpacked ? `，安装后约占 ${Math.max(1, Math.round(P.unpacked / 1048576))} MB` : ''}。从 ZCraft 服务器下载，校验 SHA256 后安装在 ZCraft 自己的目录，可以在「设置 → 芯片适配包」里卸载。${input.reason ? '用途：' + input.reason : ''}` };
    }
    case 'mcp__zcraft__debug_start': return { command: `在线调试：${input.mode === 'attach' ? '附加到正在运行的程序并暂停' : '复位芯片并暂停在程序开头'}`, description: `用调试器（GDB）连接芯片：${input.mode === 'attach' ? '不复位，暂停在程序当前执行的位置，查看是否卡死 / 崩溃' : '芯片会复位，程序停在开头'}，之后 AI 可以设断点、单步、查看变量和调用栈。调试期间芯片会暂停运行，结束调试后程序继续运行。调试器同一时间只能做一件事：调试时不能下载程序。` };
    case 'mcp__zcraft__rtt_log': return { command: input.action === 'start' ? '通过调试器读取 RTT 日志' : input.action === 'stop' ? '停止读取 RTT' : '查看 RTT 状态', description: input.action === 'start' ? '连接调试器，读取单片机通过 RTT 打印的内容（不暂停芯片、不复位），数据显示在串口助手里（会关闭当前打开的串口）。程序里需要有 RTT 代码（zc_rtt）。' : '' };
    case 'mcp__zcraft__code_generate': return input.bootloader
      ? { command: '代码生成器：写入 zc_boot/', description: `生成串口 YMODEM Bootloader（${(input.bootloader.uart && input.bootloader.uart.inst) || '串口'}），写到工程的 zc_boot 文件夹：Bootloader 工程文件和 App 要改的链接地址、向量表说明（只覆盖生成器自己的文件）。` }
      : { command: '代码生成器：写入 zc_gen/', description: `按资源计划生成 ${((input.peripherals || []).map((x) => x.inst || x.timer || x.pin || x.type)).join('、') || '通用模块'} 的代码${input.lib === 'spl' ? '（ST 标准库）' : ''}，写到工程的 zc_gen 文件夹（只覆盖生成器自己的文件）。` };
    case 'mcp__zcraft__example_start': return { command: `以官方例程为起点：${input.id}`, description: `把 ST 官方例程的源文件（Src / Inc）复制到项目文件夹，并写一份 EXAMPLE_SOURCE.txt 说明来源和许可（BSD-3-Clause）。只用于还没有 C 源文件的空工程，不会覆盖已有文件。${input.reason ? '原因：' + input.reason : ''}` };
    case 'mcp__zcraft__doc_export': {
      const fmt = { docx: 'Word', pdf: 'PDF', both: 'Word + PDF' }[input.format || 'docx'] || 'Word';
      const where = input.file_path || ('docs/' + String(input.title || '文档'));
      const extra = [input.cover && '封面', input.toc && '目录', input.header_text && '页眉', input.orientation === 'landscape' && '横向'].filter(Boolean).join('、');
      return { command: `生成 ${fmt} 文档：${input.title || ''}`, description: `保存到项目文件夹 ${where.replace(/\.(docx|pdf)$/i, '')}（${fmt}${extra ? '，' + extra : ''}，约 ${String(input.content || '').length} 字）。不会覆盖已有文件${input.overwrite ? '（本次要求覆盖同名文件）' : '，同名时自动加序号'}。`, preview: String(input.content || '').slice(0, 3000) };
    }
    case 'mcp__zcraft__keil_flash': return { command: 'Keil 下载' + (input.project_file ? '：' + rel(input.project_file, cwd) : ''), description: '使用 Keil 工程里配置的调试器下载（会擦写芯片 Flash，下载后芯片复位运行新程序）' };
    default: {
      const s = JSON.stringify(input);
      return s.length > 3000 ? { args: s.slice(0, 3000) + '…' } : input;
    }
  }
}

function stageText(stage, name) {
  return {
    analyze: '正在分析…', code: '正在编写代码…', build: '正在用 Keil 编译…', flash: '正在下载程序到芯片…',
    test: '正在进行硬件测试…', run: '正在执行命令…',
  }[stage] || name;
}

const { UNUSED_BUILTINS, budgetFor, friendlyError } = require('./budget');

module.exports = { startsWithCd, insideTrustedProject, Engine, _internal: { nativeImages, imageBlocks, researchAgents, turnContextBlock, readStackUsage, unavailableToolsNote, identityPrompt, contextLimits, handoffHistory, planPrompt, planStepOf, budgetFor, friendlyError, UNUSED_BUILTINS, summarizeInput } };
