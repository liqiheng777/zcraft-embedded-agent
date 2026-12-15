'use strict';
/**
 * 1.23.0：失败证据分类与分流（总任务书第 4 章"规划并非一次性"）。
 *
 * 程序先按工具输出判断失败属于哪一类，再告诉 AI 该回到哪一步，而不是让它在原方案上反复打补丁：
 *   符号 / 头文件 / 参数错误 → 查目标 SDK 的实际定义，最小修复
 *   SDK 配置（HAL 模块没打开、Kconfig）→ 改配置，不改业务代码
 *   引脚 / DMA / 定时器冲突 → 资源检查重新计算
 *   器件行为和预期不符（无应答、ID 不对、读数离谱）→ 回到硬件研究核对手册和接线
 *   Flash / RAM 不够 → 看内存占用再决定删减
 *   主机测试断言失败 → 修实现；冻结的测试不能改
 *   环境缺失（工具没装、找不到文件）→ 装依赖或报告缺什么
 *   架构 / 时序不可行、同类问题反复出现 → 退回规划，修订方案
 * 只做分类和建议，不替 AI 决定具体改法；同一类在一个任务里只提醒一次，避免刷屏。
 */
const CLASSES = [
  {
    id: 'symbol', name: '符号 / 头文件 / 参数错误',
    re: /undefined reference to|implicit declaration of function|was not declared|undeclared \(first use|has no member named|unknown type name|too (few|many) arguments to function|No such file or directory.*\.h|fatal error: [\w./-]+\.h|SDK-SYM|SDK-HDR|SDK-MEMBER|SDK-ARGS/i,
    route: 'sdk',
    advice: '这是符号 / 头文件 / 参数问题：先查目标 SDK 里的实际定义（读对应的头文件，或用 example_search / example_read 看官方例程怎么调用），按实际签名做最小修改；不要凭记忆猜 API，也不要为了消除报错重写整段逻辑。',
  },
  {
    id: 'sdk_config', name: 'SDK 配置',
    re: /HAL_\w+_MODULE_ENABLED|stm32\w+_hal_conf\.h|CONFIG_\w+ (is not set|undefined)|Kconfig|devicetree|DT_N_|USE_FULL_LL_DRIVER|USE_HAL_DRIVER/i,
    route: 'config',
    advice: '这是 SDK 配置问题（模块开关、宏定义、Kconfig / 设备树）：改配置文件或工程宏，不要改业务代码去绕开它。',
  },
  {
    id: 'resource', name: '资源冲突',
    re: /pin conflict|引脚冲突|already (used|assigned)|DMA.*(冲突|conflict)|remap|重映射|资源冲突|AF\d+ .*conflict|"code"\s*:\s*"(PIN_|DMA_|TIM_|AF_)/i,
    route: 'resource',
    advice: '这是引脚 / DMA / 定时器资源冲突：用 resource_check 按芯片手册重新计算分配，按结果改，不要手工挪引脚碰运气。',
  },
  {
    id: 'device', name: '器件行为和预期不符',
    re: /no ack|nack|HAL_TIMEOUT|HAL_ERROR.*(I2C|SPI)|i2c.*(timeout|error)|chip ?id (mismatch|不对)|WHO_AM_I|读数(异常|不对|为 ?0)|0xFF ?0xFF|85\.0 ?℃|传感器(无应答|没有响应)|device not found|未检测到(器件|设备)/i,
    route: 'research',
    advice: '器件的实际行为和代码假设不一致（无应答、ID 不对、读数异常）：先回到硬件研究——用 hw_research / doc_search 核对手册里的地址、时序、初始化顺序和上电时间，再核对接线（wiring_check）；资料和接线都对了再改代码。',
  },
  {
    id: 'memory', name: 'Flash / RAM 不够',
    re: /region [`']?(FLASH|RAM|ROM)[`']? overflowed|will not fit in region|section .* overlaps|Program Size:.*(exceed|超出)|L6406E|L6407E/i,
    route: 'memory',
    advice: 'Flash / RAM 不够：先用 map_analyze 看哪些部分占得最多，再决定删减或优化（printf 浮点、大数组、字库），不要盲目删功能。',
  },
  {
    id: 'test', name: '测试断言失败',
    re: /ZC_TEST FAIL|assert(ion)? failed|expected .* (got|actual)|期望值|实际值|AddressSanitizer|UndefinedBehaviorSanitizer|runtime error:/i,
    route: 'logic',
    advice: '测试发现实现和预期不符：修实现，不要改测试的期望值；冻结的测试不能改（需要改必须说明理由并经用户同意）。看清楚是哪个输入触发的，再定位到具体函数。',
  },
  {
    id: 'env', name: '环境缺失',
    re: /command not found|is not recognized as an internal|ENOENT|not installed|未安装|找不到(编译器|工具|Keil|芯片包)|need_pack|need_install/i,
    route: 'env',
    advice: '缺工具或环境：按提示安装需要的组件（chip_pack_install、插件），装不了就如实告诉用户缺什么，不要换一种方式假装完成。',
  },
  {
    id: 'arch', name: '方案不可行',
    re: /deadlock|死锁|priority inversion|优先级反转|stack overflow|栈溢出|watchdog reset|看门狗复位|HardFault|时序(不满足|来不及)|CPU (占用|负载).*(100|过高)|cannot meet|infeasible|不可行/i,
    route: 'replan',
    advice: '出现的是架构 / 时序层面的问题（死锁、栈溢出、HardFault、时序来不及）：先停下来分析根因，判断原方案在结构上是否可行；不可行就退回规划——用 arch_plan 修订方案（换任务划分、中断 / DMA 方式、缓冲策略），而不是在原代码上打补丁。',
  },
];

/** 从工具输出里判断失败类别；不像失败的输出返回 null */
function classify(toolName, text) {
  const t = String(text || '');
  if (!t) return null;
  const failed = /"ok"\s*:\s*false|\berror\b|错误|failed|fatal|undefined reference|not declared|FAIL|overflowed|HardFault|timeout|超时|无应答|not found|not recognized|ENOENT|未安装/i.test(t);
  if (!failed) return null;
  for (const c of CLASSES) if (c.re.test(t)) return { id: c.id, name: c.name, route: c.route, advice: c.advice };
  return null;
}

/**
 * 分流器：每个任务一个。
 * - 同一类别第一次出现：给出对应的处理方向
 * - 同一类别第三次出现（或无进展检测已经触发）：升级为"退回规划"
 */
class Router {
  constructor() { this.seen = new Map(); this.escalated = false; }
  feed(toolName, text) {
    const c = classify(toolName, text);
    if (!c) return null;
    const n = (this.seen.get(c.id) || 0) + 1;
    this.seen.set(c.id, n);
    if (n === 1) return { ...c, count: n, escalate: false, prompt: `ZCraft 失败分流（${c.name}）：${c.advice}` };
    if (n === 3 && !this.escalated && c.route !== 'env') {
      this.escalated = true;
      return { ...c, count: n, escalate: true, route: 'replan', prompt: `ZCraft 失败分流：同一类问题（${c.name}）已经出现 ${n} 次，说明当前方案的某个前提可能是错的。停止修补：先写出根因和被推翻的假设（用 plan_record 记录），再决定是回到硬件研究、重新计算资源，还是用 arch_plan 修订方案；已经验证正确的模块保留，不要整体推倒重来。` };
    }
    return null;
  }
}

const ROUTE_NAMES = { sdk: '查目标 SDK 的实际定义', config: '改 SDK 配置', resource: '资源检查重新计算', research: '回到硬件研究和接线核对', memory: '看内存占用再删减', logic: '修实现（不改测试）', env: '补装环境', replan: '退回规划' };

module.exports = { CLASSES, ROUTE_NAMES, classify, Router };
