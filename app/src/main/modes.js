'use strict';
/**
 * 工作模式（总指令 4.3）：同一个 Agent、同一份项目上下文，只改变工作方式。
 * 模式不能绕过授权：开发 / 诊断 / 教学 / 自动模式下修改文件、执行命令、操作硬件仍然逐项请用户确认；
 * 咨询模式更严格——直接拒绝修改文件、执行命令和操作硬件。
 */
const MODES = {
  auto: {
    name: '自动', desc: '根据你的问题自动选择合适的做法',
    prompt: '当前为【自动模式】：根据用户的问题判断是解答、写代码、排查故障还是讲解原理，选择合适的做法。',
  },
  consult: {
    name: '咨询', desc: '只回答问题、给建议，不修改工程文件、不执行命令、不操作硬件',
    prompt: '当前为【咨询模式】：只解答问题、分析代码、给出建议和示例代码片段，不要修改工程文件、不要执行命令、不要烧录或向串口发送数据（这些操作会被 ZCraft 拦截）。可以读取文件、查询资料、做计算；用户要求时可以用 doc_export 把说明、报告等生成为 Word / PDF 文档（仍需用户确认）。如果用户需要你直接改代码，提醒他切换到"开发"模式。',
  },
  develop: {
    name: '开发', desc: '写代码、改工程、编译烧录，每一步修改仍需你确认',
    prompt: '当前为【开发模式】：按开发闭环完成功能：理解需求 → 确认硬件 → 写代码 → 编译 → 烧录 → 验证。修改文件、执行命令、操作硬件都会请用户确认。',
  },
  diagnose: {
    name: '诊断', desc: '先收集证据再下结论，排查故障',
    prompt: '当前为【诊断模式】：先收集证据，再下结论。顺序：明确故障现象和对应的验收条件 → 读取项目上下文里已有的诊断记录 → 读源码、编译日志、串口数据等真实证据 → 列出可能原因并逐个排除 → 需要用户接线、测量或观察时用 user_action_request → 用 diagnostic_record 记录（证据必须注明类型）。不要在没有证据时修改代码；修复后只能标记 fix_unverified，等真实测试通过再标记 resolved_verified。',
  },
  teach: {
    name: '教学', desc: '侧重讲原理、引导你自己动手',
    prompt: '当前为【教学模式】：侧重讲清原理和思路，引导用户自己思考和动手。先解释相关的硬件原理、寄存器和时序，再给出关键代码并逐行说明；适当提问让用户自己判断下一步。除非用户明确要求，不要一次性替他写完整工程。修改文件仍需用户确认。',
  },
};

const CONSULT_BLOCK = /^(Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|mcp__zcraft__keil_flash|mcp__zcraft__gcc_flash|mcp__zcraft__c51_flash|mcp__zcraft__arduino_upload|mcp__zcraft__chip_pack_install|mcp__zcraft__serial_send|mcp__zcraft__serial_test|mcp__zcraft__driver_install|mcp__zcraft__debug_start|mcp__zcraft__debug_control|mcp__zcraft__rtt_log|mcp__zcraft__example_start|mcp__zcraft__code_generate)$/;

function normalize(m) {
  return MODES[m] ? m : 'auto';
}

/** 返回 null 表示模式不限制（继续走正常授权流程），否则返回拒绝原因 */
function modeDenies(mode, toolName) {
  if (normalize(mode) === 'consult' && CONSULT_BLOCK.test(toolName)) {
    return '当前是"咨询"模式，ZCraft 不允许修改文件、执行命令或操作硬件。请把修改建议写在回复里，或提醒用户切换到"开发"模式。';
  }
  return null;
}

/**
 * 按模式组织工具（研发总指令 V2.1 第 6 节）：每轮对话按当前模式只把相关工具交给 AI，减少误选和提示长度。
 * 这是"可见范围"；权限仍由 canUseTool 逐项把关（两道防线，互不替代）。
 * 返回 null 表示全部可见。
 */
const READ_ONLY = ['bug_repro', 'topic_check', 'can_timing', 'power_estimate', 'panel_open', 'schedule_task', 'resource_check', 'static_check', 'host_test', 'req_analyze', 'req_confirm', 'hw_research', 'arch_plan', 'bom_budget', 'plan_record', 'asset_status', 'chip_info', 'module_info', 'keil_error_help', 'serial_ports', 'serial_log', 'wave_stats', 'driver_list',
  'calc_timer', 'calc_baud', 'calc_checksum', 'calc_adc', 'calc_clock', 'chip_select', 'gpio_plan', 'case_search', 'code_check', 'pack_search',
  'wiring_check', 'hardware_status', 'project_context', 'memory_propose', 'user_action_request', 'project_health', 'map_analyze',
  'wiring_ask', 'hardware_ask', 'workdir_ask', 'doc_search', 'doc_read', 'ioc_info', 'ecosystem_info', 'hw_consistency', 'snapshot_history', 'chip_pack_status', 'schematic_query', 'unattended_report', 'example_search', 'example_read', 'la_status', 'la_capture', 'la_decode', 'la_compare'];
const HW_SIDE_EFFECT = ['keil_flash', 'gcc_flash', 'c51_flash', 'arduino_upload', 'serial_send', 'serial_test', 'register_snapshot', 'run_saved_tests', 'driver_install', 'debug_start', 'debug_control', 'debug_inspect', 'debug_stop', 'rtt_log'];
const TOOLSETS = {
  auto: null,
  consult: new Set([...READ_ONLY, 'doc_export']),
  teach: new Set([...READ_ONLY, 'code_generate', 'test_freeze', 'test_unfreeze', 'asset_propose', 'keil_build', 'gcc_build', 'c51_build', 'arduino_build', 'chip_pack_install', 'progress_update', 'doc_export', 'task_split', 'example_start']),
  develop: new Set([...READ_ONLY, 'code_generate', 'test_freeze', 'test_unfreeze', 'asset_propose', 'keil_build', 'keil_flash', 'gcc_build', 'gcc_flash', 'c51_build', 'c51_flash', 'arduino_build', 'arduino_upload', 'chip_pack_install', 'serial_send', 'serial_test', 'register_snapshot', 'driver_install', 'progress_update', 'diagnostic_record', 'run_saved_tests', 'doc_export', 'task_split', 'debug_start', 'debug_control', 'debug_inspect', 'debug_stop', 'rtt_log', 'example_start']),
  diagnose: new Set([...READ_ONLY.filter((t) => !['chip_select', 'pack_search'].includes(t)), 'code_generate', 'test_freeze', 'test_unfreeze', 'asset_propose', 'keil_build', 'keil_flash', 'gcc_build', 'gcc_flash', 'c51_build', 'c51_flash', 'arduino_build', 'arduino_upload', 'chip_pack_install', 'serial_send', 'serial_test', 'register_snapshot', 'diagnostic_record', 'run_saved_tests', 'progress_update', 'doc_export', 'task_split', 'debug_start', 'debug_control', 'debug_inspect', 'debug_stop', 'rtt_log']),
};
/** 内置工具中按模式隐藏的（咨询模式看不到改文件 / 执行命令的工具） */
const BUILTIN_HIDDEN = { consult: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'] };

function toolsFor(mode) { return TOOLSETS[normalize(mode)]; }
function builtinHidden(mode) { return BUILTIN_HIDDEN[normalize(mode)] || []; }

module.exports = { MODES, normalize, modeDenies, toolsFor, builtinHidden, HW_SIDE_EFFECT, READ_ONLY };
