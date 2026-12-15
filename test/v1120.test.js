/**
 * 1.12.0：Word 导出（docxexport）、日志裁剪（logtrim）、doc_export / task_split 工具、上下文阈值与分步提示、授权归类
 * 运行：node --test test/v1120.test.js
 * Word 文件用 python-docx 和 LibreOffice（如果有）独立打开校验；PDF 需要 Electron，在 e2e-1120 里测。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { execFileSync } = require('child_process');

const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-ud-'));
const electronStub = {
  app: { getPath: () => UD, getVersion: () => '1.12.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openPath: async () => '' },
  BrowserWindow: class {},
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return electronStub;
  return origLoad.call(this, req, ...rest);
};

const AdmZip = require('../app/node_modules/adm-zip');
const { z } = require('../app/node_modules/zod');
const docx = require('../app/src/main/docxexport');
const logtrim = require('../app/src/main/logtrim');
const { createTools, AUTO_ALLOW } = require('../app/src/main/tools');
const perms = require('../app/src/main/permissions');
const modes = require('../app/src/main/modes');
const { _internal: E } = require('../app/src/main/engine');

const hasPy = (() => { try { execFileSync('python3', ['-c', 'import docx'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const wellFormed = (xml) => { execFileSync('python3', ['-c', 'import sys,xml.dom.minidom; xml.dom.minidom.parseString(sys.stdin.buffer.read())'], { input: xml }); };

function png(w, h) {
  // 最小 PNG：只需要正确的签名和 IHDR 尺寸（用于读尺寸）；嵌入用 python 生成的真实图片
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}

const MD = `# 智能温控器使用说明书

适用于 **STM32F103C8T6**，固件 \`v1.2\`，详见 [官网](https://example.com)。特殊字符：& < > " ' 以及控制字符\u0001。

## 接线

| 单片机引脚 | 模块 | 说明 |
|:---|:---:|---:|
| PA9 | CH340 | 串口 1 |
| PB6 | DS18B20 | 4.7k 上拉 |

![接线图](img/wire.png)
![外链图片](https://x.com/a.png)
![越界](../outside.png)

1. 上电
2. 设置
   - 子项 A
     1. 深层
- [x] 已完成
- [ ] 未完成

> 注意：不要带电插拔。

\`\`\`c
int main(void) {
\twhile (1) {}
}
\`\`\`

<!-- pagebreak -->

<script>alert(1)</script>

---

5. 从五开始
6. 六
`;

test('docx：结构合法，表格 / 列表 / 代码 / 图片 / 链接 / 页码都在，原始 HTML 不会变成标签', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-docx-'));
  fs.mkdirSync(path.join(dir, 'img'));
  if (hasPy) execFileSync('python3', ['-c', `from PIL import Image; Image.new('RGB',(1600,300),(200,30,30)).save(${JSON.stringify(path.join(dir, 'img', 'wire.png'))})`]);
  else fs.writeFileSync(path.join(dir, 'img', 'wire.png'), png(1600, 300));
  fs.writeFileSync(path.join(path.dirname(dir), 'outside.png'), png(10, 10));
  const buf = docx.toDocx({ title: '说明书', markdown: MD, baseDir: dir, headerText: 'XX 科技', toc: true });
  const zip = new AdmZip(buf);
  const names = zip.getEntries().map((e) => e.entryName);
  for (const n of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/settings.xml', 'word/footer1.xml', 'word/header1.xml', 'word/_rels/document.xml.rels', 'docProps/core.xml']) assert.ok(names.includes(n), n);
  assert.deepStrictEqual(names.filter((n) => n.startsWith('word/media/')), ['word/media/image1.png'], '只嵌入项目内的图片');
  const doc = zip.readAsText('word/document.xml');
  if (hasPy) for (const n of names.filter((x) => x.endsWith('.xml') || x.endsWith('.rels'))) wellFormed(zip.readAsText(n));
  assert.match(doc, /<w:tbl>/);
  assert.match(doc, /<w:tblHeader\/>/, '表头跨页重复');
  assert.match(doc, /w:pStyle w:val="CodeBlock"/);
  assert.match(doc, /<w:hyperlink r:id="rId\d+"/);
  assert.match(doc, /TOC \\o "1-3"/);
  assert.match(doc, /w:br w:type="page"/, '<!-- pagebreak --> 分页');
  assert.match(doc, /\[图片：外链图片\]/);
  assert.match(doc, /\[图片：越界\]/);
  assert.match(doc, /&lt;script&gt;|alert\(1\)/);
  assert.doesNotMatch(doc, /<script>/);
  assert.doesNotMatch(doc, /\u0001/, 'XML 不允许的控制字符被去掉');
  assert.match(zip.readAsText('word/footer1.xml'), /PAGE/);
  assert.match(zip.readAsText('word/numbering.xml'), /w:startOverride w:val="5"/, '有序列表从 5 开始');
  assert.match(zip.readAsText('word/settings.xml'), /updateFields/);
  if (hasPy) {
    const f = path.join(dir, 'a.docx');
    fs.writeFileSync(f, buf);
    const out = execFileSync('python3', ['-c', `import docx,sys; d=docx.Document(sys.argv[1]); print(len(d.tables), len(d.inline_shapes), d.tables[0].cell(1,1).text, '|'.join(p.style.name for p in d.paragraphs[:3]))`, f]).toString();
    assert.match(out, /^1 1 CH340 /);
  }
});

test('docx：封面 + 横向 + 字号；没有一级标题时自动加标题；空内容也能生成', () => {
  const zip = new AdmZip(docx.toDocx({ title: '实验报告', subtitle: '定时器实验', author: '张三', date: '2026-11-30', cover: true, orientation: 'landscape', fontSize: 12, markdown: '正文' }));
  const doc = zip.readAsText('word/document.xml');
  assert.match(doc, /w:orient="landscape"/);
  assert.match(doc, /w:w="16838" w:h="11906"/);
  assert.match(doc, /<w:titlePg\/>/, '封面页不显示页码');
  assert.match(doc, /实验报告[\s\S]*定时器实验[\s\S]*张三[\s\S]*2026-11-30/);
  assert.match(zip.readAsText('word/styles.xml'), /<w:sz w:val="24"\/>/);
  const z2 = new AdmZip(docx.toDocx({ title: '标题甲', markdown: '只有正文' }));
  assert.match(z2.readAsText('word/document.xml'), /w:pStyle w:val="Title"[\s\S]*标题甲/);
  const z3 = new AdmZip(docx.toDocx({ title: '', markdown: '' }));
  assert.match(z3.readAsText('word/document.xml'), /<w:body>/);
});

test('docx：图片尺寸读取（PNG / JPEG）与路径限制', () => {
  assert.deepStrictEqual(docx.imageSize(png(640, 480)), { type: 'png', w: 640, h: 480 });
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepStrictEqual(docx.imageSize(jpg), { type: 'jpeg', w: 640, h: 480 });
  assert.strictEqual(docx.imageSize(Buffer.from('GIF89a')), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-img-'));
  fs.writeFileSync(path.join(dir, 'a.png'), png(2, 2));
  assert.ok(docx.loadImage('a.png', dir));
  assert.strictEqual(docx.loadImage('../a.png', dir), null);
  assert.strictEqual(docx.loadImage('http://x/a.png', dir), null);
  assert.strictEqual(docx.loadImage('a.png', ''), null);
});

test('日志裁剪：重复行合并、关键字 / 正则筛选、超长保留最新部分', () => {
  const log = ['[10:00:01] boot', ...Array.from({ length: 50 }, (_, i) => `[10:00:${String(i).padStart(2, '0')}] tick`), '[10:01:00] ERROR i2c timeout', '[10:01:01] retry', 'Temp=25'].join('\n');
  const a = logtrim.compactLog(log);
  assert.match(a.text, /tick {2}（同样的内容连续重复 50 次）/);
  assert.ok(a.text.split('\n').length <= 5);
  const b = logtrim.compactLog(log, { filter: 'error|temp' });
  assert.match(b.text, /ERROR i2c timeout/);
  assert.match(b.text, /Temp=25/);
  assert.doesNotMatch(b.text, /boot/);
  const c = logtrim.compactLog(log, { filter: '/i2c\\s+time/i', context: 0 });
  assert.strictEqual(c.text.trim(), '[10:01:00] ERROR i2c timeout');
  const big = Array.from({ length: 3000 }, (_, i) => 'line ' + i).join('\n');
  const d = logtrim.compactLog(big, { maxChars: 2000 });
  assert.ok(d.text.length <= 2100);
  assert.match(d.text, /前面省略 \d+ 行/);
  assert.match(d.text, /line 2999$/);
  assert.match(logtrim.compactLog('a\nb', { filter: '/[/' }).text, /^$|a|b/, '非法正则当普通关键字，不抛异常');
});

test('编译结果裁剪：错误优先保留前 30 条，日志只留报错附近；成功时日志只留结尾', () => {
  const diags = [...Array.from({ length: 40 }, (_, i) => ({ severity: 'warning', file: 'a.c', line: i, message: 'w' + i })), { severity: 'error', file: 'b.c', line: 9, message: 'boom' }];
  const log = Array.from({ length: 400 }, (_, i) => `compiling file${i}.c ...`).join('\n') + '\nb.c:9:1: error: boom\n' + Array.from({ length: 100 }, (_, i) => `linking ${i}`).join('\n');
  const r = logtrim.trimBuild({ ok: false, errors: 1, warnings: 40, diagnostics: diags, log, size: { flash: 1 } });
  assert.strictEqual(r.diagnostics.length, 30);
  assert.strictEqual(r.diagnostics[0].message, 'boom', '错误排在最前');
  assert.match(r.diagnostics_omitted, /共 41 条/);
  assert.match(r.log, /error: boom/);
  assert.ok(r.log.length < 1000);
  assert.deepStrictEqual(r.size, { flash: 1 });
  const ok = logtrim.trimBuild({ ok: true, log: 'x'.repeat(5000) + 'END' });
  assert.ok(ok.log.length <= 601 && ok.log.endsWith('END'));
  assert.deepStrictEqual(logtrim.trimBuild({ ok: true, log: 'short' }), { ok: true, log: 'short' });
});

// ---------- 工具 ----------
const defs = {};
const fakeSdk = { tool: (name, desc, schema, handler, extras) => { defs[name] = { desc, schema, handler, extras }; return { name }; }, createSdkMcpServer: (o) => o };
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-proj-'));
const planCalls = [];
let planAnswer = { decision: 'answer', answer: { choice: 'run' } };
const ctx = {
  cwd: proj, projectPath: proj, projectId: 'p1', chatId: 'c1', serial: { status: () => ({ open: false }), recentLog: () => '' },
  planAsk: async (d) => { planCalls.push(d); return planAnswer; },
  planStart: (d) => ({ id: 'plan-x', steps: d.steps }),
};
createTools(fakeSdk, ctx);
const call = async (name, args = {}) => {
  const parsed = z.object(defs[name].schema).parse(args);
  const r = await defs[name].handler(parsed);
  const t = r.content[0].text;
  try { return JSON.parse(t); } catch { return t; }
};

test('doc_export：生成 Word 到 docs/，同名不覆盖（自动加序号），overwrite 时覆盖，路径不能越出项目', async () => {
  const a = await call('doc_export', { title: '使用说明书', content: '# 使用说明书\n\n正文' });
  assert.strictEqual(a.ok, true);
  assert.deepStrictEqual(a.saved.map((x) => [x.format, x.file]), [['Word', 'docs/使用说明书.docx']]);
  assert.ok(fs.existsSync(path.join(proj, 'docs', '使用说明书.docx')));
  const b = await call('doc_export', { title: '使用说明书', content: '第二版' });
  assert.strictEqual(b.saved[0].file, 'docs/使用说明书(2).docx');
  const c = await call('doc_export', { title: '使用说明书', content: '覆盖', overwrite: true });
  assert.strictEqual(c.saved[0].file, 'docs/使用说明书.docx');
  const d = await call('doc_export', { title: 'x', content: 'y', file_path: '../../evil.docx' });
  assert.strictEqual(d.ok, false);
  assert.match(d.message, /必须在项目文件夹内/);
  const e = await call('doc_export', { title: 'x', content: 'y', file_path: 'report/实验报告.pdf', format: 'docx' });
  assert.strictEqual(e.saved[0].file, 'report/实验报告.docx', '扩展名按 format 调整');
  const f = await call('doc_export', { title: 'a/b:c', content: 'y' });
  assert.strictEqual(f.saved[0].file, 'docs/a_b_c.docx', '标题里的非法文件名字符被替换');
  assert.throws(() => z.object(defs.doc_export.schema).parse({ title: 't', content: 'c', format: 'odt' }));
});

test('doc_export：PDF 在没有 Electron 窗口时如实报错，已生成的 Word 保留', async () => {
  const r = await call('doc_export', { title: '双格式', content: '正文', format: 'both' });
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /生成文档失败/);
  assert.deepStrictEqual(r.saved.map((x) => x.format), ['Word']);
});

test('task_split：用户确认 / 只保留部分步骤 / 不拆分 / 卡片被取消', async () => {
  const steps = [{ title: 'OLED', detail: '显示驱动', acceptance: '显示 Hello' }, { title: 'DHT11', detail: '温湿度' }, { title: '按键', detail: '菜单' }];
  let r = await call('task_split', { goal: '做一个温湿度显示器', steps });
  assert.strictEqual(r.split, true);
  assert.strictEqual(r.total, 3);
  assert.match(r.message, /立即结束本轮/);
  assert.strictEqual(planCalls[0].goal, '做一个温湿度显示器');
  planAnswer = { decision: 'answer', answer: { choice: 'run', steps: steps.slice(0, 2), note: '先做显示' } };
  r = await call('task_split', { goal: 'g', steps });
  assert.strictEqual(r.total, 2);
  planAnswer = { decision: 'answer', answer: { choice: 'no', note: '直接做' } };
  r = await call('task_split', { goal: 'g', steps });
  assert.strictEqual(r.split, false);
  assert.match(r.message, /直接做/);
  planAnswer = { decision: 'cancel' };
  r = await call('task_split', { goal: 'g', steps });
  assert.strictEqual(r.cancelled, true);
  assert.throws(() => z.object(defs.task_split.schema).parse({ goal: 'g', steps: [steps[0]] }), '至少 2 步');
  assert.throws(() => z.object(defs.task_split.schema).parse({ goal: 'g', steps: Array(9).fill(steps[0]) }), '最多 8 步');
});

test('授权归类：task_split 自动放行（卡片本身就是确认）；doc_export 按"修改文件"授权，范围是项目文件夹；各模式可见性', () => {
  assert.ok(AUTO_ALLOW.includes('mcp__zcraft__task_split'));
  assert.ok(!AUTO_ALLOW.includes('mcp__zcraft__doc_export'));
  assert.strictEqual(perms.categoryOf('mcp__zcraft__doc_export'), 'file_edit');
  const sc = perms.scopeOf('mcp__zcraft__doc_export', { title: '说明书' }, { project: { name: 'P', path: proj }, cwd: proj });
  assert.strictEqual(sc.path, path.join(proj, 'docs', '说明书'));
  assert.ok(perms.inside(proj, sc.path));
  assert.strictEqual(modes.modeDenies('consult', 'mcp__zcraft__doc_export'), null, '咨询模式也可以生成文档（仍需确认）');
  assert.ok(modes.toolsFor('consult').has('doc_export'));
  assert.ok(!modes.toolsFor('consult').has('task_split'));
  for (const m of ['develop', 'diagnose', 'teach']) assert.ok(modes.toolsFor(m).has('task_split') && modes.toolsFor(m).has('doc_export'), m);
});

test('上下文阈值：默认 10 万 / 15 万；后台可调；非法值回落；hard 至少比 soft 大 1 万', () => {
  const sh = (x) => ({ soft: x.soft, hard: x.hard });
  assert.deepStrictEqual(sh(E.contextLimits({})), { soft: 100000, hard: 150000 });
  assert.deepStrictEqual(sh(E.contextLimits(null)), { soft: 100000, hard: 150000 });
  assert.deepStrictEqual(sh(E.contextLimits({ context_soft: 80000, context_hard: 120000 })), { soft: 80000, hard: 120000 });
  assert.deepStrictEqual(sh(E.contextLimits({ context_soft: 'x', context_hard: 5 })), { soft: 100000, hard: 150000 });
  assert.deepStrictEqual(sh(E.contextLimits({ context_soft: 300000 })), { soft: 300000, hard: 310000 });
  // 1.31.0：一轮中途自动压缩的窗口，默认 20 万，至少比 hard 大 3 万
  assert.strictEqual(E.contextLimits({}).compactWindow, 200000);
  assert.strictEqual(E.contextLimits({ context_soft: 300000 }).compactWindow, 340000);
});

test('分步提示：带上总目标、前面步骤的结果和改动文件、本步内容与完成标准；后面的步骤只列名称', () => {
  const plan = { id: 'p', goal: '温湿度显示器', note: '先用模拟数据', steps: [
    { title: 'OLED', detail: '显示驱动', status: 'done', result: '完成了 OLED 驱动，编译通过', files: ['Hardware/oled.c'] },
    { title: 'DHT11', detail: '读取温湿度', acceptance: '串口打印 Temp=', status: 'pending' },
    { title: '按键菜单', detail: '三个按键', status: 'pending' },
  ] };
  const chat = { plan };
  assert.strictEqual(E.planStepOf(chat, { id: 'other', index: 1 }), null);
  const st = E.planStepOf(chat, { id: 'p', index: 1 });
  const t = E.planPrompt(st);
  assert.match(t, /共 3 步，现在做第 2 步/);
  assert.match(t, /第 1 步「OLED」：已完成；改动文件：Hardware\/oled\.c/);
  assert.match(t, /结果摘要：完成了 OLED 驱动/);
  assert.match(t, /本步：DHT11\n具体内容：读取温湿度\n完成标准：串口打印 Temp=/);
  assert.match(t, /第 3 步「按键菜单」/);
  assert.doesNotMatch(t, /三个按键/, '后面步骤的细节不放进来');
  assert.match(t, /用户补充：先用模拟数据/);
});

test('交接节选：不含当前这条消息，长内容截断，只取最近几条', () => {
  const msgs = [];
  for (let i = 0; i < 20; i++) msgs.push({ role: 'user', text: 'Q' + i }, { role: 'assistant', blocks: [{ type: 'text', text: 'A' + i + 'x'.repeat(2000) }] });
  msgs.push({ role: 'user', text: '当前消息' });
  const h = E.handoffHistory(msgs, 4, 100000);
  assert.doesNotMatch(h, /当前消息/);
  assert.strictEqual(h.split('\n').length, 4);
  assert.match(h, /^用户：Q18/);
  assert.ok(h.split('\n').every((l) => l.length <= 810));
  assert.ok(E.handoffHistory(msgs, 12, 500).length <= 500);
});

test('排队消息的图片：单独保存、领取时读回、撤回 / 清空时删除；带图片的消息不能"引导"', () => {
  const { InputQueue } = require('../app/src/main/inputs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-inq-'));
  const q = new InputQueue(dir);
  const img = { dataUrl: 'data:image/jpeg;base64,AAAA', thumb: 'data:image/jpeg;base64,BB' };
  const a = q.add('c1', { id: 'in_aaaaaa1', text: '看看这张图', kind: 'queue', images: [img, img] });
  assert.strictEqual(a.item.images, 2);
  assert.deepStrictEqual(a.item.thumbs, [img.thumb, img.thumb]);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'c1.json'), 'utf8'), /AAAA/, '大图不写进队列文件');
  assert.strictEqual(q.loadImages('c1', 'in_aaaaaa1').length, 2);
  assert.throws(() => q.promote('c1', 'in_aaaaaa1'), /带图片的消息不能作为引导/);
  const n = q.claimNext('c1');
  assert.strictEqual(n.id, 'in_aaaaaa1');
  assert.strictEqual(q.loadImages('c1', n.id)[0].dataUrl, img.dataUrl);
  q.add('c1', { id: 'in_bbbbbb2', text: 'x', kind: 'queue', images: [img] });
  q.remove('c1', 'in_bbbbbb2');
  assert.deepStrictEqual(q.loadImages('c1', 'in_bbbbbb2'), []);
  q.add('c1', { id: 'in_cccccc3', text: 'y', kind: 'queue', images: [img] });
  q.clear('c1');
  assert.deepStrictEqual(q.loadImages('c1', 'in_cccccc3'), []);
  q.add('c1', { id: 'in_dddddd4', text: 'z', kind: 'queue', images: [{ dataUrl: 'javascript:alert(1)' }] });
  assert.deepStrictEqual(q.loadImages('c1', 'in_dddddd4'), [], '不是图片的 data 地址不保存');
  assert.throws(() => q.imagesFile('../x', 'in_aaaaaa1'));
});

test('引擎：排队 / 带图片的立即指导都保留图片，领取执行时一起交给本轮；引导带图片的排队消息被拒绝并说明', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'src', 'main', 'engine.js'), 'utf8');
  assert.doesNotMatch(src, /images: \[\] \}\);\s*\n\s*if \(r\.duplicate\)/, '排队时不再丢掉图片');
  assert.match(src, /kind: 'queue', opts, images \}\);[^\n]*\n\s*if \(r\.duplicate\) return \{ ok: true, duplicate: true/, '排队路径保留"同一 ID 只记一次"');
  assert.match(src, /this\.inputs\.loadImages\(chatId, next\.id\)/);
  assert.match(src, /this\.run\(chatId, next\.text, imgs,/);
  assert.match(src, /当前模型不能直接看图，带图片的消息会在当前任务结束后连同图片一起发送/, '1.31.0：只有不能直接看图的模型才把带图片的指导改为排队');
  assert.match(src, /if \(it\.images\) return \{ ok: false, reason: '带图片的消息不能作为引导/);
});
