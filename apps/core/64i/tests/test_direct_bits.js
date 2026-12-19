'use strict';
const test = require('node:test');
const assert = require('node:assert');
const inf = require('../gua_inference');

test('directBits: 6位串 纯位运算推 5卦+决策 (不查对应表)', () => {
  const r = inf.directBits('011001', 3);
  assert.equal(r.ok, true);
  assert.equal(r.位串, '011001');
  assert.equal(r.整数态, 25);
  assert.equal(r.阳爻数, 3);
  assert.equal(r.之卦, '011101', 'XOR 动爻3 (bit2)');
  assert.equal(r.错卦, '100110', '取反');
  assert.equal(r.综卦, '100110', '反转');
  assert.equal(r.互卦, '011110', '下互b[0..2]=011 ‖ 上互b[1..3]=110');
  assert.ok(['进','争','缓进','守'].includes(r.决策));
});

test('directBits: 前补0 对齐 (剩2位/剩1位/超6位)', () => {
  assert.equal(inf.directBits('01', 5).位串, '000001');
  assert.equal(inf.directBits('1', 2).位串, '000001');
  assert.equal(inf.directBits('1110001', 1).位串, '110001');
});

test('directBits: 无有效位拒收', () => {
  assert.equal(inf.directBits('', 3).ok, false);
  assert.equal(inf.directBits('中', 3).ok, false);
});

test('directBits: 阳爻数定进退 — 满阳进/零阳守', () => {
  const hi = inf.directBits('111111', 1);   // 乾 满阳
  assert.ok(['进','争'].includes(hi.决策), '满阳应主动');
  const lo = inf.directBits('000000', 1);   // 坤 零阳
  assert.equal(lo.决策, '守', '零阳应守');
});

// ── 先验-后验校准 (老板「内核怎么跟内部概率学配合」) ──
const { calibrateYongshou } = require('../gua_inference');

test('calibrateYongshou: 非收口段不触发 (爻触发器)', () => {
  assert.equal(calibrateYongshou({ level: '次吉', done: 1, total: 2, stage: '执行' }), null);
});
test('calibrateYongshou: 高档位没成 → 先验偏松', () => {
  assert.equal(calibrateYongshou({ level: '次吉', done: 1, total: 2, stage: '收口' }).对照, '先验偏松');
});
test('calibrateYongshou: 低档位成了 → 先验偏紧', () => {
  assert.equal(calibrateYongshou({ level: '大凶', done: 2, total: 2, stage: '收口' }).对照, '先验偏紧');
});
test('calibrateYongshou: 跟档位对得上 → 命中', () => {
  assert.equal(calibrateYongshou({ level: '次吉', done: 2, total: 2, stage: '收口' }).对照, '命中');
  assert.equal(calibrateYongshou({ level: '大凶', done: 0, total: 2, stage: '收口' }).对照, '命中');
});
