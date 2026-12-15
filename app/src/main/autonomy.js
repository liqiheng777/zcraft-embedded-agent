'use strict';
/**
 * 1.19.0：目标优先，自主换方案。
 *
 * 用户的要求：软件遇到问题时，应该由 AI 自己换一种方法把目的达成，而不是把"建议"丢给用户让用户自己去做。
 * 例如写文件失败 → 换写法 / 先建目录 / 换工具；命令不存在 → 换已安装的等价命令；某条路走不通 → 换一条路。
 *
 * 做法：
 * 1. 系统提示里写明"遇到障碍时"的处理顺序；
 * 2. 本轮记录工具失败（区分"真失败"和"被拦截 / 被用户拒绝"）；
 * 3. AI 准备结束本轮时（Stop 钩子），如果本轮有真失败、回复里却把可以自己做的事交给用户手动处理，
 *    要求它先自己再试其他方法（每轮最多一次，避免死循环）。
 *
 * 不会推动 AI 绕过：用户拒绝的操作、安全拦截、隐私保护、自动修复熔断、烧录次数上限。
 * 需要用户动手（接线、上电、按键、测量、观察）或需要用户做决定 / 授权的事情，本来就应该交给用户，不拦截。
 */

// 把事情交给用户手动去做的说法
const HANDOFF = [
  /(你|您)(可以|需要|得|要|应该)?(先)?(自己|手动|自行)/,
  /(请|建议)(你|您)?(先)?(手动|自行|自己)/,
  /手动(执行|运行|创建|新建|复制|移动|修改|编辑|安装|下载|打开|添加|删除|粘贴|保存|配置|设置)/,
  /(请|建议)(你|您)?在(你的|您的)?(电脑|终端|命令行|PowerShell|cmd|CMD|资源管理器)(里|中|上)?(运行|执行|输入)/,
  /(复制|粘贴)(下面|以下|这段)(的)?(代码|内容|命令)(到|进)/,
  /(你|您)可以(尝试|试试|试着)(运行|执行|安装|修改|创建)/,
];

// 本来就该用户做的事（物理操作 / 观察 / 决定 / 授权 / 账号）
const LEGIT = /接线|连线|杜邦线|上电|断电|重新上电|按住|按下|BOOT|复位键|RESET 键|插上|插入|拔掉|拔下|跳线|跳帽|供电|电源|焊|万用表|示波器|测量|观察|看一下(板子|屏幕|LED|指示灯)|指示灯|确认(一下)?(是否|哪个|你要)|选择(哪|一个)|你希望|你想要|授权|同意|允许|密码|账号|登录|购买|付费|License|许可证|管理员权限|以管理员身份/;

// 工具结果是"被拦截 / 被拒绝"而不是"执行失败"：这些不该推动 AI 换路绕过
const BLOCKED = /用户拒绝|拒绝了这个操作|不对 AI 开放|已停止自动修复|危险操作|已被拦截|不允许|没有确认工作目录|请使用工作目录内|本轮命令需要先进入工作目录|评测隔离|烧录次数|当前模式不允许|重复的操作|loop\.stop|"stop":\s*true/;

function isHandoff(text) {
  const s = String(text || '');
  const hits = [];
  for (const re of HANDOFF) { const m = s.match(re); if (m) hits.push(m[0]); }
  return hits;
}

/** 本轮一次工具结果 → 失败分类 */
function classifyResult({ tool, isError, text }) {
  if (!isError) {
    // 部分工具出错时也返回正常结果，只在内容里写 error
    const s = String(text || '').slice(0, 600);
    if (/^\s*\{\s*"error"\s*:/.test(s) || /^\s*\{\s*"ok"\s*:\s*false/.test(s)) return BLOCKED.test(s) ? 'blocked' : 'failure';
    return null;
  }
  return BLOCKED.test(String(text || '')) ? 'blocked' : 'failure';
}

class Tracker {
  constructor() { this.failures = []; this.blocked = 0; this.nudged = 0; this.recovered = 0; }
  record({ tool, isError, text }) {
    const k = classifyResult({ tool, isError, text });
    if (k === 'blocked') this.blocked++;
    else if (k === 'failure') this.failures.push({ tool: String(tool || '').replace(/^mcp__zcraft__/, ''), msg: String(text || '').replace(/\s+/g, ' ').slice(0, 160), at: Date.now() });
    else if (this.failures.length && !isError) this.recovered++;
    return k;
  }
  /**
   * Stop 钩子里判断：是否应该要求 AI 先自己换方法再试。
   * @param text      AI 准备交付的最后一段回复
   * @param stopped   自动修复是否已被程序叫停（叫停后应如实向用户说明，不再推动）
   */
  shouldNudge(text, { stopped = false, max = 1 } = {}) {
    if (this.nudged >= max || stopped || !this.failures.length) return null;
    const hits = isHandoff(text);
    if (!hits.length) return null;
    // 交给用户的事情全是物理操作 / 决定类 → 合理，不拦截
    const s = String(text || '');
    const sentences = s.split(/[。！？\n]/).filter((x) => HANDOFF.some((re) => re.test(x)));
    if (sentences.length && sentences.every((x) => LEGIT.test(x))) return null;
    return { hits, failures: this.failures.slice(-5) };
  }
  stats() { return { tool_failures: this.failures.length, blocked: this.blocked, nudged: this.nudged, recovered_after_failure: this.recovered }; }
}

function nudgePrompt(info) {
  const fl = info.failures.map((f) => `- ${f.tool}：${f.msg}`).join('\n');
  return [
    'ZCraft 目标优先检查：本轮有操作失败，而你准备把事情交给用户手动处理（' + info.hits.slice(0, 3).join('、') + '）。',
    '本轮失败的操作：',
    fl,
    '在交给用户之前，先自己换一种方法实现同一个目的，例如：先创建缺失的目录再写；换一种写入方式或工具（Write / Edit / 命令行）；换一种命令写法或已安装的等价工具；路径或权限不对时换到工作目录内的位置；读报错找根因后再做。最多再尝试两种不同的方法，每次都要真的执行，不要只描述。',
    '以下情况才交给用户，并说清楚你试过什么、为什么不行：需要用户动手（接线、上电、按键、测量、观察）；需要用户做决定、授权或登录；已经试过的方法都失败。',
    '不要绕过用户拒绝的操作、安全拦截、隐私保护或烧录次数限制；不要为了"做成"而删除功能、改芯片型号或降低要求。',
  ].join('\n');
}

const PROMPT = [
  '# 遇到障碍时（目标优先）',
  '- 用户要的是结果。某个操作失败（写不进文件、命令不存在、路径不对、工具报错）时，先自己分析原因并换一种方法达成同一目的，不要把"你可以手动……"的建议丢给用户。',
  '- 常见换法：先建缺失的目录；换写入方式（Write / Edit / 命令行）；换命令写法或已安装的等价工具；换到工作目录内的位置；查报错原文找根因再改。每次换法都要真的执行并看结果。',
  '- 只有这些情况才交给用户：需要用户动手（接线、上电、按 BOOT / 复位键、测量、观察现象）；需要用户做决定、授权或登录；你已经试过的方法都失败。交给用户时说清楚试过什么、卡在哪里、用户需要做的最少一步。',
  '- 换方法不等于绕过限制：用户拒绝的操作、安全拦截、隐私保护、程序叫停的自动修复、烧录次数上限，都不能换个工具或换种写法绕过去。',
].join('\n');

module.exports = { Tracker, isHandoff, classifyResult, nudgePrompt, PROMPT, _re: { HANDOFF, LEGIT, BLOCKED } };
