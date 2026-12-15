'use strict';
/**
 * 1.19.0（P1-5）：按任务复杂度分级，简单问题不走 6～7 轮流程。
 *
 * FAST     事实问答、概念解释、简单代码片段、局部小改动 → 直接答 / 直接改，不列计划、不提问
 * STANDARD 一般工程修改 → 识别平台 → 按规则实现 → 编译 / 自检 → 交付；需要问的一次问全
 * COMPLEX  跨模块、整工程、硬件闭环、需求条目多 → 先列验收条件和步骤，分步验证，必要时 task_split
 *
 * 只按用户这一轮的文字和工程情况判断，不按题号、测评环境等做任何特殊处理。
 */

const COMPLEX = /整个工程|完整(的)?(项目|工程|系统|固件)|从零(开始)?|移植|重构|架构|多个(模块|外设|任务|传感器)|多任务|任务划分|状态机.*(和|与|及)|闭环|烧录(并|后)?(验证|测试)|下载(并|后)?(验证|测试)|OTA|bootloader|BootLoader|低功耗.*(唤醒|模式)|协议栈|文件系统|USB.*(设备|主机|CDC|HID|MSC)|以太网|LwIP|lwip|蓝牙.*(配网|透传)|WiFi.*(配网|MQTT)|MQTT|上位机/;
const ACTION = /写|改|加|实现|生成|编译|烧录|下载|上传|修复|调试|配置|初始化|驱动|移植|创建|新建|帮我做|做一个|让.*(亮|转|响|显示|打印|发送|接收)/;
const QUESTION = /^(什么是|什么叫|为什么|怎么理解|解释|介绍|区别|对比|有什么|是什么|能不能|可不可以|是否|哪个好|推荐)|(是什么|什么意思|有什么区别|为什么|吗)[？?]?\s*$/;
const SMALL_EDIT = /(改成|换成|改为|改一下|加一行|加个注释|改个名|重命名|这一行|这行|这个变量|这个宏|波特率改|引脚改|延时改)/;

function bullets(text) {
  return (String(text).match(/(^|\n)\s*(\d+[.、)）]|[-*•])\s*\S/g) || []).length;
}

function classify({ text = '', hasProject = false, platforms = [] } = {}) {
  const s = String(text || '').trim();
  const len = s.length;
  const reasons = [];
  const nb = bullets(s);
  if (COMPLEX.test(s)) reasons.push('涉及跨模块 / 整工程 / 硬件闭环');
  if (nb >= 4) reasons.push(`需求条目 ${nb} 条`);
  if (len > 400) reasons.push('需求描述较长');
  if (reasons.length >= 1 && (COMPLEX.test(s) || nb >= 4 || len > 600)) return { tier: 'complex', reasons };

  const isAction = ACTION.test(s);
  if (QUESTION.test(s) && !/(帮我|给我|请).*(写|改|实现|生成|编译|烧录)/.test(s)) return { tier: 'fast', reasons: ['概念 / 事实问题'] };
  if (len <= 60 && SMALL_EDIT.test(s)) return { tier: 'fast', reasons: ['局部小改动'] };
  if (!isAction && len <= 80) return { tier: 'fast', reasons: ['简短问题'] };
  return { tier: 'standard', reasons: [isAction ? '一般开发任务' : '一般问题'].concat(platforms.length ? ['平台：' + platforms.join('、')] : []) };
}

const RULES = {
  fast: [
    '## 本轮任务分级：简单',
    '- 直接回答或直接做最小修改，不列计划、不逐步汇报。',
    '- 不要为非关键信息提问：用常见默认值，并在结尾用一句话说明假设。',
  ],
  standard: [
    '## 本轮任务分级：一般',
    '- 按"看工程 → 按平台规则实现 → 编译或自检 → 交付"直接做，不需要先征求同意。',
    '- 缺少会影响正确性或硬件安全的信息时，在一次回复里把要问的项全部列出（编号列表），不要一轮只问一项；能从工程文件、配置、项目档案里查到的不要问。',
    '- 关键假设（类型、单位、取值、接口约定、SDK 版本）动手前想清楚：和需求里给出的骨架 / 调用方式保持一致；没有依据时选兼容性最好的做法，并在结论里列出做了哪些假设。用到的 SDK 函数、结构体成员、配置项要确认在目标版本里存在，头文件要包含全。',
  ],
  complex: [
    '## 本轮任务分级：复杂',
    '- 先用两三句话列出可验证的验收条件和主要步骤，然后直接开始做；步骤很多时用 task_split 拆分。',
    '- 缺少的关键硬件信息（芯片、SDK、板型、引脚、电压、外设）在一次回复里集中问全；非关键参数用安全默认值并标明是假设。',
    '- 每完成一个阶段就验证（编译 / 自检 / 串口），不要等到最后一起验证；同一个计划不要反复从头规划。',
    '- 关键技术选择（架构、接口类型、并发方式、计时来源）先比较一两个候选再定，记下理由；后面发现前提不成立时回到这里改方案，不要在错误的前提上打补丁。',
    '- 关键假设（类型、单位、取值、接口约定、SDK 版本）要和需求骨架 / 调用方式一致，并在结论里列出。',
  ],
};

function rules(tier) { return (RULES[tier] || RULES.standard).join('\n'); }

module.exports = { classify, rules, _bullets: bullets };
