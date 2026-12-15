'use strict';
// 1.9.2：完整备份、恢复与迁移（Linux 上用临时目录模拟两台电脑；打包用 ZCraft 自带的 7za）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const B = require('../app/src/main/backup');

function oldComputer() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-old-'));
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-proj-'));
  fs.mkdirSync(path.join(proj, 'User'));
  fs.writeFileSync(path.join(proj, 'User', 'main.c'), 'int main(void){ return 0; }\n');
  fs.mkdirSync(path.join(proj, '.zcraft')); fs.writeFileSync(path.join(proj, '.zcraft', 'context.json'), '{"memo":"项目记忆"}');
  fs.mkdirSync(path.join(proj, 'build', 'zcraft-gcc'), { recursive: true }); fs.writeFileSync(path.join(proj, 'build', 'zcraft-gcc', 'firmware.elf'), 'x');
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ theme: 'dark' }));
  fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify([{ id: 'p1', name: '温度计', path: proj, mcu: 'STM32F103C8T6' }]));
  fs.mkdirSync(path.join(root, 'chats'));
  fs.writeFileSync(path.join(root, 'chats', 'c1.json'), JSON.stringify({ id: 'c1', title: '调串口', projectId: 'p1', workDir: path.join(proj, 'User'), messages: [{ role: 'user', text: '你好' }] }));
  fs.mkdirSync(path.join(root, 'meter')); fs.writeFileSync(path.join(root, 'meter', 'ledger.jsonl'), '{"e":1}\n');
  fs.writeFileSync(path.join(root, 'auth.bin'), 'SECRET-LOGIN');
  fs.mkdirSync(path.join(root, 'deps', 'arm-gcc'), { recursive: true }); fs.writeFileSync(path.join(root, 'deps', 'arm-gcc', 'big.bin'), 'tool');
  return { root, proj, projects: JSON.parse(fs.readFileSync(path.join(root, 'projects.json'), 'utf8')) };
}

test('估算、打包：数据 + 工程文件夹（跳过 build），不含登录状态和工具', async () => {
  const o = oldComputer();
  const est = B.estimate({ root: o.root, projects: o.projects });
  assert.strictEqual(est.chats, 1); assert.strictEqual(est.projects[0].files, 2, 'build 目录不算');
  const out = path.join(os.tmpdir(), 'zc-bk-' + Date.now() + '.zip');
  const r = await B.createBackup({ root: o.root, out, version: '1.9.2', projects: o.projects, includeProjects: true });
  assert.ok(fs.existsSync(out) && r.size > 0 && r.projects === 1);
  assert.ok(r.skipped.some((x) => /build\//.test(x)));
  const info = await B.inspectBackup(out);
  const names = info.manifest.files.map((f) => f.path);
  assert.ok(names.includes('data/chats/c1.json') && names.includes('projects/p1/User/main.c') && names.includes('projects/p1/.zcraft/context.json'));
  assert.ok(!names.some((n) => /auth\.bin|deps\/|build\//.test(n)), '不含登录状态、工具、build');
  assert.deepStrictEqual([info.summary.chats, info.summary.projects, info.summary.include_projects], [1, 1, true]);
  fs.rmSync(info.dir, { recursive: true, force: true });
});

test('迁移到新电脑：恢复后对话和设置回来，工程放到新位置，项目路径和对话工作目录自动改写；登录状态不动；原数据保留', async () => {
  const o = oldComputer();
  const out = path.join(os.tmpdir(), 'zc-mg-' + Date.now() + '.zip');
  await B.createBackup({ root: o.root, out, version: '1.9.2', projects: o.projects, includeProjects: true });
  // 新电脑：已有一点自己的数据和登录状态
  const nroot = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-new-'));
  fs.writeFileSync(path.join(nroot, 'settings.json'), JSON.stringify({ theme: 'light' }));
  fs.writeFileSync(path.join(nroot, 'auth.bin'), 'NEW-LOGIN');
  const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zc-tg-')), '恢复的 工程');
  const info = await B.inspectBackup(out);
  B.schedule(nroot, { dir: info.dir, projectsTarget: target });
  const r = B.applyPending(nroot);
  assert.ok(r.ok, r.error);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(nroot, 'settings.json'), 'utf8')).theme, 'dark');
  assert.strictEqual(fs.readFileSync(path.join(nroot, 'auth.bin'), 'utf8'), 'NEW-LOGIN', '登录状态不变');
  const projs = JSON.parse(fs.readFileSync(path.join(nroot, 'projects.json'), 'utf8'));
  assert.ok(projs[0].path.startsWith(target));
  assert.ok(fs.existsSync(path.join(projs[0].path, 'User', 'main.c')) && fs.existsSync(path.join(projs[0].path, '.zcraft', 'context.json')));
  const chat = JSON.parse(fs.readFileSync(path.join(nroot, 'chats', 'c1.json'), 'utf8'));
  assert.strictEqual(chat.workDir, path.join(projs[0].path, 'User'));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(r.kept, 'settings.json'), 'utf8')).theme, 'light', '原来的数据保留在 restore-before-*');
  assert.ok(!fs.existsSync(info.dir), '临时目录已清理');
  assert.ok(!B.applyPending(nroot), '只执行一次');
});

test('只备份数据（不含工程）：恢复后项目仍指向原路径', async () => {
  const o = oldComputer();
  const out = path.join(os.tmpdir(), 'zc-d-' + Date.now() + '.zip');
  await B.createBackup({ root: o.root, out, version: '1.9.2', projects: o.projects, includeProjects: false });
  const nroot = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-new-'));
  const info = await B.inspectBackup(out);
  assert.strictEqual(info.summary.include_projects, false);
  B.schedule(nroot, { dir: info.dir });
  assert.ok(B.applyPending(nroot).ok);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(nroot, 'projects.json'), 'utf8'))[0].path, o.proj);
});

test('损坏或不是 ZCraft 的备份：拒绝；恢复中途出错：原数据放回', async () => {
  const o = oldComputer();
  const out = path.join(os.tmpdir(), 'zc-bad-' + Date.now() + '.zip');
  await B.createBackup({ root: o.root, out, version: '1.9.2', projects: o.projects });
  // 改坏一个文件：解压、修改、重新打包
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-x-'));
  const z = require('../app/src/main/deps').sevenZip();
  require('child_process').execFileSync(z, ['x', '-y', '-o' + tmp, out]);
  fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), '{"theme":"hacked"}');
  const bad = out.replace('.zip', '-tampered.zip');
  require('child_process').execFileSync(z, ['a', '-tzip', bad, '.'], { cwd: tmp });
  await assert.rejects(B.inspectBackup(bad), /校验不一致/);
  const notZc = path.join(os.tmpdir(), 'zc-nz-' + Date.now() + '.zip');
  fs.writeFileSync(path.join(tmp, 'x.txt'), 'x');
  require('child_process').execFileSync(z, ['a', '-tzip', notZc, 'x.txt'], { cwd: tmp });
  await assert.rejects(B.inspectBackup(notZc), /不是 ZCraft 的备份/);
  // 中途出错：备份数据目录被删了
  const nroot = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-new-'));
  fs.writeFileSync(path.join(nroot, 'settings.json'), '{"theme":"mine"}');
  const info = await B.inspectBackup(out);
  fs.rmSync(path.join(info.dir, 'data'), { recursive: true, force: true });
  B.schedule(nroot, { dir: info.dir });
  const r = B.applyPending(nroot);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(nroot, 'settings.json'), 'utf8')).theme, 'mine');
});
