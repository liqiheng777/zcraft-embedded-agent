'use strict';
/**
 * 1.20.0：交付前对照原始材料查遗漏。
 * 典型问题：让 AI 把一批真题整理成 PDF，原材料里有配图，生成的 PDF 只有文字。
 * 做法：本轮生成了文档（PDF / Word / PPT），而工作目录里原本就有图片（本轮之前就存在的、不是 AI 生成的），
 * 但生成的文档里一张图片都没有 → 提醒 AI 核对是否漏了图片（只提醒一次；确实不需要图片时在结论里说明即可）。
 */
const fs = require('fs');
const path = require('path');

const IMG = /\.(png|jpe?g|gif|bmp|webp|tiff?)$/i;
const DOC = /\.(pdf|docx|pptx)$/i;

function imagesIn(file) {
  try {
    if (/\.pdf$/i.test(file)) {
      const buf = fs.readFileSync(file);
      const s = buf.toString('latin1');
      return (s.match(/\/Subtype\s*\/Image/g) || []).length;
    }
    const AdmZip = require('adm-zip');
    const z = new AdmZip(file);
    return z.getEntries().filter((e) => /^(word|ppt)\/media\//.test(e.entryName)).length;
  } catch { return -1; }   // 读不了：不判断
}

/**
 * check({ before: wssnap 快照, root, created: [相对路径], requirement })
 * → null 或 { doc, sourceImages, prompt }
 */
function check({ before, root, created = [], requirement = '' }) {
  if (!before || !root) return null;
  if (/不要图|不需要图|纯文字|只要文字|text only/i.test(requirement)) return null;
  const docs = created.filter((r) => DOC.test(r));
  if (!docs.length) return null;
  const srcImgs = [...before.files.keys()].filter((r) => IMG.test(r));
  if (!srcImgs.length) return null;
  for (const d of docs) {
    const n = imagesIn(path.join(root, d));
    if (n === 0) {
      return {
        doc: d, sourceImages: srcImgs.length,
        prompt: `ZCraft 交付前核对：工作目录里原本有 ${srcImgs.length} 张图片（例如 ${srcImgs.slice(0, 3).join('、')}），但你生成的 ${d} 里一张图片都没有。请核对原始材料：如果题目、说明或数据里有配图（题图、电路图、表格截图等），应该一并放进文档；确认确实不需要图片时，在结论里用一句话说明原因即可。`,
      };
    }
  }
  return null;
}

module.exports = { check, imagesIn };
