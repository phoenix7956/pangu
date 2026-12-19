'use strict';
// 拆分第10刀: j2_round.js 工厂的真行为单测 (不只读源码)。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRoundPrelude } = require('../modules/j2_round');
const stopPoint = require('../modules/stop_point');

test('轮首清停点: 有 stopPoint 时 clearStopPoint 被调, 没有也不炸', () => {
  const h = createRoundPrelude('probe-rf-1', [], '[运行环境 — 路径铁律]');
  assert.doesNotThrow(() => h());  // 无 stopPoint / 无消息 → 静默
});

test('重复注入报警: _GAR_MARK 出现 >1 份时 warn (抓出来)', () => {
  const warns = [];
  const orig = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  try {
    const h = createRoundPrelude('probe-rf-2',
      [{ content: '[运行环境 — 路径铁律]x' }, { content: '[运行环境 — 路径铁律]y' }, { content: '普通' }],
      '[运行环境 — 路径铁律]');
    h();
  } finally { console.warn = orig; }
  assert.ok(warns.some(w => w.includes('GAR_DUP_WARNING')), '重复 2 份必须报警, 实际: ' + JSON.stringify(warns));
});

test('不重复不报警: 只 1 份 _GAR_MARK 时不 warn', () => {
  const warns = [];
  const orig = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  try {
    const h = createRoundPrelude('probe-rf-3',
      [{ content: '[运行环境 — 路径铁律]x' }, { content: '普通' }],
      '[运行环境 — 路径铁律]');
    h();
  } finally { console.warn = orig; }
  assert.ok(!warns.some(w => w.includes('GAR_DUP_WARNING')), '只 1 份不该报警');
});

test('clearStopPoint 真被调到 (有活跃 stopPoint 时轮首必清)', () => {
  // 写一个合法 stopPoint (verdict 必须 ∈ VERDICTS), 跑工厂, 应被清成 null。
  const verdict = stopPoint.VERDICTS[0];
  const w = stopPoint.writeStopPoint('probe-rf-4', { ok: true, verdict }, 'goal-x');
  assert.ok(w.ok, '前置: stopPoint 写入成功 (' + (w.error || '') + ')');
  assert.ok(stopPoint.readStopPoint('probe-rf-4', 'goal-x'), '前置: readStopPoint 读得到');
  const h = createRoundPrelude('probe-rf-4', [], '[运行环境 — 路径铁律]');
  h();
  // clearStopPoint 显式写 null 整段 FIELD; 之后 read (按 goalKey) 应 miss
  const after = stopPoint.readStopPoint('probe-rf-4', 'goal-x');
  assert.equal(after && after.hit, false, '轮首后 stopPoint 应被清 (read 应 miss)');
});
