'use strict';
/**
 * 1.16.0："转为项目"提示。
 * 不属于项目的对话里，AI 真正开始做硬件开发时（编译、烧录、问接线、写工程代码，或用户说出了具体的芯片型号），
 * 在这一轮回复下面提示一次：建成项目后 AI 会记住芯片、接线和进度，还能直接编译烧录。一键转为项目：
 * AI 起项目名（用户之后可以在项目设置里改），芯片型号从对话里取，项目文件夹用这个对话已确认的工作目录，没有时在默认位置新建。
 * 同一个对话只提示一次；"以后再说"后不再出现；"不再提示"全局关闭（设置里可以重新打开）。
 */

/** 这些工具说明 AI 在做具体的硬件开发 */
const HW_TOOLS = /^mcp__zcraft__(gcc_build|keil_build|c51_build|arduino_build|gcc_flash|keil_flash|c51_flash|arduino_upload|serial_send|serial_test|wiring_ask|hardware_ask|register_snapshot|debug_start|la_capture|driver_install|example_start)$/;
const CODE_FILE = /\.(c|h|cpp|hpp|ino|s|asm|uvprojx|ioc)$/i;

/** 对话里出现的芯片 / 板子型号（取最后一次提到的完整型号） */
const CHIP_RES = [
  /\b(STM32[A-Z]\d{3}[A-Z0-9]{2,6})\b/gi,
  /\b(GD32[A-Z]\d{3}[A-Z0-9]{2,5})\b/gi,
  /\b(CH32V\d{3}[A-Z0-9]{0,5})\b/gi,
  /\b(STC(?:89|90|11|12|15|8)[A-Z0-9]{2,10})\b/gi,
  /\b(AT89[A-Z]?\d{2}[A-Z0-9]*)\b/gi,
  /\b(ATmega\d{2,4}[A-Z]{0,2})\b/gi,
  /\b(ESP32(?:-[A-Z0-9]{2,4})?)\b/gi,
  /\b(ESP8266)\b/gi,
];
const BOARDS = [[/arduino\s*uno|arduino\s*nano|uno\s*开发板/i, 'ATmega328P'], [/arduino\s*mega/i, 'ATmega2560'], [/蓝色小板|blue\s*pill|最小系统板.*f103/i, 'STM32F103C8T6']];

function findMcu(texts) {
  let best = null;
  texts.forEach((t, i) => {
    const s = String(t || '');
    for (const re of CHIP_RES) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(s))) {
        const v = m[1].toUpperCase().replace(/^ATMEGA/, 'ATmega');
        if (!best || i > best.i || (i === best.i && m.index >= best.at) || (v.startsWith(best.v) && v.length > best.v.length)) best = { v, i, at: m.index };
      }
    }
    for (const [re, v] of BOARDS) if (re.test(s) && (!best || i > best.i)) best = { v, i, at: 0 };
  });
  return best ? best.v : '';
}

/** 这一轮是否该提示，以及原因 */
function shouldNudge(chat, turn, settings) {
  if (!chat || chat.projectId) return null;
  if (settings && settings.projectNudgeOff) return null;
  if (chat.projectNudge) return null;                     // 每个对话只提示一次
  if (!turn || turn.status !== 'done') return null;
  const tools = turn.tools || [];
  const hw = tools.find((t) => HW_TOOLS.test(t.name));
  const code = tools.find((t) => /^(Write|Edit|MultiEdit)$/.test(t.name) && CODE_FILE.test(String(t.file || '')));
  const texts = (chat.messages || []).filter((m) => m.role === 'user').map((m) => m.text || '');
  const mcu = findMcu(texts);
  let reason = '';
  if (hw) reason = { gcc_build: '编译', keil_build: '编译', c51_build: '编译', arduino_build: '编译', wiring_ask: '确认接线', hardware_ask: '确认硬件' }[hw.name.replace('mcp__zcraft__', '')] || '操作硬件';
  else if (code) reason = '编写工程代码';
  else if (mcu && (chat.messages || []).filter((m) => m.role === 'user').length >= 2) reason = `开发 ${mcu}`;   // 只说了型号的，等到第二轮再提示，避免一问一答的咨询也被打扰
  if (!reason) return null;
  return { reason, mcu };
}

/** 项目名：去掉文件名里不能用的字符，最长 24 个字 */
function safeName(s) {
  const t = String(s || '').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/^[\s.]+|[\s.]+$/g, '').replace(/\s+/g, ' ');
  return Array.from(t).slice(0, 24).join('').trim();
}

/** AI 起名失败时的兜底：对话标题 + 芯片 */
function fallbackName(chat, mcu) {
  const title = safeName(String(chat.title || '').replace(/^【[^】]*】/, '').replace(/^(帮我|请|用|我想|我要|怎么)+/, ''));
  if (title && title !== '新对话') return safeName(title.slice(0, 16));
  return safeName(mcu ? mcu + ' 项目' : '新项目');
}

/** 给模型的起名提示（只要 JSON） */
function namingPrompt(chat, mcu) {
  const lines = (chat.messages || []).filter((m) => m.role === 'user').slice(0, 6).map((m) => '用户：' + String(m.text || '').slice(0, 300));
  return `下面是一段嵌入式开发对话里用户说的话。请为它起一个简短的项目名（中文为主，4–12 个字，像"温湿度监测器""智能小车电机控制"，不要带"项目"两个字，不要带标点和引号），`
    + `再用一句话概括项目目标（30 字以内），并给出主控芯片型号（对话里没说就留空，不要猜）。只输出 JSON：{"name":"","goal":"","mcu":""}\n\n${mcu ? '对话里出现的型号：' + mcu + '\n' : ''}${lines.join('\n')}`;
}

function parseNaming(txt) {
  const m = /\{[\s\S]*\}/.exec(String(txt || ''));
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const name = safeName(String(j.name || '').replace(/项目$/, ''));
    if (!name) return null;
    return { name, goal: String(j.goal || '').trim().slice(0, 80), mcu: String(j.mcu || '').trim().slice(0, 40) };
  } catch { return null; }
}

module.exports = { HW_TOOLS, findMcu, shouldNudge, safeName, fallbackName, namingPrompt, parseNaming };
