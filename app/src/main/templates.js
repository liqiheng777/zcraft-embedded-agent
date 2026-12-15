'use strict';
/**
 * 工程模板中心（V2.1 第六节第 2 条）
 * - 内置模板：src/templates/index.json（全部为候选模板，未经 Keil 编译验证前不显示为已验证）
 * - 自定义模板：用户把自己的工程保存为模板，放在 <userData>/templates/<id>/
 * - 创建工程：只能创建到不存在或空的文件夹，绝不覆盖已有文件
 * - Keil 工程文件（.uvprojx）由这里生成：启动文件、CMSIS、标准库通过 Run-Time Environment 从用户的芯片包引入
 */
const fs = require('fs');
const path = require('path');

const BUILTIN_DIR = path.join(__dirname, '..', 'templates');
const SKIP = /^(\.git|\.zcraft|Objects|Listings|OBJ|output|build|Debug|Release|DebugConfig|RTE|node_modules)$/i;
const KEEP_EXT = /\.(c|h|s|asm|a51|uvprojx|uvoptx|uvproj|ioc|txt|md|ini|json)$/i;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function builtin() {
  const j = JSON.parse(fs.readFileSync(path.join(BUILTIN_DIR, 'index.json'), 'utf8'));
  return j.templates.map((t) => ({ ...t, kind: 'builtin', dir: path.join(BUILTIN_DIR, t.id) }));
}

function custom(userDir) {
  const root = path.join(userDir, 'templates');
  let ids = [];
  try { ids = fs.readdirSync(root); } catch { return []; }
  const out = [];
  for (const id of ids) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(root, id, 'template.json'), 'utf8'));
      out.push({ ...meta, id, kind: 'custom', dir: path.join(root, id, 'files'), verify: meta.verify || { level: 'user', note: '用户自己保存的工程，ZCraft 没有验证' } });
    } catch { /* 损坏的模板跳过 */ }
  }
  return out;
}

function list(userDir) {
  return [...builtin(), ...custom(userDir)].map((t) => ({ ...t, dir: undefined }));
}

function find(userDir, id) {
  return [...builtin(), ...custom(userDir)].find((t) => t.id === id) || null;
}

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP.test(e.name)) walk(path.join(dir, e.name), base, out); }
    else if (KEEP_EXT.test(e.name)) out.push(path.relative(base, path.join(dir, e.name)).replace(/\\/g, '/'));
  }
  return out;
}

function preview(userDir, id) {
  const t = find(userDir, id);
  if (!t) throw new Error('模板不存在：' + id);
  const files = walk(t.dir);
  const main = files.find((f) => /main\.c$/i.test(f)) || files[0];
  return { ...t, dir: undefined, files, main_file: main, main_code: main ? fs.readFileSync(path.join(t.dir, main), 'utf8').slice(0, 20000) : '' };
}

/* ---------------- Keil 工程文件 ---------------- */

const RTE_INFO = {
  'CMSIS:CORE': { Cclass: 'CMSIS', Cgroup: 'CORE', Cvendor: 'ARM', pkg: { name: 'CMSIS', vendor: 'ARM' } },
  'Device:Startup': { Cclass: 'Device', Cgroup: 'Startup', Cvendor: 'Keil', pkg: { name: 'STM32F1xx_DFP', vendor: 'Keil' } },
};
const rteOf = (k) => {
  if (RTE_INFO[k]) return RTE_INFO[k];
  const m = k.match(/^Device:StdPeriph Drivers:(\w+)$/);
  if (m) return { Cclass: 'Device', Cgroup: 'StdPeriph Drivers', Csub: m[1], Cvendor: 'Keil', pkg: { name: 'STM32F1xx_DFP', vendor: 'Keil' } };
  throw new Error('未知的 RTE 组件：' + k);
};

/**
 * 生成 .uvprojx。说明：
 *  - 组件和芯片包版本号没有写死（Keil 打开时会按已安装的芯片包匹配；匹配不到时在 Manage Run-Time Environment 里重新勾选）；
 *  - 这个文件的结构参照 Keil MDK 5 工程格式手写，未经真实 Keil 打开验证（待验）。
 */
