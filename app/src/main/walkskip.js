'use strict';
/**
 * 1.24.1 卡顿排查：遍历工程目录时一律跳过的目录和文件类型（工程检查点、工作目录快照、源码指纹共用）。
 *
 * 用户的工程里可能带着 Android SDK、Gradle 缓存、编译输出这类几万个文件的目录。以前每轮对话开始和结束都要
 * 在主进程里把它们全部走一遍（检查点还会把文件内容读出来存一份），整个界面跟着卡住。
 * 这些目录里没有需要 AI 改、需要撤销的源码，所以不进去；二进制文件（.jar、.so、图片、压缩包）也不进检查点。
 */
const HEAVY_DIRS = new Set([
  // 版本库 / 编辑器
  '.git', '.svn', '.hg', '.idea', '.vs', '.vscode', '.zcraft',
  // 依赖和虚拟环境
  'node_modules', 'bower_components', '__pycache__', '.venv', 'venv', '.tox', '.pio', '.cache',
  // 编译输出（Keil / IAR / CMake / Gradle / Android / Arduino / ESP-IDF）
  'build', 'Build', 'BUILD', 'dist', 'out', 'Objects', 'Listings', 'OBJ', 'Obj', 'Output', 'DebugConfig', 'Debug', 'Release',
  'cmake-build-debug', 'cmake-build-release', '.gradle', '.cxx', '.externalNativeBuild', 'intermediates', 'generated', 'captures',
  '.dart_tool', 'Pods', 'DerivedData', 'target',
]);
// 二进制或体积大、不会由 AI 编辑的文件：不进检查点（撤销只针对源码和配置）
const BINARY_EXT = new Set([
  '.o', '.obj', '.d', '.crf', '.lnp', '.axf', '.elf', '.bin', '.hex', '.map', '.lst', '.htm', '.dep', '.iex', '.bak', '.tmp', '.log', '.pdb',
  '.exe', '.dll', '.lib', '.a', '.so', '.dylib', '.jar', '.aar', '.apk', '.aab', '.dex', '.class', '.keystore', '.jks',
  '.zip', '.7z', '.gz', '.tgz', '.tar', '.rar', '.xz', '.bz2', '.iso',
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.webp', '.psd', '.mp3', '.wav', '.mp4', '.avi', '.mov',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.ttf', '.otf', '.woff', '.woff2',
  '.pyc', '.whl', '.db', '.sqlite',
]);
const isHeavyDir = (name) => HEAVY_DIRS.has(name);

/** 协作式遍历：同步代码每做 budgetMs 毫秒的工作就让出一次主线程（await），界面和其他事件不会被卡住 */
function yielder(budgetMs = 8) {
  let t0 = Date.now();
  return async () => {
    if (Date.now() - t0 < budgetMs) return;
    await new Promise((r) => setImmediate(r));
    t0 = Date.now();
  };
}

module.exports = { HEAVY_DIRS, BINARY_EXT, isHeavyDir, yielder };
