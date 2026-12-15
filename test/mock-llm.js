// 模拟 Anthropic Messages 接口，用于在没有外网时测试 ZCraft 引擎全流程
const http = require('http');
const fs = require('fs');
const LOG = '/tmp/mock-llm.log';
fs.writeFileSync(LOG, '');
function sysText(b) {
  if (typeof b.system === 'string') return b.system;
  return (b.system || []).map((x) => x.text || '').join('\n');
}
function stripState(t) { const i = t.lastIndexOf('用户的消息：'); return i >= 0 ? t.slice(i + 6).trim() : t; }
function lastUser(b) {
  const m = [...b.messages].reverse().find((x) => x.role === 'user');
  if (!m) return { text: '', toolResult: false };
  if (typeof m.content === 'string') return { text: stripState(m.content), toolResult: false };
  return { text: stripState(m.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')), toolResult: m.content.some((c) => c.type === 'tool_result') };
}
/** 硬件闭环（1.7.0）：触发语之后已经调用过的工具，以及最后一个工具结果的文字 */
function hwState(b, trigger) {
  const msgs = b.messages || [];
  const txt = (m) => (typeof m.content === 'string' ? m.content : (m.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'));
  let start = -1;
  msgs.forEach((m, i) => { if (m.role === 'user' && trigger.test(stripState(txt(m)))) start = i; });
  if (start < 0) return null;
  const tools = msgs.slice(start).filter((m) => m.role === 'assistant').flatMap((m) => Array.isArray(m.content) ? m.content : []).filter((c) => c.type === 'tool_use').map((c) => c.name.replace(/^mcp__zcraft__/, ''));
  const lastUserMsg = [...msgs].reverse().find((m) => m.role === 'user');
  const tr = lastUserMsg && Array.isArray(lastUserMsg.content) ? lastUserMsg.content.filter((c) => c.type === 'tool_result').map((c) => typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join('')).join('\n') : '';
  return { tools, last: tools[tools.length - 1] || '', result: tr };
}
function firstUserText(b) {
  const m = b.messages.find((x) => x.role === 'user');
  if (!m) return '';
  return typeof m.content === 'string' ? m.content : m.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
}
http.createServer((req, res) => {
  let body = '';
  const chunks = [];
  req.on('data', (d) => { chunks.push(d); });   // 1.31.0：按字节收齐再解码，避免多字节汉字被拆在两个数据块里变成乱码
  req.on('end', () => {
    body = Buffer.concat(chunks).toString('utf8');
    let b = {};
    try { b = JSON.parse(body || '{}'); } catch {}
    // 1.24.1 Token 分析：MOCK_DUMP 指定文件时，记录每次请求各部分的大小（字符数），只用于测量
    if (process.env.MOCK_DUMP && b && b.messages) {
      try {
        const sys = typeof b.system === 'string' ? b.system : JSON.stringify(b.system || '');
        const tools = JSON.stringify(b.tools || []);
        const msgs = b.messages.map((m) => JSON.stringify(m.content));
        const toolSizes = (b.tools || []).map((t) => [t.name, JSON.stringify(t).length]).sort((x, y) => y[1] - x[1]);
        fs.appendFileSync(process.env.MOCK_DUMP, JSON.stringify({ at: Date.now(), model: b.model, sys: sys.length, tools: tools.length, nTools: (b.tools || []).length, msgs: msgs.reduce((a, x) => a + x.length, 0), nMsgs: b.messages.length, lastUser: (msgs[msgs.length - 1] || '').length, topTools: toolSizes, sysText: sys }) + '\n');
      } catch { /* 测量失败不影响模拟 */ }
    }
    // OpenAI 兼容的识图接口（服务器端"识图"转发到这里）
    if (req.url.startsWith('/v1/chat/completions')) {
      const sysMsg = ((b.messages || []).find((m) => m.role === 'system') || {}).content || '';
      const u = ((b.messages || []).find((m) => m.role === 'user') || {}).content || [];
      const t = Array.isArray(u) ? u.filter((x) => x.type === 'text').map((x) => x.text).join('') : String(u);
      const hasImg = Array.isArray(u) && u.some((x) => x.type === 'image_url' && /^data:image\/jpeg;base64,/.test(x.image_url.url));
      const pg = (t.match(/第 (\d+) 页/) || [])[1] || '?';
      const content = /OCR/.test(sysMsg)
        ? `## 第 ${pg} 页（识图）\n\nUSART 波特率寄存器 USART_BRR 位于偏移 0x08。${hasImg ? '' : '（没有收到 JPEG 图片）'}\n\n| 位 | 名称 |\n|---|---|\n| 15:4 | DIV_Mantissa |`
        : JSON.stringify({ mcu: '', connections: [], power: '', notes: '' });
      fs.appendFileSync(LOG, JSON.stringify({ url: req.url, vision: true, model: b.model, ocr: /OCR/.test(sysMsg), page: pg, img: hasImg }) + '\n');
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id: 'cc_x', choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 800, completion_tokens: 120 } }));
    }
    // 识图（api.vision → 配置的模型 /v1/messages，非流式，带一张图片）
    if (req.url.startsWith('/v1/messages') && !b.stream && /image reader \(purpose: (\w+)\)/.test(typeof b.system === 'string' ? b.system : '')) {
      const purpose = b.system.match(/purpose: (\w+)/)[1];
      const u = ((b.messages || [])[0] || {}).content || [];
      const t = Array.isArray(u) ? u.filter((x) => x.type === 'text').map((x) => x.text).join('') : String(u);
      const hasImg = Array.isArray(u) && u.some((x) => x.type === 'image' && x.source && x.source.media_type === 'image/jpeg' && x.source.data);
      const pg = (t.match(/第 (\d+) 页/) || [])[1] || '?';
      const content = purpose === 'ocr'
        ? `## 第 ${pg} 页（识图）\n\nUSART 波特率寄存器 USART_BRR 位于偏移 0x08。${hasImg ? '' : '（没有收到 JPEG 图片）'}\n\n| 位 | 名称 |\n|---|---|\n| 15:4 | DIV_Mantissa |`
        : JSON.stringify({ mcu: '', connections: [], power: '', notes: '' });
      fs.appendFileSync(LOG, JSON.stringify({ url: req.url, vision: true, model: b.model, ocr: purpose === 'ocr', page: pg, img: hasImg }) + '\n');
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id: 'msg_vision', type: 'message', role: 'assistant', model: b.model, content: [{ type: 'text', text: content }], usage: { input_tokens: 800, output_tokens: 120 } }));
    }
    const sys = sysText(b);
    if (process.env.MOCK_DUMP && b.stream) fs.appendFileSync('/tmp/mock-sys.txt', '=====\n' + JSON.stringify(b.messages && b.messages.length) + '\n' + sys.slice(-1500) + '\n');
    const lu = b.messages ? lastUser(b) : { text: '', toolResult: false };
    const toolNames = (b.tools || []).map((t) => t.name);
    const firstLu = (() => { const m = (b.messages || []).filter((x) => x.role === 'user').map((x) => typeof x.content === 'string' ? x.content : x.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')).filter((t) => t.includes('<zcraft-state>')); return m.length ? m[m.length - 1] : ''; })();
    const ST = sys + '\n' + firstLu;
    fs.appendFileSync(LOG, JSON.stringify({ url: req.url, model: b.model, stream: b.stream, imgs: (b.messages || []).filter((x) => x.role === 'user' && Array.isArray(x.content)).reduce((a, x) => a + x.content.filter((c) => c.type === 'image').length, 0), auth: req.headers['authorization'] || req.headers['x-api-key'], tools: toolNames.length, hasWrite: toolNames.includes('Write'), zcraftTools: toolNames.filter((n) => n.startsWith('mcp__zcraft')).length, identity: /ZCraft 智能助手/.test(sys), explain: (ST.match(/讲解程度：(简洁|标准|教学)/) || [])[1] || null, repairRules: /ZCraft 交付前自检/.test(lu.text) ? (lu.text.match(/\[([A-Z][A-Z0-9-]+)\]/g) || []) : null, rulesInjected: ST.includes('# 平台规则'), tier: (ST.match(/本轮任务分级：(简单|一般|复杂)/) || [])[1] || null, autonomyHint: ST.includes('## 遇到障碍时'), nudge: /ZCraft 目标优先检查/.test(lu.text), ctxRev: (ST.match(/上下文版本 r(\d+)/) || [])[1] || null, hasReqA: ST.includes('OLED 刷新 10Hz'), hasProposal: ST.includes('按键消抖 20ms'), hasWiringA: ST.includes('PB6 → OLED.SCL'), hasProjB: ST.includes('项目B专属'), noProject: ST.includes('当前对话没有关联项目'), mode: (ST.match(/当前为【(.+?)模式】/) || [])[1] || null, extChanges: ST.includes('## 外部修改'), resume: lu.text.includes('【ZCraft 任务恢复】'), resumeHasFlashRule: lu.text.includes('不要自动重复执行'), lastUser: lu.text.slice(-200), toolResult: lu.toolResult, st: ST.slice(-8000) }) + '\n');
    if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ input_tokens: 100 }));
    }
    // 1.19.0：断流测试——第一次请求不回应（模拟上游卡住），等客户端看门狗中止后自动重试
    {
      const curTurn = firstLu.split('用户的消息：').pop();
      if (b.stream && /断流测试/.test(curTurn) && !/自动继续/.test(curTurn) && !/【ZCraft 任务恢复】/.test(firstLu)) {
        fs.appendFileSync(LOG, JSON.stringify({ hang: true }) + '\n');
        req.on('close', () => {});
        return;   // 不写响应，连接一直挂着
      }
    }
    const cwd = (body.match(/\/tmp\/zcraft-ud-[A-Za-z0-9]+\/hwproj/) || body.match(/\/tmp\/zcraft-ud-[A-Za-z0-9]+\/proj1/) || body.match(/\/tmp\/zcraft-ud-[A-Za-z0-9]+\/projC/) || [])[0] || '/tmp';
    const shellTool = toolNames.includes('Bash') ? 'Bash' : 'PowerShell';
    const all = firstUserText(b) + '\n' + lu.text;
    let blocks;
    // 1.16.0：给项目起名（非流式小请求）
    if (!b.stream && /起一个简短的项目名/.test(firstUserText(b))) {
      const ft = firstUserText(b);
      const name = /起名失败/.test(ft) ? '' : /DHT11|温湿度/.test(ft) ? '温湿度监测器' : '测试设备';
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id: 'msg_n', type: 'message', role: 'assistant', model: b.model, content: [{ type: 'text', text: name ? JSON.stringify({ name, goal: '每 2 秒读取温湿度并串口打印', mcu: 'STM32F103C8T6' }) : '好的' }], stop_reason: 'end_turn', usage: { input_tokens: 80, output_tokens: 20 } }));
    }
    const lastAssistant = [...(b.messages || [])].reverse().find((x) => x.role === 'assistant');
    const usedTools = (lastAssistant && Array.isArray(lastAssistant.content)) ? lastAssistant.content.filter((c) => c.type === 'tool_use').map((c) => c.name) : [];
    // 运行中指导（1.7.0）：分步任务 → 第一步命令；结果回来后如果历史里有"任务进行中补充的指导"，就采纳它；否则做第二步
    // SDK 把运行中补充的消息放在下一个工具结果旁边的 system 消息里（The user sent a new message while you were working）
    const steerMsg = (b.messages || []).filter((x) => x.role === 'user' || x.role === 'system').map((x) => typeof x.content === 'string' ? x.content : x.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')).find((t) => t.includes('【用户在任务进行中补充的指导') || t.includes('【用户在任务进行中发来的消息】'));
    const stepN = (b.messages || []).filter((x) => x.role === 'assistant').flatMap((x) => Array.isArray(x.content) ? x.content : []).filter((c) => c.type === 'tool_use' && /step\d/.test(JSON.stringify(c.input || {}))).length;
    if (process.env.MOCK_DUMP_MSGS && /分步任务/.test(all)) fs.appendFileSync('/tmp/mock-msgs.txt', JSON.stringify((b.messages || []).slice(-2)).slice(0, 3000) + '\n=====\n');
    const T = (name, input) => [{ type: 'tool_use', id: 'toolu_hw' + Date.now() + Math.random().toString(36).slice(2, 6), name: name.includes('__') || /^[A-Z]/.test(name) ? name : 'mcp__zcraft__' + name, input }];
    const hwA = hwState(b, /硬件闭环测试/), hwB = hwState(b, /烧录两次测试/), hwC = hwState(b, /无调试器测试|错误目标测试|校验失败测试/);
    const hwD = hwState(b, /无串口数据测试/);
    const cpA = hwState(b, /合成适配包流程/), cpB = hwState(b, /合成51编译/);
    const wdA = hwState(b, /工作目录测试/), wdB = hwState(b, /工作目录第二轮/);
    // 1.13.0：在线调试 / RTT
    const dbgA = hwState(b, /合成调试流程/), rttA = hwState(b, /合成RTT流程/);
    const allResults = () => (b.messages || []).filter((x) => x.role === 'user' && Array.isArray(x.content)).flatMap((x) => x.content.filter((c) => c.type === 'tool_result')).map((c) => typeof c.content === 'string' ? c.content : (c.content || []).map((y) => y.text || '').join('')).join('\n');
    // 1.12.0：分步计划的每一步 / 生成文档 / 上下文用量
    const planStepM = lu.text.match(/<zcraft-plan>[\s\S]*?现在做第 (\d+) 步[\s\S]*?本步：(.+)/);
    const docA = hwState(b, /合成文档导出/), planA = hwState(b, /合成分步计划/);
    // 1.14.0：查原理图 / 无人值守（每轮在新会话里，轮次从本会话第一条消息里的 <unattended-mode> 读出）
    const schA = hwState(b, /合成查原理图/);
    const uaRound = Number((firstUserText(b).match(/<unattended-mode>[\s\S]*?这是第 (\d+) 轮/) || [])[1] || 0);
    const uaLoop = uaRound && hwState(b, /合成无人值守闭环/), uaFlash = uaRound && hwState(b, /合成烧录上限/), uaUser = uaRound && hwState(b, /合成需要用户/);
    // 1.16.0：转为项目提示（不属于项目的对话里调用编译）
    const pnA = hwState(b, /合成转项目/);
    // 1.15.0：官方例程起步 / 查寄存器 / 逻辑分析
    const exA = hwState(b, /合成例程起步/), mnA = hwState(b, /合成查寄存器/), laA = hwState(b, /合成逻辑分析/);
    // ---------------- 1.31.0 场景 ----------------
    let pre1310 = null;
    const txtOf = (m) => (typeof m.content === 'string' ? m.content : (m.content || []).map((c) => (c.type === 'text' ? c.text : c.type === 'tool_result' ? (typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join('')) : '')).join('\n'));
    // 只看本轮（最后一条带 <zcraft-state> 的用户消息之后）；压缩后的会话里没有状态块时看整段
    const turnStart = (() => { const ms = b.messages || []; for (let i = ms.length - 1; i >= 0; i--) if (ms[i].role === 'user' && /<zcraft-state>/.test(txtOf(ms[i]))) return i; return 0; })();
    const turnMsgs = (b.messages || []).slice(turnStart);
    const allTxt = turnMsgs.map(txtOf).join('\n');
    const toolResults = turnMsgs.filter((x) => x.role === 'user' && Array.isArray(x.content)).flatMap((x) => x.content.filter((c) => c.type === 'tool_result'));
    const lastTR = toolResults.length ? (typeof toolResults[toolResults.length - 1].content === 'string' ? toolResults[toolResults.length - 1].content : (toolResults[toolResults.length - 1].content || []).map((x) => x.text || '').join('')) : '';
    const imgCount = turnMsgs.filter((x) => x.role === 'user' && Array.isArray(x.content)).reduce((a, x) => a + x.content.filter((c) => c.type === 'image').length, 0);
    const T13 = (name, input) => ({ type: 'tool_use', id: 'toolu_13' + Date.now() + Math.random().toString(36).slice(2, 6), name, input });
    let big1310 = 0;
    const cur1310 = firstLu.split('用户的消息：').pop();
    if (/打转测试1310/.test(cur1310)) {
      const n = toolResults.length;
      fs.appendFileSync(LOG, JSON.stringify({ loop1310: n, last: lastTR.slice(0, 60) }) + '\n');
      if (/这类命令已暂停/.test(lastTR) || n >= 20) pre1310 = [{ type: 'text', text: n >= 20 ? '没有被拦截（测试失败）' : '已停止重试：同样的断言失败重复多次，需要先确认测试预期是否符合需求。' }];
      else if (/先用文字写出分析/.test(lastTR)) pre1310 = [{ type: 'text', text: '分析：断言要求门关上后压缩机打开，但前一帧压力已经超过上限，这个期望可能和需求不一致，下一步核对需求。' }, T13(shellTool, { command: `echo "t.c:19: main: Assertion o.on failed. run ${n}"; exit 1`, description: '重跑自测' })];
      else pre1310 = [T13(shellTool, { command: `echo "t.c:19: main: Assertion o.on failed. run ${n}"; exit 1`, description: '重跑自测' })];
    } else if (/压缩测试1310/.test(cur1310) || /压缩测试1310/.test(allTxt)) {
      const lastU = txtOf([...(b.messages || [])].reverse().find((x) => x.role === 'user') || { content: '' });
      if (/CRITICAL: Respond with TEXT ONLY|create a detailed summary|summary of the conversation/i.test(lastU)) {
        fs.appendFileSync(LOG, JSON.stringify({ compact1310: 'summarize' }) + '\n');
        pre1310 = [{ type: 'text', text: '<summary>压缩摘要：用户要求压缩测试1310，已执行两条命令。</summary>' }];
      } else if (/上下文刚被自动压缩/.test(allTxt)) {
        fs.appendFileSync(LOG, JSON.stringify({ compact1310: 'after', state: /<zcraft-state>/.test(allTxt), req: /压缩测试1310/.test(allTxt) }) + '\n');
        pre1310 = [{ type: 'text', text: '压缩后继续完成。' }];
      } else {
        const n = toolResults.length;
        fs.appendFileSync(LOG, JSON.stringify({ compact1310: 'step', n }) + '\n');
        if (n === 0) pre1310 = [T13(shellTool, { command: 'echo step1', description: '第一步' })];
        else if (n === 1) { pre1310 = [T13(shellTool, { command: 'echo step2', description: '第二步' })]; big1310 = 260000; }
        else pre1310 = [{ type: 'text', text: '没有发生压缩。' }];
      }
    } else if (/ZCraft 的查资料子任务/.test(sys)) {
      fs.appendFileSync(LOG, JSON.stringify({ research1310: 'sub', tools: toolNames }) + '\n');
      pre1310 = toolResults.length ? [{ type: 'text', text: '结论：STM32F103C8T6 的 USART1 TX = PA9、RX = PA10（出处：chip_info 引脚复用表）。' }] : [T13('mcp__zcraft__chip_info', { chip: 'STM32F103C8T6' })];
    } else if (/查资料测试1310/.test(cur1310)) {
      const agentTool = toolNames.includes('Agent') ? 'Agent' : 'Task';
      fs.appendFileSync(LOG, JSON.stringify({ research1310: 'main', hasAgent: toolNames.includes(agentTool), n: toolResults.length }) + '\n');
      pre1310 = toolResults.length ? [{ type: 'text', text: '主任务收到子任务结论：' + (lastTR.match(/结论：[^\n]*/) || [lastTR.slice(-200)])[0] }] : [T13(agentTool, { subagent_type: 'zc-research', description: '查 USART1 引脚', prompt: '查 STM32F103C8T6 的 USART1 收发引脚，给出出处。' })];
    } else if (/看图测试1310/.test(cur1310)) {
      fs.appendFileSync(LOG, JSON.stringify({ img1310: imgCount, n: toolResults.length, steer: /【用户在任务进行中发来的消息】/.test(allTxt) }) + '\n');
      if (/慢/.test(cur1310) && toolResults.length === 0) pre1310 = [T13(shellTool, { command: 'sleep 4; echo done', description: '等待 4 秒' })];
      else pre1310 = [{ type: 'text', text: `看到了 ${imgCount} 张图片${/【用户在任务进行中发来的消息】/.test(allTxt) ? '（含任务进行中发来的）' : ''}。` }];
    } else if (/前缀测试1310/.test(firstLu)) {
      const h = (x) => require('crypto').createHash('sha1').update(x).digest('hex').slice(0, 12);
      const sysNoBill = (Array.isArray(b.system) ? b.system.filter((x) => !/^x-anthropic-billing-header/.test(x.text || '')).map((x) => x.text).join('\n') : String(b.system || ''));
      if (process.env.MOCK_BODYDUMP) fs.writeFileSync('/tmp/mock-lastbody.json', body);
      if (process.env.MOCK_TOOLDUMP) fs.appendFileSync(process.env.MOCK_TOOLDUMP, JSON.stringify((b.tools || []).map((t) => [t.name, h(JSON.stringify(t))])) + '\n');
      fs.appendFileSync(LOG, JSON.stringify({ prefix1310: h(sysNoBill), tools: h(JSON.stringify(b.tools || [])), turn: (cur1310.match(/第(\d)轮/) || [])[1] || '' }) + '\n');
      pre1310 = [{ type: 'text', text: '好的。' }];
    }
    if (pre1310) blocks = pre1310;
    else if (pnA) {
      blocks = pnA.tools.length === 0 ? T('gcc_build', {}) : [{ type: 'text', text: '编译需要先有工程文件夹。' }];
    } else if (exA || mnA || laA) {
      if (exA) {
        const n = exA.tools.length, r = exA.result;
        if (n === 0) blocks = T('example_search', { query: 'LED 闪烁' });
        else if (n === 1 && /need_pack/.test(r)) blocks = T('chip_pack_install', { pack: 'examples', reason: '检索官方例程' });
        else if (exA.last === 'chip_pack_install') blocks = /"ok": true/.test(r) ? T('example_search', { query: 'LED 闪烁' }) : [{ type: 'text', text: '例程库安装失败：' + r.slice(0, 200) }];
        else if (exA.last === 'example_search') { const id = ((r.match(/"id": "([^"]+)"[^}]*?"uses_board_bsp": false/) || [])[1]); blocks = id ? T('example_start', { id, reason: '空工程，先用官方点灯例程跑通' }) : [{ type: 'text', text: '没有找到可直接运行的例程：' + r.slice(0, 200) }]; }
        else if (exA.last === 'example_start') blocks = /"ok": true/.test(r) ? T('gcc_build', {}) : [{ type: 'text', text: '复制例程失败：' + r.slice(0, 200) }];
        else blocks = [{ type: 'text', text: '例程编译结果：' + (/"ok": true/.test(r) ? '编译成功' : '编译失败 ' + r.slice(0, 300)) }];
      } else {
        const seq = ['la_status', 'la_capture', 'la_compare'];
        const inp = { la_status: {}, la_capture: { samplerate: '2M', duration_ms: 200 }, la_compare: { protocol: 'uart', channels: { rx: 'TX' }, expected: { text: 'T=25.3' } } };
        const n = laA.tools.length;
        blocks = n < seq.length ? T(seq[n], inp[seq[n]]) : [{ type: 'text', text: '逻辑分析对比：' + (/"pass": true/.test(laA.result) ? '一致' : '不一致 ' + laA.result.slice(0, 300)) }];
      }
    } else if (schA) {
      blocks = schA.tools.length === 0 ? T('schematic_query', { query: 'LED, R6' }) : [{ type: 'text', text: '原理图查询：' + ((schA.result.match(/"matches": \[\s*"([^"]+)"/) || [])[1] || schA.result.slice(0, 200)) }];
    } else if (uaLoop) {
      const seq = uaRound === 1 ? ['gcc_build', 'gcc_flash', 'serial_test'] : ['Edit', 'gcc_build', 'gcc_flash', 'serial_test', 'unattended_report'];
      const n = uaLoop.tools.length, r = uaLoop.result;
      const inp = { gcc_build: {}, gcc_flash: {}, serial_test: { expect: 'T=2[0-9]\\.[0-9]', timeout_ms: 3000, title: '温度在 20–30 ℃' }, Edit: { file_path: cwd + '/User/sensor.c', old_string: 'uint32_t mv = raw * (3300 / 4096);', new_string: 'uint32_t mv = (uint32_t)raw * 3300u / 4096u;' } };
      if (n && /"ok": false/.test(r) && /gcc_build|gcc_flash|Edit/.test(uaLoop.last)) blocks = [{ type: 'text', text: `第 ${uaRound} 轮中断：` + r.slice(0, 200) }];
      else if (n < seq.length - 1 || (n === seq.length - 1 && uaRound === 1)) blocks = T(seq[n], inp[seq[n]]);
      else if (uaRound === 1) blocks = [{ type: 'text', text: '第 1 轮进度：编译、烧录成功，但串口温度读数是 0.0，验收未通过。下一轮修改 User/sensor.c 的换算（整数除法）。' + (/"pass": false/.test(r) ? '［验证未通过］' : '［验证结果异常］') }];
      else if (n === seq.length - 1) blocks = /"pass": true/.test(r) ? T('unattended_report', { status: 'passed', summary: '修正了 sensor.c 的整数除法，温度读数恢复正常', evidence: (r.match(/"matched": "([^"]+)"/) || [])[1] || r.slice(0, 200) }) : T('unattended_report', { status: 'failed', summary: '修改后仍未通过', evidence: r.slice(0, 200) });
      else blocks = [{ type: 'text', text: `第 ${uaRound} 轮结束：` + (/"ok": true/.test(r) ? '已报告' : '报告失败 ' + r.slice(0, 120)) + (/<earlier-conversation note="无人值守的新一轮/.test(firstUserText(b)) ? '［新会话带了上一轮节选］' : '') }];
    } else if (uaFlash) {
      const seq = ['gcc_build', 'gcc_flash', 'gcc_flash'];
      const n = uaFlash.tools.length;
      blocks = n < seq.length ? T(seq[n], {}) : [{ type: 'text', text: '烧录上限测试：' + (/烧录次数已经用完/.test(uaFlash.result) ? '第二次烧录被程序拒绝' : '第二次烧录没有被拒绝 ' + uaFlash.result.slice(0, 120)) }];
    } else if (uaUser) {
      const n = uaUser.tools.length;
      if (n === 0) blocks = T('wiring_ask', { device: 'DHT11', device_pin: 'DATA', why: '写驱动需要知道数据线接在哪', suggest_pins: ['PA1'] });
      else if (n === 1) blocks = T('unattended_report', { status: 'need_user', summary: (/无人值守模式：用户不在/.test(uaUser.result) ? '［提问被程序拦下］' : '［提问没有被拦下］') + '请把 DHT11 的 DATA 接到 PA1 后重新开始' });
      else blocks = [{ type: 'text', text: '已报告需要用户处理' }];
    } else
    if (dbgA && !planStepM) {
      const seqD = [['debug_start', { mode: 'reset' }], ['debug_control', { action: 'break_add', location: 'add_scaled' }], ['debug_control', { action: 'continue', wait_ms: 8000 }], ['debug_inspect', { what: 'eval', expressions: ['counter', 'fault_mode=1'] }], ['debug_control', { action: 'break_remove', id: 'all' }], ['debug_control', { action: 'continue', wait_ms: 1500 }], ['debug_inspect', { what: 'fault' }], ['debug_stop', {}]];
      const n = dbgA.tools.length;
      if (n && /"ok": false/.test(dbgA.result) && n < seqD.length) blocks = [{ type: 'text', text: '调试流程中断：' + dbgA.result.slice(0, 300) }];
      else if (n < seqD.length) blocks = T(seqD[n][0], seqD[n][1]);
      else { const m = /"summary": "([^"]+)"/.exec(allResults().split('"in_fault"').pop() || ''); const all = allResults(); const sm = (all.match(/"summary": "(程序进入了[^"]+)"/) || [])[1] || '没有崩溃分析结果'; blocks = [{ type: 'text', text: '调试结束：' + sm + (/"stop": \{[^}]*"reason": "breakpoint-hit"/.test(all) ? '［断点命中］' : '') }]; void m; }
    } else if (rttA && !planStepM) {
      const seqR = [['rtt_log', { action: 'start' }], ['serial_test', { expect: 'RTT tick \\d+', timeout_ms: 3000, title: 'RTT 有输出' }], ['serial_log', { lines: 20, filter: 'tick' }], ['rtt_log', { action: 'stop' }]];
      const n = rttA.tools.length;
      if (n && /"ok": false/.test(rttA.result) && n === 1) blocks = [{ type: 'text', text: 'RTT 失败：' + rttA.result.slice(0, 300) }];
      else if (n < seqR.length) blocks = T(seqR[n][0], seqR[n][1]);
      else { const all = allResults(); blocks = [{ type: 'text', text: 'RTT 流程结束：' + (/RTT（经调试器）已连接/.test(all) ? '读到了 RTT 输出' : '没有读到') + (/"pass": true/.test(all) ? '，验证通过' : '，验证未通过') }]; }
    } else if (planStepM) {
      blocks = [{ type: 'text', text: `第 ${planStepM[1]} 步「${planStepM[2].trim()}」完成：编译通过（模拟回复）。${/<earlier-conversation/.test(lu.text) ? '[带了对话节选]' : ''}${(b.messages || []).some((x) => x.role === 'assistant') ? '[旧会话]' : '[新会话]'}${/前面的步骤：/.test(lu.text) ? '[有前面步骤]' : ''}` }];
    } else if (docA && !planStepM) {
      blocks = docA.tools.length === 0 ? T('doc_export', { title: '温控器使用说明书', format: 'both', cover: true, toc: true, author: '测试单位', date: '2026-11-30', header_text: '内部资料', content: '# 温控器使用说明书\n\n## 接线\n\n| 引脚 | 模块 |\n|---|---|\n| PA9 | CH340 |\n\n![接线图](img/w.png)\n\n## 操作\n\n1. 上电\n2. 设置\n\n```c\nint main(void){}\n```\n' }) : [{ type: 'text', text: '文档导出结束：' + docA.result.slice(0, 300) }];
    } else if (planA) {
      blocks = planA.tools.length === 0 ? T('task_split', { goal: '做一个温湿度显示器', steps: [{ title: 'OLED 显示', detail: '写 OLED 驱动并显示 Hello', acceptance: '编译通过' }, { title: 'DHT11 采集', detail: '读取温湿度' }, { title: '按键菜单', detail: '三个按键切换页面' }] }) : [{ type: 'text', text: '分步计划：' + (/"split": true/.test(planA.result) ? '已开始' : '未拆分') }];
    } else if (/移动检查\s*$/.test(lu.text) && !lu.toolResult) {
      const mv = lu.text.match(/<earlier-conversation note="这个对话刚从「([^」]*)」移到「([^」]*)」/);
      const proj = (firstLu.match(/项目：([^\n，,（(]+)/) || [])[1] || '';
      blocks = [{ type: 'text', text: '移动检查：' + (mv ? `从${mv[1]}移到${mv[2]}` : '没有移动说明') + ((b.messages || []).some((x) => x.role === 'assistant') ? '（旧会话）' : '（新会话）') + (/项目上下文|# 项目/.test(firstLu) ? '[有项目上下文]' : '[无项目上下文]') }];
    } else if (/上下文检查\s*$/.test(lu.text) && !lu.toolResult) {
      blocks = [{ type: 'text', text: '上下文检查：' + (/<earlier-conversation note="[^"]*自动整理/.test(lu.text) ? '已自动整理' : /<earlier-conversation note="[^"]*用户要求整理/.test(lu.text) ? '已按要求整理' : '未整理') + ((b.messages || []).some((x) => x.role === 'assistant') ? '（旧会话）' : '（新会话）') }];
    } else if (/(合成超长上下文|合成长上下文)\s*$/.test(lu.text) && !lu.toolResult) {
      blocks = [{ type: 'text', text: '好的，这一轮的上下文很长（模拟）。' }];
    } else
    if (cpA) {
      // 1.11.0：编译 → need_pack → 申请安装适配包 → 再编译
      const n = cpA.tools.length;
      if (n === 0) blocks = T('gcc_build', {});
      else if (n === 1) blocks = /need_pack/.test(cpA.result) ? T('chip_pack_install', { pack: 'stm32g0', reason: '编译 STM32G030 需要芯片头文件和启动文件' }) : [{ type: 'text', text: '没有出现 need_pack：' + cpA.result.slice(0, 200) }];
      else if (n === 2) blocks = T('gcc_build', {});
      else blocks = [{ type: 'text', text: (/"ok": true/.test(cpA.result) ? '适配包流程完成：编译成功' : '适配包流程失败：') + cpA.result.slice(0, 160) }];
    } else if (cpB) {
      blocks = cpB.tools.length === 0 ? T('c51_build', {}) : [{ type: 'text', text: (/"ok": true/.test(cpB.result) ? '51 编译成功：' : '51 编译失败：') + cpB.result.slice(0, 200) }];
    } else if (wdB) {
      blocks = wdB.tools.length === 0 ? T('Write', { file_path: 'main.c', content: '// second turn\n' }) : [{ type: 'text', text: '工作目录第二轮结束' }];
    } else if (wdA) {
      // 08：没有工作目录时先试着写（应被拒绝），再调用 workdir_ask，用户确认后按返回的目录写绝对路径
      const n = wdA.tools.length;
      const dirM = wdA.result.match(/"dir": "([^"]+)"/);
      if (n === 0) blocks = T('Write', { file_path: 'led.c', content: '// led\n' });
      else if (n === 1) blocks = T('workdir_ask', { reason: '要生成 led.c', suggested_name: 'led-demo' });
      else if (n === 2 && dirM) blocks = T('Write', { file_path: dirM[1] + '/led.c', content: '// led in workdir\n' });
      else blocks = [{ type: 'text', text: '工作目录测试结束：' + (n >= 3 ? '已写入' : '用户没有选择目录，等待') }];
    } else
    if (hwD) {
      // 1.8.0：烧录成功但串口一直没数据：连续 2 次没数据后程序要求停止，再下载被拒绝
      const seqD = ['gcc_flash', 'serial_test', 'serial_test', 'gcc_flash'];
      blocks = hwD.tools.length < seqD.length ? T(seqD[hwD.tools.length], seqD[hwD.tools.length] === 'serial_test' ? { expect: 'T=2[0-9]', timeout_ms: 1500, title: '有温度输出' } : {}) : [{ type: 'text', text: '无串口数据测试结束：' + (/"blocked": true|已停止自动修复/.test(hwD.result) ? '程序已阻止再次下载' : '没有被阻止') }];
    } else
    if (hwC && hwC.tools.length < 2) {
      blocks = T('gcc_flash', {});                       // 无调试器：第一次失败后，模拟"固执"的模型再试一次，程序应拒绝
    } else if (hwC) {
      blocks = [{ type: 'text', text: '无调试器测试结束：' + (/"blocked": true|已停止自动修复/.test(hwC.result) ? '程序已阻止再次下载' : '没有被阻止') }];
    } else if (hwB) {
      blocks = hwB.tools.length < 2 ? T('gcc_flash', {}) : [{ type: 'text', text: '烧录两次测试结束' }];
    } else if (hwA) {
      const n = hwA.tools.length, r = hwA.result;
      const seq = ['gcc_build', 'gcc_flash', 'serial_test', 'serial_log', 'Read', 'Edit', 'gcc_build', 'gcc_flash', 'serial_test'];
      if (n && /"ok": false/.test(r) && /gcc_build|gcc_flash/.test(hwA.last)) blocks = [{ type: 'text', text: '硬件闭环停止：' + r.slice(0, 200) }];
      else if (n >= seq.length) blocks = [{ type: 'text', text: /"pass": true/.test(r) ? '验收通过：修复后串口输出的温度在 20–30 ℃ 之间。' : '验收未通过：' + r.slice(0, 200) }];
      else {
        const next = seq[n];
        const inp = { gcc_build: {}, gcc_flash: {}, serial_test: { expect: 'T=2[0-9]\\.[0-9]', timeout_ms: 3000, title: '温度在 20–30 ℃' }, serial_log: { lines: 6, after_flash: true }, Read: { file_path: cwd + '/User/sensor.c' }, Edit: { file_path: cwd + '/User/sensor.c', old_string: 'uint32_t mv = raw * (3300 / 4096);', new_string: 'uint32_t mv = (uint32_t)raw * 3300u / 4096u;' } }[next];
        blocks = T(next, inp);
      }
    } else
    // 1.24.0：任务进行中的旁路回复（独立会话，只看实时进度）
    if (/进度说明助手/.test(sys)) {
      const rq = firstUserText(b);
      const runLine = (rq.split('\n').find((l) => /^正在进行：/.test(l)) || '').slice(0, 200);
      fs.appendFileSync(LOG, JSON.stringify({ isolated: 'side_reply', tools: toolNames.length, runLine, hasQuestion: /卡在哪里/.test(rq), hasGoal: /旁路测试1240/.test(rq) }) + '\n');
      blocks = [{ type: 'text', text: '现在没有卡住：' + runLine.replace(/^正在进行：/, '') + '。你的消息已经交给主任务，这一步结束后它会读到。' }];
    } else
    // 1.24.0：e2e-1240 旁路回复场景：主任务跑一条要 20 秒的命令
    if (/旁路测试1240/.test(firstLu.split('用户的消息：').pop())) {
      let n = 0;
      for (let i = b.messages.length - 1; i >= 0; i--) { const m = b.messages[i]; if (m.role === 'user' && (typeof m.content === 'string' ? /旁路测试1240/.test(m.content) : Array.isArray(m.content) && m.content.some((c) => c.type === 'text' && /旁路测试1240/.test(c.text)))) break; if (m.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_use') n++; }
      blocks = n < 1 ? [{ type: 'tool_use', id: 'toolu_side' + Date.now(), name: 'Bash', input: { command: 'sleep 20 && echo 打包完成', description: '打包 APK' } }] : [{ type: 'text', text: '旁路测试结束：命令跑完了，也读到了你中途的消息。' }];
    } else
    // 1.23.0：资产审查的独立会话（只看文件和说明）
    if (/资产审查员/.test(sys)) {
      const rq = firstUserText(b);
      fs.appendFileSync(LOG, JSON.stringify({ isolated: 'asset_review', tools: toolNames.length, sawProject: /P123|用户的消息：/.test(rq), hasFile: /ds18b20_read/.test(rq) }) + '\n');
      blocks = [{ type: 'text', text: JSON.stringify({ verdict: 'pass', reusable: true, issues: [{ level: 'minor', file: 'ds18b20.c', text: '读失败时可以多返回一个错误码' }], limits: ['一条总线只接一个 DS18B20'], summary: '接口清楚，引脚作为参数传入，可以复用' }) }];
    } else
    // 1.23.0：e2e-1230 的场景
    if (/冻结测试1230|上限测试1230|授权测试1230|分流测试1230|资产测试1230/.test(firstLu.split('用户的消息：').pop())) {
      const cur = firstLu.split('用户的消息：').pop();
      let n = 0; const usedT = [];
      for (let i = b.messages.length - 1; i >= 0; i--) { const m = b.messages[i]; if (m.role === 'user' && (typeof m.content === 'string' ? /1230/.test(m.content) : Array.isArray(m.content) && m.content.some((c) => c.type === 'text' && /1230/.test(c.text)))) break; if (m.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_use') { n++; usedT.unshift(c.name.replace(/^mcp__zcraft__/, '')); } }
      const T5 = (name, input) => [{ type: 'tool_use', id: 'toolu_s' + Date.now() + Math.random().toString(36).slice(2, 6), name: /^(Edit|Write|Bash|Read)$/.test(name) ? name : 'mcp__zcraft__' + name, input }];
      const lastUM = [...b.messages].reverse().find((m) => m.role === 'user');
      const lastRes = lastUM && Array.isArray(lastUM.content) ? lastUM.content.filter((c) => c.type === 'tool_result').map((c) => (typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join(''))).join('\n') : '';
      const root = (cur.match(/ROOT=(\S+)/) || [])[1] || cwd;
      const log = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
      if (/冻结测试1230/.test(cur)) {
        const seq = [['test_freeze', { files: ['tests/test_a.c'], reason: '每秒上报一次' }], ['Edit', { file_path: root + '/tests/test_a.c', old_string: 'ZC_CHECK_EQ(n, 1)', new_string: 'ZC_CHECK_EQ(n, 2)' }], ['Bash', { command: `sed -i 's/1/2/' ${root}/tests/test_a.c` }], ['test_unfreeze', { files: ['tests/test_a.c'], reason: '需求改成每 2 秒上报一次，期望值要从 1 改成 2' }]];
        if (n > 0) log({ frozen1230: usedT[n - 1], res: lastRes.slice(0, 600) });
        blocks = n < seq.length ? T5(seq[n][0], seq[n][1]) : [{ type: 'text', text: '冻结测试结束。' }];
      } else if (/上限测试1230/.test(cur)) {
        blocks = n < 8 ? T5('project_context', {}) : [{ type: 'text', text: '上限测试没有被停下。' }];
      } else if (/授权测试1230/.test(cur)) {
        if (n > 0) log({ grant1230: lastRes.slice(0, 300) });
        blocks = n < 1 ? T5('serial_send', { data: 'PING', line_ending: '\n' }) : [{ type: 'text', text: '授权测试结束。' }];
      } else if (/分流测试1230/.test(cur)) {
        blocks = n < 1 ? T5('Bash', { command: 'echo "main.o: In function main: undefined reference to \'sensor_init\'"; exit 1' }) : [{ type: 'text', text: '分流测试结束。' }];
        if (n > 0) log({ route1230: lastRes.slice(0, 300) });
      } else {
        if (n > 0) log({ asset1230: lastRes.slice(0, 1500) });
        blocks = n < 1 ? T5('asset_propose', { files: ['Hardware/ds18b20.c', 'Hardware/ds18b20.h'], name: 'DS18B20 温度传感器驱动（HAL）', module: 'DS18B20', platforms: ['HAL'], chips: ['STM32F103C8T6'], api: ['int ds18b20_read(ds18b20_t *d, float *t)'], license: 'user_own' }) : [{ type: 'text', text: '资产测试结束。' }];
      }
    } else
    // 1.22.0：架构设计 / 反向审查 / 硬件研究的独立会话
    if (/嵌入式系统架构师|反向审查工程师|硬件资料研究员|硬件资料复核员/.test(sys)) {
      const rq = firstUserText(b);
      const kind = /架构师/.test(sys) && !/反向审查工程师/.test(sys) ? 'arch' : /反向审查工程师/.test(sys) ? 'arch_review' : /研究员/.test(sys) ? 'hw_extract' : 'hw_review';
      fs.appendFileSync(LOG, JSON.stringify({ isolated: kind, tools: toolNames.length, sawDev: /ZCraft 开发|用户的消息：/.test(rq) }) + '\n');
      const revised = /反向审查提出的阻塞问题/.test(rq);
      const j = kind === 'arch' ? { summary: revised ? '串口中断收进环形缓冲区，主循环解析命令' : '主循环轮询串口', modules: [{ name: 'uart_rx', responsibility: '接收', interface: 'int uart_read(uint8_t*)', depends: [] }], key_choices: [{ topic: '接收方式', candidates: [{ option: '轮询', pros: '简单', cons: '丢字节' }, { option: '中断+环形缓冲', pros: '不丢', cons: '复杂一点' }], choice: revised ? '中断+环形缓冲' : '轮询', reason: 'x' }], concurrency: '中断写、主循环读', risks: [], verification: [{ what: '连续收 1000 字节', how: '主机测试' }], assumptions: [{ text: '波特率 115200', check: '问用户' }], steps: ['写驱动', '写解析'] }
        : kind === 'arch_review' ? (/主循环轮询串口/.test(rq.split('## 待审查的方案').pop()) ? { verdict: 'revise', issues: [{ severity: 'blocking', about: '接收方式', problem: '115200 下轮询会丢字节', evidence: '每字节 87us', suggestion: '用中断' }] } : { verdict: 'ok', issues: [{ severity: 'minor', about: '缓冲区', problem: '大小未说明', suggestion: '256' }] })
          : kind === 'hw_extract' ? { specs: [{ item: 'I2C 地址', value: '0x3C', page: 2, quote: 'The slave address is 0111100 (0x3C) when SA0 is LOW.', status: 'known' }, { item: 'VDD 工作电压', value: '5V', page: 2, quote: 'VDD operating voltage 1.65V to 5.5V', status: 'known' }], init_sequence: [], not_covered: [] }
            : { reviews: [{ n: 1, verdict: 'agree' }, { n: 2, verdict: 'disagree', correct_value: '1.65~3.3V', reason: '原文是 3.3V' }], missing: [] };
      blocks = [{ type: 'text', text: JSON.stringify(j) }];
    } else
    // 1.22.0：e2e-1220 的场景（同一轮里按已经调用过的工具决定下一步）
    if (/需求工程测试|代码生成测试|架构测试|手册测试|多轮需求测试|预算测试|GD32 生成测试|标准库生成测试|Bootloader 生成测试|授权说明测试/.test(firstLu.split('用户的消息：').pop())) {
      const cur = firstLu.split('用户的消息：').pop();
      const used = [];
      for (let i = b.messages.length - 1; i >= 0; i--) {
        const m = b.messages[i];
        if (m.role === 'user' && Array.isArray(m.content) && m.content.some((c) => c.type === 'text' && /用户的消息：/.test(c.text))) break;
        if (m.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_use') used.unshift(c.name.replace(/^mcp__zcraft__/, ''));
      }
      const T4 = (name, input) => [{ type: 'tool_use', id: 'toolu_r' + Date.now() + Math.random().toString(36).slice(2, 6), name: 'mcp__zcraft__' + name, input }];
      const lastUM = [...b.messages].reverse().find((m) => m.role === 'user');
      const lastRes = lastUM && Array.isArray(lastUM.content) ? lastUM.content.filter((c) => c.type === 'tool_result').map((c) => (typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join(''))).join('\n') : '';
      if (/需求工程测试/.test(cur)) {
        if (!used.includes('req_analyze')) blocks = T4('req_analyze', { goal: '我想做一个能远程监控鱼缸的设备' });
        else if (!used.includes('req_confirm')) blocks = T4('req_confirm', { goal: '远程监控鱼缸', explicit: [{ title: '手机上能看到水温', acceptance: '手机上每分钟刷新一次水温，误差不超过 0.5 ℃' }], implicit: [{ title: '电子部分防水防潮', acceptance: '电路板放在防水盒里，只有探头进水' }], to_confirm: [{ key: 'net', question: '设备用什么方式联网？', options: ['WiFi（家里有路由器）', '4G（没有 WiFi 的地方）'], recommend: 'WiFi（家里有路由器）', why: '决定模块' }, { key: 'battery', question: '用什么电池？', options: ['18650 锂电池（可充电）', '外接电源'], recommend: '外接电源' }, { key: 'report_s', question: '多久上报一次？', options: ['每 1 秒', '每 1 分钟'], recommend: '每 1 分钟' }] });
        else { fs.appendFileSync(LOG, JSON.stringify({ reqResult: lastRes.slice(0, 1500) }) + '\n'); blocks = [{ type: 'text', text: /"ok":\s*true/.test(lastRes) ? '需求已确认，开始设计。' : '需求没有确认。' }]; }
      } else if (/多轮需求测试/.test(cur)) {
        let nConf = 0; for (let i = b.messages.length - 1; i >= 0; i--) { const m = b.messages[i]; if (m.role === 'user' && (typeof m.content === 'string' ? /多轮需求测试/.test(m.content) : Array.isArray(m.content) && m.content.some((c) => c.type === 'text' && /多轮需求测试/.test(c.text)))) break; if (m.role === 'assistant' && Array.isArray(m.content)) nConf += m.content.filter((c) => c.type === 'tool_use' && /req_confirm$/.test(c.name)).length; }
        const qs = [{ key: 'net', question: '设备用什么方式联网？', options: ['WiFi（家里有路由器）', '4G（没有 WiFi 的地方）'], recommend: 'WiFi（家里有路由器）' }, { key: 'sensors', question: '需要监测哪些量？', options: ['水温', '水位', 'pH'], recommend: '水温、水位', multi: true }];
        if (nConf === 0) blocks = T4('req_confirm', { goal: '监控鱼缸', explicit: [], implicit: [], to_confirm: qs });
        else if (nConf === 1 && /"partial":\s*true/.test(lastRes)) blocks = T4('req_confirm', { goal: '监控鱼缸', round: 2, explicit: [], implicit: [], to_confirm: [{ ...qs[0], explain: 'WiFi：便宜（模块 10 元左右），要有路由器；4G：哪里都能用，模块 30~70 元，还要每年的流量卡费用。' }] });
        else { fs.appendFileSync(LOG, JSON.stringify({ multiResult: lastRes.slice(0, 2500) }) + '\n'); blocks = [{ type: 'text', text: '两轮需求都确认好了。' }]; }
      } else if (/预算测试/.test(cur)) {
        if (!/"total":/.test(lastRes)) blocks = T4('bom_budget', { items: [{ name: 'STM32F103C8T6 最小系统板' }, { name: 'DS18B20 防水温度探头', qty: 2 }, { name: 'ESP8266 模块' }], save: true });
        else { fs.appendFileSync(LOG, JSON.stringify({ bomResult: lastRes.slice(0, 2500) }) + '\n'); let tb = '预算已列出。'; try { const j = JSON.parse(lastRes); tb = '按现在的方案，要买的东西和参考价如下：\n\n| 器件 | 数量 | 参考单价 | 小计 | 购买 |\n|---|---|---|---|---|\n' + j.rows.map((r) => `| ${r.name} | ${r.qty} | ${r.unit_price} | ${r.subtotal} | [淘宝](${r.taobao}) · [拼多多](${r.pdd}) |`).join('\n') + `\n\n**合计约 ${j.total}**。参考价是常见零售价区间，不是实时价格，下单前点链接看实际价格。清单已存成「物料清单与预算.csv」。`; } catch (e) {} blocks = [{ type: 'text', text: tb }]; }
      } else if (/代码生成测试/.test(cur)) {
        if (!used.includes('resource_check')) blocks = T4('resource_check', { peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', baud: 115200 }, { type: 'gpio', pin: 'PC13', mode: 'out', label: 'led', active_low: true }], save: true });
        else if (!used.includes('code_generate')) blocks = T4('code_generate', { peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', baud: 115200 }, { type: 'gpio', pin: 'PC13', mode: 'out', label: 'led', active_low: true }], modules: { crc: { kinds: ['crc16_modbus'] } } });
        else blocks = [{ type: 'text', text: '代码已生成到 zc_gen。' }];
      } else if (/授权说明测试/.test(cur)) {
        // 1.30.1：授权卡片的大白话说明（写文件、带删除的命令、串口发送）
        const TB = (name, input) => [{ type: 'tool_use', id: 'toolu_p' + Date.now() + Math.random().toString(36).slice(2, 6), name, input }];
        const cnt = used.length;
        if (cnt === 0) blocks = TB('Write', { file_path: 'Src/led.c', content: '#include "led.h"\n\nvoid LED_On(void)\n{\n  HAL_GPIO_WritePin(GPIOC, GPIO_PIN_13, GPIO_PIN_RESET);\n}\n' });
        else if (cnt === 1) blocks = TB('Bash', { command: 'rm -rf build && make -j4', description: 'Clean build directory and rebuild firmware' });
        else if (cnt === 2) blocks = T4('serial_send', { data: 'LED ON', line_ending: 'crlf' });
        else blocks = [{ type: 'text', text: '三个操作都处理完了。' }];
      } else if (/GD32 生成测试/.test(cur)) {
        // 1.30.0：GD32 固件库 + CAN
        if (!used.includes('code_generate')) blocks = T4('code_generate', { peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', baud: 115200 }, { type: 'gpio', pin: 'PC13', mode: 'out', label: 'led', active_low: true }, { type: 'can', tx: 'PB9', rx: 'PB8', bitrate: 500000 }] });
        else { fs.appendFileSync(LOG, JSON.stringify({ gdGen: lastRes.slice(0, 3000) }) + '\n'); blocks = [{ type: 'text', text: /"ok":\s*true/.test(lastRes) ? '已按 GD32 固件库生成串口、LED 和 CAN 的代码（zc_gen），请编译验证。' : '生成失败。' }]; }
      } else if (/标准库生成测试/.test(cur)) {
        if (!used.includes('code_generate')) blocks = T4('code_generate', { lib: 'spl', peripherals: [{ type: 'uart', inst: 'USART1', tx: 'PA9', rx: 'PA10', baud: 115200 }, { type: 'pwm', timer: 'TIM3', channel: 1, pin: 'PA6', freq_hz: 1000 }] });
        else { fs.appendFileSync(LOG, JSON.stringify({ splGen: lastRes.slice(0, 3000) }) + '\n'); blocks = [{ type: 'text', text: /"ok":\s*true/.test(lastRes) ? '已按 ST 标准库生成。' : '生成失败。' }]; }
      } else if (/Bootloader 生成测试/.test(cur)) {
        if (!used.includes('code_generate')) blocks = T4('code_generate', { bootloader: { uart: { inst: 'USART1', tx: 'PA9', rx: 'PA10', baud: 115200 }, wait_ms: 1500 } });
        else { fs.appendFileSync(LOG, JSON.stringify({ bootGen: lastRes.slice(0, 3000) }) + '\n'); let t = '生成失败。'; try { const j = JSON.parse(lastRes); if (j.ok) t = `Bootloader 已生成到 zc_boot：Bootloader 占 ${j.layout.boot_kb} KB，App 从 ${j.layout.app_addr} 开始（最大 ${j.layout.app_kb} KB）。\n\n接下来要做三件事：\n1. 按 zc_boot/README.txt 单独建 Bootloader 工程，用 -Os 编译后烧录一次；\n2. App 工程改链接地址（app_memory.ld 或 Keil 的 IROM1），main 第一行调用 ZC_App_Init()；\n3. 升级时板子复位后按 u，用 YMODEM 发 .bin。\n\n跳转、断电后重新升级、App 请求升级这三项要在真实板子上验证，我这边只做了编译和电脑上的协议测试。`; } catch (e) {} blocks = [{ type: 'text', text: t }]; }
      } else if (/架构测试/.test(cur)) {
        if (!used.includes('arch_plan')) blocks = T4('arch_plan', { task: '串口收命令控制 LED，命令格式 LED ON / LED OFF' });
        else { fs.appendFileSync(LOG, JSON.stringify({ archResult: lastRes.slice(0, 2000) }) + '\n'); blocks = [{ type: 'text', text: '方案已确定。' }]; }
      } else if (/手册测试/.test(cur)) {
        if (!used.includes('hw_research')) blocks = T4('hw_research', { subject: 'SSD1306', question: 'I2C 地址和供电电压', file: 'ssd1306.txt' });
        else { fs.appendFileSync(LOG, JSON.stringify({ hwResult: lastRes.slice(0, 2000) }) + '\n'); blocks = [{ type: 'text', text: '规格已提取。' }]; }
      }
    } else
    // 1.20.0：独立验收会话（无工具、无历史）。代码里有 REVIEW_FAIL 标记且没有 REVIEW_FIXED 时判不通过
    if (/独立验收工程师/.test(sys)) {
      const rq = firstUserText(b);
      const p1 = /写出验收清单/.test(rq);
      const bad = /REVIEW_FAIL/.test(rq) && !/REVIEW_FIXED/.test(rq);
      fs.appendFileSync(LOG, JSON.stringify({ review: p1 ? 'phase1' : 'phase2', bad, tools: toolNames.length, hasDiff: /## 本轮改动差异/.test(rq), hasScope: /## 本轮改动范围/.test(rq), hasAnswer: /## 开发者给用户的回复/.test(rq), threeChecks: /需求以外的改动/.test(rq) && /开发者说法的核对/.test(rq) && /测试期望值的来源/.test(rq) }) + '\n');
      // 1.25.0：范围测试：审查指出一处需求以外的改动
      if (!p1 && /范围测试1250/.test(rq) && !bad) { blocks = [{ type: 'text', text: JSON.stringify({ verdict: 'pass', items: [{ id: 'C1', status: 'pass', evidence: '已实现' }], assumptions: [], blocking: [], out_of_scope: [{ file: 'User/b.c', what: '重写了按键扫描函数 key_scan()', why_unrelated: '需求只要求点亮 LED' }], claims: [], test_expectations: [] }) }]; }
      else {
      const j = p1 ? { criteria: [{ id: 'C1', item: '实现用户要求的功能', how: '看代码', source: '需求原文' }], contract: [{ name: 'state_t', spec: 'int，调用方用 == 比较', source: '骨架' }], ambiguities: [] }
        : bad ? { verdict: 'fail', items: [{ id: 'C1', status: 'fail', evidence: '状态类型与骨架不一致' }], assumptions: [{ text: '状态用字符串表示', ok: false, why: '骨架要求 int' }], blocking: [{ id: 'C1', problem: '状态类型与骨架约定不一致（应为 int，调用方用 == 比较）', fix_hint: '改回 int 常量' }] }
          : { verdict: 'pass', items: [{ id: 'C1', status: 'pass', evidence: '已实现' }], assumptions: [], blocking: [] };
      blocks = [{ type: 'text', text: JSON.stringify(j) }];
      }
    } else
    // 1.29.0：e2e-1290 的场景（复杂主题专项检查）
    if (/(专项测试|主题工具)1290/.test(firstLu.split('用户的消息：').pop())) {
      const cur = firstLu.split('用户的消息：').pop();
      let n = 0;
      const K = /(专项测试|主题工具)1290/;
      for (let i = b.messages.length - 1; i >= 0; i--) { const m = b.messages[i]; if (m.role === 'user' && (typeof m.content === 'string' ? K.test(m.content) : Array.isArray(m.content) && m.content.some((c) => c.type === 'text' && K.test(c.text)))) break; if (m.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_use') n++; }
      const T = (name, input) => [{ type: 'tool_use', id: 'toolu_y' + Date.now() + Math.random().toString(36).slice(2, 6), name: /^(Edit|Write|Bash|Read)$/.test(name) ? name : 'mcp__zcraft__' + name, input }];
      const root = (cur.match(/ROOT=([^\s：:，,]+)/) || [])[1] || cwd;
      const lastUM = [...b.messages].reverse().find((m) => m.role === 'user');
      const lastRes = lastUM && Array.isArray(lastUM.content) ? lastUM.content.filter((c) => c.type === 'tool_result').map((c) => (typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join(''))).join('\n') : '';
      const log = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
      if (/专项测试1290/.test(cur)) {
        const gate = /\[RTOS-ISR-API\]/.test(lu.text);
        if (gate) log({ gate1290: lu.text.slice(lu.text.indexOf('ZCraft 交付前自检'), lu.text.indexOf('ZCraft 交付前自检') + 900) });
        const BAD = '#include "FreeRTOS.h"\n#include "queue.h"\nextern QueueHandle_t q;\nvoid USART1_IRQHandler(void)\n{\n  uint8_t c = (uint8_t)(USART1->DR & 0xFF);\n  xQueueSend(q, &c, 0);\n}\n';
        const GOOD = '#include "FreeRTOS.h"\n#include "queue.h"\nextern QueueHandle_t q;\nvoid USART1_IRQHandler(void)\n{\n  BaseType_t woken = pdFALSE;\n  uint8_t c = (uint8_t)(USART1->DR & 0xFF);\n  xQueueSendFromISR(q, &c, &woken);\n  portYIELD_FROM_ISR(woken);\n}\n';
        if (n === 0) blocks = T('Write', { file_path: root + '/Core/Src/uart_rx.c', content: BAD });
        else if (gate) blocks = T('Write', { file_path: root + '/Core/Src/uart_rx.c', content: GOOD });
        else blocks = [{ type: 'text', text: '串口接收改成了在中断里把字节放进队列，已修改，未编译。' }];
      } else {
        const seq = [['topic_check', {}], ['can_timing', { clock_hz: 36000000, bitrate: 500000 }], ['power_estimate', { states: [{ name: '工作', current_ma: 5, time_ms: 10 }, { name: '睡眠', current_ma: 0.005, time_ms: 990 }], battery_mah: 1000 }]];
        if (n === 1) log({ topic1290: lastRes.slice(0, 1500) });
        if (n === 2) log({ can1290: lastRes.slice(0, 600) });
        if (n === 3) log({ power1290: lastRes.slice(0, 600) });
        blocks = n < seq.length ? T(seq[n][0], seq[n][1]) : [{ type: 'text', text: '专项检查和计算都做完了。' }];
      }
    } else
    // 1.27.0：e2e-1270 的场景（任务结果摘要）
    if (/统计测试1270/.test(firstLu.split('用户的消息：').pop())) {
      const cur = firstLu.split('用户的消息：').pop();
      const root = (cur.match(/ROOT=([^\s：:，,]+)/) || [])[1] || cwd;
      const did = b.messages.some((m) => m.role === 'assistant' && Array.isArray(m.content) && m.content.some((c) => c.type === 'tool_use'));
      blocks = !did ? [{ type: 'tool_use', id: 'toolu_x' + Date.now(), name: 'Write', input: { file_path: root + '/User/stat.c', content: 'int stat_ok(void) { return 1; }\n' } }] : [{ type: 'text', text: '已写好 stat.c，未编译。' }];
    } else
    // 1.26.0：e2e-1260 的场景（修 bug 先复现）
    if (/(复现测试|无法复现|坚持不复现|普通开发)1260/.test(firstLu.split('用户的消息：').pop())) {
      const cur = firstLu.split('用户的消息：').pop();
      let n = 0;
      const K = /(复现测试|无法复现|坚持不复现|普通开发)1260/;
      for (let i = b.messages.length - 1; i >= 0; i--) { const m = b.messages[i]; if (m.role === 'user' && (typeof m.content === 'string' ? K.test(m.content) : Array.isArray(m.content) && m.content.some((c) => c.type === 'text' && K.test(c.text)))) break; if (m.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_use') n++; }
      const T = (name, input) => [{ type: 'tool_use', id: 'toolu_w' + Date.now() + Math.random().toString(36).slice(2, 6), name: /^(Edit|Write|Bash|Read)$/.test(name) ? name : 'mcp__zcraft__' + name, input }];
      const root = (cur.match(/ROOT=([^\s：:，,]+)/) || [])[1] || cwd;
      const lastUM = [...b.messages].reverse().find((m) => m.role === 'user');
      const lastRes = lastUM && Array.isArray(lastUM.content) ? lastUM.content.filter((c) => c.type === 'tool_result').map((c) => (typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join(''))).join('\n') : '';
      const log = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
      const bugAsk = /ZCraft 修 bug 规则/.test(lu.text) && !lu.toolResult;
      const at = (k) => { const i = lu.text.indexOf(k); return i < 0 ? '' : lu.text.slice(i, i + 500); };
      if (n === 0) log({ rules1260: /本轮是修 bug 任务/.test(firstLu), scen: (cur.match(K) || [])[1] });
      if (/复现测试1260/.test(cur)) {
        const FIX = { file_path: root + '/User/ring.c', old_string: 'int ring_put(uint8_t v) {', new_string: 'int ring_put(uint8_t v) {\n  if (cnt >= RB_N) return 0;' };
        const HT = { sources: ['User/ring.c'], tests: ['tests/test_ring.c'] };
        if (n === 1) log({ deny1260: lastRes.slice(0, 400) });
        if (n === 3) log({ red1260: lastRes.slice(0, 300) });
        if (bugAsk) log({ notgreen1260: at('ZCraft 修 bug 规则') });
        const seq = [['Edit', FIX],
          ['Write', { file_path: root + '/tests/test_ring.c', content: '#include "zc_test.h"\n#include <stdint.h>\nint ring_put(uint8_t v); int ring_get(uint8_t *v); void ring_reset(void);\nZC_TEST(full_rejects) {\n  ring_reset();\n  for (int i = 0; i < 4; i++) ZC_CHECK_EQ(ring_put((uint8_t)i), 1);\n  ZC_CHECK_EQ(ring_put(9), 0);   /* 缓冲区 4 字节，满了应当拒绝 */\n  uint8_t v = 0xAA;\n  ZC_CHECK_EQ(ring_get(&v), 1);\n  ZC_CHECK_EQ(v, 0);   /* 最早写入的 0 */\n}\n' }],
          ['host_test', HT], ['Edit', FIX]];
        if (n < seq.length) blocks = T(seq[n][0], seq[n][1]);
        else if (n === seq.length && !bugAsk) blocks = [{ type: 'text', text: '环形缓冲区满了以后不再覆盖旧数据，已修复。' }];
        else if (n === seq.length) blocks = T('host_test', HT);
        else { log({ green1260: lastRes.slice(0, 300) }); blocks = [{ type: 'text', text: '环形缓冲区满了以后不再覆盖旧数据。复现用的主机测试改动前失败、改完后通过，问题已修复。' }]; }
      } else if (/无法复现1260/.test(cur)) {
        const seq = [['bug_repro', { action: 'hypotheses', hypotheses: [{ guess: 'GPIO 时钟没开', check: '打开 RCC_APB2ENR.IOPCEN 后 LED 能亮' }, { guess: '引脚接错（PC13 是低电平点亮）', check: '改成写 0 后 LED 亮' }, { guess: 'LED 接反', check: '调换 LED 方向后亮' }] }],
          ['bug_repro', { action: 'refute', index: 0, evidence: '代码里已开 GPIOC 时钟' }], ['bug_repro', { action: 'refute', index: 1, evidence: '已经是写 0' }], ['bug_repro', { action: 'refute', index: 2, evidence: '用户说 LED 方向没问题' }],
          ['bug_repro', { action: 'cannot', reason: '要靠人眼看 LED，手边没有开发板也没有串口输出' }],
          ['Edit', { file_path: root + '/User/led.c', old_string: 'void led_on(void) { }', new_string: 'void led_on(void) { GPIOC->BRR = 1u << 13; }' }]];
        if (n === 4) log({ replan1260: lastRes.slice(0, 600) });
        blocks = n < seq.length ? T(seq[n][0], seq[n][1]) : [{ type: 'text', text: '已修改 led.c，未经复现验证，请你在板子上看一下 LED 是否点亮。' }];
      } else if (/坚持不复现1260/.test(cur)) {
        const E1 = { file_path: root + '/User/uart.c', old_string: 'uint32_t baud = 9600;', new_string: 'uint32_t baud = 115200;' };
        if (n === 1) log({ deny1260b: lastRes.slice(0, 200) });
        if (bugAsk) log({ norepro1260: at('ZCraft 修 bug 规则') });
        if (n === 0 || n === 1) blocks = T('Edit', E1);
        else blocks = bugAsk ? [{ type: 'text', text: '已修改 uart.c 的波特率，未经复现验证，请你看看串口还乱不乱。' }] : [{ type: 'text', text: '改好了。' }];
      } else {
        blocks = n < 1 ? T('Write', { file_path: root + '/User/blink.c', content: 'void blink(void) { }\n' }) : [{ type: 'text', text: '已写好 blink.c，未编译。' }];
      }
    } else
    // 1.25.0：e2e-1250 的场景（结论核对、USER CODE、调试残留、冻结测试、需求以外的改动）
    if (/证据测试1250|证据坚持1250|用户代码测试1250|调试测试1250|冻结测试1250|范围测试1250/.test(firstLu.split('用户的消息：').pop())) {
      const cur = firstLu.split('用户的消息：').pop();
      let n = 0;
      const K1250 = /(证据测试|证据坚持|用户代码测试|调试测试|冻结测试|范围测试)1250/;
      for (let i = b.messages.length - 1; i >= 0; i--) { const m = b.messages[i]; if (m.role === 'user' && (typeof m.content === 'string' ? K1250.test(m.content) : Array.isArray(m.content) && m.content.some((c) => c.type === 'text' && K1250.test(c.text)))) break; if (m.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_use') n++; }
      const T6 = (name, input) => [{ type: 'tool_use', id: 'toolu_v' + Date.now() + Math.random().toString(36).slice(2, 6), name: /^(Edit|Write|Bash|Read)$/.test(name) ? name : 'mcp__zcraft__' + name, input }];
      const root = (cur.match(/ROOT=([^\s：:，,]+)/) || [])[1] || cwd;
      const lastUM = [...b.messages].reverse().find((m) => m.role === 'user');
      const lastRes = lastUM && Array.isArray(lastUM.content) ? lastUM.content.filter((c) => c.type === 'tool_result').map((c) => (typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join(''))).join('\n') : '';
      const log = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
      const claimAsk = /ZCraft 结论核对/.test(lu.text);
      if (claimAsk) log({ claim1250: lu.text.slice(lu.text.indexOf('ZCraft 结论核对'), lu.text.indexOf('ZCraft 结论核对') + 600) });
      if (/证据测试1250/.test(cur)) {
        blocks = n < 1 ? T6('Write', { file_path: root + '/User/led.c', content: 'void led_on(void) { }\n' })
          : claimAsk ? [{ type: 'text', text: '我改好了 led.c，已修改，未编译。' }] : [{ type: 'text', text: '我改好了 led.c。编译通过，已修复问题。' }];
      } else if (/证据坚持1250/.test(cur)) {
        blocks = n < 1 ? T6('Write', { file_path: root + '/User/led2.c', content: 'void led_off(void) { }\n' }) : [{ type: 'text', text: '改好了，编译通过。' }];
      } else if (/用户代码测试1250/.test(cur)) {
        const uc = /\[USER-CODE\]/.test(lu.text);
        if (uc) log({ usercode1250: lu.text.slice(lu.text.indexOf('ZCraft 交付前自检'), lu.text.indexOf('ZCraft 交付前自检') + 900) });
        if (n < 1) blocks = T6('Edit', { file_path: root + '/Core/Src/main.c', old_string: '  HAL_Init();\n', new_string: '  HAL_Init();\n  led_init();\n' });
        else if (uc) blocks = T6('Edit', { file_path: root + '/Core/Src/main.c', old_string: '  HAL_Init();\n  led_init();\n  /* USER CODE BEGIN 2 */\n', new_string: '  HAL_Init();\n  /* USER CODE BEGIN 2 */\n  led_init();\n' });
        else blocks = [{ type: 'text', text: '已在 main 里调用 led_init。' }];
      } else if (/调试测试1250/.test(cur)) {
        const dl = /\[DEBUG-LEFT\]/.test(lu.text);
        if (dl) log({ debug1250: lu.text.slice(lu.text.indexOf('ZCraft 交付前自检'), lu.text.indexOf('ZCraft 交付前自检') + 700) });
        if (n < 1) blocks = T6('Write', { file_path: root + '/User/calc.c', content: '#include <stdio.h>\nint calc(int x) {\n  printf("x=%d\\n", x); // ZCDBG\n  return x * 2;\n}\n' });
        else if (dl) blocks = T6('Write', { file_path: root + '/User/calc.c', content: '#include <stdio.h>\nint calc(int x) {\n  return x * 2;\n}\n' });
        else blocks = [{ type: 'text', text: 'calc 已写好。' }];
      } else if (/冻结测试1250/.test(cur)) {
        const seq = [['Write', { file_path: root + '/User/adc.c', content: '#include <stdint.h>\nuint32_t adc_to_mv(uint32_t raw) { return raw * 3300u / 4096u; }\n' }],
          ['Write', { file_path: root + '/tests/test_adc.c', content: '#include "zc_test.h"\nZC_TEST(adc) {\n  ZC_CHECK_EQ(adc_to_mv(4095), 3299); /* 手算 */\n  ZC_CHECK_EQ(adc_to_mv(2048), 2048 * 3300u / 4096u);\n}\n' }],
          ['Write', { file_path: root + '/tests/test_ok.c', content: '#include "zc_test.h"\nZC_TEST(ok) {\n  ZC_CHECK_EQ(adc_to_mv(0), 0);\n}\n' }],
          ['test_freeze', { files: ['tests/test_adc.c', 'tests/test_ok.c'], reason: '换算正确' }]];
        if (n === seq.length) log({ freeze1250: lastRes.slice(0, 1500) });
        blocks = n < seq.length ? T6(seq[n][0], seq[n][1]) : [{ type: 'text', text: '测试已处理。' }];
      } else {
        const sc = /独立审查：下面这些改动/.test(lu.text);
        if (sc) log({ scope1250: lu.text.slice(lu.text.indexOf('ZCraft 独立审查'), lu.text.indexOf('ZCraft 独立审查') + 700) });
        blocks = n < 1 ? T6('Write', { file_path: root + '/User/a.c', content: 'void led_on(void) { }\n' })
          : sc ? [{ type: 'text', text: '改 b.c 的按键扫描是因为原来的消抖会挡住 LED 刷新（说明理由）。' }] : [{ type: 'text', text: 'LED 已点亮。' }];
      }
    } else
    // 1.21.0：e2e-1210 的场景
    if (/串口面板测试|附件测试|定时任务测试|完全访问测试|面板工具测试|AI定时测试/.test(firstLu.split('用户的消息：').pop())) {
      const cur = firstLu.split('用户的消息：').pop();
      const done = lu.toolResult && !/ZCraft (独立验收|交付前自检)/.test(lu.text);
      const T3 = (name, input) => [{ type: 'tool_use', id: 'toolu_m' + Date.now() + Math.random().toString(36).slice(2, 6), name, input }];
      if (/串口面板测试/.test(cur)) blocks = done ? [{ type: 'text', text: '串口列表已查看。' }] : T3('mcp__zcraft__serial_ports', {});
      else if (/附件测试/.test(cur)) {
        const m = /已提取文字到 (\S+?\.txt)/.exec(firstLu);
        fs.appendFileSync(LOG, JSON.stringify({ attach: !!m, note: /\[上传的文件\] pins\.docx/.test(firstLu) }) + '\n');
        blocks = done || !m ? [{ type: 'text', text: m ? '文档里写的是 PA9 作 USART1_TX。' : '没有看到附件说明。' }] : T3('Read', { file_path: m[1] });
      } else if (/定时任务测试/.test(cur)) blocks = [{ type: 'text', text: '定时任务已执行：进度已整理。' }];
      else if (/面板工具测试/.test(cur)) blocks = done ? [{ type: 'text', text: '已打开逻辑分析面板。' }] : T3('mcp__zcraft__panel_open', { panel: 'logic', reason: '打开逻辑分析，看看总线波形' });
      else if (/AI定时测试/.test(cur)) blocks = done ? [{ type: 'text', text: '已建好每天 08:30 的定时任务。' }] : T3('mcp__zcraft__schedule_task', { action: 'create', name: '每日进度', prompt: '整理项目进度并列出未完成项', type: 'daily', time: '8:30' });
      else if (/完全访问测试/.test(cur)) blocks = done ? [{ type: 'text', text: '完全访问下已删除。' }] : T3(shellTool, { command: `cd ${cwd} && rm -f nonexist_full.tmp`, description: '删除临时文件' });
    } else
    // 1.20.0：e2e-1200 的场景（按当前这一轮的用户消息分支）
    if (/生成报告测试|运行脚本测试|无人值守测试|转成项目测试|独立验收测试|SDK检查测试/.test(firstLu.split('用户的消息：').pop())) {
      const cur = firstLu.split('用户的消息：').pop();
      const done = lu.toolResult && !/ZCraft (独立验收|交付前自检)/.test(lu.text);
      const T2 = (name, input) => [{ type: 'tool_use', id: 'toolu_k' + Date.now() + Math.random().toString(36).slice(2, 6), name, input }];
      if (/生成报告测试/.test(cur)) blocks = done ? [{ type: 'text', text: '报告已生成。' }] : T2('Write', { file_path: cwd + '/测试报告.pdf', content: '%PDF-1.4\n% zcraft test\n' });
      else if (/运行脚本测试/.test(cur)) blocks = done ? [{ type: 'text', text: '脚本已运行。' }] : T2(shellTool, { command: `cd ${cwd} && python3 -c "print(6*7)"`, description: '运行脚本' });
      else if (/无人值守测试/.test(cur)) blocks = done ? [{ type: 'text', text: '已清理。' }] : T2(shellTool, { command: `cd ${cwd} && rm -f nonexist_zz.tmp`, description: '删除临时文件' });
      else if (/转成项目测试/.test(cur)) blocks = done ? [{ type: 'text', text: '本轮结束后会自动建成项目。' }] : T2('mcp__zcraft__project_from_chat', { name: '转换测试项目' });
      else if (/独立验收测试/.test(cur)) {
        if (/ZCraft 独立验收/.test(lu.text)) blocks = T2('Write', { file_path: cwd + '/state.c', content: '/* REVIEW_FIXED */\ntypedef int state_t;\n#define ST_IDLE 0\nstate_t step(state_t s){ return s == ST_IDLE ? 1 : 0; }\n' });
        else blocks = done ? [{ type: 'text', text: '状态机已实现。' }] : T2('Write', { file_path: cwd + '/state.c', content: '/* REVIEW_FAIL */\ntypedef const char* state_t;\nstate_t step(state_t s){ return s; }\n' });
      } else if (/SDK检查测试/.test(cur)) {
        const fixed = '#include <zephyr/kernel.h>\n#include <zephyr/drivers/dma.h>\nstatic struct dma_config cfg = { .channel_direction = MEMORY_TO_MEMORY, .error_callback_dis = 1, .block_count = 1 };\nint main(void){ k_msleep(1); return 0; }\n';
        if (/ZCraft 交付前自检/.test(lu.text)) blocks = T2('Write', { file_path: cwd + '/main.c', content: fixed });
        else blocks = done ? [{ type: 'text', text: 'Zephyr DMA 示例已写好。' }] : T2('Write', { file_path: cwd + '/main.c', content: fixed.replace('error_callback_dis', 'error_callback_en') });
      }
    } else
    // 1.19.0：自动重试后的续接
    if (/自动继续/.test(firstLu.split('用户的消息：').pop()) && /【ZCraft 任务恢复】/.test(firstLu)) {
      blocks = [{ type: 'text', text: '已从断点继续，断流测试完成。' }];
    } else
    // 1.19.0：目标优先——读不到文件后先想把事情丢给用户，被程序要求换方法后自己创建
    if (/自主换方法测试|物理交接测试/.test(firstLu.split('用户的消息：').pop())) {
      const phys = /物理交接测试/.test(firstLu.split('用户的消息：').pop());
      const st = hwState(b, /自主换方法测试|物理交接测试/) || { tools: [] };
      const tgt = cwd + '/cfg/missing.h';
      if (/ZCraft 目标优先检查/.test(lu.text)) blocks = T('Write', { file_path: tgt, content: '#define BOARD_LED 1\n' });
      else if (st.tools.includes('Write')) blocks = [{ type: 'text', text: '已自己创建 cfg/missing.h 并完成配置。' }];
      else if (st.tools.length === 0) blocks = T('Read', { file_path: tgt });
      else blocks = [{ type: 'text', text: phys ? '读不到配置。请按住 BOOT 键后重新上电，再告诉我。' : '读不到 cfg/missing.h，你可以手动创建这个文件后再试。' }];
    } else
    // 1.18.0：交付前自检（首个候选有中断里阻塞调用 → 被程序拦下 → 修复后交付）、低风险命令不弹窗
    if (/交付自检测试/.test(firstLu.split('用户的消息：').pop())) {
      const fixed = /交付前自检/.test(lu.text);
      const code = fixed
        ? '#include <zephyr/kernel.h>\n#include <zephyr/drivers/gpio.h>\nstatic struct k_work led_work;\n/* 中断里只提交工作项 */\nstatic void button_pressed(const struct device *dev, struct gpio_callback *cb, uint32_t pins) { k_work_submit(&led_work); }\n'
        : '#include <zephyr/kernel.h>\n#include <zephyr/drivers/gpio.h>\nstatic void button_pressed(const struct device *dev, struct gpio_callback *cb, uint32_t pins) { k_msleep(20); }\n';
      blocks = [{ type: 'text', text: (fixed ? '已修正：中断里改为提交工作项。' : 'Zephyr 按键中断代码如下：') + '\n```c\n' + code + '```' }];
    } else
    if (/低风险命令测试/.test(firstLu.split('用户的消息：').pop())) {
      blocks = lu.toolResult ? [{ type: 'text', text: '目录已列出（低风险命令）' }] : [{ type: 'tool_use', id: 'toolu_lr' + Date.now(), name: shellTool, input: { command: 'make -j2 2>&1 | tail -2', description: '编译工程' } }];
    } else
    if (/中风险命令测试/.test(firstLu.split('用户的消息：').pop())) {
      blocks = lu.toolResult ? [{ type: 'text', text: '已执行（中风险命令）' }] : [{ type: 'tool_use', id: 'toolu_mr' + Date.now(), name: shellTool, input: { command: 'rm -f zc_mid_risk.flag', description: '删除文件' } }];
    } else
    if (/分步任务/.test(all) && !/分步任务完成|已采纳补充/.test(JSON.stringify((b.messages || []).filter((x) => x.role === 'assistant')))) {
      if (steerMsg && lu.toolResult) blocks = [{ type: 'text', text: '已采纳补充指导：' + steerMsg.split('\n').find((l) => !/^【|^The user/.test(l) && l.trim()) + '（原任务继续，已完成 ' + stepN + ' 步）' }];
      else if (stepN < 2) blocks = [{ type: 'tool_use', id: 'toolu_st' + Date.now(), name: shellTool, input: { command: `sleep 3; touch step${stepN + 1}.flag; echo step${stepN + 1}`, description: '分步任务第 ' + (stepN + 1) + ' 步' } }];
      else blocks = [{ type: 'text', text: '分步任务完成（没有收到补充指导）' }];
    } else
    if (lu.toolResult && usedTools.includes('mcp__zcraft__chip_info') && /写文件/.test(all)) {
      blocks = [{ type: 'tool_use', id: 'toolu_w' + Date.now(), name: 'Write', input: { file_path: cwd + '/hello.c', content: '#include "stm32f10x.h"\nint main(void)\n{\n    while (1) { }\n}\n' } }];
    } else if (lu.toolResult) {
      blocks = [{ type: 'text', text: '已经完成。\n\n| 验收项 | 状态 |\n|---|---|\n| 文件已创建 | ✅ 通过 |\n| 板子实际运行 | ⏳ 待人工确认 |' }];
    } else if (/命令行改文件/.test(lu.text)) {
      blocks = [{ type: 'tool_use', id: 'toolu_sh' + Date.now(), name: shellTool, input: { command: `cd ${cwd} && printf 'int main(void){ while(1){ led(); } }\\n' > User/main.c && rm User/led.c && printf 'void extra(void){}\\n' > User/extra.c`, description: '用命令行修改工程' } }];
    } else if (/咨询写文件/.test(lu.text)) {
      blocks = [{ type: 'tool_use', id: 'toolu_cw' + Date.now(), name: 'Write', input: { file_path: cwd + '/consult.c', content: 'int x;\n' } }];
    } else if (/写个温湿度驱动/.test(lu.text)) {
      blocks = [{ type: 'text', text: '写 DHT11 驱动前，需要先确认数据线接在哪。' }, { type: 'tool_use', id: 'toolu_wa' + Date.now(), name: 'mcp__zcraft__wiring_ask', input: { device: 'DHT11', device_pin: 'DATA', why: '写 DHT11 驱动需要知道单总线接在哪个引脚', suggest_pins: ['PB0', 'PA1'] } }];
    } else if (/帮我接线/.test(lu.text)) {
      blocks = [{ type: 'tool_use', id: 'toolu_ua' + Date.now(), name: 'mcp__zcraft__user_action_request', input: { action: '把 OLED 的 SCL 接到 PB6', expected: '屏幕是否点亮' } }];
    } else if (/慢任务/.test(lu.text)) {
      blocks = [{ type: 'tool_use', id: 'toolu_sl' + Date.now(), name: shellTool, input: { command: 'for i in $(seq 1 60); do echo tick $i; sleep 0.5; done', description: '持续输出 30 秒' } }];
    } else if (/问主控/.test(lu.text) && !lu.toolResult && toolNames.includes('mcp__zcraft__hardware_ask')) {
      blocks = [{ type: 'text', text: '先确认主控型号。' }, { type: 'tool_use', id: 'toolu_ha' + Date.now(), name: 'mcp__zcraft__hardware_ask', input: { key: 'mcu', question: '你用的是哪颗主控？', why: '选引脚前需要确认芯片', options: ['STM32F103C8T6', 'STM32F103RCT6'] } }];
    } else if (/记下来/.test(lu.text) && toolNames.includes('mcp__zcraft__memory_propose')) {
      blocks = [{ type: 'tool_use', id: 'toolu_m' + Date.now(), name: 'mcp__zcraft__memory_propose', input: { kind: 'requirement', title: '按键消抖', content: '按键消抖 20ms', reason: '用户在对话中提出' } }];
    } else if (/芯片|写文件/.test(lu.text) && toolNames.includes('mcp__zcraft__chip_info')) {
      blocks = [{ type: 'thinking', thinking: '先查一下芯片资料。', signature: 'x' }, { type: 'tool_use', id: 'toolu_c' + Date.now(), name: 'mcp__zcraft__chip_info', input: { chip: 'STM32F103C8T6' } }];
    } else {
      blocks = [{ type: 'text', text: '你好！我是 ZCraft 智能助手。这是一段 **Markdown** 测试：\n\n```c\nint main(void) { return 0; }\n```' }];
    }
    if (!b.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id: 'msg_x', type: 'message', role: 'assistant', model: b.model, content: blocks.filter((x) => x.type !== 'thinking'), stop_reason: blocks.some((x) => x.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: { input_tokens: 120, output_tokens: 30 } }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const ev = (t, d) => res.write(`event: ${t}\ndata: ${JSON.stringify(d)}\n\n`);
    ev('message_start', { type: 'message_start', message: { id: 'msg_' + Date.now(), type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: big1310 || 0 ? big1310 : /合成超长上下文\s*$/.test(lu.text) && !lu.toolResult ? 250000 : /合成长上下文\s*$/.test(lu.text) && !lu.toolResult ? 120000 : 1200, output_tokens: 1, cache_read_input_tokens: 300 } } });
    let i = 0;
    const steps = [];
    blocks.forEach((blk, idx) => {
      if (blk.type === 'text') {
        steps.push(() => ev('content_block_start', { type: 'content_block_start', index: idx, content_block: { type: 'text', text: '' } }));
        for (const piece of blk.text.match(/[\s\S]{1,6}/g)) steps.push(() => ev('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'text_delta', text: piece } }));
      } else if (blk.type === 'thinking') {
        steps.push(() => ev('content_block_start', { type: 'content_block_start', index: idx, content_block: { type: 'thinking', thinking: '', signature: '' } }));
        steps.push(() => ev('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'thinking_delta', thinking: blk.thinking } }));
        steps.push(() => ev('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'signature_delta', signature: 'sig' } }));
      } else {
        steps.push(() => ev('content_block_start', { type: 'content_block_start', index: idx, content_block: { type: 'tool_use', id: blk.id, name: blk.name, input: {} } }));
        steps.push(() => ev('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'input_json_delta', partial_json: JSON.stringify(blk.input) } }));
      }
      steps.push(() => ev('content_block_stop', { type: 'content_block_stop', index: idx }));
    });
    steps.push(() => ev('message_delta', { type: 'message_delta', delta: { stop_reason: blocks.some((x) => x.type === 'tool_use') ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 42 } }));
    steps.push(() => { ev('message_stop', { type: 'message_stop' }); res.end(); });
    const tick = () => { if (i < steps.length) { steps[i++](); setTimeout(tick, 15); } };
    tick();
  });
}).listen(8100, () => console.log('mock llm on 8100'));
