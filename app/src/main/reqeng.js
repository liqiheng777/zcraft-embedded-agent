'use strict';
/**
 * 1.22.0：需求工程引擎（L4 / L5：给一个想法，推出完整、可验证的需求）。
 *
 * 程序负责（确定性的部分）：
 *  - 按产品类型模板补全"没说到但会影响方案"的问题（供电、通信、防水、报警、成本、长期可靠性……）；
 *  - 按用户的经验和预算给每个待确认项一个推荐值；
 *  - 用规则检查需求之间的冲突（例如"电池供电"和"每秒上报 + WiFi"），给出取舍；
 *  - 校验最终清单：每条有编号、来源、验收标准；存进项目的"开发要求"，独立验收会话按它验。
 * AI 负责：从用户原话里提取明确需求、补充模板没覆盖的隐含需求、写验收标准。
 * 模板只是常见产品的经验清单，不是评测题目，也不包含任何答案。
 */

const DOMAINS = [
  {
    id: 'remote_monitor', name: '远程监控 / 物联网设备',
    match: /远程|监控|监测|上报|物联网|IoT|手机(上)?(看|查看|收到)|APP|小程序|云平台|联网|报警/i,
    items: [
      { key: 'net', q: '设备用什么方式联网？', opts: ['WiFi（家里有路由器）', '4G（没有 WiFi 的地方）', 'LoRa / NB-IoT（远距离、低功耗）', '蓝牙（只在附近用手机看）'], rec: { low: 'WiFi（家里有路由器）', medium: 'WiFi（家里有路由器）', high: 'WiFi（家里有路由器）' }, why: '决定通信模块、功耗和每月费用' },
      { key: 'report_s', q: '多久上报一次数据？', opts: ['每 1 秒', '每 10 秒', '每 1 分钟', '每 10 分钟'], rec: '每 1 分钟', why: '越频繁越耗电、越费流量；监控类一般 1 分钟足够，异常时立即上报' },
      { key: 'alarm', q: '出现异常时怎么通知你？', opts: ['手机推送', '短信', '现场蜂鸣器 / 指示灯', '都要'], rec: '手机推送', why: '决定要不要接短信服务或本地报警器件' },
      { key: 'offline', q: '断网时数据怎么处理？', opts: ['丢掉，恢复后接着报', '先存在设备里，恢复后补报'], rec: { low: '丢掉，恢复后接着报', medium: '先存在设备里，恢复后补报', high: '先存在设备里，恢复后补报' }, why: '补报需要存储空间和时间戳' },
    ],
    implicit: [
      { title: '设备长时间无人值守运行', acceptance: '开启看门狗；程序卡死后能自动复位并继续上报；连续运行 72 小时无死机' },
      { title: '上报数据带时间', acceptance: '每条数据有采集时间（设备时钟或服务器接收时间），时间来源在说明里写清楚' },
      { title: '联网失败能自动重连', acceptance: '断网 / 断电恢复后 1 分钟内自动重新连上并继续上报，不需要人去按复位' },
      { title: '账号密码不写死在公开代码里', acceptance: 'WiFi 密码、平台密钥集中放在一个配置文件里，不出现在日志和串口输出中' },
    ],
  },
  {
    id: 'water', name: '水相关（鱼缸 / 水箱 / 浇花 / 水质）',
    match: /鱼缸|水族|水箱|水位|水温|水质|浇花|浇水|灌溉|水泵|pH|溶解氧|养鱼/i,
    items: [
      { key: 'sensors', q: '需要监测哪些量？', opts: ['水温', '水温 + 水位', '水温 + 水位 + pH / 水质', '先只做水温，以后再加'], rec: '水温 + 水位', why: '决定传感器和接口数量' },
      { key: 'actuate', q: '要不要自动控制（加热 / 换水 / 喂食）？', opts: ['只监测，不控制', '控制加热棒', '控制水泵', '加热 + 水泵都要'], rec: '只监测，不控制', why: '控制 220 V 设备涉及用电安全，第一版建议只监测' },
    ],
    implicit: [
      { title: '电子部分防水防潮', acceptance: '电路板和接线放在防水盒里，只有防水探头进水；说明里写清楚哪些部分不能碰水' },
      { title: '温度探头用防水型', acceptance: '使用防水封装的温度传感器（如 DS18B20 防水探头），在 0~40 ℃ 范围误差不超过 ±0.5 ℃' },
      { title: '传感器读数异常时报警而不是显示乱值', acceptance: '探头断开或读数超出物理范围时显示"传感器故障"并上报，不当作正常数据' },
    ],
    danger: [{ when: (a) => /加热|水泵/.test(a.actuate || ''), title: '强电控制必须安全隔离', acceptance: '220 V 设备经继电器 / 固态继电器隔离控制；程序异常复位时默认断开加热；加热有温度上限保护（超过上限立即断电）' }],
  },
  {
    id: 'battery', name: '电池供电 / 便携 / 低功耗',
    match: /电池|续航|低功耗|便携|手环|穿戴|纽扣电池|锂电|太阳能|充电/i,
    items: [
      { key: 'battery', q: '用什么电池？', opts: ['18650 锂电池（可充电）', '3 节 AA 干电池', 'CR2032 纽扣电池', '还没定，帮我选'], rec: '18650 锂电池（可充电）', why: '决定电压范围、续航和充电电路' },
      { key: 'life', q: '希望一次充电 / 换电池用多久？', opts: ['1 天', '1 周', '1 个月', '半年以上'], rec: '1 周', why: '决定要不要深度休眠，以及允许多频繁地工作' },
    ],
    implicit: [
      { title: '低电量提示和保护', acceptance: '电压低于设定值时提示低电量；低于保护值时进入关机 / 深度休眠，不让电池过放' },
      { title: '空闲时进入低功耗', acceptance: '没有任务时 MCU 进入睡眠或停机模式；实测平均电流写进说明' },
    ],
  },
  {
    id: 'motor', name: '电机 / 运动控制',
    match: /电机|马达|舵机|步进|风扇调速|小车|云台|机械臂|PWM ?调速|无刷|有刷|驱动板/i,
    items: [
      { key: 'motor', q: '是什么电机？', opts: ['直流有刷电机', '舵机', '步进电机', '无刷电机（带电调）'], rec: '直流有刷电机', why: '决定驱动芯片和控制方式' },
      { key: 'feedback', q: '需要测速 / 位置反馈吗？', opts: ['不需要，开环就行', '需要测速（编码器 / 霍尔）', '需要精确位置'], rec: '不需要，开环就行', why: '闭环需要编码器和 PID 调参' },
    ],
    implicit: [
      { title: '电机电源和单片机电源分开', acceptance: '电机由独立电源 / 驱动模块供电，与单片机共地；电机启停时单片机不复位' },
      { title: '上电和复位时电机不乱转', acceptance: '控制引脚上电默认关闭电机；程序复位、下载过程中电机保持停止' },
      { title: '堵转或异常时能停下', acceptance: '有急停（按键或命令）；长时间堵转（电流或速度检测）时自动停止' },
    ],
  },
  {
    id: 'display', name: '显示 / 按键交互',
    match: /屏幕|显示|OLED|LCD|TFT|数码管|按键|菜单|界面|旋钮/i,
    items: [
      { key: 'screen', q: '用什么屏幕？', opts: ['0.96 寸 OLED（I2C）', '1.3 寸 OLED（SPI）', '1602 字符屏', 'TFT 彩屏', '还没定'], rec: '0.96 寸 OLED（I2C）', why: '决定接口和显示内容' },
    ],
    implicit: [
      { title: '按键消抖、长按短按区分', acceptance: '按键有 20 ms 左右消抖；短按和长按（约 0.8 秒）分别响应，按住不会连续误触发' },
      { title: '刷新不闪烁、不卡住主逻辑', acceptance: '只刷新变化的内容，刷新期间采集和通信照常进行' },
    ],
  },
  {
    id: 'logger', name: '数据记录 / 存储',
    match: /记录|存储|保存|历史|SD ?卡|日志|黑匣子|数据记录/i,
    items: [
      { key: 'storage', q: '数据存在哪里？', opts: ['单片机内部 Flash（少量）', '外部 SPI Flash（W25Qxx）', 'SD 卡（可以拿到电脑上看）'], rec: 'SD 卡（可以拿到电脑上看）', why: '决定容量、接口和读取方式' },
      { key: 'retention', q: '要保存多久的数据？', opts: ['最近 1 天', '最近 1 个月', '越久越好，满了覆盖最旧的'], rec: '越久越好，满了覆盖最旧的', why: '决定容量和循环覆盖策略' },
    ],
    implicit: [
      { title: '突然断电不丢失、不损坏已存数据', acceptance: '写入时断电，重新上电后已经写完的记录完整可读；最多丢失最后一条' },
      { title: '记录带时间', acceptance: '每条记录有时间；没有时钟芯片时说明时间从何而来' },
    ],
  },
  {
    id: 'comm', name: '通信协议 / 上位机',
    match: /协议|Modbus|上位机|通信|CAN|RS485|485|串口(通信|协议)|帧|指令集/i,
    items: [
      { key: 'link', q: '用什么物理接口？', opts: ['UART（TTL）', 'RS485', 'CAN', 'USB 虚拟串口'], rec: 'UART（TTL）', why: '决定收发芯片和接线' },
      { key: 'frame', q: '数据帧格式？', opts: ['用标准 Modbus RTU', '自己定义（帧头 + 长度 + 数据 + 校验）', '纯文本命令（调试用）'], rec: '自己定义（帧头 + 长度 + 数据 + 校验）', why: '决定解析和校验方式' },
    ],
    implicit: [
      { title: '帧有校验，坏帧丢弃', acceptance: '每帧带 CRC 或校验和；校验失败、长度不对、超时未收完的帧直接丢弃，不影响后面的帧' },
      { title: '收发不阻塞主程序', acceptance: '用中断或 DMA 接收进缓冲区；连续发送 1000 帧不丢帧、不死机' },
    ],
  },
  {
    id: 'mains', name: '强电 / 加热 / 继电器',
    match: /220 ?V|市电|交流电|继电器|加热|电热|插座|灯泡|空调|电饭煲|高压/i,
    items: [],
    implicit: [
      { title: '强电部分安全隔离', acceptance: '单片机不直接接触 220 V；通过继电器 / 光耦隔离；强电接线由懂电工的人完成，说明里写明安全注意事项' },
      { title: '故障时默认断开', acceptance: '上电、复位、程序跑飞时负载默认断开；加热类有温度上限保护' },
    ],
  },
  {
    id: 'doc_task', name: '文档整理（非嵌入式任务）',
    match: /整理|真题|试卷|题库|PDF|讲义|笔记|汇总成|排版|做成文档|转成 ?Word/i,
    items: [],
    implicit: [
      { title: '原文里的图片、公式、表格都要保留', acceptance: '输出里图片数量和原文一致（或说明哪些图没提取到），公式和表格不丢失、不变成乱码' },
      { title: '题号 / 章节顺序和原文一致', acceptance: '编号连续，没有漏题、重题；有答案的题答案和题目对应' },
      { title: '排版可直接使用', acceptance: '标题层级清楚、分页合理，打印或在手机上看都不错位' },
    ],
  },
];

