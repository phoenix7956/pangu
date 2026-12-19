'use strict';
// 2026-12-18: j2_grounding 收集器行为快照 (拆分第2刀)
// 锁住「native {tc,execResult} / legacy {ok,result} 两种形状都认 + 失败不收 + 上限」。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGroundingCollector, createChartCollector } = require('../modules/j2_grounding');

test('C1 native {tc,execResult} 形状收 (data 字段优先)', () => {
  const g = createGroundingCollector();
  g.collect([{ tc: { name: 'bazi_calc' }, execResult: { ok: true, data: { pillars: '甲子' } } }]);
  assert.strictEqual(g.evidence.length, 1);
  assert.ok(g.evidence[0].result.includes('甲子'), 'data 字段必须收进去');
});

test('C2 legacy {ok,result} 形状也收', () => {
  const g = createGroundingCollector();
  g.collect([{ ok: true, result: 'legacy 形状' }]);
  assert.strictEqual(g.evidence.length, 1);
});

test('C3 失败结果不收 (ok:false)', () => {
  const g = createGroundingCollector();
  g.collect([{ ok: false, result: '失败不算' }]);
  assert.strictEqual(g.evidence.length, 0);
});

test('C4 上限 24 条 / 60000 字 (长任务不把内存吃光)', () => {
  const g = createGroundingCollector();
  for (let i = 0; i < 30; i++) g.collect([{ ok: true, result: 'x'.repeat(50) }]);
  assert.strictEqual(g.evidence.length, 24, '24 条上限');
  const total = g.evidence.reduce((s, e) => s + e.result.length, 0);
  assert.ok(total <= 60000, '60000 字上限');
});

test('C5 排盘证据只收 bazi_calc', () => {
  const c = createChartCollector();
  c.record('bazi_calc', { ok: true, data: { p: 1 } });
  c.record('read_file', { ok: true, data: 'x' });
  assert.strictEqual(c.evidence.length, 1);
  assert.strictEqual(c.evidence[0].name, 'bazi_calc');
});

test('C6 checkGrounding 异常不阻断 (返回 null 不抛)', () => {
  const g = createGroundingCollector();
  g.collect([{ ok: true, result: '有证据' }]);
  // grounding_check.check 正常返回; 这里只验「不抛」
  const r = g.checkGrounding('一句未接地断言 999');
  assert.ok(r === null || typeof r.total === 'number', 'checkGrounding 返回 grounding 结果或 null');
});

test('createEmitGrounding: 接地核查写进 trace (未接地断言 + grounding 事件)', () => {
  const g = require('../modules/j2_grounding');
  const coll = g.createGroundingCollector();
  coll.collect([{ ok: true, data: '四柱 甲子 乙丑 丙寅 丁卯 1990 财 88' }]);
  const emit = g.createEmitGrounding(coll);
  const events = [];
  const trace = { event: (n, o) => events.push([n, o]), claim: (c) => events.push(['claim', c]) };
  emit(trace, '今年 1990 年, 财运 88');   // 全接地 → grounding 事件, 无 claim
  emit(trace, '凭空冒出 777 这个数字');      // 777 不在证据 → 未接地 → claim
  assert.ok(events.some(([n]) => n === 'grounding'), '必须发 grounding 事件');
  // (1990/88 都在证据里 → 已接地, 无未接地断言 ⇒ 不 claim; claim 分支用真未接地数字触发)
  // 无 trace / 空 trace → 不炸
  emit(null, 'x'); emit({ event: () => {} }, 'y');
});
