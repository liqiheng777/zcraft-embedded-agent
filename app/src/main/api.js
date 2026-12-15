'use strict';
/**
 * Open-source edition: there is no ZCraft server.
 *
 * This module keeps the small interface the rest of the app uses for "configuration" and "image reading",
 * implemented entirely locally:
 *   - refreshConfig(): the AI endpoint configuration from Settings (localcfg.js);
 *   - vision():        reads an image with the user's own model endpoint (used for importing scanned manual pages
 *                      and wiring photos outside a chat turn; inside a chat, images go to the model directly).
 * Nothing in this module contacts any host other than the AI endpoint the user configured.
 */
const localcfg = require('./localcfg');

class ApiError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function refreshConfig() {
  return localcfg.build({ strict: true });
}

const VISION_PROMPT = {
  ocr: '把这张图片里的文字完整转写出来，保留表格结构（用 Markdown 表格）、寄存器名、地址和数值，不要总结、不要补充。',
  wiring: '这是一张电路接线照片或接线图。逐条列出能看清的连接：哪个器件的哪个引脚接到哪里（例如"OLED SDA → PB7"），看不清的标注"看不清"，不要猜。',
  chat: '描述这张图片里与嵌入式开发相关的内容：器件、接线、屏幕文字、波形、报错信息。',
};

/** Read an image with the configured model (data URL in, text out) */
async function vision(dataUrl, purpose = 'chat', context = '') {
  const m = /^data:(image\/(png|jpe?g|gif|webp));base64,(.+)$/i.exec(String(dataUrl || ''));
  if (!m) throw new ApiError('bad_image', '图片格式不支持，请使用 PNG / JPG / WEBP', 400);
  const cfg = localcfg.build({ strict: true });
  if (!cfg.native_images) throw new ApiError('vision_disabled', '当前 AI 接口没有开启图片识别（设置 → AI 接口）', 400);
  const prompt = (VISION_PROMPT[purpose] || VISION_PROMPT.chat) + (context ? `\n\n背景：${String(context).slice(0, 2000)}` : '');
  const r = await localcfg.message({
    cfg,
    maxTokens: 4096,
    system: `You are ZCraft's image reader (purpose: ${purpose}). Answer only with what the image shows.`,
    content: [{ type: 'text', text: prompt }, { type: 'image', source: { type: 'base64', media_type: m[1].toLowerCase().replace('jpg', 'jpeg'), data: m[3] } }],
  });
  return { text: r.text, usage: r.usage, model: r.model };
}

module.exports = { ApiError, refreshConfig, vision };