const GENERIC = {
  items: [
    { key: 'qty', q: '做几台？', opts: ['只做 1 台（学习 / 自用）', '几台到几十台', '要量产'], rec: '只做 1 台（学习 / 自用）', why: '影响选型：自用优先买现成模块，量产要考虑成本和可生产性' },
    { key: 'env', q: '在什么环境用？', opts: ['室内常温', '室外（日晒雨淋）', '高温 / 低温 / 振动场合'], rec: '室内常温', why: '影响外壳、器件温度等级和防护' },
  ],
  implicit: [
    { title: '上电后能看到运行状态', acceptance: '有指示灯或串口打印显示"正常运行 / 出错"，出错时能看出是哪一部分出了问题' },
  ],
};

const PROFILE_Q = [
  { key: 'experience', q: '你的开发经验？', opts: ['刚入门（第一次做）', '做过几个小项目', '有经验'], why: '决定方案的复杂度和讲解详细程度' },
  { key: 'budget', q: '硬件预算大概多少？', opts: ['100 元以内', '100~500 元', '500 元以上 / 不太在意'], why: '决定推荐的模块档次' },
];
const budgetLevel = (b) => (/100 元以内/.test(b || '') ? 'low' : /500 元以上|不太在意/.test(b || '') ? 'high' : 'medium');

