'use strict';
/** 08：工作目录相关的纯函数（不依赖 Electron，便于测试） */
const path = require('path');

/** 命令是否以"进入工作目录"开头（cd / cd /d / Set-Location，路径可带引号，之后接 && 或 ;） */
function startsWithCd(cmd, dir) {
  const c = String(cmd).trim();
  const m = c.match(/^(?:cd(?:\s+\/d)?|Set-Location)\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*(?:&&|;)/i);
  if (!m) return false;
  const p = (m[1] || m[2] || m[3] || '').replace(/[\\/]+$/, '');
  return path.resolve(p) === path.resolve(dir);
}

module.exports = { startsWithCd };
