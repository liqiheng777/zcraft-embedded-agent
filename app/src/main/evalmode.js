'use strict';
/**
 * 能力评测专用开关（1.17.0 之后加入，只给自动化测评系统用）。
 *
 * 正常使用时不会生效：只有同时设置环境变量 ZCRAFT_EVAL_MODE=1 时才读取下面的开关；
 * 安装包启动、用户双击打开都不会带这些环境变量，所有函数都返回"不改变"。
 *
 *   ZCRAFT_EVAL_MODE=1                 打开评测模式（本身不改变任何行为，只是允许下面的开关生效）
 *   ZCRAFT_EVAL_ABLATE=kb,autofix,embtools   消融实验，可多选：
 *       kb        关闭专业知识库：不召回历史案例，隐藏芯片 / 模块资料、例程库、手册库、寄存器、案例库等知识类工具
 *       autofix   关闭自动修复：编译失败 1 次、运行验证失败 1 次就停止，不再自动改代码重试
 *       embtools  关闭嵌入式专业工具：隐藏编译、下载、串口、调试、逻辑分析、计算器、代码检查等嵌入式工具
 *                 （保留通用的读写文件 / 命令行，以及向用户提问、汇报进度这类交互工具）
 *   ZCRAFT_EVAL_BLOCK=embedeval,terminal-bench,...   评测隔离：联网和命令行中出现这些关键词时直接拒绝，
 *       防止智能体上网查评测题目的答案（只拦截评测题库相关地址，不影响查芯片手册等正常资料）
 */

const ON = process.env.ZCRAFT_EVAL_MODE === '1';
const list = (v) => String(v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const ABLATE = new Set(ON ? list(process.env.ZCRAFT_EVAL_ABLATE) : []);
const BLOCK = ON ? list(process.env.ZCRAFT_EVAL_BLOCK) : [];

const KB_TOOLS = ['chip_info', 'module_info', 'keil_error_help', 'example_search', 'example_read', 'example_start', 'register_lookup',
  'manual_search', 'manual_read', 'case_search', 'ecosystem_info', 'pack_search'];
const INTERACTION_TOOLS = ['hardware_ask', 'wiring_ask', 'workdir_ask', 'task_split', 'progress_update', 'memory_propose', 'project_context',
  'unattended_report', 'user_action_request', 'diagnostic_record', 'hardware_status'];

/** 某项能力是否被消融关闭 */
function off(name) { return ABLATE.has(name); }

/** 需要额外隐藏的 ZCraft 工具名（不含 mcp__zcraft__ 前缀）；allNames 是全部工具名 */
function hiddenTools(allNames) {
  const h = [];
  if (off('kb')) h.push(...KB_TOOLS);
  if (off('embtools')) for (const n of allNames || []) if (!KB_TOOLS.includes(n) && !INTERACTION_TOOLS.includes(n)) h.push(n);
  return h;
}

/** 自动修复边界参数（关闭自动修复时：失败 1 次即停止） */
function autofixOptions() { return off('autofix') ? { maxFailed: 1, maxSame: 1, maxVerifySame: 1 } : undefined; }

/** 评测隔离：命中评测题库关键词的联网 / 命令行操作返回拒绝原因 */
function blocked(toolName, input) {
  if (!BLOCK.length || !/^(WebFetch|WebSearch|Bash|PowerShell)$/.test(toolName)) return '';
  const text = JSON.stringify(input || {}).toLowerCase();
  const hit = BLOCK.find((k) => text.includes(k));
  return hit ? `评测隔离：本次是能力测评，不允许访问评测题库相关内容（${hit}）。请依靠自己的知识和芯片 / SDK 资料完成任务。` : '';
}

/** 写进运行记录，便于核对本次评测用了哪些开关 */
function describe() { return { eval_mode: ON, ablate: [...ABLATE].sort(), block: BLOCK }; }

module.exports = { ON, off, hiddenTools, autofixOptions, blocked, describe, KB_TOOLS, INTERACTION_TOOLS };