/** 冲突规则：answers 是最终的取值（用户选的或推荐的） */
const CONFLICTS = [
  { id: 'battery_fast_wifi', when: (a) => a.battery && /每 1 秒|每 10 秒/.test(a.report_s || '') && /WiFi|4G/.test(a.net || ''), msg: '电池供电和"每秒 / 每 10 秒通过 WiFi / 4G 上报"冲突：WiFi 模块联网时电流 80~300 mA，18650 只能撑一两天。', options: ['改成每 1~10 分钟上报、其余时间休眠', '改用外接电源供电', '换 LoRa / NB-IoT 低功耗通信'] },
  { id: 'battery_4g', when: (a) => a.battery && /4G/.test(a.net || '') && /1 个月|半年/.test(a.life || ''), msg: '4G 模块待机电流也有几毫安，电池很难撑 1 个月以上。', options: ['改用外接电源', '改用 NB-IoT', '缩短续航要求'] },
  { id: 'coin_cell_radio', when: (a) => /CR2032/.test(a.battery || '') && /WiFi|4G/.test(a.net || ''), msg: 'CR2032 纽扣电池给不了 WiFi / 4G 需要的大电流，会直接掉电复位。', options: ['换 18650 或外接电源', '改用蓝牙低功耗（BLE）'] },
  { id: 'low_budget_4g', when: (a) => budgetLevel(a.budget) === 'low' && /4G/.test(a.net || ''), msg: '4G 模块加流量卡通常就要 60~150 元，100 元预算很紧。', options: ['有 WiFi 的话改用 WiFi', '提高预算'] },
  { id: 'outdoor_no_enclosure', when: (a) => /室外/.test(a.env || ''), msg: '室外使用需要防水外壳、防晒和更宽的工作温度，成本和难度都会增加。', options: ['第一版先做室内样机', '按室外要求选器件和外壳'] },
  { id: 'beginner_mains', when: (a) => /刚入门/.test(a.experience || '') && /加热|水泵/.test(a.actuate || ''), msg: '刚入门就直接控制 220 V 加热棒 / 水泵有触电和起火风险。', options: ['第一版只监测，不控制强电', '控制部分用成品智能插座', '请懂电工的人负责强电接线'] },
  { id: 'offline_no_storage', when: (a) => /补报/.test(a.offline || '') && /每 1 秒/.test(a.report_s || ''), msg: '每秒上报又要断网补报，数据量大：断网 1 小时就有 3600 条，需要外部存储。', options: ['降低上报频率', '加 SPI Flash / SD 卡缓存'] },
  { id: 'closed_loop_beginner', when: (a) => /刚入门/.test(a.experience || '') && /精确位置/.test(a.feedback || ''), msg: '精确位置闭环需要编码器和 PID 调参，对刚入门来说难度很大。', options: ['先做开环，再加测速', '用步进电机（不用反馈也能定位）'] },
];

