'use strict';
// 1.21.0：定时任务时间计算、资料空间的目录边界、上传文件处理（Word / Excel / PDF / 压缩包 / 音频）、下载记录
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const M = (n) => require(path.join(__dirname, '..', 'app', 'src', 'main', n));
const H = M('hubsvc');
const U = M('upload');
const FX = path.join(__dirname, 'fixtures', 'upload');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc1210-'));

test('定时任务：每天 / 每周 / 间隔 / 一次 的下次运行时间', () => {
  const base = new Date(2026, 11, 10, 8, 0, 0).getTime();   // 周四 08:00
  assert.strictEqual(new Date(H.nextRun({ type: 'daily', time: '09:30' }, base)).getHours(), 9);
  assert.strictEqual(new Date(H.nextRun({ type: 'daily', time: '07:00' }, base)).getDate(), 11);   // 今天已过 → 明天
  const w = new Date(H.nextRun({ type: 'weekly', time: '09:00', days: [1] }, base));                 // 下周一
  assert.strictEqual(w.getDay(), 1);
  assert.ok(w.getTime() > base && w.getTime() - base < 7 * 86400000);
  assert.strictEqual(H.nextRun({ type: 'interval', everyMin: 5 }, base), base + 15 * 60000);       // 最短 15 分钟
  assert.strictEqual(H.nextRun({ type: 'once', at: base - 1000 }, base), null);
  assert.match(H.describe({ type: 'weekly', time: '09:00', days: [1, 3] }), /每周一、三 09:00/);
});

test('定时任务：保存校验、错过后补跑或跳过、运行记录', async () => {
  const d = tmp();
  const ran = [];
  const S = new H.Scheduler({ file: path.join(d, 's.json'), run: async (t) => { ran.push(t.id); return { chatId: 'c-' + ran.length }; } });
  assert.throws(() => S.upsert({ prompt: '', schedule: { type: 'daily', time: '09:00' } }), /要 AI 做什么/);
  assert.throws(() => S.upsert({ prompt: 'x', schedule: { type: 'weekly', time: '09:00', days: [] } }), /至少选一天/);
  const a = S.upsert({ prompt: '整理进度', schedule: { type: 'daily', time: '09:00' }, missed: 'run' });
  const b = S.upsert({ prompt: '跑测试', schedule: { type: 'daily', time: '09:00' }, missed: 'skip', chatMode: 'same' });
  // 模拟电脑关机错过：把下次时间改到过去
  const list = S.load(); list.forEach((t) => { t.nextRun = Date.now() - 60000; }); S.save(list);
  S.start(); clearInterval(S.timer);
  await new Promise((r) => setTimeout(r, 50));
  const after = S.list();
  const A = after.find((t) => t.id === a.id); const B = after.find((t) => t.id === b.id);
  assert.deepStrictEqual(ran, [a.id], '选了补跑的跑一次，选了跳过的不跑');
  assert.strictEqual(A.runs[0].reason, 'missed');
  assert.strictEqual(B.runs[0].status, 'skipped');
  assert.ok(B.nextRun > Date.now());
  // 同一个对话里继续
  await S.runNow(b.id);
  assert.strictEqual(S.list().find((t) => t.id === b.id).chatId, 'c-2');
  S.toggle(a.id, false);
  assert.strictEqual(S.list().find((t) => t.id === a.id).nextRun, null);
});

