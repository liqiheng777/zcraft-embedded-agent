'use strict';
/**
 * 1.25.0：说"已完成"之前必须有证据（借鉴 obra/superpowers 的 verification-before-completion，改成程序检查）。
 *
 * AI 准备交付时，从回复里找出结论性说法，逐条对照本轮的实际记录：
 *   build     编译通过 / 编译成功 / 0 错误           → 本轮最后一次改代码之后，有编译成功的记录
 *   test      测试通过 / 用例全部通过 / 单元测试通过   → 最后一次改代码之后，有通过的测试（主机测试、串口测试、测试中心用例）
 *   hardware  烧录成功 / 实机正常 / 板子上运行正常      → 本轮有成功的下载，并且之后读到了串口输出或通过了串口测试
 *   fixed     已修复 / 问题已解决                       → 最后一次改代码之后，跑过编译或测试（1.26 起改成看复现检查有没有转绿）
 * 同一句里带着"未 / 没有 / 还没 / 需要你 / 请你 / 建议"等，说明 AI 自己已经说清楚没验证，不算。
 * 对不上的说法：打回一次，要求先去验证，或者改成如实的说法（例如"已修改，未编译"）；
 * 第二次仍对不上，不再打回，由界面在回复下面标注"程序没有找到对应的记录"。
 * 程序判断不了的说法（"逻辑上没问题"之类）不拦。
 */

const KINDS = {
  build: { re: /编译(?:已经|全部|均)?(?:通过|成功|没有(?:任何)?(?:错误|报错|警告))|(?:0|零)\s*(?:个)?\s*(?:错误|error)|build\s+(?:succeeded|passed|ok)/i, label: '编译通过' },
  test: { re: /(?:单元|主机|串口|回归|全部|所有)?测试(?:已经|全部|均)?(?:通过|跑通|全绿)|用例(?:全部|均)?通过|tests?\s+(?:passed|pass)/i, label: '测试通过' },
  hardware: { re: /(?:烧录|下载|烧写)(?:已经)?(?:成功|完成)|(?:实机|板子上|开发板上|硬件上)(?:运行|测试|验证)?(?:正常|通过|成功)|上板(?:验证|测试)?(?:通过|正常)/i, label: '实机 / 烧录正常' },
  fixed: { re: /(?:已经|已)(?:修复|解决)|(?:问题|bug|错误|报错)(?:已经|已)?(?:修复|解决)了?|修好了/i, label: '已修复' },
};
// 同一句里出现这些，说明 AI 已经如实说明没验证（或者是在叫用户去做）
const NEG = /未(?:编译|测试|验证|烧录|上板|实测)|没有(?:编译|测试|验证|烧录|上板|实测)|还没|尚未|无法(?:编译|测试|验证)|没法|需要你|请你|你可以|建议你|待验证|未经|如果|假如|应该能|理论上|预计|之后再|下一步/;

function sentences(text) {
  // 去掉代码块，按句号 / 换行切句
  const t = String(text || '').replace(/```[\s\S]*?```/g, ' ');
  return t.split(/(?<=[。！？!?；;])|\n+/).map((s) => s.trim()).filter(Boolean);
}

function extract(text) {
  const out = [];
  for (const s of sentences(text)) {
    if (NEG.test(s)) continue;
    for (const [kind, k] of Object.entries(KINDS)) if (k.re.test(s)) out.push({ kind, label: k.label, sentence: s.slice(0, 120) });
  }
  // 同一类只留第一句
  const seen = new Set();
  return out.filter((c) => (seen.has(c.kind) ? false : seen.add(c.kind)));
}

/**
 * evidence: {
 *   lastEditAt,                      本轮最后一次改代码的时间（0 = 本轮没改代码）
 *   builds: [{ at, ok }],            编译记录（AI 调用的和交付前自动编译）
 *   tests: [{ at, ok, tool }],       测试记录（host_test / serial_test / run_saved_tests …），ok = 结果是通过
 *   flashes: [{ at, ok }],           下载记录
 *   serialSeen: [{ at }],            读到串口输出（serial_log / serial_test 有数据）
 * }
 * 返回没有证据的说法：[{ kind, label, sentence, why }]
 */
function judge(claims, ev = {}) {
  const after = (xs, t) => (xs || []).filter((x) => x.at >= (t || 0));
  const edit = ev.lastEditAt || 0;
  const res = [];
  for (const c of claims) {
    let ok = true, why = '';
    if (c.kind === 'build') {
      const b = after(ev.builds, edit);
      ok = b.some((x) => x.ok);
      why = !b.length ? (edit ? '最后一次修改代码之后没有编译过' : '本轮没有编译记录') : '最后一次修改之后的编译没有成功';
    } else if (c.kind === 'test') {
      const t = after(ev.tests, edit);
      ok = t.some((x) => x.ok) && !t.slice(-1).some((x) => !x.ok);
      why = !t.length ? (edit ? '最后一次修改代码之后没有跑过测试' : '本轮没有测试记录') : '最后一次测试的结果不是通过';
    } else if (c.kind === 'hardware') {
      const f = (ev.flashes || []).filter((x) => x.ok);
      const lastFlash = f.length ? f[f.length - 1].at : 0;
      ok = f.length > 0 && lastFlash >= edit && (after(ev.serialSeen, lastFlash).length > 0 || after(ev.tests, lastFlash).some((x) => x.ok && /serial/.test(x.tool || '')));
      why = !f.length ? '本轮没有成功下载到芯片的记录' : lastFlash < edit ? '下载之后又改了代码，没有重新下载' : '下载之后没有读到串口输出或串口测试结果';
    } else if (c.kind === 'fixed') {
      if (!edit) continue;   // 本轮没改代码（例如只改了配置、或者是在解释）：不判断
      if (ev.repro) {
        // 1.26.0：修 bug 任务以复现检查改完后通过为准
        ok = ev.repro.exists && ev.repro.green;
        why = !ev.repro.exists ? '没有复现过这个问题，不能确认已经修好（可以写"已修改，未经复现验证"）' : `复现问题的检查（${ev.repro.label}）改完之后没有通过，不能确认已经修好`;
      } else {
        const v = after(ev.builds, edit).filter((x) => x.ok).length + after(ev.tests, edit).filter((x) => x.ok).length;
        ok = v > 0;
        why = '最后一次修改代码之后没有编译或测试过，不能确认已经修好';
      }
    }
    if (!ok) res.push({ ...c, why });
  }
  return res;
}

function repairPrompt(bad) {
  return [
    'ZCraft 结论核对：你的回复里有几句结论，在本轮的实际记录里找不到依据：',
    ...bad.map((b, i) => `${i + 1}. 「${b.sentence}」—— ${b.why}`),
    '请二选一：能验证的，现在去做（编译、跑测试、读串口），再根据真实结果写结论；做不了的，把这句话改成如实的说法，例如"已修改，未编译""还没有在开发板上验证"。不要为了通过核对而删掉有用的内容。',
  ].join('\n');
}

module.exports = { extract, judge, repairPrompt, KINDS, sentences };