/** 第一步：分析目标，返回匹配到的产品类型、需要确认的问题（带推荐值）、建议的隐含需求 */
function analyze({ goal = '', profile = {}, known = {} } = {}) {
  const text = String(goal);
  const doms = DOMAINS.filter((d) => d.match.test(text));
  const embedded = !(doms.length === 1 && doms[0].id === 'doc_task');
  const lvl = budgetLevel(profile.budget);
  const items = [];
  const seen = new Set();
  const add = (it, dom) => {
    if (seen.has(it.key)) return;
    seen.add(it.key);
    const rec = typeof it.rec === 'object' && it.rec ? it.rec[lvl] : it.rec;
    items.push({ key: it.key, question: it.q, options: it.opts, recommend: rec || null, why: it.why, domain: dom, known: known[it.key] || null });
  };
  for (const d of doms) for (const it of d.items) add(it, d.name);
  if (embedded) for (const it of GENERIC.items) add(it, '通用');
  const implicit = [];
  for (const d of doms) implicit.push(...d.implicit.map((x) => ({ ...x, domain: d.name })));
  if (embedded) implicit.push(...GENERIC.implicit.map((x) => ({ ...x, domain: '通用' })));
  return {
    domains: doms.map((d) => d.name),
    embedded,
    need_profile: embedded && (!profile.experience || !profile.budget),
    to_confirm: items.filter((x) => !x.known),
    already_known: items.filter((x) => x.known).map((x) => ({ key: x.key, value: x.known })),
    implicit,
    steps: '1）从用户原话提取明确需求（explicit）；2）补充上面没覆盖、但这个产品必须有的隐含需求（implicit），写清验收标准；3）待确认项最多问 8 个，每个给推荐值；4）调用 req_confirm 一次性让用户确认。',
  };
}