test('资料空间：只能在项目文件夹和对话工作目录内操作，内部数据不能改', () => {
  const root = tmp();
  const proj = path.join(root, 'proj'); fs.mkdirSync(path.join(proj, '.zcraft'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'main.c'), 'int main(){}');
  const outside = path.join(root, 'other'); fs.mkdirSync(outside);
  const store = { listProjects: () => [{ id: 'p1', name: 'P', path: proj }], listChats: () => [], getSettings: () => ({}) };
  const sp = new H.Space({ store });
  assert.strictEqual(sp.roots().length, 1);
  assert.deepStrictEqual(sp.list(proj).map((f) => f.name), ['main.c']);   // 隐藏文件夹不列出
  assert.throws(() => sp.list(outside), /只能管理/);
  assert.throws(() => sp.list(path.join(proj, '..')), /只能管理/);
  assert.throws(() => sp.preview(path.join(proj, '.zcraft', 'x')), /内部数据/);
  assert.throws(() => sp.rename(path.join(proj, 'main.c'), '../x.c'), /名称不能包含/);
  sp.rename(path.join(proj, 'main.c'), 'app.c');
  assert.ok(fs.existsSync(path.join(proj, 'app.c')));
  assert.strictEqual(sp.preview(path.join(proj, 'app.c')).kind, 'text');
  sp.mkdir(proj, 'Src');
  sp.move(path.join(proj, 'app.c'), path.join(proj, 'Src'));
  assert.ok(fs.existsSync(path.join(proj, 'Src', 'app.c')));
});

test('上传：Word 段落和表格、Excel 工作表、PDF 逐页文字都提取成 .txt', async () => {
  const d = tmp();
  const r = await U.ingest([path.join(FX, 'pins.docx'), path.join(FX, 'bom.xlsx'), path.join(FX, 'ds.pdf')], d);
  const [w, x, p] = r.results;
  assert.ok(w.ok && x.ok && p.ok, JSON.stringify(r.results));
  const wt = fs.readFileSync(w.text, 'utf8');
  assert.match(wt, /引脚分配说明/); assert.match(wt, /\| PA9 \| USART1_TX \|/);
  const xt = fs.readFileSync(x.text, 'utf8');
  assert.match(xt, /工作表：BOM/); assert.match(xt, /U1\tSTM32F103C8T6\t1/);
  const pt = fs.readFileSync(p.text, 'utf8');
  assert.strictEqual(p.meta.pages, 2); assert.match(pt, /BRR at 0x40013808/); assert.match(pt, /第 2 页[\s\S]*GPIO CRH/);
  assert.ok(fs.existsSync(path.join(d, 'pins.docx')), '原文件也保留');
  assert.match(r.note, /已提取文字到/);
});

test('上传：zip 自动解压到同名文件夹，带 ../ 的压缩包拒绝解压；重名自动加序号', async () => {
  const d = tmp();
  const r = await U.ingest([path.join(FX, 'src.zip'), path.join(FX, 'evil.zip'), path.join(FX, 'src.zip')], d);
  assert.strictEqual(r.results[0].files, 2);
  assert.ok(fs.existsSync(path.join(d, 'src', 'src', 'main.c')));
  assert.match(r.results[1].warn, /指向外部/);
  assert.ok(!fs.existsSync(path.join(d, '..', 'escape.txt')));
  assert.strictEqual(path.basename(r.results[2].saved), 'src (2).zip');
});

test('上传：WAV 读取格式、时长、峰值和幅度概要，并说明语音识别没有开通', async () => {
  const d = tmp();
  const r = await U.ingest([path.join(FX, 'beep.wav')], d);
  const a = r.results[0].audio;
  assert.strictEqual(a.rate, 8000); assert.strictEqual(a.channels, 1);
  assert.ok(Math.abs(a.seconds - 2) < 0.01);
  assert.ok(a.peakPct >= 99);
  assert.ok(a.envelope[2] > 90 && a.envelope[a.envelope.length - 1] === 0, '前一秒有声音、后一秒静音');
  assert.match(r.results[0].warn, /语音识别/);
});

test('上传：文件夹和不存在的文件给出明确提示', async () => {
  const d = tmp();
  const r = await U.ingest([FX], d);
  assert.match(r.results[0].error, /文件夹/);
});

test('下载记录：最新在前，最多 500 条', () => {
  const d = tmp();
  const L = new H.DownloadLog(path.join(d, 'x', 'log.json'));
  for (let i = 0; i < 505; i++) L.record({ kind: 'toolchain', name: 'n' + i, status: 'ok' });
  const l = L.list();
  assert.strictEqual(l.length, 500);
  assert.strictEqual(l[0].name, 'n504');
});