function uvprojx({ name, device, files, groups, defines = [], includes = [], rte = [], microlib = false }) {
  const target = 'Target 1';
  const fileXml = (f) => `<File><FileName>${esc(path.posix.basename(f))}</FileName><FileType>${/\.s$/i.test(f) ? 2 : /\.h$/i.test(f) ? 5 : 1}</FileType><FilePath>${esc('.\\' + f.replace(/\//g, '\\'))}</FilePath></File>`;
  const groupXml = Object.entries(groups).map(([g, fs2]) => `
        <Group>
          <GroupName>${esc(g)}</GroupName>
          <Files>${fs2.filter((f) => !/\.h$/i.test(f)).map(fileXml).join('')}</Files>
        </Group>`).join('');
  const comp = rte.map((k) => {
    const r = rteOf(k);
    return `
      <component Cclass="${esc(r.Cclass)}" Cgroup="${esc(r.Cgroup)}"${r.Csub ? ` Csub="${esc(r.Csub)}"` : ''} Cvendor="${esc(r.Cvendor)}">
        <package name="${esc(r.pkg.name)}" vendor="${esc(r.pkg.vendor)}"/>
        <targetInfos><targetInfo name="${target}"/></targetInfos>
      </component>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<Project xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="project_projx.xsd">
  <!-- 由 ZCraft 工程模板生成（候选模板，未经 Keil 打开验证）。如 Keil 提示缺少组件，请在 Manage Run-Time Environment 中重新勾选 CMSIS:CORE、Device:Startup 及所需 StdPeriph Drivers。 -->
  <SchemaVersion>2.1</SchemaVersion>
  <Header>### uVision Project, (C) Keil Software</Header>
  <Targets>
    <Target>
      <TargetName>${target}</TargetName>
      <ToolsetNumber>0x4</ToolsetNumber>
      <ToolsetName>ARM-ADS</ToolsetName>
      <TargetOption>
        <TargetCommonOption>
          <Device>${esc(device)}</Device>
          <Vendor>STMicroelectronics</Vendor>
          <PackID>Keil.STM32F1xx_DFP</PackID>
          <OutputDirectory>.\\Objects\\</OutputDirectory>
          <OutputName>${esc(name)}</OutputName>
          <CreateExecutable>1</CreateExecutable>
          <CreateHexFile>1</CreateHexFile>
          <ListingPath>.\\Listings\\</ListingPath>
        </TargetCommonOption>
        <TargetArmAds>
          <ArmAdsMisc>
            <useUlib>${microlib ? 1 : 0}</useUlib>
          </ArmAdsMisc>
          <Cads>
            <Optim>2</Optim>
            <VariousControls>
              <MiscControls></MiscControls>
              <Define>${esc(defines.join(','))}</Define>
              <Undefine></Undefine>
              <IncludePath>${esc(includes.map((i) => '.\\' + i.replace(/\//g, '\\')).join(';'))}</IncludePath>
            </VariousControls>
          </Cads>
        </TargetArmAds>
      </TargetOption>
      <Groups>${groupXml}
      </Groups>
    </Target>
  </Targets>
  <RTE>
    <apis/>
    <components>${comp}
    </components>
    <files/>
  </RTE>
</Project>
`;
}

/* ---------------- 创建 / 保存 ---------------- */

/** 依赖检测：Keil 是否安装、芯片包是否在 Keil 的 Pack 目录里 */
async function checkDeps(t, { findUV4 } = {}) {
  const out = [];
  for (const r of t.requires || []) {
    if (r === 'keil-mdk') {
      const uv4 = findUV4 ? await findUV4().catch(() => '') : '';
      out.push({ id: r, name: 'Keil MDK', found: !!uv4, path: uv4 || '', note: uv4 ? '' : '没有找到 Keil。工程仍可创建，安装 Keil 后再编译' });
      if (uv4) {
        const keilRoot = path.dirname(path.dirname(uv4));
        const packRoots = [path.join(keilRoot, 'ARM', 'PACK'), path.join(process.env.LOCALAPPDATA || '', 'Arm', 'Packs')];
        out.packRoots = packRoots;
      }
    } else if (r.startsWith('pack:')) {
      const [vendor, name] = r.slice(5).split('.');
      const roots = out.packRoots || [path.join(process.env.LOCALAPPDATA || '', 'Arm', 'Packs')];
      const hit = roots.map((x) => path.join(x, vendor, name)).find((p) => { try { return fs.readdirSync(p).length > 0; } catch { return false; } });
      out.push({ id: r, name: `芯片包 ${vendor}.${name}`, found: !!hit, path: hit || '', note: hit ? '' : '没有找到这个芯片包。可以在 ZCraft「芯片包」页面或 Keil 的 Pack Installer 里安装' });
    }
  }
  return out;
}

function ensureEmpty(dir) {
  if (fs.existsSync(dir)) {
    const st = fs.statSync(dir);
    if (!st.isDirectory()) throw Object.assign(new Error('目标路径是一个文件'), { code: 'not_dir' });
    const left = fs.readdirSync(dir).filter((n) => !/^(\.DS_Store|desktop\.ini|Thumbs\.db)$/i.test(n));
    if (left.length) throw Object.assign(new Error('目标文件夹不是空的，为了不覆盖你的文件，请选择一个新的或空的文件夹'), { code: 'not_empty', files: left.slice(0, 10) });
  }
}

/**
 * 创建工程。opts：{ dir, name, device }。返回写入的文件列表和后续步骤。
 * kb：驱动库模块（installDriver），用于复制模板需要的驱动。
 */
function create(userDir, id, { dir, name, device } = {}, { kb } = {}) {
  const t = find(userDir, id);
  if (!t) throw new Error('模板不存在：' + id);
  if (!dir) throw new Error('没有指定工程文件夹');
  ensureEmpty(dir);
  const projName = String(name || path.basename(dir)).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'zcraft';
  fs.mkdirSync(dir, { recursive: true });
  const written = [];
  for (const rel of walk(t.dir)) {
    if (t.kind === 'builtin' && /\.uvprojx$/i.test(rel)) continue;
    const dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(t.dir, rel), dst, fs.constants.COPYFILE_EXCL);
    written.push(rel);
  }
  const groups = { User: written.filter((f) => /^User\//.test(f)) };
  const includes = ['User'];
  if ((t.drivers || []).length) {
    if (!kb) throw new Error('驱动库不可用');
    const drvDir = path.join(dir, 'Drivers');
    const files = [];
    for (const d of t.drivers) for (const f of kb.installDriver(d, drvDir)) files.push(path.relative(dir, f).replace(/\\/g, '/'));
    const uniq = [...new Set(files)];
    groups.Drivers = uniq;
    written.push(...uniq);
    includes.push('Drivers');
  }
  if (t.kind === 'builtin') {
    const dev = device && /^STM32F10[0-7]/i.test(device) ? String(device).toUpperCase().replace(/T6$|T7$|U6$/, '') : t.device;
    const xml = uvprojx({ name: projName, device: dev, groups, defines: t.defines || [], includes, rte: t.rte || [], microlib: !!t.microlib });
    fs.writeFileSync(path.join(dir, projName + '.uvprojx'), xml, { flag: 'wx' });
    written.push(projName + '.uvprojx');
  }
  fs.writeFileSync(path.join(dir, 'README.md'), [
    `# ${projName}`, '', `由 ZCraft 模板「${t.name}」创建。`, '',
    `- 状态：${t.verify && t.verify.level === 'candidate' ? '候选模板，尚未在 Keil 中编译验证' : (t.verify && t.verify.note) || ''}`,
    `- 工具链：${t.toolchain || '—'}`, `- 库：${t.library || '—'}`, `- 许可：${t.license || '—'}`, '',
    '## 打开工程后', '',
    '1. 用 Keil 打开 .uvprojx。如果提示缺少软件组件，点 Project → Manage → Run-Time Environment，勾选：' + (t.rte || []).join('、') + '。',
    '2. 确认 Options for Target → Device 里的芯片型号与实际芯片一致。',
    '3. 编译（F7）。编译通过后可以在 ZCraft 里把这个模板标记为"已在本机编译通过"。', '',
    (t.wiring || []).length ? '## 接线\n\n' + t.wiring.map((w) => `- ${w.mcu_pin} → ${w.device} ${w.device_pin}${w.note ? '（' + w.note + '）' : ''}`).join('\n') : '',
  ].join('\n'), { flag: 'wx' });
  written.push('README.md');
  return {
    dir, name: projName, template: { id: t.id, name: t.name, verify: t.verify }, files: written,
    wiring: t.wiring || [], tests: t.tests || [],
    next: ['用 Keil 打开工程并编译', '编译报错时把报错交给 ZCraft 分析', '下载到芯片后在串口助手或实物上确认现象'],
  };
}

/** 把一个工程保存为自定义模板（只复制源码和工程文件，不复制编译输出） */
function saveCustom(userDir, fromDir, { name, desc = '', chips = [] } = {}) {
  if (!name) throw new Error('请填写模板名称');
  const files = walk(fromDir);
  if (!files.length) throw new Error('这个文件夹里没有可以作为模板的源码文件');
  if (files.length > 400) throw new Error('文件太多（超过 400 个），请只保留模板需要的文件');
  const id = 'user-' + Date.now().toString(36);
  const root = path.join(userDir, 'templates', id);
  for (const rel of files) {
    const dst = path.join(root, 'files', rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(fromDir, rel), dst);
  }
  const meta = { name: String(name).slice(0, 60), desc: String(desc).slice(0, 300), chips, toolchain: '与原工程相同', library: '与原工程相同', license: '用户自有', requires: [], created_at: Date.now(), source_dir: fromDir, verify: { level: 'user', note: '用户自己保存的工程，ZCraft 没有验证' } };
  fs.writeFileSync(path.join(root, 'template.json'), JSON.stringify(meta, null, 1));
  return { id, files: files.length };
}

function removeCustom(userDir, id) {
  if (!/^user-[a-z0-9]+$/.test(id)) throw new Error('只能删除自定义模板');
  fs.rmSync(path.join(userDir, 'templates', id), { recursive: true, force: true });
  return true;
}

/** 用户在本机 Keil 编译通过后，记录本机验证（只对这台电脑有效，不改变内置模板的发布等级） */
function markLocalVerified(userDir, id, info) {
  const f = path.join(userDir, 'templates', 'local-verify.json');
  let all = {};
  try { all = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* ignore */ }
  all[id] = { ...info, at: Date.now() };
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(all, null, 1));
  return all[id];
}
function localVerified(userDir) {
  try { return JSON.parse(fs.readFileSync(path.join(userDir, 'templates', 'local-verify.json'), 'utf8')); } catch { return {}; }
}

module.exports = { list, find, preview, create, saveCustom, removeCustom, checkDeps, uvprojx, markLocalVerified, localVerified, BUILTIN_DIR };