function conflictsOf(answers) {
  return CONFLICTS.filter((c) => { try { return c.when(answers); } catch { return false; } }).map((c) => ({ id: c.id, message: c.msg, options: c.options }));
}

/** 校验 AI 给的需求条目 */
function validateItems(list, kind) {
  const errs = [];
  (list || []).forEach((r, i) => {
    if (!r || !String(r.title || '').trim()) errs.push(`${kind} 第 ${i + 1} 条没有标题`);
    else if (!String(r.acceptance || '').trim() || String(r.acceptance).trim().length < 6) errs.push(`${kind}「${r.title}」没有可验证的验收标准（写清楚怎么判断做到了，例如数值、现象、测试方法）`);
  });
  return errs;
}

/** 第二步：合并用户的确认结果，生成编号清单 */
function finalize({ goal, explicit = [], implicit = [], to_confirm = [], answers = {}, profile = {}, unsure = [], previous = [], prevAnswers = {} }) {
  const final = { ...prevAnswers };
  const pending = to_confirm.filter((q) => unsure.includes(q.key));
  for (const q of to_confirm) if (!unsure.includes(q.key)) final[q.key] = answers[q.key] != null && answers[q.key] !== '' ? answers[q.key] : (q.recommend || '');
  const all = { ...final, ...profile };
  const doms = DOMAINS.filter((d) => d.match.test(String(goal)));
  const extra = [];
  for (const d of doms) for (const x of d.danger || []) if (x.when(all)) extra.push({ title: x.title, acceptance: x.acceptance });
  // 多轮确认：上一轮的清单保留，新条目接着编号，同名的不重复
  const list = previous.slice();
  let n = previous.reduce((m, r) => Math.max(m, +String(r.id).slice(1) || 0), 0);
  const titles = new Set(previous.map((r) => r.title.replace(/：.*$/, '')));
  const push = (r, source) => { const t = String(r.title).trim(); if (titles.has(t.replace(/：.*$/, ''))) { const i = list.findIndex((x) => x.title.replace(/：.*$/, '') === t.replace(/：.*$/, '')); if (i >= 0 && (source === 'user_confirmed' || source === 'user_said')) list[i] = { ...list[i], title: t, acceptance: String(r.acceptance || list[i].acceptance), source }; return; } titles.add(t.replace(/：.*$/, '')); list.push({ id: `R${++n}`, title: String(r.title).trim(), content: String(r.content || '').trim(), acceptance: String(r.acceptance || '').trim(), source, priority: r.priority || (source === 'implicit' && /安全|隔离|断开|防水/.test(r.title) ? 'high' : 'normal') }); };
  for (const r of explicit) push(r, 'user_said');
  for (const q of to_confirm) {
    if (unsure.includes(q.key)) continue;
    const v = final[q.key];
    if (!v) continue;
    const accepted = answers[q.key] != null && answers[q.key] !== '';
    push({ title: `${q.question.replace(/[？?]$/, '')}：${v}`, acceptance: q.acceptance || `实现方案按"${v}"设计，说明里写明`, content: q.why || '' }, accepted ? 'user_confirmed' : 'recommended_default');
  }
  for (const r of [...implicit, ...extra]) push(r, 'implicit');
  return { requirements: list, answers: final, conflicts: conflictsOf(all), pending: pending.map((q) => ({ key: q.key, question: q.question, options: q.options, recommend: q.recommend })) };
}

module.exports = { analyze, finalize, conflictsOf, validateItems, DOMAINS, PROFILE_Q, budgetLevel };
