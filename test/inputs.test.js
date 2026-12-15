/** 输入队列（任务书 003）：唯一 ID、顺序、恰好领取一次、重启恢复（结果未知不自动重放）、编辑 / 删除限制 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { InputQueue } = require('../app/src/main/inputs');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zc-inputs-'));

test('排队按 seq 顺序领取，每条恰好一次；重复 ID 返回已有记录', () => {
  const q = new InputQueue(dir());
  q.add('c1', { id: 'in_aaaaaa1', text: 'A', kind: 'queue' });
  q.add('c1', { id: 'in_aaaaaa2', text: 'B', kind: 'queue' });
  assert.strictEqual(q.add('c1', { id: 'in_aaaaaa1', text: 'A2', kind: 'queue' }).duplicate, true);
  assert.strictEqual(q.claimNext('c1').text, 'A');
  assert.strictEqual(q.claimNext('c1').text, 'B');
  assert.strictEqual(q.claimNext('c1'), null);
  assert.throws(() => q.add('c1', { id: 'x', text: 'bad', kind: 'queue' }), /ID 不合法/);
});

test('只能修改 / 删除还没执行的排队消息；删除保留记录和原因', () => {
  const q = new InputQueue(dir());
  q.add('c1', { id: 'in_bbbbbb1', text: 'A', kind: 'queue' });
  q.edit('c1', 'in_bbbbbb1', 'A 改');
  q.claimNext('c1');
  assert.throws(() => q.edit('c1', 'in_bbbbbb1', 'x'), /还没开始执行/);
  assert.throws(() => q.remove('c1', 'in_bbbbbb1'), /还没开始执行/);
  q.add('c1', { id: 'in_bbbbbb2', text: 'B', kind: 'queue' });
  q.remove('c1', 'in_bbbbbb2');
  const it = q.get('c1', 'in_bbbbbb2');
  assert.deepStrictEqual([it.status, it.discard_reason], ['discarded', 'user_removed']);
});

test('暂停时不领取；清空只影响排队中的消息', () => {
  const q = new InputQueue(dir());
  q.add('c1', { id: 'in_cccccc1', text: 'A', kind: 'queue' });
  q.add('c1', { id: 'in_cccccc2', text: 'B', kind: 'turn' });
  q.pause('c1', '测试');
  assert.strictEqual(q.claimNext('c1'), null);
  assert.strictEqual(q.clear('c1'), 1);
  assert.strictEqual(q.get('c1', 'in_cccccc2').status, 'claimed', '正在执行的不受清空影响');
});

test('重启恢复：执行中 / 已注入但没结束的标为 interrupted（不自动重放），排队中的保留但队列暂停等确认', () => {
  const d = dir();
  const q1 = new InputQueue(d);
  q1.add('c1', { id: 'in_dddddd1', text: '烧录到芯片', kind: 'turn' });
  q1.add('c1', { id: 'in_dddddd2', text: '指导', kind: 'steer' });
  q1.add('c1', { id: 'in_dddddd3', text: '排队', kind: 'queue' });
  q1.add('c2', { id: 'in_eeeeee1', text: '只排队', kind: 'queue' });
  // 模拟崩溃后重新启动：新实例从磁盘读取
  const q2 = new InputQueue(d);
  const r = q2.recover();
  assert.deepStrictEqual(r.map((x) => x.id).sort(), ['in_dddddd1', 'in_dddddd2']);
  assert.strictEqual(q2.get('c1', 'in_dddddd1').status, 'interrupted');
  assert.match(q2.get('c1', 'in_dddddd1').interrupt_reason, /不会自动重新执行/);
  assert.strictEqual(q2.claimNext('c1'), null, '队列暂停，不会自动继续');
  assert.strictEqual(q2.get('c1', 'in_dddddd3').status, 'pending');
  assert.strictEqual(q2.view('c2').paused, true, '只有排队消息的聊天也暂停，等用户确认');
  q2.resume('c1');
  assert.strictEqual(q2.claimNext('c1').id, 'in_dddddd3');
});

test('一轮结束：本轮的输入和注入的指导一起结束；停止标为 stopped', () => {
  const q = new InputQueue(dir());
  q.add('c1', { id: 'in_ffffff1', text: 'A', kind: 'turn' });
  q.add('c1', { id: 'in_ffffff2', text: '指导', kind: 'steer' });
  q.finishTurn('c1', { inputId: 'in_ffffff1', turnStatus: 'stopped', steerIds: ['in_ffffff2'] });
  assert.deepStrictEqual([q.get('c1', 'in_ffffff1').status, q.get('c1', 'in_ffffff2').status], ['stopped', 'stopped']);
});
