'use strict';
// 拆分第15刀: j2_final_guard.js 工厂真行为单测。
const test = require('node:test');
const assert = require('node:assert/strict');
const fg = require('../modules/j2_final_guard');

test('证据主判命中 → 放行 + 清 blocked 标志', () => {
  const flag = fg._finalGuardHandle();
  flag.blocked = true; flag.last = 'old';
  const g = fg.createFinalGuard(flag, 'q', {
    _artifactAligned: (t) => t.includes('证据'),
    _evidenceText: () => '', _guardAnswerAlignment: () => ({ blocked: true }),
    _alignmentQuestion: (q) => q,
  });
  assert.equal(g('有证据', true), '有证据');
  assert.equal(flag.blocked, false, '证据主判命中要清 blocked');
});

test('词法拦下 (isFinal) → 空文案 + 记账 blocked/last', () => {
  const flag = fg._finalGuardHandle();
  const g = fg.createFinalGuard(flag, 'q', {
    _artifactAligned: () => false,
    _evidenceText: () => '', _guardAnswerAlignment: () => ({ blocked: true }),
    _alignmentQuestion: (q) => q,
  });
  assert.equal(g('瞎说', true), '');
  assert.equal(flag.blocked, true);
  assert.equal(flag.last, '瞎说');
});

test('词法拦下但非 final → 不记账 last (只 isFinal 记)', () => {
  const flag = fg._finalGuardHandle();
  const g = fg.createFinalGuard(flag, 'q', {
    _artifactAligned: () => false,
    _evidenceText: () => '', _guardAnswerAlignment: () => ({ blocked: true }),
    _alignmentQuestion: (q) => q,
  });
  g('mid', false);
  assert.equal(flag.blocked, false, 'isFinal=false 不设 blocked');
  assert.equal(flag.last, '');
});
